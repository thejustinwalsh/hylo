// M12 — materialize lazy TSL shader-function accessors so the general emitter can walk them.
//
// Derived accessors (positionWorld, normalView, cameraPosition, reflectVector, …) don't hold
// their computation in the node tree; it lives in a shader-function (`ShaderNodeInternal.jsFunc`)
// behind a `ShaderCallNodeInternal` wrapper, and only becomes concrete when three.js builds the
// node with a NodeBuilder. node.traverse()/getChildren() therefore can't see it.
//
// The unlock (investigated): the jsFunc takes a small, stub-able builder — NOT a renderer — so
// we can run it ourselves. `materialize(root)` returns a RawNode adapter (the shape capture-ir.ts
// reads) that expands each ShaderCall wrapper by invoking its jsFunc with a minimal builder and
// recursing into the concrete result. positionWorld then resolves to `modelWorldMatrix *
// positionLocal.xyz`, fully traversable. Memoized per shaderNode (jsFuncs are shared / recursive).
//
// Normal family fix (investigated): normalView and friends involve parameterized Fn calls —
// transformNormalToView([normalLocal], builder). three.js ShaderCallNodeInternal stores rawInputs
// on the call node and calls jsFunc(getProxyParameters(rawInputs), secureBuilder). Our expand()
// previously always called jsFunc(builder), which passed builder as the inputs array — the Fn
// destructuring ([normal]) then threw "not iterable". The fix: detect parameterized calls
// (jsFunc.length > 1 or non-empty rawInputs), wrap rawInputs in a minimal iterable proxy, and
// pass (inputsProxy, builder). The builder proxy also now exposes Symbol.iterator (three.js wraps
// it in a "secureNodeBuilder" that yields undefined — some internal checks use spread/iteration
// on the builder object itself). Parameterized calls memoize by call.id rather than shaderNode
// because each call has distinct rawInputs; once() calls still memoize by shaderNode.
import type { RawNode } from "./capture-ir.ts";

interface ThreeNode {
  readonly id: number;
  readonly type: string;
  getChildren?: () => Iterable<ThreeNode>;
  readonly node?: ThreeNode; // VarNode/SplitNode wrap a single child here
  readonly shaderNode?: { jsFunc: (...args: unknown[]) => ThreeNode; subBuilds?: string[] | null };
  readonly rawInputs?: unknown[] | null; // ShaderCallNodeInternal carries the call-site inputs
  [k: string]: unknown;
}

function isShaderCall(n: ThreeNode | undefined): n is ThreeNode {
  return !!n && (n as { constructor?: { name?: string } }).constructor?.name === "ShaderCallNodeInternal";
}

/**
 * Build a minimal iterable proxy of rawInputs matching three.js's getProxyParameters() shape.
 * The Fn destructuring `([normal], builder)` needs the first argument to be iterable, and
 * numeric property accesses on it must yield the corresponding input node.
 */
function makeInputsProxy(rawInputs: unknown[]): unknown {
  let index = 0;
  return new Proxy(rawInputs, {
    get(target: unknown[], property, receiver) {
      if (property === "length") return rawInputs.length;
      if (property === Symbol.iterator) {
        return function* () {
          for (const n of rawInputs) yield n;
        };
      }
      // Positional access: advance a sequential index for each unnamed lookup (mirrors
      // three.js getProxyParameters behavior for node-array inputs).
      if (
        rawInputs.length > 0 &&
        rawInputs[0] !== null &&
        typeof rawInputs[0] === "object" &&
        "id" in (rawInputs[0] as object) &&
        (rawInputs as Record<PropertyKey, unknown>)[property] === undefined
      ) {
        return rawInputs[index++];
      }
      return Reflect.get(target, property, receiver);
    },
  });
}

/**
 * The minimal builder surface the built-in accessor jsFuncs read (investigated: all built-in
 * accessors take this plain-jsFunc path, never the renderer-backed buildFunctionNode path).
 * A Proxy backstop returns a permissive no-op for anything unanticipated so an unusual accessor
 * degrades to "could not materialize" (caught upstream) rather than crashing the capture.
 *
 * Symbol.iterator is exposed so the proxy matches three.js's "secureNodeBuilder" contract —
 * some Fn bodies spread or iterate the builder object when checking for camera sub-arrays.
 */
