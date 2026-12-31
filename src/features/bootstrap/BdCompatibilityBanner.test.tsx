import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { BdCompatibilityBanner } from './BdCompatibilityBanner'
import { compatibilityProblems } from '@/lib/bd-compat'

const { mockDetectBd } = vi.hoisted(() => ({ mockDetectBd: vi.fn() }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { detectBd: mockDetectBd },
}))

describe('compatibilityProblems', () => {
  it('reports nothing for a supported bd and schema', () => {
    expect(
      compatibilityProblems({ version: [1, 4, 5], schema_version: 1 })
    ).toEqual([])
  })

  it('flags an unsupported major version', () => {
    expect(
      compatibilityProblems({ version: [2, 0, 0], schema_version: 1 })
    ).toEqual([
      {
        key: 'beads.compat.version',
        values: { version: '2.0.0', supported: '1.x' },
      },
    ])
  })

  it('flags an unknown schema version', () => {
    expect(
      compatibilityProblems({ version: [1, 4, 0], schema_version: 2 })
    ).toEqual([
      {
        key: 'beads.compat.schema',
        values: { schema: '2', supported: '1' },
      },
    ])
  })

  it('ignores unknown values', () => {
    expect(
      compatibilityProblems({ version: null, schema_version: null })
    ).toEqual([])
  })
})

describe('BdCompatibilityBanner', () => {
  beforeEach(() => {
    mockDetectBd.mockReset()
  })

  it('renders nothing when bd is supported', async () => {
    mockDetectBd.mockResolvedValue({
      status: 'ok',
      data: { version: [1, 4, 0], schema_version: 1 },
    })
    render(<BdCompatibilityBanner cwd="/repo" />)
    await waitFor(() => expect(mockDetectBd).toHaveBeenCalledWith('/repo'))
    expect(screen.queryByTestId('bd-compat-banner')).toBeNull()
  })

  it('renders nothing when detection fails', async () => {
    mockDetectBd.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })
    render(<BdCompatibilityBanner cwd="/repo" />)
    await waitFor(() => expect(mockDetectBd).toHaveBeenCalled())
    expect(screen.queryByTestId('bd-compat-banner')).toBeNull()
  })

  it('warns about an unsupported bd and can be dismissed', async () => {
    mockDetectBd.mockResolvedValue({
      status: 'ok',
      data: { version: [2, 1, 0], schema_version: 3 },
    })
    render(<BdCompatibilityBanner cwd="/repo" />)
    const banner = await screen.findByTestId('bd-compat-banner')
    expect(banner).toHaveAttribute('role', 'alert')
    expect(banner.querySelectorAll('p')).toHaveLength(2)
    await userEvent.click(screen.getByTestId('bd-compat-dismiss'))
    expect(screen.queryByTestId('bd-compat-banner')).toBeNull()
  })
})
