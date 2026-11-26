// Team Time data model: the mim's snapshot (GET team-time/data), dates, periods and the sums every view is built from.
// All sums are in minutes, so rows and columns always add up exactly to their totals.

export type Snapshot = {
  v: 1;
  asOf: string;
  from: string;
  to: string;
  jiraBase: string;
  projects: string[]; // the team's projects: the Projects filter's default
  names?: Record<string, string>; // every project with worklogs: KEY -> name
  phases: string[];
  people: [string, 0 | 1][];
  sprints: [string, string, string, string][];
  issues: Record<string, [string, number, string]>;
  logs: [string, number, string, number, string][];
  // worklogs on tickets with these resolutions (Won't Do, Duplicate, ...) are left out by the sync (absent before it did)
  excluded?: { resolutions: string[]; worklogs: number; minutes: number };
  // absence logged on the leave tickets (vacation, sick days, statutory holidays): not work, not in logs
  leave?: [string, number, string, number][];
  // Team load: the team's worklogs in every project and Tempo's required minutes a day, the last 120 days
  load?: {
    from: string; to: string; req: [string, number, number][]; sched: number[];
    // ticket -> [summary, epic, Fix Versions, epic's release, is an epic]; versions: [name, start, release date, released]
    tickets?: Record<string, [string, string, string[], string, 0 | 1]>; versions?: [string, string, string, 0 | 1][]; overhead?: string[];
  };
};

export type Person = { i: number; name: string; former: boolean; color: string };
export type Log = { date: string; p: number; key: string; proj: string; min: number; desc: string; phase: number };
export type Data = { snap: Snapshot; people: Person[]; logs: Log[]; sprints: Sprint[] };
export type Sprint = { name: string; full: string; start: string; end: string; state: string };

// Same order as mim/src/phases.js
export const PHASES: { name: string; color: string; desc: string; source: string }[] = [
  { name: 'Requirements', color: 'var(--p1)', desc: 'Understanding and writing down what to build: product specs, user stories, documentation.', source: 'Jira component “Product & Documentation”' },
  { name: 'Design', color: 'var(--p2)', desc: 'Deciding how to build it: system design, UX/UI, prototypes and their validation.', source: 'Components “Design: …” · label UX-UI' },
  { name: 'Development', color: 'var(--p3)', desc: 'Building the software: backend, APIs, microservices, mobile and web apps, agents, data, infrastructure.', source: 'Engineering components (Backend, Frontend, Microservices, Agents, Data, DevOps, …)' },
  { name: 'Testing', color: 'var(--p4)', desc: 'Checking it works: test plans, test runs, quality assurance.', source: 'Component “Testing & Quality Assurance” · label Testing' },
  { name: 'Fixing defects', color: 'var(--p5)', desc: 'Correcting problems found after something was built.', source: 'Issue type Bug (when no component decides first)' },
  { name: 'Planning & process', color: 'var(--p6)', desc: 'Running the work: sprint planning, ceremonies, delivery coordination.', source: 'Component “Delivery & Agile Processes”' },
  { name: 'Unclassified', color: 'var(--p7)', desc: 'Time on tickets with no component, issue type or label that maps to a phase (nor on their parent). Adding a component in Jira moves it to the right phase.', source: 'Nothing in Jira says which phase' },
];
export const UNCL = 6;

// a worklog's project: its ticket key's prefix; "?" for a ticket Jira does not show
export const projOf = (key: string) => (key.startsWith('#') ? '?' : key.split('-')[0]);

