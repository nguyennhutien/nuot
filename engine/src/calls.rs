use super::{Hit, interpolation::Context};
use oxc_ast::{
    AstKind,
    ast::{
        Argument, BinaryExpression, BindingPattern, CallExpression, Expression,
        ImportDeclarationSpecifier, ObjectExpression, ObjectPropertyKind, PropertyKey, Statement,
        VariableDeclarator,
    },
};
use oxc_semantic::{AstNode, IsGlobalReference, NodeId, Semantic, SymbolId};
use oxc_span::GetSpan;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, PartialEq)]
enum Value<'a> {
    Fs,
    Method(&'a str),
    Response,
    Remote,
    RemoteObject(NodeId),
    Literal,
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

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Check {
    Existence,
    MetadataOrAccess,
}

pub struct Checks<'s, 'a> {
    sem: &'s Semantic<'a>,
    bindings: HashMap<SymbolId, Value<'a>>,
    fields: HashMap<NodeId, HashMap<String, Value<'a>>>,
    checked: HashMap<(NodeId, Path<'a>, Check), u32>,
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
        let mut bindings = HashMap::new();
        for node in sem.nodes().iter() {
            // Static imports are in scope throughout the module.
            if let AstKind::ImportDeclaration(d) = node.kind()
                && d.import_kind.is_value()
                && is_fs(d.source.value.as_str())
            {
                for spec in d.specifiers.iter().flatten() {
                    let value = match spec {
                        ImportDeclarationSpecifier::ImportSpecifier(s)
                            if s.import_kind.is_type() =>
                        {
                            continue;
                        }
                        ImportDeclarationSpecifier::ImportSpecifier(s) => {
                            method(s.imported.name().as_str())
                        }
                        _ => Value::Fs,
                    };
                    if !sem.scoping().symbol_is_mutated(spec.symbol_id()) {
                        bindings.insert(spec.symbol_id(), value);
                    }
                }
            }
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
            bindings,
            fields: HashMap::new(),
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
            AstKind::VariableDeclarator(d) => self.declare(d),
            AstKind::AssignmentExpression(a) => {
                if let Some(member) = a
                    .left
                    .as_simple_assignment_target()
                    .and_then(|t| t.as_member_expression())
                    && let Value::RemoteObject(id) = self.value(member.object())
                {
                    // An assignment under a short-circuit operator or in a
                    // conditional statement might never replace the old value.
                    let nodes = self.sem.nodes();
                    let statement = nodes.parent_id(node.id());
                    let value = if a.operator.is_assign()
                        && matches!(nodes.kind(statement), AstKind::ExpressionStatement(_))
                        && matches!(
                            nodes.parent_kind(statement),
                            AstKind::Program(_)
                                | AstKind::BlockStatement(_)
                                | AstKind::FunctionBody(_)
                        )
                        && self.region(id) == self.region(node.id())
                    {
                        self.value(&a.right)
                    } else {
                        Value::Other
                    };
                    if let Some(fields) = self.fields.get_mut(&id) {
                        if let Some(key) = member.static_property_name().and_then(|k| k.as_str()) {
                            if value == Value::Other {
                                fields.remove(key);
                            } else {
                                fields.insert(key.to_owned(), value);
                            }
                        } else {
                            fields.clear();
                        }
                    }
                }
            }
            AstKind::CallExpression(c) => {
                if self.used_void(c) {
                    hits.push((
                        c.span.start,
                        "no-void-result",
                        "This function returns no value. Check its effect instead.",
                    ));
                }
                if let Value::Method(name) = self.value(&c.callee) {
                    self.file_call(c, name, hits);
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
                    } else if remote(value) {
                        let key = prop.key.static_name();
                        self.bind(
                            id.symbol_id(),
                            self.field(value, key.as_ref().and_then(|k| k.as_str())),
                        );
                    }
                }
            }
            _ => {}
        }
    }

    // Snapshot static fields once so aliases can share the same facts. A
    // spread or computed key can replace any earlier field.
    fn object_value(&mut self, obj: &ObjectExpression<'a>) -> Value<'a> {
        let mut fields = HashMap::new();
        let mut unknown_remote = false;
        for prop in &obj.properties {
            let (key, value) = match prop {
                ObjectPropertyKind::ObjectProperty(p) => {
                    (p.key.static_name(), self.value(&p.value))
                }
                ObjectPropertyKind::MethodProperty(p) => (p.key.static_name(), Value::Other),
                ObjectPropertyKind::SpreadProperty(p) => (None, self.value(&p.argument)),
            };
            if let Some(key) = key.and_then(oxc_ast::StaticPropertyName::into_cow_str) {
                // Unresolved expressions and getters can read another field.
                if value == Value::Other {
                    fields.remove(key.as_ref());
                } else {
                    fields.insert(key.into_owned(), value);
                }
            } else {
                unknown_remote |= remote(value) || fields.values().copied().any(remote);
                fields.clear();
            }
        }
        if unknown_remote || fields.values().copied().any(remote) {
            let id = obj.node_id.get();
            self.fields.insert(id, fields);
            Value::RemoteObject(id)
        } else {
            Value::Other
        }
    }

    fn field(&self, value: Value<'a>, key: Option<&str>) -> Value<'a> {
        if let Value::RemoteObject(id) = value
            && let Some(name) = key
            && let Some(field) = self.fields.get(&id).and_then(|fields| fields.get(name))
        {
            return *field;
        }
        Value::Remote
    }

    fn value(&mut self, expr: &Expression<'a>) -> Value<'a> {
        // A static chain can be 5,000 members deep. Keep it off the Wasm stack.
        let mut base = expr.get_inner_expression();
        let mut keys = Vec::new();
        while let Some(member) = base.get_member_expr() {
            keys.push(member.static_property_name().and_then(|name| name.as_str()));
            base = member.object().get_inner_expression();
        }
        let mut value = match base {
            Expression::Identifier(_) => self
                .symbol(base)
                .and_then(|id| self.bindings.get(&id).copied())
                .unwrap_or(Value::Other),
            Expression::AwaitExpression(a) => self.value(&a.argument),
            Expression::CallExpression(c) => self.call_value(c),
            Expression::ObjectExpression(o) => self.object_value(o),
            Expression::TemplateLiteral(t) if t.expressions.is_empty() => Value::Literal,
            Expression::TemplateLiteral(t) => {
                let mut has_json = false;
                let mut has_remote = false;
                for expr in &t.expressions {
                    let value = self.value(expr);
                    has_json |= matches!(value, Value::Json | Value::RemoteJson);
                    has_remote |= remote(value);
                }
                match (has_json, has_remote) {
                    (true, true) => Value::RemoteJson,
                    (true, false) => Value::Json,
                    (false, true) => Value::Remote,
                    (false, false) => Value::Other,
                }
            }
            Expression::BinaryExpression(b)
                if b.operator.as_str() == "+"
                    && (remote(self.value(&b.left)) || remote(self.value(&b.right))) =>
            {
                Value::Remote
            }
            _ if base.is_literal() => Value::Literal,
            _ => Value::Other,
        };
        for key in keys.into_iter().rev() {
            value = match value {
                Value::Fs => key.map_or(Value::Other, method),
                v if remote(v) => self.field(v, key),
                _ => return Value::Other,
            };
        }
        value
    }

    fn call_value(&mut self, call: &CallExpression<'a>) -> Value<'a> {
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
                .and_then(oxc_ast::ast::MemberExpression::static_property_name)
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
    fn concatenate(&mut self, mut pair: &BinaryExpression<'a>, hits: &mut Vec<Hit>) {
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
        &mut self,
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

    fn file_call(&mut self, c: &CallExpression<'a>, name: &str, hits: &mut Vec<Hit>) {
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
        let id = c.node_id.get();
        if op == "exists" {
            self.record_check(id, path, Check::Existence);
        } else if matches!(op, "access" | "stat" | "lstat") {
            self.record_check(id, path, Check::Existence);
            self.record_check(id, path, Check::MetadataOrAccess);
        } else if matches!(
            op,
            "open" | "readFile" | "writeFile" | "appendFile" | "unlink" | "truncate"
        ) && self.was_checked(id, path, op)
        {
            hits.push((
                c.span.start,
                "no-file-check-before-use",
                "The path can change after the check. Open it directly and handle errors.",
            ));
        }
    }

    // An unbraced arm shares its lexical scope with its sibling. Give it
    // the same boundary as a block, while keeping checks in the test visible.
    fn region(&self, id: NodeId) -> NodeId {
        let nodes = self.sem.nodes();
        let mut child = id;
        for parent in nodes.ancestors(id) {
            let arm = match parent.kind() {
                AstKind::IfStatement(s) => s.test.node_id() != child,
                AstKind::ConditionalExpression(s) => s.test.node_id() != child,
                _ => false,
            };
            if matches!(parent.kind(), AstKind::BlockStatement(_)) {
                return parent.id();
            }
            if arm || nodes.get_node(child).scope_id() != parent.scope_id() {
                break;
            }
            child = parent.id();
        }
        child
    }

    // After a branch, retain checks shared by all arms that can fall through.
    fn record_check(&mut self, id: NodeId, path: Path<'a>, check: Check) {
        let nodes = self.sem.nodes();
        let mut region = self.region(id);
        let mut since = nodes.get_node(id).span().start;
        loop {
            self.checked.entry((region, path, check)).or_insert(since);
            let parent = nodes.parent_id(region);
            let other = match nodes.kind(parent) {
                AstKind::IfStatement(s) => {
                    let Some(alt) = &s.alternate else { break };
                    let sibling = if region == s.consequent.node_id() {
                        alt
                    } else {
                        &s.consequent
                    };
                    let tail = match sibling {
                        Statement::BlockStatement(block) => block.body.last(),
                        _ => Some(sibling),
                    };
                    if matches!(
                        tail,
                        Some(Statement::ReturnStatement(_) | Statement::ThrowStatement(_))
                    ) {
                        None
                    } else {
                        Some(sibling.node_id())
                    }
                }
                AstKind::ConditionalExpression(s) => Some(if region == s.consequent.node_id() {
                    s.alternate.node_id()
                } else {
                    s.consequent.node_id()
                }),
                _ => break,
            };
            if let Some(sibling) = other
                && !self.checked.contains_key(&(sibling, path, check))
            {
                break;
            }
            // An exiting arm may itself read the file before it returns.
            since = nodes.get_node(parent).span().end;
            region = self.region(parent);
        }
    }

    fn was_checked(&self, id: NodeId, path: Path<'a>, op: &str) -> bool {
        let nodes = self.sem.nodes();
        let mut current = self.region(id);
        let required = if op == "readFile" {
            Check::MetadataOrAccess
        } else {
            Check::Existence
        };
        let at = nodes.get_node(id).span().start;
        loop {
            if self
                .checked
                .get(&(current, path, required))
                .is_some_and(|&since| since <= at)
            {
                return true;
            }
            let parent = nodes.parent_id(current);
            let scope = nodes.get_node(current).scope_id();
            if current == parent
                || (scope != nodes.get_node(parent).scope_id()
                    && self.sem.scoping().scope_flags(scope).is_function())
            {
                return false;
            }
            current = self.region(parent);
        }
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
        let nodes = self.sem.nodes();
        let mut result = c.node_id.get();
        while matches!(
            nodes.parent_kind(result),
            AstKind::ParenthesizedExpression(_)
                | AstKind::TSAsExpression(_)
                | AstKind::TSSatisfiesExpression(_)
                | AstKind::TSTypeAssertion(_)
                | AstKind::TSNonNullExpression(_)
        ) {
            result = nodes.parent_id(result);
        }
        match nodes.parent_kind(result) {
            AstKind::IfStatement(s) => s.test.node_id() == result,
            AstKind::LogicalExpression(l) => l.left.node_id() == result,
            AstKind::UnaryExpression(u) => !u.operator.is_void(),
            AstKind::VariableDeclarator(_)
            | AstKind::CallExpression(_)
            | AstKind::AssignmentExpression(_)
            | AstKind::BinaryExpression(_)
            | AstKind::ObjectProperty(_)
            | AstKind::ObjectMethodProperty(_)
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
const fn remote(value: Value) -> bool {
    matches!(
        value,
        Value::Remote | Value::RemoteObject(_) | Value::RemoteJson
    )
}

fn literal<'a>(expr: &Expression<'a>) -> Option<&'a str> {
    match expr.get_inner_expression() {
        Expression::StringLiteral(s) => s.value.as_str(),
        _ => None,
    }
}
