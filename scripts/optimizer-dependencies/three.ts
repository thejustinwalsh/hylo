// A workload for three.js that needs no browser. It drives the parts an app
// runs every frame, and the parts a loader runs once.
// oxlint-disable typescript/no-explicit-any
import type { Step } from "./workloads.ts";

type Three = any;

function sum(array: ArrayLike<number>): number {
  let total = 0;
  for (let index = 0; index < array.length; index++) total += array[index]! * ((index % 7) + 1);
  return total;
}

function describe(geometry: Three) {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const out: Record<string, unknown> = {
    index: geometry.index ? [geometry.index.count, sum(geometry.index.array)] : null,
    box: [...geometry.boundingBox.min.toArray(), ...geometry.boundingBox.max.toArray()],
    sphere: geometry.boundingSphere.radius,
    groups: geometry.groups.length,
  };
  for (const name of Object.keys(geometry.attributes)) {
    const attribute = geometry.attributes[name];
    out[name] = [attribute.count, attribute.itemSize, sum(attribute.array)];
  }
  return out;
}

export async function threeWorkload(T: Three, step: Step, random: () => number): Promise<void> {
  const r = () => random() * 2 - 1;
  const vector = () => new T.Vector3(r() * 3, r() * 3, r() * 3);
  const unit = () => vector().normalize();
  const rotation = () => new T.Quaternion().setFromEuler(new T.Euler(r() * 3, r() * 3, r() * 3));
  const matrix = () =>
    new T.Matrix4().compose(
      vector(),
      rotation(),
      new T.Vector3(1 + random(), 1 + random(), 1 + random()),
    );

  await step("vectors", () => {
    const out: unknown[] = [];
    for (let index = 0; index < 60; index++) {
      const a = vector();
      const b = vector();
      const n = unit();
      out.push(
        a.clone().cross(b).toArray(),
        a.dot(b),
        a.angleTo(b),
        a.clone().lerp(b, 0.3).normalize().toArray(),
        a.clone().projectOnPlane(n).toArray(),
        a.clone().reflect(n).toArray(),
        a.distanceToSquared(b),
        a.manhattanDistanceTo(b),
        a.clone().clampLength(0.2, 0.6).toArray(),
        a.clone().applyAxisAngle(n, r()).toArray(),
        a
          .clone()
          .setFromMatrixColumn(matrix(), index % 3)
          .toArray(),
        a.clone().applyMatrix3(new T.Matrix3().setFromMatrix4(matrix())).toArray(),
        a.clone().transformDirection(matrix()).toArray(),
        a.clone().min(b).max(n).floor().toArray(),
        new T.Vector2(r(), r()).rotateAround(new T.Vector2(r(), r()), r()).toArray(),
        new T.Vector2(r(), r()).angle(),
        new T.Vector4(r(), r(), r(), r()).applyMatrix4(matrix()).toArray(),
        new T.Vector4().setAxisAngleFromQuaternion(rotation()).toArray(),
        new T.Vector4()
          .setAxisAngleFromRotationMatrix(new T.Matrix4().makeRotationFromQuaternion(rotation()))
          .toArray(),
        new T.Vector3().setFromSpherical(new T.Spherical().setFromVector3(a)).toArray(),
        new T.Vector3().setFromCylindrical(new T.Cylindrical().setFromVector3(a)).toArray(),
        a.clone().randomDirection().toArray(),
        a.equals(a.clone()),
        [...a],
      );
    }
    return out;
  });

  await step("matrices", () => {
    const out: unknown[] = [];
    for (let index = 0; index < 40; index++) {
      const m = matrix();
      const n = matrix();
      const position = new T.Vector3();
      const quaternion = new T.Quaternion();
      const scale = new T.Vector3();
      m.clone().multiply(n).decompose(position, quaternion, scale);
      out.push(
        m.determinant(),
        m.clone().invert().elements,
        m.clone().premultiply(n).transpose().elements,
        position.toArray(),
        quaternion.toArray(),
        scale.toArray(),
        m.getMaxScaleOnAxis(),
        new T.Matrix4().lookAt(vector(), vector(), unit()).elements,
        new T.Matrix4().makePerspective(-1, 1, 1, -1, 0.1 + random(), 100).elements,
        new T.Matrix4().makeOrthographic(-2, 2, 2, -2, 0.1, 50).elements,
        new T.Matrix4().makeShear(r(), r(), r(), r(), r(), r()).elements,
        new T.Matrix4().extractRotation(m).elements,
        new T.Matrix4().makeRotationAxis(unit(), r()).elements,
        new T.Matrix4().makeBasis(unit(), unit(), unit()).elements,
        new T.Matrix4().copyPosition(m).scale(vector()).elements,
        new T.Matrix3().getNormalMatrix(m).elements,
        new T.Matrix3().setFromMatrix4(m).invert().elements,
        new T.Matrix3().setUvTransform(r(), r(), 1 + random(), 1 + random(), r(), 0.5, 0.5)
          .elements,
        new T.Matrix3().makeRotation(r()).premultiply(new T.Matrix3().makeScale(2, 3)).elements,
        T.Matrix2 ? new T.Matrix2().set(r(), r(), r(), r()).elements : null,
        m.equals(n),
        m.toArray(new Array(20), 2),
      );
    }
    return out;
  });

  await step("rotations", () => {
    const out: unknown[] = [];
    const orders = ["XYZ", "YZX", "ZXY", "XZY", "YXZ", "ZYX"];
    for (let index = 0; index < 60; index++) {
      const a = rotation();
      const b = rotation();
      const order = orders[index % orders.length];
      const euler = new T.Euler(r() * 3, r() * 3, r() * 3, order);
      out.push(
        a.clone().slerp(b, random()).toArray(),
        new T.Quaternion().slerpQuaternions(a, b, random()).toArray(),
        a.clone().multiply(b).premultiply(a).normalize().toArray(),
        a.clone().rotateTowards(b, 0.3).toArray(),
        a.angleTo(b),
        a.clone().invert().dot(b),
        new T.Quaternion().setFromUnitVectors(unit(), unit()).toArray(),
        new T.Quaternion()
          .setFromRotationMatrix(new T.Matrix4().makeRotationFromEuler(euler))
          .toArray(),
        new T.Quaternion().setFromAxisAngle(unit(), r() * 3).toArray(),
        new T.Euler().setFromQuaternion(a, order).toArray(),
        new T.Euler()
          .setFromRotationMatrix(new T.Matrix4().makeRotationFromQuaternion(b), order)
          .toArray(),
        euler.clone().reorder("ZYX").toArray(),
        new T.Euler().setFromVector3(vector(), order).toArray(),
      );
    }
    const flat = new Float32Array(16);
    T.Quaternion.slerpFlat(flat, 0, rotation().toArray(), 0, rotation().toArray(), 0, 0.4);
    T.Quaternion.multiplyQuaternionsFlat(flat, 4, rotation().toArray(), 0, rotation().toArray(), 0);
    out.push(flat);
    return out;
  });

  await step("colors", () => {
    const out: unknown[] = [];
    const names = ["tomato", "rebeccapurple", "skyblue", "gold", "seagreen"];
    for (let index = 0; index < 40; index++) {
      const color = new T.Color().setHSL(random(), random(), random());
      const other = new T.Color(random(), random(), random());
      out.push(
        color.getHex(),
        color.getHexString(),
        color.getStyle(),
        color.getHSL({ h: 0, s: 0, l: 0 }),
        color.clone().convertSRGBToLinear().toArray(),
        color.clone().convertLinearToSRGB().toArray(),
        color.clone().lerp(other, 0.3).toArray(),
        color.clone().lerpHSL(other, 0.3).toArray(),
        color.clone().offsetHSL(0.1, -0.1, 0.05).toArray(),
        color.clone().addScalar(0.1).multiply(other).sub(color).toArray(),
        new T.Color().setColorName(names[index % names.length]).toArray(),
        new T.Color().setStyle(`rgb(${index * 3}, ${255 - index}, 12)`).toArray(),
        new T.Color().setStyle(`hsl(${index * 9}, 50%, 40%)`).toArray(),
        new T.Color()
          .setStyle(`#${(index * 1193).toString(16).padStart(6, "0").slice(0, 6)}`)
          .toArray(),
        new T.Color().setRGB(random(), random(), random(), T.SRGBColorSpace).toArray(),
        new T.Color().lerpColors(color, other, random()).equals(color),
      );
    }
    return out;
  });

  await step("bounds and rays", () => {
    const out: unknown[] = [];
    for (let index = 0; index < 50; index++) {
      const points = Array.from({ length: 6 }, vector);
      const box = new T.Box3().setFromPoints(points);
      const other = new T.Box3().setFromCenterAndSize(
        vector(),
        new T.Vector3(1 + random(), 1 + random(), 1 + random()),
      );
      const sphere = new T.Sphere().setFromPoints(points);
      const plane = new T.Plane().setFromNormalAndCoplanarPoint(unit(), vector());
      const triangle = new T.Triangle(points[0], points[1], points[2]);
      const ray = new T.Ray(vector(), unit());
      const line = new T.Line3(points[3], points[4]);
      const target = new T.Vector3();
      out.push(
        [...box.min.toArray(), ...box.max.toArray()],
        box.intersectsBox(other),
        box.intersectsSphere(sphere),
        box.intersectsPlane(plane),
        box.intersectsTriangle(triangle),
        box.clone().intersect(other).isEmpty(),
        box.clone().union(other).getSize(new T.Vector3()).toArray(),
        box.clone().applyMatrix4(matrix()).getCenter(new T.Vector3()).toArray(),
        box.distanceToPoint(points[5]),
        box.clampPoint(points[5], new T.Vector3()).toArray(),
        box.getBoundingSphere(new T.Sphere()).radius,
        sphere.radius,
        sphere.clone().applyMatrix4(matrix()).radius,
        sphere.clone().union(new T.Sphere(vector(), random())).radius,
        sphere.clone().expandByPoint(vector()).center.toArray(),
        plane.distanceToPoint(points[0]),
        plane.projectPoint(points[1], new T.Vector3()).toArray(),
        plane.intersectLine(line, new T.Vector3())?.toArray() ?? null,
        plane.clone().applyMatrix4(matrix()).normal.toArray(),
        plane.distanceToSphere(sphere),
        triangle.getArea(),
        triangle.getNormal(new T.Vector3()).toArray(),
        triangle.getBarycoord(points[3], new T.Vector3())?.toArray() ?? null,
        triangle.closestPointToPoint(points[4], new T.Vector3()).toArray(),
        triangle.containsPoint(triangle.getMidpoint(new T.Vector3())),
        triangle.isFrontFacing(unit()),
        ray.intersectBox(box, target)?.toArray() ?? null,
        ray.intersectSphere(sphere, target)?.toArray() ?? null,
        ray.intersectPlane(plane, target)?.toArray() ?? null,
        ray
          .intersectTriangle(points[0], points[1], points[2], index % 2 === 0, target)
          ?.toArray() ?? null,
        ray.distanceSqToSegment(points[3], points[4], new T.Vector3(), new T.Vector3()),
        ray.distanceToPoint(points[5]),
        ray.clone().applyMatrix4(matrix()).direction.toArray(),
        line.closestPointToPoint(points[5], true, new T.Vector3()).toArray(),
        line.distance(),
        new T.Box2()
          .setFromPoints([new T.Vector2(r(), r()), new T.Vector2(r(), r())])
          .getSize(new T.Vector2())
          .toArray(),
      );
    }
    const camera = new T.PerspectiveCamera(50, 1.5, 0.5, 40);
    camera.position.set(1, 2, 8);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const frustum = new T.Frustum().setFromProjectionMatrix(
      new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    for (let index = 0; index < 40; index++) {
      const point = vector().multiplyScalar(4);
      out.push(
        frustum.containsPoint(point),
        frustum.intersectsSphere(new T.Sphere(point, random() * 2)),
        frustum.intersectsBox(new T.Box3().setFromCenterAndSize(point, new T.Vector3(1, 1, 1))),
        point.clone().project(camera).toArray(),
        point.clone().unproject(camera).toArray(),
      );
    }
    return out;
  });

  await step("geometries", () => {
    const profile = Array.from(
      { length: 8 },
      (_unused, index) => new T.Vector2(Math.sin(index * 0.3) + 1.2, index * 0.4),
    );
    const shape = new T.Shape();
    shape
      .moveTo(0, 0)
      .lineTo(3, 0)
      .quadraticCurveTo(4, 1, 3, 2)
      .bezierCurveTo(2, 3, 1, 3, 0, 2)
      .lineTo(0, 0);
    const hole = new T.Path();
    hole.absarc(1.5, 1, 0.4, 0, Math.PI * 2, true);
    shape.holes.push(hole);
    const spine = new T.CatmullRomCurve3(
      [
        new T.Vector3(-2, 0, 0),
        new T.Vector3(0, 2, 1),
        new T.Vector3(2, 0, 0),
        new T.Vector3(0, -2, -1),
      ],
      true,
    );
    const made: Record<string, Three> = {
      box: new T.BoxGeometry(1, 2, 3, 2, 3, 4),
      sphere: new T.SphereGeometry(1.5, 12, 8, 0.2, 5, 0.3, 2),
      cylinder: new T.CylinderGeometry(1, 2, 3, 10, 3, true, 0.5, 4),
      cone: new T.ConeGeometry(1, 2, 9, 2),
      torus: new T.TorusGeometry(2, 0.5, 8, 14, 5),
      knot: new T.TorusKnotGeometry(2, 0.4, 40, 6, 2, 3),
      plane: new T.PlaneGeometry(3, 2, 4, 3),
      circle: new T.CircleGeometry(2, 11, 0.3, 4),
      ring: new T.RingGeometry(1, 2, 9, 3, 0.2, 5),
      icosahedron: new T.IcosahedronGeometry(1.5, 2),
      octahedron: new T.OctahedronGeometry(1, 1),
      tetrahedron: new T.TetrahedronGeometry(1, 1),
      dodecahedron: new T.DodecahedronGeometry(1, 0),
      capsule: new T.CapsuleGeometry(0.6, 1.2, 4, 8),
      lathe: new T.LatheGeometry(profile, 10, 0.3, 5),
      tube: new T.TubeGeometry(spine, 30, 0.3, 6, true),
      shape: new T.ShapeGeometry(shape, 6),
      extrude: new T.ExtrudeGeometry(shape, {
        depth: 1.2,
        steps: 2,
        bevelEnabled: true,
        bevelSegments: 2,
        bevelSize: 0.1,
        bevelThickness: 0.1,
        curveSegments: 5,
      }),
      extrudePath: new T.ExtrudeGeometry(shape, {
        steps: 12,
        bevelEnabled: false,
        extrudePath: spine,
      }),
      polyhedron: new T.PolyhedronGeometry(
        [1, 1, 1, -1, -1, 1, -1, 1, -1, 1, -1, -1],
        [2, 1, 0, 0, 3, 2, 1, 3, 0, 2, 3, 1],
        2,
        1,
      ),
    };
    made.edges = new T.EdgesGeometry(made.box, 20);
    made.wireframe = new T.WireframeGeometry(made.torus);
    made.nonIndexed = made.sphere.toNonIndexed();
    made.moved = made.knot
      .clone()
      .rotateX(0.4)
      .rotateY(0.2)
      .rotateZ(-0.7)
      .translate(1, 2, 3)
      .scale(1.5, 0.5, 2)
      .center();
    made.transformed = made.cylinder.clone().applyMatrix4(matrix()).applyQuaternion(rotation());
    made.transformed.normalizeNormals();
    made.renormal = made.icosahedron.clone();
    made.renormal.deleteAttribute("normal");
    made.renormal.computeVertexNormals();
    made.tangents = made.plane.clone();
    made.tangents.computeTangents();
    made.copy = new T.BufferGeometry().copy(made.extrude);
    made.points = new T.BufferGeometry().setFromPoints(spine.getPoints(20));
    made.parsed = new T.BufferGeometryLoader().parse(
      JSON.parse(JSON.stringify(made.torus.clone().toNonIndexed().toJSON())),
    );
    const out: Record<string, unknown> = {};
    for (const name of Object.keys(made)) out[name] = describe(made[name]);
    out.json = Object.keys(made.box.toJSON());
    return out;
  });

  await step("curves and shapes", () => {
    const out: unknown[] = [];
    const curves = [
      new T.CatmullRomCurve3(Array.from({ length: 6 }, vector), false, "centripetal"),
      new T.CatmullRomCurve3(Array.from({ length: 5 }, vector), true, "chordal"),
      new T.CatmullRomCurve3(Array.from({ length: 5 }, vector), false, "catmullrom", 0.7),
      new T.CubicBezierCurve3(vector(), vector(), vector(), vector()),
      new T.QuadraticBezierCurve3(vector(), vector(), vector()),
      new T.LineCurve3(vector(), vector()),
      new T.CubicBezierCurve(
        new T.Vector2(0, 0),
        new T.Vector2(1, 3),
        new T.Vector2(3, -1),
        new T.Vector2(4, 2),
      ),
      new T.QuadraticBezierCurve(new T.Vector2(0, 0), new T.Vector2(2, 3), new T.Vector2(4, 0)),
      new T.EllipseCurve(0, 0, 3, 2, 0.2, 5, false, 0.4),
      new T.ArcCurve(1, 1, 2, 0, 4, true),
      new T.SplineCurve(Array.from({ length: 6 }, () => new T.Vector2(r() * 4, r() * 4))),
      new T.LineCurve(new T.Vector2(r(), r()), new T.Vector2(r(), r())),
    ];
    for (const curve of curves) {
      out.push(
        curve.getLength(),
        curve.getPoints(9).map((point: Three) => point.toArray()),
        curve.getSpacedPoints(7).map((point: Three) => point.toArray()),
        curve.getPointAt(0.37).toArray(),
        curve.getTangentAt(0.61).toArray(),
        curve.getUtoTmapping(0.42),
        curve.getLengths(12),
        Object.keys(curve.toJSON()),
        curve.clone().getPoint(0.5).toArray(),
      );
      if (curve.isCatmullRomCurve3 || curve.isCubicBezierCurve3) {
        const frames = curve.computeFrenetFrames(8, curve.closed === true);
        out.push(
          frames.normals.map((n: Three) => n.toArray()),
          frames.binormals.map((n: Three) => n.toArray()),
        );
      }
    }
    const path = new T.Path();
    path
      .moveTo(0, 0)
      .lineTo(2, 0)
      .arc(0, 1, 1, -Math.PI / 2, Math.PI / 2, false)
      .splineThru([new T.Vector2(1, 3), new T.Vector2(0, 2)])
      .ellipse(0, -1, 0.5, 1, 0, 3, true, 0.2);
    out.push(
      path.getPoints(4).map((point: Three) => point.toArray()),
      path.getLength(),
      path.getCurveLengths(),
    );
    const outline = Array.from(
      { length: 11 },
      (_unused, index) =>
        new T.Vector2(
          Math.cos(index * 0.57) * (2 + (index % 3)),
          Math.sin(index * 0.57) * (2 + (index % 2)),
        ),
    );
    const inner = [new T.Vector2(0.2, 0.2), new T.Vector2(0.5, 0.2), new T.Vector2(0.35, 0.5)];
    out.push(
      T.ShapeUtils.area(outline),
      T.ShapeUtils.isClockWise(outline),
      T.ShapeUtils.triangulateShape(outline, [inner]),
    );
    const shapePath = new T.ShapePath();
    shapePath.moveTo(0, 0);
    shapePath.lineTo(4, 0);
    shapePath.lineTo(4, 4);
    shapePath.lineTo(0, 4);
    shapePath.moveTo(1, 1);
    shapePath.lineTo(1, 3);
    shapePath.lineTo(3, 3);
    shapePath.lineTo(3, 1);
    out.push(
      shapePath
        .toShapes(false)
        .map((shape: Three) => [
          shape.curves.length,
          shape.holes.length,
          shape.extractPoints(3).shape.length,
        ]),
    );
    return out;
  });

  await step("scene graph", () => {
    const scene = new T.Scene();
    const all: Three[] = [];
    let parent: Three = scene;
    for (let index = 0; index < 40; index++) {
      const object =
        index % 4 === 0
          ? new T.Group()
          : new T.Mesh(
              new T.BoxGeometry(1, 1, 1),
              new T.MeshStandardMaterial({ color: index * 4000 }),
            );
      object.name = `node-${index}`;
      object.position.copy(vector());
      object.quaternion.copy(rotation());
      object.scale.setScalar(0.5 + random());
      object.layers.set(index % 5);
      object.userData.tag = index;
      parent.add(object);
      all.push(object);
      if (index % 3 === 0) parent = object;
      if (index % 7 === 6) parent = scene;
    }
    scene.updateMatrixWorld(true);
    const out: unknown[] = [];
    for (const object of all) {
      out.push(
        object.matrixWorld.elements,
        object.getWorldPosition(new T.Vector3()).toArray(),
        object.getWorldQuaternion(new T.Quaternion()).toArray(),
        object.getWorldScale(new T.Vector3()).toArray(),
        object.getWorldDirection(new T.Vector3()).toArray(),
        object.localToWorld(new T.Vector3(1, 2, 3)).toArray(),
        object.worldToLocal(new T.Vector3(1, 2, 3)).toArray(),
      );
    }
    all[5].attach(all[20]);
    all[9].removeFromParent();
    all[11].lookAt(1, 2, 3);
    all[12].rotateOnAxis(unit(), 0.4).translateOnAxis(unit(), 2).rotateOnWorldAxis(unit(), 0.3);
    all[13].applyMatrix4(matrix());
    scene.updateMatrixWorld(true);
    const names: string[] = [];
    scene.traverse((object: Three) => names.push(object.name));
    const visible: string[] = [];
    all[3].visible = false;
    scene.traverseVisible((object: Three) => visible.push(object.name));
    const ancestors: string[] = [];
    all[30].traverseAncestors((object: Three) => ancestors.push(object.name));
    const layers = new T.Layers();
    layers.enable(2);
    layers.toggle(4);
    const copy = scene.clone(true);
    const json = JSON.parse(JSON.stringify(scene.toJSON()));
    const parsed = new T.ObjectLoader().parse(json);
    let parsedCount = 0;
    parsed.traverse(() => parsedCount++);
    out.push(
      names,
      visible.length,
      ancestors,
      all.map((object) => object.layers.test(layers)),
      scene.getObjectByName("node-17")?.userData.tag,
      scene.getObjectsByProperty("isMesh", true).length,
      copy.children.length,
      [json.geometries.length, json.materials.length, json.object.children.length],
      parsedCount,
      new T.Box3().setFromObject(scene, true).getSize(new T.Vector3()).toArray(),
      all[20].parent.name,
      all[20].matrixWorld.elements,
    );
    return out;
  });

  await step("raycasting", () => {
    const scene = new T.Scene();
    const geometries = [
      new T.BoxGeometry(1, 1, 1),
      new T.SphereGeometry(0.7, 10, 8),
      new T.TorusKnotGeometry(0.5, 0.2, 30, 6),
      new T.PlaneGeometry(2, 2, 2, 2).toNonIndexed(),
    ];
    for (let index = 0; index < 24; index++) {
      const mesh = new T.Mesh(
        geometries[index % 4],
        new T.MeshBasicMaterial({
          side: index % 3 === 0 ? T.DoubleSide : index % 3 === 1 ? T.BackSide : T.FrontSide,
        }),
      );
      mesh.name = `mesh-${index}`;
      mesh.position.set(r() * 5, r() * 5, r() * 5);
      mesh.quaternion.copy(rotation());
      scene.add(mesh);
    }
    const cloud = new T.Points(
      new T.BufferGeometry().setFromPoints(Array.from({ length: 80 }, vector)),
      new T.PointsMaterial(),
    );
    cloud.name = "points";
    const lines = new T.LineSegments(
      new T.BufferGeometry().setFromPoints(Array.from({ length: 40 }, vector)),
      new T.LineBasicMaterial(),
    );
    lines.name = "segments";
    const strip = new T.Line(
      new T.BufferGeometry().setFromPoints(Array.from({ length: 30 }, vector)),
      new T.LineBasicMaterial(),
    );
    strip.name = "line";
    const loop = new T.LineLoop(strip.geometry, strip.material);
    loop.name = "loop";
    loop.position.set(1, 0, 0);
    const instanced = new T.InstancedMesh(geometries[0], new T.MeshBasicMaterial(), 30);
    instanced.name = "instances";
    for (let index = 0; index < 30; index++) instanced.setMatrixAt(index, matrix());
    instanced.computeBoundingSphere();
    instanced.computeBoundingBox();
    const sprite = new T.Sprite(new T.SpriteMaterial());
    sprite.name = "sprite";
    sprite.position.set(0.5, 0.5, 0);
    sprite.scale.set(2, 2, 1);
    const lod = new T.LOD();
    lod.name = "lod";
    lod.addLevel(new T.Mesh(geometries[1], new T.MeshBasicMaterial()), 0);
    lod.addLevel(new T.Mesh(geometries[0], new T.MeshBasicMaterial()), 6);
    lod.position.set(-1, -1, 0);
    const batched = T.BatchedMesh
      ? new T.BatchedMesh(8, 2000, 4000, new T.MeshBasicMaterial())
      : null;
    if (batched) {
      batched.name = "batched";
      const ids = [batched.addGeometry(geometries[0]), batched.addGeometry(geometries[1])];
      for (let index = 0; index < 6; index++)
        batched.setMatrixAt(batched.addInstance(ids[index % 2]), matrix());
      scene.add(batched);
    }
    scene.add(cloud, lines, strip, loop, instanced, sprite, lod);
    scene.updateMatrixWorld(true);
    const camera = new T.PerspectiveCamera(60, 1.3, 0.1, 100);
    camera.position.set(0, 0, 12);
    camera.updateMatrixWorld();
    lod.update(camera);
    const raycaster = new T.Raycaster();
    raycaster.params.Points.threshold = 0.3;
    raycaster.params.Line.threshold = 0.2;
    const out: unknown[] = [];
    for (let index = 0; index < 120; index++) {
      if (index % 2 === 0) raycaster.setFromCamera(new T.Vector2(r(), r()), camera);
      else raycaster.set(vector().multiplyScalar(3), unit());
      const hits = raycaster.intersectObjects(scene.children, true);
      out.push(
        hits.map((hit: Three) => [
          hit.object.name || hit.object.parent?.name,
          hit.distance,
          hit.point.toArray(),
          hit.faceIndex ?? null,
          hit.index ?? null,
          hit.instanceId ?? null,
          hit.batchId ?? null,
          hit.uv?.toArray() ?? null,
          hit.face?.normal?.toArray() ?? null,
        ]),
      );
    }
    return out;
  });

  await step("animation", () => {
    const root = new T.Group();
    const child = new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial());
    child.name = "child";
    root.add(child);
    const times = [0, 0.5, 1, 1.5, 2];
    const tracks = [
      new T.VectorKeyframeTrack(
        ".position",
        times,
        times.flatMap((t) => [t, Math.sin(t * 2), t * t]),
      ),
      new T.QuaternionKeyframeTrack(
        ".quaternion",
        times,
        times.flatMap(() => rotation().toArray()),
      ),
      new T.VectorKeyframeTrack(
        "child.scale",
        times,
        times.flatMap((t) => [1 + t, 1, 1 - t * 0.2]),
        T.InterpolateSmooth,
      ),
      new T.NumberKeyframeTrack(
        "child.material.opacity",
        times,
        [1, 0.2, 0.8, 0.1, 1],
        T.InterpolateDiscrete,
      ),
      new T.ColorKeyframeTrack(
        "child.material.color",
        times,
        times.flatMap((t) => [t / 2, 1 - t / 2, 0.5]),
      ),
      new T.BooleanKeyframeTrack("child.visible", [0, 1, 2], [true, false, true]),
      new T.StringKeyframeTrack("child.name", [0, 1], ["child", "child"]),
      new T.NumberKeyframeTrack("child.morphTargetInfluences[0]", [0, 2], [0, 1]),
    ];
    const clip = new T.AnimationClip("move", -1, tracks);
    const second = new T.AnimationClip("turn", 3, [
      new T.QuaternionKeyframeTrack(
        ".quaternion",
        [0, 1.5, 3],
        [0, 0, 0, 1, 0, 0.7071, 0, 0.7071, 0, 1, 0, 0],
      ),
      new T.VectorKeyframeTrack(".position", [0, 3], [0, 0, 0, 5, 5, 5]),
    ]);
    const mixer = new T.AnimationMixer(root);
    const events: string[] = [];
    mixer.addEventListener("loop", (event: Three) =>
      events.push(`loop ${event.action.getClip().name}`),
    );
    mixer.addEventListener("finished", (event: Three) =>
      events.push(`finished ${event.action.getClip().name}`),
    );
    const a = mixer.clipAction(clip).setLoop(T.LoopPingPong, 3).play();
    const b = mixer.clipAction(second).setLoop(T.LoopOnce, 1);
    b.clampWhenFinished = true;
    const out: unknown[] = [];
    for (let frame = 0; frame < 160; frame++) {
      if (frame === 20) b.play().crossFadeFrom(a, 0.5, true);
      if (frame === 60) a.reset().setEffectiveTimeScale(-1.5).fadeIn(0.3).play();
      if (frame === 90) a.halt(0.4);
      if (frame === 110) mixer.setTime(0.3);
      if (frame === 130)
        b.reset()
          .startAt(mixer.time + 0.1)
          .setDuration(1)
          .play();
      mixer.update(0.04 + (frame % 3) * 0.01);
      if (frame % 4 === 0) {
        out.push(
          root.position.toArray(),
          root.quaternion.toArray(),
          child.scale.toArray(),
          child.material.opacity,
          child.material.color.toArray(),
          child.visible,
          a.time,
          b.time,
          a.getEffectiveWeight(),
          b.isRunning(),
        );
      }
    }
    out.push(events);
    const trimmed = clip.clone().trim().optimize().resetDuration();
    out.push(
      trimmed.duration,
      trimmed.tracks.map((track: Three) => [track.name, track.times.length, sum(track.values)]),
      trimmed.validate(),
    );
    out.push(
      T.AnimationClip.parse(JSON.parse(JSON.stringify(T.AnimationClip.toJSON(clip)))).tracks.length,
    );
    const sub = T.AnimationUtils.subclip(clip, "sub", 10, 40, 30);
    out.push(
      sub.duration,
      sub.tracks.map((track: Three) => Array.from(track.times)),
    );
    const additive = T.AnimationUtils.makeClipAdditive(second.clone(), 0, second, 30);
    out.push(additive.tracks.map((track: Three) => sum(track.values)));
    out.push(
      T.AnimationUtils.getKeyframeOrder([3, 1, 2, 0.5]),
      T.AnimationUtils.sortedArray([1, 2, 3, 4, 5, 6], 2, [2, 0, 1]),
    );
    for (const Interpolant of [
      T.LinearInterpolant,
      T.DiscreteInterpolant,
      T.CubicInterpolant,
      T.QuaternionLinearInterpolant,
    ]) {
      const size = Interpolant === T.QuaternionLinearInterpolant ? 4 : 2;
      const values = Array.from({ length: 5 * size }, (_unused, index) => Math.sin(index));
      const interpolant = new Interpolant([0, 1, 2, 3, 4], values, size);
      for (const t of [-1, 0, 0.3, 1, 2.6, 3.99, 4, 9, 0.1])
        out.push(Array.from(interpolant.evaluate(t)));
    }
    out.push(
      T.PropertyBinding.parseTrackName("Armature/Hips.bones[Spine].quaternion[2]"),
      T.PropertyBinding.sanitizeNodeName("a b.c[1]/d:e"),
    );
    return out;
  });

  await step("skinning", () => {
    const bones: Three[] = [];
    let previous: Three = null;
    for (let index = 0; index < 6; index++) {
      const bone = new T.Bone();
      bone.name = `bone-${index}`;
      bone.position.y = index === 0 ? 0 : 1;
      if (previous) previous.add(bone);
      bones.push(bone);
      previous = bone;
    }
    const geometry = new T.CylinderGeometry(0.5, 0.5, 5, 6, 10);
    const position = geometry.attributes.position;
    const indices: number[] = [];
    const weights: number[] = [];
    for (let index = 0; index < position.count; index++) {
      const y = position.getY(index) + 2.5;
      const bone = Math.min(4, Math.floor(y));
      indices.push(bone, bone + 1, 0, 0);
      weights.push(1 - (y - bone), y - bone, 0, 0);
    }
    geometry.setAttribute("skinIndex", new T.Uint16BufferAttribute(indices, 4));
    geometry.setAttribute("skinWeight", new T.Float32BufferAttribute(weights, 4));
    const mesh = new T.SkinnedMesh(geometry, new T.MeshStandardMaterial());
    const skeleton = new T.Skeleton(bones);
    mesh.add(bones[0]);
    mesh.bind(skeleton);
    mesh.normalizeSkinWeights();
    const out: unknown[] = [];
    for (let frame = 0; frame < 12; frame++) {
      for (const bone of bones) bone.rotation.z = Math.sin(frame * 0.3 + bone.position.y) * 0.3;
      mesh.updateMatrixWorld(true);
      skeleton.update();
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      const moved = new T.Vector3().fromBufferAttribute(position, frame * 5);
      mesh.applyBoneTransform(frame * 5, moved);
      out.push(
        sum(skeleton.boneMatrices),
        moved.toArray(),
        mesh.boundingSphere.radius,
        mesh.boundingBox.max.toArray(),
      );
    }
    const hits = new T.Raycaster(new T.Vector3(3, 1, 0), new T.Vector3(-1, 0, 0)).intersectObject(
      mesh,
    );
    out.push(
      hits.map((hit: Three) => [hit.distance, hit.faceIndex]),
      skeleton.getBoneByName("bone-3").name,
      skeleton.clone().bones.length,
      Object.keys(skeleton.toJSON()),
    );
    skeleton.pose();
    skeleton.calculateInverses();
    out.push(skeleton.boneInverses.map((inverse: Three) => inverse.elements));
    return out;
  });

  await step("attributes and utilities", () => {
    const out: unknown[] = [];
    const normalized = new T.BufferAttribute(
      new Int16Array([32767, -32768, 0, 16384, -16384, 100]),
      3,
      true,
    );
    out.push(
      normalized.getX(0),
      normalized.getY(0),
      normalized.getZ(1),
      normalized.setXYZ(1, 0.5, -0.5, 0.25).array,
    );
    const attribute = new T.Float32BufferAttribute(Array.from({ length: 36 }, r), 3);
    attribute
      .applyMatrix4(matrix())
      .applyNormalMatrix(new T.Matrix3().getNormalMatrix(matrix()))
      .transformDirection(matrix());
    out.push(
      attribute.array,
      attribute.clone().copyAt(0, attribute, 5).array,
      attribute.toJSON().type,
    );
    const interleaved = new T.InterleavedBuffer(new Float32Array(Array.from({ length: 40 }, r)), 8);
    const position = new T.InterleavedBufferAttribute(interleaved, 3, 0);
    const uv = new T.InterleavedBufferAttribute(interleaved, 2, 6);
    position.applyMatrix4(matrix());
    out.push(
      position.getX(2),
      uv.getY(3),
      uv.setXY(1, 0.25, 0.75).data.array,
      position.clone().array,
    );
    for (const value of [0, -0, 1, -1, 0.1, 65504, 1e-8, Infinity, 1 / 3, 123.456]) {
      const half = T.DataUtils.toHalfFloat(Math.min(value, 65504));
      out.push(half, T.DataUtils.fromHalfFloat(half));
    }
    const M = T.MathUtils;
    for (let index = 0; index < 30; index++) {
      const x = r() * 10;
      out.push(
        M.clamp(x, -2, 3),
        M.euclideanModulo(x, 3),
        M.mapLinear(x, -10, 10, 0, 1),
        M.inverseLerp(-3, 7, x),
        M.lerp(1, 5, x),
        M.damp(1, 5, 2, Math.abs(x) / 10),
        M.pingpong(x, 4),
        M.smoothstep(x, -1, 1),
        M.smootherstep(x, -1, 1),
        M.degToRad(x),
        M.radToDeg(x),
        M.isPowerOfTwo(index),
        M.ceilPowerOfTwo(index + 1),
        M.floorPowerOfTwo(index + 1),
        M.seededRandom(index),
        M.randInt(1, 9),
        M.randFloat(1, 2),
        M.randFloatSpread(4),
        M.generateUUID(),
        M.denormalize(100, new Int8Array(1)),
        M.normalize(0.5, new Uint16Array(1)),
      );
    }
    const q = new T.Quaternion();
    M.setQuaternionFromProperEuler(q, 0.3, 0.5, 0.7, "ZXZ");
    out.push(q.toArray());
    const harmonics = new T.SphericalHarmonics3();
    harmonics.coefficients.forEach((coefficient: Three) => coefficient.copy(vector()));
    out.push(
      harmonics.getAt(unit(), new T.Vector3()).toArray(),
      harmonics.getIrradianceAt(unit(), new T.Vector3()).toArray(),
      harmonics.clone().lerp(new T.SphericalHarmonics3(), 0.5).toArray(),
    );
    const basis: number[] = [];
    T.SphericalHarmonics3.getBasisAt(unit(), basis);
    out.push(basis);
    const texture = new T.DataTexture(
      new Uint8Array(16 * 4).map((_unused, index) => index),
      4,
      4,
    );
    texture.offset.set(0.1, 0.2);
    texture.repeat.set(2, 3);
    texture.rotation = 0.4;
    texture.center.set(0.5, 0.5);
    texture.updateMatrix();
    out.push(
      texture.matrix.elements,
      texture.transformUv(new T.Vector2(0.3, 0.8)).toArray(),
      texture.clone().repeat.toArray(),
    );
    const material = new T.MeshPhysicalMaterial({
      color: 0x123456,
      roughness: 0.3,
      metalness: 0.7,
      clearcoat: 0.5,
      transmission: 0.2,
      map: texture,
      sheen: 0.4,
      iridescence: 0.3,
    });
    const meta = { textures: {}, images: {} };
    out.push(
      Object.keys(material.toJSON(meta)).sort(),
      material.clone().clearcoat,
      Object.keys(material.defines),
    );
    return out;
  });

  await step("uniforms and loaders", () => {
    // The WebGPU build has no shader materials.
    if (!T.UniformsUtils || !T.ShaderMaterial) return "not in this build";
    const out: unknown[] = [];
    const shader = new T.ShaderMaterial({
      uniforms: {
        a: { value: new T.Vector3(1, 2, 3) },
        b: { value: [new T.Color(1, 0, 0), new T.Vector2(1, 2)] },
        c: { value: new T.Matrix4() },
      },
    });
    const merged = T.UniformsUtils.merge([shader.uniforms, { d: { value: new T.Vector2(4, 5) } }]);
    out.push(
      Object.keys(merged),
      merged.a.value.toArray(),
      merged.a.value === shader.uniforms.a.value,
      shader.clone().uniforms.b.value[0].toArray(),
    );
    const loaded = new T.MaterialLoader().parse(
      JSON.parse(
        JSON.stringify(
          new T.MeshStandardMaterial({
            color: 0xff8800,
            emissive: 0x112233,
            roughness: 0.2,
            transparent: true,
            opacity: 0.5,
          }).toJSON(),
        ),
      ),
    );
    out.push(loaded.type, loaded.color.getHex(), loaded.emissive.getHex(), loaded.opacity);
    return out;
  });

  await step("events", () => {
    const out: unknown[] = [];
    const dispatcher = new T.EventDispatcher();
    const heard: string[] = [];
    const listener = (event: Three) => heard.push(`${event.type}:${event.detail}`);
    dispatcher.addEventListener("ping", listener);
    dispatcher.addEventListener("ping", (event: Three) => heard.push(`second:${event.detail}`));
    dispatcher.dispatchEvent({ type: "ping", detail: 1 });
    dispatcher.removeEventListener("ping", listener);
    dispatcher.dispatchEvent({ type: "ping", detail: 2 });
    out.push(heard, dispatcher.hasEventListener("ping", listener));
    return out;
  });

  await step("cameras", () => {
    const out: unknown[] = [];
    const camera = new T.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    camera.setFocalLength(35);
    camera.setViewOffset(1920, 1080, 100, 50, 800, 600);
    camera.zoom = 1.3;
    camera.updateProjectionMatrix();
    const min = new T.Vector2();
    const max = new T.Vector2();
    camera.getViewBounds(10, min, max);
    out.push(
      camera.projectionMatrix.elements,
      camera.getEffectiveFOV(),
      camera.getFilmWidth(),
      camera.getFocalLength(),
      min.toArray(),
      max.toArray(),
      camera.getViewSize(5, new T.Vector2()).toArray(),
    );
    camera.clearViewOffset();
    out.push(camera.projectionMatrix.elements, Object.keys(camera.toJSON().object).sort());
    const ortho = new T.OrthographicCamera(-4, 4, 3, -3, 0.5, 80);
    ortho.zoom = 2;
    ortho.setViewOffset(800, 600, 10, 20, 400, 300);
    ortho.updateProjectionMatrix();
    out.push(ortho.projectionMatrix.elements, ortho.projectionMatrixInverse.elements);
    return out;
  });

  await step("stereo camera", () => {
    const out: unknown[] = [];
    const camera = new T.PerspectiveCamera(45, 16 / 9, 0.1, 200);
    const stereo = new T.StereoCamera();
    camera.position.set(1, 2, 3);
    camera.updateMatrixWorld();
    stereo.update(camera);
    out.push(stereo.cameraL.projectionMatrix.elements, stereo.cameraR.matrixWorld.elements);
    return out;
  });

  await step("directional shadow", () => {
    const out: unknown[] = [];
    const sun = new T.DirectionalLight(0xffffff, 2);
    sun.position.set(5, 10, 2);
    sun.target.position.set(1, 0, -1);
    sun.updateMatrixWorld(true);
    sun.target.updateMatrixWorld(true);
    sun.shadow.updateMatrices(sun);
    out.push(
      sun.shadow.matrix.elements,
      sun.shadow.camera.matrixWorldInverse.elements,
      sun.shadow.getFrustum().planes.map((plane: Three) => plane.constant),
    );
    out.push(sun.clone().shadow.mapSize.toArray());
    return out;
  });

  await step("spot shadow", () => {
    const out: unknown[] = [];
    const spot = new T.SpotLight(0xffffff, 3, 30, 0.5, 0.2, 1.5);
    spot.position.set(-3, 6, 4);
    spot.updateMatrixWorld(true);
    spot.target.updateMatrixWorld(true);
    spot.shadow.updateMatrices(spot);
    out.push(spot.shadow.matrix.elements, spot.shadow.camera.fov, spot.power);
    return out;
  });

  await step("point light and helpers", () => {
    const out: unknown[] = [];
    const lamp = new T.PointLight(0xffaa88, 2, 20, 2);
    lamp.position.set(1, 3, -2);
    lamp.updateMatrixWorld(true);
    out.push(
      lamp.power,
      lamp.shadow.camera.fov,
      lamp.shadow.camera.far,
      Object.keys(lamp.toJSON().object).sort(),
    );
    const mesh = new T.Mesh(new T.TorusGeometry(1, 0.3, 6, 10), new T.MeshBasicMaterial());
    mesh.position.set(1, 2, 3);
    mesh.updateMatrixWorld(true);
    const helper = new T.BoxHelper(mesh, 0xffff00);
    out.push(Array.from(helper.geometry.attributes.position.array), helper.geometry.index.count);
    const boxHelper = new T.Box3Helper(new T.Box3().setFromObject(mesh));
    boxHelper.updateMatrixWorld(true);
    out.push(
      boxHelper.matrixWorld.elements,
      new T.GridHelper(4, 4).geometry.attributes.position.count,
      new T.AxesHelper(2).geometry.attributes.color.count,
    );
    const a = new T.Line3(new T.Vector3(0, 0, 0), new T.Vector3(1, 2, 3));
    const b = new T.Line3(new T.Vector3(2, -1, 0), new T.Vector3(-1, 4, 2));
    const c1 = new T.Vector3();
    const c2 = new T.Vector3();
    out.push(a.distanceSqToLine3?.(b, c1, c2) ?? null, c1.toArray(), c2.toArray());
    if (T.Matrix2)
      out.push(
        new T.Matrix2().fromArray([1, 2, 3, 4, 5, 6], 1).elements,
        new T.Matrix2().identity().elements,
      );
    const camera = new T.PerspectiveCamera(50, 1.5, 0.5, 40);
    camera.updateMatrixWorld();
    const frustum = new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
    out.push(
      frustum.clone().planes.map((plane: Three) => [plane.normal.toArray(), plane.constant]),
    );
    out.push(describe(new T.WireframeGeometry(new T.SphereGeometry(1, 6, 4).toNonIndexed())));
    return out;
  });

  await step("other lights and fog", () => {
    const out: unknown[] = [];
    const hemisphere = new T.HemisphereLight(0x88aaff, 0x443322, 0.7);
    const probe = new T.LightProbe();
    probe.sh.coefficients[0].set(1, 2, 3);
    out.push(Object.keys(hemisphere.toJSON().object).sort(), probe.toJSON().object.sh.length);
    const fog = new T.FogExp2(0x334455, 0.02);
    out.push(fog.toJSON(), new T.Fog(0x112233, 1, 50).clone().toJSON());
    return out;
  });
}

