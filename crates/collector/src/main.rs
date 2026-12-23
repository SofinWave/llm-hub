//! llm-hub-collector: one run sends new OpenCode, Claude Code and Codex usage
//! to the hub, then exits. Run it by hand or from a scheduler.
//! `llm-hub-collector ui` opens its settings and status in the browser instead.

use std::io::{BufRead, IsTerminal, Write};
use std::path::Path;
use std::sync::Arc;

use collector::adapters::gateways::state_file::default_state_path;
use collector::config::{Config, default_config_path, file_warning};
use collector::errors::FrameworkError;
use collector::runner::{hostname, sync};
use collector::schedule::ScriptScheduler;
use collector::ui;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        [] => run(),
        ["ui"] => ui::serve(
            ui::Paths {
                config: default_config_path(),
                state: default_state_path(),
            },
            Arc::new(ScriptScheduler),
        )
        .map(|()| true),
        _ => {
            eprintln!(
                "usage: llm-hub-collector        send new usage to the hub\n       llm-hub-collector ui     settings and status in the browser"
            );
            std::process::exit(2);
        }
    };
    match result {
        Ok(true) => {}
        Ok(false) => std::process::exit(1),
        Err(e) => {
            eprintln!("Error: {e}");
            std::process::exit(1);
        }
    }
}

/// `Ok(false)` when a source failed.
fn run() -> Result<bool, FrameworkError> {
    let path = default_config_path();
    let cfg = match Config::load(&path)? {
        Some(cfg) => cfg,
        None if std::io::stdin().is_terminal() => {
            let cfg = ask(&path)?;
            cfg.save(&path)?;
            println!("Saved {}", path.display());
            cfg
        }
        None => {
            return Err(FrameworkError::Config(format!(
                "{} does not exist; run `llm-hub-collector ui`, or write it:\n\n\
                 server_url = \"https://hub.example.com\"\n\
                 api_key = \"sk-hub-...\"   # a key with usage.ingest\n\
                 machine_name = \"laptop\"",
                path.display()
            )));
        }
    };

    for warning in [file_warning(&path), cfg.url_warning()]
        .into_iter()
        .flatten()
    {
        eprintln!("Warning: {warning}");
    }

    let mut ok = true;
    for r in sync(&cfg, &default_state_path())? {
        match r.error {
            None => println!("{:<12} {} rows sent", r.kind.as_str(), r.sent),
            Some(e) => {
                ok = false;
                println!(
                    "{:<12} {} rows sent, then stopped: {e}",
                    r.kind.as_str(),
                    r.sent
                );
            }
        }
    }
    Ok(ok)
}

fn prompt(label: &str, default: Option<&str>) -> Result<String, FrameworkError> {
    let mut out = std::io::stdout();
    match default {
        Some(d) => write!(out, "{label} [{d}]: ")?,
        None => write!(out, "{label}: ")?,
    }
    out.flush()?;
    let mut line = String::new();
    std::io::stdin().lock().read_line(&mut line)?;
    let v = line.trim();
    Ok(match (v.is_empty(), default) {
        (true, Some(d)) => d.to_string(),
        _ => v.to_string(),
    })
}

/// First run in a terminal: asks for the three settings.
fn ask(path: &Path) -> Result<Config, FrameworkError> {
    println!(
        "No collector config at {}. Let's create it.",
        path.display()
    );
    println!("Create a key with only the usage.ingest permission in the hub's web UI (Keys).");
    let server_url = prompt("Hub URL (https://…)", None)?;
    let api_key = prompt("Virtual key (sk-hub-…)", None)?;
    let machine_name = prompt("Machine name", hostname().as_deref())?;
    let cfg = Config {
        server_url,
        api_key,
        machine_name,
        opencode_db: None,
        claude_projects: None,
        codex_sessions: None,
    };
    cfg.validate()?;
    Ok(cfg)
}
