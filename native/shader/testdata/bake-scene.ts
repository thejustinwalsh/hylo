// A fixture "scene module" — each export is a builder returning a material node-graph root.
// In production these builders come from the app; the closed-world projection lists them.
export function gradient(T: Record<string, any>): unknown {
  return T.mix(T.vec3(0.1, 0.2, 0.9), T.vec3(1.0, 0.45, 0.1), T.uv().x);
}
