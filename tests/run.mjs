import { spawnSync } from 'node:child_process';
import esbuild from 'esbuild';
const files = ['unit', 'calendar', 'edit', 'heldout', 'heldout-edit', 'notes', 'changes', 'features', 'icloud', 'outside', 'undo', 'tools'];
await esbuild.build({
  entryPoints: files.map((f) => `tests/${f}.test.ts`), bundle: true, platform: 'node', format: 'cjs',
  outdir: 'tests/.out', outExtension: { '.js': '.cjs' }, define: { LOCAL: JSON.stringify({ writableCalendars: ['test-calendar@group.calendar.google.com', 'a', 'b', 'icloud:home', 'icloud:work'], noteVaults: ['Main', 'Old Main'] }) },
  alias: { obsidian: './tests/obsidian-stub.ts' }, logLevel: 'error',
});
process.exit(spawnSync(process.execPath, ['--test', ...files.map((f) => `tests/.out/${f}.test.cjs`)], {
  stdio: 'inherit', timeout: 60000, env: { ...process.env, TZ: 'America/New_York' },
}).status ?? 1);
