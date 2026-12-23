import { measureInterpreterGc } from "./interpreter-gc.mjs";
import { variants, expected, count, workload, digests } from "./reuse-workload.mjs";
measureInterpreterGc({
  variants,
  expected,
  invocation: `run(${count})`,
  workload,
  digests,
});
