/**
 * McpServerSettings — turns Collier's read-only MCP server on or off
 * and shows what an agent needs to connect: the address, the token
 * and a ready `claude mcp add` line (wave 2027 C7).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { formatError } from '@/lib/error-format'
import { usePreferences } from '@/services/preferences'
import {
  DEFAULT_MCP_PORT,
  useApplyMcpServer,
  useMcpStatus,
} from '@/hooks/useMcpServer'
import { SettingsField } from '../shared/SettingsComponents'

function validPort(text: string): number | null {
  const port = Number(text)
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null
}

async function copy(text: string, done: string) {
  await navigator.clipboard.writeText(text)
  toast.success(done)
}

export function McpServerSettings() {
  const { t } = useTranslation()
  const preferences = usePreferences().data
  const status = useMcpStatus().data
  const apply = useApplyMcpServer()
  const saved = preferences?.mcp_server
  const [portText, setPortText] = useState(
    String(saved?.port ?? DEFAULT_MCP_PORT)
  )
  const port = validPort(portText)
  const running = status?.running ?? false

  const setEnabled = (enabled: boolean) => {
    if (port === null) return
    apply.mutate(
      { enabled, port, token: saved?.token ?? null },
      {
        onError: error =>
          toast.error(t('preferences.advanced.mcp.failed'), {
            description: formatError(error),
          }),
      }
    )
  }

  const command =
    status?.url && status.token
      ? `claude mcp add --transport http collier ${status.url} --header "Authorization: Bearer ${status.token}"`
      : null

  return (
    <>
      <SettingsField
        label={t('preferences.advanced.mcp.title')}
        description={t('preferences.advanced.mcp.description')}
      >
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center space-x-2">
            <Switch
              id="mcp-server"
              checked={running}
              disabled={!preferences || apply.isPending || port === null}
              onCheckedChange={setEnabled}
              data-testid="mcp-server-toggle"
            />
            <Label htmlFor="mcp-server" className="text-sm">
              {running ? t('common.enabled') : t('common.disabled')}
            </Label>
          </div>
          <Label htmlFor="mcp-port" className="text-sm">
            {t('preferences.advanced.mcp.port')}
          </Label>
          <Input
            id="mcp-port"
            data-testid="mcp-server-port"
            inputMode="numeric"
            className="w-24"
            value={portText}
            disabled={running}
            aria-invalid={port === null}
            onChange={e => setPortText(e.target.value)}
          />
        </div>
        {port === null ? (
          <p role="alert" className="text-[12px] text-[color:var(--danger)]">
            {t('preferences.advanced.mcp.badPort')}
          </p>
        ) : null}
      </SettingsField>
      {running && status?.url && status.token && command ? (
        <SettingsField
          label={t('preferences.advanced.mcp.connect')}
          description={t('preferences.advanced.mcp.connectDescription')}
        >
          <div data-testid="mcp-server-info" className="flex flex-col gap-2">
            <code className="break-all rounded-[var(--radius)] bg-[color:var(--surface-high)] p-2 text-[11px]">
              {command}
            </code>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                data-testid="mcp-copy-command"
                onClick={() =>
                  void copy(command, t('preferences.advanced.mcp.copied'))
                }
              >
                <Copy className="size-3.5" aria-hidden />
                {t('preferences.advanced.mcp.copyCommand')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="mcp-copy-token"
                onClick={() =>
                  void copy(
                    status.token ?? '',
                    t('preferences.advanced.mcp.copied')
                  )
                }
              >
                <Copy className="size-3.5" aria-hidden />
                {t('preferences.advanced.mcp.copyToken')}
              </Button>
            </div>
          </div>
        </SettingsField>
      ) : null}
    </>
  )
}
