//! Narrow direct wgpu-on-Metal bring-up ABI for an SDL-owned CAMetalLayer.

use crate::handles::{Arena, ArenaError, Handle, MAX_SLOTS};
use std::{
    cell::{Cell, RefCell},
    collections::HashSet,
    ffi::c_void,
    future::Future,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    task::{Context as TaskContext, Poll, Waker},
    thread,
    time::{Duration, Instant},
};
use wgpu::{CurrentSurfaceTexture, TextureFormat};

// Explicit waits share a deadline per operation. The driver may also make synchronous calls
// (including acquiring a drawable and configuring a surface) with its own scheduling semantics.
const WAIT_TIMEOUT: Duration = Duration::from_secs(5);
include!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/generated/metal-abi.rs"
));

type GpuResult<T> = Result<T, i32>;

#[path = "metal_buffers.rs"]
mod buffers;
use buffers::BufferState;
pub use buffers::*;

#[derive(Default)]
struct DeviceSignals {
    lost: AtomicBool,
    uncaptured_error: AtomicBool,
}

struct MetalContext {
    // Drop the surface before its device and instance. The SDL layer outlives all of these.
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    _instance: wgpu::Instance,
    config: wgpu::SurfaceConfiguration,
    signals: Arc<DeviceSignals>,
    layer: usize,
    suspended: bool,
    needs_configure: bool,
    failure: Option<i32>,
    buffer_ids: HashSet<Handle>,
}

struct MetalState {
    contexts: Arena<MetalContext>,
    layers: HashSet<usize>,
    buffer_state: BufferState,
}

thread_local! {
    static LAST_STATUS: Cell<i32> = const { Cell::new(0) };
    static STATE: RefCell<MetalState> = RefCell::new(MetalState {
        contexts: Arena::new(MAX_SLOTS).expect("constant arena capacity is in range"),
        layers: HashSet::new(),
        buffer_state: BufferState::new(),
    });
}

unsafe extern "C" {
    fn pthread_main_np() -> i32;
}

fn invoke<T>(work: impl FnOnce() -> GpuResult<(T, i32)>, failure: impl FnOnce(i32) -> T) -> T {
    let result = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: pthread_main_np has no arguments and is callable from any macOS thread.
        if unsafe { pthread_main_np() } == 0 {
            return Err(WRONG_THREAD);
        }
        work()
    }))
    .unwrap_or(Err(PANIC));
    match result {
        Ok((value, status)) => {
            let _ = LAST_STATUS.try_with(|last| last.set(status));
            value
        }
        Err(status) => {
            let _ = LAST_STATUS.try_with(|last| last.set(status));
            failure(status)
        }
    }
}

fn arena_error(error: ArenaError) -> i32 {
    match error {
        ArenaError::MalformedHandle | ArenaError::StaleHandle => INVALID_HANDLE,
        ArenaError::Exhausted | ArenaError::AllocationFailed => EXHAUSTED,
        ArenaError::InvalidCapacity => INVALID_ARGUMENT,
    }
}

fn with_state<T>(work: impl FnOnce(&mut MetalState) -> GpuResult<T>) -> GpuResult<T> {
    STATE
        .try_with(|state| {
            let mut state = state.try_borrow_mut().map_err(|_| BUSY)?;
            work(&mut state)
        })
        .map_err(|_| BUSY)?
}

fn with_context<T>(raw: u32, work: impl FnOnce(&mut MetalContext) -> GpuResult<T>) -> GpuResult<T> {
    let handle = Handle::from_raw(raw).map_err(arena_error)?;
    with_state(|state| {
        let context = state.contexts.get_mut(handle).map_err(arena_error)?;
        // A panic can leave the backend's surface configuration or acquisition state unknown.
        // Preserve the handle for destruction, while preventing further rendering/configuration.
        catch_unwind(AssertUnwindSafe(|| work(context))).unwrap_or_else(|_| {
            context.failure = Some(PANIC);
            Err(PANIC)
        })
    })
}

fn await_until<T>(future: impl Future<Output = T>, deadline: Instant) -> GpuResult<T> {
    let mut future = std::pin::pin!(future);
    let mut context = TaskContext::from_waker(Waker::noop());
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(TIMEOUT);
        }
        if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return Ok(value);
        }
        // The native request and error scope futures normally resolve synchronously. Keep the
        // future alive and poll with a deadline if a backend needs time to settle.
        thread::sleep(remaining.min(Duration::from_millis(1)));
    }
}

