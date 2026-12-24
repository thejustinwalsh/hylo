import { expect, it } from "vitest";
import { precacheScenes } from "../src/scene-precache.ts";

const code = `import { Object3D } from './three.core.js';
class Renderer {
  target = null; mrt = null; log = []; _nodes = { nodeFrame: {} };
  getActiveCubeFace() { return 0; } getActiveMipmapLevel() { return 0; }
  getRenderTarget() { return this.target; } setRenderTarget(target) { this.target = target; }
  getMRT() { return this.mrt; } setMRT(mrt) { this.mrt = mrt; }
  getRenderObjectFunction() { return this._isDeviceLost ? this.nodeFrame : null; }
  render() { this.log.push(["draw", this.target]); }
  _beginPreCompile(state) { this.target = state.target; this._precompilationState = state; }
  _finishPreCompile() { this.target = this._precompilationState.target; }
  async compileAsync(object) {
    this.log.push(["compile", this.target, object.visible]);
    this._beginPreCompile({ target: this.target });
    await null;
    this._finishPreCompile();
  }
}`;

it("changes only a three.js WebGPU module that it knows", () => {
  const id = "/game/node_modules/three/build/three.webgpu.js";
  expect(precacheScenes(code, id)).toContain("Renderer.prototype.render = ");
  expect(precacheScenes(code, id + "?v=1")).toBeDefined();
  expect(precacheScenes(code, "/game/node_modules/three/build/three.core.js")).toBeUndefined();
  expect(precacheScenes(code, "/game/src/main.js")).toBeUndefined();
  expect(precacheScenes(code.replace("compileAsync", "compile"), id)).toBeUndefined();
});

it.each(["0.187", "0.184"])(
  "compiles hidden objects after the frame with three.js %s",
  async (version) => {
    const id = "/game/node_modules/three/build/three.webgpu.js";
    // Version 0.184 keeps no state between the materials of one compileAsync call.
    const three =
      version === "0.184" ? code.replace(/^.*_(begin|finish)PreCompile\(.*$/gm, "") : code;
    const script = precacheScenes(three, id)!.replace(/^import .*$/gm, "");
    class Object3D {
      isObject3D = true;
      parent: Object3D | null = null;
      children: Object3D[] = [];
      add(...objects: Object3D[]) {
        for (const object of objects) object.parent = this;
        this.children.push(...objects);
        return this;
      }
      attach() {}
      traverse(visit: (object: Object3D) => void) {
        visit(this);
        for (const child of this.children) child.traverse(visit);
      }
    }
    const Renderer = new Function("HyloObject3D", script + "\nreturn Renderer;")(Object3D);
    const scene = Object.assign(new Object3D(), { isScene: true });
    const mesh = Object.assign(new Object3D(), {
      isMesh: true,
      visible: false,
      material: { visible: true, version: 0 },
      geometry: { attributes: {}, morphAttributes: {} },
      matrixWorld: { determinant: () => 1 },
    });
    scene.add(mesh);
    const renderer = new Renderer();
    const map = { name: "map" };
    renderer.setRenderTarget(map);
    renderer.render(scene, {});
    renderer.setRenderTarget(null);
    renderer.render(new Object3D(), {});
    // Nothing may compile while the game can still draw in this frame.
    expect(renderer.log).toEqual([
      ["draw", map],
      ["draw", null],
    ]);
    await new Promise((next) => setTimeout(next, 5));
    expect(renderer.log.slice(2)).toEqual([["compile", map, true]]);
    expect(renderer.target).toBeNull();
    expect(mesh.visible).toBe(false);
  },
);
