#version 450
// Minimal fragment for the M2 example node subset: mix(color, color, uv().x).
// glslang -V -> SPIR-V -> mlir-translate --deserialize-spirv gives the known-good
// spirv-dialect MLIR the emitter targets.
layout(location = 0) in vec2 vUv;
layout(location = 0) out vec4 fragColor;
void main() {
  vec3 c = mix(vec3(0.1, 0.2, 0.9), vec3(1.0, 0.45, 0.1), vUv.x);
  fragColor = vec4(c, 1.0);
}
