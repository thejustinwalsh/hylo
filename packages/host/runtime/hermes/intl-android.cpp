// What Hermes' Intl asks of the system, on Android. Hermes has a version of this over fbjni,
// PlatformIntlAndroid.cpp, and a mode of its own for apps with that library. This one needs only
// JNI. The work is in Hermes' own Java classes, which HyloIntl.java calls.
#include "hermes/Platform/Intl/PlatformIntl.h"
#include "java.h"
#include "system.h"
#include <cstdio>
#include <cstdlib>

using namespace hermes;

namespace {
jclass type, strings;
jmethodID make, supported, resolved, format, parts, compare, canonical, change, plural;
}  // namespace

/** Only while the library loads does a native thread find the app's own classes by name. */
void hyloIntlLoad(JNIEnv *env) {
  jclass found = env->FindClass("dev/hylo/app/HyloIntl");
  if (!found) return env->ExceptionClear();
  auto method = [&](const char *name, const char *signature) {
    return env->GetStaticMethodID(found, name, signature);
  };
  make = method("make", "(I[Ljava/lang/String;[Ljava/lang/String;)Ljava/lang/Object;");
  supported = method("supported", "(I[Ljava/lang/String;[Ljava/lang/String;)[Ljava/lang/String;");
  resolved = method("resolved", "(Ljava/lang/Object;)[Ljava/lang/String;");
  format = method("format", "(Ljava/lang/Object;D)Ljava/lang/String;");
  parts = method("parts", "(Ljava/lang/Object;D)[Ljava/lang/String;");
  compare = method("compare", "(Ljava/lang/Object;Ljava/lang/String;Ljava/lang/String;)D");
  canonical = method("canonical", "([Ljava/lang/String;)[Ljava/lang/String;");
  change = method("change", "(Z[Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;");
  plural = method("plural", "(DLjava/lang/String;)Ljava/lang/String;");
  strings = static_cast<jclass>(env->NewGlobalRef(env->FindClass("java/lang/String")));
  type = static_cast<jclass>(env->NewGlobalRef(found));
}

std::string hyloPlural(double value, const std::string &locale) {
  Frame call;
  if (!call.env || !type) return "";
  jobject result = call.env->CallStaticObjectMethod(
      type, plural, value, call.env->NewStringUTF(locale.c_str()));
  if (!call.env->ExceptionCheck()) return call.text(result);
  call.env->ExceptionClear();
  return "";
}

