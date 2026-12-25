// phone.ts [--rounds 3] [--cool 20] [--out <folder>] <name>=<file.apk>[,NAME=value...] ...
// Compares release variants on a phone over USB, or on an emulator: ANDROID_SERIAL names it, and
// may be left out when there is only one. It installs them, runs them in turn, and writes one table.
// The apps come from apk.sh with HYLO_ID, so that all stay installed, and play game-fixed.js or
// game-window.js of game.sh, linked with -DHYLO_MEASURE. The variables go to the app, as HYLO_JIT=32.
// Before each run it waits until the phone is cool, and a run in which it got warm is marked.
// The apps are removed at the end, unless HYLO_KEEP is set.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const words = process.argv.slice(2);
const option = (name: string, otherwise: string): string => {
  const at = words.indexOf(name);
  return at < 0 ? otherwise : words.splice(at, 2)[1]!;
};
const rounds = Number(option("--rounds", "3"));
const cool = Number(option("--cool", "20"));
const out = option("--out", "");
const sdk = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const run = (command: string, args: string[]): string => {
  const { status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 2 ** 28,
  });
  if (status !== 0) throw new Error(`${args.slice(0, 6).join(" ")}: ${stderr || stdout}`);
  return stdout;
};
const adb = (...args: string[]) => run(join(sdk, "platform-tools/adb"), args);
/** The empty text when the phone refuses. */
const ask = (command: string): string => {
  try {
    return adb("shell", command).trim();
  } catch {
    return "";
  }
};
const sleep = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

const badging = join(sdk, "build-tools/36.0.0/aapt2");
const variants = words.map((word) => {
  const [first, ...env] = word.split(",") as [string, ...string[]];
  const at = first.indexOf("=");
  const apk = first.slice(at + 1);
  if (at < 1 || !existsSync(apk)) throw new Error(`${word}: want name=file.apk`);
  const id = /package: name='([^']+)'/.exec(run(badging, ["dump", "badging", apk]))![1]!;
  return { name: first.slice(0, at), apk, id, env: env.join(","), runs: [] as Run[] };
});
for (const { apk, id, name } of variants)
  if (variants.some((other) => other.id === id && other.apk !== apk))
    throw new Error(`${name} has the same id as another APK: build them with HYLO_ID=1`);
interface Run {
  times: number[];
  cpu: number[];
  gcs: number[];
  usage: Record<string, number>;
  startMs: number;
  launchMs: number;
  state: string;
  warm: boolean;
}

/** 0 is cool. Android calls 1 light, 2 moderate, and 3 severe. */
const thermal = () => Number(/Thermal Status: (\d)/.exec(ask("dumpsys thermalservice"))?.[1] ?? 0);
const battery = () => Number(/temperature: (\d+)/.exec(ask("dumpsys battery"))?.[1] ?? 0) / 10;
const clocks = () =>
  ask("cat /sys/devices/system/cpu/cpu[0-9]*/cpufreq/scaling_cur_freq")
    .split("\n")
    .filter(Boolean)
    .map((khz) => Math.round(Number(khz) / 1000));
const limits = () =>
  ask("cat /sys/devices/system/cpu/cpu[0-9]*/cpufreq/scaling_max_freq").replace(/\n/g, " ");

const phone = [
  "ro.product.manufacturer",
  "ro.product.model",
  "ro.soc.model",
  "ro.build.version.release",
]
  .map((name) => ask(`getprop ${name}`))
  .join(" ");
const lines: string[] = [];
const say = (text: string) => {
  lines.push(text);
  console.log(text);
};
say(`${phone}, ${ask("nproc")} cores, ${battery()} degrees, clocks up to ${limits() || "unknown"}`);
if (/level: ([0-2]?\d)$/m.test(ask("dumpsys battery")))
  say("The battery is low: phones slow down then.");
if (ask("settings get global low_power") === "1") throw new Error("The battery saver is on");

const installed = new Set<string>();
for (const { apk, id } of variants)
  if (!installed.has(id)) {
    ask(`pm uninstall ${id}`);
    adb("install", "--no-streaming", apk);
    installed.add(id);
  }
ask("settings put secure immersive_mode_confirmations confirmed");
const stayed = ask("settings get global stay_on_while_plugged_in");
ask("svc power stayon usb");
const firstLimits = limits();

