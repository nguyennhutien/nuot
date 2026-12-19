use super::Hit;
use oxc_allocator::Allocator;
use oxc_ast::{
    AstKind,
    ast::{Argument, BindingPattern, Expression, RegExpFlags},
};
use oxc_regular_expression::ast::{
    BoundaryAssertionKind, CharacterClassContents, CharacterClassContentsKind,
    CharacterClassEscapeKind, Term,
};
use oxc_regular_expression::{LiteralParser, Options, ast::Pattern};
use oxc_semantic::{NodeId, Semantic};
use oxc_span::GetSpan;

pub fn constructor(sem: &Semantic, id: NodeId, args: &[Argument], hits: &mut Vec<Hit>) {
    let (pattern, flags) = match args {
        [Argument::StringLiteral(pattern)] => (pattern, Some("")),
        [
            Argument::StringLiteral(pattern),
            Argument::StringLiteral(flags),
        ] => (pattern, flags.value.as_str()),
        _ => return,
    };
    let (Some(pattern), Some(flags)) = (pattern.value.as_str(), flags) else {
        return;
    };
    let arena = Allocator::default();
    if let Ok(ast) = LiteralParser::new(&arena, pattern, Some(flags), Options::default()).parse() {
        inspect(
            sem,
            id,
            &ast,
            flags
                .chars()
                .filter_map(|c| RegExpFlags::try_from(c).ok())
                .collect(),
            hits,
        );
    }
}

/// Inspect the regex AST without executing it. For n terms and r references
/// to the match result, this takes O(n + r) time and O(n) extra space.
pub fn inspect(
    sem: &Semantic,
    id: NodeId,
    pattern: &Pattern,
    flags: RegExpFlags,
    hits: &mut Vec<Hit>,
) {
    let start = sem.nodes().get_node(id).kind().span().start;
    let branches = &pattern.body.body;
    if branches
        .iter()
        .any(|branch| incomplete(&branch.body, flags.contains(RegExpFlags::I)))
    {
        let captures = capture_count(pattern);
        if captures > 0 && !flags.contains(RegExpFlags::G) && extracts_capture(sem, id, captures) {
            hits.push((start, "review-html-extraction",
                "This capture reads a specific HTML spelling. Check whether the input format is fixed."));
        } else {
            hits.push((
                start,
                "no-incomplete-html-tag-filter",
                "This tag filter misses HTML spellings. Use an HTML parser for tag checks.",
            ));
        }
    }
    if branches.iter().any(|branch| expensive(&branch.body, flags)) {
        hits.push((start, "no-superlinear-regex",
            "This expression can repeat work on long input. Bound the repetition or split the input first."));
    }
}

fn capture_count(pattern: &Pattern) -> usize {
    let mut count = 0;
    let mut pending = vec![&pattern.body];
    while let Some(body) = pending.pop() {
        for mut term in body.body.iter().flat_map(|branch| &branch.body) {
            if let Term::Quantifier(q) = term {
                term = &q.body;
            }
            match term {
                Term::CapturingGroup(group) => {
                    count += 1;
                    pending.push(&group.body);
                }
                Term::IgnoreGroup(group) => pending.push(&group.body),
                Term::LookAroundAssertion(assertion) => pending.push(&assertion.body),
                _ => {}
            }
        }
    }
    count
}

fn character(term: &Term) -> Option<char> {
    if let Term::Character(c) = term {
        char::from_u32(c.value)
    } else {
        None
    }
}

fn incomplete(terms: &[Term], insensitive: bool) -> bool {
    for (i, term) in terms.iter().enumerate() {
        if character(term) != Some('<') {
            continue;
        }
        let rest = &terms[i + 1..];
        let close = rest.first().and_then(character) == Some('/');
        let rest = &rest[usize::from(close)..];
        let name: String = rest
            .iter()
            .take(8)
            .map_while(character)
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-')
            .map(|c| c.to_ascii_lowercase())
            .collect();
        if !matches!(
            name.as_str(),
            "script" | "iframe" | "object" | "embed" | "style" | "img" | "svg" | "a"
        ) {
            continue;
        }
        if !insensitive {
            return true;
        }
        let mut end = &rest[name.len()..];
        if let Some(Term::Quantifier(q)) = end.first()
            && matches!(&q.body, Term::CharacterClassEscape(c) if c.kind == CharacterClassEscapeKind::S)
        {
            end = &end[1..];
        }
        if close && end.first().and_then(character) == Some('>') {
            return true;
        }
    }
    false
}

fn repeated<'a, 'b>(term: &'b Term<'a>) -> Option<&'b Term<'a>> {
    match term {
        Term::Quantifier(q) if q.max.is_none() => Some(&q.body),
        _ => None,
    }
}

