# App User Guide

## Getting Started

Welcome! This guide covers the core features available in the app.

## Keyboard Shortcuts

### Global Shortcuts

| Shortcut         | Mac          | Windows/Linux | Action                           |
| ---------------- | ------------ | ------------- | -------------------------------- |
| Command Palette  | Cmd+K        | Ctrl+K        | Open command palette             |
| Preferences      | Cmd+,        | Ctrl+,        | Open preferences                 |
| Quick Pane       | Configurable | Configurable  | Open quick entry pane            |
| Left Sidebar     | Cmd+1        | Ctrl+1        | Toggle left sidebar              |
| Right Sidebar    | Cmd+2        | Ctrl+2        | Toggle right sidebar             |
| Open Folder      | Cmd+O        | Ctrl+O        | Add a project folder and open it |
| Switch Workspace | Cmd+Shift+O  | Ctrl+Shift+O  | Open the workspace switcher      |

## Core Features

### Command Palette

Press **Cmd+K** to open the command palette - a quick way to find and run any action. Start typing to search through available commands.

### Workspaces

Each Beads project folder is a workspace. The name of the open workspace
sits at the top left of the window; click it to open the switcher:

- **Recents** and **Registry** list the workspaces you opened before and
  the ones in `~/.beads/registry.json`. Click one to switch.
- **Open folder…** (Cmd/Ctrl+O) adds another project folder and switches
  to it. It appears under Recents from then on.
- **Close workspace** returns to the start screen, where you can pick a
  project.

The same actions are in the **Workspace** menu and in the command palette.

The narrow **workspace rail** at the left edge has one button per
workspace: click to switch. The small number is how many issues are
still open there (shown once Collier has loaded that workspace).
Right-click a button to give the workspace its own name and an emoji
and to move it up or down. These settings stay on this computer.

**All projects** (the grid button at the bottom of the rail) lists every
workspace with its open, in-progress and blocked issues; **Open**
switches to it.

### Quick Pane

The Quick Pane is a small floating window that can be summoned with a global keyboard shortcut, even when the app is in the background. Use it for quick data entry or actions without switching to the main window.

Configure the Quick Pane shortcut in **Preferences → Keyboard Shortcuts**.

### Preferences

Press **Cmd+,** to open preferences:

- **Theme**: Light, Dark, or System
- **Language**: Select your preferred language
- **Keyboard Shortcuts**: Customize the Quick Pane shortcut

### Native Menus

Access features from the menu bar:

- **App Menu**: About, Check for Updates, Preferences, Quit
- **Workspace Menu**: Open Folder, Switch Workspace, Close Workspace
- **View Menu**: Toggle sidebars

All menu items have keyboard shortcuts and are also available in the command palette.

### Storage and Sync

Beads keeps issues in a Dolt database. Collier works with every way bd
can run it:

