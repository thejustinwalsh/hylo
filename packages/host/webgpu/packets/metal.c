// The host registers its own live resources once for this benchmark.
// Commands and their index list never contain native addresses.
#include "../../runtime/hermes/gpu-packets.h"
#include <stdlib.h>
enum { Slots = 1024 };
typedef struct {
  Resource entries[Slots];
  unsigned length;
} Registry;
Registry *new_registry(void) { return calloc(1, sizeof(Registry)); }
// Called only by the trusted creator, with live objects from the same device.
int register_object(Registry *r, unsigned kind, void *object) {
  if (!r || !object || r->length == Slots)
    return -1;
  switch (kind) {
  case Pipeline:
    wgpuRenderPipelineAddRef(object);
    break;
  case Group:
    wgpuBindGroupAddRef(object);
    break;
  case Vertex:
  case Index:
    wgpuBufferAddRef(object);
    break;
  default:
    return -1;
  }
  r->entries[r->length] = (Resource){kind, object};
  return r->length++;
}
void drop_registry(Registry *r) {
  if (!r)
    return;
  for (unsigned i = 0; i < r->length; i++) {
    Resource v = r->entries[i];
    if (v.kind == Pipeline)
      wgpuRenderPipelineRelease(v.object);
    else if (v.kind == Group)
      wgpuBindGroupRelease(v.object);
    else
      wgpuBufferRelease(v.object);
  }
  free(r);
}
int play_registered(const Registry *r, WGPURenderPassEncoder pass, const uint32_t *words,
                    size_t word_count, const uint32_t *ids, size_t id_count) {
  Resource bound[Limit];
  if (!r || id_count > Limit || (id_count && !ids))
    return 0;
  for (size_t i = 0; i < id_count; i++) {
    if (ids[i] >= r->length)
      return 0;
    bound[i] = r->entries[ids[i]];
  }
  return replay(pass, words, word_count, bound, id_count);
}
