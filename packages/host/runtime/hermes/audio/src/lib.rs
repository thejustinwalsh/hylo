//! C functions over the Rust crate web-audio-api, which node-web-audio-api uses on
//! the desktop. native.ts makes that package's native classes from them, so the
//! package's own JavaScript runs unchanged.
//!
//! The crate reports a wrong use as a panic whose text starts with the name of Web
//! Audio's error. Each function that can fail returns 0 or null then, and
//! `hylo_audio_error` has the text. Everything runs on the program's thread, except
//! decoding, rendering off line and what waits. Those put an event in a queue.
use futures::executor::block_on;
use futures::FutureExt;
use std::collections::VecDeque;
use std::future::Future;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use std::{ptr, slice, thread};
use web_audio_api::context::*;
use web_audio_api::node::*;
use web_audio_api::*;

/// The same code for both kinds of context.
macro_rules! with {
    ($context:expr, $name:ident => $code:expr) => {
        match $context {
            Context::Offline($name) => $code,
            Context::Live($name, _) => $code,
        }
    };
}

// Errors and events.

static ERROR: Mutex<String> = Mutex::new(String::new());

fn message(cause: Box<dyn std::any::Any + Send>) -> String {
    match cause.downcast::<String>() {
        Ok(text) => *text,
        Err(cause) => cause
            .downcast_ref::<&str>()
            .map_or("the audio library failed".into(), |text| text.to_string()),
    }
}
/// Runs `call`, and keeps the text of a panic for hylo_audio_error.
fn attempt<T>(call: impl FnOnce() -> T) -> Option<T> {
    catch_unwind(AssertUnwindSafe(call))
        .map_err(|cause| *ERROR.lock().unwrap() = message(cause))
        .ok()
}
fn done(call: impl FnOnce()) -> u32 {
    attempt(call).is_some() as u32
}
fn give<T>(value: T) -> *mut T {
    Box::into_raw(Box::new(value))
}
fn made<T>(call: impl FnOnce() -> T) -> *mut T {
    attempt(call).map_or(ptr::null_mut(), give)
}
fn copy_text(text: &str, out: *mut u8, room: u32) -> u32 {
    let length = text.len().min(room as usize);
    unsafe { ptr::copy_nonoverlapping(text.as_ptr(), out, length) };
    length as u32
}

enum What {
    /// The work with this id is done, with or without a buffer.
    Done(Option<AudioBuffer>),
    Failed(String),
    /// Something happened to the node or context with this id.
    Happened,
    /// A ScriptProcessorNode needs its next samples. The sender lets a context
    /// that renders off line wait for them.
    Process(AudioProcessingEvent, Option<SyncSender<()>>),
}
static EVENTS: Mutex<VecDeque<(f64, What)>> = Mutex::new(VecDeque::new());
/// The event that JavaScript is at.
static CURRENT: Mutex<Option<What>> = Mutex::new(None);

fn send(id: f64, what: What) {
    EVENTS.lock().unwrap().push_back((id, what));
}
fn finish(id: f64, call: impl FnOnce() -> Option<AudioBuffer>) {
    match catch_unwind(AssertUnwindSafe(call)) {
        Ok(buffer) => send(id, What::Done(buffer)),
        Err(cause) => send(id, What::Failed(message(cause))),
    }
}
/// Starts the work now, so that calls keep their order, and waits on a thread for
/// what is left of it.
fn wait(id: f64, work: impl Future<Output = ()> + Send + 'static) {
    let mut work: Pin<Box<dyn Future<Output = ()> + Send>> = Box::pin(work);
    match catch_unwind(AssertUnwindSafe(|| work.as_mut().now_or_never())) {
        Ok(Some(())) => send(id, What::Done(None)),
        Err(cause) => send(id, What::Failed(message(cause))),
        Ok(None) => {
            thread::spawn(move || {
                finish(id, || {
                    block_on(work);
                    None
                })
            });
        }
    }
}

