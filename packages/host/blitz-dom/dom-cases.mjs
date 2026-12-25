// Code whose result must be the same in Chrome and in the native document.
// Each case starts from this page and gives a value that JSON can hold.
export const page = `<!doctype html><title>Start</title><style>
body{margin:0}#list{width:100px;height:60px;overflow:auto}#list p{height:30px;margin:0}
</style><main id="main" class="a b"><p id="one" data-n="1">One</p>text<p id="two">T&amp;wo</p></main>
<div id="list"><p>0</p><p>1</p><p>2</p><p>3</p><p>4</p></div>`;

const ids = "const ids = (nodes) => [...nodes].map((n) => n.id || n.nodeName || n.textContent);";
const setup = `const $ = (id) => document.getElementById(id); const main = $("main"), one = $("one"), two = $("two"), list = $("list"); ${ids}`;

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
  title: 'const before = document.title; document.title = "New"; return [before, document.title]',
  "event options":
    'let seen; one.addEventListener("keydown", (e) => (seen = [e.key, e.shiftKey, e instanceof KeyboardEvent, e.target.id])); one.dispatchEvent(new KeyboardEvent("keydown", { key: "a", shiftKey: true })); return seen',
}).map(([name, code]) => [
  name,
  `${setup} ${/^(const|let|try|one|main|list|document)\b.*\breturn\b/s.test(code) ? code : "return " + code}`,
]);
