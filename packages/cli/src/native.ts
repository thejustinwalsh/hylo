import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_SIMD_TYPES, transform } from "@hylo/core";
import { createStradaOracle } from "@hylo/oracle-strada";

const root = resolve(import.meta.dirname, "../../..");
const execution = { timeout: 45_000, killSignal: "SIGKILL", encoding: "utf8" } as const;

export function integer(text: string): number {
  const value = Number(text);
  if (!/^-?(?:0|[1-9]\d*)$/.test(text) || !Number.isSafeInteger(value) || Object.is(value, -0)) {
    throw new Error(`Expected a signed safe integer, received ${JSON.stringify(text)}.`);
  }
  return value;
}

export function parseOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      entry: { type: "string" },
      "entry-name": { type: "string", default: "main" },
      "native-expected": { type: "string" },
      "native-out-dir": { type: "string", default: ".reports/native" },
    },
  });
  if (!values.entry?.endsWith(".ts")) throw new Error("Supply --entry path/to/program.ts.");
  const name = values["entry-name"];
  if (!name) throw new Error("Supply a nonempty --entry-name.");
  const expected = values["native-expected"];
  return {
    source: resolve(values.entry),
    name,
    out: resolve(values["native-out-dir"]),
    expected: expected === undefined ? undefined : integer(expected),
  };
}

type Options = ReturnType<typeof parseOptions>;

export function nodeReference({ source, name }: Options): number {
  const child = spawnSync("node", [join(import.meta.dirname, "reference.ts"), source, name], {
    ...execution,
    stdio: ["ignore", "inherit", "inherit", "pipe"],
  });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error("Node reference failed.");
  return integer(child.output[3] ?? "");
}

export function lowerEntry({ source, name, expected }: Options) {
  const fixture = `native-${basename(source, ".ts")}-${name}`.replace(/[^A-Za-z0-9_.-]+/g, "-");
  const result = transform(
    { code: readFileSync(source, "utf8"), fileName: source },
    {
      createOracle: createStradaOracle,
      config: { simdTypes: DEFAULT_SIMD_TYPES },
      p2Executable: { name: fixture, entryName: name, expected: expected ?? 0 },
    },
  );
  if (!result.p2Executable) throw new Error("The frontend produced no executable IR.");
  return result.p2Executable;
}

export function compile(mode: "build" | "run", options: Options) {
  const program = lowerEntry(options);
  const expected = options.expected ?? (mode === "run" ? nodeReference(options) : undefined);
  mkdirSync(options.out, { recursive: true });
  const json = join(options.out, `${program.name}.json`);
  writeFileSync(json, JSON.stringify({ ...program, expected: expected ?? 0 }, null, 2) + "\n");
  const binary = execFileSync(
    "cargo",
    [
      "run",
      "--locked",
      "--quiet",
      "--manifest-path",
      join(root, "native/Cargo.toml"),
      "--bin",
      "hylo-p2",
      "--",
      "p1-inkwell-build",
      json,
      options.out,
      "--native-diagnostics",
      "off",
    ],
    { cwd: root, encoding: "utf8", stdio: "pipe", timeout: 300_000, killSignal: "SIGKILL" },
  ).trim();
  console.log(`[native-${mode}] program=${json}`);
  console.log(`[native-${mode}] native-binary=${binary}`);
  if (mode === "run") {
    const result = integer(execFileSync(binary, [], execution).trim());
    if (result !== expected)
      throw new Error(`Native result ${result} did not match expected ${expected}.`);
    console.log(
      `[native-run] result=${result} expected=${expected} reference=${options.expected === undefined ? "node" : "explicit"}`,
    );
  }
}
