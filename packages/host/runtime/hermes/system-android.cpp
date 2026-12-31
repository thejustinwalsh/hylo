#include "system.h"
#include "java.h"
#include <android/asset_manager_jni.h>

JavaVM *hyloVm;
void hyloNetLoad(JNIEnv *env);
void hyloStreamLoad(JNIEnv *env);
void hyloIntlLoad(JNIEnv *env);

extern "C" JNIEXPORT jint JNI_OnLoad(JavaVM *machine, void *) {
  hyloVm = machine;
  JNIEnv *env = nullptr;
  if (machine->GetEnv(reinterpret_cast<void **>(&env), JNI_VERSION_1_6) == JNI_OK) {
    hyloNetLoad(env);
    hyloStreamLoad(env);
    hyloIntlLoad(env);
  }
  return JNI_VERSION_1_6;
}

bool hyloCanDigest() { return hyloVm != nullptr; }
std::vector<uint8_t> hyloSha256(const uint8_t *data, size_t size) {
  Frame frame;
  JNIEnv *env = frame.env;
  if (!env || size > INT32_MAX || env->ExceptionCheck()) return {};
  auto type = env->FindClass("java/security/MessageDigest");
  if (!type) return {};
  auto create = env->GetStaticMethodID(
      type, "getInstance", "(Ljava/lang/String;)Ljava/security/MessageDigest;");
  if (!create) return {};
  auto algorithm = env->NewStringUTF("SHA-256");
  if (!algorithm) return {};
  auto digest = env->CallStaticObjectMethod(type, create, algorithm);
  if (env->ExceptionCheck() || !digest) return {};
  if (size) {
    // Only this synchronous call borrows the ArrayBuffer. No second copy in the Java heap.
    auto update = env->GetMethodID(type, "update", "(Ljava/nio/ByteBuffer;)V");
    if (!update) return {};
    auto bytes = env->NewDirectByteBuffer(const_cast<uint8_t *>(data), size);
    if (!bytes) return {};
    env->CallVoidMethod(digest, update, bytes);
    if (env->ExceptionCheck()) return {};
  }
  auto finish = env->GetMethodID(type, "digest", "()[B");
  if (!finish) return {};
  auto hash = static_cast<jbyteArray>(env->CallObjectMethod(digest, finish));
  if (env->ExceptionCheck() || !hash || env->GetArrayLength(hash) != 32) return {};
  std::vector<uint8_t> result(32);
  env->GetByteArrayRegion(hash, 0, 32, reinterpret_cast<jbyte *>(result.data()));
  if (env->ExceptionCheck()) return {};
  return result;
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

std::string hyloCompactNumber(double, const std::string &, int, int, int) { return ""; }

static std::string folderOf(const char *method) {
  Frame frame;
  JNIEnv *env = frame.env;
  jobject app = env ? activity() : nullptr;
  if (!app) return "";
  jobject folder = env->CallObjectMethod(
      app, env->GetMethodID(env->GetObjectClass(app), method, "()Ljava/io/File;"));
  if (!folder) return "";
  return frame.text(env->CallObjectMethod(
      folder, env->GetMethodID(env->GetObjectClass(folder), "getAbsolutePath", "()Ljava/lang/String;")));
}
std::string hyloDataFolder() { return folderOf("getFilesDir"); }
std::string hyloCacheFolder() { return folderOf("getCacheDir"); }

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