- **Embedded Dolt** (bd's default): the database lives in `.beads/` of
  the repository. Changes from other machines arrive only through a Dolt
  remote, so they need a sync.
- **Dolt SQL server** (`bd init --server`, shared or proxied server):
  the issues live on the server. Collier checks the server every 2
  seconds and re-reads the issues only when a table changed, so changes
  from other clients appear without a sync. While the window is in the
  background it checks every 10 seconds, while it is hidden or
  minimised every 30 seconds, and right away when you return to it.

A database can sync with one or more Dolt remotes: a git repository
(Dolt keeps its data on `refs/dolt/data`, next to your code), a
self-hosted Dolt remote server, DoltHub, a local folder or cloud
storage. When a remote is configured:

- **Sync** in the page header runs `bd sync` with the default remote
  (`origin`, else the first): pull, conflict check, push.
- The **Sync status** view lists every remote with its kind and offers
  **Sync**, **Pull** and **Push** per remote. After a conflict it offers
  **Keep my version** or **Take the remote version** (embedded storage)
  and then syncs again.
- **Preferences → General → Automatic sync** runs the same sync every 1
  to 60 minutes (off by default).

Credentials come from bd itself: `DOLT_REMOTE_USER` and
`DOLT_REMOTE_PASSWORD` for Dolt remote servers (also read from
`.beads/.env`), git's own credentials for git remotes.

**Fresh clone:** when a repository has a `.beads/` folder but no local
database yet, Collier offers **Set up**, which runs `bd bootstrap`: it
clones from the configured Dolt remote or from `refs/dolt/data` on git
origin, restores a backup, imports a git-tracked `.beads/issues.jsonl`,
or creates an empty database. It never deletes data.

### Markdown

Descriptions, notes, design and acceptance criteria are shown as
Markdown in GitHub's flavour: headings, lists, task lists, tables, code
and links. Links open in your browser. Raw HTML and images are not
rendered. Click the text to edit the source.

### Links to Issues

A `collier://issue/<id>` link, for example `collier://issue/Collier-8pe`
in a chat, a note or a terminal, brings Collier to the front and opens
that issue. The link icon next to the issue id in the detail view
copies a link that also names the workspace
(`collier://issue/<id>?repo=<path>`): it switches to that workspace
first, even from the start screen. A link without a workspace opens the
issue in the workspace that is open, or in the next one you open.

For safety, a link only switches to a workspace Collier already knows
(one you opened before, or one bd lists in `~/.beads/registry.json`).
For any other path Collier shows an error and stays where it is.

Installers register the `collier://` scheme; the Linux AppImage
registers it the first time it runs.

### bd Version Check

When a workspace opens, Collier asks bd for its version and its data
format. If bd is a newer major version than 1.x, or the data format is
one Collier doesn't know, a banner above the issues says so: views may
show wrong or missing data until Collier supports that version. Close
the banner with ×; it comes back the next time you open the workspace.

### Navigation and Saved Views

The sidebar shows the main areas: **Overview**, **Needs you**,
**Agents**, the **Issues** group (All issues, Ready, Blocked, Epics, Search),
**Graph** and **Activity**.
The tool views moved out of the sidebar:

- **Sync**, **Worktrees**, **Duplicates**, **Project knowledge**, **Templates**, **Connections** and **Backup and health**:
  workspace menu in the title bar (Sync also runs from the Sync button in the page header).
- **Swarms** and **Raw command**: command palette (Cmd+K), like every
  other view ("Go to …" / "Open …").

**Needs you** collects what waits for you, with a counter in the
sidebar: open gates, a failed or conflicting sync, overdue issues,
issues blocked for 7 days or more, and orphaned claims: work in progress nobody touched
for 24 hours (change the threshold under Settings → General →
Agents). A click opens the issue (or the sync view). **All gates**
there opens the full gate list, which is also in the command palette.

**Agents** shows who works on what. An agent is any assignee, human
or not: one card per assignee with the work in progress, the time of
the last change, orphaned claims (marked red) and the ready work
already assigned to them. Work in progress without an assignee has its
own card. Below, **Can start in parallel** lists ready work nobody
holds yet (no open blockers), grouped by epic.

Claims taken on this machine with bd 1.4 carry a **lease** that the
agent renews with `bd heartbeat`; such work shows "lease" and never
counts as orphaned while the lease runs. Once it expires, the work is
orphaned right away and offers **Reclaim** (`bd reclaim`). Orphaned
work without a lease offers **Release** (`bd unclaim`), which only
takes effect while the same assignee still holds it. Both ask for a
second click and put the issue back to open without an assignee.

**All issues** shows the filtered issues as a **List** or a **Board**
(switch above the issues; Collier remembers the choice). The board has
one column per status, custom statuses included. Drag a card to
another column, or focus it and press Alt+← / Alt+→, to change its
status. **Lanes** splits the board by assignee or by epic. The sidebar
filters apply to the board as well.

**Columns** (next to the switch, in the list) sets up the table: show
or hide columns (ID and title always show; **Parent** and **Last
change** are off by default), move them left or right, pick compact or
comfortable rows and group the rows by status, assignee, epic or label
(an issue sits under its first label). A click on a group header folds
the group. Drag the right edge of a column header to change its width,
or focus the edge and press ← / →. **Reset table** restores the
default. A saved view remembers the table layout as well.

**Graph** shows the dependencies. The **critical path** (on by
default) marks the longest chain of open blockers: the work that holds
up the most. **Hide closed** removes closed issues. Alt+click an issue
(or focus it and press F) to show only its neighbourhood, as many
links deep as **Focus depth** says; **Show all** ends the focus. Large
graphs are laid out in the background, so the window stays responsive.

**Activity** lists what changed since Collier started watching the
workspace, from any source (Collier itself, `bd` in a terminal, a
sync): created, changed and deleted issues with the old and new
status, priority, assignee, parent and labels, grouped by day. Changes
to one issue within ten minutes are shown as one row. The list lives
for the session; **Clear** empties it. This tab (**This session**)
shows what changed, not who changed it.

The **History** tab reads bd's events journal (`bd events`): every
change made on this computer, by Collier, a terminal or an agent, with
who made it, also from earlier sessions and while Collier was closed.
bd keeps it for 7 days. The journal is off by default; **Turn on
history** writes `events-journal: true` to `.beads/config.yaml`.
Changes that arrive through a sync are not journaled, because the
journal only records what this clone changed.

**Since last visit** compares the workspace with a bookmark: the
newest change at the moment you clicked **Mark as seen**. It lists the
issues that are new, deleted or changed since then (title, status,
priority), also through a sync, by a colleague or while Collier was
closed (`bd diff`). Click a row to open the issue. The bookmark is kept
per workspace on this computer.

The **History** tab of an issue shows each change bd stored for it
(`bd history`): when, by whom, and which fields went from what to
what. **Restore** next to a field sets it back to the old value with
an ordinary `bd update`, so the restore shows up as a new change and
can be undone the same way. A closed status can't be restored this
way; reopen the issue instead.

**Reports** (sidebar, under Activity) look back over 4, 12 or 26
weeks: issues done per week (as bars and as a table), the lead time
from creation to closing (median, and the time within which 85 % were
done), open issues by priority and age, and how far each open epic
is. Weeks start on Monday (UTC). **Export CSV** saves the same numbers
for a spreadsheet.

**Diagnostics** (command palette: "Open diagnostics") shows what
Collier costs right now: bd calls per minute, their latency (p50/p95)
overall and per command, watcher events, cached workspaces (Collier
keeps the data of the six most recently used) and the issues in
memory. **Measure bd start** runs `bd --version` five times to show
bd's bare start cost per call. In a workspace with embedded storage, Diagnostics
also shows the size of bd's store. bd keeps old data until it is cleaned up, and reads
get slower as the store grows. **Clean up store** runs `bd gc` after a
second click. It deletes no issue, but merges the Dolt history older
than 30 days into one commit. **Back up first** next to the warning
opens **Backup and health**.

**Change ID and missing sections.** **Change ID** next to the ID in
the issue detail renames the issue (`bd rename`); bd also updates
references, dependencies, labels and comments, and refuses an ID that
already exists. The new ID keeps the database prefix. For open issues
the Description tab shows which sections `bd lint` recommends for the
issue's type and misses (for example Acceptance Criteria for a task).

**Due dates and deferral.** The issue detail has **Due** and **Defer
until** under the text fields (`bd update --due` / `--defer`). A
deferred issue gets the status _deferred_ and stays out of Ready until
that morning; clearing the date opens it again. A due date counts
until the end of its day. List rows, board cards and the detail header
show the date: amber when it is due within two days, red once it is
overdue. The sidebar filter **Dates** narrows the issues to overdue,
due soon or deferred ones.

**Duplicates and replaced issues.** **Duplicates** (workspace menu or
command palette) lists pairs of open issues with similar titles and
descriptions (`bd find-duplicates`), strongest first; **Similarity**
makes the search looser or stricter. For each pair, close one side as
a duplicate of the other, or hide the pair with **Not a duplicate**
(for this session). In the issue detail, **Close as duplicate or
replaced…** does the same for one issue: pick **Duplicate of** or
**Replaced by**, enter the other issue's ID and confirm. bd closes the
issue and links it to the other one; the link shows in the Deps tab.

**Project knowledge** (workspace menu or command palette) shows the
short notes bd hands to every agent session (`bd remember`, read by
`bd prime`). Search filters by key and text. Add a note with an
optional key (without one, bd derives it from the text); saving under
an existing key replaces that note, and **Edit** loads a note into the
form for that. **Delete** asks for a second click (`bd forget`).

**Templates** (workspace menu or command palette) turns recurring
work into issues: a template is an epic with fixed steps, dependencies
and variables (a bd formula in `.beads/formulas/` or
`~/.beads/formulas/`). Click a template to see its steps, fill in its
variables (required ones are marked \*), optionally give the epic a
title and an assignee, and click **Create issues** (`bd mol pour`).
Collier opens the new epic. **Save an epic as template** writes an
existing epic and its children as a new template (`bd mol distill`);
an existing template name is not overwritten.

**Connections** (workspace menu or command palette) syncs issues with
a GitHub repository (`bd github`). Enter the repository as
`owner/repo` and click **Link** (bd stores it in
`.beads/config.yaml`). The token comes from `GITHUB_TOKEN`, from bd's
user config (`github.token`), or from the GitHub CLI: when you are
signed in with `gh auth login`, Collier borrows its token for each
sync. Collier never stores a token. Choose the direction (both ways,
only from or only to GitHub), what wins on a conflict (the newer
change, the local version or GitHub's), and optionally the issue IDs
to sync. A sync can overwrite local edits, so **Preview** always runs
first and lists what would be created or updated; **Sync now** is
available only after a preview with the same settings. Synced issues
show their GitHub issue as a link (`owner/repo#12`) in the detail.

The **Origin** tab of an issue lists the commits, pull requests and
branches linked to it (`bd provenance`). Pick what happened (commit,
landed, used, handed over), paste a commit hash, a PR URL or a branch
and click **Link**; Collier detects the type, or choose it yourself. A
short commit hash is completed from the workspace's git repository.
Linking the same reference twice changes nothing. Under
**Connections**, **Find by commit or PR** answers the other way round:
which issue a commit, pull request or branch belongs to.

The **State** tab of an issue holds operational state as
dimension = value, for example `health = failing` or `mode = degraded`
(`bd set-state`). Each dimension has one value at a time; setting a new
one keeps the change, with an optional reason, in the list below.
Click a value to set that dimension again. bd records each change as a
closed `event` issue under the issue; the issue list hides these unless
the Type filter selects events.

**Templates** also lists ephemeral issues (wisps): short-lived issues
that agents or `bd create --ephemeral` write, which are not versioned
and not in the issue list. **Keep** makes one a normal issue with the
same id (`bd promote`).

**Backup and health** (workspace menu or command palette):

- **Backup** copies the whole beads database of the workspace, Dolt
  history included, to a folder (`bd backup`). The first backup asks
  for the folder; later ones reuse it, and **Change folder…** picks a
  new one. Restore a backup in a terminal with `bd backup restore`.
  bd refuses backups on a Dolt server it did not start itself.
- **Export as JSONL…** writes the issues to a file (`bd export`),
  optionally with the project knowledge. It is not a full backup.
- **Choose JSONL file…** imports a file (`bd import`): Collier first
  shows how many issues would be new, updated, unchanged or skipped,
  and imports only after **Import now**.
- **Check health** runs `bd doctor` and lists each check with its
  result and bd's suggested fix. Embedded workspaces only get the
  convention checks (missing sections, stale and orphaned issues).
- **Compact history** (`bd compact`) merges the Dolt commits older
  than the days you keep (30 to 365) into one commit, so reading gets
  faster. The issues stay as they are; their History tab and «Since
  last visit» only reach back to the cutoff. **Preview** shows how many
  commits would merge; **Back up and compact** needs a backup folder,
  backs up first (the backup keeps the full history) and asks once
  more. Below it, Collier lists closed issues bd could shorten to a
  summary (`bd admin compact`); bd 1.4.2 does that only in server
  mode, from the terminal.

Filters only cost a moment: the list keeps one copy of the workspace's
issues and filters it locally.

To keep a filter, set it up in the issue list (filters and column
sort), then click **Save current view** under Issues and give it a
name. The view appears under Issues; a click restores its filters and
sort. Hover a view and click × to delete it. Saved views belong to
the workspace they were saved in.

## Layout

- **Title Bar**: Window controls and app title
- **Left Sidebar**: Collapsible panel (Cmd+1)
- **Main Content**: Primary app content
- **Right Sidebar**: Collapsible panel (Cmd+2)

## Updates

The app checks for updates automatically:

- Manual check: App menu → Check for Updates
- Updates download from GitHub releases
- You'll be notified when updates are available

---

_This user guide should be expanded as new features are added to the app._
