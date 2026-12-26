// net.h with android/HyloNet.java. The system checks certificates and host names, and its
// network security policy refuses what is not encrypted.
#include "net.h"
#include "java.h"

namespace {
jclass type;
jmethodID start, stop, refusal;

/** Without memory it is empty, and an exception waits. */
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
    // HyloNet catches it and ends the request with it.
    if (env->ExceptionCheck()) return;
    env->DeleteLocalRef(value);
  }
  std::string reason = plain(env, text);
  if (env->ExceptionCheck()) return;
  hyloNetHead(static_cast<uint32_t>(id), status, std::move(reason), std::move(list));
}
jboolean body(JNIEnv *env, jclass, jint id, jobject buffer, jint size) {
  return hyloNetBody(static_cast<uint32_t>(id), env->GetDirectBufferAddress(buffer), size);
}
void end(JNIEnv *env, jclass, jint id, jstring error) {
  std::string text = plain(env, error);
  // An empty text would make a cut answer look complete.
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    text = "Java has no memory for a request";
  }
  hyloNetEnd(static_cast<uint32_t>(id), std::move(text));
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
  // With an exception that waits, no Java may be called.
  auto failed = [&] {
    if (!env->ExceptionCheck()) return false;
    env->ExceptionClear();
    hyloNetEnd(id, "Java has no memory for a request");
    return true;
  };
  jobjectArray headers = env->NewObjectArray(count, env->FindClass("java/lang/String"), nullptr);
  if (failed()) return;
  for (jsize index = 0; index < count; ++index) {
    jstring value = env->NewStringUTF(request.headers[index].c_str());
    if (failed()) return;
    env->SetObjectArrayElement(headers, index, value);
    env->DeleteLocalRef(value);
  }
  jbyteArray body = nullptr;
  if (request.body) {
    auto size = static_cast<jsize>(request.body->size());
    body = env->NewByteArray(size);
    if (!body) {
      env->ExceptionClear();
      return hyloNetEnd(id, "the request's body does not fit into the memory of Java");
    }
    env->SetByteArrayRegion(body, 0, size, reinterpret_cast<const jbyte *>(request.body->data()));
  }
  jstring url = env->NewStringUTF(request.url.c_str());
  if (failed()) return;
  jstring method = env->NewStringUTF(request.method.c_str());
  if (failed()) return;
  env->CallStaticVoidMethod(type, start, static_cast<jint>(id), url, method, headers, body);
  failed();
}
void hyloNetAbort(uint32_t id) {
  Frame frame;
  if (frame.env && type) frame.env->CallStaticVoidMethod(type, stop, static_cast<jint>(id));
}
