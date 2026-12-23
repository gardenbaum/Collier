import { SectionLabel } from '@/components/atoms'

/** Day header of the Activity lists (session and history). */
export function ActivityDayHeader({
  label,
  count,
}: {
  label: string
  count: number
}) {
  return (
    <div className="pt-2">
      <SectionLabel>
        {label} <span className="font-normal">({count})</span>
      </SectionLabel>
    </div>
  )
}
