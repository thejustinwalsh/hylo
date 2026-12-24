// ============================================================
// Match-3D.js — PostFX.js (WebGPU / TSL)
// Scene pass → bloom → vignette → ACES tone mapping + sRGB output.
// Same order and constants as the original EffectComposer chain.
// ============================================================

import * as THREE from 'three';
import { Fn, float, pass, smoothstep, uniform, uv, vec2, vec4 } from 'three/tsl';
import { bloom as bloomNode } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { RENDER } from '../config.js';

const vignette = Fn(([color]) => {
  const intensity = float(0.85);
  const smoothness = float(0.4);
  const dist = uv().sub(0.5).mul(vec2(1.0, 1.15)).length();
  const edge = smoothstep(float(0.62).sub(smoothness), float(0.62).add(smoothness), dist);
  return vec4(color.rgb.mul(float(1.0).sub(edge.mul(intensity).mul(0.62))), color.a);
});

export function createPostFX(renderer, scene, camera) {
  const composer = new THREE.RenderPipeline(renderer);
  const color = pass(scene, camera).getTextureNode();
  const bloom = bloomNode(color, RENDER.BLOOM_STRENGTH, RENDER.BLOOM_RADIUS, RENDER.BLOOM_THRESHOLD);
  const enabled = uniform(1);
  composer.outputNode = vignette(color.add(bloom.mul(enabled)));

  return {
    composer,
    bloom,
    // The pass follows the renderer's drawing buffer size.
    setSize() {},
    setBloomStrength(v) {
      bloom.strength.value = v;
    },
    setBloomEnabled(on) {
      enabled.value = on ? 1 : 0;
    },
    dispose() {
      composer.dispose();
    },
  };
}
