//! All ratatui rendering. One entry `draw(frame, state)` builds the whole
//! layout: tab bar, body for the active view, status line, optional modal.

use crate::app::{
    ALL_VIEWS, AppMode, AppState, AuthInputKind, ConfigSection, DeleteConfirmModal, FormField,
    FormMode, FormState, Modal, PROVIDER_TOOLBAR, PROVIDER_TOOLBAR_GAP, ProviderAction,
    ProviderFormModal, ProviderModeInput, QUOTA_TOOLBAR, QuotaField, QuotaFormModal,
    TestProviderModal, TestState, View,
};
use chrono::{Local, TimeZone};
use hub_api::{AuthPayload, QuotaMetricDto, QuotaMetricState, QuotaStatusListDto, StatusResponse};
use ratatui::Frame;
use ratatui::layout::{Alignment, Constraint, Direction, Layout, Rect};
use ratatui::style::{Color, Modifier, Style};
use ratatui::text::{Line, Span};
use ratatui::widgets::{Block, Borders, Cell, Clear, Paragraph, Row, Table, Tabs, Wrap};

pub fn draw(f: &mut Frame, state: &AppState) {
    if state.mode == AppMode::Login {
        draw_login(f, f.area(), &state.login);
        return;
    }
    let chunks = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(3),
            Constraint::Min(0),
            Constraint::Length(2),
        ])
        .split(f.area());

    draw_tabs(f, chunks[0], state);
    match state.view {
        View::Status => draw_status(f, chunks[1], state.status.as_ref(), state.quota.as_ref()),
        View::Config => draw_config(f, chunks[1], state),
        View::Requests => draw_requests(f, chunks[1], state),
        View::Usage => crate::views::usage::draw(f, chunks[1], &state.usage),
        View::Account => crate::views::account::draw(f, chunks[1], &state.account),
    }
    draw_status_line(f, chunks[2], state);

    match &state.modal {
        Modal::None => {}
        Modal::TestProvider(m) => draw_test_modal(f, m),
        Modal::ProviderForm(m) => draw_form_modal(f, m),
        Modal::DeleteConfirm(m) => draw_delete_confirm_modal(f, m),
        Modal::Help => draw_help_modal(f),
        Modal::QuotaForm(m) => draw_quota_form_modal(f, m),
    }
}

fn draw_tabs(f: &mut Frame, area: Rect, state: &AppState) {
    let titles: Vec<Line> = ALL_VIEWS
        .iter()
        .enumerate()
        .map(|(i, v)| Line::from(format!(" {} {} ", i + 1, v.label())))
        .collect();
    let active = ALL_VIEWS.iter().position(|v| *v == state.view).unwrap_or(0);
    let block = Block::default()
        .borders(Borders::ALL)
        .title(" llm-hub admin ");
    let tabs = Tabs::new(titles)
        .block(block)
        .select(active)
        .highlight_style(
            Style::default()
                .fg(Color::Black)
                .bg(Color::Yellow)
                .add_modifier(Modifier::BOLD),
        );
    f.render_widget(tabs, area);
}

// ---- Status view ----

fn draw_status(
    f: &mut Frame,
    area: Rect,
    status: Option<&Result<StatusResponse, String>>,
    quota: Option<&Result<QuotaStatusListDto, String>>,
) {
    let halves = Layout::default()
        .direction(Direction::Vertical)
        .constraints([Constraint::Percentage(60), Constraint::Percentage(40)])
        .split(area);

    draw_status_panel(f, halves[0], status);
    draw_quota_panel(f, halves[1], quota);
}

