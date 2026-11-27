// Team Time report data: Tempo worklogs + Jira ticket details, synced into the mim's storage and served to the page.
//   sync()   reads Tempo and Jira and stores one compact snapshot
//   raw()    the stored snapshot as a JSON string (GET /team-time/data), or null before the first sync
//   tools    getTeamTime: totals by phase and person for a date range, for the chat agent
//
// Every project: the sync reads every worklog in Tempo (all projects), so the page can show one project, several or
// all of them (its Projects filter). The team's own projects are the filter's default.
//
// Env: TEAM_PROJECTS (Jira project keys, default ZR: the Projects filter's default; the first one's board gives the
//      sprints and its releases Team load's categories),
//      TEAM_HISTORY_MONTHS (default 24, so a 12-month period still has a previous period to compare with),
//      TEAM_EXCLUDE_RESOLUTION (resolutions whose tickets' worklogs are left out, separated by commas; unset: Won't Do,
//      Duplicate, Declined, Cannot Reproduce, Known Error, Hardware failure, Software failure; "none": none left out),
//      TEAM_OVERHEAD_EPICS (the first project's epics whose hours are overhead, in Team load),
//      TEAM_LEAVE_TICKETS (tickets where people log absence: vacation, sick days, statutory holidays; default GOP-65,
//      GOP-66, GOP-67): their worklogs are not work. They leave logs for leave, and lower the hours Tempo requires that day),
//      TEAM_HOLIDAY_MOVES ("2026-11-11:2026-11-13;…": a holiday the company moved to another day; each pair swaps the
//      hours Tempo requires on the two days, for everyone, until Tempo's holiday scheme has the change).
//
// Snapshot (v1): { v, asOf, from, to, jiraBase, projects, names: { KEY: project name }, phases,
//   people: [[name, active]], sprints: [[name, start, end, state]], issues: { KEY: [summary, phase, how] },
//   logs: [[date, person, KEY, minutes, description]], excluded: { resolutions, worklogs, minutes },
//   leave: [[date, person, KEY, minutes]] (absence logged on TEAM_LEAVE_TICKETS; not in logs),
//   domainGuess: { person: [[domain, minutes], …] } (one or two areas each person worked in, the last 6 months),
//   cats: { KEY: Jira project category ('' when none) },
//   load: { from, to, req: [[date, person, minutes]], sched: [person],
//           tickets: { KEY: [summary, epic, fixVersions, epicRelease, isEpic] }, versions: [[name, start, date, released]],
//           overhead: [epic KEY] } }
// load (Team load): the hours Tempo requires of each person per day over the last LOAD_DAYS days (their schedule), for
// everyone who logged time in those days; sched lists the people Tempo has a schedule for. Their worklogs are in logs.
// For the first project's tickets, tickets gives what Team load sorts the hours by (the Zoara executive report's rule):
// the ticket's Fix Versions, its epic (its parent when that is an epic; for a sub-task, its parent's), and the epic's
// release (the epic's own Fix Version, else the newest release among its tickets' Fix Versions).
const atlassian = require('./atlassian');
const phases = require('./phases');

const TAG = 'teamtime';
const KEY = 'teamtime:snapshot';
const PART = 256 * 1024;
const LOAD_DAYS = 120;
const EXCLUDED = ["Won't Do", 'Duplicate', 'Declined', 'Cannot Reproduce', 'Known Error', 'Hardware failure', 'Software failure'];
const excludedOf = (v) => (!String(v || '').trim() ? EXCLUDED : /^none$/i.test(String(v).trim()) ? [] : String(v).split(',').map((x) => x.trim()).filter(Boolean));
const isExcluded = (list, x) => !!(x && x.fields && x.fields.resolution && list.indexOf(x.fields.resolution.name) >= 0);

const uniq = (list) => [...new Set(list)];
// the first n characters, never half of an emoji (a cut surrogate pair would make the stored JSON invalid UTF-8)
const cut = (t, n) => { const x = t.slice(0, n), c = x.charCodeAt(x.length - 1); return c >= 0xd800 && c <= 0xdbff ? x.slice(0, -1) : x; };
const iso = (d) => d.toISOString().slice(0, 10);

