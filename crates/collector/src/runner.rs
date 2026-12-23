//! One sync with a given config, shared by the plain command and the UI.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use shared::adapters::gateways::sqlite::connection::default_db_path;

use crate::adapters::gateways::claudecode::{ClaudeCodeUsageSource, default_projects_root};
use crate::adapters::gateways::codex::{CodexUsageSource, default_sessions_root};
use crate::adapters::gateways::http::HttpIngestClient;
use crate::adapters::gateways::sqlite::OpenCodeUsageSource;
use crate::adapters::gateways::state_file::FileWatermarks;
use crate::application::dto::SourceKind;
use crate::application::ports::{IngestPort, UsageSource};
use crate::application::use_cases::{SourceReport, SyncUsage};
use crate::config::Config;
use crate::errors::FrameworkError;

/// Where each tool keeps its data: the config's override, else the default.
pub fn source_path(kind: SourceKind, cfg: Option<&Config>) -> PathBuf {
    match kind {
        SourceKind::OpenCode => cfg
            .and_then(|c| c.opencode_db.clone())
            .unwrap_or_else(default_db_path),
        SourceKind::ClaudeCode => cfg
            .and_then(|c| c.claude_projects.clone())
            .unwrap_or_else(default_projects_root),
        SourceKind::Codex => cfg
            .and_then(|c| c.codex_sessions.clone())
            .unwrap_or_else(default_sessions_root),
    }
}

/// Sends what is new since the watermarks in `state_path`.
pub fn sync(cfg: &Config, state_path: &Path) -> Result<Vec<SourceReport>, FrameworkError> {
    let sources: Vec<Arc<dyn UsageSource>> = SourceKind::ALL
        .into_iter()
        .map(|kind| -> Arc<dyn UsageSource> {
            let path = source_path(kind, Some(cfg));
            match kind {
                SourceKind::OpenCode => Arc::new(OpenCodeUsageSource::new(path)),
                SourceKind::ClaudeCode => Arc::new(ClaudeCodeUsageSource::new(path)),
                SourceKind::Codex => Arc::new(CodexUsageSource::new(path)),
            }
        })
        .collect();
    let mut marks = FileWatermarks::load(state_path)?;
    let sync = SyncUsage::new(
        Arc::new(HttpIngestClient::new(&cfg.server_url, &cfg.api_key)),
        cfg.machine_name.clone(),
    );
    Ok(sync.run(&sources, &mut marks))
}

/// Sends an empty batch: proves the URL and the key without storing anything.
pub fn check_connection(cfg: &Config) -> Result<(), FrameworkError> {
    HttpIngestClient::new(&cfg.server_url, &cfg.api_key).send(&cfg.machine_name, &[])?;
    Ok(())
}

pub fn hostname() -> Option<String> {
    let out = std::process::Command::new("hostname").output().ok()?;
    let name = String::from_utf8(out.stdout).ok()?.trim().to_string();
    (!name.is_empty()).then_some(name)
}
