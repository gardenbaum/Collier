import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { SchemaGateDialog } from './SchemaGateDialog'

const { mockDetectBd, mockMigrate, mockAdopt } = vi.hoisted(() => ({
  mockDetectBd: vi.fn(),
  mockMigrate: vi.fn(),
  mockAdopt: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    detectBd: mockDetectBd,
    bdMigrateSchema: mockMigrate,
    bdMigrateAdopt: mockAdopt,
  },
}))

const info = (schema_gate: unknown) => ({
  status: 'ok',
  data: {
    version: [1, 5, 1],
    schema_version: null,
    jsonl_path: null,
    backend: 'dolt',
    schema_gate,
  },
})

const consent = (remote_backed: boolean) => ({
  kind: 'consent',
  current_version: 74,
  required_version: 75,
  remote_backed,
  proxied: false,
})

describe('SchemaGateDialog', () => {
  beforeEach(() => {
    mockDetectBd.mockReset()
    mockMigrate.mockReset()
    mockAdopt.mockReset()
  })

  it('renders nothing when bd opens the database', async () => {
    mockDetectBd.mockResolvedValue(info(null))
    render(<SchemaGateDialog cwd="/repo" />)
    await waitFor(() => expect(mockDetectBd).toHaveBeenCalled())
    expect(screen.queryByTestId('schema-gate-consent')).toBeNull()
  })

  it('migrates only after the one-way step is confirmed', async () => {
    const user = userEvent.setup()
    mockDetectBd
      .mockResolvedValueOnce(info(consent(false)))
      .mockResolvedValue(info(null))
    mockMigrate.mockResolvedValue({
      status: 'ok',
      data: { backup_path: '/data/repo-1', pushed: false, push_error: null },
    })
    render(<SchemaGateDialog cwd="/repo" />)
    const migrate = await screen.findByTestId('schema-gate-migrate')
    expect(migrate).toBeDisabled()
    expect(screen.queryByTestId('schema-gate-adopt')).toBeNull()
    expect(await axeViolations(document.body)).toEqual([])
    await user.click(screen.getByTestId('schema-gate-confirm'))
    await user.click(migrate)
    expect(mockMigrate).toHaveBeenCalledWith('/repo', false, false)
    await waitFor(() =>
      expect(screen.queryByTestId('schema-gate-consent')).toBeNull()
    )
  })

  it('offers the pull for a remote-backed database and pushes a migration', async () => {
    const user = userEvent.setup()
    mockDetectBd.mockResolvedValue(info(consent(true)))
    mockAdopt.mockResolvedValue({ status: 'ok', data: null })
    mockMigrate.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'disk full' },
    })
    render(<SchemaGateDialog cwd="/repo" />)
    await user.click(await screen.findByTestId('schema-gate-adopt'))
    expect(mockAdopt).toHaveBeenCalledWith('/repo')
    await user.click(screen.getByTestId('schema-gate-confirm'))
    await user.click(screen.getByTestId('schema-gate-migrate'))
    expect(mockMigrate).toHaveBeenCalledWith('/repo', true, true)
    expect(await screen.findByRole('alert')).toHaveTextContent('disk full')
  })

  it('tells an outdated bd to update instead of migrating', async () => {
    mockDetectBd.mockResolvedValue(
      info({ kind: 'ahead', database_version: 75, bd_version: 74 })
    )
    render(<SchemaGateDialog cwd="/repo" />)
    expect(await screen.findByTestId('schema-gate-ahead')).toHaveTextContent(
      /v75/
    )
    expect(screen.queryByTestId('schema-gate-migrate')).toBeNull()
  })
})
