// `DOMMatrix`. Blitz reads the text of a CSS transform.
type Values = number[];
const identity = () => Array.from({ length: 16 }, (_, i) => Number(i % 5 === 0));
const names = Array.from({ length: 16 }, (_, i) => `m${(i >> 2) + 1}${(i % 4) + 1}`);
const flat: Record<string, number> = { a: 0, b: 1, c: 4, d: 5, e: 12, f: 13 };
/** `a` after `b`, both by columns. */
function product(a: Values, b: Values): Values {
  return Array.from({ length: 16 }, (_, i) => {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += a[k * 4 + (i % 4)]! * b[(i >> 2) * 4 + k]!;
    return sum;
  });
}
function inverse(m: Values): Values | undefined {
  // Gauss-Jordan on rows of the transpose, which has the transposed inverse.
  const rows = [0, 1, 2, 3].map((r) => [...m.slice(r * 4, r * 4 + 4), ...identity().slice(r * 4, r * 4 + 4)]);
  for (let at = 0; at < 4; at++) {
    let best = at;
    for (let r = at + 1; r < 4; r++) if (Math.abs(rows[r]![at]!) > Math.abs(rows[best]![at]!)) best = r;
    const pivot = rows[best]!;
    if (!pivot[at] || !Number.isFinite(pivot[at])) return undefined;
    [rows[at], rows[best]] = [pivot, rows[at]!];
    const scale = pivot[at]!;
    for (let c = 0; c < 8; c++) pivot[c]! /= scale;
    rows.forEach((row, r) => {
      const factor = row[at]!;
      if (r !== at && factor) for (let c = 0; c < 8; c++) row[c]! -= factor * pivot[c]!;
    });
  }
  return rows.flatMap((row) => row.slice(4));
}
const radians = (degrees: number) => (degrees * Math.PI) / 180;

interface PointLike {
  x?: number;
  y?: number;
  z?: number;
  w?: number;
}

