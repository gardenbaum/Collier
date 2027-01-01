/**
 * HumanAnswer — answer or dismiss an issue an agent labelled `human`
 * (`bd human respond` / `bd human dismiss`, Wave C package 2), right in
 * «Braucht dich». Answering adds the text as a comment and closes the
 * issue; dismissing closes it with an optional reason. The agent reads
 * the answer from the comment.
 */
import { useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { inputStyle, textareaStyle } from '@/lib/form-styles'
import { humanDrafts, type HumanMode } from './human-drafts'

type Mode = HumanMode

export interface HumanAnswerProps {
  cwd: string
  id: string
  /** The attention row of the question, shown left of the actions. */
  row: ReactNode
}

export function HumanAnswer({ cwd, id, row }: HumanAnswerProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const key = `${cwd}\u0000${id}`
  const [mode, setModeState] = useState<Mode>(
    () => humanDrafts.get(key)?.mode ?? 'idle'
  )
  const [text, setTextState] = useState(() => humanDrafts.get(key)?.text ?? '')
  const remember = (next: { mode: Mode; text: string }) => {
    if (next.mode === 'idle' && next.text === '') humanDrafts.delete(key)
    else humanDrafts.set(key, next)
  }
  const setMode = (next: Mode) => {
    setModeState(next)
    remember({ mode: next, text })
  }
  const setText = (next: string) => {
    setTextState(next)
    remember({ mode, text: next })
  }
  const send = useMutation({
    mutationFn: async (kind: Exclude<Mode, 'idle'>) => {
      const result =
        kind === 'respond'
          ? await commands.bdHumanRespond(cwd, id, text)
          : await commands.bdHumanDismiss(cwd, id, text.trim() || null)
      if (result.status !== 'ok') throw result.error
      return kind
    },
    onSuccess: kind => {
      setModeState('idle')
      setTextState('')
      humanDrafts.delete(key)
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      toast.success(
        kind === 'respond'
          ? t('beads.views.attention.human.responded', { id })
          : t('beads.views.attention.human.dismissed', { id })
      )
    },
    onError: error => toast.error(formatBdError(error)),
  })

  const actions =
    mode === 'idle' ? (
      <div className="flex shrink-0 gap-1.5">
        <Button
          size="sm"
          variant="outline"
          data-testid={`human-respond-${id}`}
          onClick={() => setMode('respond')}
        >
          {t('beads.views.attention.human.respond')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          data-testid={`human-dismiss-${id}`}
          onClick={() => setMode('dismiss')}
        >
          {t('beads.views.attention.human.dismiss')}
        </Button>
      </div>
    ) : null

  const responding = mode === 'respond'
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (mode === 'idle' || (responding && text.trim() === '')) return
    send.mutate(mode)
  }
  const form =
    mode === 'idle' ? null : (
      <form
        data-testid={`human-form-${id}`}
        data-mode={mode}
        onSubmit={submit}
        className="flex w-full flex-col gap-2 pl-7"
      >
        {responding ? (
          <textarea
            data-testid={`human-text-${id}`}
            aria-label={t('beads.views.attention.human.answerAria', { id })}
            placeholder={t('beads.views.attention.human.answerPlaceholder')}
            value={text}
            onChange={e => setText(e.target.value)}
            disabled={send.isPending}
            rows={3}
            autoFocus
            style={textareaStyle}
          />
        ) : (
          <input
            type="text"
            data-testid={`human-text-${id}`}
            aria-label={t('beads.views.attention.human.reasonAria', { id })}
            placeholder={t('beads.views.attention.human.reasonPlaceholder')}
            value={text}
            onChange={e => setText(e.target.value)}
            disabled={send.isPending}
            autoFocus
            style={inputStyle}
          />
        )}
        <div className="flex justify-end gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid={`human-cancel-${id}`}
            disabled={send.isPending}
            onClick={() => {
              setModeState('idle')
              setTextState('')
              humanDrafts.delete(key)
            }}
          >
            {t('beads.views.attention.human.cancel')}
          </Button>
          <Button
            type="submit"
            size="sm"
            variant={responding ? 'default' : 'destructive'}
            data-testid={`human-submit-${id}`}
            disabled={send.isPending || (responding && text.trim() === '')}
          >
            {responding
              ? t('beads.views.attention.human.send')
              : t('beads.views.attention.human.confirmDismiss')}
          </Button>
        </div>
      </form>
    )

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">{row}</div>
        {actions}
      </div>
      {form}
    </div>
  )
}
