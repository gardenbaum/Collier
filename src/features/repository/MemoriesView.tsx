/**
 * MemoriesView — project knowledge (wave «Zeit und Aufräumen»,
 * package 4).
 *
 * bd keeps short notes per project (`bd remember`) and hands them to
 * every agent session through `bd prime`. The view lists them, filters
 * locally by key and text, adds or replaces a note (same key replaces)
 * and deletes one after a second click.
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { BookOpen } from 'lucide-react'
import { EmptyState } from '@/components/atoms'
import type { Memory } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import {
  actionButtonStyle,
  buttonDisabledStyle,
  errorBoxStyle,
  inputStyle,
  textareaStyle,
} from '@/lib/form-styles'
import {
  filterMemories,
  useForget,
  useMemories,
  useRemember,
} from '@/hooks/useMemories'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export function MemoriesView({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const query = useMemories(cwd)
  const remember = useRemember(cwd)
  const forget = useForget(cwd)
  const [search, setSearch] = useState('')
  const [content, setContent] = useState('')
  const [key, setKey] = useState('')
  const [confirming, setConfirming] = useState<string | null>(null)

  const all = query.data ?? []
  const shown = filterMemories(all, search)
  const text = content.trim()
  const valid = text !== '' && !text.startsWith('-')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || remember.isPending) return
    remember.mutate(
      { content: text, key: key.trim() },
      {
        onSuccess: memory => {
          setContent('')
          setKey('')
          toast.success(t('beads.views.memories.saved', { key: memory.key }))
        },
      }
    )
  }

  const edit = (memory: Memory) => {
    setKey(memory.key)
    setContent(memory.content)
    remember.reset()
  }

  const remove = (memoryKey: string) => {
    forget.mutate(memoryKey, {
      onSuccess: () => {
        setConfirming(null)
        toast.success(t('beads.views.memories.deleted', { key: memoryKey }))
      },
      onError: error => toast.error(formatBdError(error)),
    })
  }

  const smallButton =
    'shrink-0 rounded-[var(--radius)] border border-[color:var(--border)] px-2 py-0.5 text-2xs hover:bg-[color:var(--sidebar-accent)] disabled:opacity-50'

  return (
    <section
      data-testid="memories-view"
      aria-busy={query.isLoading}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      <p className="text-xs text-[color:var(--muted-foreground)]">
        {t('beads.views.memories.hint')}
      </p>

      <form
        data-testid="memories-form"
        onSubmit={submit}
        className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
      >
        <textarea
          data-testid="memories-content"
          aria-label={t('beads.views.memories.contentAria')}
          placeholder={t('beads.views.memories.contentPlaceholder')}
          value={content}
          onChange={e => setContent(e.target.value)}
          disabled={remember.isPending}
          rows={2}
          style={textareaStyle}
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            data-testid="memories-key"
            aria-label={t('beads.views.memories.keyAria')}
            placeholder={t('beads.views.memories.keyPlaceholder')}
            value={key}
            onChange={e => setKey(e.target.value)}
            disabled={remember.isPending}
            autoComplete="off"
            spellCheck={false}
            style={{ ...inputStyle, width: 'auto', flex: 1, minWidth: 140 }}
          />
          <button
            type="submit"
            data-testid="memories-save"
            disabled={!valid || remember.isPending}
            style={
              !valid || remember.isPending
                ? buttonDisabledStyle
                : actionButtonStyle
            }
          >
            {t('beads.views.memories.save')}
          </button>
        </div>
        <p className="text-2xs text-[color:var(--muted-foreground)]">
          {t('beads.views.memories.keyHint')}
        </p>
        {remember.error ? (
          <div
            role="alert"
            data-testid="memories-save-error"
            style={errorBoxStyle}
          >
            {formatBdError(remember.error)}
          </div>
        ) : null}
      </form>

      <input
        type="search"
        data-testid="memories-search"
        aria-label={t('beads.views.memories.searchAria')}
        placeholder={t('beads.views.memories.searchPlaceholder')}
        value={search}
        onChange={e => setSearch(e.target.value)}
        style={inputStyle}
      />

      {query.isLoading ? <LoadingRows data-testid="memories-loading" /> : null}

      {query.isError ? (
        <ErrorNotice
          data-testid="memories-error"
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        >
          {formatBdError(query.error)}
        </ErrorNotice>
      ) : null}

      {query.isSuccess && shown.length === 0 ? (
        <EmptyState
          data-testid="memories-empty"
          icon={BookOpen}
          title={t(
            all.length === 0
              ? 'beads.views.memories.empty.title'
              : 'beads.views.memories.noMatch.title'
          )}
          body={t(
            all.length === 0
              ? 'beads.views.memories.empty.body'
              : 'beads.views.memories.noMatch.body'
          )}
        />
      ) : (
        <ul data-testid="memories-list" className="flex flex-col gap-2">
          {shown.map(memory => (
            <li
              key={memory.key}
              data-testid={`memory-${memory.key}`}
              className="flex items-start gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-mono text-2xs text-[color:var(--muted-foreground)]">
                  {memory.key}
                </span>
                <span className="text-ui whitespace-pre-wrap">
                  {memory.content}
                </span>
              </div>
              <button
                type="button"
                data-testid={`memory-edit-${memory.key}`}
                onClick={() => edit(memory)}
                className={smallButton}
              >
                {t('beads.views.memories.edit')}
              </button>
              {confirming === memory.key ? (
                <>
                  <button
                    type="button"
                    data-testid={`memory-delete-confirm-${memory.key}`}
                    disabled={forget.isPending}
                    onClick={() => remove(memory.key)}
                    className={`${smallButton} text-[color:var(--danger)]`}
                  >
                    {t('beads.views.memories.deleteConfirm')}
                  </button>
                  <button
                    type="button"
                    data-testid={`memory-delete-cancel-${memory.key}`}
                    onClick={() => setConfirming(null)}
                    className={smallButton}
                  >
                    {t('beads.common.cancel')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  data-testid={`memory-delete-${memory.key}`}
                  onClick={() => setConfirming(memory.key)}
                  className={smallButton}
                >
                  {t('beads.views.memories.delete')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
