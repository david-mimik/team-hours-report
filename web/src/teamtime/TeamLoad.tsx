// Team load: do we have people with capacity, or overloaded? Each person's hours in every project (Tempo) against the
// hours Tempo requires of them (their schedule), over a period within the 120 days the sync reads. The Zoara executive
// report's Team load section (web/v2.js drawLoad, loadDrill, loadPerson); the figures come from loadModel (model.ts).
import { useEffect, useMemo, useRef, useState } from 'react';
import { CATS, currentRelease, dd, DD, LOAD, loadCls, loadModel, releases, selectedProjects, type Cat, type Data, type LoadCls, type LoadEntry, type LoadRow } from './model';
import { loadRange, type State } from './state';
import { tip } from './ui';

type Props = { data: Data; today: string; st: State; set: (p: Partial<State>) => void };
type Drill = { who: number | null; mode: 'entries' | 'timeline' };

const WORD: Record<LoadCls, string> = { over: 'Over capacity', full: 'Full', under: 'Under', none: 'Few hours' };
const ORDER: Record<LoadCls, number> = { over: 0, full: 1, under: 2, none: 3 };
const COL = Object.fromEntries(CATS.map(([k, , c]) => [k, c])) as Record<Cat, string>;
const LBL = Object.fromEntries(CATS.map(([k, l]) => [k, l])) as Record<Cat, string>;
// minutes -> "12h 30m"
const dur = (m: number) => { const r = Math.round(m), h = Math.floor(r / 60), mm = r % 60; return (h ? h.toLocaleString('en-US') + 'h' : '') + (mm ? (h ? ' ' : '') + mm + 'm' : h ? '' : '0h'); };
const pc = (v: number) => Math.round(100 * v) + '%';
const day = (s: string) => `${dd(s)}, ${s.slice(0, 4)}`;

// the last whole weeks together: what the person's load is now
function recentOf(r: LoadRow) {
  const rq = r.recent.reduce((t, w) => t + w.required, 0), lg = r.recent.reduce((t, w) => t + w.logged, 0), v = rq ? lg / rq : 0;
  return { pct: v, cls: rq ? loadCls(v) : ('none' as LoadCls) };
}

