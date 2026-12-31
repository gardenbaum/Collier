/**
 * CachedRowsNotice — says that the issue rows on screen come from the
 * start cache (Tempo-01 package 4) and wait for their first real read.
 *
 * The rows store marks them (`cachedAt`); the first watcher batch or
 * `bd list` answer clears the mark and the notice goes. Writes to the
 * workspace wait in Rust until then (`start_cache::until_confirmed`).
 */
import { useTranslation } from 'react-i18next'
import { History } from 'lucide-react'
import { useWorkspaceRows } from '@/lib/workspace-rows'

export function CachedRowsNotice({ cwd }: { cwd: string }) {
  const { t, i18n } = useTranslation()
  const { cachedAt } = useWorkspaceRows(cwd)
  if (cachedAt === null) return null
  const time = new Date(cachedAt).toLocaleString(i18n.language, {
    dateStyle: 'short',
    timeStyle: 'short',
  })
  return (
    <div
      role="status"
      data-testid="cached-rows-notice"
      className="flex shrink-0 items-center gap-2 border-b border-[color:var(--border)] bg-[color:var(--secondary)] px-6 py-1.5 text-[12px] text-[color:var(--muted-foreground)]"
    >
      <History className="size-3.5 shrink-0" aria-hidden />
      <p>{t('beads.startCache.notice', { time })}</p>
    </div>
  )
}
