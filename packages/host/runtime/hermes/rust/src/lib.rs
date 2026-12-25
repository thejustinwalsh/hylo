//! Everything of an app that is in Rust, as one static library: wgpu-native and Blitz
//! on one wgpu (host/one-wgpu), and Web Audio (../audio). One library has one copy of
//! Rust's standard library, and link-time optimization sees all of it.
extern crate hylo_audio;
extern crate hylo_one_wgpu;
