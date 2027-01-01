// Creating, changing, moving and deleting events in the real app, against a fake Google.
import { mkdirSync } from 'node:fs';
import { launch, sleep, theme } from './app.mjs';
const phone = process.argv[2] === 'phone';
// The copy for daily use can change every calendar Google lets you edit.
const release = !!process.env.RELEASE;
const out = process.argv[3] ?? '/tmp/e2e/edit-shots';
mkdirSync(out, { recursive: true });
const a = await launch(phone ? { port: 9338, width: 393, height: 852, phone: true, name: 'phone-e' } : { port: 9337, width: 1360, height: 850, name: 'desk-e' });
const { page, cdp } = a;
let failed = 0, passed = 0;
const shot = (name) => page.screenshot({ path: `${out}/${phone ? 'phone' : 'mac'}-${name}.png` });
const check = async (name, run) => {
  try { await run(); passed++; console.log('ok  ', name); } catch (e) { failed++; console.log('FAIL', name, String(e).split('\n').slice(0, 3).join(' ').slice(0, 500)); await shot(`fail-${failed}`); await reset(); }
};
const is = (got, want, what = '') => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what} got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
const p = (f, arg) => page.evaluate(f, arg);
/** Every saved event with this title, as Google has it. */
const saved = (title) => p((t) => [...window.net.cal.events].flatMap(([calendar, list]) => list.filter((e) => e.summary === t && e.status !== 'cancelled').map((e) => ({ calendar, ...e }))), title);
const one = async (title) => { const l = await saved(title); is(l.length, 1, `copies of ${title}`); return l[0]; };
const mail = () => p(() => window.net.cal.mail.length);
const writes = () => p(() => window.net.cal.writes.length);
const hours = (e) => [e.start, e.end].map((t) => new Date(t.dateTime).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit', minute: '2-digit' }));
const area = phone ? '.daycal-sheet' : '.daycal-side';
const button = (name, root = area) => page.locator(root).getByRole('button', { name, exact: true });
const answer = (name) => page.locator('.daycal-question').getByRole('button', { name, exact: true }).click();
const grid = (title) => page.locator('.fc-event', { hasText: title }).first();
const openEvent = async (title) => { await grid(title).scrollIntoViewIfNeeded(); await grid(title).click({ position: { x: 20, y: 6 } }); await page.locator(`${area} h2`, { hasText: title }).waitFor(); };
const settle = () => sleep(800);
const scrollTo = async (time) => { await p((t) => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.scrollToTime(t), time); await sleep(150); };
const reset = async () => {
  for (let i = 0; i < 4; i++) {
    if (await page.locator('.daycal-question').count()) { const d = page.locator('.daycal-question').getByRole('button', { name: /Discard|Cancel/ }).first(); await d.click().catch(() => {}); }
    else if (phone && await page.locator(area).count()) await page.locator('.daycal-sheet .modal-header-button').last().click().catch(() => {});
    else if (!phone && await page.locator(`${area}.is-open`).count()) await page.locator(area).getByLabel('Close').click().catch(() => {});
    else break;
    await sleep(300);
  }
};
const touch = async (points, { step = 16, hold = 0 } = {}) => {
  const at = ([x, y]) => [{ x, y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(points[0]) });
  if (hold) await sleep(hold);
  for (const q of points.slice(1)) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(q) }); await sleep(step); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
};
const line = (x0, y0, x1, y1, n = 10) => Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
/** Drags with the mouse, or with a long-press on the phone. */
const drag = async (x0, y0, x1, y1) => {
  if (phone) return touch(line(x0, y0, x1, y1), { hold: 650, step: 30 });
  await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 10 }); await page.mouse.up();
};
const laneTop = (t) => p((t) => document.querySelector(`.fc-timegrid-slot-lane[data-time="${t}:00"]`).getBoundingClientRect().top, t);
/** Drags an event so its top goes from one time to another. */
const dragTo = async (title, from, to) => { const x = (await grid(title).boundingBox()).x + 60; const at = 7; const [y0, y1] = [await laneTop(from), await laneTop(to)]; await drag(x, y0 + at, x, y1 + at); };
const slot = () => p(() => document.querySelector('.fc-timegrid-slot').getBoundingClientRect().height);

