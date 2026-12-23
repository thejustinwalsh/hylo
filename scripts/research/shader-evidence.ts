// Run through scripts/native-toolchain.sh after bun run build:shader.
// The optional spirv-val and spirv-cross tools must be on PATH for this experiment.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { materialize } from "../../native/shader/emit/materialize.ts";
import { captureIr } from "../../native/shader/emit/capture-ir.ts";
import { composeFragment } from "../../native/shader/emit/compose.ts";
import { serializeSpirvText } from "../../native/shader/m2/serialize.ts";
import { emitMaterial, gateMaterials, loadVerifiedOps } from "../../native/shader/bake.ts";
import { buildShaderManifest } from "../../native/shader/runtime/build-shaders.ts";
import { ShaderResolver } from "../../native/shader/runtime/resolver.ts";
import {
  ShaderInterceptor,
  installShaderInterception,
} from "../../native/shader/runtime/intercept.ts";
import * as T from "three/tsl";
import { REVISION, Texture } from "three";
const out = ".reports/shader-research";
mkdirSync(out, { recursive: true });
const sources = {
  shared: `const wave = T.sin(T.uv().x.mul(6.0));
return T.vec4(wave, wave, wave, 1.0);`,
  separate: `return T.vec4(
  T.sin(T.uv().x.mul(6.0)),
  T.sin(T.uv().x.mul(6.0)),
  T.sin(T.uv().x.mul(6.0)),
  1.0
);`,
  uniform: `const exposure = T.uniform(0.2);
const root = T.mix(T.vec3(0,0,0), T.vec3(1,1,1), exposure);
exposure.value = 0.9;`,
  uv: `const x = T.uv().x;\nconst y = T.uv().y;\nreturn T.vec4(x, y, x.mul(y), 1.0);`,
  select: `const uv = T.uv();\nreturn T.select(uv.x.greaterThan(0.5), T.vec3(1,0,0), T.vec3(0,0,1));`,
  texture: `const color = T.texture(new Texture(), T.uv());
return T.vec4(color.r, color.g, color.b, 1.0);`,
  gradient: `return T.mix(T.vec3(0.1, 0.2, 0.9),
             T.vec3(1.0, 0.45, 0.1), T.uv().x);`,
};
const shared = (() => {
  const wave = T.sin(T.uv().x.mul(6.0));
  return T.vec4(wave, wave, wave, 1.0);
})();
const separate = T.vec4(
  T.sin(T.uv().x.mul(6.0)),
  T.sin(T.uv().x.mul(6.0)),
  T.sin(T.uv().x.mul(6.0)),
  1.0,
);
const exposure = T.uniform(0.2);
const uniformRoot = T.mix(T.vec3(0, 0, 0), T.vec3(1, 1, 1), exposure);
const keyBefore = uniformRoot.getCacheKey(true);
exposure.value = 0.9;
const keyAfter = uniformRoot.getCacheKey(true);
assert.equal(keyBefore, keyAfter);
const color = T.texture(new Texture(), T.uv());
const texture = T.vec4(color.r, color.g, color.b, 1.0);
const gradient = T.mix(T.vec3(0.1, 0.2, 0.9), T.vec3(1.0, 0.45, 0.1), T.uv().x);
const x = T.uv().x;
const y = T.uv().y;
const uv = T.vec4(x, y, x.mul(y), 1.0);
const select = T.select(T.uv().x.greaterThan(0.5), T.vec3(1, 0, 0), T.vec3(0, 0, 1));
const graphs = { shared, separate, uv, select, uniform: uniformRoot, texture, gradient };
const evidence: Record<string, unknown> = {};
for (const [name, root] of Object.entries(graphs)) {
  const candidate = { name, stage: "fragment" as const, root };
  const gate = gateMaterials([candidate], loadVerifiedOps());
  if (gate.fallback.length) {
    evidence[name] = { source: sources[name as keyof typeof sources], fallback: gate.fallback };
    continue;
  }
  const ir = captureIr(root as never);
  const { module } = composeFragment(ir);
  const spv = serializeSpirvText(module);
  const path = join(out, name + ".spv");
  writeFileSync(path, spv);
  execFileSync("spirv-val", [path], { encoding: "utf8" });
  const glsl = execFileSync("spirv-cross", [path, "--version", "450", "--no-es"], {
    encoding: "utf8",
  });
  writeFileSync(join(out, name + ".mlir"), module);
  evidence[name] = {
    source: sources[name as keyof typeof sources],
    nodes: ir.nodes.size,
    bytes: spv.length,
    glsl,
    module,
    ops: Object.fromEntries(
      ["FMul", "GL.Sin", "ImageSampleImplicitLod", "Load", "GlobalVariable"].map((op) => [
        op,
        module.split("spirv." + op + " ").length - 1,
      ]),
    ),
  };
}
let expansions = 0;
const wave = T.Fn(() => {
  expansions++;
  return T.sin(T.uv().x);
}).once();
const lazyRoot = T.vec4(wave(), wave(), wave(), 1);
const materialized = captureIr(materialize(lazyRoot as never, T));
const lazyModule = composeFragment(materialized).module;
assert.equal(expansions, 1);
const lazySinOps = lazyModule.split("spirv.GL.Sin ").length - 1;
assert.equal(lazySinOps, 1);
// The public bake gate currently refuses these node classes. The isolated
// emitter experiments still exercise the binding and input reuse mechanism.
const isolatedGraphs = {
  facing: T.vec4(T.frontFacing, T.frontFacing, T.float(0), T.float(1)),
  screen: T.vec4(T.screenCoordinate.x, T.screenCoordinate.x, T.screenCoordinate.y, T.float(1)),
};
const isolated: Record<string, unknown> = {};
for (const [name, root] of Object.entries(isolatedGraphs)) {
  const { module } = composeFragment(captureIr(root as never));
  const spv = serializeSpirvText(module);
  const path = join(out, name + ".spv");
  writeFileSync(path, spv);
  execFileSync("spirv-val", [path], { encoding: "utf8" });
  const glsl = execFileSync("spirv-cross", [path, "--version", "450", "--no-es"], {
    encoding: "utf8",
  });
  const declarations = (module.match(/spirv.GlobalVariable .*built_in/g) ?? []).length;
  assert.equal(declarations, 1);
  isolated[name] = { module, glsl, bytes: spv.length, declarations };
}
const compiled = emitMaterial({ name: "gradient", stage: "fragment", root: gradient }, T);
const build = buildShaderManifest(
  [compiled, { ...compiled, name: "same-payload", graphKey: "second-key" }],
  join(out, "artifacts"),
);
const first = build.manifest.entries[0]!;
const second = build.manifest.entries[1]!;
const uniqueFiles = new Set(
  [first, second].flatMap((entry) => Object.values(entry.targets).map((target) => target!.file)),
);
assert.equal(uniqueFiles.size, Object.keys(first.targets).length);
const resolver = ShaderResolver.fromManifestFile(build.manifestPath, "vulkan");
let sourceCompiles = 0;
let precompiledLoads = 0;
const backend = {
  store: new WeakMap<object, { module?: unknown }>(),
  get(program: object) {
    let value = this.store.get(program);
    if (!value) this.store.set(program, (value = {}));
    return value;
  },
  createProgram(program: { code: string; stage: "fragment"; name: string }) {
    sourceCompiles++;
    this.get(program).module = "source";
  },
};
const interceptor = new ShaderInterceptor(resolver, {
  createPrecompiledModule(bytes: Uint8Array) {
    precompiledLoads++;
    return bytes;
  },
});
installShaderInterception(backend, interceptor, {
  graphKeyOf: (program) => (program.name === "known" ? compiled.graphKey : undefined),
});
for (let i = 0; i < 100; i++)
  backend.createProgram({ code: "generated fragment source", stage: "fragment", name: "known" });
