# Bundler research

The Vite, Rollup and Bun adapters compile the same four-component vector workload in ordinary builds and with the default Hylo passes. The evidence records their emitted loops, code byte sizes, optimization decisions, output parity, and three pairs of timed Node processes. The Vite outputs are also measured in Node with `--jitless` using performance observer GC events over eight checked executions after two warmup executions.

The scope example builds virtual, excluded, ignored and JSX-containing files with Bun and checks their output in Node. A Rollup bundle checks preservation of a TypeScript source map and traces module IDs and compiler diagnostics. A final Bun example compares explicit empty and simplification pass lists.

Run at the repository root:

```sh
bun run bootstrap
bun scripts/research/plugin-evidence.ts
```

The script updates [reference.json](reference.json). Code sizes are unminified output bytes. Timing results vary with machine load and JIT behavior; the source-level construction count is derived from the four object sites and the fixed loop bounds. The GC experiment measures collection events and cumulative observed pause durations for the timed interval with the JIT disabled. It does not measure physical allocated bytes. All executions check the original Node checksum.
