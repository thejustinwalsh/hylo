// touch-run.ts: runs the cases of touch-page.ts in the app of touch.ts, which must
// be open on the device that ANDROID_SERIAL names, and in Chrome without a window.
// It prints where they differ. The emulator's touch screen gets the fingers, so
// adb must be root there. With HYLO_OUTPUT, the file with what the app printed in the
// simulator, something else has moved the fingers: "FINGERS <case>" in the file names the
// case of the next line. `touch-run.ts steps` prints the steps of all cases for that.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { cases as places, edgeCases, html } from "./touch-page.ts";

const adb =
  (process.env.ANDROID_HOME ?? process.env.HOME + "/Library/Android/sdk") + "/platform-tools/adb";
const shell = (command: string) => Bun.spawnSync([adb, "shell", command]).stdout.toString().trim();
const app = "dev.hylo.hermes.test";
const file = process.env.HYLO_OUTPUT;
const output = () =>
  (file ? readFileSync(file, "utf8") : shell(`run-as ${app} cat files/output.txt`)).split(/\r?\n/);
const [width, height, scale] = JSON.parse(
  output()
    .find((line) => line.startsWith("PAGE "))!
    .slice(5),
) as [number, number, number];
const [, w, h] = file
  ? [0, width * scale, height * scale]
  : (/(\d+)x(\d+)\s*$/.exec(shell("wm size"))!.map(Number) as [number, number, number]);
// Above the page there is at most a cutout.
const top = Math.max(0, Math.round(h - height * scale));
const cases: typeof places = { ...places, ...edgeCases(width, height) };
const device = "/dev/input/event1";

const results: Record<string, string> = {};
let finger = 100;
if (process.argv[2] === "steps") {
  for (const [name, steps] of Object.entries(cases)) console.log(name + "\t" + JSON.stringify(steps));
  process.exit();
}
if (file) {
  let name = "";
  for (const line of output())
    if (line.startsWith("FINGERS ")) name = line.slice(8);
    else if (line.startsWith("CASE ") && name) {
      results[name] = JSON.parse(line.replace(/^CASE \d+ /, ""));
      name = "";
    }
  for (const name of Object.keys(cases))
    if (!results[name]) {
      console.log("not run: " + name);
      delete cases[name];
    }
}
for (const [name, steps] of file ? [] : Object.entries(cases)) {
  const before = output().filter((line) => line.startsWith("CASE ")).length;
  const commands: string[] = [];
  for (const step of steps) {
    const events: [number, number, number][] = [];
    for (const [slot, what, x, y] of step) {
      const [px, py] = [x * scale, top + y * scale];
      // Only the system can cancel, so `input` does that whole case.
      if (steps.flat().some(([, kind]) => kind === "cancel")) {
        commands.push(
          `input motionevent ${what.toUpperCase()} ${Math.round(px)} ${Math.round(py)}`,
        );
        continue;
      }
      events.push([3, 47, slot]);
      if (what === "down") events.push([3, 57, finger++], [3, 58, 512]);
      if (what === "up") events.push([3, 57, -1]);
      else
        events.push([3, 53, Math.round((px / w) * 32767)], [3, 54, Math.round((py / h) * 32767)]);
    }
    if (events.length) {
      events.push([0, 0, 0]);
      commands.push(events.map((event) => `sendevent ${device} ${event.join(" ")}`).join("; "));
    }
    commands.push("sleep 0.1");
  }
  shell(commands.join("; "));
  for (let i = 0; i < 40; i++) {
    const lines = output().filter((line) => line.startsWith("CASE "));
    if (lines.length > before) {
      results[name] = JSON.parse(lines.at(-1)!.replace(/^CASE \d+ /, ""));
      break;
    }
    await Bun.sleep(100);
  }
}

const { chromium } = createRequire(join(process.env.HYLO_PLAYWRIGHT ?? process.cwd(), "x.js"))(
  "playwright-core",
);
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({
  viewport: { width, height },
  deviceScaleFactor: scale,
  hasTouch: true,
  isMobile: true,
});
const page = await context.newPage();
await page.setContent(html);
const built = await Bun.build({ entrypoints: [import.meta.dir + "/touch-page.ts"], format: "esm" });
const code = await built.outputs[0]!.text();
await page.addScriptTag({ type: "module", content: code + "\nstart(); globalThis.ready = true;" });
await page.waitForFunction("globalThis.ready");
const session = await context.newCDPSession(page);
let failed = 0;
const numbers = /-?\d+/g;
const near = (a: string, b: string) => {
  const [x, y] = [a, b].map((text) => (text.match(numbers) ?? []).map(Number)) as [
    number[],
    number[],
  ];
  return (
    a.replace(numbers, "") === b.replace(numbers, "") && x.every((n, i) => Math.abs(n - y[i]!) <= 1)
  );
};
for (const [name, steps] of Object.entries(cases)) {
  const down = new Map<number, { x: number; y: number; id: number }>();
  for (const step of steps) {
    const kind = step[0]![1];
    for (const [id, what, x, y] of step)
      if (what === "up" || what === "cancel") down.delete(id);
      else down.set(id, { x, y, id });
    // DevTools finds the finger that went up by its absence, and ends only the last one.
    const last = { down: "touchStart", move: "touchMove", up: "touchEnd", cancel: "touchCancel" }[
      kind
    ];
    const type = kind === "up" && down.size ? "touchMove" : last;
    await session.send("Input.dispatchTouchEvent", { type, touchPoints: [...down.values()] });
    await page.waitForTimeout(100);
  }
  await page.waitForTimeout(500);
  const expected = ((await page.evaluate("caseLog()")) as string).split("\n");
  const got = (results[name] ?? "nothing").split("\n");
  // The system orders two fingers that do the same at once, so then each element has its own order.
  const sort = (lines: string[]) => {
    if (!name.startsWith("two fingers at the same time")) return lines;
    const plain = lines.map((line) => line.replace(/ (touch|finger) \d| primary| of \d/g, ""));
    const element = (line: string) => line.split(" ")[1]!;
    return [...new Set(plain.map(element))]
      .sort()
      .flatMap((id) => plain.filter((line) => element(line) === id));
  };
  const [ours, theirs] = [sort(got), sort(expected)];
  const same = theirs.length === ours.length && theirs.every((line, i) => near(line, ours[i]!));
  console.log(`${same ? "same as Chrome" : "DIFFERENT"}: ${name} (${got.length} lines)`);
  if (same) continue;
  failed++;
  console.log(
    "  Chrome:\n    " + expected.join("\n    ") + "\n  Phone:\n    " + got.join("\n    "),
  );
}
await browser.close();
console.log(failed ? `${failed} cases differ` : "touch: all the same as Chrome");
