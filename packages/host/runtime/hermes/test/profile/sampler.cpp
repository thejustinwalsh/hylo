// A sampling profiler inside a test program, for macOS and Android, phones too: it needs no
// root and no debugger. Every HYLO_SAMPLE ms it reads the stack of the main thread, whether it
// runs or waits, and the number of the frame that the program last gave to hyloFrame(). At the
// end it writes HYLO_SAMPLES. profile.ts makes the tables. Only in HYLO_MEASURE builds.
// Without a period it only counts: the main thread's processor time between two frames
// ("CPU"), and what the whole process took ("USAGE").
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <dlfcn.h>
#include <pthread.h>
#include <time.h>
#include <sys/resource.h>
#include <string>
#include <thread>
#include <unistd.h>
#include <unordered_map>
#include <vector>
#ifdef __APPLE__
#include <sys/resource.h>
// Of libproc.h, which iOS has no header for. This file is only in programs that measure.
extern "C" int proc_pid_rusage(int pid, int flavor, rusage_info_t *buffer);
#include <mach/mach.h>
#else
#include <semaphore.h>
#include <signal.h>
#include <sys/syscall.h>
#include <ucontext.h>
#endif

namespace {
constexpr int kDepth = 96;
struct Sample {
  double time;
  int frame, depth;
  uintptr_t pcs[kDepth];
};
std::vector<Sample> samples;
std::atomic<size_t> used;
std::atomic<int> frame;
std::atomic<bool> stop;
std::thread sampler;
char *low, *high;

double now() {
  return std::chrono::duration<double, std::milli>(
             std::chrono::steady_clock::now().time_since_epoch()).count();
}
// Follows the frame pointers. It allocates nothing: the thread may hold malloc's lock.
void walk(Sample &sample, uintptr_t pc, uintptr_t link, uintptr_t fp) {
  auto clean = [](uintptr_t value) { return value & 0x0000007fffffffffull; };
  sample.pcs[0] = clean(pc);
  sample.pcs[1] = clean(link); // Of a leaf without a frame. profile.ts drops it when it is not.
  sample.depth = 2;
  auto from = reinterpret_cast<uintptr_t>(low), to = reinterpret_cast<uintptr_t>(high);
  while (sample.depth < kDepth && fp >= from && fp + 16 <= to && fp % 8 == 0) {
    auto *record = reinterpret_cast<uintptr_t *>(fp);
    if (!record[1]) break;
    sample.pcs[sample.depth++] = clean(record[1]);
    if (record[0] <= fp) break;
    fp = record[0];
  }
}

#ifdef __APPLE__
mach_port_t mainThread;
void take() {
  size_t at = used;
  if (at >= samples.size()) return;
  Sample &sample = samples[at];
  if (thread_suspend(mainThread) != KERN_SUCCESS) return;
  arm_thread_state64_t state;
  mach_msg_type_number_t count = ARM_THREAD_STATE64_COUNT;
  bool good = thread_get_state(mainThread, ARM_THREAD_STATE64, reinterpret_cast<thread_state_t>(&state),
                               &count) == KERN_SUCCESS;
  sample.time = now();
  sample.frame = frame;
  if (good)
    walk(sample, arm_thread_state64_get_pc(state), arm_thread_state64_get_lr(state),
         arm_thread_state64_get_fp(state));
  thread_resume(mainThread);
  if (good) used = at + 1;
}
#else
pid_t mainThread;
sem_t taken;
void handler(int, siginfo_t *, void *context) {
  int error = errno;
  size_t at = used;
  if (at < samples.size()) {
    auto &registers = static_cast<ucontext_t *>(context)->uc_mcontext;
    Sample &sample = samples[at];
    sample.time = now();
    sample.frame = frame;
    walk(sample, registers.pc, registers.regs[30], registers.regs[29]);
    used = at + 1;
  }
  sem_post(&taken);
  errno = error;
}
void take() {
  syscall(SYS_tgkill, getpid(), mainThread, SIGPROF);
  sem_wait(&taken);
}
#endif

void write() {
  stop = true;
  sampler.join();
  FILE *file = fopen(getenv("HYLO_SAMPLES"), "w");
  if (!file) return;
  // An address: its library, the place in it, and what the system calls it.
  std::unordered_map<uintptr_t, int> known;
  std::string stacks;
  for (size_t i = 0; i < used; i++) {
    Sample &sample = samples[i];
    char text[64];
    snprintf(text, sizeof text, "S %.3f %d", sample.time - samples[0].time, sample.frame);
    stacks += text;
    for (int at = 0; at < sample.depth; at++) {
      auto [entry, isNew] = known.emplace(sample.pcs[at], known.size());
      if (isNew) {
        Dl_info info{};
        dladdr(reinterpret_cast<void *>(sample.pcs[at]), &info);
        fprintf(file, "A %d %s %lx %s\n", entry->second, info.dli_fname && *info.dli_fname ? info.dli_fname : "?",
                sample.pcs[at] - reinterpret_cast<uintptr_t>(info.dli_fbase),
                info.dli_sname ? info.dli_sname : "?");
      }
      snprintf(text, sizeof text, " %d", entry->second);
      stacks += text;
    }
    stacks += "\n";
  }
  fputs(stacks.c_str(), file);
  fclose(file);
  printf("%zu samples\n", used.load());
}
} // namespace

