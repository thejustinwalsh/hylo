// The packages that `bun run test:dependencies` checks, and what it asks of
// each. A workload calls the package the way a program would and hands every
// result to `step`. It must not depend on the clock.
// oxlint-disable typescript/no-explicit-any
import { nodeWorkload, threeWorkload } from "./three.ts";

/** Records one result. A step that throws records the error instead. */
export type Step = (name: string, body: () => unknown) => Promise<void>;

export interface Target {
  /** The name used by `--only`. */
  readonly name: string;
  /** The package in node_modules. */
  readonly package: string;
  /** The file to import, relative to the package. */
  readonly entry: string;
  /** Which files of the package to copy. All of them by default. */
  readonly keep?: (path: string) => boolean;
  readonly workload: (loaded: any, step: Step, random: () => number) => Promise<void>;
}

const threeBuild = (path: string) =>
  path === "package.json" || path === "build" || path.startsWith("build/");

/** A CommonJS package arrives as the default export. */
const cjs = (loaded: any) => loaded.default ?? loaded;

function words(random: () => number, count: number): string[] {
  const parts = [
    "alpha",
    "beta",
    "gamma",
    "delta",
    "omega",
    "kappa",
    "sigma",
    "theta",
    "zeta",
    "eta",
  ];
  return Array.from(
    { length: count },
    () => parts[Math.floor(random() * parts.length)]! + Math.floor(random() * 50),
  );
}

function records(random: () => number, count: number) {
  return Array.from({ length: count }, (_unused, index) => ({
    id: index,
    name: words(random, 1)[0]!,
    group: ["a", "b", "c"][Math.floor(random() * 3)]!,
    score: Math.floor(random() * 100),
    tags: words(random, Math.floor(random() * 4)),
    nested: { depth: index % 4, ratio: random() },
  }));
}

async function underscore(loaded: any, step: Step, random: () => number): Promise<void> {
  const _ = cjs(loaded);
  const rows = records(random, 80);
  const numbers = Array.from({ length: 120 }, () => Math.floor(random() * 200) - 100);
  await step("collections", () => [
    _.map(rows, "name"),
    _.filter(rows, (row: any) => row.score > 50).length,
    _.where(rows, { group: "a" }).length,
    _.findWhere(rows, { group: "b" }),
    _.reject(rows, (row: any) => row.tags.length).length,
    _.groupBy(rows, "group"),
    _.countBy(rows, (row: any) => row.score % 5),
    _.indexBy(rows.slice(0, 9), "id"),
    _.sortBy(rows, "score").map((row: any) => row.id),
    _.sortBy(rows, (row: any) => -row.nested.ratio).map((row: any) => row.id),
    _.partition(numbers, (n: number) => n % 3 === 0),
    _.reduce(numbers, (sum: number, n: number) => sum + n, 0),
    _.reduceRight(numbers, (text: string, n: number) => text + (n % 10), ""),
    _.max(rows, "score"),
    _.min(numbers),
    _.pluck(rows, "score"),
    _.every(numbers, (n: number) => n < 100),
    _.some(numbers, (n: number) => n === 7),
    _.contains(numbers, 13),
    _.invoke(
      [
        [3, 1, 2],
        [9, 7],
      ],
      "sort",
    ),
    _.size({ a: 1, b: 2 }),
    _.sample(numbers, 5),
    _.shuffle(numbers.slice(0, 12)),
    _.toArray("héllo"),
    _.each({ a: 1, b: 2 }, () => {}),
  ]);
  await step("arrays", () => [
    _.uniq(numbers),
    _.uniq(rows, false, "group").length,
    _.union(numbers.slice(0, 20), numbers.slice(10, 30)),
    _.intersection(numbers.slice(0, 60), numbers.slice(40)),
    _.difference(numbers.slice(0, 40), numbers.slice(20)),
    _.flatten([1, [2, [3, [4, [5]]]], [[6]]]),
    _.flatten([1, [2, [3, [4]]]], 1),
    _.zip(["a", "b", "c"], [1, 2, 3], [true, false]),
    _.unzip([
      ["a", 1],
      ["b", 2],
    ]),
    _.object(["x", "y"], [1, 2]),
    _.range(0, 30, 7),
    _.range(5, -5, -3),
    _.chunk(numbers.slice(0, 11), 3),
    _.compact([0, 1, false, 2, "", 3, null, NaN]),
    _.without(numbers.slice(0, 20), numbers[0], numbers[1]),
    _.sortedIndex([10, 20, 30, 40], 35),
    _.indexOf(numbers, numbers[50]),
    _.lastIndexOf(numbers, numbers[5]),
    _.findIndex(numbers, (n: number) => n > 90),
    _.findLastIndex(numbers, (n: number) => n < -90),
    _.first(numbers, 3),
    _.last(numbers, 3),
    _.initial(numbers.slice(0, 5)),
    _.rest(numbers.slice(0, 5), 2),
  ]);
  await step("objects", () => {
    const base = rows[3];
    return [
      _.keys(base),
      _.allKeys(Object.create({ inherited: 1 })),
      _.values(base.nested),
      _.pairs(base.nested),
      _.invert({ a: "x", b: "y" }),
      _.mapObject(base.nested, (value: number) => value * 2),
      _.pick(base, "id", "name"),
      _.pick(base, (value: unknown) => typeof value === "number"),
      _.omit(base, "tags", "nested"),
      _.extend({}, base, { extra: true }),
      _.defaults({ id: 99 }, base),
      _.clone(base) !== base,
      _.has(base, "score"),
      _.property(["nested", "depth"])(base),
      _.get(base, ["nested", "missing"], "fallback"),
      _.matcher({ group: base.group })(base),
      _.isEqual(base, JSON.parse(JSON.stringify(base))),
      _.isEqual({ a: [1, { b: new Date(5) }] }, { a: [1, { b: new Date(5) }] }),
      _.isEqual(new Map([[1, { a: 1 }]]), new Map([[1, { a: 2 }]])),
      _.isEqual(new Float32Array([1, 2]), new Float32Array([1, 2])),
      _.isEqual(NaN, NaN),
      _.isEqual(0, -0),
      _.isMatch(base, { nested: base.nested }),
      [[], {}, "", null, 0, [0]].map((value) => _.isEmpty(value)),
      [
        1,
        "1",
        NaN,
        null,
        undefined,
        [],
        {},
        () => {},
        /x/,
        new Date(0),
        Symbol.iterator,
        new Map(),
        new Set(),
        new Error("e"),
        new Int8Array(1),
      ].map((value) => [
        _.isNumber(value),
        _.isString(value),
        _.isNaN(value),
        _.isNull(value),
        _.isUndefined(value),
        _.isArray(value),
        _.isObject(value),
        _.isFunction(value),
        _.isRegExp(value),
        _.isDate(value),
        _.isSymbol(value),
        _.isMap(value),
        _.isSet(value),
        _.isError(value),
        _.isTypedArray(value),
        _.isFinite(value),
        _.isBoolean(value),
        _.isElement(value),
      ]),
      _.functions({ a() {}, b: 1, c() {} }),
      _.tap({ a: 1 }, (object: any) => (object.b = 2)),
    ];
  });
  await step("functions and strings", () => {
    let calls = 0;
    const slow = _.memoize((n: number) => {
      calls++;
      return n * n;
    });
    const once = _.once(() => ++calls);
    const after = _.after(3, () => "ran");
    const before = _.before(3, () => ++calls);
    const template = _.template(
      "<% _.each(items, function(item) { %><li><%- item.name %>:<%= item.score %></li><% }); %>",
    );
    const settings = _.template("Hello {{ name }}!", { interpolate: /\{\{(.+?)\}\}/g });
    return [
      [slow(4), slow(4), slow(5), calls],
      [once(), once(), once()],
      [after(), after(), after()],
      [before(), before(), before(), before()],
      _.compose(
        (x: number) => x + 1,
        (x: number) => x * 2,
      )(5),
      _.partial((a: number, b: number, c: number) => [a, b, c], 1, _, 3)(2),
      _.bind(
        function (this: any, greeting: string) {
          return `${greeting} ${this.name}`;
        },
        { name: "x" },
        "hi",
      )(),
      _.negate(_.isString)("a"),
      _.wrap(
        (x: number) => x * 2,
        (fn: any, x: number) => fn(x) + 1,
      )(4),
      _.iteratee({ a: 1 })({ a: 1, b: 2 }),
      _.times(4, (n: number) => n * n),
      template({ items: rows.slice(0, 4) }),
      settings({ name: "<world>" }),
      _.escape(`<a href="x">Tom & 'Jerry'</a>`),
      _.unescape("&lt;b&gt; &amp; &quot;q&quot; &#x27;s&#x27;"),
      _.result({ a: () => 3 }, "a"),
      _.chain(rows)
        .filter((row: any) => row.score > 30)
        .sortBy("score")
        .map("name")
        .first(5)
        .value(),
      _.chain(numbers)
        .map((n: number) => n * 2)
        .uniq()
        .sortBy()
        .last(4)
        .value(),
      _.noConflict === undefined,
      _.uniqueId("p"),
    ];
  });
}

