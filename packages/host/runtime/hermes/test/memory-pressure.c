// Exercise the real phone window's SDL watch without a display or a GPU.
// Run with memory-pressure.sh. Only the surface operations are stubbed.
#include "../window-phone.c"
#include <assert.h>

void hylo_phone_draws(bool active) { (void)active; }
void hylo_phone_place(SDL_Window *target, void *native_view) { (void)target, (void)native_view; }
WGPUSurface hylo_surface_create(WGPUInstance gpu, SDL_Window *target, void **out) {
  (void)gpu, (void)target, (void)out;
  return NULL;
}
WGPUSurface hylo_phone_surface_again(WGPUInstance gpu, SDL_Window *target, void **out) {
  return hylo_surface_create(gpu, target, out);
}
void wgpuSurfaceUnconfigure(WGPUSurface surface) { (void)surface; }
void wgpuSurfaceRelease(WGPUSurface surface) { (void)surface; }

static void send_event(SDL_EventType type) {
  SDL_Event event = {.type = type};
  assert(SDL_PushEvent(&event));
}

int main(void) {
  assert(SDL_Init(SDL_INIT_EVENTS));
  void *out;
  hylo_phone_surface_create(NULL, NULL, &out);
  assert(hylo_phone_paused() == 0);
  send_event(SDL_EVENT_LOW_MEMORY);
  send_event(SDL_EVENT_LOW_MEMORY);
  assert(hylo_phone_paused() == 2);
  assert(hylo_phone_paused() == 0);
  send_event(SDL_EVENT_WILL_ENTER_BACKGROUND);
  send_event(SDL_EVENT_LOW_MEMORY);
  assert(hylo_phone_paused() == 3);
  assert(hylo_phone_paused() == 1);
  send_event(SDL_EVENT_DID_ENTER_FOREGROUND);
  assert(hylo_phone_paused() == 0);
  hylo_phone_surface_release(NULL);
  send_event(SDL_EVENT_LOW_MEMORY);
  assert(hylo_phone_paused() == 0);
  SDL_Quit();
  puts("SDL memory trim, pause, resume and watcher removal passed");
}
