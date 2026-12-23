// Generate the checked buffer-descriptor boundary from the pinned Webref IDL.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parse } from "webidl2";

const source = new URL("./node_modules/@webref/idl/webgpu.idl", import.meta.url);
const text = readFileSync(source, "utf8");
const definitions = new Map(parse(text).map((definition) => [definition.name, definition]));

function definition(name, kind) {
  const value = definitions.get(name);
  assert.equal(value?.type, kind, name + " changed in WebIDL");
  return value;
}
function fields(name) {
  const dictionary = definition(name, "dictionary");
  return [...(dictionary.inheritance ? fields(dictionary.inheritance) : []), ...dictionary.members];
}

const members = fields("GPUBufferDescriptor").map((member) => ({
  name: member.name,
  type: member.idlType.idlType,
  required: member.required,
  default: member.default?.value ?? null,
}));
assert.deepEqual(members, [
  { name: "label", type: "USVString", required: false, default: "" },
  { name: "size", type: "GPUSize64", required: true, default: null },
  { name: "usage", type: "GPUBufferUsageFlags", required: true, default: null },
  { name: "mappedAtCreation", type: "boolean", required: false, default: false },
]);
for (const [name, representation] of [
  ["GPUSize64", "unsigned long long"],
  ["GPUBufferUsageFlags", "unsigned long"],
]) {
  const type = definition(name, "typedef").idlType;
  assert.equal(type.idlType, representation);
  assert.ok(type.extAttrs.some((attribute) => attribute.name === "EnforceRange"));
}

function constants(name) {
  return definition(name, "namespace").members.map((member) => {
    assert.equal(member.type, "const");
    assert.equal(member.idlType.idlType, "GPUFlagsConstant");
    const value = Number(member.value.value);
    assert.ok(Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff);
    return [member.name, value];
  });
}
const usage = constants("GPUBufferUsage");
const mapMode = constants("GPUMapMode");
const mask = usage.reduce((bits, [, value]) => (bits | value) >>> 0, 0);
const version = JSON.parse(
  readFileSync(new URL("./node_modules/@webref/idl/package.json", import.meta.url)),
).version;
assert.equal(version, "3.88.1");
const hash = createHash("sha256").update(text).digest("hex");
const hex = (value) => "0x" + value.toString(16).padStart(4, "0");
const header = `Generated from @webref/idl ${version} webgpu.idl (SHA-256 ${hash}) by native/gpu/webidl/generate.mjs. Do not edit.`;
const object = (name, entries) =>
  `export const ${name} = Object.freeze({\n${entries.map(([key, value]) => `  ${key}: ${hex(value)},`).join("\n")}\n});`;
const tsTypes = new Map([
  ["USVString", "string"],
  ["GPUSize64", "number"],
  ["GPUBufferUsageFlags", "number"],
  ["boolean", "boolean"],
]);
const generatedType = members
  .map((member) => {
    const type = tsTypes.get(member.type);
    assert.ok(type);
    return `  ${member.name}${member.required ? "" : "?"}: ${type};`;
  })
  .join("\n");
const ts = `// ${header}

${object("GPUBufferUsage", usage)}
${object("GPUMapMode", mapMode)}
export const WEBGPU_BUFFER_USAGE_MASK = ${hex(mask)};

export interface WebGPUBufferDescriptor {
${generatedType}
}

export interface EncodedBufferDescriptor {
  label: string;
  size: bigint;
  usage: number;
  mappedAtCreation: boolean;
}

/** Strict safe subset of WebIDL conversion for the first native buffer ABI. */
export function encodeBufferDescriptor(descriptor: WebGPUBufferDescriptor): EncodedBufferDescriptor {
  if (descriptor === null || typeof descriptor !== "object") throw new TypeError("GPUBufferDescriptor must be an object");
  const label = descriptor.label;
  const size = descriptor.size;
  const usage = descriptor.usage;
  const mappedAtCreation = descriptor.mappedAtCreation;
  if (label !== undefined && typeof label !== "string") throw new TypeError("GPUBufferDescriptor.label must be a string");
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("GPUBufferDescriptor.size must be a nonnegative safe integer");
  if (!Number.isInteger(usage) || usage < 0 || usage > 0xffffffff || (usage & ~WEBGPU_BUFFER_USAGE_MASK) !== 0) {
    throw new RangeError("GPUBufferDescriptor.usage has invalid flags");
  }
  if (mappedAtCreation !== undefined && typeof mappedAtCreation !== "boolean") throw new TypeError("GPUBufferDescriptor.mappedAtCreation must be a boolean");
  return {
    label: (label ?? ${JSON.stringify(members[0].default)}).toWellFormed(),
    size: BigInt(size),
    usage,
    mappedAtCreation: mappedAtCreation ?? ${members.at(-1).default},
  };
}
`;
const rust = `// ${header}
pub const WEBGPU_BUFFER_USAGE_MASK: u32 = ${hex(mask)};
`;
for (const [file, output] of [
  ["../generated/webgpu-buffer.ts", ts],
  ["../generated/webgpu-buffer.rs", rust],
]) {
  const url = new URL(file, import.meta.url);
  if (process.argv.includes("--check"))
    assert.equal(readFileSync(url, "utf8"), output, file + " is stale");
  else writeFileSync(url, output);
}