async function semver(loaded: any, step: Step, random: () => number): Promise<void> {
  const s = cjs(loaded);
  const versions = Array.from({ length: 60 }, (_unused, index) => {
    const base = `${Math.floor(random() * 4)}.${Math.floor(random() * 12)}.${Math.floor(random() * 30)}`;
    if (index % 5 === 0) return `${base}-beta.${Math.floor(random() * 9)}`;
    if (index % 7 === 0) return `${base}-rc.1+build.${index}`;
    return base;
  });
  const ranges = [
    "^1.2.3",
    "~2.3",
    ">=1.0.0 <3.0.0",
    "1.x || >=2.5.0",
    "*",
    "<=0.9",
    "1.2.3 - 2.3.4",
    ">1.0.0-alpha",
    "^0.0.3",
    "~0",
    "2",
    ">=3.1.0-beta.2",
    "bogus range",
    "<1.0.0 || >2 <2.5",
  ];
  await step("parse and compare", () => [
    versions.map((version) => s.valid(version)),
    versions.map((version) => [
      s.major(version),
      s.minor(version),
      s.patch(version),
      s.prerelease(version),
    ]),
    s.sort(versions.slice()),
    s.rsort(versions.slice()).slice(0, 5),
    versions
      .slice(0, 30)
      .map((version, index) => [
        s.compare(version, versions[index + 1]!),
        s.compareBuild(version, versions[index + 1]!),
        s.diff(version, versions[index + 1]!),
        s.gt(version, versions[index + 2]!),
        s.lte(version, versions[index + 2]!),
        s.eq(version, version),
        s.cmp(version, ">=", versions[index + 3]!),
      ]),
    [
      " v1.2.3 ",
      "1.2",
      "=1.2.3",
      "1.2.3.4",
      "01.2.3",
      "1.2.3-0123",
      "",
      "a.b.c",
      "1.2.3+meta",
      "9999999999999999.1.1",
    ].map((text) => [s.valid(text), s.clean(text), s.valid(text, { loose: true })]),
    ["1", "v2.5", "3.4.5.6", "version 7.8", "no digits", "42.6.7.9.3-alpha", "1.2.3-rc.1"].map(
      (text) => String(s.coerce(text)),
    ),
    s.coerce("1.2.3.4", { rtl: true })?.version,
    s.parse("1.2.3-alpha.5+build")?.format(),
  ]);
  await step("ranges", () => [
    ranges.map((range) => s.validRange(range)),
    ranges.map((range) => versions.filter((version) => s.satisfies(version, range)).length),
    ranges.map((range) => [s.maxSatisfying(versions, range), s.minSatisfying(versions, range)]),
    ranges.map((range) => {
      try {
        return String(s.minVersion(range));
      } catch (error) {
        return String(error);
      }
    }),
    ranges.slice(0, 8).flatMap((a) => ranges.slice(0, 8).map((b) => s.intersects(a, b))),
    ranges.slice(0, 8).flatMap((a) => ranges.slice(0, 8).map((b) => s.subset(a, b))),
    versions
      .slice(0, 12)
      .map((version) => [
        s.gtr(version, "^1.2.0"),
        s.ltr(version, "^1.2.0"),
        s.outside(version, "~2.3", ">"),
      ]),
    s.simplifyRange(versions, ">=1.0.0 <3.0.0"),
    s.satisfies("1.3.0-beta.1", "^1.2.0", { includePrerelease: true }),
    s.toComparators("1.2.x || >=3.0.0"),
  ]);
  await step("increments", () => [
    versions
      .slice(0, 20)
      .flatMap((version) =>
        [
          "major",
          "minor",
          "patch",
          "premajor",
          "preminor",
          "prepatch",
          "prerelease",
          "release",
        ].map((kind) => s.inc(version, kind)),
      ),
    s.inc("1.2.3", "prerelease", "beta"),
    s.inc("1.2.3-beta.4", "prerelease", "beta", false),
    s.inc("1.2.3", "prerelease", "rc", "1"),
    new s.SemVer("1.2.3").compareMain(new s.SemVer("1.2.4")),
    new s.Range(">=1.2.3 <2").test("1.5.0"),
    new s.Comparator(">=1.2.3").intersects(new s.Comparator("<1.3.0")),
  ]);
}

