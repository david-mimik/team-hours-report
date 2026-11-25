import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The Team Time page as ONE self-contained file (dist/team-time-export.html): every script and style inlined, so a copy
// downloaded from Hours ("Export (HTML)") opens offline in any browser. Built after the main build (npm run build), into
// the same dist folder, so scripts/upload-ui.cjs uploads it with the page. The Hours tab fills <!--TT-EXPORT--> with the
// data and the view (src/teamtime/export.ts); it sits first in <head>, so the data is in the page before the code.
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function inlineAll(): Plugin {
  return {
    name: 'team-time-inline',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['team-time.html'];
      if (!page || page.type !== 'asset') return;
      let html = String(page.source);
      for (const [name, f] of Object.entries(bundle)) {
        if (f.type === 'chunk') {
          html = html.replace(new RegExp(`<script type="module" crossorigin src="\\./${esc(name)}"></script>`), () => `<script type="module">${f.code.replace(/<\/script/gi, '<\\/script')}</script>`);
          delete bundle[name];
        } else if (name.endsWith('.css')) {
          html = html.replace(new RegExp(`<link rel="stylesheet" crossorigin href="\\./${esc(name)}">`), () => `<style>${String(f.source)}</style>`);
          delete bundle[name];
        }
      }
      delete bundle['team-time.html'];
      this.emitFile({ type: 'asset', fileName: 'team-time-export.html', source: html.replace('<head>', '<head><!--TT-EXPORT-->') });
    },
  };
}

export default defineConfig({
  plugins: [react(), inlineAll()],
  base: './',
  build: {
    outDir: 'dist', assetsDir: '', emptyOutDir: false, assetsInlineLimit: () => true, cssCodeSplit: false, modulePreload: false,
    rollupOptions: { input: 'team-time.html', output: { inlineDynamicImports: true } },
  },
});
