# Architecture Guide

High-level architectural overview and mental models for this app.

## Philosophy

1. **Clarity over Cleverness** - Predictable patterns over magic
2. **AI-Friendly Architecture** - Clear patterns that AI agents can follow
3. **Performance by Design** - Patterns that prevent common performance pitfalls
4. **Security First** - Built-in security patterns for file system operations
5. **Extensible Foundation** - Easy to add new features without refactoring

## Mental Models

### The "Onion" State Architecture

State management follows a three-layer hierarchy:

```
┌─────────────────────────────────────┐
│           useState                  │  ← Component UI State
│  ┌─────────────────────────────────┐│
│  │          Zustand                ││  ← Global UI State
│  │  ┌─────────────────────────────┐││
│  │  │      TanStack Query         │││  ← Persistent Data
│  │  └─────────────────────────────┘││
│  └─────────────────────────────────┘│
└─────────────────────────────────────┘
```

**Decision Tree:**

```
Is this data needed across multiple components?
├─ No → useState
└─ Yes → Does this data persist between app sessions?
    ├─ No → Zustand
    └─ Yes → TanStack Query
```

See [state-management.md](./state-management.md) for implementation details.

### Event-Driven Bridge

Rust and React communicate through events for loose coupling:

```
Rust Menu Click → Event Emission → React Listener → Command Execution → State Update
Keyboard Shortcut → Event Handler → Command Execution → State Update
Command Palette → Command Selection → Command Execution → State Update
```

This ensures the same actions work consistently across all interaction methods.

### Command-Centric Design

All user actions flow through a centralized [command system](./command-system.md):

- **Commands** are pure objects with `execute()` functions
- **Context** provides all state and actions commands need
- **Registration** merges commands from different domains at runtime

This decouples UI triggers from implementations and enables consistent behavior.

## Pattern Dependencies

Understanding how patterns work together:

```
Command System
├── Depends on: State Management (context)
├── Integrates with: Keyboard Shortcuts, Menus
└── Enables: Consistent behavior across UI

State Management
├── Enables: Performance (getState pattern)
├── Supports: Data Persistence, UI State
└── Foundation for: All other systems

Event-Driven Bridge
├── Enables: Rust-React communication
├── Supports: Security (validation in Rust)
└── Foundation for: Menus, Updates, Notifications
```

## Core Systems

| System               | Documentation                                    |
| -------------------- | ------------------------------------------------ |
| Command System       | [command-system.md](./command-system.md)         |
| Keyboard Shortcuts   | [keyboard-shortcuts.md](./keyboard-shortcuts.md) |
| Native Menus         | [menus.md](./menus.md)                           |
| Quick Panes          | [quick-panes.md](./quick-panes.md)               |
| Data Persistence     | [data-persistence.md](./data-persistence.md)     |
| Internationalization | [i18n-patterns.md](./i18n-patterns.md)           |
| Cross-Platform       | [cross-platform.md](./cross-platform.md)         |

## Component Hierarchy

```
MainWindow (Top-level orchestrator)
├── TitleBar (Monogram + workspace breadcrumb + ⌘K hint)
├── Sidebar (Consolidated rail: VIEWS + LABELS + ASSIGNEES; issue filters sit above «All issues»)
├── MainWindowContent (Page header + active view)
└── Global Overlays
    ├── PreferencesDialog (Icon-strip nav + 3 panes)
    ├── CommandPalette (Cmd+K — Monogram + wordmark header)
    └── Toaster (Notifications)
```

