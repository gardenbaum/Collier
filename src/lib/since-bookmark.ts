/**
 * The «since last visit» bookmark of the Activity view (wave «Collier
 * verbindet», package 3): the Dolt commit that was newest when the
 * reader last marked the workspace as seen. Kept per workspace in
 * localStorage, because it belongs to this reader on this computer,
 * not to the shared beads data.
 */
export interface SinceBookmark {
  /** Dolt commit hash. */
  hash: string
  /** RFC 3339 time of that commit, for «since …». */
  at: string | null
}

const PREFIX = 'collier.since:'

export function readSinceBookmark(cwd: string): SinceBookmark | null {
  try {
    const raw = localStorage.getItem(PREFIX + cwd)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<SinceBookmark>
    if (typeof value.hash !== 'string' || value.hash === '') return null
    return {
      hash: value.hash,
      at: typeof value.at === 'string' ? value.at : null,
    }
  } catch {
    return null
  }
}

export function writeSinceBookmark(cwd: string, bookmark: SinceBookmark) {
  try {
    localStorage.setItem(PREFIX + cwd, JSON.stringify(bookmark))
  } catch {
    // Storage full or blocked: the bookmark lasts this session only.
  }
}
