// Eval: every set of percentages that makes a whole must add up to 100% — on the Active Projects page and in its exports.
//
//   npm run eval:pct                       (the deployed mim at http://localhost:8083)
//   PAGE=<url> CHROME=<path> node evals/percentages.mjs
//
// Checks, for each period (Now, Last 3 / 6 / 12 months):
//   page:  Delivery + Internal · each group's projects in the Effort by project ring · People by function · People by domain ·
//          the project ranking (with Small projects) · every person's row and the Total row in People × projects ·
//          every project's people and function groups
//   HTML export (Now): the ranking, each project's people, every grid row and the grid's Share of effort row
//   Excel export (Now): Delivery + Internal, projects + Small projects, functions, domains, each project's people, every grid row
// A set passes when it adds up to exactly 100% (or its group's share); a total within 0.1 (99.9%–100.1%) is the worst case the
// report's rounding allows and is reported as a warning; anything else fails (exit code 1).
// Needs Node 22+ (global WebSocket) and Google Chrome; reads .xlsx with the system `unzip`.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PAGE = process.env.PAGE || 'http://localhost:8083/api/team-hours-report/v1/active-projects.html';
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = 9400 + Math.floor(Math.random() * 400);
const PERIODS = ['now', '3m', '6m', '12m'];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dir = mkdtempSync(join(tmpdir(), 'pct-eval-')), dl = join(dir, 'downloads');

const results = [];   // { where, set, sum, want }
const check = (where, set, values, want = 100) => results.push({ where, set, sum: Math.round(values.reduce((t, x) => t + x, 0) * 100) / 100, want, n: values.length });

