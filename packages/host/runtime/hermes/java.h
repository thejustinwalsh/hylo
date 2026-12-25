// How C++ calls Java on any thread.
#pragma once
#include <jni.h>
#include <string>
#ifdef HYLO_SDL
#include <SDL3/SDL.h>
#endif

/** The Java VM, or null in a program without one. */
extern JavaVM *hyloVm;

namespace {
/** Java must forget a thread that C++ started before that ends. */
struct Attached {
  JNIEnv *env = nullptr;
  Attached() { hyloVm->AttachCurrentThread(&env, nullptr); }
  ~Attached() { hyloVm->DetachCurrentThread(); }
};
/** The Java of this thread, or null in a program without a Java VM. */
JNIEnv *java() {
  JNIEnv *env = nullptr;
  if (!hyloVm || hyloVm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) == JNI_OK) return env;
  thread_local Attached attached; // A worker.
  return attached.env;
}
/** Local references die with it. An exception in Java ends as an empty result. */
struct Frame {
  JNIEnv *env = java();
  Frame() {
    if (env) env->PushLocalFrame(16);
  }
  ~Frame() {
    if (!env) return;
    if (env->ExceptionCheck()) env->ExceptionClear();
    env->PopLocalFrame(nullptr);
  }
  std::string text(jobject value) {
    if (!value || env->ExceptionCheck()) return "";
    const char *bytes = env->GetStringUTFChars(static_cast<jstring>(value), nullptr);
    std::string result = bytes ? bytes : "";
    if (bytes) env->ReleaseStringUTFChars(static_cast<jstring>(value), bytes);
    return result;
  }
};

/** The activity, as a local reference. Only an app has one. */
jobject activity() {
#ifdef HYLO_SDL
  return static_cast<jobject>(SDL_GetAndroidActivity());
#else
  return nullptr;
#endif
}
}  // namespace
