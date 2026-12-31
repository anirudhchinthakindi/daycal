import { spawnSync } from 'node:child_process';
import esbuild from 'esbuild';
await esbuild.build({
  entryPoints: ['tests/unit.test.ts'], bundle: true, platform: 'node', format: 'cjs',
  outfile: 'tests/.out/unit.test.cjs', alias: { obsidian: './tests/obsidian-stub.ts' }, logLevel: 'error',
});
process.exit(spawnSync(process.execPath, ['--test', 'tests/.out/unit.test.cjs'], { stdio: 'inherit', timeout: 60000 }).status ?? 1);