/** Call it on the main thread, before the program runs. */
extern "C" void hylo_sampler_start(void) {
  auto step = getenv("HYLO_SAMPLE");
  if (!step || !getenv("HYLO_SAMPLES")) return;
#ifdef __APPLE__
  high = static_cast<char *>(pthread_get_stackaddr_np(pthread_self()));
  low = high - pthread_get_stacksize_np(pthread_self());
  mainThread = mach_thread_self();
#else
  pthread_attr_t attributes;
  void *start;
  size_t size;
  pthread_getattr_np(pthread_self(), &attributes);
  pthread_attr_getstack(&attributes, &start, &size);
  low = static_cast<char *>(start);
  high = low + size;
  mainThread = gettid();
  sem_init(&taken, 0, 0);
  struct sigaction action {};
  action.sa_sigaction = handler;
  action.sa_flags = SA_SIGINFO | SA_RESTART;
  sigaction(SIGPROF, &action, nullptr);
#endif
  samples.resize(60000);
  for (auto &sample : samples) sample.depth = 0; // The pages exist before the first sample.
  auto period = std::chrono::duration<double, std::milli>(atof(step));
  sampler = std::thread([period] {
    while (!stop) {
      std::this_thread::sleep_for(period);
      take();
    }
  });
}
namespace {
double threadMs() {
  timespec time;
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &time);
  return time.tv_sec * 1e3 + time.tv_nsec / 1e6;
}
std::vector<float> work;
double lastWork;
} // namespace
extern "C" void hylo_sampler_frame(int number) {
  frame = number;
  double at = threadMs();
  work.push_back(static_cast<float>(at - lastWork));
  lastWork = at;
}
extern "C" void hylo_sampler_end(void) {
  if (sampler.joinable()) write();
  printf("CPU [");
  for (size_t i = 0; i < work.size(); i++) printf(i ? ",%.3f" : "%.3f", work[i]);
  printf("]\n");
  rusage usage;
  getrusage(RUSAGE_SELF, &usage);
  auto ms = [](const timeval &time) { return time.tv_sec * 1e3 + time.tv_usec / 1e3; };
  double peak = 0, instructions = 0, cycles = 0;
#ifdef __APPLE__
  rusage_info_v4 info;
  if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, reinterpret_cast<rusage_info_t *>(&info)) == 0) {
    peak = info.ri_lifetime_max_phys_footprint / 1e6;
    instructions = info.ri_instructions / 1e6;
    cycles = info.ri_cycles / 1e6;
  }
  double files = 0;
#else
  // Memory that the system cannot take back, and the pages of files that are in memory now.
  double files = 0;
  if (FILE *status = fopen("/proc/self/status", "r")) {
    char line[256];
    double kb;
    while (fgets(line, sizeof line, status)) {
      if (sscanf(line, "RssAnon: %lf", &kb) == 1) peak = kb / 1e3;
      if (sscanf(line, "RssFile: %lf", &kb) == 1) files = kb / 1e3;
    }
    fclose(status);
  }
#endif
  printf("USAGE {\"userMs\":%.0f,\"systemMs\":%.0f,\"minorFaults\":%ld,\"majorFaults\":%ld,"
         "\"memoryMB\":%.1f,\"fileMB\":%.1f,\"instructionsM\":%.0f,\"cyclesM\":%.0f}\n",
         ms(usage.ru_utime), ms(usage.ru_stime), usage.ru_minflt, usage.ru_majflt, peak, files,
         instructions, cycles);
}
