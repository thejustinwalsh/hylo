import { expect, it } from "vitest";
import { precacheScenes } from "../src/scene-precache.ts";

const code = `import { Object3D } from './three.core.js';
class Renderer {
  compileAsync() {} getRenderObjectFunction() { return this.nodeFrame ?? this._isDeviceLost; }
}`;

it("changes only a three.js WebGPU module that it knows", () => {
  const id = "/game/node_modules/three/build/three.webgpu.js";
  expect(precacheScenes(code, id)).toContain("Renderer.prototype.render = ");
  expect(precacheScenes(code, id + "?v=1")).toBeDefined();
  expect(precacheScenes(code, "/game/node_modules/three/build/three.core.js")).toBeUndefined();
  expect(precacheScenes(code, "/game/src/main.js")).toBeUndefined();
  expect(precacheScenes(code.replace("compileAsync", "compile"), id)).toBeUndefined();
});
