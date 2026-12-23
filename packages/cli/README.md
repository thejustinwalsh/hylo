# TypeScript to native

The CLI lowers a TypeScript entry to executable JSON, compiles it through LLVM and links the Zig runtime. It reports one integer result.

## Run a program

Use trusted inputs. Install Bun 1.3.14, Node 26.9.0 and the [native toolchain](../../native/README.md). From the checkout root, run

```sh
bun run bootstrap
bun run native-run --entry packages/cli/examples/squares.ts
```

[The example](examples/squares.ts) sums the squares from 1 to 5. Its last line reads `[native-run] result=55 expected=55 reference=node`. The CLI prints paths to the frontend JSON and native executable in `.reports/native/`.

## Commands

| Command           | Behavior                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------- |
| `native-build`    | Reads the source and links the executable without evaluating the input or launching the resulting program. |
| `native-run`      | Evaluates the reference in Node, builds the program, executes it and exits with an error on a mismatch.    |
| `test:native-cli` | Checks compile-only output, Node parity and a forced mismatch.                                             |

Both build and run take `--entry file.ts`. Choose a zero-argument function with `--entry-name` (default `main`) and a destination with `--native-out-dir`. Use distinct directories for concurrent builds or sources with the same basename.

For automatic comparison, export the function and use TypeScript syntax that Node can strip. Supply `--native-expected` with an integer to skip the Node execution. Use `--native-expected=-5` for a negative value. Build-only JSON stores zero as placeholder metadata unless you supply an expected value. The build command never checks that value.

## Scope

The [frontend](src/native.ts) calls Hylo's public transform API and passes the program to [p1-inkwell-build](../../native/compiler/src/main.rs). The [Node reference](src/reference.ts) and generated binary each have a 45-second execution limit.

Use synchronous, deterministic functions returning safe integers. This interface discards fractional results in the native backend and cannot distinguish negative zero. Comparing a return value leaves other effects unchecked. Unsupported language features can still fail during lowering or native compilation.
