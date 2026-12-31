import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { DepGraphView } from './DepGraphView'
import { useGraphPrefsStore } from '@/store/graph-prefs-store'
import type { GraphEdge, GraphNode } from '@/lib/bindings'

const { mockBdGraph } = vi.hoisted(() => ({ mockBdGraph: vi.fn() }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdGraph: mockBdGraph },
}))

const observed: Element[] = []

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = vi.fn((el: Element) => observed.push(el))
    unobserve = vi.fn()
    disconnect = vi.fn()
  } as unknown as typeof ResizeObserver
})

const node = (id: string, status = 'open'): GraphNode => ({
  id,
  title: `Issue ${id}`,
  status,
  priority: 2,
  issueType: 'task',
})
const dep = (source: string, target: string): GraphEdge => ({
  source,
  target,
  depType: 'blocks',
})

beforeEach(() => {
  useGraphPrefsStore.setState({
    hideClosed: false,
    showCritical: true,
    focusDepth: 1,
    hideParentLinks: false,
    onlyConnected: false,
  })
  mockBdGraph.mockResolvedValue({
    status: 'ok',
    data: {
      nodes: [node('a'), node('b'), node('c'), node('z', 'closed')],
      edges: [dep('b', 'a'), dep('c', 'b'), dep('z', 'c')],
      // Rust computes the path (graph::critical_path).
      criticalPath: ['a', 'b', 'c'],
    },
  })
})

const nodeIds = () =>
  screen.getAllByTestId('graph-node').map(n => n.getAttribute('data-node-id'))
const nodeEl = (id: string) =>
  screen
    .getAllByTestId('graph-node')
    .find(n => n.getAttribute('data-node-id') === id) as Element

describe('DepGraphView options', () => {
  it('highlights the critical path of open blockers', async () => {
    render(<DepGraphView cwd="/r" onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('graph-node')
    expect(screen.getByTestId('graph-critical-length')).toHaveTextContent(
      'critical path: 3 issues'
    )
    expect(nodeEl('a')).toHaveAttribute('data-critical', 'true')
    expect(nodeEl('z')).toHaveAttribute('data-critical', 'false')
    const critical = screen
      .getAllByTestId('graph-edge')
      .filter(e => e.getAttribute('data-critical') === 'true')
    expect(critical).toHaveLength(2)

    fireEvent.click(screen.getByTestId('graph-show-critical'))
    expect(screen.queryByTestId('graph-critical-length')).toBeNull()
    expect(nodeEl('a')).toHaveAttribute('data-critical', 'false')
  })

  it('hides epic links and unlinked issues on request', async () => {
    mockBdGraph.mockResolvedValue({
      status: 'ok',
      data: {
        nodes: [node('e'), node('a'), node('b'), node('lone')],
        edges: [
          { source: 'e', target: 'a', depType: 'parent_child' },
          dep('a', 'b'),
        ],
        criticalPath: [],
      },
    })
    render(<DepGraphView cwd="/r" onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('graph-node')
    expect(screen.getByTestId('graph-header')).toHaveTextContent(
      '4 issues·2 links'
    )
    fireEvent.click(screen.getByTestId('graph-hide-parent-links'))
    await waitFor(() =>
      expect(screen.getAllByTestId('graph-edge')).toHaveLength(1)
    )
    fireEvent.click(screen.getByTestId('graph-only-connected'))
    await waitFor(() => expect(nodeIds()).toEqual(['a', 'b']))
    expect(useGraphPrefsStore.getState()).toMatchObject({
      hideParentLinks: true,
      onlyConnected: true,
    })
  })

  it('hides closed issues', async () => {
    render(<DepGraphView cwd="/r" onOpenIssue={vi.fn()} />)
    await screen.findAllByTestId('graph-node')
    fireEvent.click(screen.getByTestId('graph-hide-closed'))
    await waitFor(() => expect(nodeIds()).toEqual(['a', 'b', 'c']))
  })

  it('focuses on an issue by Alt+click or F and shows all again', async () => {
    const onOpenIssue = vi.fn()
    render(<DepGraphView cwd="/r" onOpenIssue={onOpenIssue} />)
    await screen.findAllByTestId('graph-node')

    fireEvent.click(nodeEl('a'), { altKey: true })
    expect(onOpenIssue).not.toHaveBeenCalled()
    await waitFor(() => expect(nodeIds()).toEqual(['a', 'b']))
    expect(screen.getByTestId('graph-focus')).toHaveTextContent('Focus: a')
    expect(nodeEl('a')).toHaveAttribute('data-focus', 'true')

    fireEvent.change(screen.getByTestId('graph-focus-depth'), {
      target: { value: '2' },
    })
    await waitFor(() => expect(nodeIds()).toEqual(['a', 'b', 'c']))

    fireEvent.click(screen.getByTestId('graph-focus-clear'))
    await waitFor(() => expect(nodeIds()).toHaveLength(4))

    fireEvent.keyDown(nodeEl('z'), { key: 'f' })
    await waitFor(() => expect(nodeIds()).toEqual(['b', 'c', 'z']))
    fireEvent.keyDown(nodeEl('z'), { key: 'Enter' })
    expect(onOpenIssue).toHaveBeenCalledWith('z')
    fireEvent.keyDown(nodeEl('z'), { key: 'x' })
  })

  it('says so when the options leave nothing to show', async () => {
    mockBdGraph.mockResolvedValue({
      status: 'ok',
      data: { nodes: [node('z', 'closed')], edges: [] },
    })
    useGraphPrefsStore.setState({ hideClosed: true })
    render(<DepGraphView cwd="/r" onOpenIssue={vi.fn()} />)
    expect(
      await screen.findByTestId('graph-filtered-empty')
    ).toBeInTheDocument()
  })

  it('keeps the old layout on screen while the worker lays out', async () => {
    const workers: {
      onmessage: ((e: MessageEvent) => void) | null
      posted: { id: number; graph: unknown }[]
    }[] = []
    vi.stubGlobal(
      'Worker',
      class {
        onmessage: ((e: MessageEvent) => void) | null = null
        onerror = null
        posted: { id: number; graph: unknown }[] = []
        constructor() {
          workers.push(this)
        }
        postMessage(m: { id: number; graph: unknown }) {
          this.posted.push(m)
        }
        terminate = vi.fn()
      }
    )
    const { computeLayout } = await import('./depGraphElkLayout')
    const answer = async (index: number) => {
      const worker = workers[0]
      const request = worker?.posted[index]
      if (!worker || !request) throw new Error('no request')
      const layout = await computeLayout(request.graph as never)
      act(() =>
        worker.onmessage?.({
          data: { id: request.id, layout },
        } as MessageEvent)
      )
    }
    try {
      render(<DepGraphView cwd="/r" onOpenIssue={vi.fn()} />)
      expect(await screen.findByTestId('graph-loading')).toBeInTheDocument()
      await waitFor(() => expect(workers[0]?.posted).toHaveLength(1))
      expect(screen.getByTestId('graph-loading')).toBeInTheDocument()
      observed.length = 0
      await answer(0)
      expect(screen.getAllByTestId('graph-node')).toHaveLength(4)
      // The canvas container mounts only now; its size must be observed.
      expect(observed).toHaveLength(1)
      fireEvent.click(screen.getByTestId('graph-hide-closed'))
      expect(screen.getByTestId('graph-layout-pending')).toBeInTheDocument()
      expect(screen.getAllByTestId('graph-node')).toHaveLength(4)
      await answer(1)
      expect(screen.queryByTestId('graph-layout-pending')).toBeNull()
      expect(screen.getAllByTestId('graph-node')).toHaveLength(3)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
