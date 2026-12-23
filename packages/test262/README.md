# Test262 analysis

Group external Test262 paths by language feature, or group recorded Hylo failures by their diagnostic text and source path. The tool reads file names and JSON. It never executes test code. These groups are heuristics and give no conformance score.

## Quickstart

With Node 26.9.0, run this from the Hylo checkout using a separate [Test262](https://github.com/tc39/test262) checkout.

```sh
git -C /path/to/test262 ls-files -- 'test/*.js' | node packages/test262/src/cli.ts --inventory
```

The command prints one JSON group per feature with its file count and up to eight example paths. Duplicate paths and support files ending in `_FIXTURE.js` are ignored. Record the Test262 commit when comparing inventories.

The [research examples](../../examples/test262/research/README.md) record the full committed candidate inventory at a pinned upstream revision and provide runnable synthetic report examples. [Product page](https://tjw.dev/hylo/test262.html).

## Existing reports

Pass one or more JSON file paths to the same CLI in place of `--inventory`. Each report requires a full `test262Revision` Git commit ID and a `rows` array. Each row has a `file` path under `test/`, a [verdict](src/classifier.ts) and a `reason` string. The tool rejects mixed revisions and duplicate test paths. It recomputes counts from rows. Only non-passing rows appear in diagnostic groups.

The package contains synthetic test inputs. The upstream suite, execution harness, historical reports and baselines are separate. Test262 remains under its own terms.
