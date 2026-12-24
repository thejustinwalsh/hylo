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
    if (busy.has(renderer)) return;
    let object;
    do object = state.queue.shift();
    while (object && sceneOf(object) !== states);
    if (!object) return;
    busy.add(renderer);
    const { visible, frustumCulled } = object;
    const frame = renderer._nodes.nodeFrame;
    const { time, deltaTime, frameId, lastTime } = frame;
    object.visible = true;
    object.frustumCulled = false;
    let done;
    try {
      // The part that reads the scene and the render target ends before the
      // first wait. The rest compiles between frames.
      done = renderer.compileAsync(object, camera, scene);
    } finally {
      object.visible = visible;
      object.frustumCulled = frustumCulled;
      Object.assign(frame, { time, deltaTime, frameId, lastTime });
    }
    const release = () => busy.delete(renderer);
    done.then(release, release);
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
    ["compileAsync(", "getRenderObjectFunction(", "nodeFrame", "_isDeviceLost"].every((name) =>
      code.includes(name),
    );
  return known ? code + patch : undefined;
}
