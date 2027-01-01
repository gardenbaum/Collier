/**
 * Beads services (wave 2027 A2/A3): the personal list of named bd
 * servers (`bd remote`), each with its own login, and a field that
 * opens one issue from any of them by its qualified id `//NAME/ID`
 * (read-only). A token typed here goes to `bd remote login` over stdin
 * and from there into the OS keychain; Collier keeps no copy. Rust
 * side: `src-tauri/src/beads/services.rs`.
 */
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { BeadsService, Issue } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatError } from '@/lib/error-format'

const servicesKey = (cwd: string) => ['beads', 'services', cwd] as const

type Result<T> = { status: 'ok'; data: T } | { status: 'error'; error: unknown }

/** Run one bd remote call; toast its error, refresh the list on success. */
function useServiceAction(cwd: string) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = useState(false)
  const run = async <T,>(
    call: () => Promise<Result<T>>,
    success?: string
  ): Promise<T | undefined> => {
    setBusy(true)
    try {
      const result = await call()
      if (result.status === 'error') {
        toast.error(formatError(result.error))
        return undefined
      }
      if (success) toast.success(success)
      await queryClient.invalidateQueries({ queryKey: servicesKey(cwd) })
      return result.data
    } finally {
      setBusy(false)
    }
  }
  return { busy, run }
}

