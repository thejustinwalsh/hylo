// The part of window-phone.c that differs: window-android.c and window-ios.m.
#pragma once
#include <SDL3/SDL.h>
#include <stdbool.h>
#include <stdint.h>
#include <webgpu.h>

/** Before the window exists: lay the page out under everything, as with
 *  viewport-fit=cover, or inside the safe area. Without `bars` the system's bars are
 *  hidden, and with it the status bar does not cover the page.
 *  `color` is 0xRRGGBB, for what is around the page. */
void hylo_phone_fit(bool cover, uint32_t color, bool bars);
/** Fill the screen with 0xRRGGBB until SDL's window opens, which is with the first picture. */
void hylo_phone_open(uint32_t color);
/** A surface on the view that an earlier surface had. */
WGPUSurface hylo_phone_surface_again(WGPUInstance instance, SDL_Window *window, void **view);
/** Put the view of a new surface at the page's place. */
void hylo_phone_place(SDL_Window *window, void *view);
bool hylo_phone_size(SDL_Window *window, void *view, int *width, int *height, bool pixels);
/** Whether the app has a surface. The system must not take the window meanwhile. */
void hylo_phone_draws(bool draws);
/** From SDL's 0 to 1 to points of the page. */
void hylo_phone_touch_point(SDL_Window *window, void *view, float *x, float *y);
/** From a place on the page, in points, to where SDL takes a text field to be. */
void hylo_phone_text_rect(SDL_Window *window, SDL_Rect *area);
void hylo_phone_insets(SDL_Window *window, float *out);
/** The part of the page that the keyboard leaves free, in points of the page: left, top, width
 *  and height. False without a keyboard. */
bool hylo_phone_visible(SDL_Window *window, float *out);
/** Call hylo_phone_ticked at each tick of the display, from a thread of its own. It is called
 *  before each wait for a frame, and may stop when `hylo_phone_idle` says so. */
void hylo_phone_watch_display(void);
void hylo_phone_ticked(uint64_t nanoseconds_between);
/** Whether no frame came for some ticks, as in the background. */
bool hylo_phone_idle(void);
/** Open an address in the app that the player has for it. False when none could be started; the
 *  system can also say so later, and then this has logged it. */
bool hylo_phone_open_address(const char *url);
/** The text before the caret, for the keyboard's corrections and suggestions. */
void hylo_phone_set_text_before(SDL_Window *window, const char *text);
/** Before the first sound. */
void hylo_phone_audio(void);
