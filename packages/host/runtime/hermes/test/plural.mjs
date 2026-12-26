// node plural.mjs: the rules of apis/intl-plural.ts for every language that Node's ICU has. Node
// also stands in for the phone's system, which gets a number without its zeros.
const codes =
  `af ak am an ar as ast az be bg bho blo bm bn br bs ca ce ceb cs csw cv cy da de dsb dz
  ee el en eo es et eu fa ff fi fil fo fr fur fy ga gd gl gsw gu guw gv ha haw he hi hnj hr hsb hu hy
  ia id ig ii io is it iu ja jbo jgo jmc jv ka kab kaj kcg kde kea kk kkj kl km kn ko ks ksb ksh ku kw
  ky lag lb lg lij lkt ln lo lt lv mas mg mgo mk ml mn mr ms mt my nah naq nb nd ne nl nn nnh no nqo nr
  nso ny nyn om or os osa pa pap pcm pl prg ps pt pt-PT rm ro rof ru rwk sah saq sat sc scn sd sdh se
  seh ses sg shi si sk sl sma smi smj smn sms sn so sq sr ss ssy st su sv sw syr ta te teo th ti tig tk
  tl tn to tpi tr ts tzm ug uk und ur uz ve vec vi vo vun wa wae wo xh xog yi yo yue zh zu`.split(
    /\s+/,
  );
const systems = Object.fromEntries(codes.map((code) => [code, new Intl.PluralRules(code)]));
globalThis.hyloHermes = {
  print() {},
  plural: (value, locale) => systems[locale].select(value),
};
const { pluralRules } = await import("../apis/intl-plural.ts");
const Ours = pluralRules(Intl.NumberFormat, (locales) => locales);
const numbers = Array.from({ length: 2101 }, (_, number) => number);
numbers.push(1e4, 1e5, 1e6, 2e6, 1000001, -1, 0.1, 0.5, 1.1, 1.5, 2.1, 10.1, NaN, Infinity);
let checked = 0;
let bad = 0;
for (const code of codes) {
  if (new Intl.NumberFormat(code).resolvedOptions().locale !== code) continue;
  for (const options of [
    { type: "ordinal" },
    {},
    { minimumFractionDigits: 1 },
    { maximumFractionDigits: 0 },
  ]) {
    const theirs = new Intl.PluralRules(code, options);
    const ours = new Ours(code, options);
    const wrong = numbers.filter((number) => theirs.select(number) !== ours.select(number));
    checked += numbers.length;
    if (!wrong.length) continue;
    bad++;
    const [first] = wrong;
    console.log(
      `FAILED ${code} ${JSON.stringify(options)}: ${wrong.length}, such as ${first}, ` +
        `${ours.select(first)} for ${theirs.select(first)}`,
    );
  }
}
console.log(bad ? `FAILED: ${bad}` : `all ${checked} numbers have the category of ICU`);
process.exitCode = bad ? 1 : 0;