fn draw_status_panel(f: &mut Frame, area: Rect, status: Option<&Result<StatusResponse, String>>) {
    let block = Block::default().borders(Borders::ALL).title(" Status ");
    let inner = block.inner(area);
    f.render_widget(block, area);

    let lines = match status {
        None => vec![Line::from("loading…")],
        Some(Err(e)) => vec![Line::from(Span::styled(
            format!("error: {e}"),
            Style::default().fg(Color::Red),
        ))],
        Some(Ok(s)) => {
            let started = format_ms(s.started_at_ms);
            let affinity_line = if s.affinity.enabled {
                format!(
                    "Affinity: enabled ({} headers + body fallback)",
                    s.affinity.headers.len()
                )
            } else {
                "Affinity: disabled (round-robin)".to_string()
            };
            let mut v = vec![
                Line::from(format!("Started:        {started}")),
                Line::from(format!(
                    "Uptime:         {}",
                    format_uptime(s.uptime_seconds)
                )),
                Line::from(format!("Total requests: {}", s.total_requests)),
                Line::from(affinity_line),
                Line::from(""),
                Line::from(Span::styled(
                    "By provider — where requests were routed",
                    Style::default().add_modifier(Modifier::BOLD),
                )),
            ];
            if s.requests_by_provider.is_empty() {
                v.push(Line::from("  (no requests yet)"));
            } else {
                for (k, n) in &s.requests_by_provider {
                    v.push(Line::from(format!("  {k:<16} {n}")));
                }
            }
            v.push(Line::from(""));
            v.push(Line::from(Span::styled(
                "By status — current/final request result",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            if s.requests_by_status.is_empty() {
                v.push(Line::from("  (no requests yet)"));
            } else {
                for (k, n) in &s.requests_by_status {
                    v.push(Line::from(format!("  {k:<16} {n}")));
                }
            }
            v.push(Line::from(""));
            let translation_line = if s.translations_completed + s.translations_failed > 0 {
                let by_dir: Vec<String> = s
                    .translation_directions
                    .iter()
                    .map(|(k, count)| format!("{} {count}", xform_short_label(k)))
                    .collect();
                format!(
                    "Translation — API format conversions: {} completed | {} failed | {}",
                    s.translations_completed,
                    s.translations_failed,
                    by_dir.join(", ")
                )
            } else {
                "Translation: none yet".to_string()
            };
            v.push(Line::from(translation_line));
            v
        }
    };
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn format_uptime(seconds: u64) -> String {
    const MINUTE: u64 = 60;
    const HOUR: u64 = 60 * MINUTE;
    const DAY: u64 = 24 * HOUR;

    let days = seconds / DAY;
    let hours = (seconds % DAY) / HOUR;
    let minutes = (seconds % HOUR) / MINUTE;
    let secs = seconds % MINUTE;

    if days > 0 {
        format!("{days}d {hours}h {minutes}m {secs}s")
    } else if hours > 0 {
        format!("{hours}h {minutes}m {secs}s")
    } else if minutes > 0 {
        format!("{minutes}m {secs}s")
    } else {
        format!("{secs}s")
    }
}

// ---- Quota panel ----

fn draw_quota_panel(f: &mut Frame, area: Rect, quota: Option<&Result<QuotaStatusListDto, String>>) {
    let block = Block::default()
        .title(" Quota Usage ")
        .borders(Borders::ALL);
    let inner = block.inner(area);
    f.render_widget(block, area);

    let quotas = match quota {
        Some(Ok(q)) => &q.quotas,
        Some(Err(e)) => {
            let p = Paragraph::new(format!("error: {e}")).style(Style::default().fg(Color::Red));
            f.render_widget(p, inner);
            return;
        }
        None => {
            f.render_widget(
                Paragraph::new("loading…").style(Style::default().fg(Color::DarkGray)),
                inner,
            );
            return;
        }
    };

    if quotas.is_empty() {
        f.render_widget(
            Paragraph::new("(no quotas configured)").style(Style::default().fg(Color::DarkGray)),
            inner,
        );
        return;
    }

    let mut lines: Vec<Line> = Vec::new();
    for q in quotas {
        lines.push(Line::from(Span::styled(
            format!(
                "{}  ({})  resets in {}",
                q.provider,
                q.window,
                fmt_duration_ms(q.window_resets_in_ms)
            ),
            Style::default().add_modifier(Modifier::BOLD),
        )));
        push_metric_line(&mut lines, "req    ", &q.requests);
        push_metric_line(&mut lines, "in_tok ", &q.input_tokens);
        push_metric_line(&mut lines, "out_tok", &q.output_tokens);
        lines.push(Line::from(""));
    }
    f.render_widget(Paragraph::new(lines), inner);
}

fn push_metric_line(out: &mut Vec<Line<'static>>, label: &str, m: &QuotaMetricDto) {
    if matches!(m.state, QuotaMetricState::Unconfigured) {
        return;
    }
    let bar = bar_string(m.pct);
    let color = match m.state {
        QuotaMetricState::Ok => Color::Green,
        QuotaMetricState::Warn => Color::Yellow,
        QuotaMetricState::Rejecting => Color::Red,
        QuotaMetricState::Unconfigured => Color::DarkGray,
    };
    let max_str = m.max.map(|n| n.to_string()).unwrap_or_else(|| "—".into());
    out.push(Line::from(vec![
        Span::raw(format!("  {} ", label)),
        Span::styled(bar, Style::default().fg(color)),
        Span::raw(format!(" {}% ({}/{})", m.pct, m.used, max_str)),
    ]));
}

fn bar_string(pct: u8) -> String {
    let filled = (pct as usize).min(100) / 5; // 20-char bar
    let empty = 20 - filled;
    "\u{2588}".repeat(filled) + &"\u{2591}".repeat(empty)
}

fn fmt_duration_ms(ms: u64) -> String {
    let secs = ms / 1000;
    if secs >= 3600 {
        format!("{}h{}m", secs / 3600, (secs % 3600) / 60)
    } else if secs >= 60 {
        format!("{}m{}s", secs / 60, secs % 60)
    } else {
        format!("{secs}s")
    }
}

// ---- Config view (with section tabs) ----

fn config_hint_height(inner: Rect) -> u16 {
    if inner.height >= 8 { 1 } else { 0 }
}

/// Where a config section draws inside the Config tab's `area`: below the
/// section tabs, above the hint. Shared with the mouse hit tests.
pub fn config_content_area(area: Rect) -> Rect {
    let inner = Block::default().borders(Borders::ALL).inner(area);
    let height = inner.height.saturating_sub(1 + config_hint_height(inner));
    Rect::new(inner.x, inner.y + 1, inner.width, height)
}

/// Rows above a section's table: summary, toolbar if it has one, blank line.
fn rows_above_table(section: ConfigSection) -> u16 {
    if section == ConfigSection::Models {
        2
    } else {
        3
    }
}

/// A section's toolbar inside `content`; no height when it has or draws none.
pub fn config_toolbar_area(section: ConfigSection, content: Rect) -> Rect {
    let height = match section {
        ConfigSection::Credentials | ConfigSection::Quotas => {
            content.height.saturating_sub(1).min(1)
        }
        ConfigSection::Models | ConfigSection::Settings => 0,
    };
    Rect::new(content.x, content.y + 1, content.width, height)
}

fn config_footer_height(section: ConfigSection, content: Rect, rows: usize) -> u16 {
    if content.height >= rows_above_table(section) + 3 && rows > 0 {
        1
    } else {
        0
    }
}

/// A section's table (header row first) inside `content`.
pub fn config_table_area(section: ConfigSection, content: Rect, rows: usize) -> Rect {
    let above = rows_above_table(section);
    let used = above + config_footer_height(section, content, rows);
    let height = content.height.saturating_sub(used);
    Rect::new(content.x, content.y + above, content.width, height)
}

/// Index of the first row drawn in the open section's table: where it was last
/// scrolled to, moved just enough to show the selection and a full page.
pub fn config_first_row(state: &AppState, table: Rect) -> usize {
    let (selected, rows) = state.config_rows();
    let visible = table.height.saturating_sub(1).max(1) as usize; // minus header row
    state
        .config_scroll
        .clamp((selected + 1).saturating_sub(visible), selected)
        .min(rows.saturating_sub(visible))
}

const AFFINITY_LABEL: &str = "  Status:     ";
const AFFINITY_GAP: &str = "    ";
const AFFINITY_TOGGLE: &str = "[e] Toggle";
/// Line of the Settings section holding the affinity status and its toggle.
const AFFINITY_LINE: u16 = 4;

fn affinity_status(cfg: &hub_api::ConfigPayload) -> &'static str {
    if cfg.affinity.enabled {
        "enabled"
    } else {
        "disabled"
    }
}

/// The affinity toggle of the Settings section inside `content`; empty when it
/// does not fit, because the line then wraps.
pub fn settings_toggle_area(content: Rect, cfg: &hub_api::ConfigPayload) -> Rect {
    let before = (AFFINITY_LABEL.len() + affinity_status(cfg).len() + AFFINITY_GAP.len()) as u16;
    let width = AFFINITY_TOGGLE.len() as u16;
    if content.width < before + width || content.height <= AFFINITY_LINE {
        return Rect::default();
    }
    Rect::new(content.x + before, content.y + AFFINITY_LINE, width, 1)
}

fn draw_config(f: &mut Frame, area: Rect, state: &AppState) {
    let block = Block::default().borders(Borders::ALL).title(" Config ");
    let inner = block.inner(area);
    f.render_widget(block, area);

    if inner.height == 0 {
        return;
    }

    // Row 0 = section tabs; row 1 = separator; row 2+ = section content.
    let tabs_area = Rect::new(inner.x, inner.y, inner.width, 1);
    draw_config_section_tabs(f, tabs_area, state.config_section);

    let content_area = config_content_area(area);
    if content_area.height == 0 {
        return;
    }

    match state.config_section {
        ConfigSection::Credentials => draw_credentials_content(f, content_area, state),
        ConfigSection::Models => draw_models_content(f, content_area, state),
        ConfigSection::Quotas => draw_quotas_content(f, content_area, state),
        ConfigSection::Settings => draw_settings_content(f, content_area, state),
    }

    if config_hint_height(inner) > 0 {
        let hint_area = Rect::new(inner.x, inner.y + inner.height - 1, inner.width, 1);
        draw_config_hint(
            f,
            hint_area,
            "←/→ section · ↑/↓ select · Enter/e edit · a add · d delete · ? help".into(),
        );
    }
}

fn draw_config_section_tabs(f: &mut Frame, area: Rect, active: ConfigSection) {
    let titles: Vec<Line> = ConfigSection::ALL
        .iter()
        .map(|s| Line::from(format!(" {} ", s.label())))
        .collect();
    let active_idx = ConfigSection::ALL
        .iter()
        .position(|&s| s == active)
        .unwrap_or(0);
    let tabs = Tabs::new(titles).select(active_idx).highlight_style(
        Style::default()
            .fg(Color::Black)
            .bg(Color::Cyan)
            .add_modifier(Modifier::BOLD),
    );
    f.render_widget(tabs, area);
}

fn draw_config_toolbar(f: &mut Frame, area: Rect, actions: &[ProviderAction]) {
    let mut spans: Vec<Span> = Vec::new();
    for (i, action) in actions.iter().enumerate() {
        if i > 0 {
            spans.push(Span::raw(PROVIDER_TOOLBAR_GAP));
        }
        spans.push(Span::styled(
            action.label(),
            Style::default()
                .fg(Color::Black)
                .bg(Color::Cyan)
                .add_modifier(Modifier::BOLD),
        ));
    }
    f.render_widget(Paragraph::new(Line::from(spans)), area);
}

fn draw_config_hint(f: &mut Frame, area: Rect, text: String) {
    f.render_widget(
        Paragraph::new(text).style(Style::default().fg(Color::DarkGray)),
        area,
    );
}

fn credential_summary(cfg: &hub_api::ConfigPayload) -> String {
    let mut oauth = 0usize;
    let mut api_key = 0usize;
    let mut bearer = 0usize;

    for credential in &cfg.credentials {
        match credential.auth {
            AuthPayload::AnthropicOAuth { .. } | AuthPayload::OpenAiOAuth { .. } => oauth += 1,
            AuthPayload::ApiKey { .. } => api_key += 1,
            AuthPayload::Bearer { .. } => bearer += 1,
        }
    }

    let mut parts = vec![format!("Credentials: {} total", cfg.credentials.len())];
    if oauth > 0 {
        parts.push(format!("{} OAuth", oauth));
    }
    if api_key > 0 {
        parts.push(format!("{} API key", api_key));
    }
    if bearer > 0 {
        parts.push(format!("{} Bearer", bearer));
    }
    parts.join(" · ")
}

fn credential_detail_label(auth: &AuthPayload) -> Option<String> {
    match auth {
        AuthPayload::ApiKey { value } => Some(format!("API key: {}", redact(value))),
        AuthPayload::Bearer { value } => Some(format!("Bearer: {}", redact(value))),
        _ => None,
    }
}

fn selected_credential_footer(state: &AppState, cfg: &hub_api::ConfigPayload) -> Option<String> {
    let credential = cfg.credentials.get(state.credentials_selected)?;
    let mut parts = vec![
        format!("Selected: {}", credential.name),
        credential.kind.clone(),
    ];
    if let Some(auth) = credential_detail_label(&credential.auth) {
        parts.push(auth);
    }
    if let Some(url) = credential
        .anthropic_base_url
        .as_deref()
        .or(credential.openai_base_url.as_deref())
        .filter(|s| !s.is_empty())
    {
        parts.push(url.to_string());
    }
    parts.push("[t] test".into());
    Some(parts.join(" · "))
}

fn models_summary(cfg: &hub_api::ConfigPayload) -> String {
    format!(
        "Models: {} entries · exact names first, then wildcards top to bottom · read-only (edit in the web UI)",
        cfg.models.len()
    )
}

/// `credential/model` per target, plus any thinking level and forced format.
fn target_label(t: &hub_api::ModelTargetPayload) -> String {
    let mut label = format!("{}/{}", t.credential, t.model);
    if let Some(level) = t.thinking_level.as_deref().filter(|l| !l.is_empty()) {
        let force = if t.thinking_force { "!" } else { "" };
        label.push_str(&format!(" [{level}{force}]"));
    }
    if let Some(format) = t.format.as_deref() {
        label.push_str(&format!(" ({format})"));
    }
    label
}

fn selected_model_footer(state: &AppState, cfg: &hub_api::ConfigPayload) -> Option<String> {
    let entry = cfg.models.get(state.models_selected)?;
    let targets: Vec<String> = entry.targets.iter().map(target_label).collect();
    Some(format!(
        "Selected: {} · {} · {}",
        entry.name,
        strategy_label(&entry.strategy),
        targets.join(" → ")
    ))
}

fn format_count(value: u64) -> String {
    let s = value.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    for (i, ch) in s.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    out.chars().rev().collect()
}

fn format_optional_count(value: Option<u64>) -> String {
    value.map(format_count).unwrap_or_else(|| "—".into())
}

fn quota_summary(cfg: &hub_api::ConfigPayload) -> String {
    let request_limits = cfg
        .quota
        .iter()
        .filter(|q| q.max_requests.is_some())
        .count();
    let token_limits = cfg
        .quota
        .iter()
        .filter(|q| q.max_input_tokens.is_some() || q.max_output_tokens.is_some())
        .count();
    format!(
        "Quotas: {} rules · {} request limits · {} token limits",
        cfg.quota.len(),
        request_limits,
        token_limits
    )
}

fn selected_quota_footer(state: &AppState, cfg: &hub_api::ConfigPayload) -> Option<String> {
    let quota = cfg.quota.get(state.quota_selected)?;
    let mut parts = vec![
        format!("Selected: {}", quota.provider),
        format!("{} window", quota.window),
    ];
    if let Some(max_requests) = quota.max_requests {
        parts.push(format!("{} req", format_count(max_requests)));
    }
    if let Some(max_input_tokens) = quota.max_input_tokens {
        parts.push(format!("{} input tok", format_count(max_input_tokens)));
    }
    if let Some(max_output_tokens) = quota.max_output_tokens {
        parts.push(format!("{} output tok", format_count(max_output_tokens)));
    }
    parts.push(format!("warn {}%", quota.warn_pct));
    Some(parts.join(" · "))
}

// ---- Credentials section (content-only, no outer Block) ----

fn draw_credentials_content(f: &mut Frame, area: Rect, state: &AppState) {
    if area.height == 0 {
        return;
    }

    let cfg = match &state.config {
        None => return draw_message(f, area, "Loading config…"),
        Some(Err(e)) => return draw_error(f, area, e),
        Some(Ok(c)) => c,
    };

    let summary_area = Rect::new(area.x, area.y, area.width, 1);
    f.render_widget(Paragraph::new(credential_summary(cfg)), summary_area);

    if area.height < 2 {
        return;
    }
    draw_config_toolbar(
        f,
        config_toolbar_area(ConfigSection::Credentials, area),
        PROVIDER_TOOLBAR,
    );

    if area.height < 4 {
        return;
    }
    let (section, count) = (ConfigSection::Credentials, cfg.credentials.len());
    let footer_height = config_footer_height(section, area, count);
    let table_area = config_table_area(section, area, count);

    if cfg.credentials.is_empty() {
        return draw_message(
            f,
            table_area,
            "No credentials configured. Press [a] to add your first credential.",
        );
    }

    let header = Row::new(vec![
        Cell::from("Name"),
        Cell::from("Kind"),
        Cell::from("Mode"),
        Cell::from("Auth"),
        Cell::from("Base URL"),
    ])
    .style(Style::default().add_modifier(Modifier::BOLD));

    let rows: Vec<Row> = cfg
        .credentials
        .iter()
        .enumerate()
        .skip(config_first_row(state, table_area))
        .map(|(i, p)| {
            let mode = ProviderModeInput::from_payload(p.mode.as_deref(), p.enabled);
            let style = if i == state.credentials_selected {
                Style::default().fg(Color::Black).bg(Color::Yellow)
            } else {
                match mode {
                    // Parked is dimmer than serving but not as dead as off:
                    // its account usage is still being polled.
                    ProviderModeInput::Enabled => Style::default(),
                    ProviderModeInput::Monitor => Style::default().fg(Color::Cyan),
                    ProviderModeInput::Disabled => Style::default().fg(Color::DarkGray),
                }
            };
            Row::new(vec![
                Cell::from(p.name.clone()),
                Cell::from(p.kind.clone()),
                Cell::from(mode.label()),
                Cell::from(auth_summary(&p.auth)),
                Cell::from(
                    p.anthropic_base_url
                        .as_deref()
                        .or(p.openai_base_url.as_deref())
                        .unwrap_or_default()
                        .to_string(),
                ),
            ])
            .style(style)
        })
        .collect();

    let widths = [
        Constraint::Length(20),
        Constraint::Length(14),
        Constraint::Length(8),
        Constraint::Length(28),
        Constraint::Min(20),
    ];
    let table = Table::new(rows, widths).header(header);
    f.render_widget(table, table_area);

    if footer_height > 0
        && let Some(footer) = selected_credential_footer(state, cfg)
    {
        let footer_area = Rect::new(area.x, area.y + area.height - 1, area.width, 1);
        draw_config_hint(f, footer_area, footer);
    }
}

// ---- Models section (read-only) ----

fn draw_models_content(f: &mut Frame, area: Rect, state: &AppState) {
    if area.height == 0 {
        return;
    }

    let cfg = match &state.config {
        None => return draw_message(f, area, "Loading config…"),
        Some(Err(e)) => return draw_error(f, area, e),
        Some(Ok(c)) => c,
    };

    let summary_area = Rect::new(area.x, area.y, area.width, 1);
    f.render_widget(Paragraph::new(models_summary(cfg)), summary_area);

    if area.height < 3 {
        return;
    }
    let (section, count) = (ConfigSection::Models, cfg.models.len());
    let footer_height = config_footer_height(section, area, count);
    let table_area = config_table_area(section, area, count);

    if cfg.models.is_empty() {
        return draw_message(
            f,
            table_area,
            "No models configured. Add model entries in the web UI.",
        );
    }

    let header = Row::new(vec![
        Cell::from("#"),
        Cell::from("Model"),
        Cell::from("Strategy"),
        Cell::from("Targets"),
    ])
    .style(Style::default().add_modifier(Modifier::BOLD));

    let rows: Vec<Row> = cfg
        .models
        .iter()
        .enumerate()
        .skip(config_first_row(state, table_area))
        .map(|(i, m)| {
            let style = if i == state.models_selected {
                Style::default().fg(Color::Black).bg(Color::Yellow)
            } else {
                Style::default()
            };
            let targets: Vec<String> = m.targets.iter().map(target_label).collect();
            Row::new(vec![
                Cell::from(format!("{}", i + 1)),
                Cell::from(m.name.clone()),
                Cell::from(strategy_label(&m.strategy)),
                Cell::from(targets.join(", ")),
            ])
            .style(style)
        })
        .collect();

    let widths = [
        Constraint::Length(4),
        Constraint::Length(24),
        Constraint::Length(12),
        Constraint::Min(20),
    ];
    let table = Table::new(rows, widths).header(header);
    f.render_widget(table, table_area);

    if footer_height > 0
        && let Some(footer) = selected_model_footer(state, cfg)
    {
        let footer_area = Rect::new(area.x, area.y + area.height - 1, area.width, 1);
        draw_config_hint(f, footer_area, footer);
    }
}

// ---- Quotas section ----

fn draw_quotas_content(f: &mut Frame, area: Rect, state: &AppState) {
    if area.height == 0 {
        return;
    }

    let cfg = match &state.config {
        None => return draw_message(f, area, "Loading config…"),
        Some(Err(e)) => return draw_error(f, area, e),
        Some(Ok(c)) => c,
    };

    let summary_area = Rect::new(area.x, area.y, area.width, 1);
    f.render_widget(Paragraph::new(quota_summary(cfg)), summary_area);

    if area.height < 2 {
        return;
    }
    draw_config_toolbar(
        f,
        config_toolbar_area(ConfigSection::Quotas, area),
        QUOTA_TOOLBAR,
    );

    if area.height < 4 {
        return;
    }
    let (section, count) = (ConfigSection::Quotas, cfg.quota.len());
    let footer_height = config_footer_height(section, area, count);
    let table_area = config_table_area(section, area, count);

    if cfg.quota.is_empty() {
        return draw_message(
            f,
            table_area,
            "No quota rules configured. Press [a] to add one.",
        );
    }

    let header = Row::new(vec![
        Cell::from("#"),
        Cell::from("Provider"),
        Cell::from("Window"),
        Cell::from("Requests"),
        Cell::from("Input Tok"),
        Cell::from("Output Tok"),
        Cell::from("Warn"),
    ])
    .style(Style::default().add_modifier(Modifier::BOLD));

    let rows: Vec<Row> = cfg
        .quota
        .iter()
        .enumerate()
        .skip(config_first_row(state, table_area))
        .map(|(i, q)| {
            let style = if i == state.quota_selected {
                Style::default().fg(Color::Black).bg(Color::Yellow)
            } else {
                Style::default()
            };
            Row::new(vec![
                Cell::from(format!("{}", i + 1)),
                Cell::from(q.provider.clone()),
                Cell::from(q.window.clone()),
                Cell::from(format_optional_count(q.max_requests)),
                Cell::from(format_optional_count(q.max_input_tokens)),
                Cell::from(format_optional_count(q.max_output_tokens)),
                Cell::from(format!("{}%", q.warn_pct)),
            ])
            .style(style)
        })
        .collect();

    let widths = [
        Constraint::Length(4),
        Constraint::Length(16),
        Constraint::Length(12),
        Constraint::Length(12),
        Constraint::Length(14),
        Constraint::Length(14),
        Constraint::Min(6),
    ];
    let table = Table::new(rows, widths).header(header);
    f.render_widget(table, table_area);

    if footer_height > 0
        && let Some(footer) = selected_quota_footer(state, cfg)
    {
        let footer_area = Rect::new(area.x, area.y + area.height - 1, area.width, 1);
        draw_config_hint(f, footer_area, footer);
    }
}

// ---- Settings section ----

fn draw_settings_content(f: &mut Frame, area: Rect, state: &AppState) {
    let cfg = match &state.config {
        None => return draw_message(f, area, "Loading config…"),
        Some(Err(e)) => return draw_error(f, area, e),
        Some(Ok(c)) => c,
    };

    let headers_str = if cfg.affinity.headers.is_empty() {
        "—".to_string()
    } else {
        cfg.affinity.headers.join(", ")
    };

    let lines = vec![
        Line::from(Span::styled(
            "Runtime",
            Style::default().add_modifier(Modifier::BOLD),
        )),
        Line::from(vec![
            Span::styled(
                "  Port:       ",
                Style::default().add_modifier(Modifier::BOLD),
            ),
            Span::raw(cfg.port.to_string()),
        ]),
        Line::from(""),
        Line::from(Span::styled(
            "Affinity",
            Style::default().add_modifier(Modifier::BOLD),
        )),
        Line::from(vec![
            Span::styled(
                AFFINITY_LABEL,
                Style::default().add_modifier(Modifier::BOLD),
            ),
            Span::raw(affinity_status(cfg)),
            Span::raw(AFFINITY_GAP),
            Span::styled(
                AFFINITY_TOGGLE,
                Style::default()
                    .fg(Color::Black)
                    .bg(Color::Cyan)
                    .add_modifier(Modifier::BOLD),
            ),
        ]),
        Line::from(vec![
            Span::styled(
                "  Headers:    ",
                Style::default().add_modifier(Modifier::BOLD),
            ),
            Span::raw(headers_str),
        ]),
    ];
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), area);
}

// ---- Requests view ----

/// The requests table (header row first) inside the Requests tab's `area`:
/// everything within the border but the pagination footer.
pub fn requests_table_area(area: Rect) -> Rect {
    let inner = Block::default().borders(Borders::ALL).inner(area);
    Rect {
        height: inner.height.saturating_sub(1),
        ..inner
    }
}

/// Index of the first request drawn in `table`: the scroll offset, but never
/// past the last full page.
pub fn requests_first_row(reqs: &crate::app::RequestsPaneState, table: Rect) -> usize {
    let visible = table.height.saturating_sub(1) as usize; // minus header row
    reqs.scroll_offset
        .min(reqs.items.len().saturating_sub(visible))
}

fn draw_requests(f: &mut Frame, area: Rect, state: &AppState) {
    let reqs = &state.requests;

    // Reserve 1 row at the bottom for the pagination footer.
    let outer = Block::default()
        .borders(Borders::ALL)
        .title(" Recent requests ");
    let inner = outer.inner(area);
    f.render_widget(outer, area);

    if reqs.loading && reqs.items.is_empty() {
        return draw_message(f, inner, "loading…");
    }
    if let Some(e) = &reqs.last_error {
        return draw_error(f, inner, e);
    }
    if reqs.items.is_empty() {
        return draw_message(f, inner, "(no requests recorded yet)");
    }

    // Split inner into table area (all but last row) and footer (1 row).
    let table_area = requests_table_area(area);
    if table_area.height == 0 {
        return;
    }
    let footer_area = Rect {
        y: inner.y + table_area.height,
        height: 1,
        ..inner
    };

    draw_requests_table(f, table_area, reqs);
    draw_requests_footer(f, footer_area, reqs);
}

fn draw_requests_table(f: &mut Frame, area: Rect, reqs: &crate::app::RequestsPaneState) {
    let header = Row::new(vec![
        Cell::from("started"),
        Cell::from("provider"),
        Cell::from("model"),
        Cell::from("xform"),
        Cell::from("status"),
        Cell::from("in"),
        Cell::from("out"),
        Cell::from("cost"),
    ])
    .style(Style::default().add_modifier(Modifier::BOLD));

    let visible_height = area.height.saturating_sub(1) as usize; // minus header row
    let scroll_offset = requests_first_row(reqs, area);

    let rows: Vec<Row> = reqs
        .items
        .iter()
        .enumerate()
        .skip(scroll_offset)
        .take(visible_height)
        .map(|(i, item)| {
            let style = if i == reqs.selected {
                Style::default().fg(Color::Black).bg(Color::Yellow)
            } else {
                Style::default()
            };
            let xform = match item.translation_direction.as_deref() {
                None => "\u{2014}".to_string(), // —
                Some("anthropic\u{2192}openai") => "A\u{2192}O".to_string(),
                Some("openai\u{2192}anthropic") => "O\u{2192}A".to_string(),
                Some(other) => other.chars().next().unwrap_or('?').to_string(),
            };
            Row::new(vec![
                Cell::from(format_ms(item.started_at_ms)),
                Cell::from(item.provider.clone()),
                Cell::from(trunc(&item.model, 24)),
                Cell::from(xform),
                Cell::from(item.status.clone()),
                Cell::from(opt_num(item.input_tokens)),
                Cell::from(opt_num(item.output_tokens)),
                Cell::from(
                    item.cost_usd
                        .map(|c| format!("${c:.4}"))
                        .unwrap_or_default(),
                ),
            ])
            .style(style)
        })
        .collect();

    let widths = [
        Constraint::Length(19),
        Constraint::Length(10),
        Constraint::Length(24),
        Constraint::Length(4),
        Constraint::Length(10),
        Constraint::Length(8),
        Constraint::Length(8),
        Constraint::Length(10),
    ];
    let table = Table::new(rows, widths).header(header);
    f.render_widget(table, area);
}

fn draw_requests_footer(f: &mut Frame, area: Rect, reqs: &crate::app::RequestsPaneState) {
    let loaded = reqs.items.len();
    let total = reqs.total_count as usize;
    let from = if loaded == 0 { 0 } else { 1 };
    let to = loaded;
    let more = if reqs.has_more() {
        " │ ↓/PgDn=more"
    } else {
        ""
    };
    let label = if total == 0 {
        "no requests".to_string()
    } else {
        format!("Showing {from}–{to} of {total}{more}")
    };
    let footer = Paragraph::new(Span::styled(
        label,
        Style::default().add_modifier(Modifier::DIM),
    ));
    f.render_widget(footer, area);
}

// ---- Login ----

fn draw_login(f: &mut Frame, area: Rect, form: &crate::app::LoginForm) {
    use crate::app::LoginField;
    let rect = centered_rect(60, 50, area);
    f.render_widget(Clear, rect);
    let field = |label: &str, value: String, which: LoginField| {
        let focused = form.focus == which;
        let style = if focused {
            Style::default()
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default()
        };
        let cursor = if focused { "▏" } else { "" };
        Line::from(vec![
            Span::styled(format!("{label:<10}"), style),
            Span::raw(format!("{value}{cursor}")),
        ])
    };
    let mut lines = vec![
        Line::from(""),
        field("Server", form.server_url.clone(), LoginField::ServerUrl),
        field("Username", form.username.clone(), LoginField::Username),
        field(
            "Password",
            "•".repeat(form.password.chars().count()),
            LoginField::Password,
        ),
        Line::from(""),
    ];
    if let Some(err) = &form.error {
        lines.push(Line::from(Span::styled(
            err.clone(),
            Style::default().fg(Color::Red),
        )));
    }
    lines.push(Line::from(Span::styled(
        "Enter sign in · Tab next field · Esc quit",
        Style::default().fg(Color::DarkGray),
    )));
    let block = Block::default()
        .title(" Sign in to llm-hub ")
        .borders(Borders::ALL);
    f.render_widget(Paragraph::new(lines).block(block), rect);
}

#[cfg(test)]
mod login_render_tests {
    use super::*;
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;

    #[test]
    fn login_screen_masks_the_password() {
        let mut state = AppState::new();
        state.mode = AppMode::Login;
        state.login = crate::app::LoginForm::new("http://127.0.0.1:8787".into());
        state.login.username = "admin".into();
        state.login.password = "hunter22".into();
        let mut term = Terminal::new(TestBackend::new(80, 24)).unwrap();
        term.draw(|f| draw(f, &state)).unwrap();
        let text: String = term
            .backend()
            .buffer()
            .content()
            .iter()
            .map(|c| c.symbol())
            .collect();
        assert!(text.contains("Sign in to llm-hub"));
        assert!(text.contains("admin"));
        assert!(text.contains("••••••••"));
        assert!(!text.contains("hunter22"));
    }
}

// ---- Status line ----

fn draw_status_line(f: &mut Frame, area: Rect, state: &AppState) {
    // One line: the area is a border plus a single row.
    let mut spans = vec![Span::styled(
        "[?] Help",
        Style::default()
            .fg(Color::Cyan)
            .add_modifier(Modifier::BOLD),
    )];
    // The message goes first: it is the news, and a long line is cut off.
    if let Some(msg) = &state.flash {
        spans.push(Span::raw("  "));
        let colour = if state.flash_failed {
            Color::LightRed
        } else {
            Color::LightGreen
        };
        spans.push(Span::styled(msg.clone(), Style::default().fg(colour)));
    }
    match state.mode {
        AppMode::Connected | AppMode::Login => {}
        AppMode::ProxyRequired => {
            spans.push(Span::raw("  "));
            spans.push(Span::styled(
                "⚠ Proxy required — config lives in the hub",
                Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
            ));
        }
    }
    let p = Paragraph::new(Line::from(spans))
        .alignment(Alignment::Left)
        .block(Block::default().borders(Borders::TOP));
    f.render_widget(p, area);
}

// ---- Modals ----

fn draw_test_modal(f: &mut Frame, m: &TestProviderModal) {
    let area = centered_rect(60, 30, f.area());
    f.render_widget(Clear, area);
    let block = Block::default()
        .borders(Borders::ALL)
        .title(format!(" Test '{}' ", m.credential_name));
    let inner = block.inner(area);
    f.render_widget(block, area);

    let mut lines = vec![
        Line::from(format!("Model:  {}", m.model_input)),
        Line::from(""),
    ];
    match &m.state {
        TestState::Editing => lines.push(Line::from("Enter: send  Esc: cancel")),
        TestState::InFlight => lines.push(Line::from(Span::styled(
            "sending…",
            Style::default().fg(Color::Yellow),
        ))),
        TestState::Done(r) => {
            let color = if r.success { Color::Green } else { Color::Red };
            lines.push(Line::from(Span::styled(
                format!(
                    "{} • status={} • latency={}ms",
                    if r.success { "OK" } else { "FAIL" },
                    r.status_code
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| "-".into()),
                    r.latency_ms
                ),
                Style::default().fg(color),
            )));
            if let Some(err) = &r.error {
                lines.push(Line::from(Span::styled(
                    format!("error: {err}"),
                    Style::default().fg(Color::Red),
                )));
            }
            lines.push(Line::from(""));
            lines.push(Line::from("Esc: close"));
        }
        TestState::Failed(e) => {
            lines.push(Line::from(Span::styled(
                format!("transport error: {e}"),
                Style::default().fg(Color::Red),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from("Esc: close"));
        }
    }
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn centered_rect(percent_x: u16, percent_y: u16, r: Rect) -> Rect {
    let popup_layout = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Percentage((100 - percent_y) / 2),
            Constraint::Percentage(percent_y),
            Constraint::Percentage((100 - percent_y) / 2),
        ])
        .split(r);

    Layout::default()
        .direction(Direction::Horizontal)
        .constraints([
            Constraint::Percentage((100 - percent_x) / 2),
            Constraint::Percentage(percent_x),
            Constraint::Percentage((100 - percent_x) / 2),
        ])
        .split(popup_layout[1])[1]
}

// ---- helpers ----

fn draw_message(f: &mut Frame, area: Rect, msg: &str) {
    f.render_widget(
        Paragraph::new(msg).style(Style::default().fg(Color::DarkGray)),
        area,
    );
}

fn draw_error(f: &mut Frame, area: Rect, err: &str) {
    f.render_widget(
        Paragraph::new(format!("error: {err}"))
            .style(Style::default().fg(Color::Red))
            .wrap(Wrap { trim: false }),
        area,
    );
}

fn auth_summary(a: &AuthPayload) -> String {
    match a {
        AuthPayload::ApiKey { value } => format!("api_key: {}", redact(value)),
        AuthPayload::Bearer { value } => format!("bearer: {}", redact(value)),
        AuthPayload::AnthropicOAuth { .. } => "anthropic_oauth".into(),
        AuthPayload::OpenAiOAuth { .. } => "openai_oauth".into(),
    }
}

/// Shows only enough of a secret to recognise it: nothing below 16
/// characters, otherwise at most 3/8 of it and never more than 8 + 4.
fn redact(s: &str) -> String {
    if s.is_empty() {
        return "<empty>".into();
    }
    let len = s.chars().count();
    if len < 16 {
        return "*".repeat(len);
    }
    let prefix: String = s.chars().take((len / 4).min(8)).collect();
    let suffix: String = s.chars().skip(len - (len / 8).min(4)).collect();
    format!("{prefix}…{suffix}")
}

fn format_ms(ms: i64) -> String {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| "-".into())
}

