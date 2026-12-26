// Pages at the edges of what CSS, SVG and fonts allow, where a renderer may give up: no size, huge
// sizes, no number, deep nesting, damaged fonts. probe-support.ts paints them.
import * as fonts from "./probe-fonts.ts";
import type { Paint } from "./probe-fonts.ts";

export interface ProbePage {
  readonly html: () => string;
  readonly width?: number;
  readonly height?: number;
}
export interface ProbeFonts {
  /** A TrueType font with the letters H, g, A and B. */
  readonly plain: Uint8Array;
  /** A variable font, with a text that it has. */
  readonly variable?: readonly [font: Uint8Array, text: string];
}

/** One page for each fault that we have corrected. */
export const corrected = [
  "filter blur(1e9px) and text",
  "filter blur(1000px)",
  "screen 5120x2880 opacity",
  "nest 1000 plain",
  "font glyf 1",
  "font without head",
  "color: no such color",
];

const infinity = "calc(infinity * 1px)";
const box = (css: string, inner = "x") =>
  `<div style="width:100px;height:60px;background:red;${css}">${inner}</div>`;
const repeat = (count: number, item: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => item(i)).join("");
const nest = (depth: number, css: string, tag = "div") =>
  `${`<${tag} style="${css}">`.repeat(depth)}x${`</${tag}>`.repeat(depth)}`;
const svg = (inner: string, size = 'viewBox="0 0 24 24" width="100" height="100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${inner}</svg>`;

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 8190)
    text += btoa(String.fromCharCode(...bytes.subarray(at, at + 8190)));
  return text;
}

/** A PNG of one color. It has one bit for each pixel and is not compressed, so it needs no zlib. */
export function plainPng(width: number, height: number, gray = 0): string {
  const crcOf = (bytes: Uint8Array) => {
    let crc = -1;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    return ~crc;
  };
  const chunk = (name: string, data: Uint8Array) => {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = name.charCodeAt(i);
    out.set(data, 8);
    view.setInt32(8 + data.length, crcOf(out.subarray(4, 8 + data.length)));
    return out;
  };
  const head = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 3, 0, 0, 0]);
  new DataView(head.buffer).setUint32(0, width);
  new DataView(head.buffer).setUint32(4, height);
  // All rows are zeros. The checksum of zlib of n zeros is (n mod 65521) << 16 | 1.
  const rows = height * (1 + Math.ceil(width / 8));
  const blocks = Math.ceil(rows / 65535);
  const data = new Uint8Array(2 + rows + 5 * blocks + 4);
  data.set([0x78, 1]);
  for (let i = 0; i < blocks; i++) {
    const size = Math.min(65535, rows - i * 65535);
    const last = i === blocks - 1 ? 1 : 0;
    data.set([last, size & 255, size >> 8, ~size & 255, (~size >> 8) & 255], 2 + i * 65540);
  }
  new DataView(data.buffer).setUint32(data.length - 4, (rows % 65521) * 65536 + 1);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head),
    chunk("PLTE", new Uint8Array([gray, gray, gray])),
    chunk("IDAT", data),
    chunk("IEND", new Uint8Array()),
  ];
  const file = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return `data:image/png;base64,${base64(file)}`;
}

