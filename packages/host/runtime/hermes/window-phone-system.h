// The part of window-phone.c that differs: window-android.c and window-ios.m.
#pragma once
#include <SDL3/SDL.h>
#include <stdbool.h>
#include <stdint.h>

/** Before the window exists: lay the page out under everything, as with
 *  viewport-fit=cover, or inside the safe area. Without `bars` the system's bars are
 *  hidden, and with it the status bar does not cover the page.
 *  `color` is 0xRRGGBB, for what is around the page. */
void hylo_phone_fit(bool cover, uint32_t color, bool bars);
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
/** Wait until the display can take the next frame, where presenting does not wait. */
void hylo_phone_wait_frame(void);
/** Before the first sound. */
void hylo_phone_audio(void);
