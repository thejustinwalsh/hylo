// net.h with android/HyloNet.java. The system checks certificates and host names, and its
// network security policy refuses what is not encrypted.
#include "net.h"
#include "java.h"

namespace {
jclass type;
jmethodID start, stop, refusal;

std::string plain(JNIEnv *env, jstring value) {
  if (!value) return "";
  const char *bytes = env->GetStringUTFChars(value, nullptr);
  std::string result = bytes ? bytes : "";
  if (bytes) env->ReleaseStringUTFChars(value, bytes);
  return result;
}
void head(JNIEnv *env, jclass, jint id, jint status, jstring text, jobjectArray headers) {
  std::vector<std::string> list;
  for (jsize index = 0, size = env->GetArrayLength(headers); index < size; ++index) {
    auto value = static_cast<jstring>(env->GetObjectArrayElement(headers, index));
    list.push_back(plain(env, value));
    env->DeleteLocalRef(value);
  }
  hyloNetHead(static_cast<uint32_t>(id), status, plain(env, text), std::move(list));
}
jboolean body(JNIEnv *env, jclass, jint id, jobject buffer, jint size) {
  return hyloNetBody(static_cast<uint32_t>(id), env->GetDirectBufferAddress(buffer), size, true);
}
void end(JNIEnv *env, jclass, jint id, jstring error) {
  hyloNetEnd(static_cast<uint32_t>(id), plain(env, error));
}
}  // namespace

/** Only while the library loads does a native thread find the app's own classes by name. */
void hyloNetLoad(JNIEnv *env) {
  jclass found = env->FindClass("dev/hylo/app/HyloNet");
  if (!found) return env->ExceptionClear();
  const JNINativeMethod methods[] = {
      {"head", "(IILjava/lang/String;[Ljava/lang/String;)V", reinterpret_cast<void *>(head)},
      {"body", "(ILjava/nio/ByteBuffer;I)Z", reinterpret_cast<void *>(body)},
      {"end", "(ILjava/lang/String;)V", reinterpret_cast<void *>(end)},
  };
  env->RegisterNatives(found, methods, 3);
  start = env->GetStaticMethodID(found, "start", "(ILjava/lang/String;Ljava/lang/String;[Ljava/lang/String;[B)V");
  stop = env->GetStaticMethodID(found, "stop", "(I)V");
  refusal = env->GetStaticMethodID(found, "refusal", "(Landroid/content/Context;)Ljava/lang/String;");
  type = static_cast<jclass>(env->NewGlobalRef(found));
}

std::string hyloNetRefusal() {
  Frame frame;
  jobject app = frame.env ? activity() : nullptr;
  if (!app || !type) return "this program has no Java VM";
  return frame.text(frame.env->CallStaticObjectMethod(type, refusal, app));
}
void hyloNetStart(uint32_t id, HyloRequest request) {
  Frame frame;
  JNIEnv *env = frame.env;
  if (!env || !type) return hyloNetEnd(id, "this program has no Java VM");
  auto count = static_cast<jsize>(request.headers.size());
  jobjectArray headers = env->NewObjectArray(count, env->FindClass("java/lang/String"), nullptr);
  for (jsize index = 0; index < count; ++index) {
    jstring value = env->NewStringUTF(request.headers[index].c_str());
    env->SetObjectArrayElement(headers, index, value);
    env->DeleteLocalRef(value);
  }
  jbyteArray body = nullptr;
  if (request.body) {
    auto size = static_cast<jsize>(request.body->size());
    body = env->NewByteArray(size);
    if (!body) return hyloNetEnd(id, "the request's body does not fit into the memory of Java");
    env->SetByteArrayRegion(body, 0, size, reinterpret_cast<const jbyte *>(request.body->data()));
  }
  env->CallStaticVoidMethod(type, start, static_cast<jint>(id), env->NewStringUTF(request.url.c_str()),
                            env->NewStringUTF(request.method.c_str()), headers, body);
}
void hyloNetAbort(uint32_t id) {
  Frame frame;
  if (frame.env && type) frame.env->CallStaticVoidMethod(type, stop, static_cast<jint>(id));
}
// Its threads wait in hyloNetBody.
void hyloNetHold(uint32_t, bool) {}
