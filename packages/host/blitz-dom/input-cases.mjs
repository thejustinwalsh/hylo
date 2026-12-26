// The player's input, whose events and results must be the same in Chrome and in
// the native document. A step clicks an element, presses a key, runs code
// or waits for the next frame.
export const page = `<!doctype html><style>
body{margin:0;font:16px/20px sans-serif}input,textarea,button{display:block;margin:4px;width:200px;height:24px;box-sizing:border-box}
input[type=checkbox],input[type=radio]{width:16px;height:16px}textarea{height:60px}label{display:block;width:200px}
#menu{width:100px;height:40px;overflow:auto}#menu p{height:30px;margin:0}
</style><form id="form"><input id="name" value="Ada"><input id="code" maxlength="4"><input id="fixed" readonly value="x">
<input id="count" type="number"><button id="go">Go</button></form>
<textarea id="notes">one two
three</textarea><input id="box" type="checkbox"><label id="label" for="box">Box</label>
<input id="r1" type="radio" name="r" checked><input id="r2" type="radio" name="r">
<button id="plain" type="button">Plain</button><button id="off" disabled>Off</button><div id="menu"><p id="p0">0</p><p>1</p><p>2</p></div>
<canvas id="game" style="position:absolute;left:250px;top:0;width:100px;height:60px"></canvas>
<canvas id="board" tabindex="0" style="position:absolute;left:250px;top:80px;width:100px;height:60px"></canvas>
<input id="volume" type="range" max="200" value="100" style="position:absolute;left:150px;top:150px;width:216px;height:16px;margin:0">
<progress id="load" value="3" max="4"></progress>
<select id="level" style="position:absolute;left:250px;top:170px"><option disabled>Zero<option value="1">Easy<option value="2">Hard<option>Expert</select>
<details id="more" style="position:absolute;left:250px;top:200px"><summary id="head">More</summary>text</details>
<dialog id="ask"><p id="text">Sure?</p><form method="dialog"><input id="why" value="so"><button id="yes" value="y">Yes</button><button id="no" value="n" autofocus>No</button></form></dialog>
<dialog id="two">Two <button id="in2">In</button></dialog>
<div id="pop" popover>Pop <button id="in">In</button></div><div id="pop2" popover>Second</div>
<meter id="gauge" value="3" max="10" low="4" optimum="20"></meter>
<form id="more-fields"><input id="file" name="file" type="file" style="position:absolute;left:0;top:440px;width:190px"><input type="hidden" name="secret" value="s"></form>
<div id="card" draggable="true" style="position:absolute;left:210px;top:240px;width:60px;height:40px">Card</div>
<div id="slot" style="position:absolute;left:300px;top:240px;width:60px;height:40px">Slot</div>
<p id="prose" style="position:absolute;left:200px;top:470px;width:200px;margin:0;font:20px/24px monospace">one <b>two</b> three</p>`;

// `select` is left out: Chrome sends it a moment later than Blitz.
const types =
  "pointerdown mousedown pointerup mouseup click auxclick dblclick contextmenu keydown keypress keyup beforeinput input change focusin focusout submit reset copy cut paste " +
  "compositionstart compositionupdate compositionend dragstart dragenter dragover dragleave drop dragend";
export const setup = `
const $ = (id) => document.getElementById(id), log = (globalThis.eventLog = []);
for (const type of "${types}".split(" "))
  document.body.addEventListener(type, (e) => {
    const more = /^key/.test(type) ? [e.key, e.keyCode, e.charCode]
      : /input$/.test(type) ? [e.inputType, e.data ?? null]
      : /click$/.test(type) ? [e.detail] : [];
    const entry = [type, e.target.id, ...more, ...(type.startsWith("composition") ? [e.data] : [])].join(" ");
    // Chrome repeats this one while the pointer rests.
    if (type !== "dragover" || log.at(-1) !== entry) log.push(entry);
    if (type === "submit") e.preventDefault();
  });`;

