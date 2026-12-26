// Emoji on a phone, as a page. emoji.sh compares each cell with a browser's picture of this page.
const cells = {
  alone: "😀",
  "beside text": "Hg😀gH",
  "one size smaller": '<span style="font-size:13px">Score 🏆 12</span>',
  family: "👨‍👩‍👧‍👦 👩‍🚀",
  flags: "🇯🇵🇧🇷🏴‍☠️",
  "skin tones": "👋🏻👋🏽👋🏿",
  "a glyph that is a mirror": "🏃‍➡️",
  "signs and digits": "❤️ 1️⃣ ⚠️",
  "colors around": '<span style="color:red">ab</span>🎮<span style="color:blue">cd</span>',
  "color with alpha": '<span style="color:rgba(0,0,0,.4)">a🍎b</span>',
  opacity: '<div style="opacity:.4">a🍎b</div>',
  transform: '<div style="width:60px;transform:rotate(20deg) scale(.8)">a🍎</div>',
  clip: '<div style="width:20px;height:30px;overflow:hidden">🍎</div>',
  "grey filter": '<div style="filter:grayscale(1)">🍎🎮</div>',
  "blur filter": '<div style="filter:blur(2px)">🍎🎮</div>',
  "blurred text": '<div style="filter:blur(2px)">Text</div>',
  "text-shadow": '<span style="text-shadow:4px 4px 0 #0a0">a🍎</span>',
  "three times": '<div style="font-size:14px;transform:scale(3);transform-origin:0 50%">🍎a</div>',
  input: '<input value="Hi 😀🍎" style="width:140px;height:40px;font:20px Arial;border:0">',
};
const top = 90;
Object.values(cells).forEach((html, i) => {
  const cell = document.createElement("div");
  cell.className = "cell";
  cell.style.left = `${16 + (i % 2) * 176}px`;
  cell.style.top = `${top + (i >> 1) * 64}px`;
  cell.innerHTML = html;
  document.body.append(cell);
});
const names = Object.keys(cells);
console.log("EMOJI " + JSON.stringify({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio, top, names }));
// A page that changes nothing after this must not be drawn again.
setTimeout(() => console.log("emoji ready"), 1500);
