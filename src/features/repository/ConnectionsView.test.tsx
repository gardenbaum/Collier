import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { ConnectionsView } from './ConnectionsView'
import { githubIssueLabel, parseIssueIds } from '@/hooks/useGithub'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: {
    bdGithubStatus: vi.fn(),
    bdGithubSetRepository: vi.fn(),
    bdGithubSync: vi.fn(),
    bdProvenanceByRef: vi.fn(),
    bdServices: vi.fn(async () => ({ status: 'ok', data: [] })),
    bdRepos: vi.fn(async () => ({
      status: 'ok',
      data: { primary: '.', additional: [] },
    })),
  },
  mockToast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const openIssue = vi.fn()

const ready = {
  repository: 'gardenbaum/collier-sync-test',
  tokenSource: 'github_cli',
  ready: true,
}

const preview = {
  dryRun: true,
  planned: [
    { action: 'create_on_github', title: 'Neu' },
    { action: 'update_local', title: 'Alt' },
  ],
  pulled: null,
  pushed: null,
  warnings: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdGithubStatus.mockResolvedValue({ status: 'ok', data: ready })
})

describe('ConnectionsView — status', () => {
  it('asks for a repository and a token when nothing is set up', async () => {
    cmd.bdGithubStatus.mockResolvedValue({
      status: 'ok',
      data: { repository: null, tokenSource: 'missing', ready: false },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    expect(await screen.findByTestId('connections-token')).toHaveTextContent(
      'gh auth login'
    )
    expect(screen.queryByTestId('connections-sync')).toBeNull()
  })

  it('links a repository', async () => {
    cmd.bdGithubStatus.mockResolvedValue({
      status: 'ok',
      data: { repository: null, tokenSource: 'environment', ready: false },
    })
    cmd.bdGithubSetRepository.mockResolvedValue({ status: 'ok', data: ready })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    const input = await screen.findByTestId('connections-repository')
    fireEvent.change(input, {
      target: { value: ' gardenbaum/collier-sync-test ' },
    })
    fireEvent.click(screen.getByTestId('connections-repository-save'))
    await waitFor(() =>
      expect(cmd.bdGithubSetRepository).toHaveBeenCalledWith(
        '/r',
        'gardenbaum/collier-sync-test'
      )
    )
    expect(await screen.findByTestId('connections-sync')).toBeInTheDocument()
    expect(mockToast.success).toHaveBeenCalledWith('Repository linked')
  })

  it('shows a refused repository', async () => {
    cmd.bdGithubStatus.mockResolvedValue({
      status: 'ok',
      data: { repository: null, tokenSource: 'environment', ready: false },
    })
    cmd.bdGithubSetRepository.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'not an owner/repo name' },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.change(await screen.findByTestId('connections-repository'), {
      target: { value: 'nope' },
    })
    fireEvent.click(screen.getByTestId('connections-repository-save'))
    expect(
      await screen.findByTestId('connections-repository-error')
    ).toBeInTheDocument()
  })
})

describe('ConnectionsView — status errors', () => {
  it('shows a failed status read', async () => {
    cmd.bdGithubStatus.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stdout: '', stderr: 'boom' },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    expect(
      await screen.findByTestId(
        'connections-status-error',
        {},
        { timeout: 5000 }
      )
    ).toBeInTheDocument()
  })

  it('names bd config and environment tokens', async () => {
    cmd.bdGithubStatus.mockResolvedValue({
      status: 'ok',
      data: { ...ready, tokenSource: 'bd_config' },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    expect(await screen.findByTestId('connections-token')).toHaveTextContent(
      "bd's user config"
    )
  })
})

describe('ConnectionsView — sync', () => {
  it('syncs only after a preview with the same settings', async () => {
    cmd.bdGithubSync.mockResolvedValueOnce({ status: 'ok', data: preview })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    const run = await screen.findByTestId('connections-run')
    expect(run).toBeDisabled()
    fireEvent.click(screen.getByTestId('connections-preview'))
    await waitFor(() =>
      expect(cmd.bdGithubSync).toHaveBeenCalledWith(
        '/r',
        'both',
        'newer',
        true,
        []
      )
    )
    const plan = await screen.findByTestId('connections-plan')
    expect(plan).toHaveTextContent('Create on GitHub: Neu')
    expect(plan).toHaveTextContent('Update locally: Alt')
    expect(run).toBeEnabled()

    fireEvent.change(screen.getByTestId('connections-conflict'), {
      target: { value: 'local' },
    })
    expect(run).toBeDisabled()
    fireEvent.change(screen.getByTestId('connections-conflict'), {
      target: { value: 'newer' },
    })
    expect(run).toBeEnabled()

    cmd.bdGithubSync.mockResolvedValueOnce({
      status: 'ok',
      data: {
        dryRun: false,
        planned: [],
        pulled: { total: 1, created: 0, updated: 1 },
        pushed: { total: 1, created: null, updated: null },
        warnings: ['Failed to fetch 7'],
      },
    })
    fireEvent.click(run)
    const result = await screen.findByTestId('connections-result')
    expect(cmd.bdGithubSync).toHaveBeenLastCalledWith(
      '/r',
      'both',
      'newer',
      false,
      []
    )
    expect(result).toHaveTextContent(
      'Pulled 1 issue from GitHub. (0 new, 1 updated)'
    )
    expect(result).toHaveTextContent('Pushed 1 issue to GitHub.')
    expect(mockToast.warning).toHaveBeenCalledWith('Failed to fetch 7')
    expect(screen.getByTestId('connections-run')).toBeDisabled()
  })

  it('drops the preview when another repository is linked', async () => {
    cmd.bdGithubSync.mockResolvedValue({ status: 'ok', data: preview })
    cmd.bdGithubSetRepository.mockResolvedValue({
      status: 'ok',
      data: { ...ready, repository: 'gardenbaum/other' },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.click(await screen.findByTestId('connections-preview'))
    await screen.findByTestId('connections-plan')
    expect(screen.getByTestId('connections-run')).toBeEnabled()
    fireEvent.change(screen.getByTestId('connections-repository'), {
      target: { value: 'gardenbaum/other' },
    })
    fireEvent.click(screen.getByTestId('connections-repository-save'))
    await waitFor(() =>
      expect(screen.queryByTestId('connections-plan')).toBeNull()
    )
    expect(screen.getByTestId('connections-run')).toBeDisabled()
  })

  it('passes direction and issue ids', async () => {
    cmd.bdGithubSync.mockResolvedValue({
      status: 'ok',
      data: { ...preview, planned: [] },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.change(await screen.findByTestId('connections-direction'), {
      target: { value: 'push_only' },
    })
    fireEvent.change(screen.getByTestId('connections-issues'), {
      target: { value: 'c-1, c-2 c-1' },
    })
    fireEvent.click(screen.getByTestId('connections-preview'))
    await waitFor(() =>
      expect(cmd.bdGithubSync).toHaveBeenCalledWith(
        '/r',
        'push_only',
        'newer',
        true,
        ['c-1', 'c-2']
      )
    )
    expect(
      await screen.findByTestId('connections-plan-empty')
    ).toBeInTheDocument()
  })

  it('says when a sync changed nothing', async () => {
    cmd.bdGithubSync
      .mockResolvedValueOnce({ status: 'ok', data: preview })
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          dryRun: false,
          planned: [],
          pulled: null,
          pushed: null,
          warnings: [],
        },
      })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.click(await screen.findByTestId('connections-preview'))
    await screen.findByTestId('connections-plan')
    fireEvent.click(screen.getByTestId('connections-run'))
    expect(await screen.findByTestId('connections-result')).toHaveTextContent(
      'Nothing changed.'
    )
    expect(mockToast.warning).not.toHaveBeenCalled()
  })

  it('shows a failed sync', async () => {
    cmd.bdGithubSync.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'Error: boom',
      },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.click(await screen.findByTestId('connections-preview'))
    expect(
      await screen.findByTestId('connections-sync-error')
    ).toBeInTheDocument()
    expect(screen.getByTestId('connections-run')).toBeDisabled()
  })
})

describe('ConnectionsView — find by reference', () => {
  it('lists the linked issues and opens one', async () => {
    cmd.bdProvenanceByRef.mockResolvedValue({
      status: 'ok',
      data: [
        {
          id: 'e1',
          issueId: 'c-1',
          kind: 'commit',
          reference: '70cff0a1e2b3c4d5e6f708192a3b4c5d6e7f8091',
          refKind: 'git-sha',
          source: 'collier',
          actor: null,
          createdAt: null,
        },
        {
          id: 'e2',
          issueId: 'c-2',
          kind: 'cut',
          reference: null,
          refKind: null,
          source: 'orchestrator',
          actor: null,
          createdAt: null,
        },
      ],
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.change(await screen.findByTestId('connections-origin-ref'), {
      target: { value: ' 70cff0a ' },
    })
    fireEvent.click(screen.getByTestId('connections-origin-find'))
    const list = await screen.findByTestId('connections-origin-list')
    expect(cmd.bdProvenanceByRef).toHaveBeenCalledWith('/r', '70cff0a')
    expect(list).toHaveTextContent('c-1Commit70cff0a')
    expect(list).toHaveTextContent('c-2Cut')
    fireEvent.click(screen.getByText('c-1'))
    expect(openIssue).toHaveBeenCalledWith('c-1')
  })

  it('shows a failed lookup', async () => {
    cmd.bdProvenanceByRef.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'invalid reference' },
    })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.change(await screen.findByTestId('connections-origin-ref'), {
      target: { value: 'x' },
    })
    fireEvent.click(screen.getByTestId('connections-origin-find'))
    expect(
      await screen.findByTestId('connections-origin-error')
    ).toBeInTheDocument()
  })

  it('says when nothing is linked', async () => {
    cmd.bdProvenanceByRef.mockResolvedValue({ status: 'ok', data: [] })
    render(<ConnectionsView cwd="/r" onOpenIssue={openIssue} />)
    fireEvent.change(await screen.findByTestId('connections-origin-ref'), {
      target: { value: 'main' },
    })
    fireEvent.click(screen.getByTestId('connections-origin-find'))
    expect(
      await screen.findByTestId('connections-origin-none')
    ).toBeInTheDocument()
  })
})

describe('useGithub helpers', () => {
  it('parses issue ids', () => {
    expect(parseIssueIds(' a-1,a-2\na-1 ')).toEqual(['a-1', 'a-2'])
    expect(parseIssueIds('')).toEqual([])
  })

  it('labels GitHub issue links', () => {
    expect(githubIssueLabel('https://github.com/o/r/issues/12')).toBe('o/r#12')
    expect(githubIssueLabel('https://example.com/x')).toBeNull()
    expect(githubIssueLabel('gh-12')).toBeNull()
  })
})
