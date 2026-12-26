const main = document.getElementById("main");
const out = [];
main.style.cssText = "width:400px;font:16px/20px Arial";
const r = (e) => { const b = e.getBoundingClientRect(), m = main.getBoundingClientRect(); return [b.x - m.x, b.y - m.y, b.width, b.height].map((v) => Math.round(v * 100) / 100); };
for (const [size, line] of [[10, "normal"], [16, "20px"], [16, "normal"], [17, "1.5"], [20, "normal"], [32, "1"], [48, "normal"]])
  for (const align of ["sub", "super", "middle", "text-top", "text-bottom", "top", "bottom", "4px", "20%", "baseline"]) {
    main.innerHTML = `<div style="font:${size}px/${line} Arial">a<span>x</span><s style="text-decoration:none;font-size:${size / 2}px;vertical-align:${align}">b</s><i style="display:inline-block;width:5px;height:7px;vertical-align:${align}"></i></div>`;
    out.push([size, line, align, r(main.firstChild)[3], r(main.querySelector("span"))[1], r(main.querySelector("s")).slice(1).filter((_, i) => i !== 1), r(main.querySelector("i"))[1]]);
  }
for (const html of ["x<sub>2</sub>y<sup>3</sup>", "<sub>a<sub>b<sub>c</sub></sub></sub>", "<fieldset><legend>Hi</legend>text</fieldset>", "<fieldset style='padding:0;border:4px solid red;margin:0'><legend style='font-size:30px'>Hi</legend>text</fieldset>", "<fieldset><legend style='margin-left:auto'>Hi</legend><p>text</fieldset>", "<fieldset style='width:200px'>none</fieldset>", "<fieldset style='border-top-width:30px'><legend>Hi</legend></fieldset>", "<fieldset><legend style='padding:5px;border:1px solid;margin:10px'>Hi</legend>a</fieldset>", "<fieldset style='display:flex;gap:5px'><legend>Hi</legend><i>a</i><i>b</i></fieldset>"]) {
  main.innerHTML = html;
  out.push([html, [...main.querySelectorAll("*")].map((e) => [e.tagName, ...r(e)].join())]);
}
return out;