export function TeamLoad({ data, today, st, set }: Props) {
  const [drill, setDrill] = useState<Drill | null>(null);
  const drillRef = useRef<HTMLDivElement>(null);
  const rels = releases(data), cur = currentRelease(data, today);
  const R = rels.find((r) => r.name === st.release) || cur, rel = R ? R.name : '';
  const lr = loadRange(st, data, today, R);
  // the team: everyone who logged on a selected project (Projects filter) in the last 120 days; their load counts every project
  const selKey = (st.projects || data.snap.projects).join(',');
  const m = useMemo(() => (data.snap.load?.tickets ? loadModel(data, lr.a, lr.b, rel, selectedProjects(st.projects, data)) : null), [data, lr.a, lr.b, rel, selKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (drill) drillRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [drill]);

  if (!m) {
    return <div className="panel state">Team load needs data this page did not have before: click <b>↻ Sync from Tempo</b> (about a minute).</div>;
  }

  const T = m.team, main = data.snap.projects[0], sel = selectedProjects(st.projects, data), selNames = [...sel].join(', '), ex = data.snap.excluded, ovh = data.snap.load?.overhead || [];
  const rows = m.rows.filter((r) => !st.people || st.people.includes(r.p.name)).sort((a, b) => {
    const x = recentOf(a), y = recentOf(b);
    return +a.away - +b.away || ORDER[x.cls] - ORDER[y.cls] || (x.cls === 'under' ? x.pct - y.pct : y.pct - x.pct) || a.p.name.localeCompare(b.p.name);
  });
  const w0 = m.rows.length ? m.rows[0].weeks.filter((w) => w.whole).slice(-LOAD.weeks) : [];
  const recentLbl = w0.length ? `${dd(w0[0].a)} – ${dd(w0[w0.length - 1].b)}` : '';
  const per = `${dd(lr.a)} – ${dd(lr.b)}`;

  const bar = (pct: number, cls: LoadCls) => (
    <span className="lbar"><i className={cls} style={{ width: Math.min(100, (100 * pct) / 1.4) + '%' }} /><u style={{ left: LOAD.over / 1.4 + '%' }} /></span>
  );
  const split = (r: { split: Record<Cat, number>; logged: number; required: number; projects?: Record<string, number> }) => {
    const c = Math.max(r.required, r.logged) || 1;
    const mix = r.projects ? Object.keys(r.projects).filter((k) => r.projects![k] > 0).sort((a, b) => r.projects![b] - r.projects![a]).map((k) => `${k} ${Math.round((100 * r.projects![k]) / (r.logged || 1))}%`).join(' · ') : '';
    return (
      <span className="lsplit" {...(mix ? tip('By project', mix) : {})}>
        {CATS.map(([k, l, col]) => (r.split[k] > 0 ? <i key={k} style={{ width: (100 * r.split[k]) / c + '%', background: col }} title={`${l}: ${dur(r.split[k])}`} /> : null))}
      </span>
    );
  };

  const row = (r: LoadRow) => {
    const rc = r.recent;
    return (
      <tr key={r.p.i}>
        <td>
          <div className="lwho">
            <button className="linkbtn" onClick={() => setDrill({ who: r.p.i, mode: 'timeline' })} aria-label={`${r.p.name}: open the tickets along the timeline`}>{r.p.name}</button>
            {r.p.former && <span className="ltag">former</span>}
            {r.remind && <span className="lremind" {...tip('Remind to log', `Logged few hours (below ${LOAD.none}% of required) in each of the last ${LOAD.weeks} full weeks, ${recentLbl}.`)}>🔔 Remind to log</span>}
            {r.weekend > 0 && <span className="ltag">weekends {dur(r.weekend)}</span>}
            {r.leave > 0 && <span className="ltag" {...tip('Leave in the period', 'Vacation, sick days or statutory holidays logged in Tempo: not counted as work, and taken off the hours required.')}>leave {dur(r.leave)}</span>}
            {!r.schedule && <span className="ltag" {...tip('No schedule in Tempo', `${LOAD.perDay / 60} h a weekday`)}>no schedule</span>}
          </div>
        </td>
        <td className="lrecent">{rc.map((w) => <i key={w.a} className={`lchip ${w.cls}`} {...tip(`${dd(w.a)} – ${dd(w.b)}`, `${dur(w.logged)} of ${dur(w.required)}`)}>{pc(w.pct)}</i>)}</td>
        <td><span className={`lstat ${r.cls}`}>{WORD[r.cls]}</span></td>
        <td className="lload">{bar(r.pct, r.cls)} <b>{pc(r.pct)}</b></td>
        <td className="n">{dur(r.required)}</td>
        <td className="n">{r.logged > 0 ? <button className="linkbtn" onClick={() => setDrill({ who: r.p.i, mode: 'entries' })} title="Each Tempo worklog behind this figure">{dur(r.logged)}</button> : dur(r.logged)}</td>
        <td>{split(r)}</td>
        <td><span className="lweeks">{r.weeks.map((w) => <i key={w.a} className={w.cls} title={`${dd(w.a)} – ${dd(w.b)}: ${dur(w.logged)} of ${dur(w.required)} required`} />)}</span></td>
      </tr>
    );
  };

  // how we use the team: the share of everything logged that went to each project (and, inside this project, to the
  // release, to work not in a release yet, to overhead and to its other work). Shares of logged hours, not of required ones
  const mx = T.projects.length ? T.projects[0].minutes : 1;
  const share = (v: number) => { const x = T.logged ? (100 * v) / T.logged : 0; return x > 0 && x < 1 ? '<1%' : Math.round(x) + '%'; };
  const inside = (['r', 'n', 'h', 'z'] as Cat[]).filter((k) => T.split[k] > 0);
  const insideLbl: Record<string, string> = { r: rel, n: 'not in a release yet', h: 'overhead', z: 'other work' };
  const totCls: LoadCls = T.pct > LOAD.over / 100 ? 'over' : T.pct >= LOAD.full / 100 ? 'full' : 'under';

  return (
    <section>
      <div className="panel card">
        <div className="cardhead">
          <div>
            <h2>Team load <span className="hint">do we have people with capacity, or overloaded?</span></h2>
          </div>
          <div className="tools">
            {rels.length > 0 && (
              <label className="lbl">Release{' '}
                <select aria-label="Release" value={rel} onChange={(e) => { setDrill(null); set({ release: e.target.value === (cur && cur.name) ? '' : e.target.value }); }}>
                  {rels.map((r) => <option key={r.name} value={r.name}>{r.name}{r.released ? ' (released)' : ''}</option>)}
                </select>
              </label>
            )}
            <label className="lbl">Period{' '}
              <select aria-label="Team load period" value={lr.v} onChange={(e) => { setDrill(null); set({ lperiod: e.target.value as State['lperiod'], ...(e.target.value === 'dates' && !st.lfrom ? { lfrom: lr.a, lto: lr.b } : {}) }); }}>
                {lr.opts.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
              </select>
            </label>
            {lr.v === 'dates' && (
              <>
                <label className="lbl">From <input type="date" value={lr.a} min={lr.min} max={today} onChange={(e) => e.target.value && set({ lfrom: e.target.value, lto: lr.b < e.target.value ? e.target.value : lr.b })} /></label>
                <label className="lbl">To <input type="date" value={lr.b} min={lr.min} max={today} onChange={(e) => e.target.value && set({ lto: e.target.value, lfrom: lr.a > e.target.value ? e.target.value : lr.a })} /></label>
              </>
            )}
          </div>
        </div>

        <div className="lrange">
          <b>{day(lr.a)} – {day(lr.b)}</b> · exact hours logged in Tempo, every project, Won’t Do and duplicates left out, by the day of the worklog; required hours from each person’s Tempo schedule
          {lr.v === 'dates' && ` · Team load reads the last 120 days (from ${dd(lr.min)})`}
        </div>
        <div className="note" style={{ marginTop: 6 }} {...tip('How it is made', `Logged: every Tempo worklog of the person, in any project; worklogs on tickets with ${ex && ex.resolutions.length ? `excluded resolutions (${ex.resolutions.join(', ')})` : 'no resolution'} left out. Required: Tempo’s schedule (working days and holidays; ${LOAD.perDay / 60} h a weekday when a person has none). Over capacity above ${LOAD.over}%, full from ${LOAD.full}%, few hours below ${LOAD.none}%; in between the person logged under ${LOAD.perDay / 60} h a day: spare capacity or hours not logged, the report cannot tell which.`)}>
          Every project’s hours in Tempo against the hours Tempo requires of each person. <span className="lhow">How this is made ⓘ</span>
        </div>

        <div className="kpis hk" role="group" aria-label="Team load summary">
          {([['over', WORD.over, T.over, `more than ${LOAD.over}%`], ['full', WORD.full, T.full, `${LOAD.full}–${LOAD.over}%`], ['under', `Below ${LOAD.full}%`, T.under, 'spare capacity, or hours not logged'], ['none', WORD.none, T.none, `under ${LOAD.none}%`]] as [LoadCls, string, number, string][])
            .map(([c, k, v, s]) => (
              <div key={c} className={`panel kpi lk ${c}`}><div className="k"><span className={`ldot ${c}`} />{k}</div><div className="v">{v}</div><div className="s">{s}</div></div>
            ))}
        </div>

        {T.projects.length > 0 && (
          <>
            <h3 className="lsubh">How the team’s time is used, by project <span>· share of the {dur(T.logged)} logged, {per}</span></h3>
            <div className="luses">
              {T.projects.map((x) => (
                <div key={x.project} className={`luse${x.own ? ' own' : ''}`} data-p={x.project} title={`${x.project}: ${dur(x.minutes)} logged by ${x.people} ${x.people === 1 ? 'person' : 'people'} (${share(x.minutes)} of the team’s logged time)`}>
                  <span className="nm">{x.project}{x.own && <small> selected</small>}</span>
                  <span className="ubar">
                    {x.project === main && x.own
                      ? inside.map((k) => <i key={k} style={{ width: (100 * T.split[k]) / mx + '%', background: COL[k] }} title={`${insideLbl[k]}: ${dur(T.split[k])} (${share(T.split[k])})`} />)
                      : <i style={{ width: (100 * x.minutes) / mx + '%', background: x.own ? COL.p : COL.x }} />}
                  </span>
                  <b>{share(x.minutes)}</b><span className="v">{dur(x.minutes)} · {x.people} {x.people === 1 ? 'person' : 'people'}</span>
                </div>
              ))}
            </div>
            <div className="hkey lkey">
              {inside.map((k) => <span key={k}><i className="lsw" style={{ background: COL[k] }} />{main} · {insideLbl[k]}</span>)}
              {T.split.p > 0 && <span><i className="lsw" style={{ background: COL.p }} />other selected projects</span>}
              {T.split.x > 0 && <span><i className="lsw" style={{ background: COL.x }} />projects not selected</span>}
            </div>
          </>
        )}

        <div className="scroll">
          {rows.length ? (
            <table className="sheet ltable">
              <thead>
                <tr>
                  <th>Team member</th>
                  <th title={`Each of the last ${LOAD.weeks} full weeks: logged of required`}>
                    Last {LOAD.weeks} weeks{w0.length > 0 && <small className="lwkh">{w0.map((w) => <span key={w.a} title={`${dd(w.a)} – ${dd(w.b)}`}>{dd(w.a)}</span>)}</small>}
                  </th>
                  <th>Period</th><th>Load</th><th className="n">Required</th><th className="n">Logged</th><th>Where it went</th><th>Weeks</th>
                </tr>
              </thead>
              <tbody>
                <tr className="ltot">
                  <td>Team · {T.people} people with required hours <small className="lsel">on {sel.size > 4 ? `${sel.size} projects` : selNames}</small></td>
                  <td /><td />
                  <td className="lload">{bar(T.pct, totCls)} <b>{pc(T.pct)}</b></td>
                  <td className="n">{dur(T.required)}</td>
                  <td className="n">{T.logged > 0 ? <button className="linkbtn" onClick={() => setDrill({ who: null, mode: 'entries' })} title="Every worklog behind this figure, by person and project (Tempo)">{dur(T.logged)}</button> : dur(T.logged)}</td>
                  <td>{split({ split: T.split, logged: T.logged, required: T.required })}</td>
                  <td />
                </tr>
                {rows.flatMap((r, i) => [
                  ...(r.away && (i === 0 || !rows[i - 1].away) ? [<tr key="away" className="lgrp"><td colSpan={8}>Mostly on projects not selected <small>· more than half of their logged time, same order</small></td></tr>] : []),
                  row(r),
                ])}
              </tbody>
            </table>
          ) : <div className="state">No one on the team logged time or had hours required in this period.</div>}
        </div>

        <div ref={drillRef}>
          {drill && (drill.mode === 'timeline' && drill.who !== null
            ? <PersonTimeline data={data} m={m} pi={drill.who} today={today} per={per} onEntries={() => setDrill({ who: drill.who, mode: 'entries' })} onTeam={() => setDrill({ who: null, mode: 'entries' })} onClose={() => setDrill(null)} />
            : <Entries data={data} entries={m.entries.filter((e) => rows.some((r) => r.p.i === e.p))} who={drill.who} per={per} onPick={(pi) => setDrill({ who: pi, mode: 'entries' })} onTeam={() => setDrill({ who: null, mode: 'entries' })} onClose={() => setDrill(null)} />)}
        </div>

        <div className="hkey lkey">
          <b>Where the hours went</b>
          {CATS.filter(([k]) => sel.has(main) || !'rnhz'.includes(k)).map(([k, l, col]) => <span key={k}><i className="lsw" style={{ background: col }} />{'rnhz'.includes(k) ? `${main} · ` : ''}{l}{k === 'r' && rel ? ` (${rel}, Fix Version)` : k === 'h' && ovh.length ? ` (${ovh.join(', ')})` : ''}</span>)}
          <b>Each week</b>
          <span><i className="lsw over" />over capacity</span><span><i className="lsw full" />full</span><span><i className="lsw under" />under</span><span><i className="lsw none" />few hours</span>
        </div>
      </div>
    </section>
  );
}

// The worklogs behind a "Logged" figure: the team by person and project, or one person's entries
function Entries({ data, entries, who, per, onPick, onTeam, onClose }: { data: Data; entries: LoadEntry[]; who: number | null; per: string; onPick: (pi: number) => void; onTeam: () => void; onClose: () => void }) {
  const L = entries.filter((e) => who === null || e.p === who), tot = L.reduce((t, e) => t + e.min, 0);
  const jl = (k: string) => (k.startsWith('#') ? k : <a href={`${data.snap.jiraBase}/browse/${k}`} target="_blank" rel="noreferrer">{k}</a>);
  let body;
  if (who === null) {
    const sum = (f: (e: LoadEntry) => boolean) => L.filter(f).reduce((t, e) => t + e.min, 0);
    const projs = [...new Set(L.map((e) => e.proj))].sort((a, b) => sum((e) => e.proj === b) - sum((e) => e.proj === a));
    const ppl = [...new Set(L.map((e) => e.p))].map((p) => [p, sum((e) => e.p === p)] as const).sort((a, b) => b[1] - a[1]);
    body = (
      <table className="sheet ldrill">
        <thead><tr><th>Person</th>{projs.map((p) => <th key={p} className="n">{p}</th>)}<th className="n">Total</th></tr></thead>
        <tbody>
          <tr className="ltot"><td>Team · {ppl.length} people</td>{projs.map((p) => <td key={p} className="n">{dur(sum((e) => e.proj === p))}</td>)}<td className="n"><b>{dur(tot)}</b></td></tr>
          {ppl.map(([p, h]) => (
            <tr key={p}><td><button className="linkbtn" onClick={() => onPick(p)}>{data.people[p].name}</button></td>
              {projs.map((pr) => { const v = sum((e) => e.p === p && e.proj === pr); return <td key={pr} className="n">{v ? dur(v) : ''}</td>; })}<td className="n">{dur(h)}</td></tr>
          ))}
        </tbody>
      </table>
    );
  } else {
    const E = L.slice().sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.key.localeCompare(b.key)));
    body = (
      <table className="sheet ldrill">
        <thead><tr><th>Date</th><th>Ticket</th><th>Ticket summary</th><th>Project</th><th className="n">Hours</th></tr></thead>
        <tbody>
          {E.length ? E.map((x, k) => <tr key={k}><td>{x.date}</td><td>{jl(x.key)}</td><td className="lsum">{x.summary || '—'}</td><td>{x.proj}</td><td className="n">{dur(x.min)}</td></tr>) : <tr><td colSpan={5}>No entries.</td></tr>}
          <tr className="ltot"><td colSpan={4}>{E.length} {E.length === 1 ? 'entry' : 'entries'}</td><td className="n"><b>{dur(tot)}</b></td></tr>
        </tbody>
      </table>
    );
  }
  return (
    <section className="hdrill" aria-live="polite">
      <header><h3>{who === null ? 'Team' : data.people[who].name} · {per} · {dur(tot)} logged in Tempo</h3>
        <span>{who !== null && <button className="btn" onClick={onTeam}>All people</button>} <button className="btn" onClick={onClose}>Close</button></span></header>
      <div className="dscroll">{body}</div>
    </section>
  );
}

