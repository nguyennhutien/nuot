//! Synchronous, single-owner buffer. JS writes "filename\\0source" into the
//! reserved bytes, then copies the UTF-8 JSON response before the next call.
//! No guest allocation is freed or reconstructed from a caller-provided pointer.
use std::cell::RefCell;
thread_local! { static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) }; }

#[unsafe(no_mangle)]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|buffer| {
        buffer.resize(len, 0);
        buffer.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn analyze() -> *const u8 {
    BUFFER.with_borrow_mut(|buffer| {
        let result = match str::from_utf8(buffer).ok().and_then(|s| s.split_once('\0')) {
            Some((file, source)) => super::scan(file, source),
            None => Err("Invalid scan request".into()),
        };
        buffer.clear();
        serde_json::to_writer(&mut *buffer, &result).expect("writing into a Vec");
        buffer.as_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn result_len() -> usize {
    BUFFER.with_borrow(Vec::len)
}
