// Compiles the pipelines of three.js objects before they are first drawn.
// three.js compiles them in the frame that first shows the object. This change
// looks for objects that a scene has but does not show yet, because they are
// hidden or out of view, and passes them to renderer.compileAsync.

const patch = `
import { Object3D as HyloObject3D } from "./three.core.js";
{
  const { add, attach } = HyloObject3D.prototype;
  // Per scene: one state for each render target that it is drawn to.
  const scenes = new WeakMap();
  const sceneOf = (object) => {
    while (object.parent) object = object.parent;
    return scenes.get(object);
  };
  const added = (parent, objects) => {
    const states = sceneOf(parent);
    if (states) for (const state of states) for (const object of objects) find(state, object);
  };
  HyloObject3D.prototype.add = function (...objects) {
    const result = add.apply(this, objects);
    added(this, objects);
    return result;
  };
  HyloObject3D.prototype.attach = function (object) {
    const result = attach.call(this, object);
    added(this, [object]);
    return result;
  };

  // What decides the pipeline besides the material and the scene.
  const shapeOf = (object, material) =>
    [
      object.type,
      object.isSkinnedMesh, object.isInstancedMesh, object.isBatchedMesh,
      !!object.instanceColor, !!object.morphTexture,
      object.receiveShadow, object.matrixWorld.determinant() < 0,
      !!object.geometry.index, Object.keys(object.geometry.attributes),
      Object.keys(object.geometry.morphAttributes), material.version,
    ].join();
  const find = (state, root) => {
    if (!root || !root.isObject3D) return;
    root.traverse((object) => {
      if (!(object.isMesh || object.isLine || object.isPoints || object.isSprite)) return;
      if (!object.geometry || object.isLineLoop) return;
      let fresh = false;
      for (const material of [object.material].flat()) {
        if (!material || !material.visible) continue;
        let shapes = state.shapes.get(material);
        if (!shapes) state.shapes.set(material, (shapes = new Set()));
        const shape = shapeOf(object, material);
        if (!shapes.has(shape)) {
          shapes.add(shape);
          fresh = true;
        }
      }
      if (fresh) state.queue.push(object);
    });
  };

  const busy = new WeakSet();
  const precache = (renderer, scene, camera) => {
    // A shadow or an override pass draws with other materials, and compileAsync
    // would call the scene's own callback once more.
    if (!scene.isScene || scene.overrideMaterial || renderer.getRenderObjectFunction() !== null) return;
    if (Object.hasOwn(scene, "onBeforeRender") || camera.isArrayCamera) return;
    const target = renderer.getRenderTarget();
    let states = scenes.get(scene);
    if (!states) scenes.set(scene, (states = []));
    let state = states.find((state) => state.target.deref() === (target ?? renderer));
    if (!state) {
      if (states.length === 8) states.shift();
      states.push((state = { target: new WeakRef(target ?? renderer), shapes: new WeakMap(), queue: [] }));
      find(state, scene);
    }
    if (busy.has(renderer) || !state.queue.length) return;
    busy.add(renderer);
    // compileAsync changes the renderer until its first promise callback. Start it in a
    // task of its own, because the game can still draw more in this one.
    const now = settingsOf(renderer);
    setTimeout(() => {
      const release = () => busy.delete(renderer);
      try {
        compileNext(renderer, scene, camera, states, state, now).then(release, release);
      } catch (error) {
        release();
        throw error;
      }
    });
  };

  const settingsOf = (renderer) => ({
    target: renderer.getRenderTarget(),
    face: renderer.getActiveCubeFace(),
    level: renderer.getActiveMipmapLevel(),
    mrt: renderer.getMRT(),
    toneMapping: renderer.toneMapping,
    colorSpace: renderer.outputColorSpace,
  });
  const apply = (renderer, { target, face, level, mrt }) => {
    renderer.setRenderTarget(target, face, level);
    renderer.setMRT(mrt);
  };
  // As three.js 0.187 finishes a material, it selects the render target that compileAsync
  // was called with, though the game draws to another one by then. Go back to that one.
  let calling = null;
  const { _beginPreCompile: begin, _finishPreCompile: finish } = Renderer.prototype;
  if (begin && finish) {
    Renderer.prototype._beginPreCompile = function (compilation) {
      compilation.hyloBefore = calling ?? settingsOf(this);
      return begin.call(this, compilation);
    };
    Renderer.prototype._finishPreCompile = function () {
      const before = this._precompilationState?.hyloBefore;
      finish.call(this);
      if (before && !calling) apply(this, before);
    };
  }
  const compileNext = async (renderer, scene, camera, states, state, drawn) => {
    const current = settingsOf(renderer);
    // A picture for the screen depends on these. The draw changed them for a moment.
    if (drawn.toneMapping !== current.toneMapping || drawn.colorSpace !== current.colorSpace) return;
    if (renderer._isDeviceLost === true) return;
    let object;
    do object = state.queue.shift();
    while (object && sceneOf(object) !== states);
    if (!object) return;
    const { visible, frustumCulled } = object;
    const frame = renderer._nodes.nodeFrame;
    const { time, deltaTime, frameId, lastTime } = frame;
    object.visible = true;
    object.frustumCulled = false;
    let done;
    try {
      apply(renderer, drawn);
      // The part that reads the scene and these settings ends before the first wait.
      calling = current;
      done = renderer.compileAsync(object, camera, scene);
    } finally {
      calling = null;
      apply(renderer, current);
      object.visible = visible;
      object.frustumCulled = frustumCulled;
      Object.assign(frame, { time, deltaTime, frameId, lastTime });
    }
    await done;
  };

  const { render } = Renderer.prototype;
  Renderer.prototype.render = function (scene, camera) {
    const result = render.call(this, scene, camera);
    if (this._isDeviceLost !== true) precache(this, scene, camera);
    return result;
  };
}
`;

/** Adds the change to three.js's WebGPU module. Other modules give undefined. */
export function precacheScenes(code: string, id: string): string | undefined {
  if (!/[\\/]three[\\/]build[\\/]three\.webgpu(?:\.nodes)?\.js(?:\?|$)/.test(id)) return undefined;
  // Without these names three.js has changed, and the game works as before.
  const known =
    /^class Renderer \{/m.test(code) &&
    /from ['"]\.\/three\.core\.js['"]/.test(code) &&
    [
      "compileAsync(",
      "getRenderObjectFunction(",
      "getActiveCubeFace(",
      "getActiveMipmapLevel(",
      "getMRT(",
      "nodeFrame",
      "_isDeviceLost",
    ].every((name) => code.includes(name));
  return known ? code + patch : undefined;
}