// Large values are kept in 256 KB items: KEY:0, KEY:1, ... and KEY:n with the count.
function putBig(key, str) {
  const store = global.context.storage;
  const n = Math.ceil(str.length / PART) || 1;
  const old = Number(store.getItem(`${key}:n`) || 0);
  for (let i = 0; i < n; i++) store.setItemWithTag(`${key}:${i}`, str.slice(i * PART, (i + 1) * PART), TAG);
  for (let i = n; i < old; i++) store.removeItem(`${key}:${i}`);
  store.setItemWithTag(`${key}:n`, String(n), TAG);
}

function getBig(key) {
  const store = global.context.storage;
  const n = Number(store.getItem(`${key}:n`) || 0);
  if (!n) return null;
  let s = '';
  for (let i = 0; i < n; i++) {
    const p = store.getItem(`${key}:${i}`);
    if (p === null || p === undefined) return null;
    s += p;
  }
  return s;
}

async function sync() {
  const t0 = Date.now();
  const s = atlassian.settings();
  const env = global.context.env;
  const projects = String(env.TEAM_PROJECTS || 'ZR').split(',').map((x) => x.trim()).filter(Boolean);
  const months = Number(env.TEAM_HISTORY_MONTHS) || 24;
  const exclude = excludedOf(env.TEAM_EXCLUDE_RESOLUTION);
  const now = new Date();
  const to = iso(now);
  const from = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1)));
  const loadFrom = iso(new Date(now.getTime() - (LOAD_DAYS - 1) * 864e5));
  const time = {};
  const lap = (k) => { time[k] = Math.round((Date.now() - t0) / 1000); };

  // 1. every worklog in Tempo, every project, and who logged them (former members are inactive Jira users)
  let logs = await atlassian.allWorklogs(s, from, to);
  lap('tempo');
  const who = await atlassian.users(s, uniq(logs.map((w) => w.author && w.author.accountId).filter(Boolean)));
  lap('users');

  // 2. the tickets and their phase; a ticket with no rule of its own takes its parent's
  const fields = ['summary', 'components', 'issuetype', 'labels', 'parent', 'resolution', 'fixVersions'];
  const issues = await atlassian.issuesById(s, uniq(logs.map((w) => String(w.issue && w.issue.id)).filter(Boolean)), fields);
  const byKey = {};
  const byId = {};
  issues.forEach((x) => { byKey[x.key] = x; byId[String(x.id)] = x; });
  const missingParents = uniq(issues.map((x) => x.fields.parent && x.fields.parent.key).filter((k) => k && !byKey[k]));
  const groups = [];
  for (let i = 0; i < missingParents.length; i += 100) groups.push(missingParents.slice(i, i + 100));
  (await atlassian.pool(groups, 4, (g) => atlassian.searchAll(s, `key in (${g.join(',')})`, fields))).forEach((b) => b.forEach((x) => { byKey[x.key] = x; }));
  lap('jira');
  const phaseOf = (x) => {
    const own = phases.ownRule(x.fields);
    if (own) return own;
    const parent = x.fields.parent && byKey[x.fields.parent.key];
    const up = parent && phases.ownRule(parent.fields);
    return up ? [up[0], `Parent ${parent.key}: ${up[1]}`] : [phases.UNCLASSIFIED, ''];
  };
  // worklogs on tickets with an excluded resolution (Won't Do, Duplicate, ...) are not real work: left out of everything
  const excluded = { resolutions: exclude, worklogs: 0, minutes: 0 };
  logs = logs.filter((w) => {
    if (!isExcluded(exclude, byId[String(w.issue && w.issue.id)])) return true;
    excluded.worklogs += 1;
    excluded.minutes += Math.round((w.timeSpentSeconds || 0) / 60);
    return false;
  });
  const out = {};
  issues.forEach((x) => {
    if (isExcluded(exclude, x)) return;
    const ph = phaseOf(x);
    out[x.key] = [x.fields.summary || '', ph[0], ph[1]];
  });

  // 3. compact rows
  const people = [];
  const personIx = {};
  const allRows = logs.map((w) => {
    const id = w.author && w.author.accountId;
    if (personIx[id] === undefined) {
      personIx[id] = people.length;
      people.push([who[id] ? who[id].name : `Unknown user ${String(id).slice(-6)}`, who[id] && !who[id].active ? 0 : 1]);
    }
    const it = byId[String(w.issue && w.issue.id)];
    const key = it ? it.key : `#${w.issue && w.issue.id}`;
    if (!it) out[key] = ['(ticket not visible in Jira)', phases.UNCLASSIFIED, ''];
    return [w.startDate, personIx[id], key, Math.round((w.timeSpentSeconds || 0) / 60), cut(String(w.description || ''), 160)];
  }).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
  // absence (vacation, sick days, statutory holidays) is not work: kept apart, and taken off the hours required that day
  const leaveKeys = String(env.TEAM_LEAVE_TICKETS || 'GOP-65,GOP-66,GOP-67').split(',').map((x) => x.trim()).filter(Boolean);
  const rows = allRows.filter((r) => leaveKeys.indexOf(r[2]) < 0);
  const leave = allRows.filter((r) => leaveKeys.indexOf(r[2]) >= 0).map((r) => [r[0], r[1], r[2], r[3]]);

  // 4. project names, sprints, and Team load: schedules, releases
  const allNames = await atlassian.projectNames(s).catch(() => ({}));
  const names = {};
  const cats = {};
  uniq(allRows.map((r) => r[2].split('-')[0]).filter((k) => k[0] !== '#')).forEach((k) => { names[k] = allNames[k] ? allNames[k][0] : k; cats[k] = allNames[k] ? allNames[k][1] : ''; });
  const sprints = (await atlassian.sprints(s, projects[0])).map((x) => [x.name, x.start, x.end, x.state]);
  const overhead = String(env.TEAM_OVERHEAD_EPICS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const loggers = uniq(logs.filter((w) => w.startDate >= loadFrom && w.author && w.author.accountId).map((w) => w.author.accountId));
  const load = await teamLoad(s, loggers, personIx, loadFrom, to);
  moveHolidays(load.req, env.TEAM_HOLIDAY_MOVES);
  lessLeave(load.req, leave);
  lap('schedules');
  const rel = await releaseInfo(s, issues.filter((x) => !isExcluded(exclude, x)), projects[0], exclude);
  Object.assign(load, rel, { overhead });
  lap('releases');
  const snapshot = {
    v: 1, asOf: new Date().toISOString(), from, to, jiraBase: s.jiraBase, projects, names, cats,
    phases: phases.PHASES, people, sprints, issues: out, logs: rows, excluded, leave, load,
    domainGuess: guessDomains(rows, byKey, iso(new Date(now.getTime() - 183 * 864e5))),
  };
  const text = JSON.stringify(snapshot);
  putBig(KEY, text);
  lap('stored');

  const total = rows.reduce((a, r) => a + r[3], 0);
  const byProject = {};
  rows.forEach((r) => { const k = r[2].split('-')[0]; byProject[k] = (byProject[k] || 0) + r[3]; });
  return {
    asOf: snapshot.asOf, from, to, worklogs: rows.length, tickets: Object.keys(out).length, people: people.length,
    projects: Object.keys(byProject).length, sprints: sprints.length, bytes: text.length, hours: Math.round(total / 6) / 10,
    hoursByProject: Object.keys(byProject).sort((a, b) => byProject[b] - byProject[a]).map((k) => ({ project: k, hours: Math.round(byProject[k] / 6) / 10 })),
    excludedWorklogs: excluded.worklogs, excludedHours: Math.round(excluded.minutes / 6) / 10,
    leaveWorklogs: leave.length, leaveHours: Math.round(leave.reduce((t, r) => t + r[3], 0) / 6) / 10, leaveTickets: leaveKeys,
    loadPeople: loggers.length, loadNoSchedule: loggers.length - load.sched.length, seconds: time,
  };
}

