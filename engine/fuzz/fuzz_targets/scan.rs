#![no_main]
//! Feed arbitrary source to `scan`, the entry point both the addon and the Wasm
//! module call for every file Nuot reads. A panic, a stack overflow or a
//! different answer for the same input is a finding. Nesting is not filtered:
//! the engine bounds it itself and must return an error, never crash.

use libfuzzer_sys::fuzz_target;
use nuot_patterns::scan;

/// The extensions the CLI hands to the engine; the first byte picks one.
const FILES: [&str; 8] = [
    "a.js", "a.mjs", "a.cjs", "a.jsx", "a.ts", "a.mts", "a.cts", "a.tsx",
];

fuzz_target!(|data: &[u8]| {
    let Some((&pick, rest)) = data.split_first() else {
        return;
    };
    // The CLI reads UTF-8 and substitutes invalid byte sequences.
    let source = String::from_utf8_lossy(rest);
    // Bit 3 selects declaration mode for the three TypeScript extensions
    // that support it. Existing .mts (0x75) and .tsx (0x07) seeds stay valid.
    let file = match pick % 16 {
        12 => "a.d.ts",
        13 => "a.d.mts",
        14 => "a.d.cts",
        _ => FILES[usize::from(pick) % FILES.len()],
    };
    assert_eq!(scan(file, &source), scan(file, &source));
});
