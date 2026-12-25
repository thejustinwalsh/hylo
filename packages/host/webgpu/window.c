// SDL3 window and wgpu-native surface. They share the instance, adapter and
// device used by the Bun binding. surface.c has the part that differs by system.
#include <SDL3/SDL.h>
#include <webgpu.h>
#include <wgpu.h>
#include "surface.h"
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// Keys received between two frames. Later keys are dropped when it is full.
#define KEY_QUEUE 64
#define KEY_TEXT 60
// Pointer events between two frames. Moves in a row count as one.
#define POINTER_QUEUE 64
// The web has four places for gamepads.
#define GAMEPADS 4
// Marks a key of a scripted run, for which the system gives no text.
#define PUSHED_KEY 0xffff

// A key, or a piece of the text that keys or an input method typed.
typedef struct {
    SDL_KeyboardEvent key;
    char text[KEY_TEXT + 1];
    // An input method still composes the text, with the caret there.
    bool composing;
    int32_t start, length;
} HyloKey;

// Files that the player dropped or chose. A zero byte ends each path.
typedef struct {
    char *data;
    size_t size;
} HyloPaths;

enum { POINTER_MOVE = 1, POINTER_DOWN, POINTER_UP, POINTER_WHEEL, POINTER_LEAVE };

typedef struct {
    uint32_t kind;
    float x, y;
    float dx, dy; // how far the pointer moved, or the page scrolls
    uint32_t button;
    uint32_t buttons;
    SDL_Keymod modifiers;
} HyloPointer;

enum { DROP_OVER = 1, DROP_LEAVE = 2, DROP_FILES = 4 };

typedef struct {
    SDL_Window *window;
    void *view;             // the Metal view on macOS, else NULL
    WGPUInstance instance;  // borrowed from the JS GPU
    WGPUSurface surface;
    WGPUAdapter adapter;    // borrowed after ownership transfers to JS
    WGPUDevice device;      // borrowed from JS
    WGPUTextureFormat preferred;
    WGPUTextureUsage usages;
    bool configured;
    bool outstanding;
    bool closing;
    int32_t metrics[4];
    HyloKey keys[KEY_QUEUE];
    uint32_t key_head;
    uint32_t key_count;
    HyloPointer pointers[POINTER_QUEUE];
    uint32_t pointer_head;
    uint32_t pointer_count;
    uint32_t held; // MouseEvent.buttons
    SDL_Cursor *cursors[SDL_SYSTEM_CURSOR_COUNT];
    SDL_Cursor *image_cursor;
    bool gamepads_on;
    SDL_Gamepad *gamepads[GAMEPADS];
    char *clipboard;
    uint32_t drop; // DROP_OVER, DROP_LEAVE and DROP_FILES since the last question
    float drop_x, drop_y;
    HyloPaths dropped;
    HyloPaths chosen;
    SDL_Keymod pushed; // the modifiers that a scripted run holds
} HyloWindow;

static char error_text[512];
static bool active;

// What the file dialog gave. It can call back from a thread of its own.
static void *answer;

static int fail(const char *operation, const char *message) {
    SDL_snprintf(error_text, sizeof(error_text), "%s: %s", operation, message);
    return 0;
}

const char *hylo_window_error(void) {
    return error_text;
}

static bool read_metrics(HyloWindow *host) {
    return SDL_GetWindowSize(host->window, &host->metrics[0], &host->metrics[1]) &&
           SDL_GetWindowSizeInPixels(host->window, &host->metrics[2], &host->metrics[3]);
}

void hylo_window_close(HyloWindow *host) {
    if (!host) return;
    if (host->configured) wgpuSurfaceUnconfigure(host->surface);
    if (host->surface) wgpuSurfaceRelease(host->surface);
    hylo_surface_destroy_view(host->view);
    if (host->window) SDL_DestroyWindow(host->window);
    SDL_free(host->clipboard);
    SDL_free(host->dropped.data);
    SDL_free(host->chosen.data);
    for (int i = 0; i < SDL_SYSTEM_CURSOR_COUNT; ++i) SDL_DestroyCursor(host->cursors[i]);
    SDL_DestroyCursor(host->image_cursor);
    for (int i = 0; i < GAMEPADS; ++i) SDL_CloseGamepad(host->gamepads[i]);
    if (host->gamepads_on) SDL_QuitSubSystem(SDL_INIT_GAMEPAD);
#ifdef __APPLE__
    SDL_SetEventFilter(NULL, NULL);
#endif
    SDL_QuitSubSystem(SDL_INIT_VIDEO);
    active = false;
    free(host);
}

#ifdef __APPLE__
// SDL gives a wheel's notches and a trackpad's pixels in one unit. Take both in
// pixels from the system's event while it is there.
static bool measure_wheel(void *unused, SDL_Event *event) {
    (void)unused;
    if (event->type == SDL_EVENT_MOUSE_WHEEL) hylo_wheel_pixels(&event->wheel.x, &event->wheel.y);
    return true;
}
#define WHEEL_PIXELS 1.f
#else
// How far a notch scrolls in browsers.
#define WHEEL_PIXELS 100.f
#endif

