// One registry per page. The page thread owns all accesses. release-objects.ts
// removes a binding before it drops the native reference. A packet never owns
// a pointer from game code, only the index and generation of a live binding.
#pragma once
#include "../../webgpu/packets/replay.h"
#include <stdlib.h>

enum { PACKET_BITS = 16, PACKET_MASK = 65535 };
typedef struct {
  Resource ref;
  uint32_t generation, next;
} PacketSlot;
typedef struct {
  PacketSlot *slots;
  uint32_t length, capacity, freeHead;
} PacketRegistry;

uint32_t hylo_packets_enabled(void) {
#ifdef HYLO_GPU_PACKETS
  return 1;
#else
  return 0;
#endif
}
void *hylo_packets_open(void) { return calloc(1, sizeof(PacketRegistry)); }
void hylo_packets_close(PacketRegistry *registry) {
  if (!registry)
    return;
  free(registry->slots);
  free(registry);
}
uint32_t hylo_packets_bind(PacketRegistry *r, uint32_t kind, void *object) {
  if (!r || !object || kind < Pipeline || kind > Vertex)
    return 0;
  uint32_t id = r->freeHead;
  if (id) {
    r->freeHead = r->slots[id - 1].next;
  } else {
    if (r->length == r->capacity) {
      if (r->capacity == PACKET_MASK)
        return 0;
      uint32_t n = r->capacity ? 2 * r->capacity : 256;
      if (n > PACKET_MASK)
        n = PACKET_MASK;
      PacketSlot *more = realloc(r->slots, n * sizeof(PacketSlot));
      if (!more)
        return 0;
      r->capacity = n;
      r->slots = more;
    }
    id = ++r->length;
    r->slots[id - 1].generation = 1;
  }
  PacketSlot *slot = &r->slots[id - 1];
  slot->ref = (Resource){kind, object};
  return id | (slot->generation << PACKET_BITS);
}
static PacketSlot *packet_slot(PacketRegistry *r, uint32_t key) {
  uint32_t id = key & PACKET_MASK;
  if (!r || !id || id > r->length)
    return NULL;
  PacketSlot *slot = &r->slots[id - 1];
  if (!slot->ref.object || (key >> PACKET_BITS) != slot->generation)
    return NULL;
  return slot;
}
void hylo_packets_unbind(PacketRegistry *r, uint32_t key) {
  PacketSlot *slot = packet_slot(r, key);
  if (!slot)
    return;
  slot->ref.object = NULL;
  if (slot->generation == PACKET_MASK)
    return;
  slot->generation++;
  slot->next = r->freeHead;
  r->freeHead = key & PACKET_MASK;
}
// Words and keys are private fixed-size typed arrays borrowed synchronously.
int32_t hylo_packets_play(PacketRegistry *r, WGPURenderPassEncoder pass, const uint32_t *words,
                          uint32_t length, const uint32_t *keys, uint32_t count) {
  Resource refs[Limit];
  if (!r || count > Limit || length > Width * Limit || length % Width || !words || (count && !keys))
    return 0;
  uint32_t seen = 0;
  for (uint32_t i = 0; i < length; i += Width) {
    uint32_t op = words[i];
    if (op > Index || !words[i + 1])
      continue;
    if (seen >= count)
      return 0;
    PacketSlot *slot = packet_slot(r, keys[seen]);
    if (!slot || slot->ref.kind != (op == Index ? Vertex : op))
      return 0;
    refs[seen++] = (Resource){op, slot->ref.object};
  }
  if (seen != count)
    return 0;
  return replay(pass, words, length, refs, count);
}
