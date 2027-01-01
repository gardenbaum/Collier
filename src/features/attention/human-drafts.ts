export type HumanMode = 'idle' | 'respond' | 'dismiss'

/**
 * Unsent answers to `bd human` questions by workspace and issue. The
 * attention list is virtualised and unmounts rows scrolled out of
 * view, so a draft kept only in the row's state would be lost on
 * scrolling.
 */
export const humanDrafts = new Map<string, { mode: HumanMode; text: string }>()

/** @internal Test helper: forget every draft. */
export function clearHumanDrafts(): void {
  humanDrafts.clear()
}
