#include "../../runtime/hermes/gpu-packets.h"
#include <assert.h>
#include <stdio.h>
static int tokens[5];
static Resource resources[] = {
    {Pipeline, tokens + 1}, {Group, tokens + 2}, {Vertex, tokens + 3}, {Index, tokens + 4}};
static unsigned cursor;
#define CHECK(n) assert(p == (void *)tokens && cursor++ == (n))
void wgpuRenderPassEncoderSetPipeline(WGPURenderPassEncoder p, WGPURenderPipeline r) {
  CHECK(0);
  assert(r == resources[0].object);
}
void wgpuRenderPassEncoderSetBindGroup(WGPURenderPassEncoder p, uint32_t slot, WGPUBindGroup r,
                                       size_t n, const uint32_t *offs) {
  CHECK(1);
  assert(slot == 1 && r == resources[1].object && n == 0 && !offs);
}
void wgpuRenderPassEncoderSetVertexBuffer(WGPURenderPassEncoder p, uint32_t slot, WGPUBuffer r,
                                          uint64_t offset, uint64_t size) {
  CHECK(2);
  assert(slot == 2 && r == resources[2].object && offset == 16 && size == 64);
}
void wgpuRenderPassEncoderSetIndexBuffer(WGPURenderPassEncoder p, WGPUBuffer r,
                                         WGPUIndexFormat format, uint64_t off, uint64_t size) {
  CHECK(3);
  assert(format == WGPUIndexFormat_Uint32 && r == resources[3].object && off == 8 &&
         size == WGPU_WHOLE_SIZE);
}
void wgpuRenderPassEncoderDraw(WGPURenderPassEncoder p, uint32_t n, uint32_t m, uint32_t i,
                               uint32_t j) {
  CHECK(4);
  assert(n == 3 && m == 2 && i == 1 && j == 0);
}
void wgpuRenderPassEncoderDrawIndexed(WGPURenderPassEncoder p, uint32_t n, uint32_t m, uint32_t i,
                                      int32_t base, uint32_t j) {
  CHECK(5);
  assert(n == 6 && m == 1 && i == 2 && base == -2 && j == 3);
}
// This fixture owns the only four objects a packet may access.
int proof(const uint32_t *words, size_t length) {
  cursor = 0;
  bool ok = replay((void *)tokens, words, length, resources, 4);
  return ok ? (int)cursor : -(int)cursor - 1;
}
static void registry_checks(const uint32_t *words) {
  PacketRegistry *registry = hylo_packets_open();
  assert(registry);
  WGPURenderPassEncoder pass = (void *)tokens;
  uint32_t keys[4];
  for (int i = 0; i < 4; ++i) {
    keys[i] = hylo_packets_bind(registry, i < 3 ? i + 1 : Vertex, resources[i].object);
    assert(keys[i]);
  }
  cursor = 0;
  assert(hylo_packets_play(registry, pass, words, 36, keys, 4));
  assert(cursor == 6);
  cursor = 0;
  assert(!hylo_packets_play(registry, pass, words, 36, keys, 3));
  assert(!hylo_packets_play(registry, pass, words, 36, keys, 5));
  assert(!hylo_packets_play(registry, pass, words, 36, NULL, 4));
  uint32_t pipeline = keys[0];
  keys[0] = keys[1];
  assert(!hylo_packets_play(registry, pass, words, 36, keys, 4));
  keys[0] = pipeline;
  hylo_packets_unbind(registry, pipeline);
  uint32_t next = hylo_packets_bind(registry, Pipeline, resources[0].object);
  assert(next && next != pipeline && (next & PACKET_MASK) == (pipeline & PACKET_MASK));
  assert(!hylo_packets_play(registry, pass, words, 36, keys, 4));
  assert(cursor == 0);
  // A delayed release cannot retire the newer occupant of the slot.
  hylo_packets_unbind(registry, pipeline);
  keys[0] = next;
  assert(hylo_packets_play(registry, pass, words, 36, keys, 4));
  assert(cursor == 6);
  // Retire a slot at the generation limit rather than wrapping to an old key.
  for (unsigned i = 2; i <= PACKET_MASK; i++) {
    hylo_packets_unbind(registry, next);
    next = hylo_packets_bind(registry, Pipeline, resources[0].object);
    assert(next && next != pipeline);
  }
  assert((next & PACKET_MASK) != (pipeline & PACKET_MASK));
  for (int i = 0; i < 512; i++)
    assert(hylo_packets_bind(registry, Vertex, tokens + 3));
  keys[0] = next;
  cursor = 0;
  assert(hylo_packets_play(registry, pass, words, 36, keys, 4));
  assert(cursor == 6);
  hylo_packets_close(registry);
}
int main(void) {
  uint32_t words[36];
  assert(fread(words, sizeof words, 1, stdin) == 1);
  registry_checks(words);
  assert(proof(words, 36) == 6);
  assert(proof(words, 35) == -1);
  assert(proof(words, Width * (Limit + 1)) == -1);
  assert(proof(NULL, 36) == -1);
  // One malformed tail must not issue any earlier GPU work.
  words[30] = 7;
  assert(proof(words, 36) == -1);
  words[30] = 6;
  for (unsigned i = 0; i < 4; i++) {
    words[6 * i + 1] = UINT32_MAX;
    assert(proof(words, 36) == -1);
    words[6 * i + 1] = i + 1;
    unsigned kind = resources[i].kind;
    resources[i].kind = 0;
    assert(proof(words, 36) == -1);
    resources[i].kind = kind;
  }
  uint32_t optional[] = {Group, 0, 2, 0, 0, 0, Vertex, 0, 1, 0, 0, 0};
  assert(valid(optional, 12, NULL, 0));
  optional[11] = 1;
  assert(valid(optional, 12, NULL, 0));
  optional[10] = 4;
  assert(!valid(optional, 12, NULL, 0));
  uint32_t batch[Limit * Width] = {0};
  for (unsigned i = 0; i < Limit; i++)
    batch[i * Width] = Draw;
  assert(valid(batch, Limit * Width, NULL, 0));
  puts("Packet tests passed");
}
