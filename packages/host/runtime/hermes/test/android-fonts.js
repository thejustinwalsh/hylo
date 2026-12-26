// The fonts of Android, as a page. android-fonts.sh compares the widths with Android's WebView.
const text = "Wing jab 0O1l fi&";
const widths = {};
const measure = (name, element) => {
  element.style.cssText += ";position:absolute;top:-900px;white-space:nowrap;font-size:100px";
  document.body.append(element);
  widths[name] = Math.round(element.getBoundingClientRect().width);
  element.remove();
};
const make = (tag, family = "", content = text) => {
  const element = document.createElement(tag);
  element.textContent = content;
  element.style.fontFamily = family;
  return element;
};
const families = [
  ...["", "sans-serif", "serif", "monospace", "system-ui", "cursive", "fantasy"],
  ...["Arial", "Helvetica", "Verdana", "Roboto", '"Times New Roman"', "Times", "Georgia"],
  ...['"Courier New"', "Courier", "Monaco", '"No Such Font"', '"No Such Font", monospace'],
  ...['"No Such Font", Georgia', "ARIAL"],
];
document.body.style.margin = "60px 8px 0";
for (const family of families) {
  measure(family || "no family", make("span", family));
  document.body.append(make("p", family, `${text} 🇯🇵😀 ${family || "no family"}`));
}
for (const tag of ["pre", "code", "kbd", "button", "b", "h1"]) measure(`<${tag}>`, make(tag));
measure("flags", make("span", "", "🇯🇵🇧🇷🇺🇸"));
measure("a flag of tags", make("span", "", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"));
measure("an emoji", make("span", "", "😀"));
// The page's own rules must win over the browser's.
for (const rule of ["html", "body", "*", ":root"]) {
  const style = make("style", "", `${rule} { font-family: monospace }`);
  document.head.append(style);
  measure(`${rule} {}`, make("span"));
  style.remove();
}
document.body.append(make("p", "", "🇫🇷 🏴󠁧󠁢󠁥󠁮󠁧󠁿 🏴 🏳️ 🏳️‍🌈 🏴‍☠️ 👩‍👩‍👧 🇦🇺🇦🇹 🇫 1️⃣ #️⃣ ❤️ ❤ ☺ 👍🏽"));
const row = document.createElement("div");
row.innerHTML = `<svg width="380" height="70" font-size="16"><text y="16">${text} svg</text>
<text y="38" font-family="serif">${text} svg, serif</text>
<text y="60" font-family="No Such Font">${text} svg, no such font</text></svg><br>
<input value="input ${text}"><button>button ${text}</button><textarea rows="1">textarea</textarea>
<select><option>select</option></select><pre style="margin:4px 0">pre ${text}</pre>`;
document.body.append(row);
console.log("WIDTHS " + JSON.stringify(widths));
// The WebView tells its title, of which it keeps only the start.
document.title = "WIDTHS " + JSON.stringify(Object.values(widths));
setTimeout(() => console.log("fonts ready"), 1000);
