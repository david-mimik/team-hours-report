// Team Time page: how the team spends its time across the SDLC (hours from Tempo, ticket details from Jira, read-only).
// Data comes from the mim (GET team-time/data); "Sync" asks the mim to re-read Tempo and Jira (POST team-time/sync).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dd, fmt, load, presets, projectList, selectedProjects, todayIso, withProjects, type Data } from './model';
import { fromHash, rangeOf, toHash, type State } from './state';
import { Hours } from './Hours';
import { exported } from './export';
import { TeamLoad } from './TeamLoad';
import { TimeByPhase } from './TimeByPhase';
import { tip, toast, Tooltip } from './ui';

const mimBase = new URL(import.meta.env.VITE_MIM_BASE ?? './', window.location.href);

type Load = { status: 'loading' } | { status: 'empty' } | { status: 'error'; message: string } | { status: 'ready'; data: Data };

async function fetchData(): Promise<Load> {
  if (exported) return { status: 'ready', data: load(exported.snap) }; // an offline copy carries its data
  const r = await fetch(new URL('team-time/data', mimBase));
  if (r.status === 404) return { status: 'empty' };
  if (!r.ok) return { status: 'error', message: `Could not read the data (HTTP ${r.status})` };
  return { status: 'ready', data: load(await r.json()) };
}

