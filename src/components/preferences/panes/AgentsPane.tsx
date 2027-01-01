/**
 * AgentsPane — what Collier does for agents (wave 2027 B7): desktop
 * notifications for agent events, the thresholds of the issue rules
 * and the read-only MCP server.
 */
import { useTranslation } from 'react-i18next'
import { SettingsField, SettingsSection } from '../shared/SettingsComponents'
import { usePreferences, useSavePreferences } from '@/services/preferences'
import { useSavePatch } from '../shared/use-save-patch'
import {
  normalizeMode,
  type AgentNotificationMode,
} from '@/lib/agent-notifications'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import type { AppPreferences, RuleSettings } from '@/lib/tauri-bindings'
import { McpServerSettings } from './McpServerSettings'

/** The offered choices plus `current` when it is not one of them. */
function withCurrent(choices: readonly number[], current: number): number[] {
  return choices.includes(current)
    ? [...choices]
    : [...choices, current].sort((a, b) => a - b)
}

/** Thresholds offered for the issue rules (`beads/rules.rs`). */
const ORPHAN_HOUR_CHOICES = [4, 8, 12, 24, 48, 72, 168] as const
const STALE_BLOCKED_DAY_CHOICES = [1, 3, 7, 14, 30] as const
const DUE_SOON_HOUR_CHOICES = [12, 24, 48, 72, 168] as const

/** One threshold of the issue rules as a select. */
function RuleSelect({
  rule,
  choices,
  label,
  description,
  choice,
  testId,
  preferences,
  onSave,
}: {
  rule: keyof RuleSettings
  choices: readonly number[]
  label: string
  description: string
  choice: (count: number) => string
  testId: string
  preferences: AppPreferences | undefined
  onSave: (rules: RuleSettings) => void
}) {
  const value = preferences?.rules?.[rule]
  return (
    <SettingsField label={label} description={description}>
      <NativeSelect
        data-testid={testId}
        aria-label={label}
        value={value === undefined ? '' : String(value)}
        disabled={preferences === undefined}
        onChange={e =>
          onSave({ ...preferences?.rules, [rule]: Number(e.target.value) })
        }
      >
        {(value === undefined ? choices : withCurrent(choices, value)).map(
          count => (
            <NativeSelectOption key={count} value={String(count)}>
              {choice(count)}
            </NativeSelectOption>
          )
        )}
      </NativeSelect>
    </SettingsField>
  )
}

const AGENT_NOTIFICATION_MODES: readonly AgentNotificationMode[] = [
  'off',
  'background',
  'always',
]

export function AgentsPane() {
  const { t } = useTranslation()
  const { data: preferences } = usePreferences()
  const savePreferences = useSavePreferences()

  const save = useSavePatch()
  const handleRulesSave = (rules: RuleSettings) =>
    void save({ rules }, 'the rule thresholds')
  const handleAgentNotificationsChange = (value: string) =>
    save(
      { agent_notifications: value === 'background' ? null : value },
      'agent notifications'
    )

  return (
    <div className="space-y-6">
      <SettingsSection title={t('preferences.general.agentNotifications')}>
        <SettingsField
          label={t('preferences.general.agentNotifications')}
          description={t('preferences.general.agentNotificationsDescription')}
        >
          <NativeSelect
            data-testid="agent-notifications"
            aria-label={t('preferences.general.agentNotifications')}
            value={normalizeMode(preferences?.agent_notifications)}
            disabled={!preferences || savePreferences.isPending}
            onChange={e => void handleAgentNotificationsChange(e.target.value)}
          >
            {AGENT_NOTIFICATION_MODES.map(mode => (
              <NativeSelectOption key={mode} value={mode}>
                {t(`preferences.general.agentNotifications.${mode}`)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </SettingsField>
      </SettingsSection>

      <SettingsSection title={t('preferences.general.rules')}>
        <RuleSelect
          rule="orphan_hours"
          choices={ORPHAN_HOUR_CHOICES}
          label={t('preferences.general.orphanHours')}
          description={t('preferences.general.orphanHoursDescription')}
          choice={count =>
            t('preferences.general.orphanHoursChoice', { count })
          }
          testId="orphan-hours"
          preferences={preferences}
          onSave={handleRulesSave}
        />
        <RuleSelect
          rule="stale_blocked_days"
          choices={STALE_BLOCKED_DAY_CHOICES}
          label={t('preferences.general.staleBlockedDays')}
          description={t('preferences.general.staleBlockedDaysDescription')}
          choice={count =>
            t('preferences.general.staleBlockedDaysChoice', { count })
          }
          testId="stale-blocked-days"
          preferences={preferences}
          onSave={handleRulesSave}
        />
        <RuleSelect
          rule="due_soon_hours"
          choices={DUE_SOON_HOUR_CHOICES}
          label={t('preferences.general.dueSoonHours')}
          description={t('preferences.general.dueSoonHoursDescription')}
          choice={count =>
            t('preferences.general.dueSoonHoursChoice', { count })
          }
          testId="due-soon-hours"
          preferences={preferences}
          onSave={handleRulesSave}
        />
      </SettingsSection>

      <SettingsSection title={t('preferences.advanced.mcp.section')}>
        <McpServerSettings />
      </SettingsSection>
    </div>
  )
}