> **Consolidated-sidebar pattern:** the main window is a 2-panel shell (`Sidebar` + `MainWindowContent`) inside one horizontal `ResizablePanelGroup`. The Sidebar hosts three `<SectionLabel>`-separated sections (VIEWS, FILTERS, LABELS) in a single rail. This replaces the older 3-panel layout (left sidebar / center / right sidebar). See [ui-patterns.md](./ui-patterns.md#consolidated-sidebar-1-rail-3-sections) for details.

## File Organization

```
locales/                  # Translation JSON files
src/
├── components/
│   ├── atoms/           # Brand-aware building blocks (Monogram, StatusDot, …)
│   ├── layout/          # Layout components (MainWindow, Sidebar, MainWindowContent)
│   ├── command-palette/ # Command palette system
│   ├── preferences/     # Preferences dialog system
│   ├── beads/           # ViewsRouter and SegmentedButton, shared by the views
│   └── ui/              # Shadcn UI components (mechanically overridden — see ui-patterns.md)
├── features/            # One folder per feature: its views, parts, tests and helpers
│   ├── issues/          # List, board, detail, tabs, inline edits, badges
│   ├── graph/           # Dependency graph (ELK worker, canvas, toolbar, legend)
│   ├── epics/ activity/ agents/ attention/ gates/ status/
│   ├── repository/      # Connections, sync status, safety, duplicates, memories
│   └── templates/ reports/ projects/ dependencies/ raw/ sync/ bootstrap/
├── hooks/               # Custom React hooks
├── i18n/                # Internationalization config
├── lib/
│   ├── commands/        # Command system implementation
│   ├── design-tokens.ts # TS design tokens (theme-aware palette, space, type, radius, motion)
│   └── menu.ts          # Native menu builder with i18n
├── services/            # TanStack Query + Tauri integration
├── store/               # Zustand stores
├── theme-variables.css  # CSS variables (dark default, .light opt-in, @supports vibrancy)
└── types/               # Shared TypeScript types
```

**Features and shared code.** A feature folder holds what only that feature uses: its view, its sub-components, its helpers and their tests. Code that two features use lives in the shared layers: `hooks/`, `lib/`, `store/`, `services/` and `components/`. A feature imports from the shared layers and, for a few building blocks such as the issue badges, from `features/issues`; it never reaches into another feature's internals for something that isn't meant to be shared. Moving a file between a feature and a shared layer is fine when its users change. The shared layers keep their names (no `core/`/`shared/` rename): the split that matters for finding code is per feature, and renaming 200 more files would only churn history (Tempo-02 package 8).

**File size.** A production file stays at about 600 lines or less (Tempo-01 package 6). When a view grows past that, split off its parts next to it: a sub-component (`DepGraphCanvas.tsx`, `DepGraphToolbar.tsx`, `EpicTreeRow.tsx`, `IssueDetailTabs.tsx`) or a plain module for styles and helpers (`dependency-list-styles.ts`, `issue-date.ts`). Keep helpers and constants out of component files, because Fast Refresh only works for files that export components alone. The Rust side follows the same rule, see `rust-architecture.md`.

## Multi-Window Architecture

Tauri applications can have multiple windows, each running a separate JavaScript context. Windows cannot share React state directly.

**Key patterns:**

1. **Separate entry points** - Each window has its own HTML file and React root
2. **Event-based communication** - Use Tauri events to communicate between windows
3. **Window reuse** - Create windows once at startup, then show/hide as needed
4. **Theme synchronization** - Emit theme changes so all windows stay in sync

```typescript
// Window A: emit event
await emit('data-updated', { value: 'new data' })

// Window B: listen and react
listen('data-updated', ({ payload }) => {
  setData(payload.value)
})
```

See [quick-panes.md](./quick-panes.md) for a complete implementation example.

## Security Architecture

### Tauri Capabilities

Tauri v2 uses a permission-based capabilities system. Each window only gets the permissions it needs.

**Location:** `src-tauri/capabilities/default.json`

```json
{
  "identifier": "main-capability",
  "windows": ["main"],
  "permissions": ["core:window:allow-minimize", "fs:default"]
}
```

**Key rules:**

- Use specific window labels, not `["*"]`
- Only add permissions actually needed
- Remote content (if any) should have minimal permissions

### Content Security Policy

CSP prevents XSS attacks. Configuration is in `src-tauri/tauri.conf.json`.

**Rules:**

- Never load scripts from CDNs - bundle everything locally
- Avoid `'unsafe-eval'` unless absolutely necessary
- Images: restrict to specific domains when possible

### Issue Text Is Untrusted

Issue fields come from agents and from synced remotes, so the Markdown
renderer (`MarkdownBody`, react-markdown 10 with remark-gfm) treats them as
hostile:

- raw HTML is skipped (`skipHtml`), so no script, frame, style, form or event
  handler reaches the DOM;
- link targets pass react-markdown's default URL filter (http, https, mailto,
  irc, xmpp); `javascript:`, `vbscript:`, `data:` and `file:` become an empty
  `href`;
