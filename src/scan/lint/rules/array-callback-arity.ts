import type { Rule } from "eslint";
import unicorn from "eslint-plugin-unicorn";
import ts from "typescript";

interface TypeServices {
    program?: ts.Program;
    esTreeNodeToTSNodeMap?: { get(node: object): ts.Node | undefined };
}

const candidateRule = "no-array-callback-reference";

// Unicorn selects candidates. For each candidate, walk its enclosing
// expression (n ancestors, O(n)) and examine the receiver's u union members
// and the callback's s signatures (O(u + s), excluding checker queries).
// This applies only to sources for which the parser provides a TS Program.
function iteratorReceiver(callback: ts.Node): ts.Expression | undefined {
    let argument = callback;
    let parent = argument.parent;
    while (
        parent &&
        ((ts.isConditionalExpression(parent) &&
            (parent.whenTrue === argument || parent.whenFalse === argument)) ||
            ts.isParenthesizedExpression(parent) ||
            ts.isAsExpression(parent) ||
            ts.isNonNullExpression(parent) ||
            ts.isSatisfiesExpression(parent) ||
            ts.isTypeAssertionExpression(parent))
    ) {
        argument = parent;
        parent = parent.parent;
    }
    if (
        parent &&
        ts.isCallExpression(parent) &&
        parent.arguments[0] === argument &&
        ts.isPropertyAccessExpression(parent.expression)
    ) {
        return parent.expression.expression;
    }
    return undefined;
}

function isIndexedArray(checker: ts.TypeChecker, receiver: ts.Expression): boolean {
    const type = checker.getTypeAtLocation(receiver);
    const constrained = checker.getBaseConstraintOfType(type) ?? type;
    const members = constrained.isUnion() ? constrained.types : [constrained];
    return members.every((member) => checker.isArrayType(member) || checker.isTupleType(member));
}

/**
 * Built from Unicorn's rule, which the consumer installs as a peer, so a Unicorn
 * major without it turns into a scan error (exit 2) once the rule is switched on.
 */
export function arrayCallbackArityFrom(candidates: Rule.RuleModule | undefined): Rule.RuleModule {
    return {
        meta: {
            ...candidates?.meta,
            docs: {
                description:
                    "Report callbacks that can receive unintended array iterator arguments.",
            },
        },
        create(context) {
            if (!candidates) {
                throw new Error(
                    `\`nuot/array-callback-arity\` needs \`unicorn/${candidateRule}\`, which the installed eslint-plugin-unicorn does not have.`,
                );
            }
            const services: TypeServices = context.sourceCode.parserServices;
            const { program, esTreeNodeToTSNodeMap } = services;
            if (!program || !esTreeNodeToTSNodeMap) return {};

            const checker = program.getTypeChecker();
            const filteredContext: Rule.RuleContext = Object.create(context, {
                report: {
                    value(diagnostic: Rule.ReportDescriptor) {
                        if (!("node" in diagnostic)) return;
                        const callback = esTreeNodeToTSNodeMap.get(diagnostic.node);
                        if (!callback) return;
                        const receiver = iteratorReceiver(callback);
                        if (!receiver || !isIndexedArray(checker, receiver)) return;

                        const signatures = checker.getTypeAtLocation(callback).getCallSignatures();
                        if (
                            signatures.length === 0 ||
                            signatures.some((signature) => signature.parameters.length > 1)
                        ) {
                            context.report(diagnostic);
                        }
                    },
                },
            });
            return candidates.create(filteredContext);
        },
    };
}

export const arrayCallbackArity = arrayCallbackArityFrom(
    unicorn.rules?.[candidateRule] as Rule.RuleModule | undefined,
);
