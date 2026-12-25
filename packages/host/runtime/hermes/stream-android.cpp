// stream.h with android/HyloStream.java.
#include "stream.h"
#include "java.h"

namespace {
jclass type;
jmethodID start, write, more, close, stop;

void opened(JNIEnv *, jclass, jint id) { hyloStreamOpened(static_cast<uint32_t>(id)); }
jboolean data(JNIEnv *env, jclass, jint id, jobject buffer, jint size) {
  return hyloStreamData(static_cast<uint32_t>(id), env->GetDirectBufferAddress(buffer), size);
}
void written(JNIEnv *, jclass, jint id) { hyloStreamWritten(static_cast<uint32_t>(id)); }
void ended(JNIEnv *env, jclass, jint id, jstring error) {
  const char *bytes = env->GetStringUTFChars(error, nullptr);
  std::string reason = bytes ? bytes : "";
  if (bytes) env->ReleaseStringUTFChars(error, bytes);
  else env->ExceptionClear();
  hyloStreamEnded(static_cast<uint32_t>(id), std::move(reason));
}
void call(jmethodID method, uint32_t id) {
  Frame frame;
  if (frame.env && type) frame.env->CallStaticVoidMethod(type, method, static_cast<jint>(id));
}
}  // namespace

/** As hyloNetLoad. */
void hyloStreamLoad(JNIEnv *env) {
  jclass found = env->FindClass("dev/hylo/app/HyloStream");
  if (!found) return env->ExceptionClear();
  const JNINativeMethod methods[] = {
      {"opened", "(I)V", reinterpret_cast<void *>(opened)},
      {"data", "(ILjava/nio/ByteBuffer;I)Z", reinterpret_cast<void *>(data)},
      {"written", "(I)V", reinterpret_cast<void *>(written)},
      {"ended", "(ILjava/lang/String;)V", reinterpret_cast<void *>(ended)},
  };
  env->RegisterNatives(found, methods, 4);
  start = env->GetStaticMethodID(found, "start", "(ILjava/lang/String;IZ)V");
  write = env->GetStaticMethodID(found, "write", "(I[B)V");
  more = env->GetStaticMethodID(found, "more", "(I)V");
  close = env->GetStaticMethodID(found, "close", "(I)V");
  stop = env->GetStaticMethodID(found, "stop", "(I)V");
  type = static_cast<jclass>(env->NewGlobalRef(found));
}

void hyloStreamOpen(uint32_t id, std::string host, int port, bool encrypted) {
  Frame frame;
  JNIEnv *env = frame.env;
  if (!env || !type) return hyloStreamEnded(id, "this program has no Java VM");
  // With an exception that waits, no Java may be called.
  if (jstring name = env->NewStringUTF(host.c_str()))
    env->CallStaticVoidMethod(type, start, static_cast<jint>(id), name, static_cast<jint>(port),
                              static_cast<jboolean>(encrypted));
  if (!env->ExceptionCheck()) return;
  env->ExceptionClear();
  hyloStreamEnded(id, "Java has no memory for a connection");
}
bool hyloStreamWrite(uint32_t id, std::vector<uint8_t> bytes) {
  Frame frame;
  if (!frame.env || !type) return false;
  auto size = static_cast<jsize>(bytes.size());
  jbyteArray data = frame.env->NewByteArray(size);
  // Java has no room for it, and the Frame clears the exception.
  if (!data) return false;
  frame.env->SetByteArrayRegion(data, 0, size, reinterpret_cast<const jbyte *>(bytes.data()));
  frame.env->CallStaticVoidMethod(type, write, static_cast<jint>(id), data);
  return !frame.env->ExceptionCheck();
}
void hyloStreamMore(uint32_t id) { call(more, id); }
void hyloStreamClose(uint32_t id) { call(close, id); }
void hyloStreamStop(uint32_t id) { call(stop, id); }
