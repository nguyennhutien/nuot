#!/bin/bash
set -euo pipefail

cd "$SRC/nuot/engine"
cargo metadata --locked --manifest-path fuzz/Cargo.toml --format-version 1 > /dev/null
cargo fuzz build -O --debug-assertions scan
cp fuzz/target/x86_64-unknown-linux-gnu/release/scan "$OUT/scan"
python3 ../.clusterfuzzlite/seeds.py "$OUT/scan_seed_corpus.zip"