async function play({ name, id, env, runs }: (typeof variants)[number]) {
  for (let waited = 0; thermal() > 0 && waited < 600; waited += 10) await sleep(10);
  await sleep(cool);
  ask(`am force-stop ${id}; run-as ${id} rm -f files/output.txt; input keyevent KEYCODE_WAKEUP`);
  const launch = adb(
    ..."shell am start -W -n".split(" "),
    `${id}/dev.hylo.hermes.test.TestActivity`,
    ...(env ? ["--es", "env", env] : []),
  );
  const launchMs = Number(/TotalTime: (\d+)/.exec(launch)?.[1]);
  const seen: number[][] = [];
  let text = "";
  for (let waited = 0; ; waited++) {
    await sleep(1);
    seen.push(clocks());
    text = ask(`run-as ${id} cat files/output.txt`);
    if (/^USAGE /m.test(text)) break;
    if (/^Uncaught|^FAILED/m.test(text) || waited > 180)
      throw new Error(`${name} failed:\n${text.slice(-1500)}`);
  }
  if (!/^game done$/m.test(text)) throw new Error(`${name} failed:\n${text.slice(-1500)}`);
  const list = (word: string) =>
    JSON.parse(new RegExp(`^${word} (\\[.*)$`, "m").exec(text)![1]!) as number[];
  const report = JSON.parse(/^\{"target".*$/m.exec(text)![0]) as { startMs: number };
  const status = thermal();
  const warm = status > 0 || limits() !== firstLimits;
  runs.push({
    times: list("TIMES").map((ms) => ms ?? 0),
    cpu: list("CPU"),
    gcs: [...text.matchAll(/^GC \S+ (\S+) ms/gm)].map((match) => Number(match[1])),
    usage: JSON.parse(/^USAGE (.*)$/m.exec(text)![1]!) as Record<string, number>,
    startMs: report.startMs,
    launchMs,
    state: (text.match(/^(frame|game:|text:).*$/gm) ?? []).join("\n"),
    warm,
  });
  const top = seen.reduce(
    (best, now) => (Math.max(...now, 0) > Math.max(...best, 0) ? now : best),
    [],
  );
  say(
    `${name}: ${battery()} degrees, thermal ${status}, clocks ${top.join(" ") || "unknown"} MHz${warm ? " WARM" : ""}`,
  );
}
for (let round = 0; round < rounds; round++)
  for (const variant of round % 2 ? [...variants].reverse() : variants) await play(variant);

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
const rank = (values: number[], share: number) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length * share)]!;
/** Each frame's median over the runs. Frame 0 is the start, and the test reads pixels after 100 and 300. */
const frames = (runs: Run[], key: "times" | "cpu") =>
  runs[0]![key]
    .map((_, at) => middle(runs.map((run) => run[key][at] ?? 0)))
    .filter((_, at) => at > 0 && at !== 10 && at !== 100 && at !== 300);
say(
  "\n| Variant | Frame, median | p95 | p99 | Worst | CPU, median | p99 | START | First frame | Launch | GC, worst | CPU, all | Memory | File pages | Faults, minor, major | APK |",
);
say("|" + " --- |".repeat(16));
for (const { name, apk, runs } of variants) {
  const cold = runs.filter((run) => !run.warm);
  const good = cold.length ? cold : runs;
  const wall = frames(good, "times");
  const cpu = frames(good, "cpu");
  const each = (value: (run: Run) => number) => middle(good.map(value));
  const ms = (value: number) => value.toFixed(value < 100 ? 2 : 0);
  const cells = [
    name +
      (good.length < runs.length || !cold.length
        ? ` (${cold.length} cool runs of ${runs.length})`
        : ""),
    ms(rank(wall, 0.5)),
    ms(rank(wall, 0.95)),
    ms(rank(wall, 0.99)),
    ms(Math.max(...wall)),
    ms(rank(cpu, 0.5)),
    ms(rank(cpu, 0.99)),
    ms(each((run) => Math.max(...run.times.slice(29, 33)))),
    ms(each((run) => run.startMs)),
    ms(each((run) => run.launchMs)),
    ms(each((run) => Math.max(0, ...run.gcs))),
    ms(each((run) => run.usage.userMs! + run.usage.systemMs!)),
    `${each((run) => run.usage.memoryMB!).toFixed(0)} MB`,
    `${each((run) => run.usage.fileMB!).toFixed(0)} MB`,
    `${each((run) => run.usage.minorFaults!)}, ${each((run) => run.usage.majorFaults!)}`,
    `${(statSync(apk).size / 1e6).toFixed(1)} MB`,
  ];
  say(`| ${cells.join(" | ")} |`);
}
say("Times are in ms. CPU is the main thread's processor time, without its waits.");
const states = new Set(variants.flatMap(({ runs }) => runs.map((run) => run.state)));
say(
  states.size === 1 ? "All drew the same frames." : `${states.size} different results of the game`,
);
if (out) {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "table.md"), lines.join("\n") + "\n");
  writeFileSync(join(out, "runs.json"), JSON.stringify(variants));
}
ask(`settings put global stay_on_while_plugged_in ${stayed || 0}`);
if (!process.env.HYLO_KEEP) for (const id of installed) ask(`pm uninstall ${id}`);