async function picomatch(loaded: any, step: Step, random: () => number): Promise<void> {
  const pm = cjs(loaded);
  const globs = [
    "*.js",
    "**/*.ts",
    "src/**/*.{js,ts}",
    "!**/node_modules/**",
    "a/b/*.md",
    "**/[a-c]*.txt",
    "foo/?ar.*",
    "+(a|b)/c",
    "*(x|y).z",
    "@(one|two)/**",
    "!(*.min).js",
    "**/.*",
    "a/{b,c/{d,e}}/f",
    "\\*literal",
    "{1..5}.log",
    "**",
    "*/",
    "[[:alpha:]]*",
    "a/**/b/**/c",
    "*.{png,jpg,jpeg}",
  ];
  const parts = [
    "src",
    "lib",
    "node_modules",
    "a",
    "b",
    "c",
    "foo",
    "one",
    "two",
    ".git",
    "x",
    "deep",
  ];
  const files = [
    "index.js",
    "main.ts",
    "app.min.js",
    "readme.md",
    "bar.txt",
    "car.x",
    ".env",
    "photo.jpeg",
    "3.log",
    "c",
    "f",
    "y.z",
    "apple.txt",
  ];
  const paths = Array.from({ length: 150 }, () => {
    const depth = Math.floor(random() * 4);
    const directories = Array.from(
      { length: depth },
      () => parts[Math.floor(random() * parts.length)]!,
    );
    return [...directories, files[Math.floor(random() * files.length)]!].join("/");
  });
  await step("matching", () =>
    globs.map((glob) => {
      const isMatch = pm(glob);
      return [
        glob,
        paths.filter((path) => isMatch(path)).length,
        paths.filter((path) => pm.isMatch(path, glob, { dot: true })).length,
      ];
    }),
  );
  await step("options", () => [
    paths.filter(pm(["*.js", "**/*.md"], { ignore: "**/node_modules/**" })).length,
    paths.filter(pm("**/*.JS", { nocase: true })).length,
    paths.filter(pm("*.js", { basename: true })).length,
    paths.filter(pm("**/a/**", { contains: true })).length,
    pm("*.js", { onMatch: () => {} }, true)("x.js"),
    pm("a/*/c", {}, true)("a/b/c").match?.slice(),
    paths.slice(0, 20).map((path) => pm.test(path, pm.makeRe("**/*.ts")).isMatch),
    pm.matchBase("x/y/z.js", "*.js"),
  ]);
  await step("compile", () => [
    globs.map((glob) => pm.makeRe(glob).source),
    globs.map((glob) => pm.makeRe(glob, { dot: true, windows: true }).source),
    globs.map((glob) => {
      const state = pm.scan(glob, { tokens: true, parts: true });
      return [
        state.base,
        state.glob,
        state.isGlob,
        state.negated,
        state.parts,
        state.tokens?.length,
      ];
    }),
    globs.map((glob) => {
      const state = pm.parse(glob);
      return [state.output, state.tokens.length, state.negated];
    }),
    globs.map((glob) => pm.toRegex(pm.parse(glob).output).flags),
    (() => {
      try {
        return pm.makeRe("a".repeat(70000)).source.length;
      } catch (error) {
        return String(error);
      }
    })(),
  ]);
}

async function json5(loaded: any, step: Step, random: () => number): Promise<void> {
  const J = cjs(loaded);
  const documents = [
    "{unquoted: 'single', trailing: [1, 2, 3,], hex: 0xDEAD, lead: .5, trail: 5., plus: +1, inf: -Infinity, nan: NaN,}",
    "// comment\n{ /* block */ \"a\": 1e3, b: 'line \\\n continued', 'c-d': \"\\x41\\u0042\\n\" }",
    '[null, true, false, -0, 0x10, 1e-7, \'it\\\'s\', "\\"q\\"", [], {}, [[[]]]]',
    "{ $dollar: 1, _under: 2, \\u0061b: 3, ünï: 4, a1: { b2: { c3: [ { d4: null } ] } } }",
    "'just a string'",
    "42",
    "-.5e+2",
    "  \t\n [ ] ",
    "{a:1,a:2}",
    "{__proto__: {x: 1}, y: 2}",
    "{",
    "[1 2]",
    "{a:}",
    "01",
    "'unterminated",
    "{a:1}}",
    "/* open",
    "0x",
    "1e",
    "tru",
    "\u2028[]",
    '{"a":\u00a01}',
  ];
  const tree = {
    rows: records(random, 12),
    text: "quote ' and \" and \n newline \u2028 sep",
    date: new Date(86400000),
    nothing: undefined,
    fn() {},
    big: 1e21,
    small: -0,
    nan: NaN,
    inf: Infinity,
    nested: [[], {}, [null]],
  };
  await step("parse", () =>
    documents.map((text) => {
      try {
        return J.parse(text);
      } catch (error: any) {
        return `${error.name} ${error.message} ${error.lineNumber}:${error.columnNumber}`;
      }
    }),
  );
  await step("revive", () =>
    J.parse("{a: 1, b: [2, {c: 3}], d: 'x'}", function (this: any, key: string, value: any) {
      return typeof value === "number" ? value * 10 : key === "d" ? undefined : value;
    }),
  );
  await step("stringify", () => [
    J.stringify(tree),
    J.stringify(tree, null, 2),
    J.stringify(tree, null, "\t").length,
    J.stringify(tree, ["rows", "id", "name", "text"], 1),
    J.stringify(tree, (key: string, value: any) => (key === "rows" ? value.length : value)),
    J.stringify(tree, { quote: '"', space: 3 }),
    J.stringify({ "a-b": 1, valid_id: 2, "3d": 3, "": 4, ünï: 5 }),
    J.stringify('it\'s "both"'),
    J.stringify([undefined, () => {}, Symbol("s")]),
    J.stringify({
      toJSON5() {
        return { five: 5 };
      },
    }),
    J.stringify({
      toJSON() {
        return "json";
      },
    }),
    J.stringify(new String("boxed")),
    J.stringify(Object(7)),
    (() => {
      const loop: any = {};
      loop.self = loop;
      try {
        return J.stringify(loop);
      } catch (error) {
        return String(error);
      }
    })(),
    J.parse(J.stringify(tree.rows)).length,
  ]);
}

