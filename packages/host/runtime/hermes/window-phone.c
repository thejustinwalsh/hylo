// What phones need of webgpu/window.c, without a change in it: window-phone.h
// gives window.c these functions in place of wgpu's and SDL's.
//
// A phone takes the window away while the app is in the background, so the
// surface that window.c got at the start is only a name here. `current` is the
// real one, and there is none in the background.
#include "window-phone.h"
#include "../../webgpu/surface.h"
#include "window-phone-system.h"
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>

static bool SDLCALL follow_app(void *data, SDL_Event *event);
static WGPUInstance instance;
static SDL_Window *window;
static void *view;
static WGPUSurface current;
static bool configured;
static bool paused;
// SDL notifies event watchers directly. Coalesce repeated OS cache trim hints
// until the page thread can run, including notifications during suspension.
static atomic_bool memory_pressure;
static bool pump_ends;
static int failures;

#ifdef __APPLE__
/** webgpu/shaders.m has the one of macOS. A mouse on an iPad scrolls as far as in browsers. */
void hylo_wheel_pixels(float *x, float *y) { *x *= 100, *y *= 100; }
#endif

/** The window of a phone cannot be transparent. The desktop fades its splash with it. */
bool hylo_phone_window_opacity(SDL_Window *target, float opacity) {
  (void)target, (void)opacity;
  return true;
}

// --- The next page ---

// location.reload() starts the page again in this program. The window stays, with the last picture
// of the page, until the next one draws, as in browsers.
static bool keeps;
static SDL_Window *kept;
void hylo_phone_keep_window(void) {
  keeps = true;
  if (window) SDL_StopTextInput(window);
}
SDL_Window *hylo_phone_window_create(const char *title, int width, int height, SDL_WindowFlags flags) {
  keeps = false;
  if (!kept) return SDL_CreateWindow(title, width, height, flags);
  SDL_Window *again = kept;
  kept = NULL;
  return again;
}
void hylo_phone_window_destroy(SDL_Window *old) {
  if (keeps) kept = old;
  else SDL_DestroyWindow(old);
}
void hylo_phone_quit_system(SDL_InitFlags flags) {
  if (!keeps) SDL_QuitSubSystem(flags);
}
void hylo_phone_destroy_view(void *old) {
  if (keeps) return;
  hylo_surface_destroy_view(old);
  view = NULL;
}

// --- Frames ---

// The display's ticks. A frame starts after one, and the page's loop waits for it: a worker's
// message or a timer can end that wait, and a wait inside of wgpu or Metal cannot be ended.
static _Atomic(uint32_t) ticks;
static _Atomic(uint64_t) ticked_at, between = 16666667;
static _Atomic(uint32_t) taken;

void hylo_phone_ticked(uint64_t nanoseconds_between) {
  if (nanoseconds_between) between = nanoseconds_between;
  ticked_at = SDL_GetTicksNS();
  ticks++;
}
bool hylo_phone_idle(void) { return ticks - taken > 10; }

#ifdef HYLO_MEASURE
// For each frame: the number of its tick, and in microseconds how long after the tick it
// asked for its picture, and the time in that call, in the page and in the present call.
typedef struct {
  uint32_t tick, late, acquire, page, present;
} Pace;
static Pace paces[4096];
static size_t paced;
static uint64_t acquired_at;
void hylo_phone_print_paces(void) {
  printf("PACE [");
  for (size_t i = 0; i < paced; i++)
    printf("%s[%u,%u,%u,%u,%u]", i ? "," : "", paces[i].tick, paces[i].late, paces[i].acquire,
           paces[i].page, paces[i].present);
  printf("]\nTICK %.3f ms\n", (double)between / SDL_NS_PER_MS);
  fflush(stdout);
}
#endif

/** Milliseconds until the next frame can start, or 0. */
double hylo_phone_frame_wait(void) {
  if (paused || !current) return 0;
  // After a slow frame the tick is already there.
  if (ticks != taken) return 0;
  hylo_phone_watch_display();
  uint64_t age = SDL_GetTicksNS() - ticked_at;
  // The display can also stop to tick.
  if (age > 100 * SDL_NS_PER_MS) return 0;
  // iOS lets a sleep last a part longer than asked, so the last ones are short.
  double left = age < between ? (double)(between - age) / SDL_NS_PER_MS : 0;
  return left > 1 ? left * 0.8 : 0.2;
}

