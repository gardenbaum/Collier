/**
 * Turns the backend's `BdDiagnosis` into what the `BdNotInPath` dialog
 * shows: one sentence and (where there is one) a command per problem,
 * and the install commands that fit the user's system.
 *
 * Kept free of React so the wording rules are unit-tested on their own.
 */
import type { BdProblem } from '@/lib/tauri-bindings'

export type Platform = 'macos' | 'windows' | 'linux'

/** A way to install `bd`, with the command to run. */
export interface InstallOption {
  /** i18n key of the label. */
  labelKey: string
  command: string
}

/** A problem as the dialog renders it. */
export interface ProblemView {
  /** i18n key of the sentence; `params` fill it in. */
  textKey: string
  params: Record<string, string>
  /** i18n key of the fix, when it is not only a command. */
  fixKey?: string
  /** A command that fixes it, ready to copy. */
  command?: string
}

const BEADS_MISE_TOOL = 'github:gastownhall/beads'
const INSTALL_SCRIPT =
  'curl -fsSL https://raw.githubusercontent.com/gastownhall/beads/main/scripts/install.sh | bash'
const INSTALL_POWERSHELL =
  'irm https://raw.githubusercontent.com/gastownhall/beads/main/install.ps1 | iex'
const INSTALL_NPM = 'npm install -g @beads/bd'
const INSTALL_BREW = 'brew install beads'

export function toPlatform(value: string | undefined): Platform {
  return value === 'macos' || value === 'windows' ? value : 'linux'
}

/**
 * Quote a path for the user's shell (PowerShell or a POSIX shell).
 * Single quotes, so nothing in a folder name is expanded or run.
 */
export function quote(path: string, platform: Platform): string {
  const escaped =
    platform === 'windows'
      ? path.replaceAll("'", "''")
      : path.replaceAll("'", `'\\''`)
  return `'${escaped}'`
}

/**
 * The project folder of a mise config: the folder that holds it, or
 * its parent for configs in `.config/`, `.mise/` or `mise/`.
 */
export function configDir(config: string): string {
  const separator = config.includes('\\') ? '\\' : '/'
  const parts = config.split(/[\\/]/)
  const file = parts.pop()
  const last = () => parts[parts.length - 1]
  if (file === 'config.toml' && (last() === 'mise' || last() === '.mise')) {
    parts.pop()
    if (last() === '.config') parts.pop()
  } else if (last() === '.config') {
    parts.pop()
  }
  return parts.join(separator) || separator
}

/** Install commands for `platform`, the usual one first. */
export function installOptions(
  platform: Platform,
  repoPath: string | null
): InstallOption[] {
  const options: InstallOption[] =
    platform === 'windows'
      ? [
          {
            labelKey: 'beads.bdSetup.install.powershell',
            command: INSTALL_POWERSHELL,
          },
          { labelKey: 'beads.bdSetup.install.npm', command: INSTALL_NPM },
        ]
      : platform === 'macos'
        ? [
            { labelKey: 'beads.bdSetup.install.brew', command: INSTALL_BREW },
            {
              labelKey: 'beads.bdSetup.install.script',
              command: INSTALL_SCRIPT,
            },
            { labelKey: 'beads.bdSetup.install.npm', command: INSTALL_NPM },
          ]
        : [
            {
              labelKey: 'beads.bdSetup.install.script',
              command: INSTALL_SCRIPT,
            },
            { labelKey: 'beads.bdSetup.install.brew', command: INSTALL_BREW },
            { labelKey: 'beads.bdSetup.install.npm', command: INSTALL_NPM },
          ]
  options.push({
    labelKey: 'beads.bdSetup.install.miseGlobal',
    command: `mise use -g ${BEADS_MISE_TOOL}`,
  })
  if (repoPath) {
    options.push({
      labelKey: 'beads.bdSetup.install.miseProject',
      command: `mise -C ${quote(repoPath, platform)} use ${BEADS_MISE_TOOL}`,
    })
  }
  return options
}

