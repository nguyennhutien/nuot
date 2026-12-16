//! Track literal fragments in source order, across holes in templates and
//! concatenations. Each fragment takes linear time and constant extra space.
#[derive(Clone, Copy, Default, PartialEq)]
pub(super) enum Context {
    #[default]
    Text,
    Tag,
    Script,
}

impl Context {
    pub(super) fn consume(&mut self, text: &str) {
        let mut fragments = text.split('<');
        let head = fragments.next().unwrap_or_default();
        if *self == Self::Tag && head.contains('>') {
            *self = Self::Text;
        }
        for fragment in fragments {
            if *self == Self::Script {
                if fragment.strip_prefix('/').is_some_and(script_tag) {
                    *self = Self::Text;
                }
            } else if script_tag(fragment) {
                *self = Self::Script;
            } else if fragment.starts_with(|c: char| c.is_ascii_alphabetic())
                && !fragment.contains('>')
            {
                *self = Self::Tag;
            } else {
                *self = Self::Text;
            }
        }
    }

    pub(super) fn diagnostic(self, prefix: &str) -> Option<(&'static str, &'static str)> {
        let prefix = prefix.trim_end();
        let jsx = self == Self::Tag
            && prefix
                .strip_suffix('{')
                .is_some_and(|s| s.trim_end().ends_with('='));
        if self == Self::Script || jsx {
            Some((
                "no-unsafe-code-interpolation",
                "Raw JSON enters a script element or JSX attribute. Encode it for that context.",
            ))
        } else if declaration(prefix) {
            Some((
                "review-generated-json",
                "Check where this generated declaration is used. Inline HTML needs its own encoding.",
            ))
        } else {
            None
        }
    }
}

fn script_tag(name: &str) -> bool {
    name.get(..6)
        .is_some_and(|x| x.eq_ignore_ascii_case("script"))
        && name
            .as_bytes()
            .get(6)
            .is_some_and(|c| c.is_ascii_whitespace() || matches!(c, b'>' | b'/'))
}

// A standalone JS/TS initializer is a review candidate. Comparisons and compound
// assignments later in the expression do not introduce a declaration.
fn declaration(prefix: &str) -> bool {
    let stmt = prefix.rsplit(';').next().unwrap_or_default().trim();
    if stmt.ends_with("export default") {
        return true;
    }
    let Some(lhs) = stmt.strip_suffix('=') else {
        return false;
    };
    !lhs.ends_with([
        '=', '!', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', '?',
    ]) && !lhs.contains('=')
        && lhs
            .split(|c: char| c.is_whitespace() || c == '>')
            .any(|w| matches!(w, "const" | "let" | "var"))
}
