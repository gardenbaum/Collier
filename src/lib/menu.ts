/**
 * Application menu builder using Tauri's JavaScript API.
 *
 * This module creates native menus from JavaScript, enabling i18n support
 * through react-i18next. Menus are rebuilt when the language changes.
 */
import {
  Menu,
  MenuItem,
  Submenu,
  PredefinedMenuItem,
} from '@tauri-apps/api/menu'
import { check } from '@tauri-apps/plugin-updater'
import i18n from '@/i18n/config'
import { useUIStore } from '@/store/ui-store'
import { logger } from '@/lib/logger'
import { notifications } from '@/lib/notifications'
import { closeWorkspace, pickWorkspaceFolder } from '@/lib/workspace-actions'

const APP_NAME = 'Collier'

/**
 * Build and set the application menu with translated labels.
 */
export async function buildAppMenu(): Promise<Menu> {
  const t = i18n.t.bind(i18n)

  try {
    // Build the main application submenu (appears as app name on macOS)
    const appSubmenu = await Submenu.new({
      text: APP_NAME,
      items: [
        await MenuItem.new({
          id: 'about',
          text: t('menu.about', { appName: APP_NAME }),
          action: handleAbout,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'check-updates',
          text: t('menu.checkForUpdates'),
          action: handleCheckForUpdates,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'preferences',
          text: t('menu.preferences'),
          accelerator: 'CmdOrCtrl+,',
          action: handleOpenPreferences,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await PredefinedMenuItem.new({
          item: 'Hide',
          text: t('menu.hide', { appName: APP_NAME }),
        }),
        await PredefinedMenuItem.new({
          item: 'HideOthers',
          text: t('menu.hideOthers'),
        }),
        await PredefinedMenuItem.new({
          item: 'ShowAll',
          text: t('menu.showAll'),
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await PredefinedMenuItem.new({
          item: 'Quit',
          text: t('menu.quit', { appName: APP_NAME }),
        }),
      ],
    })

    // Build the Workspace submenu
    const workspaceSubmenu = await Submenu.new({
      text: t('menu.workspace'),
      items: [
        await MenuItem.new({
          id: 'workspace-open-folder',
          text: t('menu.openWorkspace'),
          accelerator: 'CmdOrCtrl+O',
          action: handleOpenWorkspace,
        }),
        await MenuItem.new({
          id: 'workspace-switch',
          text: t('menu.switchWorkspace'),
          accelerator: 'CmdOrCtrl+Shift+O',
          action: handleSwitchWorkspace,
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({
          id: 'workspace-close',
          text: t('menu.closeWorkspace'),
          action: handleCloseWorkspace,
        }),
      ],
    })

    // Build the View submenu
    const viewSubmenu = await Submenu.new({
      text: t('menu.view'),
      items: [
        await MenuItem.new({
          id: 'toggle-sidebar',
          text: t('menu.toggleSidebar'),
          accelerator: 'CmdOrCtrl+B',
          action: handleToggleSidebar,
        }),
        await MenuItem.new({
          id: 'keyboard-shortcuts',
          text: t('menu.keyboardShortcuts'),
          action: handleKeyboardShortcuts,
        }),
      ],
    })

    // Build the complete menu
    const menu = await Menu.new({
      items: [appSubmenu, workspaceSubmenu, viewSubmenu],
    })

    // Set as the application menu
    await menu.setAsAppMenu()

    logger.info('Application menu built successfully')
    return menu
  } catch (error) {
    logger.error('Failed to build application menu', { error })
    throw error
  }
}

/**
 * Set up a listener to rebuild the menu when the language changes.
 * Returns an unsubscribe function for cleanup.
 */
export function setupMenuLanguageListener(): () => void {
  const handler = async () => {
    logger.info('Language changed, rebuilding menu')
    try {
      await buildAppMenu()
    } catch (error) {
      logger.error('Failed to rebuild menu on language change', { error })
    }
  }
  i18n.on('languageChanged', handler)
  return () => i18n.off('languageChanged', handler)
}

// Menu action handlers

function handleKeyboardShortcuts(): void {
  useUIStore.getState().setShortcutsOpen(true)
}

function handleAbout(): void {
  logger.info('About menu item clicked')
  alert(
    `${APP_NAME}\n\nVersion: ${__APP_VERSION__}\n\nBuilt with Tauri v2 + React + TypeScript`
  )
}

async function handleCheckForUpdates(): Promise<void> {
  logger.info('Check for Updates menu item clicked')
  try {
    const update = await check()
    if (update) {
      notifications.info(
        'Update Available',
        `Version ${update.version} is available`
      )
    } else {
      notifications.success('Up to Date', 'You are running the latest version')
    }
  } catch (error) {
    logger.error('Update check failed', { error })
    notifications.error('Update Check Failed', 'Could not check for updates')
  }
}

function handleOpenPreferences(): void {
  logger.info('Preferences menu item clicked')
  useUIStore.getState().setPreferencesOpen(true)
}

function handleToggleSidebar(): void {
  logger.info('Toggle Sidebar menu item clicked')
  useUIStore.getState().toggleSidebar()
}

async function handleOpenWorkspace(): Promise<void> {
  logger.info('Open Workspace menu item clicked')
  try {
    await pickWorkspaceFolder()
  } catch (error) {
    logger.error('Open workspace failed', { error })
  }
}

function handleSwitchWorkspace(): void {
  logger.info('Switch Workspace menu item clicked')
  useUIStore.getState().setWorkspaceSwitcherOpen(true)
}

function handleCloseWorkspace(): void {
  logger.info('Close Workspace menu item clicked')
  closeWorkspace()
}
