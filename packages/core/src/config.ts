// The configuration surface (spec 12.4), modeled on TypeScriptToLua's tsconfig
// extension (see docs/architecture.md). Transform scope is
// decoupled from tsconfig: include/exclude globs, per-dependency opt-in so a
// dependency is transformed only when named, and default exclusions for TSL and
// three.js node-graph paths. The default posture is to transform application code
// and leave dependencies untouched until opted in.
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";

/** Precision of a declared SIMD math type. f64 is the parity-safe default
 *  (.2d, 2-wide); f32 (.4s, 4-wide) is opt-in and requires the f32 golden. */
export type SimdPrecision = "f32" | "f64";

/** A SIMD math type declaration: which named type is a packed vector or matrix.
 *  Declared in the tsconfig `"hylo".simdTypes` block so a library you cannot
 *  edit (three.js) gets `Vector3`/`Matrix4`/… marked SIMD without source edits. */
export type SimdTypeDecl =
  | { readonly kind: "vector"; readonly lanes: number; readonly precision: SimdPrecision }
  | {
      readonly kind: "matrix";
      readonly rows: number;
      readonly cols: number;
      readonly precision: SimdPrecision;
    };

/** The standard math types the compiler knows are SIMD vectors/matrices —
 *  three.js's `Vector2/3/4`, `Quaternion`, `Matrix3/4` at f64, plus the WGSL
 *  shader vector types `vec2f/vec3f/vec4f`, which are f32 by definition (the GPU
 *  lane the TSL shader graph compiles to — `vec4f` packs to a 4-wide `.4s` NEON
 *  register). The native-build path applies these by default so a library you
 *  cannot edit gets packed without a config block; a `hylo.simdTypes` entry of
 *  the same name overrides one. f64 is the parity-safe default precision; the
 *  f32 `vecNf` names opt a workload into f32 lanes only where it declares them. */
export const DEFAULT_SIMD_TYPES: ReadonlyMap<string, SimdTypeDecl> = new Map<string, SimdTypeDecl>([
  ["Vector2", { kind: "vector", lanes: 2, precision: "f64" }],
  ["Vector3", { kind: "vector", lanes: 3, precision: "f64" }],
  ["Vector4", { kind: "vector", lanes: 4, precision: "f64" }],
  ["Quaternion", { kind: "vector", lanes: 4, precision: "f64" }],
  ["Matrix3", { kind: "matrix", rows: 3, cols: 3, precision: "f64" }],
  ["Matrix4", { kind: "matrix", rows: 4, cols: 4, precision: "f64" }],
  ["vec2f", { kind: "vector", lanes: 2, precision: "f32" }],
  ["vec3f", { kind: "vector", lanes: 3, precision: "f32" }],
  ["vec4f", { kind: "vector", lanes: 4, precision: "f32" }],
]);

export interface HyloConfig {
  /** Globs to transform. Empty means "all application code" (non-dependency). */
  readonly include: readonly string[];
  /** Globs never transformed. The TSL/three defaults are always present. */
  readonly exclude: readonly string[];
  /** node_modules packages opted in to transformation, by package name. */
  readonly dependencies: readonly string[];
  /** Same-file DSL/compiler entry point names whose call trees must not transform. */
  readonly noTransformEntryPoints: readonly string[];
  /** Same-file function entry point names whose bodies should receive optimization attempts. */
  readonly optimizeEntryPoints: readonly string[];
  /** Named types declared as packed SIMD vectors/matrices (type name -> shape). */
  readonly simdTypes: ReadonlyMap<string, SimdTypeDecl>;
  /** Static Hermes kit provides Hylo's guarded native array kernels. */
  readonly simd?: boolean;
  /** Static Hermes kit supports typed float views and guarded view entry. */
  readonly typedFloatArrays?: boolean;
  /**
   * Caps how many shape-specialized versions of a generic record HELPER may be
   * emitted before the fallback frontier is required.
   *
   * Loop guards have separate eligibility rules. See `docs/architecture.md`.
   */
  readonly sbbvVersionBudget: number;
}

export const DEFAULT_SBBV_VERSION_BUDGET = 3;

// Exclude the effectful Three.js node graph even when the dependency is opted in.
// The published WebGPU bundle also contains it outside of the source directories.
export const DEFAULT_EXCLUDE: readonly string[] = [
  "**/three/**/nodes/**",
  "**/three/**/tsl/**",
  "**/three/examples/jsm/nodes/**",
  "**/three/build/three.webgpu*.js",
  "**/*.tsl.*",
];

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Parse the raw `simdTypes` block (a record of type name -> shape) into a
 *  validated map, defaulting precision to f64 and dropping malformed entries. */
