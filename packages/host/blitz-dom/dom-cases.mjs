// Code whose result must be the same in Chrome and in the native document.
// Each case starts from this page and gives a value that JSON can hold.
export const page = `<!doctype html><title>Start</title><style>
body{margin:0}#list{width:100px;height:60px;overflow:auto}#list p{height:30px;margin:0}
</style><main id="main" class="a b"><p id="one" data-n="1">One</p>text<p id="two">T&amp;wo</p></main>
<div id="list"><p>0</p><p>1</p><p>2</p><p>3</p><p>4</p></div>`;

const ids = "const ids = (nodes) => [...nodes].map((n) => n.id || n.nodeName || n.textContent);";
const setup = `const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const $ = (id) => document.getElementById(id); const main = $("main"), one = $("one"), two = $("two"), list = $("list"); ${ids}`;

export const cases = Object.entries({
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
  title: 'const before = document.title; document.title = "New"; return [before, document.title]',
  "event options":
    'let seen; one.addEventListener("keydown", (e) => (seen = [e.key, e.shiftKey, e instanceof KeyboardEvent, e.target.id])); one.dispatchEvent(new KeyboardEvent("keydown", { key: "a", shiftKey: true })); return seen',
}).map(([name, code]) => [
  name,
  `${setup} ${/^(const|let|try|one|main|list|document|HTMLElement)\b.*\breturn\b/s.test(code) ? code : "return " + code}`,
]);
