import { existsSync, readFileSync } from 'node:fs';
import esbuild from 'esbuild';
const local = existsSync('local.json') ? JSON.parse(readFileSync('local.json', 'utf8')) : {};
// "npm run build -- --release" makes the copy for daily use, which can change every calendar you can edit.
if (process.argv.includes('--release')) delete local.writableCalendars;
console.log(local.writableCalendars ? `Test copy: can only change ${local.writableCalendars.length} listed calendars.` : 'Can change every calendar you can edit in Google.');
await esbuild.build({
  entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian'], define: { LOCAL: JSON.stringify(local) },
  format: 'cjs', target: 'es2021', outfile: 'main.js', logLevel: 'info',
});
