//! The Metal host's context-owned buffers and callback-driven read mapping.
use super::*;
use crate::completions::{Cancellation, CompletionError, Completions, Settlement, Ticket};
use std::collections::HashMap;

include!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/generated/webgpu-buffer.rs"
));

struct BufferResource {
    owner: Handle,
    native: wgpu::Buffer,
    active: Option<Ticket>,
}

struct ReadRequest {
    owner: Handle,
    buffer: Handle,
    offset: u64,
    len: u64,
    // Present while waiting for the producer. The producer can only send to this channel.
    receiver: Option<mpsc::Receiver<Result<(), wgpu::BufferAsyncError>>>,
    mapped: bool,
}

pub(super) struct BufferState {
    buffers: Arena<BufferResource>,
    completions: Completions<wgpu::Buffer, GpuResult<()>>,
    reads: HashMap<Ticket, ReadRequest>,
}

fn completion_error(error: CompletionError) -> i32 {
    match error {
        CompletionError::Arena(error) => arena_error(error),
        CompletionError::AlreadySettled | CompletionError::Cancelled => MAP_STATE,
    }
}

fn validate_range(size: u64, offset: u64, len: u64, offset_alignment: u64) -> GpuResult<()> {
    if !offset.is_multiple_of(offset_alignment)
        || !len.is_multiple_of(wgpu::COPY_BUFFER_ALIGNMENT)
        || offset.checked_add(len).is_none_or(|end| end > size)
    {
        return Err(INVALID_ARGUMENT);
    }
    Ok(())
}

fn usage_from_bits(bits: u32) -> GpuResult<wgpu::BufferUsages> {
    use wgpu::BufferUsages as U;
    if bits == 0 || bits & !WEBGPU_BUFFER_USAGE_MASK != 0 {
        return Err(INVALID_ARGUMENT);
    }
    let usage = U::from_bits(bits).ok_or(INVALID_ARGUMENT)?;
    if usage.contains(U::MAP_READ) && !(usage - (U::MAP_READ | U::COPY_DST)).is_empty()
        || usage.contains(U::MAP_WRITE) && !(usage - (U::MAP_WRITE | U::COPY_SRC)).is_empty()
    {
        return Err(INVALID_ARGUMENT);
    }
    Ok(usage)
}

impl BufferState {
    pub(super) fn new() -> Self {
        Self {
            buffers: Arena::new(MAX_SLOTS).expect("constant buffer arena capacity"),
            completions: Completions::new(MAX_SLOTS).expect("constant completion capacity"),
            reads: HashMap::new(),
        }
    }

    fn buffer(&self, owner: Handle, handle: Handle) -> GpuResult<&BufferResource> {
        let buffer = self.buffers.get(handle).map_err(arena_error)?;
        if buffer.owner != owner {
            return Err(OWNER_MISMATCH);
        }
        Ok(buffer)
    }

    fn available(&self, owner: Handle, handle: Handle) -> GpuResult<&wgpu::Buffer> {
        let buffer = self.buffer(owner, handle)?;
        if buffer.active.is_some() {
            return Err(MAP_STATE);
        }
        Ok(&buffer.native)
    }

    fn read(&self, owner: Handle, ticket: Ticket) -> GpuResult<&ReadRequest> {
        let read = self.reads.get(&ticket).ok_or(INVALID_HANDLE)?;
        if read.owner != owner {
            return Err(OWNER_MISMATCH);
        }
        Ok(read)
    }

    fn clear_read(&mut self, ticket: Ticket) -> GpuResult<()> {
        let request = self.reads.get(&ticket).ok_or(INVALID_HANDLE)?;
        let buffer = self.buffers.get_mut(request.buffer).map_err(arena_error)?;
        if buffer.active != Some(ticket) {
            return Err(GPU_ERROR);
        }
        if request.mapped {
            buffer.native.unmap();
        }
        buffer.active = None;
        self.reads.remove(&ticket);
        Ok(())
    }

    pub(super) fn destroy_context(
        &mut self,
        owner: Handle,
        context: &mut MetalContext,
    ) -> GpuResult<()> {
        // Pending, cancelled and ready-but-unconsumed tickets retain their context and buffer.
        if self.reads.values().any(|read| read.owner == owner) {
            return Err(CONTEXT_HAS_PENDING);
        }
        while let Some(handle) = context.buffer_ids.iter().next().copied() {
            let buffer = self.buffers.remove(handle).map_err(arena_error)?;
            context.buffer_ids.remove(&handle);
            buffer.native.destroy();
        }
        Ok(())
    }