// ---- projects: names, one colour each (the same on every chip, bar, chart and legend), the selection ----
const PCOL = ['#2f6fde', '#e0702a', '#1f9e8f', '#8a5cd6', '#c99a06', '#d4549a', '#2f8ab8', '#5c8a2e', '#a35c2e', '#5d6bc4'];
export type ProjectInfo = { key: string; name: string; color: string; minutes: number; recent: number; active: boolean; team: boolean };
// every project with worklogs, the team's first, then the most hours in the last 90 days, then the most hours ever
export function projectList(d: Data, today: string): ProjectInfo[] {
  const since = plusD(today, -89), all = new Map<string, number>(), recent = new Map<string, number>();
  d.logs.forEach((l) => { all.set(l.proj, (all.get(l.proj) || 0) + l.min); if (l.date >= since) recent.set(l.proj, (recent.get(l.proj) || 0) + l.min); });
  const team = d.snap.projects;
  const keys = [...all.keys()].sort((a, b) => (team.includes(a) ? team.indexOf(a) : 99) - (team.includes(b) ? team.indexOf(b) : 99)
    || (recent.get(b) || 0) - (recent.get(a) || 0) || (all.get(b) || 0) - (all.get(a) || 0) || a.localeCompare(b));
  return keys.map((k, i) => ({
    key: k, name: k === '?' ? 'Tickets not visible in Jira' : d.snap.names?.[k] || k, color: i < PCOL.length && k !== '?' ? PCOL[i] : '#8c97a8',
    minutes: all.get(k) || 0, recent: recent.get(k) || 0, active: (recent.get(k) || 0) > 0, team: team.includes(k),
  }));
}
// the projects selected: the State's list, or the team's projects when it has none
export const selectedProjects = (sel: string[] | null, d: Data) => new Set(sel || d.snap.projects);
// the data narrowed to the selected projects (Hours reads only these worklogs)
export const withProjects = (d: Data, sel: Set<string>): Data => ({ ...d, logs: d.logs.filter((l) => sel.has(l.proj)) });

const AVATARS = ['#3b6fd8', '#8a5cd6', '#1f9e8f', '#e08a1e', '#d1495b', '#5c8a2e', '#2f8ab8', '#b85c9e', '#7a6a2e', '#3f7d5c', '#a35c2e', '#5d6bc4'];

export function load(snap: Snapshot): Data {
  const people = snap.people.map(([name, active], i) => ({ i, name, former: !active, color: active ? AVATARS[i % AVATARS.length] : '#7d8590' }));
  const logs = snap.logs.map(([date, p, key, min, desc]) => ({ date, p, key, min, desc, proj: projOf(key), phase: (snap.issues[key] || ['', UNCL])[1] }));
  const sprints = snap.sprints.map(([full, start, end, state]) => ({ full, name: full.replace(/^[A-Z][A-Z0-9]*-\d{4}-/, ''), start, end, state }));
  return { snap, people, logs, sprints };
}

// ---- dates (ISO strings, UTC arithmetic) ----
export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DD = (s: string) => new Date(s + 'T00:00:00Z');
export const isoD = (d: Date) => d.toISOString().slice(0, 10);
export const plusD = (s: string, n: number) => isoD(new Date(DD(s).getTime() + n * 864e5));
export const dd = (s: string) => MON[+s.slice(5, 7) - 1] + ' ' + +s.slice(8, 10);
export const lbl = (a: string, b: string) => dd(a) + '–' + (a.slice(0, 7) === b.slice(0, 7) ? String(+b.slice(8, 10)) : dd(b));
export const monthEnd = (ym: string) => isoD(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)));
export const addMonths = (ym: string, n: number) => isoD(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1))).slice(0, 7);
export const wdays = (a: string, b: string) => {
  let n = 0;
  for (let d = DD(a); d <= DD(b); d = new Date(d.getTime() + 864e5)) if (d.getUTCDay() % 6) n++;
  return n;
};
export const isoWeek = (s: string) => {
  const t = DD(s);
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  return Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7);
};
export const mondayOf = (s: string) => plusD(s, -((DD(s).getUTCDay() + 6) % 7));
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ---- formatting ----
// minutes -> "12h 30m"
export const fmt = (m: number) => {
  const r = Math.round(m), hh = Math.floor(r / 60), mm = r % 60;
  return (hh ? hh.toLocaleString('en-US') + 'h' : '') + (mm ? (hh ? ' ' : '') + mm + 'm' : hh ? '' : '0h');
};
export const pct = (part: number, whole: number) => Math.round((100 * part) / (whole || 1));
export const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0]).join('').toUpperCase();

