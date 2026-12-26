const main = document.getElementById("main"); main.style.cssText = "font:16px/20px Arial;width:300px";
const C = 'style="border-collapse:collapse"';
const css = document.createElement("style"); document.head.append(css);
const T = [
 ["td{border:1px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["td{border:3px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["tr{border-bottom:2px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["table{border:6px solid}td{border:1px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["td{border:1px solid}.w{border:5px solid}", `<table ${C}><tr><td>a<td class="w">bb<tr><td>c<td>d</table>`],
 ["td{border:4px solid}.w{border:hidden}", `<table ${C}><tr><td>a<td class="w">bb<tr><td>c<td>d</table>`],
 ["td{border:2px solid}", `<table ${C}><tr><td rowspan="2">a<td>bb<tr><td>c<tr><td colspan="2">wide one</table>`],
 ["thead{border-bottom:4px solid}td{padding:4px}", `<table ${C}><thead><tr><th>a<th>b</thead><tbody><tr><td>a<td>bb<tr><td>c<td>d</tbody></table>`],
 ["td{border:1px solid;width:40px;height:30px}", `<table ${C}><tr><td>a<td>bb</table>`],
 ["td{border:2px solid;width:40px;height:30px;box-sizing:border-box}", `<table ${C}><tr><td>a<td>bb</table>`],
 ["table{width:200px;height:100px;border:2px solid}td{border:2px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["table{padding:10px;border-spacing:9px}td{border:2px solid}", `<table ${C}><caption>Cap</caption><tr><td>a<td>bb</table>`],
 ["col{border-left:4px solid}", `<table ${C}><col><col><tr><td>a<td>bb</table>`],
 ["table{table-layout:fixed;width:200px}td{border:2px solid}", `<table ${C}><tr><td style="width:50px">a<td>bb</table>`],
 ["table{width:200px}td{border:2px solid}", `<table ${C}><tr><td style="width:30%">a<td>bb</table>`],
 ["td{border-top:3px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
 ["td{border:1px solid;padding:0}table{margin:3px}", `<table ${C}><tr><td>a</table>`],
 ["table{border:1px solid}", `<table ${C}><tr><td>a<td>bb<tr><td>c<td>d</table>`],
];
const out = [];
for (const [style, html] of T) { css.textContent = style; main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (e) => { const r = e.getBoundingClientRect(); return [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x * 10) / 10).join(",") };
 out.push([Math.round(b.height * 10) / 10, ...[...main.querySelectorAll("table,caption,thead,tbody,tr,td,th")].map((e) => e.nodeName.toLowerCase() + ":" + f(e)), main.querySelector("td").clientLeft + "x" + main.querySelector("td").clientTop + " " + main.querySelector("td").clientWidth, main.firstChild.clientLeft + "x" + main.firstChild.clientWidth]); }
css.remove();
return out;