// A moved holiday: for each "a:b", every person's required minutes on day a and day b are swapped (Tempo still has the
// holiday on a, the company took it on b).
function moveHolidays(req, spec) {
  String(spec || '').split(';').map((x) => x.trim().split(':')).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x[0]) && /^\d{4}-\d{2}-\d{2}$/.test(x[1] || ''))
    .forEach(([a, b]) => {
      const at = {};
      req.forEach((r) => { if (r[0] === a || r[0] === b) at[`${r[1]}|${r[0]}`] = r[2]; });
      req.forEach((r) => {
        if (r[0] === a && at[`${r[1]}|${b}`] !== undefined) r[2] = at[`${r[1]}|${b}`];
        else if (r[0] === b && at[`${r[1]}|${a}`] !== undefined) r[2] = at[`${r[1]}|${a}`];
      });
    });
}

// ---- A person's domains, inferred from the tickets they logged on (the last 6 months, weighted by hours). A ticket says
// its domain by its Jira components (its own, else its parent's), else by words in its summary (and its parent's),
// else by its project. A ticket naming several domains splits its hours. Kept: the domain with most hours (8 h or more),
// and a second one when it has at least 35% of the first one's hours; Delivery & PMO counts only when the other domains
// have under 8 h or under 30% of the person's hours. Operations (GOP) say nothing about a domain.
const BY_COMPONENT = [[/ios/i, 'iOS'], [/android/i, 'Android'], [/web/i, 'Web'], [/microservice|backend|edge/i, 'Backend & Edge'],
  [/data|analytic/i, 'Data & AI'], [/agent|ui mims/i, 'Agents & UI Mims'], [/devops|ci\/cd/i, 'DevOps & Infra'], [/test|quality/i, 'Testing & QA'],
  [/design/i, 'Design'], [/product|documentation/i, 'Product & Docs'], [/delivery|agile/i, 'Delivery & PMO'], [/sdk|platform/i, 'Platform & SDK']];