// ---- periods ----
export type Range = { p: string; a: string; b: string };
export type Gran = 'sprint' | 'week' | 'month';
export type Period = { name: string; a: string; b: string; ca: string; cb: string; days: number; sub: string; clipped: boolean };

export const closedSprints = (d: Data, today: string) => d.sprints.filter((s) => s.end < today);
export const currentSprint = (d: Data, today: string) => d.sprints.find((s) => s.start <= today && today <= s.end) || d.sprints.find((s) => s.start > today);

export function presets(d: Data, today: string): { value: string; label: string; a: string; b: string }[] {
  const ym = today.slice(0, 7), out: { value: string; label: string; a: string; b: string }[] = [];
  const mm = (k: number) => addMonths(ym, -k) + '-01';
  out.push({ value: 'thismonth', label: `This month (${lbl(ym + '-01', today)})`, a: ym + '-01', b: today });
  out.push({ value: 'months', label: `Last 3 months (${MON[+mm(2).slice(5, 7) - 1]}–${MON[+ym.slice(5, 7) - 1]})`, a: mm(2), b: today });
  out.push({ value: 'months6', label: `Last 6 months (${MON[+mm(5).slice(5, 7) - 1]}–${MON[+ym.slice(5, 7) - 1]})`, a: mm(5), b: today });
  out.push({ value: 'months12', label: `Last 12 months (${MON[+mm(11).slice(5, 7) - 1]} ${mm(11).slice(0, 4)}–${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)})`, a: mm(11), b: today });
  const cur = currentSprint(d, today), closed = closedSprints(d, today);
  if (cur) out.push({ value: 'cur', label: `Current sprint (${cur.name} · ${lbl(cur.start, cur.end)})`, a: cur.start, b: cur.end });
  [3, 6].forEach((n) => {
    const s = closed.slice(-n);
    if (s.length) out.push({ value: 'last' + n, label: `Last ${n} sprints (${lbl(s[0].start, s[s.length - 1].end)})`, a: s[0].start, b: s[s.length - 1].end });
  });
  return out;
}

// Each sprint owns the days from its start to the day before the next sprint starts, so weekends and the gaps between
// sprints still land in a column and the columns add up to the period's total. Titles show Jira's own dates.
function pool(d: Data, g: Gran, a: string, b: string) {
  if (g === 'sprint') {
    return d.sprints.map((s, k) => ({ name: s.name, a: s.start, b: k + 1 < d.sprints.length ? plusD(d.sprints[k + 1].start, -1) : s.end, sub: lbl(s.start, s.end) }));
  }
  const out: { name: string; a: string; b: string; sub: string }[] = [];
  if (g === 'week') {
    for (let m = mondayOf(a); m <= b; m = plusD(m, 7)) out.push({ name: 'W' + isoWeek(m), a: m, b: plusD(m, 6), sub: lbl(m, plusD(m, 6)) });
  } else {
    for (let ym = a.slice(0, 7); ym <= b.slice(0, 7); ym = addMonths(ym, 1)) out.push({ name: MON[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4), a: ym + '-01', b: monthEnd(ym), sub: '' });
  }
  return out;
}

// periods of one kind that overlap [a, b], clipped to it
export function periodsIn(d: Data, g: Gran, a: string, b: string): Period[] {
  return pool(d, g, a, b).filter((x) => x.a <= b && x.b >= a).map((x) => {
    const ca = x.a < a ? a : x.a, cb = x.b > b ? b : x.b, days = wdays(ca, cb);
    return { name: x.name, a: x.a, b: x.b, ca, cb, days, clipped: ca !== x.a || cb !== x.b, sub: g === 'month' ? days + ' working days' : x.sub };
  });
}