namespace hermes {
namespace platform_intl {
namespace {
using Text = std::u16string;
using Texts = std::vector<Text>;

struct Call : Frame {
  jstring in(const Text &text) {
    return env->NewString(reinterpret_cast<const jchar *>(text.data()), static_cast<jsize>(text.size()));
  }
  jobjectArray in(const Texts &list) {
    auto array = env->NewObjectArray(static_cast<jsize>(list.size()), strings, nullptr);
    for (size_t i = 0; array && i < list.size(); ++i) {
      jstring text = in(list[i]);
      env->SetObjectArrayElement(array, static_cast<jsize>(i), text);
      env->DeleteLocalRef(text);
    }
    return array;
  }
  jobjectArray in(const Options &options) {
    Texts list;
    for (const auto &[name, option] : options) {
      list.push_back(name);
      if (option.isString()) {
        list.insert(list.end(), {u"s", option.getString()});
      } else if (option.isBool()) {
        list.insert(list.end(), {u"b", option.getBool() ? u"true" : u"false"});
      } else {
        char number[32];
        std::string digits(number, snprintf(number, sizeof number, "%.17g", option.getNumber()));
        list.insert(list.end(), {u"n", Text(digits.begin(), digits.end())});
      }
    }
    return in(list);
  }
  Text out(jobject value) {
    if (!value || env->ExceptionCheck()) return {};
    auto text = static_cast<jstring>(value);
    Text result(static_cast<size_t>(env->GetStringLength(text)), 0);
    env->GetStringRegion(text, 0, static_cast<jsize>(result.size()), reinterpret_cast<jchar *>(result.data()));
    return result;
  }
  Texts list(jobject value) {
    Texts result;
    if (!value || env->ExceptionCheck()) return result;
    auto array = static_cast<jobjectArray>(value);
    for (jsize i = 0, count = env->GetArrayLength(array); i < count; ++i) {
      jobject text = env->GetObjectArrayElement(array, i);
      result.push_back(out(text));
      env->DeleteLocalRef(text);
    }
    return result;
  }
  /** The exception of the last call becomes a RangeError, which is what these throw. */
  vm::ExecutionStatus check(vm::Runtime &runtime) {
    jthrowable error = env->ExceptionOccurred();
    if (!error) return vm::ExecutionStatus::RETURNED;
    env->ExceptionClear();
    jclass owner = env->FindClass("java/lang/Throwable");
    Text reason = out(env->CallObjectMethod(error, env->GetMethodID(owner, "getMessage", "()Ljava/lang/String;")));
    if (reason.empty()) reason = u"Intl does not take these options";
    return runtime.raiseRangeError(vm::TwineChar16(vm::UTF16Ref(reason.data(), reason.size())));
  }
};

/** An object of Java that an object of the page holds. The collector can end it on its own thread. */
struct Held {
  jobject object = nullptr;
  ~Held() {
    if (JNIEnv *env = object ? java() : nullptr) env->DeleteGlobalRef(object);
  }
  vm::ExecutionStatus open(vm::Runtime &runtime, NativeType kind, const Texts &locales, const Options &options) {
    Call call;
    if (!call.env || !type) return runtime.raiseRangeError("Intl needs an Android app");
    jobject made = call.env->CallStaticObjectMethod(type, make, static_cast<jint>(kind), call.in(locales), call.in(options));
    if (call.check(runtime) == vm::ExecutionStatus::EXCEPTION) return vm::ExecutionStatus::EXCEPTION;
    object = call.env->NewGlobalRef(made);
    return vm::ExecutionStatus::RETURNED;
  }
  Options options() {
    Call call;
    Texts list = call.list(call.env->CallStaticObjectMethod(type, resolved, object));
    Options result;
    for (size_t i = 0; i + 2 < list.size(); i += 3) {
      const Text &value = list[i + 2];
      if (list[i + 1] == u"b") result.emplace(list[i], Option(value == u"true"));
      else if (list[i + 1] == u"n")
        result.emplace(list[i], Option(strtod(std::string(value.begin(), value.end()).c_str(), nullptr)));
      else result.emplace(list[i], Option(value));
    }
    return result;
  }
  Text text(double value) {
    Call call;
    return call.out(call.env->CallStaticObjectMethod(type, format, object, value));
  }
  std::vector<Part> pieces(double value) {
    Call call;
    Texts list = call.list(call.env->CallStaticObjectMethod(type, parts, object, value));
    std::vector<Part> result;
    for (size_t i = 0; i + 1 < list.size(); i += 2)
      result.push_back(Part{{u"type", list[i]}, {u"value", list[i + 1]}});
    return result;
  }
};
vm::CallResult<Texts> supports(vm::Runtime &runtime, NativeType kind, const Texts &locales, const Options &options) {
  Call call;
  if (!call.env || !type) return Texts();
  Texts result = call.list(call.env->CallStaticObjectMethod(
      type, supported, static_cast<jint>(kind), call.in(locales), call.in(options)));
  if (call.check(runtime) == vm::ExecutionStatus::EXCEPTION) return vm::ExecutionStatus::EXCEPTION;
  return result;
}
vm::CallResult<Text> changed(vm::Runtime &runtime, bool upper, const Texts &locales, const Text &text) {
  Call call;
  if (!call.env || !type) return text;
  Text result = call.out(call.env->CallStaticObjectMethod(type, change, upper, call.in(locales), call.in(text)));
  if (call.check(runtime) == vm::ExecutionStatus::EXCEPTION) return vm::ExecutionStatus::EXCEPTION;
  return result;
}
struct JavaCollator : Collator { Held held; };
struct JavaDates : DateTimeFormat { Held held; };
struct JavaNumbers : NumberFormat { Held held; };

template <class Made, class Base>
vm::CallResult<std::unique_ptr<Base>> open(vm::Runtime &runtime, const Texts &locales, const Options &options) {
  auto made = std::make_unique<Made>();
  if (made->held.open(runtime, Base::getNativeType(), locales, options) == vm::ExecutionStatus::EXCEPTION)
    return vm::ExecutionStatus::EXCEPTION;
  return std::unique_ptr<Base>(std::move(made));
}
}  // namespace

vm::CallResult<Texts> getCanonicalLocales(vm::Runtime &runtime, const Texts &locales) {
  Call call;
  if (!call.env || !type) return locales;
  Texts result = call.list(call.env->CallStaticObjectMethod(type, canonical, call.in(locales)));
  if (call.check(runtime) == vm::ExecutionStatus::EXCEPTION) return vm::ExecutionStatus::EXCEPTION;
  return result;
}
vm::CallResult<Text> toLocaleLowerCase(vm::Runtime &runtime, const Texts &locales, const Text &text) {
  return changed(runtime, false, locales, text);
}
vm::CallResult<Text> toLocaleUpperCase(vm::Runtime &runtime, const Texts &locales, const Text &text) {
  return changed(runtime, true, locales, text);
}

Collator::Collator() = default;
Collator::~Collator() = default;
DateTimeFormat::DateTimeFormat() = default;
DateTimeFormat::~DateTimeFormat() = default;
NumberFormat::NumberFormat() = default;
NumberFormat::~NumberFormat() = default;

#define SHARED(Class, Made)                                                                                       \
  vm::CallResult<Texts> Class::supportedLocalesOf(vm::Runtime &runtime, const Texts &locales,                     \
                                                  const Options &options) noexcept {                              \
    return supports(runtime, getNativeType(), locales, options);                                                  \
  }                                                                                                               \
  vm::CallResult<std::unique_ptr<Class>> Class::create(vm::Runtime &runtime, const Texts &locales,                \
                                                       const Options &options) noexcept {                         \
    return open<Made, Class>(runtime, locales, options);                                                          \
  }                                                                                                               \
  Options Class::resolvedOptions() noexcept { return static_cast<Made *>(this)->held.options(); }
SHARED(Collator, JavaCollator)
SHARED(DateTimeFormat, JavaDates)
SHARED(NumberFormat, JavaNumbers)
#undef SHARED

double Collator::compare(const Text &left, const Text &right) noexcept {
  Call call;
  return call.env->CallStaticDoubleMethod(
      type, ::compare, static_cast<JavaCollator *>(this)->held.object, call.in(left), call.in(right));
}
Text DateTimeFormat::format(double value) noexcept { return static_cast<JavaDates *>(this)->held.text(value); }
std::vector<Part> DateTimeFormat::formatToParts(double value) noexcept {
  return static_cast<JavaDates *>(this)->held.pieces(value);
}
Text NumberFormat::format(double value) noexcept { return static_cast<JavaNumbers *>(this)->held.text(value); }
std::vector<Part> NumberFormat::formatToParts(double value) noexcept {
  return static_cast<JavaNumbers *>(this)->held.pieces(value);
}
}  // namespace platform_intl
}  // namespace hermes
