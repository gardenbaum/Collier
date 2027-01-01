import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { BeadsServices } from './BeadsServices'

const cmd = vi.hoisted(() => ({
  bdServices: vi.fn(),
  bdServiceAdd: vi.fn(),
  bdServiceRemove: vi.fn(),
  bdServiceDefault: vi.fn(),
  bdServiceCheck: vi.fn(),
  bdServiceLogin: vi.fn(),
  bdServiceLogout: vi.fn(),
  bdShowQualified: vi.fn(),
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const ok = (data: unknown = null) => ({ status: 'ok', data })
const fail = (message: string) => ({
  status: 'error',
  error: { type: 'InvalidInput', message },
})

const team = {
  name: 'team',
  uri: 'http://127.0.0.1:47990',
  loginState: 'signedOut',
  userDefault: false,
}
const secure = {
  name: 'secure',
  uri: 'https://beads.example.com',
  loginState: 'signedIn',
  userDefault: true,
}

describe('BeadsServices', () => {
  beforeEach(() => {
    for (const f of Object.values(cmd)) f.mockReset()
    toast.success.mockReset()
    toast.error.mockReset()
    for (const f of [
      cmd.bdServiceAdd,
      cmd.bdServiceRemove,
      cmd.bdServiceDefault,
      cmd.bdServiceLogin,
      cmd.bdServiceLogout,
    ])
      f.mockResolvedValue(ok())
  })

  it('says when there is no service yet and adds one', async () => {
    cmd.bdServices.mockResolvedValue(ok([]))
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    expect(await screen.findByTestId('services-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('shared-issue')).toBeNull()
    await user.type(screen.getByTestId('service-add-name'), 'team')
    await user.type(
      screen.getByTestId('service-add-url'),
      'http://127.0.0.1:47990'
    )
    await user.click(screen.getByTestId('service-add-submit'))
    await waitFor(() =>
      expect(cmd.bdServiceAdd).toHaveBeenCalledWith(
        '/w',
        'team',
        'http://127.0.0.1:47990'
      )
    )
    expect(toast.success).toHaveBeenCalledWith('Added team')
    expect(screen.getByTestId('service-add-name')).toHaveValue('')
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('keeps the form when bd refuses the name', async () => {
    cmd.bdServices.mockResolvedValue(ok([]))
    cmd.bdServiceAdd.mockResolvedValue(fail('remote "team" already exists'))
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    await user.type(await screen.findByTestId('service-add-name'), 'team')
    await user.type(screen.getByTestId('service-add-url'), 'http://h')
    await user.click(screen.getByTestId('service-add-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(screen.getByTestId('service-add-name')).toHaveValue('team')
  })

  it('lists services with login state and default', async () => {
    cmd.bdServices.mockResolvedValue(ok([team, secure]))
    render(<BeadsServices cwd="/w" />)
    expect(await screen.findByTestId('service-team-login')).toHaveTextContent(
      'Not signed in'
    )
    expect(screen.getByTestId('service-secure-login')).toHaveAttribute(
      'data-state',
      'signedIn'
    )
    expect(screen.getByTestId('service-secure-default')).toBeInTheDocument()
    expect(screen.queryByTestId('service-team-default')).toBeNull()
    expect(screen.getByTestId('shared-issue')).toBeInTheDocument()
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('signs in with a token and clears the field', async () => {
    cmd.bdServices.mockResolvedValue(ok([team]))
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    await user.click(await screen.findByTestId('service-team-login-open'))
    const field = screen.getByTestId('service-team-token')
    expect(field).toHaveAttribute('type', 'password')
    expect(screen.getByTestId('service-team-login-submit')).toBeDisabled()
    await user.type(field, 'tok-123')
    await user.click(screen.getByTestId('service-team-login-submit'))
    await waitFor(() =>
      expect(cmd.bdServiceLogin).toHaveBeenCalledWith('/w', 'team', 'tok-123')
    )
    expect(toast.success).toHaveBeenCalledWith('Signed in to team')
    await waitFor(() =>
      expect(screen.queryByTestId('service-team-token')).toBeNull()
    )
  })

  it('keeps the login form open, but empty, when bd refuses the token', async () => {
    cmd.bdServices.mockResolvedValue(ok([team]))
    cmd.bdServiceLogin.mockResolvedValue(fail('401 unauthenticated'))
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    await user.click(await screen.findByTestId('service-team-login-open'))
    await user.type(screen.getByTestId('service-team-token'), 'wrong')
    await user.click(screen.getByTestId('service-team-login-submit'))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    expect(screen.getByTestId('service-team-token')).toHaveValue('')
  })

  it('checks, signs out, toggles the default and removes', async () => {
    cmd.bdServices.mockResolvedValue(ok([secure, team]))
    cmd.bdServiceCheck
      .mockResolvedValueOnce(ok({ accepted: true, error: null }))
      .mockResolvedValueOnce(ok({ accepted: false, error: 'no usable login' }))
      .mockResolvedValueOnce(ok({ accepted: false, error: null }))
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    await user.click(await screen.findByTestId('service-secure-check'))
    expect(
      await screen.findByTestId('service-secure-check-result')
    ).toHaveTextContent('accepts your login')
    await user.click(screen.getByTestId('service-team-check'))
    expect(
      await screen.findByTestId('service-team-check-result')
    ).toHaveTextContent('no usable login')
    await user.click(screen.getByTestId('service-team-check'))
    await waitFor(() =>
      expect(screen.getByTestId('service-team-check-result')).toHaveTextContent(
        'refused'
      )
    )
    await user.click(screen.getByTestId('service-secure-logout'))
    await waitFor(() =>
      expect(cmd.bdServiceLogout).toHaveBeenCalledWith('/w', 'secure')
    )
    await user.click(screen.getByTestId('service-secure-make-default'))
    await waitFor(() =>
      expect(cmd.bdServiceDefault).toHaveBeenCalledWith('/w', null)
    )
    await user.click(screen.getByTestId('service-team-make-default'))
    await waitFor(() =>
      expect(cmd.bdServiceDefault).toHaveBeenCalledWith('/w', 'team')
    )
    await user.click(screen.getByTestId('service-team-remove'))
    await waitFor(() =>
      expect(cmd.bdServiceRemove).toHaveBeenCalledWith('/w', 'team')
    )
    expect(toast.success).toHaveBeenCalledWith('Removed team')
    expect(cmd.bdServices.mock.calls.length).toBeGreaterThan(1)
  })

  it('shows the error when the list cannot be read', async () => {
    cmd.bdServices.mockResolvedValue(fail('bd remote list failed'))
    render(<BeadsServices cwd="/w" />)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'bd remote list failed'
    )
  })

  it('opens an issue from another service read-only', async () => {
    cmd.bdServices.mockResolvedValue(ok([team]))
    cmd.bdShowQualified.mockResolvedValue(
      ok({
        id: 'sv-800',
        title: 'Server issue one',
        status: 'open',
        priority: 1,
        description: 'Lives on the team server',
        assignee: 'ana',
      })
    )
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    const field = await screen.findByTestId('shared-issue-ref')
    await user.type(field, 'sv-800')
    expect(screen.getByTestId('shared-issue-open')).toBeDisabled()
    await user.clear(field)
    await user.type(field, '//team/sv-800')
    await user.click(screen.getByTestId('shared-issue-open'))
    expect(await screen.findByTestId('shared-issue-title')).toHaveTextContent(
      'Server issue one'
    )
    expect(cmd.bdShowQualified).toHaveBeenCalledWith('/w', '//team/sv-800')
    expect(screen.getByTestId('shared-issue-card')).toHaveTextContent(
      'Assigned to ana'
    )
    expect(screen.getByTestId('shared-issue-card')).toHaveTextContent(
      'Lives on the team server'
    )
    // Editing the field does not relabel the issue that was loaded.
    await user.type(field, '1')
    expect(screen.getByTestId('shared-issue-ref-shown')).toHaveTextContent(
      /^\/\/team\/sv-800$/
    )
  })

  it('says why a shared issue cannot be opened', async () => {
    cmd.bdServices.mockResolvedValue(ok([team]))
    cmd.bdShowQualified
      .mockResolvedValueOnce(fail('no issue sv-9 on team'))
      .mockResolvedValueOnce(
        ok({ id: 'sv-1', title: 'Bare', status: 'closed', priority: 3 })
      )
    const user = userEvent.setup()
    render(<BeadsServices cwd="/w" />)
    await user.type(
      await screen.findByTestId('shared-issue-ref'),
      '//team/sv-9'
    )
    await user.click(screen.getByTestId('shared-issue-open'))
    expect(await screen.findByTestId('shared-issue-error')).toHaveTextContent(
      'no issue sv-9'
    )
    await user.click(screen.getByTestId('shared-issue-open'))
    expect(await screen.findByTestId('shared-issue-title')).toHaveTextContent(
      'Bare'
    )
    expect(screen.queryByTestId('shared-issue-error')).toBeNull()
  })
})
