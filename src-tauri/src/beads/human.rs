//! `bd human respond` / `bd human dismiss` (Wave C, package 2): answer
//! or dismiss an issue an agent labelled `human` because it needs a
//! person. Respond adds the answer as a comment and closes the issue
//! ("Responded"); dismiss closes it with "Dismissed: <reason>". The
//! list itself comes from the snapshot (`insights`, kind `human`).

use std::path::PathBuf;

use crate::beads::{runner, BdError, BdResult};

fn require_id(id: &str) -> BdResult<&str> {
    let id = id.trim();
    if id.is_empty() || id.starts_with('-') {
        return Err(BdError::InvalidInput {
            message: format!("invalid issue id: {id:?}"),
        });
    }
    Ok(id)
}

/// The argv of `bd human respond`; `=` keeps a response that starts
/// with `-` from being read as a flag.
pub fn respond_args(id: &str, response: &str) -> BdResult<Vec<String>> {
    let id = require_id(id)?;
    let response = response.trim();
    if response.is_empty() {
        return Err(BdError::InvalidInput {
            message: "the response is empty".into(),
        });
    }
    Ok(vec![
        "human".into(),
        "respond".into(),
        id.into(),
        format!("--response={response}"),
    ])
}

/// The argv of `bd human dismiss`, with an optional reason.
pub fn dismiss_args(id: &str, reason: Option<&str>) -> BdResult<Vec<String>> {
    let id = require_id(id)?;
    let mut args = vec!["human".into(), "dismiss".into(), id.into()];
    if let Some(reason) = reason.map(str::trim).filter(|r| !r.is_empty()) {
        args.push(format!("--reason={reason}"));
    }
    Ok(args)
}

async fn run(
    write_lock: &crate::beads::lock::WriteLock,
    cwd: &str,
    args: Vec<String>,
) -> BdResult<()> {
    let argv: Vec<&str> = args.iter().map(String::as_str).collect();
    runner::run_bd_locked(write_lock, &argv, &PathBuf::from(cwd)).await?;
    Ok(())
}

/// Answer a human-needed issue: comment + close.
#[tauri::command]
pub async fn bd_human_respond(
    cwd: String,
    id: String,
    response: String,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run(&write_lock, &cwd, respond_args(&id, &response)?).await
}

/// Dismiss a human-needed issue: close with an optional reason.
#[tauri::command]
pub async fn bd_human_dismiss(
    cwd: String,
    id: String,
    reason: Option<String>,
    write_lock: tauri::State<'_, crate::beads::lock::WriteLock>,
) -> BdResult<()> {
    run(&write_lock, &cwd, dismiss_args(&id, reason.as_deref())?).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_response_that_looks_like_a_flag_stays_a_value() {
        assert_eq!(
            respond_args("ws-1", "  --force is fine ").expect("args"),
            vec!["human", "respond", "ws-1", "--response=--force is fine"]
        );
        assert!(respond_args("ws-1", "  ").is_err());
        assert!(respond_args("--all", "x").is_err());
    }

    #[test]
    fn dismiss_passes_a_reason_only_when_given() {
        assert_eq!(
            dismiss_args("ws-1", None).expect("args"),
            vec!["human", "dismiss", "ws-1"]
        );
        assert_eq!(
            dismiss_args("ws-1", Some(" not needed ")).expect("args"),
            vec!["human", "dismiss", "ws-1", "--reason=not needed"]
        );
    }
}