fn opt_num(n: Option<i64>) -> String {
    n.map(|x| x.to_string()).unwrap_or_default()
}

fn trunc(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let kept: String = s.chars().take(max - 1).collect();
        format!("{kept}…")
    }
}

fn xform_short_label(dir: &str) -> &str {
    match dir {
        "anthropic→openai" => "Anthropic→OpenAI",
        "openai→anthropic" => "OpenAI→Anthropic",
        _ => "unknown direction",
    }
}

fn draw_form_modal(f: &mut Frame, m: &ProviderFormModal) {
    let area = centered_rect(70, 60, f.area());
    f.render_widget(Clear, area);
    let title = match &m.mode {
        FormMode::Add => " Add credential ".to_string(),
        FormMode::Edit { original_name, .. } => format!(" Edit credential: {original_name} "),
    };
    let block = Block::default().borders(Borders::ALL).title(title);
    let inner = block.inner(area);
    f.render_widget(block, area);

    let mut lines: Vec<Line> = Vec::new();

    if let Some(err) = &m.error {
        lines.push(Line::from(Span::styled(
            format!("⚠ {err}"),
            Style::default().fg(Color::Red),
        )));
        lines.push(Line::from(""));
    }

    let row = |field: FormField, label: &str, value: String| {
        let marker = if m.focused == field { "▶ " } else { "  " };
        let style = if m.focused == field {
            Style::default()
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default()
        };
        Line::from(vec![
            Span::styled(format!("{marker}{label:<18}"), style),
            Span::raw(value),
        ])
    };

    lines.push(row(FormField::Name, "Name:", show_or_placeholder(&m.name)));
    lines.push(row(
        FormField::Kind,
        "Kind:",
        format!("< {} >    [←/→ to cycle]", m.kind.label()),
    ));
    lines.push(row(
        FormField::AnthropicBaseUrl,
        "Anthropic URL:",
        show_or_placeholder(&m.anthropic_base_url),
    ));
    lines.push(row(
        FormField::OpenaiBaseUrl,
        "OpenAI URL:",
        show_or_placeholder(&m.openai_base_url),
    ));
    if m.kind != crate::app::ProviderKind::Codex {
        lines.push(row(
            FormField::FormatMode,
            "Format Mode:",
            format!("< {} >    [←/→ to cycle]", m.format_mode.label()),
        ));
    }
    if m.kind == crate::app::ProviderKind::Minimax {
        lines.push(row(
            FormField::ThinkingMode,
            "Thinking Mode:",
            format!("< {} >    [←/→ to cycle]", m.thinking_mode.label()),
        ));
    }
    if m.kind == crate::app::ProviderKind::Kimi {
        lines.push(row(
            FormField::SanitizeEmptyTools,
            "Sanitize empty tools:",
            format!(
                "< {} >    [←/→ to toggle]",
                if m.sanitize_empty_tools { "on" } else { "off" }
            ),
        ));
    }
    lines.push(row(
        FormField::AuthKind,
        "Auth Kind:",
        format!("< {} >    [←/→ to cycle]", m.auth_kind.label()),
    ));
    if matches!(m.auth_kind, AuthInputKind::ApiKey | AuthInputKind::Bearer) {
        let masked = "*".repeat(m.auth_value.chars().count().min(40));
        let display = if m.auth_value.is_empty() {
            "<empty>".into()
        } else {
            masked
        };
        lines.push(row(FormField::AuthValue, "Auth Value:", display));
    }
    lines.push(row(
        FormField::Mode,
        "Mode:",
        format!(
            "< {} >  ({})    [←/→ to cycle]",
            m.provider_mode.label(),
            m.provider_mode.description()
        ),
    ));
    lines.push(Line::from(""));
    lines.push(row(FormField::Save, "[ Save ]", "(Enter to submit)".into()));
    lines.push(Line::from(""));

    match &m.state {
        FormState::Editing => {
            lines.push(Line::from(Span::styled(
                "↑/↓: move  ←/→: cycle  Enter on Save: submit  Esc: cancel",
                Style::default().fg(Color::DarkGray),
            )));
        }
        FormState::Saving => {
            lines.push(Line::from(Span::styled(
                "saving…",
                Style::default().fg(Color::Yellow),
            )));
        }
        FormState::OAuthAwaitingCode {
            authorization_url,
            user_code: Some(user_code),
            ..
        } => {
            lines.push(Line::from(Span::styled(
                "1. Open this page (your browser should have opened it):",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(Span::styled(
                authorization_url.clone(),
                Style::default().fg(Color::Cyan),
            )));
            lines.push(Line::from(Span::styled(
                "   (click anywhere in this modal to re-open, or copy the URL above)",
                Style::default().fg(Color::DarkGray),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "2. Sign in with your Meta account and enter this code:",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(Span::styled(
                format!("   {user_code}"),
                Style::default()
                    .fg(Color::Yellow)
                    .add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "3. After you approve, press Enter here.",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from("Enter: check approval  Esc: cancel"));
        }
        FormState::OAuthAwaitingCode {
            authorization_url,
            code_input,
            ..
        } => {
            lines.push(Line::from(Span::styled(
                "1. Your browser should have opened automatically.",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(Span::styled(
                authorization_url.clone(),
                Style::default().fg(Color::Cyan),
            )));
            lines.push(Line::from(Span::styled(
                "   (click anywhere in this modal to re-open, or copy the URL above)",
                Style::default().fg(Color::DarkGray),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from(Span::styled(
                "2. After authorising, Anthropic shows a `code#state` value.",
                Style::default().add_modifier(Modifier::BOLD),
            )));
            lines.push(Line::from(
                "   Paste it here (the whole thing or just the `code` part — both work):",
            ));
            lines.push(Line::from(format!(
                "   code: {}",
                if code_input.is_empty() {
                    "<paste here>".into()
                } else {
                    code_input.clone()
                }
            )));
            lines.push(Line::from(""));
            lines.push(Line::from("Enter: exchange  Esc: cancel"));
        }
        FormState::OAuthExchanging => {
            lines.push(Line::from(Span::styled(
                "exchanging code for token…",
                Style::default().fg(Color::Yellow),
            )));
        }
        FormState::Failed(e) => {
            lines.push(Line::from(Span::styled(
                format!("error: {e}"),
                Style::default().fg(Color::Red),
            )));
            lines.push(Line::from(""));
            lines.push(Line::from("Enter on Save: retry  Esc: close"));
        }
    }

    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn show_or_placeholder(s: &str) -> String {
    if s.is_empty() {
        "<empty>".into()
    } else {
        s.into()
    }
}

fn draw_delete_confirm_modal(f: &mut Frame, m: &DeleteConfirmModal) {
    let area = centered_rect(60, 40, f.area());
    f.render_widget(Clear, area);
    let block = Block::default()
        .borders(Borders::ALL)
        .title(format!(" Delete credential: {} ", m.credential_name));
    let inner = block.inner(area);
    f.render_widget(block, area);

    let mut lines: Vec<Line> = Vec::new();
    if m.blocking_refs.is_empty() {
        lines.push(Line::from(format!(
            "Delete credential '{}'?",
            m.credential_name
        )));
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "[y] yes   [n / Esc] no",
            Style::default().add_modifier(Modifier::BOLD),
        )));
    } else {
        lines.push(Line::from(Span::styled(
            format!(
                "Cannot delete '{}' — still referenced by:",
                m.credential_name
            ),
            Style::default().fg(Color::Red),
        )));
        for r in &m.blocking_refs {
            lines.push(Line::from(format!("  • {r}")));
        }
        lines.push(Line::from(""));
        lines.push(Line::from(
            "Remove those model targets (web UI) and quota rules first.",
        ));
        lines.push(Line::from(""));
        lines.push(Line::from(Span::styled(
            "[Esc] close",
            Style::default().add_modifier(Modifier::BOLD),
        )));
    }
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn draw_help_modal(f: &mut Frame) {
    let area = centered_rect(60, 75, f.area());
    f.render_widget(Clear, area);
    let block = Block::default()
        .borders(Borders::ALL)
        .title(" Help — keyboard & mouse ");
    let inner = block.inner(area);
    f.render_widget(block, area);

    let bold = Style::default().add_modifier(Modifier::BOLD);
    let dim = Style::default().fg(Color::DarkGray);

    let lines = vec![
        Line::from(Span::styled("Global", bold)),
        Line::from("  1 / 2 / 3 / 4 / 5     switch tab"),
        Line::from("  Esc                   back to status (dashboard)"),
        Line::from("  r                     refresh current view"),
        Line::from("  L (Status tab)        sign out"),
        Line::from("  ?                     toggle this help"),
        Line::from("  q / Ctrl+C            quit"),
        Line::from(""),
        Line::from(Span::styled("Config tab", bold)),
        Line::from(
            "  ← / →                switch section (Credentials / Models / Quotas / Settings)",
        ),
        Line::from("  ↑ / ↓ / j / k         move selection"),
        Line::from("  a                     add credential"),
        Line::from("  e / Enter             edit selected"),
        Line::from("  d                     delete selected"),
        Line::from("  t                     test selected"),
        Line::from(Span::styled("  (or click the toolbar buttons)", dim)),
        Line::from(""),
        Line::from(Span::styled("Status tab metrics", bold)),
        Line::from("  By provider       Counts requests by backend/provider name."),
        Line::from("  By status         Counts requests by lifecycle state."),
        Line::from("                    completed = finished successfully"),
        Line::from("                    errored   = failed"),
        Line::from("                    started   = still running or not finalized yet"),
        Line::from("  Translation       Counts API format conversions."),
        Line::from(
            "                    Anthropic→OpenAI means the proxy received Anthropic-style input",
        ),
        Line::from("                    and converted it for an OpenAI-style backend."),
        Line::from(""),
        Line::from(Span::styled("Requests tab", bold)),
        Line::from("  r                     refresh requests"),
        Line::from("  ↑ / ↓ / j / k         move selection"),
        Line::from("  PgUp / PgDn           scroll page"),
        Line::from("  Home / End            jump to start / end"),
        Line::from("  scroll wheel          scroll table"),
        Line::from(""),
        Line::from(Span::styled("Usage tab", bold)),
        Line::from("  1 / 2 / 3 / 4         range presets (Today / 7d / 30d / All)"),
        Line::from("  ↑ / ↓                 scroll model table"),
        Line::from("  Esc                   back to status (dashboard)"),
        Line::from(""),
        Line::from(Span::styled("Mouse", bold)),
        Line::from("  click tab             switch view"),
        Line::from("  click section tab      switch config section"),
        Line::from("  click row             select the row"),
        Line::from("  click button          run action"),
        Line::from("  scroll wheel          scroll / move selection"),
        Line::from("  click OAuth modal     re-open authorization URL"),
        Line::from(""),
        Line::from(Span::styled("[?] / [Esc] close help", bold)),
    ];
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

fn strategy_label(s: &hub_api::RoutingStrategyPayload) -> &'static str {
    match s {
        hub_api::RoutingStrategyPayload::Failover => "failover",
        hub_api::RoutingStrategyPayload::RoundRobin => "round_robin",
    }
}

// ---- Quota form modal ----

fn draw_quota_form_modal(f: &mut Frame, m: &QuotaFormModal) {
    let area = centered_rect(65, 55, f.area());
    f.render_widget(Clear, area);
    let title = match &m.mode {
        FormMode::Add => " Add quota rule ".to_string(),
        FormMode::Edit { .. } => " Edit quota rule ".to_string(),
    };
    let block = Block::default().borders(Borders::ALL).title(title);
    let inner = block.inner(area);
    f.render_widget(block, area);

    let mut lines: Vec<Line> = Vec::new();

    if let Some(err) = &m.error {
        lines.push(Line::from(Span::styled(
            format!("\u{26a0} {err}"),
            Style::default().fg(Color::Red),
        )));
        lines.push(Line::from(""));
    }

    let row = |field: QuotaField, label: &str, value: String| {
        let marker = if m.focused == field {
            "\u{25b6} "
        } else {
            "  "
        };
        let style = if m.focused == field {
            Style::default()
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default()
        };
        Line::from(vec![
            Span::styled(format!("{marker}{label:<20}"), style),
            Span::raw(value),
        ])
    };

    lines.push(row(
        QuotaField::Provider,
        "Provider:",
        show_or_placeholder(&m.provider),
    ));
    lines.push(row(
        QuotaField::Window,
        "Window:",
        show_or_placeholder(&m.window),
    ));
    lines.push(row(
        QuotaField::MaxRequests,
        "Max Requests:",
        show_or_placeholder(&m.max_requests),
    ));
    lines.push(row(
        QuotaField::MaxInputTokens,
        "Max Input Tokens:",
        show_or_placeholder(&m.max_input_tokens),
    ));
    lines.push(row(
        QuotaField::MaxOutputTokens,
        "Max Output Tokens:",
        show_or_placeholder(&m.max_output_tokens),
    ));
    lines.push(row(
        QuotaField::WarnPct,
        "Warn %:",
        show_or_placeholder(&m.warn_pct),
    ));
    lines.push(Line::from(""));
    lines.push(row(
        QuotaField::Save,
        "[ Save ]",
        "(Enter to submit)".into(),
    ));
    lines.push(Line::from(""));
    lines.push(Line::from(Span::styled(
        "↑/↓: move  Enter on Save: submit  Esc: cancel",
        Style::default().fg(Color::DarkGray),
    )));
    f.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::{AppState, Modal};
    use hub_api::{
        AffinityPayload, AffinityStatus, AuthPayload, ConfigPayload, CredentialPayload,
        ModelEntryPayload, ModelTargetPayload, QuotaPayload, RouterSettingsPayload,
        RoutingStrategyPayload, StatusResponse,
    };
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;
    use std::collections::BTreeMap;

    fn render_state(state: &AppState, width: u16, height: u16) -> String {
        let backend = TestBackend::new(width, height);
        let mut terminal = Terminal::new(backend).expect("test backend should initialize");
        terminal
            .draw(|frame| draw(frame, state))
            .expect("draw should succeed");
        terminal
            .backend()
            .buffer()
            .content()
            .iter()
            .map(|cell| cell.symbol())
            .collect::<String>()
    }

    fn sample_status() -> StatusResponse {
        let mut by_provider = BTreeMap::new();
        by_provider.insert("router".to_string(), 42);
        let mut by_status = BTreeMap::new();
        by_status.insert("completed".to_string(), 40);
        by_status.insert("errored".to_string(), 1);
        by_status.insert("started".to_string(), 1);
        let mut translation_directions = BTreeMap::new();
        translation_directions.insert("anthropic→openai".to_string(), 7);

        StatusResponse {
            started_at_ms: 1_700_000_000_000,
            uptime_seconds: 60,
            total_requests: 42,
            requests_by_provider: by_provider,
            requests_by_status: by_status,
            affinity: AffinityStatus {
                enabled: true,
                headers: vec!["authorization".to_string()],
            },
            translations_completed: 7,
            translations_failed: 0,
            translation_directions,
            managed_by_container: false,
        }
    }

    fn empty_config() -> ConfigPayload {
        ConfigPayload {
            port: 8787,
            credentials: vec![],
            models: vec![],
            quota: vec![],
            affinity: AffinityPayload {
                enabled: true,
                headers: vec!["x-session-id".into(), "anthropic-conversation-id".into()],
            },
            router: RouterSettingsPayload::default(),
        }
    }

    fn config_state(config: ConfigPayload) -> AppState {
        let mut state = AppState::new();
        state.view = View::Config;
        state.mode = AppMode::Connected;
        state.config = Some(Ok(config));
        state
    }

    #[test]
    fn config_credentials_empty_state_suggests_add_action() {
        let state = config_state(empty_config());

        let rendered = render_state(&state, 120, 28);

        assert!(
            rendered.contains("No credentials configured. Press [a] to add your first credential.")
        );
        assert!(rendered.contains("[a] Add"));
    }

    #[test]
    fn config_credentials_render_summary_readable_headers_and_selected_footer() {
        let mut config = empty_config();
        config.credentials = vec![
            CredentialPayload {
                name: "anthropic".into(),
                kind: "anthropic".into(),
                mode: None,
                enabled: true,
                auth: AuthPayload::AnthropicOAuth {
                    access_token: "access".into(),
                    refresh_token: "refresh".into(),
                    expires_at_ms: 9_999,
                },
                anthropic_base_url: Some("https://api.anthropic.com".into()),
                openai_base_url: None,
                thinking_mode: None,
                format_mode: None,
                max_concurrent: None,
                sanitize_empty_tools: None,
                display_name: None,
            },
            CredentialPayload {
                name: "openai".into(),
                kind: "openai".into(),
                mode: None,
                enabled: true,
                auth: AuthPayload::ApiKey {
                    value: "sk-test-secret-value".into(),
                },
                anthropic_base_url: None,
                openai_base_url: Some("https://api.openai.com/v1".into()),
                thinking_mode: None,
                format_mode: None,
                max_concurrent: None,
                sanitize_empty_tools: None,
                display_name: None,
            },
        ];
        let mut state = config_state(config);
        state.credentials_selected = 0;

        let rendered = render_state(&state, 140, 30);

        assert!(rendered.contains("Credentials: 2 total"));
        assert!(rendered.contains("1 OAuth"));
        assert!(rendered.contains("1 API key"));
        assert!(rendered.contains("Name"));
        assert!(rendered.contains("Kind"));
        assert!(rendered.contains("Auth"));
        assert!(rendered.contains("Base URL"));
        assert!(rendered.contains("OAuth"));
        assert!(rendered.contains("Selected: anthropic"));
        assert!(rendered.contains("[t] test"));

        state.credentials_selected = 1;
        let rendered = render_state(&state, 140, 30);
        assert!(rendered.contains("API key:"));
    }

    #[test]
    fn config_credentials_show_a_mode_column() {
        let mut config = empty_config();
        config.credentials = vec![
            CredentialPayload {
                name: "parked".into(),
                kind: "anthropic".into(),
                mode: Some("monitor".into()),
                enabled: false,
                auth: AuthPayload::ApiKey { value: "k".into() },
                anthropic_base_url: Some("https://api.anthropic.com".into()),
                openai_base_url: None,
                thinking_mode: None,
                format_mode: None,
                max_concurrent: None,
                sanitize_empty_tools: None,
                display_name: None,
            },
            CredentialPayload {
                name: "live".into(),
                kind: "zai".into(),
                mode: Some("enabled".into()),
                enabled: true,
                auth: AuthPayload::ApiKey { value: "k".into() },
                anthropic_base_url: Some("https://api.z.ai/api/anthropic".into()),
                openai_base_url: None,
                thinking_mode: None,
                format_mode: None,
                max_concurrent: None,
                sanitize_empty_tools: None,
                display_name: None,
            },
        ];
        let mut state = config_state(config);
        state.credentials_selected = 1;

        let rendered = render_state(&state, 140, 30);

        assert!(rendered.contains("Mode"), "the table needs a Mode header");
        assert!(
            rendered.contains("monitor"),
            "a parked provider must be distinguishable from a disabled one, got: {rendered}"
        );
    }

    #[test]
    fn config_models_empty_state_points_at_the_web_ui() {
        let mut state = config_state(empty_config());
        state.config_section = ConfigSection::Models;

        let rendered = render_state(&state, 140, 28);

        assert!(rendered.contains("Models: 0 entries"));
        assert!(rendered.contains("No models configured. Add model entries in the web UI."));
        assert!(
            !rendered.contains("[a] Add"),
            "the models list is read-only"
        );
    }

    #[test]
    fn config_models_renders_entries_targets_and_selected_footer() {
        let target = |credential: &str, model: &str| ModelTargetPayload {
            credential: credential.into(),
            model: model.into(),
            thinking_level: None,
            thinking_force: false,
            format: None,
        };
        let mut config = empty_config();
        config.models = vec![
            ModelEntryPayload {
                name: "smart".into(),
                strategy: RoutingStrategyPayload::RoundRobin,
                targets: vec![
                    ModelTargetPayload {
                        thinking_level: Some("high".into()),
                        thinking_force: true,
                        format: Some("openai".into()),
                        ..target("zai", "glm-5")
                    },
                    target("anthropic", "claude-sonnet-4"),
                ],
            },
            ModelEntryPayload {
                name: "*".into(),
                strategy: RoutingStrategyPayload::Failover,
                targets: vec![target("anthropic", "*")],
            },
        ];
        let mut state = config_state(config);
        state.config_section = ConfigSection::Models;
        state.models_selected = 0;

        let rendered = render_state(&state, 180, 30);

        assert!(rendered.contains("Models: 2 entries"));
        assert!(rendered.contains("read-only"));
        assert!(rendered.contains("Strategy"));
        assert!(rendered.contains("Targets"));
        assert!(rendered.contains("round_robin"));
        assert!(rendered.contains("zai/glm-5 [high!] (openai)"));
        assert!(rendered.contains("anthropic/*"));
        assert!(rendered.contains("Selected: smart · round_robin"));
    }

    #[test]
    fn config_quotas_empty_state_suggests_add_action() {
        let mut state = config_state(empty_config());
        state.config_section = ConfigSection::Quotas;

        let rendered = render_state(&state, 120, 28);

        assert!(rendered.contains("Quotas: 0 rules"));
        assert!(rendered.contains("No quota rules configured. Press [a] to add one."));
        assert!(rendered.contains("[a] Add"));
    }

    #[test]
    fn config_quotas_render_summary_readable_numbers_percent_and_selected_footer() {
        let mut config = empty_config();
        config.quota = vec![QuotaPayload {
            provider: "anthropic".into(),
            window: "1d".into(),
            max_requests: Some(1_000),
            max_input_tokens: Some(2_000_000),
            max_output_tokens: None,
            warn_pct: 80,
        }];
        let mut state = config_state(config);
        state.config_section = ConfigSection::Quotas;
        state.quota_selected = 0;

        let rendered = render_state(&state, 140, 30);

        assert!(rendered.contains("Quotas: 1 rules"));
        assert!(rendered.contains("1 request limits"));
        assert!(rendered.contains("1 token limits"));
        assert!(rendered.contains("Provider"));
        assert!(rendered.contains("Requests"));
        assert!(rendered.contains("Input Tok"));
        assert!(rendered.contains("Output Tok"));
        assert!(rendered.contains("1,000"));
        assert!(rendered.contains("2,000,000"));
        assert!(rendered.contains("80%"));
        assert!(rendered.contains("Selected: anthropic"));
        assert!(rendered.contains("1d window"));
        assert!(rendered.contains("warn 80%"));
    }

    #[test]
    fn config_settings_renders_grouped_runtime_and_affinity_sections() {
        let mut config = empty_config();
        config.affinity.headers = vec![];
        let mut state = config_state(config);
        state.config_section = ConfigSection::Settings;

        let rendered = render_state(&state, 120, 28);

        assert!(rendered.contains("Runtime"));
        assert!(rendered.contains("Port:"));
        assert!(
            !rendered.contains("Proxy DB"),
            "DB paths live on the server now"
        );
        assert!(!rendered.contains("Pricing DB"));
        assert!(rendered.contains("Affinity"));
        assert!(rendered.contains("Status:"));
        assert!(rendered.contains("[e] Toggle"));
        assert!(rendered.contains("Headers:"));
        assert!(rendered.contains("—"));
    }

    #[test]
    fn config_tab_renders_navigation_hint_when_space_allows() {
        let state = config_state(empty_config());

        let rendered = render_state(&state, 120, 28);

        assert!(rendered.contains("←/→ section"));
        assert!(rendered.contains("↑/↓ select"));
        assert!(rendered.contains("Enter/e edit"));
    }

    #[test]
    fn format_uptime_uses_compact_human_readable_units() {
        assert_eq!(format_uptime(45), "45s");
        assert_eq!(format_uptime(3 * 60 + 12), "3m 12s");
        assert_eq!(format_uptime(4 * 60 * 60 + 8 * 60 + 30), "4h 8m 30s");
        assert_eq!(
            format_uptime(2 * 24 * 60 * 60 + 3 * 60 * 60 + 15 * 60 + 4),
            "2d 3h 15m 4s"
        );
    }

    #[test]
    fn status_view_renders_human_readable_uptime() {
        let mut status = sample_status();
        status.uptime_seconds = 72_080;
        let mut state = AppState::new();
        state.status = Some(Ok(status));

        let rendered = render_state(&state, 160, 48);

        assert!(rendered.contains("Uptime:         20h 1m 20s"));
        assert!(!rendered.contains("Uptime:         72080 s"));
    }

    #[test]
    fn status_view_explains_metric_sections_inline() {
        let mut state = AppState::new();
        state.status = Some(Ok(sample_status()));

        let rendered = render_state(&state, 160, 48);

        assert!(rendered.contains("By provider — where requests were routed"));
        assert!(rendered.contains("By status — current/final request result"));
        assert!(rendered.contains("Translation — API format conversions:"));
    }

    #[test]
    fn status_view_uses_readable_translation_direction_labels() {
        let mut state = AppState::new();
        state.status = Some(Ok(sample_status()));

        let rendered = render_state(&state, 160, 48);

        assert!(rendered.contains("Anthropic→OpenAI 7"));
        assert!(!rendered.contains("A→O 7"));
    }

    #[test]
    fn help_modal_explains_status_metrics() {
        let mut state = AppState::new();
        state.modal = Modal::Help;

        let rendered = render_state(&state, 160, 48);

        assert!(rendered.contains("Status tab metrics"));
        assert!(rendered.contains("By provider"));
        assert!(rendered.contains("Counts requests by backend/provider name."));
        assert!(rendered.contains("completed = finished successfully"));
        assert!(
            rendered.contains("Anthropic→OpenAI means the proxy received Anthropic-style input")
        );
    }

    #[test]
    fn provider_form_help_mentions_arrow_navigation_not_tab() {
        let mut state = AppState::new();
        state.modal = Modal::ProviderForm(crate::app::ProviderFormModal::new_for_add());

        let output = render_state(&state, 120, 30);

        assert!(output.contains("move"));
        assert!(output.contains("←/→: cycle"));
        assert!(output.contains("Enter on Save: submit"));
        assert!(!output.contains("Tab/Shift+Tab: move"));
    }

    #[test]
    fn provider_form_shows_the_mode_cycle() {
        let mut state = AppState::new();
        let mut modal = crate::app::ProviderFormModal::new_for_add();
        modal.provider_mode = crate::app::ProviderModeInput::Monitor;
        state.modal = Modal::ProviderForm(modal);

        let output = render_state(&state, 120, 30);

        assert!(output.contains("Mode:"));
        assert!(output.contains("< monitor >"));
        assert!(
            output.contains("never called"),
            "the row must say what monitor mode does, got: {output}"
        );
    }

    #[test]
    fn provider_form_shows_both_anthropic_and_openai_url_fields() {
        let mut state = AppState::new();
        let mut modal = crate::app::ProviderFormModal::new_for_add();
        modal.anthropic_base_url = "https://api.anthropic.com".into();
        modal.openai_base_url = "https://api.openai.com/v1".into();
        state.modal = Modal::ProviderForm(modal);

        let output = render_state(&state, 120, 30);

        assert!(output.contains("Anthropic URL:"));
        assert!(output.contains("https://api.anthropic.com"));
        assert!(output.contains("OpenAI URL:"));
        assert!(output.contains("https://api.openai.com/v1"));
    }

    #[test]
    fn muse_device_login_shows_the_code_to_enter() {
        let mut state = AppState::new();
        let mut modal = crate::app::ProviderFormModal::new_for_add();
        modal.kind = crate::app::ProviderKind::Muse;
        modal.auth_kind = crate::app::AuthInputKind::LoginMuse;
        modal.state = crate::app::FormState::OAuthAwaitingCode {
            authorization_url: "https://auth.meta.com/oauth/device/".into(),
            state_id: "s1".into(),
            code_input: String::new(),
            user_code: Some("ABCD-EFGH".into()),
        };
        state.modal = Modal::ProviderForm(modal);

        let output = render_state(&state, 120, 40);

        assert!(output.contains("https://auth.meta.com/oauth/device/"));
        assert!(output.contains("ABCD-EFGH"));
        assert!(output.contains("Enter: check approval"));
        assert!(!output.contains("<paste here>"));
    }

    #[test]
    fn credential_form_has_no_per_model_fields() {
        let mut state = AppState::new();
        let mut modal = crate::app::ProviderFormModal::new_for_add();
        modal.kind = crate::app::ProviderKind::OpencodeGo;
        state.modal = Modal::ProviderForm(modal);

        let output = render_state(&state, 120, 30);

        assert!(output.contains("Add credential"));
        assert!(!output.contains("Model Formats:"));
        assert!(!output.contains("Thinking:"));
    }

    #[test]
    fn quota_form_renders_save_row_and_arrow_help() {
        let mut state = AppState::new();
        state.modal = Modal::QuotaForm(crate::app::QuotaFormModal::new_for_add());

        let output = render_state(&state, 120, 30);

        assert!(output.contains("[ Save ]"));
        assert!(output.contains("move"));
        assert!(output.contains("Enter on Save: submit"));
        assert!(!output.contains("s: submit"));
        assert!(!output.contains("Tab/Shift+Tab: move"));
    }

    /// Text of the row holding `needle`, whitespace collapsed, borders dropped.
    fn row_with(state: &AppState, width: u16, height: u16, needle: &str) -> String {
        let text: Vec<char> = render_state(state, width, height).chars().collect();
        let rows: Vec<String> = text
            .chunks(width as usize)
            .map(|r| r.iter().collect::<String>().replace('│', " "))
            .map(|r| r.split_whitespace().collect::<Vec<_>>().join(" "))
            .collect();
        rows.iter()
            .find(|r| r.contains(needle))
            .unwrap_or_else(|| panic!("{needle:?} not in {rows:#?}"))
            .clone()
    }

    fn cell_fg(state: &AppState, symbol: &str) -> Color {
        let mut term = Terminal::new(TestBackend::new(120, 40)).unwrap();
        term.draw(|f| draw(f, state)).unwrap();
        let buf = term.backend().buffer();
        buf.content()
            .iter()
            .find(|c| c.symbol() == symbol)
            .unwrap_or_else(|| panic!("{symbol:?} is not on screen"))
            .fg
    }

    #[test]
    fn status_before_and_after_a_failed_load() {
        let mut state = AppState::new();
        let loading = render_state(&state, 120, 30);
        assert_eq!(loading.matches("loading…").count(), 2, "status and quota");
        state.status = Some(Err("upstream 503: starting".into()));
        assert_eq!(
            row_with(&state, 120, 30, "error:"),
            "error: upstream 503: starting"
        );
    }

    #[test]
    fn a_fresh_hub_shows_no_requests_and_no_translations() {
        let mut state = AppState::new();
        let mut status = sample_status();
        status.requests_by_provider.clear();
        status.requests_by_status.clear();
        status.translations_completed = 0;
        status.affinity.enabled = false;
        state.status = Some(Ok(status));
        let text = render_state(&state, 120, 40);
        assert_eq!(text.matches("(no requests yet)").count(), 2);
        assert!(text.contains("Translation: none yet"));
        assert!(text.contains("Affinity: disabled (round-robin)"));
    }

    #[test]
    fn translation_directions_are_named_and_unknown_ones_marked() {
        assert_eq!(xform_short_label("openai→anthropic"), "OpenAI→Anthropic");
        assert_eq!(xform_short_label("x→y"), "unknown direction");
    }

    fn metric(used: u64, max: Option<u64>, pct: u8, state: QuotaMetricState) -> QuotaMetricDto {
        QuotaMetricDto {
            used,
            max,
            pct,
            state,
        }
    }

    fn quota_status(requests: QuotaMetricDto, resets_in_ms: u64) -> AppState {
        let mut state = AppState::new();
        let off = metric(0, None, 0, QuotaMetricState::Unconfigured);
        state.quota = Some(Ok(QuotaStatusListDto {
            quotas: vec![hub_api::QuotaStatusDto {
                provider: "zai".into(),
                window: "5h".into(),
                window_resets_in_ms: resets_in_ms,
                requests,
                input_tokens: off.clone(),
                output_tokens: off,
            }],
        }));
        state
    }

    #[test]
    fn quota_panel_draws_only_configured_limits() {
        let state = quota_status(
            metric(42, Some(100), 42, QuotaMetricState::Ok),
            (2 * 3600 + 5 * 60) * 1000,
        );
        assert_eq!(
            row_with(&state, 120, 40, "resets in"),
            "zai (5h) resets in 2h5m"
        );
        assert_eq!(
            row_with(&state, 120, 40, "req "),
            "req ████████░░░░░░░░░░░░ 42% (42/100)"
        );
        let text = render_state(&state, 120, 40);
        assert!(!text.contains("in_tok") && !text.contains("out_tok"));
    }

    #[test]
    fn quota_bar_colour_follows_the_limit_state() {
        for (metric_state, color) in [
            (QuotaMetricState::Ok, Color::Green),
            (QuotaMetricState::Warn, Color::Yellow),
            (QuotaMetricState::Rejecting, Color::Red),
        ] {
            let state = quota_status(metric(1, None, 100, metric_state), 0);
            assert_eq!(cell_fg(&state, "█"), color, "{metric_state:?}");
        }
    }

    #[test]
    fn quota_panel_empty_error_and_short_resets() {
        let mut state = AppState::new();
        state.quota = Some(Ok(QuotaStatusListDto { quotas: vec![] }));
        assert!(render_state(&state, 120, 30).contains("(no quotas configured)"));
        state.quota = Some(Err("upstream 500: q".into()));
        assert!(render_state(&state, 120, 30).contains("error: upstream 500: q"));
        assert_eq!(fmt_duration_ms(125_000), "2m5s");
        assert_eq!(fmt_duration_ms(59_999), "59s");
    }

    #[test]
    fn every_config_section_reports_loading_and_errors() {
        for section in ConfigSection::ALL {
            let mut state = config_state(empty_config());
            state.config_section = *section;
            state.config = None;
            assert!(
                render_state(&state, 120, 28).contains("Loading config…"),
                "{section:?}"
            );
            state.config = Some(Err("upstream 403: no".into()));
            assert!(
                render_state(&state, 120, 28).contains("error: upstream 403: no"),
                "{section:?}"
            );
        }
    }

    /// A tiny window must degrade row by row instead of panicking on a
    /// zero-height area.
    #[test]
    fn config_drops_rows_as_the_window_shrinks() {
        for section in ConfigSection::ALL {
            let mut state = config_state(empty_config());
            state.config_section = *section;
            // 5 rows go to the tab bar and footer, 2 to the config border.
            for height in 5..=8 {
                assert!(!render_state(&state, 120, height).contains("[a] Add"));
            }
        }
        let state = config_state(empty_config());
        assert!(!render_state(&state, 120, 8).contains("Credentials: 0 total"));
        assert!(render_state(&state, 120, 9).contains("Credentials: 0 total"));
        assert!(!render_state(&state, 120, 9).contains("[a] Add"));
        assert!(render_state(&state, 120, 10).contains("[a] Add"));
    }

    #[test]
    fn credentials_table_hides_secrets_and_labels_logins() {
        let mut cfg = empty_config();
        let base = CredentialPayload {
            name: "long".into(),
            kind: "zai".into(),
            mode: Some("disabled".into()),
            enabled: false,
            auth: AuthPayload::Bearer {
                value: "abcdefgh-middle-wxyz".into(),
            },
            anthropic_base_url: None,
            openai_base_url: Some("https://openai.test".into()),
            thinking_mode: None,
            format_mode: None,
            max_concurrent: None,
            sanitize_empty_tools: None,
            display_name: None,
        };
        let tokens = || ("at".to_string(), "rt".to_string());
        let with = |name: &str, auth| CredentialPayload {
            name: name.into(),
            auth,
            ..base.clone()
        };
        let ((a, r), (a2, r2)) = (tokens(), tokens());
        cfg.credentials = vec![
            base.clone(),
            with(
                "short",
                AuthPayload::ApiKey {
                    value: "1234567".into(),
                },
            ),
            with(
                "blank",
                AuthPayload::ApiKey {
                    value: String::new(),
                },
            ),
            with(
                "claude",
                AuthPayload::AnthropicOAuth {
                    access_token: a,
                    refresh_token: r,
                    expires_at_ms: 1,
                },
            ),
            with(
                "gpt",
                AuthPayload::OpenAiOAuth {
                    access_token: a2,
                    refresh_token: r2,
                    expires_at_ms: 1,
                },
            ),
        ];
        let state = config_state(cfg);
        for (name, row) in [
            (
                "long zai",
                "long zai disabled bearer: abcde…yz https://openai.test",
            ),
            (
                "short zai",
                "short zai disabled api_key: ******* https://openai.test",
            ),
            (
                "blank zai",
                "blank zai disabled api_key: <empty> https://openai.test",
            ),
            (
                "claude zai",
                "claude zai disabled anthropic_oauth https://openai.test",
            ),
            (
                "gpt zai",
                "gpt zai disabled openai_oauth https://openai.test",
            ),
        ] {
            assert_eq!(row_with(&state, 120, 28, name), row);
        }
        assert_eq!(
            row_with(&state, 120, 28, "Credentials: "),
            "Credentials: 5 total · 2 OAuth · 2 API key · 1 Bearer"
        );
        assert!(
            row_with(&state, 120, 28, "Selected:").contains("Bearer: abcde…yz"),
            "the footer masks the secret too"
        );
        assert!(!render_state(&state, 120, 28).contains("middle"));
    }

    #[test]
    fn redact_never_shows_most_of_a_secret() {
        let secret: String = ('0'..='z').filter(char::is_ascii_alphanumeric).collect();
        for len in 1..=secret.len() {
            let shown = redact(&secret[..len])
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .count();
            assert!(shown * 2 < len, "{shown} of {len} characters shown");
            assert!(shown <= 12, "{shown} of {len} characters shown");
            if len < 16 {
                assert_eq!(redact(&secret[..len]), "*".repeat(len));
            }
        }
        assert_eq!(redact("ééééééééé"), "*********");
    }

    #[test]
    fn quota_footer_lists_every_limit_and_settings_show_no_headers() {
        let mut cfg = empty_config();
        cfg.affinity = AffinityPayload {
            enabled: false,
            headers: vec![],
        };
        cfg.quota = vec![QuotaPayload {
            provider: "zai".into(),
            window: "1d".into(),
            max_requests: None,
            max_input_tokens: Some(1_500_000),
            max_output_tokens: Some(2_000),
            warn_pct: 75,
        }];
        let mut state = config_state(cfg);
        state.config_section = ConfigSection::Quotas;
        assert_eq!(
            row_with(&state, 120, 28, "Selected:"),
            "Selected: zai · 1d window · 1,500,000 input tok · 2,000 output tok · warn 75%"
        );
        state.config_section = ConfigSection::Settings;
        assert_eq!(row_with(&state, 120, 28, "Headers:"), "Headers: —");
        assert!(row_with(&state, 120, 28, "Status:").contains("disabled"));
    }

    fn request(model: &str, direction: Option<&str>) -> hub_api::RecentRequestItem {
        hub_api::RecentRequestItem {
            id: model.into(),
            started_at_ms: i64::MAX,
            finished_at_ms: None,
            provider: "zai".into(),
            model: model.into(),
            status: "completed".into(),
            input_tokens: Some(120),
            output_tokens: None,
            cache_read_tokens: None,
            cache_creation_tokens: None,
            cost_usd: Some(0.01234),
            error_message: None,
            translation_direction: direction.map(str::to_string),
            user_id: None,
            api_key_id: None,
            upstream_model: None,
        }
    }

    fn requests_state(items: Vec<hub_api::RecentRequestItem>, total_count: u64) -> AppState {
        let mut state = AppState::new();
        state.view = View::Requests;
        state.requests.items = items;
        state.requests.total_count = total_count;
        state
    }

    #[test]
    fn request_rows_show_translation_tokens_and_cost() {
        let state = requests_state(
            vec![
                request("plain", None),
                request("to-openai", Some("anthropic→openai")),
                request("to-anthropic", Some("openai→anthropic")),
                request("strange", Some("zzz")),
                request("a-model-name-longer-than-24-chars", None),
            ],
            5,
        );
        // The timestamp is out of range on purpose: it must render as "-".
        for (model, row) in [
            ("plain", "- zai plain — completed 120 $0.0123"),
            ("to-openai", "- zai to-openai A→O completed 120 $0.0123"),
            (
                "to-anthropic",
                "- zai to-anthropic O→A completed 120 $0.0123",
            ),
            ("strange", "- zai strange z completed 120 $0.0123"),
            (
                "a-model",
                "- zai a-model-name-longer-tha… — completed 120 $0.0123",
            ),
        ] {
            assert_eq!(row_with(&state, 120, 24, model), row);
        }
        assert_eq!(
            row_with(&state, 120, 24, "Showing"),
            "Showing 1–5 of 5",
            "no hint when everything is loaded"
        );
    }

    #[test]
    fn requests_footer_offers_more_only_while_there_is_more() {
        let state = requests_state(vec![request("m", None)], 9);
        let footer = row_with(&state, 120, 24, "Showing");
        assert!(footer.starts_with("Showing 1–1 of 9"), "{footer}");
        assert!(footer.ends_with("↓/PgDn=more"), "{footer}");
        let state = requests_state(vec![request("m", None)], 0);
        assert!(render_state(&state, 120, 24).contains("no requests"));
    }

    #[test]
    fn requests_loading_error_and_empty_states() {
        let mut state = requests_state(vec![], 0);
        assert!(render_state(&state, 120, 24).contains("(no requests recorded yet)"));
        state.requests.loading = true;
        assert!(render_state(&state, 120, 24).contains("loading…"));
        state.requests.loading = false;
        state.requests.last_error = Some("upstream 500: r".into());
        assert!(render_state(&state, 120, 24).contains("error: upstream 500: r"));
    }

    #[test]
    fn login_screen_shows_why_sign_in_failed() {
        let mut state = AppState::new();
        state.mode = AppMode::Login;
        state.login.error = Some("Wrong username or password".into());
        assert!(render_state(&state, 80, 24).contains("Wrong username or password"));
    }

    #[test]
    fn test_modal_tells_the_outcomes_apart() {
        let mut state = AppState::new();
        let mut show = |test_state| {
            state.modal = Modal::TestProvider(TestProviderModal {
                credential_name: "zai".into(),
                model_input: "glm-5".into(),
                state: test_state,
            });
            render_state(&state, 120, 40)
        };
        assert!(show(TestState::Editing).contains("Enter: send  Esc: cancel"));
        assert!(show(TestState::InFlight).contains("sending…"));
        let ok = show(TestState::Done(hub_api::TestProviderResponse {
            success: true,
            status_code: None,
            latency_ms: 87,
            error: None,
        }));
        assert!(ok.contains("OK • status=- • latency=87ms"));
        assert!(!ok.contains("error:"));
        assert!(show(TestState::Failed("offline".into())).contains("transport error: offline"));
    }

    #[test]
    fn credential_form_shows_the_fields_of_its_kind() {
        let mut state = AppState::new();
        let mut show = |kind, auth_kind| {
            let mut m = ProviderFormModal::new_for_add();
            m.kind = kind;
            m.auth_kind = auth_kind;
            m.auth_value = "secret".into();
            m.sanitize_empty_tools = true;
            m.error = Some("name is required".into());
            state.modal = Modal::ProviderForm(m);
            render_state(&state, 120, 50)
        };
        use crate::app::ProviderKind;
        let codex = show(ProviderKind::Codex, AuthInputKind::Bearer);
        assert!(!codex.contains("Format Mode:"));
        assert!(codex.contains("Auth Value:       ******"));
        assert!(!codex.contains("secret"));
        assert!(codex.contains("⚠ name is required"));
        let minimax = show(ProviderKind::Minimax, AuthInputKind::OAuthOpenAi);
        assert!(minimax.contains("Thinking Mode:    < unset >"));
        assert!(minimax.contains("Format Mode:      < both >"));
        assert!(!minimax.contains("Auth Value:"));
        let kimi = show(ProviderKind::Kimi, AuthInputKind::ApiKey);
        assert!(kimi.contains("Sanitize empty tools:< on >"));
    }

    #[test]
    fn credential_form_shows_each_step_of_a_login() {
        let mut state = AppState::new();
        let mut show = |form_state| {
            let mut m = ProviderFormModal::new_for_add();
            m.mode = FormMode::Edit {
                original_index: 0,
                original_name: "claude".into(),
            };
            m.state = form_state;
            state.modal = Modal::ProviderForm(m);
            render_state(&state, 120, 60)
        };
        let awaiting = |code: &str| FormState::OAuthAwaitingCode {
            authorization_url: "https://login.test".into(),
            state_id: "s".into(),
            code_input: code.into(),
            user_code: None,
        };
        let empty = show(awaiting(""));
        assert!(empty.contains("Edit credential: claude"));
        assert!(empty.contains("https://login.test"));
        assert!(empty.contains("code: <paste here>"));
        assert!(show(awaiting("ab#c")).contains("code: ab#c"));
        assert!(show(FormState::Saving).contains("saving…"));
        assert!(show(FormState::OAuthExchanging).contains("exchanging code for token…"));
        let failed = show(FormState::Failed("denied".into()));
        assert!(failed.contains("error: denied"));
        assert!(failed.contains("Enter on Save: retry"));
    }

    #[test]
    fn delete_modal_offers_yes_only_when_nothing_uses_the_credential() {
        let mut state = AppState::new();
        let mut show = |refs: Vec<String>| {
            state.modal = Modal::DeleteConfirm(DeleteConfirmModal {
                credential_index: 0,
                credential_name: "zai".into(),
                blocking_refs: refs,
            });
            render_state(&state, 120, 40)
        };
        let free = show(vec![]);
        assert!(free.contains("Delete credential 'zai'?"));
        assert!(free.contains("[y] yes"));
        let used = show(vec!["quota rule 0".into()]);
        assert!(used.contains("• quota rule 0"));
        assert!(!used.contains("[y] yes"));
    }

    #[test]
    fn quota_form_shows_its_error_and_edit_title() {
        let mut m = QuotaFormModal::new_for_add();
        m.mode = FormMode::Edit {
            original_index: 0,
            original_name: "zai".into(),
        };
        m.error = Some("window is required".into());
        let mut state = AppState::new();
        state.modal = Modal::QuotaForm(m);
        let text = render_state(&state, 120, 40);
        assert!(text.contains(" Edit quota rule "));
        assert!(text.contains("⚠ window is required"));
    }
}
