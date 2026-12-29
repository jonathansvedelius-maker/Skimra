//! WebAssembly exports for the browser page in `try/`.
//!
//! This file is only compiled for `wasm32-unknown-unknown` and is left out of
//! the native `skimra` binary. It holds the crate's only unsafe code: the
//! `#[unsafe(no_mangle)]` attributes that export three C ABI functions to
//! JavaScript. Both buffers stay owned by Rust, so JavaScript never allocates
//! or frees Rust memory directly.

use std::cell::RefCell;

use crate::{compile, contract, diag};

// WebAssembly runs on one thread, so thread-local buffers avoid `static mut`.
thread_local! {
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Resizes the input buffer to `len` bytes and returns its pointer in linear
/// memory. JavaScript copies UTF-8 source bytes here before calling `check`.
#[unsafe(no_mangle)]
pub extern "C" fn input_ptr(len: usize) -> *mut u8 {
    INPUT.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.resize(len, 0);
        buf.as_mut_ptr()
    })
}

/// Returns the pointer to the UTF-8 JSON written by the last `check` call.
#[unsafe(no_mangle)]
pub extern "C" fn output_ptr() -> *const u8 {
    OUTPUT.with(|cell| cell.borrow().as_ptr())
}

/// Checks the UTF-8 source in the input buffer, writes JSON to the output
/// buffer, and returns the output byte length.
#[unsafe(no_mangle)]
pub extern "C" fn check() -> usize {
    let json = INPUT.with(|cell| {
        let buf = cell.borrow();
        let Ok(source) = std::str::from_utf8(&buf) else {
            return "{\"ok\":false,\"errors\":[],\"contract\":null}".into();
        };
        match compile(source) {
            Ok(program) => format!(
                "{{\"ok\":true,\"errors\":[],\"contract\":{}}}",
                contract::json(&program)
            ),
            Err(diags) => format!(
                "{{\"ok\":false,\"errors\":{},\"contract\":null}}",
                diag::json_list(&diags, source)
            ),
        }
    });
    OUTPUT.with(|cell| {
        let mut buf = cell.borrow_mut();
        buf.clear();
        buf.extend_from_slice(json.as_bytes());
        buf.len()
    })
}
