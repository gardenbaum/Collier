/**
 * The Lucide icon for a Beads issue type, in one place: the
 * `TypeIcon` badge and the dependency graph's cards draw the same
 * glyph. `SquareCheck` is the current Lucide name for the old
 * `CheckSquare`. Mono only: the brand colour is reserved for
 * destructive actions and P0. Unknown types get a dashed circle.
 */
import {
  Activity,
  Atom,
  BookOpen,
  Bug,
  CircleDashed,
  Flag,
  FlaskConical,
  GitBranch,
  Lock,
  Mail,
  Mountain,
  Sparkles,
  SquareCheck,
  Wrench,
  type LucideProps,
} from 'lucide-react'

export function TypeGlyph({ type, ...props }: { type: string } & LucideProps) {
  switch (type) {
    case 'bug':
      return <Bug {...props} />
    case 'feature':
      return <Sparkles {...props} />
    case 'task':
      return <SquareCheck {...props} />
    case 'epic':
      return <Mountain {...props} />
    case 'chore':
      return <Wrench {...props} />
    case 'decision':
      return <GitBranch {...props} />
    case 'gate':
      return <Lock {...props} />
    case 'spike':
      return <FlaskConical {...props} />
    case 'story':
      return <BookOpen {...props} />
    case 'milestone':
      return <Flag {...props} />
    case 'molecule':
      return <Atom {...props} />
    case 'message':
      return <Mail {...props} />
    case 'event':
      return <Activity {...props} />
    default:
      return <CircleDashed {...props} />
  }
}