async function diffMatchPatch(loaded: any, step: Step, random: () => number): Promise<void> {
  const DMP = cjs(loaded);
  const dmp = new DMP();
  const sentence = () => words(random, 12 + Math.floor(random() * 20)).join(" ");
  const mutate = (text: string) => {
    const parts = text.split(" ");
    for (let index = 0; index < 5; index++) {
      const at = Math.floor(random() * parts.length);
      const choice = random();
      if (choice < 0.3) parts.splice(at, 1);
      else if (choice < 0.6) parts.splice(at, 0, ...words(random, 2));
      else parts[at] = parts[at]!.split("").reverse().join("");
    }
    return parts.join(" ");
  };
  const pairs = Array.from({ length: 25 }, () => {
    const text = sentence();
    return [text, mutate(text)] as const;
  });
  await step("diff", () =>
    pairs.map(([a, b]) => {
      const diffs = dmp.diff_main(a, b);
      const semantic = dmp.diff_main(a, b);
      dmp.diff_cleanupSemantic(semantic);
      const efficient = dmp.diff_main(a, b);
      dmp.diff_cleanupEfficiency(efficient);
      return [
        diffs,
        semantic.length,
        efficient.length,
        dmp.diff_levenshtein(diffs),
        dmp.diff_text1(diffs) === a,
        dmp.diff_text2(diffs) === b,
        dmp.diff_toDelta(diffs),
        dmp.diff_xIndex(diffs, 10),
        dmp.diff_prettyHtml(semantic).length,
        dmp.diff_commonPrefix(a, b),
        dmp.diff_commonSuffix(a, b),
      ];
    }),
  );
  await step("lines", () => {
    const a = Array.from({ length: 30 }, sentence).join("\n");
    const b = a
      .split("\n")
      .map((line, index) => (index % 4 === 0 ? mutate(line) : line))
      .filter((_line, index) => index % 9 !== 5)
      .join("\n");
    const chars = dmp.diff_linesToChars_(a, b);
    const diffs = dmp.diff_main(chars.chars1, chars.chars2, false);
    dmp.diff_charsToLines_(diffs, chars.lineArray);
    return [
      diffs.length,
      dmp.diff_main(a, b, true).length,
      dmp.diff_fromDelta(a, dmp.diff_toDelta(dmp.diff_main(a, b))).length,
    ];
  });
  await step("patch", () =>
    pairs.map(([a, b]) => {
      const patches = dmp.patch_make(a, b);
      const text = dmp.patch_toText(patches);
      const [applied, results] = dmp.patch_apply(dmp.patch_fromText(text), a);
      const [fuzzy, fuzzyResults] = dmp.patch_apply(patches, `zz ${a.slice(3)} yy`);
      return [text, applied === b, results, fuzzy, fuzzyResults];
    }),
  );
  await step("match", () =>
    pairs.map(([a, b]) => [
      dmp.match_main(a, b.slice(20, 30), 15),
      dmp.match_main(a, a.slice(5, 25), 0),
      dmp.match_main(a, "zzzzqq", 3),
      dmp.match_bitap_(a, a.slice(8, 14).toUpperCase(), 9),
    ]),
  );
}

async function zod(loaded: any, step: Step, random: () => number): Promise<void> {
  const z = loaded.z ?? cjs(loaded).z ?? cjs(loaded);
  const User = z.object({
    id: z.number().int().nonnegative(),
    name: z.string().min(3).max(12),
    email: z.string().email().optional(),
    group: z.enum(["a", "b", "c"]),
    score: z.number().min(0).max(100).default(50),
    tags: z.array(z.string().regex(/^[a-z]+\d*$/)).max(3),
    nested: z.object({ depth: z.number(), ratio: z.number().lt(0.9) }).strict(),
    when: z.coerce.date().optional(),
  });
  const Shape = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("circle"), radius: z.number().positive() }),
    z.object({ kind: z.literal("rect"), width: z.number(), height: z.number() }),
  ]);
  const Mixed = z.union([
    z.string().transform((text: string) => text.length),
    z.tuple([z.number(), z.boolean()]),
    z.record(z.string(), z.number().int()),
    z.null(),
  ]);
  const Refined = z
    .object({ low: z.number(), high: z.number() })
    .refine((value: any) => value.low <= value.high, { message: "low above high", path: ["high"] });
  const rows = records(random, 60).map((row, index) => ({
    ...row,
    email:
      index % 4 === 0 ? "not an email" : index % 3 === 0 ? `${row.name}@example.com` : undefined,
    score: index % 6 === 0 ? undefined : index % 11 === 0 ? 140 : row.score,
    nested: index % 9 === 0 ? { ...row.nested, extra: 1 } : row.nested,
    when: index % 5 === 0 ? "2020-01-02T03:04:05Z" : undefined,
    id: index % 13 === 0 ? -1 : index % 17 === 0 ? 1.5 : row.id,
  }));
  const report = (result: any) =>
    result.success
      ? { ok: result.data }
      : {
          issues: result.error.issues.map((issue: any) => [issue.code, issue.path, issue.message]),
        };
  await step("objects", () => rows.map((row) => report(User.safeParse(row))));
  await step("variants", () => [
    [
      { kind: "circle", radius: 2 },
      { kind: "circle", radius: -1 },
      { kind: "rect", width: 1 },
      { kind: "tri" },
      null,
      5,
    ].map((value) => report(Shape.safeParse(value))),
    ["hello", [1, true], [1, "no"], { a: 1, b: 2 }, { a: 1.5 }, null, undefined, 7].map((value) =>
      report(Mixed.safeParse(value)),
    ),
    [
      { low: 1, high: 2 },
      { low: 3, high: 2 },
      { low: "x", high: 2 },
    ].map((value) => report(Refined.safeParse(value))),
  ]);
  await step("locales", () => {
    const out: unknown[] = [];
    const names = Object.keys(z.locales ?? {}).filter((name) => /^(pt|fr|de|ja)/i.test(name));
    try {
      for (const name of names) {
        z.config(z.locales[name]());
        out.push(
          name,
          rows.slice(0, 20).map((row) => report(User.safeParse(row))),
          report(Shape.safeParse({ kind: "tri" })),
          report(z.array(z.number()).min(3).safeParse([1])),
          report(z.string().max(2).safeParse("long")),
          report(
            z
              .set(z.number())
              .max(1)
              .safeParse(new Set([1, 2])),
          ),
          report(z.number().gt(5).safeParse(1)),
          report(z.date().min(new Date(1000)).safeParse(new Date(0))),
        );
      }
    } finally {
      z.config(z.locales.en());
    }
    return out;
  });
  await step("derived schemas", () => [
    report(User.partial().safeParse({ name: "ab" })),
    report(
      User.pick({ id: true, name: true }).safeParse({ id: 1, name: "long enough", extra: true }),
    ),
    report(
      User.omit({ nested: true, tags: true })
        .extend({ extra: z.boolean() })
        .safeParse({ id: 1, name: "abcd", group: "a", extra: "no" }),
    ),
    report(z.array(User.shape.group).nonempty().safeParse([])),
    report(z.string().trim().toLowerCase().safeParse("  MiXed  ")),
    report(z.number().multipleOf(0.25).safeParse(1.3)),
    report(z.bigint().safeParse(5n)),
    report(
      z.map(z.string(), z.number()).safeParse(
        new Map([
          ["a", 1],
          ["b", "x"],
        ]),
      ),
    ),
    report(
      z
        .set(z.number())
        .min(2)
        .safeParse(new Set([1])),
    ),
    report(z.string().nullable().catch("fallback").safeParse(5)),
    report(z.lazy(() => z.object({ value: z.number() })).safeParse({ value: "x" })),
    report(z.preprocess((value: unknown) => Number(value), z.number().finite()).safeParse("12.5")),
    report(
      z
        .intersection(z.object({ a: z.number() }), z.object({ b: z.string() }))
        .safeParse({ a: 1, b: 2 }),
    ),
    Object.keys(z.toJSONSchema?.(User.omit({ when: true }))?.properties ?? {}),
    [
      "GB82WEST12345698765432",
      "GB82WEST12345698765431",
      "DE89370400440532013000",
      "not an iban",
      "FR1420041010050500013M02606",
    ].map((text) => (z.iban ? report(z.iban().safeParse(text)) : null)),
    (() => {
      try {
        return User.parse({});
      } catch (error: any) {
        return [error.name, error.issues.length, z.flattenError?.(error)?.fieldErrors ?? null];
      }
    })(),
  ]);
}