HyloWindow *hylo_window_create(WGPUInstance instance, const char *title, int32_t width, int32_t height, bool hidden, bool background) {
    if (active || !instance || !title || width <= 0 || height <= 0) {
        fail("create window", "expected a valid instance and a single positive-sized window");
        return NULL;
    }
    // An off-screen run stays out of the Dock and does not take the keyboard.
    if (background) SDL_SetHint(SDL_HINT_MAC_BACKGROUND_APP, "1");
    // The page draws the text that an input method composes.
    SDL_SetHint(SDL_HINT_IME_IMPLEMENTED_UI, "composition");
    if (!hylo_surface_prepare() || !SDL_Init(SDL_INIT_VIDEO)) {
        fail("SDL_Init", SDL_GetError());
        return NULL;
    }
    HyloWindow *host = calloc(1, sizeof(*host));
    if (!host) {
        SDL_QuitSubSystem(SDL_INIT_VIDEO);
        fail("create window", "out of memory");
        return NULL;
    }
    active = true;
#ifdef __APPLE__
    SDL_SetEventFilter(measure_wheel, NULL);
#endif
    host->instance = instance;
    host->window = SDL_CreateWindow(title, width, height,
        hylo_surface_window_flags() | SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY |
        (hidden ? SDL_WINDOW_HIDDEN : 0));
    if (!host->window) goto sdl_error;
    SDL_ClearError();
    host->surface = hylo_surface_create(instance, host->window, &host->view);
    if (!host->surface) {
        if (*SDL_GetError()) goto sdl_error;
        fail("create surface", "wgpuInstanceCreateSurface returned NULL");
        hylo_window_close(host);
        return NULL;
    }
    if (!hidden && (!SDL_ShowWindow(host->window) || !SDL_RaiseWindow(host->window))) goto sdl_error;
    if (!read_metrics(host)) goto sdl_error;
    return host;

sdl_error:
    fail("create SDL window", SDL_GetError());
    hylo_window_close(host);
    return NULL;
}

static HyloKey *add_key(HyloWindow *host) {
    if (host->key_count == KEY_QUEUE) return NULL;
    HyloKey *entry = &host->keys[(host->key_head + host->key_count++) % KEY_QUEUE];
    entry->text[0] = 0;
    entry->composing = false;
    return entry;
}

// An input method can type a whole sentence at once. Cut it between characters.
static void add_text(HyloWindow *host, const char *text) {
    while (*text) {
        size_t size = SDL_strlen(text);
        if (size > KEY_TEXT) {
            size = KEY_TEXT;
            while (((unsigned char)text[size] & 0xc0) == 0x80) --size;
        }
        HyloKey *entry = add_key(host);
        if (!entry || !size) return;
        memcpy(entry->text, text, size);
        entry->text[size] = 0;
        text += size;
    }
}

static void add_composed(HyloWindow *host, const SDL_TextEditingEvent *event) {
    HyloKey *entry = add_key(host);
    if (!entry) return;
    SDL_utf8strlcpy(entry->text, event->text ? event->text : "", sizeof entry->text);
    entry->composing = true;
    entry->start = event->start;
    entry->length = event->length;
}

static bool add_path(HyloPaths *paths, const char *path) {
    const size_t size = SDL_strlen(path) + 1;
    char *data = SDL_realloc(paths->data, paths->size + size);
    if (!data) return false;
    memcpy(data + paths->size, path, size);
    *paths = (HyloPaths){data, paths->size + size};
    return true;
}

static void take_drop(HyloWindow *host, const SDL_DropEvent *event) {
    if (event->type == SDL_EVENT_DROP_BEGIN) {
        SDL_free(host->dropped.data);
        host->dropped = (HyloPaths){0};
        return;
    }
    if (event->type == SDL_EVENT_DROP_POSITION) {
        host->drop = (host->drop & DROP_FILES) | DROP_OVER;
        host->drop_x = event->x;
        host->drop_y = event->y;
    } else if (event->type == SDL_EVENT_DROP_FILE && event->data) {
        add_path(&host->dropped, event->data);
    } else if (event->type == SDL_EVENT_DROP_COMPLETE) {
        host->drop |= host->dropped.size ? DROP_FILES : DROP_LEAVE;
    }
}

static uint32_t held_buttons(SDL_MouseButtonFlags held) {
    return ((held & SDL_BUTTON_LMASK) ? 1u : 0u) | ((held & SDL_BUTTON_RMASK) ? 2u : 0u) |
           ((held & SDL_BUTTON_MMASK) ? 4u : 0u) | ((held & SDL_BUTTON_X1MASK) ? 8u : 0u) |
           ((held & SDL_BUTTON_X2MASK) ? 16u : 0u);
}

static void add_pointer(HyloWindow *host, HyloPointer event) {
    event.modifiers = SDL_GetModState();
    if (host->pointer_count) {
        HyloPointer *last = &host->pointers[(host->pointer_head + host->pointer_count - 1) % POINTER_QUEUE];
        const bool adds = event.kind == POINTER_MOVE || event.kind == POINTER_WHEEL;
        if (adds && last->kind == event.kind && last->modifiers == event.modifiers) {
            event.dx += last->dx;
            event.dy += last->dy;
            *last = event;
            return;
        }
    }
    if (host->pointer_count == POINTER_QUEUE) return;
    host->pointers[(host->pointer_head + host->pointer_count++) % POINTER_QUEUE] = event;
}

