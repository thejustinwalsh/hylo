//! Resource ownership and asynchronous completion primitives for the native GPU host.

pub mod completions;
pub mod handles;

#[cfg(all(feature = "metal", target_os = "macos"))]
#[allow(unsafe_code)]
pub mod metal;

#[cfg(all(feature = "metal", not(target_os = "macos")))]
compile_error!("hylo-gpu's Metal ABI is only available on macOS");