/** The player's files. */
export const files = { "one.txt": "one", "two.json": "[2]" };
/** Answer the next file dialog, drop files on an element, or compose text as an input method does. */
const choose = (...files) => ({ choose: files });
const dropFiles = (id, ...files) => ({ dropFiles: id, files });
const compose = (text) => ({ compose: text });
const commit = (text) => ({ commit: text });
/** Press an element, move over others and let go. */
const carry = (...ids) => ({ carry: ids });
// The text only: Chrome's selection after an undo depends on the length of what was composed.
const value = "return $('name').value";
const state =
  "const a = document.activeElement; return [a.id, a.value ?? null, a.selectionStart ?? null, a.selectionEnd ?? null]";
const click = (id) => ({ click: id });
const rightClick = (id) => ({ click: id, button: 2 });
/** Press the pointer at `from`, move it and lift it, in pixels from the left of the element. */
const drag = (id, from, ...to) => ({ drag: id, at: [from, ...to] });
/**
 * Press keys. A key that closes a dialog is held for a frame, as Chrome sends the queued events of
 * the dialog before or after the release otherwise.
 */
const keys = (...names) => names.map((key) => (key === "Escape" ? hold(key) : { key }));
const hold = (key) => ({ key, hold: true });
const run = (code) => ({ run: code });
/** Change the select, and return its choice. */
const chosen = (code) => `const s = $('level'); ${code}; return [s.selectedIndex, s.value, s.selectedOptions.length, s.length]`;
const watch = `for (const id of ["ask", "two", "pop", "pop2"]) for (const type of ["beforetoggle", "toggle", "cancel", "close"])
  $(id).addEventListener(type, (e) => log.push([type, id, e.oldState ?? "", e.newState ?? "", e.cancelable, e.bubbles].join(" ")))`;
const typed = [click("name"), ...keys("End")];

const selected = `const selected = () => { const s = getSelection(); return [s.type, s.anchorNode?.data, s.anchorOffset, s.focusNode?.data, s.focusOffset, String(s)] }`;

