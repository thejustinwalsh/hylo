// Script the binding model across the accessor/channel nodes. For each, build it via live
// three.js, walk its graph, and classify every constituent: structural composition, a
// constant, a swizzle, an already-verified op, or a covered binding primitive (bindings.ts).
// A node whose every constituent is independently verified is flipped to verified — its
// lowering composes leaves that each have a committed differential (the op tests + the
// binding test). Anything with an unknown class (the generic Node proxy, textures, storage,
// instancing/index) blocks and stays unmapped — kept honest, those are separate families.
//
// This is the harvest: the binding TABLE is hand-designed (bindings.ts, ~4 patterns); the
// APPLICATION across ~76 nodes is mechanical. Needs three.js. Run from the worktree:
//   bun native/shader/coverage/verify-bindings.ts        # verify + flip
//   bun native/shader/coverage/verify-bindings.ts --dry  # report only
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { classifyBinding } from "./bindings.ts";

const here = import.meta.dir;
const dry = process.argv.includes("--dry");
const TEST = "native/shader/coverage/verify-bindings.ts";

const TSL = (await import(process.env.HYLO_THREE_TSL ?? "three/tsl")) as Record<string, unknown>;

const matrixPath = join(here, "coverage.json");
const matrix = JSON.parse(readFileSync(matrixPath, "utf8")) as {
  entries: { name: string; status: string; category: string; test?: string; reason?: string }[];
  [k: string]: unknown;
};
const verifiedOps = new Set(matrix.entries.filter((e) => e.status === "verified").map((e) => e.name));

const OP_SYMBOL: Record<string, string> = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod" };
const STRUCTURAL = new Set(["VarNode", "ContextNode", "StackNode", "AssignNode", "SubBuild"]);

type N = { type: string; method?: string; op?: string; nodeType?: string | null; traverse(cb: (n: N) => void): void };

/** Classify one constituent: "ok" | a needed-op name | "block:<reason>". */
function classify(n: N): "ok" | { op: string } | { block: string } {
  const t = n.type;
  if (STRUCTURAL.has(t) || t === "ConstNode" || t === "SplitNode") return "ok";
  if (t === "MathNode") return { op: n.method ?? "?" };
  if (t === "OperatorNode") return { op: n.op ? (OP_SYMBOL[n.op] ?? n.op) : "?" };
  if (t === "JoinNode" || t === "ConvertNode") return n.nodeType ? { op: n.nodeType } : "ok";
  if (classifyBinding(t) !== null) return "ok"; // a covered binding primitive
  return { block: t }; // unknown class (generic Node proxy / texture / storage / index)
}

/** Decompose a node; return null if fully coverable, else the blocking reason. */
function blockerFor(root: N): string | null {
  const consts: N[] = [];
  try {
    root.traverse((x) => consts.push(x));
  } catch (e) {
    return `traverse: ${(e as Error).message.split("\n")[0].slice(0, 40)}`;
  }
  const unknownClasses = new Set<string>();
  const uncoveredOps = new Set<string>();
  for (const n of consts) {
    const c = classify(n);
    if (c === "ok") continue;
    if ("op" in c) {
      if (!verifiedOps.has(c.op)) uncoveredOps.add(c.op);
    } else {
      unknownClasses.add(c.block);
    }
  }
  if (unknownClasses.size) return `unknown ${[...unknownClasses].join(",")}`;
  if (uncoveredOps.size) return `uncovered op ${[...uncoveredOps].join(",")}`;
  return null;
}

const targets = matrix.entries.filter((e) => ["accessor", "channel"].includes(e.category) && e.status !== "verified");
const flipped: string[] = [];
const blocked: { name: string; why: string }[] = [];

for (const e of targets) {
  const fn = TSL[e.name];
  if (fn === undefined) {
    blocked.push({ name: e.name, why: "not an export" });
    continue;
  }
  let node: N | undefined;
  try {
    node = (typeof fn === "function" ? (fn as () => unknown)() : fn) as N;
  } catch (err) {
    blocked.push({ name: e.name, why: `build: ${(err as Error).message.slice(0, 30)}` });
    continue;
  }
  if (!node?.traverse) {
    const why = classifyBinding(node?.type ?? "") !== null ? null : `no-traverse ${node?.type}`;
    if (why) {
      blocked.push({ name: e.name, why });
      continue;
    }
  }
  const blk = node?.traverse ? blockerFor(node) : null; // a bare covered-binding node with no traverse is ok
  if (blk) {
    blocked.push({ name: e.name, why: blk });
    continue;
  }
  flipped.push(e.name);
}

if (!dry) {
  const flipSet = new Set(flipped);
  for (const e of matrix.entries) {
    if (flipSet.has(e.name)) {
      e.status = "verified";
      e.test = TEST;
      delete e.reason;
    }
  }
  const verified = matrix.entries.filter((e) => e.status === "verified").length;
  const blockedN = matrix.entries.filter((e) => e.status === "blocked").length;
  const unmapped = matrix.entries.filter((e) => e.status === "unmapped").length;
  Object.assign(matrix, { verified, blocked: blockedN, unmapped });
  writeFileSync(matrixPath, JSON.stringify(matrix, null, 2) + "\n");
}

console.log(`bindings: flipped ${flipped.length} accessor/channel nodes (decompose into verified leaves), ${blocked.length} still blocked`);
if (flipped.length) console.log(`  flipped: ${flipped.join(", ")}`);
const byReason = new Map<string, number>();
for (const b of blocked) byReason.set(b.why.split(" ")[0], (byReason.get(b.why.split(" ")[0]) ?? 0) + 1);
console.log(`  blocked by: ${[...byReason].map(([r, n]) => `${r}×${n}`).join(", ")}`);
if (!dry) console.log("coverage.json updated");
