//! Runs the collector every 15 minutes, through the same script the release
//! archives ship (launchd on macOS, a systemd user timer on Linux).

use std::path::PathBuf;
use std::process::Command;

use crate::errors::FrameworkError;

const SCRIPT: &str = include_str!("../../../scripts/collector-schedule.sh");

pub trait Scheduler: Send + Sync {
    fn installed(&self) -> bool;
    /// Adds the schedule (which also runs the collector once) or removes it.
    fn set(&self, enabled: bool) -> Result<(), FrameworkError>;
}

pub struct ScriptScheduler;

/// The file the script leaves while the schedule is on.
fn job_file() -> PathBuf {
    let home = PathBuf::from(std::env::var_os("HOME").unwrap_or_else(|| ".".into()));
    if cfg!(target_os = "macos") {
        home.join("Library/LaunchAgents/dev.llm-hub.collector.plist")
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .filter(|v| !v.is_empty())
            .map_or_else(|| home.join(".config"), PathBuf::from)
            .join("systemd/user/llm-hub-collector.timer")
    }
}

impl Scheduler for ScriptScheduler {
    fn installed(&self) -> bool {
        job_file().is_file()
    }

    fn set(&self, enabled: bool) -> Result<(), FrameworkError> {
        let out = Command::new("bash")
            .args(["-c", SCRIPT, "collector-schedule.sh"])
            .arg(if enabled { "install" } else { "uninstall" })
            .env("LLM_HUB_COLLECTOR_BIN", std::env::current_exe()?)
            .output()?;
        if out.status.success() {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(FrameworkError::Schedule(if text.is_empty() {
            format!("the scheduler script failed ({})", out.status)
        } else {
            text
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The script names the job; this module looks for the same file.
    #[test]
    fn the_job_file_is_the_one_the_script_writes() {
        assert!(SCRIPT.contains(r#"LABEL="dev.llm-hub.collector""#));
        assert!(SCRIPT.contains(r#"PLIST="$HOME/Library/LaunchAgents/$LABEL.plist""#));
        assert!(SCRIPT.contains(r#"UNIT="llm-hub-collector""#));
        assert!(SCRIPT.contains(r#"UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user""#));
    }
}
