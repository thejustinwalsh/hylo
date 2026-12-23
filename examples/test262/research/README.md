# Test262 inventory and report analysis examples

The inventory evidence uses the public [Test262 revision 9e61c12](https://github.com/tc39/test262/tree/9e61c12835c5e4a3bdba93850427e6742c4f64c4). It counts committed JavaScript paths below `test/`, excludes files ending in `_FIXTURE.js` and applies the released Hylo path classifier. It does not load test metadata or execute suite code. The count includes paths for drafts, policy exclusions and other configurations. It represents candidate files, not strict ECMAScript conformance, execution coverage or pass rates.

From the Hylo checkout with Node 26.9.0, run the report analysis examples:

```sh
node examples/test262/research/reports.mjs
```

Compare the output with `reports.json`. Every example is synthetic. The fake revision IDs and row observations exercise path filtering, diagnostic grouping, correctness priority, combining slices and input validation. These are demonstrations of the analysis tool, with no claim about the compiler's results on the named paths.

To reproduce `inventory.json`, check out the pinned public Test262 revision in a separate directory, then run:

```sh
node examples/test262/research/inventory.mjs /path/to/test262
```

The script reads the committed Git tree and passes file paths to the public API. It emits aggregate counts only. No Test262 source files are bundled. Use the [package README](../../../packages/test262/README.md) for the direct inventory and report CLI.