static void take_pointer(HyloWindow *host, const SDL_Event *event) {
    // SDL counts left, middle and right from 1, as browsers do from 0.
    if (event->type == SDL_EVENT_MOUSE_MOTION) {
        host->held = held_buttons(event->motion.state);
        add_pointer(host, (HyloPointer){.kind = POINTER_MOVE, .x = event->motion.x, .y = event->motion.y,
                                        .dx = event->motion.xrel, .dy = event->motion.yrel, .buttons = host->held});
    } else if (event->type == SDL_EVENT_MOUSE_WHEEL) {
        add_pointer(host, (HyloPointer){.kind = POINTER_WHEEL, .x = event->wheel.mouse_x, .y = event->wheel.mouse_y,
                                        .dx = event->wheel.x * WHEEL_PIXELS, .dy = -event->wheel.y * WHEEL_PIXELS,
                                        .buttons = host->held});
    } else if (event->button.button >= SDL_BUTTON_LEFT && event->button.button <= SDL_BUTTON_X2) {
        const uint32_t bit = held_buttons(SDL_BUTTON_MASK(event->button.button));
        host->held = event->button.down ? host->held | bit : host->held & ~bit;
        add_pointer(host, (HyloPointer){.kind = event->button.down ? POINTER_DOWN : POINTER_UP,
                                        .x = event->button.x, .y = event->button.y,
                                        .button = event->button.button - 1u, .buttons = host->held});
    }
}

static void take_gamepad(HyloWindow *host, const SDL_GamepadDeviceEvent *event) {
    for (int i = 0; i < GAMEPADS; ++i) {
        SDL_Gamepad *pad = host->gamepads[i];
        if (event->type == SDL_EVENT_GAMEPAD_REMOVED && pad && SDL_GetGamepadID(pad) == event->which) {
            SDL_CloseGamepad(pad);
            host->gamepads[i] = NULL;
            return;
        }
        if (event->type == SDL_EVENT_GAMEPAD_ADDED && !pad) {
            host->gamepads[i] = SDL_OpenGamepad(event->which);
            return;
        }
    }
}

int32_t hylo_window_pump(HyloWindow *host) {
    if (!host) return -1;
    SDL_Event event;
    const SDL_WindowID id = SDL_GetWindowID(host->window);
    while (SDL_PollEvent(&event)) {
        if (event.type == SDL_EVENT_QUIT ||
            (event.type == SDL_EVENT_WINDOW_CLOSE_REQUESTED && event.window.windowID == id)) {
            host->closing = true;
        } else if ((event.type == SDL_EVENT_KEY_DOWN || event.type == SDL_EVENT_KEY_UP) &&
                   event.key.windowID == id) {
            HyloKey *entry = add_key(host);
            if (entry) entry->key = event.key;
        } else if (event.type == SDL_EVENT_TEXT_INPUT && event.text.windowID == id) {
            add_text(host, event.text.text);
        } else if (event.type == SDL_EVENT_TEXT_EDITING && event.edit.windowID == id) {
            add_composed(host, &event.edit);
        } else if (event.type >= SDL_EVENT_DROP_FILE && event.type <= SDL_EVENT_DROP_POSITION) {
            take_drop(host, &event.drop);
        } else if ((event.type == SDL_EVENT_MOUSE_MOTION && event.motion.windowID == id) ||
                   ((event.type == SDL_EVENT_MOUSE_BUTTON_DOWN || event.type == SDL_EVENT_MOUSE_BUTTON_UP) &&
                    event.button.windowID == id) ||
                   (event.type == SDL_EVENT_MOUSE_WHEEL && event.wheel.windowID == id)) {
            take_pointer(host, &event);
        } else if (event.type == SDL_EVENT_WINDOW_MOUSE_LEAVE && event.window.windowID == id) {
            add_pointer(host, (HyloPointer){.kind = POINTER_LEAVE, .buttons = host->held});
        } else if (event.type == SDL_EVENT_GAMEPAD_ADDED || event.type == SDL_EVENT_GAMEPAD_REMOVED) {
            take_gamepad(host, &event.gdevice);
        }
    }
    if (!read_metrics(host)) {
        fail("read window size", SDL_GetError());
        return -1;
    }
    return host->closing ? 0 : 1;
}

int32_t hylo_window_metrics(HyloWindow *host, int32_t *out) {
    if (!host || !out || !read_metrics(host)) return fail("read window size", SDL_GetError());
    memcpy(out, host->metrics, sizeof(host->metrics));
    return 1;
}

int32_t hylo_window_resize(HyloWindow *host, int32_t width, int32_t height) {
    if (!host || width <= 0 || height <= 0) return fail("resize", "invalid window dimensions");
    if (!SDL_SetWindowSize(host->window, width, height)) return fail("SDL_SetWindowSize", SDL_GetError());
    return 1;
}

int32_t hylo_window_set_visible(HyloWindow *host, bool visible) {
    if (!host) return fail("visibility", "closed window");
    if (visible) {
        if (!SDL_ShowWindow(host->window) || !SDL_RaiseWindow(host->window))
            return fail("show window", SDL_GetError());
    } else if (!SDL_HideWindow(host->window)) {
        return fail("hide window", SDL_GetError());
    }
    return 1;
}

// Linux has no icon in the executable, so the window shows it.
int32_t hylo_window_set_icon(HyloWindow *host, const char *png) {
    SDL_Surface *icon = SDL_LoadPNG(png);
    const bool ok = icon && SDL_SetWindowIcon(host->window, icon);
    if (!ok) fail("set the window's icon", SDL_GetError());
    SDL_DestroySurface(icon);
    return ok;
}

