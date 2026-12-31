import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { check } from "../src/gaps.ts";
import { DevGaps } from "../src/dev-gaps.ts";

let root: string;
let printed: string[];
let gaps: DevGaps | undefined;
beforeEach(() => {
  vi.useFakeTimers();
  root = mkdtempSync(join(realpathSync(tmpdir()), "hylo-dev-gaps-"));
  printed = [];
});
afterEach(() => {
  gaps?.close();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});
const write = (name: string, text: string | Buffer) => {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
};
const open = (phone = false) => (gaps = new DevGaps(root, phone, (text) => printed.push(text)));
/** What was printed since the last call. */
const news = () => {
  vi.advanceTimersByTime(1000);
  return printed.splice(0);
};

test("describes the page and each file that Vite serves, together", () => {
  write("index.html", "<video></video>");
  const [a, b] = [write("a.ts", "navigator.share({});"), write("b.ts", "navigator.share({});")];
  write("unused.ts", "navigator.share({});");
  const all = open();
  all.served(a);
  all.served(b + "?t=1");
  const [page, share, ...rest] = news();
  expect(page).toContain("<video>");
  expect(share).toContain("(a.ts:1:1, b.ts:1:1)");
  expect(rest).toEqual([]);
});

test("check and the dev server agree on the 2D canvas limitation", () => {
  write("index.html", "");
  const file = write("card.ts", "canvas.getContext?.('2d');");
  const warnings = check(root);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("Canvas 2D");
  const all = open(true);
  all.served(file);
  expect(news()).toEqual(warnings);
  all.served(file);
  expect(news()).toEqual([]);
});

test("a change prints only what is new in the file", () => {
  write("index.html", "");
  const file = write("a.css", "a { scroll-snap-type: y mandatory; }");
  const all = open();
  all.served(file);
  const [warning] = news();
  expect(warning).toContain("a.css:1:5");
  write("a.css", "\n\na { scroll-snap-type: x mandatory; }");
  all.served(file);
  expect(news()).toEqual([]);
  // It was gone, so it is news when it comes back.
  write("a.css", "a {}");
  all.served(file);
  expect(news()).toEqual([]);
  write("a.css", "a { scroll-snap-type: x mandatory; }");
  all.served(file);
  expect(news()).toHaveLength(1);
});

test("the page counts when it changes, and an unknown file does not", () => {
  const page = write("index.html", "");
  const other = write("other.html", "<video></video>");
  const all = open();
  expect(news()).toEqual([]);
  write("index.html", "<video></video>");
  all.changed(page);
  all.changed(other);
  expect(news()).toEqual([expect.stringContaining("(index.html:1:1)")]);
});

test("leaves out packages and modules without a file", () => {
  const all = open();
  all.served(write("node_modules/a/index.js", "navigator.share({});"));
  all.served("\0virtual");
  all.served("/@vite/client");
  expect(news()).toEqual([]);
});

test("what only phones lack is for phones", () => {
  const file = write("a.ts", "new SharedArrayBuffer(8);");
  open().served(file);
  expect(news()).toEqual([]);
  gaps!.close();
  open(true).served(file);
  expect(news()).toEqual([expect.stringContaining("SharedArrayBuffer")]);
});

test("a sound with another beside it that plays has no warning", () => {
  const opus = Buffer.from("OggS OpusHead");
  write("public/one.ogg", opus);
  write("public/two.ogg", opus);
  write("public/two.mp3", "ID3");
  open();
  expect(news()).toEqual([expect.stringContaining("public/one.ogg")]);
});