export function BeadsServices({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const services = useQuery({
    queryKey: servicesKey(cwd),
    queryFn: async () => {
      const result = await commands.bdServices(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const list = services.data ?? []
  return (
    <section
      data-testid="connections-services"
      aria-labelledby="connections-services-title"
      className="flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <h2 id="connections-services-title" className="text-ui font-semibold">
        {t('beads.services.title')}
      </h2>
      <p className="text-xs text-[color:var(--muted-foreground)]">
        {t('beads.services.hint')}
      </p>
      {services.error ? (
        <p role="alert" className="text-xs text-[color:var(--danger)]">
          {formatError(services.error)}
        </p>
      ) : null}
      {services.data && list.length === 0 ? (
        <p
          data-testid="services-empty"
          className="text-xs text-[color:var(--muted-foreground)]"
        >
          {t('beads.services.empty')}
        </p>
      ) : null}
      {list.length > 0 ? (
        <ul className="flex flex-col divide-y divide-[color:var(--border)]">
          {list.map(service => (
            <ServiceRow key={service.name} cwd={cwd} service={service} />
          ))}
        </ul>
      ) : null}
      <AddService cwd={cwd} />
      {list.length > 0 ? <SharedIssue cwd={cwd} /> : null}
    </section>
  )
}

function ServiceRow({ cwd, service }: { cwd: string; service: BeadsService }) {
  const { t } = useTranslation()
  const { busy, run } = useServiceAction(cwd)
  const [signingIn, setSigningIn] = useState(false)
  const [token, setToken] = useState('')
  const [check, setCheck] = useState<string | null>(null)
  const signedIn = service.loginState === 'signedIn'
  const name = service.name

  const runCheck = async () => {
    const result = await run(() => commands.bdServiceCheck(cwd, name))
    if (result)
      setCheck(
        result.accepted
          ? t('beads.services.checkOk')
          : (result.error ?? t('beads.services.checkRefused'))
      )
  }
  const login = async () => {
    const done = await run(
      () => commands.bdServiceLogin(cwd, name, token),
      t('beads.services.signedInToast', { name })
    )
    setToken('')
    if (done !== undefined) {
      setSigningIn(false)
      setCheck(null)
    }
  }

  return (
    <li
      data-testid={`service-${name}`}
      className="flex flex-col gap-2 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono font-semibold">{name}</span>
        <span className="font-mono text-[color:var(--muted-foreground)]">
          {service.uri}
        </span>
        <span
          data-testid={`service-${name}-login`}
          data-state={service.loginState}
          className={
            signedIn
              ? 'text-[color:var(--success)]'
              : 'text-[color:var(--muted-foreground)]'
          }
        >
          {signedIn
            ? t('beads.services.signedIn')
            : t('beads.services.signedOut')}
        </span>
        {service.userDefault ? (
          <span
            data-testid={`service-${name}-default`}
            className="rounded-sm border border-[color:var(--border)] px-1"
          >
            {t('beads.services.default')}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            data-testid={`service-${name}-check`}
            onClick={() => void runCheck()}
          >
            {t('beads.services.check')}
          </Button>
          {signedIn ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid={`service-${name}-logout`}
              onClick={() => {
                setCheck(null)
                void run(
                  () => commands.bdServiceLogout(cwd, name),
                  t('beads.services.signedOutToast', { name })
                )
              }}
            >
              {t('beads.services.signOut')}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid={`service-${name}-login-open`}
              onClick={() => setSigningIn(open => !open)}
            >
              {t('beads.services.signIn')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            data-testid={`service-${name}-make-default`}
            onClick={() =>
              void run(() =>
                commands.bdServiceDefault(
                  cwd,
                  service.userDefault ? null : name
                )
              )
            }
          >
            {service.userDefault
              ? t('beads.services.clearDefault')
              : t('beads.services.makeDefault')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            data-testid={`service-${name}-remove`}
            onClick={() =>
              void run(
                () => commands.bdServiceRemove(cwd, name),
                t('beads.services.removedToast', { name })
              )
            }
          >
            {t('beads.services.remove')}
          </Button>
        </div>
      </div>
      {check ? (
        <p
          data-testid={`service-${name}-check-result`}
          className="font-mono text-[color:var(--muted-foreground)]"
        >
          {check}
        </p>
      ) : null}
      {signingIn ? (
        <form
          className="flex flex-col gap-1"
          onSubmit={event => {
            event.preventDefault()
            void login()
          }}
        >
          <label htmlFor={`service-${name}-token`}>
            {t('beads.services.tokenLabel')}
          </label>
          <div className="flex gap-2">
            <Input
              id={`service-${name}-token`}
              data-testid={`service-${name}-token`}
              type="password"
              autoComplete="off"
              value={token}
              onChange={event => setToken(event.target.value)}
            />
            <Button
              type="submit"
              size="sm"
              disabled={busy || token.trim() === ''}
              data-testid={`service-${name}-login-submit`}
            >
              {t('beads.services.signIn')}
            </Button>
          </div>
          <p className="text-[color:var(--muted-foreground)]">
            {t('beads.services.tokenHint')}
          </p>
        </form>
      ) : null}
    </li>
  )
}

function AddService({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const { busy, run } = useServiceAction(cwd)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const add = async () => {
    const done = await run(
      () => commands.bdServiceAdd(cwd, name.trim(), url.trim()),
      t('beads.services.addedToast', { name: name.trim() })
    )
    if (done !== undefined) {
      setName('')
      setUrl('')
    }
  }
  return (
    <form
      data-testid="service-add"
      className="flex flex-wrap items-end gap-2 text-xs"
      onSubmit={event => {
        event.preventDefault()
        void add()
      }}
    >
      <label className="flex flex-col gap-1">
        {t('beads.services.name')}
        <Input
          data-testid="service-add-name"
          value={name}
          placeholder="team"
          autoComplete="off"
          spellCheck={false}
          className="w-32"
          onChange={event => setName(event.target.value)}
        />
      </label>
      <label className="flex min-w-48 flex-1 flex-col gap-1">
        {t('beads.services.url')}
        <Input
          data-testid="service-add-url"
          value={url}
          placeholder="https://beads.example.com"
          autoComplete="off"
          spellCheck={false}
          onChange={event => setUrl(event.target.value)}
        />
      </label>
      <Button
        type="submit"
        size="sm"
        data-testid="service-add-submit"
        disabled={busy || name.trim() === '' || url.trim() === ''}
      >
        {t('beads.services.add')}
      </Button>
    </form>
  )
}

/** `//NAME/ID`: one issue from another service, read-only. */
function SharedIssue({ cwd }: { cwd: string }) {
  const { t } = useTranslation()
  const [reference, setReference] = useState('')
  // The card shows the reference that was looked up, not the field,
  // which the person may have changed since.
  const [shown, setShown] = useState<{ ref: string; issue: Issue } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const issue = shown?.issue ?? null
  const open = async () => {
    const ref = reference.trim()
    setBusy(true)
    setError(null)
    setShown(null)
    try {
      const result = await commands.bdShowQualified(cwd, ref)
      if (result.status === 'ok') setShown({ ref, issue: result.data })
      else setError(formatError(result.error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div
      data-testid="shared-issue"
      className="flex flex-col gap-2 border-t border-[color:var(--border)] pt-3 text-xs"
    >
      <form
        className="flex items-end gap-2"
        onSubmit={event => {
          event.preventDefault()
          void open()
        }}
      >
        <label className="flex flex-1 flex-col gap-1">
          {t('beads.services.sharedLabel')}
          <Input
            data-testid="shared-issue-ref"
            value={reference}
            placeholder="//team/sv-12"
            autoComplete="off"
            spellCheck={false}
            readOnly={busy}
            onChange={event => setReference(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          size="sm"
          data-testid="shared-issue-open"
          disabled={busy || !reference.trim().startsWith('//')}
        >
          {t('beads.services.sharedOpen')}
        </Button>
      </form>
      {error ? (
        <p
          role="alert"
          data-testid="shared-issue-error"
          className="font-mono text-[color:var(--danger)]"
        >
          {error}
        </p>
      ) : null}
      {issue ? (
        <article
          data-testid="shared-issue-card"
          className="flex flex-col gap-1 rounded-[var(--radius)] border border-[color:var(--border)] p-2"
        >
          <header className="flex flex-wrap items-center gap-2">
            <span data-testid="shared-issue-ref-shown" className="font-mono">
              {shown?.ref}
            </span>
            <span data-testid="shared-issue-status">{issue.status}</span>
            <span className="text-[color:var(--muted-foreground)]">
              P{issue.priority}
            </span>
            <span className="text-[color:var(--muted-foreground)]">
              {t('beads.services.readOnly')}
            </span>
          </header>
          <h3 data-testid="shared-issue-title" className="font-semibold">
            {issue.title}
          </h3>
          {issue.description ? (
            <p className="whitespace-pre-wrap text-[color:var(--muted-foreground)]">
              {issue.description}
            </p>
          ) : null}
          {issue.assignee ? (
            <p>{t('beads.services.assignee', { name: issue.assignee })}</p>
          ) : null}
        </article>
      ) : null}
    </div>
  )
}