function parseSimdTypes(raw: unknown): Map<string, SimdTypeDecl> {
  const result = new Map<string, SimdTypeDecl>();
  // Idempotent: an already-resolved config (a Map) is passed back through
  // resolveConfig by the native-build path; copy it rather than lose it (a Map
  // is not a plain object, so the Object.entries path below would see nothing).
  if (raw instanceof Map) {
    for (const [name, decl] of raw as Map<string, SimdTypeDecl>) result.set(name, decl);
    return result;
  }
  if (typeof raw !== "object" || raw === null) return result;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const decl = value as Record<string, unknown>;
    const precision: SimdPrecision = decl.precision === "f32" ? "f32" : "f64";
    if (decl.kind === "vector" && typeof decl.lanes === "number" && decl.lanes > 0) {
      result.set(name, { kind: "vector", lanes: decl.lanes, precision });
    } else if (
      decl.kind === "matrix" &&
      typeof decl.rows === "number" &&
      decl.rows > 0 &&
      typeof decl.cols === "number" &&
      decl.cols > 0
    ) {
      result.set(name, { kind: "matrix", rows: decl.rows, cols: decl.cols, precision });
    }
  }
  return result;
}

function sbbvVersionBudgetOrDefault(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    return fallback;
  }
  return value;
}

/** Merge a raw `"hylo"` config block with the defaults, validating types. */
export function resolveConfig(raw: Partial<HyloConfig> = {}): HyloConfig {
  return {
    include: stringArray(raw.include),
    exclude: [...new Set([...DEFAULT_EXCLUDE, ...stringArray(raw.exclude)])],
    dependencies: stringArray(raw.dependencies),
    noTransformEntryPoints: stringArray(raw.noTransformEntryPoints),
    optimizeEntryPoints: stringArray(raw.optimizeEntryPoints),
    simdTypes: parseSimdTypes((raw as { simdTypes?: unknown }).simdTypes),
    ...(raw.simd === true && { simd: true }),
    ...(raw.typedFloatArrays === true && { typedFloatArrays: true }),
    sbbvVersionBudget: sbbvVersionBudgetOrDefault(
      (raw as { sbbvVersionBudget?: unknown }).sbbvVersionBudget,
      DEFAULT_SBBV_VERSION_BUDGET,
    ),
  };
}

/** Split `str` by top-level commas (commas not nested inside `{}` or `[]`). */
function splitTopLevel(str: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i]!;
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(str.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(str.slice(start));
  return parts;
}

/**
 * Build the regex body (no anchors) from a glob pattern. Handles:
 * - `**` / `*` / `?` wildcard segments
 * - `[abc]` / `[a-z]` / `[!abc]` character classes (POSIX-style negation)
 * - `{ts,js,mts}` brace expansion (recursive, nested braces supported)
 */
function globToRegExpBody(glob: string): string {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          // A globstar directory matches zero or more complete segments.
          source += "(?:.*/)?";
          i++;
        } else source += ".*";
      } else {
        source += "[^/]*";
      }
    } else if (c === "?") {
      source += "[^/]";
    } else if (c === "[") {
      // Character class: consume through the matching `]`.
      let cls = "[";
      i++;
      if (i < glob.length && glob[i] === "!") {
        cls += "^";
        i++;
      }
      // A `]` as the first char inside the class is a literal `]`.
      if (i < glob.length && glob[i] === "]") {
        cls += "\\]";
        i++;
      }
      while (i < glob.length && glob[i] !== "]") {
        const ch = glob[i]!;
        if (ch === "\\") {
          i++;
          if (i < glob.length) cls += `\\${glob[i]}`;
        } else {
          cls += ch;
        }
        i++;
      }
      source += cls + "]";
    } else if (c === "{") {
      // Brace expansion: find the matching `}` and split by top-level commas.
      let depth = 1;
      let j = i + 1;
      while (j < glob.length && depth > 0) {
        if (glob[j] === "{") depth++;
        else if (glob[j] === "}") depth--;
        j++;
      }
      if (depth === 0) {
        const inner = glob.slice(i + 1, j - 1);
        const parts = splitTopLevel(inner);
        source += `(${parts.map((p) => globToRegExpBody(p)).join("|")})`;
        i = j - 1;
      } else {
        source += "\\{";
      }
    } else if ("\\^$.|+()[]{}".includes(c)) {
      source += `\\${c}`;
    } else {
      source += c;
    }
  }
  return source;
}

/** Translate a path glob to an anchored RegExp. Supports `**`, `*`, `?`,
 *  character classes `[abc]`/`[!abc]`, and brace expansion `{ts,js}`. */
