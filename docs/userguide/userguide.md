# Collier User Guide

## Getting Started

Welcome! This guide covers the features of Collier, a desktop app for
[Beads](https://github.com/gastownhall/beads) projects. The pictures show
the sample project from the first start.

The first start shows three ways in:

- **Open a project**: a folder that already has a `.beads` directory. If the app was started inside one, «Open …» below the three choices opens it directly.
- **Start a new project**: pick a folder; Collier runs `bd init` there (with a prefix made from the folder's name, e.g. `my-app`) and opens it. bd also runs `git init` when the folder is no git repository.
- **Try the sample project**: twelve example issues with an epic, blockers, work in progress and closed work, kept in the app's data folder on this computer (no remote). A short tour of four cards follows; the command palette reopens it any time («Welcome tour»).

![The welcome screen with three ways in](images/welcome.png)

![The first card of the welcome tour](images/welcome-tour.png)

### If bd is missing

bd does not have to be installed for the whole computer: when a project's mise config (`mise.toml`, `.tool-versions` and their variants) lists beads, Collier uses that bd for the project, with the environment mise sets up. Otherwise it looks in the PATH, your login shell, mise's global tools and the usual install locations. A path set under **Settings › General** comes before all of these.

If no bd can be used, Collier says why and how to fix it, with commands to copy: for example that mise does not trust the project's config yet (`mise trust`), that the version listed there is not installed (`mise install`), or that the bd it found does not start. Below that are the install commands for your system, a field for the path to an existing bd and the list of places searched. **Recheck** looks again. **Choose project** goes on without a bd for the whole computer, for projects that bring their own.

## Keyboard Shortcuts

Press **?** anywhere outside a text field (or pick **Keyboard
shortcuts** in the command palette or the View menu) for an overview of
every shortcut, written for your system: ⌘ on a Mac, Ctrl on Windows
and Linux.

![The keyboard shortcuts overview](images/shortcuts.png)

### Global Shortcuts

| Shortcut         | Mac              | Windows/Linux  | Action                                         |
| ---------------- | ---------------- | -------------- | ---------------------------------------------- |
| Command Palette  | Cmd+K            | Ctrl+K         | Run a command or find an issue                 |
| New issue        | Cmd+N            | Ctrl+N         | Open the new issue form                        |
| Shortcuts        | ?                | ?              | Show every keyboard shortcut                   |
| Preferences      | Cmd+,            | Ctrl+,         | Open preferences                               |
| Quick Pane       | Configurable     | Configurable   | Open quick entry pane                          |
| Sidebar          | Cmd+B            | Ctrl+B         | Show or hide the sidebar                       |
| Areas            | Cmd+Shift+1…5    | Ctrl+Shift+1…5 | Work, Plan, Agents, Repository, Tools          |
| Issue detail     | Cmd+.            | Ctrl+.         | Show or hide the detail beside the list        |
| Split view       | Cmd+\            | Ctrl+\         | Show two views side by side, or one again      |
| Active half      | Cmd+Option+← / → | Ctrl+Alt+← / → | Work in the left or right half                 |
| Back / Forward   | Cmd+[ / Cmd+]    | Alt+← / Alt+→  | Go back or forward through opened issues/views |
| Saved filters    | Option+1…9       | Alt+1…9        | Apply the first to ninth saved filter          |
| Open Folder      | Cmd+O            | Ctrl+O         | Add a project folder and open it               |
| Switch Workspace | Cmd+Shift+O      | Ctrl+Shift+O   | Open the workspace switcher                    |

Ctrl+[ / Ctrl+] work on Windows and Linux as well, and Option+← /
Option+→ on a Mac outside text fields. The back and forward buttons
of a mouse do the same.

### In the list and the detail

| Key           | Action                                                             |
| ------------- | ------------------------------------------------------------------ |
| j / ↓, k / ↑  | Move to the next or previous issue; an open detail follows         |
| Enter         | Open the issue beside the list; again: move into the detail        |
| Escape        | In the detail: back to the same row; in the list: close the detail |
| Tab           | Move through the detail's fields (priority, status, labels, …)     |
| F6 / Shift+F6 | Move between sidebar, list and detail                              |
| s             | Star or unstar the issue as a favourite                            |
| /             | Search                                                             |
| h / l         | Fold or unfold an epic (Epics view)                                |

### Issue tabs

| Shortcut            | Mac            | Windows/Linux    | Action                                       |
| ------------------- | -------------- | ---------------- | -------------------------------------------- |
| Next / previous tab | Ctrl+Tab       | Ctrl+Tab         | With Shift: the previous tab                 |
| Keep as a tab       | Cmd+Enter      | Ctrl+Enter       | Fix the preview tab (or open the cursor row) |
| Close tab           | Cmd+W          | Ctrl+W           | Asks first when the issue has unsaved input  |
| Reopen closed tab   | Cmd+Shift+T    | Ctrl+Shift+T     | Brings back the tab closed last              |
| Tab 1 … 8, last tab | Cmd+1…8, Cmd+9 | Ctrl+1…8, Ctrl+9 | Show that tab                                |

## Core Features

### Command Palette

Press **Cmd+K** to open the command palette - a quick way to find and run any action. Start typing to search through available commands.

From two letters on, the palette also lists the issues of the open
workspace whose id or title matches. Enter opens the issue beside the
list.

![The command palette](images/command-palette.png)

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

Configure the Quick Pane shortcut in **Preferences → Keyboard**.

### Preferences

Press **Cmd+,** to open preferences. They have five pages:

![Preferences, General page](images/prefs-general.png)

- **General**: the `bd` executable (empty = detect automatically),
  automatic sync, the settings file and reset to defaults.
  **Export…** saves all settings to a JSON file, **Import…** loads
  such a file, for example on another computer. The file leaves out
  your recent folders and the MCP token; an import keeps the recent
  folders and the MCP server settings (on or off, port, token) of this
  computer.
- **Appearance**: theme (Light, Dark or System) and language.
- **Agents**:
  - **Agent notifications**: a desktop notification when an agent asks
    a person a question (`bd human`), a claim becomes orphaned, or a
    gate opens. **Only when Collier is in the background** (the
    default), **Always**, or **Off**. What was already there when a
    workspace opened is not announced.
  - **Issue rules**: when a claim counts as orphaned, an issue as
    blocked too long and a due date as due soon.
  - **MCP server for agents**: lets agents such as Claude Code ask
    Collier, over MCP, what you have open (workspace, view, selected
    issue), what waits for you («Needs you»), who works on what, and
    one issue as Collier holds it. Read only; to change issues agents
    keep using bd. It listens on this computer only (`127.0.0.1`, port
    47931 unless you pick another) and every request needs the token
    shown there; **Copy command** gives the `claude mcp add …` line to
    connect Claude Code once. Off by default; when on, it starts again
    with Collier.
- **Keyboard**: the Quick Pane shortcut and **Show all shortcuts**
  (also with **?**).
- **Advanced**: diagnostic logging, the log file and recovery files.

### Error reports

When something goes wrong, **Create error report** (command palette,
or the button on the crash screen) puts together what helps to find
the problem: the versions of Collier, your system and bd, the crash if
there was one and the last errors of this session. Collier sends
nothing by itself. You see the whole text, can change it and then
**Copy** it, **Save…** it or **Open issue on GitHub**. Your home folder
shows as `~`, and the MCP token and passwords in remote addresses are
hidden. If Collier closed unexpectedly, the next start offers such a
report once.

![The error report dialog](images/error-report.png)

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
- **bd server over HTTP** (`bd connect`, bd 1.5): the folder keeps no
  database of its own and every change goes straight to a `bd serve`
  or a hosted beads service. Collier asks the server for its newest
  change at the same intervals and re-reads when it moved. In
  **Sync status**, **Connect to a server** takes the server's URL; bd
  checks it first and changes nothing if it does not answer. The
  folder's own database stays in place: **Disconnect** brings it back.
  While connected, Sync status shows the server, the protocol, the
  project and which credential bd sends (`BEADS_HTTP_TOKEN`,
  `BEADS_HTTP_TOKEN_COMMAND` or `~/.config/beads/credentials`; Collier
  never stores a token). Dolt history, branches, remotes and the
  events journal need a local database and say so while connected.
  When the server stops answering, a notice above every view says so
  (or that it refused the login, with where to sign in). You keep
  seeing what Collier read last, changes fail until the server is
  back, and the notice goes by itself once it answers again. Claims
  work as on one machine: an issue someone else is working on asks
  before you **Take over**.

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

The top of the sidebar switches between five **areas**; below it the
sidebar lists only the active area's views:

- **Work**: Needs you, All issues, Ready, Blocked, Search, your
  favourites, your saved filters and the filters.
- **Plan**: Overview, Epics, Graph, Gates, Templates, Reports.
- **Agents**: Agents, Activity, Swarms, Worktrees.
- **Repository**: Sync, Connections, Backup and health, Duplicates,
  Project knowledge.
- **Tools**: Raw command and Diagnostics.

Cmd/Ctrl+Shift+1…5 open the areas from anywhere; in the switcher
itself the arrow keys, Home and End move between them. Each area
opens at the view you used last. The workspace menu in the title bar
holds the workspace actions, and every view is also in the command
palette ("Go to …" / "Open …").

**The detail beside the list.** Enter (or a click) opens an issue in a
pane to the right of the list; the list stays where it is, with its
filter, sort and scroll position. While the detail is open, j and k
move to the next issue and the detail follows. Press Enter again to
move into the detail and Tab to its fields; Escape brings you back to
the same row. Drag the edge between list and detail to change its
width (Collier remembers it). Cmd/Ctrl+. hides and shows the detail. In
a window narrower than 1000 pixels the detail opens as a panel over
the list instead.

**Issue tabs.** The issues you work on stay open as tabs in the
detail's header. A click or j/k shows an issue in the preview tab
(in italics), and the next issue replaces it, so browsing fills no
tabs. The tab stays once you change something in the issue,
double-click it or press Cmd/Ctrl+Enter. Cmd/Ctrl+click or a middle
click on a row opens it as a tab in the background. Each workspace
keeps up to 12 tabs, also after a restart; a 13th closes the one you
used least recently. A middle click or the × closes a tab. When an
issue is deleted, its tab closes with a short notice; when its ID is
renamed, the tab follows.

**Split view.** Cmd/Ctrl+\ (or the columns button in the page header)
shows two views side by side, for example the list on the left and
the board on the right, or «Needs you» beside «Blocked». Each half
has its own view, layout and filter. The half you work in has a
coloured frame: the sidebar, the filter bar and the keys act on
it. Click into the other half or press Cmd/Ctrl+Alt+← / → to switch.
Drag the line between the halves to change their widths. The split
belongs to the workspace and stays after a restart. In a window
narrower than 1,400 pixels the detail opens as a panel over the right
half, because three columns would be too narrow.

**Back and forward.** The arrows left of the page title go back and
forward through the issues and views you opened (Cmd+[ / Cmd+],
Alt+← / Alt+→, or the mouse's side buttons). Walking the list quickly
with j and k counts as one step. Collier keeps the last 50 steps per
workspace on this computer, also over a restart.

**Favourites.** Press **s** on a row, or click the star next to the
issue id in the detail, to keep an issue at hand. Favourites are
listed in the Work area; a click opens the issue. They belong to the
workspace and stay on this computer.

**Writes in progress.** While Collier saves a change to an issue
(priority, status, title, …), its row shows a small spinner at the
left edge until bd has written it.

![All issues in the sample project](images/view-list.png)

**Needs you** collects what waits for you, with a counter in the
sidebar: questions from agents, open gates, a failed or conflicting sync, overdue issues,
issues blocked for 7 days or more, and orphaned claims: work in progress nobody touched
for 24 hours (change the threshold under Preferences →
Agents). A click opens the issue (or the sync view). **All gates**
there opens the full gate list, which is also in the command palette.

Questions from agents come first: an agent that needs a person labels
its issue `human` (`bd human`). **Answer** opens a text field; **Send
and close** adds the answer as a comment and closes the issue, where
the agent reads it. **Dismiss** closes the question with an optional
reason. Work that waits for such an answer never counts as orphaned.

![The Agents view](images/view-agents.png)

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

With bd 1.5, changing the assignee of an issue someone else is working
on (in progress, claim still live) is refused, so a person doesn't pull
work out from under a running agent by accident. Collier then names the
holder and offers **Take over**, which sends the same change with
`--force`. Use it only when that work stopped, for example after an
agent crashed.

The **Merge slot** card at the top shows the workspace's merge slot
(`bd merge-slot`): agents take it before they resolve merge conflicts,
so only one of them rebases at a time. The card names the holder and
the queue. **Create merge slot** sets one up, **Take it myself** takes
a free slot under your bd name, **Queue up** joins the queue, and
**Free** (second click to confirm) frees the slot whoever holds it, for
example after an agent crashed while holding it. The slot's own issue
is left out of the agent cards and the ready work.

Below it, **Formula runs** lists the open molecules poured from a
formula (`bd mol pour`, see Templates): how many steps are done, how
many are in progress, and, once two steps have closed, an estimate of
the time left at the pace so far. Click a run to see its steps with
their state (done, in progress, ready, blocked, waiting) and who works
on them; click a step to open it. When every step is done but the run
itself is still open (`bd mol stale`), **Close run** closes its root
issue. The card is hidden while no run is open.

**Timeline** shows who did what in the last hour, 8 hours, 24 hours or
7 days: one lane per person or agent, with a dot for each claim,
close, comment, other change, heartbeat and tool call (red when the
tool call failed). Point at a dot to see what it was and when; click
it to open the issue. Closes and heartbeats come from the issues
themselves; claims, comments and tool calls appear once the journal
or the agent log is on (Activity view).

**All issues** shows the filtered issues as a **List** or a **Board**
(switch above the issues; Collier remembers the choice). The board has
one column per status, custom statuses included. Drag a card to
another column, or focus it and press Alt+← / Alt+→, to change its
status. **Lanes** splits the board by assignee or by epic.

**Filters** (next to the switch) folds the filter bar above the list
or the board in and out: status, priority, type and dates. Chips
combine: within one group any chip matches, across groups all must.
Folded, the button still shows how many filters are on. **Clear all**
removes every filter, labels and assignees included: in the list it
sits in the row of active filters above the issues, on the board at
the end of the filter bar. Labels and assignees are filtered from
the sidebar. Agents that work for someone (assignee «Name/…») appear
once under that person with the total; click the person to filter by
all of them, or the arrow to pick one identity.

The list's **Status** and **Type** columns show the name beside the
dot or the icon. Elsewhere (board cards, Ready, Search) the dot and
the icon name the status or type in their tooltip.

**Columns** (next to the switch, in the list) sets up the table: show
or hide columns (ID and title always show; **Parent** and **Last
change** are off by default), move them left or right, pick compact or
comfortable rows and group the rows by status, assignee, epic or label
(an issue sits under its first label). A click on a group header folds
the group. Drag the right edge of a column header to change its width,
or focus the edge and press ← / →. **Reset table** restores the
default. A saved view remembers the table layout as well. When the
list gets narrow (the detail open beside it), columns give way so the
title stays readable (updated, parent, assignee, type, priority, then
status), labels hide and the dependency chips show only their numbers.
Hover a «blocked by» or «blocks» chip to see which issues it means.

![The dependency graph](images/view-graph.png)

**Graph** shows the dependencies. Each card shows the type icon, the
ID, the status in words and the title; closed issues are faded and
blocked ones framed in orange. An arrow A → B means A blocks B; thin
light lines link an epic to its children, dashed lines mark related
issues. The **Legend** in the lower left corner explains this and
folds away with ×. The **critical path** (on by
default) marks the longest chain of open blockers: the work that holds
up the most. **Hide closed** removes closed issues, **Hide epic links**
the lines from an epic to its children, and **Only linked issues**
every issue without a line left. An issue you open from the graph
stays in view when the detail pane opens beside it. Alt+click an issue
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

The **Agent log** tab reads bd's audit log (`bd audit`,
`.beads/interactions.jsonl`): every status, assignee and priority
change with who made it, claims, and the model and tool calls agents
record themselves with `bd audit record`. Filter it by actor or kind;
a failed tool call is shown in red. Click a row to open the issue.
The log is off by default; **Turn on agent log** writes
`audit.enabled: true` to `.beads/config.yaml`. Collier shows the last
1,000 entries.

The **History** section of an issue shows each change bd stored for it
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

**Diagnostics** (Tools area, or command palette: "Open diagnostics") shows what
Collier costs right now: bd calls per minute, their latency (p50/p95)
overall and per command, watcher events, cached workspaces (Collier
keeps the data of the six most recently used) and the issues in
memory. **Measure bd start** runs `bd --version` five times to show
bd's bare start cost per call. In a workspace with embedded storage, Diagnostics
also shows the size of bd's store. bd keeps old data until it is cleaned up, and reads
get slower as the store grows. From 300 MB on a line above the list says so and
leads here; dismissed, it returns after another 300 MB. **Clean up store** runs `bd gc` after a
second click. It deletes no issue, but merges the Dolt history older
than 30 days into one commit. **Back up first** next to the warning
opens **Backup and health**.

**Change ID and missing sections.** **Change ID** next to the ID in
the issue detail renames the issue (`bd rename`); bd also updates
references, dependencies, labels and comments, and refuses an ID that
already exists. The new ID keeps the database prefix. For open issues
the Description section shows which sections `bd lint` recommends for the
issue's type and misses (for example Acceptance Criteria for a task).

**Due dates and deferral.** The issue detail has **Due** and **Defer
until** under the text fields (`bd update --due` / `--defer`). A
deferred issue gets the status _deferred_ and stays out of Ready until
that morning; clearing the date opens it again. A due date counts
until the end of its day. List rows, board cards and the detail header
show the date: amber when it is due within two days, red once it is
overdue. The filter **Dates** in the filter bar narrows the issues to overdue,
due soon or deferred ones.

**Duplicates and replaced issues.** **Duplicates** (Repository area or
command palette) lists pairs of open issues with similar titles and
descriptions (`bd find-duplicates`), strongest first; **Similarity**
makes the search looser or stricter. For each pair, close one side as
a duplicate of the other, or hide the pair with **Not a duplicate**
(for this session). In the issue detail, **Close as duplicate or
replaced…** in the **⋯** menu does the same for one issue: pick **Duplicate of** or
**Replaced by**, enter the other issue's ID and confirm. bd closes the
issue and links it to the other one; the link shows in the Dependencies section.

**Project knowledge** (Repository area or command palette) shows the
short notes bd hands to every agent session (`bd remember`, read by
`bd prime`). Search filters by key and text. Add a note with an
optional key (without one, bd derives it from the text); saving under
an existing key replaces that note, and **Edit** loads a note into the
form for that. **Delete** asks for a second click (`bd forget`).

**Templates** (Plan area or command palette) turns recurring
work into issues: a template is an epic with fixed steps, dependencies
and variables (a bd formula in `.beads/formulas/` or
`~/.beads/formulas/`). Click a template to see its steps, fill in its
variables (required ones are marked \*), optionally give the epic a
title and an assignee, and click **Create issues** (`bd mol pour`).
Collier opens the new epic. **Save an epic as template** writes an
existing epic and its children as a new template (`bd mol distill`);
an existing template name is not overwritten.

**Connections** (Repository area or command palette) syncs issues with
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

**Beads services** (also under **Connections**, bd 1.5) is your own
list of shared bd servers (`bd remote`). Give each one a short name and
its URL, then **Sign in** with the token the server's operator gave
you: bd keeps it in the system keychain (or in an owner-only file when
there is no keychain), and Collier passes it on once without keeping a
copy. **Check** asks the server whether it accepts your login, **Make
default** picks the service bd uses when nothing else is set. With a
service in the list, **Open an issue from a service** shows one issue
from it by its qualified ID, for example `//team/sv-12`, read-only and
without connecting this folder. The list belongs to your user account,
so it is the same in every workspace.

**Other repositories** (also under **Connections**) shows the issues of
other beads folders in this workspace too (`bd repo`). **Add folder…**
picks one, **Sync now** imports its issues with their own prefix. The
other folder stays as it is. **Remove** asks first, then takes the
imported issues out of this workspace; the other folder keeps them.
This needs the folder's own database, so it is not available while the
folder is connected to a bd server.

The **Origin** section of an issue lists the commits, pull requests and
branches linked to it (`bd provenance`). Pick what happened (commit,
landed, used, handed over), paste a commit hash, a PR URL or a branch
and click **Link**; Collier detects the type, or choose it yourself. A
short commit hash is completed from the workspace's git repository.
Linking the same reference twice changes nothing. Under
**Connections**, **Find by commit or PR** answers the other way round:
which issue a commit, pull request or branch belongs to.

The **State** section of an issue holds operational state as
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

**Backup and health** (Repository area or command palette):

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
  faster. The issues stay as they are; their History section and «Since
  last visit» only reach back to the cutoff. **Preview** shows how many
  commits would merge; **Back up and compact** needs a backup folder,
  backs up first (the backup keeps the full history) and asks once
  more. Below it, Collier lists closed issues bd could shorten to a
  summary (`bd admin compact`); bd 1.4.2 does that only in server
  mode, from the terminal.

Filters only cost a moment: the list keeps one copy of the workspace's
issues and filters it locally.

To keep a filter, set it up in the issue list (filters and column
sort), then click **Save current view** in the Work area and give it a
name. It appears under **Saved filters**; a click (or Alt+1…9 for the
first nine) restores its filters, sort and table layout. On a saved
filter, F2 renames it, Alt+↑ / Alt+↓ move it up or down and Delete
removes it; with the mouse, hover it and use the pencil or ×. Saved
filters belong to the workspace they were saved in and stay on this
computer.

## Layout

- **Title Bar**: Window controls, workspace and app title
- **Workspace rail and sidebar**: the open workspaces, the areas and
  their views (Cmd/Ctrl+B hides the sidebar)
- **Main Content**: the active view
- **Detail**: the open issue, beside the list (Cmd+.). Below the header
  the detail stacks its sections (Description, Dependencies, Comments, History,
  Origin, State) in one scroll area. Click a section heading to fold or
  unfold it; the choice holds for every issue and the next start.
  Each linked issue under Dependencies shows its status, ID and title;
  click it to open the issue, × removes the link.
  History, Origin and State start folded. Below the title the header
  lists the properties as label and value (status, priority, type,
  assignee, dates); status, priority and assignee are edited right
  there. The header keeps the common
  actions as buttons (Take over, Close or Reopen); the **⋯** menu holds
  Close as duplicate or replaced and, set apart in red, Delete. **+ Label**
  opens the label input.

## Updating a database for bd 1.5

bd 1.5 opens a database made with bd 1.4 only after a one-way schema
update. When Collier meets such a workspace it shows **Update this
Beads database?** and nothing else until you decide:

- **Back up and update** copies the whole `.beads` folder to Collier's
  data folder (`schema-backups`), then runs `bd migrate schema`. Tick
  the box first: older bd releases cannot open the database afterwards.
- A database with a Dolt remote is updated on **one** computer only;
  Collier pushes it right after. On every other computer choose **Get
  update from remote**, which pulls the updated database.
- **Open another workspace** leaves it as it is, for example to keep
  using bd 1.4 with it.

If a newer bd already updated the database and the installed bd is
older, Collier asks you to update bd and then **Check again**.

## Updates

The app checks for updates automatically:

- Manual check: App menu → Check for Updates
- Updates download from GitHub releases
- You'll be notified when updates are available

---

_This user guide should be expanded as new features are added to the app._
