// Host-only replay. The trusted side owns the pass and the retained resource list.
// No addresses or globally reusable handles in the command words.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <webgpu.h>
enum { Pipeline = 1, Group, Vertex, Index, Draw, Indexed, Width = 6, Limit = 256 };
typedef struct {
  unsigned kind;
  void *object;
} Resource;
static bool valid(const uint32_t *words, size_t length, const Resource *refs, size_t count) {
  if (length > Limit * Width || length % Width || count > length / Width || (length && !words) ||
      (count && !refs))
    return false;
  size_t seen = 0;
  for (size_t i = 0; i < length; i += Width) {
    const uint32_t *w = words + i;
    if (!w[0] || w[0] > Indexed)
      return false;
    if (w[0] <= Index) {
      if (!w[1]) {
        if (w[0] != Group && w[0] != Vertex)
          return false;
      } else {
        if (seen >= count || w[1] != seen + 1 || refs[seen].kind != w[0] || !refs[seen].object)
          return false;
        seen++;
      }
    }
    if (w[0] == Index && w[2] != WGPUIndexFormat_Uint16 && w[2] != WGPUIndexFormat_Uint32)
      return false;
    if ((w[0] == Vertex || w[0] == Index) && (w[5] > 1 || (w[5] && w[4])))
      return false;
    if ((w[0] == Pipeline && w[2]) || (w[0] <= Group && (w[3] || w[4] || w[5])) ||
        (w[0] == Draw && w[5]))
      return false;
  }
  return seen == count;
}
static bool replay(WGPURenderPassEncoder p, const uint32_t *words, size_t length,
                   const Resource *refs, size_t count) {
  if (!p || !valid(words, length, refs, count))
    return false;
  for (size_t i = 0; i < length; i += Width) {
    const uint32_t *w = words + i;
    void *r = w[0] <= Index && w[1] ? refs[w[1] - 1].object : NULL;
    switch (w[0]) {
    case Pipeline:
      wgpuRenderPassEncoderSetPipeline(p, r);
      break;
    case Group:
      wgpuRenderPassEncoderSetBindGroup(p, w[2], r, 0, NULL);
      break;
    case Vertex:
      wgpuRenderPassEncoderSetVertexBuffer(p, w[2], r, w[3], w[5] ? WGPU_WHOLE_SIZE : w[4]);
      break;
    case Index:
      wgpuRenderPassEncoderSetIndexBuffer(p, r, w[2], w[3], w[5] ? WGPU_WHOLE_SIZE : w[4]);
      break;
    case Draw:
      wgpuRenderPassEncoderDraw(p, w[1], w[2], w[3], w[4]);
      break;
    case Indexed: {
      int32_t base;
      memcpy(&base, w + 4, sizeof base);
      wgpuRenderPassEncoderDrawIndexed(p, w[1], w[2], w[3], base, w[5]);
      break;
    }
    }
  }
  return true;
}
