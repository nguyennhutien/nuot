import json
from pathlib import Path
import sys
from zipfile import ZipFile

fixtures = Path(__file__).resolve().parents[1] / "test"
groups = json.loads((fixtures / "patterns.json").read_text(encoding="utf-8"))
with ZipFile(sys.argv[1], "w") as corpus:
    # The first byte selects .tsx in scan.rs, as in the Rust regression tests.
    for rule, cases in groups.items():
        for index, (source, _) in enumerate(cases):
            corpus.writestr(f"{rule}-{index}", b"\x07" + source.encode())
    # The original .mts regression already includes its selector byte.
    mts = json.loads((fixtures / "ambiguous-typescript.json").read_text(encoding="utf-8"))
    tsx = json.loads((fixtures / "ambiguous-tsx.json").read_text(encoding="utf-8"))
    corpus.writestr("ambiguous-mts", mts.encode())
    corpus.writestr("ambiguous-tsx", b"\x07" + tsx.encode())
