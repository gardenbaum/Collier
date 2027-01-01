import { describe, it, expect, vi } from 'vitest'
import { installGlobalErrorLogging } from './global-errors'
import { logger } from './logger'
import { clearRecentErrors, recentErrors, recordError } from './recent-errors'

describe('global error logging', () => {
  it('logs uncaught errors and rejections', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const target = new EventTarget() as unknown as Window
    installGlobalErrorLogging(target)
    const error = new ErrorEvent('error', { error: new Error('boom') })
    target.dispatchEvent(error)
    const rejection = new Event('unhandledrejection') as Event & {
      reason: unknown
    }
    rejection.reason = 'nope'
    target.dispatchEvent(rejection)
    target.dispatchEvent(new ErrorEvent('error', { message: 'script error' }))
    expect(spy).toHaveBeenCalledWith('Unhandled error', {
      reason: 'script error',
    })
    expect(spy).toHaveBeenCalledWith(
      'Unhandled error',
      expect.objectContaining({ message: 'boom' })
    )
    expect(spy).toHaveBeenCalledWith('Unhandled promise rejection', {
      reason: 'nope',
    })
    spy.mockRestore()
  })
})

describe('recent errors', () => {
  it('keeps the last 50, trims long lines and survives odd context', () => {
    clearRecentErrors()
    for (let i = 0; i < 60; i++) recordError(`e${i}`)
    expect(recentErrors()).toHaveLength(50)
    expect(recentErrors()[0]).toContain('e10')
    clearRecentErrors()
    recordError('long', { text: 'y'.repeat(1000) })
    expect(recentErrors()[0]?.endsWith('…')).toBe(true)
    const loop: Record<string, unknown> = {}
    loop.self = loop
    recordError('loop', loop)
    expect(recentErrors()[1]).toContain('[context not serialisable]')
    recordError('err', { error: new Error('inner') })
    expect(recentErrors()[2]).toContain('"message":"inner"')
  })
})
