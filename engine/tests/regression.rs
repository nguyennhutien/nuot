use nuot_patterns::scan;
use std::collections::BTreeMap;

#[test]
fn cases() {
    let groups: BTreeMap<String, Vec<(String, usize)>> =
        serde_json::from_str(include_str!("../../test/patterns.json")).unwrap();
    for (id, cases) in groups {
        for (source, count) in cases {
            let result = scan("case.tsx", &source).unwrap();
            assert_eq!(result.len(), count, "{source} {result:?}");
            assert!(
                result.iter().all(|finding| finding.rule == id),
                "{result:?}"
            );
        }
    }
}

#[test]
fn scale_and_determinism() {
    for size in [1, 100, 10_000] {
        let source = format!(
            "// {}\n{}",
            "🦀".repeat(size),
            "let_dummy(/<script>/);\n".repeat(size)
        );
        let first = scan("item.js", &source).unwrap();
        assert_eq!(first.len(), size);
        assert_eq!(first, scan("item.js", &source).unwrap());
        assert_eq!(first.last().unwrap().line, size + 1);
    }
    assert!(scan("bad.ts", "const =").is_err());
    assert!(scan("empty.js", "").unwrap().is_empty());
}

// Changing an import style or path spelling must preserve the decision.
// Only an existence probe followed by a plain read gets the exception.
#[test]
fn file_check_matrix() {
    for probe in ["exists", "access", "stat", "lstat"] {
        for op in [
            "readFile",
            "open",
            "writeFile",
            "appendFile",
            "unlink",
            "truncate",
        ] {
            for path in ["file", "'report'"] {
                for used in [path, "different"] {
                    let report = path == used && (probe, op) != ("exists", "readFile");
                    let sync = format!("fs.{probe}Sync({path}); fs.{op}Sync({used});");
                    let variants = [
                        format!("import * as fs from 'node:fs'; {sync}"),
                        format!("const fs = require('fs'); {sync}"),
                        format!(
                            "import {{ {probe}Sync as test, {op} as apply }} from 'fs'; test({path}); apply({used});"
                        ),
                        format!(
                            "import fs from 'fs'; fs.{probe}Sync({path}); fs.promises.{op}({used});"
                        ),
                    ];
                    for source in variants {
                        let found = scan("case.ts", &source).unwrap();
                        assert_eq!(found.len(), usize::from(report), "{source}");
                        assert!(found.iter().all(|f| f.rule == "no-file-check-before-use"));
                    }
                }
            }
        }
    }
}
