import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { commands } from '@/lib/tauri-bindings'

vi.mock('@/lib/tauri-bindings', () => ({ commands: { bdShow: vi.fn() } }))
import {
  issueShowKey,
  issueShowQuery,
  neighbourIds,
  prefetchRowUnderPointer,
} from './issue-show-query'

describe('neighbourIds', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']

  it('lists the rows around the id, nearest first', () => {
    expect(neighbourIds(ids, 'c', 2)).toEqual(['d', 'b', 'e', 'a'])
  })

  it('clips at the ends and ignores unknown ids', () => {
    expect(neighbourIds(ids, 'a', 1)).toEqual(['b'])
    expect(neighbourIds(ids, 'e', 1)).toEqual(['d'])
    expect(neighbourIds(ids, 'x', 2)).toEqual([])
  })
})

describe('issueShowQuery', () => {
  let client: QueryClient
  beforeEach(() => {
    client = new QueryClient()
    vi.mocked(commands.bdShow).mockReset()
  })

  it('returns the issue and seeds the deps tab', async () => {
    const issue = { id: 'x-1', dependencies: [{ id: 'x-2' }] }
    vi.mocked(commands.bdShow).mockResolvedValue({
      status: 'ok',
      data: issue,
    } as never)

    const data = await client.fetchQuery(issueShowQuery(client, '/r', 'x-1'))

    expect(data).toBe(issue)
    expect(client.getQueryData(['beads', 'depList', '/r', 'x-1'])).toEqual([
      { id: 'x-2' },
    ])
  })

  it('seeds an empty deps list when bd returns no issue', async () => {
    vi.mocked(commands.bdShow).mockResolvedValue({
      status: 'ok',
      data: null,
    } as never)

    await client.fetchQuery(issueShowQuery(client, '/r', 'x-1'))

    expect(client.getQueryData(['beads', 'depList', '/r', 'x-1'])).toEqual([])
  })

  it('throws the bd error', async () => {
    const error = { type: 'NotFound', id: 'x-1' }
    vi.mocked(commands.bdShow).mockResolvedValue({
      status: 'error',
      error,
    } as never)

    await expect(
      client.fetchQuery(issueShowQuery(client, '/r', 'x-1'))
    ).rejects.toBe(error)
  })
})

describe('prefetchRowUnderPointer', () => {
  it('prefetches the hovered row only while the detail is open', () => {
    const client = new QueryClient()
    const prefetch = vi.spyOn(client, 'prefetchQuery').mockResolvedValue()
    const row = document.createElement('div')
    row.setAttribute('data-row-id', 'x-3')
    const cell = document.createElement('span')
    row.appendChild(cell)

    prefetchRowUnderPointer(client, '/r', false, cell)
    expect(prefetch).not.toHaveBeenCalled()

    prefetchRowUnderPointer(client, '/r', true, document.createElement('p'))
    prefetchRowUnderPointer(client, '/r', true, window)
    expect(prefetch).not.toHaveBeenCalled()

    prefetchRowUnderPointer(client, '/r', true, cell)
    expect(prefetch).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: issueShowKey('/r', 'x-3') })
    )
  })
})
