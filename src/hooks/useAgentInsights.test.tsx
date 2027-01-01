import { describe, it, expect, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { IssueRow } from '@/lib/tauri-bindings'
import { useAgentInsights } from './useAgentInsights'

const { mockInsights } = vi.hoisted(() => ({ mockInsights: vi.fn() }))
vi.mock('@/services/preferences', () => ({
  useRules: () => ({ orphan_hours: 24 }),
}))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdAgentInsights: mockInsights },
}))

const answer = (id: string) => ({
  status: 'ok',
  data: { revision: 1, attention: [{ id }], agents: [], parallel: [] },
})

describe('useAgentInsights', () => {
  it('keeps the last answer within a workspace but not across workspaces', async () => {
    const client = new QueryClient()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    let release!: () => void
    mockInsights
      .mockResolvedValueOnce(answer('a'))
      .mockResolvedValueOnce(answer('a2'))
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            release = () => resolve(answer('b'))
          })
      )
    const first: IssueRow[] = []
    const { result, rerender } = renderHook(
      ({ cwd, issues }: { cwd: string; issues: IssueRow[] }) =>
        useAgentInsights(cwd, issues, null),
      { wrapper, initialProps: { cwd: '/a', issues: first } }
    )
    await waitFor(() => expect(result.current.data?.attention).toHaveLength(1))
    // Same workspace, new dataset: the old answer stays meanwhile.
    rerender({ cwd: '/a', issues: [] })
    expect(result.current.data).toBeDefined()
    await waitFor(() =>
      expect(result.current.data?.attention[0]).toEqual({ id: 'a2' })
    )
    // Another workspace: nothing until its own answer arrives.
    rerender({ cwd: '/b', issues: [] })
    expect(result.current.data).toBeUndefined()
    release()
    await waitFor(() =>
      expect(result.current.data?.attention[0]).toEqual({ id: 'b' })
    )
  })
})