    fn poll_reads(&mut self, owner: Handle, context: &mut MetalContext) -> GpuResult<()> {
        // Poll once even if the device is lost. Delivered failures still need to retire tickets.
        let polled = context
            .device
            .poll(wgpu::PollType::Poll)
            .map_err(|_| GPU_ERROR);
        let mut settle_error = None;
        let buffers = &mut self.buffers;
        let completions = &mut self.completions;
        self.reads.retain(|ticket, request| {
            if request.owner != owner {
                return true;
            }
            let Some(receiver) = &request.receiver else {
                return true;
            };
            let result = match receiver.try_recv() {
                Ok(result) => result.map_err(|_| MAP_FAILED),
                Err(mpsc::TryRecvError::Empty) => return true,
                Err(mpsc::TryRecvError::Disconnected) => Err(MAP_FAILED),
            };
            let Ok(buffer) = buffers.get_mut(request.buffer) else {
                settle_error = Some(GPU_ERROR);
                return true;
            };
            request.receiver = None;
            request.mapped = result.is_ok();
            if !request.mapped {
                // wgpu's local map context is established even before the driver result arrives.
                // Reset it after failure so future attempts cannot inherit a stale map.
                buffer.native.unmap();
            }
            match completions.settle(*ticket, result) {
                Ok(Settlement::Ready) => true,
                Ok(Settlement::Discarded) => {
                    if request.mapped {
                        buffer.native.unmap();
                    }
                    buffer.active = None;
                    false
                }
                Err(error) => {
                    settle_error = Some(completion_error(error));
                    true
                }
            }
        });
        polled.and_then(|_| settle_error.map_or(Ok(()), Err))?;
        context.check_health()
    }
}

