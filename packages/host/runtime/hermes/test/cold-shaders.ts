// Gives every shader of three.js a branch with a number of this run, which no pixel meets. No
// cache of the driver then knows it. The emulator needs this for a first start: it compiles
// in the Mac's driver, whose cache outlives the app. Call it before the page opens.
import { globals } from "../../../webgpu/binding.ts";

type Create = (this: object, descriptor: { code: string }) => object;

const parameter = (parameters: string, builtin: string, type: string) => {
  const own = new RegExp(`@builtin\\(\\s*${builtin}\\s*\\)\\s*(\\w+)`).exec(parameters)?.[1];
  if (own) return { name: own, parameters };
  const more = `@builtin(${builtin}) hylo_${builtin} : ${type}`;
  return {
    name: "hylo_" + builtin,
    parameters: parameters.trim() ? `${parameters.trim().replace(/,$/, "")}, ${more}` : more,
  };
};
const head = (stage: string) =>
  new RegExp(`(@${stage}\\s+fn\\s+\\w+\\()([^{]*)(\\)\\s*->\\s*)(\\w+)(\\s*\\{)`);

export function coldShader(code: string, run: number): string {
  return code
    .replace(head("vertex"), (_, start, inside, arrow, type, open) => {
      const { name, parameters } = parameter(inside, "instance_index", "u32");
      return `${start}${parameters}${arrow}${type}${open}\nif (${name} == ${run}u) { var none : ${type}; return none; }`;
    })
    .replace(head("fragment"), (_, start, inside, arrow, type, open) => {
      const { name, parameters } = parameter(inside, "position", "vec4<f32>");
      return `${start}${parameters}${arrow}${type}${open}\nif (${name}.x == -${run}.0) { discard; }`;
    });
}

export function makeShadersCold(): void {
  const run = 1e6 + Math.floor(Date.now() % 6e6);
  const device = (globals as any).GPUDevice.prototype as { createShaderModule: Create };
  const create = device.createShaderModule;
  let changed = 0;
  device.createShaderModule = function (descriptor) {
    if (!descriptor.code.includes("Three.js")) return create.call(this, descriptor);
    const code = coldShader(descriptor.code, run);
    if (code !== descriptor.code && !changed++) console.log("cold shaders, run", run);
    return create.call(this, { ...descriptor, code });
  };
}
