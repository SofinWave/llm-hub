//! Renderer for the Account tab — upstream provider quota and usage.

use crate::app::AccountPaneState;
use hub_api::{ProviderUsageStatus, UsageWindowDto};
use ratatui::Frame;
use ratatui::layout::Rect;
use ratatui::style::{Color, Modifier, Style};
use ratatui::widgets::{Paragraph, Wrap};
use shared::adapters::presenters::formatting::{fmt_cost, fmt_num_compact};

pub fn draw(f: &mut Frame<'_>, area: Rect, state: &AccountPaneState) {
    if let Some(err) = &state.last_error {
        let msg = Paragraph::new(format!("Error: {err}\n(showing last good data if any)"))
            .wrap(Wrap { trim: true });
        f.render_widget(msg, area);
        return;
    }

    let Some(usage) = &state.usage else {
        let msg = if state.loading {
            "Loading..."
        } else {
            "No data yet — press [r] to fetch."
        };
        let p = Paragraph::new(msg);
        f.render_widget(p, area);
        return;
    };

    if usage.providers.is_empty() {
        let p = Paragraph::new("No providers configured.");
        f.render_widget(p, area);
        return;
    }

    // Render all provider blocks into one paragraph.
    let mut lines: Vec<ratatui::text::Line> = Vec::new();
    if state.loading {
        lines.push(ratatui::text::Line::styled(
            "Refreshing…",
            Style::default().fg(Color::DarkGray),
        ));
        lines.push(ratatui::text::Line::raw(""));
    }
    let mut visible_idx = 0;

    for provider in &usage.providers {
        if visible_idx < state.scroll_offset {
            visible_idx += 1;
            continue;
        }
        render_provider(&mut lines, provider);
        lines.push(ratatui::text::Line::raw(""));
        visible_idx += 1;
    }

    if lines.is_empty() {
        let p = Paragraph::new("Scroll up to see providers.");
        f.render_widget(p, area);
        return;
    }

    // Remove trailing empty line.
    if lines
        .last()
        .map(|l| l.to_string().is_empty())
        .unwrap_or(false)
    {
        lines.pop();
    }

    let p = Paragraph::new(lines).wrap(Wrap { trim: false });
    f.render_widget(p, area);
}

fn render_provider(lines: &mut Vec<ratatui::text::Line>, p: &hub_api::ProviderAccountUsageDto) {
    // Title line: provider name + plan tier.
    let title = match (&p.plan, p.status) {
        (Some(plan), ProviderUsageStatus::Available) => {
            format!("╭─ {} ({}) ─", p.provider, capitalize(plan))
        }
        (_, ProviderUsageStatus::NotSupported) => {
            format!("╭─ {} ─", p.provider)
        }
        (_, ProviderUsageStatus::Error) => {
            format!("╭─ {} (error) ─", p.provider)
        }
        (None, ProviderUsageStatus::Available) => {
            format!("╭─ {} ─", p.provider)
        }
    };
    lines.push(ratatui::text::Line::styled(
        title,
        Style::default().add_modifier(Modifier::BOLD),
    ));

    match p.status {
        ProviderUsageStatus::NotSupported => {
            lines.push(ratatui::text::Line::raw(
                "│  No account usage API available for this provider.",
            ));
            lines.push(ratatui::text::Line::raw("╰─"));
            return;
        }
        ProviderUsageStatus::Error => {
            let detail = p.error_message.as_deref().unwrap_or("no details");
            lines.push(ratatui::text::Line::raw(format!(
                "│  Failed to fetch usage data: {}",
                detail,
            )));
            lines.push(ratatui::text::Line::raw("╰─"));
            return;
        }
        ProviderUsageStatus::Available => {}
    }

    // Quota windows (from upstream provider API).
    if !p.windows.is_empty() {
        lines.push(ratatui::text::Line::styled(
            "│  ── upstream API ──",
            Style::default().fg(Color::DarkGray),
        ));
    }
    for window in &p.windows {
        render_window(lines, window);
    }

    if let Some(b) = &p.billing {
        if let Some(balance) = b.balance_usd {
            lines.push(ratatui::text::Line::raw(format!(
                "│  Balance left:  ${balance:.2}"
            )));
        }
        if let Some(period) = &b.period {
            lines.push(ratatui::text::Line::raw(format!(
                "│  Billed this month:  ${:.2}",
                period.billed_usd
            )));
        }
    }

    // Separator: data below comes from proxy request log (estimated).
    let has_proxy_data = p.monthly_cost_usd.is_some()
        || p.model_usage
            .as_ref()
            .map(|m| !m.model_breakdown.is_empty() || m.total_tokens > 0)
            .unwrap_or(false);
    if !p.windows.is_empty() && has_proxy_data {
        lines.push(ratatui::text::Line::styled(
            "│  ── proxy log (estimated) ──",
            Style::default().fg(Color::DarkGray),
        ));
    }

    // Monthly expenses (proxy log, 30d).
    if let Some(cost) = p.monthly_cost_usd {
        lines.push(ratatui::text::Line::raw(format!(
            "│  Monthly expenses (30d):  {}",
            fmt_cost(cost),
        )));
    }

    // Model usage (proxy log, 24h).
    if let Some(m) = &p.model_usage {
        lines.push(ratatui::text::Line::raw(format!(
            "│  Model usage (24h):  Tokens: {}   Calls: {}",
            fmt_num_compact(m.total_tokens),
            fmt_num_compact(m.total_calls),
        )));
        // Per-model breakdown (proxy log, 24h).
        for item in &m.model_breakdown {
            lines.push(ratatui::text::Line::raw(format!(
                "│    {:<24} {} tokens  {} calls  {}",
                item.model,
                fmt_num_compact(item.tokens),
                fmt_num_compact(item.calls),
                fmt_cost(item.cost_usd),
            )));
        }
    }

    lines.push(ratatui::text::Line::raw("╰─"));
}

