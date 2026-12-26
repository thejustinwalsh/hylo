// One feature per case: [name, css, body]. The base page is dark with a striped
// backdrop so transparency, filters and clipping all change pixels.
const box = '<div class="t"></div>';
const words = '<div class="t">Ag</div>';
export const cases = [
  ["text 40/22", ".t{font:40px/22px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 40/22", ".t{font:40px/22px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 40/22", ".t{font:40px/22px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 60/33", ".t{font:60px/33px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 60/33", ".t{font:60px/33px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 60/33", ".t{font:60px/33px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 100/55", ".t{font:100px/55px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 100/55", ".t{font:100px/55px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 100/55", ".t{font:100px/55px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 120/66", ".t{font:120px/66px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 120/66", ".t{font:120px/66px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 120/66", ".t{font:120px/66px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 136/75", ".t{font:136px/75px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 136/75", ".t{font:136px/75px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 136/75", ".t{font:136px/75px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 160/88", ".t{font:160px/88px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 160/88", ".t{font:160px/88px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 160/88", ".t{font:160px/88px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
  ["text 200/110", ".t{font:200px/110px sans-serif;margin-top:40px}", '<div class="t">Hg</div>'],
  ["emoji 200/110", ".t{font:200px/110px sans-serif;margin-top:40px}", '<div class="t">😀</div>'],
  ["both 200/110", ".t{font:200px/110px sans-serif;margin-top:40px}", '<div class="t">H😀</div>'],
];
export const document = (css, body) =>
  `<!doctype html><html><head><style>html,body{margin:0;height:100%}body{padding:16px;box-sizing:border-box;color:#fff;` +
  `background:repeating-linear-gradient(90deg,#123 0 12px,#456 12px 24px)}${css}</style></head><body>${body}</body></html>`;
export const size = { width: 240, height: 140 };
