// window-phone-system.h for iOS. SDL's window has the size of the screen, so the
// Metal view inside it gets the page's place.
#include "window-phone-system.h"
#import <AVFAudio/AVFAudio.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

static bool fitted, covers, bars;
static uint32_t around;

void hylo_phone_fit(bool cover, uint32_t color, bool shows_bars) {
  fitted = true;
  covers = cover;
  around = color;
  bars = shows_bars;
}

static BOOL yes(id self, SEL name) {
  (void)self, (void)name;
  return YES;
}
/** SDL's controller hides the status bar of a window without a border, and defers the
 *  system's gestures at all edges. It never also lets the home indicator hide. */
static void hide_bars(SDL_Window *window, UIViewController *controller) {
  if (bars || (SDL_GetWindowFlags(window) & SDL_WINDOW_BORDERLESS)) return;
  SEL name = @selector(prefersHomeIndicatorAutoHidden);
  class_replaceMethod(controller.class, name, (IMP)yes,
                      method_getTypeEncoding(class_getInstanceMethod(UIViewController.class, name)));
  SDL_SetWindowBordered(window, false);
  [controller setNeedsUpdateOfHomeIndicatorAutoHidden];
  [controller setNeedsUpdateOfScreenEdgesDeferringSystemGestures];
}

/** What the system covers of the whole window. */
static UIEdgeInsets system_insets(UIView *view) { return view.window.safeAreaInsets; }
/** How far the page is from the window's edges. */
static UIEdgeInsets margins(UIView *view) {
  if (!fitted) return UIEdgeInsetsZero;
  UIEdgeInsets insets = system_insets(view);
  return covers ? UIEdgeInsetsMake(view.window.windowScene.statusBarManager.statusBarFrame.size.height, 0, 0, 0)
                : insets;
}

void hylo_phone_place(SDL_Window *window, void *metal) {
  UIView *view = (__bridge UIView *)metal;
  if (!fitted || !view.superview) return;
  hide_bars(window, view.window.rootViewController);
  view.window.backgroundColor = view.superview.backgroundColor =
      [UIColor colorWithRed:(around >> 16 & 255) / 255. green:(around >> 8 & 255) / 255.
                       blue:(around & 255) / 255. alpha:1];
  CGRect frame = UIEdgeInsetsInsetRect(view.superview.bounds, margins(view));
  if (!CGRectEqualToRect(view.frame, frame)) view.frame = frame;
}

// iOS keeps the view.
void hylo_phone_draws(bool draws) { (void)draws; }

bool hylo_phone_size(SDL_Window *window, void *metal, int *width, int *height, bool pixels) {
  UIView *view = (__bridge UIView *)metal;
  if (!view) return pixels ? SDL_GetWindowSizeInPixels(window, width, height) : SDL_GetWindowSize(window, width, height);
  // The insets change when the phone turns.
  hylo_phone_place(window, metal);
  CGFloat scale = pixels ? view.window.screen.nativeScale : 1;
  *width = (int)SDL_lround(view.frame.size.width * scale);
  *height = (int)SDL_lround(view.frame.size.height * scale);
  return true;
}

void hylo_phone_touch_point(SDL_Window *window, void *metal, float *x, float *y) {
  UIView *view = (__bridge UIView *)metal;
  (void)window;
  *x = (float)(*x * view.superview.bounds.size.width - view.frame.origin.x);
  *y = (float)(*y * view.superview.bounds.size.height - view.frame.origin.y);
}

void hylo_phone_insets(SDL_Window *window, float *out) {
  UIWindow *native = (__bridge UIWindow *)SDL_GetPointerProperty(
      SDL_GetWindowProperties(window), SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER, NULL);
  UIView *view = native.rootViewController.view;
  UIEdgeInsets all = view ? system_insets(view) : UIEdgeInsetsZero;
  UIEdgeInsets done = view ? margins(view) : UIEdgeInsetsZero;
  out[0] = (float)MAX(0, all.top - done.top);
  out[1] = (float)MAX(0, all.right - done.right);
  out[2] = (float)MAX(0, all.bottom - done.bottom);
  out[3] = (float)MAX(0, all.left - done.left);
}

/** The sound obeys the mute switch and mixes with other apps' music, as Web Audio's
 *  does in Safari. */
void hylo_phone_audio(void) {
  AVAudioSession *session = AVAudioSession.sharedInstance;
  [session setCategory:AVAudioSessionCategoryAmbient error:nil];
  [session setActive:YES error:nil];
}