async function rxjs(loaded: any, step: Step, random: () => number): Promise<void> {
  const rx = cjs(loaded);
  const numbers = Array.from({ length: 40 }, () => Math.floor(random() * 50));
  const collect = (source: any) => {
    const seen: unknown[] = [];
    source.subscribe({
      next: (value: unknown) => seen.push(value),
      error: (error: any) => seen.push(`error ${error?.message ?? error}`),
      complete: () => seen.push("done"),
    });
    return seen;
  };
  await step("operators", () => [
    collect(
      rx.from(numbers).pipe(
        rx.filter((n: number) => n % 2 === 0),
        rx.map((n: number) => n * 3),
        rx.scan((sum: number, n: number) => sum + n, 0),
        rx.take(9),
      ),
    ),
    collect(
      rx.range(1, 20).pipe(
        rx.bufferCount(6, 4),
        rx.map((group: number[]) => group.reduce((a, b) => a + b, 0)),
      ),
    ),
    collect(
      rx.from(numbers).pipe(
        rx.distinct(),
        rx.pairwise(),
        rx.skip(3),
        rx.takeWhile(([a]: number[]) => a !== 7, true),
        rx.toArray(),
      ),
    ),
    collect(
      rx.from(numbers).pipe(
        rx.distinctUntilChanged((a: number, b: number) => a % 5 === b % 5),
        rx.reduce((all: number[], n: number) => [...all, n], []),
      ),
    ),
    collect(
      rx.of(1, 2, 3).pipe(
        rx.mergeMap((n: number) => rx.range(n, 3)),
        rx.concatMap((n: number) => rx.of(n, -n)),
        rx.switchMap((n: number) => rx.of(n * 2)),
      ),
    ),
    collect(rx.zip(rx.from(numbers), rx.range(0, 10), rx.of("a", "b", "c"))),
    collect(rx.combineLatest([rx.of(1, 2), rx.of("x", "y", "z")])),
    collect(
      rx
        .concat(
          rx.of(1),
          rx.EMPTY,
          rx.throwError(() => new Error("stop")),
          rx.of(2),
        )
        .pipe(rx.catchError((error: Error) => rx.of(`caught ${error.message}`))),
    ),
    collect(
      rx.from(numbers).pipe(
        rx.groupBy((n: number) => n % 3),
        rx.mergeMap((group: any) =>
          group.pipe(
            rx.count(),
            rx.map((count: number) => [group.key, count]),
          ),
        ),
      ),
    ),
    collect(
      rx
        .from(numbers)
        .pipe(
          rx.min(),
          rx.withLatestFrom(rx.of("w")),
          rx.startWith("first"),
          rx.endWith("last"),
          rx.defaultIfEmpty("none"),
        ),
    ),
    collect(
      rx
        .from(numbers)
        .pipe(
          rx.partition ? rx.identity : rx.identity,
          rx.windowCount(7),
          rx.mergeAll(),
          rx.last(),
          rx.tap({ complete() {} }),
        ),
    ),
    collect(rx.forkJoin({ a: rx.of(1, 2), b: rx.from(["x", "y"]) })),
    collect(
      rx
        .iif(() => numbers[0]! > 25, rx.of("high"), rx.of("low"))
        .pipe(
          rx.repeat(2),
          rx.materialize(),
          rx.map((note: any) => note.kind),
        ),
    ),
    collect(
      rx.defer(() => {
        let tries = 0;
        return rx
          .defer(() =>
            ++tries < 3 ? rx.throwError(() => new Error(`try ${tries}`)) : rx.of(tries),
          )
          .pipe(rx.retry(3));
      }),
    ),
    collect(
      rx.from(numbers).pipe(
        rx.first((n: number) => n > 1000, "none"),
        rx.isEmpty(),
        rx.every((value: unknown) => value === false),
      ),
    ),
    collect(
      rx.from([3, 1, 2]).pipe(
        rx.exhaustMap((n: number) => rx.of(n)),
        rx.expand((n: number) => (n < 20 ? rx.of(n * 3) : rx.EMPTY)),
        rx.elementAt(4),
      ),
    ),
  ]);
  await step("subjects", () => {
    const out: unknown[] = [];
    const subject = new rx.Subject();
    const behavior = new rx.BehaviorSubject("start");
    const replay = new rx.ReplaySubject(2);
    const first = subject.pipe(rx.share()).subscribe((value: unknown) => out.push(["a", value]));
    subject.subscribe(behavior);
    subject.subscribe(replay);
    subject.next(1);
    subject.next(2);
    behavior.subscribe((value: unknown) => out.push(["behavior", value]));
    first.unsubscribe();
    subject.next(3);
    replay.subscribe((value: unknown) => out.push(["replay", value]));
    subject.complete();
    out.push(behavior.getValue(), subject.closed, first.closed);
    const async = new rx.AsyncSubject();
    async.subscribe((value: unknown) => out.push(["async", value]));
    async.next(8);
    async.next(9);
    async.complete();
    const connectable = rx.connectable(rx.of(1, 2, 3), { connector: () => new rx.Subject() });
    connectable.subscribe((value: unknown) => out.push(["connected", value]));
    connectable.connect();
    const subscription = new rx.Subscription(() => out.push("torn down"));
    subscription.add(() => out.push("child torn down"));
    subscription.unsubscribe();
    return out;
  });
  await step("promises", async () => [
    await rx.firstValueFrom(rx.from(numbers).pipe(rx.max())),
    await rx.lastValueFrom(rx.from(Promise.resolve(5)).pipe(rx.map((n: number) => n + 1))),
    await rx.lastValueFrom(
      rx
        .from(
          (function* () {
            yield 1;
            yield 2;
          })(),
        )
        .pipe(rx.toArray()),
    ),
    await rx.firstValueFrom(rx.EMPTY, { defaultValue: "empty" }),
    await rx.lastValueFrom(rx.of(1, 2, 3).pipe(rx.observeOn(rx.asapScheduler), rx.toArray())),
  ]);
}