export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globToRegExpBody(glob)}$`);
}

/**
 * Should `fileName` be transformed under `config`? Exclude globs win first; a file
 * in node_modules is transformed only if its package is opted in; then, if any
 * include globs are set, the file must match one; otherwise all non-excluded files
 * are transformed.
 */
export function shouldTransform(fileName: string, config: HyloConfig): boolean {
  const path = fileName.replace(/\\/g, "/");

  for (const glob of config.exclude) {
    if (globToRegExp(glob).test(path)) return false;
  }

  // Bun and pnpm nest dependencies. Only the innermost package owns the file.
  const parts = path.split("/");
  const boundary = parts.lastIndexOf("node_modules");
  if (boundary !== -1) {
    const name = parts[boundary + 1];
    if (!name) return false;
    const scoped = name.startsWith("@");
    const file = boundary + (scoped ? 3 : 2);
    if (!parts[file]) return false;
    const owner = parts.slice(boundary + 1, file).join("/");
    if (!config.dependencies.includes(owner)) return false;
  }

  if (config.include.length > 0) {
    return config.include.some((glob) => globToRegExp(glob).test(path));
  }
  return true;
}

/** A file-level `// @hylo-ignore` directive near the top opts the file out. */
export function hasIgnoreDirective(code: string): boolean {
  const head = code.slice(0, 1000);
  return /(^|\n)\s*(\/\/|\/\*)\s*@hylo-ignore\b/.test(head);
}

// ---------------------------------------------------------------------------
// tsconfig "hylo" extends-chain reader (D4 / spec 12.4)
// ---------------------------------------------------------------------------

/** Strip line and block comments from JSON text. */
function stripJsonComments(text: string): string {
  let result = "";
  let i = 0;
  while (i < text.length) {
    if (text[i] === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (text[i] === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else if (text[i] === '"') {
      result += text[i++]!;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") result += text[i++]!;
        result += text[i++]!;
      }
      result += text[i++]!;
    } else {
      result += text[i++]!;
    }
  }
  return result;
}

function readHyloRaw(absPath: string, visited: Set<string>): Partial<HyloConfig> {
  if (visited.has(absPath)) return {};
  visited.add(absPath);

  let text: string;
  try {
    text = readFileSync(absPath, "utf8");
  } catch {
    return {};
  }

  let json: unknown;
  try {
    json = JSON.parse(stripJsonComments(text));
  } catch {
    return {};
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return {};
  const root = json as Record<string, unknown>;

  let base: Partial<HyloConfig> = {};
  const ext = root["extends"];
  if (typeof ext === "string") {
    let parentPath = resolve(dirname(absPath), ext);
    if (!parentPath.endsWith(".json")) parentPath += ".json";
    base = readHyloRaw(parentPath, visited);
  }

  const hylo = root["hylo"];
  if (!hylo || typeof hylo !== "object" || Array.isArray(hylo)) return base;
  const child = hylo as Record<string, unknown>;

  // Resolve the supported keys once, after inheritance. A child replaces
  // its parent's SIMD table just as it replaces a list of include patterns.
  const merged = { ...base };
  for (const key of [
    "include",
    "exclude",
    "dependencies",
    "noTransformEntryPoints",
    "optimizeEntryPoints",
  ] as const) {
    if (Array.isArray(child[key])) merged[key] = stringArray(child[key]);
  }
  if (typeof child.sbbvVersionBudget === "number")
    merged.sbbvVersionBudget = child.sbbvVersionBudget;
  if (child.simdTypes && typeof child.simdTypes === "object" && !Array.isArray(child.simdTypes)) {
    merged.simdTypes = parseSimdTypes(child.simdTypes);
  }
  return merged;
}

/**
 * Read the "hylo" key from a tsconfig.json file, following the extends chain
 * (TypeScriptToLua pattern, spec 12.4). Accepts line and block comments.
 * Use standard JSON without trailing commas. Returns a
 * resolved HyloConfig merged with defaults.
 */
export function readHyloConfig(tsconfigPath: string): HyloConfig {
  return resolveConfig(readHyloRaw(resolve(tsconfigPath), new Set()));
}

/** TypeScript treats arbitrary extensions like style.d.css.ts as declarations. */
export function isDeclarationInput(fileName: string): boolean {
  const base = fileName.slice(Math.max(fileName.lastIndexOf("/"), fileName.lastIndexOf("\\")) + 1);
  return (
    base.endsWith(".d.mts") ||
    base.endsWith(".d.cts") ||
    (base.endsWith(".ts") && base.includes(".d."))
  );
}
