# Obsidian Calendar

Obsidian Calendar shows your Google Calendar inside Obsidian on a Mac and an iPhone. Google keeps the events. The plugin talks to Google directly, so there is no server in between and no copy of your events in your vault.

I built it to stop using Notion Calendar and keep my schedule in the same app as my notes. It is a personal project, so it isn't in Obsidian's community plugin list and you build it yourself.

Version 0.2.3 can view and search events. It can't edit them yet. Editing is the next phase (see [Roadmap](#roadmap)).

![Week view on a Mac with made-up events](docs/mac-timeGridWeek-light.png)

The screenshots use invented events, and the days are overfull on purpose to test crowding.

## What works now

On a Mac:

- Day, week, month and agenda views in a full tab, with a small month calendar on the left.
- Every calendar on your Google account in its Google color, each with a checkbox to hide it.
- Sideways trackpad scrolling to move between days or weeks.
- An optional second time zone column.

On an iPhone:

- Day, 3-day and agenda views. Swipe to change days.
- Pinch up or down to change how tall the hours are.
- Tap an event to open its details in a sheet.
- A link you can put on the Home Screen to open the calendar.

On both:

- Search as you type across titles, descriptions, locations and guests. Saved events show first, then Google adds matches from any date. Hidden calendars are searched too.
- An event panel with the title, time, calendar, description, links, attached files, guests and reminders.
- Checklists in descriptions, written as `- [ ] item` or `- [x] item`. They show as checkboxes but can't be ticked yet.
- One Join button for Zoom, Microsoft Teams or Google Meet. It checks the link's real host name, so a lookalike address doesn't get a button.
- Saved events when you're offline, with the time of the last update.

<p>
  <img src="docs/mac-event-light.png" alt="Event panel on a Mac" width="560">
  <img src="docs/phone-timeGridDay-light.png" alt="Day view at iPhone size" width="190">
  <img src="docs/phone-event-light.png" alt="Event sheet at iPhone size" width="190">
</p>

## Keyboard shortcuts

These work on the Mac while the calendar is focused and you aren't typing.

| Key | Action |
|---|---|
| `T` | Go to today |
| `D`, `W`, `M` | Day, week or month view |
| `←`, `→` | Previous or next |
| `/` | Search |
| `Esc` | Close the event panel or search |

## Set it up

You need a Mac, Node.js, a Google account, and Obsidian 1.11.4 or later on each device. The iPhone part assumes your vault already syncs to the phone, for example through iCloud.

Try it in a spare vault first.

### 1. Build the plugin

```sh
git clone https://github.com/anirudhchinthakindi/obsidiancalendar.git
cd obsidiancalendar
npm ci
npm run build
```

This makes `main.js`. Without a `local.json` file, the build can only read your calendars. That is enough for everything listed above.

To use the test event button in settings, create a separate Google calendar for testing. Then copy `local.example.json` to `local.json`, put that calendar's ID in `writableCalendars`, and build again. The plugin refuses to change any calendar that isn't in that list. Git ignores `local.json`, so your calendar ID stays on your computer.

`noteVaults` in the same file is optional. Put your vault's name there if your events contain `obsidian://open` links to notes, and the plugin will show them as note links.

### 2. Install it

Copy `main.js`, `manifest.json` and `styles.css` into this folder in your vault:

```
.obsidian/plugins/vault-calendar/
```

In Obsidian, go to Settings > Community plugins, allow community plugins, and turn on Obsidian Calendar. Restart Obsidian if it isn't listed.

### 3. Create your own Google sign-in

The plugin signs in through a Google app that you own.

