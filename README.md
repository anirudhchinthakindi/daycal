# DayCal

DayCal lets you view, search and edit your Google Calendar inside Obsidian on a Mac and an iPhone. Google keeps the events. The plugin talks to Google directly, so there is no server in between and no copy of your events in your vault.

I built it to stop using Notion Calendar and keep my schedule in the same app as my notes. It is a personal project, so it isn't in Obsidian's community plugin list and you build it yourself.

For now it only changes calendars that you list by ID when you build it, and every other calendar is view only. I'm testing it on two spare calendars before I let it touch my real ones. Version 0.4.0 adds event notes.

![Week view on a Mac with made-up events](docs/mac-timeGridWeek-light.png)

The screenshots use invented events, and the days are overfull on purpose to test crowding.

## What works now

On a Mac:

- Day, week, month and agenda views in a full tab, with a small month calendar on the left.
- Every calendar on your Google account in its Google color, each with a checkbox to hide it. Drag the dots beside a name to reorder the list. Each device keeps its own order.
- Sideways trackpad scrolling that slides the days along with your fingers. A week can stop on any day, so you can look at Thursday to Wednesday. The month and agenda turn a page at a time.
- An optional second time zone column.

On an iPhone:

- Day, 3-day and agenda views. Swipe to change days.
- Pinch up or down to change how tall the hours are.
- Tap an event to open its details in a sheet.
- Hold an empty time to create an event, or hold an event to drag it.
- A link you can put on the Home Screen to open the calendar.

On both:

- Search as you type across titles, descriptions, locations and guests. Saved events show first, then Google adds matches from any date. Hidden calendars are searched too.
- An event panel with the title, time, calendar, description, links, attached files, guests and reminders.
- A red line at the current time, with the time beside it. Events that have ended are grayed out.
- Checklists in descriptions, written as `- [ ] item` or `- [x] item`. On a calendar you can edit, click a box to tick it.
- One Join button for Zoom, Microsoft Teams or Google Meet. It checks the link's real host name, so a lookalike address doesn't get a button.
- Saved events when you're offline, with the time of the last update.

<p>
  <img src="docs/mac-edit-light.png" alt="Editing an event on a Mac" width="560">
  <img src="docs/phone-timeGridDay-light.png" alt="Day view at iPhone size" width="190">
  <img src="docs/phone-edit-light.png" alt="Editing an event at iPhone size" width="190">
</p>

## Editing events

Create an event with the + button, by dragging across an empty time on the Mac, or by holding an empty time on the iPhone. Drag an event to move it, or drag its top or bottom edge to change when it starts or ends. Times snap to 15 minutes. After a move, a message with an Undo button stays up for 8 seconds.

To change an event, open it and click the part you want to change, such as the title, the time or a line of the description. The form opens there, ready to type. The + buttons under the details add what the event doesn't have yet.

The form has these fields:

- Title, start and end, all day, and repeat
- Calendar. You pick it when you create the event, and you can change it later from the form or the event panel.
- Description, as plain text, a checklist, or both. Drag a checklist item to reorder it.
- Links
- A Google Meet link, or a pasted link from Zoom, Teams or anything else. The form shows the link, and the X beside it takes it off the event
- Location, guests and reminders

Repeating events ask whether to change this event, this and following events, or all of them.

If an event has guests, the plugin asks before it saves. You choose whether Google emails them, and you can cancel. Google sends the email, and it can land in spam for someone who hasn't been in touch with you before. It helps if they add you to their contacts.

If someone changed the event somewhere else while you were editing, nothing is saved until you choose a version. Both are shown side by side.

Google has some rules the plugin can't get around:

- One date of a repeating event can't move to another calendar. The whole series moves.
- Birthdays, focus time and out of office events stay in the calendar they were made in.
- Editing needs a connection. When you're offline, the buttons are off and nothing is queued for later.

## Event notes

An event can have a note in your vault. Open the event and click + Note to make a new one or link one you already have. Nothing is created until you ask.

- New notes go in `Library/Event Notes`. You can change the folder in the plugin's settings.
- To start from a template, put its path in the settings. `{{title}}`, `{{date}}` and `{{time}}` are filled in from the event.
- For a repeating event, you choose between a note for that date and one for every date.

The link is a property named `event` in the note. The plugin never writes a link to your vault into the Google event. The note gets an Open in calendar button under its properties, and there is an "Open the event of this note" command.

![An event with its note on a Mac](docs/mac-note-light.png)

If an event gets a new ID, for example when you split a series, the plugin updates the property. Deleting an event leaves its note alone. If you move an event in another app, its note loses track of it, and the plugin tells you so when you click the button.

If two notes point at the same event, the event shows both and the plugin changes neither.

## Keyboard shortcuts

These work on the Mac while the calendar is focused and you aren't typing.

| Key | Action |
|---|---|
| `C` | Create an event |
| `E` | Edit the open event |
| `Delete` | Delete the open event, after asking |
| `⌘Z` | Undo the last move |
| `T` | Go to today |
| `D`, `W`, `M`, `A` | Day, week, month or agenda |
| `←`, `→` or `K`, `J` | Back or forward |
| `/` | Search |
| `⌘Enter` | Save the event form |
| `Esc` | Close the event panel or search |
| `?` | Show this list |

