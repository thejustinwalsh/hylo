# Optimizer pipeline

The host passes a source string and a filename to `transform`. The TypeScript oracle provides the program, source file and checker. Lowering records the module graph and the nodes excluded from transforms. Each pass can record decisions and proof evidence. TypeScript emits JavaScript and an out-of-band source map.

The default pass is identity. Explicit passes run once unless the caller selects a fixpoint. In fixpoint mode each round consumes the last round’s output. Source maps currently describe the last round. Use one round when tracing locations back to the original source.

The core includes an optional executable IR frontend. Its declarations, guarded paths and tests describe an experimental native target. They do not establish complete language support. The frontend shares the optimizer’s analysis and TypeScript oracle.
