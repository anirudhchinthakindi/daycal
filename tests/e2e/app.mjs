// Runs the real Obsidian app on a throwaway vault, with the test build of the plugin.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire('/opt/node-tools/node_modules/')('playwright');

const APP = process.env.OBSIDIAN ?? '/opt/obs-test/obs/obsidian';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launch({ port = 9333, width = 1280, height = 800, phone = false, name = 'desk' } = {}) {
  const dir = `/tmp/e2e/${name}`;
  rmSync(dir, { recursive: true, force: true });
  const vault = `${dir}/vault`;
  const config = `${dir}/config/obsidian`;
  mkdirSync(`${vault}/.obsidian`, { recursive: true });
  mkdirSync(config, { recursive: true });
  execFileSync(process.execPath, ['tests/e2e/build.mjs', `${vault}/.obsidian/plugins/daycal`]);
  // BESIDE is the folder of another plugin to run next to this one.
  const beside = process.env.BESIDE && JSON.parse(readFileSync(`${process.env.BESIDE}/manifest.json`, 'utf8')).id;
  if (beside) cpSync(process.env.BESIDE, `${vault}/.obsidian/plugins/${beside}`, { recursive: true });
  writeFileSync(`${vault}/.obsidian/community-plugins.json`, JSON.stringify(['daycal', ...(beside ? [beside] : [])]));
  writeFileSync(`${config}/obsidian.json`, JSON.stringify({ vaults: { e2e: { path: vault, ts: 1, open: true } }, updateDisabled: true }));
  const app = spawn('xvfb-run', ['-a', '-s', `-screen 0 ${width}x${height}x24`, APP, '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${port}`], {
    detached: true, stdio: 'ignore', env: { ...process.env, XDG_CONFIG_HOME: `${dir}/config`, TZ: 'America/New_York', LANG: 'en_US.UTF-8' },
  });
  const close = () => { try { process.kill(-app.pid, 'SIGKILL'); } catch {} };
  process.on('exit', close);
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      page = browser.contexts()[0].pages().find((p) => p.url().includes('obsidian.md/index'));
    } catch {}
  }
  if (!page) throw new Error('Obsidian did not start');
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  const ready = async () => {
    await page.waitForFunction(() => window.app?.workspace?.layoutReady, null, { timeout: 30000 });
    await sleep(800);
  };
  await ready();
  const trust = page.getByText('Trust author and enable plugins');
  if (await trust.count()) { await trust.first().click(); await sleep(1000); await page.keyboard.press('Escape'); }
  const cdp = await page.context().newCDPSession(page);
  const metrics = () => cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: phone });
  await metrics();
  if (phone) {
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await page.evaluate(() => { setTimeout(() => window.app.emulateMobile(true)); });
    await sleep(1500);
    await ready();
    await metrics();
  }
  const signIn = () => page.evaluate(async () => {
    const p = window.app.plugins.plugins['daycal'];
    await p.auth.adopt({ clientId: 'c', clientSecret: 's', refreshToken: 'r', signedInAt: Date.now() });
    p.rebuild();
  });
  await page.evaluate(async () => { await window.app.plugins.setEnable(true); await window.app.plugins.enablePlugin('daycal'); });
  await page.waitForFunction(() => window.app.plugins.plugins['daycal']?.store);
  const open = () => page.evaluate(async () => { await window.app.plugins.plugins['daycal'].openCalendar(); });
  return { page, cdp, errors, signIn, open, close, ready, vault };
}
export const theme = (page, dark) => page.evaluate((d) => window.app.changeTheme(d ? 'obsidian' : 'moonstone'), dark);
