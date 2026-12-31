//! Server-mode polling: Dolt table-hash probes decide whether a
//! workspace on a SQL server needs a re-read.

use super::*;

/// True when the workspace's issues live on a Dolt SQL server rather
/// than in the local embedded store (see [`storage::read_storage`]).
pub(super) fn is_remote_dolt_workspace(repo_path: &Path) -> bool {
    storage::read_storage(repo_path).is_server()
}

/// Poll a server-mode workspace (see [`remote_poll`]). The re-reads
/// go through the watcher's [`Refresher`], so a remote change produces
/// the same targeted events as a local one, and a poll that finds
/// nothing new stays silent. Exits once the owning `WatcherHandle` is
/// dropped (repo switch or app exit).
pub(super) fn spawn_remote_poll<S: EventSink>(refresher: Refresher<S>) {
    log::info!(
        "Dolt server workspace detected, polling table hashes: {}",
        refresher.inner.repo_path_str
    );
    // A second attach of the same refresher keeps the reader it has.
    let _ = refresher.inner.targeted.set(targeted_via_bd());
    tauri::async_runtime::spawn(async move {
        let mut poller = remote_poll::HashPoller::new(Instant::now());
        let mut wait = None;
        loop {
            tokio::select! {
                () = remote_poll::wait_for_next_poll(wait) => {}
                () = refresher.until_stopped() => return,
            }
            if refresher.is_stopped() {
                return;
            }
            let step = match poller.probe_set(Instant::now()) {
                None => poller.on_skipped_probe(Instant::now()),
                Some(first) => {
                    let mut set = first;
                    loop {
                        let probe_started = Instant::now();
                        let outcome = tokio::select! {
                            o = probe_table_hashes(&refresher.inner.repo_path, set) => o,
                            () = refresher.until_stopped() => return,
                        };
                        stats::record_reconcile(stats::ReconcileSample {
                            seq: stats::next_reconcile_seq(),
                            kind: match outcome {
                                remote_poll::ProbeOutcome::Hashes(_) => {
                                    stats::ReconcileKind::HashProbe
                                }
                                _ => stats::ReconcileKind::ProbeFallback,
                            },
                            outcome: stats::ReconcileOutcome::Unchanged,
                            read_ms: elapsed_ms(probe_started),
                            diff_ms: 0,
                            batch_size: 0,
                            issues: 0,
                        });
                        if !matches!(outcome, remote_poll::ProbeOutcome::Hashes(_)) {
                            log::debug!("server poll: probe of set {set}: {outcome:?}");
                        }
                        match poller.on_probe(set, outcome, Instant::now(), refresher.progress()) {
                            Some(step) => break step,
                            None => set += 1,
                        }
                    }
                }
            };
            wait = step.wait;
            if step.action != remote_poll::PollAction::Idle {
                log::debug!("server poll: {:?}", step.action);
            }
            match step.action {
                remote_poll::PollAction::Idle => {}
                remote_poll::PollAction::Reread => refresher.request(ChangeSignal::Touched),
                remote_poll::PollAction::StoreWrite => refresher.request(ChangeSignal::StoreWrite),
                remote_poll::PollAction::Targeted(kind) => refresher.request_targeted(kind),
            }
        }
    });
}

/// Probe the hashes of table set `set` ([`remote_poll::table_sets`]).
/// Only the expected aliases count; an answer without them is a
/// failure, not a change (C04).
pub(super) async fn probe_table_hashes(repo_path: &Path, set: usize) -> remote_poll::ProbeOutcome {
    use remote_poll::ProbeOutcome;
    let Some(tables) = remote_poll::table_sets().get(set).copied() else {
        return ProbeOutcome::Unsupported;
    };
    let query = remote_poll::hash_query(tables);
    let outcome = match crate::beads::runner::run_bd_background(
        &["sql", "--json", &query],
        repo_path,
    )
    .await
    {
        Ok(crate::beads::runner::BdOutput::Json { value }) => {
            match remote_poll::parse_hashes(&value, tables.len()) {
                Some(hashes) => ProbeOutcome::Hashes(hashes),
                None => ProbeOutcome::Failed,
            }
        }
        // No JSON at all: this bd can't answer SQL as JSON.
        Ok(crate::beads::runner::BdOutput::Text { .. }) => ProbeOutcome::Unsupported,
        Err(BdError::NonZeroExit { stderr, stdout, .. }) => {
            if remote_poll::is_transient_failure(&stderr)
                || remote_poll::is_transient_failure(&stdout)
            {
                ProbeOutcome::Failed
            } else {
                ProbeOutcome::Unsupported
            }
        }
        Err(_) => ProbeOutcome::Failed,
    };
    if outcome != ProbeOutcome::Failed && !matches!(outcome, ProbeOutcome::Hashes(_)) {
        log::debug!(
            "beads watcher: hash probe over {tables:?} unsupported for {}",
            repo_path.display()
        );
    }
    outcome
}
