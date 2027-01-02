# Changelog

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
