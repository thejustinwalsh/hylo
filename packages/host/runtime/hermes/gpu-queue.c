// Fewer and larger calls to the GPU's queue. A frame of a three.js game writes some 200 small
// uniform buffers and submits some 15 times. For each write wgpu makes a buffer of its own, and
// each submit goes to the driver. Here the writes go into one buffer, which is copied from, and the
// commands of a frame go to the driver together, in the order of the calls. app.sh compiles the
// script's table of functions with gpu-queue.h, so that these take the place of webgpu.h's.
//
// Everything that could notice the difference sends what waits first: presenting, mapping, error
// scopes, waiting for the queue, textures, and the end of a buffer or a texture.
// All of it runs on the thread of the page.
#include <stdlib.h>
#include <string.h>
#include <webgpu.h>
#include <wgpu.h>
#include "gpu-queue.h"

enum { ROOM = 256 << 10, LARGE = 32 << 10, COMMANDS = 256, COPIES = 1024, BUSY = 512 };
// The device whose calls are combined now, and all that live. A splash page has one of its own.
static WGPUDevice device;
static WGPUQueue queue;
static struct { WGPUDevice device; WGPUQueue queue; } known[8];
enum { KNOWN = sizeof known / sizeof *known };
// The buffer that takes the writes now, mapped, and how much of it is used.
static WGPUBuffer staging;
static char *memory;
static uint64_t used;
// Copies that no command buffer has yet, and the command buffers that wait.
static struct { WGPUBuffer to; uint64_t from, at, size; } copies[COPIES];
static uint32_t copyCount;
static WGPUCommandBuffer commands[COMMANDS];
static uint32_t commandCount;

// Buffers that a script may not write to: mapped or destroyed. One bad copy would spoil the others,
// so such a write goes to wgpu alone, which reports it. A hash table.
static WGPUBuffer busy[BUSY];
static uint32_t busyCount;
static uint32_t slot(WGPUBuffer buffer) { return (uint32_t)(((uintptr_t)buffer >> 4) * 2654435761u) % BUSY; }
static int is_busy(WGPUBuffer buffer) {
  if (busyCount >= BUSY / 2) return 1; // Too many to know them all.
  for (uint32_t at = slot(buffer); busy[at]; at = (at + 1) % BUSY)
    if (busy[at] == buffer) return 1;
  return 0;
}
static void set_busy(WGPUBuffer buffer) {
  if (is_busy(buffer)) return;
  uint32_t at = slot(buffer);
  while (busy[at]) at = (at + 1) % BUSY;
  busy[at] = buffer;
  busyCount++;
}
static void set_free(WGPUBuffer buffer) {
  uint32_t at = slot(buffer);
  while (busy[at] && busy[at] != buffer) at = (at + 1) % BUSY;
  if (!busy[at]) return;
  busy[at] = NULL;
  busyCount--;
  // The ones after it move up.
  for (uint32_t next = (at + 1) % BUSY; busy[next]; next = (next + 1) % BUSY) {
    WGPUBuffer moved = busy[next];
    busy[next] = NULL;
    uint32_t to = slot(moved);
    while (busy[to]) to = (to + 1) % BUSY;
    busy[to] = moved;
  }
}

/** The copies become a command buffer behind the ones that wait. */
static void encode(void) {
  if (!copyCount) return;
  WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(device, NULL);
  for (uint32_t i = 0; i < copyCount; i++) {
    wgpuCommandEncoderCopyBufferToBuffer(encoder, staging, copies[i].from, copies[i].to, copies[i].at, copies[i].size);
    wgpuBufferRelease(copies[i].to);
  }
  copyCount = 0;
  commands[commandCount++] = wgpuCommandEncoderFinish(encoder, NULL);
  wgpuCommandEncoderRelease(encoder);
}
void hylo_queue_flush(void) {
  encode();
  if (staging) {
    wgpuBufferUnmap(staging);
    wgpuBufferRelease(staging);
    staging = NULL;
  }
  if (!commandCount) return;
  wgpuQueueSubmit(queue, commandCount, commands);
  while (commandCount) wgpuCommandBufferRelease(commands[--commandCount]);
}

