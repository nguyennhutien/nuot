use super::{Hit, interpolation::Context};
use oxc_ast::{AstKind, ast::*};
use oxc_semantic::{AstNode, IsGlobalReference, NodeId, ScopeId, Semantic, SymbolId};
use oxc_span::GetSpan;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, PartialEq)]
enum Value<'a> {
    Fs,
    Method(&'a str),
    Response,
    Remote,
    Json,
    RemoteJson,
    Other,
}

#[derive(Clone, Copy, Hash, Eq, PartialEq)]
enum Path<'a> {
    Binding(SymbolId),
    Text(&'a str),
    Global(&'a str),
}

#[derive(Clone, Copy, PartialEq)]
enum Check {
    Existence,
    MetadataOrAccess,
}

pub struct Checks<'s, 'a> {
    sem: &'s Semantic<'a>,
    bindings: HashMap<SymbolId, Value<'a>>,
    checked: HashMap<(ScopeId, Path<'a>), Check>,
    returns: HashSet<NodeId>,
    mutable: HashSet<SymbolId>,
}

/// Resolve by symbol, never by spelling alone. For n AST nodes and depth h,
/// O(n) space and expected O(n*h) time including ancestor walks on returns
/// and nested expressions (quadratic worst case). Alias lookups are constant
/// time and cannot recurse through cycles. Shared by native and Wasm.
impl<'s, 'a> Checks<'s, 'a> {
    pub fn new(sem: &'s Semantic<'a>) -> Self {
        let mut returns = HashSet::new();
        for node in sem.nodes().iter() {
            if let AstKind::ReturnStatement(r) = node.kind()
                && r.argument.is_some()
                && let Some(owner) = sem.nodes().ancestors(node.id()).find(|a| {
                    matches!(
                        a.kind(),
                        AstKind::Function(_) | AstKind::ArrowFunctionExpression(_)
                    )
                })
            {
                returns.insert(owner.id());
            }
        }
        let mutable = sem
            .scoping()
            .symbol_ids()
            .filter(|&id| sem.scoping().symbol_is_mutated(id))
            .collect();
        Self {
            sem,
            returns,
            mutable,
            bindings: HashMap::new(),
            checked: HashMap::new(),
        }
    }

    fn symbol(&self, expr: &Expression) -> Option<SymbolId> {
        let id = expr.get_identifier_reference()?.reference_id.get()?;
        self.sem.scoping().get_reference(id).symbol_id()
    }

    fn bind(&mut self, id: SymbolId, value: Value<'a>) {
        if value != Value::Other && !self.mutable.contains(&id) {
            self.bindings.insert(id, value);
        }
    }

    pub fn visit(&mut self, node: &AstNode<'a>, hits: &mut Vec<Hit>) {
        match node.kind() {
            AstKind::ImportDeclaration(d) if is_fs(d.source.value.as_str()) => {
                for spec in d.specifiers.iter().flatten() {
                    let value = if let ImportDeclarationSpecifier::ImportSpecifier(s) = spec {
                        method(s.imported.name().as_str())
                    } else {
                        Value::Fs
                    };
                    self.bind(spec.symbol_id(), value);
                }
            }
            AstKind::VariableDeclarator(d) => self.declare(d),
            AstKind::CallExpression(c) => {
                if self.used_void(c) {
                    hits.push((
                        c.span.start,
                        "no-void-result",
                        "This function returns no value. Check its effect instead.",
                    ));
                }
                if let Value::Method(name) = self.value(&c.callee) {
                    self.file_call(c, name, node.scope_id(), hits);
                }
            }
            AstKind::TemplateLiteral(t)
                if !matches!(
                    self.sem.nodes().parent_kind(node.id()),
                    AstKind::TaggedTemplateExpression(_)
                ) =>
            {
                let mut context = Context::default();
                for (prefix, expr) in t.quasis.iter().zip(&t.expressions) {
                    let text = prefix
                        .value
                        .cooked
                        .as_ref()
                        .and_then(|value| value.as_str())
                        .unwrap_or_else(|| prefix.value.raw.as_str());
                    context.consume(text);
                    self.interpolate(context, text, expr, hits);
                }
            }
            AstKind::BinaryExpression(b) if b.operator.as_str() == "+" => {
                self.concatenate(b, hits);
            }
            _ => {}
        }
    }

    fn declare(&mut self, d: &VariableDeclarator<'a>) {
        let Some(init) = &d.init else { return };
        let value = self.value(init);
        match &d.id {
            BindingPattern::BindingIdentifier(id) => self.bind(id.symbol_id(), value),
            BindingPattern::ObjectPattern(obj) => {
                for prop in &obj.properties {
                    let BindingPattern::BindingIdentifier(id) = &prop.value else {
                        continue;
                    };
                    if value == Value::Fs {
                        if let PropertyKey::StaticIdentifier(key) = &prop.key {
                            self.bind(id.symbol_id(), method(key.name.as_str()));
                        }
                    } else if value == Value::Remote {
                        self.bind(id.symbol_id(), value);
                    }
                }
            }
            _ => {}
        }
    }

    fn value(&self, expr: &Expression<'a>) -> Value<'a> {
        let expr = expr.get_inner_expression();
        match expr {
            Expression::Identifier(_) => self
                .symbol(expr)
                .and_then(|id| self.bindings.get(&id).copied())
                .unwrap_or(Value::Other),
            Expression::AwaitExpression(a) => self.value(&a.argument),
            Expression::CallExpression(c) => self.call_value(c),
            Expression::ObjectExpression(o)
                if o.properties.iter().any(|p| match p {
                    ObjectPropertyKind::ObjectProperty(p) => remote(self.value(&p.value)),
                    ObjectPropertyKind::SpreadProperty(p) => remote(self.value(&p.argument)),
                }) =>
            {
                Value::Remote
            }
            Expression::TemplateLiteral(t) => {
                let mut value = Value::Other;
                for expr in &t.expressions {
                    match self.value(expr) {
                        Value::Remote | Value::RemoteJson => return Value::Remote,
                        Value::Json => value = Value::Json,
                        _ => {}
                    }
                }
                value
            }
            Expression::BinaryExpression(b)
                if b.operator.as_str() == "+"
                    && (remote(self.value(&b.left)) || remote(self.value(&b.right))) =>
            {
                Value::Remote
            }
            _ => {
                let Some(member) = expr.get_member_expr() else {
                    return Value::Other;
                };
                match self.value(member.object()) {
                    Value::Fs => member
                        .static_property_name()
                        .and_then(|n| n.as_str())
                        .map_or(Value::Other, method),
                    Value::Remote => Value::Remote,
                    _ => Value::Other,
                }
            }
        }
    }

    fn call_value(&self, call: &CallExpression<'a>) -> Value<'a> {
        let scope = self.sem.scoping();
        if call.callee.is_global_reference(scope) {
            if call.callee.is_specific_id("fetch") {
                return Value::Response;
            }
            if call.callee.is_specific_id("require")
                && matches!(call.arguments.first(), Some(Argument::StringLiteral(s)) if is_fs(s.value.as_str()))
            {
                return Value::Fs;
            }
        }
        let Some(member) = call.callee.get_member_expr() else {
            return Value::Other;
        };
        let name = member.static_property_name().and_then(|n| n.as_str());
        let receiver = member.object();
        if name == Some("join")
            && let Expression::CallExpression(map) = receiver.get_inner_expression()
            && map
                .callee
                .get_member_expr()
                .and_then(|m| m.static_property_name())
                .is_some_and(|n| n == "map")
            && let Some(Expression::ArrowFunctionExpression(callback)) = argument(map, 0)
            && let Some(body) = callback.get_expression()
            && self.value(body) == Value::Json
        {
            return Value::Json;
        }
        if name == Some("stringify")
            && receiver.is_specific_id("JSON")
            && receiver.is_global_reference(scope)
        {
            return if argument(call, 0).is_some_and(|arg| remote(self.value(arg))) {
                Value::RemoteJson
            } else {
                Value::Json
            };
        }
        if matches!(name, Some("text" | "json" | "arrayBuffer" | "bytes"))
            && self.value(receiver) == Value::Response
        {
            return Value::Remote;
        }
        Value::Other
    }

    // Walk a left-associated + chain once, starting with the innermost pair.
    // Do not combine operands of a separate parenthesized subexpression.
    fn concatenate(&self, mut pair: &BinaryExpression<'a>, hits: &mut Vec<Hit>) {
        if matches!(&pair.left, Expression::BinaryExpression(left) if left.operator.as_str() == "+")
        {
            return;
        }
        let mut context = Context::default();
        let mut prefix = literal(&pair.left).unwrap_or_default();
        context.consume(prefix);
        loop {
            if let Some(text) = literal(&pair.right) {
                context.consume(text);
                prefix = text;
            } else {
                self.interpolate(context, prefix, &pair.right, hits);
                prefix = "";
            }
            let AstKind::BinaryExpression(parent) =
                self.sem.nodes().parent_kind(pair.node_id.get())
            else {
                break;
            };
            if parent.operator.as_str() != "+" || parent.left.span() != pair.span {
                break;
            }
            pair = parent;
        }
    }

    fn interpolate(
        &self,
        context: Context,
        prefix: &str,
        expr: &Expression<'a>,
        hits: &mut Vec<Hit>,
    ) {
        if let Some((rule, message)) = context.diagnostic(prefix)
            && matches!(self.value(expr), Value::Json | Value::RemoteJson)
        {
            hits.push((expr.span().start, rule, message));
        }
    }

    fn file_call(
        &mut self,
        c: &CallExpression<'a>,
        name: &str,
        scope: ScopeId,
        hits: &mut Vec<Hit>,
    ) {
        let op = name.strip_suffix("Sync").unwrap_or(name);
        if matches!(op, "writeFile" | "appendFile")
            && argument(c, 1).is_some_and(|e| remote(self.value(e)))
        {
            hits.push((
                c.span.start,
                "no-unvalidated-file-write",
                "A response body reaches a file write. Validate the data before saving it.",
            ));
        }
        let Some(arg) = argument(c, 0) else { return };
        let path = match arg.get_inner_expression() {
            Expression::Identifier(id) => match self.symbol(arg) {
                Some(s) if self.mutable.contains(&s) => return,
                Some(s) => Path::Binding(s),
                None => Path::Global(id.name.as_str()),
            },
            Expression::StringLiteral(s) => match s.value.as_str() {
                Some(s) => Path::Text(s),
                None => return,
            },
            _ => return,
        };
        if op == "exists" {
            // A later existence probe must not erase an earlier permission check.
            self.checked
                .entry((scope, path))
                .or_insert(Check::Existence);
        } else if matches!(op, "access" | "stat" | "lstat") {
            self.checked.insert((scope, path), Check::MetadataOrAccess);
        } else if matches!(
            op,
            "open" | "readFile" | "writeFile" | "appendFile" | "unlink" | "truncate"
        ) && self.was_checked(scope, path, op)
        {
            hits.push((
                c.span.start,
                "no-file-check-before-use",
                "The path can change after the check. Open it directly and handle errors.",
            ));
        }
    }

    fn was_checked(&self, scope: ScopeId, path: Path, op: &str) -> bool {
        let scopes = self.sem.scoping();
        for current in scopes.scope_ancestors(scope) {
            if let Some(check) = self.checked.get(&(current, path))
                && (*check != Check::Existence || op != "readFile")
            {
                return true;
            }
            if scopes.scope_flags(current).is_function() {
                break;
            }
        }
        false
    }

    fn used_void(&self, c: &CallExpression) -> bool {
        let Some(id) = self.symbol(&c.callee) else {
            return false;
        };
        if self.mutable.contains(&id) {
            return false;
        }
        let owner = match self.sem.symbol_declaration(id).kind() {
            AstKind::Function(f) if !f.r#async && !f.generator && f.body.is_some() => {
                f.node_id.get()
            }
            AstKind::VariableDeclarator(d) => {
                match d.init.as_ref().map(Expression::get_inner_expression) {
                    Some(Expression::ArrowFunctionExpression(f))
                        if !f.r#async && !f.is_expression() =>
                    {
                        f.node_id.get()
                    }
                    Some(Expression::FunctionExpression(f)) if !f.r#async && !f.generator => {
                        f.node_id.get()
                    }
                    _ => return false,
                }
            }
            _ => return false,
        };
        if self.returns.contains(&owner) {
            return false;
        }
        match self.sem.nodes().parent_kind(c.node_id.get()) {
            AstKind::IfStatement(s) => s.test.span() == c.span,
            AstKind::LogicalExpression(l) => l.left.span() == c.span,
            AstKind::UnaryExpression(u) => !u.operator.is_void(),
            AstKind::VariableDeclarator(_)
            | AstKind::CallExpression(_)
            | AstKind::AssignmentExpression(_)
            | AstKind::BinaryExpression(_)
            | AstKind::ObjectProperty(_)
            | AstKind::ArrayExpression(_)
            | AstKind::TemplateLiteral(_)
            | AstKind::StaticMemberExpression(_) => true,
            _ => false,
        }
    }
}

fn argument<'a, 'b>(call: &'b CallExpression<'a>, index: usize) -> Option<&'b Expression<'a>> {
    call.arguments.get(index)?.as_expression()
}
fn is_fs(name: Option<&str>) -> bool {
    matches!(
        name,
        Some("fs" | "node:fs" | "fs/promises" | "node:fs/promises")
    )
}
fn method(name: &str) -> Value<'_> {
    if matches!(name, "promises" | "default") {
        Value::Fs
    } else {
        Value::Method(name)
    }
}
fn remote(value: Value) -> bool {
    matches!(value, Value::Remote | Value::RemoteJson)
}

fn literal<'a>(expr: &Expression<'a>) -> Option<&'a str> {
    match expr.get_inner_expression() {
        Expression::StringLiteral(s) => s.value.as_str(),
        _ => None,
    }
}