/** Parts that only the WebGPU build has: the node system behind TSL. */
export async function nodeWorkload(T: Three, step: Step): Promise<void> {
  const t = T.TSL;
  await step("node graphs", () => {
    const out: unknown[] = [];
    const amount = t.uniform(0.5);
    const tint = t.uniform(new T.Color(0x3366ff));
    const wave = t.sin(t.positionLocal.y.mul(4).add(t.time)).mul(amount);
    const colour = t
      .mix(tint, t.vec3(1, 0.5, 0.2), wave.clamp(0, 1))
      .add(t.normalLocal.abs().mul(0.1));
    const shaped = t.Fn(([p, k]: Three[]) => {
      const q = p.mul(k).toVar();
      t.If(q.x.greaterThan(1), () => {
        q.assign(q.sub(1));
      }).Else(() => {
        q.addAssign(0.25);
      });
      t.Loop(3, ({ i }: Three) => {
        q.mulAssign(t.float(i).add(1));
      });
      return q.length();
    });
    const graphs: Record<string, Three> = {
      wave,
      colour,
      shaped: shaped(t.positionLocal, t.float(2)),
      swizzle: t.vec4(1, 2, 3, 4).zyx.mul(t.vec3(2)).xy.add(t.vec2(0.5)),
      matrix: t.mat3(1, 0, 0, 0, 1, 0, 0, 0, 1).mul(t.vec3(1, 2, 3)),
      select: t.select(t.float(1).lessThan(amount), t.vec3(1), t.vec3(0)),
      noise: t.mx_noise_float ? t.mx_noise_float(t.positionWorld.mul(3)) : t.float(0),
      uv: t.texture(new T.DataTexture(new Uint8Array(4), 1, 1), t.uv().mul(2)).rgb.pow(2.2),
      array: t.uniformArray([new T.Vector3(1, 2, 3), new T.Vector3(4, 5, 6)]).element(1),
      convert: t.float(3).toVec3().toVec4().w.oneMinus().saturate(),
    };
    for (const name of Object.keys(graphs)) {
      const types: string[] = [];
      graphs[name].traverse((node: Three) => types.push(node.type));
      out.push(
        name,
        types.length,
        [...new Set(types)].sort(),
        graphs[name].getNodeType?.name ?? null,
      );
    }
    return out;
  });

  await step("node materials", () => {
    const out: unknown[] = [];
    const material = new T.MeshStandardNodeMaterial({ roughness: 0.4 });
    material.colorNode = t.color(0xff8844).mul(t.uv().x);
    material.positionNode = t.positionLocal.add(t.normalLocal.mul(t.sin(t.time).mul(0.1)));
    material.emissiveNode = t.vec3(0.1, 0.2, 0.3);
    const copy = material.clone();
    out.push(
      copy.type,
      copy.roughness,
      copy.colorNode === material.colorNode,
      Object.keys(material)
        .filter((key) => key.endsWith("Node"))
        .sort(),
    );
    const meta = { textures: {}, images: {}, nodes: {} };
    const json = material.toJSON(meta);
    out.push(Object.keys(json).sort(), Object.keys(meta.nodes).length);
    for (const Material of [
      T.MeshBasicNodeMaterial,
      T.MeshPhysicalNodeMaterial,
      T.PointsNodeMaterial,
      T.SpriteNodeMaterial,
      T.LineBasicNodeMaterial,
    ]) {
      if (!Material) continue;
      const made = new Material();
      out.push(made.type, made.clone().type, made.customProgramCacheKey().length > 0);
    }
    const storage = new T.StorageInstancedBufferAttribute(8, 3);
    out.push(storage.count, storage.itemSize, storage.array.length);
    return out;
  });

  await step("render lists and bundles", () => {
    const out: unknown[] = [];
    const group = T.BundleGroup ? new T.BundleGroup() : null;
    const quad = T.QuadMesh ? new T.QuadMesh(new T.MeshBasicNodeMaterial()) : null;
    out.push(group?.isBundleGroup ?? null, quad?.geometry.attributes.position.count ?? null);
    const lights = [
      new T.DirectionalLight(),
      new T.PointLight(),
      new T.SpotLight(),
      new T.HemisphereLight(),
    ];
    const node = t.lights(lights);
    out.push(node.type, node.getLights?.().length ?? null);
    const clipping = T.ClippingGroup ? new T.ClippingGroup() : null;
    if (clipping) {
      clipping.clippingPlanes = [new T.Plane(new T.Vector3(0, 1, 0), 1)];
      out.push(clipping.isClippingGroup, clipping.clippingPlanes.length);
    }
    return out;
  });
}
