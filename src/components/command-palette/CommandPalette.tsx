import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUIStore } from '@/store/ui-store'
import { useCommandContext } from '@/hooks/use-command-context'
import { getAllCommands, executeCommand } from '@/lib/commands'
import { Monogram } from '@/components/atoms'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useWorkspaceRows } from '@/lib/workspace-rows'
import { searchIssues } from '@/lib/palette-issue-search'
import { areaOf } from '@/lib/navigation'
import { useFormatKeys } from '@/hooks/use-shortcut-label'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
} from '@/components/ui/command'

export function CommandPalette() {
  const { t } = useTranslation()
  const formatShortcut = useFormatKeys()
  const commandPaletteOpen = useUIStore(state => state.commandPaletteOpen)
  const setCommandPaletteOpen = useUIStore(state => state.setCommandPaletteOpen)
  const toggleCommandPalette = useUIStore(state => state.toggleCommandPalette)
  const commandContext = useCommandContext()
  const [search, setSearch] = useState('')

  // Work-01 C: issues of the open workspace match too.
  const repoPath = useWorkspaceStore(state => state.repoPath)
  const { rows } = useWorkspaceRows(repoPath)
  const issueHits = searchIssues(rows, search)

  // Get all available commands grouped by category
  const commands = getAllCommands(commandContext, search, t)
  const commandGroups = commands.reduce(
    (groups, command) => {
      const group = command.group || 'other'
      if (!groups[group]) {
        groups[group] = []
      }
      groups[group].push(command)
      return groups
    },
    {} as Record<string, typeof commands>
  )

  // Handle command execution
  const handleCommandSelect = async (commandId: string) => {
    setCommandPaletteOpen(false)
    setSearch('') // Clear search when closing

    const result = await executeCommand(commandId, commandContext)

    if (!result.success && result.error) {
      commandContext.showToast(result.error, 'error')
    }
  }

  // Open an issue: in its list when the current view has no table
  // of issues (the detail lives beside the Work area's lists).
  const handleIssueSelect = (id: string) => {
    setCommandPaletteOpen(false)
    setSearch('')
    const workspace = useWorkspaceStore.getState()
    if (areaOf(workspace.activeView) !== 'work') workspace.setActiveView('list')
    workspace.openIssue(id)
  }

  // Handle dialog open/close with search clearing
  const handleOpenChange = (open: boolean) => {
    setCommandPaletteOpen(open)
    if (!open) {
      setSearch('') // Clear search when closing
    }
  }

  // Keyboard shortcut handler
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        toggleCommandPalette()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [toggleCommandPalette])

  // Helper function to get readable group labels
  const getGroupLabel = (groupName: string): string => {
    const key = `commands.group.${groupName}`
    const translated = t(key)
    // If translation exists, use it; otherwise capitalize the group name
    return translated !== key
      ? translated
      : groupName.charAt(0).toUpperCase() + groupName.slice(1)
  }

  return (
    <CommandDialog
      open={commandPaletteOpen}
      onOpenChange={handleOpenChange}
      title={t('commandPalette.title')}
      description={t('commandPalette.placeholder')}
      // getAllCommands already filters by the translated label and
      // description; cmdk's own filter would re-filter by `value`
      // (the command id) and hide matches in every non-English locale.
      shouldFilter={false}
    >
      <div className="flex items-center gap-2 px-3 py-2 border-b border-[color:var(--border)]">
        <Monogram size={18} />
        <span className="text-xs font-semibold text-[color:var(--foreground)]">
          Collier
        </span>
        {/* mr-8 keeps the hint clear of the dialog's close button. */}
        <span className="ml-auto mr-8 text-3xs font-mono text-[color:var(--muted-foreground)]">
          {formatShortcut('Mod+K')}
        </span>
      </div>
      <CommandInput
        placeholder={t('commandPalette.placeholder')}
        value={search}
        onValueChange={setSearch}
      />
      <CommandList>
        <CommandEmpty>{t('commandPalette.noResults')}</CommandEmpty>

        {issueHits.length > 0 ? (
          <CommandGroup heading={t('commandPalette.issues')}>
            {issueHits.map(issue => (
              <CommandItem
                key={issue.id}
                value={`issue:${issue.id}`}
                data-testid="palette-issue-result"
                data-issue-id={issue.id}
                onSelect={() => handleIssueSelect(issue.id)}
              >
                <span className="shrink-0 whitespace-nowrap font-mono text-2xs text-muted-foreground group-data-[selected=true]/command-item:text-[color:var(--accent-foreground)]">
                  {issue.id}
                </span>
                <span className="ml-2 min-w-0 truncate">{issue.title}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        ) : null}

        {Object.entries(commandGroups).map(([groupName, groupCommands]) => (
          <CommandGroup key={groupName} heading={getGroupLabel(groupName)}>
            {groupCommands.map(command => (
              <CommandItem
                key={command.id}
                value={command.id}
                onSelect={() => handleCommandSelect(command.id)}
              >
                {command.icon && <command.icon className="mr-2 h-4 w-4" />}
                <span>{t(command.labelKey)}</span>
                {command.descriptionKey && (
                  <span className="ml-auto text-xs text-muted-foreground group-data-[selected=true]/command-item:text-[color:var(--accent-foreground)]">
                    {t(command.descriptionKey)}
                  </span>
                )}
                {command.shortcut && (
                  <CommandShortcut>
                    {formatShortcut(command.shortcut)}
                  </CommandShortcut>
                )}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </CommandDialog>
  )
}
