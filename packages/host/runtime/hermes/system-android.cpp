#include "system.h"
#include <android/asset_manager_jni.h>
#include <jni.h>
#include <stdexcept>
#ifdef HYLO_SDL
#include <SDL3/SDL.h>
#endif

namespace {
JavaVM *vm;

/** Java must forget a thread that C++ started before that ends. */
struct Attached {
  JNIEnv *env = nullptr;
  Attached() { vm->AttachCurrentThread(&env, nullptr); }
  ~Attached() { vm->DetachCurrentThread(); }
};
/** The Java of this thread, or null in a program without a Java VM. */
JNIEnv *java() {
  JNIEnv *env = nullptr;
  if (!vm || vm->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) == JNI_OK) return env;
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

extern "C" JNIEXPORT jint JNI_OnLoad(JavaVM *machine, void *) {
  vm = machine;
  return JNI_VERSION_1_6;
}

std::string hyloLocale() {
  Frame frame;
  JNIEnv *env = frame.env;
  if (!env) return "en-US";
  jclass locale = env->FindClass("java/util/Locale");
  jobject current = env->CallStaticObjectMethod(
      locale, env->GetStaticMethodID(locale, "getDefault", "()Ljava/util/Locale;"));
  std::string name = frame.text(
      env->CallObjectMethod(current, env->GetMethodID(locale, "toLanguageTag", "()Ljava/lang/String;")));
  return name.empty() ? "en-US" : name;
}

std::string hyloFormatNumber(double value, int leastDigits, int mostDigits, bool grouping) {
  Frame frame;
  JNIEnv *env = frame.env;
  if (!env) throw std::runtime_error("a number needs the Java VM for its format");
  jclass type = env->FindClass("java/text/NumberFormat");
  jobject format = env->CallStaticObjectMethod(
      type, env->GetStaticMethodID(type, "getNumberInstance", "()Ljava/text/NumberFormat;"));
  env->CallVoidMethod(format, env->GetMethodID(type, "setMinimumFractionDigits", "(I)V"), leastDigits);
  env->CallVoidMethod(format, env->GetMethodID(type, "setMaximumFractionDigits", "(I)V"), mostDigits);
  env->CallVoidMethod(format, env->GetMethodID(type, "setGroupingUsed", "(Z)V"), (jboolean)grouping);
  jclass rounding = env->FindClass("java/math/RoundingMode");
  jobject halfUp = env->GetStaticObjectField(
      rounding, env->GetStaticFieldID(rounding, "HALF_UP", "Ljava/math/RoundingMode;"));
  env->CallVoidMethod(format, env->GetMethodID(type, "setRoundingMode", "(Ljava/math/RoundingMode;)V"), halfUp);
  return frame.text(env->CallObjectMethod(
      format, env->GetMethodID(type, "format", "(D)Ljava/lang/String;"), value));
}

std::string hyloDataFolder() {
  Frame frame;
  JNIEnv *env = frame.env;
  jobject app = env ? activity() : nullptr;
  if (!app) return "";
  jobject folder = env->CallObjectMethod(
      app, env->GetMethodID(env->GetObjectClass(app), "getFilesDir", "()Ljava/io/File;"));
  if (!folder) return "";
  return frame.text(env->CallObjectMethod(
      folder, env->GetMethodID(env->GetObjectClass(folder), "getAbsolutePath", "()Ljava/lang/String;")));
}

std::optional<std::vector<uint8_t>> hyloPackedFile(const std::string &path) {
  Frame frame;
  JNIEnv *env = frame.env;
  jobject app = env ? activity() : nullptr;
  if (!app) return std::nullopt;
  jobject assets = env->CallObjectMethod(
      app, env->GetMethodID(env->GetObjectClass(app), "getAssets", "()Landroid/content/res/AssetManager;"));
  // `assets` stays alive in this frame, and the manager lives as long as it does.
  AAsset *asset = AAssetManager_open(AAssetManager_fromJava(env, assets), path.c_str(), AASSET_MODE_STREAMING);
  if (!asset) return std::nullopt;
  std::vector<uint8_t> bytes(static_cast<size_t>(AAsset_getLength64(asset)));
  size_t done = 0;
  while (done < bytes.size()) {
    int count = AAsset_read(asset, bytes.data() + done, bytes.size() - done);
    if (count <= 0) break;
    done += count;
  }
  AAsset_close(asset);
  if (done != bytes.size()) return std::nullopt;
  return bytes;
}
