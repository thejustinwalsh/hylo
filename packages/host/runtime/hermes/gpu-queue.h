// See gpu-queue.c. With HYLO_QUEUE_NAMES the script's calls of webgpu.h go there.
#pragma once
void hylo_queue_flush(void);
#ifdef HYLO_QUEUE_NAMES
#define wgpuQueueWriteBuffer hylo_queue_write_buffer
#define wgpuQueueSubmit hylo_queue_submit
#define wgpuQueueWriteTexture hylo_queue_write_texture
#define wgpuDeviceGetQueue hylo_device_get_queue
#define wgpuDeviceDestroy hylo_device_destroy
#define wgpuDevicePoll hylo_device_poll
#define wgpuDevicePushErrorScope hylo_device_push_error_scope
#define wgpuInstanceProcessEvents hylo_instance_process_events
#define wgpuInstanceRelease hylo_instance_release
#define wgpuTextureDestroy hylo_texture_destroy
#define wgpuBufferDestroy hylo_buffer_destroy
#define wgpuBufferGetMappedRange hylo_buffer_get_mapped_range
#define wgpuBufferUnmap hylo_buffer_unmap
#define wgpuBufferRelease hylo_buffer_release
#define dom_layer_texture hylo_layer_texture
#define hylo_window_present hylo_queue_present
#define hylo_window_configure hylo_queue_configure
#endif
