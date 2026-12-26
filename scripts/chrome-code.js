const main = document.getElementById("main"); main.style.cssText = "font:16px/20px Arial;width:300px";
const T = [
 '<table><caption>Cap</caption><tr><td>a<td>bb</table>',
 '<table><caption>A longer caption that wraps</caption><tr><td>a<td>bb</table>',
 '<table><caption style="caption-side:bottom;padding:4px">Cap</caption><tr><td>a<td>bb</table>',
 '<table style="margin:7px;border:3px solid"><caption style="margin:5px">Cap</caption><tr><td>a<td>bb</table>',
 '<table style="width:200px;height:90px"><caption>Cap</caption><tr><td>a<td>bb</table>',
 '<table style="width:300px"><tr><td style="width:30%">a<td>bb</table>',
 '<table style="width:300px"><tr><td style="width:50px">a<td>bb</table>',
 '<table style="width:300px"><tr><td style="width:50px">a<td style="width:100px">bb</table>',
 '<table style="width:300px"><tr><td>a<td>bbbbbbb</table>',
 '<table style="width:300px"><tr><td>a<td>bbbbbbb<tr><td style="width:80px">c<td>d</table>',
 '<table><tr><td style="width:30%">a<td>bb</table>',
 '<table><tr><td style="width:30%">aaaa<td style="width:70%">bb</table>',
 '<table style="width:300px"><tr><td style="width:20%">a<td style="width:100px">b<td>c</table>',
 '<table style="width:300px"><tr><td colspan="2">a wide one here<td>c<tr><td>a<td>b<td>c</table>',
 '<table style="width:300px"><col style="width:20%"><col style="width:40px"><col><tr><td>a<td>b<td>c</table>',
 '<table><tr><td>many words that do not fit in the width of the box<td>some more words that make it wide</table>',
 '<table><tr><td style="width:200px">many words that<td style="width:200px">some more words that make it wide</table>',
 '<table><tr><td style="width:60%">many words that do not fit in the width<td>some more words that make it wide<td>x</table>',
 '<table style="width:100%"><tr><th>Name<th>Score<th>Time<tr><td>Someone<td>120<td>1:20</table>',
 '<div style="display:table;width:300px"><div style="display:table-cell;width:50px">a</div><div style="display:table-cell">b</div></div>',
 '<div style="display:table;width:300px"><div style="display:table-cell;width:50px">a</div><div style="display:table-cell;width:50px">b</div></div>',
 '<table border="1" cellpadding="4" cellspacing="0"><tr><td>a<td>b</table>',
 '<table style="border-collapse:collapse;width:300px"><tr><td style="border:2px solid;width:30%">a<td style="border:2px solid">b</table>',
 '<table style="table-layout:fixed;width:300px"><caption>Cap</caption><tr><td style="width:30%">a<td>b</table>',
 '<table><tr><td style="min-width:80px">a<td style="max-width:30px">b c d e f g h</table>',
 '<table style="width:300px"><tr><td style="white-space:nowrap">no wrap here<td>words that can wrap when there is little room for them</table>',
 '<div style="width:80px"><table><tr><td>aaa bbb ccc<td>ddd eee</table></div>',
 '<table style="width:300px"><tr><td style="width:1%">a b c<td>d</table>',
 '<table style="width:300px"><tr><td colspan="2" style="width:200px">a<td>c<tr><td>a<td>b<td>c</table>',
 '<table><tbody><tr style="height:40px"><td>a<td>b</tbody><tfoot><tr><td>c<td>d</tfoot></table>',
];
const out = [];
for (const html of T) { main.innerHTML = html; const b = main.getBoundingClientRect(); const f = (e) => { const r = e.getBoundingClientRect(); return [r.left - b.left, r.top - b.top, r.width, r.height].map((x) => Math.round(x)).join(",") };
 out.push([Math.round(b.height), ...[...main.querySelectorAll("table,caption,tbody,tfoot,tr,td,th,div")].map((e) => e.nodeName.toLowerCase() + ":" + f(e))]); }
return out;