fn scoped<T>(device: &wgpu::Device, work: impl FnOnce() -> GpuResult<T>) -> GpuResult<T> {
    let oom = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
    let internal = device.push_error_scope(wgpu::ErrorFilter::Internal);
    let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let result = work();
    let deadline = Instant::now() + WAIT_TIMEOUT;
    let mut error = None;
    // Pop in reverse order and ensure every scope is released even after failure/timeout.
    for guard in [validation, internal, oom] {
        match await_until(guard.pop(), deadline) {
            Ok(None) => {}
            Ok(Some(_)) => {
                error.get_or_insert(GPU_ERROR);
            }
            Err(status) => {
                error.get_or_insert(status);
            }
        }
    }
    result.and_then(|value| error.map_or(Ok(value), Err))
}

impl MetalContext {
    /// The non-null layer must represent a real CAMetalLayer retained by the SDL owner.
    unsafe fn create(layer: *mut c_void, width: u32, height: u32) -> GpuResult<Self> {
        let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
        descriptor.backends = wgpu::Backends::METAL;
        let instance = wgpu::Instance::new(descriptor);
        // SAFETY: The caller must provide a valid SDL CAMetalLayer on the main thread and keep
        // its view/window alive until `hylo_gpu_metal_destroy` has dropped the Rust surface.
        let surface = unsafe {
            instance.create_surface_unsafe(wgpu::SurfaceTargetUnsafe::CoreAnimationLayer(layer))
        }
        .map_err(|_| UNSUPPORTED_SURFACE)?;
        let adapter = await_until(
            instance.request_adapter(&wgpu::RequestAdapterOptions {
                compatible_surface: Some(&surface),
                ..Default::default()
            }),
            Instant::now() + WAIT_TIMEOUT,
        )?
        .map_err(|_| ADAPTER_UNAVAILABLE)?;

        let (device, queue) = await_until(
            adapter.request_device(&wgpu::DeviceDescriptor {
                label: Some("Hylo direct Metal host"),
                ..Default::default()
            }),
            Instant::now() + WAIT_TIMEOUT,
        )?
        .map_err(|_| GPU_ERROR)?;
        let signals = Arc::new(DeviceSignals::default());
        let lost = Arc::clone(&signals);
        device.set_device_lost_callback(move |_, _| {
            lost.lost.store(true, Ordering::Release);
        });
        let uncaptured = Arc::clone(&signals);
        device.on_uncaptured_error(Arc::new(move |_| {
            uncaptured.uncaptured_error.store(true, Ordering::Release);
        }));

        let capabilities = surface.get_capabilities(&adapter);
        let usage = wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC;
        let format = [TextureFormat::Bgra8Unorm, TextureFormat::Rgba8Unorm]
            .into_iter()
            .find(|format| capabilities.formats.contains(format))
            .ok_or(UNSUPPORTED_SURFACE)?;
        if !capabilities.usages.contains(usage) {
            return Err(UNSUPPORTED_SURFACE);
        }
        let mut config = surface
            .get_default_config(&adapter, width, height)
            .ok_or(UNSUPPORTED_SURFACE)?;
        config.usage = usage;
        config.format = format;
        if capabilities
            .present_modes
            .contains(&wgpu::PresentMode::Fifo)
        {
            config.present_mode = wgpu::PresentMode::Fifo;
        }
        if capabilities
            .alpha_modes
            .contains(&wgpu::CompositeAlphaMode::Opaque)
        {
            config.alpha_mode = wgpu::CompositeAlphaMode::Opaque;
        }

        let mut context = Self {
            surface,
            device,
            queue,
            _instance: instance,
            config,
            signals,
            layer: layer as usize,
            suspended: false,
            needs_configure: true,
            failure: None,
            buffer_ids: HashSet::new(),
        };
        context.resize(width, height)?;
        Ok(context)
    }

    fn check_health(&self) -> GpuResult<()> {
        if self.signals.lost.load(Ordering::Acquire) {
            return Err(DEVICE_LOST);
        }
        if self.signals.uncaptured_error.load(Ordering::Acquire) {
            return Err(GPU_ERROR);
        }
        self.failure.map_or(Ok(()), Err)
    }

