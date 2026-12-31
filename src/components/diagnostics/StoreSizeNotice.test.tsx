import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { StoreSizeNotice } from './StoreSizeNotice'
import { useStoreHintStore } from '@/store/store-hint-store'
import { useUIStore } from '@/store/ui-store'

const { mockSize } = vi.hoisted(() => ({ mockSize: vi.fn() }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdStoreSize: mockSize },
}))

const sizeIs = (sizeMb: number | null) =>
  mockSize.mockResolvedValue({ status: 'ok', data: { sizeMb } })

beforeEach(() => {
  vi.clearAllMocks()
  useStoreHintStore.setState({ dismissedAtMb: {} })
  useUIStore.getState().setDiagnosticsOpen(false)
})

describe('StoreSizeNotice', () => {
  it.each([null, 299.9])('stays quiet at %s MB', async size => {
    sizeIs(size)
    render(<StoreSizeNotice cwd="/r" />)
    await waitFor(() => expect(mockSize).toHaveBeenCalledWith('/r'))
    expect(screen.queryByTestId('store-size-notice')).toBeNull()
  })

  it('leads a large store to the diagnostics', async () => {
    sizeIs(492.1)
    render(<StoreSizeNotice cwd="/r" />)
    expect(await screen.findByTestId('store-size-notice')).toHaveTextContent(
      '492 MB'
    )
    fireEvent.click(screen.getByTestId('store-size-notice-open'))
    expect(useUIStore.getState().diagnosticsOpen).toBe(true)
  })

  it('returns after a dismissal only when the store grew again', async () => {
    sizeIs(492)
    const first = render(<StoreSizeNotice cwd="/r" />)
    fireEvent.click(await screen.findByTestId('store-size-notice-dismiss'))
    expect(screen.queryByTestId('store-size-notice')).toBeNull()
    first.unmount()

    sizeIs(792)
    render(<StoreSizeNotice cwd="/r" />)
    expect(await screen.findByTestId('store-size-notice')).toHaveTextContent(
      '792 MB'
    )
  })

  it('forgets the dismissal of one workspace only', () => {
    const { dismiss, forget } = useStoreHintStore.getState()
    dismiss('/a', 400)
    dismiss('/b', 500)
    forget('/a')
    expect(useStoreHintStore.getState().dismissedAtMb).toEqual({ '/b': 500 })
  })
})
