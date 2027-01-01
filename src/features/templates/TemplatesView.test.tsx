import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { TemplatesView } from './TemplatesView'
import { isTemplateName } from '@/hooks/useTemplates'

const { cmd, mockToast } = vi.hoisted(() => ({
  cmd: {
    bdFormulas: vi.fn(),
    bdFormula: vi.fn(),
    bdPour: vi.fn(),
    bdDistill: vi.fn(),
  },
  mockToast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))
vi.mock('@/lib/tauri-bindings', () => ({ commands: cmd }))
vi.mock('sonner', () => ({ toast: mockToast }))

const failure = {
  status: 'error',
  error: { type: 'NonZeroExit', code: 1, stderr: 'boom', stdout: '' },
}

const release = {
  name: 'release',
  description: 'Ship a version',
  vars: [
    {
      name: 'version',
      description: 'Version',
      default: null,
      required: true,
      options: [],
    },
    {
      name: 'zone',
      description: '',
      default: null,
      required: false,
      options: ['eu', 'us'],
    },
  ],
  steps: [
    {
      id: 'build',
      title: 'Build {{version}}',
      issueType: 'task',
      priority: 1,
      dependsOn: [],
    },
    {
      id: 'ship',
      title: 'Ship',
      issueType: 'chore',
      priority: null,
      dependsOn: ['build'],
    },
  ],
}

const summary = (name: string, kind = 'workflow') => ({
  name,
  description: name === 'release' ? 'Ship a version' : '',
  kind,
  source: `/r/.beads/formulas/${name}.formula.json`,
  steps: 2,
  vars: 2,
})

beforeEach(() => {
  vi.clearAllMocks()
  cmd.bdFormulas.mockResolvedValue({
    status: 'ok',
    data: [summary('release'), summary('qa-aspect', 'aspect')],
  })
  cmd.bdFormula.mockResolvedValue({ status: 'ok', data: release })
})

describe('TemplatesView', () => {
  it('pours a template with its variables and opens the epic', async () => {
    cmd.bdPour.mockResolvedValue({
      status: 'ok',
      data: { rootId: 'r-mol-1', created: 3, renamed: true },
    })
    const onOpenIssue = vi.fn()
    render(<TemplatesView cwd="/r" onOpenIssue={onOpenIssue} />)
    fireEvent.click(await screen.findByTestId('template-release'))
    expect(await screen.findByTestId('template-step-ship')).toHaveTextContent(
      'after build'
    )
    expect(screen.getByTestId('template-step-build')).toHaveTextContent('P1')
    const submit = screen.getByTestId('template-pour-submit')
    expect(submit).toBeDisabled()
    fireEvent.change(screen.getByTestId('template-var-version'), {
      target: { value: ' 1.2 ' },
    })
    fireEvent.change(screen.getByTestId('template-var-zone'), {
      target: { value: 'us' },
    })
    fireEvent.change(screen.getByTestId('template-title'), {
      target: { value: 'Release 1.2' },
    })
    fireEvent.change(screen.getByTestId('template-assignee'), {
      target: { value: 'ada' },
    })
    fireEvent.click(submit)
    await waitFor(() =>
      expect(cmd.bdPour).toHaveBeenCalledWith(
        '/r',
        'release',
        [
          { name: 'version', value: '1.2' },
          { name: 'zone', value: 'us' },
        ],
        'Release 1.2',
        'ada'
      )
    )
    await waitFor(() => expect(onOpenIssue).toHaveBeenCalledWith('r-mol-1'))
    expect(mockToast.success).toHaveBeenCalledWith(
      '3 issues created, epic r-mol-1'
    )
  })

  it('does not pour aspect formulas and shows pour errors', async () => {
    cmd.bdPour.mockResolvedValue(failure)
    render(<TemplatesView cwd="/r" onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('template-qa-aspect'))
    expect(await screen.findByTestId('template-detail')).toHaveTextContent(
      'aspect'
    )
    expect(screen.queryByTestId('template-pour')).toBeNull()
    fireEvent.click(screen.getByTestId('template-qa-aspect'))
    expect(screen.queryByTestId('template-detail')).toBeNull()

    fireEvent.click(screen.getByTestId('template-release'))
    fireEvent.change(await screen.findByTestId('template-var-version'), {
      target: { value: '2' },
    })
    fireEvent.click(screen.getByTestId('template-pour-submit'))
    expect(await screen.findByTestId('template-pour-error')).toBeInTheDocument()
    expect(cmd.bdPour).toHaveBeenCalledWith(
      '/r',
      'release',
      [
        { name: 'version', value: '2' },
        { name: 'zone', value: 'eu' },
      ],
      null,
      null
    )
  })

  it('shows an empty list, a failed list and a failed detail', async () => {
    cmd.bdFormulas.mockResolvedValueOnce({ status: 'ok', data: [] })
    const first = render(<TemplatesView cwd="/a" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('templates-empty')).toBeInTheDocument()
    first.unmount()

    cmd.bdFormulas.mockResolvedValueOnce(failure)
    const second = render(<TemplatesView cwd="/b" onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('templates-error')).toBeInTheDocument()
    screen.getByTestId('templates-error-retry').click()
    second.unmount()

    cmd.bdFormula.mockResolvedValue(failure)
    render(<TemplatesView cwd="/c" onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('template-release'))
    expect(
      await screen.findByTestId('template-detail-error')
    ).toBeInTheDocument()
  })

  it('saves an epic as a template', async () => {
    cmd.bdDistill
      .mockResolvedValueOnce({
        status: 'ok',
        data: {
          name: 'auth-flow',
          path: '/r/.beads/formulas/auth-flow.formula.json',
          steps: 3,
        },
      })
      .mockResolvedValueOnce(failure)
    render(<TemplatesView cwd="/r" onOpenIssue={vi.fn()} />)
    const submit = screen.getByTestId('template-distill-submit')
    fireEvent.change(screen.getByTestId('template-distill-epic'), {
      target: { value: 'r-3nx' },
    })
    fireEvent.change(screen.getByTestId('template-distill-name'), {
      target: { value: 'bad name' },
    })
    expect(submit).toBeDisabled()
    fireEvent.change(screen.getByTestId('template-distill-name'), {
      target: { value: 'auth-flow' },
    })
    fireEvent.click(submit)
    await waitFor(() =>
      expect(cmd.bdDistill).toHaveBeenCalledWith('/r', 'r-3nx', 'auth-flow')
    )
    await waitFor(() =>
      expect(screen.getByTestId('template-distill-epic')).toHaveValue('')
    )
    expect(mockToast.success).toHaveBeenCalledWith(
      'Template auth-flow saved to /r/.beads/formulas/auth-flow.formula.json'
    )
    await waitFor(() => expect(cmd.bdFormulas).toHaveBeenCalledTimes(2))

    fireEvent.change(screen.getByTestId('template-distill-epic'), {
      target: { value: 'r-3nx' },
    })
    fireEvent.change(screen.getByTestId('template-distill-name'), {
      target: { value: 'again' },
    })
    fireEvent.click(submit)
    expect(
      await screen.findByTestId('template-distill-error')
    ).toBeInTheDocument()
  })
})

describe('TemplatesView — rename after pour', () => {
  it('opens the epic and warns when the rename failed', async () => {
    cmd.bdPour.mockResolvedValue({
      status: 'ok',
      data: { rootId: 'r-mol-2', created: 3, renamed: false },
    })
    const onOpenIssue = vi.fn()
    render(<TemplatesView cwd="/r" onOpenIssue={onOpenIssue} />)
    fireEvent.click(await screen.findByTestId('template-release'))
    fireEvent.change(await screen.findByTestId('template-var-version'), {
      target: { value: '3' },
    })
    fireEvent.change(screen.getByTestId('template-title'), {
      target: { value: 'Release 3' },
    })
    fireEvent.click(screen.getByTestId('template-pour-submit'))
    await waitFor(() => expect(onOpenIssue).toHaveBeenCalledWith('r-mol-2'))
    expect(mockToast.warning).toHaveBeenCalledWith(
      expect.stringContaining('could not be renamed')
    )
  })
})

describe('isTemplateName', () => {
  it('accepts bd-safe names only', () => {
    expect(isTemplateName('mol-release_1.0')).toBe(true)
    expect(isTemplateName('-x')).toBe(false)
    expect(isTemplateName('a b')).toBe(false)
    expect(isTemplateName('')).toBe(false)
  })
})