int32_t hylo_window_set_opacity(HyloWindow *host, float opacity) {
    if (!host) return fail("opacity", "closed window");
    return SDL_SetWindowOpacity(host->window, opacity) ? 1 : fail("opacity", SDL_GetError());
}

int32_t hylo_window_hidden(HyloWindow *host) {
    if (!host) return 1;
    return (SDL_GetWindowFlags(host->window) & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) != 0;
}

// Take the oldest pointer event. `out` has 9 words: kind, x, y, two distances,
// button, held buttons, modifiers, and 0.
int32_t hylo_window_next_pointer(HyloWindow *host, float *out) {
    if (!host || !out || !host->pointer_count) return 0;
    const HyloPointer *event = &host->pointers[host->pointer_head];
    host->pointer_head = (host->pointer_head + 1) % POINTER_QUEUE;
    --host->pointer_count;
    out[0] = (float)event->kind;
    out[1] = event->x;
    out[2] = event->y;
    out[3] = event->dx;
    out[4] = event->dy;
    out[5] = (float)event->button;
    out[6] = (float)event->buttons;
    out[7] = (float)event->modifiers;
    out[8] = 0;
    return 1;
}

// 1: hidden or minimized, 2: has the keyboard, 4: fullscreen.
uint32_t hylo_window_state(HyloWindow *host) {
    if (!host) return 1;
    const SDL_WindowFlags flags = SDL_GetWindowFlags(host->window);
    return ((flags & (SDL_WINDOW_HIDDEN | SDL_WINDOW_MINIMIZED)) ? 1u : 0u) |
           ((flags & SDL_WINDOW_INPUT_FOCUS) ? 2u : 0u) |
           ((flags & SDL_WINDOW_FULLSCREEN) ? 4u : 0u) |
           (SDL_GetSystemTheme() == SDL_SYSTEM_THEME_DARK ? 8u : 0u);
}

int32_t hylo_window_set_title(HyloWindow *host, const char *title) {
    if (!host || !title) return fail("title", "closed window");
    return SDL_SetWindowTitle(host->window, title) ? 1 : fail("title", SDL_GetError());
}

// What the player dragged over the window since the last call: DROP_* values, and the place.
uint32_t hylo_window_take_drop(HyloWindow *host, float *at) {
    if (!host || !at) return 0;
    const uint32_t drop = host->drop;
    host->drop = 0;
    at[0] = host->drop_x;
    at[1] = host->drop_y;
    return drop;
}

// The dropped files, until the next drop.
const void *hylo_window_dropped(HyloWindow *host, uint64_t *size) {
    if (!host || !size) return NULL;
    *size = host->dropped.size;
    return host->dropped.data;
}

static void SDLCALL files_chosen(void *unused, const char *const *files, int filter) {
    (void)unused;
    (void)filter;
    HyloPaths *paths = SDL_calloc(1, sizeof *paths);
    if (!paths) return;
    // SDL gives no list after an error. The page then hears that nothing was chosen.
    if (!files) SDL_Log("The file dialog failed: %s", SDL_GetError());
    for (; files && *files; files++) add_path(paths, *files);
    HyloPaths *old = SDL_SetAtomicPointer(&answer, paths);
    if (old) SDL_free(old->data);
    SDL_free(old);
}

// Let the player choose files. `types` has extensions such as `png;jpg`, or nothing for all.
int32_t hylo_window_choose_files(HyloWindow *host, const char *types, bool many, bool folder) {
    static char pattern[512];
    static SDL_DialogFileFilter filter = {"Files", pattern};
    if (!host || !types) return fail("choose files", "closed window");
    SDL_strlcpy(pattern, types, sizeof pattern);
    if (folder) SDL_ShowOpenFolderDialog(files_chosen, NULL, host->window, NULL, many);
    else SDL_ShowOpenFileDialog(files_chosen, NULL, host->window, &filter, *pattern ? 1 : 0, NULL, many);
    return 1;
}

// The chosen files, until the next call. Returns NULL while the dialog is open.
const void *hylo_window_chosen(HyloWindow *host, uint64_t *size) {
    HyloPaths *paths = host && size ? SDL_SetAtomicPointer(&answer, NULL) : NULL;
    if (!paths) return NULL;
    SDL_free(host->chosen.data);
    host->chosen = *paths;
    SDL_free(paths);
    *size = host->chosen.size;
    return host->chosen.data ? host->chosen.data : "";
}

// The system may take a moment. hylo_window_state tells when it is done.
int32_t hylo_window_set_fullscreen(HyloWindow *host, bool on) {
    if (!host) return fail("fullscreen", "closed window");
    return SDL_SetWindowFullscreen(host->window, on) ? 1 : fail("fullscreen", SDL_GetError());
}

// Hide the pointer and keep it in place. Its events still have the distances.
int32_t hylo_window_lock_pointer(HyloWindow *host, bool on) {
    if (!host) return fail("lock pointer", "closed window");
    return SDL_SetWindowRelativeMouseMode(host->window, on) ? 1 : fail("lock pointer", SDL_GetError());
}

