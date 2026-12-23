//! End to end: the real `llm-hub-collector` binary, in a home directory of its
//! own, against a mock hub.
#![cfg(unix)]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

struct Home(PathBuf);

impl Home {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("collector-cli-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn write(&self, file: &str, text: &str) -> PathBuf {
        let path = self.0.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, text).unwrap();
        path
    }

    fn configure(&self, server_url: &str) {
        let path = self.write(
            ".config/llm-hub/collector.toml",
            &format!(
                "server_url = \"{server_url}\"\napi_key = \"sk-hub-1\"\nmachine_name = \"laptop\"\n"
            ),
        );
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    /// One Claude Code reply, where the tool keeps them by default.
    fn claude_reply(&self, id: &str, day: u32) {
        let line = json!({
            "type": "assistant", "sessionId": "s1", "cwd": "/w", "uuid": id,
            "timestamp": format!("2026-12-{day:02}T00:00:00.000Z"),
            "message": {"id": id, "role": "assistant", "model": "claude-opus-4",
                        "usage": {"input_tokens": 1, "output_tokens": 2}}
        });
        self.write(
            &format!(".claude/projects/p/{id}.jsonl"),
            &format!("{line}\n"),
        );
    }

    fn command(&self) -> Command {
        self.command_for(env!("CARGO_BIN_EXE_llm-hub-collector"))
    }

    fn command_for(&self, program: &str) -> Command {
        let mut cmd = Command::new(program);
        cmd.env("HOME", &self.0)
            .env_remove("XDG_CONFIG_HOME")
            .env_remove("XDG_STATE_HOME")
            .env_remove("XDG_DATA_HOME")
            .env_remove("CODEX_HOME")
            .env_remove("CLAUDE_CONFIG_DIR")
            .stdin(Stdio::null());
        cmd
    }

    /// Runs the plain command off the runtime the mock hub needs.
    async fn run(&self) -> Output {
        let mut cmd = self.command();
        tokio::task::spawn_blocking(move || cmd.output().unwrap())
            .await
            .unwrap()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn text(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

async fn hub(reply: ResponseTemplate) -> MockServer {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/usage/ingest"))
        .and(header("authorization", "Bearer sk-hub-1"))
        .respond_with(reply)
        .mount(&server)
        .await;
    server
}

/// Ids of the rows each request carried.
async fn sent_ids(hub: &MockServer) -> Vec<Vec<String>> {
    hub.received_requests()
        .await
        .unwrap()
        .iter()
        .map(|r| {
            let body: Value = r.body_json().unwrap();
            assert_eq!(body["machine_name"], "laptop");
            let rows = body["rows"].as_array().unwrap();
            rows.iter()
                .map(|r| r["source_message_id"].as_str().unwrap().to_string())
                .collect()
        })
        .collect()
}

#[tokio::test]
async fn later_runs_do_not_send_old_rows_again() {
    let home = Home::new("incremental");
    let hub = hub(ResponseTemplate::new(200).set_body_json(json!({"accepted": 1}))).await;
    home.configure(&hub.uri());
    home.claude_reply("m1", 1);

    let out = home.run().await;
    assert!(out.status.success(), "{}", text(&out.stderr));
    let stdout = text(&out.stdout);
    assert!(stdout.contains("claude_code  1 rows sent"), "{stdout}");
    assert!(stdout.contains("codex        0 rows sent"), "{stdout}");
    assert_eq!(text(&out.stderr), "");

    // Later runs read six hours behind the newest row sent, not everything.
    home.claude_reply("m2", 5);
    assert!(home.run().await.status.success());
    assert!(home.run().await.status.success());
    let sent = sent_ids(&hub).await;
    assert_eq!(sent, [vec!["m1"], vec!["m1", "m2"], vec!["m2"]]);
}

#[tokio::test]
async fn a_refused_key_exits_1_and_the_rows_are_sent_next_time() {
    let home = Home::new("refused");
    let refusing = hub(ResponseTemplate::new(403)).await;
    home.configure(&refusing.uri());
    home.claude_reply("m1", 1);

    let out = home.run().await;
    assert_eq!(out.status.code(), Some(1));
    let stdout = text(&out.stdout);
    assert!(
        stdout.contains("claude_code  0 rows sent, then stopped:"),
        "{stdout}"
    );

    let accepting = hub(ResponseTemplate::new(200).set_body_json(json!({"accepted": 1}))).await;
    home.configure(&accepting.uri());
    let out = home.run().await;
    assert!(out.status.success(), "{}", text(&out.stdout));
    assert!(text(&out.stdout).contains("claude_code  1 rows sent"));
}

#[tokio::test]
async fn without_a_config_or_a_terminal_it_says_what_to_write() {
    let home = Home::new("unconfigured");
    let out = home.run().await;
    assert_eq!(out.status.code(), Some(1));
    let stderr = text(&out.stderr);
    assert!(
        stderr.contains(".config/llm-hub/collector.toml"),
        "{stderr}"
    );
    assert!(stderr.contains("server_url ="), "{stderr}");
}

#[tokio::test]
async fn warns_about_a_config_others_can_read() {
    let home = Home::new("open-config");
    let hub = hub(ResponseTemplate::new(200).set_body_json(json!({"accepted": 0}))).await;
    home.configure(&hub.uri());
    let path = home.0.join(".config/llm-hub/collector.toml");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644)).unwrap();
    let out = home.run().await;
    assert!(out.status.success());
    assert!(text(&out.stderr).contains("Warning:"));
}

#[test]
fn an_unknown_argument_prints_the_usage_and_exits_2() {
    let home = Home::new("usage");
    let out = home.command().arg("--help").output().unwrap();
    assert_eq!(out.status.code(), Some(2));
    assert!(text(&out.stderr).contains("usage: llm-hub-collector"));
}

/// `ui` for real: the printed link works, and the schedule switch runs the
/// scheduler script. `open` and the system schedulers are stand-ins on PATH,
/// so no browser opens and nothing is scheduled on this machine.
#[tokio::test]
async fn ui_serves_the_printed_link_and_switches_the_schedule() {
    let home = Home::new("ui");
    for (tool, script) in [
        ("open", "exit 0"),
        ("xdg-open", "exit 0"),
        ("systemctl", "exit 0"),
        // `print` fails: the job is not loaded.
        ("launchctl", "[ \"$1\" != print ]"),
    ] {
        let path = home.write(&format!("bin/{tool}"), &format!("#!/bin/sh\n{script}\n"));
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let mut child = home
        .command()
        .arg("ui")
        .env(
            "PATH",
            format!("{}:/usr/bin:/bin", home.0.join("bin").display()),
        )
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let url = line.trim().rsplit(' ').next().unwrap();
    let (base, token) = url.split_once("/#").unwrap();

    let http = reqwest::Client::new();
    let status = || async {
        http.get(format!("{base}/api/status"))
            .header(collector::ui::TOKEN_HEADER, token)
            .send()
            .await
            .unwrap()
            .json::<Value>()
            .await
            .unwrap()
    };
    let schedule = |enabled: bool| {
        http.put(format!("{base}/api/schedule"))
            .header(collector::ui::TOKEN_HEADER, token)
            .json(&json!({ "enabled": enabled }))
            .send()
    };

    let page = http.get(base).send().await.unwrap();
    assert_eq!(page.status(), 200);
    let first = status().await;
    assert_eq!(first["scheduled"], false);
    assert_eq!(first["config"], Value::Null);

    // The script refuses while there is no config, and its reason comes back.
    let resp = schedule(true).await.unwrap();
    assert_eq!(resp.status(), 400);
    let body: Value = resp.json().await.unwrap();
    assert!(
        body["error"].as_str().unwrap().contains("collector.toml"),
        "{body}"
    );

    home.configure("http://127.0.0.1:1");
    assert_eq!(schedule(true).await.unwrap().status(), 204);
    assert_eq!(status().await["scheduled"], true);
    assert_eq!(schedule(false).await.unwrap().status(), 204);
    assert_eq!(status().await["scheduled"], false);

    child.kill().unwrap();
    child.wait().unwrap();
}

/// `script` gives the binary a terminal, so it asks instead of failing.
#[tokio::test]
async fn the_first_run_in_a_terminal_asks_and_saves_the_answers() {
    let home = Home::new("ask");
    home.claude_reply("m1", 1);
    let hub = hub(ResponseTemplate::new(200).set_body_json(json!({"accepted": 1}))).await;
    let bin = env!("CARGO_BIN_EXE_llm-hub-collector");
    let mut cmd = home.command_for("script");
    if cfg!(target_os = "macos") {
        cmd.args(["-q", "/dev/null", bin]);
    } else {
        cmd.args(["-qec", bin, "/dev/null"]);
    }
    let answers = format!("{}\nsk-hub-1\nlaptop\n", hub.uri());
    let out = tokio::task::spawn_blocking(move || {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(answers.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        drop(stdin);
        out
    })
    .await
    .unwrap();
    let text = String::from_utf8_lossy(&out.stdout);
    assert!(text.contains("Hub URL"), "{text}");
    assert_eq!(sent_ids(&hub).await, [vec!["m1"]], "{text}");
    let path = home.0.join(".config/llm-hub/collector.toml");
    let saved = std::fs::read_to_string(&path).unwrap();
    assert!(saved.contains(r#"machine_name = "laptop""#), "{saved}");
    let mode = std::fs::metadata(&path).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o600, "the file holds a key");
}
