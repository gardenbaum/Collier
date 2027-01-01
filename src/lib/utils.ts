import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * tailwind-merge that knows Collier's type scale (theme-variables.css),
 * so `text-ui` replaces `text-sm` instead of both staying.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: { text: ['3xs', '2xs', 'ui'] },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
