import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import process from 'node:process';
import esbuild from 'esbuild';

const has = (flag) => process.argv.includes(flag);
const local = existsSync('local.json') ? JSON.parse(readFileSync('local.json', 'utf8')) : {};
// "npm run build -- --release" makes the copy for daily use, which can change every calendar you can edit.
if (has('--release')) delete local.writableCalendars;
console.log(local.writableCalendars ? `Test copy: can only change ${local.writableCalendars.length} listed calendars.` : 'Can change every calendar you can edit in Google.');

const context = await esbuild.context({
	banner: { js: '/*\nThis file is made by esbuild. The source is at https://github.com/anirudhchinthakindi/daycal\n*/' },
	entryPoints: ['src/main.ts'],
	bundle: true,
	external: ['obsidian', 'electron', ...builtinModules],
	define: { LOCAL: JSON.stringify(local) },
	format: 'cjs',
	target: 'es2021',
	logLevel: 'info',
	sourcemap: has('--watch') ? 'inline' : false,
	treeShaking: true,
	minify: has('--release'),
	outfile: 'main.js',
});

if (has('--watch')) await context.watch();
else {
	await context.rebuild();
	await context.dispose();
}
