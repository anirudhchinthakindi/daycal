import { copyFileSync, mkdirSync } from 'node:fs';
import esbuild from 'esbuild';
const out = process.argv[2];
mkdirSync(out, { recursive: true });
await esbuild.build({
  entryPoints: ['src/main.ts'], bundle: true, format: 'cjs', target: 'es2021', outfile: `${out}/main.js`, logLevel: 'error',
  define: { LOCAL: JSON.stringify({ writableCalendars: ['events', 'tasks', 'important', 'test-calendar@group.calendar.google.com'], noteVaults: ['Main'] }) },
  plugins: [{ name: 'fake-google', setup(b) {
    b.onResolve({ filter: /^obsidian$/ }, () => ({ path: new URL('./obsidian.ts', import.meta.url).pathname }));
    b.onResolve({ filter: /^obsidian-app$/ }, () => ({ path: 'obsidian', external: true }));
  } }],
});
for (const f of ['manifest.json', 'styles.css']) copyFileSync(f, `${out}/${f}`);
