// Code whose result must be the same in Chrome and in the native document.
// Each case starts from this page and gives a value that JSON can hold.
export const page = `<!doctype html><title>Start</title><style>
body{margin:0}#list{width:100px;height:60px;overflow:auto}#list p{height:30px;margin:0}
</style><main id="main" class="a b"><p id="one" data-n="1">One</p>text<p id="two">T&amp;wo</p></main>
<div id="list"><p>0</p><p>1</p><p>2</p><p>3</p><p>4</p></div>`;

const ids = "const ids = (nodes) => [...nodes].map((n) => n.id || n.nodeName || n.textContent);";
// A slow computer can need much longer than usual, so a case waits for what it checks with `until`.
const setup = `const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const until = async (test) => { for (let i = 0; i < 200 && !test(); i++) await wait(25) }; const $ = (id) => document.getElementById(id); const main = $("main"), one = $("one"), two = $("two"), list = $("list"); ${ids}`;

export const cases = Object.entries({
  "media queries":
    '["(min-width: 300px)", "(width < 300px)", "(orientation: landscape)", "(prefers-color-scheme: dark)", "(prefers-color-scheme: light)", "(prefers-reduced-motion: reduce)", "(hover: hover)", "(pointer: fine)", "(pointer: coarse)", "(any-hover: none)", "(min-resolution: 2dppx)", "(max-aspect-ratio: 1/1)", "screen", "print", "not all", "(nope: 1)", "(min-width: 100px) and (max-height: 400px)", "print, (min-width: 10em)", "(prefers-contrast: more)", "(color)", "(min-color: 8)", "(update: fast)", "(color-gamut: srgb)", "(monochrome)", "(grid)", "(scripting: enabled)", "(forced-colors: active)", "(overflow-block: scroll)", "(color-index)"].map((q) => [q, matchMedia(q).matches])',
  "a media query as text": '["(MIN-WIDTH:300px)", "screen and (width>=1px)", "", "(min-width: 1px),print"].map((q) => matchMedia(q).media)',
  "a list of a media query":
    'const l = matchMedia("(min-width: 100px)"); return [l instanceof EventTarget, l.onchange, typeof l.addListener, typeof l.removeListener]',
  "CSS.supports of many things":
    '["(width: 1cqw)", "(display: subgrid)", "(color: color-mix(in srgb, red, blue))", "(width: 1lh)", "selector(:has(a))", "selector(:nope)", "(--a: b)", "(display: grid) or (nope: 1)", "(container-type: size)", "(width: stretch)", "(display:grid", "", "(text-wrap: balance)", "(color: red !important)"].map((q) => [q, CSS.supports(q)])',
  "CSS.supports of values":
    '[["color", "red"], ["color", "red !important"], ["color", ""], ["COLOR", "red"], ["color", "red; width: 1px"], ["--x", "1"], ["width", "calc(1px + 2%)"], ["nope", "1"], ["transform", "rotate(1turn)"]].map((q) => CSS.supports(...q))',
  "CSS.registerProperty":
    'const n = "--size" + Math.random().toString(36).slice(2), e = (r) => { try { CSS.registerProperty(r); return 0 } catch (e) { return e.name } }; const out = [e({ name: n, syntax: "<length>", inherits: false, initialValue: "12px" }), e({ name: n, syntax: "*", inherits: true }), e({ name: "size", inherits: true }), e({ name: n + 1, syntax: "<nope>", inherits: true, initialValue: "1" }), e({ name: n + 2, syntax: "<length>", inherits: true }), e({ name: n + 3, syntax: "<length>", inherits: true, initialValue: "red" }), e({ name: n + 4, syntax: "<length>", inherits: true, initialValue: "1em" })]; one.style.width = `var(${n})`; return [out, getComputedStyle(one).width]',
  DOMMatrix:
    'const r = (m) => [...m.toFloat64Array()].map((v) => +v.toFixed(4) + 0), M = (...a) => new DOMMatrix(...a); return [r(M()), r(M("translate(10px, 20px) scale(2)")), r(M("rotate(90deg)")), r(M("matrix(1, 2, 3, 4, 5, 6)")), r(M("none")), r(M("perspective(100px) translateZ(5px)")), r(M([1, 2, 3, 4, 5, 6])), M("rotateX(20deg)").is2D, M("scale(2)").is2D, M().isIdentity]',
  "DOMMatrix, its methods":
    'const r = (m) => [...m.toFloat64Array()].map((v) => +v.toFixed(4) + 0), M = (...a) => new DOMMatrix(...a), a = M([1, 2, 3, 4, 5, 6]); return [r(a.translate(3, 4)), r(a.scale(2)), r(a.scale(2, 3, 4, 5, 6, 7)), r(a.rotate(30)), r(a.rotate(10, 20, 30)), r(a.rotateAxisAngle(1, 2, 3, 40)), r(a.skewX(10)), r(a.skewY(10)), r(a.flipX()), r(a.flipY()), r(a.inverse()), r(a.multiply(M("rotate(9deg)"))), r(a.scale3d(2, 1, 1, 1)), r(a.rotateFromVector(1, 1)), r(M([1, 1, 1, 1, 0, 0]).inverse()), a.toString(), M("translateZ(3px)").toString(), r(a), r(M("rotateY(20deg) scale(2)").inverse())]',
  "DOMMatrix, its fields":
    'const m = new DOMMatrix(); m.a = 2; m.f = 7; m.m21 = 3; const p = m.transformPoint(new DOMPoint(1, 2)); let error; try { new DOMMatrix("nope") } catch (e) { error = e.name } let error2; try { new DOMMatrix([1]) } catch (e) { error2 = e.name } const f = DOMMatrix.fromMatrix({ a: 3, e: 4 }); const q = new DOMPoint(1, 1).matrixTransform(m); return [m.m11, m.m42, m.c, m.is2D, [p.x, p.y, p.z, p.w], error, error2, f.toString(), [q.x, q.y], JSON.stringify(m)]',
  "a matrix from the computed style": 'one.style.transform = "translate(3px, 4px) scale(2)"; const m = new DOMMatrix(getComputedStyle(one).transform); return [m.a, m.d, m.e, m.f]',
  "a style that is set again after another change":
    'const s = one.style, out = [], log = []; const look = () => out.push([s.left, s.color, s.getPropertyValue("--n"), one.getAttribute("style")]); s.left = "3px"; s.color = "red"; s.setProperty("--n", "1"); look(); one.setAttribute("style", "left:9px"); look(); s.left = "3px"; s.color = "red"; look(); s.inset = "5px"; look(); s.left = "3px"; look(); s.left = "nonsense"; look(); s.cssText = "color:blue"; s.left = "3px"; look(); s.left = ""; look(); s.left = "3px"; one.removeAttribute("style"); look(); s.left = "3px"; look(); s.setProperty("left", "4px", "important"); s.left = "4px"; look(); const o = new MutationObserver((l) => log.push(...l.map((m) => m.attributeName + " " + m.oldValue))); o.observe(one, { attributes: true, attributeOldValue: true }); s.left = "8px"; s.width = "bad"; await wait(20); o.disconnect(); one.removeAttribute("style"); return [out, log]',
  "no-op class toggles leave the attribute alone": `const observer = new MutationObserver(() => {});
    const options = { attributes: true, attributeFilter: ["class"], attributeOldValue: true };
    observer.observe(main, options);
    observer.observe(one, options);
    const toggle = (node, token, ...force) => [
      node.classList.toggle(token, ...force),
      node.getAttribute("class"),
      observer.takeRecords().map((record) => record.oldValue),
    ];
    return [
      toggle(main, "a", true), toggle(main, "missing", false),
      toggle(one, "missing", false), toggle(main, "b", false),
      toggle(main, "b", true), toggle(main, "b"), toggle(main, "b", undefined),
    ];`,
  "smooth scrolling":
    'list.scrollTo({ top: 60, behavior: "smooth" }); const at = list.scrollTop; await until(() => list.scrollTop === 60); return [at < 60, list.scrollTop]',
  "smooth scrolling from the style":
    'list.style.scrollBehavior = "smooth"; list.scrollTo(0, 60); const at = list.scrollTop; await until(() => list.scrollTop === 60); const then = list.scrollTop; list.scrollTo({ top: 10, behavior: "instant" }); return [at < 60, then, list.scrollTop]',
  "smooth scrolling to an element":
    'list.children[3].scrollIntoView({ behavior: "smooth" }); const at = list.scrollTop; await until(() => list.scrollTop === 90); return [at < 90, list.scrollTop]',
  "a DataTransfer":
    'const d = new DataTransfer(); d.setData("text", "a"); d.setData("text/html", "<b>"); d.setData("Text/Plain", "c"); d.items.add(new File(["x"], "x.txt")); const before = [d.types, d.getData("text"), d.items.length, d.files.length, d.files[0]?.name]; d.clearData("text"); return [before, d.types, d.getData("text"), d.effectAllowed, d.dropEffect]',
  "a drop from a script":
    'const d = new DataTransfer(); d.setData("text", "a"); let seen; main.addEventListener("drop", (e) => (seen = [e.dataTransfer.getData("text"), e.target.id, e instanceof DragEvent])); one.dispatchEvent(new DragEvent("drop", { dataTransfer: d, bubbles: true })); return seen',
  "a form's data":
    'main.innerHTML = "<form id=f><input name=a value=1><input value=2><textarea name=t>x\\ny</textarea><select name=s multiple><option selected>p<option>q<option selected disabled>r<option selected>z</select><fieldset disabled><input name=no value=1></fieldset><input type=submit name=go value=Go></form><input form=f name=out value=3>"; const f = $("f"); const d = new FormData(f); d.append("a", "2"); let error; try { new FormData(main) } catch (e) { error = e.name } return [[...d], d.getAll("a"), error, f.elements.length]',
  "files in an input from a script":
    'main.innerHTML = "<input type=file multiple>"; const i = main.firstChild; const d = new DataTransfer(); d.items.add(new File(["x"], "x.txt")); i.files = d.files; let error; try { i.value = "a" } catch (e) { error = e.name } const before = [i.files.length, i.value, error, i.files[0].name]; i.value = ""; return [before, i.files.length, i.accept, i.multiple, one.files === undefined]',
  "a range in the page":
    'main.innerHTML = "<p>one <b>two <i>three</i> four</b> five</p><p>six</p>"; const [p, q] = main.children; const b = p.children[0]; const r = document.createRange(); r.setStart(b.firstChild, 1); r.setEnd(p.lastChild, 3); const show = (r) => [r.startContainer.nodeName, r.startOffset, r.endContainer.nodeName, r.endOffset, r.collapsed, r.commonAncestorContainer.nodeName, String(r)]; const html = (f) => { const d = document.createElement("div"); d.append(f); return d.innerHTML }; const out = [show(r), html(r.cloneContents()), r.intersectsNode(q), r.intersectsNode(b), r.comparePoint(q, 0), r.isPointInRange(b, 1)]; const c = r.cloneRange(); c.setEnd(q, 1); out.push(r.compareBoundaryPoints(Range.END_TO_END, c), r.compareBoundaryPoints(Range.START_TO_START, c), show(c)); out.push(html(r.extractContents()), main.innerHTML, show(r)); r.insertNode(document.createElement("hr")); out.push(main.innerHTML, show(r)); r.selectNodeContents(q); r.surroundContents(document.createElement("u")); out.push(main.innerHTML, show(r)); r.selectNode(q); r.deleteContents(); out.push(main.innerHTML, show(r)); r.setStart(p, 0); r.collapse(true); out.push(show(r), html(r.createContextualFragment("<s>1</s>2"))); return out',
  "split a text":
    'main.textContent = "one two"; const t = main.firstChild; const u = t.splitText(3); t.appendData("!"); u.replaceData(0, 1, "-"); u.insertData(1, "+"); u.deleteData(2, 1); return [t.data, u.data, main.childNodes.length, u.substringData(0, 2)]',
  "a selection from a script":
    'main.innerHTML = "<p>one <b>two</b> three</p><p>four</p>"; const [p, q] = main.children; const s = getSelection(); const show = () => [s.type, s.rangeCount, s.anchorNode?.nodeName, s.anchorOffset, s.focusNode?.nodeName, s.focusOffset, s.isCollapsed, s.direction, String(s)]; const out = [s === document.getSelection()]; s.removeAllRanges(); out.push(show()); s.setBaseAndExtent(p.lastChild, 3, p.firstChild, 1); out.push(show(), s.containsNode(p.children[0]), s.containsNode(p), s.containsNode(p, true)); s.extend(p.lastChild, 6); out.push(show()); s.collapseToStart(); out.push(show()); s.selectAllChildren(q); out.push(show()); s.getRangeAt(0).setEnd(q.firstChild, 2); out.push(String(s), s.focusOffset); s.deleteFromDocument(); out.push(q.innerHTML, String(s), s.isCollapsed); s.empty(); out.push(show()); return out',
  "the boxes of a range":
    'main.innerHTML = "<p style=\'width:120px;font:20px/30px monospace;margin:7px\'>one two <b>three</b> four five six</p>"; const p = main.firstChild; const near = (r) => [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n / 3)); const r = document.createRange(); r.setStart(p.firstChild, 4); r.setEnd(p.firstChild, 7); const out = [near(r.getBoundingClientRect())]; r.setEnd(p.lastChild, 8); out.push(near(r.getBoundingClientRect()), [...r.getClientRects()].filter((r) => r.width > 2).map(near)); r.setStart(p.lastChild, 2); r.collapse(true); out.push(near(r.getBoundingClientRect()), r.getClientRects().length); return out',
  "a range beside the padding of inline elements":
    "main.style.cssText=\"font:20px/30px monospace;width:300px\"; const out=[]; const b=main.getBoundingClientRect(); const f=(r)=>[r.left-b.left,r.top-b.top,r.width,r.height].map(Math.round).join(\",\"); for (const h of ['one <span style=\"padding:4px 10px;margin:0 5px\">two</span> three','<span style=\"padding:0 10px\">two</span>','one <span style=\"padding:0 10px\">two <b style=\"padding:0 6px\">x</b></span> y']) { main.innerHTML=h; const s=main.querySelector(\"span\"), t=s.firstChild; const r=document.createRange(); const row=[]; r.selectNodeContents(t); row.push([...r.getClientRects()].map(f)); r.setStart(t,1); r.setEnd(t,3); row.push([...r.getClientRects()].map(f)); r.setStart(t,0); r.setEnd(t,0); row.push(f(r.getBoundingClientRect())); r.setStart(t,3); r.setEnd(t,3); row.push(f(r.getBoundingClientRect())); r.selectNodeContents(main); row.push([...r.getClientRects()].map(f)); out.push(row); } return out;",
  "balanced lines of text, with a break": `const words = "The quick brown fox jumps over it / and sleeps"
      .split(" ").map((word) => word === "/" ? "<br>" : "<span>" + word + "</span>").join(" ");
    const lines = (wrap) => {
      main.innerHTML = '<p style="margin:0;width:190px;font:14px/20px monospace;text-wrap:' + wrap + '">' + words + '</p>';
      const found = new Map();
      for (const span of main.querySelectorAll("span")) {
        const { top } = span.getBoundingClientRect();
        if (!found.has(top)) found.set(top, []);
        found.get(top).push(span.textContent);
      }
      return [...found.values()].map((line) => line.join(" "));
    };
    return [lines("balance"), lines("wrap")];
  `,
  "an image instead of an element": `const svg = (w, h) => 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"/>') + '")';
    const settle = () => wait(150);
    const size = (e) => { const r = e.getBoundingClientRect(); return [r.width, r.height].map(Math.round) };
    const s = document.createElement("style"); document.head.append(s);
    s.textContent = "#main{font:16px/20px monospace;width:200px}.i{content:" + svg(50, 30) + "}.j{content:" + svg(20, 10) + "}.p::before{content:'before';display:block;height:70px}";
    const show = async (html) => { main.innerHTML = html; await settle(); return [size(main)[1], ...[...main.querySelectorAll(".i,.j,.x")].map(size)] };
    const out = [];
    for (const html of [
      '<div class="i">text</div>', '<div class="i p" style="padding:3px;border:2px solid">text</div>', '<div class="i" style="width:100px"><p>one</p><p>two</p></div>',
      '<span class="i">text</span>', '<span class="i"><div>block</div></span>', '<div class="i" style="display:flex"><b>a</b></div>', '<div class="i" style="display:inline-block;height:15px">text</div>',
      '<div style="display:flex"><div class="i">text</div><div class="x" style="width:9px">x</div></div>', '<div class="i" style="display:contents"><div class="x" style="height:40px"></div></div>',
      '<div class="x" style="content:' + svg(50, 30).replaceAll('"', "'") + ' \\'a\\';height:12px"></div>', '<button class="i" style="box-sizing:border-box;width:90px;height:25px">text</button>', '<div class="x" style="height:9px;content:url(data:image/png,bad)">text</div>',
    ]) out.push(await show(html));
    main.innerHTML = '<div id="e" class="p" style="height:80px">text<b>bold</b></div><div id="f"><i>text</i></div>';
    const e = document.getElementById("e"), f = document.getElementById("f");
    const steps = [size(main)[1]];
    for (const [node, name] of [[f, "i"], [f, "j"], [e, "i p"], [f, ""], [e, "p"]]) { node.className = name; await settle(); steps.push([size(main)[1], size(e), size(f)]) }
    f.className = "i"; await settle(); f.textContent = "new"; await settle(); steps.push(size(f)); f.className = ""; await settle(); steps.push(size(f));
    main.innerHTML = '<img id="g" style="display:block" src="' + svg(33, 11).slice(5, -2) + '">'; const g = main.firstChild; await settle(); const swap = [size(g)]; g.className = "i"; await settle(); swap.push(size(g)); g.className = ""; await settle(); swap.push(size(g), g.naturalWidth);
    s.remove(); return [out, steps, swap]`,
  "an image replacement suppresses descendant boxes without disconnecting them": `main.innerHTML = '<div id="owner"><button id="child" style="display:block;box-sizing:border-box;padding:0;border:0;border-left:3px solid;border-top:4px solid;width:71px;height:36px">Child</button></div>';
    const owner = document.getElementById("owner"), child = document.getElementById("child");
    const snapshot = () => {
      const { width, height } = child.getBoundingClientRect();
      return [child.isConnected, child.parentNode === owner, width, height, child.offsetWidth, child.offsetHeight,
        child.getClientRects().length, child.checkVisibility(), child.clientLeft, child.clientTop];
    };
    const result = [snapshot()];
    child.checkVisibility = () => false;
    const overridden = [child.clientLeft, child.clientTop];
    delete child.checkVisibility;
    child.style.visibility = "hidden";
    const hidden = [child.clientLeft, child.clientTop, child.checkVisibility({ visibilityProperty: true })];
    child.style.visibility = "";
    const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"/>');
    owner.style.content = 'url("data:image/svg+xml,' + svg + '") / "Replacement"';
    await until(() => owner.getBoundingClientRect().height === 30);
    result.push(snapshot());
    child.style.width = "42px";
    result.push(snapshot());
    owner.style.content = "";
    await until(() => child.offsetWidth === 42);
    result.push(snapshot());
    return [result, hidden, overridden]`,
  "an inline descendant loses its offsets while an ancestor is replaced": `main.innerHTML = '<div id="offset-owner" style="position:relative;margin:9px 0 0 17px"><p style="margin:0;font:16px/18px Arial">before <span id="offset-child" style="padding:4px 7px;border:1px solid">inline</span> after</p></div>';
    const owner = $("offset-owner"), child = $("offset-child");
    const offsets = () => [child.offsetLeft, child.offsetTop, child.offsetParent?.id ?? null];
    const result = [offsets()];
    child.style.visibility = "hidden";
    result.push(offsets());
    child.style.visibility = "";
    const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"/>');
    owner.style.content = 'url("data:image/svg+xml,' + svg + '")';
    await until(() => owner.getBoundingClientRect().height === 30);
    result.push(offsets());
    owner.style.content = "";
    result.push(offsets());
    return result`,
  "a range retains its text but loses its boxes while an ancestor is replaced": `main.innerHTML = '<div id="owner"><p id="child" style="margin:0">A laid out line of text</p></div>';
    const owner = $("owner"), text = $("child").firstChild;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 10);
    const snapshot = () => {
      const { width, height } = range.getBoundingClientRect();
      return [range.toString(), width > 0, height > 0, range.getClientRects().length];
    };
    const result = [snapshot()];
    const svg = encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30"/>');
    owner.style.content = 'url("data:image/svg+xml,' + svg + '")';
    await until(() => owner.getBoundingClientRect().height === 30);
    result.push(snapshot());
    owner.style.content = "";
    result.push(snapshot());
    return result`,
  "the sizes of plain controls":
    "const out = []; for (const font of [\"\", \"20px Arial\", \"16px monospace\", \"16px sans-serif\", \"16px serif\", \"24px 'Courier New'\", \"bold 18px Verdana\", \"40px Georgia\"]) { const row = [font]; for (const tag of ['<input size=\"1\">', '<input size=\"6\">', \"<input>\", '<input size=\"40\">', '<input type=\"password\">', '<input type=\"search\">', '<input type=\"number\">', '<input type=\"email\" size=\"6\">', '<textarea cols=\"1\"></textarea>', '<textarea cols=\"9\"></textarea>', \"<textarea></textarea>\", '<textarea style=\"overflow:hidden\"></textarea>', '<textarea rows=\"4\" style=\"line-height:30px\"></textarea>']) { main.innerHTML = tag; const e = main.firstChild; if (font) e.style.font = font; if (/line-height/.test(tag)) e.style.lineHeight = \"30px\"; const s = getComputedStyle(e), r = e.getBoundingClientRect(); const x = parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) + parseFloat(s.borderLeftWidth) * 2; row.push([+(r.width - x).toFixed(3), +r.height.toFixed(3)]); } out.push(row); } return out",
  "controls and percentages in shrinking boxes":
    "const out=[]; for (const m of ['<button style=\"display:block\">Go</button>','<input type=\"submit\" value=\"Go\" style=\"display:block\">','<input style=\"display:block\">','<textarea style=\"display:block\"></textarea>','<div style=\"position:relative\"><input style=\"position:absolute;left:0;right:0\"></div>','<div style=\"position:relative;width:300px\"><button style=\"position:absolute;left:0;right:0\">Go</button></div>','<img style=\"display:block\">','<div style=\"display:inline-block\"><input style=\"width:100%\"></div>','<div style=\"float:left\"><input style=\"width:100%\"></div>','<div style=\"position:absolute\"><button style=\"width:100%\">Go</button></div>','<div style=\"display:inline-block\"><span style=\"display:inline-block;margin-left:50%\">abc</span></div>','<div style=\"display:inline-block;width:120px\"><span style=\"display:inline-block;width:50%\">abc</span></div>','<div style=\"display:inline-block\"><span style=\"display:inline-block;max-width:50%\">abc def</span> ghi</div>','<div style=\"display:flex\"><div><span style=\"display:inline-block;min-width:100%\">abc</span></div></div>','<div style=\"display:inline-block\">wide text <span style=\"display:inline-block;width:50%\">abc</span></div>','<input type=\"checkbox\" style=\"display:block\">','<div style=\"display:flex;flex-direction:column;align-items:flex-start\"><input></div>','<input style=\"display:block;margin:0 auto\">','<button style=\"display:block;margin:0 auto\">Go</button>','<div style=\"width:30px\"><button style=\"display:block\">Go on and on</button></div>','<input style=\"float:left\">','<div style=\"display:inline-block\"><span style=\"display:inline-block;width:100%\">abc</span></div>','<div style=\"display:grid;width:300px;justify-items:start\"><input></div>','<div style=\"display:flex;width:300px\"><input style=\"flex:1\"><button>Go</button></div>','<div style=\"display:flex;width:100px\"><input style=\"flex:1;min-width:0\"><button>Go</button></div>']) { main.innerHTML = m; const r = document.querySelector(\"input,button,textarea,img,span\").getBoundingClientRect(); const b=main.getBoundingClientRect(); out.push([Math.round(r.left - b.left), Math.round(r.width), Math.round(r.height)]); } return out",
  "control size attributes use positive integers": `main.innerHTML = \`
      <input id="six" size="6"><input id="scientific" size="6e1">
      <input id="input-default"><input id="input-zero" size="0">
      <textarea id="textarea-default"></textarea>
      <textarea id="cols-zero" cols="0"></textarea>
      <textarea id="rows-negative" rows="-3"></textarea>
      <textarea id="textarea-sized" cols="6" rows="3"></textarea>
      <textarea id="textarea-prefix" cols="6.5" rows="3e1"></textarea>
    \`;
    const size = (id) => {
      const { width, height } = main.querySelector("#" + id).getBoundingClientRect();
      return width + "x" + height;
    };
    return [
      size("scientific") === size("six"),
      size("input-zero") === size("input-default"),
      size("cols-zero") === size("textarea-default"),
      size("rows-negative") === size("textarea-default"),
      size("textarea-prefix") === size("textarea-sized"),
    ];
  `,
  "a table cell's max-width constrains its authored width": `main.style.cssText = "font:16px/20px Arial";
    main.innerHTML = '<table style="width:200px;border-spacing:0"><tr><td style="width:160px;max-width:45px">a</td><td>b</td></tr></table>';
    return [...main.querySelectorAll("td")].map((cell) => cell.getBoundingClientRect().width);
  `,
  "the boxes of tables":
    "main.style.cssText = \"font:16px/20px Arial;width:300px\"; const T = [ '<table><caption>Cap</caption><tr><td>a<td>bb</table>', '<table><caption>A longer caption that wraps</caption><tr><td>a<td>bb</table>', '<table><caption style=\"caption-side:bottom;padding:4px\">Cap</caption><tr><td>a<td>bb</table>', '<table style=\"margin:7px;border:3px solid\"><caption style=\"margin:5px\">Cap</caption><tr><td>a<td>bb</table>', '<table style=\"width:200px;height:90px\"><caption>Cap</caption><tr><td>a<td>bb</table>', '<table style=\"width:300px\"><tr><td style=\"width:30%\">a<td>bb</table>', '<table style=\"width:300px\"><tr><td style=\"width:50px\">a<td>bb</table>', '<table style=\"width:300px\"><tr><td style=\"width:50px\">a<td style=\"width:100px\">bb</table>', '<table style=\"width:300px\"><tr><td>a<td>bbbbbbb</table>', '<table style=\"width:300px\"><tr><td>a<td>bbbbbbb<tr><td style=\"width:80px\">c<td>d</table>', '<table><tr><td style=\"width:30%\">a<td>bb</table>', '<table><tr><td style=\"width:30%\">aaaa<td style=\"width:70%\">bb</table>', '<table style=\"width:300px\"><tr><td style=\"width:20%\">a<td style=\"width:100px\">b<td>c</table>', '<table style=\"width:300px\"><tr><td colspan=\"2\">a wide one here<td>c<tr><td>a<td>b<td>c</table>', '<table style=\"width:300px\"><col style=\"width:20%\"><col style=\"width:40px\"><col><tr><td>a<td>b<td>c</table>', '<table><tr><td>many words that do not fit in the width of the box<td>some more words that make it wide</table>', '<table><tr><td style=\"width:200px\">many words that<td style=\"width:200px\">some more words that make it wide</table>', '<table><tr><td style=\"width:60%\">many words that do not fit in the width<td>some more words that make it wide<td>x</table>', '<table style=\"width:100%\"><tr><th>Name<th>Score<th>Time<tr><td>Someone<td>120<td>1:20</table>', '<div style=\"display:table;width:300px\"><div style=\"display:table-cell;width:50px\">a</div><div style=\"display:table-cell\">b</div></div>', '<div style=\"display:table;width:300px\"><div style=\"display:table-cell;width:50px\">a</div><div style=\"display:table-cell;width:50px\">b</div></div>', '<table border=\"1\" cellpadding=\"4\" cellspacing=\"0\"><tr><td>a<td>b</table>', '<table style=\"table-layout:fixed;width:300px\"><caption>Cap</caption><tr><td style=\"width:30%\">a<td>b</table>', '<table><tr><td style=\"min-width:80px\">a<td style=\"max-width:30px\">b c d e f g h</table>', '<table style=\"width:300px\"><tr><td style=\"white-space:nowrap\">no wrap here<td>words that can wrap when there is little room for them</table>', '<div style=\"width:80px\"><table><tr><td>aaa bbb ccc<td>ddd eee</table></div>', '<table style=\"width:300px\"><tr><td style=\"width:1%\">a b c<td>d</table>', '<table style=\"width:300px\"><tr><td colspan=\"2\" style=\"width:200px\">a<td>c<tr><td>a<td>b<td>c</table>', '<table><tbody><tr style=\"height:40px\"><td>a<td>b</tbody><tfoot><tr><td>c<td>d</tfoot></table>', ]; const out = []; for (const html of T) { main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (e) => { const r = e.getBoundingClientRect(); return [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x)).join(\",\") }; out.push([Math.round(b.height), ...[...main.querySelectorAll(\"table,caption,tbody,tfoot,tr,td,th,div\")].map((e) => e.nodeName.toLowerCase() + \":\" + f(e))]); } return out;",
  "sub and sup":
    "main.style.cssText = \"font:20px/40px Arial;width:300px\"; const at = (e) => Math.round(e.getBoundingClientRect().y - main.getBoundingClientRect().y); return [15, 30, 60].map((size) => { main.innerHTML = `<div style=\"font-size:${size}px;line-height:100px\">H<sub style=\"font-size:10px\">2</sub>O<sup style=\"font-size:10px\">2</sup></div>`; return [at(main.querySelector(\"sub\")), at(main.querySelector(\"sup\"))]; })",
  "an explicit trailing column participates in collapsed borders": `main.innerHTML =
    '<table style="border-collapse:collapse;width:140px;border:6px solid red"><col style="width:20px"><col style="width:40px;border-right:8px solid lime"><tr><td></td></tr></table>';
    return +main.querySelector("td").getBoundingClientRect().width.toFixed(1);
  `,
  "the boxes of tables with collapsed borders":
    "main.style.cssText = \"font:16px/20px Arial;width:300px\"; const C = 'style=\"border-collapse:collapse\"'; const css = document.createElement(\"style\"); document.head.append(css); const T = [ [\"td{border:1px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"td{border:3px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"tr{border-bottom:2px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"table{border:6px solid}td{border:1px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"td{border:1px solid}.w{border:5px solid}\", `<table ${C}><tr><td>a<td class=\"w\">bb<tr><td>c<td>d</table>`], [\"td{border:4px solid}.w{border:hidden}\", `<table ${C}><tr><td>a<td class=\"w\">bb<tr><td>c<td>d</table>`], [\"td{border:2px solid}\", `<table ${C}><tr><td rowspan=\"2\">a<td>bb<tr><td>c<tr><td colspan=\"2\">wide one</table>`], [\"thead{border-bottom:4px solid}td{padding:4px}\", `<table ${C}><thead><tr><th>a<th>b</thead><tbody><tr><td>a<td>bb<tr><td>c<td>d</tbody></table>`], [\"td{border:1px solid;width:40px;height:30px}\", `<table ${C}><tr><td>a<td>bb</table>`], [\"td{border:2px solid;width:40px;height:30px;box-sizing:border-box}\", `<table ${C}><tr><td>a<td>bb</table>`], [\"table{width:200px;height:100px;border:2px solid}td{border:2px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"table{padding:10px;border-spacing:9px}td{border:2px solid}\", `<table ${C}><caption>Cap</caption><tr><td>a<td>bb</table>`], [\"col{border-left:4px solid}\", `<table ${C}><col><col><tr><td>a<td>bb</table>`], [\"table{table-layout:fixed;width:200px}td{border:2px solid}\", `<table ${C}><tr><td style=\"width:50px\">a<td>bb</table>`], [\"table{width:200px}td{border:2px solid}\", `<table ${C}><tr><td style=\"width:30%\">a<td>bb</table>`], [\"td{border-top:3px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], [\"td{border:1px solid;padding:0}table{margin:3px}\", `<table ${C}><tr><td>a</table>`], [\"table{border:1px solid}\", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`], ]; const out = []; for (const [style, html] of T) { css.textContent = style; main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (e) => { const r = e.getBoundingClientRect(); return [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(\",\") }; out.push([Math.round(b.height * 10) / 10, ...[...main.querySelectorAll(\"table,caption,thead,tbody,tr,td,th\")].map((e) => e.nodeName.toLowerCase() + \":\" + f(e))]); } css.remove(); return out;",
  "the boxes of inline elements":
    "main.style.cssText = \"font:16px/24px Arial;width:200px\"; const pad = 'style=\"padding:3px 8px;border:2px solid;margin:0 5px\"'; const T = [ `one <span ${pad}>two</span> three`, `<span ${pad}>first</span> <b>second</b>`, `x <span ${pad}>a <b ${pad}>nested</b></span> y`, `x <span ${pad}><b ${pad}>nested</b> z</span> y`, `some <span ${pad}>words that wrap over more than one line here</span> end`, `<span ${pad}><img width=\"20\" height=\"30\"></span> after`, `a<span ${pad}></span>b`, `<span style=\"padding-left:10px\">left</span><span style=\"padding-right:10px\">right</span>|`, `<span style=\"margin-left:-5px\">neg</span> <span style=\"margin-right:-5px\">neg</span>x`, `<div style=\"text-align:center\"><span ${pad}>mid</span></div>`, `<div style=\"text-align:right\">a <span ${pad}>right</span></div>`, `<div style=\"display:inline-block\"><span ${pad}>shrink</span></div>|`, `<div style=\"display:flex\"><div><span ${pad}>in flex</span></div><i>x</i></div>`, `<a href=\"#\" ${pad}>link</a> and <kbd ${pad}>K</kbd>`, `<span ${pad}>To</span><span ${pad}>AV</span>`, `<span style=\"font-size:30px;padding:2px 4px\">Big<small>small</small></span> x`, `<div dir=\"rtl\">one <span style=\"padding-left:3px;padding-right:12px\">two</span> three</div>`, `<span ${pad}>a<br>b</span>`, `<span style=\"padding:0 4px;letter-spacing:2px\">spaced</span>|`, `<span style=\"padding:0 20px\">averyveryverylongwordthatbreaks</span>`, `long words before the end of a <span ${pad}>badge</span>`, `<label ${pad}><input size=\"2\"> in</label> <span>x</span>`, ]; const out = []; for (const html of T) { main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (r) => [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x)).join(\",\"); out.push([Math.round(b.height), ...[...main.querySelectorAll(\"*\")].filter((e) => e.nodeName !== \"BR\").map((e) => e.nodeName.toLowerCase() + \":\" + [...e.getClientRects()].map(f).join(\" \")), \"off:\" + [...main.querySelectorAll(\"span\")].map((e) => e.offsetWidth + \"x\" + e.offsetHeight + \"@\" + e.offsetLeft).join(\" \")]); } return out;",
  "balanced lines keep the paragraph width for alignment": `const measure = (style, widths, float = false) => {
      main.innerHTML = '<p style="margin:0;font:0/16px monospace;width:140px;text-wrap:balance;' + style + '">' +
        (float ? '<i style="float:left;width:40px;height:32px"></i>' : '') +
        widths.map((width) => '<span style="display:inline-block;vertical-align:top;height:16px;width:' + width + 'px"></span>').join(' ') +
        '</p>';
      const p = main.firstChild;
      const { x, y } = p.getBoundingClientRect();
      return [...p.querySelectorAll("span")].map((box) => {
        const rect = box.getBoundingClientRect();
        return [rect.x - x, rect.y - y];
      });
    };
    const short = [33, 32, 64, 35];
    return [
      measure("text-align:center", short),
      measure("direction:rtl;text-align:start", short),
      measure("text-indent:20px", [33, 32, 64, 35, 58, 36, 42, 75, 37, 42, 38]),
      measure("", [...short, ...short], true),
      measure("", Array.from({ length: 7 }, () => short).flat()),
    ];
  `,
  "a box in each line of an inline element":
    'main.innerHTML = "<p style=\'width:120px;font:20px/30px monospace;margin:7px\'>one <b style=background:#fff>two three <i>four five</i></b> six <u>seven</u></p>"; const near = (r) => [r.left, r.top, r.width, r.height].map((n) => Math.round(n / 4)); const all = (tag) => [...main.querySelector(tag).getClientRects()].map(near); const b = main.querySelector("b"), box = b.getBoundingClientRect(), rects = [...b.getClientRects()]; return [all("b"), all("i"), all("u"), all("p"), rects[0] instanceof DOMRect, Math.abs(Math.min(...rects.map((r) => r.top)) - box.top) < 1, Math.abs(Math.max(...rects.map((r) => r.bottom)) - box.bottom) < 1]',
  "inline boxes in high and low lines":
    'main.innerHTML = [10, 20, 30, 41].map((h) => `<p style="font:20px/${h}px monospace;margin:0">a <b>two</b> <i style="font-size:12px">x</i></p>`).join("") + "<p style=\'font:17px/1.5 sans-serif\'>a <b>two</b></p>"; const r = (n) => Math.round(n * 10) / 10; return [...main.querySelectorAll("b,i")].map((e) => { const p = e.parentNode.getBoundingClientRect(), b = e.getBoundingClientRect(); return [r(b.top - p.top), r(b.height)] })',
  "the text at a point":
    'main.innerHTML = "<p style=\'font:20px monospace\'>one <b>two</b> three</p>"; const b = main.querySelector("b"); const box = b.getBoundingClientRect(); const c = document.caretRangeFromPoint(box.left + box.width * 0.7, box.top + 9); return [c.startContainer === b.firstChild, c.startOffset, c.collapsed]',
  "an image in content that changes":
    'main.innerHTML = `<style>#a{display:inline-block;font-size:0}#a::before{content:url(\"data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2750%27 height=%2730%27/%3E\")}#a.b::before{content:url(\"data:image/svg+xml,%3Csvg xmlns=%27http://www.w3.org/2000/svg%27 width=%2720%27 height=%2770%27/%3E\")}#a.c::before{content:"x"}#a.d::before{content:none}</style><div id=a></div>`; const size = async () => { for (let i = 0; i < 6; i++) await new Promise((done) => setTimeout(done, 20)); const { width, height } = $("a").getBoundingClientRect(); return [width, height] }; const out = [await size()]; for (const name of ["b", "c", "d", "b", ""]) { $("a").className = name; out.push(await size()) } return [out, $("a").childNodes.length, $("a").innerHTML]',
  "all elements at a point":
    'main.innerHTML = `<div id=a style="position:relative;width:200px;height:100px"><p id=b style="margin:0;height:60px;font:20px/30px monospace"><b id=c><i id=d>text</i></b></p><div id=e style="position:absolute;inset:0;z-index:2"></div><div id=f style="position:absolute;inset:0;pointer-events:none"></div><div id=g style="position:absolute;inset:0;z-index:-1"></div></div>`; const { left, top } = $("a").getBoundingClientRect(); const at = (x, y) => document.elementsFromPoint(left + x, top + y).map((e) => e.id || e.localName); return [at(8, 14), at(150, 14), at(150, 80), document.elementsFromPoint(-5, 5).length]',
  "the size of an SVG file":
    'const out = []; for (const a of [`width="40" height="30"`, `viewBox="0 0 20 10"`, `width="40px" viewBox="0 0 20 10"`, `viewBox="0 0 10 40"`, `height="50" viewBox="0 0 20 10"`, ""]) { const i = new Image(); i.src = "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" ${a}><rect width="9" height="9"/></svg>`); await i.decode(); out.push([i.naturalWidth, i.naturalHeight]) } return out',
  "an image in the page's text":
    'const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="; const log = []; main.innerHTML = `<img src="${png}">`; const i = main.firstChild; i.onload = () => log.push("load"); await until(() => log.length); const j = document.createElement("img"); j.addEventListener("load", () => log.push("attribute")); j.setAttribute("src", png); await until(() => log.length > 1); return [log, i.src === png, i.naturalWidth, i.complete, j.src === png, j.naturalWidth]',
  "the size of an image":
    'const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="; const size = (i) => [i.width, i.height, i.naturalWidth, i.naturalHeight, i.getAttribute("width")]; const out = []; const make = async (set, parent) => { const i = document.createElement("img"); set(i); out.push(size(i)); parent?.append(i); i.src = png; await i.decode(); await wait(60); out.push(size(i)); if (parent) { out.push(i.getBoundingClientRect().width); i.remove() } }; await make((i) => {}); await make((i) => { i.width = 80 }); await make((i) => { i.setAttribute("width", "80"); i.height = 20 }); await make((i) => { i.width = 80; i.height = 20 }, main); await make((i) => { i.width = 80; i.style.cssText = "width:30px;height:10px" }, main); await make((i) => {}, main); const n = new Image(5, 6); out.push(size(n), n.localName, n instanceof HTMLImageElement); return out',
  ImageData:
    'const error = (f) => { try { f(); return 0 } catch (e) { return e.name } }; const d = new ImageData(2, 3), e = new ImageData(new Uint8ClampedArray(16), 2); return [d.width, d.height, d.data.length, d.data[0], e.height, d.colorSpace, error(() => new ImageData(0, 1)), error(() => new ImageData(new Uint8ClampedArray(6), 1)), error(() => new ImageData(new Uint8ClampedArray(16), 3)), error(() => new ImageData(new Uint8ClampedArray(16), 2, 3))]',
  "createImageBitmap of ImageData":
    'const d = new ImageData(new Uint8ClampedArray([255,0,0,255, 0,255,0,255, 0,0,255,255, 255,255,0,255, 0,255,255,255, 255,0,255,255]), 3); const a = await createImageBitmap(d), b = await createImageBitmap(d, { imageOrientation: "flipY" }), c = await createImageBitmap(d, 1, 0, 3, 2), e = await createImageBitmap(d, 3, 2, -2, -1); d.data.fill(9); const out = [a, b, c, e, await createImageBitmap(a)].map((i) => [i.width, i.height, pixels(i)]); a.close(); return [...out, a.width, a.height, a instanceof ImageBitmap]',
  "createImageBitmap, resized":
    'const d = new ImageData(4, 2); d.data.fill(200); const size = async (o) => { const i = await createImageBitmap(d, { premultiplyAlpha: "none", ...o }); return [i.width, i.height] }; return [await size({ resizeWidth: 2 }), await size({ resizeHeight: 6 }), await size({ resizeWidth: 3, resizeHeight: 5 })]',
  "createImageBitmap, four colours made smaller":
    'const d = new ImageData(64, 64); for (let i = 0; i < 4096; i++) d.data.set([[230,40,40,255], [40,200,60,255], [50,80,230,255], [240,220,40,255]][(i >> 11) * 2 + (i % 64 >> 5)], i * 4); return pixels(await createImageBitmap(d, 16, 16, 32, 32, { resizeWidth: 4, resizeHeight: 4 }))',
  // Chrome takes the two pixels at the middle of a new one, and Hylo the mean of all that it
  // covers. On a slope of 40 for each pixel that is a difference of up to 3 of 255. Between
  // pixels that have nothing in common it can be much more.
  "createImageBitmap, 5 to 3 pixels, within 3 of the mean":
    'const d = new ImageData(5, 1); for (let x = 0; x < 5; x++) d.data.set([x * 40, 200 - x * 40, 100, 255], x * 4); const got = pixels(await createImageBitmap(d, { resizeWidth: 3, resizeHeight: 1 })); const mean = [16,184,100,255, 80,120,100,255, 144,56,100,255]; return [got.length, got.every((value, i) => Math.abs(value - mean[i]) <= 3)]',
  "createImageBitmap of a file":
    'const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="; const file = (b) => new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]); const i = await createImageBitmap(file(png), { colorSpaceConversion: "none" }); const fail = (...a) => createImageBitmap(...a).then(() => 0, (e) => e.name); return [i.width, pixels(i), await fail(file("AAAA")), await fail({}), await fail(i, 0, 0, 0, 1), await fail(i, { resizeWidth: 0 })]',
  "a style's declarations":
    'const s = one.style; s.cssText = "margin: 1px 2px; COLOR: red !important; bogus: 1; width: 1zz"; const out = [s.cssText, s.length, [...s], s[0], s.item(1), s.item(99), s.getPropertyPriority("margin"), s.getPropertyPriority("color"), s.margin, s.marginLeft, s.getPropertyValue("margin-left")]; s.color = "nothing real"; s.setProperty("color", "blue", "important"); out.push(s.color, s.getPropertyPriority("color")); s.setProperty("color", "green", "wrong"); out.push(s.color, s.removeProperty("margin-top"), s.removeProperty("margin-top"), s.margin, one.getAttribute("style")); s.padding = "3px"; s.paddingLeft = ""; out.push(s.cssText, s.padding, s.paddingTop); return out',
  "names of a style":
    'const s = one.style; const out = ["gap" in s, "webkitTransform" in s, "nothingReal" in s, s.nothingReal, s.gap, s.setProperty === undefined]; s.webkitTransform = "scale(2)"; s.cssFloat = "left"; s.setProperty("--a-B", " x y "); out.push(s.transform, s.webkitTransform, s.float, s.getPropertyValue("--a-B"), s["--a-B"] === undefined || s["--a-B"]); s["font-size"] = "12px"; out.push(s.fontSize); s.setProperty("FONT-SIZE", "13px"); out.push(s.fontSize); s.color = null; one.style = "width: 9px"; out.push(s.cssText, one.getAttribute("style")); one.setAttribute("style", "height:7px;zoom:x"); out.push(s.height, s.width, s.cssText); one.removeAttribute("style"); out.push(s.length, s.cssText); return out',
  "names of a computed style":
    'const s = getComputedStyle(one); const names = [...s]; const out = [names.length > 200, names.includes("margin-left"), names.includes("margin"), s.length === names.length, s.item(0) === names[0], "gap" in s, s.webkitTransform, s.getPropertyPriority("color"), s.cssText]; one.style.setProperty("--x", "4px"); out.push(s.getPropertyValue("--x")); return out',
  "rules in rules":
    'const s = document.createElement("style"); s.textContent = "#one{color:red;width:10px} @media all{#two{width:20px} #two{height:5px}} @keyframes k{from{left:0px} 50%{left:3px} to{left:9px}} @supports (display:grid){#two{margin:1px}} @layer a{#two{top:1px}} @font-face{font-family:x;src:url(x.woff)}"; document.head.append(s); const r = s.sheet.cssRules, w = (e) => getComputedStyle(e).width; const out = [r.length, [...r].map((x) => [x.constructor.name, x.type, x.parentRule === null, x.parentStyleSheet === s.sheet]), r[1].cssRules.length, r[1].conditionText, r[1].media.mediaText, r[2].name, r[2].cssRules[1].keyText, r[2].cssRules[1].style.left, r[2].findRule("to").style.left, r[2].findRule("7%"), r[4].name, r[1] instanceof CSSMediaRule, r[1].cssRules[0].parentRule === r[1]]; const own = r[0].style; own.width = "31px"; out.push(w(one), own.color, own.cssText, r[0].cssText); own.setProperty("width", "32px", "important"); out.push(w(one), own.getPropertyPriority("width"), own.removeProperty("width"), own.length); r[0].selectorText = "#two, #nothing"; out.push(r[0].selectorText, getComputedStyle(two).color, getComputedStyle(one).color === getComputedStyle(two).color); r[1].insertRule("#one{width:44px}", 0); out.push(w(one), r[1].cssRules.length); const gone = r[1].cssRules[0]; r[1].deleteRule(0); out.push(w(one) === "44px", gone.parentRule, gone.cssText); r[2].appendRule("70%{left:8px}"); r[2].deleteRule("from"); out.push([...r[2].cssRules].map((x) => x.keyText)); s.sheet.disabled = true; out.push(w(two) === "20px", s.sheet.disabled); s.sheet.disabled = false; out.push(w(two)); s.media = "print"; s.setAttribute("media", "print"); out.push(w(two) === "20px"); s.remove(); return out',
  "style elements in another order than they were made":
    'const w = () => getComputedStyle(one).width; const [a, b, c] = [1, 2, 3].map((n) => Object.assign(document.createElement("style"), { textContent: `#one{width:${n}px}` })); document.head.append(c); const out = [w()]; c.before(a); out.push(w()); document.head.prepend(b); out.push(w()); document.body.append(a); out.push(w()); a.after(b); out.push(w()); b.textContent += "#one{width:4px}"; out.push(w()); a.textContent = "#one{width:5px}"; out.push(w()); b.remove(); out.push(w()); const [x, y] = [c, a].map((e) => [...document.styleSheets].indexOf(e.sheet)); return [out, x < y]',
  "a sheet from a script":
    'const w = (e) => getComputedStyle(e).width; const s = new CSSStyleSheet(), t = new CSSStyleSheet({ disabled: true }); s.replaceSync("@import url(x.css); #one{width:11px} @media all{#two{width:12px}}"); t.replaceSync("#one{width:13px}"); const nodes = [document.childNodes.length, document.children.length, document.querySelectorAll("style").length, document.styleSheets.length]; const out = [s.ownerNode, s.href, s.type, s.cssRules.length, s.cssRules[0].selectorText, w(one) === "11px", document.adoptedStyleSheets.length]; document.adoptedStyleSheets = [s, t]; out.push(w(one), w(two)); t.disabled = false; out.push(w(one), t.disabled); document.adoptedStyleSheets = [t, s]; out.push(w(one), s.cssRules.length); s.insertRule("#one{width:14px}", 1); s.cssRules[0].style.height = "5px"; out.push(w(one), getComputedStyle(one).height); document.adoptedStyleSheets = [s, t, s]; out.push(w(one), document.adoptedStyleSheets.length); document.adoptedStyleSheets = [t]; out.push(w(one), w(two) === "12px", s.cssRules.length); document.adoptedStyleSheets.push(s); out.push(w(one), document.adoptedStyleSheets.length); document.adoptedStyleSheets.pop(); out.push(w(one)); const back = await t.replace("#one{width:15px}"); out.push(back === t, w(one)); const own = document.createElement("style"); own.textContent = "#one{width:16px}"; document.head.append(own); out.push(w(one)); own.remove(); document.adoptedStyleSheets = []; out.push(w(one) === "15px"); out.push(nodes.join() === [document.childNodes.length, document.children.length, document.querySelectorAll("style").length, document.styleSheets.length].join()); for (const f of [() => own.sheet, () => (document.adoptedStyleSheets = [document.styleSheets[0]]), () => (document.adoptedStyleSheets = [1]), () => document.styleSheets[0].replaceSync("")]) try { out.push(String(f())) } catch (e) { out.push(e.name) } return out',
  "media of a sheet from a script":
    'const w = () => getComputedStyle(one).width; const a = new CSSStyleSheet({ media: "print" }), b = new CSSStyleSheet({ media: "(min-width: 1px)" }); a.replaceSync("#one{width:21px}"); b.replaceSync("#one{width:22px}"); document.adoptedStyleSheets = [b, a]; return [a.media.mediaText, w()]',
  "rules leave the text of their element":
    'const s = document.createElement("style"); s.textContent = "#one{width:1px}"; document.head.append(s); const before = document.styleSheets.length; s.sheet.insertRule("#one{width:2px}", 1); s.sheet.insertRule("#one{width:3px}", s.sheet.cssRules.length); const out = [s.textContent, getComputedStyle(one).width, s.sheet.ownerNode === s, document.styleSheets[before - 1] === s.sheet, s.sheet.href, s.sheet.type]; const old = s.sheet; s.append("#one{height:4px}"); out.push(s.sheet === old, s.sheet.cssRules.length, getComputedStyle(one).width, getComputedStyle(one).height); for (const css of ["#one{", "}", "a b c", "#one{} #two{}", "@media all{", "::nothing-real{}"]) try { s.sheet.insertRule(css); out.push(css) } catch (e) { out.push(e.name) } out.push(document.createElement("style").sheet); s.remove(); out.push(document.styleSheets.length === before - 1); return out',
  "rules of a style element":
    'const s = document.createElement("style"); s.textContent = "/* a{} */ #one{width:10px} @media all{#two{width:20px}}"; const alone = s.sheet; document.head.append(s); const w = (e) => getComputedStyle(e).width, out = [alone, s.sheet === s.sheet, s.sheet.cssRules.length, s.sheet.cssRules[0].selectorText, w(one), w(two)]; out.push(s.sheet.insertRule("#one{width:30px}", 1), w(one), s.sheet.insertRule("#one{width:40px}"), w(one)); s.sheet.deleteRule(1); s.sheet.deleteRule(1); out.push(w(one), s.sheet.cssRules.length, one.getBoundingClientRect().width); for (const f of [() => s.sheet.insertRule("#one{}", 9), () => s.sheet.deleteRule(9), () => s.sheet.insertRule("")]) try { f(); out.push(0) } catch (e) { out.push(e.name) } s.textContent = "#one{width:50px}"; out.push(w(one), s.sheet.cssRules.length); s.remove(); out.push(s.sheet); return out',
  IntersectionObserver:
    'const log = [], seen = (o) => new Promise((r) => new IntersectionObserver((e, me) => { r(e.map((x) => [x.target.id || x.target.textContent, x.isIntersecting, +x.intersectionRatio.toFixed(3), x.intersectionRect.height, x.rootBounds?.height])); me.disconnect(); }, o)); const watch = (nodes, o) => new Promise((r) => { const i = new IntersectionObserver((e) => { i.disconnect(); r(e.map((x) => [x.target.id || x.target.textContent, x.isIntersecting, +x.intersectionRatio.toFixed(3), x.intersectionRect.height, x.rootBounds.height])) }, o); for (const n of nodes) i.observe(n); }); const p = [...list.children]; list.scrollTop = 40; two.style.display = "none"; const out = [await watch([one, two, ...p]), await watch(p, { root: list, threshold: [0.5, 1] }), await watch(p, { root: list, rootMargin: "10px 0px 50%" })]; const i = new IntersectionObserver((e) => log.push(e.length)); const told = async (count) => { await until(() => log.length >= count); await wait(60) }; i.observe(p[0]); await told(1); list.scrollTop = 0; await told(2); list.scrollTop = 10; await wait(60); i.unobserve(p[0]); list.scrollTop = 60; await wait(60); const error = (o) => { try { new IntersectionObserver(() => {}, o); return 0 } catch (e) { return e.name } }; return [out, log, error({ threshold: 2 }), error({ rootMargin: "1em" }), i.rootMargin, i.thresholds]',
  FileReader:
    'const read = (how, blob) => new Promise((r) => { const f = new FileReader(), log = [f.readyState]; for (const t of ["loadstart", "load", "loadend", "error"]) f["on" + t] = (e) => { log.push(t, f.readyState, e.loaded); if (t === "loadend") r([log, typeof f.result === "string" ? f.result : f.result.byteLength]) }; f[how](blob) }); const b = new Blob(["h\u00e9"], { type: "text/plain" }); return [await read("readAsText", b), await read("readAsDataURL", b), await read("readAsDataURL", new Blob(["a"])), await read("readAsArrayBuffer", b)]',
  "a tree walker":
    'const name = (n) => n && (n.id || n.data), all = (w, step) => { const out = []; for (let n; (n = w[step]()); ) out.push(name(n)); return out }; const w = document.createTreeWalker(main), t = document.createTreeWalker(main, NodeFilter.SHOW_TEXT), f = document.createTreeWalker(document.body, 1, { acceptNode: (n) => n.id === "main" ? NodeFilter.FILTER_REJECT : n.id === "list" ? NodeFilter.FILTER_SKIP : 1 }); return [all(w, "nextNode"), all(w, "previousNode"), name(w.currentNode), all(t, "nextNode"), all(t, "previousNode"), all(f, "nextNode").length, all(f, "previousNode").length, name(w.firstChild()), name(w.nextSibling()), name(w.nextSibling()), w.nextSibling(), name(w.parentNode()), w.parentNode(), name(w.lastChild()), name(w.previousSibling())]',
  "a node iterator":
    'const all = (w, step) => { const out = []; for (let n; (n = w[step]()); ) out.push(n.id || n.data); return out }; const i = document.createNodeIterator(main, 5); return [all(i, "nextNode"), all(i, "previousNode"), all(i, "nextNode").length]',
  "small properties of elements":
    'const a = document.createElement("a"); a.href = "x/../y?z"; const b = document.createElement("div"); b.ariaPressed = true; b.role = "button"; b.lang = "en"; b.inputMode = "numeric"; b.draggable = true; b.insertAdjacentText("beforeend", "<b>"); const s = document.createElementNS("http://www.w3.org/2000/svg", "path"); s.setAttributeNS(null, "d", "M0 0"); const html = b.outerHTML; b.ariaPressed = null; return [a.href.endsWith("/y?z"), a.getAttribute("href"), document.createElement("a").href, html, b.hasAttribute("aria-pressed"), b.ariaLabel, one.draggable, one.spellcheck, one.dir, s.getAttribute("d"), s.getAttributeNS(null, "d"), one.isEqualNode(one.cloneNode(true)), one.isEqualNode(two)]',
  "classes and fields of the document":
    '[document.querySelectorAll("p") instanceof NodeList, document.querySelectorAll("p").item(0).id, document.querySelectorAll("p").item(99), document instanceof Document, document.children.length, document.firstElementChild === document.documentElement, document.contentType, document.doctype.name, document.currentScript, document.location === location]',
  "counters follow changes of the page":
    'const s = document.createElement("style"); s.textContent = "b{display:inline-block;font:20px monospace;counter-increment:n}b::before{content:counter(n)}.many{counter-increment:n 98}"; document.head.append(s); main.innerHTML = "<b></b><b></b>"; const [a, b] = main.children, w = () => [a, b].map((e) => Math.round(e.offsetWidth / 12)); const out = [w()]; a.className = "many"; out.push(w()); a.before(document.createElement("b")); a.before(document.createElement("b")); out.push(w()); a.style.display = "none"; out.push(w()); a.remove(); out.push(Math.round(b.offsetWidth / 12)); return out',
  siblings:
    "[one.nextSibling.textContent, one.nextElementSibling.id, two.previousElementSibling.id, one.previousSibling, two.nextElementSibling, main.firstElementChild.id, main.lastElementChild.id, main.lastChild.id, main.childElementCount, one.hasChildNodes()]",
  matches: '[one.matches("main > p"), one.matches("#two"), one.matches("p:first-child, b")]',
  "matches, invalid": 'try { one.matches("p["); return 0 } catch (e) { return e.name }',
  closest: '[one.closest("main").id, one.closest("p").id, one.closest("ul")]',
  "cloneNode, deep":
    'const copy = main.cloneNode(true); copy.id = "copy"; return [copy.outerHTML, copy.isConnected, main.id]',
  "cloneNode, shallow": "[main.cloneNode().outerHTML, one.cloneNode().dataset.n]",
  innerHTML:
    'main.innerHTML = "<b title=\\"a&quot;b\\">x &lt; y</b><br><i></i>"; return [main.innerHTML, main.children.length]',
  insertAdjacentHTML:
    'one.insertAdjacentHTML("beforebegin", "<i id=a></i>"); one.insertAdjacentHTML("afterbegin", "<i id=b></i>"); one.insertAdjacentHTML("beforeend", "<i id=c></i><i id=d></i>"); one.insertAdjacentHTML("afterend", "<i id=e></i>"); return main.innerHTML',
  "before, after, prepend and append":
    'one.before("x"); one.after("y", document.createElement("i")); main.prepend("z"); main.append("w"); return main.innerHTML',
  "replaceWith and replaceChild":
    'const i = document.createElement("i"); one.replaceWith(i, "x"); main.replaceChild(document.createElement("b"), two); return main.innerHTML',
  fragment:
    'const f = document.createDocumentFragment(); f.append(document.createElement("i"), "x"); const inside = f.childNodes.length; main.insertBefore(f, two); return [inside, f.childNodes.length, main.innerHTML, f.nodeType]',
  "line-clamp in a style":
    'const words = "Words that go on for a good while and then some more"; one.textContent = words; one.style.cssText = "width:90px;margin:0;font:16px/20px sans-serif;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical"; const before = one.offsetHeight; one.style.webkitLineClamp = "2"; return [before > 60, one.offsetHeight, one.clientHeight, one.scrollHeight === before]',
  attributes: 'one.toggleAttribute("hidden"); return one.getAttributeNames()',
  scroll:
    "list.scrollTop = 40; const a = list.scrollTop; list.scrollBy(0, 1000); const b = list.scrollTop; list.scrollTo({ top: 10 }); return [a, b, list.scrollTop, list.scrollHeight]",
  "a rect inside a scrolled element":
    "list.scrollTop = 40; const a = list.children[2].getBoundingClientRect(), b = list.getBoundingClientRect(); return [a.top - b.top, a.left - b.left]",
  "a rect of a scrolled element and in it":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; list.scrollTop = 40; list.children[2].innerHTML = "<b>x</b>"; const before = [r(list), r(list.children[2]), r(list.querySelector("b"))[1]]; list.style.cssText = "position:absolute;left:30px;top:50px"; return [before, r(list), r(list.children[3]), own(list.children[3])]',
  "rects with transforms":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:translate(10px,5px) scale(2)\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;transform:rotate(30deg)\\"></div></div>"; const out = [r($("a")), r($("b")), own($("a")), own($("b"))]; $("a").style.transformOrigin = "0 100%"; out.push(r($("b"))); $("b").style.transform = "matrix(1,.2,.5,1,3,4)"; out.push(r($("b"))); $("a").style.transform = "scale(-1, .5)"; out.push(r($("a")), r($("b"))); return out',
  "rects with rotate, scale and translate":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;rotate:90deg;scale:1.5;translate:10px 25%\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;scale:.5\\"></div></div>"; return [r($("a")), r($("b")), own($("b"))]',
  "rects with a scale of 0":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:scale(0)\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;\\"></div></div>"; const out = [r($("a")), r($("b")), own($("b"))]; $("a").style.transform = "scaleX(0)"; out.push(r($("a")), r($("b"))); return out',
  "a rect in an element that is scrolled and has a transform":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:scale(.5);overflow:auto\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;\\"></div></div>"; $("a").innerHTML = "<div style=\\"height:400px\\"><div id=c style=\\"position:relative;top:100px;width:40px;height:20px\\"></div></div>"; $("a").scrollTop = 60; const out = [r($("a")), r($("c")), own($("c"))]; $("c").scrollIntoView(); out.push($("a").scrollTop); $("a").scrollTop = 0; $("c").scrollIntoView({ block: "nearest" }); out.push($("a").scrollTop); return out',
  "a rect while the page is scrolled":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:scale(2)\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;\\"></div></div>"; const d = document.createElement("div"); d.style.cssText = "position:fixed;left:20px;top:30px;width:40px;height:20px;transform:scale(2)"; main.append(d); const space = document.createElement("div"); space.style.height = "2000px"; document.body.append(space); scrollTo(0, 100); await wait(60); const out = [r($("a")), r($("b")), r(d), own($("b"))]; $("b").style.position = "fixed"; out.push(r($("b"))); return out',
  "a rect during an animation":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;\\"></div></div>"; const a = $("a").animate({ transform: ["translateX(0)", "translateX(100px)"] }, 1000); a.pause(); a.currentTime = 500; await wait(60); const out = [r($("a")), r($("b"))]; a.cancel(); await wait(60); out.push(r($("a"))); return out',
  "rects of inline elements and text with a transform":
    'const r = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, b.right, b.bottom].map((n) => Math.round(n * 10) / 10 + 0) }; const own = (e) => [e.offsetLeft, e.offsetTop, e.offsetWidth, e.offsetHeight, e.clientWidth, e.clientHeight]; main.innerHTML = "<p id=a style=\\"margin:20px;width:200px;font:20px/30px monospace;transform:translate(10px,10px) scale(2);transform-origin:0 0\\">one <b id=b style=\\"transform:scale(3)\\">two</b></p>"; const near = (b) => [b.left, b.top, b.height].map((n) => Math.round(n / 6)); const range = document.createRange(); range.selectNodeContents($("b")); return [r($("a")).slice(0, 4), near($("b").getBoundingClientRect()), near($("b").getClientRects()[0]), near(range.getBoundingClientRect()), $("a").getClientRects().length]',
  "offsetX with a transform":
    'main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:scale(2);transform-origin:0 0\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;border:3px solid;transform:rotate(90deg)\\"></div></div>"; const out = []; main.addEventListener("click", (e) => out.push([Math.round(e.offsetX), Math.round(e.offsetY)])); for (const e of [$("a"), $("b")]) { const { left, top } = e.getBoundingClientRect(); e.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: left + 20, clientY: top + 30 })) } return out',
  "elementFromPoint with a transform":
    'main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:translate(100px,50px) scale(.5)\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;\\"></div></div>"; const { left, top } = $("b").getBoundingClientRect(); return [document.elementFromPoint(left + 5, top + 5).id, document.elementFromPoint(left - 3, top - 3).id, document.elementFromPoint(45, 35)?.id]',
  "observers of an element with a transform":
    'main.innerHTML = "<div id=a style=\\"position:absolute;left:40px;top:30px;width:120px;height:80px;border:4px solid;transform:scale(.5)\\"><div id=b style=\\"position:absolute;left:10px;top:20px;width:50px;height:30px;transform:translateX(500px)\\"></div></div>"; const see = (e) => new Promise((done) => new IntersectionObserver(([x], o) => { o.disconnect(); const { left, top, width, height } = x.boundingClientRect; done([x.isIntersecting, left, top, width, height]) }).observe(e)); return [await see($("a")), await see($("b"))]',
  "scrollIntoView, start": "list.children[2].scrollIntoView(); return list.scrollTop",
  "scrollIntoView, nearest":
    'list.children[3].scrollIntoView({ block: "nearest" }); const a = list.scrollTop; list.children[2].scrollIntoView({ block: "nearest" }); const b = list.scrollTop; list.children[0].scrollIntoView({ block: "nearest" }); return [a, b, list.scrollTop]',
  "scrollIntoView, center":
    'list.children[2].scrollIntoView({ block: "center" }); return list.scrollTop',
  elementFromPoint:
    "const { left, top } = list.getBoundingClientRect(); return [document.elementFromPoint(left + 5, top + 5).textContent, document.elementFromPoint(-1, -1)]",
  "a transition's events":
    'const log = []; for (const t of ["run", "start", "end", "cancel"]) main.addEventListener("transition" + t, (e) => log.push([e.type, e.propertyName, +e.elapsedTime.toFixed(2), e.pseudoElement, e.target.id, e.bubbles, e instanceof TransitionEvent])); one.style.cssText = "opacity:1;transition:opacity .1s"; getComputedStyle(one).opacity; await wait(50); one.style.opacity = "0"; await until(() => log.length > 2); await wait(60); return log',
  "a transition that stops":
    'const log = []; for (const t of ["run", "start", "end", "cancel"]) main.addEventListener("transition" + t, (e) => log.push(e.type)); one.style.cssText = "opacity:1;transition:opacity 1s"; getComputedStyle(one).opacity; await wait(50); one.style.opacity = "0"; await until(() => log.length > 1); one.style.display = "none"; await until(() => log.length > 2); await wait(60); return log',
  "animate":
    "const a = one.animate([{ opacity: 0 }, { opacity: 1 }], 100); const first = [a.playState, a.pending, a.currentTime, a.startTime, a instanceof Animation, one.getAnimations().length]; const b = await a.finished; return [...first, a === b, a.playState, a.currentTime, a.pending, one.getAnimations().length, getComputedStyle(one).opacity]",
  "animate, events":
    "const log = []; one.addEventListener(\"animationstart\", () => log.push(\"css\")); const a = one.animate({ opacity: [0, 1] }, { duration: 60, fill: \"forwards\", id: \"x\" }); a.onfinish = (e) => log.push([e.type, e.currentTime, e.target === a, e instanceof AnimationPlaybackEvent]); a.addEventListener(\"finish\", () => log.push(\"listener\")); await until(() => log.length > 1); a.oncancel = (e) => log.push([e.type, e.currentTime]); a.cancel(); await until(() => log.length > 2); return [log, a.id, a.playState, a.currentTime]",
  "animate, paused at a time":
    "const at = async (a, t) => { a.pause(); a.currentTime = t; await wait(60); return +(+getComputedStyle(one).opacity).toFixed(2) }; const a = one.animate([{ opacity: 0 }, { opacity: 1 }], 1000); return [await at(a, 0), await at(a, 250), await at(a, 900), a.playState]",
  "animate, easings":
    "const at = async (a, t) => { a.pause(); a.currentTime = t; await wait(60); return +(+getComputedStyle(one).opacity).toFixed(2) }; const out = []; for (const [frames, options] of [[[{ opacity: 0 }, { opacity: 1 }], { easing: \"ease-in\" }], [[{ opacity: 0 }, { opacity: 0.2 }, { opacity: 1 }], { easing: \"ease-in-out\" }], [[{ opacity: 0, easing: \"ease-out\" }, { opacity: 1 }], { easing: \"ease-in\" }], [[{ opacity: 0, easing: \"steps(2)\" }, { opacity: 1 }], {}], [{ opacity: [0, 1, 0.5], offset: [0, 0.9], easing: \"ease-in\" }, {}], [{ opacity: 0.25 }, {}]]) { const a = one.animate(frames, { duration: 1000, ...options }); for (const t of [200, 500, 700]) out.push(await at(a, t)); a.cancel() } return out",
  "animate, order and repeats":
    "const at = async (a, t) => { a.pause(); a.currentTime = t; await wait(60); return +(+getComputedStyle(one).opacity).toFixed(2) }; const out = []; for (const options of [{ iterations: 3, direction: \"alternate\" }, { direction: \"reverse\" }, { delay: 200, fill: \"both\" }, { delay: 200 }, { iterations: Infinity }, { endDelay: 300, fill: \"forwards\" }, { iterationStart: 0.5 }]) { const a = one.animate([{ opacity: 0 }, { opacity: 0.8 }], { duration: 400, ...options }); for (const t of [100, 500]) { out.push(await at(a, t)); const c = a.effect.getComputedTiming(); out.push([c.progress === null ? null : +c.progress.toFixed(3), c.currentIteration, c.endTime === Infinity ? \"endless\" : Math.round(c.endTime)]) } a.cancel() } return out",
  "animate, backwards":
    "const a = one.animate([{ opacity: 0 }, { opacity: 1 }], 200); await wait(100); a.reverse(); await a.ready; const rate = a.playbackRate; await a.finished; return [rate, a.currentTime, a.playState]",
  "animate, finish and cancel":
    "const a = one.animate({ opacity: 0 }, 5000); a.finish(); const state = [a.playState, a.currentTime]; const b = one.animate({ opacity: 0 }, 5000); const done = b.finished.catch((e) => e.name); b.cancel(); const c = one.animate({ opacity: 0 }, { duration: 9, iterations: Infinity }); let error; try { c.finish() } catch (e) { error = e.name } c.cancel(); return [state, await done, b.playState, b.currentTime, error]",
  "animate, play again":
    "const a = one.animate({ opacity: [0, 1] }, 40); await a.finished; a.play(); const again = [a.playState, a.currentTime]; await a.finished; return [again, a.playState]",
  "animate beside CSS":
    "const s = document.createElement(\"style\"); s.textContent = \"@keyframes m{from,to{opacity:.5}} #one{animation:m 9s}\"; document.head.append(s); await wait(50); const a = one.animate({ width: [\"40px\", \"40px\"] }, { duration: 9000 }); await wait(60); const look = getComputedStyle(one); const both = [look.opacity, look.width]; a.cancel(); await wait(60); return [both, look.opacity, look.width === \"40px\"]",
  "animate and keep":
    "const a = one.animate({ opacity: 0.3 }, { duration: 40, fill: \"forwards\" }); await a.finished; await wait(40); a.commitStyles(); a.cancel(); return one.style.opacity",
  "animate, keyframes":
    "const a = one.animate({ opacity: [0, 1, 0], marginLeft: [\"1px\", \"2px\"] }, { duration: 100, easing: \"ease\" }); const k = a.effect.getKeyframes().map((f) => [f.offset, f.computedOffset, f.easing, f.opacity ?? null, f.marginLeft ?? null]); const t = a.effect.getTiming(); let error; try { one.animate({}, -1) } catch (e) { error = e.name } return [k, t.duration, t.easing, t.fill, t.iterations, error]",
  "an animation without play":
    "const a = new Animation(new KeyframeEffect(one, { opacity: [0, 0] }, 100), document.timeline); const idle = [a.playState, a.currentTime]; a.play(); await a.ready; return [idle, a.playState, document.getAnimations().length]",
  "a second animation in a list":
    "const s = document.createElement(\"style\"); s.textContent = \"@keyframes a{from,to{opacity:.5}} @keyframes b{from,to{width:40px}} .on{animation:a 9s} .on.two{animation:a 9s,b 9s}\"; document.head.append(s); one.className = \"on\"; await wait(60); one.classList.add(\"two\"); await wait(60); const c = getComputedStyle(one); const both = [c.opacity, c.width]; one.className = \"\"; return [both, c.opacity, c.width === \"40px\"]",
  "an animation's events":
    'const log = []; for (const t of ["start", "iteration", "end", "cancel"]) main.addEventListener("animation" + t, (e) => log.push([e.type, e.animationName, +e.elapsedTime.toFixed(2), e.pseudoElement, e.target.id, e.bubbles, e instanceof AnimationEvent])); const s = document.createElement("style"); s.textContent = "@keyframes m{to{opacity:0}}"; document.head.append(s); one.style.animation = "m .1s 2"; await until(() => log.length > 2); await wait(60); return log',
  "nodes' names and kinds":
    'const c = document.createComment("note"); main.append(c); const t = one.firstChild; return [main.innerHTML, c.nodeType, c.nodeName, c.nodeValue, t.nodeType, t.nodeName, t.nodeValue, t.length, one.nodeValue, main.childNodes.length, main.textContent, main.children.length]',
  "a comment's text":
    'main.innerHTML = "a<!--b-->c"; const c = main.childNodes[1]; c.data = "d"; return [main.innerHTML, main.textContent, c.data]',
  "node classes":
    'const t = one.firstChild, i = document.createElement("input"); return [one instanceof Node, one instanceof Element, one instanceof HTMLElement, one instanceof HTMLParagraphElement, one instanceof HTMLDivElement, t instanceof Node, t instanceof Text, t instanceof Element, i instanceof HTMLInputElement, document.createDocumentFragment() instanceof DocumentFragment, document.createComment("") instanceof Comment, Node.TEXT_NODE]',
  "a method on a class":
    'HTMLElement.prototype.shout = function () { return this.id + "!"; }; const said = one.shout(); delete HTMLElement.prototype.shout; return said',
  normalize:
    'one.append("a", "", "b"); const before = one.childNodes.length; one.normalize(); return [before, one.childNodes.length, one.textContent]',
  compareDocumentPosition:
    "[one.compareDocumentPosition(two), two.compareDocumentPosition(one), main.compareDocumentPosition(one), one.compareDocumentPosition(main), one.compareDocumentPosition(one)]",
  getRootNode:
    'const loose = document.createElement("i"); return [one.getRootNode() === document, loose.getRootNode() === loose, one.isSameNode(one), document.contains(one), document.contains(loose)]',
  "offsets and client sizes":
    'one.style.cssText = "position:relative;margin:7px;border:3px solid;padding:5px;width:80px;height:50px"; one.innerHTML = "<b style=\\"position:absolute;left:11px;top:13px;width:20px;height:9px\\"></b><i>x</i>"; const b = one.firstChild, i = one.lastChild; return [b.offsetLeft, b.offsetTop, b.offsetParent.id, one.offsetLeft, one.offsetParent.localName, one.clientLeft, one.clientTop, one.clientWidth, one.clientHeight, one.offsetWidth, one.offsetHeight, i.clientWidth, document.documentElement.clientWidth, document.body.offsetParent]',
  "offsets inside a scrolled element":
    'list.style.position = "relative"; list.scrollTop = 40; return [list.children[3].offsetTop, list.children[3].offsetParent.id]',
  "a hidden element's boxes":
    'one.style.display = "none"; return [one.offsetParent, one.getClientRects().length, one.offsetWidth, two.getClientRects().length]',
  "CSS.escape":
    '["a b", "1a", "-1", "-", "é", "a.b#c", "\\0", "\\x01"].map((v) => CSS.escape(v))',
  "CSS.supports":
    '[CSS.supports("display", "grid"), CSS.supports("display", "nope"), CSS.supports("(display: flex) and (color: red)"), CSS.supports("not (display: flex)"), CSS.supports("color: red"), CSS.supports("nope: 1")]',
  cookie:
    'document.cookie = "a=1"; document.cookie = "b=2; max-age=100; path=/"; const first = document.cookie; document.cookie = "a=3"; document.cookie = "b=; max-age=0"; const second = document.cookie; document.cookie = "a=; expires=Thu, 01 Jan 1970 00:00:00 GMT"; return [first.split("; ").sort(), second, document.cookie]',
  createEvent:
    'const e = document.createEvent("Event"); e.initEvent("go", true, true); let seen; main.addEventListener("go", (e) => { e.preventDefault(); seen = [e.type, e.target.id, e.bubbles]; }); const sent = one.dispatchEvent(e); return [seen, sent]',
  "document lists":
    'main.innerHTML = "<form name=f></form><img><a href=x>1</a><a>2</a>"; return [document.forms.length, document.images.length, document.links.length, document.getElementsByName("f").length, document.nodeType, document.nodeName, document.characterSet, document.compatMode, document.scrollingElement.localName]',
  "a list of attributes": '[...one.attributes].map((a) => [a.name, a.value])',
  namespaces:
    'main.innerHTML = "<svg><path/></svg>"; const svg = main.firstChild; return [svg.namespaceURI, svg.firstChild.namespaceURI, one.namespaceURI, svg instanceof SVGElement, svg instanceof HTMLElement]',
  DOMRect:
    "const r = new DOMRect(10, 20, -5, 6); return [r.left, r.right, r.top, r.bottom, JSON.stringify(r)]",
  "a node before itself":
    'const node = main.firstElementChild; main.insertBefore(node, node); const parts = [...main.children].map((e) => e.id); let error; try { node.insertBefore(main, null) } catch (e) { error = e.name } let other; try { node.insertBefore(document.createElement("i"), main) } catch (e) { other = e.name } return [parts, error, other]',
  title: 'const before = document.title; document.title = "New"; return [before, document.title]',
  "event options":
    'let seen; one.addEventListener("keydown", (e) => (seen = [e.key, e.shiftKey, e instanceof KeyboardEvent, e.target.id])); one.dispatchEvent(new KeyboardEvent("keydown", { key: "a", shiftKey: true })); return seen',
}).map(([name, code]) => [
  name,
  `${setup} ${/^(const|let|try|one|main|list|document|HTMLElement)\b.*\breturn\b/s.test(code) ? code : "return " + code}`,
]);
