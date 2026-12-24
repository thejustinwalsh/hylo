//! A C interface on the Rust crate under node-web-audio-api, with the nodes that
//! match-3d uses. A proof, so it has no reuse of handles, no events and no decoder.
use std::slice;
use web_audio_api::context::{
    AudioContext, AudioContextOptions, BaseAudioContext, OfflineAudioContext,
};
use web_audio_api::node::*;
use web_audio_api::{AudioBuffer, AudioParam};

pub enum Context {
    Offline(OfflineAudioContext),
    Live(AudioContext),
}
pub enum Node {
    Destination(AudioDestinationNode),
    Gain(GainNode),
    Oscillator(OscillatorNode),
    Source(AudioBufferSourceNode),
    Filter(BiquadFilterNode),
    Delay(DelayNode),
    Param(AudioParam),
}
impl Node {
    fn node(&self) -> &dyn AudioNode {
        match self {
            Node::Destination(n) => n,
            Node::Gain(n) => n,
            Node::Oscillator(n) => n,
            Node::Source(n) => n,
            Node::Filter(n) => n,
            Node::Delay(n) => n,
            Node::Param(n) => n,
        }
    }
}
fn give<T>(value: T) -> *mut T {
    Box::into_raw(Box::new(value))
}

#[no_mangle]
pub extern "C" fn hylo_audio_offline(channels: u32, length: u32, rate: f64) -> *mut Context {
    give(Context::Offline(OfflineAudioContext::new(
        channels as usize,
        length as usize,
        rate as f32,
    )))
}
/// A live context whose sound goes nowhere. The proof has no other kind.
#[no_mangle]
pub extern "C" fn hylo_audio_silent() -> *mut Context {
    give(Context::Live(AudioContext::new(AudioContextOptions {
        sink_id: "none".into(),
        ..Default::default()
    })))
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_time(context: *const Context) -> f64 {
    match &*context {
        Context::Offline(c) => c.current_time(),
        Context::Live(c) => c.current_time(),
    }
}
fn create<C: BaseAudioContext>(context: &C, kind: u32, value: f64) -> Node {
    match kind {
        0 => Node::Destination(context.destination()),
        1 => Node::Gain(context.create_gain()),
        2 => Node::Oscillator(context.create_oscillator()),
        3 => Node::Source(context.create_buffer_source()),
        4 => Node::Filter(context.create_biquad_filter()),
        _ => Node::Delay(context.create_delay(value)),
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_node(context: *const Context, kind: u32, value: f64) -> *mut Node {
    give(match &*context {
        Context::Offline(c) => create(c, kind, value),
        Context::Live(c) => create(c, kind, value),
    })
}
/// The parameters of a node by number, or null.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_param(node: *const Node, index: u32) -> *mut Node {
    let param = match (&*node, index) {
        (Node::Gain(n), 0) => n.gain(),
        (Node::Delay(n), 0) => n.delay_time(),
        (Node::Oscillator(n), 0) => n.frequency(),
        (Node::Oscillator(n), 1) => n.detune(),
        (Node::Source(n), 0) => n.playback_rate(),
        (Node::Source(n), 1) => n.detune(),
        (Node::Filter(n), 0) => n.frequency(),
        (Node::Filter(n), 1) => n.detune(),
        (Node::Filter(n), 2) => n.q(),
        (Node::Filter(n), 3) => n.gain(),
        _ => return std::ptr::null_mut(),
    };
    give(Node::Param(param.clone()))
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_value(param: *const Node) -> f64 {
    match &*param {
        Node::Param(p) => p.value() as f64,
        _ => f64::NAN,
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_change(param: *const Node, how: u32, value: f64, time: f64, constant: f64) {
    let Node::Param(param) = &*param else { return };
    let value = value as f32;
    match how {
        0 => param.set_value(value),
        1 => param.set_value_at_time(value, time),
        2 => param.linear_ramp_to_value_at_time(value, time),
        3 => param.exponential_ramp_to_value_at_time(value, time),
        4 => param.set_target_at_time(value, time, constant),
        _ => param.cancel_scheduled_values(time),
    };
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_connect(from: *const Node, to: *const Node) {
    (*from).node().connect((*to).node());
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_type(node: *mut Node, kind: u32) {
    match &mut *node {
        Node::Oscillator(n) => n.set_type(match kind {
            0 => OscillatorType::Sine,
            1 => OscillatorType::Square,
            2 => OscillatorType::Sawtooth,
            _ => OscillatorType::Triangle,
        }),
        Node::Filter(n) => n.set_type(match kind {
            0 => BiquadFilterType::Lowpass,
            1 => BiquadFilterType::Highpass,
            2 => BiquadFilterType::Bandpass,
            3 => BiquadFilterType::Lowshelf,
            4 => BiquadFilterType::Highshelf,
            5 => BiquadFilterType::Peaking,
            6 => BiquadFilterType::Notch,
            _ => BiquadFilterType::Allpass,
        }),
        _ => {}
    }
}
/// `samples` has one channel after the other.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_buffer(node: *mut Node, samples: *const f32, channels: u32, length: u32, rate: f64, repeat: u32) {
    if let Node::Source(source) = &mut *node {
        let data = slice::from_raw_parts(samples, (channels * length) as usize);
        let channels = data.chunks(length as usize).map(<[f32]>::to_vec).collect();
        source.set_buffer(AudioBuffer::from(channels, rate as f32));
        source.set_loop(repeat != 0);
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_start(node: *mut Node, when: f64) {
    match &mut *node {
        Node::Oscillator(n) => n.start_at(when),
        Node::Source(n) => n.start_at(when),
        _ => {}
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_stop(node: *mut Node, when: f64) {
    match &mut *node {
        Node::Oscillator(n) => n.stop_at(when),
        Node::Source(n) => n.stop_at(when),
        _ => {}
    }
}
/// Renders an offline context into `samples`, one channel after the other.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_render(context: *mut Context, samples: *mut f32) -> u32 {
    let Context::Offline(context) = &mut *context else { return 0 };
    let buffer = context.start_rendering_sync();
    let (channels, length) = (buffer.number_of_channels(), buffer.length());
    let out = slice::from_raw_parts_mut(samples, channels * length);
    for (channel, part) in out.chunks_mut(length).enumerate() {
        part.copy_from_slice(buffer.get_channel_data(channel));
    }
    1
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_free_node(node: *mut Node) {
    drop(Box::from_raw(node));
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_free(context: *mut Context) {
    let context = Box::from_raw(context);
    if let Context::Live(live) = &*context {
        live.close_sync();
    }
}
