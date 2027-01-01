/**
 * Log errors that no code caught (wave 2027 B8), so an error report
 * has them. The logger keeps error lines in memory.
 */
import { logger } from './logger'

function describe(reason: unknown): Record<string, unknown> {
  return reason instanceof Error
    ? { message: reason.message, stack: reason.stack }
    : { reason: String(reason) }
}

export function installGlobalErrorLogging(target: Window = window): void {
  target.addEventListener('error', event => {
    logger.error('Unhandled error', describe(event.error ?? event.message))
  })
  target.addEventListener('unhandledrejection', event => {
    logger.error('Unhandled promise rejection', describe(event.reason))
  })
}