// `shape` is an SDL_SystemCursor, or -1 for no pointer.
int32_t hylo_window_set_cursor(HyloWindow *host, int32_t shape) {
    if (!host || shape >= SDL_SYSTEM_CURSOR_COUNT) return fail("cursor", "unknown shape");
    if (shape < 0) return SDL_HideCursor() ? 1 : fail("cursor", SDL_GetError());
    if (!host->cursors[shape]) host->cursors[shape] = SDL_CreateSystemCursor((SDL_SystemCursor)shape);
    if (!host->cursors[shape] || !SDL_SetCursor(host->cursors[shape]) || !SDL_ShowCursor())
        return fail("cursor", SDL_GetError());
    return 1;
}

// Show straight-alpha RGBA pixels as the pointer. `x` and `y` are the pixel that points.
int32_t hylo_window_set_image_cursor(HyloWindow *host, const void *pixels, int32_t width, int32_t height, int32_t x, int32_t y) {
    if (!host) return fail("cursor", "closed window");
    // The surface only borrows the pixels, and the cursor copies them.
    SDL_Surface *surface = SDL_CreateSurfaceFrom(width, height, SDL_PIXELFORMAT_RGBA32, (void *)pixels, width * 4);
    SDL_Cursor *cursor = surface ? SDL_CreateColorCursor(surface, x, y) : NULL;
    if (!cursor || !SDL_SetCursor(cursor) || !SDL_ShowCursor()) {
        fail("cursor", SDL_GetError());
        SDL_DestroySurface(surface);
        SDL_DestroyCursor(cursor);
        return 0;
    }
    SDL_DestroySurface(surface);
    SDL_DestroyCursor(host->image_cursor);
    host->image_cursor = cursor;
    return 1;
}

// Watch for gamepads. Those that are there already count as new.
int32_t hylo_window_start_gamepads(HyloWindow *host) {
    if (!host) return fail("gamepads", "closed window");
    if (!host->gamepads_on && !SDL_InitSubSystem(SDL_INIT_GAMEPAD)) return fail("gamepads", SDL_GetError());
    host->gamepads_on = true;
    return 1;
}

// Write the buttons and axes in the order of the web's standard mapping: 17 values
// from 0 to 1, then 4 from -1 to 1. Returns 0 when no gamepad has this place, else
// a number that differs for each gamepad that was connected.
uint32_t hylo_window_gamepad(HyloWindow *host, uint32_t index, float *out) {
    static const SDL_GamepadButton buttons[] = {
        SDL_GAMEPAD_BUTTON_SOUTH, SDL_GAMEPAD_BUTTON_EAST, SDL_GAMEPAD_BUTTON_WEST, SDL_GAMEPAD_BUTTON_NORTH,
        SDL_GAMEPAD_BUTTON_LEFT_SHOULDER, SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER,
        SDL_GAMEPAD_BUTTON_INVALID, SDL_GAMEPAD_BUTTON_INVALID, // the triggers
        SDL_GAMEPAD_BUTTON_BACK, SDL_GAMEPAD_BUTTON_START,
        SDL_GAMEPAD_BUTTON_LEFT_STICK, SDL_GAMEPAD_BUTTON_RIGHT_STICK,
        SDL_GAMEPAD_BUTTON_DPAD_UP, SDL_GAMEPAD_BUTTON_DPAD_DOWN,
        SDL_GAMEPAD_BUTTON_DPAD_LEFT, SDL_GAMEPAD_BUTTON_DPAD_RIGHT, SDL_GAMEPAD_BUTTON_GUIDE};
    static const SDL_GamepadAxis axes[] = {SDL_GAMEPAD_AXIS_LEFTX, SDL_GAMEPAD_AXIS_LEFTY,
                                           SDL_GAMEPAD_AXIS_RIGHTX, SDL_GAMEPAD_AXIS_RIGHTY};
    if (!host || !out || index >= GAMEPADS || !host->gamepads[index]) return 0;
    SDL_Gamepad *pad = host->gamepads[index];
    for (int i = 0; i < 17; ++i)
        out[i] = buttons[i] != SDL_GAMEPAD_BUTTON_INVALID && SDL_GetGamepadButton(pad, buttons[i]) ? 1.f : 0.f;
    out[6] = SDL_max(0.f, SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFT_TRIGGER) / 32767.f);
    out[7] = SDL_max(0.f, SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_RIGHT_TRIGGER) / 32767.f);
    for (int i = 0; i < 4; ++i) out[17 + i] = SDL_max(-1.f, SDL_GetGamepadAxis(pad, axes[i]) / 32767.f);
    return SDL_GetGamepadID(pad);
}

// The name as Chrome writes it. It stays valid until the next call.
const char *hylo_window_gamepad_name(HyloWindow *host, uint32_t index) {
    static char name[256];
    if (!host || index >= GAMEPADS || !host->gamepads[index]) return "";
    SDL_Gamepad *pad = host->gamepads[index];
    const char *given = SDL_GetGamepadName(pad);
    SDL_snprintf(name, sizeof(name), "%.180s (STANDARD GAMEPAD Vendor: %04x Product: %04x)",
                 given ? given : "Gamepad", SDL_GetGamepadVendor(pad), SDL_GetGamepadProduct(pad));
    return name;
}

// Strengths from 0 to 1. Returns 0 when the gamepad cannot shake.
int32_t hylo_window_shake_gamepad(HyloWindow *host, uint32_t index, float strong, float weak, uint32_t millis) {
    if (!host || index >= GAMEPADS || !host->gamepads[index]) return 0;
    return SDL_RumbleGamepad(host->gamepads[index], (Uint16)(SDL_clamp(strong, 0.f, 1.f) * 65535),
                             (Uint16)(SDL_clamp(weak, 0.f, 1.f) * 65535), millis);
}