fn render_window(lines: &mut Vec<ratatui::text::Line>, w: &UsageWindowDto) {
    // Balance-only mode (e.g. DeepSeek): show label + sub-items as text.
    if w.is_balance_info {
        lines.push(ratatui::text::Line::from(vec![
            ratatui::text::Span::raw(format!("│  {:16} ", w.label)),
            ratatui::text::Span::styled("balance info", Style::default().fg(Color::DarkGray)),
        ]));
        // Sub-items carry the balance details.
        if !w.sub_items.is_empty() {
            let sub_line: String = w
                .sub_items
                .iter()
                .map(|s| s.label.clone())
                .collect::<Vec<_>>()
                .join("  ");
            lines.push(ratatui::text::Line::raw(format!(
                "│  {:16} {}",
                "", sub_line,
            )));
        }
        return;
    }

    // Normal quota window: progress bar + percentage.
    let bar = progress_bar(w.used_pct);
    let color = if w.used_pct >= 80.0 {
        Color::Red
    } else if w.used_pct >= 50.0 {
        Color::Yellow
    } else {
        Color::Green
    };

    let reset = match w.resets_at_ms {
        Some(ms) => {
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64;
            let diff_secs = ((ms - now_ms) / 1000).max(0);
            format!("resets in {}", fmt_duration_secs(diff_secs as u64))
        }
        None => String::new(),
    };

    // Main window line: label + bar + percentage + reset.
    lines.push(ratatui::text::Line::from(vec![
        ratatui::text::Span::raw(format!("│  {:16} ", w.label,)),
        ratatui::text::Span::styled(bar, Style::default().fg(color)),
        ratatui::text::Span::raw(format!("  {:5.1}%   {}", w.used_pct, reset)),
    ]));

    // Detail line: used / limit.
    if let (Some(used), Some(limit)) = (w.used, w.limit) {
        lines.push(ratatui::text::Line::raw(format!(
            "│  {:16} {} / {}",
            "",
            fmt_num_compact(used),
            fmt_num_compact(limit),
        )));
    }

    // Sub-items (e.g. MCP tool breakdown).
    if !w.sub_items.is_empty() {
        let sub_line: String = w
            .sub_items
            .iter()
            .map(|s| format!("{}: {}", s.label, fmt_num_compact(s.used)))
            .collect::<Vec<_>>()
            .join("  ");
        lines.push(ratatui::text::Line::raw(format!(
            "│  {:16} {}",
            "", sub_line,
        )));
    }
}

fn progress_bar(pct: f64) -> String {
    let filled = (pct.min(100.0) / 5.0).round() as usize; // 20-char bar
    let empty = 20 - filled.min(20);
    "\u{2588}".repeat(filled.min(20)) + &"\u{2591}".repeat(empty)
}

