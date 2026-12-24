// What the bundler would put around two methods of three.js. The game and any
// subclass still see the same methods, and unusual input takes the original.
import { Matrix4 } from "three/webgpu";
const { nativeMultiply, nativeCompose } = globalThis;
if (nativeMultiply) {
  const { multiplyMatrices, compose } = Matrix4.prototype;
  Matrix4.prototype.multiplyMatrices = function (a, b) {
    return nativeMultiply(a.elements, b.elements, this.elements)
      ? this
      : multiplyMatrices.call(this, a, b);
  };
  Matrix4.prototype.compose = function (p, q, s) {
    const { x, y, z } = p;
    return nativeCompose(this.elements, x, y, z, q._x, q._y, q._z, q._w, s.x, s.y, s.z)
      ? this
      : compose.call(this, p, q, s);
  };
}