const BY_WORD = [[/\b(ios|swift|iphone|ipad|xcode)\b/i, 'iOS'], [/\b(android|kotlin)\b/i, 'Android'], [/\b(web ?app|frontend|front-end|react|portal|dashboard|browser)\b/i, 'Web'],
  [/\b(api|backend|back-end|microservices?|endpoint|server|database|swagger)\b/i, 'Backend & Edge'], [/\b(data|analytics|etl|llm|model|baseline|ehr|ingestion|onnx)\b/i, 'Data & AI'],
  [/\b(agents?|concierge|specialist)\b/i, 'Agents & UI Mims'], [/\b(devops|ci\/cd|deploy|deployment|pipeline|eks|k8s|kubernetes|aws|gcp|infra|infrastructure|vault|cluster|ingress|monitoring)\b/i, 'DevOps & Infra'],
  [/\b(test|tests|testing|qa|regression|fat|uat|bug ?bash)\b/i, 'Testing & QA'], [/\b(design|ux|figma|prototype|mock-?ups?|wireframes?)\b/i, 'Design'],
  [/\b(spec|specs|user stor(y|ies)|documentation|docs|prd|requirements|roadmap)\b/i, 'Product & Docs'], [/\b(sprint|planning|scrum|ceremon(y|ies)|retro|stand-?up|pmo)\b/i, 'Delivery & PMO'],
  [/\b(marketing|website|seo|social|campaign|brand|content|newsletter)\b/i, 'Marketing'], [/\b(sdk|platform|mimoe)\b/i, 'Platform & SDK']];
