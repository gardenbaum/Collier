//! Tauri application library entry point.
//!
//! This module serves as the main entry point for the Tauri application.
//! Command implementations are organized in the `commands` module,
//! and shared types are in the `types` module.

mod bindings;
mod commands;
mod types;

mod beads;
// Expose `beads` (and its `runner` sub-module) so integration tests
// in `tests/` can drive the production `run_bd` path without going
// through Tauri's IPC layer. The runner is already a `tauri::command`
// in production, so widening to a `pub mod` doesn't reveal anything
// new externally — the whole surface was reachable through the
// generated bindings before this change.
pub mod beads_export_for_tests {
    pub use crate::beads::adapter;
    pub use crate::beads::adapter::FULL_LIST_ARGV;
    pub use crate::beads::envelope;
    pub use crate::beads::merge_slot;
    pub use crate::beads::migrate;
    pub use crate::beads::molecules;
    pub use crate::beads::ready_blocked;
    pub use crate::beads::ready_model;
    pub use crate::beads::remote_poll;
    pub use crate::beads::runner;
    pub use crate::beads::show_history;
    pub use crate::beads::show_history::show_via_bd;
    pub use crate::beads::watch_batch;
    pub use crate::beads::watcher::{diff_snapshot, WatcherSnapshot};
    pub use crate::beads::{BdError, Issue, IssueRow};
}

use tauri::{Manager, RunEvent, WindowEvent};

// Re-export only what's needed externally
pub use types::DEFAULT_QUICK_PANE_SHORTCUT;

