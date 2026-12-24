use oxc_ast::ast::{Expression, Function, ObjectMethodProperty, Program, TSType};
use oxc_ast_visit::{
    Visit,
    walk::{walk_expression, walk_ts_type},
};
use oxc_semantic::ScopeFlags;
use oxc_span::{GetSpan, SourceType};

const MAX_OPEN_PARENS: usize = 64;

/// Bound consecutive openers and catch unclosed parentheses before Oxc
/// repeatedly tries to parse nested async calls as arrow parameters.
pub fn check_source(source: &str, kind: SourceType) -> Result<(), String> {
    if source.len() <= MAX_OPEN_PARENS {
        return Ok(());
    }
    let mut chars = source.chars().peekable();
    if source.starts_with("#!") {
        skip_line(&mut chars);
    }
    let mut open = 0;
    // Keep the depth from the outermost possible async call. Comments
    // and whitespace can separate the identifier from its opening '('.
    let mut after_async = false;
    let mut async_depth = 0_usize;
    while let Some(ch) = chars.next() {
        match ch {
            '(' => {
                if after_async || async_depth > 0 {
                    async_depth += 1;
                }
                open += 1;
                if open > MAX_OPEN_PARENS {
                    return Err("Source parenthesis nesting exceeds the limit".into());
                }
            }
            ')' => {
                async_depth = async_depth.saturating_sub(1);
                open = 0;
            }
            '/' if chars.next_if_eq(&'/').is_some() => {
                skip_line(&mut chars);
                continue;
            }
            '/' if chars.next_if_eq(&'*').is_some() => {
                while let Some(c) = chars.next() {
                    if c == '*' && chars.next_if_eq(&'/').is_some() {
                        break;
                    }
                }
                continue;
            }
            // A slash may open a regex literal. Resume at the next line only
            // if the skipped text cannot also start a multiline construct.
            '/' => {
                // The skipped text could close any pending calls.
                async_depth = 0;
                let boundary = chars
                    .find(|&c| line_end(c) || matches!(c, '\'' | '"' | '`' | '\\' | '*' | '<'));
                if boundary.is_some_and(|c| !line_end(c)) {
                    break;
                }
                open = 0;
            }
            // JSX can switch to text across lines. HTML comment markers
            // can also be ordinary operators, so don't skip their lines.
            '<' if kind.is_jsx() || chars.clone().take(3).eq("!--".chars()) => return Ok(()),
            '-' if chars.clone().take(2).eq("->".chars()) => return Ok(()),
            '\'' | '"' | '`' => {
                while let Some(c) = chars.next() {
                    if c == ch {
                        break;
                    }
                    if c == '\\' {
                        chars.next();
                    }
                    // Nested templates inside a substitution can change
                    // which backtick closes this span.
                    if ch == '`' && c == '$' && chars.peek() == Some(&'{') {
                        return Ok(());
                    }
                }
                open = 0;
            }
            c if c.is_whitespace() || c == '\u{feff}' => continue,
            c if word_char(c) => {
                after_async = c == 'a'
                    && chars
                        .clone()
                        .take_while(|&c| word_char(c))
                        .eq("sync".chars());
                while chars.next_if(|&c| word_char(c)).is_some() {}
                open = 0;
                continue;
            }
            _ => open = 0,
        }
        after_async = false;
    }
    if async_depth > 0 {
        return Err("Unclosed parenthesis".into());
    }
    Ok(())
}

const fn word_char(c: char) -> bool {
    // Keep possible Unicode identifier parts together. Only ASCII
    // punctuation or whitespace can separate a word from `async`.
    if c.is_ascii() {
        c.is_ascii_alphanumeric() || matches!(c, '_' | '$')
    } else {
        !c.is_whitespace() && c != '\u{feff}'
    }
}

fn skip_line(chars: &mut impl Iterator<Item = char>) {
    chars.find(|&c| line_end(c));
}

const fn line_end(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

// Oxc parses long member chains in a loop. Its binder still recurses
// down the resulting tree. Keep the same budget on both targets.
const BUDGET: usize = 5_000;
// Wasm can bind 5,000 static accesses but exhausts its stack on 5,000
// computed ones. Reserve more room for nodes with other child expressions.
const COMPLEX_COST: usize = 4;

enum Node<'a> {
    Expression(&'a Expression<'a>),
    Method(&'a Function<'a>),
    Type(&'a TSType<'a>),
}

#[derive(Default)]
struct Depth<'a> {
    cost: usize,
    pending: Vec<(Node<'a>, usize)>,
}

impl<'a> Depth<'a> {
    fn enqueue(&mut self, node: Node<'a>, bytes: u32) {
        // Each nested expression or type adds at least one byte to its parent's span.
        // Skip small subtrees, including the leaves of wide lists.
        if bytes as usize > BUDGET.saturating_sub(self.cost) / COMPLEX_COST {
            self.pending.push((node, self.cost));
        }
    }
}

impl<'a> Visit<'a> for Depth<'a> {
    fn visit_expression(&mut self, expr: &Expression<'a>) {
        self.enqueue(Node::Expression(self.alloc(expr)), expr.span().size());
    }

    fn visit_object_method_property(&mut self, method: &ObjectMethodProperty<'a>) {
        // Oxc visits a method's function directly. Charge it like a function
        // expression, leaving the computed key at the object's depth.
        self.visit_property_key(&method.key);
        let function = self.alloc(method.value.as_ref());
        self.enqueue(Node::Method(function), function.span.size());
    }

    fn visit_ts_type(&mut self, ty: &TSType<'a>) {
        self.enqueue(Node::Type(self.alloc(ty)), ty.span().size());
    }
}

/// Check parsed JS/TS before binding on native and Wasm. O(n) time and
/// at most O(n) pending nodes, without recursing along expression or type chains.
/// Oxc parses postfix array types in a loop, so a deep type can reach this check.
pub fn check(program: &Program<'_>) -> Result<(), String> {
    let mut depth = Depth::default();
    depth.visit_program(program);
    while let Some((node, cost)) = depth.pending.pop() {
        if cost > BUDGET {
            return Err(match node {
                Node::Expression(_) | Node::Method(_) => {
                    "Expression nesting exceeds the limit".into()
                }
                Node::Type(_) => "TypeScript type nesting exceeds the limit".into(),
            });
        }
        depth.cost = cost + COMPLEX_COST;
        match node {
            Node::Expression(expr) => {
                if matches!(expr, Expression::StaticMemberExpression(_)) {
                    depth.cost = cost + 1;
                }
                walk_expression(&mut depth, expr);
            }
            Node::Method(function) => depth.visit_function(function, ScopeFlags::Function),
            Node::Type(ty) => walk_ts_type(&mut depth, ty),
        }
    }
    Ok(())
}

#[test]
fn object_method_depth() {
    use oxc_allocator::Allocator;
    use oxc_parser::Parser;

    // Check the boundary before binding so even an unchecked tree stays off the stack.
    let limit = BUDGET - 2 * COMPLEX_COST;
    for head in ["m()", "m: function()", "get m()", "set m(x)"] {
        for n in [limit, limit + 1] {
            let source = format!(
                "const obj = {{ {head} {{ return root{} }} }};",
                ".v".repeat(n)
            );
            let arena = Allocator::default();
            let parsed = Parser::new(&arena, &source, SourceType::mjs()).parse();
            assert!(parsed.diagnostics.is_empty());
            assert_eq!(check(&parsed.program).is_ok(), n == limit, "{head} at {n}");
        }
    }
}