const svgShapes: Record<string, string> = {
  "no height": '<rect width="0" height="5"/>',
  "huge stroke": '<path d="M0 0L9 9" stroke="red" stroke-width="1e30"/>',
  "dashes of 0": '<path d="M0 0L9 9" stroke="red" stroke-dasharray="0 0"/>',
  "tiny dashes": '<path d="M0 0L9 9" stroke="red" stroke-dasharray=".0001"/>',
  "negative dashes": '<path d="M0 0L9 9" stroke="red" stroke-dasharray="-1 2"/>',
  "huge path": '<path d="M0 0L1e30 1e30L0 1e38Z"/>',
  "path without a number": '<path d="M0 0L1e999 5Z"/>',
  "only moves": '<path d="M0 0M5 5" stroke="red"/>',
  "use of itself": '<g id="a"><use href="#a"/></g>',
  "two uses in a ring": '<g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g>',
  "pattern of 0":
    '<pattern id="p" width="0" height="0"><rect width="1" height="1"/></pattern><rect fill="url(#p)" width="9" height="9"/>',
  "tiny pattern":
    '<pattern id="p" width=".001" height=".001"><rect width="1" height="1"/></pattern><rect fill="url(#p)" width="9" height="9"/>',
  "pattern of itself":
    '<pattern id="p" width=".1" height=".1"><rect fill="url(#p)" width="1" height="1"/></pattern><rect fill="url(#p)" width="9" height="9"/>',
  "gradient of 0":
    '<radialGradient id="g" r="0"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient><rect fill="url(#g)" width="9" height="9"/>',
  "gradient outside of its circle":
    '<radialGradient id="g" fx="5" fy="5" r=".1" fr=".5"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></radialGradient><rect fill="url(#g)" width="9" height="9"/>',
  "gradient without stops": '<linearGradient id="g"/><rect fill="url(#g)" width="9" height="9"/>',
  "gradient of scale 0":
    '<linearGradient id="g" gradientTransform="scale(0)"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient><rect fill="url(#g)" width="9" height="9"/>',
  mask: '<mask id="m"><rect width="5" height="9" fill="#fff"/></mask><rect mask="url(#m)" width="9" height="9"/>',
  "mask of itself":
    '<mask id="m" mask="url(#m)"><rect width="5" height="9" fill="#fff"/></mask><rect mask="url(#m)" width="9" height="9"/>',
  "clip of itself":
    '<clipPath id="m" clip-path="url(#m)"><rect width="5" height="9"/></clipPath><rect clip-path="url(#m)" width="9" height="9"/>',
  blur: '<filter id="f"><feGaussianBlur stdDeviation="2"/></filter><rect filter="url(#f)" width="9" height="9"/>',
  "many filters":
    '<filter id="f"><feFlood flood-color="red" result="a"/><feTurbulence baseFrequency=".1"/><feDisplacementMap in2="a" scale="9"/><feMorphology radius="1e9"/><feComposite in2="a" operator="xor"/><feMerge><feMergeNode in="a"/></feMerge></filter><rect filter="url(#f)" width="9" height="9"/>',
  text: '<text x="0" y="9">Hg</text>',
  "text on a path": '<path id="q" d="M0 5L20 5"/><text><textPath href="#q">Hello</textPath></text>',
  "blend mode": '<rect width="9" height="9" style="mix-blend-mode:hue"/>',
  "300 groups": `${"<g opacity='.9'>".repeat(300)}<rect width="9" height="9"/>${"</g>".repeat(300)}`,
  "scale 0": '<g transform="scale(0)"><circle r="5" stroke="red"/></g>',
  "marker of itself":
    '<marker id="k"><path d="M0 0L1 1" marker-end="url(#k)"/></marker><path d="M0 0L9 9" marker-end="url(#k)"/>',
};