/// Copies the text of the last error, and returns its length.
#[no_mangle]
pub extern "C" fn hylo_audio_error(out: *mut u8, room: u32) -> u32 {
    copy_text(&ERROR.lock().unwrap(), out, room)
}
/// Goes to the next event and writes its id. Returns 0 without one, 1 when work is
/// done, 2 when it failed (the text is the last error), 3 when something happened,
/// and 4 when a ScriptProcessorNode needs samples.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_next(id: *mut f64) -> u32 {
    let next = EVENTS.lock().unwrap().pop_front();
    let Some((from, what)) = next else {
        *CURRENT.lock().unwrap() = None;
        return 0;
    };
    *id = from;
    let kind = match &what {
        What::Done(_) => 1,
        What::Failed(text) => {
            *ERROR.lock().unwrap() = text.clone();
            2
        }
        What::Happened => 3,
        What::Process(..) => 4,
    };
    *CURRENT.lock().unwrap() = Some(what);
    kind
}
/// The buffer of the event, or null.
#[no_mangle]
pub extern "C" fn hylo_audio_result() -> *mut AudioBuffer {
    match &mut *CURRENT.lock().unwrap() {
        Some(What::Done(buffer)) => buffer.take().map_or(ptr::null_mut(), give),
        _ => ptr::null_mut(),
    }
}
/// Copies the input of a ScriptProcessorNode, one channel after the other.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_input(time: *mut f64, out: *mut f32) {
    if let Some(What::Process(event, _)) = &*CURRENT.lock().unwrap() {
        *time = event.playback_time;
        let input = &event.input_buffer;
        for channel in 0..input.number_of_channels() {
            read(input, channel, out.add(channel * input.length()));
        }
    }
}
/// Gives the output of a ScriptProcessorNode.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_output(samples: *const f32) {
    let current = CURRENT.lock().unwrap().take();
    if let Some(What::Process(mut event, waits)) = current {
        let output = &mut event.output_buffer;
        for channel in 0..output.number_of_channels() {
            write(output, channel, samples.add(channel * output.length()));
        }
        // Dropping the event sends its output.
        drop(event);
        if let Some(waits) = waits {
            let _ = waits.send(());
        }
    }
}

// Buffers.