fn fmt_duration_secs(secs: u64) -> String {
    if secs >= 24 * 3600 {
        format!("{}d {}h", secs / 86400, (secs % 86400) / 3600)
    } else if secs >= 3600 {
        format!("{}h {}m", secs / 3600, (secs % 3600) / 60)
    } else {
        format!("{}m {}s", secs / 60, secs % 60)
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        None => String::new(),
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hub_api::{
        AccountUsageResponse, ModelBreakdownItemDto, ModelUsageDto, ProviderAccountUsageDto,
        UsageSubItemDto,
    };
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;
    use ratatui::buffer::Buffer;

    fn render(state: &AccountPaneState) -> Buffer {
        let mut term = Terminal::new(TestBackend::new(100, 30)).unwrap();
        term.draw(|f| draw(f, f.area(), state)).unwrap();
        term.backend().buffer().clone()
    }

    /// The visible rows, right-trimmed, without the blank tail.
    fn rows(state: &AccountPaneState) -> Vec<String> {
        let buf = render(state);
        let mut out: Vec<String> = buf
            .content()
            .chunks(100)
            .map(|r| r.iter().map(|c| c.symbol()).collect::<String>())
            .map(|r| r.trim_end().to_string())
            .collect();
        while out.last().is_some_and(String::is_empty) {
            out.pop();
        }
        out
    }

    fn provider(name: &str, status: ProviderUsageStatus) -> ProviderAccountUsageDto {
        ProviderAccountUsageDto {
            provider: name.into(),
            status,
            plan: None,
            windows: vec![],
            model_usage: None,
            error_message: None,
            monthly_cost_usd: None,
            billing: None,
        }
    }

    fn window(label: &str, used_pct: f64) -> UsageWindowDto {
        UsageWindowDto {
            label: label.into(),
            used_pct,
            used: None,
            limit: None,
            resets_at_ms: None,
            sub_items: vec![],
            is_balance_info: false,
        }
    }

    fn sub_item(label: &str, used: u64) -> UsageSubItemDto {
        UsageSubItemDto {
            label: label.into(),
            used,
        }
    }

    fn loaded(providers: Vec<ProviderAccountUsageDto>) -> AccountPaneState {
        AccountPaneState {
            usage: Some(AccountUsageResponse { providers }),
            ..Default::default()
        }
    }

    #[test]
    fn without_data_it_tells_loading_from_never_fetched() {
        let mut state = AccountPaneState::default();
        assert_eq!(rows(&state), ["No data yet — press [r] to fetch."]);
        state.loading = true;
        assert_eq!(rows(&state), ["Loading..."]);
    }

    #[test]
    fn a_fetch_error_is_shown() {
        let state = AccountPaneState {
            last_error: Some("upstream 500: boom".into()),
            ..Default::default()
        };
        assert_eq!(rows(&state)[0], "Error: upstream 500: boom");
    }

    #[test]
    fn an_empty_provider_list_says_so() {
        assert_eq!(rows(&loaded(vec![])), ["No providers configured."]);
    }

    #[test]
    fn a_refresh_keeps_the_old_data_on_screen() {
        let mut state = loaded(vec![provider("zai", ProviderUsageStatus::NotSupported)]);
        state.loading = true;
        assert_eq!(
            rows(&state),
            [
                "Refreshing…",
                "",
                "╭─ zai ─",
                "│  No account usage API available for this provider.",
                "╰─",
            ]
        );
    }

    #[test]
    fn a_failed_provider_shows_its_error_or_a_fallback() {
        let mut broken = provider("codex", ProviderUsageStatus::Error);
        broken.plan = Some("pro".into());
        broken.error_message = Some("token expired".into());
        let state = loaded(vec![broken, provider("kimi", ProviderUsageStatus::Error)]);
        assert_eq!(
            rows(&state),
            [
                "╭─ codex (error) ─",
                "│  Failed to fetch usage data: token expired",
                "╰─",
                "",
                "╭─ kimi (error) ─",
                "│  Failed to fetch usage data: no details",
                "╰─",
            ]
        );
    }

    #[test]
    fn an_available_provider_shows_quota_windows_and_proxy_log_totals() {
        let mut p = provider("anthropic", ProviderUsageStatus::Available);
        p.plan = Some("max".into());
        let mut w = window("5h", 42.0);
        w.used = Some(4_200);
        w.limit = Some(10_000);
        w.sub_items = vec![sub_item("search", 12), sub_item("reader", 3_400)];
        p.windows = vec![w];
        p.monthly_cost_usd = Some(12.345);
        p.model_usage = Some(ModelUsageDto {
            total_tokens: 2_500_000,
            total_calls: 1_200,
            period_start_ms: 0,
            period_end_ms: 1,
            model_breakdown: vec![ModelBreakdownItemDto {
                model: "claude-opus-4".into(),
                tokens: 1_500,
                calls: 7,
                cost_usd: 0.5,
            }],
        });
        assert_eq!(
            rows(&loaded(vec![p])),
            [
                "╭─ anthropic (Max) ─",
                "│  ── upstream API ──",
                "│  5h               ████████░░░░░░░░░░░░   42.0%",
                "│                   4.2K / 10.0K",
                "│                   search: 12  reader: 3.4K",
                "│  ── proxy log (estimated) ──",
                "│  Monthly expenses (30d):  $12.35",
                "│  Model usage (24h):  Tokens: 2.50M   Calls: 1.2K",
                "│    claude-opus-4            1.5K tokens  7 calls  $0.50",
                "╰─",
            ]
        );
    }

    #[test]
    fn proxy_log_heading_needs_both_sources() {
        let mut quota_only = provider("a", ProviderUsageStatus::Available);
        quota_only.windows = vec![window("1d", 0.0)];
        quota_only.model_usage = Some(ModelUsageDto {
            total_tokens: 0,
            total_calls: 0,
            period_start_ms: 0,
            period_end_ms: 1,
            model_breakdown: vec![],
        });
        let mut log_only = provider("b", ProviderUsageStatus::Available);
        log_only.monthly_cost_usd = Some(1.0);
        let text = rows(&loaded(vec![quota_only, log_only])).join("\n");
        assert!(!text.contains("proxy log (estimated)"), "{text}");
        assert_eq!(text.matches("upstream API").count(), 1, "{text}");
        assert!(text.contains("Monthly expenses (30d):  $1.00"), "{text}");
    }

    #[test]
    fn a_balance_window_has_no_bar() {
        let mut p = provider("deepseek", ProviderUsageStatus::Available);
        let mut w = window("Balance", 0.0);
        w.is_balance_info = true;
        w.sub_items = vec![sub_item("USD 4.20", 0), sub_item("granted 1.00", 0)];
        p.windows = vec![w];
        assert_eq!(
            rows(&loaded(vec![p])),
            [
                "╭─ deepseek ─",
                "│  ── upstream API ──",
                "│  Balance          balance info",
                "│                   USD 4.20  granted 1.00",
                "╰─",
            ]
        );
    }

    #[test]
    fn bar_colour_warns_at_50_and_alarms_at_80() {
        for (pct, color) in [
            (49.9, Color::Green),
            (50.0, Color::Yellow),
            (79.9, Color::Yellow),
            (80.0, Color::Red),
        ] {
            let mut p = provider("x", ProviderUsageStatus::Available);
            p.windows = vec![window("w", pct)];
            let buf = render(&loaded(vec![p]));
            // Row 2, first bar cell: "│  " + 16-wide label + space.
            assert_eq!(buf[(20, 2)].symbol(), "█");
            assert_eq!(buf[(20, 2)].fg, color, "at {pct}%");
        }
    }

    #[test]
    fn bar_is_full_but_not_longer_when_over_the_limit() {
        assert_eq!(progress_bar(0.0), "░".repeat(20));
        assert_eq!(progress_bar(150.0), "█".repeat(20));
    }

    #[test]
    fn reset_time_counts_down_and_stops_at_zero() {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        let mut p = provider("x", ProviderUsageStatus::Available);
        // 30 s of slack keeps the minute/hour digits stable while rendering.
        for (label, at) in [
            ("days", now_ms + (2 * 86_400 + 3 * 3_600 + 30) * 1_000),
            ("hours", now_ms + (4 * 3_600 + 5 * 60 + 30) * 1_000),
            ("past", now_ms - 60_000),
        ] {
            let mut w = window(label, 1.0);
            w.resets_at_ms = Some(at);
            p.windows.push(w);
        }
        let rows = rows(&loaded(vec![p]));
        assert!(rows[2].ends_with("resets in 2d 3h"), "{}", rows[2]);
        assert!(rows[3].ends_with("resets in 4h 5m"), "{}", rows[3]);
        assert!(rows[4].ends_with("resets in 0m 0s"), "{}", rows[4]);
    }

    #[test]
    fn scrolling_skips_whole_providers() {
        let mut state = loaded(vec![
            provider("first", ProviderUsageStatus::NotSupported),
            provider("second", ProviderUsageStatus::NotSupported),
        ]);
        state.scroll_offset = 1;
        assert_eq!(rows(&state)[0], "╭─ second ─");
        state.scroll_offset = 2;
        assert_eq!(rows(&state), ["Scroll up to see providers."]);
    }
}