// --- The surface ---

static void drop_surface(void) {
  if (!current) return;
  if (configured) wgpuSurfaceUnconfigure(current);
  wgpuSurfaceRelease(current);
  current = NULL;
  configured = false;
  hylo_phone_draws(false);
}

static void make_surface(void) {
  if (current || paused || !window) return;
  hylo_phone_draws(true);
  current = view ? hylo_phone_surface_again(instance, window, &view) : hylo_surface_create(instance, window, &view);
  if (!current) hylo_phone_draws(false);
}

WGPUSurface hylo_phone_surface_create(WGPUInstance gpu, SDL_Window *target, void **out) {
  // Fingers come as touches. SDL would also move a mouse with the first one.
  SDL_SetHint(SDL_HINT_TOUCH_MOUSE_EVENTS, "0");
  SDL_SetHint(SDL_HINT_MOUSE_TOUCH_EVENTS, "0");
  SDL_AddEventWatch(follow_app, NULL);
  instance = gpu;
  window = target;
  make_surface();
  *out = view;
  if (current) hylo_phone_place(target, view);
  return current;
}
void hylo_phone_surface_release(WGPUSurface surface) {
  (void)surface;
  SDL_RemoveEventWatch(follow_app, NULL);
  drop_surface();
  window = NULL;
}

// Vulkan on Android offers one alpha mode, "inherit": the system's window decides,
// and SDL's window is opaque. window.c asks for "opaque" or "premultiplied". On an
// opaque window both are the same picture, so both are offered, and "inherit" is set.
static const WGPUCompositeAlphaMode offered[] = {WGPUCompositeAlphaMode_Opaque,
                                                 WGPUCompositeAlphaMode_Premultiplied};
static const WGPUCompositeAlphaMode *own; // wgpu's list, which wgpu must free

WGPUStatus hylo_phone_surface_capabilities(WGPUSurface surface, WGPUAdapter adapter,
                                           WGPUSurfaceCapabilities *caps) {
  (void)surface;
  if (!current) return WGPUStatus_Error;
  WGPUStatus status = wgpuSurfaceGetCapabilities(current, adapter, caps);
  if (status == WGPUStatus_Success && caps->alphaModeCount == 1 &&
      caps->alphaModes[0] == WGPUCompositeAlphaMode_Inherit) {
    own = caps->alphaModes;
    caps->alphaModes = offered;
    caps->alphaModeCount = 2;
  }
  return status;
}
void hylo_phone_free_capabilities(WGPUSurfaceCapabilities caps) {
  if (caps.alphaModes == offered) {
    caps.alphaModes = own;
    caps.alphaModeCount = 1;
  }
  wgpuSurfaceCapabilitiesFreeMembers(caps);
}
void hylo_phone_surface_configure(WGPUSurface surface, const WGPUSurfaceConfiguration *config) {
  (void)surface;
  if (!current) return;
  WGPUSurfaceConfiguration copy = *config;
  if (own) copy.alphaMode = WGPUCompositeAlphaMode_Inherit;
  wgpuSurfaceConfigure(current, &copy);
  configured = true;
}
void hylo_phone_surface_unconfigure(WGPUSurface surface) {
  (void)surface;
  if (current && configured) wgpuSurfaceUnconfigure(current);
  configured = false;
}
void hylo_phone_surface_texture(WGPUSurface surface, WGPUSurfaceTexture *frame) {
  (void)surface;
  // The caller skips the frame after a timeout, and configures the surface after "outdated".
  if (paused || !current) {
    frame->status = WGPUSurfaceGetCurrentTextureStatus_Timeout;
    return;
  }
  if (!configured) {
    frame->status = WGPUSurfaceGetCurrentTextureStatus_Outdated;
    return;
  }
  // Only for a frame that did not wait in the loop.
  for (double wait; (wait = hylo_phone_frame_wait()) > 0;) SDL_DelayNS((Uint64)(wait * SDL_NS_PER_MS));
  taken = ticks;
#ifdef HYLO_MEASURE
  uint64_t from = SDL_GetTicksNS();
  Pace *pace = &paces[paced % 4096];
  *pace = (Pace){.tick = taken, .late = (uint32_t)((from - ticked_at) / 1000)};
#endif
  wgpuSurfaceGetCurrentTexture(current, frame);
#ifdef HYLO_MEASURE
  acquired_at = SDL_GetTicksNS();
  pace->acquire = (uint32_t)((acquired_at - from) / 1000);
#endif
  bool lost = frame->status == WGPUSurfaceGetCurrentTextureStatus_Lost ||
              frame->status == WGPUSurfaceGetCurrentTextureStatus_Error;
  if (!lost) {
    failures = 0;
    return;
  }
  // Android can take the window before its event says so. A surface that stays
  // broken is an error, which the caller reports.
  if (++failures > 30) return;
  if (frame->texture) wgpuTextureRelease(frame->texture);
  frame->texture = NULL;
  drop_surface();
  frame->status = WGPUSurfaceGetCurrentTextureStatus_Timeout;
}
WGPUStatus hylo_phone_surface_present(WGPUSurface surface) {
  (void)surface;
#ifdef HYLO_MEASURE
  uint64_t from = SDL_GetTicksNS();
  WGPUStatus status = current ? wgpuSurfacePresent(current) : WGPUStatus_Success;
  if (paced < 4095) {
    paces[paced].page = (uint32_t)((from - acquired_at) / 1000);
    paces[paced++].present = (uint32_t)((SDL_GetTicksNS() - from) / 1000);
  }
  return status;
#else
  return current ? wgpuSurfacePresent(current) : WGPUStatus_Success;
#endif
}

