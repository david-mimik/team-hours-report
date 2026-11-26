// Keep the people list (Active Projects: each person's function and domains) across a redeploy, which removes the mim
// and its storage. deploy.sh runs "backup" before removing the mim and "restore" after deploying it again.
//   node scripts/people.cjs backup  <mim base url>   GET  /team-time/people -> .people.json (only when the mim answers)
//   node scripts/people.cjs restore <mim base url>   .people.json -> PUT /team-time/people, one person at a time
// Env: WRITE_API_KEY (when the mim is deployed with one).
const fs = require('fs');
const path = require('path');

const [cmd, BASE] = process.argv.slice(2);
const FILE = path.resolve(__dirname, '../.people.json');
const auth = process.env.WRITE_API_KEY ? { Authorization: `Bearer ${process.env.WRITE_API_KEY}` } : {};

(async () => {
  if (!BASE || !['backup', 'restore'].includes(cmd)) throw new Error('usage: node scripts/people.cjs backup|restore <mim base url>');
  if (cmd === 'backup') {
    const r = await fetch(`${BASE}/team-time/people`).catch(() => null);
    const list = r && r.ok ? await r.json() : null;
    const n = list ? Object.keys(list.people || {}).length : 0;
    if (list) fs.writeFileSync(FILE, JSON.stringify({ people: list.people || {}, savedAt: new Date().toISOString() }, null, 1));
    console.log(list ? `people list: ${n} saved to .people.json` : 'people list: the mim did not answer, the backup is kept');
    return;
  }
  if (!fs.existsSync(FILE)) { console.log('people list: no backup to restore'); return; }
  const people = JSON.parse(fs.readFileSync(FILE, 'utf8')).people || {};
  let ok = 0;
  for (const [name, v] of Object.entries(people)) {
    const r = await fetch(`${BASE}/team-time/people`, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...auth }, body: JSON.stringify({ name, functions: v.functions || (v.function ? [v.function] : []), domains: v.domains || (v.domain ? [v.domain] : []), manual: v.manual || null }) });
    if (r.ok) ok += 1; else console.error(`people list: ${name}: HTTP ${r.status}`);
  }
  console.log(`people list: ${ok} of ${Object.keys(people).length} restored`);
})().catch((e) => { console.error(e.message); process.exit(1); });