    fn finish<T>(&mut self, result: GpuResult<T>) -> GpuResult<T> {
        let result = self.check_health().and(result);
        if let Err(status) = result
            && matches!(
                status,
                TIMEOUT | GPU_ERROR | SURFACE_LOST | DEVICE_LOST | PANIC
            )
        {
            // A failed submission/configuration may leave work in flight. Do not reuse the same
            // surface for more work. The host can retire this context with destroy.
            self.failure = Some(status);
        }
        result
    }

    fn resize(&mut self, width: u32, height: u32) -> GpuResult<()> {
        self.check_health()?;
        if width == 0 || height == 0 {
            self.suspended = true;
            self.needs_configure = true;
            return Ok(());
        }
        let max_dimension = self.device.limits().max_texture_dimension_2d;
        if width > max_dimension || height > max_dimension {
            return Err(INVALID_ARGUMENT);
        }
        if !self.needs_configure && self.config.width == width && self.config.height == height {
            return Ok(());
        }
        let mut config = self.config.clone();
        config.width = width;
        config.height = height;
        let result = scoped(&self.device, || {
            self.surface.configure(&self.device, &config);
            Ok(())
        });
        self.finish(result)?;
        self.config = config;
        self.suspended = false;
        self.needs_configure = false;
        Ok(())
    }

    fn clear(&mut self, color: wgpu::Color) -> GpuResult<Option<[u8; 4]>> {
        self.check_health()?;
        if self.suspended {
            return Ok(None);
        }
        if self.needs_configure {
            self.resize(self.config.width, self.config.height)?;
        }
        let device = self.device.clone();
        let result = scoped(&device, || self.clear_frame(color));
        self.finish(result)
    }

    fn clear_frame(&mut self, color: wgpu::Color) -> GpuResult<Option<[u8; 4]>> {
        let frame = match self.surface.get_current_texture() {
            CurrentSurfaceTexture::Success(frame) => frame,
            CurrentSurfaceTexture::Suboptimal(frame) => {
                self.needs_configure = true;
                frame
            }
            CurrentSurfaceTexture::Outdated => {
                self.needs_configure = true;
                return Ok(None);
            }
            CurrentSurfaceTexture::Timeout | CurrentSurfaceTexture::Occluded => return Ok(None),
            CurrentSurfaceTexture::Lost => return Err(SURFACE_LOST),
            CurrentSurfaceTexture::Validation => return Err(GPU_ERROR),
        };
        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let staging = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Hylo surface center pixel"),
            size: u64::from(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT),
            usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("Hylo surface clear and readback"),
            });
        drop(encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Hylo surface clear"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(color),
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        }));
        encoder.copy_texture_to_buffer(
            wgpu::TexelCopyTextureInfo {
                texture: &frame.texture,
                mip_level: 0,
                origin: wgpu::Origin3d {
                    x: frame.texture.width() / 2,
                    y: frame.texture.height() / 2,
                    z: 0,
                },
                aspect: wgpu::TextureAspect::All,
            },
            wgpu::TexelCopyBufferInfo {
                buffer: &staging,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT),
                    rows_per_image: Some(1),
                },
            },
            wgpu::Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
        );
        let submission = self.queue.submit([encoder.finish()]);
        let (send, receive) = mpsc::sync_channel(1);
        let slice = staging.slice(..);
        slice.map_async(wgpu::MapMode::Read, move |result| {
            // This callback must remain safe if a timeout has already dropped the receiver.
            let _ = send.try_send(result);
        });
        let deadline = Instant::now() + WAIT_TIMEOUT;
        if let Err(error) = self.device.poll(wgpu::PollType::Wait {
            submission_index: Some(submission),
            timeout: Some(deadline.saturating_duration_since(Instant::now())),
        }) {
            staging.unmap();
            return Err(match error {
                wgpu::PollError::Timeout => TIMEOUT,
                _ => GPU_ERROR,
            });
        }
        match receive.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(Ok(())) => {}
            Ok(Err(_)) => return Err(GPU_ERROR),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                staging.unmap();
                return Err(TIMEOUT);
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(GPU_ERROR),
        }
        let bytes = slice.get_mapped_range().map_err(|_| GPU_ERROR)?;
        let mut rgba: [u8; 4] = bytes[..4].try_into().map_err(|_| GPU_ERROR)?;
        drop(bytes);
        staging.unmap();
        if frame.texture.format() == TextureFormat::Bgra8Unorm {
            rgba.swap(0, 2);
        }
        drop(view);
        self.check_health()?;
        self.queue.present(frame);
        Ok(Some(rgba))
    }
}

