# Release note: Collier-Work-01

Work-01 ("the work surface") makes Collier a place to work in, not only to look
at. You stay in the table and the detail beside it, do everything from the
keyboard, and find views and issues again without losing your place. The
target size stays 10,000 issues.

## What changed

- **The detail beside the table** (Epic B).
  - Enter opens an issue in a pane next to the list instead of a modal panel.
    The list stays usable, with its filter, sort and scroll position.
  - With the detail open, j/k move to the next issue and the detail follows.
  - Enter moves into the detail and Escape returns to the same row.
  - F6 moves between sidebar, list and detail. Cmd/Ctrl+. hides and shows the
    detail.
  - The width can be dragged and is kept.
  - Windows narrower than 1000 px keep the panel over the list.
  - The column sort is now kept per workspace.
- **Five areas** (Epic C).
  - The sidebar switches between Work, Plan, Agents, Repository and Tools
    (Cmd/Ctrl+Shift+1…5, or the arrow keys in the switcher), instead of twelve
    flat entries plus a workspace menu.
  - Each area opens at its last view.
  - The command palette finds issues by id and title.
- **Finding things again** (Epic D). These are local settings per workspace,
  never bd state, and they survive a restart.
  - Back and forward through opened issues and views: Cmd/Ctrl+[ and ],
    Alt+←/→, the mouse's side buttons, and two buttons in the page header.
  - Favourites: `s` on a row, or the star in the detail.
  - Saved filters: Alt+1…9 applies one. On a saved filter, F2 renames it,
    Alt+↑/↓ moves it and Delete removes it.
- **Feedback** (Epic E).
  - A row whose write is in flight shows a spinner and is `aria-busy`.
  - «Signal to screen» has its first reference values (below).
- **Docs.** The user guide and the keyboard shortcut reference describe the
  new layout. Saved filters, favourites and history are listed as local
  settings in `docs/developer/state-management.md`.

## Fixes found on the way

- **`bd show` touched the snapshot.** In embedded workspaces `bd show` writes
  `.beads/last-touched`, and the watcher took that for a change. The snapshot
  was never current, so every detail asked bd (about 1.5 s at 10,000 issues).
  `last-touched` in an embedded store is no longer a signal, because the Dolt
  manifest reports real writes.
- **Reads counted as writes.** `bd lint`, `query`, `children` and similar
  reads, and every call with `--readonly` (the sync status), counted as writes
  and marked the snapshot stale. They are reads now.
- **Detail switch.** The detail preloads the two issues above and below the
  cursor and the row under the pointer.
- **Editors after a switch.** An editor draft no longer carries over to the
  next issue. A duplicated header and duplicated editors after a switch are
  fixed.

## Measured results

Measured in the cloud container: Linux x86_64, 4 cores, debug build, Xvfb and
WebKitGTK, bd 1.4.2, embedded storage. The raw data is in the project files
(`work-01/messungen/`). Times run from the key press or click until the detail
shows the new issue with its title (in-page clock, `requestAnimationFrame`).

**Switching between two issues in the detail, 10,000 issues:**

| What                                     | Before Work-01 |  After |
| ---------------------------------------- | -------------: | -----: |
| j/k with the detail open, p50            |              – |  57 ms |
| j/k with the detail open, p95            |              – |  80 ms |
| Click between two issues, p50            |          57 ms |  65 ms |
| Click between two issues, p95            |              – |  99 ms |
| Click on an issue not opened before, p50 |       1,480 ms |  68 ms |
| Click on an issue not opened before, p95 |       4,739 ms | 164 ms |

Before Work-01, j/k did not open anything and the detail was a modal panel.
The «before» click numbers are from the inventory (Epic A), with the drawer.

**Signal to screen** is the time from an external `bd update` finishing until
the changed row is on screen:

| Size          |      p50 |      p95 | Of which `bd list` (p50) | Collier's own part |
| ------------- | -------: | -------: | -----------------------: | -----------------: |
| 208 issues    |   416 ms |   500 ms |                   230 ms |             ~26 ms |
| 10,000 issues | 1,806 ms | 4,017 ms |                 1,763 ms |             ~89 ms |

See [performance-reference.md](../developer/performance-reference.md#signal-to-screen)
for the stages.

## Known limitations

- **Change from outside.** A change made outside Collier is on screen after
  one full read by bd: about 0.4 s at 200 issues and about 1.8 s at 10,000.
  That is bd's read, not the frontend.
- **Measured in the cloud only.** The numbers come from a debug build under
  Xvfb in a cloud container. The desktop app on a fixed machine has no
  reference yet. The diagnostics window shows «Signal to screen» there.
- **Far jumps.** A click on a far issue that was never preloaded can take
  longer than 100 ms when the snapshot is stale, for example right after a
  write: then bd answers.
- **No tabs.** Out of scope for this wave: several issues open as tabs (G6),
  shared views (G3), a start cache (B11), an LRU cache (B12), frontend
  restructuring (D5, D6).
- **History limits.** The history keeps 50 steps per workspace. A quick walk
  with j/k counts as one step.
- **Linux only for E2E.** The end-to-end tests ran on Linux. macOS and Windows
  are built in CI but not driven.