const BY_PROJECT = { ITT: 'DevOps & Infra', MW2: 'Marketing', PMOF: 'Delivery & PMO', MIMOE: 'Platform & SDK', BES: 'Backend & Edge', DEVPRT: 'Platform & SDK', FT: 'Testing & QA' };
function guessDomains(rows, byKey, since) {
  const memo = {};
  const ofTicket = (key) => {
    if (memo[key]) return memo[key];
    const x = byKey[key], f = (x && x.fields) || {}, parent = f.parent && byKey[f.parent.key];
    const comps = ((f.components || []).length ? f.components : ((parent && parent.fields.components) || [])).map((c) => c.name);
    let ds = uniq(comps.map((c) => (BY_COMPONENT.find(([re]) => re.test(c)) || [])[1]).filter(Boolean));
    if (!ds.length) { const text = `${f.summary || ''} ${(parent && parent.fields.summary) || ''}`; ds = uniq(BY_WORD.filter(([re]) => re.test(text)).map(([, d]) => d)); }
    if (!ds.length && BY_PROJECT[key.split('-')[0]]) ds = [BY_PROJECT[key.split('-')[0]]];
    memo[key] = ds;
    return ds;
  };
  const per = {};
  rows.forEach((r) => {
    if (r[0] < since || r[2].indexOf('GOP-') === 0) return;
    const ds = ofTicket(r[2]);
    ds.forEach((d) => { per[r[1]] = per[r[1]] || {}; per[r[1]][d] = (per[r[1]][d] || 0) + r[3] / ds.length; });
  });
  const out = {};
  Object.keys(per).forEach((p) => {
    // ceremonies and planning (Delivery & PMO) are everyone's: they name a person's domain only when nothing else does
    const all = Object.keys(per[p]).map((d) => [d, Math.round(per[p][d])]).sort((a, b) => b[1] - a[1]);
    const strong = all.filter(([d]) => d !== 'Delivery & PMO');
    const sum = (l) => l.reduce((t, x) => t + x[1], 0);
    const top = strong.length && strong[0][1] >= 480 && sum(strong) >= 0.3 * sum(all) ? strong : all;
    if (!top.length || top[0][1] < 480) return;
    out[p] = top[1] && top[1][1] >= 0.35 * top[0][1] ? top.slice(0, 2) : top.slice(0, 1);
  });
  return out;
}

// Leave lowers the hours required that day: a day of vacation logged as 8 h requires 8 h less (never below 0).
function lessLeave(req, leave) {
  const off = {};
  leave.forEach((r) => { off[`${r[1]}|${r[0]}`] = (off[`${r[1]}|${r[0]}`] || 0) + r[3]; });
  req.forEach((r) => { const k = `${r[1]}|${r[0]}`; if (off[k]) r[2] = Math.max(0, r[2] - off[k]); });
}

// Team load: the hours Tempo requires of each person who logged time over [from, to] (4 schedules read at a time).
async function teamLoad(s, accounts, personIx, from, to) {
  const req = [];
  const sched = [];
  // a person with no schedule in Tempo gets 8 h a weekday on the page; a refused read counts as no schedule
  const days = await atlassian.pool(accounts, 4, (id) => atlassian.schedule(s, id, from, to).catch(() => null));
  accounts.forEach((id, i) => {
    if (!days[i] || !days[i].length) return;
    sched.push(personIx[id]);
    days[i].forEach((d) => req.push([d.date, personIx[id], Math.round((d.requiredSeconds || 0) / 60)]));
  });
  return { from, to, req, sched };
}

const isEpic = (t) => !!t && (t.hierarchyLevel === 1 || t.name === 'Epic');

