// Runs in the real app: the Mac's menu bar item, and the agenda note.
import { start } from './kit.mjs';
import { sleep } from './app.mjs';
const { a, phone, page, check, is, p, area, settle, finish } = await start('outside', 9381);
const plugin = (f) => page.evaluate((f) => (0, eval)(`(${f})`)(window.app.plugins.plugins.daycal), f.toString());
const NOTE = 'Calendar agenda.md';
const read = (path) => p((path) => { const f = window.app.vault.getAbstractFileByPath(path); return f ? window.app.vault.read(f) : null; }, path);
const settings = async () => {
  await plugin((d) => d.openSettings()); await sleep(900);
  const win = phone ? page : (page.context().pages().find((x) => x.url() === 'about:blank') ?? page);
  return { win, row: (name) => win.locator('.setting-item', { has: win.locator('.setting-item-name', { hasText: new RegExp(`^${name}$`) }) }) };
};
const close = async () => { await p(() => window.app.setting.close()); await settle(); };
const toggle = async (name) => { const s = await settings(); const r = s.row(name); await r.scrollIntoViewIfNeeded(); await r.locator('.checkbox-container').click(); await sleep(300); await s.win.screenshot({ path: `/tmp/e2e/outside-shots/${phone ? 'phone' : 'mac'}-settings.png` }); await close(); await sleep(1500); };

if (!phone) {
  // This runs on Linux, so the app is told it's on a Mac. Electron's own parts are real; the item itself is recorded, because Linux has no menu bar.
  await p(() => { window.platform.isMacOS = true; });
  await p(() => {
    const { remote } = window.require('electron'); window.trays = []; const build = remote.Menu.buildFromTemplate;
    window.realParts = [typeof remote.Tray, typeof build, typeof remote.nativeImage.createEmpty, typeof remote.getCurrentWindow().show];
    const fake = {
      nativeImage: remote.nativeImage, getCurrentWindow: () => remote.getCurrentWindow(),
      Tray: class { constructor(image) { this.image = image.isEmpty(); window.trays.push(this); } setTitle(t) { this.title = t; } setContextMenu(m) { this.menu = m.items.map((i) => i.label); } destroy() { this.gone = true; } },
      Menu: { buildFromTemplate: (items) => { window.items = items; return build(items); } },
    };
    const real = window.require; window.require = (name) => (name === 'electron' ? { ...real(name), remote: fake } : real(name));
  });
}
await a.open(); await a.signIn(); await settle();

await check('both are off at first, and the menu bar is offered on a Mac only', async () => {
  await sleep(1500); is(await read(NOTE), null); if (!phone) is(await p(() => window.trays.length), 0);
  const s = await settings(); is(await s.row('Show the next event in the menu bar').count(), phone ? 0 : 1); await close();
});
if (!phone) {
  await check('the menu bar item shows the next event and lists today', async () => {
    is(await p(() => window.realParts), ['function', 'function', 'function', 'function']);
    await toggle('Show the next event in the menu bar'); const [t] = await p(() => window.trays.map((x) => ({ ...x }))); console.log(t.title, t.menu);
    is(t.image, true); is(!!t.title, true); is(t.menu.slice(-2), ['Open calendar', 'New event']); is(t.menu.some((l) => l.endsWith('Winter break')), true);
  });
  await check('pressing an event in the menu opens it, and New event opens the form', async () => {
    await p(() => window.items.find((i) => i.label?.endsWith('Winter break')).click()); await page.locator(`${area} h2`, { hasText: 'Winter break' }).waitFor();
    await p(() => window.items.at(-1).click()); await page.locator('.daycal-form-title').waitFor(); await page.locator(area).getByRole('button', { name: 'Cancel' }).click(); await settle();
  });
  await check('it changes with the calendar, and goes away when turned off', async () => {
    await p(() => { const start = new Date(Date.now() + 20 * 60_000); window.net.cal.add('events', { id: 'soon1', summary: 'Q&A call', start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3600_000).toISOString() } }); window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await sleep(2500);
    is(/^Q&A call in (19|20)m$/.test(await p(() => window.trays.at(-1).title)), true, await p(() => window.trays.at(-1).title));
    is(await p(() => window.trays.length), 1); await toggle('Show the next event in the menu bar'); is(await p(() => window.trays.every((t) => t.gone)), true);
  });
}
await check('the agenda note is made, and shows event text as plain words', async () => {
  await p(() => { const start = new Date(Date.now() + 30 * 3600_000); window.net.cal.add('events', { id: 'bad1', summary: '![[Secret]] [[Link]] #tag %%gone%% `x` <b>bold</b> $y$ ==z== - [ ] box', start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3600_000).toISOString() } }); return window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); });
  await toggle('Keep an agenda note'); const text = await read(NOTE); is(text.includes('Winter break'), true, text);
  await p((n) => window.app.workspace.openLinkText(n, '', 'tab'), NOTE); await sleep(600);
  await p(() => window.app.workspace.activeLeaf.setViewState({ type: 'markdown', state: { ...window.app.workspace.activeLeaf.view.getState(), mode: 'preview' } })); await sleep(900);
  await page.screenshot({ path: `/tmp/e2e/outside-shots/${phone ? 'phone' : 'mac'}-note.png` });
  const seen = await page.locator('.workspace-leaf.mod-active .markdown-preview-view').innerText(); is(seen.includes('![[Secret]] [[Link]] #tag %%gone%% `x` <b>bold</b> $y$ ==z== - [ ] box'), true, seen); is(/DayCal keeps/.test(seen), false);
  is(await p((n) => { const c = window.app.metadataCache.getCache(n); return [c.links, c.embeds, c.tags].map((x) => x?.length ?? 0); }, NOTE), [0, 0, 0]);
});
await check('it follows the calendar and a rename, and is written only when something changed', async () => {
  await p(() => { window.writes = 0; window.app.vault.on('modify', () => window.writes++); });
  await p((n) => window.app.fileManager.renameFile(window.app.vault.getAbstractFileByPath(n), 'Week.md'), NOTE); await sleep(21_000); is(await p(() => window.writes), 0);
  await p(() => { const start = new Date(Date.now() + 50 * 3600_000); window.net.cal.add('events', { id: 'new1', summary: 'Added later', start: { dateTime: start.toISOString() }, end: { dateTime: new Date(+start + 3600_000).toISOString() } }); window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); });
  await p(() => window.app.plugins.plugins.daycal.store.refresh(new Date(), new Date(Date.now() + 7 * 86400_000))); await sleep(2500);
  is((await read('Week.md')).includes('Added later'), true); is(await p(() => window.writes), 1); is(await read(NOTE), null);
});
await check('deleting the note turns it off, and a note of my own with that name is left alone', async () => {
  await p(() => window.app.vault.delete(window.app.vault.getAbstractFileByPath('Week.md'))); await sleep(600);
  is(await plugin((d) => d.app.loadLocalStorage('daycal:device').agenda), false);
  await p(async (n) => { await window.app.vault.create(n, 'My own words'); }, NOTE); await toggle('Keep an agenda note');
  is(await read(NOTE), 'My own words'); is(await plugin((d) => d.app.loadLocalStorage('daycal:device').agenda), false); if (phone) is(await page.locator('.notice', { hasText: 'is already something else' }).count(), 1);
});
finish();