export const autoGran = (rg: Range): Gran =>
  rg.p === 'cur' || rg.p === 'last3' || rg.p === 'last6' ? 'sprint'
    : rg.p === 'thismonth' || rg.p === 'month' ? 'week'
      : /^months/.test(rg.p) ? 'month'
        : (DD(rg.b).getTime() - DD(rg.a).getTime()) / 864e5 > 62 ? 'month' : 'week';

export const logsIn = (logs: Log[], a: string, b: string) => logs.filter((l) => l.date >= a && l.date <= b);

// ---- one rule for every view, so their totals agree to the minute ----
// The previous period: the same number of days just before the period (up to today).
export function prevRange(rg: Range, today: string) {
  const b0 = rg.b > today ? today : rg.b;
  const len = Math.round((DD(b0).getTime() - DD(rg.a).getTime()) / 864e5) + 1;
  return { a: plusD(rg.a, -len), b: plusD(rg.a, -1) };
}
// Who counts: the people selected (null = everyone). Former members count when they logged time in the window.
export const inScope = (p: Person, minutes: number, sel: string[] | null) => (!sel || sel.includes(p.name)) && (!p.former || minutes > 0);

// minutes per person in [a, b]
export function minutesByPerson(logs: Log[], a: string, b: string) {
  const out = new Map<number, number>();
  logsIn(logs, a, b).forEach((l) => out.set(l.p, (out.get(l.p) || 0) + l.min));
  return out;
}

// ---- forecast (Hours, optional): the next 3 ISO weeks from the last 8 full weeks ----
export function forecastWeeks(today: string) {
  const mon = mondayOf(today);
  return {
    next: [1, 2, 3].map((k) => ({ a: plusD(mon, 7 * k), b: plusD(mon, 7 * k + 6), w: isoWeek(plusD(mon, 7 * k)) })),
    hist: [8, 7, 6, 5, 4, 3, 2, 1].map((k) => ({ a: plusD(mon, -7 * k), b: plusD(mon, -7 * k + 6) })),
  };
}
const quantile = (v: number[], p: number) => {
  const x = v.slice().sort((a, b) => a - b), i = (x.length - 1) * p, lo = Math.floor(i);
  return x.length ? x[lo] + (x[Math.ceil(i)] - x[lo]) * (i - lo) : 0;
};
// weekly minutes -> likely hours a week: the middle 60% of the weeks (20th to 80th percentile) and the median
export const forecastRange = (weekly: number[]) => ({
  lo: Math.round(quantile(weekly, 0.2) / 60), mid: Math.round(quantile(weekly, 0.5) / 60), hi: Math.round(quantile(weekly, 0.8) / 60),
});

// ---- Team load: each person's hours in every project against the hours Tempo requires of them ----
// Ported from the Zoara executive report (shared/metrics.js loadModel and loadCategoryFn), in minutes. Load = logged ÷
// required over the period: over capacity above OVER %, full from FULL %, few hours below NONE %, under in between.
// Required: the person's Tempo schedule (working days, holidays); with no schedule, 8 h a weekday. A former member with
// no hours is left out. Where the hours went: r the release's tickets (Fix Version), n not in a release yet (no Fix
// Version, in the release through its epic), h overhead epics, z other work of the project (these four: the team's first
// project, when it is selected), p the other selected projects, x projects not selected.
export const LOAD = { over: 105, full: 90, none: 25, weeks: 2, perDay: 480 };
export type LoadCls = 'over' | 'full' | 'under' | 'none';
export type Cat = 'r' | 'n' | 'h' | 'z' | 'p' | 'x';
export const CATS: [Cat, string, string][] = [['r', 'This release', '#4b7bf0'], ['n', 'Not in a release yet', '#bb8b0b'], ['h', 'Overhead', '#ec6e21'], ['z', 'Other work', '#23a393'], ['p', 'Other selected projects', '#d4549a'], ['x', 'Projects not selected', '#8b6cf0']];
export type Split = Record<Cat, number>;
export type LoadWeek = { a: string; b: string; required: number; logged: number; pct: number; cls: LoadCls; whole: boolean };
export type LoadRow = {
  p: Person; required: number; logged: number; pct: number; cls: LoadCls; split: Split; projects: Record<string, number>;
  weeks: LoadWeek[]; recent: LoadWeek[]; remind: boolean; away: boolean; weekend: number; schedule: boolean; leave: number;
};
export type LoadEntry = { date: string; p: number; key: string; proj: string; min: number; summary: string; c: Cat };
export type Release = { name: string; start: string; date: string; released: boolean };
export const loadCls = (v: number): LoadCls => (v < LOAD.none / 100 ? 'none' : v > LOAD.over / 100 ? 'over' : v >= LOAD.full / 100 ? 'full' : 'under');
const zero = (): Split => ({ r: 0, n: 0, h: 0, z: 0, p: 0, x: 0 });