async function tslib(loaded: any, step: Step): Promise<void> {
  const t = cjs(loaded);
  await step("objects", () => {
    function Base(this: any, name: string) {
      this.name = name;
    }
    Base.prototype.hello = function () {
      return `hello ${this.name}`;
    };
    function Derived(this: any, name: string) {
      (Base as any).call(this, name);
    }
    t.__extends(Derived, Base);
    const made = new (Derived as any)("x");
    const symbol = Symbol("s");
    const source: any = { a: 1, b: 2, c: 3, [symbol]: 4 };
    return [
      made.hello(),
      made instanceof (Base as any),
      t.__assign({}, source, { d: 5 }),
      t.__rest(source, ["a"]),
      Object.getOwnPropertySymbols(t.__rest(source, ["b", symbol])).length,
      t.__spreadArray([1, 2], [3, , 5], true),
      t.__spreadArray([1], "ab", false),
      t.__read(new Set([1, 2, 3]), 2),
      t.__spread?.([1], new Set([2])),
      [...{ [Symbol.iterator]: () => t.__values([7, 8, 9]) }],
      t.__makeTemplateObject(["a", "b"], ["a", "b"]).raw,
      t.__importDefault({ x: 1 }),
      Object.keys(t.__importStar({ x: 1, y: 2 })),
      t.__classPrivateFieldGet(made, new WeakMap([[made, 3]]), "f"),
      (() => {
        const target: any = {};
        t.__exportStar({ a: 1, default: 2 }, target);
        return target;
      })(),
      t.__setFunctionName?.(function () {}, "named").name,
    ];
  });
  await step("decorators", () => {
    const log: string[] = [];
    const mark =
      (label: string) => (target: any, key?: string, descriptor?: PropertyDescriptor) => {
        log.push(`${label}:${String(key ?? target.name)}`);
        return descriptor;
      };
    class Subject {
      method() {
        return 1;
      }
    }
    t.__decorate(
      [
        mark("first"),
        mark("second"),
        t.__param(0, (_target: any, key: string, index: number) =>
          log.push(`param:${key}:${index}`),
        ),
        t.__metadata("k", "v"),
      ],
      Subject.prototype,
      "method",
      null,
    );
    const Decorated = t.__decorate([mark("class")], Subject);
    return [log, Decorated === Subject];
  });
  await step("generators", async () => {
    const order: string[] = [];
    const result = await t.__awaiter(undefined, undefined, undefined, function () {
      let value: number;
      return t.__generator(this, function (state: any) {
        switch (state.label) {
          case 0:
            order.push("start");
            return [4, Promise.resolve(2)];
          case 1:
            value = state.sent();
            order.push("resumed");
            state.label = 2;
          case 2:
            state.trys.push([2, 4, 5, 6]);
            return [4, Promise.reject(new Error("boom"))];
          case 3:
            state.sent();
            return [3, 6];
          case 4:
            order.push(`caught ${state.sent().message}`);
            return [3, 6];
          case 5:
            order.push("finally");
            return [7];
          case 6:
            return [2, value * 21];
        }
      });
    });
    const collected: number[] = [];
    const iterator = t.__asyncGenerator(undefined, [], function* (): any {
      yield t.__await(1);
      yield yield t.__await(Promise.resolve(2));
      return 3;
    });
    for (let next = await iterator.next(); !next.done; next = await iterator.next())
      collected.push(next.value);
    const delegated: number[] = [];
    const asyncValues = t.__asyncValues([Promise.resolve(4), 5]);
    for (let next = await asyncValues.next(); !next.done; next = await asyncValues.next())
      delegated.push(next.value);
    return [result, order, collected, delegated];
  });
}