// Take the oldest key and return 1: scancode, layout-dependent keycode, modifiers,
// down, repeat, scripted. For typed text return 2: the length in bytes, then UTF-8. `out` has
// 16 words.
int32_t hylo_window_next_key(HyloWindow *host, uint32_t *out) {
    if (!host || !out || !host->key_count) return 0;
    const HyloKey *entry = &host->keys[host->key_head];
    host->key_head = (host->key_head + 1) % KEY_QUEUE;
    --host->key_count;
    if (entry->text[0] || entry->composing) {
        out[0] = (uint32_t)SDL_strlen(entry->text);
        memcpy(out + 1, entry->text, out[0]);
        out[16] = (uint32_t)entry->start;
        out[17] = (uint32_t)entry->length;
        return entry->composing ? 3 : 2;
    }
    const SDL_KeyboardEvent *key = &entry->key;
    out[0] = (uint32_t)key->scancode;
    out[1] = SDL_GetKeyFromScancode(key->scancode, key->mod, false);
    out[2] = key->mod;
    out[3] = key->down;
    out[4] = key->repeat;
    out[5] = key->raw == PUSHED_KEY;
    return 1;
}

// Queue a key as SDL would, for scripted runs.
int32_t hylo_window_push_key(HyloWindow *host, uint32_t scancode, bool down) {
    if (!host) return fail("push key", "closed window");
    SDL_Event event = {0};
    event.key.type = down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP;
    event.key.windowID = SDL_GetWindowID(host->window);
    event.key.scancode = (SDL_Scancode)scancode;
    event.key.down = down;
    event.key.raw = PUSHED_KEY;
    static const SDL_Keymod modifiers[] = {SDL_KMOD_LCTRL, SDL_KMOD_LSHIFT, SDL_KMOD_LALT, SDL_KMOD_LGUI,
                                           SDL_KMOD_RCTRL, SDL_KMOD_RSHIFT, SDL_KMOD_RALT, SDL_KMOD_RGUI};
    if (scancode >= SDL_SCANCODE_LCTRL && scancode <= SDL_SCANCODE_RGUI) {
        const SDL_Keymod modifier = modifiers[scancode - SDL_SCANCODE_LCTRL];
        host->pushed = down ? host->pushed | modifier : host->pushed & ~modifier;
    }
    event.key.mod = host->pushed;
    if (!SDL_PushEvent(&event)) return fail("push key", SDL_GetError());
    return 1;
}

// While text is typed, keys also give their text, and an input method shows its
// choices beside the area.
int32_t hylo_window_text_input(HyloWindow *host, bool on, int32_t x, int32_t y, int32_t width, int32_t height) {
    if (!host) return fail("text input", "closed window");
    const SDL_Rect area = {x, y, width, height};
    if (on ? !SDL_SetTextInputArea(host->window, &area, 0) || !SDL_StartTextInput(host->window)
           : !SDL_StopTextInput(host->window))
        return fail("text input", SDL_GetError());
    return 1;
}

// The text stays valid until the next call.
const char *hylo_window_clipboard(HyloWindow *host) {
    if (!host) return "";
    SDL_free(host->clipboard);
    host->clipboard = SDL_GetClipboardText();
    return host->clipboard ? host->clipboard : "";
}

int32_t hylo_window_set_clipboard(HyloWindow *host, const char *text) {
    if (!host || !text) return fail("clipboard", "closed window");
    return SDL_SetClipboardText(text) ? 1 : fail("clipboard", SDL_GetError());
}

// Open an address in the player's browser or mail program.
int32_t hylo_window_open_url(const char *url) {
    if (!url) return fail("open", "no address");
    return SDL_OpenURL(url) ? 1 : fail("open", SDL_GetError());
}

// Start a program that goes on without this one. `arguments` has one in each line.
int32_t hylo_window_start_program(const char *arguments) {
    if (!arguments) return fail("start", "no program");
    char *text = SDL_strdup(arguments);
    size_t count = 1;
    for (const char *at = arguments; *at; at++) count += *at == '\n';
    const char **list = SDL_calloc(count + 1, sizeof *list);
    if (!text || !list) {
        SDL_free(text);
        SDL_free(list);
        return fail("start", "out of memory");
    }
    char *at = text;
    for (size_t i = 0; i < count; i++) {
        list[i] = at;
        char *end = SDL_strchr(at, '\n');
        if (!end) break;
        *end = 0;
        at = end + 1;
    }
    SDL_Process *process = SDL_CreateProcess(list, false);
    SDL_free(text);
    SDL_free(list);
    if (!process) return fail("start", SDL_GetError());
    // This frees what SDL knows about it, and does not stop it.
    SDL_DestroyProcess(process);
    return 1;
}

typedef struct {
    WGPUAdapter adapter;
    bool done;
    bool abandoned;
    char message[256];
} AdapterRequest;