1. Open [Google's Personal app setup](https://console.cloud.google.com/auth/overview/personal) with the account that has your calendars. Only the account that creates a Personal app can use it, and the type [can't be changed later](https://support.google.com/cloud/answer/15549945?hl=en).
2. Choose Desktop app as the application type.
3. Copy the client ID and client secret straight into the plugin's settings. Don't put them in a note or a screenshot.
4. Open the [Google Calendar API page](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com), check that the same project is selected, and click Enable.
5. In the plugin's settings, click Sign in with Google and finish in your browser.
6. Click Check connection. It should say "Working" and list your calendars.

### 4. Connect the iPhone

1. Wait for the plugin to sync to the phone, then turn it on under Settings > Community plugins there.
2. On the Mac, open the plugin's settings and click Show code.
3. Scan the code with the iPhone's Camera app, open the link, and tap Connect. You can also copy the code and paste it into the plugin's settings on the phone.

The code gives access to your calendars, so don't share it or screenshot it. It disappears after 60 seconds.

### 5. Open the calendar

Use the calendar icon in the left ribbon, or run the "Open calendar" command. "Search events" is a command too.

For a Home Screen icon on the iPhone, copy the link from the plugin's settings. In the Shortcuts app, make a shortcut with Open URLs, paste the link, and add the shortcut to your Home Screen.

## Widgets and alerts

An Obsidian plugin can't make iPhone widgets, and iOS pauses Obsidian soon after you leave it, so the plugin can't send reminders either. Google's own Calendar app covers both, since the events are the same. Install it, sign in with the same account, and turn on its notifications. Google explains [how to add its widgets](https://support.google.com/calendar/answer/10249848?hl=en&co=GENIE.Platform%3DiOS).

## Privacy and safety

- The plugin contacts Google only. It has no analytics.
- Your sign-in is kept in Obsidian's secret storage on each device. It is never written to the vault, which matters if the vault syncs.
- Saved events stay in Obsidian's local storage on the device. Disconnect clears them.
- It asks Google for two permissions: read and change events (`calendar.events`), and see your list of calendars (`calendar.calendarlist.readonly`).
- Event text is treated as untrusted. It is never inserted as raw HTML. Links open only if they are `http`, `https`, or a note link to a vault you listed.
- The code refuses to write to a calendar that isn't in your `local.json`.

Disconnect signs out one device. To sign out all of them, remove the app in your [Google account's connections](https://myaccount.google.com/connections).

## Update, reconnect or remove

To update, pull the new code, run `npm ci` and `npm run build`, copy the three files again, and restart Obsidian.

If the sign-in stops working, click Disconnect, then sign in again on the Mac. Show a new code to reconnect the phone.

To remove the plugin, click Disconnect on each device first. Then uninstall it from Settings > Community plugins. Your Google events aren't affected.

## Known limits

- No creating, editing, moving or deleting events yet, apart from the test event in settings.
- Being offline is view only, and will stay that way after editing arrives.
- I've used it on one Mac and one iPhone. Windows, Linux, Android and iPad are untested.
- Google says Personal apps skip the 7-day sign-in expiry that test apps have. The first 8-day check is due on January 9, 2027, so I can't confirm it yet.

## Roadmap

Each phase gets its own pull request.

| Phase | What it covers | Status |
|---|---|---|
| 0 | Check Google and Obsidian's rules, and plan | Done |
| 1 | Sign in on the Mac and connect the iPhone | Done |
| 2 | Views, search and the event panel | Done |
| 3 | Create, edit, move and delete events, including repeating events and guests | In progress |
| 4 | Link events to notes | Planned |
| 5 | Install in my main vault and use it for a week | Planned |

Booking pages, creating Zoom or Teams meetings, offline editing and other calendar services aren't planned.

## Development

```sh
npm run build   # type-check, then bundle main.js
npm test        # bundle main.js, then run the tests against a fake Google server
```

The tests never contact Google. There are 49, and they cover paging, expired tokens, lost connections, daylight saving changes, events from other time zones, lookalike meeting links and HTML in descriptions.

`tests/e2e` runs the real Obsidian app on Linux with a fake Google behind it. It needs `xvfb-run`, Playwright and a copy of Obsidian. The Playwright path is set at the top of `tests/e2e/app.mjs`, and `OBSIDIAN` points to the app.

```sh
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs         # Mac size
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs phone   # iPhone size
```

Phone mode only imitates an iPhone. Touch behavior still has to be checked on a real one.

| File | What it does |
|---|---|
| `src/main.ts` | Starts the plugin, its commands and its settings |
| `src/auth.ts`, `src/crypto.ts` | Google sign-in and the iPhone code |
| `src/google.ts` | Google Calendar requests and the write guard |
| `src/store.ts` | Saves events on the device and refreshes them |
| `src/model.ts` | Dates, descriptions, links and meeting detection |
| `src/view.ts`, `src/swipe.ts` | Calendar screens and touch gestures |
| `src/panel.ts` | The event panel |
| `src/search.ts`, `src/searchpane.ts` | Search |
| `src/local.ts` | Reads the values from `local.json` at build time |

## Credits

The calendar grid is [FullCalendar](https://fullcalendar.io). Parts of the sign-in and Google request code are adapted from [Google Calendar Tasks Sync](https://github.com/PubCyBerry/obsidian-google-cal-sync). Both use the MIT License. Full notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project isn't affiliated with Google, Notion or Obsidian.