export const releases = (d: Data): Release[] => (d.snap.load?.versions || []).map(([name, start, date, released]) => ({ name, start, date, released: !!released }))
  .sort((a, b) => (a.date || '9999') < (b.date || '9999') ? -1 : (a.date || '9999') > (b.date || '9999') ? 1 : a.name.localeCompare(b.name));
// the release in progress: the unreleased one that started most recently, else the next unreleased one, else the last
export function currentRelease(d: Data, today: string) {
  const rs = releases(d), open = rs.filter((r) => !r.released);
  return open.filter((r) => r.start && r.start <= today).sort((a, b) => (a.start < b.start ? 1 : -1))[0] || open[0] || rs[rs.length - 1] || null;
}

// where one worklog's hours went
export function categoryOf(d: Data, release: string, sel: Set<string>) {
  const main = d.snap.projects[0], T = d.snap.load?.tickets || {}, ovh = new Set(d.snap.load?.overhead || []);
  return (key: string, proj: string): Cat => {
    if (!sel.has(proj)) return 'x';
    if (proj !== main) return 'p';
    const t = T[key];
    if (!t || t[4]) return ovh.has(key) ? 'h' : 'z'; // logged on the epic itself
    if (ovh.has(t[1])) return 'h';
    if (t[2].includes(release)) return 'r';
    if (!t[2].length && t[3] === release) return 'n';
    return 'z';
  };
}

// every worklog Team load reads (the last 120 days, every project)
export function loadEntries(d: Data, release: string, sel: Set<string>): LoadEntry[] {
  const cat = categoryOf(d, release, sel), from = d.snap.load?.from || '9999';
  return d.logs.filter((l) => l.date >= from).map((l) => ({ date: l.date, p: l.p, key: l.key, min: l.min, proj: l.proj, summary: d.snap.issues[l.key]?.[0] || '', c: cat(l.key, l.proj) }));
}

