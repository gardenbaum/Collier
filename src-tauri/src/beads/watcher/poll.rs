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

/// True for a `bd connect` workspace: no local database, every bd call
/// goes to a `bd serve` over HTTP (wave 2027 A1).
pub(super) fn is_http_workspace(repo_path: &Path) -> bool {
    storage::read_storage(repo_path).mode == storage::StorageMode::Http
}

/// What one poll of a `bd connect` workspace asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum HttpPollAction {
    Idle,
    /// The newest change on the server moved: re-read and report it.
    Changed,
    /// Nothing moved, but the last full read is old (a deletion or a
    /// comment does not move the newest change).
    FullRead,
}

/// Decide a poll from the server's newest change (`None` when the
/// probe failed) against the last one seen.
pub(super) fn http_poll_action(
    last: Option<&str>,
    probe: Option<&str>,
    since_full_read: Duration,
) -> HttpPollAction {
    match (last, probe) {
        (Some(before), Some(now)) if before != now => HttpPollAction::Changed,
        // The first answer: the attach read may have started before a
        // write that this probe already sees.
        (None, Some(_)) => HttpPollAction::FullRead,
        (_, Some(_)) if since_full_read >= remote_poll::FULL_READ_EVERY => HttpPollAction::FullRead,
        _ => HttpPollAction::Idle,
    }
}

/// The newest change on the server: id, time and revision of the issue
/// updated last (`bd list --sort updated --limit 1`, one HTTP request).
async fn http_newest_change(repo_path: &Path) -> Option<String> {
    let output = crate::beads::runner::run_bd_background(
        &[
            "list", "--all", "--sort", "updated", "--limit", "1", "--json",
        ],
        repo_path,
    )
    .await
    .ok()?;
    let crate::beads::runner::BdOutput::Json { value } = output else {
        return None;
    };
    let rows = value.get("data").unwrap_or(&value);
    let Some(first) = rows.as_array().and_then(|a| a.first()) else {
        // An empty server is a state too.
        return Some(String::new());
    };
    let field = |k: &str| match &first[k] {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    };
    Some(format!(
        "{}|{}|{}",
        field("id"),
        field("updated_at"),
        field("revision")
    ))
}

/// Poll a `bd connect` workspace: other clients write on the server,
/// nothing local changes, so ask the server for its newest change at
/// the window's poll interval and re-read when it moved.
pub(super) fn spawn_http_poll<S: EventSink>(refresher: Refresher<S>) {
    log::info!(
        "bd connect workspace detected, polling the server: {}",
        refresher.inner.repo_path_str
    );
    tauri::async_runtime::spawn(async move {
        let mut last: Option<String> = None;
        let mut last_full = Instant::now();
        let mut failures: u32 = 0;
        loop {
            let wait = (failures > 0).then(|| {
                Duration::from_secs(2u64.saturating_pow(failures.min(6)))
                    .min(remote_poll::MAX_BACKOFF)
            });
            tokio::select! {
                () = remote_poll::wait_for_next_poll(wait) => {}
                () = refresher.until_stopped() => return,
            }
            if refresher.is_stopped() {
                return;
            }
            let probe = tokio::select! {
                p = http_newest_change(&refresher.inner.repo_path) => p,
                () = refresher.until_stopped() => return,
            };
            failures = if probe.is_some() {
                0
            } else {
                failures.saturating_add(1)
            };
            let action = http_poll_action(last.as_deref(), probe.as_deref(), last_full.elapsed());
            if action != HttpPollAction::Idle {
                log::debug!("http poll: newest {probe:?} → {action:?}");
            }
            match action {
                HttpPollAction::Idle => {}
                HttpPollAction::Changed => {
                    last_full = Instant::now();
                    refresher.request(ChangeSignal::StoreWrite);
                }
                HttpPollAction::FullRead => {
                    last_full = Instant::now();
                    refresher.request(ChangeSignal::Touched);
                }
            }
            if probe.is_some() {
                last = probe;
            }
        }
    });
}

#[cfg(test)]
mod http_poll_tests {
    use super::*;

    const SOON: Duration = Duration::from_secs(1);

    #[test]
    fn rereads_when_the_newest_change_moves() {
        assert_eq!(
            http_poll_action(None, Some("a|1|r"), SOON),
            HttpPollAction::FullRead
        );
        assert_eq!(
            http_poll_action(Some("a|1|r"), Some("a|1|r"), SOON),
            HttpPollAction::Idle
        );
        assert_eq!(
            http_poll_action(Some("a|1|r"), Some("b|2|s"), SOON),
            HttpPollAction::Changed
        );
    }

    #[test]
    fn reads_in_full_now_and_then_but_not_while_the_server_is_away() {
        let old = remote_poll::FULL_READ_EVERY;
        assert_eq!(
            http_poll_action(Some("a"), Some("a"), old),
            HttpPollAction::FullRead
        );
        assert_eq!(http_poll_action(Some("a"), None, old), HttpPollAction::Idle);
    }
}
