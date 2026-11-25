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
//      TEAM_OVERHEAD_EPICS (the first project's epics whose hours are overhead, in Team load).
//
// Snapshot (v1): { v, asOf, from, to, jiraBase, projects, names: { KEY: project name }, phases,
//   people: [[name, active]], sprints: [[name, start, end, state]], issues: { KEY: [summary, phase, how] },
//   logs: [[date, person, KEY, minutes, description]], excluded: { resolutions, worklogs, minutes },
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
  const rows = logs.map((w) => {
    const id = w.author && w.author.accountId;
    if (personIx[id] === undefined) {
      personIx[id] = people.length;
      people.push([who[id] ? who[id].name : `Unknown user ${String(id).slice(-6)}`, who[id] && !who[id].active ? 0 : 1]);
    }
    const it = byId[String(w.issue && w.issue.id)];
    const key = it ? it.key : `#${w.issue && w.issue.id}`;
    if (!it) out[key] = ['(ticket not visible in Jira)', phases.UNCLASSIFIED, ''];
    return [w.startDate, personIx[id], key, Math.round((w.timeSpentSeconds || 0) / 60), String(w.description || '').slice(0, 160)];
  }).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));

  // 4. project names, sprints, and Team load: schedules, releases
  const allNames = await atlassian.projectNames(s).catch(() => ({}));
  const names = {};
  uniq(rows.map((r) => r[2].split('-')[0]).filter((k) => k[0] !== '#')).forEach((k) => { names[k] = allNames[k] || k; });
  const sprints = (await atlassian.sprints(s, projects[0])).map((x) => [x.name, x.start, x.end, x.state]);
  const overhead = String(env.TEAM_OVERHEAD_EPICS || '').split(',').map((x) => x.trim()).filter(Boolean);
  const loggers = uniq(logs.filter((w) => w.startDate >= loadFrom && w.author && w.author.accountId).map((w) => w.author.accountId));
  const load = await teamLoad(s, loggers, personIx, loadFrom, to);
  lap('schedules');
  const rel = await releaseInfo(s, issues.filter((x) => !isExcluded(exclude, x)), projects[0], exclude);
  Object.assign(load, rel, { overhead });
  lap('releases');
  const snapshot = {
    v: 1, asOf: new Date().toISOString(), from, to, jiraBase: s.jiraBase, projects, names,
    phases: phases.PHASES, people, sprints, issues: out, logs: rows, excluded, load,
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
    loadPeople: loggers.length, loadNoSchedule: loggers.length - load.sched.length, seconds: time,
  };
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

module.exports = { sync, raw, tools, handlers };
