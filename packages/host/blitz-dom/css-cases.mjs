// One feature per case: [name, css, body]. The base page is dark with a striped
// backdrop so transparency, filters and clipping all change pixels.
const box = '<div class="t"></div>';
const words = '<div class="t">Ag</div>';
export const cases = [
  ["(page only)", "", box],
  ["(plain text)", ".t{font:700 50px sans-serif}", words],
  ["button box-sizing", ".t{display:block;width:100%;padding:12px 30px;border:2px solid #fff}", '<button class="t">Go</button>'],
  ["input box-sizing", ".t{display:block;box-sizing:content-box;width:60px;padding:12px;border:2px solid #fff}", '<input class="t">'],
  ["button cursor and appearance", ".t{color:#fff;background:#2e2e3a;border:0;padding:10px 20px}", '<button class="t">Go</button>'],
  ["text-shadow", ".t{font:700 50px sans-serif;text-shadow:0 0 12px #8c7cff,0 3px 0 red}", words],
  ["box-shadow", ".t{width:90px;height:40px;background:#333;box-shadow:0 8px 20px #000,0 0 20px #7b2fff}", box],
  ["inset box-shadow", ".t{width:90px;height:60px;background:#888;box-shadow:inset 0 4px 10px #000}", box],
  ["backdrop-filter", ".t{width:120px;height:70px;backdrop-filter:blur(8px)}", box],
  ["filter blur", ".t{width:90px;height:50px;background:red;filter:blur(6px)}", box],
  ["filter drop-shadow", ".t{width:60px;height:40px;background:#888;filter:drop-shadow(0 6px 6px red)}", box],
  ["linear-gradient", ".t{width:120px;height:70px;background:linear-gradient(165deg,red,lime 55%,blue)}", box],
  ["radial-gradient", ".t{width:120px;height:70px;background:radial-gradient(circle at 30% 30%,red,transparent 60%)}", box],
  ["conic-gradient", ".t{width:90px;height:70px;background:conic-gradient(red,lime,blue,red)}", box],
  ["gradient border mask", ".t{width:100px;height:60px;padding:4px;box-sizing:border-box;background:red;mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);mask-composite:exclude}", '<div class="t"></div>'],
  ["background-clip text", ".t{font:700 50px sans-serif;background:linear-gradient(red,blue);background-clip:text;color:transparent}", words],
  ["-webkit-background-clip text", ".t{font:700 50px sans-serif;background:linear-gradient(red,blue);-webkit-background-clip:text;-webkit-text-fill-color:transparent}", words],
  ["clip-path polygon", ".t{width:90px;height:70px;background:red;clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)}", box],
  ["outline", ".t{width:80px;height:40px;background:#333;outline:3px solid cyan;outline-offset:4px}", box],
  ["outline radius", ".t{width:80px;height:40px;background:#333;border-radius:12px;outline:3px solid cyan;outline-offset:4px}", box],
  ["border-radius overflow", ".t{width:90px;height:60px;border-radius:20px;overflow:hidden}.t i{display:block;height:60px;background:red}", '<div class="t"><i></i></div>'],
  ["skew transform", ".t{width:60px;height:50px;background:red;transform:translateX(30px) skewX(-18deg) scale(.9)}", box],
  ["min() clamp() calc()", ".t{width:min(120px,calc(100vw - 44px));height:clamp(20px,8vw,58px);background:red}", box],
  ["inset", ".t{position:absolute;inset:10px 40px;background:red}", box],
  ["dvh", ".t{width:40px;height:50dvh;background:red}", box],
  ["custom properties", ":root{--a:red}.t{width:60px;height:40px;background:var(--a)}", box],
  ["grid", ".t{display:grid;grid-template-columns:1fr 2fr;gap:8px;width:150px}.t i{height:40px;background:red}", '<div class="t"><i></i><i></i></div>'],
  ["aspect-ratio", ".t{width:90px;aspect-ratio:3/2;background:red}", box],
  ["pseudo elements", ".t{position:relative;width:80px;height:50px}.t::before{content:'';position:absolute;inset:0 40px 0 0;background:red}", '<div class="t"></div>'],
  ["font-variant-numeric", ".t{font:30px sans-serif;font-variant-numeric:tabular-nums}", '<div class="t">1111</div>'],
  ["letter-spacing uppercase", ".t{font:24px sans-serif;letter-spacing:.2em;text-transform:uppercase}", words],
  ["mix-blend-mode", ".t{width:90px;height:60px;background:red;mix-blend-mode:difference}", box],
  ["opacity group", ".t{width:90px;height:60px;background:red;opacity:.4}", box],
  ["focus-visible", ".t:focus-visible{outline:4px solid cyan}.t{width:80px;height:40px;border:0;background:#333}", '<button class="t" autofocus></button>'],
];
export const document = (css, body) =>
  `<!doctype html><html><head><style>html,body{margin:0;height:100%}body{padding:16px;box-sizing:border-box;color:#fff;` +
  `background:repeating-linear-gradient(90deg,#123 0 12px,#456 12px 24px)}${css}</style></head><body>${body}</body></html>`;
export const size = { width: 240, height: 140 };