// For Team load's categories: the main project's tickets: their epic, Fix Versions and the epic's
// release. Versions: the main project's, not archived. (Ported from the Zoara executive report, shared/sources.js epicsFor.)
async function releaseInfo(s, issues, main, exclude) {
  const vs = await atlassian.jira(s, 'Jira versions', `/rest/api/3/project/${encodeURIComponent(main)}/versions`);
  const versions = (vs || []).filter((v) => !v.archived).map((v) => [v.name, v.startDate || '', v.releaseDate || '', v.released ? 1 : 0]);
  const order = {};
  versions.filter((v) => v[2]).sort((a, b) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0)).forEach((v, i) => { order[v[0]] = i; });
  const own = issues.filter((x) => x.key.split('-')[0] === main);
  const epicOf = {};
  const up = [];
  own.forEach((x) => {
    const f = x.fields, p = f.parent;
    if (isEpic(f.issuetype)) epicOf[x.key] = x.key;
    else if (!p) epicOf[x.key] = '';
    else if (isEpic(p.fields && p.fields.issuetype)) epicOf[x.key] = p.key;
    else up.push(p.key);
  });
  const via = {};
  const ups = uniq(up);
  for (let i = 0; i < ups.length; i += 100) {
    (await atlassian.searchAll(s, `key in (${ups.slice(i, i + 100).join(',')})`, ['parent'])).forEach((x) => {
      const p = x.fields && x.fields.parent;
      via[x.key] = p && isEpic(p.fields && p.fields.issuetype) ? p.key : '';
    });
  }
  own.forEach((x) => { if (epicOf[x.key] === undefined) epicOf[x.key] = via[x.fields.parent.key] || ''; });
  // the epic's release: its own Fix Version (one with a date), else the newest among its tickets' (excluded resolutions out)
  const epics = uniq(Object.keys(epicOf).map((k) => epicOf[k]).filter(Boolean));
  const rel = {};
  for (let i = 0; i < epics.length; i += 100) {
    (await atlassian.searchAll(s, `key in (${epics.slice(i, i + 100).join(',')})`, ['fixVersions'])).forEach((x) => {
      rel[x.key] = ((x.fields.fixVersions || []).find((v) => order[v.name] !== undefined) || {}).name || '';
    });
  }
  const bare = epics.filter((k) => !rel[k]);
  for (let i = 0; i < bare.length; i += 50) {
    (await atlassian.searchAll(s, `parent in (${bare.slice(i, i + 50).join(',')}) AND issuetype != Epic`, ['parent', 'fixVersions', 'resolution']))
      .filter((x) => !isExcluded(exclude, x))
      .forEach((x) => (x.fields.fixVersions || []).forEach((v) => {
        const pk = x.fields.parent.key;
        if (order[v.name] !== undefined && (!rel[pk] || order[v.name] > order[rel[pk]])) rel[pk] = v.name;
      }));
  }
  // only the first project's tickets (the summary is in the snapshot's issues)
  const tickets = {};
  own.forEach((x) => {
    const f = x.fields;
    const ep = epicOf[x.key];
    tickets[x.key] = ['', ep, (f.fixVersions || []).map((v) => v.name), (ep && rel[ep]) || '', isEpic(f.issuetype) ? 1 : 0];
  });
  return { tickets, versions };
}

function raw() {
  return getBig(KEY);
}

// ---- The people list (Active Projects): each person's function and up to two domains (the areas they work in). One
// list for everyone, edited on the page. Stored as { people: { name: { function, domains } }, updatedAt }. A person with
// no domains set gets the ones the sync infers from their tickets (snapshot.domainGuess).
const PEOPLE = 'teamtime:people';
// a person can hold up to two functions (e.g. Engineering leadership + Program management); they count once, under the first
// the functions of the report: the team's list (Product and design ... DevOps) plus Executive management, Field Application
// Engineer and Marketing; no two names for the same role
const FUNCTIONS = ['Executive management', 'Engineering leadership', 'Program management', 'Product and design', 'Data science', 'Backend (cloud and edge)', 'Client (iOS, Android, web)', 'Field Application Engineer', 'QA', 'DevOps', 'Marketing'];
const DOMAINS = ['Backend & Edge', 'iOS', 'Android', 'Web', 'Data & AI', 'Agents & UI Mims', 'Platform & SDK', 'DevOps & Infra', 'Testing & QA', 'Design', 'Product & Docs', 'Delivery & PMO', 'Marketing', 'Operations'];
function peopleList() {
  try { return JSON.parse(global.context.storage.getItem(PEOPLE) || '') || { people: {}, updatedAt: null }; } catch (e) { return { people: {}, updatedAt: null }; }
}
// A manual split: for people whose time is not in Tempo (e.g. the CTO), entered by hand: { from, to, split: { KEY: % } }.
// The page turns it into a full-time person's hours (8 h a weekday) from..to; before "from" there is no information.
function manualOf(m) {
  if (m === null) return null;
  if (!m || typeof m !== 'object') return undefined;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(m.from || '') || !day.test(m.to || '') || m.from > m.to) throw Object.assign(new Error('manual: from and to (YYYY-MM-DD) are required'), { status: 400 });
  const split = {};
  Object.keys(m.split || {}).slice(0, 30).forEach((k) => { const v = Number(m.split[k]); if (/^[A-Z][A-Z0-9]{0,9}$/.test(k) && v > 0 && v <= 100) split[k] = Math.round(v * 10) / 10; });
  if (!Object.keys(split).length) throw Object.assign(new Error('manual: split needs at least one project, e.g. { "ZR": 26.3 }'), { status: 400 });
  return { from: m.from, to: m.to, split, note: String(m.note || '').slice(0, 200) };
}

