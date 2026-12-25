// Checks that all of Blitz is connected. Everything that it offers must be used here or have a
// reason in blitz-api.mjs, and all CSS that Chrome knows must work, be translated, have a
// warning in css-gaps.ts, or be there as harmless. It reads the sources in `vendor`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { harmless } from "../../bundler/src/css-gaps.ts";
import { cssGaps } from "../../bundler/src/gaps.ts";
import { standardDeclaration } from "../dom-composition/names.mjs";
import { transformNativeCss } from "../dom-composition/native-css.mjs";
// @ts-expect-error plain JavaScript
import * as api from "./blitz-api.mjs";
// @ts-expect-error plain JavaScript
import { conditions, rules } from "./css-conditions.mjs";
import { DomDocument } from "./dom.ts";

const here = import.meta.dir;
const read = (...path: string[]) => readFileSync(join(here, ...path), "utf8");
const sources = (folder: string, type = /\.rs$/): string[] =>
  readdirSync(join(here, folder), { recursive: true, encoding: "utf8" })
    .filter((name) => type.test(name))
    .map((name) => read(folder, name));
const all = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((m) => m[1]!);

const problems: string[] = [];
const problem = (kind: string, name: string) => problems.push(`${kind}: ${name}`);
/** Each name must be connected or have a reason, and a reason must still have its name. */
function compare(kind: string, offered: string[], used: (name: string) => boolean, reasons: string[]) {
  for (const name of new Set(offered)) {
    if (!used(name) && !reasons.includes(name)) problem(`${kind} is not connected`, name);
    if (used(name) && reasons.includes(name)) problem(`${kind} has a reason but is connected`, name);
  }
  for (const name of reasons)
    if (!offered.includes(name)) problem(`${kind} has a reason but is gone`, name);
  return new Set(offered).size;
}

const host = sources("src").join("\n");
const blitz = sources("vendor/blitz-dom/src").join("\n");
const counts: Record<string, number> = {};

// Cargo features. The app's library must have the same ones as this one.
const switchesOf = (manifest: string) =>
  ["blitz-dom", "blitz-paint"].flatMap((crate) =>
    all(new RegExp(`^${crate} = .*features = \\[(.*?)\\]`, "m").exec(manifest)![1]!, /"([\w-]+)"/g),
  );
const switches = switchesOf(read("Cargo.toml"));
if (`${switches}` !== `${switchesOf(read("../one-wgpu/Cargo.toml"))}`)
  problem("The features differ", "Cargo.toml and ../one-wgpu/Cargo.toml");
const features = ["blitz-dom", "blitz-paint"].flatMap((crate) => {
  const table = /^\[features\]\n([^]*?)\n\n/m.exec(read("vendor", crate, "Cargo.toml"))![1]!;
  return all(table, /^([\w-]+) = /gm).filter((name) => name !== "default");
});
counts.features = compare(
  "Feature", features, (name) => switches.includes(name), Object.keys(api.features),
);

// Settings of the style engine.
const engine = [...sources("vendor/stylo", /\.(rs|toml)$/)].join("\n");
const settings = [...new Set(all(engine, /"((?:layout)\.[a-z0-9._-]+)"/g))];
const on = new Set(all(host + blitz, /set_pref!\(\s*"([^"]+)",\s*true/g));
for (const name of settings)
  if (!on.has(name) && !api.settings.some(([pattern]: [RegExp]) => pattern.test(name)))
    problem("Setting is off", name);
counts.settings = settings.length;

// Input, the window's side and the document's methods.
const traits = (name: string) => {
  const { packages } = JSON.parse(
    Bun.spawnSync(["cargo", "metadata", "--format-version=1", "--locked", "--offline"], { cwd: here })
      .stdout.toString(),
  ) as { packages: { name: string; manifest_path: string }[] };
  const crate = packages.find((one) => one.name === "blitz-traits")!;
  return readFileSync(join(crate.manifest_path, "../src", name), "utf8");
};
const inputs = /pub enum UiEventData \{([^]*?)\n\}/.exec(traits("events.rs"))![1]!;
counts.inputs = compare(
  "Input", all(inputs, /^ {4}([A-Z]\w+)/gm), (name) => host.includes(`UiEventData::${name}`),
  Object.keys(api.inputs),
);
const provider = /pub trait ShellProvider[^{]*\{([^]*?)\n\}/.exec(traits("shell.rs"))![1]!;
counts.window = compare(
  "Request to the window", all(provider, /^ {4}fn (\w+)/gm), (name) => new RegExp(`fn ${name}\\b`).test(host),
  Object.keys(api.shell),
);
const files =
  "accessibility cssom resolved_style document form scrolling selection mutator events/driver resolve query_selector";
const methods = files
  .split(" ")
  .flatMap((file) => all(read("vendor/blitz-dom/src", file + ".rs"), /^ {4}pub fn (\w+)/gm));
const called = new Set(all(host, /(?:\.|::)([a-z]\w+)\b/g));
const reasons = api.methods.flatMap(([, names]: string[]) => names!.split(" "));
// A name can be that of another type's method too, so only the missing ones count.
counts.methods = compare("Method", methods, (name) => called.has(name) && !reasons.includes(name), reasons);

// Events that Blitz sends must reach the page by the same name.
const events = all(traits("events.rs"), /Self::\w+(?:\([^)]*\)|\s*\{[^}]*\})? => "([a-z]+)"/g);
const scripts = sources(".", /^[\w-]+\.ts$/).join("\n");
counts.events = events.length;
if (!/event\.name\(\)|\.name\(\)/.test(host)) for (const name of events) if (!scripts.includes(`"${name}"`)) problem("Event does not reach the page", name);

