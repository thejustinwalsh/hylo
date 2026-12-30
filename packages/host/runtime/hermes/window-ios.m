// window-phone-system.h for iOS. SDL's window has the size of the screen, so the
// Metal view inside it gets the page's place.
#include "window-phone-system.h"
#import <AVFAudio/AVFAudio.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

static bool fitted, covers, bars;
static UIColor *around;

static UIColor *colored(uint32_t color) {
  return [UIColor colorWithRed:(color >> 16 & 255) / 255. green:(color >> 8 & 255) / 255.
                          blue:(color & 255) / 255. alpha:1];
}

void hylo_phone_fit(bool cover, uint32_t color, bool shows_bars) {
  fitted = true;
  covers = cover;
  around = colored(color);
  bars = shows_bars;
}

@interface HyloOpening : UIViewController
@end
@implementation HyloOpening
- (BOOL)prefersStatusBarHidden { return !bars; }
@end

/** The first start of an app waits up to two seconds for Metal, and iOS has taken its launch
 *  screen away by then. */
static UIWindow *opening;
void hylo_phone_open(uint32_t color) {
  static bool opened;
  if (opened) return;
  opened = true;
  UIWindowScene *scene = nil;
  for (UIScene *each in UIApplication.sharedApplication.connectedScenes)
    if ([each isKindOfClass:UIWindowScene.class]) scene = (UIWindowScene *)each;
  if (!scene || opening) return;
  opening = [[UIWindow alloc] initWithWindowScene:scene];
  opening.windowLevel = UIWindowLevelNormal - 1; // Under SDL's.
  opening.rootViewController = [HyloOpening new];
  opening.rootViewController.view.backgroundColor = colored(color);
  opening.hidden = NO;
  [CATransaction flush]; // The page's thread is this one, and it does not return to UIKit soon.
}

/** SDL's controller hides the status bar of a window without a border, and defers the
 *  system's gestures at all edges: the first swipe only shows a handle, or lights up
 *  the home indicator. An indicator that hides itself looks better, but then iOS 27
 *  leaves the app at the first swipe from the bottom, so it is only dimmed. */