/// Creates an isolated surface, device and queue for a layer. Returns a nonzero generational
/// context handle or zero on error. Call `hylo_gpu_metal_last_status()` to inspect a failure.
///
/// # Safety
/// `layer` must point to a valid CAMetalLayer retained by the caller until successful destruction
/// of the context. Call on the main thread, and use each layer for only one active context.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hylo_gpu_metal_create(layer: *mut c_void, width: u32, height: u32) -> u32 {
    invoke(
        || {
            if layer.is_null() || width == 0 || height == 0 {
                return Err(INVALID_ARGUMENT);
            }
            with_state(|state| {
                if state.layers.contains(&(layer as usize)) {
                    return Err(BUSY);
                }
                state.layers.try_reserve(1).map_err(|_| EXHAUSTED)?;
                // SAFETY: This function's caller guarantees the layer's validity and lifetime.
                let context = unsafe { MetalContext::create(layer, width, height)? };
                let handle = state.contexts.insert(context).map_err(arena_error)?;
                state.layers.insert(layer as usize);
                Ok((handle.raw(), OK))
            })
        },
        |_| 0,
    )
}

/// Reconfigure for the drawable's pixel dimensions. Zero in either dimension suspends clearing.
#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_metal_resize(handle: u32, width: u32, height: u32) -> i32 {
    invoke(
        || {
            with_context(handle, |context| context.resize(width, height))?;
            Ok((OK, OK))
        },
        |status| status,
    )
}

/// Clears, copies the center pixel from the acquired surface texture, and schedules presentation.
/// On success writes exactly four RGBA8 bytes and returns 1. A transient skip returns 0 and leaves
/// the output buffer untouched. A negative status is a failure and also leaves the output untouched.
///
/// # Safety
/// `rgba_out` must denote writable memory for at least four bytes for the duration of this call.
/// It must not alias state used by this library. The caller must provide the length in `out_len`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hylo_gpu_metal_clear(
    handle: u32,
    r: f64,
    g: f64,
    b: f64,
    a: f64,
    rgba_out: *mut u8,
    out_len: usize,
) -> i32 {
    invoke(
        || {
            if rgba_out.is_null()
                || out_len < 4
                || [r, g, b, a]
                    .into_iter()
                    .any(|value| !(0.0..=1.0).contains(&value))
            {
                return Err(INVALID_ARGUMENT);
            }
            let result = with_context(handle, |context| context.clear(wgpu::Color { r, g, b, a }))?;
            if let Some(rgba) = result {
                // SAFETY: The caller guarantees at least four writable and non-aliasing bytes.
                unsafe { std::ptr::copy_nonoverlapping(rgba.as_ptr(), rgba_out, rgba.len()) };
                Ok((OK, OK))
            } else {
                Ok((SKIP, SKIP))
            }
        },
        |status| status,
    )
}

/// Retire the context handle and drop its owned surface before the caller destroys the SDL view.
#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_metal_destroy(handle: u32) -> i32 {
    invoke(
        || {
            let handle = Handle::from_raw(handle).map_err(arena_error)?;
            with_state(|state| {
                let context = state.contexts.get_mut(handle).map_err(arena_error)?;
                state.buffer_state.destroy_context(handle, context)?;
                let context = state.contexts.remove(handle).map_err(arena_error)?;
                let layer = context.layer;
                drop(context);
                state.layers.remove(&layer);
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

/// Returns the last operation's status on the calling thread, including a failed create.
#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_metal_last_status() -> i32 {
    LAST_STATUS.try_with(Cell::get).unwrap_or(BUSY)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::{pending, ready};

    #[test]
    fn explicit_future_deadline_is_bounded() {
        assert_eq!(
            await_until(ready(42), Instant::now() + WAIT_TIMEOUT),
            Ok(42)
        );
        assert_eq!(await_until(pending::<()>(), Instant::now()), Err(TIMEOUT));
    }

    #[test]
    fn foreign_thread_cannot_mutate_the_main_thread_arena() {
        std::thread::spawn(|| {
            // No valid CAMetalLayer is required because the thread check precedes all resource
            // access. The failed operation reports its status only on this thread.
            assert_eq!(hylo_gpu_metal_resize(0, 10, 10), WRONG_THREAD);
            assert_eq!(hylo_gpu_metal_last_status(), WRONG_THREAD);
        })
        .join()
        .unwrap();
    }
}