// A person's tickets along the timeline: the hours a day stacked by where they went against the hours required, then
// one row per ticket, grouped by category, with a bar on each day it had hours
function PersonTimeline({ data, m, pi, today, per, onEntries, onTeam, onClose }: {
  data: Data; m: ReturnType<typeof loadModel>; pi: number; today: string; per: string; onEntries: () => void; onTeam: () => void; onClose: () => void;
}) {
  const [cats, setCats] = useState<Set<Cat>>(() => new Set(CATS.map((c) => c[0])));
  const [open, setOpen] = useState<Set<Cat>>(() => new Set(CATS.map((c) => c[0])));
  const [more, setMore] = useState<Set<Cat>>(() => new Set());
  const [hov, setHov] = useState<string | null>(null);
  const days = m.days, all = m.entries.filter((e) => e.p === pi), shown = all.filter((e) => cats.has(e.c));
  const sched = (data.snap.load?.sched || []).includes(pi), rq = (x: string) => m.req(pi, x);
  const dow = (x: string) => DD(x).getUTCDay(), wkday = (x: string) => dow(x) !== 0 && dow(x) !== 6;
  const required = days.reduce((t, x) => t + rq(x), 0), logged = all.reduce((t, e) => t + e.min, 0), tickets = new Set(all.map((e) => e.key)).size;
  const dw = days.length <= 31 ? 24 : days.length <= 62 ? 14 : 8, we = Math.round(dw * 0.42), hpd = LOAD.perDay;
  const sumDay = (es: LoadEntry[], x: string) => es.filter((e) => e.date === x).reduce((t, e) => t + e.min, 0);
  const maxM = Math.max(hpd + 120, ...days.map((x) => sumDay(all, x)), ...days.map(rq)), SH = 78;
  const cls = (x: string) => 'd' + (wkday(x) ? '' : ' we') + (dow(x) === 1 ? ' wk' : '') + (x === today ? ' today' : '') + (hov === x ? ' hov' : '');
  const jl = (k: string) => (k.startsWith('#') ? k : <a href={`${data.snap.jiraBase}/browse/${k}`} target="_blank" rel="noreferrer">{k}</a>);
  const flip = <T,>(s: Set<T>, k: T) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; };
  const dayTitle = (x: string) => {
    const es = shown.filter((e) => e.date === x), w = DD(x).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
    const parts = CATS.map(([k, l]) => [l, es.filter((e) => e.c === k).reduce((t, e) => t + e.min, 0)] as const).filter((a) => a[1]);
    return `${w}: ${es.length ? parts.map(([l, v]) => `${l} ${dur(v)}`).join(', ') + ' · total ' + dur(sumDay(es, x)) : 'no hours'} of ${dur(rq(x))} required`;
  };
  return (
    <section className="hdrill tlp" aria-label={`${data.people[pi].name}: tickets along the timeline`} style={{ ['--day' as string]: dw + 'px', ['--we' as string]: we + 'px' }}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <header><h3>{data.people[pi].name} <span className="per">{per} · hours logged in Tempo, every project</span></h3>
        <span><button className="btn" onClick={onTeam}>All people</button> <button className="btn" onClick={onEntries}>Entries table</button> <button className="btn" onClick={onClose}>Close</button></span></header>
      <div className="tlp-facts">
        <div><span className="k">Load</span><b>{pc(logged / (required || 1))}</b><span className="s">logged ÷ required</span></div>
        <div><span className="k">Logged</span><b>{dur(logged)}</b><span className="s">{days.filter((x) => rq(x) > 0).length} working days</span></div>
        <div><span className="k">Required</span><b>{dur(required)}</b><span className="s">{sched ? 'Tempo schedule' : `${hpd / 60} h a weekday`}</span></div>
        <div><span className="k">Tickets</span><b>{tickets}</b><span className="s">with time in the period</span></div>
      </div>
      <div className="tlp-cats" role="group" aria-label="Show these categories">
        {CATS.map(([k, l, col]) => (
          <button key={k} type="button" className="cat" aria-pressed={cats.has(k)} onClick={() => setCats(flip(cats, k))}><i style={{ background: col }} /><b>{l}</b> {dur(all.filter((e) => e.c === k).reduce((t, e) => t + e.min, 0))}</button>
        ))}
      </div>
      <div className="tlp-tl" tabIndex={0} aria-label="Timeline, scroll sideways when it is wide"><div className="tlp-in">
        <div className="row head"><div className="nmcell" /><div className="days wklab">{days.map((x) => <div key={x} className={cls(x)}>{dow(x) === 1 && <span className="wl">{dd(x)}</span>}</div>)}</div></div>
        <div className="row head"><div className="nmcell" /><div className="days">{days.map((x) => <div key={x} className={cls(x) + ' dl'}>{days.length <= 31 && wkday(x) ? 'MTWTF'[dow(x) - 1] : ''}</div>)}</div></div>
        <div className="row strip"><div className="nmcell"><b>Hours a day</b><small>the dashes: hours required</small></div>
          <div className="days" style={{ height: SH + 8 }}>
            {days.map((x) => (
              <div key={x} className={cls(x)} title={dayTitle(x)} onPointerEnter={() => setHov(x)} onPointerLeave={() => setHov(null)}>
                {rq(x) > 0 && <i className="req" style={{ bottom: (rq(x) / maxM) * SH }} />}
                {CATS.map(([k, , col]) => { const v = sumDay(shown.filter((e) => e.c === k), x); return v ? <i key={k} className="seg" style={{ height: (v / maxM) * SH, background: col }} /> : null; })}
              </div>
            ))}
          </div>
        </div>
        {CATS.filter(([k]) => cats.has(k)).map(([k, l, col]) => {
          const by = new Map<string, LoadEntry[]>();
          all.filter((e) => e.c === k).forEach((e) => { (by.get(e.key) || by.set(e.key, []).get(e.key)!).push(e); });
          const ts = [...by].map(([key, es]) => ({ key, es, h: es.reduce((t, e) => t + e.min, 0), s: (es.find((e) => e.summary) || { summary: '' }).summary }))
            .sort((a, b) => b.h - a.h || a.key.localeCompare(b.key));
          if (!ts.length) return null;
          const isOpen = open.has(k), lim = more.has(k) ? ts.length : 6;
          return (
            <div key={k}>
              <div className="tgh"><div className="nmcell" role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => setOpen(flip(open, k))}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(flip(open, k)); } }}>
                <span aria-hidden="true">{isOpen ? '▾' : '▸'}</span><i style={{ background: col }} />{l} <small>{ts.length} {ts.length === 1 ? 'ticket' : 'tickets'} · {dur(ts.reduce((t, x) => t + x.h, 0))}</small></div><div /></div>
              {isOpen && ts.slice(0, lim).map((t) => {
                const byD = new Map<string, number>();
                t.es.forEach((e) => byD.set(e.date, (byD.get(e.date) || 0) + e.min));
                return (
                  <div key={t.key} className="row t">
                    <div className="nmcell" title={`${t.key} ${t.s}`}><div className="tk">{jl(t.key)} <span>{t.s}</span></div><div className="hrs">{dur(t.h)}</div></div>
                    <div className="days">{days.map((x) => { const v = byD.get(x) || 0; return (
                      <div key={x} className={cls(x)} onPointerEnter={() => setHov(x)} onPointerLeave={() => setHov(null)}>
                        {v > 0 && <i className="cell" style={{ height: Math.max(4, (v / hpd) * 22), background: col }} title={`${t.key} · ${dd(x)} · ${dur(v)}`} />}
                      </div>); })}</div>
                  </div>
                );
              })}
              {isOpen && ts.length > lim && <div className="more"><button className="btn" onClick={() => setMore(flip(more, k))}>Show {ts.length - lim} more</button></div>}
            </div>
          );
        })}
        {!shown.length && <div className="more">No hours in the period for these categories.</div>}
      </div></div>
      <p className="note">One row per ticket, the most hours first; a bar is the hours logged that day on it. Hover a bar or a day for the figures; a ticket opens in Jira.</p>
    </section>
  );
}