/** The class, for a document whose engine reads transforms. */
export function matrixClass(
  parse: (text: string) => { values: Values; is2D: boolean } | undefined,
  Point: new (x: number, y: number, z: number, w: number) => object,
) {
  class DOMMatrix {
    values = identity();
    is2D = true;
    constructor(init?: string | ArrayLike<number>) {
      if (typeof init === "string") this.setMatrixValue(init);
      else if (init) {
        const { length } = init;
        if (length !== 6 && length !== 16)
          throw new TypeError("The sequence must contain 6 elements for a 2D matrix or 16 elements for a 3D matrix.");
        this.is2D = length === 6;
        if (this.is2D) Object.values(flat).forEach((at, i) => (this.values[at] = Number(init[i])));
        else this.values = Array.from(init, Number);
      }
      Object.defineProperty(this, "values", { enumerable: false });
    }
    static fromMatrix(from: Partial<Record<string, number>> & { is2D?: boolean; values?: Values } = {}) {
      const matrix = new DOMMatrix();
      if (from.values) matrix.values = [...from.values];
      else
        for (const [i, name] of names.entries()) {
          const short = Object.keys(flat).find((key) => flat[key] === i);
          matrix.values[i] = Number(from[name] ?? (short && from[short]) ?? matrix.values[i]);
        }
      matrix.is2D = from.is2D ?? [2, 3, 6, 7, 8, 9, 11, 14].every((i) => !matrix.values[i]);
      return matrix;
    }
    static fromFloat32Array = (array: Float32Array) => new DOMMatrix(array);
    static fromFloat64Array = (array: Float64Array) => new DOMMatrix(array);
    get isIdentity() {
      return this.values.every((value, i) => value === Number(i % 5 === 0));
    }
    setMatrixValue(text: string): this {
      const found = text.trim() ? parse(text) : { values: identity(), is2D: true };
      if (!found) throw new DOMException(`Failed to parse '${text}'.`, "SyntaxError");
      this.values = found.values;
      this.is2D = found.is2D;
      return this;
    }
    #then(values: Values, is2D = true): this {
      this.values = product(this.values, values);
      this.is2D &&= is2D;
      return this;
    }
    multiplySelf(other: Parameters<typeof DOMMatrix.fromMatrix>[0]): this {
      const { values, is2D } = DOMMatrix.fromMatrix(other);
      return this.#then(values, is2D);
    }
    preMultiplySelf(other: Parameters<typeof DOMMatrix.fromMatrix>[0]): this {
      const { values, is2D } = DOMMatrix.fromMatrix(other);
      this.values = product(values, this.values);
      this.is2D &&= is2D;
      return this;
    }
    translateSelf(x = 0, y = 0, z = 0): this {
      const move = identity();
      [move[12], move[13], move[14]] = [x, y, z];
      return this.#then(move, !z);
    }
    scaleSelf(x = 1, y = x, z = 1, originX = 0, originY = 0, originZ = 0): this {
      const size = identity();
      [size[0], size[5], size[10]] = [x, y, z];
      this.translateSelf(originX, originY, originZ).#then(size, z === 1);
      return this.translateSelf(-originX, -originY, -originZ);
    }
    scale3dSelf(scale = 1, x = 0, y = 0, z = 0): this {
      return this.scaleSelf(scale, scale, scale, x, y, z);
    }
    rotateSelf(x = 0, y?: number, z?: number): this {
      if (y === undefined && z === undefined) return this.rotateAxisAngleSelf(0, 0, 1, x);
      return this.rotateAxisAngleSelf(0, 0, 1, z ?? 0).rotateAxisAngleSelf(0, 1, 0, y ?? 0).rotateAxisAngleSelf(1, 0, 0, x);
    }
    rotateFromVectorSelf(x = 0, y = 0): this {
      return this.rotateSelf((Math.atan2(y, x) * 180) / Math.PI);
    }
    rotateAxisAngleSelf(x = 0, y = 0, z = 0, angle = 0): this {
      const length = Math.hypot(x, y, z);
      if (!length || !angle) return this;
      const [u, v, w] = [x / length, y / length, z / length];
      const [s, c] = [Math.sin(radians(angle)), Math.cos(radians(angle))];
      const t = 1 - c;
      const turn = [
        [t * u * u + c, t * u * v + s * w, t * u * w - s * v, 0],
        [t * u * v - s * w, t * v * v + c, t * v * w + s * u, 0],
        [t * u * w + s * v, t * v * w - s * u, t * w * w + c, 0],
        [0, 0, 0, 1],
      ];
      return this.#then(turn.flat(), !u && !v);
    }
    skewXSelf(angle = 0): this {
      const skew = identity();
      skew[4] = Math.tan(radians(angle));
      return this.#then(skew);
    }
    skewYSelf(angle = 0): this {
      const skew = identity();
      skew[1] = Math.tan(radians(angle));
      return this.#then(skew);
    }
    invertSelf(): this {
      const found = inverse(this.values);
      this.values = found ?? this.values.map(() => NaN);
      if (!found) this.is2D = false;
      return this;
    }
    #copy() {
      return DOMMatrix.fromMatrix(this as never);
    }
    multiply(other: Parameters<typeof DOMMatrix.fromMatrix>[0]) {
      return this.#copy().multiplySelf(other);
    }
    translate(x?: number, y?: number, z?: number) {
      return this.#copy().translateSelf(x, y, z);
    }
    scale(...by: number[]) {
      return this.#copy().scaleSelf(...by);
    }
    scale3d(...by: number[]) {
      return this.#copy().scale3dSelf(...by);
    }
    scaleNonUniform(x = 1, y = 1) {
      return this.#copy().scaleSelf(x, y);
    }
    rotate(x?: number, y?: number, z?: number) {
      return this.#copy().rotateSelf(x, y, z);
    }
    rotateFromVector(x?: number, y?: number) {
      return this.#copy().rotateFromVectorSelf(x, y);
    }
    rotateAxisAngle(x?: number, y?: number, z?: number, angle?: number) {
      return this.#copy().rotateAxisAngleSelf(x, y, z, angle);
    }
    skewX(angle?: number) {
      return this.#copy().skewXSelf(angle);
    }
    skewY(angle?: number) {
      return this.#copy().skewYSelf(angle);
    }
    flipX() {
      return this.#copy().scaleSelf(-1, 1);
    }
    flipY() {
      return this.#copy().scaleSelf(1, -1);
    }
    inverse() {
      return this.#copy().invertSelf();
    }
    transformPoint({ x = 0, y = 0, z = 0, w = 1 }: PointLike = {}) {
      const m = this.values;
      const [X, Y, Z, W] = [0, 1, 2, 3].map((r) => m[r]! * x + m[r + 4]! * y + m[r + 8]! * z + m[r + 12]! * w);
      return new Point(X!, Y!, Z!, W!);
    }
    toFloat32Array() {
      return new Float32Array(this.values);
    }
    toFloat64Array() {
      return new Float64Array(this.values);
    }
    toString() {
      const { values, is2D } = this;
      if (!values.every(Number.isFinite))
        throw new DOMException("The matrix contains non-finite values.", "InvalidStateError");
      return is2D
        ? `matrix(${Object.values(flat).map((i) => values[i]).join(", ")})`
        : `matrix3d(${values.join(", ")})`;
    }
    toJSON() {
      const numbers = Object.fromEntries(names.map((name, i) => [name, this.values[i]]));
      const short = Object.fromEntries(Object.entries(flat).map(([name, i]) => [name, this.values[i]]));
      return { ...short, ...numbers, is2D: this.is2D, isIdentity: this.isIdentity };
    }
  }
  for (const [name, at] of [...names.entries()].map(([i, name]) => [name, i] as const).concat(Object.entries(flat)))
    Object.defineProperty(DOMMatrix.prototype, name, {
      get(this: DOMMatrix) {
        return this.values[at];
      },
      set(this: DOMMatrix, value: number) {
        this.values[at] = Number(value);
        if ([2, 3, 6, 7, 8, 9, 11, 14].includes(at) && value) this.is2D = false;
        if ((at === 10 || at === 15) && value !== 1) this.is2D = false;
      },
      configurable: true,
    });
  return DOMMatrix;
}