// --- Events ---

typedef struct {
  double kind, finger, x, y, pressure;
} Touch;
static Touch *touches;
static size_t touch_count, touch_next, touch_room;

static void add_touch(double kind, const SDL_TouchFingerEvent *event) {
  if (touch_next == touch_count) touch_next = touch_count = 0;
  if (touch_count == touch_room) {
    size_t room = touch_room ? touch_room * 2 : 64;
    Touch *more = realloc(touches, room * sizeof *more);
    if (!more) return;
    touches = more;
    touch_room = room;
  }
  float x = event->x, y = event->y;
  hylo_phone_touch_point(window, view, &x, &y);
  touches[touch_count++] = (Touch){kind, (double)event->fingerID, x, y, event->pressure};
}

/** SDL never queues these events. It calls this inside of SDL_PollEvent. */
static bool SDLCALL follow_app(void *data, SDL_Event *event) {
  (void)data;
  if (event->type == SDL_EVENT_LOW_MEMORY) memory_pressure = true;
  if (event->type == SDL_EVENT_WILL_ENTER_BACKGROUND) paused = pump_ends = true;
  if (event->type == SDL_EVENT_DID_ENTER_FOREGROUND) paused = false;
  return true;
}

/** Give window.c every event, and keep the ones that it does not know. */
bool hylo_phone_poll_event(SDL_Event *event) {
  // SDL's next call would wait until the app returns, and the page would not know
  // that it was away. window.c calls again after the page does.
  if (pump_ends) {
    pump_ends = false;
    return false;
  }
  if (!SDL_PollEvent(event)) {
    pump_ends = false;
    make_surface();
    return false;
  }
  switch (event->type) {
  case SDL_EVENT_FINGER_DOWN: add_touch(0, &event->tfinger); break;
  case SDL_EVENT_FINGER_MOTION: add_touch(1, &event->tfinger); break;
  case SDL_EVENT_FINGER_UP: add_touch(2, &event->tfinger); break;
  case SDL_EVENT_FINGER_CANCELED: add_touch(3, &event->tfinger); break;
  default: break;
  }
  return true;
}

/** Without a surface the window counts as minimized, and the host draws nothing. */
SDL_WindowFlags hylo_phone_window_flags(SDL_Window *target) {
  return SDL_GetWindowFlags(target) | (paused || !current ? SDL_WINDOW_MINIMIZED : 0);
}
bool hylo_phone_window_size(SDL_Window *target, int *width, int *height) {
#ifdef HYLO_TEST_WINDOW // Tests draw off screen at the size of the desktop's run.
  return (void)target, *width = 1280, *height = 800, true;
#endif
  return hylo_phone_size(target, view, width, height, false);
}
bool hylo_phone_window_pixels(SDL_Window *target, int *width, int *height) {
#ifdef HYLO_TEST_WINDOW
  return (void)target, *width = 2560, *height = 1600, true;
#endif
  return hylo_phone_size(target, view, width, height, true);
}

