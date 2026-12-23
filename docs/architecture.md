# Optimizer pipeline

The host passes a source string and a filename to `transform`. The TypeScript oracle provides the program, source file and checker. Lowering records the module graph and the nodes excluded from transforms. Each pass can record decisions and proof evidence. TypeScript emits JavaScript and an out-of-band source map.

The low-level transform defaults to identity. The Vite and Bun adapters default to the JavaScript optimization pipeline. Pass an explicit list to select individual passes, or an empty list to perform no optimization. Passes run once unless the caller selects a fixpoint. In fixpoint mode each round consumes the last round’s output. Source maps currently describe the last round. Use one round when tracing locations back to the original source.

The core includes an optional executable IR frontend. Its declarations, guarded paths and tests describe an experimental native target. They do not establish complete language support. The frontend shares the optimizer’s analysis and TypeScript oracle.

## Bundler boundary

The Vite and Rollup plugin keeps the full module ID for callbacks and strips the query and fragment before TypeScript sees the path. Raw assets, workers and URL imports stay with their loaders. Bun reads explicit in-memory overrides before files on disk. Both plugins delegate declarations, JSX, TSX and ignored inputs to the host. The Bun loader returns JavaScript without a composed map back to TypeScript.

## Native pipeline

The TypeScript frontend lowers code into executable IR. Rust checks representations and emits LLVM IR. Zig supplies the runtime, including dynamic values and ECMAScript operations. There is no bytecode interpreter.

Use direct operations wherever the compiler can establish sound static facts. At dynamic sites keep runtime semantics. Selective basic block versioning (SBBV) places guards around eligible loops and keeps a generic path. The default budget of three limits helper versions and separately caps specialized loops in a function. This is partial coverage. A type annotation alone cannot establish the runtime value.

The project aims to reduce jitter on unmodified applications through predictable allocation, arena reuse and automatic specialization. Profile-guided optimization is optional. The research target is strict ES2025 behavior. Judge progress on real applications alongside small semantic checks. The example programs establish neither a speed advantage nor language conformance.
