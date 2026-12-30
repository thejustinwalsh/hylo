import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Kit } from "./phone-tools.ts";

export type PhonePgo = { readonly mode: "train" } | { readonly mode: "use"; readonly file: string };

type Run = (command: string, args: readonly string[]) => string;

const receiptName = "hylo-pgo.json";

function hashFile(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (let read; (read = readSync(fd, buffer)); ) hash.update(buffer.subarray(0, read));
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function kitInputs(kit: Kit): Record<string, string> {
  const inputs = ["bin/shermes"];
  for (const folder of ["include", "objects", "libraries"]) {
    for (const entry of readdirSync(join(kit.folder, folder), {
      recursive: true,
      withFileTypes: true,
    }))
      if (entry.isFile())
        inputs.push(join(entry.parentPath.slice(kit.folder.length + 1), entry.name));
  }
  return Object.fromEntries(inputs.sort().map((file) => [file, hashFile(join(kit.folder, file))]));
}

function profileInput(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > 128 * 1024 * 1024)
      throw new Error("Expected a nonempty LLVM raw profile file of at most 128 MiB.");
    const data = Buffer.alloc(stat.size);
    for (let offset = 0; offset < data.length; ) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (!count) throw new Error("The PGO profile changed while Hylo copied it.");
      offset += count;
    }
    return data;
  } finally {
    closeSync(fd);
  }
}

interface TrainingRecord {
  readonly version: 1;
  readonly key: string;
  readonly rawFile: string;
}

interface PgoInputs {
  readonly app: string;
  readonly kit: Kit;
  readonly cc: string;
  readonly system: readonly string[];
  readonly out: string;
  readonly run: Run;
}

/** Derive a stable profile name from the generated app unit and all native inputs. */
export function preparePhonePgo(options: PhonePgo, { app, kit, cc, system, out, run }: PgoInputs) {
  const details = {
    app: hashFile(app),
    sources: kitInputs(kit),
    hermes: kit.hermes,
    target: kit.system,
    // The same kit files can be present without forcing hylo-fast.h into app.c.
    fastPaths: kit.fastPaths === true,
    compile: [...system, ...kit.compile],
    link: kit.link,
    version: run(cc, ["--version"]).trim(),
  };
  const key = createHash("sha256").update(JSON.stringify(details)).digest("hex");
  const rawFile = `hylo-pgo-${key}.profraw`;
  const receipt = { version: 1, key, rawFile } satisfies TrainingRecord;
  if (options.mode === "train") {
    writeFileSync(join(out, receiptName), JSON.stringify(receipt, null, 2) + "\n");
    return {
      train: true,
      key,
      rawFile,
      flags: ["-fprofile-generate", "-Xclang", "-fprofile-instrument-path=/dev/null"],
    } as const;
  }

  const { file } = options;
  let source: Partial<TrainingRecord>;
  try {
    source = JSON.parse(readFileSync(join(dirname(file), receiptName), "utf8"));
  } catch (error) {
    throw new Error(`Place the ${receiptName} from the training build next to the raw profile.`, {
      cause: error,
    });
  }
  if (source?.version !== 1 || source.key !== key || source.rawFile !== rawFile)
    throw new Error("The PGO training inputs differ. Train again with this app and Android kit.");
  if (basename(file) !== rawFile)
    throw new Error(`Use the raw profile named in ${receiptName}: ${rawFile}.`);

  // The compiler only sees the copy checked here, even if the source file changes.
  const raw = join(dirname(app), "app.profraw");
  writeFileSync(raw, profileInput(file));
  const merged = join(dirname(app), "app.profdata");
  try {
    run(join(dirname(cc), "llvm-profdata"), ["merge", "--num-threads=1", "-o", merged, raw]);
  } catch (error) {
    throw new Error("The Android NDK could not read the PGO profile. Train again with this NDK.", {
      cause: error,
    });
  }
  return {
    train: false,
    key,
    rawFile,
    flags: [
      `-fprofile-use=${merged}`,
      "-Werror=profile-instr-out-of-date",
      "-Werror=profile-instr-unprofiled",
    ],
  } as const;
}

/** Only linked into the training APK. SDL polls on the same thread that runs the instrumented app. */
export function phonePgoCheckpoint(key: string): string {
  return `
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

typedef union SDL_Event SDL_Event;
extern bool __real_SDL_PollEvent(SDL_Event *event);
extern uint64_t SDL_GetTicks(void);
extern const char *SDL_GetAndroidInternalStoragePath(void);
extern int __llvm_profile_set_file_object(FILE *file, int enableMerge);
extern int __llvm_profile_dump(void);

bool __wrap_SDL_PollEvent(SDL_Event *event) {
  static bool finished;
  static uint64_t next;
  const uint64_t now = SDL_GetTicks();
  if (!finished && now >= next) {
    next = now + 1000;
    const char *dir = SDL_GetAndroidInternalStoragePath();
    if (dir) {
      char request[4096], dest[4096], temporary[4096];
      int r = snprintf(request, sizeof request, "%s/hylo-pgo.request", dir);
      int d = snprintf(dest, sizeof dest, "%s/hylo-pgo-${key}.profraw", dir);
      int t = snprintf(temporary, sizeof temporary, "%s/hylo-pgo-XXXXXX", dir);
      if (r > 0 && (size_t)r < sizeof request && d > 0 && (size_t)d < sizeof dest &&
          t > 0 && (size_t)t < sizeof temporary && unlink(request) == 0) {
        finished = true;
        int fd = mkstemp(temporary);
        FILE *file = fd < 0 ? NULL : fdopen(fd, "w+b");
        bool ok = file && __llvm_profile_set_file_object(file, 0) == 0;
        if (ok) {
          ok = __llvm_profile_dump() == 0;
          __llvm_profile_set_file_object(NULL, 0);
        }
        if (file) {
          if (fclose(file) != 0) ok = false;
        } else if (fd >= 0) close(fd);
        if (!ok || rename(temporary, dest) != 0) {
          if (fd >= 0) unlink(temporary);
          fputs("Hylo could not write the training profile. Relaunch and retry.\\n", stderr);
        }
      }
    }
  }
  return __real_SDL_PollEvent(event);
}
`;
}
