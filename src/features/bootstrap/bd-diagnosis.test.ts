import { describe, expect, it } from 'vitest'
import i18n from '@/i18n/config'
import type { BdProblem } from '@/lib/tauri-bindings'
import {
  configDir,
  installOptions,
  problemView,
  quote,
  type Platform,
} from './bd-diagnosis'

describe('configDir', () => {
  it.each([
    ['/code/app/mise.toml', '/code/app'],
    ['/code/app/.config/mise.toml', '/code/app'],
    ['/code/app/.config/mise/config.toml', '/code/app'],
    ['/code/app/.mise/config.toml', '/code/app'],
    // A project that is itself called mise.
    ['/code/mise/mise.toml', '/code/mise'],
    ['C:\\code\\app\\mise.toml', 'C:\\code\\app'],
  ])('%s belongs to %s', (config, dir) => {
    expect(configDir(config)).toBe(dir)
  })
})

describe('quote', () => {
  it('keeps the shell from expanding or running parts of a path', () => {
    expect(quote('/a/$(rm x)', 'linux')).toBe("'/a/$(rm x)'")
    expect(quote("/a/it's", 'macos')).toBe("'/a/it'\\''s'")
    expect(quote("C:\\it's", 'windows')).toBe("'C:\\it''s'")
  })
})

describe('installOptions', () => {
  it('starts with the usual installer of each system', () => {
    expect(installOptions('macos', null)[0]?.command).toBe('brew install beads')
    expect(installOptions('linux', null)[0]?.command).toContain('install.sh')
    expect(installOptions('windows', null)[0]?.command).toContain('install.ps1')
    expect(
      installOptions('windows', null).some(o => o.command.includes('brew'))
    ).toBe(false)
  })

  it('offers the project mise config only with a project open', () => {
    const command = "mise -C '/code/app' use github:gastownhall/beads"
    expect(installOptions('linux', '/code/app').at(-1)?.command).toBe(command)
    expect(
      installOptions('linux', null).some(o => o.command.includes(' -C '))
    ).toBe(false)
  })
})

describe('problemView', () => {
  const problems: BdProblem[] = [
    { kind: 'project_missing', path: '/p' },
    { kind: 'override_missing', path: '/p' },
    { kind: 'preference_missing', path: '/p' },
    { kind: 'mise_missing', config: '/p/mise.toml' },
    { kind: 'mise_not_trusted', config: '/p/mise.toml', detail: 'd' },
    { kind: 'mise_tool_not_installed', config: '/p/mise.toml', tool: 't' },
    { kind: 'mise_no_beads', config: '/p/mise.toml' },
    { kind: 'mise_failed', config: '/p/mise.toml', detail: 'd' },
    { kind: 'not_executable', path: '/p' },
    { kind: 'wrong_architecture', path: '/p' },
    { kind: 'blocked_by_macos', path: '/p' },
    { kind: 'wont_run', path: '/p', detail: 'd' },
    { kind: 'version_unreadable', path: '/p', output: 'o' },
  ]

  it.each(problems)('$kind has a text and a fix', problem => {
    for (const platform of ['macos', 'windows', 'linux'] as Platform[]) {
      const view = problemView(problem, platform)
      expect(i18n.exists(view.textKey)).toBe(true)
      expect(i18n.t(view.textKey, view.params)).not.toContain('{{')
      if (view.fixKey) expect(i18n.exists(view.fixKey)).toBe(true)
      if (problem.kind !== 'project_missing')
        expect(view.fixKey ?? view.command).toBeTruthy()
    }
  })
})