// AllowProcessEvents callbacks are delivered on the caller's event pump. On a
// timeout the callback's heap state remains owned until the producer settles.
static void adapter_ready(WGPURequestAdapterStatus status, WGPUAdapter adapter,
                          WGPUStringView message, void *userdata, void *unused) {
    (void)unused;
    AdapterRequest *request = userdata;
    if (request->abandoned) {
        if (adapter) wgpuAdapterRelease(adapter);
        free(request);
        return;
    }
    if (status == WGPURequestAdapterStatus_Success) {
        request->adapter = adapter;
    } else {
        if (adapter) wgpuAdapterRelease(adapter);
        size_t length = message.data ? message.length : 0;
        if (length >= sizeof(request->message)) length = sizeof(request->message) - 1;
        if (length) memcpy(request->message, message.data, length);
        request->message[length] = '\0';
    }
    request->done = true;
}

WGPUAdapter hylo_window_request_adapter(HyloWindow *host) {
    if (!host || host->adapter) {
        fail("request adapter", "window missing or adapter already requested");
        return NULL;
    }
    AdapterRequest *request = calloc(1, sizeof(*request));
    if (!request) {
        fail("request adapter", "out of memory");
        return NULL;
    }
    WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    options.compatibleSurface = host->surface;
    options.backendType = hylo_surface_backend();
    options.featureLevel = WGPUFeatureLevel_Core;
    WGPURequestAdapterCallbackInfo callback = WGPU_REQUEST_ADAPTER_CALLBACK_INFO_INIT;
    callback.mode = WGPUCallbackMode_AllowProcessEvents;
    callback.callback = adapter_ready;
    callback.userdata1 = request;
    wgpuInstanceRequestAdapter(host->instance, &options, callback);
    for (int i = 0; i < 500 && !request->done; ++i) {
        wgpuInstanceProcessEvents(host->instance);
        if (!request->done) SDL_Delay(10);
    }
    if (!request->done) {
        request->abandoned = true;
        fail("request adapter", "callback deadline exceeded");
        return NULL;
    }
    WGPUAdapter adapter = request->adapter;
    if (!adapter) fail("request adapter", request->message);
    free(request);
    if (!adapter) return NULL;

    WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(host->surface, adapter, &caps) != WGPUStatus_Success) {
        fail("surface capabilities", "adapter is incompatible");
        wgpuAdapterRelease(adapter);
        return NULL;
    }
    for (size_t i = 0; i < caps.formatCount; ++i) {
        if (caps.formats[i] == WGPUTextureFormat_BGRA8Unorm) {
            host->preferred = WGPUTextureFormat_BGRA8Unorm;
            break;
        }
        if (caps.formats[i] == WGPUTextureFormat_RGBA8Unorm) host->preferred = WGPUTextureFormat_RGBA8Unorm;
    }
    host->usages = caps.usages;
    wgpuSurfaceCapabilitiesFreeMembers(caps);
    if (!host->preferred || !(host->usages & WGPUTextureUsage_RenderAttachment)) {
        fail("surface capabilities", "no supported 8-bit renderable surface format");
        wgpuAdapterRelease(adapter);
        return NULL;
    }
    host->adapter = adapter;
    return adapter; // caller owns the native adapter reference
}

uint32_t hylo_window_preferred_format(HyloWindow *host) {
    if (!host) return 0;
    if (host->preferred == WGPUTextureFormat_BGRA8Unorm) return 1;
    if (host->preferred == WGPUTextureFormat_RGBA8Unorm) return 2;
    return 0;
}

int32_t hylo_window_configure(HyloWindow *host, WGPUDevice device, uint32_t format,
                              uint64_t usage, uint32_t alpha) {
    if (!host || !host->adapter || !device || host->outstanding)
        return fail("configure", "invalid device or a surface frame is still outstanding");
    WGPUTextureFormat native_format = format == 1 ? WGPUTextureFormat_BGRA8Unorm :
                                      format == 2 ? WGPUTextureFormat_RGBA8Unorm : WGPUTextureFormat_Undefined;
    if (native_format != host->preferred || !usage || (usage & ~host->usages))
        return fail("configure", "unsupported surface format or usage");
    if (!read_metrics(host) || host->metrics[2] <= 0 || host->metrics[3] <= 0)
        return fail("configure", "no drawable size");
    WGPUCompositeAlphaMode alpha_mode = alpha == 1 ? WGPUCompositeAlphaMode_Premultiplied : WGPUCompositeAlphaMode_Opaque;
    WGPUSurfaceCapabilities caps = WGPU_SURFACE_CAPABILITIES_INIT;
    if (wgpuSurfaceGetCapabilities(host->surface, host->adapter, &caps) != WGPUStatus_Success)
        return fail("configure", "cannot query surface capabilities");
    bool alpha_supported = false;
    for (size_t i = 0; i < caps.alphaModeCount; ++i) {
        if (caps.alphaModes[i] == alpha_mode) alpha_supported = true;
    }
    wgpuSurfaceCapabilitiesFreeMembers(caps);
    if (!alpha_supported) return fail("configure", "alpha mode unsupported");
    WGPUSurfaceConfiguration config = WGPU_SURFACE_CONFIGURATION_INIT;
    config.device = device;
    config.format = native_format;
    config.usage = usage;
    config.width = (uint32_t)host->metrics[2];
    config.height = (uint32_t)host->metrics[3];
    config.alphaMode = alpha_mode;
    config.presentMode = WGPUPresentMode_Fifo;
    wgpuSurfaceConfigure(host->surface, &config);
    host->device = device;
    host->configured = true;
    return 1;
}

