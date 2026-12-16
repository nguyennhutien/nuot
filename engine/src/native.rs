//! Node-API boundary. Both artifacts return the same serialized Result.
//! Per module this adds O(n + k) for n input bytes and k diagnostics.
use napi_derive::napi;

#[napi(catch_unwind)]
pub fn analyze(file: String, source: String) -> String {
    serde_json::to_string(&super::scan(&file, &source)).expect("diagnostics serialize to JSON")
}