// --- The keyboard ---

static SDL_TextInputType text_type = SDL_TEXTINPUT_TYPE_TEXT;
static bool text_lines;

bool hylo_phone_text_area(SDL_Window *target, const SDL_Rect *area, int cursor) {
  SDL_Rect place = *area;
  hylo_phone_text_rect(target, &place);
  return SDL_SetTextInputArea(target, &place, cursor);
}
bool hylo_phone_start_text(SDL_Window *target) {
  SDL_PropertiesID properties = SDL_CreateProperties();
  SDL_SetNumberProperty(properties, SDL_PROP_TEXTINPUT_TYPE_NUMBER, text_type);
  SDL_SetBooleanProperty(properties, SDL_PROP_TEXTINPUT_MULTILINE_BOOLEAN, text_lines);
  bool ok = SDL_StartTextInputWithProperties(target, properties);
  SDL_DestroyProperties(properties);
  return ok;
}
/** The keyboard for the next field: 0 text, 1 email, 2 password or 3 number. */
void hylo_phone_text_type(uint32_t type, bool lines) {
  static const SDL_TextInputType types[] = {
      SDL_TEXTINPUT_TYPE_TEXT, SDL_TEXTINPUT_TYPE_TEXT_EMAIL, SDL_TEXTINPUT_TYPE_TEXT_PASSWORD_HIDDEN,
      SDL_TEXTINPUT_TYPE_NUMBER};
  text_type = types[type < 4 ? type : 0];
  text_lines = lines;
}
/** Call it when all typed text has reached the page. */
void hylo_phone_text_before(const char *text) {
  if (window && text && SDL_TextInputActive(window)) hylo_phone_set_text_before(window, text);
}
/** Whether the keyboard is open. The player can close it, and the field keeps the focus. */
int32_t hylo_phone_types(void) { return window && SDL_TextInputActive(window); }

// --- For phone/host.ts ---

int32_t hylo_phone_open_url(const char *url) { return url && hylo_phone_open_address(url); }

/** Take the oldest touch: 0 down, 1 move, 2 up or 3 cancel, the finger, the place
 *  in points of the page, and the pressure. */
int32_t hylo_phone_next_touch(double *out) {
  if (touch_next == touch_count) return 0;
  Touch *touch = &touches[touch_next++];
  out[0] = touch->kind, out[1] = touch->finger, out[2] = touch->x, out[3] = touch->y;
  out[4] = touch->pressure;
  return 1;
}
// Keep the existing lifecycle poll. Bit 0 is persistent, bit 1 is consumed once.
int32_t hylo_phone_paused(void) {
  bool trim = atomic_load_explicit(&memory_pressure, memory_order_relaxed) &&
              atomic_exchange(&memory_pressure, false);
  return (paused ? 1 : 0) | (trim ? 2 : 0);
}
/** Give the surface back to the system. The next one comes when the app returns. */
void hylo_phone_leave(void) {
  if (paused) drop_surface();
}
/** What covers the page: top, right, bottom and left, in points. */
void hylo_phone_safe_area(float *out) { hylo_phone_insets(window, out); }
/** Whether a keyboard covers a part of the page. `out` gets the place and size of the rest. */
int32_t hylo_phone_visible_area(float *out) { return window && hylo_phone_visible(window, out); }

// window.c starts a thread for each pipeline that it makes away from the page. Here a few
// threads stay and take the jobs in turn, because a driver may keep memory for each thread
// that ever called it: the Android emulator's keeps 4.7 MB. There are as many as async-pipelines.ts
// has jobs at once.
typedef struct Job {
    SDL_ThreadFunction run;
    void *data;
    struct Job *next;
    bool later;
} Job;

static SDL_Mutex *jobs_lock;
static SDL_Condition *jobs_wanted, *job_ended;
static Job *first_job;
static int threads, idle_threads, waiting_jobs;
// Jobs for later come after all others, and only so many run at a time: the system's compiler of
// shaders has one queue, and what the page needs now would wait there behind them.
static int most_later, later_running;
static bool for_later;
static bool can_run(void) { return first_job && (!first_job->later || later_running < most_later); }