// one person at a time, so two editors never overwrite each other's other rows; no function, domains or manual split
// removes them. A body without "manual" keeps the person's manual split; "manual": null removes it.
function setPerson(body) {
  const name = String((body && body.name) || '').trim();
  const fns = uniq((body && (Array.isArray(body.functions) ? body.functions : [body.function])) || []).map((f) => String(f || '')).filter(Boolean).slice(0, 2);
  const fn = fns[0] || '';
  const raw = body && (Array.isArray(body.domains) ? body.domains : body.domain ? [body.domain] : []);
  const doms = uniq((raw || []).map(String).filter(Boolean)).slice(0, 2);
  if (!name || name.length > 120) throw Object.assign(new Error('name is required'), { status: 400 });
  if (fns.some((f) => FUNCTIONS.indexOf(f) < 0)) throw Object.assign(new Error(`functions must be from: ${FUNCTIONS.join(', ')}`), { status: 400 });
  const bad = doms.filter((d) => DOMAINS.indexOf(d) < 0);
  if (bad.length) throw Object.assign(new Error(`domains must be from: ${DOMAINS.join(', ')}`), { status: 400 });
  const list = peopleList();
  const man = manualOf(body && body.manual);
  const keepMan = man === undefined ? (list.people[name] || {}).manual : man || undefined;
  if (fn || doms.length || keepMan) list.people[name] = Object.assign(fn ? { function: fn, functions: fns } : {}, doms.length ? { domains: doms } : {}, keepMan ? { manual: keepMan } : {});
  else delete list.people[name];
  list.updatedAt = new Date().toISOString();
  global.context.storage.setItemWithTag(PEOPLE, JSON.stringify(list), TAG);
  return list;
}

// --- Server-side tool for the chat agent ---

const tools = [{
  type: 'function',
  function: {
    name: 'getTeamTime',
    description: 'Hours the team logged in Tempo between two dates, split by SDLC phase and by person, with the tickets '
      + 'that have no phase. With groupBy it adds "series": one row per day, week, month, sprint or person, with the '
      + 'total and the hours of each phase (for stacked bars, trend lines and person × phase charts).',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day, YYYY-MM-DD' },
        to: { type: 'string', description: 'Last day, YYYY-MM-DD' },
        groupBy: { type: 'string', enum: ['day', 'week', 'month', 'sprint', 'person'], description: 'Optional: rows per day, ISO week, month, sprint or person' },
        projects: { type: 'string', description: 'Optional: Jira project keys separated by commas, or "all"; default: the team\'s projects' },
      },
      required: ['from', 'to'],
    },
  },
}];

const hours = (m) => Math.round(m / 6) / 10;

// Before the first sync (or after a redeploy, which empties the mim's storage) the tool syncs first, about 20 s.
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dShort = (day) => `${MON[+day.slice(5, 7) - 1]} ${+day.slice(8, 10)}`;
const mondayOf = (day) => { const d = new Date(`${day}T00:00:00Z`); return iso(new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5)); };