/// Application entry point. Sets up all plugins and initializes the app.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = bindings::generate_bindings();

    // Export TypeScript bindings in debug builds. The generated
    // `src/lib/bindings.ts` is checked in to the repo and rebuilt
    // via the ignored `cargo test export_bindings`, so re-exporting
    // at every app start is only a local-dev convenience (~0.1s).
    // The path is relative to the process CWD: correct for
    // `tauri dev` (CWD `src-tauri/`); from the E2E fixture CWD
    // `/tmp/e2e-workspace` it writes a harmless stray
    // `/tmp/src/lib/bindings.ts`.
    #[cfg(debug_assertions)]
    bindings::export_ts_bindings();

    // Build with common plugins
    let mut app_builder = tauri::Builder::default();

    // Single instance plugin must be registered FIRST
    // When user tries to open a second instance, focus the existing window instead
    #[cfg(desktop)]
    {
        // With its `deep-link` feature, a second launch with a
        // `collier://` URL reaches the deep-link plugin's
        // `on_open_url` below.
        app_builder = app_builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
                let _ = window.unminimize();
            }
        }));
        app_builder = app_builder.plugin(tauri_plugin_deep_link::init());
    }

    // Window state plugin - saves/restores window position and size
    // Note: quick-pane is denylisted because it's an NSPanel and calling is_maximized() on it crashes
    // See: https://github.com/tauri-apps/plugins-workspace/issues/1546
    #[cfg(desktop)]
    {
        app_builder = app_builder.plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(tauri_plugin_window_state::StateFlags::all())
                .with_denylist(&["quick-pane"])
                .build(),
        );
    }

    // Updater plugin for in-app updates
    #[cfg(desktop)]
    {
        app_builder = app_builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    app_builder = app_builder
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin({
            #[allow(unused_mut)]
            let mut targets = vec![
                // Always log to stdout for development
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stdout),
                // Log file in the app's log dir: always on macOS (shows in
                // Console.app), and in every debug build so the Linux E2E
                // job can upload it as a failure artifact.
                #[cfg(any(target_os = "macos", debug_assertions))]
                tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                    file_name: None,
                }),
            ];
            // Log to webview console — excluded on Linux where the WebKitGTK webview
            // doesn't exist during setup(), causing app.emit() to deadlock on the IPC socket.
            #[cfg(not(target_os = "linux"))]
            targets.push(tauri_plugin_log::Target::new(
                tauri_plugin_log::TargetKind::Webview,
            ));
            tauri_plugin_log::Builder::new()
                // Use Debug level in development, Info in production
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                .targets(targets)
                .build()
        });

    // macOS: Add NSPanel plugin for native panel behavior
    #[cfg(target_os = "macos")]
    {
        app_builder = app_builder.plugin(tauri_nspanel::init());
    }

    let app_builder = app_builder
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_persisted_scope::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init());

    // Dev-only: WebSocket on 127.0.0.1:9223 for the MCP driver to
    // drive the app for live UI verification. Released builds skip
    // the bridge entirely (the dep is in regular [dependencies] so
    // it's still compiled, but the plugin is never registered).
    let app_builder = if cfg!(debug_assertions) {
        app_builder.plugin(
            tauri_plugin_mcp_bridge::Builder::new()
                .bind_address("127.0.0.1")
                .build(),
        )
    } else {
        app_builder
    };

    app_builder
        .setup(|app| {
            log::info!("Application starting up");
            commands::error_report::install_panic_hook(app.handle());
            log::debug!(
                "App handle initialized for package: {}",
                app.package_info().name
            );

            // Dev-only: the MCP bridge's webview script calls back into
            // `plugin:mcp-bridge|*`. Granting that at runtime (instead of in
            // capabilities/default.json) keeps release builds least-privilege.
            #[cfg(debug_assertions)]
            app.add_capability(
                tauri::ipc::CapabilityBuilder::new("mcp-bridge-dev")
                    .window("main")
                    .permission("mcp-bridge:default"),
            )?;

            // Set up global shortcut plugin (without any shortcuts - we register them separately)
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::Builder;

                app.handle().plugin(Builder::new().build())?;
            }

            // Load saved preferences: apply the `bd` path override and
            // register the quick pane shortcut.
            let startup_prefs = commands::preferences::load_startup_preferences(app.handle());
            beads::runner::set_bd_path_preference(startup_prefs.bd_path.as_deref());
            beads::rules::set(startup_prefs.rules);
            #[cfg(desktop)]
            {
                let shortcut_to_register = startup_prefs
                    .quick_pane_shortcut
                    .as_deref()
                    .unwrap_or(DEFAULT_QUICK_PANE_SHORTCUT);

                log::info!("Registering quick pane shortcut: {shortcut_to_register}");
                commands::quick_pane::register_quick_pane_shortcut(
                    app.handle(),
                    shortcut_to_register,
                )?;
            }

            // Create the quick pane window (hidden) - must be done on main thread
            if let Err(e) = commands::quick_pane::init_quick_pane(app.handle()) {
                log::error!("Failed to create quick pane: {e}");
                // Non-fatal: app can still run without quick pane
            }

            // Beads `.beads/` fs-watcher state. The frontend attaches
            // the active repo via `attach_watch_repo` (and swaps it on
            // every workspace change); a missing `.beads/` directory is
            // followed by a 2s poll that re-attaches once `bd init`
            // lands. Nothing is watched before that: events carry the
            // attached path verbatim and the frontend drops any that
            // don't match its absolute repo path, so a startup watch on
            // "." would only cost an extra `bd list` while the app boots.
            app.manage(beads::watcher::WatcherState::new());

            // Start cache (Tempo-01 package 4): the last confirmed rows
            // of each workspace, shown at once on the next start.
            match app.path().app_cache_dir() {
                Ok(dir) => beads::start_cache::set_dir(dir.join("start-cache")),
                Err(e) => log::warn!("no app cache dir, start cache off: {e}"),
            }

            // Per-repo write lock. The `WriteLock` is itself an
            // `Arc<Mutex<HashMap<...>>>` internally, so a single
            // managed instance is safe to share across every command
            // that takes `tauri::State<'_, WriteLock>`.
            app.manage(beads::lock::WriteLock::new());
            app.manage(commands::mcp_server::McpServerState::default());

            // `collier://issue/<id>` deep links (commands::deep_link).
            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;

                // Installers register the scheme; an AppImage and a dev
                // build are not installed, so they register it here.
                #[cfg(any(windows, target_os = "linux"))]
                if cfg!(debug_assertions) || std::env::var_os("APPIMAGE").is_some() {
                    if let Err(e) = app.deep_link().register_all() {
                        log::warn!("Failed to register the collier:// scheme: {e}");
                    }
                }

                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    commands::deep_link::handle_urls(app.handle(), urls.iter().map(|u| u.as_str()));
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    let urls = event.urls();
                    commands::deep_link::handle_urls(&handle, urls.iter().map(|u| u.as_str()));
                });
            }

            // NOTE: Application menu is built from JavaScript for i18n support
            // See src/lib/menu.ts for the menu implementation

            Ok(())
        })
        .invoke_handler(builder.invoke_handler())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match &event {
            // The Dolt server poll follows what the user can see of the
            // main window (beads::remote_poll).
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::Focused(focused),
                ..
            } if label == "main" => {
                use beads::remote_poll::{set_activity, Activity};
                if *focused {
                    set_activity(Activity::Focused);
                } else {
                    let hidden = app_handle.get_webview_window("main").is_some_and(|w| {
                        w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(true)
                    });
                    set_activity(if hidden {
                        Activity::Hidden
                    } else {
                        Activity::Background
                    });
                }
            }

            // macOS: Hide the main window instead of quitting so the dock icon can reopen it
            // and the quick-pane shortcut works independently of the main window.
            // On other platforms, the close proceeds normally and the app exits.
            RunEvent::WindowEvent {
                label,
                event: WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                #[cfg(target_os = "macos")]
                {
                    api.prevent_close();

                    // Save window state before hiding
                    use tauri_plugin_window_state::{AppHandleExt, StateFlags};
                    if let Err(e) = app_handle.save_window_state(StateFlags::all()) {
                        log::warn!("Failed to save window state: {e}");
                    }

                    // Hide the window, not the app. app_handle.hide() calls NSApplication.hide()
                    // which sets system-level hidden state — showing an NSPanel while hidden
                    // causes macOS to unhide the entire app, including the main window.
                    if let Some(window) = app_handle.get_webview_window("main") {
                        let _ = window.hide();
                        beads::remote_poll::set_activity(beads::remote_poll::Activity::Hidden);
                        log::info!("Main window hidden");
                    }
                }
            }

            // macOS: Dock icon clicked — reopen the main window if it was hidden
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                if let Some(window) = app_handle.get_webview_window("main") {
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();

                        // The window-state plugin only auto-restores on app startup, not after
                        // a hide/show cycle. Without this the window can appear at stale coords.
                        use tauri_plugin_window_state::{StateFlags, WindowExt};
                        let _ = window.restore_state(StateFlags::all());

                        let _ = window.set_focus();
                        log::info!("Main window reopened from dock");
                    }
                }
            }

            // Cleanup on actual exit (Cmd+Q, menu Quit, or window close on non-macOS).
            // RunEvent::Exit fires reliably before the process exits, unlike ExitRequested
            // which doesn't fire for Cmd+Q on macOS (tauri-apps/tauri#9198).
            RunEvent::Exit => {
                log::info!("Application exiting — performing cleanup");

                // Hide the quick-pane panel to prevent crashes during teardown
                #[cfg(target_os = "macos")]
                {
                    use tauri_nspanel::ManagerExt;
                    if let Ok(panel) = app_handle.get_webview_panel("quick-pane") {
                        panel.hide();
                    }
                }

                // Unregister global shortcuts
                #[cfg(desktop)]
                {
                    use tauri_plugin_global_shortcut::GlobalShortcutExt;
                    if let Err(e) = app_handle.global_shortcut().unregister_all() {
                        log::warn!("Failed to unregister global shortcuts: {e}");
                    }
                }

                log::info!("Cleanup complete");
            }

            _ => {}
        });
}