// The team: everyone who logged time on a selected project in the last 120 days. Their load counts every project.
export function loadModel(d: Data, a: string, b: string, release: string, sel: Set<string>) {
  const L = d.snap.load!, sched = new Set(L.sched), all = loadEntries(d, release, sel);
  const team = new Set(all.filter((e) => sel.has(e.proj)).map((e) => e.p));
  const days: string[] = [];
  for (let x = a; x <= b; x = plusD(x, 1)) days.push(x);
  const req = new Map<string, number>(), log = new Map<string, number>(), who = new Set<number>(), off = new Map<string, number>();
  const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) || 0) + v);
  L.req.forEach(([date, p, min]) => { if (date >= a && date <= b && team.has(p)) { add(req, p + '|' + date, min); who.add(p); } });
  const entries = all.filter((e) => e.date >= a && e.date <= b && team.has(e.p));
  // leave: the sync already took it off Tempo's required hours; a person with no schedule gets it off their 8 h here
  (d.snap.leave || []).forEach(([date, p, , min]) => { if (date >= a && date <= b && team.has(p)) add(off, p + '|' + date, min); });
  entries.forEach((e) => { add(log, e.p + '|' + e.date, e.min); who.add(e.p); });
  const weekday = (x: string) => DD(x).getUTCDay() % 6 !== 0;
  const weeks: { a: string; b: string; days: string[] }[] = [];
  days.forEach((x) => { if (!weeks.length || DD(x).getUTCDay() === 1) weeks.push({ a: x, b: x, days: [] }); const w = weeks[weeks.length - 1]; w.b = x; w.days.push(x); });
  const rows: LoadRow[] = [...who].map((pi) => d.people[pi]).filter((p) => p && !(p.former && !days.some((x) => log.get(p.i + '|' + x)))).map((p) => {
    const reqOf = (x: string) => (sched.has(p.i) ? req.get(p.i + '|' + x) || 0 : weekday(x) ? Math.max(0, LOAD.perDay - (off.get(p.i + '|' + x) || 0)) : 0), logOf = (x: string) => log.get(p.i + '|' + x) || 0;
    const leave = days.reduce((t, x) => t + (off.get(p.i + '|' + x) || 0), 0);
    const required = days.reduce((t, x) => t + reqOf(x), 0), logged = days.reduce((t, x) => t + logOf(x), 0);
    const weekend = days.reduce((t, x) => t + (reqOf(x) ? 0 : logOf(x)), 0);
    const projects: Record<string, number> = {}, split = zero();
    entries.filter((e) => e.p === p.i).forEach((e) => { projects[e.proj] = (projects[e.proj] || 0) + e.min; split[e.c] += e.min; });
    const wk = weeks.map((w) => {
      const rq = w.days.reduce((t, x) => t + reqOf(x), 0), lg = w.days.reduce((t, x) => t + logOf(x), 0), v = rq ? lg / rq : lg ? 2 : 0;
      return { a: w.a, b: w.b, required: rq, logged: lg, pct: v, cls: loadCls(v), whole: w.days.length === 7 };
    });
    // now: the last whole weeks with hours required (an open week would read as free time; a week with none is leave)
    const recent = wk.filter((w) => w.whole && w.required > 0).slice(-LOAD.weeks);
    const pct = required ? logged / required : 0;
    return {
      p, required, logged, pct, cls: loadCls(pct), split, projects, weeks: wk, recent, weekend, schedule: sched.has(p.i), leave,
      remind: recent.length > 0 && recent.every((w) => w.cls === 'none'), away: logged > 0 && split.x / logged > 0.5,
    };
  });
  const act = rows.filter((r) => r.required > 0), count = (c: LoadCls) => act.filter((r) => r.cls === c).length;
  const required = act.reduce((t, r) => t + r.required, 0), logged = rows.reduce((t, r) => t + r.logged, 0), split = zero();
  rows.forEach((r) => (Object.keys(split) as Cat[]).forEach((k) => { split[k] += r.split[k]; }));
  const pj = new Map<string, { project: string; minutes: number; people: number; own: boolean }>();
  rows.forEach((r) => Object.keys(r.projects).forEach((k) => {
    const e = pj.get(k) || { project: k, minutes: 0, people: 0, own: sel.has(k) };
    e.minutes += r.projects[k]; e.people += 1; pj.set(k, e);
  }));
  const projects = [...pj.values()].sort((x, y) => y.minutes - x.minutes || x.project.localeCompare(y.project));
  return {
    rows, entries, days, req: (pi: number, x: string) => (sched.has(pi) ? req.get(pi + '|' + x) || 0 : weekday(x) ? LOAD.perDay : 0),
    team: { people: act.length, required, logged, pct: required ? logged / required : 0, split, over: count('over'), full: count('full'), under: count('under'), none: count('none'), projects },
  };
}
