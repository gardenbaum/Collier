/**
 * TemplatesView — «Templates» (wave «Sicherheitsnetz und Vorlagen»,
 * package 3).
 *
 * Lists bd's formulas (project `.beads/formulas/` and the user's
 * `~/.beads/formulas/`). Picking one shows its steps and variables;
 * «Create issues» pours it (`bd mol pour`) into an epic with its
 * steps, renames the epic when a title is given and opens it. «Save
 * an epic as template» writes a new formula from an existing epic
 * (`bd mol distill`).
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { LayoutTemplate } from 'lucide-react'
import { EmptyState } from '@/components/atoms'
import { Button } from '@/components/ui/button'
import type { FormulaDetail, FormulaVar } from '@/lib/bindings'
import { formatBdError } from '@/lib/error-format'
import { inputStyle, selectStyle } from '@/lib/form-styles'
import { typeLabel } from '@/lib/issue-labels'
import {
  isTemplateName,
  useDistill,
  useFormula,
  useFormulas,
  usePour,
} from '@/hooks/useTemplates'
import { WispList } from './WispList'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export interface TemplatesViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function TemplatesView({ cwd, onOpenIssue }: TemplatesViewProps) {
  const { t } = useTranslation()
  const formulas = useFormulas(cwd)
  const [selected, setSelected] = useState<string | null>(null)
  const all = formulas.data ?? []

  return (
    <section
      data-testid="templates-view"
      aria-busy={formulas.isLoading}
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      <p className="text-xs text-[color:var(--muted-foreground)]">
        {t('beads.views.templates.hint')}
      </p>

      {formulas.isLoading ? (
        <LoadingRows data-testid="templates-loading" />
      ) : null}

      {formulas.isError ? (
        <ErrorNotice
          data-testid="templates-error"
          onRetry={() => void formulas.refetch()}
          retrying={formulas.isFetching}
        >
          {formatBdError(formulas.error)}
        </ErrorNotice>
      ) : null}

      {formulas.isSuccess && all.length === 0 ? (
        <EmptyState
          data-testid="templates-empty"
          icon={LayoutTemplate}
          title={t('beads.views.templates.empty.title')}
          body={t('beads.views.templates.empty.body')}
        />
      ) : null}

      {all.length > 0 ? (
        <ul data-testid="templates-list" className="flex flex-col gap-1">
          {all.map(formula => (
            <li key={formula.name}>
              <button
                type="button"
                data-testid={`template-${formula.name}`}
                aria-pressed={selected === formula.name}
                onClick={() =>
                  setSelected(selected === formula.name ? null : formula.name)
                }
                className="flex w-full min-w-0 items-center gap-3 rounded-[var(--radius)] border border-[color:var(--border)] px-3 py-2 text-left hover:bg-[color:var(--sidebar-accent)] aria-pressed:bg-[color:var(--sidebar-accent)]"
              >
                <span className="shrink-0 font-mono text-xs">
                  {formula.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-xs text-[color:var(--muted-foreground)]">
                  {formula.description}
                </span>
                <span className="shrink-0 text-2xs text-[color:var(--muted-foreground)]">
                  {t('beads.views.templates.counts', {
                    steps: formula.steps,
                    vars: formula.vars,
                  })}
                </span>
              </button>
              {selected === formula.name ? (
                <FormulaPanel
                  key={formula.name}
                  cwd={cwd}
                  name={formula.name}
                  kind={formula.kind}
                  onOpenIssue={onOpenIssue}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <DistillForm cwd={cwd} />
      <WispList cwd={cwd} onOpenIssue={onOpenIssue} />
    </section>
  )
}

function initialValues(vars: readonly FormulaVar[]): Record<string, string> {
  return Object.fromEntries(
    vars.map(v => [v.name, v.default ?? v.options[0] ?? ''])
  )
}

function FormulaPanel({
  cwd,
  name,
  kind,
  onOpenIssue,
}: {
  cwd: string
  name: string
  kind: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const detail = useFormula(cwd, name)

  if (detail.isError) {
    return (
      <p
        role="alert"
        data-testid="template-detail-error"
        className="px-3 py-2 text-xs text-[color:var(--danger)]"
      >
        {formatBdError(detail.error)}
      </p>
    )
  }
  if (!detail.data) return null
  return (
    <div
      data-testid="template-detail"
      className="mt-1 flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <ol className="flex list-decimal flex-col gap-0.5 pl-5 text-xs">
        {detail.data.steps.map(step => (
          <li key={step.id} data-testid={`template-step-${step.id}`}>
            <span>{step.title}</span>{' '}
            <span className="text-2xs text-[color:var(--muted-foreground)]">
              {typeLabel(t, step.issueType)}
              {step.priority != null ? ` · P${step.priority}` : ''}
              {step.dependsOn.length > 0
                ? ` · ${t('beads.views.templates.after', { steps: step.dependsOn.join(', ') })}`
                : ''}
            </span>
          </li>
        ))}
      </ol>
      {kind === 'workflow' ? (
        <PourForm cwd={cwd} detail={detail.data} onOpenIssue={onOpenIssue} />
      ) : (
        <p className="text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.templates.notPourable', { kind })}
        </p>
      )}
    </div>
  )
}

function PourForm({
  cwd,
  detail,
  onOpenIssue,
}: {
  cwd: string
  detail: FormulaDetail
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const pour = usePour(cwd)
  const [values, setValues] = useState(() => initialValues(detail.vars))
  const [title, setTitle] = useState('')
  const [assignee, setAssignee] = useState('')
  const missing = detail.vars.some(
    v => v.required && (values[v.name] ?? '').trim() === ''
  )

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (missing || pour.isPending) return
    pour.mutate(
      {
        name: detail.name,
        vars: detail.vars.map(v => ({
          name: v.name,
          value: (values[v.name] ?? '').trim(),
        })),
        title,
        assignee,
      },
      {
        onSuccess: outcome => {
          const message = t('beads.views.templates.poured', {
            count: outcome.created,
            id: outcome.rootId,
          })
          if (outcome.renamed) toast.success(message)
          else
            toast.warning(
              `${message}. ${t('beads.views.templates.notRenamed')}`
            )
          onOpenIssue(outcome.rootId)
        },
      }
    )
  }

  return (
    <form
      data-testid="template-pour"
      onSubmit={submit}
      className="flex flex-col gap-2"
    >
      {detail.vars.map(v => (
        <label key={v.name} className="flex flex-col gap-0.5 text-xs">
          <span>
            <span className="font-mono">{v.name}</span>
            {v.required ? ' *' : ''}
            {v.description ? (
              <span className="text-[color:var(--muted-foreground)]">
                {' '}
                · {v.description}
              </span>
            ) : null}
          </span>
          {v.options.length > 0 ? (
            <select
              data-testid={`template-var-${v.name}`}
              value={values[v.name] ?? ''}
              onChange={e => setValues({ ...values, [v.name]: e.target.value })}
              style={selectStyle}
            >
              {v.options.map(option => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              data-testid={`template-var-${v.name}`}
              value={values[v.name] ?? ''}
              onChange={e => setValues({ ...values, [v.name]: e.target.value })}
              autoComplete="off"
              style={inputStyle}
            />
          )}
        </label>
      ))}
      <label className="flex flex-col gap-0.5 text-xs">
        {t('beads.views.templates.epicTitle')}
        <input
          type="text"
          data-testid="template-title"
          placeholder={detail.name}
          value={title}
          onChange={e => setTitle(e.target.value)}
          autoComplete="off"
          style={inputStyle}
        />
      </label>
      <label className="flex flex-col gap-0.5 text-xs">
        {t('beads.views.templates.assignee')}
        <input
          type="text"
          data-testid="template-assignee"
          value={assignee}
          onChange={e => setAssignee(e.target.value)}
          autoComplete="off"
          style={inputStyle}
        />
      </label>
      <div>
        <Button
          size="sm"
          type="submit"
          data-testid="template-pour-submit"
          disabled={missing || pour.isPending}
        >
          {pour.isPending
            ? t('beads.views.templates.pouring')
            : t('beads.views.templates.pour')}
        </Button>
      </div>
      {pour.error ? (
        <p
          role="alert"
          data-testid="template-pour-error"
          className="text-xs text-[color:var(--danger)]"
        >
          {formatBdError(pour.error)}
        </p>
      ) : null}
    </form>
  )
}

function DistillForm({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const distill = useDistill(cwd)
  const [epicId, setEpicId] = useState('')
  const [name, setName] = useState('')
  const valid = epicId.trim() !== '' && isTemplateName(name)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || distill.isPending) return
    distill.mutate(
      { epicId, name },
      {
        onSuccess: outcome => {
          setEpicId('')
          setName('')
          toast.success(
            t('beads.views.templates.distilled', {
              name: outcome.name,
              path: outcome.path,
            })
          )
        },
      }
    )
  }

  return (
    <form
      data-testid="template-distill"
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <h2 className="text-ui font-semibold">
        {t('beads.views.templates.distill.title')}
      </h2>
      <p className="text-xs text-[color:var(--muted-foreground)]">
        {t('beads.views.templates.distill.hint')}
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          data-testid="template-distill-epic"
          aria-label={t('beads.views.templates.distill.epic')}
          placeholder={t('beads.views.templates.distill.epic')}
          value={epicId}
          onChange={e => setEpicId(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          style={{ ...inputStyle, width: 'auto', flex: 1, minWidth: 120 }}
        />
        <input
          type="text"
          data-testid="template-distill-name"
          aria-label={t('beads.views.templates.distill.name')}
          placeholder={t('beads.views.templates.distill.name')}
          value={name}
          onChange={e => setName(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          style={{ ...inputStyle, width: 'auto', flex: 1, minWidth: 120 }}
        />
        <Button
          size="sm"
          type="submit"
          variant="outline"
          data-testid="template-distill-submit"
          disabled={!valid || distill.isPending}
        >
          {t('beads.views.templates.distill.save')}
        </Button>
      </div>
      {distill.error ? (
        <p
          role="alert"
          data-testid="template-distill-error"
          className="text-xs text-[color:var(--danger)]"
        >
          {formatBdError(distill.error)}
        </p>
      ) : null}
    </form>
  )
}
