import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { usePlatform, type AppPlatform } from '@/hooks/use-platform'
import { useWorkspaceStore } from '@/store/workspace-store'
import { MacOSWindowControls } from './MacOSWindowControls'
import { WindowsWindowControls } from './WindowsWindowControls'
import {
  TitleBarLeftActions,
  TitleBarRightActions,
  TitleBarTitle,
  CommandPaletteHint,
} from './TitleBarContent'
import { LinuxTitleBar } from './LinuxTitleBar'

interface TitleBarProps {
  className?: string
  title?: string
  /**
   * Force a specific platform for development/testing.
   * Only works in development builds.
   */
  forcePlatform?: AppPlatform
}

/**
 * Cross-platform title bar component.
 *
 * Renders platform-specific title bars:
 * - **macOS**: Custom title bar with traffic lights on LEFT
 * - **Windows**: Custom title bar with controls on RIGHT
 * - **Linux**: Toolbar only (native decorations provide window controls)
 *
 * Use `forcePlatform` prop in development to test other platform layouts.
 */
export function TitleBar({ className, title, forcePlatform }: TitleBarProps) {
  const { t } = useTranslation()
  const repoPath = useWorkspaceStore(s => s.repoPath)
  const displayTitle = title ?? t('titlebar.default')
  const detectedPlatform = usePlatform()

  // In development, allow forcing a platform for testing
  const platform =
    import.meta.env.DEV && forcePlatform ? forcePlatform : detectedPlatform

  // Linux uses native decorations, so render just the toolbar
  if (platform === 'linux') {
    return (
      <LinuxTitleBar
        className={className}
        title={displayTitle}
        repoPath={repoPath}
      />
    )
  }

  // Windows: controls on the right
  if (platform === 'windows') {
    return (
      <div
        data-tauri-drag-region
        className={cn(
          'relative flex h-[38px] w-full shrink-0 items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--sidebar)]',
          className
        )}
      >
        {/* Left side - Actions */}
        <div className="flex items-center pl-2">
          <TitleBarLeftActions />
        </div>

        {/* Center - Title */}
        <TitleBarTitle title={displayTitle} repoPath={repoPath} />

        {/* Right side - Actions + Window Controls */}
        <div className="flex items-center gap-1 pr-2">
          <CommandPaletteHint />
          <TitleBarRightActions />
          <WindowsWindowControls />
        </div>
      </div>
    )
  }

  // macOS (default): traffic lights stay physically on the left, also in
  // RTL; the rest of the bar mirrors. `pl-[76px]` reserves their width
  // (px-3 + 3 × 12px buttons + 2 × gap-2).
  return (
    <div
      data-tauri-drag-region
      className={cn(
        'relative flex h-[38px] w-full shrink-0 items-center justify-between border-b border-[color:var(--border)] bg-[color:var(--sidebar)] backdrop-blur-xl pl-[76px]',
        className
      )}
    >
      <MacOSWindowControls className="absolute inset-y-0 left-0" />

      {/* Start side - Actions */}
      <div className="flex items-center">
        <TitleBarLeftActions />
      </div>

      {/* Center - Title */}
      <TitleBarTitle title={displayTitle} repoPath={repoPath} />

      {/* Right side - Actions */}
      <div className="flex items-center gap-1 pr-2">
        <CommandPaletteHint />
        <TitleBarRightActions />
      </div>
    </div>
  )
}
