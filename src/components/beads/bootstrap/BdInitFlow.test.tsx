/**
 * Tests for the `BdInitFlow` component.
 *
 * Contract: `<BdInitFlow />` is the bootstrap-gate panel rendered when
 * `commands.detectBd(cwd)` reports `jsonl_path === null` and
 * `backend === "unknown"` (i.e. no `.beads/` directory exists yet).
 * It offers two actions:
 *
 *   - Initialize: invokes `commands.runBdCommand(["init"], repoPath)`,
 *     then refetches `detectBd(repoPath)`. If both succeed and the
 *     second reports a `jsonl_path`, the beads query namespace is
 *     invalidated and `onInitialized()` is called. Any failure (error
 *     return value, missing jsonl, thrown exception) surfaces as a
 *     translated Sonner toast (bd errors via the shared `formatBdError`).
 *   - Cancel:     invokes `onCancel()` and does not touch the Tauri
 *     command layer.
 *
 * Mocks follow the same hoisted `vi.fn()` pattern proven in
 * `SchemaCheck.test.tsx` / `QuitButton.test.tsx` / `BdNotInPath.test.tsx`.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import type { BdError, BdInfo } from '@/lib/bindings'

// React 19 + Vitest: silence "act() not configured" warnings.
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

// Hoisted mocks — must be declared before the SUT is imported so the
// `vi.mock` calls below can capture them.
const { mockRunBdCommand, mockDetectBd, mockToastError, mockLoggerError } =
  vi.hoisted(() => ({
    mockRunBdCommand: vi.fn(),
    mockDetectBd: vi.fn(),
    mockToastError: vi.fn(),
    mockLoggerError: vi.fn(),
  }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    runBdCommand: mockRunBdCommand,
    detectBd: mockDetectBd,
  },
}))

vi.mock('sonner', () => ({
  toast: {
    error: mockToastError,
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: mockLoggerError,
  },
}))

// Lazy import so the mocks above are wired before the SUT is evaluated.
const importSut = () => import('./BdInitFlow')

const REPO_PATH = '/test/repo'

const okBdInfo: BdInfo = {
  version: [1, 0, 0],
  schema_version: 1,
  backend: 'jsonl',
  jsonl_path: '.beads/issues.jsonl',
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('BdInitFlow', () => {
  describe('rendering', () => {
    it('renders the prompt, heading, and both action buttons', async () => {
      const { BdInitFlow } = await importSut()
      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={vi.fn()}
          onCancel={vi.fn()}
        />
      )

      // Heading from i18n key
      expect(
        screen.getByRole('heading', { name: /no beads workspace/i })
      ).toBeInTheDocument()
      // aria-label on the wrapping <section>
      expect(
        screen.getByRole('region', { name: /no beads workspace/i })
      ).toBeInTheDocument()
      // Body text mentions the repo path
      expect(
        screen.getByText(new RegExp(`Initialize Beads at ${REPO_PATH}\\?`))
      ).toBeInTheDocument()
      // Initialize + Cancel buttons
      expect(
        screen.getByRole('button', { name: /initialize beads/i })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: /cancel/i })
      ).toBeInTheDocument()
      // No command calls until the user interacts
      expect(mockRunBdCommand).not.toHaveBeenCalled()
      expect(mockDetectBd).not.toHaveBeenCalled()
    })

    it('Cancel button calls onCancel without invoking any Tauri command', async () => {
      const onCancel = vi.fn()
      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={onCancel}
        />
      )

      await user.click(screen.getByRole('button', { name: /cancel/i }))

      expect(onCancel).toHaveBeenCalledTimes(1)
      expect(onInitialized).not.toHaveBeenCalled()
      expect(mockRunBdCommand).not.toHaveBeenCalled()
      expect(mockDetectBd).not.toHaveBeenCalled()
    })
  })

  describe('Initialize — success path', () => {
    it('runs init, refetches detectBd, invalidates queries, and calls onInitialized', async () => {
      mockRunBdCommand.mockResolvedValue({
        status: 'ok',
        data: { type: 'text', value: 'Initialized empty Beads workspace' },
      })
      mockDetectBd.mockResolvedValue({ status: 'ok', data: okBdInfo })

      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={vi.fn()}
        />
      )

      await user.click(
        screen.getByRole('button', { name: /initialize beads/i })
      )

      await waitFor(() => {
        expect(onInitialized).toHaveBeenCalledTimes(1)
      })

      expect(mockRunBdCommand).toHaveBeenCalledTimes(1)
      expect(mockRunBdCommand).toHaveBeenCalledWith(['init'], REPO_PATH)
      expect(mockDetectBd).toHaveBeenCalledTimes(1)
      expect(mockDetectBd).toHaveBeenCalledWith(REPO_PATH)
      // No error toast on the happy path
      expect(mockToastError).not.toHaveBeenCalled()
      expect(mockLoggerError).not.toHaveBeenCalled()
    })
  })

  describe('Initialize — failure toasts', () => {
    // Per-variant wording lives in `formatBdError` (error-format.test.ts);
    // here we only check that both failure paths surface it.

    it('surfaces the translated bd error when runBdCommand fails', async () => {
      const err: BdError = {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: '  cannot init: not a git repo  ',
      }
      mockRunBdCommand.mockResolvedValue({ status: 'error', error: err })
      // detectBd shouldn't even be reached, but stub it defensively
      mockDetectBd.mockResolvedValue({ status: 'ok', data: okBdInfo })

      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={vi.fn()}
        />
      )

      await user.click(
        screen.getByRole('button', { name: /initialize beads/i })
      )

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledTimes(1)
      })
      expect(mockToastError).toHaveBeenCalledWith(
        'bd init failed: bd exited with code 1: cannot init: not a git repo'
      )
      expect(onInitialized).not.toHaveBeenCalled()
      // detectBd must NOT be called when runBdCommand already errored
      expect(mockDetectBd).not.toHaveBeenCalled()
    })

    it('surfaces the message of a thrown Error', async () => {
      // A plain Error has no `type` property, so formatBdError takes
      // the outer `if`-else's else branch: `return String(error)`.
      mockRunBdCommand.mockRejectedValue(new Error('boom'))
      mockDetectBd.mockResolvedValue({ status: 'ok', data: okBdInfo })

      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={vi.fn()}
        />
      )

      await user.click(
        screen.getByRole('button', { name: /initialize beads/i })
      )

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledTimes(1)
      })
      expect(mockToastError).toHaveBeenCalledWith('bd init failed: boom')
      expect(mockLoggerError).toHaveBeenCalledTimes(1)
      expect(mockLoggerError).toHaveBeenCalledWith('bd init crashed', {
        err: expect.any(Error),
      })
      expect(onInitialized).not.toHaveBeenCalled()
    })
  })

  describe('Initialize — post-init detectBd result', () => {
    // `jsonl_path` is `field?: string | null`: absent and `null` both
    // mean "no JSONL file".
    it.each([
      ['null', { jsonl_path: null }],
      ['omitted', {}],
    ])(
      'toasts and bails when detectBd reports no JSONL (jsonl_path %s)',
      async (_label, jsonl) => {
        mockRunBdCommand.mockResolvedValue({
          status: 'ok',
          data: { type: 'text', value: 'Initialized empty Beads workspace' },
        })
        const { jsonl_path: _omit, ...withoutJsonl } = okBdInfo
        mockDetectBd.mockResolvedValue({
          status: 'ok',
          data: { ...withoutJsonl, ...jsonl, backend: 'unknown' },
        })

        const onInitialized = vi.fn()
        const { BdInitFlow } = await importSut()
        const user = userEvent.setup()

        render(
          <BdInitFlow
            repoPath={REPO_PATH}
            onInitialized={onInitialized}
            onCancel={vi.fn()}
          />
        )

        await user.click(
          screen.getByRole('button', { name: /initialize beads/i })
        )

        await waitFor(() => {
          expect(mockToastError).toHaveBeenCalledWith(
            'bd init succeeded but the workspace is still empty'
          )
        })
        expect(onInitialized).not.toHaveBeenCalled()
      }
    )

    it('proceeds for a Dolt workspace without a JSONL export (bd >= 1.3)', async () => {
      mockRunBdCommand.mockResolvedValue({
        status: 'ok',
        data: { type: 'text', value: 'Initialized empty Beads workspace' },
      })
      mockDetectBd.mockResolvedValue({
        status: 'ok',
        data: { ...okBdInfo, jsonl_path: null, backend: 'dolt' },
      })

      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={vi.fn()}
        />
      )

      await user.click(
        screen.getByRole('button', { name: /initialize beads/i })
      )

      await waitFor(() => {
        expect(onInitialized).toHaveBeenCalledTimes(1)
      })
      expect(mockToastError).not.toHaveBeenCalled()
    })

    it('toasts and bails when detectBd returns an error', async () => {
      mockRunBdCommand.mockResolvedValue({
        status: 'ok',
        data: { type: 'text', value: 'Initialized empty Beads workspace' },
      })
      mockDetectBd.mockResolvedValue({
        status: 'error',
        error: { type: 'NotFound', id: 'beads' },
      })

      const onInitialized = vi.fn()
      const { BdInitFlow } = await importSut()
      const user = userEvent.setup()

      render(
        <BdInitFlow
          repoPath={REPO_PATH}
          onInitialized={onInitialized}
          onCancel={vi.fn()}
        />
      )

      await user.click(
        screen.getByRole('button', { name: /initialize beads/i })
      )

      await waitFor(() => {
        expect(mockToastError).toHaveBeenCalledWith(
          'bd init succeeded but the workspace is still empty'
        )
      })
      expect(onInitialized).not.toHaveBeenCalled()
    })
  })
})
