//! Tauri command handlers organized by domain.
//!
//! Each submodule contains related commands and their helper functions.
//! Import specific commands via their submodule (e.g., `commands::preferences::greet`).

pub mod app_metadata;
pub mod deep_link;
pub mod diagnostic_log;
pub mod error_report;
pub mod mcp_server;
pub mod notifications;
pub mod preferences;
pub mod quick_pane;
pub mod recent_repos;
pub mod recovery;
pub mod sample_project;
pub mod schema_migration;
pub mod workspace_list;
