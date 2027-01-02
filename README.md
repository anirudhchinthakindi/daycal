# DayCal

DayCal lets you view, search and edit your Google Calendar inside Obsidian on a Mac and an iPhone. It can show your iCloud calendars next to it. Google and iCloud keep the events, and the plugin talks to each of them directly, with no server in between.

I built it to stop using Notion Calendar and keep my schedule in the same app as my notes. The layout, the look and most of the shortcuts follow Notion Calendar. You can install it from [Obsidian's plugin directory](https://community.obsidian.md/plugins/daycal).

What it needs, and what it connects to:

- A Google account, and a free Google sign-in that you create for yourself (steps below). iCloud calendars are optional and need an Apple account.
- Network access to Google (`accounts.google.com`, `oauth2.googleapis.com` and `www.googleapis.com`), and to iCloud's calendar server if you connect it. Nothing is sent anywhere else, and there is no analytics.

Version 0.6.2 is built and tested against stand-ins for Google and iCloud. I haven't used it for a normal week yet, so try it in a spare vault first.

![Week view on a Mac with made-up events](docs/mac-timeGridWeek-light.png)

The screenshots use invented events, and the days are overfull on purpose to test crowding.

## What works now

On a Mac:

- Day, week, month and agenda views in a full tab, or any number of days from 1 to 9. The view menu also shows or hides weekends, declined events and week numbers.
- A sidebar with a small month and your calendars, grouped by account. Click the eye to hide a calendar and drag the dots to reorder the list. Click a name to see its coming events, change its color on your devices, or make it the one new events go to.
- A right panel. It shows the open event, or else a search box, what's next and the shortcuts I use most. Both side panels fold away.
- A command menu on `⌘K`. It runs any command and goes to a day you type, such as `fri`, `jan 5` or `in 2 weeks`.
- Sideways trackpad scrolling that slides the days along with your fingers. A week can stop on any day, so you can look at Thursday to Wednesday. The month and agenda turn a page at a time.
- Hours that get taller or shorter when you pinch the trackpad or press `+` and `-`.
- A second time zone column. Click the + above the hours to add one.
- Several events at once: Shift-click them, then drag, recolor, move to another calendar, mark free or busy, or delete them together.
- An optional item in the menu bar with your next event, and a menu with today's events and a Join link.

On an iPhone:

- Day, 3-day and agenda views. Swipe to change days.
- Pinch up or down to change how tall the hours are.
- Tap an event to open its details in a sheet.
- Hold an empty time to create an event. Hold an event to select it, with a menu above it for Cut, Copy, Duplicate and Delete. Keep holding to drag it, or pull its edges to change the time.
- A link you can put on the Home Screen to open the calendar.

On both:

- Search as you type across titles, descriptions, locations and guests. Saved events show first, then Google adds matches from any date. Hidden calendars are searched too.
- An event panel with the title, time, calendar, description, links, attached files, guests and reminders.
- A red line at the current time, with the time beside it. Events that have ended are grayed out.
- Checklists in descriptions, written as `- [ ] item` or `- [x] item`. On a calendar you can edit, click a box to tick it.
- A color, busy or free, and public or private for each event.
- Share availability: your open times over the coming days as text, ready to paste into a message.
- One Join button for Zoom, Microsoft Teams or Google Meet. It checks the link's real host name, so a lookalike address doesn't get a button.
- Editing without internet. Changes wait on the device and are sent when you're back online.
- Tasks: pick the calendars that hold them, and their events get a checkbox and a list.
- Reminders while Obsidian is open.
- Links to your Google booking pages, ready to copy or add to an event.

<p>
  <img src="docs/mac-edit-light.png" alt="Editing an event on a Mac" width="560">
  <img src="docs/phone-timeGridDay-light.png" alt="Day view at iPhone size" width="190">
  <img src="docs/phone-edit-light.png" alt="Editing an event at iPhone size" width="190">
  <img src="docs/phone-hold-light.png" alt="The menu above a held event at iPhone size" width="190">
  <img src="docs/phone-tasks-light.png" alt="The task list at iPhone size" width="190">
</p>

## Editing events

Create an event with the + button, by dragging across or double-clicking an empty time on the Mac, or by holding an empty time on the iPhone. Drag the top or bottom edge of an event to change when it starts or ends.

Drag an event to move it. It stays under the pointer or your finger, and an outline shows where it will land. To put it on a day that isn't on screen, hold it at the left or right side. The days slide past until you move it away from the side, and a month turns to the next one. Drag it to the all-day row to drop its time, or out of there to give it one. Press Escape, or let go above the calendar, to put it back. Times snap to 15 minutes.

On the Mac, clicking an empty spot closes the open event, the same as Escape. If you've typed something, DayCal asks before dropping it.

After a change, a message with an Undo button stays up for 8 seconds. `⌘Z` takes back the last change too, and pressing it again goes further back, up to 50 changes since Obsidian was opened. It also brings back a deleted event. `⇧⌘Z` makes the change again. If someone else has changed the same event since, DayCal leaves it alone and says so.

To change an event, open it and click the part you want to change, such as the title, the time or a line of the description. The form opens there, ready to type. The + buttons under the details add what the event doesn't have yet.

The form has these fields:

- Title, start and end, all day, and repeat
- Calendar. You pick it when you create the event, and you can change it later from the form or the event panel.
- Description, as plain text, a checklist, or both. Drag a checklist item to reorder it.
- Links
- A Google Meet link, or a pasted link from Zoom, Teams or anything else. The form shows the link, and the X beside it takes it off the event
- Location, guests and reminders. A guest can be marked optional.
- Color, busy or free, and who can see it. iCloud events have no color of their own.
- A booking page link, if you saved one in the settings

An event you're invited to has Going, Maybe and Not going buttons. A repeating one asks whether you mean this date or all of them. The reply works even when the organizer hides the guest list. An event in a calendar you can only view has no buttons, because Google doesn't let you answer from there.

On the Mac, right-click an event for its colors, your reply, and Cut, Copy and Duplicate.

Repeating events ask whether to change this event, this and following events, or all of them.

If an event has guests, the plugin asks before it saves. You choose whether Google emails them, and you can cancel. Google sends the email, and it can land in spam for someone who hasn't been in touch with you before. It helps if they add you to their contacts.

If someone changed the event somewhere else while you were editing, nothing is saved until you choose a version. Both are shown side by side.

Google has some rules the plugin can't get around:

- One date of a repeating event can't move to another calendar. The whole series moves.
- Birthdays, focus time and out of office events stay in the calendar they were made in.

### Without internet

You can create, change, move and delete events offline. They show up right away, and a line at the top says how many changes are waiting. Press it to see the list, where you can also drop a change.

When the connection is back, each change is sent once. If the event was changed somewhere else in the meantime, or if its guests might get an email, the plugin asks before it sends that change. Waiting changes stay on the device they were made on, so open Obsidian there again to send them.

Moving an event between Google and iCloud needs a connection.

## Tasks

If you keep tasks as events, turn on their calendars under Tasks in the plugin's settings. Each event in them gets a checkbox on the calendar and in its panel. The task list shows what is overdue, due today, in the next 7 days and later. Open it with the checklist button next to the search button, or with the "Show tasks" command.

Google Calendar's own app doesn't show the checkbox. The plugin stores it in a private field of the event.

## iCloud calendars

1. Make an [app-specific password](https://support.apple.com/121539) for your Apple account. Your account needs two-factor authentication.
2. In the plugin's settings, enter your Apple account email and that password under iCloud calendars, and click Connect. Do this on each device.

Never enter your Apple account's own password. The plugin rejects anything that isn't shaped like an app-specific one.

iCloud works a little differently from Google:

- iCloud emails guests by itself whenever an event changes, and an app can't turn that off. So events with guests are view only, and you can't add guests to an iCloud event.
- An event can move between Google and iCloud. The plugin makes the copy first and deletes the original after that. Event colors don't come along, and attached files become links. Undo brings the original back with everything it had.
- A repeating event in which single dates were changed can't cross over.

Make a calendar named `DayCal Test` in iCloud to get a button that tries every kind of change on it. It only touches that calendar. I've tested this part against a stand-in for iCloud, not the real one yet.

## Booking pages

Google's [booking pages](https://support.google.com/calendar/answer/10729749) let people pick a time with you. Google has no way for other apps to list them, so make the page in Google Calendar and add its link in the plugin's settings. Then you can copy it from the calendar list, or put it in an event's description.

## Event notes

An event can have a note in your vault. Open the event and click + Note to make a new one or link one you already have. Nothing is created until you ask.

- New notes go in `Library/Event Notes`. You can change the folder in the plugin's settings.
- To start from a template, put its path in the settings. `{{title}}`, `{{date}}` and `{{time}}` are filled in from the event.
- `obsidian://open` links in a description open the note when they name this vault. If you renamed the vault, add its older names in the settings, under Event notes.
- For a repeating event, you choose between a note for that date and one for every date.

The link is a property named `event` in the note. The plugin never writes a link to your vault into the Google event. The note gets an Open in calendar button under its properties, and there is an "Open the event of this note" command.

![An event with its note on a Mac](docs/mac-note-light.png)

If an event gets a new ID, for example when you split a series, the plugin updates the property. Deleting an event leaves its note alone. If you move an event in another app, its note loses track of it, and the plugin tells you so when you click the button.

If two notes point at the same event, the event shows both and the plugin changes neither.

## Keyboard shortcuts

These work on the Mac while the calendar is focused and you aren't typing.

| Key | Action |
|---|---|
| `⌘K` | Command menu |
| `C` | Create an event |
| `⌘F` or `/` | Search |
| `.` | Go to a date |
| `T` | Go to today |
| `←`, `→` or `K`, `J` | Back or forward |
| `N`, `B` | Next or previous event |
| `D`, `W`, `M`, `A` | Day, week, month or agenda |
| `1` to `9` | Show that many days |
| `+`, `-`, `0` | Taller, shorter or usual hours |
| `` ` ``, `\` | Fold the left or right panel |
| `S` | Share availability |
| `L` | List tasks |
| `E` | Edit the open event |
| `⌘X`, `⌘C`, `⌘V`, `⌘D` | Cut, copy, paste at the mouse pointer, duplicate |
| `⌘A`, Shift-click | Select every event on screen, or one more |
| `Delete` | Delete the open or selected events, after asking |
| `⌘Z`, `⇧⌘Z` | Undo or redo |
| `⌘Enter` | Save the event form |
| `Esc` | Close the panel |
| `?` | Show this list |

## Set it up

You need a Mac, a Google account, and Obsidian 1.11.4 or later on each device. The iPhone part assumes your vault already syncs to the phone, for example through iCloud.

Try it in a spare vault first.

### 1. Install it

1. Open [DayCal in the directory](https://community.obsidian.md/plugins/daycal) and click Add to Obsidian. You can also search for DayCal in Obsidian, under Settings > Community plugins > Browse.
2. Click Install, then Enable. If Obsidian asks, allow community plugins first.

The listing is new, so Obsidian may not find DayCal in the app right away. Until it does, download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/anirudhchinthakindi/daycal/releases/latest) and copy them into this folder in your vault:

```
.obsidian/plugins/daycal/
```

Then turn on DayCal under Settings > Community plugins. Restart Obsidian if it isn't there.

Once you sign in, DayCal can change every calendar that Google lets you edit.

### 2. Build it yourself (optional)

Skip this if you installed it above. You need Node.js:

```sh
git clone https://github.com/anirudhchinthakindi/daycal.git
cd daycal
npm ci
npm run build
```

This makes `main.js`. The other two files are already in the folder. Copy all three into the plugin folder above.

To try it without risk, make a test copy first. Copy `local.example.json` to `local.json`, put the IDs of one or two spare calendars in `writableCalendars`, and build again. A calendar's ID is in Google Calendar on the web, under that calendar's settings, in Integrate calendar. A test copy refuses to change any calendar that isn't in the list, iCloud ones included. Git ignores `local.json`, so your calendar IDs stay on your computer.

With two or more listed, the plugin's settings show a Run checks button. It creates, changes, moves and deletes its own events in the first two, compares the results with what Google saved, and cleans up. It emails no one. `npm run build -- --release` ignores the list and makes the copy for daily use.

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

Reminders show as notifications on the Mac while Obsidian is running, even behind other windows. iOS pauses Obsidian soon after you leave it, so on the iPhone they only show while it's open. For alerts that always arrive, install Google's own Calendar app, sign in with the same account and turn on its notifications.

An Obsidian plugin can't make iPhone widgets. There are two ways around that:

- Google's Calendar app has [Home Screen and Lock Screen widgets](https://support.google.com/calendar/answer/10249848?hl=en&co=GENIE.Platform%3DiOS), and it shows the same events.
- The plugin can keep a note with the next 7 days, which [Obsidian's own View note widget](https://obsidian.md/help/widgets) can show. That widget needs iOS 18 or later. Turn on "Keep an agenda note" in the plugin's settings, on one device only. The note is only as fresh as the last time Obsidian was running there.

The agenda note is called `Calendar agenda.md` at first. You can rename or move it, and the plugin follows. Anything you type in it gets replaced. If you already have a note with that name, the plugin leaves it alone and tells you.

The menu bar item is off until you turn it on in the settings. It's there while an Obsidian window with the vault is open.

## Privacy and safety

- The plugin contacts Google, and iCloud if you connect it. It has no analytics.
- Your Google sign-in and your iCloud app-specific password are kept in Obsidian's secret storage on each device. They are never written to the vault, which matters if the vault syncs.
- Saved events and waiting changes stay in Obsidian's local storage on the device. Disconnect clears them.
- Event titles end up in the vault only if you make a note from an event or turn on the agenda note.
- DayCal goes through the list of notes in your vault to find the ones that belong to an event, and to let you pick one when you click Link an existing note. It looks only at each note's `event` property. Note names never leave your device.
- It copies text to the clipboard only when you press a copy button, such as the one beside a meeting link or for the iPhone code. It never reads the clipboard.
- It asks Google for two permissions: read and change events (`calendar.events`), and see your list of calendars (`calendar.calendarlist.readonly`).
- Event text is treated as untrusted. It is never inserted as raw HTML. Links open only if they are `http`, `https`, or an `obsidian://open` link that names this vault or one of its older names.
- A test copy refuses to write to a calendar that isn't in its list.

Disconnect signs out one device, from iCloud too. To sign out all of them, remove the app in your [Google account's connections](https://myaccount.google.com/connections). For iCloud, delete the app-specific password in your Apple account.

## Update, reconnect or remove

To update, go to Settings > Community plugins in Obsidian and click Check for updates. If you copied the files in by hand, you can also download the three files from the [latest release](https://github.com/anirudhchinthakindi/daycal/releases/latest), replace the old ones, and restart Obsidian. If you build it yourself, pull the new code, run `npm ci` and `npm run build`, and copy the files again. Your sign-in and settings stay.

If the sign-in stops working, check that no changes are waiting to be sent, because Disconnect drops them after asking. Then click Disconnect and sign in again on the Mac. Show a new code to reconnect the phone.

To remove the plugin, click Disconnect on each device first. Then uninstall it from Settings > Community plugins. Your events aren't affected. Event notes and the agenda note stay in your vault.

## Known limits

- All 17 live editing checks passed on two spare Google calendars with version 0.3.2. They haven't been run again since, and the iCloud ones haven't been run at all.
- If the same invitation is in several of your calendars, it's drawn once. You can turn that off in the settings.
- When you change several events together, repeating ones change on those dates only. Moving one to another calendar takes its whole series.
- Notion databases don't show up, and an event can't block time on a second calendar.
- Only Google and iCloud are supported. Creating Zoom or Teams meetings isn't, but you can paste their links.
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
| 4 | Link events to notes, then review the whole design | Done |
| 5 | Offline editing, tasks, reminders, iCloud and the rest of version 0.5.0. Then install it in my main vault and use it for a week | Installed, trial not started |
| 6 | Submit it to Obsidian's community plugin directory | [Listed](https://community.obsidian.md/plugins/daycal) |

## Development

```sh
npm run build   # type-check, then bundle main.js
npm run lint    # Obsidian's own rules for plugins
npm test        # bundle main.js, then run the tests against a fake Google and iCloud
```

The tests never contact Google or Apple. There are 200. They cover paging, expired tokens, lost connections, daylight saving changes, events from other time zones, lookalike meeting links and HTML in descriptions. The editing tests add repeating events, moves between calendars, edits that clash, guest emails, event notes, offline changes, moves between Google and iCloud, and a connection that drops halfway through a save. After each of those, they check that no event was lost or doubled.

Pushing a new version number in `manifest.json` to main drafts a GitHub release with the three install files attached. I publish the draft by hand. [CHANGELOG.md](CHANGELOG.md) lists what changed.

`tests/e2e` runs the real Obsidian app on Linux with a fake Google and iCloud behind it. It needs `xvfb-run`, Playwright and a copy of Obsidian. The Playwright path is set at the top of `tests/e2e/app.mjs`, and `OBSIDIAN` points to the app.

```sh
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs         # Mac size
OBSIDIAN=/path/to/obsidian node tests/e2e/behavior.mjs phone   # iPhone size
OBSIDIAN=/path/to/obsidian node tests/e2e/edit.mjs             # editing, Mac size
OBSIDIAN=/path/to/obsidian node tests/e2e/edit.mjs phone       # editing, iPhone size
```

The others are `tools` (the command menu, settings and changing several events), `hold`, `move` (dragging events to other days, clicking beside them and replying), `offline`, `extras` (reminders, tasks and booking pages), `icloud` and `outside` (the menu bar and the agenda note).

Phone mode only imitates an iPhone. Touch behavior still has to be checked on a real one.

| File | What it does |
|---|---|
| `src/main.ts` | Starts the plugin, its commands and its timers |
| `src/settings.ts`, `src/device.ts` | Settings, and the choices that stay on one device |
| `src/google/auth.ts`, `src/google/crypto.ts` | Google sign-in and the iPhone code |
| `src/google/google.ts` | Google Calendar requests and the write guard |
| `src/google/edit.ts` | Saving, moving, deleting, undo and clashes, for Google and iCloud |
| `src/icloud/` | iCloud's calendar server and event files, and the switch between the two services |
| `src/google/livecheck.ts`, `src/icloud/livecheck.ts` | The checks that run on real test calendars |
| `src/data/store.ts` | Saves events on the device and refreshes them |
| `src/data/changes.ts` | Changes that wait for a connection |
| `src/data/repeat.ts` | Repeat rules |
| `src/data/model.ts` | Dates, descriptions, links and meeting detection |
| `src/data/search.ts`, `src/data/tasks.ts`, `src/data/booking.ts` | Search, task groups and booking links |
| `src/notes.ts`, `src/data/link.ts` | Event notes and the links between notes and events |
| `src/reminders.ts`, `src/agenda.ts`, `src/menubar.ts` | Reminders, the agenda note and the menu bar item |
| `src/data/dates.ts`, `src/data/free.ts` | Typed days, week numbers and open times |
| `src/ui/view.ts` | Calendar screens |
| `src/ui/commands.ts`, `src/ui/upcoming.ts`, `src/ui/availability.ts` | The command menu, one calendar's events, and sharing open times |
| `src/ui/form.ts`, `src/ui/checklist.ts` | The event form and the checklist editor |
| `src/ui/panel.ts`, `src/ui/dialogs.ts`, `src/ui/sheets.ts` | The event panel, questions, and the iPhone's sheets |
| `src/ui/move.ts`, `src/ui/slide.ts` | Dragging events, and sliding through the days |
| `src/ui/swipe.ts`, `src/ui/hold.ts` | Touch gestures and the hold menu |
| `src/local.ts` | Reads the values from `local.json` at build time |

## Credits

The calendar grid is [FullCalendar](https://fullcalendar.io). Parts of the sign-in and Google request code are adapted from [Google Calendar Tasks Sync](https://github.com/PubCyBerry/obsidian-google-cal-sync). Both use the MIT License. iCloud's event files are read with [ical.js](https://github.com/kewisch/ical.js), under the Mozilla Public License 2.0. Full notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This project isn't affiliated with Google, Apple, Notion or Obsidian. Its own code is under the [MIT License](LICENSE).