#ifdef HYLO_MEASURE
#include <stdio.h>
static uint32_t combined, alone;
/** How many writes and submits of the script were combined, and how many went to wgpu alone. */
void hylo_queue_print(void) { printf("QUEUE combined %u, alone %u\n", combined, alone), fflush(stdout); }
#define COUNT(which) which++
#else
#define COUNT(which)
#endif
/** Combine the calls for this queue from now on. False for one that is not known. */
static int follow(WGPUQueue to) {
  if (to == queue && device) return 1;
  for (int i = 0; i < KNOWN; i++)
    if (known[i].device && known[i].queue == to) {
      hylo_queue_flush();
      device = known[i].device, queue = to;
      return 1;
    }
  return 0;
}

void hylo_queue_write_buffer(WGPUQueue to, WGPUBuffer buffer, uint64_t offset, const void *data, size_t size) {
  uint64_t length = wgpuBufferGetSize(buffer);
  // What is wrong goes to wgpu, for its error, and what is large is not worth a second copy.
  if (!follow(to) || size > LARGE || size == 0 || (size | offset) % 4 || offset > length || size > length - offset ||
      !(wgpuBufferGetUsage(buffer) & WGPUBufferUsage_CopyDst) || is_busy(buffer)) {
    hylo_queue_flush();
    wgpuQueueWriteBuffer(to, buffer, offset, data, size);
    COUNT(alone);
    return;
  }
  COUNT(combined);
  if (copyCount == COPIES || commandCount >= COMMANDS - 2 || (staging && used + size > ROOM)) hylo_queue_flush();
  if (!staging) {
    staging = wgpuDeviceCreateBuffer(device, &(WGPUBufferDescriptor){.usage = WGPUBufferUsage_CopySrc | WGPUBufferUsage_MapWrite,
                                                                     .size = ROOM, .mappedAtCreation = 1});
    memory = wgpuBufferGetMappedRange(staging, 0, ROOM);
    used = 0;
  }
  memcpy(memory + used, data, size);
  // Another write to the end of the last one makes it longer.
  if (copyCount && copies[copyCount - 1].to == buffer && copies[copyCount - 1].at + copies[copyCount - 1].size == offset) {
    copies[copyCount - 1].size += size;
  } else {
    wgpuBufferAddRef(buffer);
    copies[copyCount].to = buffer, copies[copyCount].from = used, copies[copyCount].at = offset, copies[copyCount].size = size;
    copyCount++;
  }
  used += size;
}
void hylo_queue_submit(WGPUQueue to, size_t count, const WGPUCommandBuffer *buffers) {
  if (!follow(to) || count == 0 || count > 16) {
    hylo_queue_flush();
    wgpuQueueSubmit(to, count, buffers);
    COUNT(alone);
    return;
  }
  COUNT(combined);
  if (commandCount + count + 2 > COMMANDS) hylo_queue_flush();
  encode();
  for (size_t i = 0; i < count; i++) {
    wgpuCommandBufferAddRef(buffers[i]);
    commands[commandCount++] = buffers[i];
  }
}

// wgpu-bun never releases a queue, and a queue keeps its device. A script can still call the queue
// of a destroyed device, so they all go with the page.
static WGPUQueue *queues;
static uint32_t queueCount;