function useSync(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    try {
      const r = await fetch(new URL('team-time/sync', mimBase), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.message || `HTTP ${r.status}`);
      toast(`Synced ${body.worklogs.toLocaleString('en-US')} worklogs on ${body.tickets.toLocaleString('en-US')} tickets${body.excludedWorklogs ? ` · ${body.excludedWorklogs.toLocaleString('en-US')} on Won’t Do or duplicate tickets left out` : ''}`);
      onDone();
    } catch (e) {
      toast(`Sync failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }, [onDone]);
  return { busy, run };
}

function PeoplePicker({ data, st, set }: { data: Data; st: State; set: (p: Partial<State>) => void }) {
  const avail = useMemo(() => data.people.filter((p) => st.former || !p.former).sort((a, b) => a.name.localeCompare(b.name)), [data, st.former]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  const chosen = st.people ? avail.filter((p) => st.people!.includes(p.name)) : avail;
  const toggleOpen = () => { setDraft(new Set(chosen.map((p) => p.name))); setOpen(!open); };
  const apply = () => { set({ people: avail.every((p) => draft.has(p.name)) ? null : [...draft] }); setOpen(false); };
  const flip = (n: string) => { const d = new Set(draft); d.has(n) ? d.delete(n) : d.add(n); setDraft(d); };
  return (
    <div className="grp ppl" ref={ref}>
      <span className="lbl">People</span>
      <button className="btn" aria-expanded={open} onClick={toggleOpen}>
        <span>{chosen.length === avail.length ? `All (${avail.length})` : chosen.length === 1 ? chosen[0].name : `${chosen.length} people`}</span><span>▾</span>
      </button>
      {open && (
        <div className="drop" role="dialog" aria-label="Choose people">
          <input type="search" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <label><input type="checkbox" checked={avail.every((p) => draft.has(p.name))} onChange={(e) => setDraft(new Set(e.target.checked ? avail.map((p) => p.name) : []))} /> <b>(Select all)</b></label>
          <div className="list">
            {avail.filter((p) => p.name.toLowerCase().includes(q.toLowerCase())).map((p) => (
              <label key={p.i}><input type="checkbox" checked={draft.has(p.name)} onChange={() => flip(p.name)} /> {p.name}{p.former && <span className="tag">Former</span>}</label>
            ))}
          </div>
          <div className="row"><button className="btn" onClick={() => setDraft(new Set())}>Clear</button><button className="btn primary" onClick={apply}>OK</button></div>
        </div>
      )}
    </div>
  );
}

// Projects: an Excel-style filter. Search, (Select all), one box per project with its colour and its hours in the last
// 90 days (the busiest first, the team's own on top); projects with no hours in those days sit under "Show inactive".
function ProjectsPicker({ data, today, st, set }: { data: Data; today: string; st: State; set: (p: Partial<State>) => void }) {
  const list = useMemo(() => projectList(data, today), [data, today]);
  const sel = selectedProjects(st.projects, data);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [inactive, setInactive] = useState(false);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  const chosen = list.filter((p) => sel.has(p.key));
  const shown = list.filter((p) => (inactive || p.active || draft.has(p.key)) && `${p.key} ${p.name}`.toLowerCase().includes(q.toLowerCase()));
  const toggleOpen = () => { setDraft(new Set(sel)); setInactive(chosen.some((p) => !p.active)); setOpen(!open); };
  const apply = () => {
    if (!draft.size) return;
    const team = data.snap.projects;
    set({ projects: draft.size === team.length && team.every((k) => draft.has(k)) ? null : list.filter((p) => draft.has(p.key)).map((p) => p.key), people: null });
    setOpen(false);
  };
  const flip = (k: string) => { const d = new Set(draft); d.has(k) ? d.delete(k) : d.add(k); setDraft(d); };
  const allShown = shown.length > 0 && shown.every((p) => draft.has(p.key));
  const label = chosen.length === list.length ? `All (${list.length})` : chosen.length <= 3 ? chosen.map((p) => p.key).join(', ') : `${chosen.length} projects`;
  return (
    <div className="grp ppl pjp" ref={ref}>
      <span className="lbl">Projects</span>
      <button className="btn" aria-expanded={open} onClick={toggleOpen} title={chosen.map((p) => `${p.key} · ${p.name}`).join('\n')}>
        <span className="pjdots">{chosen.slice(0, 5).map((p) => <i key={p.key} style={{ background: p.color }} />)}</span><span>{label}</span><span>▾</span>
      </button>
      {open && (
        <div className="drop pjdrop" role="dialog" aria-label="Choose projects">
          <input type="search" placeholder="Search projects" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <label><input type="checkbox" checked={allShown} onChange={(e) => { const d = new Set(draft); shown.forEach((p) => (e.target.checked ? d.add(p.key) : d.delete(p.key))); setDraft(d); }} /> <b>(Select all)</b><span className="pjh">last 90 days</span></label>
          <div className="list">
            {shown.map((p) => (
              <label key={p.key} className={p.active ? '' : 'idle'}>
                <input type="checkbox" checked={draft.has(p.key)} onChange={() => flip(p.key)} />
                <i className="pjsw" style={{ background: p.color }} /><b>{p.key}</b><span className="pjn">{p.name}</span>
                {p.team && <span className="tag">Team</span>}
                <span className="pjh">{p.recent ? fmt(p.recent) : '—'}</span>
              </label>
            ))}
            {!shown.length && <div className="pjnone">No project matches.</div>}
          </div>
          {list.some((p) => !p.active) && <button className="linkbtn pjmore" onClick={() => setInactive(!inactive)}>{inactive ? '▾ Hide inactive' : `▸ Show inactive (${list.filter((p) => !p.active).length})`}</button>}
          <div className="row">
            <button className="btn" onClick={() => setDraft(new Set())}>Clear</button>
            <button className="btn" onClick={() => setDraft(new Set(data.snap.projects))} title="The team's projects">Team</button>
            <button className="btn primary" onClick={apply} disabled={!draft.size}>OK</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function TeamTime() {
  // an exported copy keeps the day it was made, so its periods ("This month", "Last 3 months") stay what was exported
  const today = useMemo(() => (exported ? exported.today : todayIso()), []);
  const [state, setState] = useState<Load>({ status: 'loading' });
  const [st, setSt] = useState<State>(() => ({ ...fromHash(location.hash || exported?.hash || '', today), ...(exported ? { view: 'hours' as const } : {}) }));
  const set = useCallback((p: Partial<State>) => setSt((s) => ({ ...s, ...p })), []);
  const reload = useCallback(() => { fetchData().then(setState, (e) => setState({ status: 'error', message: e.message })); }, []);
  const sync = useSync(reload);
  useEffect(reload, [reload]);
  useEffect(() => { history.replaceState(null, '', toHash(st)); }, [st]);

  const theme = () => {
    const r = document.documentElement, dark = r.dataset.theme === 'dark' || (!r.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    r.dataset.theme = dark ? 'light' : 'dark';
  };
  const copyLink = () => (navigator.clipboard ? navigator.clipboard.writeText(location.href) : Promise.reject()).then(() => toast('Link copied: it opens this exact view'), () => toast('Link ready in the address bar'));

  const head = (
    <header className="top">
      <div>
        <h1>Team Time</h1>
        <div className="sub">How the team spends its time across the software development lifecycle · hours from Tempo, ticket details from Jira (read-only)</div>
        {state.status === 'ready' && <div className="asof">Data from Tempo and Jira (every project: {Object.keys(state.data.snap.names || {}).length || state.data.snap.projects.length}), synced {new Date(state.data.snap.asOf).toLocaleString()} · read-only</div>}
        {exported && <div className="asof"><b>Offline copy</b> exported {new Date(exported.exportedAt).toLocaleString()}: it does not update; filters and details work as in the report.</div>}
      </div>
      <div className="grp noprint">
        {!exported && <>
          <a className="btn" href="index.html">← Report builder</a>
          <button className="btn" onClick={sync.run} disabled={sync.busy}>{sync.busy ? 'Syncing… (about a minute)' : '↻ Sync from Tempo'}</button>
          <button className="btn" onClick={copyLink}>🔗 Copy link</button>
        </>}
        <button className="btn" onClick={theme}>◐ Theme</button>
      </div>
    </header>
  );

  if (state.status !== 'ready') {
    return (
      <div className="wrap">
        {head}
        <div className="panel state">
          {state.status === 'loading' && 'Loading…'}
          {state.status === 'error' && <span className="err">{state.message}</span>}
          {state.status === 'empty' && (
            <>
              <div>No data yet. The first sync reads every worklog of the last two years from Tempo, and their tickets from Jira.</div>
              <button className="btn primary" onClick={sync.run} disabled={sync.busy}>{sync.busy ? 'Syncing… (about a minute)' : 'Sync now'}</button>
            </>
          )}
        </div>
        <Tooltip /><div className="toast" id="toast" role="status" />
      </div>
    );
  }

  const data = state.data;
  const rg = rangeOf(st, data, today);
  const opts = presets(data, today);
  // the same rule as Hours: the people selected, and former members when they logged time (views filter by time), so
  // the totals of both views agree to the minute
  const people = data.people.filter((p) => !st.people || st.people.includes(p.name));
  // the Projects filter: Hours (and the People list) read only the selected projects' worklogs; Team load reads every
  // project of the people on them
  const sel = selectedProjects(st.projects, data);
  const hdata = withProjects(data, sel);

  return (
    <div className="wrap">
      {head}
      <div className="panel bar" role="region" aria-label="Filters">
        {st.view !== 'load' && <div className="grp">
          <span className="lbl">Period</span>
          <select aria-label="Period" value={st.period === 'month' || st.period === 'custom' ? st.period : rg.p} onChange={(e) => set({ period: e.target.value })}>
            {opts.filter((o) => /^month|this/.test(o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            <option value="month">A specific month…</option>
            <option disabled>──────────</option>
            {opts.filter((o) => !/^month|this/.test(o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            <option value="custom">Custom range…</option>
          </select>
          {st.period === 'month' && <input type="month" aria-label="Month" value={st.ym} min={data.snap.from.slice(0, 7)} max={today.slice(0, 7)} onChange={(e) => e.target.value && set({ ym: e.target.value })} />}
          {st.period === 'custom' && (
            <>
              <input type="date" aria-label="From" value={st.from} min={data.snap.from} onChange={(e) => e.target.value && set({ from: e.target.value })} />
              <span className="lbl">to</span>
              <input type="date" aria-label="To" value={st.to} onChange={(e) => e.target.value && set({ to: e.target.value })} />
            </>
          )}
        </div>}
        <ProjectsPicker data={data} today={today} st={st} set={set} />
        <PeoplePicker data={{ ...data, people: data.people.filter((p) => hdata.logs.some((l) => l.p === p.i)) }} st={st} set={set} />
        {st.view !== 'load' && <>
        <div className="grp"><label className="lbl" {...tip('Compare to previous period', 'Every view shows each figure next to the same number of days just before the period.')}><input type="checkbox" checked={st.cmp} onChange={(e) => set({ cmp: e.target.checked })} /> Compare to previous period</label></div>
        <div className="grp"><label className="lbl"><input type="checkbox" checked={st.former} onChange={(e) => set({ former: e.target.checked })} /> Show former members</label></div>
        </>}
      </div>

      <div className="privacy">
        {st.view === 'load'
          ? <><span className="pill">🔒 Team load · per-person hours in every project</span><span>Hours describe workload and plans, not performance. Team load has its own period: it reads the last 120 days.</span></>
          : st.view === 'hours'
          ? <><span className="pill">🔒 Hours · per-person hours for closing a period</span><span>Former members with time in the period are always included, so totals match Tempo.</span></>
          : <><span className="pill">🔒 Per-person detail · visible to delivery leads</span><label className="lbl"><input type="checkbox" checked={st.teamOnly} onChange={(e) => set({ teamOnly: e.target.checked })} /> Show team totals only</label><span>Hours describe workload and plans, not performance.</span></>}
        {st.view !== 'load' && <span className="cmpnote">· Period {dd(rg.a)} – {dd(rg.b)}, {rg.b.slice(0, 4)} applies to Hours</span>}
      </div>

      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={st.view === 'hours'} onClick={() => set({ view: 'hours' })}>Hours</button>
        {/* Time by phase is hidden (its view and code stay: TimeByPhase.tsx); a link to it opens Hours */}
        {!exported && <button role="tab" aria-selected={st.view === 'load'} onClick={() => set({ view: 'load' })}>Team load</button>}
      </div>

      {st.view === 'load'
        ? <TeamLoad data={data} today={today} st={st} set={set} />
        : st.view === 'time'
        ? <TimeByPhase data={data} rg={rg} today={today} people={people} st={st} set={set} />
        : <Hours data={hdata} plist={projectList(data, today)} rg={rg} today={today} st={st} set={set} />}

      <Tooltip /><div className="toast" id="toast" role="status" />
    </div>
  );
}
