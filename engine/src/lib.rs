//! Local JS/TS pattern checks. Both the native tests and the CLI use this entry point.
use oxc_allocator::Allocator;
use oxc_ast::AstKind;
use oxc_parser::{ParseOptions, Parser};
use oxc_semantic::{IsGlobalReference, SemanticBuilder};
use oxc_span::SourceType;
use serde::Serialize;

mod calls;
mod interpolation;
#[cfg(feature = "native")]
mod native;
mod regex;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[derive(Debug, PartialEq, Serialize)]
pub struct Finding {
    pub rule: &'static str,
    pub message: &'static str,
    pub line: usize,
    pub column: usize,
}

type Hit = (u32, &'static str, &'static str);

/// Parse a single JS/TS module, never executing it. For n source bytes and k
/// findings, after Oxc parsing and binding, sort in O(k log k), then walk the
/// text once, O(n + k), even for many findings on one long Unicode line.
/// Both native and Wasm use one-based UTF-16 coordinates, like ESLint.
pub fn scan(file: &str, source: &str) -> Result<Vec<Finding>, String> {
    let kind = SourceType::from_path(file).map_err(|_| "Unsupported file type")?;
    let arena = Allocator::default();
    let parsed = Parser::new(&arena, source, kind)
        .with_options(ParseOptions {
            parse_regular_expression: true,
            ..Default::default()
        })
        .parse();
    if let Some(error) = parsed.diagnostics.first() {
        return Err(error.to_string());
    }
    let program = parsed.program;
    let semantic = SemanticBuilder::new()
        .with_build_nodes(true)
        .build(&program)
        .semantic;
    let mut hits = Vec::new();
    let mut calls = calls::Checks::new(&semantic);
    for node in semantic.nodes().iter() {
        match node.kind() {
            AstKind::RegExpLiteral(literal) => {
                if let Some(ast) = &literal.regex.pattern.pattern {
                    regex::inspect(&semantic, node.id(), ast, literal.regex.flags, &mut hits);
                }
            }
            AstKind::CallExpression(c)
                if c.callee.is_specific_id("RegExp")
                    && c.callee.is_global_reference(semantic.scoping()) =>
            {
                regex::constructor(&semantic, node.id(), &c.arguments, &mut hits)
            }
            AstKind::NewExpression(c)
                if c.callee.is_specific_id("RegExp")
                    && c.callee.is_global_reference(semantic.scoping()) =>
            {
                regex::constructor(&semantic, node.id(), &c.arguments, &mut hits)
            }
            _ => calls.visit(node, &mut hits),
        }
    }
    if hits.is_empty() {
        return Ok(vec![]);
    }
    hits.sort_unstable();
    let mut events = hits.into_iter().peekable();
    let mut comments = program
        .comments
        .iter()
        .filter(|c| {
            let text = c.content_span().source_text(source).trim_start();
            text.strip_prefix("NOSONAR")
                .is_some_and(|s| !s.starts_with(|ch: char| ch.is_ascii_alphanumeric() || ch == '_'))
        })
        .peekable();
    let mut result = Vec::new();
    let (mut line, mut column, mut cr) = (1, 1, false);
    let mut suppressed = false;
    let mut start = 0;
    for (offset, ch) in source.char_indices() {
        if comments
            .next_if(|c| c.span.start as usize == offset)
            .is_some()
        {
            suppressed = true;
        }
        while let Some((_, rule, message)) = events.next_if(|e| e.0 as usize == offset) {
            result.push(Finding {
                rule,
                message,
                line,
                column,
            });
        }
        if matches!(ch, '\r' | '\n' | '\u{2028}' | '\u{2029}') {
            if suppressed {
                result.truncate(start);
            }
            start = result.len();
            suppressed = false;
            line += usize::from(!cr || ch != '\n');
            column = 1;
        } else {
            column += ch.len_utf16();
        }
        cr = ch == '\r';
    }
    if suppressed {
        result.truncate(start);
    }
    Ok(result)
}