WGPUQueue hylo_device_get_queue(WGPUDevice from) {
  WGPUQueue got = wgpuDeviceGetQueue(from);
  WGPUQueue *more = realloc(queues, (queueCount + 1) * sizeof *queues);
  if (more) queues = more, queues[queueCount++] = got;
#ifdef HYLO_MEASURE
  if (getenv("HYLO_PLAIN_QUEUE")) return got; // To compare with wgpu's own calls.
#endif
  int empty = -1;
  for (int i = 0; i < KNOWN; i++) {
    if (known[i].device == from) return got;
    if (!known[i].device) empty = i;
  }
  // One device too many keeps wgpu's own calls.
  if (empty >= 0) wgpuDeviceAddRef(from), known[empty].device = from, known[empty].queue = got;
  return got;
}
void hylo_device_destroy(WGPUDevice which) {
  hylo_queue_flush();
  if (which == device) device = NULL, queue = NULL;
  wgpuDeviceDestroy(which);
  for (int i = 0; i < KNOWN; i++)
    if (known[i].device == which) known[i].device = NULL, known[i].queue = NULL, wgpuDeviceRelease(which);
}
#define FLUSH(result, name, parameters, call) \
  result hylo_##name parameters { \
    hylo_queue_flush(); \
    return wgpu##call; \
  }
FLUSH(void, queue_write_texture,
      (WGPUQueue q, const WGPUTexelCopyTextureInfo *to, const void *data, size_t size, const WGPUTexelCopyBufferLayout *layout, const WGPUExtent3D *extent),
      QueueWriteTexture(q, to, data, size, layout, extent))
FLUSH(void, texture_destroy, (WGPUTexture t), TextureDestroy(t))
FLUSH(WGPUBool, device_poll, (WGPUDevice d, WGPUBool wait, const WGPUSubmissionIndex *index), DevicePoll(d, wait, index))
FLUSH(void, device_push_error_scope, (WGPUDevice d, WGPUErrorFilter filter), DevicePushErrorScope(d, filter))
FLUSH(void, instance_process_events, (WGPUInstance i), InstanceProcessEvents(i))


int32_t hylo_window_present(void *);
int32_t hylo_window_configure(void *, WGPUDevice, uint32_t, uint64_t, uint32_t);
int32_t hylo_queue_present(void *window) {
  hylo_queue_flush();
  return hylo_window_present(window);
}
int32_t hylo_queue_configure(void *window, WGPUDevice d, uint32_t format, uint64_t usage, uint32_t mode) {
  hylo_queue_flush();
  return hylo_window_configure(window, d, format, usage, mode);
}

void hylo_buffer_destroy(WGPUBuffer buffer) {
  hylo_queue_flush();
  set_busy(buffer);
  wgpuBufferDestroy(buffer);
}
void *hylo_buffer_get_mapped_range(WGPUBuffer buffer, size_t offset, size_t size) {
  set_busy(buffer);
  return wgpuBufferGetMappedRange(buffer, offset, size);
}
void hylo_buffer_map(WGPUBuffer buffer) {
  hylo_queue_flush();
  set_busy(buffer);
}
void hylo_buffer_unmap(WGPUBuffer buffer) {
  set_free(buffer);
  wgpuBufferUnmap(buffer);
}
void hylo_buffer_release(WGPUBuffer buffer) {
  set_free(buffer);
  wgpuBufferRelease(buffer);
}

/** The page ends, and its instance with it. */
void hylo_instance_release(WGPUInstance instance) {
  hylo_queue_flush();
  device = NULL, queue = NULL;
  for (int i = 0; i < KNOWN; i++)
    if (known[i].device) wgpuDeviceRelease(known[i].device), known[i].device = NULL, known[i].queue = NULL;
  memset(busy, 0, sizeof busy);
  busyCount = 0;
  while (queueCount) wgpuQueueRelease(queues[--queueCount]);
  free(queues);
  queues = NULL;
  wgpuInstanceRelease(instance);
}

#ifdef HYLO_ONE_WGPU
#include <stdbool.h>
// Blitz submits to the same queue by itself. What the page did before comes first.
bool dom_layer_texture(void *document, uint32_t layer, void *values, void *texture);
bool hylo_layer_texture(void *document, uint32_t layer, void *values, void *texture) {
  hylo_queue_flush();
  return dom_layer_texture(document, layer, values, texture);
}
#endif
