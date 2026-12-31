# State Management

Three-layer "onion" architecture for state management.

## The Three Layers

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

### Layer 1: TanStack Query (Persistent Data)

Use for data that:

- Comes from Tauri backend (file system, external APIs)
- Benefits from caching and automatic refetching
- Has loading, error, and success states

```typescript
const { data, isLoading, error } = useQuery({
  queryKey: ['user', userId],
  queryFn: () => commands.getUser({ userId }),
  enabled: !!userId,
})
```

See [error-handling.md](./error-handling.md) for retry configuration and error display patterns.

#### bd queries: automatic vs. explicit

Queries keyed under `['beads', …]` refetch on window focus, on watcher events and after a data reset (`invalidateQueries({ queryKey: ['beads'] })`). Keep those cheap and local. A bd command that goes to the network or holds the database lock for long (e.g. `bd federation status`, which fetches every Dolt remote) runs only on an explicit user action: key it outside the `beads` prefix and disable it, then call `refetch()` from the button.

```typescript
const remoteCheck = useQuery({
  queryKey: ['sync-remote-check', cwd],
  queryFn: async () => { … commands.bdSyncCheckRemotes(cwd) … },
  enabled: false, // never on mount, focus or invalidation
  retry: false, // a failed network check is shown, not repeated
})
// <Button onClick={() => void remoteCheck.refetch()}>
```

#### One issue dataset per workspace

- `useBeadList(cwd)` (`bd list --all`) is the workspace's single issue dataset. Its rows live in the workspace rows store (`src/lib/workspace-rows.ts`), an external store read with `useSyncExternalStore`; only the watcher sync writes it (see `watcher-batches.md`). The query behind the hook (`['beads', 'rows', cwd]`) only loads the first rows and reports a failed load. The issue list filters and sorts it locally (`src/lib/issue-filter.ts`, `src/lib/issue-sort.ts`, same semantics as `bd list`: OR within status/priority/type/assignee, AND across labels and across dimensions). The sidebar facets, the label editor and the assignee pickers count their values from it (`useLabelFacets`, `useAssigneeFacets`). Don't add a filtered `bd list` query or a separate facet command for data the store already holds. The one exception is gates: `bd list --all` hides them, so the list fetches `--type gate` separately while the Gate type filter is active.

#### Watcher events and writes

- The watcher's batches write the workspace rows store. A first load that answers after a batch is dropped, so a read from before the change can't undo the batch. The gate list and the `show` cache of each changed issue are invalidated once per burst (`flushDependentViews` in `useBeadsRealtimeSync`): the `bd list` payload lacks what `bd show` adds.
- Optimistic edits (`useIssueFieldUpdate`) send the row the user should see with `bdUpdate`; Rust shows it as a batch, replaces it with bd's answer and takes it back when bd refuses the write. The hook writes no list row. It patches the issue's `show` slot and, on error, puts the previous detail back only where the cache still holds the optimistic one, so a newer value survives the rollback. `onSettled` rereads the `show` slot.
- Mutations never retry (`mutations.retry: 0` in `query-client.ts`). bd may have committed before an error (timeout, unparsable output), so a retry can duplicate an issue or a comment.

### Layer 2: Zustand (Global UI State)

Use for transient global state:

- Panel visibility, layout state
- Command palette open/closed
- UI modes and navigation

```typescript
import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface UIState {
  sidebarVisible: boolean
  toggleSidebar: () => void
}

export const useUIStore = create<UIState>()(
  devtools(
    set => ({
      sidebarVisible: true,
      toggleSidebar: () =>
        set(state => ({ sidebarVisible: !state.sidebarVisible })),
    }),
    { name: 'ui-store' }
  )
)
```

### Layer 3: useState (Component State)

Use for state that:

- Only affects UI presentation
- Is derived from props or global state
- Is tightly coupled to component lifecycle

```typescript
const [isDropdownOpen, setIsDropdownOpen] = useState(false)
const [windowWidth, setWindowWidth] = useState(window.innerWidth)
```

## Performance Patterns (Critical)

### The `getState()` Pattern

**Problem**: Subscribing to store data in callbacks causes render cascades.

**Solution**: Use `getState()` for callbacks that need current state.

