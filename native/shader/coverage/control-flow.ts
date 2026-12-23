// TSL structured control-flow lowerings — the irregular minority the harvest principle
// reserves for hand-written patterns. Unlike the math/operator/primitive families these are
// not single ops; they are multi-block SPIR-V structured control flow (selection / loop /
// kill), so each is a full module template. Verified at the harvested-node bar: emit → shim
// → SPIRV-Cross → assert the construct's GLSL token survived the round-trip.
//
//   Discard  → spirv.Kill inside a selection              → GLSL `discard;`
//   If       → spirv.mlir.selection + BranchConditional   → GLSL `if (...)`
//   Loop     → spirv.mlir.loop (header/body/continue/merge) → GLSL `while`/`for`
//   Switch   → spirv.mlir.selection + spirv.Switch        → GLSL `switch (...)`
//   Break    → BranchConditional to the loop merge block  → GLSL `break;`
//   Continue → BranchConditional to the loop continue block → GLSL `continue;`
//   Return   → spirv.Return inside a selection true-branch → GLSL `return;`
//
// Operands derive from uv so SPIRV-Cross can't fold the branch/loop away.
//
// Break/Continue/Return were once out of family — the loop-internal branches (break/continue)
// and the early function terminator (return) have no isolated single-op differential. They DO
// have a clean structured form: branching from a loop body straight to the loop's merge block is
// a break, branching to its continue block is a continue, and an early spirv.Return inside a
// selection is an early return. The MLIR spirv dialect accepts all three, and SPIRV-Cross
// round-trips each to its GLSL keyword — the same harvested-node bar as the rest of the family.

export interface ControlFlowDef {
  readonly token: string;
}

export const CONTROL_FLOW: Record<string, ControlFlowDef> = {
  Discard: { token: "discard" },
  If: { token: "if" },
  Loop: { token: "while" },
  Switch: { token: "switch" },
  Break: { token: "break" },
  Continue: { token: "continue" },
  Return: { token: "return" },
};

const HEADER = `spirv.module Logical GLSL450 requires #spirv.vce<v1.0, [Shader], []> {
  spirv.GlobalVariable @vUv {location = 0 : i32} : !spirv.ptr<vector<2xf32>, Input>
  spirv.GlobalVariable @fragColor {location = 0 : i32} : !spirv.ptr<vector<4xf32>, Output>
  spirv.func @main() "None" {
    %uv_addr = spirv.mlir.addressof @vUv : !spirv.ptr<vector<2xf32>, Input>
    %i0 = spirv.Constant 0 : i32
    %xp = spirv.AccessChain %uv_addr[%i0] : !spirv.ptr<vector<2xf32>, Input>, i32 -> !spirv.ptr<f32, Input>
    %x = spirv.Load "Input" %xp : f32
    %half = spirv.Constant 5.000000e-01 : f32
    %one = spirv.Constant 1.0 : f32
    %zero = spirv.Constant 0.0 : f32
    %white = spirv.CompositeConstruct %one, %one, %one, %one : (f32, f32, f32, f32) -> vector<4xf32>
    %black = spirv.CompositeConstruct %zero, %zero, %zero, %one : (f32, f32, f32, f32) -> vector<4xf32>
    %out_addr = spirv.mlir.addressof @fragColor : !spirv.ptr<vector<4xf32>, Output>`;

const FOOTER = `    spirv.Return
  }
  spirv.EntryPoint "Fragment" @main, @vUv, @fragColor
  spirv.ExecutionMode @main "OriginUpperLeft"
}
`;