await theme(page, false);
await a.open();
await a.signIn();
if (!phone) await page.locator('[data-view=timeGridDay]').click();
await grid('Club meeting').waitFor({ state: 'attached' });
await settle();

await check('the + button opens a new event in the day shown', async () => {
  await page.getByLabel('Create event').click();
  await page.locator(area).getByLabel('Title', { exact: true }).waitFor();
  await sleep(300);
  await shot('new');
  if (phone) {
    const small = await p(() => [...document.querySelectorAll('.daycal-form input:not([type=checkbox]), .daycal-form button, .daycal-form select, .daycal-form label')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => e.outerHTML.slice(0, 90)));
    is(small, [], 'small targets');
    is(await p(() => [...document.querySelectorAll('.daycal-form :is(input:not([type=checkbox]),textarea,select)')].filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length), 0, 'text under 16px');
  }
  is(await p((s) => { const e = document.querySelector(s); return e.scrollWidth > e.clientWidth; }, phone ? '.daycal-sheet .modal-content' : '.daycal-side'), false, 'sideways scroll');
});
await check('typing a full event and saving it makes exactly one event', async () => {
  const f = page.locator(area);
  await f.getByLabel('Title', { exact: true }).fill('Film walk');
  await f.getByLabel('Start time').fill('06:00');
  await f.getByLabel('Start time').blur();
  is(await f.getByLabel('End time').inputValue(), '07:00', 'end follows');
  is(await f.getByLabel('Calendar', { exact: true }).locator('option').allInnerTexts(), ['Events', 'Assignments', 'Important', ...(release ? ['Office Hours', 'Photography Club shared calendar with an unusually long name that wraps', 'Old semester'] : [])], 'calendars');
  await f.getByLabel('Calendar', { exact: true }).selectOption({ label: 'Important' });
  await f.getByLabel('Description').fill('Meet at the gate.\nFilm\nCamera');
  await f.getByLabel('Description').evaluate((t) => t.setSelectionRange(18, 29));
  await button('List').or(f.getByLabel('Turn the selected lines into checkboxes')).first().click();
  is(await f.locator('.daycal-row.is-item').count(), 2, 'items');
  await f.getByLabel('Item', { exact: true }).last().press('Enter');
  await page.keyboard.type('Lens cloth');
  await page.keyboard.press('Alt+ArrowUp');
  await f.getByLabel('Item', { exact: true }).nth(1).locator('..').getByRole('checkbox').check();
  await button('+ Add link').click();
  await f.getByLabel('Address').fill('example.org/map');
  await f.getByLabel('Name (optional)').fill('Map');
  await f.getByLabel('Name (optional)').press('Enter');
  await button('+ Paste link').click();
  await f.getByLabel('Zoom, Teams or Meet link').fill('https://example.zoom.us/j/123');
  await f.getByLabel('Zoom, Teams or Meet link').press('Enter');
  await sleep(150);
  await shot('filled');
  await button('Create').click();
  await settle();
  const e = await one('Film walk');
  is(e.calendar, 'important'); is(hours(e), ['06:00', '07:00']);
  is(e.description, 'Meet at the gate.\n- [ ] Film\n- [x] Lens cloth\n- [ ] Camera\n\nLinks\nMap: https://example.org/map');
  is(e.location, 'https://example.zoom.us/j/123');
  await grid('Film walk').waitFor({ state: 'attached' });
  await reset();
});
await check('the next new event starts in the calendar used last', async () => {
  await page.getByLabel('Create event').click();
  is(await page.locator(area).getByLabel('Calendar', { exact: true }).inputValue(), 'important');
  const n = await writes(); await button('Cancel').click(); await sleep(600); is(await writes(), n, 'Cancel saved something');
  is(await page.locator(phone ? area : `${area}.is-open`).count(), 0, 'closed');
});
await check('ticking a box changes only that character, and quick ticks both count', async () => {
  await openEvent('Darkroom session');
  const before = (await one('Darkroom session')).description;
  await sleep(300); await shot('event');
  const boxes = page.locator(`${area} .daycal-line input`);
  await boxes.nth(1).click(); await boxes.nth(2).click();
  await sleep(1200);
  is((await one('Darkroom session')).description, before.replaceAll('[ ]', '[x]'));
  is(await boxes.evaluateAll((l) => l.map((b) => b.checked)), [true, true, true]);
});
await check('choosing another calendar moves the same event, and Undo brings it back', async () => {
  const { id } = await one('Darkroom session');
  await page.locator(area).getByLabel('Calendar', { exact: true }).selectOption({ label: 'Assignments' });
  await settle();
  const e = await one('Darkroom session'); is([e.calendar, e.id], ['tasks', id]);
  await page.locator('.notice').getByRole('button', { name: 'Undo' }).last().click();
  await settle();
  is((await one('Darkroom session')).calendar, 'events');
  await reset();
});
await check('pressing a field opens it ready to type, and links, boxes and text selection still work', async () => {
  const f = page.locator(area); const focused = () => p(() => { const e = document.activeElement; return [e.getAttribute('aria-label') ?? e.closest('label')?.textContent?.trim() ?? e.tagName, e.value]; });
  await scrollTo('07:00'); await openEvent('Darkroom session'); await sleep(400);
  await f.locator('h2').click({ position: { x: 4, y: 8 } }); await f.locator('form').waitFor(); is((await focused())[1], 'Darkroom session', 'title');
  if (!phone) { await page.keyboard.type('X'); is((await focused())[1].indexOf('X') < 3, true, 'cursor where pressed'); await page.keyboard.press('Backspace'); }
  const n = await writes(); await button('Cancel').click(); await answer('Discard').catch(() => {}); await f.locator('.daycal-when').waitFor(); await sleep(400);
  await f.locator('.daycal-when').click(); await f.locator('form').waitFor(); is((await focused())[1], '08:00', 'time'); await button('Cancel').click(); await f.locator('.daycal-when').waitFor(); await sleep(400);
  await f.locator('.daycal-line').filter({ hasText: 'Email the draft' }).locator('span').first().click(); await f.locator('form').waitFor(); is((await focused())[1], 'Email the draft', 'line'); await button('Cancel').click(); await f.locator('.daycal-when').waitFor(); await sleep(400);
  await button('+ Location').click(); await f.locator('form').waitFor(); await page.keyboard.type('Room 4'); is((await focused())[1], 'Room 4', 'location');
  await button('Save').click(); await settle(); is((await one('Darkroom session')).location, 'Room 4'); is(await writes(), n + 1, 'writes');
  if (!phone) {
    const b = await f.locator('.daycal-line').first().boundingBox(); await page.mouse.move(b.x + 2, b.y + 8); await page.mouse.down(); await page.mouse.move(b.x + 90, b.y + 8, { steps: 6 }); await page.mouse.up(); await sleep(200);
    is(await f.locator('form').count(), 0, 'selecting text opened the form'); await p(() => getSelection().removeAllRanges());
    await f.locator('.daycal-when').focus(); await page.keyboard.press('Enter'); await f.locator('form').waitFor();
  }
  await reset();
});
const files = (path) => p((x) => window.app.vault.getMarkdownFiles().map((f) => f.path).filter((f) => f.startsWith(x)).sort(), path);
const read = (path) => p((x) => window.app.vault.adapter.read(x), path);
const pick = async (name) => { await page.locator('.menu-item', { hasText: name }).first().click(); await sleep(700); };
const today = await p(() => window.moment().format('YYYY-MM-DD'));
await check('a note is made from an event, follows it to another calendar, and leads back to it', async () => {
  await p(async () => { const { vault, plugins } = window.app; await vault.createFolder('Templates'); await vault.create('Templates/Event.md', '---\ntags: [event]\n---\n# {{title}}\n{{date}} {{time}}\n'); plugins.plugins['daycal'].settings.noteTemplate = 'Templates/Event'; });
  await scrollTo('07:00'); await openEvent('Darkroom session'); const { id } = await one('Darkroom session');
  const n = await writes(); await button('+ Note').click(); await sleep(300); await shot('note-menu'); await pick('New note');
  const path = `Library/Event Notes/Darkroom session ${today}.md`; is(await files('Library'), [path]); is(await writes(), n, 'Google was changed');
  is(await read(path), `---\ntags:\n  - event\nevent: events/${id}\n---\n# Darkroom session\n${today} 08:00\n`);
  const back = page.locator('.workspace-leaf.mod-active .daycal-note-link button').filter({ visible: true }).first(); await back.waitFor(); await sleep(300); await shot('note');
  await back.click(); await sleep(700); await page.locator(`${area} h2`, { hasText: 'Darkroom session' }).waitFor(); await shot('note-event');
  await page.locator(area).locator('.daycal-note', { hasText: 'Darkroom session' }).waitFor(); is(await button('+ Note').count(), 0);
  await page.locator(area).getByLabel('Calendar', { exact: true }).selectOption({ label: 'Assignments' }); await settle(); is(/event: (.*)/.exec(await read(path))[1], `tasks/${id}`);
  await page.locator('.notice').getByRole('button', { name: 'Undo' }).last().click(); await settle(); is(/event: (.*)/.exec(await read(path))[1], `events/${id}`);
  await reset(); await openEvent('Darkroom session');
  await p(async (x) => { const f = window.app.vault.getAbstractFileByPath(x); await window.app.fileManager.renameFile(f, 'Moved.md'); }, path); await sleep(500); await page.locator(area).locator('.daycal-note', { hasText: 'Moved' }).waitFor();
  await p(async (v) => void (await window.app.vault.create('Twin.md', `---\nevent: ${v}\n---\n`)), `events/${id}`); await sleep(600); is((await page.locator(area).locator('.daycal-note').allInnerTexts()).map((t) => t.trim()).sort(), ['Moved', 'Twin']); await shot('two-notes');
  await page.locator(area).locator('.daycal-note', { hasText: 'Moved' }).click(); await sleep(500); is(await p(() => window.app.workspace.getActiveFile()?.path), 'Moved.md'); is(await page.locator('.daycal-sheet').count(), 0);
  await a.open(); await reset();
});
await check('a repeating event can have a note for one date and one for every date, and an existing note can be linked', async () => {
  await p(async () => { await window.app.vault.create('Old lab notes.md', 'Untouched body\n'); window.app.plugins.plugins['daycal'].settings.noteTemplate = ''; });
  await scrollTo('12:30'); await openEvent('Club meeting'); const n = await writes();
  await button('+ Note').click(); await sleep(200); await pick('New note for every date'); await a.open(); await openEvent('Club meeting');
  await page.locator(area).locator('.daycal-note', { hasText: 'Every date' }).waitFor();
  await button('+ Note').click(); await sleep(200); is(await page.locator('.menu-item', { hasText: 'every date' }).count(), 0); await pick('Link an existing note'); await page.locator('.prompt-input').fill('Old lab'); await page.keyboard.press('Enter'); await sleep(300); await answer('This date'); await sleep(600);
  const { id } = await one('Club meeting'); const text = await read('Old lab notes.md'); if (!new RegExp(`^---\nevent: lab/${id}_\\d{8}T\\d{6}Z\n---\nUntouched body\n$`).test(text)) throw new Error(text);
  is((await page.locator(area).locator('.daycal-note').count()), 2); is(await writes(), n, 'Google was changed'); await reset();
});
await check('deleting an event keeps its note, and the note says the event is gone', async () => {
  const before = await read('Moved.md'); await p(() => window.app.vault.adapter.remove('Twin.md')); await sleep(300);
  await p(() => { const e = window.net.cal; e.add('events', { id: 'gone', summary: 'Short lived', start: { dateTime: new Date(new Date().setHours(9, 0, 0, 0)).toISOString() }, end: { dateTime: new Date(new Date().setHours(10, 0, 0, 0)).toISOString() } }); window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await settle();
  await p(async () => void (await window.app.vault.create('Gone.md', '---\nevent: events/gone\n---\nKeep me\n'))); await scrollTo('08:00'); await openEvent('Short lived'); await button('Delete').click(); await answer('Delete'); await settle();
  is(await read('Gone.md'), '---\nevent: events/gone\n---\nKeep me\n'); is(await read('Moved.md'), before);
  await p(async () => { const { workspace, vault } = window.app; await workspace.getLeaf('tab').openFile(vault.getAbstractFileByPath('Gone.md')); }); await sleep(600);
  await page.locator('.workspace-leaf.mod-active .daycal-note-link button').filter({ visible: true }).first().click(); await page.locator('.notice', { hasText: 'isn\'t in Google Calendar anymore' }).waitFor({ state: 'attached' });
  // On the phone a message covers the sheet's close button for a few seconds.
  await p(() => document.querySelectorAll('.notice').forEach((n) => n.remove())); await reset();
});
await check('closing a changed form asks first, and Keep editing keeps the text', async () => {
  await openEvent('Darkroom session');
  await button('Edit').click();
  const title = page.locator(area).getByLabel('Title', { exact: true });
  await title.fill('Darkroom night');
  await sleep(200); await shot('edit');
  if (phone) await page.locator('.daycal-sheet .modal-header-button').last().click(); else await page.keyboard.press('Escape');
  await answer('Keep editing');
  is(await title.inputValue(), 'Darkroom night');
  await button('Save').click(); await settle();
  await one('Darkroom night'); is((await saved('Darkroom session')).length, 0);
  await reset();
});
await check('dragging moves an event by the distance dragged, with Undo', async () => {
  await scrollTo('03:00');
  await dragTo('Film walk', '06:00', '07:00');
  await settle();
  is(hours(await one('Film walk')), ['07:00', '08:00']);
  await shot('moved');
  await page.locator('.notice').getByRole('button', { name: 'Undo' }).last().click(); await settle();
  is(hours(await one('Film walk')), ['06:00', '07:00']);
});
await check(phone ? 'long-press on empty space makes an hour there' : 'dragging on empty space makes an event of that length', async () => {
  await reset(); await scrollTo('03:00');
  const h = await slot();
  const y = await p(() => document.querySelector('.fc-timegrid-slot-lane[data-time="04:00:00"]').getBoundingClientRect().top);
  const x = (await page.locator('.daycal-pane').boundingBox()).x + 200;
  if (phone) await touch([[x, y + 5]], { hold: 700 }); else await drag(x, y + 3, x, y + h * 3 - 4);
  const f = page.locator(area);
  is([await f.getByLabel('Start time').inputValue(), await f.getByLabel('End time').inputValue()], ['04:00', phone ? '05:00' : '05:30']);
  if (!phone) await shot('drag-new');
  await f.getByLabel('Title', { exact: true }).fill('Early call');
  await f.getByLabel('Title', { exact: true }).press('Enter'); await settle();
  await one('Early call'); await reset();
});
if (!phone) await check('dragging the bottom edge makes an event longer', async () => {
  await scrollTo('03:00');
  const h = await slot(); await grid('Early call').hover(); const b = await grid('Early call').boundingBox();
  await drag(b.x + 40, b.y + b.height - 2, b.x + 40, b.y + b.height - 2 + h);
  await settle(); is(hours(await one('Early call')), ['04:00', '06:00']);
});
if (!phone) await check('dragging the top edge changes the start only, and Cmd or Ctrl+Z puts it back', async () => {
  const h = await slot(); await grid('Early call').hover(); const b = await grid('Early call').boundingBox();
  await drag(b.x + 40, b.y + 3, b.x + 40, b.y + 3 - h);
  await settle(); is(hours(await one('Early call')), ['03:30', '06:00']);
  await page.keyboard.press('Control+z'); await settle(); is(hours(await one('Early call')), ['04:00', '06:00']);
});
await check('a Google Meet link can be added, seen and removed', async () => {
  const f = page.locator(area);
  await reset(); await scrollTo('03:00'); await openEvent('Early call'); await button('Edit').click(); await button('+ Google Meet').click(); await button('Save').click(); await settle();
  await p(() => { const c = window.net.cal; for (const [k, l] of c.events) for (const e of l) if (e.summary === 'Early call') c.finishMeet(k, e.id); window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await settle();
  if (!(await f.locator('.daycal-meeting').count())) { await reset(); await openEvent('Early call'); }
  is(await f.locator('.daycal-meeting').innerText(), 'meet.google.com/abc-defg-hij'); await shot('meet');
  await button('Edit').click(); await f.getByText('Google Meet: https://meet.google.com/abc-defg-hij').scrollIntoViewIfNeeded(); await shot('meet-edit');
  await f.getByLabel('Remove Google Meet').click(); await button('Keep it').click(); await f.getByLabel('Remove Google Meet').click(); await shot('meet-remove');
  await button('Save').click(); await settle();
  const e = await one('Early call'); is([e.hangoutLink, e.conferenceData], [undefined, undefined]); is(await f.locator('.daycal-join').count(), 0);
  await button('Edit').click(); await f.getByRole('textbox', { name: 'Location', exact: true }).fill('Lab https://example.zoom.us/j/9'); await f.getByLabel('Remove Zoom from Location').click();
  is(await f.getByRole('textbox', { name: 'Location', exact: true }).inputValue(), 'Lab'); await button('Cancel').click(); await answer('Discard').catch(() => {}); await sleep(300); await reset();
});
await check('a guest event asks about email, and Don\'t send sends none', async () => {
  const before = await mail();
  await reset(); await scrollTo('19:00'); await openEvent('Group project'); await button('Edit').click();
  await page.locator(area).getByRole('textbox', { name: 'Location', exact: true }).fill('Library');
  await button('Save').click(); await sleep(400); await shot('guests'); await answer('Don\'t send'); await settle();
  is((await one('Group project')).location, 'Library'); is(await mail(), before, 'emails');
  await reset();
});
await check('cancelling the email question changes nothing', async () => {
  const before = await writes();
  await openEvent('Group project'); await button('Edit').click();
  await page.locator(area).getByRole('textbox', { name: 'Location', exact: true }).fill('Cafe');
  await button('Save').click(); await answer('Cancel'); await sleep(300);
  is(await page.locator(area).getByRole('textbox', { name: 'Location', exact: true }).inputValue(), 'Cafe'); is(await writes(), before);
  await reset();
});
await check('answering an invitation saves the reply', async () => {
  await scrollTo('14:00'); await openEvent('Race registration'); await button('Going').click(); await settle();
  is((await one('Race registration')).attendees[0].responseStatus, 'accepted'); await shot('reply'); await reset();
});
await check('a calendar outside the allowed ones is view only, and says why', async () => {
  await scrollTo('12:30'); await openEvent('Club meeting');
  if (release) { is([await button('Edit').count(), await page.getByText('can only change').count()], [1, 0]); await reset(); await page.locator('.fc-event', { hasText: 'Winter break' }).first().click(); await page.getByText('You can only view this calendar.').waitFor(); return reset(); }
  is([await button('Edit').count(), await button('Delete').count(), await button('Going').count()], [0, 0, 0]);
  is(await page.locator(`${area} .daycal-line input:enabled`).count(), 0);
  await page.getByText('can only change your test calendars').waitFor(); await reset();
});
await check('a conflicting change shows both versions', async () => {
  await scrollTo('06:00'); await openEvent('Darkroom night'); await button('Edit').click();
  await page.locator(area).getByLabel('Title', { exact: true }).fill('Mine');
  await p(() => { const e = window.net.cal.events.get('events').find((e) => e.summary === 'Darkroom night'); e.summary = 'Theirs'; window.net.cal.touch?.(e); e.etag = '"elsewhere"'; });
  await button('Save').click(); await page.locator('.daycal-versions').waitFor(); await sleep(300); await shot('conflict');
  await answer('Keep the other'); await settle();
  await one('Theirs'); is((await saved('Mine')).length, 0);
  await page.locator(`${area} h2`, { hasText: 'Theirs' }).waitFor(); await reset();
});
await check('a failed drag puts the event back and says why', async () => {
  await scrollTo('03:00'); const b = await grid('Film walk').boundingBox();
  await p(() => window.net.cal.trouble.push(400));
  await dragTo('Film walk', '06:00', '07:00'); await sleep(900);
  const now = await grid('Film walk').boundingBox();
  if (Math.abs(now.y - b.y) > 2) throw new Error(`${b.y} ${now.y}`);
  is(hours(await one('Film walk')), ['06:00', '07:00']); await page.locator('.notice', { hasText: 'backendError' }).or(page.locator('.notice', { hasText: /Google/ })).first().waitFor({ state: 'attached' });
  await p(() => (window.net.cal.trouble.length = 0)); await reset();
});
await check('delete asks, Cancel keeps it, Delete removes it', async () => {
  await openEvent('Film walk'); await button('Delete').click(); await sleep(250); await shot('delete'); await answer('Cancel'); await one('Film walk');
  await button('Delete').click(); await answer('Delete'); await settle();
  is((await saved('Film walk')).length, 0); is(await grid('Film walk').count(), 0);
  await page.locator(phone ? area : `${area}.is-open`).first().waitFor({ state: 'detached', timeout: 2000 });
});
await check('a weekly event can be made, and one date changed alone', async () => {
  await page.getByLabel('Create event').click(); const f = page.locator(area);
  await f.getByLabel('Title', { exact: true }).fill('Choir'); await f.getByLabel('Start time').fill('02:00'); await f.getByLabel('Start time').blur();
  await f.getByLabel('Repeat', { exact: true }).selectOption('custom'); await f.getByLabel('Ends').selectOption('count'); await f.getByLabel('Times', { exact: true }).fill('4');
  await f.getByLabel('Ends').scrollIntoViewIfNeeded(); await sleep(200); await shot('repeat');
  await button('Create').click(); await sleep(1500);
  const s = await one('Choir'); if (!/COUNT=4/.test(s.recurrence[0])) throw new Error(s.recurrence[0]);
  await scrollTo('01:00'); await openEvent('Choir'); await button('Edit').click();
  await f.getByRole('textbox', { name: 'Location', exact: true }).fill('Hall'); await button('Save').click(); await sleep(300); await shot('scope'); await answer('This event'); await settle();
  const all = await saved('Choir'); is(all.filter((e) => e.location === 'Hall').length, 1); is(all.filter((e) => e.recurrence).length, 1); await reset();
});
await check('offline, nothing can be changed', async () => {
  await p(() => { window.net.offline = true; const v = window.app.workspace.getLeavesOfType('daycal')[0].view; v.refresh(); }); await sleep(500);
  await openEvent('Choir'); is(await button('Edit').count(), 0); await page.getByText('Connect to the internet').first().waitFor(); await shot('offline');
  await reset(); await page.getByLabel('Create event').click(); await sleep(300); is(await page.locator(`${area} form`).count(), 0);
  await p(() => { window.net.offline = false; window.app.workspace.getLeavesOfType('daycal')[0].view.refresh(); }); await settle();
});
if (!phone) {
  await check('calendars can be reordered by dragging and with the arrow keys, and the order is kept', async () => {
    const names = () => page.locator('.daycal-calendar label').allInnerTexts(); const x = await names();
    const g = page.locator('.daycal-calendar .daycal-grip'); const from = await g.nth(0).boundingBox(), to = await g.nth(2).boundingBox();
    await page.mouse.move(from.x + 5, from.y + 5); await page.mouse.down(); await page.mouse.move(to.x + 5, to.y + to.height, { steps: 12 }); await page.mouse.up(); await sleep(300);
    is(await names(), [x[1], x[2], x[0], ...x.slice(3)], 'dragged');
    await g.nth(2).focus(); await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp'); is(await names(), x, 'keys');
    await g.nth(0).focus(); await page.keyboard.press('ArrowDown'); await p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.build()); await sleep(300); is(await names(), [x[1], x[0], ...x.slice(2)], 'kept');
    await g.nth(0).focus(); await page.keyboard.press('ArrowDown'); await shot('calendars');
  });
  await check('E edits, Delete deletes after asking, J and K turn pages, and ? lists the keys', async () => {
    await reset(); await scrollTo('03:00'); await openEvent('Early call'); await page.keyboard.press('e'); await page.locator(area).getByLabel('Title', { exact: true }).waitFor(); await reset();
    await openEvent('Early call'); await page.keyboard.press('Backspace'); await answer('Cancel'); await one('Early call');
    await page.keyboard.press('Delete'); await sleep(200); await page.keyboard.press('Enter'); await settle(); is((await saved('Early call')).length, 0);
    const day = () => p(() => window.app.workspace.getLeavesOfType('daycal')[0].view.calendar.view.currentStart.getTime() / 864e5);
    const x = await day(); await page.keyboard.press('j'); const y = await day(); await page.keyboard.press('k'); await sleep(700); is([Math.round(y - x), await day() - x], [1, 0]);
    await page.keyboard.press('Shift+?'); await page.getByText('Keyboard shortcuts').last().waitFor(); await sleep(200); await shot('keys'); await page.keyboard.press('Escape'); await sleep(200); is(await page.locator('.daycal-keys').count(), 0);
  });
  await check('C makes an event, but not while typing', async () => {
    await reset(); await page.locator('.daycal-status').click(); await page.keyboard.press('c');
    const t = page.locator(area).getByLabel('Title', { exact: true }); await t.waitFor(); await page.keyboard.type('cat'); is(await t.inputValue(), 'cat'); await reset();
  });
  await theme(page, true); await openEvent('Theirs').catch(() => {}); await button('Edit').click().catch(() => {}); await sleep(400); await shot('edit-dark'); await reset();
} else { await theme(page, true); await scrollTo('07:00'); await openEvent('Theirs'); await sleep(300); await shot('event-dark'); await reset(); }
await check('only allowed calendars were written to, and the vault holds no event or token', async () => {
  const at = await p(() => [...new Set(window.net.cal.writes.map((w) => w.calendar))].sort()); if (at.some((c) => !['events', 'important', 'tasks'].includes(c))) throw new Error(at.join());
  const files = await p(async () => { const f = await window.app.vault.adapter.list('.obsidian/plugins/daycal'); return f.files.map((x) => x.split('/').pop()).sort(); });
  if (files.some((f) => !['main.js', 'manifest.json', 'styles.css', 'data.json'].includes(f))) throw new Error(files.join());
});
const errors = a.errors.filter((e) => !/ERR_TUNNEL|ERR_INTERNET|Failed to load resource/.test(e));
if (errors.length) failed++;
console.log(phone ? 'PHONE' : 'MAC', 'passed', passed, 'failed', failed, 'errors', errors);
a.close();
process.exit(failed ? 1 : 0);