async function sourceMap(loaded: any, step: Step, random: () => number): Promise<void> {
  const sm = cjs(loaded);
  const generator = new sm.SourceMapGenerator({ file: "out.js", sourceRoot: "/root/" });
  const names = words(random, 8);
  let line = 1;
  let column = 0;
  for (let index = 0; index < 200; index++) {
    if (random() < 0.2) {
      line++;
      column = 0;
    }
    column += 1 + Math.floor(random() * 12);
    generator.addMapping({
      generated: { line, column },
      ...(index % 9 === 8
        ? {}
        : {
            source: `src/${"abc"[index % 3]}.js`,
            original: { line: 1 + Math.floor(random() * 40), column: Math.floor(random() * 60) },
          }),
      ...(index % 4 === 0 && index % 9 !== 8 ? { name: names[index % names.length] } : {}),
    });
  }
  generator.setSourceContent("src/a.js", "let a = 1;\n");
  const text = generator.toString();
  await step("generate", () => [text.length, JSON.parse(text).mappings, generator.toJSON().names]);
  await step("consume", () => {
    const consumer = new sm.SourceMapConsumer(JSON.parse(text));
    const out: unknown[] = [
      consumer.sources,
      consumer.hasContentsOfAllSources(),
      consumer.sourceContentFor("src/a.js"),
    ];
    for (let index = 0; index < 60; index++) {
      const position = { line: 1 + Math.floor(random() * line), column: Math.floor(random() * 80) };
      out.push(
        consumer.originalPositionFor(position),
        consumer.originalPositionFor({ ...position, bias: sm.SourceMapConsumer.LEAST_UPPER_BOUND }),
      );
      out.push(
        consumer.generatedPositionFor({
          source: "src/b.js",
          line: 1 + Math.floor(random() * 40),
          column: Math.floor(random() * 60),
        }),
      );
    }
    out.push(consumer.allGeneratedPositionsFor({ source: "src/c.js", line: 7 }));
    const each: unknown[] = [];
    consumer.eachMapping(
      (mapping: any) =>
        each.push([
          mapping.generatedLine,
          mapping.generatedColumn,
          mapping.source,
          mapping.originalLine,
          mapping.name,
        ]),
      null,
      sm.SourceMapConsumer.ORIGINAL_ORDER,
    );
    out.push(each.length, each.slice(0, 25));
    const again = sm.SourceMapGenerator.fromSourceMap(consumer);
    out.push(again.toString() === text);
    return out;
  });
  await step("nodes", () => {
    const node = new sm.SourceNode(1, 0, "a.js", [
      new sm.SourceNode(1, 0, "a.js", "function ", "f"),
      "f",
      "() {\n",
      new sm.SourceNode(2, 2, "a.js", [
        "return ",
        new sm.SourceNode(2, 9, "b.js", "value", "value"),
        ";\n",
      ]),
      "}\n",
    ]);
    node.setSourceContent("a.js", "function f() {\n  return value;\n}\n");
    node.prepend("/* head */\n").add("// tail\n").replaceRight(/tail/, "end");
    const walked: unknown[] = [];
    node.walk((chunk: string, original: any) =>
      walked.push([chunk, original.source, original.line, original.name]),
    );
    const result = node.toStringWithSourceMap({ file: "bundle.js" });
    const parsed = sm.SourceNode.fromStringWithSourceMap(
      result.code,
      new sm.SourceMapConsumer(result.map.toJSON()),
    );
    return [
      result.code,
      result.map.toString(),
      walked,
      parsed.toString() === result.code,
      node.join(", ").toString().length,
    ];
  });
  await step("sections", () => {
    const indexed = {
      version: 3,
      file: "all.js",
      sections: [
        { offset: { line: 0, column: 0 }, map: JSON.parse(text) },
        { offset: { line: 100, column: 10 }, map: JSON.parse(text) },
      ],
    };
    const consumer = new sm.SourceMapConsumer(indexed);
    return [
      consumer.sources,
      consumer.originalPositionFor({ line: 101, column: 30 }),
      consumer.originalPositionFor({ line: 2, column: 3 }),
    ];
  });
}

async function commander(loaded: any, step: Step): Promise<void> {
  const c = cjs(loaded);
  const build = () => {
    const log: unknown[] = [];
    const program = new c.Command("tool");
    program
      .exitOverride()
      .configureOutput({
        writeOut: (text: string) => log.push(["out", text]),
        writeErr: (text: string) => log.push(["err", text]),
      });
    program
      .version("1.2.3")
      .description("A tool")
      .option("-d, --debug", "debug output")
      .option("-p, --port <number>", "port", (value: string) => parseInt(value, 10), 8080)
      .option("-t, --tag <name...>", "tags")
      .option("--no-color", "no colour")
      .option("-c, --count", "count", (_value: string, previous: number) => previous + 1, 0)
      .addOption(
        new c.Option("-m, --mode <mode>", "mode")
          .choices(["fast", "slow"])
          .default("fast")
          .env("TOOL_MODE_UNSET"),
      )
      .requiredOption("-n, --name <name>", "name", "anon");
    program
      .command("serve <dir> [extra...]")
      .alias("s")
      .option("-w, --watch")
      .description("serve a directory")
      .action((dir: string, extra: string[], options: any) =>
        log.push(["serve", dir, extra, options]),
      );
    program
      .command("build")
      .argument("<target>", "target", (value: string) => value.toUpperCase())
      .argument("[level]", "level", "1")
      .action((target: string, level: string) => log.push(["build", target, level]));
    const nested = program.command("db").description("database");
    nested
      .command("migrate")
      .option("--dry")
      .action((options: any) => log.push(["migrate", options]));
    return { program, log };
  };
  const lines = [
    ["serve", "public", "a", "b", "-w", "-d"],
    ["-p", "3000", "--tag", "x", "y", "--no-color", "build", "web", "3"],
    ["db", "migrate", "--dry", "-ccc"],
    ["s", "dist"],
    ["--mode", "slow", "build", "x"],
    ["--mode", "bad", "build", "x"],
    ["serve"],
    ["unknown"],
    ["--bogus"],
    ["--help"],
    ["-V"],
    ["-p"],
    ["build", "a", "b", "c"],
    ["--", "serve", "-w"],
    ["serve", "dir", "--", "-w"],
    ["-dp", "99", "build", "q"],
    ["help", "serve"],
    ["srve", "x"],
  ];
  await step("parse", () =>
    lines.map((line) => {
      const { program, log } = build();
      try {
        program.parse(line, { from: "user" });
        return [log, program.opts(), program.args];
      } catch (error: any) {
        return [log, error.code, error.exitCode, error.message];
      }
    }),
  );
  await step("help", () => {
    const { program } = build();
    return [
      program.helpInformation(),
      program.commands.map((command: any) => [
        command.name(),
        command.aliases(),
        command.usage(),
        command.helpInformation().length,
      ]),
      program
        .createHelp()
        .visibleOptions(program)
        .map((option: any) => option.flags),
    ];
  });
}