// The label of a log's row for groupBy; sprints own the days from their start to the next sprint's start.
function grouper(d, groupBy) {
  if (groupBy === 'day') return (r) => dShort(r[0]);
  if (groupBy === 'week') return (r) => `Wk ${dShort(mondayOf(r[0]))}`;
  if (groupBy === 'month') return (r) => `${MON[+r[0].slice(5, 7) - 1]} ${r[0].slice(0, 4)}`;
  if (groupBy === 'person') return (r) => d.people[r[1]][0];
  if (groupBy === 'sprint') {
    const sp = d.sprints.filter((x) => x[0].indexOf(`${d.projects[0]}-`) === 0);
    return (r) => {
      let label = null;
      sp.forEach((x, i) => { if (r[0] >= x[1] && (i + 1 === sp.length ? r[0] <= x[2] : r[0] < sp[i + 1][1])) label = x[0].replace(/^[A-Z][A-Z0-9]*-\d{4}-/, ''); });
      return label || 'Outside sprints';
    };
  }
  return null;
}

async function teamTime({ from, to, groupBy, projects }) {
  if (!raw()) await sync();
  const text = raw();
  if (!text) return { error: 'No Team Time data: the sync from Tempo and Jira stored nothing' };
  const d = JSON.parse(text);
  const want = /^all$/i.test(String(projects || '').trim()) ? null : (projects ? String(projects).split(',').map((x) => x.trim()) : d.projects);
  const byPhase = d.phases.map(() => 0);
  const byPerson = {};
  const unclassified = {};
  const group = grouper(d, groupBy);
  const series = {};
  const order = [];
  let total = 0;
  d.logs.forEach((r) => {
    if (r[0] < from || r[0] > to || (want && want.indexOf(r[2].split('-')[0]) < 0)) return;
    const it = d.issues[r[2]];
    total += r[3];
    if (group) {
      const g = group(r);
      if (!series[g]) { series[g] = d.phases.map(() => 0); order.push(g); }
      series[g][it[1]] += r[3];
    }
    byPhase[it[1]] += r[3];
    const name = d.people[r[1]][0];
    byPerson[name] = (byPerson[name] || 0) + r[3];
    if (it[1] === d.phases.length - 1) unclassified[r[2]] = (unclassified[r[2]] || 0) + r[3];
  });
  // capacity estimate for a gauge: 8 h per working day for each person who logged time (no leave or part time known)
  const until = to < iso(new Date()) ? to : iso(new Date());
  let workingDays = 0;
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${until}T00:00:00Z`); t += 864e5) { const w = new Date(t).getUTCDay(); if (w && w !== 6) workingDays += 1; }
  const people = Object.keys(byPerson).length;
  return {
    from, to, projects: want || 'all', dataAsOf: d.asOf, totalHours: hours(total),
    capacity: {
      workingDays, peopleWhoLogged: people, capacityHoursEstimate: people * 8 * workingDays,
      utilizationPct: people && workingDays ? Math.round((1000 * total) / 60 / (people * 8 * workingDays)) / 10 : null,
      note: '8 h per working day for each person who logged time; leave and part-time are not known',
    },
    byPhase: d.phases.map((p, i) => ({ phase: p, hours: hours(byPhase[i]), share: total ? Math.round((1000 * byPhase[i]) / total) / 10 : 0 })),
    byPerson: Object.keys(byPerson).sort((a, b) => byPerson[b] - byPerson[a]).map((n) => ({ person: n, hours: hours(byPerson[n]) })),
    series: group ? (groupBy === 'person' ? order.sort((a, b) => series[b].reduce((x, y) => x + y, 0) - series[a].reduce((x, y) => x + y, 0)) : order).map((g) => {
      const row = { [groupBy]: g, total: hours(series[g].reduce((x, y) => x + y, 0)) };
      d.phases.forEach((p, i) => { row[p] = hours(series[g][i]); });
      return row;
    }) : undefined,
    topUnclassifiedTickets: Object.keys(unclassified).sort((a, b) => unclassified[b] - unclassified[a]).slice(0, 10)
      .map((k) => ({ ticket: k, summary: d.issues[k][0], hours: hours(unclassified[k]) })),
  };
}

const handlers = { getTeamTime: teamTime };

module.exports = { sync, raw, tools, handlers, peopleList, setPerson, FUNCTIONS, DOMAINS };