const BODIES: Record<string, string> = {
  // if (uv.x > 0.5) discard; — Kill inside a selection true-branch.
  Discard: `    %c = spirv.FOrdGreaterThan %x, %half : f32
    spirv.Store "Output" %out_addr, %white : vector<4xf32>
    spirv.mlir.selection {
      spirv.BranchConditional %c, ^kill, ^merge
    ^kill:
      spirv.Kill
    ^merge:
      spirv.mlir.merge
    }`,

  // if (uv.x > 0.5) write white; else write black. — structured selection writing each branch.
  If: `    %c = spirv.FOrdGreaterThan %x, %half : f32
    spirv.mlir.selection {
      spirv.BranchConditional %c, ^t, ^f
    ^t:
      spirv.Store "Output" %out_addr, %white : vector<4xf32>
      spirv.Branch ^m
    ^f:
      spirv.Store "Output" %out_addr, %black : vector<4xf32>
      spirv.Branch ^m
    ^m:
      spirv.mlir.merge
    }`,

  // for (i = 0; i < 4; i++) {} ; output the count — a real structured loop.
  Loop: `    %i4 = spirv.Constant 4 : i32
    %i1 = spirv.Constant 1 : i32
    %iv = spirv.Variable : !spirv.ptr<i32, Function>
    spirv.Store "Function" %iv, %i0 : i32
    spirv.mlir.loop {
      spirv.Branch ^header
    ^header:
      %cur = spirv.Load "Function" %iv : i32
      %cmp = spirv.SLessThan %cur, %i4 : i32
      spirv.BranchConditional %cmp, ^body, ^lmerge
    ^body:
      %nx = spirv.IAdd %cur, %i1 : i32
      spirv.Store "Function" %iv, %nx : i32
      spirv.Branch ^continue
    ^continue:
      spirv.Branch ^header
    ^lmerge:
      spirv.mlir.merge
    }
    %fin = spirv.Load "Function" %iv : i32
    %ff = spirv.ConvertSToF %fin : i32 to f32
    %rgba = spirv.CompositeConstruct %ff, %ff, %ff, %one : (f32, f32, f32, f32) -> vector<4xf32>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>`,

  // switch (int(uv.x * 4)) { case 0: white; case 1: black; case 2: red; default: (no write) }
  // spirv.Switch inside a spirv.mlir.selection — the structured multi-target terminator.
  // SPIRV-Cross round-trips this to a GLSL `switch` statement.
  Switch: `    %four = spirv.Constant 4.0 : f32
    %red = spirv.CompositeConstruct %one, %zero, %zero, %one : (f32, f32, f32, f32) -> vector<4xf32>
    %scaled = spirv.FMul %x, %four : f32
    %sel = spirv.ConvertFToS %scaled : f32 to i32
    spirv.mlir.selection {
      spirv.Switch %sel : i32, [
        default: ^smerge,
        0: ^case0,
        1: ^case1,
        2: ^case2
      ]
    ^case0:
      spirv.Store "Output" %out_addr, %white : vector<4xf32>
      spirv.Branch ^smerge
    ^case1:
      spirv.Store "Output" %out_addr, %black : vector<4xf32>
      spirv.Branch ^smerge
    ^case2:
      spirv.Store "Output" %out_addr, %red : vector<4xf32>
      spirv.Branch ^smerge
    ^smerge:
      spirv.mlir.merge
    }`,

  // for (i = 0; i < 4; i++) { if (uv.x > 0.5) break; } — a loop body that branches straight to
  // the loop's merge block (^lmerge) is a structured break.
  Break: `    %i4 = spirv.Constant 4 : i32
    %i1 = spirv.Constant 1 : i32
    %iv = spirv.Variable : !spirv.ptr<i32, Function>
    spirv.Store "Function" %iv, %i0 : i32
    spirv.mlir.loop {
      spirv.Branch ^header
    ^header:
      %cur = spirv.Load "Function" %iv : i32
      %cmp = spirv.SLessThan %cur, %i4 : i32
      spirv.BranchConditional %cmp, ^body, ^lmerge
    ^body:
      %bc = spirv.FOrdGreaterThan %x, %half : f32
      spirv.BranchConditional %bc, ^lmerge, ^cont
    ^cont:
      %nx = spirv.IAdd %cur, %i1 : i32
      spirv.Store "Function" %iv, %nx : i32
      spirv.Branch ^continue
    ^continue:
      spirv.Branch ^header
    ^lmerge:
      spirv.mlir.merge
    }
    %fin = spirv.Load "Function" %iv : i32
    %ff = spirv.ConvertSToF %fin : i32 to f32
    %rgba = spirv.CompositeConstruct %ff, %ff, %ff, %one : (f32, f32, f32, f32) -> vector<4xf32>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>`,

  // for (i = 0; i < 4; i++) { if (uv.x > 0.5) continue; acc++; } — a body branch to the loop's
  // continue block (^continue) skips the rest of the iteration: a structured continue.
  Continue: `    %i4 = spirv.Constant 4 : i32
    %i1 = spirv.Constant 1 : i32
    %iv = spirv.Variable : !spirv.ptr<i32, Function>
    %acc = spirv.Variable : !spirv.ptr<i32, Function>
    spirv.Store "Function" %iv, %i0 : i32
    spirv.Store "Function" %acc, %i0 : i32
    spirv.mlir.loop {
      spirv.Branch ^header
    ^header:
      %cur = spirv.Load "Function" %iv : i32
      %cmp = spirv.SLessThan %cur, %i4 : i32
      spirv.BranchConditional %cmp, ^body, ^lmerge
    ^body:
      %nx = spirv.IAdd %cur, %i1 : i32
      spirv.Store "Function" %iv, %nx : i32
      %bc = spirv.FOrdGreaterThan %x, %half : f32
      spirv.BranchConditional %bc, ^continue, ^work
    ^work:
      %a = spirv.Load "Function" %acc : i32
      %na = spirv.IAdd %a, %i1 : i32
      spirv.Store "Function" %acc, %na : i32
      spirv.Branch ^continue
    ^continue:
      spirv.Branch ^header
    ^lmerge:
      spirv.mlir.merge
    }
    %fin = spirv.Load "Function" %acc : i32
    %ff = spirv.ConvertSToF %fin : i32 to f32
    %rgba = spirv.CompositeConstruct %ff, %ff, %ff, %one : (f32, f32, f32, f32) -> vector<4xf32>
    spirv.Store "Output" %out_addr, %rgba : vector<4xf32>`,

  // if (uv.x > 0.5) return; — an early spirv.Return in a selection's true-branch terminates the
  // function before the fallthrough write: a structured early return.
  Return: `    %c = spirv.FOrdGreaterThan %x, %half : f32
    spirv.Store "Output" %out_addr, %black : vector<4xf32>
    spirv.mlir.selection {
      spirv.BranchConditional %c, ^ret, ^merge
    ^ret:
      spirv.Store "Output" %out_addr, %white : vector<4xf32>
      spirv.Return
    ^merge:
      spirv.mlir.merge
    }`,
};

/** Emit a fragment-stage spirv.module exercising one structured control-flow construct. */
export function emitControlFlowFragment(name: string): string {
  const body = BODIES[name];
  if (!body) throw new Error(`no control-flow lowering for ${name}`);
  return `${HEADER}\n${body}\n${FOOTER}`;
}