function installMise(platform: Platform): string {
  if (platform === 'windows') return 'winget install jdx.mise'
  if (platform === 'macos') return 'brew install mise'
  return 'curl https://mise.run | sh'
}

/** The sentence and fix for one problem. */
export function problemView(
  problem: BdProblem,
  platform: Platform
): ProblemView {
  switch (problem.kind) {
    case 'project_missing':
      return {
        textKey: 'beads.bdSetup.descriptionProjectGone',
        params: { path: problem.path },
      }
    case 'override_missing':
      return {
        textKey: 'beads.bdSetup.problem.overrideMissing',
        params: { path: problem.path },
        fixKey: 'beads.bdSetup.fix.overrideMissing',
      }
    case 'preference_missing':
      return {
        textKey: 'beads.bdSetup.problem.preferenceMissing',
        params: { path: problem.path },
        fixKey: 'beads.bdSetup.fix.preferenceMissing',
      }
    case 'mise_missing':
      return {
        textKey: 'beads.bdSetup.problem.miseMissing',
        params: { config: problem.config },
        fixKey: 'beads.bdSetup.fix.miseMissing',
        command: installMise(platform),
      }
    case 'mise_not_trusted':
      return {
        textKey: 'beads.bdSetup.problem.miseNotTrusted',
        params: { config: problem.config },
        command: `mise trust ${quote(problem.config, platform)}`,
      }
    case 'mise_tool_not_installed':
      return {
        textKey: 'beads.bdSetup.problem.miseToolNotInstalled',
        params: { config: problem.config, tool: problem.tool },
        command: `mise -C ${quote(configDir(problem.config), platform)} install`,
      }
    case 'mise_no_beads':
      return {
        textKey: 'beads.bdSetup.problem.miseNoBeads',
        params: { config: problem.config },
        fixKey: 'beads.bdSetup.fix.miseNoBeads',
        command: `mise -C ${quote(configDir(problem.config), platform)} use ${BEADS_MISE_TOOL}`,
      }
    case 'mise_failed':
      return {
        textKey: 'beads.bdSetup.problem.miseFailed',
        params: { config: problem.config, detail: problem.detail },
        command: `mise -C ${quote(configDir(problem.config), platform)} doctor`,
      }
    case 'not_executable':
      return platform === 'windows'
        ? {
            textKey: 'beads.bdSetup.problem.notExecutable',
            params: { path: problem.path },
            fixKey: 'beads.bdSetup.fix.reinstall',
          }
        : {
            textKey: 'beads.bdSetup.problem.notExecutable',
            params: { path: problem.path },
            command: `chmod +x ${quote(problem.path, platform)}`,
          }
    case 'wrong_architecture':
      return {
        textKey: 'beads.bdSetup.problem.wrongArchitecture',
        params: { path: problem.path },
        fixKey: 'beads.bdSetup.fix.reinstall',
      }
    case 'blocked_by_macos':
      return {
        textKey: 'beads.bdSetup.problem.blockedByMacos',
        params: { path: problem.path },
        command: `xattr -d com.apple.quarantine ${quote(problem.path, platform)}`,
      }
    case 'wont_run':
      return {
        textKey: 'beads.bdSetup.problem.wontRun',
        params: { path: problem.path, detail: problem.detail },
        fixKey: 'beads.bdSetup.fix.wontRun',
        command: `${platform === 'windows' ? '& ' : ''}${quote(problem.path, platform)} --version`,
      }
    case 'version_unreadable':
      return {
        textKey: 'beads.bdSetup.problem.versionUnreadable',
        params: { path: problem.path, output: problem.output },
        fixKey: 'beads.bdSetup.fix.versionUnreadable',
      }
  }
}

/** The terminal command that shows where a working `bd` lives. */
export function whereCommand(platform: Platform): string {
  return platform === 'windows' ? 'where.exe bd' : 'command -v bd'
}
