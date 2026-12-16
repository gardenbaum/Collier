/**
 * BdCompatibilityBanner — warns when the installed `bd` or the
 * workspace's schema is outside what Collier supports.
 *
 * Collier reads bd's JSON output, so a bd major version or a schema it
 * doesn't know can break views in ways that look like app bugs. The
 * check runs once per workspace (`bd --version` and
 * `bd list --limit 1 --json`) and is keyed outside `['beads']` so
 * watcher events and window focus never re-run it.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { TriangleAlert, X } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import { compatibilityProblems } from '@/lib/bd-compat'

export function BdCompatibilityBanner({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const [dismissed, setDismissed] = useState<string | null>(null)
  const detect = useQuery({
    queryKey: ['bd-compat', cwd],
    queryFn: async () => {
      const result = await commands.detectBd(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    staleTime: Infinity,
    retry: false,
  })

  if (!detect.data || dismissed === cwd) return null
  const problems = compatibilityProblems(detect.data)
  if (problems.length === 0) return null

  return (
    <div
      role="alert"
      data-testid="bd-compat-banner"
      className="flex shrink-0 items-start gap-2 border-b border-[color:var(--border)] bg-[color:var(--secondary)] px-6 py-2 text-[12px] text-[color:var(--foreground)]"
    >
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="flex-1">
        {problems.map(p => (
          <p key={p.key}>{t(p.key, p.values)}</p>
        ))}
      </div>
      <button
        type="button"
        data-testid="bd-compat-dismiss"
        aria-label={t('beads.compat.dismiss')}
        onClick={() => setDismissed(cwd)}
        className="shrink-0 rounded p-0.5 hover:bg-[color:var(--accent-subtle)]"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  )
}
