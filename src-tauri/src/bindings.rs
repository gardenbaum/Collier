use tauri_specta::{collect_commands, Builder};

#[cfg(test)]
mod contract;
pub mod types;

pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::beads::{
        audit, compact, connect, detect, duplicates, facets, gates, github, graph, human, hygiene,
        insights, journal, jsonl, list, maintenance, memories, merge_slot, migrate, molecules,
        mutations, provenance, ready_blocked, reports, repos, runner, safety, search_query,
        services, show_history, start_cache, starter, states, stats, statuses, summary, swarm,
        sync, templates, time_travel, watcher, worktree,
    };
    use crate::commands::{
        app_metadata, deep_link, diagnostic_log, error_report, mcp_server, notifications,
        preferences, quick_pane, recent_repos, recovery, sample_project, schema_migration,
        workspace_list,
    };

    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            app_metadata::get_app_metadata,
            deep_link::take_pending_deep_link,
            diagnostic_log::write_log_line,
            diagnostic_log::set_diagnostic_logging,
            diagnostic_log::is_diagnostic_logging_enabled,
            preferences::load_preferences,
            preferences::default_preferences,
            preferences::export_preferences,
            error_report::build_error_report,
            error_report::save_error_report,
            error_report::take_last_panic,
            preferences::import_preferences,
            preferences::save_preferences,
            notifications::send_native_notification,
            recovery::save_emergency_data,
            recovery::load_emergency_data,
            recovery::cleanup_old_recovery_files,
            quick_pane::show_quick_pane,
            quick_pane::dismiss_quick_pane,
            quick_pane::toggle_quick_pane,
            quick_pane::get_default_quick_pane_shortcut,
            quick_pane::update_quick_pane_shortcut,
            runner::run_bd_command,
            runner::check_bd_version_cmd,
            runner::bd_executable_path_cmd,
            runner::diagnose_bd_cmd,
            runner::check_schema_version_cmd,
            stats::bd_diagnostics,
            stats::bd_measure_startup,
            maintenance::bd_store_size,
            maintenance::bd_gc,
            safety::bd_backup_status,
            safety::bd_backup_sync,
            safety::bd_export_jsonl,
            safety::bd_import_jsonl,
            safety::bd_doctor,
            github::bd_github_status,
            github::bd_github_set_repository,
            github::bd_github_sync,
            provenance::bd_provenance_log,
            provenance::bd_provenance_by_ref,
            provenance::bd_provenance_record,
            time_travel::bd_history_steps,
            time_travel::bd_changes_since,
            reports::bd_report,
            reports::bd_report_csv,
            compact::bd_compact_preview,
            compact::bd_compact_history,
            compact::bd_compact_candidates,
            states::bd_state_list,
            states::bd_state_history,
            states::bd_set_state,
            states::bd_wisp_list,
            states::bd_promote,
            journal::bd_journal,
            journal::bd_journal_enable,
            templates::bd_formulas,
            templates::bd_formula,
            templates::bd_pour,
            templates::bd_distill,
            hygiene::bd_lint,
            hygiene::bd_rename,
            jsonl::read_issues_jsonl,
            detect::detect_bd,
            schema_migration::bd_migrate_schema,
            mcp_server::mcp_server_status,
            mcp_server::mcp_server_start,
            mcp_server::mcp_server_stop,
            mcp_server::mcp_set_context,
            migrate::bd_migrate_adopt,
            recent_repos::add_recent_repo,
            recent_repos::get_current_dir,
            workspace_list::list_workspaces,
            ready_blocked::bd_ready,
            ready_blocked::bd_blocked,
            search_query::bd_search,
            search_query::bd_query,
            list::bd_list,
            start_cache::bd_cached_rows,
            graph::bd_graph,
            mutations::bd_create,
            mutations::bd_update,
            mutations::bd_close,
            mutations::bd_reopen,
            mutations::bd_unclaim,
            mutations::bd_reclaim,
            mutations::bd_mark_duplicate,
            mutations::bd_supersede,
            duplicates::bd_find_duplicates,
            memories::bd_memories,
            memories::bd_remember,
            memories::bd_forget,
            mutations::bd_delete,
            mutations::bd_bulk_update,
            mutations::bd_bulk_close,
            mutations::bd_bulk_label_add,
            mutations::bd_dep_list,
            mutations::bd_dep_dependents,
            mutations::bd_dep_add,
            mutations::bd_dep_remove,
            mutations::bd_dep_tree,
            mutations::bd_label_add,
            mutations::bd_label_remove,
            mutations::bd_label_propagate,
            mutations::bd_label_list_all,
            mutations::bd_assignee_list_all,
            mutations::bd_notify,
            show_history::bd_show,
            show_history::bd_history,
            show_history::bd_comments,
            show_history::bd_add_comment,
            statuses::bd_statuses,
            insights::bd_agent_insights,
            summary::bd_workspace_summary,
            facets::bd_facets,
            gates::bd_gate_list,
            gates::bd_gate_resolve,
            swarm::bd_swarm_list,
            merge_slot::bd_merge_slot,
            audit::bd_audit_log,
            audit::bd_audit_enable,
            connect::bd_connection,
            connect::bd_connect,
            connect::bd_disconnect,
            services::bd_services,
            services::bd_service_add,
            services::bd_service_remove,
            services::bd_service_default,
            services::bd_service_check,
            services::bd_service_login,
            services::bd_service_logout,
            services::bd_show_qualified,
            repos::bd_repos,
            repos::bd_repo_add,
            repos::bd_repo_remove,
            repos::bd_repo_sync,
            starter::bd_init_project,
            sample_project::create_sample_project,
            molecules::bd_mol_runs,
            molecules::bd_mol_steps,
            human::bd_human_respond,
            human::bd_human_dismiss,
            merge_slot::bd_merge_slot_act,
            swarm::bd_swarm_status,
            sync::bd_sync_status,
            sync::bd_sync_check_remotes,
            sync::bd_sync_remotes,
            sync::bd_sync_run,
            sync::bd_setup_plan,
            sync::bd_setup_run,
            watcher::attach_watch_repo,
            watcher::restart_watch_repo,
            watcher::watcher_resync,
            watcher::watcher_refresh,
            watcher::watcher_position,
            worktree::bd_worktree_list,
        ])
        // The watcher's event payload has no command returning it.
        .typ::<crate::beads::watch_batch::WatcherBatch>()
}