static void hide_bars(SDL_Window *window, UIViewController *controller) {
  if (bars || (SDL_GetWindowFlags(window) & SDL_WINDOW_BORDERLESS)) return;
  SDL_SetWindowBordered(window, false);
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

/** SDL moves its view when the keyboard opens. That view is the page's, which has its own
 *  place, so the shift is made here: the text field ends just above the keyboard. */
static CGFloat keyboard; // its height
static CGRect field;
static CGFloat shift(UIWindow *native) {
  if (!keyboard || !field.size.height) return 0;
  CGFloat over = CGRectGetMaxY(field) + 10 - (native.bounds.size.height - keyboard);
  return MAX(0, MIN(over, keyboard));
}
static id nothing(id self, SEL name) { return nil; }
/** SDL sends a hardware Backspace as a key, and then once more for each character that it took
 *  from the hidden field. The page has done what the key means, so that change sends nothing.
 *  While the key is held, each later change is one more Backspace. */
static void (*text_changed)(id, SEL, NSNotification *);
static _Atomic int pressed; // Backspaces whose change of the hidden field is still to come.
static _Atomic uint64_t pressed_at;
static bool changing;
static bool SDLCALL watch_backspace(void *data, SDL_Event *event) {
  (void)data;
  if (event->type == SDL_EVENT_KEY_DOWN && event->key.scancode == SDL_SCANCODE_BACKSPACE && !changing)
    pressed++, pressed_at = SDL_GetTicks();
  return true;
}
static void text_did_change(id self, SEL name, NSNotification *event) {
  UITextField *hidden = [self valueForKey:@"textField"];
  if (SDL_GetTicks() - pressed_at > 1000) pressed = 0; // It changed nothing.
  if (pressed && !hidden.markedTextRange) {
    pressed--;
    NSString *before = [self valueForKey:@"committedText"];
    [self setValue:[before commonPrefixWithString:hidden.text options:NSLiteralSearch]
            forKey:@"committedText"];
  }
  changing = true;
  text_changed(self, name, event);
  changing = false;
}
static void follow_keyboard(SDL_Window *window, void *metal) {
  static bool follows;
  if (follows) return;
  follows = true;
  // The page undoes its own edits. SDL's hidden text field would undo too, for Cmd+Z, a shake or a
  // gesture, and SDL would send that as Backspace keys, which delete text that was there before.
  Class hidden = NSClassFromString(@"SDLUITextField");
  if (hidden) class_replaceMethod(hidden, @selector(undoManager), (IMP)nothing, "@@:");
  Method changed = class_getInstanceMethod(object_getClass(of(window).rootViewController),
                                           NSSelectorFromString(@"textFieldTextDidChange:"));
  if (changed && SDL_AddEventWatch(watch_backspace, NULL))
    text_changed = (void *)method_setImplementation(changed, (IMP)text_did_change);
  // SDL's observer is older, so it has set the view's frame when this one runs.
  [NSNotificationCenter.defaultCenter
      addObserverForName:UIKeyboardWillChangeFrameNotification
                  object:nil
                   queue:nil
              usingBlock:^(NSNotification *event) {
                CGRect frame = [event.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue];
                keyboard = MAX(0, of(window).bounds.size.height - frame.origin.y);
              }];
  for (NSNotificationName name in @[ UIKeyboardWillShowNotification, UIKeyboardWillHideNotification ])
    [NSNotificationCenter.defaultCenter addObserverForName:name
                                                    object:nil
                                                     queue:nil
                                                usingBlock:^(NSNotification *event) {
                                                  if (name == UIKeyboardWillHideNotification) keyboard = 0;
                                                  hylo_phone_place(window, metal);
                                                }];
}

// The event pump asks for the size in points and pixels every frame. Read the
// current insets each time, but leave UIKit alone when nothing changed.
static CGSize place_view(SDL_Window *window, UIWindow *native, void *metal) {
  UIView *view = (__bridge UIView *)metal;
  UIView *parent = view.superview;
  if (!fitted || !parent) return place(native).size;
  hide_bars(window, native.rootViewController);
  if (native.backgroundColor != around) native.backgroundColor = around;
  if (parent.backgroundColor != around) parent.backgroundColor = around;
  opening = nil;
  follow_keyboard(window, metal);
  CGRect frame = CGRectOffset(place(native), 0, -shift(native));
  if (!CGRectEqualToRect(view.frame, frame)) view.frame = frame;
  return frame.size;
}

void hylo_phone_place(SDL_Window *window, void *metal) {
  place_view(window, of(window), metal);
}

WGPUSurface hylo_phone_surface_again(WGPUInstance instance, SDL_Window *window, void **view) {
  (void)window;
  WGPUSurfaceSourceMetalLayer layer = WGPU_SURFACE_SOURCE_METAL_LAYER_INIT;
  layer.layer = (__bridge void *)((__bridge UIView *)*view).layer;
  WGPUSurfaceDescriptor descriptor = WGPU_SURFACE_DESCRIPTOR_INIT;
  descriptor.nextInChain = &layer.chain;
  return wgpuInstanceCreateSurface(instance, &descriptor);
}

// iOS keeps the view.
void hylo_phone_draws(bool draws) { (void)draws; }

bool hylo_phone_size(SDL_Window *window, void *metal, int *width, int *height, bool pixels) {
  UIWindow *native = of(window);
  if (!metal || !native) return pixels ? SDL_GetWindowSizeInPixels(window, width, height) : SDL_GetWindowSize(window, width, height);
  CGSize size = place_view(window, native, metal);
  CGFloat scale = pixels ? native.screen.nativeScale : 1;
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

void hylo_phone_text_rect(SDL_Window *window, SDL_Rect *area) {
  CGPoint page = place(of(window)).origin;
  area->x += (int)page.x, area->y += (int)page.y;
  field = CGRectMake(area->x, area->y, area->w, area->h);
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

bool hylo_phone_visible(SDL_Window *window, float *out) {
  UIWindow *native = of(window);
  if (!native || !keyboard) return false;
  CGRect page = place(native);
  CGFloat moved = shift(native), end = native.bounds.size.height - keyboard - page.origin.y + moved;
  out[0] = 0, out[1] = (float)moved, out[2] = (float)page.size.width;
  out[3] = (float)MAX(0, MIN(end, page.size.height) - moved);
  return true;
}

// --- Frames ---

// A Metal layer waits only when all its pictures are in use, and in the simulator it
// never does: the page then ran at up to 146 frames in a second.
@interface HyloTicks : NSObject
@end
@implementation HyloTicks
- (void)tick:(CADisplayLink *)link {
  hylo_phone_ticked((uint64_t)((link.targetTimestamp - link.timestamp) * NSEC_PER_SEC));
}
- (void)run {
  CADisplayLink *link = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick:)];
  [link addToRunLoop:NSRunLoop.currentRunLoop forMode:NSDefaultRunLoopMode];
  [NSRunLoop.currentRunLoop run];
}
@end

// iOS stops the link in the background by itself.
void hylo_phone_watch_display(void) {
  static bool watched;
  if (watched) return;
  watched = true;
  NSThread *thread = [[NSThread alloc] initWithTarget:[HyloTicks new] selector:@selector(run) object:nil];
  thread.name = @"Hylo display link";
  thread.qualityOfService = NSQualityOfServiceUserInteractive;
  [thread start];
}

/** SDL gives iOS a hidden text field of 64 spaces, so that there is always something to delete,
 *  and what was typed after them stays there when the page goes to another field. iOS then takes
 *  that text for the start of the new word. Here the page's own text goes after the spaces. */
void hylo_phone_set_text_before(SDL_Window *window, const char *text) {
  UIViewController *controller = of(window).rootViewController;
  SEL reset = NSSelectorFromString(@"resetTextState");
  if (![controller respondsToSelector:reset]) return;
  UITextField *hidden = [controller valueForKey:@"textField"];
  NSString *all = [[@"" stringByPaddingToLength:64 withString:@" " startingAtIndex:0]
      stringByAppendingString:@(text) ?: @""];
  // While an input method composes, its text is only in the hidden field.
  if (hidden.markedTextRange || [hidden.text isEqualToString:all]) return;
  [controller setValue:all forKey:@"obligateForBackspace"];
  ((void (*)(id, SEL))[controller methodForSelector:reset])(controller, reset);
}

/** SDL_OpenURL first asks whether an app can open it, and iOS answers that only for the schemes
 *  that Info.plist lists. Opening needs no list. */
bool hylo_phone_open_address(const char *url) {
  NSString *text = @(url);
  NSURL *address = text ? [NSURL URLWithString:text] : nil;
  if (!address) return false;
  [UIApplication.sharedApplication openURL:address
                                   options:@{}
                         completionHandler:^(BOOL opened) {
                           if (!opened) NSLog(@"No app can open %@", address);
                         }];
  return true;
}

/** The sound obeys the mute switch and mixes with other apps' music, as Web Audio's
 *  does in Safari. */
void hylo_phone_audio(void) {
  AVAudioSession *session = AVAudioSession.sharedInstance;
  [session setCategory:AVAudioSessionCategoryAmbient error:nil];
  [session setActive:YES error:nil];
}