/** Every page, by its name. */
export function probePages({ plain, variable }: ProbeFonts): Map<string, ProbePage> {
  const pages = new Map<string, ProbePage>();
  const add = (name: string, html: () => string, width?: number, height?: number) =>
    pages.set(name, { html, width, height });
  const image = (width: number, height: number, style: string) =>
    `<img src="${plainPng(width, height, 200)}" style="${style}">`;

  for (const value of [
    ...["0", "1e-30", "1e9", "1e30", "1e38", "-1e9", "calc(NaN)", "calc(infinity)"].map(
      (n) => `scale(${n})`,
    ),
    ...[
      "translate(1e30px)",
      "translate(-1e9px,1e9px)",
      `translate(${infinity})`,
      "translateZ(1e30px)",
    ],
    ...["rotate(1e30deg)", "skewX(89.9999999deg)", "skewX(90deg)", "matrix(1,1,1,1,0,0)"],
    ...["perspective(1px) rotateY(89.99deg)", "perspective(0) rotateY(90deg)", "scale3d(1,1,0)"],
  ]) {
    add(`transform ${value}`, () => box(`transform:${value}`, "Hg &#x263A;"));
    add(`transform ${value} blur`, () => box(`transform:${value};filter:blur(4px)`));
    add(`transform ${value} clip`, () =>
      box(`transform:${value};overflow:hidden;border-radius:9px`, "<b>x</b>"),
    );
    add(`transform ${value} image`, () => box(`transform:${value}`, image(4, 4, "")));
  }
  for (const value of [
    ...["0", "1e-9px", "1000px", "1e9px", "1e30px", infinity].map((size) => `blur(${size})`),
    ...["drop-shadow(1e9px 1e9px 1e9px red)", "drop-shadow(0 0 0 red)", "opacity(0)", "url(#none)"],
    ...[
      "brightness(1e30)",
      "brightness(calc(NaN))",
      "contrast(1e30)",
      "hue-rotate(1e30deg)",
      "saturate(1e30)",
    ],
    "blur(2px) drop-shadow(1px 1px 1px red) blur(3px) sepia(1) blur(1px)",
  ]) {
    add(`filter ${value}`, () => box(`filter:${value}`));
    add(`backdrop ${value}`, () => `text${box(`backdrop-filter:${value};background:none`)}`);
  }
  add(
    "filter blur(1e9px) and text",
    () => `text${box("filter:blur(1e9px)")}${box("text-shadow:0 0 1e9px red")}`,
  );
  for (const value of [
    ...[
      "0 0 1e9px",
      "0 0 0 1e9px",
      "0 0 0 -1e9px",
      "1e30px 0 5px",
      "0 0 1e-9px",
      `0 0 ${infinity}`,
    ],
    ...["inset 0 0 1e9px", "inset 0 0 0 1e9px"],
  ])
    add(`box-shadow ${value}`, () => box(`box-shadow:${value} red;border-radius:9px`));
  for (const value of ["0 0 1e9px", "1e30px 0 1px", "0 0 1e-9px"])
    add(`text-shadow ${value}`, () => box(`text-shadow:${value} red`));
  const separable =
    "multiply screen overlay darken lighten color-dodge color-burn hard-light soft-light";
  const others = "difference exclusion hue saturation color luminosity plus-lighter plus-darker";
  for (const mode of `${separable} ${others}`.split(" ")) {
    add(`mix-blend ${mode}`, () => box("") + box(`mix-blend-mode:${mode};margin-top:-30px`));
    add(`background-blend ${mode}`, () =>
      box(`background:linear-gradient(red,blue),green;background-blend-mode:${mode}`),
    );
  }
  for (const size of ["0px", "0.0001px", "1e6px", "1e9px", "1e30px", infinity])
    for (const [name, css, text] of [
      ["font-size", `font-size:${size}`, "Hg"],
      ["stroke", `-webkit-text-stroke:${size} red`, "Hg"],
      ["radius", `border-radius:${size}`, "x"],
      ["border", `border:${size} dashed red`, "x"],
      ["dotted border", `border:${size} dotted red`, "x"],
      ["width", `width:${size};height:${size}`, "x"],
      ["outline", `outline:${size} solid red;outline-offset:${size}`, "x"],
      ["letter-spacing", `letter-spacing:${size}`, "Hg"],
      ["lines", `width:${size}`, "Hg gg gg"],
      ["underline", `text-decoration:underline wavy red ${size}`, "Hg"],
    ] as const)
      add(`${name} ${size}`, () => box(css, text));
  for (const value of [
    ...["red,red", "red 50%,blue 50%", "red 0 0", "1e30deg,red,blue", "in oklch,red,blue"].map(
      (list) => `linear-gradient(${list})`,
    ),
    ...["red calc(NaN * 1%),blue", "red -1e30px,blue 1e30px"].map(
      (list) => `linear-gradient(${list})`,
    ),
    ...["0", "1e-9px", "1e30px"].map((end) => `repeating-linear-gradient(red 0,blue ${end})`),
    ...["0px", "0px 5px at 0 0", "1e30px"].map((size) => `radial-gradient(${size},red,blue)`),
    ...["repeating-radial-gradient(red 0,blue 0)", "conic-gradient(red,blue)"],
    ...["conic-gradient(from 1e30deg,red,blue)", "repeating-conic-gradient(red 0,blue 0)"],
    "repeating-conic-gradient(red 0 1e-9deg,blue 0 2e-9deg)",
  ]) {
    add(`gradient ${value}`, () => box(`background:${value}`));
    add(`tiny ${value}`, () => box(`width:0;height:0;padding:0.001px;background:${value}`, ""));
  }
  add("gradient of 5000 stops", () =>
    box(`background:linear-gradient(${repeat(5000, (i) => `${i ? "," : ""}hsl(${i} 90% 50%)`)})`),
  );
  const dot = (css: string) => `<i style="display:inline-block;width:4px;height:4px;${css}"></i>`;
  add("5000 gradients", () =>
    repeat(5000, (i) =>
      dot(
        `background:linear-gradient(hsl(${i % 360} 90% ${i % 97}%),hsl(${(i * 7) % 360} 50% ${i % 89}%))`,
      ),
    ),
  );
  for (const size of ["0", "1e-9px", "0.01px", "1e9px", "1e30px"])
    add(`background-size ${size}`, () =>
      box(`background:url(${plainPng(4, 4)}) 0 0/${size} ${size}`),
    );
  add("gradient of a tiny size", () =>
    box("background:linear-gradient(red,blue) 0 0/0.01px 0.01px"),
  );

  for (const [width, height] of [
    [1, 20_000],
    [20_000, 1],
    [9000, 9000],
    [1, 70_000],
  ] as const)
    add(`image ${width}x${height}`, () => image(width, height, "max-width:50px"));
  add("image drawn with 0x0", () => image(4, 4, "width:0;height:0"));
  add("image drawn huge", () => image(4, 4, "width:1e9px;height:1e9px"));
  add("250 images", () =>
    repeat(250, (i) => `<img src="${plainPng(32 + (i >> 3), 32, i)}" width=8 height=8>`),
  );
  add("60 images of 1024", () =>
    repeat(60, (i) => `<img src="${plainPng(1024, 1024, i)}" width=20 height=20>`),
  );
  for (const value of ["auto", "crisp-edges", "pixelated", "smooth", "high-quality"])
    add(`image-rendering ${value}`, () =>
      image(4, 4, `image-rendering:${value};width:90px;transform:rotate(9deg)`),
    );

  for (const [name, css, tag] of [
    ["plain", ""],
    ["spans", "", "span"],
    ["flex", "display:flex"],
    ["transform", "transform:scale(1.5)"],
    ["clip", "overflow:hidden;border-radius:3px"],
  ] as const)
    for (const depth of [20, 200, 1000]) add(`nest ${depth} ${name}`, () => nest(depth, css, tag));
  // Each of these is a layer of its own. With more than about 800 in each other, or 800 with a
  // blend mode side by side, one picture needs more command buffers than wgpu allows on Metal
  // (4096), and the GPU device is lost.
  for (const [name, css] of [
    ["opacity", "opacity:.99"],
    ["blend", "mix-blend-mode:multiply"],
    ["blur", "filter:blur(1px)"],
    ["backdrop", "backdrop-filter:blur(1px)"],
  ] as const)
    for (const depth of [20, 200]) add(`nest ${depth} ${name}`, () => nest(depth, css));
  const letter = (css: string) => `<i style="display:inline-block;${css}">x</i>`;
  add("400 blurs", () => letter("filter:blur(2px)").repeat(400));
  add("5000 fades", () => letter("opacity:.5").repeat(5000));
  add("400 backdrops", () => letter("backdrop-filter:blur(2px)").repeat(400));
  add(
    "200000 letters",
    () => `<div style="font-size:2px;line-height:2px">${"Hg ".repeat(66_000)}</div>`,
  );
  add("20000 colors", () =>
    repeat(20_000, (i) => dot(`background:#${(i * 7).toString(16).padStart(6, "0")}`)),
  );
  add("60000 rounded", () => dot("border-radius:2px;background:red").repeat(60_000));

  for (const shape of [
    ...["0 0", "0 0,0 0,0 0", "0 0,1e30px 0,0 1e30px"].map((points) => `polygon(${points})`),
    ...["M0 0", "M0 0L1e30 1e30L0 9Z", "", "M0 0A0 0 0 0 0 5 5"].map((path) => `path('${path}')`),
    ...["circle(0)", "circle(1e30px)", "ellipse(0 5px)", "inset(1e9px)"],
  ])
    add(`clip-path ${shape}`, () => box(`clip-path:${shape}`));
  for (const value of [
    ...["linear-gradient(#000,transparent)", "radial-gradient(0px,#000,transparent)", "url(#none)"],
    "none,linear-gradient(red,blue)",
  ])
    for (const size of ["", "0 0/0 0", "0 0/0.001px", "0 0/1e30px"])
      add(`mask ${value} ${size}`, () => box(`mask:${value} ${size}`));

  for (const [name, shape] of Object.entries(svgShapes)) {
    add(`svg ${name}`, () => svg(shape));
    add(
      `svg image ${name}`,
      () => `<img width=90 src="data:image/svg+xml;base64,${btoa(svg(shape))}">`,
    );
  }
  const square = '<rect width="9" height="9"/>';
  add("svg without a view", () => svg(square, 'viewBox="0 0 0 0" width="100" height="100"'));
  add("svg of 0", () => svg(square, 'width="0" height="0"'));
  add(
    "svg image huge",
    () => `<img src="data:image/svg+xml;base64,${btoa(svg(square, 'width="1e9" height="1e9"'))}">`,
  );

  for (const [width, height] of [
    [1, 1],
    [1, 5000],
    [8192, 8],
  ] as const)
    add(`window ${width}x${height}`, () => `Hello${box("filter:blur(3px)")}`, width, height);
  for (const [width, height] of [
    [4200, 600],
    [5120, 2880],
    [600, 5000],
    [8000, 200],
  ] as const)
    for (const [name, css] of Object.entries({
      opacity: "opacity:.5",
      blur: "filter:blur(4px)",
      gray: "filter:grayscale(1)",
      "drop shadow": "filter:drop-shadow(2px 2px 3px red)",
      blend: "mix-blend-mode:multiply",
      backdrop: "backdrop-filter:blur(4px)",
      clip: "border-radius:9px;overflow:hidden",
      "clip path": "clip-path:circle(50%)",
      mask: "mask:linear-gradient(#000,transparent)",
      "box shadow": "box-shadow:0 0 30px red",
      "text shadow": "text-shadow:2px 2px 3px red",
    }))
      add(
        `screen ${width}x${height} ${name}`,
        () =>
          `<div style="position:absolute;inset:0;background:linear-gradient(red,blue);${css}">${"Hg wide text ".repeat(40)}</div>`,
        width,
        height,
      );

  // From here on the fonts. Chrome shows the letters of a font that it refuses in another font.
  const face = (font: Uint8Array, text: string, css = "") =>
    `<style>@font-face{font-family:F;src:url(data:font/ttf;base64,${base64(font)});font-weight:1 1000}</style>` +
    `<p style="font:60px F;margin:0;${css}">${text}</p>`;
  const tables = fonts.tablesOf(plain);
  const changed = (all: fonts.Tables, name: string, table?: Uint8Array) => {
    const next = new Map(all);
    if (table) next.set(name, table);
    else next.delete(name);
    return fonts.fontOf(next);
  };
  const steps = [200, 50, 10, 3];
  for (const [name, table] of tables)
    steps.forEach((share, i) =>
      add(`font ${name} ${i}`, () => {
        const font = changed(tables, name, fonts.damage(table, share, i));
        return `${face(font, "Hg AbcWxyz &amp; 0123 fi é", "font-size:30px")}<p style="font:italic 700 90px F;transform:rotate(9deg)">QRSTU</p>`;
      }),
    );
  for (const name of tables.keys())
    add(`font without ${name}`, () => face(changed(tables, name), "Hg AbcWxyz"));
  add("font cut short", () => face(plain.subarray(0, plain.length >> 1), "Hg AbcWxyz"));

  const [H, g, A, B] = [..."HgAB"].map((letter) => fonts.glyphOf(plain, letter)) as [
    number,
    number,
    number,
    number,
  ];
  const {
    solid,
    clip,
    layers,
    glyphAgain,
    translate,
    scale,
    composite,
    linear,
    radial,
    sweep,
    stops,
  } = fonts;
  const [red, blue] = [solid(0), solid(2)];
  const shape = (paint: Paint = red) => clip(A, paint);
  const line = stops([
    [0, 0],
    [1, 2],
  ]);
  const chain = (length: number, wrap: (paint: Paint) => Paint) => {
    let paint = shape();
    for (let i = 0; i < length; i++) paint = wrap(paint);
    return paint;
  };
  const same = (length: number, paint: Paint) => Array.from({ length }, () => paint);
  /** What H is, the layers of the font, and what g is. */
  type Color = readonly [H: Paint, layers?: Paint[], g?: Paint];
  const colors: Record<string, () => Color> = {
    good: () => [shape()],
    "two shapes": () => [composite(shape(), 3, translate(shape(blue), 200, 200))],
    itself: () => [glyphAgain(H)],
    "two in a ring": () => [glyphAgain(g), [], glyphAgain(H)],
    "itself in a layer": () => [layers(1, 0), [glyphAgain(H)]],
    "itself in a composite": () => [composite(glyphAgain(H), 3, glyphAgain(H))],
    "a layer of itself": () => [layers(1, 0), [layers(1, 0)]],
    "255 layers of themselves": () => [layers(255, 0), same(255, layers(255, 0))],
    // 2 to the power of 30 shapes.
    "layers that double": () => [
      layers(2, 0),
      Array.from({ length: 60 }, (_, i) => (i < 58 ? layers(2, (i >> 1) * 2 + 2) : shape())),
    ],
    "255 of 255 of 255 layers": () => [
      layers(255, 0),
      [...same(255, layers(255, 255)), ...same(255, layers(255, 510)), ...same(255, shape())],
    ],
    "20000 layers in turn": () => [
      layers(1, 0),
      Array.from({ length: 20_000 }, (_, i) => (i < 19_999 ? layers(1, i + 1) : shape())),
    ],
    "layers past the end": () => [layers(9, 1e9), [shape()]],
    "no such glyph": () => [glyphAgain(65535)],
    "no such outline": () => [clip(65535, red)],
    "no such color": () => [shape(solid(999))],
    "no such color in a gradient": () => [
      shape(
        linear(
          stops([
            [0, 0],
            [1, 999],
          ]),
          0,
          0,
          500,
          500,
          0,
          500,
        ),
      ),
    ],
    "color of the text": () => [shape(solid(0xffff))],
    "alpha of 1.9": () => [shape(solid(0, 1.9))],
    "alpha below 0": () => [shape(solid(0, -2))],
    "300 clips": () => [chain(300, (paint) => clip(B, paint))],
    "3000 clips": () => [chain(3000, (paint) => clip(B, paint))],
    "3000 moves": () => [chain(3000, (paint) => translate(paint, 32767, 32767))],
    "3000 scales": () => [chain(3000, (paint) => scale(paint, 1.99, 1.99))],
    "200 composites": () => [chain(200, (paint) => composite(paint, 5, shape(blue)))],
    "3000 composites": () => [chain(3000, (paint) => composite(paint, 5, red))],
    "composite without a shape": () => [composite(red, 3, blue)],
    "color without a shape": () => [red],
    "an unknown mode": () => [composite(shape(), 200, red)],
    "an unknown paint": () => [[99, 0, 0]],
    "scale 0": () => [scale(shape(), 0, 0)],
    "skew by 90 degrees": () => [fonts.skew(shape(), 0.5, 0.5)],
    rotated: () => [fonts.rotate(shape(), 1.9)],
    "huge transform": () => [fonts.transform(shape(), [32767, 32767, -32767, 32767, 32767, 32767])],
    "flat transform": () => [
      fonts.transform(shape(linear(line, 0, 0, 500, 0, 0, 500)), [1, 1, 1, 1, 0, 0]),
    ],
    "linear gradient": () => [shape(linear(line, 0, 0, 500, 500, 0, 500))],
    "gradient of one point": () => [shape(linear(line, 5, 5, 5, 5, 5, 5))],
    "gradient of parallel lines": () => [shape(linear(line, 0, 0, 500, 0, 900, 0))],
    "gradient without stops": () => [shape(linear(stops([]), 0, 0, 500, 500, 0, 500))],
    "gradient of one stop": () => [shape(linear(stops([[0.5, 0]]), 0, 0, 500, 500, 0, 500))],
    "gradient of 5000 colors": () => [
      shape(
        linear(
          stops(Array.from({ length: 5000 }, (_, i) => [i / 5000, i % 3])),
          0,
          0,
          500,
          500,
          0,
          500,
        ),
      ),
    ],
    "gradient backwards": () => [
      shape(
        linear(
          stops(
            [
              [1.9, 0],
              [-1.9, 2],
              [0, 1],
            ],
            1,
          ),
          0,
          0,
          500,
          500,
          0,
          500,
        ),
      ),
    ],
    "gradient that repeats nothing": () => [
      shape(
        linear(
          stops(
            [
              [0.5, 0],
              [0.5, 2],
            ],
            1,
          ),
          0,
          0,
          500,
          500,
          0,
          500,
        ),
      ),
    ],
    "radial gradient": () => [shape(radial(line, 200, 200, 0, 400, 400, 900))],
    "radial gradient of 0": () => [shape(radial(line, 0, 0, 0, 0, 0, 0))],
    "radial gradient between equal circles": () => [
      shape(
        radial(
          stops(
            [
              [0, 0],
              [1, 2],
            ],
            1,
          ),
          100,
          100,
          50,
          100,
          100,
          50,
        ),
      ),
    ],
    "huge radial gradient": () => [
      shape(
        radial(
          stops(
            [
              [0, 0],
              [1, 2],
            ],
            2,
          ),
          -32768,
          32767,
          65535,
          32767,
          -32768,
          1,
        ),
      ),
    ],
    "sweep gradient": () => [shape(sweep(line, 300, 300, 0, 1.9))],
    "sweep gradient of 0": () => [
      shape(
        sweep(
          stops(
            [
              [0, 0],
              [1, 2],
            ],
            1,
          ),
          300,
          300,
          0.5,
          0.5,
        ),
      ),
    ],
    "sweep gradient backwards": () => [
      shape(
        sweep(
          stops(
            [
              [0, 0],
              [1, 2],
            ],
            2,
          ),
          300,
          300,
          1,
          -1,
        ),
      ),
    ],
  };
  for (let mode = 0; mode < 28; mode++)
    colors[`mode ${mode}`] = () => [composite(shape(), mode, translate(shape(blue), 150, 150))];
  const colored = ([first, more, second]: Color, change = (table: Uint8Array) => table) =>
    fonts.withColors(
      plain,
      change(fonts.colorTable({ [H]: first, ...(second && { [g]: second }) }, more)),
    );
  for (const [name, color] of Object.entries(colors))
    add(`color: ${name}`, () => face(colored(color()), "HgH"));
  for (const css of [
    ...["0.01px", "3000px", "1e9px"].map((size) => `font-size:${size}`),
    ...[
      "transform:rotate(9deg) scale(3)",
      "transform:scale(1e30)",
      "font-style:italic;font-weight:900",
    ],
    ...["filter:blur(3px)", "text-shadow:2px 2px 3px red", "-webkit-text-stroke:3px red"],
  ])
    for (const name of ["two shapes", "linear gradient", "huge radial gradient", "itself"])
      add(`color: ${name}, ${css}`, () => face(colored(colors[name]!()), "HgH", css));
  for (let i = 0; i < 48; i++)
    add(`color: damaged ${i}`, () => {
      const parts = [
        shape(linear(line, 0, 0, 500, 500, 0, 500)),
        composite(
          shape(radial(line, 200, 200, 0, 400, 400, 900)),
          i % 28,
          fonts.rotate(shape(blue), 0.3),
        ),
        fonts.transform(shape(sweep(line, 300, 300, 0, 1.9)), [1, 0.2, 0, 1, 50, 0]),
        scale(shape(), 0.5, 1.5),
      ];
      const second = composite(glyphAgain(H), 3, shape(blue));
      const share = [60, 20, 8][i % 3]!;
      return face(
        colored([layers(4, 0), parts, second], (table) => fonts.damage(table, share, i)),
        "HgH",
      );
    });

  if (!variable) return pages;
  const [font, text] = variable;
  const parts = fonts.tablesOf(font);
  for (const css of [
    ...["font-weight:1", "font-weight:1000", "font-weight:351.5;font-stretch:77%"],
    ...["'wght' 1e30,'wdth' -1e30", "'wght' calc(infinity),'none' 5", "'wght' 1,'wght' 900"].map(
      (list) => `font-variation-settings:${list}`,
    ),
    "font-variation-settings:'opsz' 0,'slnt' -90;font-style:oblique 80deg",
  ])
    add(`variable: ${css}`, () => face(font, text, css));
  add("variable: 3000 axes", () =>
    face(
      font,
      text,
      `font-variation-settings:${repeat(3000, (i) => `${i ? "," : ""}'a${1000 + (i % 1000)}' ${i}`).replaceAll("'a1", "'a")}`,
    ),
  );
  for (const name of parts.keys()) {
    [400, 100, 40, 15, 6, 3].forEach((share, i) =>
      add(`variable: damaged ${name} ${i}`, () =>
        face(
          changed(parts, name, fonts.damage(parts.get(name)!, share, i)),
          text,
          `font-weight:${[1, 350, 900][i % 3]}`,
        ),
      ),
    );
    add(`variable: without ${name}`, () => face(changed(parts, name), text, "font-weight:900"));
  }
  return pages;
}