fn with_buffers<T>(
    raw: u32,
    work: impl FnOnce(&mut BufferState, Handle, &mut MetalContext) -> GpuResult<T>,
) -> GpuResult<T> {
    let owner = Handle::from_raw(raw).map_err(arena_error)?;
    with_state(|state| {
        let context = state.contexts.get_mut(owner).map_err(arena_error)?;
        catch_unwind(AssertUnwindSafe(|| {
            work(&mut state.buffer_state, owner, context)
        }))
        .unwrap_or_else(|_| {
            context.failure = Some(PANIC);
            Err(PANIC)
        })
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_create(
    ctx: u32,
    size: u64,
    usage: u32,
    mapped_at_creation: bool,
) -> u32 {
    invoke(
        || {
            if mapped_at_creation {
                return Err(INVALID_ARGUMENT);
            }
            let usage = usage_from_bits(usage)?;
            with_buffers(ctx, |state, owner, context| {
                context.check_health()?;
                if size > context.device.limits().max_buffer_size {
                    return Err(INVALID_ARGUMENT);
                }
                context.buffer_ids.try_reserve(1).map_err(|_| EXHAUSTED)?;
                let created = scoped(&context.device, || {
                    Ok(context.device.create_buffer(&wgpu::BufferDescriptor {
                        label: Some("Hylo buffer"),
                        size,
                        usage,
                        mapped_at_creation: false,
                    }))
                });
                let native = context.finish(created)?;
                let handle = state
                    .buffers
                    .insert(BufferResource {
                        owner,
                        native,
                        active: None,
                    })
                    .map_err(arena_error)?;
                context.buffer_ids.insert(handle);
                Ok((handle.raw(), OK))
            })
        },
        |_| 0,
    )
}

/// # Safety
/// If `len` is nonzero, `data` points to `len` readable consecutive bytes for the duration of the call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hylo_gpu_buffer_write(
    ctx: u32,
    buf: u32,
    offset: u64,
    data: *const u8,
    len: usize,
) -> i32 {
    invoke(
        || {
            if len > isize::MAX as usize || (len != 0 && data.is_null()) {
                return Err(INVALID_ARGUMENT);
            }
            let handle = Handle::from_raw(buf).map_err(arena_error)?;
            with_buffers(ctx, |state, owner, context| {
                context.check_health()?;
                let buffer = state.available(owner, handle)?;
                if !buffer.usage().contains(wgpu::BufferUsages::COPY_DST) {
                    return Err(INVALID_ARGUMENT);
                }
                validate_range(
                    buffer.size(),
                    offset,
                    len as u64,
                    wgpu::COPY_BUFFER_ALIGNMENT,
                )?;
                if len != 0 {
                    // SAFETY: The caller guarantees a readable range, checked above for null and size.
                    let bytes = unsafe { std::slice::from_raw_parts(data, len) };
                    let result = scoped(&context.device, || {
                        context.queue.write_buffer(buffer, offset, bytes);
                        // wgpu defers writes until a submission. Flush before a following map.
                        context.queue.submit([]);
                        Ok(())
                    });
                    context.finish(result)?;
                }
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_copy(
    ctx: u32,
    src: u32,
    src_offset: u64,
    dst: u32,
    dst_offset: u64,
    len: u64,
) -> i32 {
    invoke(
        || {
            let src = Handle::from_raw(src).map_err(arena_error)?;
            let dst = Handle::from_raw(dst).map_err(arena_error)?;
            if src == dst {
                return Err(INVALID_ARGUMENT);
            }
            with_buffers(ctx, |state, owner, context| {
                context.check_health()?;
                let source = state.available(owner, src)?;
                let dest = state.available(owner, dst)?;
                if !source.usage().contains(wgpu::BufferUsages::COPY_SRC)
                    || !dest.usage().contains(wgpu::BufferUsages::COPY_DST)
                {
                    return Err(INVALID_ARGUMENT);
                }
                validate_range(source.size(), src_offset, len, wgpu::COPY_BUFFER_ALIGNMENT)?;
                validate_range(dest.size(), dst_offset, len, wgpu::COPY_BUFFER_ALIGNMENT)?;
                if len != 0 {
                    let result = scoped(&context.device, || {
                        let mut encoder =
                            context.device.create_command_encoder(&Default::default());
                        encoder.copy_buffer_to_buffer(source, src_offset, dest, dst_offset, len);
                        context.queue.submit([encoder.finish()]);
                        Ok(())
                    });
                    context.finish(result)?;
                }
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_map_read(ctx: u32, buf: u32, offset: u64, len: u64) -> u32 {
    invoke(
        || {
            if len == 0 || len > isize::MAX as u64 {
                return Err(INVALID_ARGUMENT);
            }
            let handle = Handle::from_raw(buf).map_err(arena_error)?;
            with_buffers(ctx, |state, owner, context| {
                context.check_health()?;
                let buffer = state.available(owner, handle)?;
                if !buffer.usage().contains(wgpu::BufferUsages::MAP_READ) {
                    return Err(INVALID_ARGUMENT);
                }
                validate_range(buffer.size(), offset, len, wgpu::MAP_ALIGNMENT)?;
                let buffer = buffer.clone();
                state.reads.try_reserve(1).map_err(|_| EXHAUSTED)?;
                let ticket = state
                    .completions
                    .begin(buffer.clone())
                    .map_err(completion_error)?;
                let (send, receiver) = mpsc::sync_channel(1);
                state.reads.insert(
                    ticket,
                    ReadRequest {
                        owner,
                        buffer: handle,
                        offset,
                        len,
                        receiver: Some(receiver),
                        mapped: false,
                    },
                );
                state.buffers.get_mut(handle).map_err(arena_error)?.active = Some(ticket);
                if catch_unwind(AssertUnwindSafe(|| {
                    buffer.slice(offset..offset + len).map_async(
                        wgpu::MapMode::Read,
                        move |result| {
                            let _ = send.try_send(result);
                        },
                    )
                }))
                .is_err()
                {
                    // The caller receives no ticket. Preserve ownership and retire automatically on poll.
                    state.completions.cancel(ticket).map_err(completion_error)?;
                    context.failure = Some(PANIC);
                    return Err(PANIC);
                }
                Ok((ticket.raw(), OK))
            })
        },
        |_| 0,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_poll(ctx: u32) -> i32 {
    invoke(
        || {
            with_buffers(ctx, |state, owner, context| {
                state.poll_reads(owner, context)?;
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

/// # Safety
/// `out` points to `len` writable bytes, valid for the duration of this call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hylo_gpu_buffer_take_read(
    ctx: u32,
    ticket: u32,
    out: *mut u8,
    len: usize,
) -> i32 {
    invoke(
        || {
            if out.is_null() || len == 0 || len > isize::MAX as usize {
                return Err(INVALID_ARGUMENT);
            }
            let ticket = Ticket::from_raw(ticket).map_err(completion_error)?;
            let bytes = with_buffers(ctx, |state, owner, _context| {
                let read = state.read(owner, ticket)?;
                if read.len != len as u64 {
                    return Err(INVALID_ARGUMENT);
                }
                let (handle, offset, size) = (read.buffer, read.offset, read.len);
                let Some(result) = state.completions.take(ticket).map_err(completion_error)? else {
                    return Ok(None);
                };
                let read_result = result.and_then(|()| {
                    let buffer = state.buffer(owner, handle)?;
                    let view = buffer
                        .native
                        .slice(offset..offset + size)
                        .get_mapped_range()
                        .map_err(|_| GPU_ERROR)?;
                    if view.len() != len {
                        return Err(GPU_ERROR);
                    }
                    let mut bytes = Vec::new();
                    bytes.try_reserve_exact(len).map_err(|_| EXHAUSTED)?;
                    bytes.extend_from_slice(&view);
                    Ok(bytes)
                });
                // Finish all state transitions and unmap before writing to foreign memory.
                state.clear_read(ticket)?;
                read_result.map(Some)
            })?;
            if let Some(bytes) = bytes {
                // SAFETY: The caller guarantees writable storage, and bytes is a separate allocation.
                unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, len) };
                Ok((OK, OK))
            } else {
                Ok((SKIP, SKIP))
            }
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_cancel_read(ctx: u32, ticket: u32) -> i32 {
    invoke(
        || {
            let ticket = Ticket::from_raw(ticket).map_err(completion_error)?;
            with_buffers(ctx, |state, owner, _context| {
                state.read(owner, ticket)?;
                if state.completions.cancel(ticket).map_err(completion_error)?
                    == Cancellation::ReleasedReady
                {
                    state.clear_read(ticket)?;
                }
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_destroy(ctx: u32, buf: u32) -> i32 {
    invoke(
        || {
            let handle = Handle::from_raw(buf).map_err(arena_error)?;
            with_buffers(ctx, |state, owner, context| {
                state.available(owner, handle)?;
                let buffer = state.buffers.remove(handle).map_err(arena_error)?;
                context.buffer_ids.remove(&handle);
                buffer.native.destroy();
                Ok((OK, OK))
            })
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_buffer_count(ctx: u32) -> i32 {
    invoke(
        || {
            with_buffers(ctx, |_, _, context| {
                Ok((context.buffer_ids.len() as i32, OK))
            })
        },
        |status| status,
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn hylo_gpu_pending_count(ctx: u32) -> i32 {
    invoke(
        || {
            with_buffers(ctx, |state, owner, _| {
                Ok((
                    state
                        .reads
                        .values()
                        .filter(|read| read.owner == owner)
                        .count() as i32,
                    OK,
                ))
            })
        },
        |status| status,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use wgpu::BufferUsages as U;

    #[test]
    fn webgpu_usage_rejects_native_extensions_and_invalid_map_combinations() {
        assert_eq!(
            usage_from_bits((U::MAP_READ | U::COPY_DST).bits()),
            Ok(U::MAP_READ | U::COPY_DST)
        );
        assert_eq!(
            usage_from_bits((U::MAP_WRITE | U::COPY_SRC).bits()),
            Ok(U::MAP_WRITE | U::COPY_SRC)
        );
        assert_eq!(usage_from_bits(0), Err(INVALID_ARGUMENT));
        assert_eq!(
            usage_from_bits((U::MAP_READ | U::MAP_WRITE).bits()),
            Err(INVALID_ARGUMENT)
        );
        assert_eq!(
            usage_from_bits((U::MAP_READ | U::COPY_SRC).bits()),
            Err(INVALID_ARGUMENT)
        );
        assert_eq!(
            usage_from_bits((U::MAP_WRITE | U::COPY_DST).bits()),
            Err(INVALID_ARGUMENT)
        );
        assert_eq!(
            usage_from_bits((U::COPY_SRC | U::BLAS_INPUT).bits()),
            Err(INVALID_ARGUMENT)
        );
    }

    #[test]
    fn checked_ranges_reject_overflow_misalignment_and_out_of_bounds() {
        assert_eq!(validate_range(32, 8, 24, 8), Ok(()));
        assert_eq!(validate_range(32, 32, 0, 4), Ok(()));
        assert_eq!(validate_range(32, 4, 4, 8), Err(INVALID_ARGUMENT));
        assert_eq!(validate_range(32, 8, 2, 8), Err(INVALID_ARGUMENT));
        assert_eq!(validate_range(32, 8, 28, 8), Err(INVALID_ARGUMENT));
        assert_eq!(
            validate_range(u64::MAX, u64::MAX - 7, 8, 8),
            Err(INVALID_ARGUMENT)
        );
    }
}
