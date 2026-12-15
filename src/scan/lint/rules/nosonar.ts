import type { Rule } from "eslint";

/** The rule id nuot reads suppressed lines from; never printed as a finding. */
export const nosonarRule = "nuot/nosonar";

/** A comment whose text starts with the marker, as in `// NOSONAR: reason`. */
const marker = /^\s*NOSONAR\b/;

/**
 * Reports the start line of each `NOSONAR` comment, so suppression is read from
 * the comments the parser found and never from line text: a string holding the
 * word is not a comment. Linear in the number of comments.
 */
export const nosonar: Rule.RuleModule = {
    meta: {
        type: "suggestion",
        schema: [],
        docs: { description: "Mark the lines a NOSONAR comment suppresses." },
    },
    create(context) {
        return {
            Program() {
                for (const comment of context.sourceCode.getAllComments()) {
                    if (comment.loc && marker.test(comment.value)) {
                        context.report({ loc: comment.loc.start, message: "NOSONAR" });
                    }
                }
            },
        };
    },
};