export const cases = Object.entries({
  "click a button": [click("plain")],
  "point below a scroll box": [
    run("const { left, bottom } = $('menu').getBoundingClientRect(); return document.elementFromPoint(left + 5, bottom + 20)?.id ?? ''"),
  ],
  "neither on nor off": [
    run("$('box').indeterminate = true; return [$('box').indeterminate, $('box').checked]"),
    click("box"),
    run("return [$('box').indeterminate, $('box').checked]"),
    run("$('box').indeterminate = true; $('box').addEventListener('click', (e) => e.preventDefault()); $('box').click(); return [$('box').indeterminate, $('box').checked]"),
  ],
  "read a meter": [run("const m = $('gauge'); return [m.value, m.min, m.max, m.low, m.high, m.optimum]")],
  "open and close details": [
    click("head"),
    run("return $('more').open"),
    { frame: true },
    ...keys("Enter"),
    { frame: true },
    ...keys("Space"),
    run("return [$('more').open, $('more').getAttribute('open'), document.activeElement.id]"),
  ],
  "toggle events": [
    run("$('more').addEventListener('toggle', (e) => log.push(e.oldState + ' ' + e.newState + ' ' + e.bubbles)); $('more').open = true"),
    { frame: true },
    run("$('more').open = false; $('more').open = true"),
    { frame: true },
    run("$('head').addEventListener('click', (e) => e.preventDefault()); $('head').click(); return $('more').open"),
  ],
  "select, first choice": [run("const s = $('level'); return [s.selectedIndex, s.value, s.type, s.length, s.options[1].text, s.options[1].index]")],
  "select, choose from code": [
    run(chosen("s.value = '2'")),
    run(chosen("s.value = 'nope'")),
    run(chosen("s.options[3].selected = true")),
    run(chosen("s.options[3].selected = false")),
    run(chosen("s.selectedIndex = -1")),
    run(chosen("s.selectedIndex = 0")),
  ],
  "select, change the options": [
    run(chosen("s.value = '2'; s.options[2].remove()")),
    run(chosen("s.add(new Option(' New \\n one', 'n', false, true))")),
    run(chosen("s.remove(3)")),
    run(chosen("s.innerHTML = '<option>a<option selected>b<option selected>c'")),
    run(chosen("s.replaceChildren()")),
  ],
  "select, letters": [
    run("$('level').focus()"),
    ...keys("h"),
    run("const s = $('level'); return [s.selectedIndex, s.value]"),
    ...keys("x"),
    run("const s = $('level'); return [s.selectedIndex, s.value]"),
  ],
  "right click": [rightClick("p0")],
  "click a canvas": [click("game")],
  "double click a canvas": [click("game"), click("game")],
  "right click a canvas": [rightClick("game")],
  "click a canvas that takes the focus": [click("board"), ...keys("a"), run(state)],
  "click a canvas while typing": [click("name"), click("game"), ...keys("b"), run(state)],
  "click a disabled button": [click("off")],
  "type in a field": [...typed, ...keys("!", "Shift+B")],
  "leave a changed field": [...typed, ...keys("x"), click("plain")],
  "leave an unchanged field": [...typed, click("plain")],
  Backspace: [...typed, ...keys("Backspace", "Backspace")],
  Delete: [...typed, ...keys("Home", "Delete")],
  "select with the keyboard": [...typed, ...keys("Shift+ArrowLeft", "Shift+ArrowLeft", "z")],
  "select all": [...typed, ...keys("ControlOrMeta+a", "q")],
  "Enter submits": [...typed, ...keys("Enter")],
  "click on a submit button": [click("go")],
  maxlength: [click("code"), ...keys("1", "2", "3", "4", "5")],
  readonly: [click("fixed"), ...keys("a")],
  "a number field": [click("count"), ...keys("1", "x", "2")],
  "lines of text": [click("notes"), ...keys("ControlOrMeta+a", "a", "Enter", "b")],
  Tab: [...typed, ...keys("Tab")],
  "Shift+Tab": [click("code"), ...keys("Shift+Tab")],
  "a checkbox": [click("box"), run("return $('box').checked")],
  "a checkbox, twice": [click("box"), click("box"), run("return $('box').checked")],
  "a checkbox in its click listener": [
    run("$('box').addEventListener('click', () => log.push('checked ' + $('box').checked))"),
    click("box"),
  ],
  "a prevented checkbox": [
    run("$('box').addEventListener('click', (e) => e.preventDefault())"),
    click("box"),
    run("return $('box').checked"),
  ],
  "a label": [click("label"), run("return $('box').checked")],
  "a radio button": [click("r2"), run("return [$('r1').checked, $('r2').checked]")],
  "keys on a button": [run("$('plain').focus()"), ...keys("Enter", "Space")],
  "Space on a checkbox": [run("$('box').focus()"), ...keys("Space")],
  "a prevented keydown": [
    run("$('name').addEventListener('keydown', (e) => e.preventDefault())"),
    ...typed,
    ...keys("a"),
  ],
  "undo typing": [...typed, ...keys("x", "y", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+Shift+z"), run(state), ...keys("ControlOrMeta+Shift+z"), run(state)],
  "undo after the caret moved": [...typed, ...keys("x", "ArrowLeft", "y", "z", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+Shift+z"), run(state)],
  // Without the events: after more than one Backspace, Chrome sends no `beforeinput` for an undo.
  "undo deletions": [...typed, ...keys("Backspace", "Backspace", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+Shift+z", "q", "ControlOrMeta+z", "ControlOrMeta+z"), run(state), run("log.length = 0")],
  "undo one deletion": [...typed, ...keys("Backspace", "ControlOrMeta+z"), run(state)],
  "undo a forward deletion": [...typed, ...keys("Home", "Delete", "Delete", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+Shift+z"), run(state)],
  "undo the deletion of a selection": [...typed, ...keys("Shift+ArrowLeft", "Backspace", "ControlOrMeta+z"), run(state)],
  "undo typing and a deletion": [...typed, ...keys("x", "Backspace", "y", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
  "undo over a selection": [...typed, ...keys("ControlOrMeta+a", "x", "y", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
  "undo a paste and a cut": [...typed, ...keys("ControlOrMeta+a", "ControlOrMeta+x", "ControlOrMeta+v", "ControlOrMeta+v", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
  "undo after a new value": [...typed, ...keys("x"), run("$('name').value = 'new'"), ...keys("ControlOrMeta+z"), run(state), ...keys("y", "ControlOrMeta+z"), run(state)],
  "no redo after typing": [...typed, ...keys("x", "ControlOrMeta+z", "y", "ControlOrMeta+Shift+z"), run(state)],
  "undo lines": [click("notes"), ...keys("a", "Enter", "b", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
  "a prevented undo": [run("$('name').addEventListener('beforeinput', (e) => e.inputType === 'historyUndo' && e.preventDefault())"), ...typed, ...keys("x", "ControlOrMeta+z"), run(state)],
  "a prevented beforeinput": [
    run("$('name').addEventListener('beforeinput', (e) => e.preventDefault())"),
    ...typed,
    ...keys("a"),
  ],
  "a prevented mousedown": [
    run("$('name').addEventListener('mousedown', (e) => e.preventDefault())"),
    click("name"),
  ],
  "select text with the pointer": [
    drag("prose", 25, 60, 109),
    run(`${selected}; return selected()`),
    click("plain"),
    run(`${selected}; return selected().at(-1)`),
  ],
  "select text backward": [drag("prose", 109, 60, 25), run(`${selected}; return selected()`)],
  "text that cannot be selected": [
    run("$('prose').style.userSelect = 'none'"),
    drag("prose", 25, 60, 109),
    run("return String(getSelection())"),
  ],
  "hear of a selection": [
    run("document.onselectionchange = () => log.push('selectionchange')"),
    run("getSelection().selectAllChildren($('prose'))"),
    { frame: 1 },
    run("return [log.includes('selectionchange'), String(getSelection())]"),
  ],
  "slide off a button before the release": [drag("plain", 20, 100, 230)],
  "slide onto a button before the release": [drag("plain", 230, 100, 20)],
  "slide from one button to another": [
    run("$('plain').innerHTML = '<b id=x>one</b><i id=y style=\"margin-left:30px\">two</i>'"),
    drag("x", 4, 75),
    drag("game", 20, 180),
  ],
  "press on a slider": [drag("volume", 30)],
  "press on the thumb of a slider": [drag("volume", 108)],
  "drag a slider": [drag("volume", 30, 60, 90), run("return $('volume').value")],
  "drag a slider past its end": [drag("volume", 30, -40, 400), run("return $('volume').value")],
  "drag a slider with a transform": [
    run("$('volume').style.transform = 'scale(1.5)'"),
    drag("volume", 30, 60, 90),
    run("return $('volume').value"),
  ],
  "drag a slider that is turned around": [
    run("$('volume').style.transform = 'rotate(180deg)'"),
    drag("volume", 30, 60, 90),
    run("return $('volume').value"),
  ],
  "a click in elements with a transform": [
    run("for (const id of ['card', 'slot']) $(id).addEventListener('click', (e) => log.push([id, Math.round(e.offsetX), Math.round(e.offsetY)].join(' '))); $('card').style.cssText += 'border:3px solid;transform:scale(2) translateX(-20px)'; $('slot').style.transform = 'rotate(90deg)'"),
    click("card"),
    click("slot"),
  ],
  "a slider that keeps the pointer": [
    run("$('volume').addEventListener('mousedown', (e) => e.preventDefault())"),
    drag("volume", 30, 60),
  ],
  "a disabled slider": [run("$('volume').disabled = true"), drag("volume", 30, 60)],
  "keys on a slider": [
    run("$('volume').focus()"),
    ...keys("ArrowRight", "ArrowUp", "ArrowDown", "ArrowLeft", "PageUp", "PageDown", "Home", "Home", "End"),
    run("return $('volume').value"),
  ],
  "a slider with steps": [
    run("const s = $('volume'); s.min = 1; s.max = 10; s.step = 2.5; s.value = 4; s.focus(); return s.value"),
    ...keys("ArrowRight", "End", "ArrowRight", "PageDown"),
    run("return $('volume').value"),
  ],
  "a slider without steps": [
    run("const s = $('volume'); s.max = 1; s.step = 'any'; s.value = 0.5; s.focus()"),
    ...keys("ArrowRight", "PageUp"),
    run("return $('volume').value"),
  ],
  "the values of a slider": [
    run("const s = $('volume'), out = []; for (const v of ['500', '-4', '12.6', 'x', '']) { s.value = v; out.push(s.value); } s.max = '50'; out.push(s.value); s.removeAttribute('max'); s.step = '7'; s.value = '50'; out.push(s.value); s.min = '10'; s.value = '20'; out.push(s.value, s.valueAsNumber); return out"),
  ],
  "the values of a progress bar": [
    run("const p = $('load'), out = [p.value, p.max, p.position]; p.value = 9; out.push(p.value); p.removeAttribute('value'); out.push(p.value, p.position); return out"),
  ],
  "a double click": [click("name"), click("name")],
  "set the value": [run("$('name').value = 'Grace'; return $('name').value"), ...typed, ...keys("!")],
  "set the selection": [
    run("$('name').focus(); $('name').setSelectionRange(1, 2)"),
    ...keys("-"),
  ],
  "select()": [run("$('name').select()"), ...keys("-")],
  "focus and blur": [run("$('name').focus(); $('code').focus(); $('code').blur()")],
  "click() on a checkbox": [run("$('box').click(); return $('box').checked")],
  "click() on a submit button": [run("$('go').click()")],
  "a click event from code": [
    run("$('box').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return $('box').checked"),
  ],
  "scroll from code": [
    run("$('menu').addEventListener('scroll', () => log.push('scroll ' + $('menu').scrollTop)); $('menu').scrollTop = 10; $('menu').scrollTop = 20; log.push('set')"),
    { frame: true },
  ],
  "hide the focused button": [
    click("plain"),
    run("$('plain').hidden = true; $('plain').style.display = 'none'"),
    { frame: true },
    ...keys("Space"),
  ],
  "make the focused button invisible": [
    click("plain"),
    run("$('plain').style.visibility = 'hidden'"),
    { waitForBlur: "plain" },
    ...keys("Space"),
  ],
  "disable the focused button": [
    click("plain"),
    run("$('plain').disabled = true"),
    { frame: true },
    ...keys("Space"),
  ],
  ...Object.fromEntries(
    Object.entries({
      "a modal dialog": [run("$('ask').showModal(); return [$('ask').open, $('ask').matches(':modal'), document.activeElement.id]"), { frame: true }, click("no"), { frame: true }, run("return [$('ask').open, $('ask').returnValue]")],
      "a dialog that is not modal": [run("$('ask').show(); return document.activeElement.id"), { frame: true }, click("plain"), run("$('ask').close('x'); return $('ask').returnValue"), { frame: true }],
      "Escape in a dialog": [click("plain"), run("$('ask').showModal()"), { frame: true }, ...keys("Escape"), { frame: true }],
      "Escape that the page prevents": [run("$('ask').addEventListener('cancel', (e) => e.preventDefault()); $('ask').showModal()"), { frame: true }, ...keys("Escape"), { frame: true }, run("return $('ask').open")],
      "Escape without a dialog's modality": [run("$('ask').show()"), { frame: true }, ...keys("Escape"), { frame: true }, run("return $('ask').open")],
      "Tab in a dialog": [run("$('ask').showModal(); $('why').focus()"), { frame: true }, ...keys("Tab", "Tab", "Shift+Tab")],
      "Enter in a dialog": [run("$('ask').showModal(); $('why').focus()"), { frame: true }, hold("Enter"), { frame: true }, run("return $('ask').returnValue")],
      "the page under a dialog": [run("$('ask').showModal(); $('plain').focus(); return [document.activeElement.id, document.elementFromPoint(1, 1)?.id]"), { frame: true }],
      "click a dialog's text": [run("$('ask').showModal()"), { frame: true }, click("text")],
      "press the backdrop": [run("$('ask').showModal()"), { frame: true }, click("plain"), { frame: true }],
      "a dialog that a press outside closes": [run("$('ask').setAttribute('closedby', 'any'); $('ask').showModal()"), { frame: true }, click("plain"), { frame: true }, run("return $('ask').open")],
      "two dialogs": [run("$('ask').showModal(); $('two').showModal(); return document.elementFromPoint(1, 1)?.id"), { frame: true }, click("in2"), ...keys("Escape"), { frame: true }, run("return [$('ask').open, $('two').open, document.activeElement.id]")],
      "open a dialog twice": [run("$('ask').showModal(); $('ask').showModal(); try { $('ask').show() } catch (e) { return e.name }"), { frame: true }],
      "remove an open dialog": [run("$('ask').showModal(); $('ask').remove()"), { frame: true }, click("plain")],
      "a button that opens a dialog": [run("$('plain').setAttribute('commandfor', 'ask'); $('plain').setAttribute('command', 'show-modal')"), click("plain"), { frame: true }, run("return $('ask').open")],
    }).map(([name, steps]) => [name, [run(watch), ...steps]]),
  ),
  ...Object.fromEntries(
    Object.entries({
      "a popover": [run("const p = $('pop'); p.showPopover(); const open = [p.matches(':popover-open'), p.checkVisibility(), document.activeElement.id]; p.hidePopover(); return [open, p.matches(':popover-open'), p.checkVisibility(), p.popover, $('plain').popover, p.togglePopover(), p.togglePopover(true), p.togglePopover(), p.togglePopover(false)]"), { frame: true }],
      "wrong uses of a popover": [run("const e = (f) => { try { f(); return 0 } catch (e) { return e.name } }; const loose = document.createElement('div'); loose.popover = 'manual'; return [e(() => $('plain').showPopover()), e(() => $('plain').hidePopover()), e(() => loose.showPopover()), e(() => $('pop').hidePopover()), e(() => { $('pop').showPopover(); $('pop').showPopover() })]"), { frame: true }],
      "a button of a popover": [run("$('plain').setAttribute('popovertarget', 'pop'); return $('plain').popoverTargetElement.id"), click("plain"), { frame: true }, run("return $('pop').matches(':popover-open')"), click("plain"), { frame: true }, run("return $('pop').matches(':popover-open')")],
      "a button that only opens a popover": [run("$('plain').setAttribute('popovertarget', 'pop'); $('plain').setAttribute('popovertargetaction', 'show')"), click("plain"), { frame: true }, click("plain"), { frame: true }, run("return $('pop').matches(':popover-open')")],
      "a command for a popover": [run("$('plain').setAttribute('commandfor', 'pop'); $('plain').setAttribute('command', 'toggle-popover')"), click("plain"), { frame: true }, run("return $('pop').matches(':popover-open')")],
      "press outside a popover": [run("$('pop').showPopover()"), { frame: true }, click("in"), run("return $('pop').matches(':popover-open')"), click("notes"), { frame: true }, run("return $('pop').matches(':popover-open')")],
      "press outside a manual popover": [run("$('pop').popover = 'manual'; $('pop').showPopover()"), { frame: true }, click("notes"), ...keys("Escape"), { frame: true }, run("return $('pop').matches(':popover-open')")],
      "Escape in a popover": [click("notes"), run("$('pop').showPopover(); $('in').focus()"), { frame: true }, ...keys("Escape"), { frame: true }],
      "popovers in popovers": [run("$('pop').append($('pop2')); $('pop').showPopover(); $('pop2').showPopover(); return [$('pop').matches(':popover-open'), $('pop2').matches(':popover-open')]"), { frame: true }, ...keys("Escape"), { frame: true }, run("$('pop2').showPopover(); $('pop').hidePopover(); return $('pop2').matches(':popover-open')"), { frame: true }],
      "one popover after another": [run("$('pop').showPopover(); $('pop2').showPopover(); return [$('pop').matches(':popover-open'), $('pop2').matches(':popover-open')]"), { frame: true }],
      "a popover that the page keeps closed": [run("$('pop').addEventListener('beforetoggle', (e) => e.preventDefault()); $('pop').showPopover(); return $('pop').matches(':popover-open')"), { frame: true }],
      "a popover with autofocus": [click("notes"), run("$('in').autofocus = true; $('pop').showPopover(); return document.activeElement.id"), { frame: true }, run("$('pop').hidePopover()"), { frame: true }],
      "a dialog over a popover": [run("$('pop').showPopover(); $('ask').showModal(); return $('pop').matches(':popover-open')"), { frame: true }],
      "a popover over a dialog": [run("$('ask').append($('pop')); $('ask').showModal(); $('pop').showPopover(); const { left, top } = $('pop').getBoundingClientRect(); return document.elementFromPoint(left + 4, top + 4).id"), { frame: true }, ...keys("Escape"), { frame: true }, run("return [$('ask').open, $('pop').matches(':popover-open')]")],
      "remove an open popover": [run("$('pop').showPopover(); $('pop').remove(); return $('plain').popover"), { frame: true }],
      "make an open popover ordinary": [run("$('pop').showPopover(); $('pop').removeAttribute('popover')"), { frame: true }, run("return $('pop').checkVisibility()")],
    }).map(([name, steps]) => [name, [run(watch), ...steps]]),
  ),
  "inert elements": [
    run("$('plain').inert = true; $('plain').focus(); return document.activeElement.id"),
    click("plain"),
    click("notes"),
    run("$('form').inert = true; $('box').focus()"),
    ...keys("Shift+Tab"),
  ],
  "remove the focused button": [
    click("plain"),
    run("$('plain').remove()"),
    { frame: true },
    ...keys("Space"),
  ],
  "replace the focused button": [
    run("$('menu').innerHTML = '<button id=in>In</button>'; $('in').focus(); $('menu').innerHTML = ''"),
    { frame: true },
    ...keys("a"),
  ],
  "move the focused button": [
    click("plain"),
    run("document.body.append($('plain'))"),
    { frame: true },
    ...keys("a"),
  ],
  "focus-visible after a click": [
    click("plain"),
    run("return $('plain').matches(':focus-visible')"),
    click("name"),
    run("return $('name').matches(':focus-visible')"),
  ],
  "focus-visible after Tab": [
    click("notes"),
    ...keys("Tab"),
    run("return $('box').matches(':focus-visible')"),
  ],
  "focus-visible from code": [
    run("$('plain').focus(); return $('plain').matches(':focus-visible')"),
    click("r2"),
    run("$('plain').focus(); return $('plain').matches(':focus-visible')"),
  ],
  ...Object.fromEntries(
    Object.entries({
      "copy with the page's text": [run("$('name').addEventListener('copy', (e) => { e.clipboardData.setData('text/plain', 'mine'); e.preventDefault() })"), ...typed, ...keys("ControlOrMeta+a", "ControlOrMeta+c"), click("code"), ...keys("ControlOrMeta+v")],
      "what a paste carries": [run("$('code').addEventListener('paste', (e) => log.push([e.clipboardData.getData('text'), e.clipboardData.types.join()].join()))"), ...typed, ...keys("ControlOrMeta+a", "ControlOrMeta+c"), click("code"), ...keys("ControlOrMeta+v")],
      "a paste that the page prevents": [run("$('code').addEventListener('paste', (e) => e.preventDefault())"), ...typed, ...keys("ControlOrMeta+a", "ControlOrMeta+x"), click("code"), ...keys("ControlOrMeta+v")],
      "reset a form": [run("$('name').value = 'Grace'; $('count').value = '3'; $('form').reset(); return [$('name').value, $('count').value]")],
      "reset with a button": [run("const b = document.createElement('button'); b.type = 'reset'; b.id = 'clear'; $('form').append(b)"), ...typed, ...keys("x"), click("clear"), run("return $('name').value")],
      "reset that the page prevents": [run("$('form').addEventListener('reset', (e) => e.preventDefault()); $('name').value = 'Grace'; $('form').reset(); return $('name').value")],
      "reset the other controls": [run("const f = $('form'); f.append($('volume'), $('level'), $('box')); $('volume').value = 7; $('level').value = 2; $('box').checked = true; f.reset(); return [$('volume').value, $('level').value, $('box').checked]")],
      "what a form sends": [run("const f = $('form'); f.append($('volume'), $('level'), $('box'), $('r1'), $('r2')); for (const id of ['name', 'count', 'level', 'volume', 'box', 'go']) $(id).name = id; $('box').checked = true; $('count').disabled = true; return [[...new FormData(f)], [...new FormData(f, $('go'))].length]")],
      "a form with a file input": [run("const [file, secret] = [...new FormData($('more-fields')).values()]; return [file.name, file.size, file.type, secret]")],
      "controls elsewhere in the page": [run("$('box').setAttribute('form', 'form'); return [...$('form').elements].map((e) => e.id)")],
      "choose a file": [choose("one.txt"), click("file"), { frame: true }, run("const f = $('file'); return [f.value, f.files.length, f.files[0].name, f.files[0].size, f.files[0].type, f.files.item(3)]")],
      "choose a file from code": [choose("one.txt"), run("$('plain').addEventListener('click', () => $('file').click())"), click("plain"), { frame: true }, run("return $('file').files[0]?.name")],
      "choose two files": [run("$('file').multiple = true"), choose("one.txt", "two.json"), click("file"), { frame: true }, run("return [...$('file').files].map((f) => f.name)")],
      "empty a file input": [choose("one.txt"), click("file"), { frame: true }, run("$('file').value = ''; return [$('file').value, $('file').files.length]")],
      "a file input is empty after a reset": [choose("one.txt"), click("file"), { frame: true }, run("$('more-fields').reset(); return $('file').files.length")],
      "no children in a file input": [run("const f = $('file'); const { left, top } = f.getBoundingClientRect(); return [f.childNodes.length, f.firstChild, f.innerHTML, document.elementFromPoint(left + 10, top + 8).id, document.querySelectorAll('#file *').length]")],
      "drop files that the page takes": [run("$('slot').addEventListener('dragover', (e) => { e.preventDefault(); $('slot').title = [e.dataTransfer.types.join(), e.dataTransfer.files.length, e.dataTransfer.items[0].kind] }); $('slot').addEventListener('drop', (e) => { e.preventDefault(); log.push([...e.dataTransfer.files].map((f) => f.name + f.size).join()) })"), dropFiles("slot", "one.txt", "two.json"), run("return $('slot').title")],
      "drop files on a file input": [dropFiles("file", "one.txt"), { frame: true }, run("return $('file').files[0]?.name")],
      "drag an element to a place": [run("$('card').addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', 'ace'); e.dataTransfer.effectAllowed = 'move' }); $('slot').addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move' }); $('slot').addEventListener('drop', (e) => { e.preventDefault(); log.push(e.dataTransfer.getData('text/plain')) }); $('card').addEventListener('dragend', (e) => log.push(e.dataTransfer.dropEffect))"), carry("card", "slot")],
      "drag an element where nothing takes it": [run("$('card').addEventListener('dragend', (e) => log.push(e.dataTransfer.dropEffect))"), carry("card", "slot")],
      "a drag that the page prevents": [run("$('card').addEventListener('dragstart', (e) => e.preventDefault())"), carry("card", "slot")],
      "compose text": [click("name"), ...keys("End"), compose("n"), compose("ni"), commit("に")],
      "undo two compositions": [...typed, compose("n"), compose("ni"), commit("に"), compose("k"), compose("ka"), commit("か"), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+Shift+z"), run(state)],
      "undo typing after a composition": [...typed, compose("ni"), commit("に"), ...keys("x", "y", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
      "undo a composition after typing": [...typed, ...keys("x"), compose("ni"), commit("に"), ...keys("ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
      "undo a composition after a deletion": [...typed, ...keys("Backspace"), compose("ni"), commit("に"), ...keys("ControlOrMeta+z"), run(value), ...keys("ControlOrMeta+z"), run(value), ...keys("End")],
      "undo a deletion after a composition": [...typed, compose("ni"), commit("に"), ...keys("Backspace", "ControlOrMeta+z"), run(state), ...keys("ControlOrMeta+z"), run(state)],
      "undo a composition over a selection": [...typed, ...keys("ControlOrMeta+a"), compose("ni"), commit("に"), ...keys("ControlOrMeta+z"), run(value), ...keys("ControlOrMeta+Shift+z"), run(value)],
      "undo a composition over a selection that ends without text": [...typed, ...keys("ControlOrMeta+a"), compose("ni"), compose(""), { frame: true }, run(value), ...keys("ControlOrMeta+z"), run(value), ...keys("End")],
      "compose text and give up": [click("name"), ...keys("End"), compose("n"), compose(""), { frame: true }],
    }).map(([name, steps]) => [name, steps]),
  ),
  "a new field": [
    run("const i = document.createElement('input'); i.id = 'new'; i.value = 'hi'; $('form').prepend(i); i.focus(); return i.value"),
    ...keys("End", "!"),
  ],
}).map(([name, steps]) => [name, [...steps, run(state)]]);
export const code = (source) => `const $ = (id) => document.getElementById(id), log = globalThis.eventLog; ${source}`;