/// Export TypeScript bindings to `src/lib/bindings.ts`.
/// Run with: `bun run rust:bindings`. Debug/test builds only: release
/// builds never write the file (see `run` in `lib.rs`).
#[cfg(any(debug_assertions, test))]
pub fn export_ts_bindings() {
    export_ts_bindings_to("../src/lib/bindings.ts");
}

/// Write the TypeScript bindings to `path` (relative to `src-tauri`).
#[cfg(any(debug_assertions, test))]
fn export_ts_bindings_to(path: impl AsRef<std::path::Path>) {
    generate_bindings()
        // Fallible commands resolve to `{ status: "ok"; data } | { status: "error"; error }`
        // (`Result` in `@/lib/tauri-bindings`) instead of rejecting.
        .error_handling(tauri_specta::ErrorHandlingMode::Result)
        // `BdError::Timeout::seconds` is `u64`; the values are small, so a
        // TS `number` is safe and avoids specta's BigInt export error.
        .dangerously_cast_bigints_to_number()
        // One TS type per Rust type instead of `Foo_Serialize | Foo_Deserialize`
        // unions. In this mode every `Option<T>` field is emitted as
        // `field?: T | null`: check it with `== null` / `?? null`, never
        // `=== null` (ast-grep rule `no-strict-null-on-optional-field`).
        .disable_serde_phases()
        .export(
            specta_typescript::Typescript::default()
                .header("// @ts-nocheck\n// Auto-generated by tauri-specta. DO NOT EDIT.\n\n"),
            path.as_ref(),
        )
        .expect("Failed to export TypeScript bindings");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Generate TypeScript bindings file.
    /// This test is ignored by default so it doesn't run in CI.
    /// Run manually with: `cargo test export_bindings -- --ignored`
    #[test]
    #[ignore]
    fn export_bindings() {
        export_ts_bindings();
        println!("✓ TypeScript bindings exported to ../src/lib/bindings.ts");
    }

    /// The committed `src/lib/bindings.ts` must be what the Rust types
    /// generate today (Collier-Native-01 F02). A wire struct changed
    /// without `bun run rust:bindings` fails here with the first
    /// differing lines.
    #[test]
    fn committed_bindings_match_the_rust_types() {
        let dir = tempfile::tempdir().expect("temp dir");
        let fresh_path = dir.path().join("bindings.ts");
        export_ts_bindings_to(&fresh_path);
        let fresh = std::fs::read_to_string(&fresh_path).expect("fresh bindings");
        let committed =
            std::fs::read_to_string("../src/lib/bindings.ts").expect("committed bindings");
        if fresh == committed {
            return;
        }
        let diff: Vec<String> = fresh
            .lines()
            .zip(committed.lines().chain(std::iter::repeat("<end of file>")))
            .enumerate()
            .filter(|(_, (new, old))| new != old)
            .take(8)
            .map(|(i, (new, old))| {
                format!("line {}:\n  committed: {old}\n  generated: {new}", i + 1)
            })
            .collect();
        panic!(
            "src/lib/bindings.ts is out of date ({} vs {} lines). Run `bun run rust:bindings`.\n{}",
            committed.lines().count(),
            fresh.lines().count(),
            diff.join("\n")
        );
    }
}