async function deepEql(loaded: any, step: Step, random: () => number): Promise<void> {
  const eql = typeof loaded.default === "function" ? loaded.default : cjs(loaded);
  const make = (depth: number): unknown => {
    const pick = Math.floor(random() * (depth > 2 ? 6 : 12));
    switch (pick) {
      case 0:
        return Math.floor(random() * 3);
      case 1:
        return ["a", "b", ""][Math.floor(random() * 3)];
      case 2:
        return [null, undefined, NaN, -0, 0, true][Math.floor(random() * 6)];
      case 3:
        return new Date(Math.floor(random() * 2));
      case 4:
        return /a/gi;
      case 5:
        return Symbol.for("s");
      case 6:
        return Array.from({ length: Math.floor(random() * 3) }, () => make(depth + 1));
      case 7:
        return Object.fromEntries(
          ["x", "y"].slice(0, 1 + Math.floor(random() * 2)).map((key) => [key, make(depth + 1)]),
        );
      case 8:
        return new Map([[make(depth + 1), make(depth + 1)]]);
      case 9:
        return new Set([make(depth + 1), make(depth + 1)]);
      case 10:
        return new Uint8Array([Math.floor(random() * 2), 1]);
      default:
        return new Error(["a", "b"][Math.floor(random() * 2)]);
    }
  };
  const values = Array.from({ length: 90 }, () => make(0));
  // The package throws on some pairs with symbols. That is its behaviour, and it is compared too.
  const compare = (a: unknown, b: unknown) => {
    try {
      return eql(a, b);
    } catch (error) {
      return String(error);
    }
  };
  await step("pairs", () =>
    values.flatMap((a, index) => values.slice(index, index + 12).map((b) => compare(a, b))),
  );
  await step("special", () => {
    const loopA: any = { name: "loop" };
    loopA.self = loopA;
    const loopB: any = { name: "loop" };
    loopB.self = loopB;
    function args(..._rest: unknown[]) {
      return arguments;
    }
    return [
      eql(loopA, loopB),
      eql(args(1, 2), args(1, 2)),
      eql(args(1), [1]),
      eql(Object.create(null), {}),
      eql({ a: undefined }, {}),
      eql([1, , 3], [1, undefined, 3]),
      eql(new Number(1), 1),
      eql(Object("a"), Object("a")),
      eql(
        () => 1,
        () => 1,
      ),
      eql(-0, 0),
      eql(NaN, NaN),
      eql(new WeakMap(), new WeakMap()),
      eql({ a: 1 }, { a: 2 }, { comparator: () => true }),
      eql(
        { a: 1, b: { c: 2 } },
        { a: 1, b: { c: 3 } },
        {
          comparator: (left: unknown, right: unknown) =>
            typeof left === "number" && typeof right === "number" ? true : null,
        },
      ),
      eql(new Proxy({ a: 1 }, {}), { a: 1 }),
      eql(
        (function* () {
          yield 1;
        })(),
        (function* () {
          yield 1;
        })(),
      ),
    ];
  });
}

async function ms(loaded: any, step: Step, random: () => number): Promise<void> {
  const convert = cjs(loaded);
  await step("parse", () =>
    [
      "1s",
      "2 minutes",
      "3.5h",
      "-1d",
      "10w",
      "1y",
      "100",
      "1.5 hrs",
      "53 milliseconds",
      ".5m",
      "-.5 s",
      "5 fortnights",
      "",
      " 1s",
      "1e3",
      "ms",
      "9".repeat(120),
      "1 Y",
      "7 Days",
    ].map((text) => {
      try {
        return convert(text);
      } catch (error) {
        return String(error);
      }
    }),
  );
  await step("format", () =>
    Array.from({ length: 60 }, () => {
      const value = Math.floor((random() - 0.3) * 10 ** (1 + Math.floor(random() * 10)));
      return [value, convert(value), convert(value, { long: true })];
    }),
  );
  await step("errors", () =>
    [NaN, Infinity, undefined, null, {}, [], true].map((value) => {
      try {
        return convert(value);
      } catch (error) {
        return String(error);
      }
    }),
  );
}

export const targets: Target[] = [
  {
    name: "three.core",
    package: "three",
    entry: "build/three.core.js",
    keep: threeBuild,
    workload: threeWorkload,
  },
  {
    name: "three.core.min",
    package: "three",
    entry: "build/three.core.min.js",
    keep: threeBuild,
    workload: threeWorkload,
  },
  {
    name: "three.webgpu",
    package: "three",
    entry: "build/three.webgpu.js",
    keep: threeBuild,
    workload: async (T, step, random) => {
      await threeWorkload(T, step, random);
      await nodeWorkload(T, step);
    },
  },
  {
    name: "three.webgpu.min",
    package: "three",
    entry: "build/three.webgpu.min.js",
    keep: threeBuild,
    workload: async (T, step, random) => {
      await threeWorkload(T, step, random);
      await nodeWorkload(T, step);
    },
  },
  { name: "underscore", package: "underscore", entry: "underscore-umd.js", workload: underscore },
  {
    name: "underscore.min",
    package: "underscore",
    entry: "underscore-umd-min.js",
    workload: underscore,
  },
  { name: "semver", package: "semver", entry: "index.js", workload: semver },
  { name: "picomatch", package: "picomatch", entry: "index.js", workload: picomatch },
  { name: "json5", package: "json5", entry: "lib/index.js", workload: json5 },
  { name: "json5.min", package: "json5", entry: "dist/index.min.js", workload: json5 },
  {
    name: "diff-match-patch",
    package: "diff-match-patch",
    entry: "index.js",
    workload: diffMatchPatch,
  },
  { name: "zod", package: "zod", entry: "index.cjs", workload: zod },
  { name: "rxjs", package: "rxjs", entry: "dist/bundles/rxjs.umd.js", workload: rxjs },
  { name: "rxjs.min", package: "rxjs", entry: "dist/bundles/rxjs.umd.min.js", workload: rxjs },
  { name: "tslib", package: "tslib", entry: "tslib.js", workload: tslib },
  { name: "source-map-js", package: "source-map-js", entry: "source-map.js", workload: sourceMap },
  { name: "commander", package: "commander", entry: "index.js", workload: commander },
  { name: "deep-eql", package: "deep-eql", entry: "index.js", workload: deepEql },
  { name: "ms", package: "ms", entry: "index.js", workload: ms },
];
