import { measureInterpreterGc } from "./interpreter-gc.mjs";
import {
  variants,
  expected,
  count,
  iterations,
  objectConstructions,
  digests,
} from "./vector-workload.mjs";
measureInterpreterGc({
  variants,
  expected,
  invocation: "runSimdVec4f()",
  workload: { count, iterations, objectConstructions, expected },
  digests,
});