function makeBuilder(tsl?: Record<string, unknown>): unknown {
  const base: Record<string, unknown> = {
    subBuildFn: null,
    shaderStage: "fragment",
    camera: { isArrayCamera: false, cameras: [] },
    material: { vertexNode: null, side: 0 },
    geometry: { hasAttribute: () => true },
    getSubBuildProperty(property = "", node: unknown = null) {
      const sub = node !== null ? null : (base.subBuildFn as string | null);
      return sub ? (property ? `${sub}_${property}` : sub) : property;
    },
    isFlatShading: () => false,
    getNodeProperties: () => ({ outputNode: null }),
    getClosestSubBuild: () => null,
  };
  // context.setupPositionView / setupNormal: positionView and normalView dispatch here. With the
  // TSL module in hand we return the canonical geometry expressions (view position = modelView *
  // positionLocal; view normal = the geometry normal), which decompose to concrete nodes the
  // emitter handles. Without TSL, leave them undefined so those accessors degrade to runtime.
  const t = tsl;
  base.context = t
    ? {
        setupPositionView: () => (t.modelViewMatrix as { mul: (n: unknown) => { xyz: unknown } }).mul(t.positionLocal).xyz,
        setupNormal: () => t.normalViewGeometry ?? t.normalLocal,
        // Clip-space position = projection · modelView · positionLocal (three.js default).
        setupModelViewProjection: () =>
          (t.cameraProjectionMatrix as { mul: (n: unknown) => { mul: (m: unknown) => unknown } })
            .mul(t.modelViewMatrix)
            .mul(t.positionLocal),
      }
    : {};
  return new Proxy(base, {
    get(target, prop) {
      if (prop === Symbol.iterator) {
        // Mirror three.js secureNodeBuilder: yield undefined once so spread/destructure works.
        return function* () {
          yield undefined;
        };
      }
      if (typeof prop === "symbol") return undefined;
      if (prop in target) return target[prop];
      // Unknown access: a permissive no-op function/value so the jsFunc can proceed or bail.
      return () => undefined;
    },
  });
}