int32_t hylo_window_unconfigure(HyloWindow *host) {
    if (!host || host->outstanding) return fail("unconfigure", "surface frame is outstanding");
    if (host->configured) wgpuSurfaceUnconfigure(host->surface);
    host->configured = false;
    host->device = NULL;
    return 1;
}

uint32_t hylo_window_acquire(HyloWindow *host, WGPUTexture *texture) {
    if (!texture) return WGPUSurfaceGetCurrentTextureStatus_Error;
    *texture = NULL;
    if (!host || !host->configured || host->outstanding)
        return WGPUSurfaceGetCurrentTextureStatus_Error;
    WGPUSurfaceTexture frame = WGPU_SURFACE_TEXTURE_INIT;
    wgpuSurfaceGetCurrentTexture(host->surface, &frame);
    if (frame.texture && (frame.status == WGPUSurfaceGetCurrentTextureStatus_SuccessOptimal ||
        frame.status == WGPUSurfaceGetCurrentTextureStatus_SuccessSuboptimal)) {
        *texture = frame.texture; // transfer the acquired texture reference to JS
        host->outstanding = true;
    } else if (frame.texture) {
        wgpuTextureRelease(frame.texture);
    }
    return frame.status;
}

int32_t hylo_window_present(HyloWindow *host) {
    if (!host || !host->outstanding) return fail("present", "no surface frame");
    WGPUStatus status = wgpuSurfacePresent(host->surface);
    host->outstanding = false;
    if (status != WGPUStatus_Success) return fail("present", "wgpuSurfacePresent failed");
    return 1;
}

void hylo_window_discard(HyloWindow *host) {
    // JS releases the acquired texture first. Reconfigure next time if required.
    if (host) host->outstanding = false;
}

// Pipelines made on other threads. The caller keeps the descriptor and all that
// it points to until the job is done, and limits how many run at once.
typedef struct {
    WGPUDevice device;
    const void *descriptor;
    bool compute;
    void *pipeline;
    char error[512];
    SDL_AtomicInt done;
} HyloPipelineJob;

static void pipeline_error(WGPUPopErrorScopeStatus status, WGPUErrorType type,
                           WGPUStringView message, void *userdata1, void *userdata2) {
    (void)status;
    (void)userdata2;
    HyloPipelineJob *job = userdata1;
    if (type == WGPUErrorType_NoError) return;
    size_t length = message.length == WGPU_STRLEN ? strlen(message.data) : message.length;
    snprintf(job->error, sizeof(job->error), "%.*s", (int)length, message.data);
    if (!job->error[0]) snprintf(job->error, sizeof(job->error), "unknown error");
}

static int run_pipeline_job(void *context) {
    HyloPipelineJob *job = context;
    // Without an error scope, an error would call into JavaScript from this thread.
    // The library of ../one-wgpu keeps the scopes of each thread apart. wgpu-native 29
    // has one stack for the device, so when jobs overlap there, one can take the
    // error of another or of the page. Valid pipelines are not affected.
    wgpuDevicePushErrorScope(job->device, WGPUErrorFilter_Validation);
    job->pipeline = job->compute
                        ? (void *)wgpuDeviceCreateComputePipeline(job->device, job->descriptor)
                        : (void *)wgpuDeviceCreateRenderPipeline(job->device, job->descriptor);
    wgpuDevicePopErrorScope(job->device, (WGPUPopErrorScopeCallbackInfo){
                                             .mode = WGPUCallbackMode_AllowSpontaneous,
                                             .callback = pipeline_error,
                                             .userdata1 = job,
                                         });
    wgpuDeviceRelease(job->device);
    SDL_SetAtomicInt(&job->done, 1);
    return 0;
}

/// Start to make a pipeline. Poll the result with hylo_pipeline_done.
HyloPipelineJob *hylo_pipeline_start(WGPUDevice device, const void *descriptor, bool compute) {
    HyloPipelineJob *job = calloc(1, sizeof(*job));
    if (!job) return NULL;
    wgpuDeviceAddRef(device);
    job->device = device;
    job->descriptor = descriptor;
    job->compute = compute;
    // naga recurses, so give the thread as much stack as a main thread has.
    SDL_PropertiesID options = SDL_CreateProperties();
    SDL_SetPointerProperty(options, SDL_PROP_THREAD_CREATE_ENTRY_FUNCTION_POINTER, (void *)run_pipeline_job);
    SDL_SetStringProperty(options, SDL_PROP_THREAD_CREATE_NAME_STRING, "hylo-pipeline");
    SDL_SetPointerProperty(options, SDL_PROP_THREAD_CREATE_USERDATA_POINTER, job);
    SDL_SetNumberProperty(options, SDL_PROP_THREAD_CREATE_STACKSIZE_NUMBER, 8 << 20);
    SDL_Thread *thread = SDL_CreateThreadWithProperties(options);
    SDL_DestroyProperties(options);
    if (thread) SDL_DetachThread(thread);
    else run_pipeline_job(job);
    return job;
}

bool hylo_pipeline_done(HyloPipelineJob *job) {
    return SDL_GetAtomicInt(&job->done) != 0;
}

/// Empty when the pipeline is valid.
const char *hylo_pipeline_error(HyloPipelineJob *job) {
    return job->error;
}

/// Free a finished job. The caller owns the pipeline.
void *hylo_pipeline_take(HyloPipelineJob *job) {
    void *pipeline = job->pipeline;
    free(job);
    return pipeline;
}