```typescript
// ❌ BAD: Causes render cascade on every store change
const { currentFile, isDirty, saveFile } = useEditorStore()

const handleSave = useCallback(() => {
  if (currentFile && isDirty) {
    void saveFile()
  }
}, [currentFile, isDirty, saveFile]) // Re-creates on every change!

// ✅ GOOD: No cascade, stable callback
const handleSave = useCallback(() => {
  const { currentFile, isDirty, saveFile } = useEditorStore.getState()
  if (currentFile && isDirty) {
    void saveFile()
  }
}, []) // Stable dependency array
```

**When to use `getState()`:**

- In `useCallback` dependencies when you need current state but don't want re-renders
- In event handlers for accessing latest state without subscriptions
- In `useEffect` with empty deps when you need current state on mount only
- In async operations when state might change during execution

### Store Subscription Optimization

```typescript
// ❌ BAD: Object destructuring subscribes to entire store
const { currentFile } = useEditorStore()

// ✅ GOOD: Selector only re-renders when this specific value changes
const currentFile = useEditorStore(state => state.currentFile)

// ✅ GOOD: Derived selector for minimal re-renders
const hasCurrentFile = useEditorStore(state => !!state.currentFile)
const currentFileName = useEditorStore(state => state.currentFile?.name)
```

### CSS Visibility vs Conditional Rendering

For stateful UI components (like `react-resizable-panels`), use CSS visibility:

```typescript
// ❌ BAD: Conditional rendering breaks stateful components
{sidebarVisible ? <ResizablePanel /> : null}

// ✅ GOOD: CSS visibility preserves component tree
<ResizablePanel className={sidebarVisible ? '' : 'hidden'} />
```

### React Compiler (Automatic Memoization)

This app uses React Compiler which automatically handles memoization. You do **not** need to manually add:

- `useMemo` for computed values
- `useCallback` for function references
- `React.memo` for components

**Note:** The `getState()` pattern is still critical - it avoids store subscriptions, not memoization.

## Store Boundaries

**UIStore** - Use for:

- Panel visibility
- Layout state
- Command palette state
- UI modes and navigation

**Feature-specific stores** - Use for:

- Domain-specific state (e.g., `useDocumentStore`)
- Feature flags and configuration
- Temporary workflow state

## Adding a New Store

1. Create store file in `src/store/`
2. Follow the pattern with `devtools` middleware
3. Name the hook `use…Store`: the no-destructure rule in
   `.ast-grep/rules/zustand/no-destructure.yml` matches every hook with that
   name, so a new store is covered without editing the rule.

## Local settings per workspace (Work-01)

Some stores keep what a person set up on this computer, per workspace path,
in localStorage via `persist`. They are never bd state and never written by
the sync path:

| Store                   | Key                       | Holds                                                                 |
| ----------------------- | ------------------------- | --------------------------------------------------------------------- |
| `saved-views-store`     | `collier-saved-views`     | Saved filters (filter, sort, table), ordered                          |
| `favorites-store`       | `collier-favorites`       | Starred issue ids, newest first                                       |
| `history-store`         | `collier-history`         | Back/forward entries (view + issue), max 50                           |
| `issue-sort-store`      | `collier-issue-sort`      | The list's column sort                                                |
| `issue-tabs-store`      | `collier-issue-tabs`      | Issue tabs (preview + up to 12 fixed), closed tabs                    |
| `split-view-store`      | `collier-split-view`      | Split view: the active half and the other half's view, layout, filter |
| `detail-sections-store` | `collier-detail-sections` | Which sections of the issue detail are expanded                       |

`history-store` subscribes to the workspace store (`attachHistory`, wired in
`App.tsx`) and folds rapid issue changes in one view (j/k with the detail
following) into one entry. `area-store` (the last view per sidebar area) is
runtime only. `issue-tabs-store` follows the workspace store through
`useIssueTabs` (each opened issue lands in the preview tab); its actions
never write the workspace store. `split-view-store` keeps only the
_inactive_ half: the active half lives in the usual stores (view,
filter, layout), so everything else works on it unchanged; `activate`
swaps the two, and the inactive half's views read its saved state
through `HalfContext` (`src/lib/split-half.ts`). A hook that reads the
view, the filter or the layout for rendering must honour
`useInactiveHalf()`. A new key that E2E specs write belongs in
`PER_SPEC_STORAGE_KEYS` in `tests/e2e/wdio.conf.ts`, so one spec's settings
do not leak into the next.