## Set it up

You need a Mac, Node.js, a Google account, and Obsidian 1.11.4 or later on each device. The iPhone part assumes your vault already syncs to the phone, for example through iCloud.

Try it in a spare vault first.

### 1. Build the plugin

```sh
git clone https://github.com/anirudhchinthakindi/vaultcalendar.git
cd vaultcalendar
npm ci
npm run build
```

This makes `main.js`. Without a `local.json` file, the build can only read your calendars. That is enough for viewing and searching.

To edit events, copy `local.example.json` to `local.json`, put the IDs of the calendars you want to change in `writableCalendars`, and build again. A calendar's ID is in Google Calendar on the web, under that calendar's settings, in Integrate calendar. The plugin refuses to change any calendar that isn't in the list. Git ignores `local.json`, so your calendar IDs stay on your computer.

Start with two spare calendars. When two or more are listed, the plugin's settings show a Run checks button. It creates, changes, moves and deletes its own events in the first two, compares the results with what Google saved, and cleans up. It emails no one.

`noteVaults` in the same file is optional. Put your vault's name there if your events contain `obsidian://open` links to notes, and the plugin will show them as note links.

### 2. Install it

Copy `main.js`, `manifest.json` and `styles.css` into this folder in your vault:

```
.obsidian/plugins/vault-calendar/
```

In Obsidian, go to Settings > Community plugins, allow community plugins, and turn on DayCal. Restart Obsidian if it isn't listed.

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

Use the calendar icon in the left ribbon, or run the "Open calendar" command. "Create event" and "Search events" are commands too.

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

- Being offline is view only.
- Editing is still limited to two spare calendars. All 17 live checks passed on them with version 0.3.2.
- A series split with "this and following" becomes two series in Google, so a later change to all events reaches only one of them. A note for every date stays with the earlier dates.
- I've used it on one Mac and one iPhone. Windows, Linux, Android and iPad are untested.
- Google says Personal apps skip the 7-day sign-in expiry that test apps have. The first 8-day check is due on January 9, 2027, so I can't confirm it yet.

## Roadmap

| Phase | What it covers | Status |
|---|---|---|
| 0 | Check Google and Obsidian's rules, and plan | Done |
| 1 | Sign in on the Mac and connect the iPhone | Done |
| 2 | Views, search and the event panel | Done |
| 3 | Create, edit, move and delete events, including repeating events and guests | Done on spare calendars |
| 4 | Link events to notes, then review the whole design | Built, in review |
| 5 | Install in my main vault and use it for a week | Planned |
| 6 | Submit it to Obsidian's community plugin directory | Planned |

Booking pages, creating Zoom or Teams meetings, offline editing and other calendar services aren't planned.

## Development

```sh
npm run build   # type-check, then bundle main.js
npm test        # bundle main.js, then run the tests against a fake Google server
```

The tests never contact Google. There are 92. They cover paging, expired tokens, lost connections, daylight saving changes, events from other time zones, lookalike meeting links and HTML in descriptions. The editing tests add repeating events, moves between calendars, edits that clash, guest emails, event notes, and a connection that drops halfway through a save. After each of those, they check that no event was lost or doubled.

`tests/e2e` runs the real Obsidian app on Linux with a fake Google behind it. It needs `xvfb-run`, Playwright and a copy of Obsidian. The Playwright path is set at the top of `tests/e2e/app.mjs`, and `OBSIDIAN` points to the app.

```sh
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs         # Mac size
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs phone   # iPhone size
OBSIDIAN=/path/to/obsidian node tests/e2e/edit.mjs             # editing, Mac size
OBSIDIAN=/path/to/obsidian node tests/e2e/edit.mjs phone       # editing, iPhone size
```

Phone mode only imitates an iPhone. Touch behavior still has to be checked on a real one.

| File | What it does |
|---|---|
| `src/main.ts` | Starts the plugin, its commands and its settings |
| `src/auth.ts`, `src/crypto.ts` | Google sign-in and the iPhone code |
| `src/google.ts` | Google Calendar requests and the write guard |
| `src/store.ts` | Saves events on the device and refreshes them |
| `src/edit.ts`, `src/repeat.ts` | Saving, moving, deleting, undo, clashes and repeat rules |
| `src/form.ts`, `src/checklist.ts` | The event form and the checklist editor |
| `src/dialogs.ts` | Questions about repeats, guests and clashes |
| `src/livecheck.ts` | The checks that run on two real calendars |
| `src/model.ts` | Dates, descriptions, links and meeting detection |
| `src/view.ts` | Calendar screens |
| `src/slide.ts`, `src/swipe.ts` | Sliding the days, page turns and touch gestures |
| `src/panel.ts` | The event panel |
| `src/notes.ts`, `src/link.ts` | Event notes and the links between notes and events |
| `src/search.ts`, `src/searchpane.ts` | Search |
| `src/local.ts` | Reads the values from `local.json` at build time |

## Credits

The calendar grid is [FullCalendar](https://fullcalendar.io). Parts of the sign-in and Google request code are adapted from [Google Calendar Tasks Sync](https://github.com/PubCyBerry/obsidian-google-cal-sync). Both use the MIT License. Full notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project isn't affiliated with Google, Notion or Obsidian.
