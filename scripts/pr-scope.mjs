import { execFileSync } from "node:child_process";

const prosePaths = new Set([
    "CHANGELOG.md",
    "CODE_OF_CONDUCT.md",
    "CONTRIBUTING.md",
    "README.md",
    "SECURITY.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    ".github/ISSUE_TEMPLATE/bug_report.md",
    ".github/ISSUE_TEMPLATE/feature_request.md",
]);

function git(...args) {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function linguistOnly(oid) {
    return git("cat-file", "blob", oid)
        .split(/\r?\n/u)
        .every((line) => {
            if (/[^\t\x20-\x7e]/u.test(line)) return false;
            const text = line.trim();
            return (
                text === "" ||
                line.startsWith("#") ||
                /^[a-zA-Z0-9_./*?!-]+[ \t]+(?:[!-]?linguist-detectable|linguist-detectable=(?:true|false))$/u.test(
                    text,
                )
            );
        });
}

function classify(base, head) {
    // GitHub's PR checkout is a merge of the advertised base and head. Verify
    // both parents before looking at the changes that would reach the base.
    const [, first, second, extra] = git("rev-list", "--parents", "-n", "1", "HEAD")
        .trim()
        .split(" ");
    if (!first || !second || extra || base !== first || head !== second) return "full";

    const entries = git(
        "diff",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
        first,
        "HEAD",
        "--",
    ).split("\0");
    if (entries.pop() !== "" || entries.length === 0 || entries.length % 2) return "full";

    let prose = false;
    for (let index = 0; index < entries.length; index += 2) {
        const [oldMode, newMode, oldOid, newOid, status] = entries[index].slice(1).split(" ");
        const path = entries[index + 1];
        if (![oldMode, newMode].every((mode) => mode === "100644" || mode === "000000")) {
            return "full";
        }
        if (prosePaths.has(path) && ["A", "D", "M"].includes(status)) {
            prose = true;
        } else if (
            path !== ".gitattributes" ||
            status !== "M" ||
            !linguistOnly(oldOid) ||
            !linguistOnly(newOid)
        ) {
            return "full";
        }
    }
    return prose ? "docs" : "metadata";
}

const [, , base, head] = process.argv;
try {
    console.log(classify(base, head));
} catch {
    console.error("Could not read the pull request diff. Running the full checks.");
    console.log("full");
}