- a click never navigates the webview; only http, https and mailto links open
  in the system browser through the opener plugin;
- images show as their alt text, so a description can't load remote content
  or track that it was read (the CSP also limits `img-src` to `'self'` and
  `data:`);
- ids from footnotes get the `user-content-` prefix, so they can't clobber app
  elements.

`MarkdownBody.test.tsx` («with hostile text») pins each of these. Don't add
`rehype-raw` or a custom `urlTransform` without extending those tests.

### Secure Storage

| Data Type       | Storage                       | Security Level |
| --------------- | ----------------------------- | -------------- |
| API tokens/keys | OS keychain (`keyring` crate) | High           |
| App preferences | App data directory (JSON)     | Medium         |
| User content    | App data directory/SQLite     | Medium         |

Never store sensitive tokens in `tauri-plugin-store` (plain JSON on disk). See [external-apis.md](./external-apis.md) for keychain patterns.

### Rust-First Security

All file operations happen in Rust with built-in validation:

```rust
fn is_blocked_directory(path: &Path) -> bool {
    let blocked_patterns = ["/System/", "/usr/", "/etc/", "/.ssh/"];
    blocked_patterns.iter().any(|pattern| path.starts_with(pattern))
}
```

### Input Sanitization

```rust
pub fn sanitize_filename(filename: &str) -> String {
    filename.chars()
        .filter(|c| !['/', '\\', ':', '*', '?', '"', '<', '>', '|'].contains(c))
        .collect()
}
```

### Atomic File Operations

All disk writes use atomic operations to prevent corruption:

```rust
// Write to temp file, then rename (atomic)
std::fs::write(&temp_path, content)?;
std::fs::rename(&temp_path, &final_path)?;
```

See [Tauri Security Documentation](https://v2.tauri.app/security/) for detailed guidance.

## Type-Safe Tauri Commands

All Tauri commands use [tauri-specta](https://github.com/specta-rs/tauri-specta) for type safety:

```typescript
// ✅ GOOD: Type-safe with autocomplete
import { commands } from '@/lib/tauri-bindings'

const result = await commands.loadPreferences()
if (result.status === 'ok') {
  console.log(result.data.theme)
}

// ❌ BAD: String-based invoke (no type safety)
const prefs = await invoke<AppPreferences>('load_preferences')
```

See [tauri-commands.md](./tauri-commands.md) for adding new commands.

## Quality Gates

Before any changes are committed:

```bash
bun run check:all
```

See [static-analysis.md](./static-analysis.md) for all tools included.

## Anti-Patterns to Avoid

| Anti-Pattern                    | Why It's Bad                        | Do This Instead               |
| ------------------------------- | ----------------------------------- | ----------------------------- |
| State in wrong layer            | Confuses ownership, breaks patterns | Follow the onion model        |
| Direct Rust-React coupling      | Tight coupling, hard to maintain    | Use command system and events |
| Store subscription in callbacks | Causes render cascades              | Use `getState()` pattern      |
| Skipping input validation       | Security vulnerabilities            | Always validate in Rust       |
| Magic/implicit patterns         | Hard for AI and humans to follow    | Prefer explicit, clear code   |

## Adding New Features

1. **Commands** - Add to appropriate command group file
2. **State** - Choose appropriate layer (useState/Zustand/TanStack Query)
3. **UI** - Follow component architecture
4. **Persistence** - Use established [data-persistence.md](./data-persistence.md) patterns
5. **Testing** - Add tests following [testing.md](./testing.md) patterns
6. **Documentation** - Update relevant docs