// CSS. The words are those in the engine's own sources, which know more than they take.
const words = new Set("smooth-scroll anywhere allow-discrete math plaintext isolate-override stable proximity allow-keywords".split(" "));
const addWords = (source: string, pattern: RegExp) => {
  for (const word of all(source, pattern)) words.add(word);
};
addWords(
  read("vendor/stylo/properties/longhands.toml").split("\n").filter((line) => /values|initial|consts/.test(line)).join("\n"),
  /([a-z][a-z0-9-]{1,30})/g,
);
for (const source of sources("vendor/stylo/values")) {
  addWords(source, /"([a-z][a-z-]{1,30})"/g);
  for (const word of all(source, /^\s{4,8}([A-Z][A-Za-z]+)(?:,|\()/gm))
    words.add(word.replace(/(?<!^)[A-Z]/g, (letter) => "-" + letter).toLowerCase());
}
const chrome = Bun.spawnSync(["node", join(here, "blitz-browser.mjs")], {
  stdin: Buffer.from(JSON.stringify({ words: [...words], conditions, rules })),
  stderr: "inherit",
});
const known = JSON.parse(chrome.stdout.toString()) as {
  properties: Record<string, string[]>;
  conditions: string[];
  rules: string[];
};
const document = new DomDocument("<style></style>", { pixelWidth: 10, pixelHeight: 10, scale: 1 });
const warned = (css: string) => cssGaps(css, "a.css").length > 0;
const takes = (name: string, value: string) => {
  const [property, translated] = standardDeclaration(name, value);
  return document.supportsCss(`(${property}: ${translated})`);
};
const silent = (name: string) => harmless.some(([pattern]) => pattern.test(name));
let values = 0;
for (const [name, keywords] of Object.entries(known.properties)) {
  if (silent(name)) continue;
  if (!takes(name, "initial")) {
    // One warning for any of its values is enough. Some of them do nothing in Chrome either.
    if (![...keywords, "1px", "x", "url(a)", "--a"].some((word) => warned(`a{${name}:${word}}`)))
      problem("Property has no warning", name);
    continue;
  }
  values += keywords.length;
  const missing = keywords.filter((word) => !takes(name, word) && !warned(`a{${name}:${word}}`));
  if (missing.length) problem("Value has no warning", `${name}: ${missing.join(", ")}`);
}
/** Whether the engine takes the rules that the translation of a sheet leaves. */
const ordinary = new Set(transformNativeCss("").css.match(/[^{}]+\{[^{}]*\}/g));
function translates(css: string): boolean {
  const left = (transformNativeCss(css).css.match(/[^{}]+\{[^{}]*\}/g) ?? []).filter((rule) => !ordinary.has(rule));
  return left.every((rule) => {
    const [selector, body] = rule.slice(0, -1).split("{") as [string, string];
    const declarations = body.split(/;(?![^(]*\))/).filter((one) => one.trim());
    return (
      document.supportsCss(`selector(${selector.replace(/^[^]*\*\//, "").trim()})`) &&
      declarations.every((one) => document.supportsCss(`(${one.trim()})`))
    );
  });
}
for (const condition of known.conditions) {
  const selector = /^selector\((.*)\)$/.exec(condition)?.[1];
  const [, name] = /^\(([\w-]+): (.*)\)$/.exec(condition) ?? [];
  const css = selector ? `${selector}{color:red}` : `a{${condition.slice(1, -1)}}`;
  if (!translates(css) && !warned(css) && !(name && silent(name)))
    problem("Condition has no warning", condition);
}
const sheet = document.querySelector("style")!.sheet!;
for (const rule of known.rules) {
  while (sheet.cssRules.length) sheet.deleteRule(0);
  try {
    sheet.insertRule(rule, 0);
  } catch {}
  if (!sheet.cssRules.length && !warned(rule) && !silent(/^@([\w-]+)/.exec(rule)?.[1] ?? ""))
    problem("At-rule has no warning", rule);
}
Object.assign(counts, {
  properties: Object.keys(known.properties).length, values, conditions: known.conditions.length,
  "at-rules": known.rules.length,
});

for (const one of problems) console.error(one);
const list = Object.entries(counts).map(([name, count]) => `${count} ${name}`);
console.log(`${problems.length} problems in ${list.join(", ")}`);
process.exit(problems.length ? 1 : 0);
