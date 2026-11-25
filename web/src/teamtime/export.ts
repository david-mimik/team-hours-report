// Hours "Export (HTML)": an offline copy of the report. The mim serves team-time-export.html (the page as one file,
// vite.export.config.ts); this fills it with the synced data and the current view, and downloads it. The copy is the
// same React page: the reader can change the period, people, columns and format, open the entries and export a CSV.
// Team load's data is left out (the copy shows Hours only).
import type { Snapshot } from './model';

export type ExportData = { snap: Snapshot; today: string; hash: string; exportedAt: string };

const mimBase = new URL(import.meta.env.VITE_MIM_BASE ?? './', window.location.href);

// The data inside an exported copy, or null on the live page
export const exported: ExportData | null = (() => {
  const el = document.getElementById('tt-export');
  try { return el ? (JSON.parse(el.textContent || '') as ExportData) : null; } catch { return null; }
})();

export async function exportHtml(snap: Snapshot, today: string, hash: string, fileName: string) {
  const r = await fetch(new URL('team-time-export.html', mimBase));
  if (!r.ok) throw new Error(`the export page is not on the mim (HTTP ${r.status}): run npm run deploy`);
  const tpl = await r.text();
  const rest: Snapshot = { ...snap };
  delete rest.load;
  // "<" escaped, so no text in the data can close the script element
  const payload = JSON.stringify({ snap: rest, today, hash, exportedAt: new Date().toISOString() } satisfies ExportData).replace(/</g, '\\u003c');
  // the marker is built from parts, so this code (inlined in the same file) never contains it
  const html = tpl.replace('<!--' + 'TT-EXPORT-->', () => `<script id="tt-export" type="application/json">${payload}</script>`);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return html.length;
}
