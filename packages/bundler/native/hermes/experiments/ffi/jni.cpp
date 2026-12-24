// The library form for Android. Hermes frees native state on a thread that
// attaches to the Java VM through fbjni, so fbjni needs the VM first.
#include <functional>
#include <jni.h>
namespace facebook::jni {
jint initialize(JavaVM *, std::function<void()> &&) noexcept;
}
extern "C" int hylo_run(const char *file);
extern "C" JNIEXPORT jint JNI_OnLoad(JavaVM *vm, void *) {
  return facebook::jni::initialize(vm, [] {});
}
extern "C" JNIEXPORT jint JNICALL Java_Hylo_run(JNIEnv *, jclass) { return hylo_run(nullptr); }
