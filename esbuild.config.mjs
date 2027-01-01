import { existsSync, readFileSync } from 'node:fs';
import esbuild from 'esbuild';
const local = existsSync('local.json') ? JSON.parse(readFileSync('local.json', 'utf8')) : {};
if (!local.writableCalendars?.length) console.log('No local.json, so this build is view only.');
await esbuild.build({
  entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian'], define: { LOCAL: JSON.stringify(local) },
  format: 'cjs', target: 'es2021', outfile: 'main.js', logLevel: 'info',
});
