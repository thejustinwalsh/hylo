import {
  Box3,
  Color,
  Euler,
  MathUtils,
  Matrix3,
  Matrix4,
  Plane,
  Quaternion,
  Ray,
  Sphere,
  Vector2,
  Vector3,
  Vector4,
} from "three";

function n(value) {
  if (Object.is(value, -0)) return 0;
  return Number(value.toFixed(6));
}

function v2(value) {
  return [n(value.x), n(value.y)];
}

function v3(value) {
  return [n(value.x), n(value.y), n(value.z)];
}

function v4(value) {
  return [n(value.x), n(value.y), n(value.z), n(value.w)];
}

function q(value) {
  return [n(value.x), n(value.y), n(value.z), n(value.w)];
}

function m3(value) {
  return value.elements.map(n);
}

function m4(value) {
  return value.elements.map(n);
}

function c(value) {
  return [n(value.r), n(value.g), n(value.b)];
}

function vectorCase() {
  const a = new Vector3(1.25, -2.5, 3.75);
  const b = new Vector3(-4.5, 5.25, 0.5);
  const transformed = a
    .clone()
    .addScaledVector(b, 0.4)
    .cross(new Vector3(0.25, -0.5, 1.5))
    .normalize();
  return {
    name: "vector3",
    value: {
      transformed: v3(transformed),
      dot: n(a.dot(b)),
      distance: n(a.distanceTo(b)),
      projected: v3(a.clone().projectOnVector(new Vector3(2, -1, 0.5))),
    },
  };
}

function matrixCase() {
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(0.3, -0.7, 1.1, "XYZ"));
  const transform = new Matrix4().compose(
    new Vector3(4, -2, 1.5),
    new Quaternion().setFromEuler(new Euler(-0.2, 0.6, 0.9, "ZYX")),
    new Vector3(1.5, 0.5, 2),
  );
  const normal = new Matrix3().getNormalMatrix(transform);
  const point = new Vector3(1, 2, -3).applyMatrix4(transform);
  return {
    name: "matrix",
    value: {
      rotation: m4(rotation),
      transform: m4(transform),
      normal: m3(normal),
      point: v3(point),
      determinant: n(transform.determinant()),
    },
  };
}

function quaternionCase() {
  const qa = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 3);
  const qb = new Quaternion().setFromEuler(new Euler(0.2, -0.4, 0.8, "YXZ"));
  const qm = qa.clone().multiply(qb).normalize();
  const slerp = qa.clone().slerp(qb, 0.35);
  return {
    name: "quaternion",
    value: {
      multiplied: q(qm),
      slerp: q(slerp),
      rotated: v3(new Vector3(0.5, -1, 2).applyQuaternion(qm)),
      angle: n(qa.angleTo(qb)),
    },
  };
}

function boundsCase() {
  const box = new Box3(new Vector3(-1, -2, -3), new Vector3(4, 5, 6)).expandByPoint(
    new Vector3(7, -4, 2),
  );
  const sphere = new Sphere().setFromPoints([
    new Vector3(-1, 0, 2),
    new Vector3(3, 5, -2),
    new Vector3(0, -4, 1),
  ]);
  const ray = new Ray(new Vector3(-5, 1, 0.5), new Vector3(1, 0.2, -0.1).normalize());
  const plane = new Plane().setFromNormalAndCoplanarPoint(
    new Vector3(0.25, 1, -0.5).normalize(),
    new Vector3(1, -2, 0.5),
  );
  return {
    name: "bounds",
    value: {
      boxCenter: v3(box.getCenter(new Vector3())),
      boxSize: v3(box.getSize(new Vector3())),
      sphereCenter: v3(sphere.center),
      sphereRadius: n(sphere.radius),
      rayAt: v3(ray.at(3.25, new Vector3())),
      rayPlaneDistance: n(ray.distanceToPlane(plane) ?? -1),
      planeDistance: n(plane.distanceToPoint(new Vector3(2, -1, 3))),
    },
  };
}

function colorAndUtilsCase() {
  const color = new Color(0x3366cc).offsetHSL(0.08, -0.1, 0.05).convertSRGBToLinear();
  return {
    name: "color-utils",
    value: {
      color: c(color),
      clamp: n(MathUtils.clamp(-1.25, -0.5, 2)),
      euclideanModulo: n(MathUtils.euclideanModulo(-13.5, 4)),
      damp: n(MathUtils.damp(1, 10, 3, 0.16)),
      mapLinear: n(MathUtils.mapLinear(7, 2, 12, -1, 1)),
      smoothstep: n(MathUtils.smoothstep(0.65, 0.2, 0.9)),
      vector2: v2(new Vector2(3, 4).rotateAround(new Vector2(1, -1), 0.75)),
      vector4: v4(new Vector4(1, -2, 3, 1).applyMatrix4(new Matrix4().makeTranslation(2, 3, -1))),
    },
  };
}

export function mathCases() {
  return [vectorCase(), matrixCase(), quaternionCase(), boundsCase(), colorAndUtilsCase()];
}
