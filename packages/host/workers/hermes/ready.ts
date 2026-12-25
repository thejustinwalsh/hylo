// The first import of every worker on Hermes. The build ends a worker's bundle with a call
// of hyloWorkerReady, with the error if the script failed.
import { report } from "../scope.ts";
import { prepare, ready } from "./platform.ts";

prepare();
Object.assign(globalThis, {
  hyloWorkerReady(...errors: unknown[]) {
    for (const error of errors) report(error);
    ready();
  },
});
