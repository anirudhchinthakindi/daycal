import esbuild from 'esbuild';
await esbuild.build({
  entryPoints: ['src/main.ts'], bundle: true, external: ['obsidian'],
  format: 'cjs', target: 'es2021', outfile: 'main.js', logLevel: 'info',
});
