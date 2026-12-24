/**
 * Cut a failing program down. A program is a tree of statements. Remove a
 * unit, a shared declaration or a statement, or put a block's statements in
 * its place, and keep the change when the program still fails the same way.
 * Repeat until no single change keeps the failure.
 */
import { checkSource, type Failure } from "./check.ts";
import { type Program, render, type Statement } from "./generator.ts";

type Edit = (program: Program) => Program | undefined;

function editStatements(
  statements: readonly Statement[],
  path: readonly number[],
  change: (list: Statement[], index: number) => void,
): Statement[] {
  const copy = [...statements];
  const [head, ...rest] = path;
  if (head === undefined) return copy;
  if (rest.length === 0) {
    change(copy, head);
    return copy;
  }
  const target = copy[head];
  if (!target?.body) return copy;
  copy[head] = { ...target, body: editStatements(target.body, rest, change) };
  return copy;
}

/** Every position in a list of statements, deepest last, as index paths. */
function paths(statements: readonly Statement[], prefix: readonly number[] = []): number[][] {
  const out: number[][] = [];
  statements.forEach((statement, index) => {
    const path = [...prefix, index];
    out.push(path);
    if (statement.body) out.push(...paths(statement.body, path));
  });
  return out;
}

function edits(program: Program): Edit[] {
  const out: Edit[] = [];
  program.units.forEach((_unit, index) => {
    out.push((p) => ({ ...p, units: p.units.filter((_u, other) => other !== index) }));
  });
  program.shared.forEach((_statement, index) => {
    out.push((p) => ({ ...p, shared: p.shared.filter((_s, other) => other !== index) }));
  });
  program.units.forEach((unit, unitIndex) => {
    const body = unit.statement.body ?? [];
    const replaceBody = (p: Program, next: Statement[]): Program => ({
      ...p,
      units: p.units.map((u, other) =>
        other === unitIndex ? { ...u, statement: { ...u.statement, body: next } } : u,
      ),
    });
    for (const path of paths(body)) {
      out.push((p) =>
        replaceBody(
          p,
          editStatements(p.units[unitIndex]!.statement.body ?? [], path, (list, index) => {
            list.splice(index, 1);
          }),
        ),
      );
      out.push((p) =>
        replaceBody(
          p,
          editStatements(p.units[unitIndex]!.statement.body ?? [], path, (list, index) => {
            const inner = list[index]?.body;
            if (inner) list.splice(index, 1, ...inner.filter((s) => !s.head.startsWith("}")));
          }),
        ),
      );
    }
  });
  return out;
}

export interface Shrunk {
  readonly program: Program;
  readonly source: string;
  readonly failure: Failure;
  /** How many candidate programs were tried. */
  readonly tried: number;
}

/**
 * Shrink `program`. `stillFails` says whether a smaller candidate keeps the
 * failure, and gives the failure it shows. The search stops after `budget`
 * candidates.
 */
export function shrinkWith(
  program: Program,
  failure: Failure,
  stillFails: (candidate: Program, source: string) => Failure | undefined,
  budget = 600,
): Shrunk {
  let best = program;
  let bestFailure = failure;
  let tried = 0;
  let progress = true;
  while (progress && tried < budget) {
    progress = false;
    const current = render(best);
    // Large cuts first: units and shared declarations come first in the list.
    for (const edit of edits(best)) {
      if (tried >= budget) break;
      const candidate = edit(best);
      if (!candidate) continue;
      const source = render(candidate);
      if (source === current) continue;
      tried++;
      const found = stillFails(candidate, source);
      if (found) {
        best = candidate;
        bestFailure = found;
        progress = true;
        break;
      }
    }
  }
  return { program: best, source: render(best), failure: bestFailure, tried };
}

/**
 * Shrink a program that fails under `failure.configuration`. A candidate
 * counts when it still runs and still differs under that configuration, in
 * the same way: a wrong trace stays a wrong trace, a crash stays a crash.
 */
export function shrink(program: Program, failure: Failure, budget = 600): Shrunk {
  const only = { only: (c: { name: string }) => c.name === failure.configuration, fuseLimit: 8 };
  const crashed = failure.actual.startsWith("optimizer threw");
  return shrinkWith(
    program,
    failure,
    (candidate, source) => {
      const found = checkSource(source, candidate.options, only).failure;
      return found && found.actual.startsWith("optimizer threw") === crashed ? found : undefined;
    },
    budget,
  );
}