static int run_jobs(void *unused) {
    (void)unused;
    SDL_LockMutex(jobs_lock);
    for (;;) {
        idle_threads++;
        SDL_BroadcastCondition(job_ended);
        while (!can_run()) SDL_WaitCondition(jobs_wanted, jobs_lock);
        idle_threads--;
        Job *job = first_job;
        first_job = job->next;
        bool later = job->later;
        if (later) later_running++;
        else waiting_jobs--;
        SDL_UnlockMutex(jobs_lock);
        job->run(job->data);
        free(job);
        SDL_LockMutex(jobs_lock);
        if (later) later_running--;
        SDL_BroadcastCondition(job_ended);
    }
    return 0;
}

/// From now on jobs are for later, and at most this many of them run at a time. 0 ends that.
void hylo_phone_jobs_later(uint32_t most) {
    for_later = most > 0;
    if (most) most_later = (int)most;
}

/// Called on the thread of the page. Without a thread it gives null, and window.c does the job itself.
SDL_Thread *hylo_phone_run_job(SDL_PropertiesID options) {
    if (!jobs_lock) jobs_lock = SDL_CreateMutex();
    if (!jobs_wanted) jobs_wanted = SDL_CreateCondition();
    Job *job = calloc(1, sizeof(*job));
    if (!job_ended) job_ended = SDL_CreateCondition();
    if (!jobs_lock || !jobs_wanted || !job_ended || !job) return free(job), NULL;
    job->run = (SDL_ThreadFunction)SDL_GetPointerProperty(
        options, SDL_PROP_THREAD_CREATE_ENTRY_FUNCTION_POINTER, NULL);
    job->data = SDL_GetPointerProperty(options, SDL_PROP_THREAD_CREATE_USERDATA_POINTER, NULL);
    SDL_LockMutex(jobs_lock);
    job->later = for_later;
    int most = for_later ? most_later : SDL_max(2, SDL_GetNumLogicalCPUCores() - 2);
    bool taken = idle_threads > waiting_jobs || threads >= most;
    if (!taken) {
        // The same name and stack, with our loop in place of the job.
        SDL_SetPointerProperty(options, SDL_PROP_THREAD_CREATE_ENTRY_FUNCTION_POINTER, (void *)run_jobs);
        SDL_Thread *thread = SDL_CreateThreadWithProperties(options);
        if (thread) SDL_DetachThread(thread), threads++;
        // One that is busy can take the job later.
        taken = threads > 0;
    }
    if (taken) {
        Job **last = &first_job;
        while (*last && (job->later || !(*last)->later)) last = &(*last)->next;
        job->next = *last;
        *last = job;
        if (!job->later) waiting_jobs++;
        SDL_SignalCondition(jobs_wanted);
    }
    SDL_UnlockMutex(jobs_lock);
    if (!taken) return free(job), NULL;
    return (SDL_Thread *)&first_job;
}

bool hylo_pipeline_done(void *job);

/// The page needs this pipeline now. One that still waits is made here, before all others, and
/// one that a thread is making is waited for.
void hylo_phone_pipeline_now(void *pipeline) {
    if (hylo_pipeline_done(pipeline)) return;
    SDL_LockMutex(jobs_lock);
    for (Job **at = &first_job; *at; at = &(*at)->next) {
        Job *job = *at;
        if (job->data != pipeline) continue;
        *at = job->next;
        if (!job->later) waiting_jobs--;
        SDL_UnlockMutex(jobs_lock);
        job->run(job->data);
        return free(job);
    }
    while (!hylo_pipeline_done(pipeline)) SDL_WaitCondition(job_ended, jobs_lock);
    SDL_UnlockMutex(jobs_lock);
}

/// Before the page ends: the pipelines that wait are not made, and the ones in work are waited for.
void hylo_phone_end_jobs(void) {
    if (!jobs_lock) return;
    SDL_LockMutex(jobs_lock);
    while (first_job) {
        Job *job = first_job;
        first_job = job->next;
        free(job);
    }
    waiting_jobs = 0;
    while (idle_threads < threads) SDL_WaitCondition(job_ended, jobs_lock);
    SDL_UnlockMutex(jobs_lock);
}

/// The threads are detached already.
void hylo_phone_detach(SDL_Thread *thread) {
    (void)thread;
}