assert.equal(sourceCompiles, 0);
assert.equal(precompiledLoads, 100);
backend.createProgram({ code: "unknown fragment", stage: "fragment", name: "unknown" });
assert.equal(sourceCompiles, 1);
const data = {
  three: REVISION,
  isolated,
  materialization: { calls: 3, expansions, sinOps: lazySinOps, module: lazyModule },
  artifactReuse: {
    records: 2,
    files: uniqueFiles.size,
    targets: Object.keys(first.targets).length,
    examples: [first.targets.vulkan, second.targets.vulkan],
  },
  validation: "spirv-val",
  translation: "spirv-cross --version 450 --no-es",
  shaderCases: evidence,
  uniformKeys: { before: keyBefore, after: keyAfter },
  intercept: {
    knownRequests: 100,
    sourceCompilesOnHits: 0,
    precompiledLoads,
    sourceCompilesOnMiss: sourceCompiles,
    targets: Object.keys(build.manifest.entries[0]!.targets),
  },
};
writeFileSync(join(out, "reference.json"), JSON.stringify(data, null, 2) + "\n");
console.log(
  JSON.stringify({
    intercept: data.intercept,
    examples: Object.entries(evidence).map(([id, e]) => [id, (e as any).bytes, (e as any).ops]),
  }),
);
