#include "system.h"
#include "java.h"
#include <android/asset_manager_jni.h>
#include <stdexcept>

JavaVM *hyloVm;
void hyloNetLoad(JNIEnv *env);

extern "C" JNIEXPORT jint JNI_OnLoad(JavaVM *machine, void *) {
  hyloVm = machine;
  JNIEnv *env = nullptr;
  if (machine->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) == JNI_OK) hyloNetLoad(env);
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
