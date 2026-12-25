// Code whose result must be the same in Chrome and in the native document.
// Each case starts from this page and gives a value that JSON can hold.
export const page = `<!doctype html><title>Start</title><style>
body{margin:0}#list{width:100px;height:60px;overflow:auto}#list p{height:30px;margin:0}
</style><main id="main" class="a b"><p id="one" data-n="1">One</p>text<p id="two">T&amp;wo</p></main>
<div id="list"><p>0</p><p>1</p><p>2</p><p>3</p><p>4</p></div>`;

const ids = "const ids = (nodes) => [...nodes].map((n) => n.id || n.nodeName || n.textContent);";
const setup = `const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const $ = (id) => document.getElementById(id); const main = $("main"), one = $("one"), two = $("two"), list = $("list"); ${ids}`;

export const cases = Object.entries({
  "a range in the page":
    'main.innerHTML = "<p>one <b>two <i>three</i> four</b> five</p><p>six</p>"; const [p, q] = main.children; const b = p.children[0]; const r = document.createRange(); r.setStart(b.firstChild, 1); r.setEnd(p.lastChild, 3); const show = (r) => [r.startContainer.nodeName, r.startOffset, r.endContainer.nodeName, r.endOffset, r.collapsed, r.commonAncestorContainer.nodeName, String(r)]; const html = (f) => { const d = document.createElement("div"); d.append(f); return d.innerHTML }; const out = [show(r), html(r.cloneContents()), r.intersectsNode(q), r.intersectsNode(b), r.comparePoint(q, 0), r.isPointInRange(b, 1)]; const c = r.cloneRange(); c.setEnd(q, 1); out.push(r.compareBoundaryPoints(Range.END_TO_END, c), r.compareBoundaryPoints(Range.START_TO_START, c), show(c)); out.push(html(r.extractContents()), main.innerHTML, show(r)); r.insertNode(document.createElement("hr")); out.push(main.innerHTML, show(r)); r.selectNodeContents(q); r.surroundContents(document.createElement("u")); out.push(main.innerHTML, show(r)); r.selectNode(q); r.deleteContents(); out.push(main.innerHTML, show(r)); r.setStart(p, 0); r.collapse(true); out.push(show(r), html(r.createContextualFragment("<s>1</s>2"))); return out',
  "split a text":
    'main.textContent = "one two"; const t = main.firstChild; const u = t.splitText(3); t.appendData("!"); u.replaceData(0, 1, "-"); u.insertData(1, "+"); u.deleteData(2, 1); return [t.data, u.data, main.childNodes.length, u.substringData(0, 2)]',
  "a selection from a script":
    'main.innerHTML = "<p>one <b>two</b> three</p><p>four</p>"; const [p, q] = main.children; const s = getSelection(); const show = () => [s.type, s.rangeCount, s.anchorNode?.nodeName, s.anchorOffset, s.focusNode?.nodeName, s.focusOffset, s.isCollapsed, s.direction, String(s)]; const out = [s === document.getSelection()]; s.removeAllRanges(); out.push(show()); s.setBaseAndExtent(p.lastChild, 3, p.firstChild, 1); out.push(show(), s.containsNode(p.children[0]), s.containsNode(p), s.containsNode(p, true)); s.extend(p.lastChild, 6); out.push(show()); s.collapseToStart(); out.push(show()); s.selectAllChildren(q); out.push(show()); s.getRangeAt(0).setEnd(q.firstChild, 2); out.push(String(s), s.focusOffset); s.deleteFromDocument(); out.push(q.innerHTML, String(s), s.isCollapsed); s.empty(); out.push(show()); return out',
  "the boxes of a range":
    'main.innerHTML = "<p style=\'width:120px;font:20px/30px monospace;margin:7px\'>one two <b>three</b> four five six</p>"; const p = main.firstChild; const near = (r) => [r.left, r.top, r.right, r.bottom].map((n) => Math.round(n / 3)); const r = document.createRange(); r.setStart(p.firstChild, 4); r.setEnd(p.firstChild, 7); const out = [near(r.getBoundingClientRect())]; r.setEnd(p.lastChild, 8); out.push(near(r.getBoundingClientRect()), [...r.getClientRects()].filter((r) => r.width > 2).map(near)); r.setStart(p.lastChild, 2); r.collapse(true); out.push(near(r.getBoundingClientRect()), r.getClientRects().length); return out',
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
    'const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="; const log = []; main.innerHTML = `<img src="${png}">`; const i = main.firstChild; i.onload = () => log.push("load"); await wait(150); const j = document.createElement("img"); j.addEventListener("load", () => log.push("attribute")); j.setAttribute("src", png); await wait(150); return [log, i.src === png, i.naturalWidth, i.complete, j.src === png, j.naturalWidth]',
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
  "rules of a style element":
    'const s = document.createElement("style"); s.textContent = "/* a{} */ #one{width:10px} @media all{#two{width:20px}}"; const alone = s.sheet; document.head.append(s); const w = (e) => getComputedStyle(e).width, out = [alone, s.sheet === s.sheet, s.sheet.cssRules.length, s.sheet.cssRules[0].selectorText, w(one), w(two)]; out.push(s.sheet.insertRule("#one{width:30px}", 1), w(one), s.sheet.insertRule("#one{width:40px}"), w(one)); s.sheet.deleteRule(1); s.sheet.deleteRule(1); out.push(w(one), s.sheet.cssRules.length, one.getBoundingClientRect().width); for (const f of [() => s.sheet.insertRule("#one{}", 9), () => s.sheet.deleteRule(9), () => s.sheet.insertRule("")]) try { f(); out.push(0) } catch (e) { out.push(e.name) } s.textContent = "#one{width:50px}"; out.push(w(one), s.sheet.cssRules.length); s.remove(); out.push(s.sheet); return out',
  IntersectionObserver:
    'const log = [], seen = (o) => new Promise((r) => new IntersectionObserver((e, me) => { r(e.map((x) => [x.target.id || x.target.textContent, x.isIntersecting, +x.intersectionRatio.toFixed(3), x.intersectionRect.height, x.rootBounds?.height])); me.disconnect(); }, o)); const watch = (nodes, o) => new Promise((r) => { const i = new IntersectionObserver((e) => { i.disconnect(); r(e.map((x) => [x.target.id || x.target.textContent, x.isIntersecting, +x.intersectionRatio.toFixed(3), x.intersectionRect.height, x.rootBounds.height])) }, o); for (const n of nodes) i.observe(n); }); const p = [...list.children]; list.scrollTop = 40; two.style.display = "none"; const out = [await watch([one, two, ...p]), await watch(p, { root: list, threshold: [0.5, 1] }), await watch(p, { root: list, rootMargin: "10px 0px 50%" })]; const i = new IntersectionObserver((e) => log.push(e.length)); i.observe(p[0]); await wait(60); list.scrollTop = 0; await wait(60); list.scrollTop = 10; await wait(60); i.unobserve(p[0]); list.scrollTop = 60; await wait(60); const error = (o) => { try { new IntersectionObserver(() => {}, o); return 0 } catch (e) { return e.name } }; return [out, log, error({ threshold: 2 }), error({ rootMargin: "1em" }), i.rootMargin, i.thresholds]',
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
  "scrollIntoView, start": "list.children[2].scrollIntoView(); return list.scrollTop",
  "scrollIntoView, nearest":
    'list.children[3].scrollIntoView({ block: "nearest" }); const a = list.scrollTop; list.children[2].scrollIntoView({ block: "nearest" }); const b = list.scrollTop; list.children[0].scrollIntoView({ block: "nearest" }); return [a, b, list.scrollTop]',
  "scrollIntoView, center":
    'list.children[2].scrollIntoView({ block: "center" }); return list.scrollTop',
  elementFromPoint:
    "const { left, top } = list.getBoundingClientRect(); return [document.elementFromPoint(left + 5, top + 5).textContent, document.elementFromPoint(-1, -1)]",
  "a transition's events":
    'const log = []; for (const t of ["run", "start", "end", "cancel"]) main.addEventListener("transition" + t, (e) => log.push([e.type, e.propertyName, +e.elapsedTime.toFixed(2), e.pseudoElement, e.target.id, e.bubbles, e instanceof TransitionEvent])); one.style.cssText = "opacity:1;transition:opacity .1s"; getComputedStyle(one).opacity; await wait(50); one.style.opacity = "0"; await wait(300); return log',
  "a transition that stops":
    'const log = []; for (const t of ["run", "start", "end", "cancel"]) main.addEventListener("transition" + t, (e) => log.push(e.type)); one.style.cssText = "opacity:1;transition:opacity 1s"; getComputedStyle(one).opacity; await wait(50); one.style.opacity = "0"; await wait(150); one.style.display = "none"; await wait(100); return log',
  "animate":
    "const a = one.animate([{ opacity: 0 }, { opacity: 1 }], 100); const first = [a.playState, a.pending, a.currentTime, a.startTime, a instanceof Animation, one.getAnimations().length]; const b = await a.finished; return [...first, a === b, a.playState, a.currentTime, a.pending, one.getAnimations().length, getComputedStyle(one).opacity]",
  "animate, events":
    "const log = []; one.addEventListener(\"animationstart\", () => log.push(\"css\")); const a = one.animate({ opacity: [0, 1] }, { duration: 60, fill: \"forwards\", id: \"x\" }); a.onfinish = (e) => log.push([e.type, e.currentTime, e.target === a, e instanceof AnimationPlaybackEvent]); a.addEventListener(\"finish\", () => log.push(\"listener\")); await wait(200); a.oncancel = (e) => log.push([e.type, e.currentTime]); a.cancel(); await wait(50); return [log, a.id, a.playState, a.currentTime]",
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
    'const log = []; for (const t of ["start", "iteration", "end", "cancel"]) main.addEventListener("animation" + t, (e) => log.push([e.type, e.animationName, +e.elapsedTime.toFixed(2), e.pseudoElement, e.target.id, e.bubbles, e instanceof AnimationEvent])); const s = document.createElement("style"); s.textContent = "@keyframes m{to{opacity:0}}"; document.head.append(s); one.style.animation = "m .1s 2"; await wait(400); return log',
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
