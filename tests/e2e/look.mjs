// Pictures of the menus and panels, for looking at. Run: node tests/e2e/look.mjs <folder> [phone] [dark]
import { mkdirSync } from 'node:fs';
import { launch, sleep, theme } from './app.mjs';
const out = process.argv[2] ?? '/tmp/e2e/look';
mkdirSync(out, { recursive: true });
const phone = process.argv[3] === 'phone';
const dark = process.argv.includes('dark');
const a = await launch(phone ? { port: dark ? 9441 : 9442, width: 393, height: 852, phone: true, name: `look-phone-${dark}` } : { port: dark ? 9443 : 9444, width: 1600, height: 900, name: `look-${dark}` });
const { page } = a;
const shot = async (name) => { await sleep(350); await page.screenshot({ path: `${out}/${phone ? 'phone' : 'mac'}-${dark ? 'dark' : 'light'}-${name}.png` }); };
const press = async (k) => { await page.keyboard.press(k); await sleep(250); };
try {
  await theme(page, dark);
  await a.open();
  await a.signIn();
  await sleep(1500);
  if (phone) {
    await page.getByLabel('Choose calendars').click();
    await shot('calendars');
    await page.locator('.daycal-calendar-name').first().click();
    await shot('calendar');
    await page.getByRole('button', { name: 'Close', exact: true }).first().click();
    await page.locator('.fc-event', { hasText: 'Club meeting' }).first().click();
    await shot('event');
  } else {
    await page.mouse.move(1450, 800); await sleep(300);
    await shot('home');
    await page.getByRole('button', { name: 'Week', exact: true }).click();
    await shot('view-menu');
    await press('Escape');
    await press('Control+k'); await shot('commands'); await press('Escape');
    await page.locator('.fc-event', { hasText: 'Group project' }).first().click({ button: 'right' });
    await shot('event-menu'); await press('Escape');
    await page.locator('.fc-event', { hasText: 'Group project' }).first().click();
    await shot('event');
    await press('e'); await page.mouse.move(1450, 800); await shot('edit'); await press('Escape');
    await page.locator('.fc-event', { hasText: 'Group project' }).first().click();
    await page.locator('.fc-event', { hasText: 'Problem set 3' }).first().click({ modifiers: ['Shift'] });
    await shot('picked'); await press('Escape');
    await page.locator('.daycal-calendar-name').first().click();
    await shot('calendar'); await press('Escape');
    await press('s'); await shot('share'); await press('Escape');
    await press('Shift+Slash'); await shot('keys'); await press('Escape');
    await press('5'); await press('='); await press('='); await shot('five-days');
    await press('m'); await shot('month');
    await press('c'); await shot('form');
  }
} catch (e) { console.log(String(e).slice(0, 600)); await shot('failure'); }
console.log(phone ? 'phone' : 'mac', 'errors:', a.errors);
a.close();
process.exit(0);
