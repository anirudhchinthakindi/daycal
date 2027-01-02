# Changelog

## 0.6.2

- Dragging an event feels smoother. It follows the pointer or your finger, an outline shows where it will land, and it settles into place when you let go.
- Hold an event at the left or right side while dragging, and the calendar moves to other days, weeks or months so you can drop it there. Escape puts it back.
- On the Mac, clicking an empty spot closes the open event, the same as Escape. It asks first if you have unsaved changes.
- Going, Maybe and Not going work for invitations with a hidden guest list, and for events that changed since they were loaded. Repeating invitations ask whether you mean this date or all of them.
- When you reorder calendars, the row follows the pointer and the others slide out of its way.
- The month name and the small calendar keep up while you scroll through the days.

## 0.6.1

- `obsidian://open` links in an event's description open the note when they name this vault. If you renamed the vault, list its older names in the settings, under Event notes, and old links work too.

## 0.6.0

DayCal now looks and works much more like Notion Calendar.

New look:

- A header with the month in large type, a view menu and buttons that fold both side panels.
- Events have rounder corners, a stronger color bar and a fuller color. Today's date is in a red square, and the time now is a red pill.
- The calendar list is grouped by account, with an eye to hide each calendar.
- The right panel shows a search box, your next event and the main shortcuts when no event is open.

New on the Mac:

- A command menu (Cmd+K) that also goes to a day you type.
- Any number of days from 1 to 9, without weekends if you like.
- Shift-click several events to move, recolor or delete them together.
- Double-click an empty time to create an event.
- Colors, free or busy and your reply in the right-click menu.
- Redo (Shift+Cmd+Z), and keys for the next and previous event.
- Taller or shorter hours, and an all-day row that folds.
- Add a second time zone from the corner above the hours.

New on both:

- Set an event's color, busy or free, and who can see it. Mark guests as optional.
- Click a calendar's name for its coming events, its color and to make it the default for new events.
- Share your availability as text.
- Settings for 12 or 24-hour time, week numbers and declined events. An invitation that is in several calendars is drawn once.

## 0.5.2

- The calendar moves more smoothly. Clicking, dragging and refreshing now redraw only the events that changed. Before, every event on screen was drawn again each time.
- A dragged, moved or deleted event changes on screen at once, without waiting for Google.
- Undo works for every change: new events, edits, moves, ticked boxes and deletes, on one date or a whole series. Press Cmd+Z again to go further back, up to 50 changes. Ctrl+Z works too.
- The description editor has its own undo and redo.
- Cmd+F opens search.
- On the Mac, the Undo message sits at the bottom of the calendar and no longer covers the + button.

## 0.5.1

- Events that only touch, such as one ending at 2:30 and the next starting at 2:30, no longer sit side by side as if they overlapped. Short events are now drawn no taller than the time they take when another follows.
- On Obsidian 1.13 and later, DayCal's settings show up in the settings search.
- Fixed what Obsidian's plugin review found in 0.5.0.

## 0.5.0

First public release.