/** Wrap a three.js node as a RawNode, materializing ShaderCall wrappers it (transitively) holds. */
export function materialize(root: ThreeNode, tsl?: Record<string, unknown>): RawNode {
  const builder = makeBuilder(tsl);
  // once()-Fn calls share a ShaderNodeInternal across call sites — memoize by shaderNode.
  // Parameterized Fn calls (e.g. transformNormalToView(normalLocal)) are unique per call site
  // because rawInputs differ — memoize by call.id instead.
  const onceMemo = new Map<object, ThreeNode>(); // shaderNode -> materialized result
  const callMemo = new Map<number, ThreeNode>(); // call.id -> materialized result (parameterized)
  const inProgress = new Set<object>(); // recursion guard (a jsFunc that re-enters itself)
  const adapted = new Map<ThreeNode, RawNode>();

  // Run a ShaderCall wrapper's jsFunc once; memoize so shared/recursive nodes expand once.
  // Parameterized Fns (jsFunc.length > 1, or rawInputs non-empty) receive an inputs proxy as
  // the first argument; once()-style no-param Fns receive just the builder.
  // Resilient: anything that throws is returned unchanged as an opaque wrapper — the composer
  // refuses to lower unknown node types, keeping the shader on the runtime path (never wrong).
  const expand = (call: ThreeNode): ThreeNode => {
    const sn = call.shaderNode!;
    const rawInputs = call.rawInputs;
    const isParameterized =
      sn.jsFunc.length > 1 || (Array.isArray(rawInputs) && rawInputs.length > 0);

    if (isParameterized) {
      // Each parameterized call is distinct (rawInputs differ); memoize by call identity.
      const cached = callMemo.get(call.id);
      if (cached) return cached;
      if (inProgress.has(call)) return call; // re-entrant call — break cycle, degrade safely
      inProgress.add(call);
      try {
        const inputs = makeInputsProxy(rawInputs ?? []);
        const result = sn.jsFunc(inputs, builder);
        callMemo.set(call.id, result);
        return result;
      } catch (e) {
        if (process.env.HYLO_MAT_DEBUG) console.error(`[expand parameterized #${call.id}]`, (e as Error).message);
        callMemo.set(call.id, call); // unmaterializable; stays an opaque wrapper
        return call;
      } finally {
        inProgress.delete(call);
      }
    }

    // once()-style no-param Fn: shaderNode is shared across call sites, memoize by it.
    const cached = onceMemo.get(sn);
    if (cached) return cached;
    if (inProgress.has(sn)) return call; // re-entrant accessor — break the cycle, degrade safely
    inProgress.add(sn);
    try {
      const result = sn.jsFunc(builder);
      onceMemo.set(sn, result);
      return result;
    } catch (e) {
      if (process.env.HYLO_MAT_DEBUG) console.error(`[expand once #${call.id}]`, (e as Error).message);
      onceMemo.set(sn, call); // mark as unmaterializable; stays an opaque wrapper
      return call;
    } finally {
      inProgress.delete(sn);
    }
  };

  // A small set of nodes hide their computation behind a setup({ camera, … }) method rather than a
  // ShaderCall wrapper (ViewportDepthNode: the perspective/linear depth conversion). Running setup
  // with a minimal camera stub yields the concrete arithmetic graph (depth-texture sample, camera
  // near/far uniforms, viewZ conversions) the emitter already handles.
  const setupMemo = new Map<number, ThreeNode>();
  const runSetup = (n: ThreeNode): ThreeNode => {
    const cached = setupMemo.get(n.id);
    if (cached) return cached;
    try {
      const r = (n as { setup: (b: unknown) => ThreeNode }).setup({ camera: { isPerspectiveCamera: true } });
      const result = r && r !== n ? r : n;
      setupMemo.set(n.id, result);
      return result;
    } catch (e) {
      if (process.env.HYLO_MAT_DEBUG) console.error(`[setup #${n.id}]`, (e as Error).message);
      setupMemo.set(n.id, n);
      return n;
    }
  };

  // Resolve a node to its concrete form (expand if it's a ShaderCall wrapper, or run setup for the
  // setup-backed nodes). If expansion failed (returned itself), stop — captured as-is (unknown leaf).
  const concrete = (n: ThreeNode): ThreeNode => {
    if (isShaderCall(n)) {
      const e = expand(n);
      return e === n ? n : concrete(e);
    }
    if ((n as { isViewportDepthNode?: boolean }).isViewportDepthNode && typeof (n as { setup?: unknown }).setup === "function") {
      const e = runSetup(n);
      return e === n ? n : concrete(e);
    }
    return n;
  };

  const adapt = (n0: ThreeNode): RawNode => {
    const n = concrete(n0);
    // A wrapper that failed to materialize: capture it as an unknown leaf so the composer
    // rejects the shader (runtime path) rather than walking into the lazy internals.
    if (isShaderCall(n)) {
      return { id: n.id, type: "ShaderCallNodeInternal", getChildren: () => [] };
    }
    const hit = adapted.get(n);
    if (hit) return hit;
    const raw: RawNode = {
      id: n.id,
      type: n.type,
      method: n.method as string | undefined,
      op: n.op as string | undefined,
      components: n.components as string | undefined,
      nodeType: (n.nodeType as string | null | undefined) ?? undefined,
      value: n.value,
      source: typeof n.source === "string" ? n.source : undefined,
      target: typeof n.target === "string" ? n.target : undefined,
      scope: n.scope,
      conversionType: n.conversionType,
      inputType: n.inputType,
      getChildren: () => {
        const out: RawNode[] = [];
        const children = n.getChildren ? [...n.getChildren()] : [];
        for (const c of children) out.push(adapt(c));
        return out;
      },
    };
    adapted.set(n, raw);
    return raw;
  };

  return adapt(root);
}
