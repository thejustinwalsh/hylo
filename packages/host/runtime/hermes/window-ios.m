// window-phone-system.h for iOS. SDL's window has the size of the screen, so the
// Metal view inside it gets the page's place.
#include "window-phone-system.h"
#import <AVFAudio/AVFAudio.h>
#import <QuartzCore/QuartzCore.h>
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

/** SDL's window. The Metal view gets into it only when it is shown, so the page's
 *  size and place come from the window itself. */
static UIWindow *of(SDL_Window *window) {
  return (__bridge UIWindow *)SDL_GetPointerProperty(SDL_GetWindowProperties(window),
                                                     SDL_PROP_WINDOW_UIKIT_WINDOW_POINTER, NULL);
}
/** How far the page is from the window's edges. */
static UIEdgeInsets margins(UIWindow *native) {
  if (!fitted) return UIEdgeInsetsZero;
  return covers ? UIEdgeInsetsMake(native.windowScene.statusBarManager.statusBarFrame.size.height, 0, 0, 0)
                : native.safeAreaInsets;
}
static CGRect place(UIWindow *native) { return UIEdgeInsetsInsetRect(native.bounds, margins(native)); }

void hylo_phone_place(SDL_Window *window, void *metal) {
  UIView *view = (__bridge UIView *)metal;
  UIWindow *native = of(window);
  if (!fitted || !view.superview) return;
  hide_bars(window, native.rootViewController);
  native.backgroundColor = view.superview.backgroundColor =
      [UIColor colorWithRed:(around >> 16 & 255) / 255. green:(around >> 8 & 255) / 255.
                       blue:(around & 255) / 255. alpha:1];
  CGRect frame = place(native);
  if (!CGRectEqualToRect(view.frame, frame)) view.frame = frame;
}

// iOS keeps the view.
void hylo_phone_draws(bool draws) { (void)draws; }

bool hylo_phone_size(SDL_Window *window, void *metal, int *width, int *height, bool pixels) {
  UIWindow *native = of(window);
  if (!metal || !native) return pixels ? SDL_GetWindowSizeInPixels(window, width, height) : SDL_GetWindowSize(window, width, height);
  // The insets change when the phone turns.
  hylo_phone_place(window, metal);
  CGFloat scale = pixels ? native.screen.nativeScale : 1;
  CGSize size = place(native).size;
  *width = (int)SDL_lround(size.width * scale);
  *height = (int)SDL_lround(size.height * scale);
  return true;
}

// SDL's touches go from 0 to 1 over the Metal view, which is the page.
void hylo_phone_touch_point(SDL_Window *window, void *metal, float *x, float *y) {
  CGSize size = place(of(window)).size;
  (void)metal;
  *x = (float)(*x * size.width);
  *y = (float)(*y * size.height);
}

void hylo_phone_insets(SDL_Window *window, float *out) {
  UIWindow *native = of(window);
  UIEdgeInsets all = native ? native.safeAreaInsets : UIEdgeInsetsZero;
  UIEdgeInsets done = native ? margins(native) : UIEdgeInsetsZero;
  out[0] = (float)MAX(0, all.top - done.top);
  out[1] = (float)MAX(0, all.right - done.right);
  out[2] = (float)MAX(0, all.bottom - done.bottom);
  out[3] = (float)MAX(0, all.left - done.left);
}

// --- Frames ---

/** The display's ticks, on a thread of its own, because the main thread waits for them.
 *  A Metal layer waits only when all its pictures are in use, and in the simulator it
 *  never does: the page then ran at up to 146 frames in a second. */
@interface HyloTicks : NSObject
@end
static dispatch_semaphore_t ticked;
static _Atomic(uint32_t) ticks;
@implementation HyloTicks
- (void)tick:(CADisplayLink *)link {
  (void)link;
  ticks++;
  dispatch_semaphore_signal(ticked);
}
- (void)run {
  CADisplayLink *link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
  [link addToRunLoop:NSRunLoop.currentRunLoop forMode:NSDefaultRunLoopMode];
  [NSRunLoop.currentRunLoop run];
}
@end

void hylo_phone_wait_frame(void) {
  static uint32_t last;
  if (!ticked) {
    ticked = dispatch_semaphore_create(0);
    NSThread *thread = [[NSThread alloc] initWithTarget:[HyloTicks new] selector:@selector(run) object:nil];
    thread.name = @"Hylo display link";
    thread.qualityOfService = NSQualityOfServiceUserInteractive;
    [thread start];
  }
  // After a slow frame the tick is already there. The display may also stop ticking.
  while (ticks == last)
    if (dispatch_semaphore_wait(ticked, dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC))) break;
  last = ticks;
}

/** The sound obeys the mute switch and mixes with other apps' music, as Web Audio's
 *  does in Safari. */
void hylo_phone_audio(void) {
  AVAudioSession *session = AVAudioSession.sharedInstance;
  [session setCategory:AVAudioSessionCategoryAmbient error:nil];
  [session setActive:YES error:nil];
}
