import type { Expression } from "./ast/index.ts";
import {
  fromTypeScriptArrayKernel,
  fromTypeScriptKernel,
  type ArrayKernel,
  type KernelLocal,
  type KernelStatement,
  type KernelUpdate,
} from "./ast/from-typescript.ts";

const arithmetic = new Set(["+", "-", "*", "/", "%"]);
const comparisons = new Set(["<", "<=", ">", ">=", "===", "!=="]);
const reserved = new Set(["globalThis", "arguments", "eval", "this"]);

function usableName(name: string): boolean {
  return /^[a-zA-Z_$][\w$]*$/.test(name) && !reserved.has(name);
}

function numeric(expression: Expression, visible: ReadonlySet<string>): boolean {
  switch (expression.kind) {
    case "NumericLiteral":
      return true;
    case "Identifier":
      return visible.has(expression.text);
    case "ParenthesizedExpression":
      return numeric(expression.expression, visible);
    case "PrefixUnaryExpression":
      return (
        (expression.operator === "+" || expression.operator === "-") &&
        numeric(expression.operand, visible)
      );
    case "BinaryExpression":
      return (
        arithmetic.has(expression.operator) &&
        numeric(expression.left, visible) &&
        numeric(expression.right, visible)
      );
    default:
      return false;
  }
}

function loopCondition(expression: Expression, visible: ReadonlySet<string>): boolean {
  if (expression.kind === "ParenthesizedExpression")
    return loopCondition(expression.expression, visible);
  return (
    expression.kind === "BinaryExpression" &&
    comparisons.has(expression.operator) &&
    numeric(expression.left, visible) &&
    numeric(expression.right, visible)
  );
}

function validUpdate(update: KernelUpdate, visible: ReadonlySet<string>): boolean {
  return visible.has(update.name) && (!update.value || numeric(update.value, visible));
}

/** Prove that a numeric-entry guard is enough to run this function in a typed SHUnit. */
export function typedKernel(
  node: import("typescript").FunctionDeclaration,
): { name: string; params: string[] } | ArrayKernel | undefined {
  const kernel = fromTypeScriptKernel(node);
  if (!kernel) return fromTypeScriptArrayKernel(node, usableName);
  if (!usableName(kernel.name)) return;
  // Keep declarations unique across the whole kernel. In particular, a future
  // lexical declaration must not shadow a previously proved read.
  const declared = new Set([kernel.name]);
  const constants = new Set<string>();

  function declare(name: string, visible: Set<string>): boolean {
    if (!usableName(name) || declared.has(name)) return false;
    declared.add(name);
    visible.add(name);
    return true;
  }

  function local(binding: KernelLocal, visible: Set<string>): boolean {
    if (binding.constant) constants.add(binding.name);
    return numeric(binding.initial, visible) && declare(binding.name, visible);
  }

  function accepts(statement: KernelStatement, visible: Set<string>): boolean {
    switch (statement.kind) {
      case "local":
        return local(statement.local, visible);
      case "update":
        return !constants.has(statement.update.name) && validUpdate(statement.update, visible);
      case "block": {
        const block = new Set(visible);
        return statement.statements.every((child) => accepts(child, block));
      }
      case "for": {
        const loop = new Set(visible);
        return (
          !statement.local.constant &&
          local(statement.local, loop) &&
          loopCondition(statement.condition, loop) &&
          statement.step.name === statement.local.name &&
          validUpdate(statement.step, loop) &&
          accepts(statement.body, loop)
        );
      }
    }
  }

  const visible = new Set<string>();
  if (
    !kernel.params.every((name) => declare(name, visible)) ||
    !kernel.statements.every((statement) => accepts(statement, visible)) ||
    !numeric(kernel.result, visible)
  )
    return;
  return { name: kernel.name, params: kernel.params };
}