// ---------- browser ----------
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(dir, 'profile')}`, '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 50 && !target; i++) { try { target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page'); } catch {} if (!target) await wait(200); }
if (!target) { console.error('Chrome did not start: set CHROME to its path'); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pend = {};
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend[m.id]) { pend[m.id](m); delete pend[m.id]; } if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).then(() => results.push({ where: 'page', set: 'dialog: ' + m.params.message, sum: NaN, want: 100 })); };
const send = (method, params = {}) => new Promise((r) => { pend[++id] = r; ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed'); return r.result?.result?.value; };
await send('Page.enable'); await send('Runtime.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
await send('Page.navigate', { url: PAGE }); await wait(6000);

// the sets on the page, read from what is displayed
const READ_PAGE = `(() => {
  const n = (t) => parseFloat(String(t).replace(/[<,%]/g, '')), out = [];
  const rings = [...document.querySelectorAll('.glance .gr')];
  out.push(['Delivery + Internal', [...rings[0].querySelectorAll('.gr-l li b')].map((b) => n(b.innerText.split('·')[0])), 100]);
  let head = null, items = []; const groups = [];
  [...rings[1].querySelectorAll('.gr-l > li')].forEach((li) => { const v = n(li.querySelector('b').innerText.split('·')[0]);
    if (li.classList.contains('grh')) { if (head) out.push(['ring: ' + head[0] + ' projects', items, head[1]]); head = [li.querySelector('span').innerText, v]; groups.push(v); items = []; } else items.push(v); });
  if (head) out.push(['ring: ' + head[0] + ' projects', items, head[1]]); out.push(['ring: groups', groups, 100]);
  [...document.querySelectorAll('.glance .gd-l')].forEach((u, i) => out.push([['People by function', 'People by domain'][i], [...u.querySelectorAll('.gd-v')].map((e) => n(e.innerText.split('·')[1])), 100]));
  out.push(['project ranking (with Small projects)', [...document.querySelectorAll('.plist .pr:not(.head):not(.tot) .ps b')].map((b) => n(b.innerText)), 100]);
  // accuracy: each share within one rounding unit (1, 0.1 or 0.01 point) of its exact value, hours ÷ total hours
  const tot = n(document.querySelector('.pr.psum.tot .ph2').innerText);
  [...document.querySelectorAll('.plist .pr:not(.head):not(.tot)')].forEach((pr) => { const txt = pr.querySelector('.ps b').innerText, sh = n(txt), d = (txt.split('.')[1] || '').replace('%', '').length, h = n(pr.querySelector('.ph2').innerText);
    out.push(['accuracy: ' + pr.querySelector('.pn b').innerText + ' share ' + txt + ' vs exact ' + (100 * h / tot).toFixed(2) + '%', [Math.abs(sh - 100 * h / tot) <= 10 ** -d + 0.051 ? 100 : 0], 100]); });
  document.querySelectorAll('#matrix tbody tr:not(.rgrp)').forEach((tr) => out.push(['grid row: ' + tr.querySelector('.pnm').childNodes[0].textContent.trim(), [...tr.querySelectorAll('td.cell')].map((td) => td.innerText.trim()).filter((t) => t !== '–').map(n), 100]));
  out.push(['grid Total row', [...document.querySelectorAll('#matrix tfoot tr:last-child td.n')].slice(1).map((td) => n(td.innerText)), 100]);
  out.push(['grid Delivery + Internal header', [...document.querySelectorAll('#matrix thead th.ghc span')].map((e) => n(e.innerText)), 100]);
  return out; })()`;
for (const p of PERIODS) {
  await ev(`(() => { const s = document.getElementById('period'); s.value = '${p}'; s.dispatchEvent(new Event('change')); })()`); await wait(900);
  for (const [set, values, want] of await ev(READ_PAGE)) check(`page ${p}`, set, values, want);
  for (const k of await ev(`[...document.querySelectorAll('[data-exp]')].map((b) => b.dataset.exp)`)) {
    await ev(`document.querySelector('[data-exp="${k}"]').click()`); await wait(60);
    const [name, people, fams] = await ev(`[document.querySelector('.pr.open .pn b').innerText, [...document.querySelectorAll('.pr.open .who2 li:not(.colh):not(.fh) .hp')].map((e) => parseFloat(e.innerText)), [...document.querySelectorAll('.pr.open .who2 li.fh span')].map((e) => parseFloat(e.innerText.split('·')[1]))]`);
    check(`page ${p}`, `${name}: its people`, people); check(`page ${p}`, `${name}: its function groups`, fams);
    await ev(`document.querySelector('[data-exp="${k}"]').click()`); await wait(40);
  }
}

// ---------- exports (Now) ----------
await ev(`(() => { const s = document.getElementById('period'); s.value = 'now'; s.dispatchEvent(new Event('change')); })()`); await wait(900);
await ev(`setTimeout(() => document.getElementById('xlsx').click(), 0)`); await wait(2500);
await ev(`setTimeout(() => document.getElementById('html').click(), 0)`); await wait(3500);
const files = (() => { try { return readdirSync(dl); } catch { return []; } })();
const html = files.find((f) => f.endsWith('.html')), xlsx = files.find((f) => f.endsWith('.xlsx'));
if (!html) results.push({ where: 'HTML export', set: 'file not downloaded', sum: NaN, want: 100 });
else {
  await send('Page.navigate', { url: 'file://' + join(dl, html) }); await wait(1500);
  const sets = await ev(`(() => { const n = (t) => parseFloat(String(t).replace(/[<,%]/g, '')), out = [];
    const tx = (e) => e.textContent.trim();   // textContent: the grid and the lists sit in closed sections
    out.push(['project ranking (with Small projects)', [...document.querySelectorAll('.xs summary.g5 > span:last-child, .xsum:not(.tot) > span:last-child')].map((e) => n(tx(e))), 100]);
    document.querySelectorAll('.xs details:not(.xgd)').forEach((d) => out.push([tx(d.querySelector('summary b')) + ': its people', [...d.querySelectorAll('.xl li:not(.xlh) > span:nth-child(5)')].map((e) => n(tx(e))), 100]));
    document.querySelectorAll('.xg tbody tr:not(.rgrp)').forEach((tr) => out.push(['grid row: ' + tr.querySelector('.xgn').childNodes[0].textContent.trim(), [...tr.querySelectorAll('td.cell')].map(tx).filter((t) => t !== '–').map(n), 100]));
    out.push(['grid Share of effort row', [...document.querySelectorAll('.xg tfoot tr:last-child td.n')].slice(1).map((td) => n(tx(td))), 100]);
    [...document.querySelectorAll('.glance .gd-l')].forEach((u, i) => out.push([['People by function', 'People by domain'][i], [...u.querySelectorAll('.gd-v')].map((e) => n(tx(e).split('·')[1])), 100]));
    return out; })()`);
  for (const [set, values, want] of sets) check('HTML export', set, values, want);
}
if (!xlsx) results.push({ where: 'Excel export', set: 'file not downloaded', sum: NaN, want: 100 });
else {
  const xml = (part) => execFileSync('unzip', ['-p', join(dl, xlsx), part], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const rowsOf = (sheet) => [...sheet.matchAll(/<row r="(\d+)"([^>]*)>(.*?)<\/row>/g)].map(([, r, attrs, body]) => {
    const cells = {}; for (const [, col, inner] of body.matchAll(/<c r="([A-Z]+)\d+"[^>]*?(?:\/>|>(.*?)<\/c>)/g)) { if (!inner) continue; const t = inner.match(/<t[^>]*>(.*?)<\/t>/), v = inner.match(/<v>(.*?)<\/v>/); cells[col] = t ? t[1] : v ? +v[1] : null; }
    return { r: +r, detail: /outlineLevel/.test(attrs), cells }; });
  const rep = rowsOf(xml('xl/worksheets/sheet1.xml')); let sec = null, proj = null; const sets = { groups: [], projects: [], functions: [], domains: [] }, people = {};
  for (const { detail, cells } of rep) {
    const a = cells.A;
    if (['At a glance', 'Project / person', 'Function / person', 'Domain area / person'].includes(a)) { sec = a; continue; }
    if (typeof a === 'string' && a.startsWith('Effort: ')) { sets.groups.push(cells.B * 100); continue; }
    if (sec === 'Project / person' && a && a !== 'Total') { if (detail) people[proj].push(cells.G * 100); else { proj = a; people[proj] = []; sets.projects.push(cells.G * 100); } }
    if (sec === 'Function / person' && a && !detail && typeof cells.G === 'number') sets.functions.push(cells.G * 100);
    if (sec === 'Domain area / person' && a && !detail && typeof cells.G === 'number') sets.domains.push(cells.G * 100);
  }
  check('Excel export', 'Delivery + Internal', sets.groups); check('Excel export', 'projects + Small projects', sets.projects);
  check('Excel export', 'People by function', sets.functions); check('Excel export', 'People by domain', sets.domains);
  for (const [p, v] of Object.entries(people)) if (p !== 'Small projects') check('Excel export', `${p}: its people`, v);
  const grid = rowsOf(xml('xl/worksheets/sheet2.xml'));
  for (const { r, cells } of grid) { if (r === 1 || !cells.A) continue; const cols = Object.keys(cells).sort((x, y) => x.length - y.length || x.localeCompare(y));
    check('Excel export', `grid row: ${cells.A}`, cols.slice(3, -1).map((c) => cells[c]).filter((v) => typeof v === 'number').map((v) => v * 100)); }
}
ws.close(); chrome.kill();

// ---------- report ----------
const status = (x) => (Number.isNaN(x.sum) ? 'FAIL' : Math.abs(x.sum - x.want) < 0.005 ? 'PASS' : Math.abs(x.sum - x.want) <= 0.1 + 1e-9 ? 'WARN' : 'FAIL');
const by = { PASS: 0, WARN: 0, FAIL: 0 }; results.forEach((x) => by[status(x)]++);
for (const x of results.filter((y) => status(y) !== 'PASS')) console.log(`${status(x)}  ${x.where} · ${x.set}: ${x.sum}% (should be ${x.want}%)`);
console.log(`\n${results.length} sets checked · ${by.PASS} exact · ${by.WARN} within 0.1 · ${by.FAIL} failed`);
process.exit(by.FAIL ? 1 : 0);