unsafe fn read(buffer: &AudioBuffer, channel: usize, out: *mut f32) {
    let to = slice::from_raw_parts_mut(out, buffer.length());
    to.copy_from_slice(buffer.get_channel_data(channel));
}
unsafe fn write(buffer: &mut AudioBuffer, channel: usize, samples: *const f32) {
    let from = slice::from_raw_parts(samples, buffer.length());
    // Nodes that play the buffer share its memory until it changes.
    if buffer.get_channel_data(channel) != from {
        buffer.get_channel_data_mut(channel).copy_from_slice(from);
    }
}
#[no_mangle]
pub extern "C" fn hylo_audio_buffer(channels: u32, length: u32, rate: f64) -> *mut AudioBuffer {
    made(|| {
        AudioBuffer::new(AudioBufferOptions {
            number_of_channels: channels as usize,
            length: length as usize,
            sample_rate: rate as f32,
        })
    })
}
/// Writes the number of channels, the length and the rate.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_buffer_shape(buffer: *const AudioBuffer, out: *mut f64) {
    let buffer = &*buffer;
    *out = buffer.number_of_channels() as f64;
    *out.add(1) = buffer.length() as f64;
    *out.add(2) = buffer.sample_rate() as f64;
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_buffer_read(buffer: *const AudioBuffer, channel: u32, out: *mut f32) {
    read(&*buffer, channel as usize, out);
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_buffer_write(buffer: *mut AudioBuffer, channel: u32, samples: *const f32) {
    write(&mut *buffer, channel as usize, samples);
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_buffer_free(buffer: *mut AudioBuffer) {
    drop(Box::from_raw(buffer));
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_wave(
    context: *const Context,
    real: *const f32,
    reals: i32,
    imag: *const f32,
    imags: i32,
    raw: u32,
) -> *mut PeriodicWave {
    let list = |from: *const f32, count: i32| {
        (count >= 0).then(|| slice::from_raw_parts(from, count as usize).to_vec())
    };
    let options = PeriodicWaveOptions {
        real: list(real, reals),
        imag: list(imag, imags),
        disable_normalization: raw != 0,
    };
    made(|| with!(&*context, c => PeriodicWave::new(&**c, options)))
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_wave_free(wave: *mut PeriodicWave) {
    drop(Box::from_raw(wave));
}

// Contexts.

pub enum Context {
    Offline(Arc<OfflineAudioContext>),
    /// With whether it was suspended. The crate's resume starts the device again
    /// in a context that is only starting. Android refuses that, and the crate can
    /// then use the context no more. Games call resume at once.
    Live(Arc<AudioContext>, Arc<AtomicBool>),
}
/// Resolves when a context that is starting has started.
async fn started(context: &AudioContext) {
    // The first poll must not wait, because it is on the program's thread.
    futures::pending!();
    for _ in 0..5000 {
        if context.state() != AudioContextState::Suspended {
            return;
        }
        thread::sleep(Duration::from_millis(1));
    }
    panic!("InvalidStateError - The audio device did not start");
}

fn quiet() {
    // The text goes to JavaScript, which prints what nothing catches.
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| std::panic::set_hook(Box::new(|_| {})));
}
/// A context, with the id of its statechange events.
fn context(id: f64, make: impl FnOnce() -> Context) -> *mut Context {
    quiet();
    made(|| {
        let context = make();
        with!(&context, c => c.set_onstatechange(move |_| send(id, What::Happened)));
        context
    })
}
#[no_mangle]
pub extern "C" fn hylo_audio_offline(id: f64, channels: u32, length: u32, rate: f64) -> *mut Context {
    context(id, || {
        let made = OfflineAudioContext::new(channels as usize, length as usize, rate as f32);
        Context::Offline(Arc::new(made))
    })
}
/// `rate` is 0 for the device's. `hint` is seconds, or -1 for interactive, -2 for
/// balanced and -3 for playback. A silent context has a clock and no device.
#[no_mangle]
pub extern "C" fn hylo_audio_live(id: f64, rate: f64, hint: f64, silent: u32) -> *mut Context {
    context(id, || {
        let options = AudioContextOptions {
            sample_rate: (rate != 0.).then_some(rate as f32),
            latency_hint: match hint {
                h if h == -1. => AudioContextLatencyCategory::Interactive,
                h if h == -2. => AudioContextLatencyCategory::Balanced,
                h if h == -3. => AudioContextLatencyCategory::Playback,
                seconds => AudioContextLatencyCategory::Custom(seconds),
            },
            sink_id: if silent != 0 { "none" } else { "" }.into(),
            ..Default::default()
        };
        match AudioContext::try_new(options) {
            Ok(made) => Context::Live(Arc::new(made), Arc::default()),
            Err(error) => panic!("{error}"),
        }
    })
}
/// 0 the time, 1 the rate, 2 the state, 3 the render quantum, 4 the length of an
/// offline context, 5 and 6 the base and the output latency, then the playback
/// statistics.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_context_get(context: *const Context, what: u32) -> f64 {
    let context = &*context;
    match (what, context) {
        (0, _) => with!(context, c => c.current_time()),
        (1, _) => with!(context, c => c.sample_rate() as f64),
        (2, _) => match with!(context, c => c.state()) {
            AudioContextState::Suspended => 0.,
            AudioContextState::Running => 1.,
            AudioContextState::Closed => 2.,
        },
        (3, _) => with!(context, c => c.render_quantum_size() as f64),
        (4, Context::Offline(c)) => c.length() as f64,
        (5, Context::Live(c, _)) => c.base_latency(),
        (6, Context::Live(c, _)) => c.output_latency(),
        (7, Context::Live(c, _)) => c.playback_stats().underrun_duration(),
        (8, Context::Live(c, _)) => c.playback_stats().underrun_events() as f64,
        (9, Context::Live(c, _)) => c.playback_stats().total_duration(),
        (10, Context::Live(c, _)) => c.playback_stats().average_latency(),
        (11, Context::Live(c, _)) => c.playback_stats().minimum_latency(),
        (12, Context::Live(c, _)) => c.playback_stats().maximum_latency(),
        _ => f64::NAN,
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_reset_latency(context: *const Context) {
    if let Context::Live(c, _) = &*context {
        c.playback_stats().reset_latency();
    }
}
/// 0 resumes, 1 suspends (at `time` when it renders off line), 2 closes, and 3
/// renders. The event with `id` tells when it is done.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_do(context: *const Context, what: u32, time: f64, id: f64) {
    match (&*context, what) {
        (Context::Live(c, stopped), _) => {
            let c = c.clone();
            let was_stopped = match what {
                0 => stopped.swap(false, SeqCst),
                _ => stopped.swap(true, SeqCst),
            };
            wait(id, async move {
                match what {
                    0 if was_stopped => c.resume().await,
                    0 if c.state() == AudioContextState::Suspended => started(&c).await,
                    0 => {}
                    1 => c.suspend().await,
                    _ => c.close().await,
                }
            })
        }
        (Context::Offline(c), 3) => {
            let c = c.clone();
            thread::spawn(move || finish(id, || Some(block_on(c.start_rendering()))));
        }
        (Context::Offline(c), 0) => {
            let c = c.clone();
            wait(id, async move { c.resume().await })
        }
        (Context::Offline(c), _) => {
            let c = c.clone();
            wait(id, async move { c.suspend(time).await })
        }
    }
}
/// Stops the sound and the clock, or starts them, before it returns.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_pause(context: *const Context, pause: u32) -> u32 {
    let Context::Live(c, stopped) = &*context else { return 1 };
    done(|| {
        let was_stopped = stopped.swap(pause != 0, SeqCst);
        if pause != 0 {
            c.suspend_sync();
        } else if was_stopped {
            c.resume_sync();
        }
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_decode(context: *const Context, bytes: *const u8, length: f64, id: f64) {
    let bytes = slice::from_raw_parts(bytes, length as usize).to_vec();
    let base = with!(&*context, c => c.base().clone());
    thread::spawn(move || {
        finish(id, || {
            let buffer = base.decode_audio_data_sync(std::io::Cursor::new(bytes));
            Some(buffer.unwrap_or_else(|error| panic!("{error}")))
        })
    });
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_context_free(context: *mut Context) {
    drop(Box::from_raw(context));
}
/// Android's Java VM and activity, for cpal. Once, before the first live context.
#[cfg(target_os = "android")]
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_android(vm: *mut std::ffi::c_void, activity: *mut std::ffi::c_void) {
    ndk_context::initialize_android_context(vm, activity);
}

// Nodes.

pub enum Node {
    Destination(AudioDestinationNode),
    Listener(AudioListener),
    Param(AudioParam),
    Gain(GainNode),
    Oscillator(OscillatorNode),
    Source(AudioBufferSourceNode),
    Filter(BiquadFilterNode),
    Delay(DelayNode),
    Compressor(DynamicsCompressorNode),
    Analyser(AnalyserNode),
    Merger(ChannelMergerNode),
    Splitter(ChannelSplitterNode),
    Constant(ConstantSourceNode),
    Convolver(ConvolverNode),
    Iir(IIRFilterNode),
    Panner(PannerNode),
    Stereo(StereoPannerNode),
    Shaper(WaveShaperNode),
    Script(ScriptProcessorNode),
}
impl Node {
    fn node(&self) -> &dyn AudioNode {
        match self {
            Node::Destination(n) => n,
            Node::Listener(_) => panic!("the listener is not a node"),
            Node::Param(n) => n,
            Node::Gain(n) => n,
            Node::Oscillator(n) => n,
            Node::Source(n) => n,
            Node::Filter(n) => n,
            Node::Delay(n) => n,
            Node::Compressor(n) => n,
            Node::Analyser(n) => n,
            Node::Merger(n) => n,
            Node::Splitter(n) => n,
            Node::Constant(n) => n,
            Node::Convolver(n) => n,
            Node::Iir(n) => n,
            Node::Panner(n) => n,
            Node::Stereo(n) => n,
            Node::Shaper(n) => n,
            Node::Script(n) => n,
        }
    }
}
// Names are numbers here, in the order of the lists in native.ts.
fn mode(value: f64) -> ChannelCountMode {
    [ChannelCountMode::Max, ChannelCountMode::ClampedMax, ChannelCountMode::Explicit][value as usize]
}
fn interpretation(value: f64) -> ChannelInterpretation {
    [ChannelInterpretation::Speakers, ChannelInterpretation::Discrete][value as usize]
}
const WAVES: [OscillatorType; 5] = [
    OscillatorType::Sine,
    OscillatorType::Square,
    OscillatorType::Sawtooth,
    OscillatorType::Triangle,
    OscillatorType::Custom,
];
const FILTERS: [BiquadFilterType; 8] = [
    BiquadFilterType::Lowpass,
    BiquadFilterType::Highpass,
    BiquadFilterType::Bandpass,
    BiquadFilterType::Lowshelf,
    BiquadFilterType::Highshelf,
    BiquadFilterType::Peaking,
    BiquadFilterType::Notch,
    BiquadFilterType::Allpass,
];
const OVERSAMPLES: [OverSampleType; 3] =
    [OverSampleType::None, OverSampleType::X2, OverSampleType::X4];
const PANNINGS: [PanningModelType; 2] = [PanningModelType::EqualPower, PanningModelType::HRTF];
const DISTANCES: [DistanceModelType; 3] =
    [DistanceModelType::Linear, DistanceModelType::Inverse, DistanceModelType::Exponential];

fn index<T: PartialEq>(list: &[T], value: T) -> f64 {
    list.iter().position(|v| *v == value).unwrap() as f64
}

/// What a constructor of a node gets: numbers, up to two lists, and a buffer.
struct Init<'a> {
    /// The channel options first, NaN when the page gives none. Then the kind's own.
    n: &'a [f64],
    lists: [Option<&'a [f64]>; 2],
    buffer: Option<AudioBuffer>,
    wave: Option<PeriodicWave>,
    id: f64,
}
impl Init<'_> {
    fn number(&self, at: usize) -> f64 {
        self.n[at + 3]
    }
    fn small(&self, at: usize) -> f32 {
        self.number(at) as f32
    }
    fn channels(&self, defaults: AudioNodeOptions) -> AudioNodeOptions {
        let given = |at: usize| Some(self.n[at]).filter(|v| !v.is_nan());
        AudioNodeOptions {
            channel_count: given(0).map_or(defaults.channel_count, |v| v as usize),
            channel_count_mode: given(1).map_or(defaults.channel_count_mode, mode),
            channel_interpretation: given(2).map_or(defaults.channel_interpretation, interpretation),
        }
    }
}
fn node<C: BaseAudioContext>(context: &C, kind: u32, init: Init, offline: bool) -> Node {
    let n = |at| init.number(at);
    let f = |at| init.small(at);
    let id = init.id;
    macro_rules! channels {
        ($options:ty) => {
            init.channels(<$options>::default().audio_node_options)
        };
    }
    match kind {
        0 => Node::Destination(context.destination()),
        1 => Node::Listener(context.listener()),
        2 => Node::Gain(GainNode::new(
            context,
            GainOptions { gain: f(0), audio_node_options: channels!(GainOptions) },
        )),
        3 => {
            let options = OscillatorOptions {
                type_: WAVES[n(0) as usize],
                frequency: f(1),
                detune: f(2),
                audio_node_options: channels!(OscillatorOptions),
                periodic_wave: init.wave,
            };
            let made = OscillatorNode::new(context, options);
            made.set_onended(move |_| send(id, What::Happened));
            Node::Oscillator(made)
        }
        4 => {
            let options = AudioBufferSourceOptions {
                detune: f(0),
                loop_: n(1) != 0.,
                loop_start: n(2),
                loop_end: n(3),
                playback_rate: f(4),
                buffer: init.buffer,
            };
            let made = AudioBufferSourceNode::new(context, options);
            made.set_onended(move |_| send(id, What::Happened));
            Node::Source(made)
        }
        5 => Node::Filter(BiquadFilterNode::new(
            context,
            BiquadFilterOptions {
                type_: FILTERS[n(0) as usize],
                q: f(1),
                detune: f(2),
                frequency: f(3),
                gain: f(4),
                audio_node_options: channels!(BiquadFilterOptions),
            },
        )),
        6 => Node::Delay(DelayNode::new(
            context,
            DelayOptions {
                max_delay_time: n(0),
                delay_time: n(1),
                audio_node_options: channels!(DelayOptions),
            },
        )),
        7 => Node::Compressor(DynamicsCompressorNode::new(
            context,
            DynamicsCompressorOptions {
                attack: f(0),
                knee: f(1),
                ratio: f(2),
                release: f(3),
                threshold: f(4),
                audio_node_options: channels!(DynamicsCompressorOptions),
            },
        )),
        8 => Node::Analyser(AnalyserNode::new(
            context,
            AnalyserOptions {
                fft_size: n(0) as usize,
                max_decibels: n(1),
                min_decibels: n(2),
                smoothing_time_constant: n(3),
                audio_node_options: channels!(AnalyserOptions),
            },
        )),
        9 => Node::Merger(ChannelMergerNode::new(
            context,
            ChannelMergerOptions {
                number_of_inputs: n(0) as usize,
                audio_node_options: channels!(ChannelMergerOptions),
            },
        )),
        10 => Node::Splitter(ChannelSplitterNode::new(
            context,
            ChannelSplitterOptions {
                number_of_outputs: n(0) as usize,
                audio_node_options: channels!(ChannelSplitterOptions),
            },
        )),
        11 => {
            let made = ConstantSourceNode::new(context, ConstantSourceOptions { offset: f(0) });
            made.set_onended(move |_| send(id, What::Happened));
            Node::Constant(made)
        }
        12 => Node::Convolver(ConvolverNode::new(
            context,
            ConvolverOptions {
                disable_normalization: n(0) != 0.,
                audio_node_options: channels!(ConvolverOptions),
                buffer: init.buffer,
            },
        )),
        13 => {
            let list = |at: usize| init.lists[at].unwrap_or(&[]).to_vec();
            // The crate has no defaults for these options, so the ones of a gain.
            let options = IIRFilterOptions {
                audio_node_options: channels!(GainOptions),
                feedforward: list(0),
                feedback: list(1),
            };
            Node::Iir(IIRFilterNode::new(context, options))
        }
        14 => Node::Panner(PannerNode::new(
            context,
            PannerOptions {
                panning_model: PANNINGS[n(0) as usize],
                distance_model: DISTANCES[n(1) as usize],
                position_x: f(2),
                position_y: f(3),
                position_z: f(4),
                orientation_x: f(5),
                orientation_y: f(6),
                orientation_z: f(7),
                ref_distance: n(8),
                max_distance: n(9),
                rolloff_factor: n(10),
                cone_inner_angle: n(11),
                cone_outer_angle: n(12),
                cone_outer_gain: n(13),
                audio_node_options: channels!(PannerOptions),
            },
        )),
        15 => Node::Stereo(StereoPannerNode::new(
            context,
            StereoPannerOptions { pan: f(0), audio_node_options: channels!(StereoPannerOptions) },
        )),
        16 => Node::Shaper(WaveShaperNode::new(
            context,
            WaveShaperOptions {
                oversample: OVERSAMPLES[n(0) as usize],
                curve: init.lists[0].map(|list| list.iter().map(|v| *v as f32).collect()),
                audio_node_options: channels!(WaveShaperOptions),
            },
        )),
        _ => {
            let options = ScriptProcessorOptions {
                buffer_size: n(0) as usize,
                number_of_input_channels: n(1) as usize,
                number_of_output_channels: n(2) as usize,
            };
            let made = ScriptProcessorNode::new(context, options);
            made.set_onaudioprocess(move |event| {
                if offline {
                    let (sender, receiver) = sync_channel(1);
                    send(id, What::Process(event, Some(sender)));
                    let _ = receiver.recv();
                } else {
                    send(id, What::Process(event, None));
                }
            });
            Node::Script(made)
        }
    }
}
/// A list's count is -1 when the page gives none. The events of the node have `id`.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_node(
    context: *const Context,
    kind: u32,
    numbers: *const f64,
    count: u32,
    first: *const f64,
    firsts: i32,
    second: *const f64,
    seconds: i32,
    buffer: *const AudioBuffer,
    wave: *const PeriodicWave,
    id: f64,
) -> *mut Node {
    let list = |from: *const f64, count: i32| {
        (count >= 0).then(|| slice::from_raw_parts(from, count as usize))
    };
    let init = Init {
        n: slice::from_raw_parts(numbers, count as usize),
        lists: [list(first, firsts), list(second, seconds)],
        buffer: buffer.as_ref().cloned(),
        wave: wave.as_ref().cloned(),
        id,
    };
    made(|| match &*context {
        Context::Offline(c) => node(&**c, kind, init, true),
        Context::Live(c, _) => node(&**c, kind, init, false),
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_node_free(node: *mut Node) {
    // The crate lets a node finish what it plays.
    let _ = attempt(|| drop(Box::from_raw(node)));
}
/// The parameters of a node by number, or null.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_param(node: *const Node, index: u32) -> *mut Node {
    let param = match (&*node, index) {
        (Node::Gain(n), 0) => n.gain(),
        (Node::Delay(n), 0) => n.delay_time(),
        (Node::Constant(n), 0) => n.offset(),
        (Node::Stereo(n), 0) => n.pan(),
        (Node::Oscillator(n), 0) => n.frequency(),
        (Node::Oscillator(n), 1) => n.detune(),
        (Node::Source(n), 0) => n.playback_rate(),
        (Node::Source(n), 1) => n.detune(),
        (Node::Filter(n), 0) => n.frequency(),
        (Node::Filter(n), 1) => n.detune(),
        (Node::Filter(n), 2) => n.q(),
        (Node::Filter(n), 3) => n.gain(),
        (Node::Compressor(n), 0) => n.threshold(),
        (Node::Compressor(n), 1) => n.knee(),
        (Node::Compressor(n), 2) => n.ratio(),
        (Node::Compressor(n), 3) => n.attack(),
        (Node::Compressor(n), 4) => n.release(),
        (Node::Panner(n), 0) => n.position_x(),
        (Node::Panner(n), 1) => n.position_y(),
        (Node::Panner(n), 2) => n.position_z(),
        (Node::Panner(n), 3) => n.orientation_x(),
        (Node::Panner(n), 4) => n.orientation_y(),
        (Node::Panner(n), 5) => n.orientation_z(),
        (Node::Listener(n), 0) => n.position_x(),
        (Node::Listener(n), 1) => n.position_y(),
        (Node::Listener(n), 2) => n.position_z(),
        (Node::Listener(n), 3) => n.forward_x(),
        (Node::Listener(n), 4) => n.forward_y(),
        (Node::Listener(n), 5) => n.forward_z(),
        (Node::Listener(n), 6) => n.up_x(),
        (Node::Listener(n), 7) => n.up_y(),
        (Node::Listener(n), 8) => n.up_z(),
        _ => return ptr::null_mut(),
    };
    give(Node::Param(param.clone()))
}
/// 0 the value, 1 the default, 2 the least, 3 the most, 4 whether it is a-rate.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_param_get(param: *const Node, what: u32) -> f64 {
    let Node::Param(param) = &*param else { return f64::NAN };
    match what {
        0 => param.value() as f64,
        1 => param.default_value() as f64,
        2 => param.min_value() as f64,
        3 => param.max_value() as f64,
        _ => matches!(param.automation_rate(), AutomationRate::A) as u32 as f64,
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_param_set(param: *const Node, how: u32, value: f64, time: f64, constant: f64) -> u32 {
    let Node::Param(param) = &*param else { return 0 };
    let small = value as f32;
    done(|| {
        match how {
            0 => param.set_value(small),
            1 => param.set_value_at_time(small, time),
            2 => param.linear_ramp_to_value_at_time(small, time),
            3 => param.exponential_ramp_to_value_at_time(small, time),
            4 => param.set_target_at_time(small, time, constant),
            5 => param.cancel_scheduled_values(time),
            6 => param.cancel_and_hold_at_time(time),
            _ => {
                param.set_automation_rate(if value != 0. { AutomationRate::A } else { AutomationRate::K });
                param
            }
        };
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_param_curve(param: *const Node, values: *const f32, count: u32, start: f64, duration: f64) -> u32 {
    let Node::Param(param) = &*param else { return 0 };
    let values = slice::from_raw_parts(values, count as usize);
    done(|| {
        param.set_value_curve_at_time(values, start, duration);
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_connect(from: *const Node, to: *const Node, output: u32, input: u32) -> u32 {
    done(|| {
        (*from).node().connect_from_output_to_input((*to).node(), output as usize, input as usize);
    })
}
/// `to` can be null, and `output` and `input` are -1 when the page does not give them.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_disconnect(from: *const Node, to: *const Node, output: i32, input: i32) -> u32 {
    done(|| {
        let from = (*from).node();
        match (to.as_ref().map(Node::node), output, input) {
            (None, -1, _) => from.disconnect(),
            (None, output, _) => from.disconnect_output(output as usize),
            (Some(to), -1, _) => from.disconnect_dest(to),
            (Some(to), output, -1) => from.disconnect_dest_from_output(to, output as usize),
            (Some(to), output, input) => {
                from.disconnect_dest_from_output_to_input(to, output as usize, input as usize)
            }
        }
    })
}
/// The numbers of a node. native.ts has the names.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_get(node: *const Node, what: u32) -> f64 {
    let node = &*node;
    match (what, node) {
        (0, _) => node.node().number_of_inputs() as f64,
        (1, _) => node.node().number_of_outputs() as f64,
        (2, _) => node.node().channel_count() as f64,
        (3, _) => match node.node().channel_count_mode() {
            ChannelCountMode::Max => 0.,
            ChannelCountMode::ClampedMax => 1.,
            ChannelCountMode::Explicit => 2.,
        },
        (4, _) => match node.node().channel_interpretation() {
            ChannelInterpretation::Speakers => 0.,
            ChannelInterpretation::Discrete => 1.,
        },
        (5, Node::Destination(n)) => n.max_channel_count() as f64,
        (5, Node::Oscillator(n)) => index(&WAVES, n.type_()),
        (5, Node::Filter(n)) => index(&FILTERS, n.type_()),
        (5, Node::Shaper(n)) => index(&OVERSAMPLES, n.oversample()),
        (5, Node::Convolver(n)) => n.normalize() as u32 as f64,
        (5, Node::Compressor(n)) => n.reduction() as f64,
        (5, Node::Source(n)) => n.loop_() as u32 as f64,
        (6, Node::Source(n)) => n.loop_start(),
        (7, Node::Source(n)) => n.loop_end(),
        (5, Node::Analyser(n)) => n.fft_size() as f64,
        (6, Node::Analyser(n)) => n.min_decibels(),
        (7, Node::Analyser(n)) => n.max_decibels(),
        (8, Node::Analyser(n)) => n.smoothing_time_constant(),
        (5, Node::Panner(n)) => index(&PANNINGS, n.panning_model()),
        (6, Node::Panner(n)) => index(&DISTANCES, n.distance_model()),
        (7, Node::Panner(n)) => n.ref_distance(),
        (8, Node::Panner(n)) => n.max_distance(),
        (9, Node::Panner(n)) => n.rolloff_factor(),
        (10, Node::Panner(n)) => n.cone_inner_angle(),
        (11, Node::Panner(n)) => n.cone_outer_angle(),
        (12, Node::Panner(n)) => n.cone_outer_gain(),
        _ => f64::NAN,
    }
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_set(node: *mut Node, what: u32, v: f64) -> u32 {
    done(|| match (what, &mut *node) {
        (2, n) => n.node().set_channel_count(v as usize),
        (3, n) => n.node().set_channel_count_mode(mode(v)),
        (4, n) => n.node().set_channel_interpretation(interpretation(v)),
        (5, Node::Oscillator(n)) => n.set_type(WAVES[v as usize]),
        (5, Node::Filter(n)) => n.set_type(FILTERS[v as usize]),
        (5, Node::Shaper(n)) => n.set_oversample(OVERSAMPLES[v as usize]),
        (5, Node::Convolver(n)) => n.set_normalize(v != 0.),
        (5, Node::Source(n)) => n.set_loop(v != 0.),
        (6, Node::Source(n)) => n.set_loop_start(v),
        (7, Node::Source(n)) => n.set_loop_end(v),
        (5, Node::Analyser(n)) => n.set_fft_size(v as usize),
        (6, Node::Analyser(n)) => n.set_min_decibels(v),
        (7, Node::Analyser(n)) => n.set_max_decibels(v),
        (8, Node::Analyser(n)) => n.set_smoothing_time_constant(v),
        (5, Node::Panner(n)) => n.set_panning_model(PANNINGS[v as usize]),
        (6, Node::Panner(n)) => n.set_distance_model(DISTANCES[v as usize]),
        (7, Node::Panner(n)) => n.set_ref_distance(v),
        (8, Node::Panner(n)) => n.set_max_distance(v),
        (9, Node::Panner(n)) => n.set_rolloff_factor(v),
        (10, Node::Panner(n)) => n.set_cone_inner_angle(v),
        (11, Node::Panner(n)) => n.set_cone_outer_angle(v),
        (12, Node::Panner(n)) => n.set_cone_outer_gain(v),
        _ => panic!("NotSupportedError - this node has no such value"),
    })
}
/// `buffer` is null to take the buffer away.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_set_buffer(node: *mut Node, buffer: *const AudioBuffer) -> u32 {
    let buffer = buffer.as_ref().cloned();
    done(|| match (&mut *node, buffer) {
        (Node::Source(n), Some(buffer)) => n.set_buffer(buffer),
        (Node::Source(n), None) => n.clear_buffer(),
        (Node::Convolver(n), Some(buffer)) => n.set_buffer(buffer),
        (Node::Convolver(n), None) => n.clear_buffer(),
        _ => {}
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_set_wave(node: *mut Node, wave: *const PeriodicWave) -> u32 {
    done(|| {
        if let Node::Oscillator(n) = &mut *node {
            n.set_periodic_wave((*wave).clone());
        }
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_set_curve(node: *mut Node, values: *const f32, count: u32) -> u32 {
    let values = slice::from_raw_parts(values, count as usize).to_vec();
    done(|| {
        if let Node::Shaper(n) = &mut *node {
            n.set_curve(values);
        }
    })
}
/// `offset` and `duration` are NaN when the page does not give them.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_start(node: *mut Node, when: f64, offset: f64, duration: f64) -> u32 {
    done(|| match &mut *node {
        Node::Oscillator(n) => n.start_at(when),
        Node::Constant(n) => n.start_at(when),
        Node::Source(n) if offset.is_nan() => n.start_at(when),
        Node::Source(n) if duration.is_nan() => n.start_at_with_offset(when, offset),
        Node::Source(n) => n.start_at_with_offset_and_duration(when, offset, duration),
        _ => {}
    })
}
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_stop(node: *mut Node, when: f64) -> u32 {
    done(|| match &mut *node {
        Node::Oscillator(n) => n.stop_at(when),
        Node::Constant(n) => n.stop_at(when),
        Node::Source(n) => n.stop_at(when),
        _ => {}
    })
}
/// A filter's response. All three lists have `count` numbers.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_response(node: *const Node, hertz: *const f32, magnitude: *mut f32, phase: *mut f32, count: u32) -> u32 {
    let count = count as usize;
    let hertz = slice::from_raw_parts(hertz, count);
    let magnitude = slice::from_raw_parts_mut(magnitude, count);
    let phase = slice::from_raw_parts_mut(phase, count);
    done(|| match &*node {
        Node::Filter(n) => n.get_frequency_response(hertz, magnitude, phase),
        Node::Iir(n) => n.get_frequency_response(hertz, magnitude, phase),
        _ => {}
    })
}
/// An analyser's data: 0 and 1 the wave as floats and bytes, 2 and 3 the frequencies.
#[no_mangle]
pub unsafe extern "C" fn hylo_audio_analyse(node: *mut Node, what: u32, out: *mut u8, count: u32) -> u32 {
    let count = count as usize;
    done(|| {
        let Node::Analyser(n) = &mut *node else { return };
        match what {
            0 => n.get_float_time_domain_data(slice::from_raw_parts_mut(out.cast(), count)),
            1 => n.get_byte_time_domain_data(slice::from_raw_parts_mut(out, count)),
            2 => n.get_float_frequency_data(slice::from_raw_parts_mut(out.cast(), count)),
            _ => n.get_byte_frequency_data(slice::from_raw_parts_mut(out, count)),
        }
    })
}