fn group<'a, 'b>(term: &'b Term<'a>) -> Option<&'b [Term<'a>]> {
    let body = match term {
        Term::CapturingGroup(g) => &g.body.body,
        Term::IgnoreGroup(g) => &g.body.body,
        _ => return None,
    };
    (body.len() == 1).then(|| body[0].body.as_slice())
}

// A universal class always reaches the end on its first greedy run.
fn universal(atom: &Term) -> bool {
    let Term::CharacterClass(class) = atom else {
        return false;
    };
    if class.negative {
        return class.body.is_empty();
    }
    if class.kind != CharacterClassContentsKind::Union {
        return false;
    }
    let mut positive = 0;
    let mut negative = 0;
    for item in &class.body {
        if let CharacterClassContents::CharacterClassEscape(escape) = item {
            match escape.kind {
                CharacterClassEscapeKind::D => positive |= 1,
                CharacterClassEscapeKind::NegativeD => negative |= 1,
                CharacterClassEscapeKind::S => positive |= 2,
                CharacterClassEscapeKind::NegativeS => negative |= 2,
                CharacterClassEscapeKind::W => positive |= 4,
                CharacterClassEscapeKind::NegativeW => negative |= 4,
            }
        }
    }
    positive & negative != 0
}

fn expensive(terms: &[Term], flags: RegExpFlags) -> bool {
    let anchored_end = matches!(terms.last(), Some(Term::BoundaryAssertion(b)) if b.kind == BoundaryAssertionKind::End);
    if anchored_end
        && terms.windows(2).any(|pair| {
            let Some(atom) = repeated(&pair[0]) else {
                return false;
            };
            let nested = group(atom).is_some_and(|g| g.len() == 1 && repeated(&g[0]).is_some());
            nested
                || (character(atom).is_some()
                    && character(atom) == repeated(&pair[1]).and_then(character))
        })
    {
        return true;
    }
    if flags.contains(RegExpFlags::Y)
        || terms.len() < 2
        || matches!(terms[0], Term::BoundaryAssertion(_))
    {
        return false;
    }
    if let Some(atom) = repeated(&terms[0]) {
        // A search restarts inside the same run after a failed suffix.
        if anchored_end
            && terms.len() == 2
            && !universal(atom)
            && matches!(
                atom,
                Term::Character(_) | Term::CharacterClassEscape(_) | Term::CharacterClass(_)
            )
        {
            return true;
        }
        if let (Some(a), Some(b)) = (character(atom), character(&terms[1])) {
            return !a.eq_ignore_ascii_case(&b);
        }
    }
    // An optional query suffix can rescan the rest of a module id from
    // every extension when a line break prevents the final end assertion.
    if !anchored_end || flags.intersects(RegExpFlags::S | RegExpFlags::M) {
        return false;
    }
    let Term::Quantifier(q) = &terms[terms.len() - 2] else {
        return false;
    };
    q.min == 0
        && q.max == Some(1)
        && group(&q.body).is_some_and(|g| {
            g.len() == 2
                && character(&g[0]) == Some('?')
                && matches!(repeated(&g[1]), Some(Term::Dot(_)))
        })
}

// Non-global match()[n] reads capture n. With /g, indices select full matches.
// Follow one immutable binding by symbol so a shadowing name cannot downgrade a filter.
fn extracts_capture(sem: &Semantic, id: NodeId, captures: usize) -> bool {
    let nodes = sem.nodes();
    let AstKind::CallExpression(call) = nodes.parent_kind(id) else {
        return false;
    };
    if !call
        .callee
        .get_member_expr()
        .is_some_and(|m| m.static_property_name().is_some_and(|n| n == "match"))
        || call
            .arguments
            .first()
            .is_none_or(|a| a.span() != nodes.get_node(id).kind().span())
    {
        return false;
    }
    let reads_group = |value| {
        matches!(nodes.parent_kind(value), AstKind::ComputedMemberExpression(m)
            if m.object.span() == nodes.get_node(value).kind().span()
                && matches!(&m.expression, Expression::NumericLiteral(i)
                    if i.value >= 1.0 && i.value <= f64::from(u32::try_from(captures).unwrap_or(u32::MAX)) && i.value.fract() == 0.0))
    };
    let result = call.node_id.get();
    if reads_group(result) {
        return true;
    }
    let AstKind::VariableDeclarator(d) = nodes.parent_kind(result) else {
        return false;
    };
    let BindingPattern::BindingIdentifier(name) = &d.id else {
        return false;
    };
    let symbol = name.symbol_id();
    !sem.scoping().symbol_is_mutated(symbol)
        && sem
            .symbol_references(symbol)
            .any(|r| reads_group(r.node_id()))
}
