// window-phone-system.h for Android. HyloActivity.java places SDL's view, so the
// window is the page. SDL's sizes are in pixels here.
#include "window-phone-system.h"
#include "../../webgpu/surface.h"
#include <android/choreographer.h>
#include <android/looper.h>
#include <jni.h>
#include <pthread.h>

/** The activity's method, or NULL when it is not a HyloActivity. */
static jmethodID method(JNIEnv *env, jobject activity, const char *name, const char *type) {
  jmethodID found = (*env)->GetMethodID(env, (*env)->GetObjectClass(env, activity), name, type);
  if (!found) (*env)->ExceptionClear(env);
  return found;
}

// Android shows its own start window until the app draws.
void hylo_phone_open(uint32_t color) { (void)color; }

void hylo_phone_fit(bool cover, uint32_t color, bool bars) {
  JNIEnv *env = SDL_GetAndroidJNIEnv();
  (*env)->PushLocalFrame(env, 8);
  jobject activity = SDL_GetAndroidActivity();
  jmethodID fit = method(env, activity, "fit", "(ZIZ)V");
  if (fit) (*env)->CallVoidMethod(env, activity, fit, (jboolean)cover, (jint)color, (jboolean)bars);
  (*env)->PopLocalFrame(env, NULL);
}

WGPUSurface hylo_phone_surface_again(WGPUInstance instance, SDL_Window *window, void **view) {
  return hylo_surface_create(instance, window, view);
}
void hylo_phone_place(SDL_Window *window, void *view) { (void)window, (void)view; }

void hylo_phone_draws(bool draws) {
  JNIEnv *env = SDL_GetAndroidJNIEnv();
  (*env)->PushLocalFrame(env, 8);
  jobject activity = SDL_GetAndroidActivity();
  jmethodID set = method(env, activity, "setDraws", "(Z)V");
  if (set) (*env)->CallVoidMethod(env, activity, set, (jboolean)draws);
  (*env)->PopLocalFrame(env, NULL);
}

static float scale_of(SDL_Window *window) {
  float scale = window ? SDL_GetWindowDisplayScale(window) : 0;
  return scale > 0 ? scale : 1;
}

bool hylo_phone_size(SDL_Window *window, void *view, int *width, int *height, bool pixels) {
  (void)view;
  if (!SDL_GetWindowSizeInPixels(window, width, height)) return false;
  if (pixels) return true;
  float scale = scale_of(window);
  *width = (int)SDL_lroundf((float)*width / scale);
  *height = (int)SDL_lroundf((float)*height / scale);
  return true;
}

void hylo_phone_touch_point(SDL_Window *window, void *view, float *x, float *y) {
  int width = 1, height = 1;
  (void)view;
  SDL_GetWindowSizeInPixels(window, &width, &height);
  float scale = scale_of(window);
  // SDLSurface.java divides by the size less one.
  *x = *x * (float)(width - 1) / scale;
  *y = *y * (float)(height - 1) / scale;
}

// SDL puts its own field there, inside of the layout's padding, and in pixels.
void hylo_phone_text_rect(SDL_Window *window, SDL_Rect *area) {
  float scale = scale_of(window);
  area->x = (int)((float)area->x * scale), area->y = (int)((float)area->y * scale);
  area->w = (int)((float)area->w * scale), area->h = (int)((float)area->h * scale);
}

void hylo_phone_insets(SDL_Window *window, float *out) {
  JNIEnv *env = SDL_GetAndroidJNIEnv();
  static jmethodID safe_area;
  jint pixels[4] = {0};
  (*env)->PushLocalFrame(env, 8);
  jobject activity = SDL_GetAndroidActivity();
  if (!safe_area) safe_area = method(env, activity, "safeArea", "()[I");
  jintArray values = safe_area ? (*env)->CallObjectMethod(env, activity, safe_area) : NULL;
  if (values) (*env)->GetIntArrayRegion(env, values, 0, 4, pixels);
  (*env)->PopLocalFrame(env, NULL);
  float scale = scale_of(window);
  for (int i = 0; i < 4; i++) out[i] = (float)pixels[i] / scale;
}

bool hylo_phone_visible(SDL_Window *window, float *out) {
  JNIEnv *env = SDL_GetAndroidJNIEnv();
  static jmethodID visible;
  jint pixels[4] = {0};
  (*env)->PushLocalFrame(env, 8);
  jobject activity = SDL_GetAndroidActivity();
  if (!visible) visible = method(env, activity, "visibleArea", "()[I");
  jintArray values = visible ? (*env)->CallObjectMethod(env, activity, visible) : NULL;
  if (values) (*env)->GetIntArrayRegion(env, values, 0, 4, pixels);
  (*env)->PopLocalFrame(env, NULL);
  float scale = scale_of(window);
  for (int i = 0; i < 4; i++) out[i] = (float)pixels[i] / scale;
  return values != NULL;
}

static pthread_mutex_t display_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t display_wanted = PTHREAD_COND_INITIALIZER;
static bool wanted;

static void tick(long nanoseconds, void *data) {
  static long last;
  (void)data;
  long passed = nanoseconds - last;
  last = nanoseconds;
  // After a pause or a late callback the time between two ticks is not the display's.
  hylo_phone_ticked(passed > 4000000 && passed < 40000000 ? (uint64_t)passed : 0);
}
static void *display_thread(void *data) {
  ALooper_prepare(0);
  for (;;) {
    pthread_mutex_lock(&display_lock);
    while (!wanted) pthread_cond_wait(&display_wanted, &display_lock);
    pthread_mutex_unlock(&display_lock);
    AChoreographer_postFrameCallback(AChoreographer_getInstance(), tick, NULL);
    ALooper_pollOnce(1000, NULL, NULL, NULL);
    pthread_mutex_lock(&display_lock);
    if (hylo_phone_idle()) wanted = false;
    pthread_mutex_unlock(&display_lock);
  }
  return data;
}
void hylo_phone_watch_display(void) {
  static bool started;
  pthread_mutex_lock(&display_lock);
  if (!started) {
    pthread_t thread;
    started = !pthread_create(&thread, NULL, display_thread, NULL);
    if (started) pthread_detach(thread);
  }
  if (!wanted) {
    wanted = true;
    pthread_cond_signal(&display_wanted);
  }
  pthread_mutex_unlock(&display_lock);
}

// The keyboard sends plain keys, and suggests nothing.
void hylo_phone_set_text_before(SDL_Window *window, const char *text) { (void)window, (void)text; }
bool hylo_phone_open_address(const char *url) { return SDL_OpenURL(url); }

/** Of the audio library, which finds the device through Java. */
void hylo_audio_android(void *vm, void *activity);
void hylo_phone_audio(void) {
  static jobject kept;
  if (kept) return;
  JNIEnv *env = SDL_GetAndroidJNIEnv();
  JavaVM *vm = NULL;
  (*env)->GetJavaVM(env, &vm);
  jobject activity = SDL_GetAndroidActivity();
  kept = (*env)->NewGlobalRef(env, activity);
  (*env)->DeleteLocalRef(env, activity);
  hylo_audio_android(vm, kept);
}
