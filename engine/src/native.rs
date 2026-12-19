//! Node-API boundary. Both artifacts return the same serialized Result.
//! Per module this adds O(n + k) for n input bytes and k diagnostics.
use napi_derive::napi;

// Node calls it; a Rust test build registers no export, so nothing in the crate does.
#[cfg_attr(test, allow(dead_code))]
#[allow(
    clippy::needless_pass_by_value,
    reason = "Node-API converts a JavaScript string into an owned String"
)]
#[napi(catch_unwind)]
pub fn analyze(file: String, source: String) -> String {
    serde_json::to_string(&super::scan(&file, &source)).expect("diagnostics serialize to JSON")
}
