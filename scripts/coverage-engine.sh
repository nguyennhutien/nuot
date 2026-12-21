#!/usr/bin/env bash
# Line coverage of engine/src for scripts/patch-coverage.ts, from two runs:
# `cargo test`, and the CLI tests against a native binding built with
# instrumentation, since those are what reach the depth limits and the Node-API
# boundary. Writes coverage/rust.lcov and coverage/rust-native.lcov.
#
# Needs cargo-llvm-cov (`cargo install cargo-llvm-cov --locked --version 0.9.2`)
# and the llvm-tools component, which rust-toolchain.toml installs.
set -euo pipefail

if ! cargo llvm-cov --version > /dev/null 2>&1; then
    echo "cargo-llvm-cov is missing: cargo install cargo-llvm-cov --locked --version 0.9.2" >&2
    exit 2
fi

key=$(node --input-type=module --eval 'import { hostKey } from "./src/scan/native.ts"; console.log(hostKey());')
mkdir -p coverage

(
    # A separate target directory keeps instrumented objects out of the build
    # that `pnpm pack` ships, and makes cargo rebuild with the coverage flags.
    export CARGO_TARGET_DIR="$PWD/engine/target/coverage"
    cd engine
    eval "$(cargo llvm-cov show-env --sh)"
    cargo llvm-cov clean --workspace
    cargo test --locked
    cd ..
    node scripts/build-engine.ts "$key"
    NUOT_ENGINE=native node --test "test/**/*.test.ts"
    cd engine
    cargo llvm-cov report --lcov --output-path ../coverage/rust.lcov
    cargo llvm-cov report --profile native --lcov --output-path ../coverage/rust-native.lcov
)

# Put the uninstrumented binding back in dist/ for anything run after this.
node scripts/build-engine.ts "$key"
