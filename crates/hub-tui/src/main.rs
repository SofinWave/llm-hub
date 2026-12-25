//! Ratatui client for the proxy admin API. Connects to a localhost daemon
//! and lets the user watch status, browse recent requests, edit upstream
//! credentials, and ping a credential through the proxy admin API.

mod app;
mod client;
mod session;
mod terminal;
mod ui;
mod validate;
mod views;

use crate::app::{
    ALL_VIEWS, AppMode, AppState, AuthInputKind, ConfigSection, DeleteConfirmModal, FormField,
    FormMode, FormState, FormatModeInput, LoginField, LoginForm, Modal, PROVIDER_TOOLBAR,
    PROVIDER_TOOLBAR_GAP, ProviderAction, ProviderFormModal, ProviderKind, QUOTA_TOOLBAR,
    QuotaField, QuotaFormModal, RangePreset, TestProviderModal, TestState, View,
};
use crate::client::{AdminClient, ClientError};
use chrono::{Datelike, Local, TimeZone};
use crossterm::event::{
    self, Event, KeyCode, KeyEvent, KeyModifiers, MouseButton, MouseEvent, MouseEventKind,
};
use ratatui::layout::{Constraint, Direction, Layout, Rect};
use std::rc::Rc;
use std::time::Duration;

/// Restore terminal even on panic.
struct TermGuard(Option<terminal::Term>);
impl Drop for TermGuard {
    fn drop(&mut self) {
        if let Some(t) = self.0.take() {
            let _ = terminal::restore(t);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupFlow {
    Connected,
    ProxyRequired,
}

fn decide_startup_flow(proxy_available: bool) -> StartupFlow {
    match proxy_available {
        true => StartupFlow::Connected,
        false => StartupFlow::ProxyRequired,
    }
}

fn proxy_required_message() -> String {
    "Proxy is not running. Config is stored in the database managed by the proxy daemon. Start `llm-hub` first, then reopen the TUI to configure credentials.".into()
}

fn main() -> std::io::Result<()> {
    let base =
        std::env::var("CLI_ROUTER_PROXY_URL").unwrap_or_else(|_| "http://127.0.0.1:8787".into());
    let client = AdminClient::new(base);
    let mut state = AppState::new();
    let saved = session::load(&state.session_path);
    start(&client, saved, &mut state);

    let term = terminal::setup()?;
    let mut guard = TermGuard(Some(term));
    let term = guard.0.as_mut().expect("term present");

    loop {
        drain_account_rx(&mut state);
        check_unauthorized(&client, &mut state);
        term.draw(|f| ui::draw(f, &state))?;
        // Poll faster while a background fetch is pending so the UI flips
        // from "Loading…" to data quickly once the result arrives.
        let poll_ms = if state.account_rx.is_some() { 50 } else { 250 };
        if !event::poll(Duration::from_millis(poll_ms))? {
            continue;
        }
        match event::read()? {
            Event::Key(k) => {
                let term_area = term
                    .size()
                    .map(|s| Rect::new(0, 0, s.width, s.height))
                    .unwrap_or_default();
                handle_key(k, &client, &mut state, term_area);
                check_unauthorized(&client, &mut state);
            }
            Event::Mouse(m) => {
                let term_area = term
                    .size()
                    .map(|s| Rect::new(0, 0, s.width, s.height))
                    .unwrap_or_default();
                handle_mouse(m, term_area, &client, &mut state);
            }
            _ => {}
        }
        if state.should_quit {
            break;
        }
    }
    Ok(())
}

/// Signs in with the saved session if it still works; otherwise shows the
/// login form (no session, or the server answered 401).
fn start(client: &AdminClient, saved: Option<session::SavedSession>, state: &mut AppState) {
    let Some(saved) = saved else {
        show_login(client, state);
        return;
    };
    client.set_base_url(saved.server_url);
    client.set_token(Some(saved.token));
    let status_result = client.get_status();
    if client.take_unauthorized() {
        session::clear(&state.session_path);
        show_login(client, state);
        return;
    }
    match decide_startup_flow(status_result.is_ok()) {
        StartupFlow::Connected => {
            state.mode = AppMode::Connected;
            state.set_status(status_result.map_err(|e| e.to_string()));
            refresh_all(client, state);
        }
        StartupFlow::ProxyRequired => {
            state.mode = AppMode::ProxyRequired;
            state.set_view(View::Config);
            state.set_config(Err(proxy_required_message()));
        }
    }
}

fn show_login(client: &AdminClient, state: &mut AppState) {
    client.set_token(None);
    state.mode = AppMode::Login;
    state.modal = Modal::None;
    state.login = LoginForm::new(client.base_url());
}

/// Any request that came back 401 ends the session.
fn check_unauthorized(client: &AdminClient, state: &mut AppState) {
    if client.take_unauthorized() && state.mode != AppMode::Login {
        session::clear(&state.session_path);
        show_login(client, state);
        state.login.error = Some("Session expired, sign in again".into());
    }
}

fn submit_login(client: &AdminClient, state: &mut AppState) {
    let server_url = state
        .login
        .server_url
        .trim()
        .trim_end_matches('/')
        .to_string();
    let password = std::mem::take(&mut state.login.password);
    client.set_base_url(server_url.clone());
    match client.login(state.login.username.trim(), &password) {
        Ok(token) => {
            let saved = session::SavedSession { server_url, token };
            state.login.error = None;
            state.mode = AppMode::Connected;
            state.set_view(View::Status);
            refresh_all(client, state);
            if let Err(e) = session::save(&state.session_path, &saved) {
                state.flash_error(format!("signed in; could not save the session: {e}"));
            }
        }
        Err(e) => {
            state.login.focus = LoginField::Password;
            state.login.error = Some(match e {
                ClientError::Status(401, _) => "Wrong username or password".into(),
                ClientError::Status(429, _) => "Too many attempts, try again later".into(),
                other => other.to_string(),
            });
        }
    }
}

fn logout(client: &AdminClient, state: &mut AppState) {
    client.logout();
    session::clear(&state.session_path);
    show_login(client, state);
}

fn handle_login_key(k: KeyEvent, client: &AdminClient, state: &mut AppState) {
    match k.code {
        KeyCode::Esc => state.should_quit = true,
        KeyCode::Enter => submit_login(client, state),
        KeyCode::Tab | KeyCode::Down => state.login.focus = state.login.focus.next(),
        KeyCode::BackTab | KeyCode::Up => state.login.focus = state.login.focus.prev(),
        KeyCode::Backspace => {
            state.login.field_mut().pop();
        }
        KeyCode::Char(c) => state.login.field_mut().push(c),
        _ => {}
    }
}

fn refresh_all(client: &AdminClient, state: &mut AppState) {
    state.set_status(client.get_status().map_err(|e| e.to_string()));
    state.set_config(client.get_config().map_err(|e| e.to_string()));
    state.set_recent(client.get_recent(50, 0).map_err(|e| e.to_string()));
    state.quota = Some(client.get_quota_status().map_err(|e| e.to_string()));
}

fn refresh_view(client: &AdminClient, state: &mut AppState) {
    match state.view {
        View::Status => {
            state.set_status(client.get_status().map_err(|e| e.to_string()));
            state.quota = Some(client.get_quota_status().map_err(|e| e.to_string()));
        }
        View::Config => state.set_config(client.get_config().map_err(|e| e.to_string())),
        View::Requests => state.set_recent(client.get_recent(50, 0).map_err(|e| e.to_string())),
        // Usage refreshes on demand from `handle_key`'s Usage-tab branch
        // (`fetch_usage`); no auto-refresh tick should hit this arm.
        View::Usage => {}
        // Account refreshes on demand via fetch_account.
        View::Account => {}
    }
}

fn handle_key(k: KeyEvent, client: &AdminClient, state: &mut AppState, term_area: Rect) {
    if k.modifiers.contains(KeyModifiers::CONTROL) && k.code == KeyCode::Char('c') {
        state.should_quit = true;
        return;
    }

    if state.mode == AppMode::Login {
        handle_login_key(k, client, state);
        return;
    }

    if !matches!(&state.modal, Modal::None) {
        handle_modal_key(k, client, state);
        return;
    }
    state.flash = None;
    pin_config_scroll(term_area, state);

    // Always-available keys (quit + help + tab switching).
    match k.code {
        KeyCode::Char('q') => {
            state.should_quit = true;
            return;
        }
        KeyCode::Char('?') => {
            state.modal = Modal::Help;
            return;
        }
        KeyCode::Esc => {
            // Go back to dashboard (Status / tab 1). This is the escape
            // route from the Usage tab where 1–4 are range presets.
            state.set_view(View::Status);
            return;
        }
        // On the Usage tab itself, 4 is the "All" range (below).
        KeyCode::Char('4') if state.view != View::Usage => {
            state.set_view(View::Usage);
            if state.usage.summary.is_none() && state.usage.last_error.is_none() {
                fetch_usage(client, state);
            }
            return;
        }
        KeyCode::Char('5') => {
            state.set_view(View::Account);
            fetch_account(client, state);
            return;
        }
        _ => {}
    }

    // Usage-tab-specific keys. 1–4 switch range presets; Esc goes to
    // dashboard (handled above); 5 switches to this tab (handled above).
    if state.view == View::Usage {
        match k.code {
            KeyCode::Char('1') => {
                state.usage.range_preset = Some(RangePreset::Today);
                fetch_usage(client, state);
            }
            KeyCode::Char('2') => {
                state.usage.range_preset = Some(RangePreset::D7);
                fetch_usage(client, state);
            }
            KeyCode::Char('3') => {
                state.usage.range_preset = Some(RangePreset::D30);
                fetch_usage(client, state);
            }
            KeyCode::Char('4') => {
                state.usage.range_preset = Some(RangePreset::All);
                fetch_usage(client, state);
            }
            KeyCode::Char('r') => fetch_usage(client, state),
            KeyCode::Up => {
                state.usage.table_offset = state.usage.table_offset.saturating_sub(1);
            }
            KeyCode::Down => {
                if let Some(s) = &state.usage.summary
                    && state.usage.table_offset + 1 < s.models.len()
                {
                    state.usage.table_offset += 1;
                }
            }
            _ => {}
        }
        return;
    }

    // Account-tab-specific keys.
    if state.view == View::Account {
        match k.code {
            KeyCode::Char('r') => fetch_account(client, state),
            KeyCode::Up => {
                state.account.scroll_offset = state.account.scroll_offset.saturating_sub(1);
            }
            KeyCode::Down => {
                if let Some(u) = &state.account.usage
                    && state.account.scroll_offset + 1 < u.providers.len()
                {
                    state.account.scroll_offset += 1;
                }
            }
            _ => {}
        }
        return;
    }

    // Requests-tab-specific keys.
    if state.view == View::Requests {
        let visible_height = requests_visible_height(term_area, state);
        match k.code {
            KeyCode::Down | KeyCode::Char('j') => {
                // If near the bottom of the viewport, scroll down too.
                if state.requests.selected + 1 < state.requests.items.len() {
                    state.requests.selected += 1;
                    let max_scroll = state.requests.items.len().saturating_sub(visible_height);
                    if state.requests.selected
                        > state.requests.scroll_offset + visible_height.saturating_sub(1)
                    {
                        state.requests.scroll_offset = (state.requests.selected + 1)
                            .saturating_sub(visible_height)
                            .min(max_scroll);
                    }
                }
                // Auto-fetch more if we're near the end of loaded items.
                if state.requests.selected + 5 >= state.requests.items.len()
                    && state.requests.has_more()
                {
                    fetch_requests_next_page(client, state);
                }
            }
            KeyCode::Up | KeyCode::Char('k') => {
                state.requests.selected = state.requests.selected.saturating_sub(1);
                if state.requests.selected < state.requests.scroll_offset {
                    state.requests.scroll_offset = state.requests.selected;
                }
            }
            KeyCode::PageDown => {
                let jump = visible_height.max(1);
                let target = (state.requests.selected + jump)
                    .min(state.requests.items.len().saturating_sub(1));
                state.requests.selected = target;
                let max_scroll = state.requests.items.len().saturating_sub(visible_height);
                state.requests.scroll_offset = (state.requests.selected + 1)
                    .saturating_sub(visible_height)
                    .min(max_scroll);
                // Auto-fetch more if we're near the end.
                if state.requests.selected + 5 >= state.requests.items.len()
                    && state.requests.has_more()
                {
                    fetch_requests_next_page(client, state);
                }
            }
            KeyCode::PageUp => {
                let jump = visible_height.max(1);
                state.requests.selected = state.requests.selected.saturating_sub(jump);
                if state.requests.selected < state.requests.scroll_offset {
                    state.requests.scroll_offset = state.requests.selected;
                }
            }
            KeyCode::Home => {
                state.requests.selected = 0;
                state.requests.scroll_offset = 0;
            }
            KeyCode::End => {
                state.requests.selected = state.requests.items.len().saturating_sub(1);
                let max_scroll = state.requests.items.len().saturating_sub(visible_height);
                state.requests.scroll_offset = max_scroll;
                // Fetch more if we're at the end and there's more data.
                if state.requests.has_more() {
                    fetch_requests_next_page(client, state);
                }
            }
            KeyCode::Char('r') => {
                state.requests.selected = 0;
                state.requests.scroll_offset = 0;
                refresh_view(client, state);
                state.flash("refreshed");
            }
            _ => {}
        }
        return;
    }

    // On all other tabs, 1–4 switch tabs.
    match k.code {
        KeyCode::Char('L') if state.view == View::Status => logout(client, state),
        KeyCode::Char('1') => state.set_view(View::Status),
        KeyCode::Char('2') => state.set_view(View::Config),
        KeyCode::Char('3') => state.set_view(View::Requests),
        KeyCode::Char('r') => {
            if state.mode == AppMode::Connected {
                refresh_view(client, state);
                state.flash("refreshed");
            } else {
                state.set_config(Err(proxy_required_message()));
            }
        }
        KeyCode::Down | KeyCode::Char('j') => state.move_selection_down(),
        KeyCode::Up | KeyCode::Char('k') => state.move_selection_up(),
        _ => {}
    }

    // Config-tab-specific keys.
    if state.view == View::Config {
        handle_config_key(k, client, state);
    }
}

// ---- Config tab key handling ----

fn handle_config_key(k: KeyEvent, client: &AdminClient, state: &mut AppState) {
    match k.code {
        // Section switching
        KeyCode::Left | KeyCode::Char('[') | KeyCode::BackTab => {
            state.config_section = state.config_section.prev();
        }
        KeyCode::Right | KeyCode::Char(']') | KeyCode::Tab => {
            state.config_section = state.config_section.next();
        }
        // Up/Down handled by move_selection_up/down above
        _ => {}
    }

    if state.mode == AppMode::ProxyRequired {
        state.set_config(Err(proxy_required_message()));
        return;
    }

    // Section-specific actions
    match state.config_section {
        ConfigSection::Credentials => match k.code {
            KeyCode::Char('a') => open_add_modal(state),
            KeyCode::Char('e') | KeyCode::Enter => open_edit_modal(state),
            KeyCode::Char('d') => open_delete_modal(state),
            KeyCode::Char('t') => open_test_modal(state),
            _ => {}
        },
        // Read-only: the model list is edited in the web UI.
        ConfigSection::Models => {}
        ConfigSection::Quotas => match k.code {
            KeyCode::Char('a') => {
                state.modal = Modal::QuotaForm(QuotaFormModal::new_for_add());
            }
            KeyCode::Char('e') | KeyCode::Enter => {
                open_quota_edit_modal(state);
            }
            KeyCode::Char('d') => {
                delete_quota_rule(client, state);
            }
            _ => {}
        },
        ConfigSection::Settings => {
            if matches!(k.code, KeyCode::Char('e') | KeyCode::Enter) {
                toggle_affinity(client, state);
            }
        }
    }
}

// ---- Mouse support ----

/// Vertical layout that mirrors `ui::draw`. Centralised so the input handler
/// can hit-test against the same rects the renderer produces.
fn main_layout(area: Rect) -> Rc<[Rect]> {
    Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(3),
            Constraint::Min(0),
            Constraint::Length(2),
        ])
        .split(area)
}

fn usage_layout(body_area: Rect) -> Rc<[Rect]> {
    Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(3),
            Constraint::Length(7),
            Constraint::Min(0),
            Constraint::Length(1),
        ])
        .split(body_area)
}

fn pos_in_rect(x: u16, y: u16, r: Rect) -> bool {
    x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height
}

/// Hit-test the tab bar. Tabs widget renders inside a bordered block, so
/// titles live on row `tabs_area.y + 1` starting one cell in from the left
/// border. Each title is `" {N} {Label}"` joined by the default `│` divider.
///
/// The ratatui `Tabs` widget wraps every title with default left and right
/// padding of one space each, so the clickable region per tab is
/// `padding_left + title + padding_right` (title width + 2).
fn tab_hit(x: u16, y: u16, tabs_area: Rect) -> Option<View> {
    if y != tabs_area.y + 1 {
        return None;
    }
    let mut col = tabs_area.x + 1;
    for (i, v) in ALL_VIEWS.iter().enumerate() {
        if i > 0 {
            col += 1; // single-cell divider (│)
        }
        let label = format!(" {} {} ", i + 1, v.label());
        // +2 for the ratatui Tabs default left/right padding (one space each).
        let w = label.chars().count() as u16 + 2;
        if x >= col && x < col + w {
            return Some(*v);
        }
        col += w;
    }
    None
}

/// Hit-test the config section sub-tabs.  The `draw_config` function places the
/// section tabs on the first row inside the Config block's inner area.  The
/// block occupies `body_area`, so the first inner row is `body_area.y + 1`.
/// Each tab title is `" {Label} "` wrapped by the ratatui `Tabs` widget with
/// default left/right padding of one space each.
fn config_section_tab_hit(x: u16, y: u16, body_area: Rect) -> Option<ConfigSection> {
    let tabs_y = body_area.y + 1;
    if y != tabs_y {
        return None;
    }
    let mut col = body_area.x + 1;
    for (i, section) in ConfigSection::ALL.iter().enumerate() {
        if i > 0 {
            col += 1; // single-cell divider (│)
        }
        let label = format!(" {} ", section.label());
        // +2 for the ratatui Tabs default left/right padding (one space each).
        let w = label.chars().count() as u16 + 2;
        if x >= col && x < col + w {
            return Some(*section);
        }
        col += w;
    }
    None
}

/// Hit-test a table drawn in `table` (a header row, then the data rows).
/// Returns the drawn row's index, or None if the click misses the data rows.
fn table_row_hit(x: u16, y: u16, table: Rect, row_count: usize) -> Option<usize> {
    if !pos_in_rect(x, y, table) || y == table.y {
        return None;
    }
    let row = (y - table.y - 1) as usize;
    (row < row_count).then_some(row)
}

/// Hit-test `buttons` drawn in `toolbar`, joined by `PROVIDER_TOOLBAR_GAP`.
fn toolbar_hit(
    x: u16,
    y: u16,
    toolbar: Rect,
    buttons: &[ProviderAction],
) -> Option<ProviderAction> {
    if !pos_in_rect(x, y, toolbar) {
        return None;
    }
    let gap = PROVIDER_TOOLBAR_GAP.chars().count() as u16;
    let mut col = toolbar.x;
    for (i, action) in buttons.iter().enumerate() {
        if i > 0 {
            col += gap;
        }
        let w = action.label().chars().count() as u16;
        if x >= col && x < col + w {
            return Some(*action);
        }
        col += w;
    }
    None
}

/// Spawn the OS browser/launcher for the given URL. We can't render a
/// clickable hyperlink inside ratatui reliably (OSC 8 support is patchy
/// across terminals), so we shell out to the platform launcher instead.
/// Detached spawn — the child outlives this process if needed.
fn open_url(url: &str) -> std::io::Result<()> {
    let mut cmd = if cfg!(target_os = "macos") {
        std::process::Command::new("open")
    } else if cfg!(target_os = "windows") {
        let mut c = std::process::Command::new("cmd");
        c.args(["/C", "start", ""]);
        c
    } else {
        std::process::Command::new("xdg-open")
    };
    cmd.arg(url).spawn()?;
    Ok(())
}

/// Run a toolbar button of the open config section, as its key would.
fn dispatch_toolbar_action(action: ProviderAction, client: &AdminClient, state: &mut AppState) {
    let quotas = state.config_section == ConfigSection::Quotas;
    match action {
        ProviderAction::Add if quotas => {
            state.modal = Modal::QuotaForm(QuotaFormModal::new_for_add());
        }
        ProviderAction::Edit if quotas => open_quota_edit_modal(state),
        ProviderAction::Delete if quotas => delete_quota_rule(client, state),
        ProviderAction::Add => open_add_modal(state),
        ProviderAction::Edit => open_edit_modal(state),
        ProviderAction::Delete => open_delete_modal(state),
        ProviderAction::Test => open_test_modal(state),
        ProviderAction::Refresh => {
            refresh_view(client, state);
            state.flash("refreshed");
        }
    }
}

/// Hit-test the Usage tab's range selector row. Labels are joined by two
/// spaces; the active one is wrapped in brackets — same width as the
/// inactive form, so offsets stay stable.
fn usage_range_hit(x: u16, y: u16, range_area: Rect) -> Option<RangePreset> {
    if y != range_area.y {
        return None;
    }
    let presets = [
        RangePreset::Today,
        RangePreset::D7,
        RangePreset::D30,
        RangePreset::All,
    ];
    let mut col = range_area.x;
    for (i, p) in presets.iter().enumerate() {
        if i > 0 {
            col += 2; // "  " joiner
        }
        let label = format!(" {} ", p.label());
        let w = label.chars().count() as u16;
        if x >= col && x < col + w {
            return Some(*p);
        }
        col += w;
    }
    None
}

fn requests_visible_height(term_area: Rect, _state: &AppState) -> usize {
    let chunks = main_layout(term_area);
    let body_area = chunks[1];
    // Block border (2) + header (1) + footer (1) = 4 rows of overhead.
    let visible = body_area.height.saturating_sub(4) as usize;
    visible.max(1)
}

/// A left click below the config section tabs.
fn click_config_section(
    m: MouseEvent,
    body_area: Rect,
    client: &AdminClient,
    state: &mut AppState,
) {
    // Until the config is loaded, a message is drawn instead of the section.
    let Some(Ok(cfg)) = &state.config else {
        return;
    };
    let section = state.config_section;
    let content = ui::config_content_area(body_area);

    let buttons = match section {
        ConfigSection::Credentials => PROVIDER_TOOLBAR,
        ConfigSection::Quotas => QUOTA_TOOLBAR,
        ConfigSection::Models | ConfigSection::Settings => &[],
    };
    let toolbar = ui::config_toolbar_area(section, content);
    let button = toolbar_hit(m.column, m.row, toolbar, buttons);
    let toggle = section == ConfigSection::Settings
        && pos_in_rect(m.column, m.row, ui::settings_toggle_area(content, cfg));
    if button.is_some() || toggle {
        if state.mode == AppMode::ProxyRequired {
            state.set_config(Err(proxy_required_message()));
        } else if let Some(action) = button {
            dispatch_toolbar_action(action, client, state);
        } else {
            toggle_affinity(client, state);
        }
        return;
    }

    let (_, rows) = state.config_rows();
    let table = ui::config_table_area(section, content, rows);
    let first = ui::config_first_row(state, table);
    if let Some(row) = table_row_hit(m.column, m.row, table, rows.saturating_sub(first)) {
        state.select_config_row(first + row);
    }
}

/// Fix the config table where it is drawn now, so that moving the selection
/// scrolls it only when the selection would leave the page.
fn pin_config_scroll(term_area: Rect, state: &mut AppState) {
    let content = ui::config_content_area(main_layout(term_area)[1]);
    let (_, rows) = state.config_rows();
    let table = ui::config_table_area(state.config_section, content, rows);
    state.config_scroll = ui::config_first_row(state, table);
}

fn handle_mouse(m: MouseEvent, term_area: Rect, client: &AdminClient, state: &mut AppState) {
    // Modals are otherwise keyboard-driven; swallow mouse so a stray scroll
    // doesn't mutate the underlying view while the user is editing a form.
    // Exception: while a ProviderForm is awaiting the OAuth code, a left-click
    // anywhere in the modal re-launches the authorization URL in the
    // browser — useful if the auto-launch failed or the window was closed.
    if !matches!(state.modal, Modal::None) {
        if let MouseEventKind::Down(MouseButton::Left) = m.kind {
            let url = match &state.modal {
                Modal::ProviderForm(form) => match &form.state {
                    FormState::OAuthAwaitingCode {
                        authorization_url, ..
                    } => Some(authorization_url.clone()),
                    _ => None,
                },
                _ => None,
            };
            if let Some(url) = url {
                match open_url(&url) {
                    Ok(()) => state.flash("re-opening authorization URL…"),
                    Err(e) => state.flash_error(format!("could not open browser: {e}")),
                }
            }
        }
        return;
    }

    pin_config_scroll(term_area, state);
    let chunks = main_layout(term_area);
    let tabs_area = chunks[0];
    let body_area = chunks[1];

    match m.kind {
        MouseEventKind::ScrollUp => match state.view {
            View::Usage => {
                state.usage.table_offset = state.usage.table_offset.saturating_sub(1);
            }
            View::Requests => {
                if state.requests.selected > 0 {
                    state.requests.selected -= 1;
                    if state.requests.selected < state.requests.scroll_offset {
                        state.requests.scroll_offset = state.requests.selected;
                    }
                }
            }
            _ => state.move_selection_up(),
        },
        MouseEventKind::ScrollDown => match state.view {
            View::Usage => {
                if let Some(s) = &state.usage.summary
                    && state.usage.table_offset + 1 < s.models.len()
                {
                    state.usage.table_offset += 1;
                }
            }
            View::Requests => {
                if state.requests.selected + 1 < state.requests.items.len() {
                    state.requests.selected += 1;
                    let visible_height = requests_visible_height(term_area, state);
                    let max_scroll = state.requests.items.len().saturating_sub(visible_height);
                    if state.requests.selected
                        > state.requests.scroll_offset + visible_height.saturating_sub(1)
                    {
                        state.requests.scroll_offset = (state.requests.selected + 1)
                            .saturating_sub(visible_height)
                            .min(max_scroll);
                    }
                }
                // Auto-fetch more if near the end.
                if state.requests.selected + 5 >= state.requests.items.len()
                    && state.requests.has_more()
                {
                    fetch_requests_next_page(client, state);
                }
            }
            _ => state.move_selection_down(),
        },
        MouseEventKind::Down(MouseButton::Left) => {
            state.flash = None;
            if let Some(v) = tab_hit(m.column, m.row, tabs_area) {
                state.set_view(v);
                match v {
                    View::Usage
                        if state.usage.summary.is_none() && state.usage.last_error.is_none() =>
                    {
                        fetch_usage(client, state);
                    }
                    View::Account => fetch_account(client, state),
                    _ => {}
                }
                return;
            }
            if !pos_in_rect(m.column, m.row, body_area) {
                return;
            }
            match state.view {
                View::Config => {
                    // Check section tab clicks first
                    if let Some(section) = config_section_tab_hit(m.column, m.row, body_area) {
                        state.config_section = section;
                        return;
                    }
                    click_config_section(m, body_area, client, state);
                }
                View::Requests => {
                    // An error replaces the table, so there are no rows to hit.
                    if state.requests.last_error.is_some() {
                        return;
                    }
                    let table = ui::requests_table_area(body_area);
                    let first = ui::requests_first_row(&state.requests, table);
                    let rows = state.requests.item_count().saturating_sub(first);
                    if let Some(idx) = table_row_hit(m.column, m.row, table, rows) {
                        state.requests.selected = first + idx;
                        state.requests.scroll_offset = first;
                    }
                }
                View::Usage => {
                    let usage_chunks = usage_layout(body_area);
                    if let Some(p) = usage_range_hit(m.column, m.row, usage_chunks[0]) {
                        state.usage.range_preset = Some(p);
                        fetch_usage(client, state);
                    }
                }
                View::Status | View::Account => {}
            }
        }
        _ => {}
    }
}

/// Fetch the next page of requests and append to the existing list.
fn fetch_requests_next_page(client: &AdminClient, state: &mut AppState) {
    if !state.requests.has_more() || state.requests.loading {
        return;
    }
    state.requests.loading = true;
    let page_size = state.requests.page_size;
    let offset = state.requests.fetched_offset as u32;
    match client.get_recent(page_size, offset) {
        Ok(resp) => {
            state.requests.items.extend(resp.items);
            state.requests.total_count = resp.total_count;
            state.requests.fetched_offset = state.requests.items.len();
            state.requests.loading = false;
            state.requests.last_error = None;
        }
        Err(e) => {
            state.requests.last_error = Some(e.to_string());
            state.requests.loading = false;
        }
    }
}

fn fetch_usage(client: &AdminClient, state: &mut AppState) {
    let preset = state.usage.range_preset.unwrap_or(RangePreset::Today);
    state.usage.range_preset = Some(preset);
    state.usage.loading = true;

    let now = Local::now();
    let now_ms = now.timestamp_millis();
    let local_midnight_ms = Local
        .with_ymd_and_hms(now.year(), now.month(), now.day(), 0, 0, 0)
        .single()
        .map(|d| d.timestamp_millis())
        .unwrap_or(now_ms);

    let (from_ms, to_ms) = preset.to_range(now_ms, local_midnight_ms);

    match client.get_usage_summary(from_ms, to_ms) {
        Ok(resp) => {
            state.usage.summary = Some(resp);
            state.usage.last_error = None;
            state.usage.table_offset = 0;
        }
        Err(e) => {
            state.usage.last_error = Some(format!("{e}"));
        }
    }
    state.usage.loading = false;
}

fn fetch_account(client: &AdminClient, state: &mut AppState) {
    // Non-blocking: spawn the HTTP call on a worker thread, leave the UI
    // free to keep redrawing. The main loop drains the receiver between
    // event polls and updates state when the response arrives.
    state.account.loading = true;
    state.account.last_error = None;
    let (tx, rx) = std::sync::mpsc::channel();
    let client = client.clone();
    std::thread::spawn(move || {
        let res = client.get_account_usage().map_err(|e| e.to_string());
        let _ = tx.send(res);
    });
    state.account_rx = Some(rx);
}

/// Drain any pending result from the in-flight Account fetch.
/// Called once per main-loop iteration before reading events.
fn drain_account_rx(state: &mut AppState) {
    let Some(rx) = state.account_rx.as_ref() else {
        return;
    };
    match rx.try_recv() {
        Ok(Ok(resp)) => {
            state.account.usage = Some(resp);
            state.account.last_error = None;
            state.account.scroll_offset = 0;
            state.account.loading = false;
            state.account_rx = None;
        }
        Ok(Err(e)) => {
            state.account.last_error = Some(e);
            state.account.loading = false;
            state.account_rx = None;
        }
        Err(std::sync::mpsc::TryRecvError::Empty) => {}
        Err(std::sync::mpsc::TryRecvError::Disconnected) => {
            // Worker died without sending — clear the in-flight flag.
            state.account.loading = false;
            state.account_rx = None;
        }
    }
}

// ---- Modal handling ----

fn handle_modal_key(k: KeyEvent, client: &AdminClient, state: &mut AppState) {
    let modal = std::mem::replace(&mut state.modal, Modal::None);
    let next = match modal {
        Modal::TestProvider(m) => handle_test_key(k, client, m),
        Modal::None => Modal::None,
        Modal::ProviderForm(m) => handle_form_key(k, client, state, m),
        Modal::DeleteConfirm(m) => handle_delete_key(k, client, state, m),
        Modal::Help => match k.code {
            KeyCode::Esc | KeyCode::Char('q') | KeyCode::Char('?') => Modal::None,
            _ => Modal::Help,
        },
        Modal::QuotaForm(m) => handle_quota_form_key(k, client, state, m),
    };
    state.modal = next;
}

fn open_test_modal(state: &mut AppState) {
    let Some(prov) = state.selected_credential() else {
        return;
    };
    let suggested = match prov.kind.as_str() {
        "anthropic" => "claude-3-5-haiku-latest",
        "zai" => "glm-4.5-air",
        "deepseek" => "deepseek-chat",
        "openai" => "gpt-4o-mini",
        "kimi" => "kimi-k2-0711-preview",
        _ => "",
    };
    state.modal = Modal::TestProvider(TestProviderModal {
        credential_name: prov.name.clone(),
        model_input: suggested.into(),
        state: TestState::Editing,
    });
}

fn handle_test_key(k: KeyEvent, client: &AdminClient, mut m: TestProviderModal) -> Modal {
    match (&m.state, k.code) {
        (_, KeyCode::Esc) => Modal::None,
        (TestState::Editing, KeyCode::Enter) => {
            m.state = TestState::InFlight;
            // ureq is blocking — fire it inline. UI redraws after this returns.
            let result = client.test_credential(&m.credential_name, &m.model_input);
            m.state = match result {
                Ok(r) => TestState::Done(r),
                Err(e) => TestState::Failed(e.to_string()),
            };
            Modal::TestProvider(m)
        }
        (TestState::Editing, KeyCode::Backspace) => {
            m.model_input.pop();
            Modal::TestProvider(m)
        }
        (TestState::Editing, KeyCode::Char(c)) => {
            m.model_input.push(c);
            Modal::TestProvider(m)
        }
        _ => Modal::TestProvider(m),
    }
}

fn open_edit_modal(state: &mut AppState) {
    let Some(prov) = state.selected_credential() else {
        return;
    };
    if ProviderKind::parse(&prov.kind).is_none() {
        let msg = format!("kind '{}' can only be edited in the web UI", prov.kind);
        state.flash_error(msg);
        return;
    }
    let modal = ProviderFormModal::from_credential(state.credentials_selected, prov);
    state.modal = Modal::ProviderForm(modal);
}

fn open_add_modal(state: &mut AppState) {
    state.modal = Modal::ProviderForm(ProviderFormModal::new_for_add());
}

fn open_delete_modal(state: &mut AppState) {
    let cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => return,
    };
    let credential_index = state.credentials_selected;
    let credential = match cfg.credentials.get(credential_index) {
        Some(c) => c,
        None => return,
    };
    let blocking_refs = crate::validate::credential_references(&credential.name, &cfg);
    state.modal = Modal::DeleteConfirm(DeleteConfirmModal {
        credential_index,
        credential_name: credential.name.clone(),
        blocking_refs,
    });
}

fn handle_delete_key(
    k: crossterm::event::KeyEvent,
    client: &AdminClient,
    state: &mut AppState,
    m: DeleteConfirmModal,
) -> Modal {
    match k.code {
        KeyCode::Esc | KeyCode::Char('n') => Modal::None,
        KeyCode::Char('y') if m.blocking_refs.is_empty() => {
            let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
                Some(c) => c,
                None => {
                    state.flash_error("delete failed: config not loaded");
                    return Modal::None;
                }
            };
            if m.credential_index >= cfg.credentials.len() {
                state.flash_error("delete failed: credential index out of range");
                return Modal::None;
            }
            cfg.credentials.remove(m.credential_index);
            match client.put_config(&cfg) {
                Ok(updated) => {
                    state.set_config(Ok(updated));
                    state.flash(format!("deleted {}", m.credential_name));
                    Modal::None
                }
                Err(e) => {
                    state.flash_error(format!("delete failed: {e}"));
                    Modal::None
                }
            }
        }
        // Blocked state: only Esc closes.
        _ => Modal::DeleteConfirm(m),
    }
}

/// Save the credential form: browser logins run their OAuth dance, every
/// other auth kind is a plain config PUT.
fn submit_provider_form(client: &AdminClient, state: &mut AppState, m: ProviderFormModal) -> Modal {
    if m.auth_kind.is_browser_login() {
        return match m.mode {
            FormMode::Add => submit_oauth_add(client, state, m), // Task 8
            FormMode::Edit { .. } => submit_oauth_edit(client, state, m),
        };
    }
    submit_non_oauth_save(client, state, m)
}

fn handle_form_key(
    k: KeyEvent,
    client: &AdminClient,
    state: &mut AppState,
    mut m: ProviderFormModal,
) -> Modal {
    match (&m.state, k.code) {
        (_, KeyCode::Esc) => Modal::None,

        (FormState::Editing, KeyCode::Down) => {
            m.focused = m.focused.next(m.auth_kind, m.kind);
            Modal::ProviderForm(m)
        }
        (FormState::Editing, KeyCode::Up) => {
            m.focused = m.focused.prev(m.auth_kind, m.kind);
            Modal::ProviderForm(m)
        }
        (FormState::Editing, KeyCode::Left) => {
            cycle_field_value(&mut m, false);
            Modal::ProviderForm(m)
        }
        (FormState::Editing, KeyCode::Right) => {
            cycle_field_value(&mut m, true);
            Modal::ProviderForm(m)
        }
        (FormState::Editing, KeyCode::Enter) if m.focused == FormField::Save => {
            submit_provider_form(client, state, m)
        }
        (FormState::OAuthAwaitingCode { .. }, KeyCode::Backspace) => {
            if let FormState::OAuthAwaitingCode { code_input, .. } = &mut m.state {
                code_input.pop();
            }
            Modal::ProviderForm(m)
        }
        (FormState::OAuthAwaitingCode { .. }, KeyCode::Char(c)) => {
            if let FormState::OAuthAwaitingCode { code_input, .. } = &mut m.state {
                code_input.push(c);
            }
            Modal::ProviderForm(m)
        }
        (FormState::OAuthAwaitingCode { .. }, KeyCode::Enter) => {
            let awaiting = m.state.clone();
            let (state_id, code, credential_name) = match (&m.state, &m.mode) {
                (
                    FormState::OAuthAwaitingCode {
                        state_id,
                        code_input,
                        ..
                    },
                    _,
                ) => (state_id.clone(), code_input.clone(), m.name.clone()),
                _ => unreachable!(),
            };
            let device_login = m.auth_kind == AuthInputKind::LoginMuse;
            if !device_login && code.trim().is_empty() {
                m.error = Some("paste the authorization code first".into());
                return Modal::ProviderForm(m);
            }
            m.state = FormState::OAuthExchanging;
            let auth_kind = m.auth_kind;
            let result = match auth_kind {
                AuthInputKind::OAuthOpenAi => {
                    client.oauth_complete_openai(&state_id, code.trim(), &credential_name)
                }
                AuthInputKind::LoginMuse => client.oauth_complete_muse(&state_id, &credential_name),
                _ => client.oauth_complete(&state_id, code.trim(), &credential_name),
            };
            match result {
                // Not approved yet: keep the code on screen so the user can
                // finish in the browser and press Enter again.
                Ok(resp) if resp.pending => {
                    m.state = awaiting;
                    m.error = Some(
                        resp.error
                            .unwrap_or_else(|| "not approved yet — approve in the browser".into()),
                    );
                    Modal::ProviderForm(m)
                }
                Ok(resp) if resp.success => {
                    if let Some(updated) = resp.config {
                        state.set_config(Ok(updated));
                    } else {
                        state.set_config(client.get_config().map_err(|e| e.to_string()));
                    }
                    state.flash(format!("OAuth complete — {credential_name} updated"));
                    Modal::None
                }
                Ok(resp) => {
                    m.state = FormState::Failed(
                        resp.error.unwrap_or_else(|| "unknown OAuth failure".into()),
                    );
                    Modal::ProviderForm(m)
                }
                Err(e) => {
                    m.state = FormState::Failed(e.to_string());
                    Modal::ProviderForm(m)
                }
            }
        }
        (FormState::Editing, KeyCode::Backspace) => {
            edit_focused_text(&mut m, |s| {
                s.pop();
            });
            Modal::ProviderForm(m)
        }
        (FormState::Editing, KeyCode::Char(c)) => {
            edit_focused_text(&mut m, |s| s.push(c));
            Modal::ProviderForm(m)
        }
        (FormState::Failed(_), KeyCode::Enter) if m.focused == FormField::Save => {
            // Retry: drop back to Editing and re-submit.
            m.state = FormState::Editing;
            m.error = None;
            handle_form_key(k, client, state, m)
        }
        _ => Modal::ProviderForm(m),
    }
}

fn submit_non_oauth_save(
    client: &AdminClient,
    state: &mut AppState,
    mut m: ProviderFormModal,
) -> Modal {
    use crate::validate::{FormInputs, validate_provider_form};
    use hub_api::AuthPayload;

    let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => {
            m.error = Some("config not loaded".into());
            return Modal::ProviderForm(m);
        }
    };

    let auth_value = m.auth_value.clone();
    let auth = match m.auth_kind {
        AuthInputKind::ApiKey => AuthPayload::ApiKey { value: auth_value },
        AuthInputKind::Bearer => AuthPayload::Bearer { value: auth_value },
        AuthInputKind::OAuthAnthropic | AuthInputKind::OAuthOpenAi | AuthInputKind::LoginMuse => {
            unreachable!("OAuth handled separately")
        }
    };

    let (editing_index, original_name) = match &m.mode {
        FormMode::Add => (None, None),
        FormMode::Edit {
            original_index,
            original_name,
        } => (Some(*original_index), Some(original_name.as_str())),
    };

    let input = FormInputs {
        name: &m.name,
        kind: m.kind.label(),
        anthropic_base_url: Some(&m.anthropic_base_url),
        openai_base_url: Some(&m.openai_base_url),
        thinking_mode: m.thinking_mode.as_option(),
        format_mode: m.format_mode.as_option(),
        sanitize_empty_tools: m.sanitize_empty_tools,
        mode: m.provider_mode,

        max_concurrent: m.max_concurrent,
        auth: &auth,
        editing_index,
        original_name,
    };

    let credential = match validate_provider_form(&input, &cfg) {
        Ok(c) => c,
        Err(e) => {
            m.error = Some(format!("{e}"));
            return Modal::ProviderForm(m);
        }
    };

    let display_name = credential.name.clone();
    match &m.mode {
        FormMode::Add => cfg.credentials.push(credential),
        FormMode::Edit { original_index, .. } => {
            if *original_index >= cfg.credentials.len() {
                m.error = Some("credential list changed; press Esc and reopen".into());
                return Modal::ProviderForm(m);
            }
            cfg.credentials[*original_index] = credential;
        }
    }

    m.state = FormState::Saving;
    match client.put_config(&cfg) {
        Ok(updated) => {
            state.set_config(Ok(updated));
            let action = match m.mode {
                FormMode::Add => "added",
                FormMode::Edit { .. } => "updated",
            };
            state.flash(format!("{action} {display_name}"));
            Modal::None
        }
        Err(e) => {
            m.state = FormState::Failed(e.to_string());
            Modal::ProviderForm(m)
        }
    }
}

fn cycle_field_value(m: &mut ProviderFormModal, forward: bool) {
    m.error = None;
    match m.focused {
        FormField::Kind => {
            let prev = m.kind;
            m.kind = if forward {
                m.kind.cycle_next()
            } else {
                m.kind.cycle_prev()
            };
            if m.kind != ProviderKind::Minimax {
                m.thinking_mode = crate::app::ThinkingModeInput::Unset;
            }
            // Re-derive endpoint URLs from the new kind's defaults, but only
            // in the add flow and only into fields that still hold an
            // auto-fill value — empty, or exactly the PREVIOUS kind's
            // default. That way cycling through several kinds keeps each
            // buffer in sync with whichever kind is currently selected,
            // instead of leaving a stale default from an earlier kind
            // behind. Genuine user-typed text (anything else) is never
            // touched.
            if matches!(m.mode, FormMode::Add) {
                let (prev_anthropic_default, prev_openai_default) = prev.default_urls();
                let (new_anthropic_default, new_openai_default) = m.kind.default_urls();

                let anthropic_is_autofill = m.anthropic_base_url.is_empty()
                    || Some(m.anthropic_base_url.as_str()) == prev_anthropic_default;
                if anthropic_is_autofill {
                    m.anthropic_base_url = new_anthropic_default.unwrap_or_default().to_string();
                }

                let openai_is_autofill = m.openai_base_url.is_empty()
                    || Some(m.openai_base_url.as_str()) == prev_openai_default;
                if openai_is_autofill {
                    m.openai_base_url = new_openai_default.unwrap_or_default().to_string();
                }
            }
        }
        FormField::FormatMode => {
            m.format_mode = if forward {
                m.format_mode.cycle_next()
            } else {
                m.format_mode.cycle_prev()
            };
        }
        FormField::ThinkingMode => {
            m.thinking_mode = if forward {
                m.thinking_mode.cycle_next()
            } else {
                m.thinking_mode.cycle_prev()
            };
        }
        FormField::SanitizeEmptyTools => {
            m.sanitize_empty_tools = !m.sanitize_empty_tools;
        }
        FormField::Mode => {
            m.provider_mode = if forward {
                m.provider_mode.cycle_next()
            } else {
                m.provider_mode.cycle_prev()
            };
        }
        FormField::AuthKind => {
            m.auth_kind = if forward {
                m.auth_kind.cycle()
            } else {
                m.auth_kind.cycle_back()
            };
            // If switching to a kind without AuthValue, move focus off it.
            if m.auth_kind.is_browser_login() && m.focused == FormField::AuthValue {
                m.focused = FormField::AuthKind;
            }
        }
        _ => {}
    }
}

fn edit_focused_text(m: &mut ProviderFormModal, f: impl FnOnce(&mut String)) {
    m.error = None;
    let target: Option<&mut String> = match m.focused {
        FormField::Name => Some(&mut m.name),
        FormField::AnthropicBaseUrl => Some(&mut m.anthropic_base_url),
        FormField::OpenaiBaseUrl => Some(&mut m.openai_base_url),
        FormField::AuthValue => Some(&mut m.auth_value),
        _ => None,
    };
    if let Some(s) = target {
        f(s);
    }
}

/// The auth a credential holds while its browser login is still pending: the
/// login's own type with no tokens yet, so it serves nothing until signed in.
fn pending_login_auth(kind: AuthInputKind) -> hub_api::AuthPayload {
    use hub_api::AuthPayload;
    match kind {
        AuthInputKind::OAuthAnthropic => AuthPayload::AnthropicOAuth {
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at_ms: 0,
        },
        AuthInputKind::OAuthOpenAi => AuthPayload::OpenAiOAuth {
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at_ms: 0,
        },
        AuthInputKind::ApiKey | AuthInputKind::Bearer | AuthInputKind::LoginMuse => {
            AuthPayload::Bearer {
                value: String::new(),
            }
        }
    }
}

fn submit_oauth_add(client: &AdminClient, state: &mut AppState, mut m: ProviderFormModal) -> Modal {
    use crate::validate::{FormInputs, validate_provider_form};
    use hub_api::AuthPayload;

    let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => {
            m.error = Some("config not loaded".into());
            return Modal::ProviderForm(m);
        }
    };

    // Retry path: a previous Add+OAuth attempt already PUT this credential but
    // oauth_start failed. The credential is already in the daemon — skip the
    // re-add (which would trip duplicate-name validation) and re-run the
    // OAuth dance.
    let already_added =
        !m.name.trim().is_empty() && cfg.credentials.iter().any(|p| p.name == m.name.trim());

    if !already_added {
        // The login fills in the auth: validate everything else with a
        // stand-in that has no value to check, then store the pending auth.
        let stand_in = AuthPayload::AnthropicOAuth {
            access_token: String::new(),
            refresh_token: String::new(),
            expires_at_ms: 0,
        };
        let input = FormInputs {
            name: &m.name,
            kind: m.kind.label(),
            anthropic_base_url: Some(&m.anthropic_base_url),
            openai_base_url: Some(&m.openai_base_url),
            thinking_mode: m.thinking_mode.as_option(),
            format_mode: m.format_mode.as_option(),
            sanitize_empty_tools: m.sanitize_empty_tools,
            mode: m.provider_mode,

            max_concurrent: m.max_concurrent,
            auth: &stand_in,
            editing_index: None,
            original_name: None,
        };
        let mut credential = match validate_provider_form(&input, &cfg) {
            Ok(c) => c,
            Err(e) => {
                m.error = Some(format!("{e}"));
                return Modal::ProviderForm(m);
            }
        };
        credential.auth = pending_login_auth(m.auth_kind);

        cfg.credentials.push(credential);

        m.state = FormState::Saving;
        match client.put_config(&cfg) {
            Ok(updated) => state.set_config(Ok(updated)),
            Err(e) => {
                m.state = FormState::Failed(format!("PUT failed (credential not added): {e}"));
                return Modal::ProviderForm(m);
            }
        }
    }

    let new_credential_name = m.name.trim().to_string();

    // Credential exists in daemon config. Run OAuth dance.
    m.state = FormState::Saving;
    let start_result = match m.auth_kind {
        AuthInputKind::OAuthOpenAi => client.oauth_start_openai(&new_credential_name),
        AuthInputKind::LoginMuse => client.oauth_start_muse(&new_credential_name),
        _ => client.oauth_start(&new_credential_name),
    };
    match start_result {
        Ok(resp) => {
            let auth_url = resp.authorization_url.clone();
            m.state = FormState::OAuthAwaitingCode {
                authorization_url: resp.authorization_url,
                state_id: resp.state_id,
                code_input: String::new(),
                user_code: resp.user_code,
            };
            if auth_url.starts_with("http") {
                match open_url(&auth_url) {
                    Ok(()) => state.flash("opening authorization URL in your browser…"),
                    Err(e) => state.flash_error(format!(
                        "could not auto-open browser ({e}); copy the URL above"
                    )),
                }
            } else {
                state.flash(&auth_url);
            }
        }
        Err(e) => {
            m.state = FormState::Failed(format!(
                "oauth_start failed: {e}. Press Enter to retry, or Esc to abort."
            ));
        }
    }
    Modal::ProviderForm(m)
}

// ---- Quota form handlers ----

fn open_quota_edit_modal(state: &mut AppState) {
    let cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()) {
        Some(c) => c,
        None => return,
    };
    let idx = state.quota_selected;
    let quota = match cfg.quota.get(idx) {
        Some(q) => q,
        None => return,
    };
    state.modal = Modal::QuotaForm(QuotaFormModal::from_rule(idx, quota));
}

fn delete_quota_rule(client: &AdminClient, state: &mut AppState) {
    let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => return,
    };
    let idx = state.quota_selected;
    if idx >= cfg.quota.len() {
        return;
    }
    cfg.quota.remove(idx);
    match save_config_state(client, &cfg, state) {
        Ok(updated) => {
            state.set_config(Ok(updated));
            state.flash("quota rule deleted");
        }
        Err(e) => state.flash_error(format!("delete failed: {e}")),
    }
}

fn toggle_affinity(client: &AdminClient, state: &mut AppState) {
    let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => return,
    };
    cfg.affinity.enabled = !cfg.affinity.enabled;
    match save_config_state(client, &cfg, state) {
        Ok(updated) => {
            let enabled = updated.affinity.enabled;
            state.set_config(Ok(updated));
            let status = if enabled { "enabled" } else { "disabled" };
            state.flash(format!("affinity {status}"));
        }
        Err(e) => state.flash_error(format!("toggle failed: {e}")),
    }
}

/// A typed whole number, optionally grouped in thousands with `,` or `_`.
/// Anything else is None, so a slip like `1,5` is never read as 15.
fn parse_grouped(text: &str) -> Option<u64> {
    let groups: Vec<&str> = text.split([',', '_']).collect();
    let digits_only = groups
        .iter()
        .all(|g| !g.is_empty() && g.bytes().all(|b| b.is_ascii_digit()));
    let grouped =
        groups.len() == 1 || (groups[0].len() <= 3 && groups[1..].iter().all(|g| g.len() == 3));
    if !digits_only || !grouped {
        return None;
    }
    groups.concat().parse().ok()
}

/// A quota limit field: blank means no limit.
fn parse_limit(field: &str, text: &str) -> Result<Option<u64>, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    parse_grouped(text).map(Some).ok_or_else(|| {
        format!("{field} must be a whole number like 1000 or 1,000 (blank = no limit)")
    })
}

fn parse_warn_pct(text: &str) -> Result<u8, String> {
    text.trim()
        .parse::<u8>()
        .ok()
        .filter(|pct| *pct <= 100)
        .ok_or_else(|| "warn % must be a number from 0 to 100".into())
}

/// The rule the form describes, or why it cannot be saved.
fn quota_from_form(m: &QuotaFormModal) -> Result<hub_api::QuotaPayload, String> {
    if m.provider.trim().is_empty() {
        return Err("provider is required".into());
    }
    if m.window.trim().is_empty() {
        return Err("window is required".into());
    }
    Ok(hub_api::QuotaPayload {
        provider: m.provider.trim().to_string(),
        window: m.window.trim().to_string(),
        max_requests: parse_limit("max requests", &m.max_requests)?,
        max_input_tokens: parse_limit("max input tokens", &m.max_input_tokens)?,
        max_output_tokens: parse_limit("max output tokens", &m.max_output_tokens)?,
        warn_pct: parse_warn_pct(&m.warn_pct)?,
    })
}

fn handle_quota_form_key(
    k: KeyEvent,
    client: &AdminClient,
    state: &mut AppState,
    mut m: QuotaFormModal,
) -> Modal {
    match k.code {
        KeyCode::Esc => Modal::None,
        KeyCode::Down => {
            m.focused = m.focused.next();
            Modal::QuotaForm(m)
        }
        KeyCode::Up => {
            m.focused = m.focused.prev();
            Modal::QuotaForm(m)
        }
        KeyCode::Enter if m.focused == QuotaField::Save => {
            // Submit
            let quota = match quota_from_form(&m) {
                Ok(q) => q,
                Err(e) => {
                    m.error = Some(e);
                    return Modal::QuotaForm(m);
                }
            };

            let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
                Some(c) => c,
                None => {
                    m.error = Some("config not loaded".into());
                    return Modal::QuotaForm(m);
                }
            };

            match &m.mode {
                FormMode::Add => cfg.quota.push(quota),
                FormMode::Edit { original_index, .. } => {
                    if *original_index >= cfg.quota.len() {
                        m.error = Some("quota list changed; press Esc and reopen".into());
                        return Modal::QuotaForm(m);
                    }
                    cfg.quota[*original_index] = quota;
                }
            }

            match save_config_via_client(client, &cfg, state) {
                Ok(updated) => {
                    state.set_config(Ok(updated));
                    let action = match m.mode {
                        FormMode::Add => "added",
                        FormMode::Edit { .. } => "updated",
                    };
                    state.flash(format!("quota rule {action}"));
                    Modal::None
                }
                Err(e) => {
                    m.error = Some(format!("save failed: {e}"));
                    Modal::QuotaForm(m)
                }
            }
        }
        KeyCode::Backspace => {
            edit_quota_text(&mut m, |s| {
                s.pop();
            });
            Modal::QuotaForm(m)
        }
        KeyCode::Char(c) => {
            edit_quota_text(&mut m, |s| s.push(c));
            Modal::QuotaForm(m)
        }
        _ => Modal::QuotaForm(m),
    }
}

fn edit_quota_text(m: &mut QuotaFormModal, f: impl FnOnce(&mut String)) {
    m.error = None;
    let target: Option<&mut String> = match m.focused {
        QuotaField::Provider => Some(&mut m.provider),
        QuotaField::Window => Some(&mut m.window),
        QuotaField::MaxRequests => Some(&mut m.max_requests),
        QuotaField::MaxInputTokens => Some(&mut m.max_input_tokens),
        QuotaField::MaxOutputTokens => Some(&mut m.max_output_tokens),
        QuotaField::WarnPct => Some(&mut m.warn_pct),
        QuotaField::Save => None,
    };
    if let Some(s) = target {
        f(s);
    }
}

// ---- Dual-mode save helpers ----

/// Save config through the admin API when connected; otherwise require proxy.
fn save_config_state(
    client: &AdminClient,
    cfg: &hub_api::ConfigPayload,
    state: &AppState,
) -> Result<hub_api::ConfigPayload, String> {
    if state.mode == AppMode::Connected {
        client.put_config(cfg).map_err(|e| e.to_string())
    } else {
        Err(proxy_required_message())
    }
}

/// Save config through the admin API when connected; otherwise require proxy.
fn save_config_via_client(
    client: &AdminClient,
    cfg: &hub_api::ConfigPayload,
    state: &AppState,
) -> Result<hub_api::ConfigPayload, String> {
    if state.mode == AppMode::Connected {
        client.put_config(cfg).map_err(|e| e.to_string())
    } else {
        Err(proxy_required_message())
    }
}

fn submit_oauth_edit(
    client: &AdminClient,
    state: &mut AppState,
    mut m: ProviderFormModal,
) -> Modal {
    use crate::validate::{FormInputs, validate_provider_form};

    let (original_index, original_name) = match &m.mode {
        FormMode::Edit {
            original_index,
            original_name,
        } => (*original_index, original_name.clone()),
        FormMode::Add => unreachable!("submit_oauth_edit only called on Edit"),
    };

    let mut cfg = match state.config.as_ref().and_then(|r| r.as_ref().ok()).cloned() {
        Some(c) => c,
        None => {
            m.error = Some("config not loaded".into());
            return Modal::ProviderForm(m);
        }
    };

    // Preserve original auth — we run OAuth dance after PUT lands. It is not
    // validated: a login that was cancelled left it empty, and this one
    // fills it in.
    let original_auth = cfg
        .credentials
        .get(original_index)
        .map(|p| p.auth.clone())
        .unwrap_or_else(|| pending_login_auth(m.auth_kind));

    let input = FormInputs {
        name: &m.name,
        kind: m.kind.label(),
        anthropic_base_url: Some(&m.anthropic_base_url),
        openai_base_url: Some(&m.openai_base_url),
        thinking_mode: m.thinking_mode.as_option(),
        format_mode: m.format_mode.as_option(),
        sanitize_empty_tools: m.sanitize_empty_tools,
        mode: m.provider_mode,

        max_concurrent: m.max_concurrent,
        auth: &pending_login_auth(AuthInputKind::OAuthAnthropic),
        editing_index: Some(original_index),
        original_name: Some(&original_name),
    };
    let mut credential = match validate_provider_form(&input, &cfg) {
        Ok(c) => c,
        Err(e) => {
            m.error = Some(format!("{e}"));
            return Modal::ProviderForm(m);
        }
    };

    credential.auth = original_auth;

    // Detect whether non-auth fields changed; if so, PUT first.
    let dirty = if original_index < cfg.credentials.len() {
        let prev = &cfg.credentials[original_index];
        prev.name != credential.name
            || prev.kind != credential.kind
            || prev.mode != credential.mode
            || prev.enabled != credential.enabled
            || prev.anthropic_base_url != credential.anthropic_base_url
            || prev.openai_base_url != credential.openai_base_url
            || prev.thinking_mode != credential.thinking_mode
            // An unset format means `both`, which the form sends explicitly.
            || FormatModeInput::from_option(prev.format_mode.as_deref()) != m.format_mode
            || prev.sanitize_empty_tools != credential.sanitize_empty_tools
    } else {
        m.error = Some("credential list changed; press Esc and reopen".into());
        return Modal::ProviderForm(m);
    };

    let new_credential_name = credential.name.clone();
    cfg.credentials[original_index] = credential;

    if dirty {
        m.state = FormState::Saving;
        match client.put_config(&cfg) {
            // PUT succeeded — non-auth fields are now live in the daemon.
            // If oauth_start fails below, the modal goes to Failed but
            // those field changes remain persisted (intentional).
            Ok(updated) => state.set_config(Ok(updated)),
            Err(e) => {
                m.state = FormState::Failed(e.to_string());
                return Modal::ProviderForm(m);
            }
        }
    }

    // Now kick off the OAuth dance. Daemon will look up by `new_credential_name`.
    m.state = FormState::Saving;
    let start_result = match m.auth_kind {
        AuthInputKind::OAuthOpenAi => client.oauth_start_openai(&new_credential_name),
        AuthInputKind::LoginMuse => client.oauth_start_muse(&new_credential_name),
        _ => client.oauth_start(&new_credential_name),
    };
    match start_result {
        Ok(resp) => {
            let auth_url = resp.authorization_url.clone();
            m.state = FormState::OAuthAwaitingCode {
                authorization_url: resp.authorization_url,
                state_id: resp.state_id,
                code_input: String::new(),
                user_code: resp.user_code,
            };
            if auth_url.starts_with("http") {
                match open_url(&auth_url) {
                    Ok(()) => state.flash("opening authorization URL in your browser…"),
                    Err(e) => state.flash_error(format!(
                        "could not auto-open browser ({e}); copy the URL above"
                    )),
                }
            } else {
                state.flash(&auth_url);
            }
        }
        Err(e) => {
            m.state = FormState::Failed(e.to_string());
        }
    }
    Modal::ProviderForm(m)
}

#[cfg(test)]
mod startup_flow_tests {
    use super::*;

    #[test]
    fn connected_proxy_uses_connected_flow() {
        assert_eq!(decide_startup_flow(true), StartupFlow::Connected);
    }

    #[test]
    fn offline_requires_proxy() {
        assert_eq!(decide_startup_flow(false), StartupFlow::ProxyRequired);
    }

    #[test]
    fn proxy_required_message_says_where_the_config_lives() {
        let msg = proxy_required_message();
        assert!(msg.contains("in the database"));
        assert!(msg.contains("proxy daemon"));
        assert!(msg.contains("llm-hub"));
    }
}

#[cfg(test)]
mod modal_key_tests {
    use super::*;
    use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
    use hub_api::{AffinityPayload, ConfigPayload, RecentRequestItem, RecentRequestsResponse};

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    fn client() -> AdminClient {
        AdminClient::new("http://127.0.0.1:9")
    }

    fn app_state_with_config() -> AppState {
        let mut state = AppState::new();
        state.set_config(Ok(ConfigPayload {
            port: 3456,
            credentials: Vec::new(),
            models: Vec::new(),
            quota: Vec::new(),
            affinity: AffinityPayload::default(),
            router: Default::default(),
        }));
        state
    }

    fn recent_item(id: &str) -> RecentRequestItem {
        RecentRequestItem {
            id: id.to_string(),
            user_id: None,
            api_key_id: None,
            started_at_ms: 1_700_000_000_000,
            finished_at_ms: None,
            provider: "anthropic".to_string(),
            model: "claude-sonnet-4".to_string(),
            status: "started".to_string(),
            input_tokens: None,
            output_tokens: None,
            cache_read_tokens: None,
            cache_creation_tokens: None,
            cost_usd: None,
            error_message: None,
            translation_direction: None,
            upstream_model: None,
        }
    }

    #[test]
    fn requests_r_reload_resets_selection_and_scroll() {
        let client = client();
        let mut state = AppState::new();
        state.set_view(View::Requests);
        state.set_recent(Ok(RecentRequestsResponse {
            items: vec![recent_item("old-1"), recent_item("old-2")],
            total_count: 2,
        }));
        state.requests.selected = 1;
        state.requests.scroll_offset = 1;

        handle_key(
            key(KeyCode::Char('r')),
            &client,
            &mut state,
            Rect::new(0, 0, 80, 24),
        );

        assert_eq!(state.requests.selected, 0);
        assert_eq!(state.requests.scroll_offset, 0);
    }

    /// A config holding credential `name`, a model entry targeting it, and a
    /// quota rule naming it.
    fn state_with_referenced_credential(name: &str) -> AppState {
        use hub_api::{
            AuthPayload, CredentialPayload, ModelEntryPayload, ModelTargetPayload, QuotaPayload,
            RoutingStrategyPayload,
        };

        let mut state = app_state_with_config();
        let mut cfg = state.config.take().and_then(Result::ok).expect("config");
        cfg.credentials = vec![CredentialPayload {
            name: name.into(),
            kind: "anthropic".into(),
            mode: Some("enabled".into()),
            enabled: true,
            auth: AuthPayload::ApiKey { value: "k".into() },
            anthropic_base_url: None,
            openai_base_url: None,
            thinking_mode: None,
            format_mode: None,
            max_concurrent: None,
            sanitize_empty_tools: None,
            display_name: None,
        }];
        cfg.models = vec![ModelEntryPayload {
            name: "claude-*".into(),
            strategy: RoutingStrategyPayload::default(),
            targets: vec![ModelTargetPayload {
                credential: name.into(),
                model: "*".into(),
                thinking_level: None,
                thinking_force: false,
                format: None,
            }],
        }];
        cfg.quota = vec![QuotaPayload {
            provider: name.into(),
            window: "1d".into(),
            max_requests: Some(10),
            max_input_tokens: None,
            max_output_tokens: None,
            warn_pct: 80,
        }];
        state.set_config(Ok(cfg));
        state
    }

    fn edit_form_set_to(name: &str, mode: crate::app::ProviderModeInput) -> ProviderFormModal {
        let mut m = ProviderFormModal::new_for_add();
        m.mode = FormMode::Edit {
            original_index: 0,
            original_name: name.to_string(),
        };
        m.name = name.to_string();
        m.provider_mode = mode;
        m.auth_value = "k".into();
        m
    }

    #[test]
    fn disabling_a_credential_named_by_a_model_is_refused_inline() {
        let client = client();
        let mut state = state_with_referenced_credential("zai");
        let form = edit_form_set_to("zai", crate::app::ProviderModeInput::Disabled);

        let modal = submit_provider_form(&client, &mut state, form);

        let Modal::ProviderForm(m) = modal else {
            panic!("expected the form back");
        };
        let err = m.error.expect("inline error");
        assert!(err.contains("model 'claude-*'"), "{err}");
        assert!(matches!(m.state, FormState::Editing), "no PUT attempted");
    }

    #[test]
    fn parking_a_credential_named_by_a_model_is_sent_to_the_daemon() {
        let client = client();
        let mut state = state_with_referenced_credential("zai");
        let form = edit_form_set_to("zai", crate::app::ProviderModeInput::Monitor);

        // The PUT fails (no daemon on the test port): the point is that it
        // was attempted rather than refused up front.
        let modal = submit_provider_form(&client, &mut state, form);

        let Modal::ProviderForm(m) = modal else {
            panic!("expected the form back");
        };
        assert!(m.error.is_none());
        assert!(matches!(m.state, FormState::Failed(_)));
    }

    #[test]
    fn deleting_a_referenced_credential_lists_models_and_quota_rules() {
        let mut state = state_with_referenced_credential("zai");
        state.credentials_selected = 0;

        open_delete_modal(&mut state);

        let Modal::DeleteConfirm(m) = &state.modal else {
            panic!("expected the delete modal");
        };
        assert_eq!(m.credential_name, "zai");
        assert_eq!(
            m.blocking_refs,
            vec!["model 'claude-*'".to_string(), "quota rule 0".to_string()]
        );
    }

    #[test]
    fn models_section_is_read_only() {
        let client = client();
        let mut state = state_with_referenced_credential("zai");
        state.mode = AppMode::Connected;
        state.view = View::Config;
        state.config_section = ConfigSection::Models;
        let before = state.config.clone().unwrap().unwrap().models;

        for c in ['a', 'e', 'd'] {
            handle_config_key(key(KeyCode::Char(c)), &client, &mut state);
            assert!(matches!(state.modal, Modal::None), "'{c}' opened a modal");
        }
        assert_eq!(state.config.clone().unwrap().unwrap().models, before);
    }

    #[test]
    fn provider_form_down_and_up_move_focus() {
        let client = client();
        let mut state = app_state_with_config();
        let modal = handle_form_key(
            key(KeyCode::Down),
            &client,
            &mut state,
            ProviderFormModal::new_for_add(),
        );
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.focused, FormField::Kind);

        let modal = handle_form_key(key(KeyCode::Up), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.focused, FormField::Name);
    }

    #[test]
    fn provider_form_tab_no_longer_moves_focus() {
        let client = client();
        let mut state = app_state_with_config();
        let modal = handle_form_key(
            key(KeyCode::Tab),
            &client,
            &mut state,
            ProviderFormModal::new_for_add(),
        );
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.focused, FormField::Name);
    }

    #[test]
    fn provider_form_kind_change_prefills_empty_urls_in_add_flow() {
        let client = client();
        let mut state = app_state_with_config();
        let mut m = ProviderFormModal::new_for_add();
        m.focused = FormField::Kind;
        // Start from Codex (both URL buffers untouched) and cycle forward
        // one step to Minimax, its immediate successor.
        m.kind = ProviderKind::Codex;
        assert!(m.anthropic_base_url.is_empty());
        assert!(m.openai_base_url.is_empty());

        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };

        assert_eq!(m.kind, ProviderKind::Minimax);
        assert_eq!(m.anthropic_base_url, "https://api.minimaxi.com/anthropic");
        assert_eq!(m.openai_base_url, "https://api.minimaxi.com/v1");
    }

    #[test]
    fn provider_form_kind_change_does_not_overwrite_typed_url() {
        let client = client();
        let mut state = app_state_with_config();
        let mut m = ProviderFormModal::new_for_add();
        m.focused = FormField::Kind;
        m.anthropic_base_url = "https://custom.example.com".into();

        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };

        assert_eq!(m.kind, ProviderKind::Zai);
        // User-typed value survives the kind change untouched.
        assert_eq!(m.anthropic_base_url, "https://custom.example.com");
        // The other, still-empty buffer gets prefilled from Zai's defaults.
        assert_eq!(m.openai_base_url, "https://api.z.ai/api/paas/v4");
    }

    #[test]
    fn editing_a_catalog_kind_is_refused_instead_of_turning_it_into_anthropic() {
        let mut state = app_state_with_config();
        let Some(Ok(cfg)) = state.config.as_mut() else {
            panic!("expected a loaded config");
        };
        cfg.credentials.push(hub_api::CredentialPayload {
            name: "groq-1".into(),
            kind: "groq".into(),
            mode: None,
            enabled: true,
            auth: hub_api::AuthPayload::ApiKey { value: "k".into() },
            anthropic_base_url: None,
            openai_base_url: Some("https://api.groq.com/openai/v1".into()),
            thinking_mode: None,
            format_mode: None,
            max_concurrent: None,
            sanitize_empty_tools: None,
            display_name: None,
        });
        state.credentials_selected = 0;

        open_edit_modal(&mut state);

        assert!(matches!(state.modal, Modal::None));
        assert!(state.flash.is_some_and(|m| m.contains("web UI")));
    }

    #[test]
    fn provider_form_kind_change_does_not_prefill_in_edit_flow() {
        let client = client();
        let mut state = app_state_with_config();
        let payload = hub_api::CredentialPayload {
            name: "anthropic".into(),
            kind: "anthropic".into(),
            mode: None,
            enabled: true,
            auth: hub_api::AuthPayload::ApiKey { value: "k".into() },
            anthropic_base_url: None,
            openai_base_url: None,
            thinking_mode: None,
            format_mode: None,
            max_concurrent: None,
            sanitize_empty_tools: None,
            display_name: None,
        };
        let mut m = ProviderFormModal::from_credential(0, &payload);
        m.focused = FormField::Kind;
        assert!(m.anthropic_base_url.is_empty());
        assert!(m.openai_base_url.is_empty());

        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };

        assert_eq!(m.kind, ProviderKind::Zai);
        // Edit flow never prefills, even though both buffers were empty.
        assert!(m.anthropic_base_url.is_empty());
        assert!(m.openai_base_url.is_empty());
    }

    #[test]
    fn provider_form_kind_change_re_derives_stale_defaults_across_multiple_cycles() {
        let client = client();
        let mut state = app_state_with_config();
        let mut m = ProviderFormModal::new_for_add();
        m.focused = FormField::Kind;
        // A genuine user-typed value that doesn't match any kind's default.
        m.anthropic_base_url = "https://custom.example.com".into();

        // Anthropic -> Zai: openai_base_url (empty) is auto-filled with
        // Zai's defaults. The custom anthropic_base_url is untouched
        // because it isn't empty and doesn't match Anthropic's default.
        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(mut m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.kind, ProviderKind::Zai);
        assert_eq!(m.anthropic_base_url, "https://custom.example.com");
        assert_eq!(m.openai_base_url, "https://api.z.ai/api/paas/v4");

        // Now overwrite anthropic_base_url with Zai's own default so we can
        // prove the stale-bleed fix: cycling forward to DeepSeek (whose
        // anthropic default is None) must CLEAR it instead of leaving
        // Zai's host behind bound to a DeepSeek key.
        m.anthropic_base_url = "https://api.z.ai/api/anthropic".into();
        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.kind, ProviderKind::DeepSeek);
        assert!(
            m.anthropic_base_url.is_empty(),
            "stale Zai anthropic default must be cleared for a kind with no anthropic URL"
        );
        // openai_base_url held Zai's default (an auto-fill value), so it is
        // replaced with DeepSeek's default rather than left stale.
        assert_eq!(m.openai_base_url, "https://api.deepseek.com/v1");

        // Verify a genuine user-typed value survives a further kind
        // change: type a custom openai_base_url now, then cycle again.
        let mut m = m;
        m.openai_base_url = "https://custom-openai.example.com".into();
        let modal = handle_form_key(key(KeyCode::Right), &client, &mut state, m);
        let Modal::ProviderForm(m) = modal else {
            panic!("expected provider form modal");
        };
        assert_eq!(m.kind, ProviderKind::OpenAi);
        assert_eq!(m.openai_base_url, "https://custom-openai.example.com");
    }

    #[test]
    fn quota_form_enter_on_non_save_does_not_submit() {
        let client = client();
        let mut state = app_state_with_config();
        let mut form = QuotaFormModal::new_for_add();
        form.provider = "anthropic".into();
        form.window = "1d".into();
        form.focused = QuotaField::Provider;

        let modal = handle_quota_form_key(key(KeyCode::Enter), &client, &mut state, form);
        let Modal::QuotaForm(m) = modal else {
            panic!("expected quota form modal");
        };
        assert_eq!(m.focused, QuotaField::Provider);
        assert!(
            state
                .config
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .quota
                .is_empty()
        );
    }

    #[test]
    fn quota_form_down_can_focus_save() {
        let client = client();
        let mut state = app_state_with_config();
        let mut form = QuotaFormModal::new_for_add();
        form.focused = QuotaField::WarnPct;

        let modal = handle_quota_form_key(key(KeyCode::Down), &client, &mut state, form);
        let Modal::QuotaForm(m) = modal else {
            panic!("expected quota form modal");
        };
        assert_eq!(m.focused, QuotaField::Save);
    }

    #[test]
    fn quota_form_s_no_longer_submits() {
        let client = client();
        let mut state = app_state_with_config();
        let mut form = QuotaFormModal::new_for_add();
        form.provider = "anthropic".into();
        form.window = "1d".into();
        form.focused = QuotaField::Save;

        let modal = handle_quota_form_key(key(KeyCode::Char('s')), &client, &mut state, form);
        let Modal::QuotaForm(m) = modal else {
            panic!("expected quota form modal");
        };
        assert_eq!(m.warn_pct, "80");
        assert!(
            state
                .config
                .as_ref()
                .unwrap()
                .as_ref()
                .unwrap()
                .quota
                .is_empty()
        );
    }
}

#[cfg(test)]
mod mouse_hittest_tests {
    use super::*;

    fn term() -> Rect {
        Rect::new(0, 0, 80, 24)
    }

    #[test]
    fn tab_hit_picks_each_view() {
        let chunks = main_layout(term());
        let tabs_area = chunks[0];
        // First label " 1 Status " starts at x=1 (past left border) on row 1.
        // Confirm we land on Status near its midpoint and Config further right.
        let status_x = tabs_area.x + 5; // mid of " 1 Status "
        assert_eq!(
            tab_hit(status_x, tabs_area.y + 1, tabs_area),
            Some(View::Status)
        );

        // Walk to find each tab position, accounting for:
        //   left_pad(1) + title + right_pad(1) + divider(1)
        let labels = [
            " 1 Status ",
            " 2 Config ",
            " 3 Requests ",
            " 4 Usage ",
            " 5 Account ",
        ];
        let mut col = tabs_area.x + 1;
        let mut expected_views = ALL_VIEWS.iter();
        for (i, label) in labels.iter().enumerate() {
            if i > 0 {
                col += 1; // divider
            }
            let tab_width = label.chars().count() as u16 + 2; // +2 padding
            let mid_x = col + tab_width / 2;
            assert_eq!(
                tab_hit(mid_x, tabs_area.y + 1, tabs_area),
                Some(*expected_views.next().unwrap()),
                "clicking midpoint of tab {i} (col={mid_x}) should be {:?}",
                ALL_VIEWS[i],
            );
            col += tab_width;
        }
    }

    #[test]
    fn tab_hit_misses_off_row() {
        let chunks = main_layout(term());
        let tabs_area = chunks[0];
        assert_eq!(tab_hit(tabs_area.x + 5, tabs_area.y, tabs_area), None);
        assert_eq!(tab_hit(tabs_area.x + 5, tabs_area.y + 2, tabs_area), None);
    }

    #[test]
    fn table_row_hit_data_rows() {
        // Header at y=4, row 0 at y=5.
        let table = Rect::new(1, 4, 78, 10);
        assert_eq!(table_row_hit(10, 5, table, 3), Some(0));
        assert_eq!(table_row_hit(10, 6, table, 3), Some(1));
        assert_eq!(table_row_hit(10, 7, table, 3), Some(2));
    }

    #[test]
    fn table_row_hit_out_of_bounds() {
        let table = Rect::new(1, 4, 78, 10);
        // header row → no selection
        assert_eq!(table_row_hit(10, 4, table, 3), None);
        // row index past row_count
        assert_eq!(table_row_hit(10, 8, table, 3), None);
        // beside and below the table
        assert_eq!(table_row_hit(0, 5, table, 3), None);
        assert_eq!(table_row_hit(79, 5, table, 3), None);
        assert_eq!(table_row_hit(10, 13, table, 30), Some(8));
        assert_eq!(table_row_hit(10, 14, table, 30), None);
    }

    #[test]
    fn provider_toolbar_hit_picks_each_button() {
        // Below the tab bar (3), the border, the section tabs and the summary.
        let body = main_layout(term())[1];
        let toolbar =
            ui::config_toolbar_area(ConfigSection::Credentials, ui::config_content_area(body));
        assert_eq!(toolbar, Rect::new(1, 6, 78, 1));
        // "[a] Add" spans x=1..8, the gap 8..10, "[e/Enter] Edit" 10..24.
        for (x, action) in [
            (0, None),
            (1, Some(ProviderAction::Add)),
            (7, Some(ProviderAction::Add)),
            (8, None),
            (9, None),
            (10, Some(ProviderAction::Edit)),
            (23, Some(ProviderAction::Edit)),
            (24, None),
        ] {
            assert_eq!(
                toolbar_hit(x, 6, toolbar, PROVIDER_TOOLBAR),
                action,
                "x={x}"
            );
        }
        // Clicking off the toolbar row misses.
        assert_eq!(toolbar_hit(2, 5, toolbar, PROVIDER_TOOLBAR), None);
        assert_eq!(toolbar_hit(2, 7, toolbar, PROVIDER_TOOLBAR), None);
    }

    #[test]
    fn a_window_too_short_for_the_toolbar_has_no_hit_areas() {
        for height in 5..=9 {
            let body = main_layout(Rect::new(0, 0, 80, height))[1];
            let content = ui::config_content_area(body);
            let toolbar = ui::config_toolbar_area(ConfigSection::Credentials, content);
            let table = ui::config_table_area(ConfigSection::Credentials, content, 3);
            for y in 0..height {
                assert_eq!(
                    toolbar_hit(2, y, toolbar, PROVIDER_TOOLBAR),
                    None,
                    "{height}"
                );
                assert_eq!(table_row_hit(2, y, table, 3), None, "{height}");
            }
        }
    }

    #[test]
    fn usage_range_hit_picks_each_preset() {
        let area = Rect::new(0, 0, 40, 1);
        // " Today " spans x=0..7.
        assert_eq!(usage_range_hit(3, 0, area), Some(RangePreset::Today));
        // joiner "  " then " 7d " starts at x=9, spans 9..13.
        assert_eq!(usage_range_hit(10, 0, area), Some(RangePreset::D7));
        // Out-of-row click misses.
        assert_eq!(usage_range_hit(3, 1, area), None);
    }

    #[test]
    fn pos_in_rect_basic() {
        let r = Rect::new(2, 2, 10, 10);
        assert!(pos_in_rect(2, 2, r));
        assert!(pos_in_rect(11, 11, r));
        assert!(!pos_in_rect(12, 5, r));
        assert!(!pos_in_rect(5, 12, r));
        assert!(!pos_in_rect(1, 5, r));
    }
}

#[cfg(test)]
mod login_tests {
    use super::*;
    use crate::session::SavedSession;
    use serde_json::json;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn state_with_temp_session(name: &str) -> AppState {
        let mut state = AppState::new();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        state.session_path = std::env::temp_dir()
            .join(format!(
                "llm-hub-tui-app-{}-{nanos}-{name}",
                std::process::id()
            ))
            .join("tui.toml");
        state
    }

    #[test]
    fn startup_without_session_shows_login() {
        let client = AdminClient::new("http://127.0.0.1:9");
        let mut state = state_with_temp_session("nosession");
        start(&client, None, &mut state);
        assert_eq!(state.mode, AppMode::Login);
        assert_eq!(state.login.server_url, "http://127.0.0.1:9");
        assert_eq!(state.login.focus, LoginField::Username);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn status_401_returns_to_login() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/admin/status"))
            .respond_with(ResponseTemplate::new(401).set_body_json(json!({"error": {}})))
            .mount(&server)
            .await;
        let client = AdminClient::new("http://127.0.0.1:9");
        let mut state = state_with_temp_session("expired");
        let saved = SavedSession {
            server_url: server.uri(),
            token: "stale".into(),
        };
        crate::session::save(&state.session_path, &saved).unwrap();
        start(&client, Some(saved), &mut state);
        assert_eq!(state.mode, AppMode::Login);
        assert_eq!(state.login.server_url, server.uri());
        assert_eq!(crate::session::load(&state.session_path), None);

        // A 401 later on, while connected, also returns to the login form.
        state.mode = AppMode::Connected;
        let _ = client.get_status();
        check_unauthorized(&client, &mut state);
        assert_eq!(state.mode, AppMode::Login);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn login_submit_stores_token() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/auth/login"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "token": "fresh",
                "user": {"id": 1, "username": "admin", "permissions": []}
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(header("authorization", "Bearer fresh"))
            .respond_with(ResponseTemplate::new(404))
            .mount(&server)
            .await;
        let client = AdminClient::new("http://127.0.0.1:9");
        let mut state = state_with_temp_session("submit");
        start(&client, None, &mut state);
        state.login.server_url = format!("{}/", server.uri());
        state.login.username = "admin".into();
        state.login.password = "secret-pw".into();
        submit_login(&client, &mut state);
        assert_eq!(state.mode, AppMode::Connected);
        assert!(state.login.password.is_empty(), "the password is not kept");
        assert_eq!(
            crate::session::load(&state.session_path),
            Some(SavedSession {
                server_url: server.uri(),
                token: "fresh".into()
            })
        );
        assert_eq!(client.token().as_deref(), Some("fresh"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn wrong_password_and_rate_limit_show_errors() {
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path("/auth/login"))
            .respond_with(ResponseTemplate::new(401).set_body_json(json!({"error": {}})))
            .up_to_n_times(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/auth/login"))
            .respond_with(ResponseTemplate::new(429).set_body_json(json!({"error": {}})))
            .mount(&server)
            .await;
        let client = AdminClient::new(server.uri());
        let mut state = state_with_temp_session("wrong");
        start(&client, None, &mut state);
        state.login.username = "admin".into();
        state.login.password = "nope".into();
        submit_login(&client, &mut state);
        assert_eq!(state.mode, AppMode::Login);
        assert_eq!(
            state.login.error.as_deref(),
            Some("Wrong username or password")
        );
        state.login.password = "nope".into();
        submit_login(&client, &mut state);
        assert_eq!(
            state.login.error.as_deref(),
            Some("Too many attempts, try again later")
        );
    }
}

#[cfg(test)]
mod logout_tests {
    use super::*;

    #[test]
    fn capital_l_on_status_signs_out() {
        let client = AdminClient::with_token("http://127.0.0.1:9", Some("t".into()));
        let mut state = AppState::new();
        state.session_path = std::env::temp_dir()
            .join(format!("llm-hub-tui-logout-{}", std::process::id()))
            .join("tui.toml");
        state.mode = AppMode::Connected;
        state.set_view(View::Status);
        handle_key(
            KeyEvent::new(KeyCode::Char('L'), KeyModifiers::SHIFT),
            &client,
            &mut state,
            Rect::new(0, 0, 80, 24),
        );
        assert_eq!(state.mode, AppMode::Login);
        assert_eq!(client.token(), None);
    }
}

/// Whole-screen flows: real key and mouse events against a mock hub.
#[cfg(test)]
mod flow_tests {
    use super::*;
    use crate::app::{ProviderModeInput, ThinkingModeInput};
    use hub_api::{AuthPayload, ConfigPayload};
    use ratatui::Terminal;
    use ratatui::backend::TestBackend;
    use ratatui::style::Color;
    use serde_json::{Value, json};
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, Request, ResponseTemplate};

    const TERM: Rect = Rect {
        x: 0,
        y: 0,
        width: 80,
        height: 24,
    };

    fn config_json() -> Value {
        json!({
            "port": 8787,
            "credentials": [
                {"name": "zai-1", "kind": "zai", "mode": "enabled",
                 "auth": {"type": "bearer", "value": "zai-key"},
                 "anthropic_base_url": "https://api.z.ai/api/anthropic"},
                {"name": "spare", "kind": "deepseek", "mode": "enabled",
                 "auth": {"type": "api_key", "value": "ds-key"}, "max_concurrent": 3},
                {"name": "claude", "kind": "anthropic", "mode": "enabled",
                 "auth": {"type": "anthropic_oauth", "access_token": "at",
                          "refresh_token": "rt", "expires_at_ms": 5}}
            ],
            "models": [
                {"name": "smart", "targets": [{"credential": "zai-1", "model": "glm-5"}]},
                {"name": "*", "targets": [{"credential": "zai-1", "model": "*"}]}
            ],
            "quota": [
                {"provider": "zai-1", "window": "5h", "max_requests": 100, "warn_pct": 70},
                {"provider": "zai-1", "window": "1d", "max_input_tokens": 9000}
            ],
            "affinity": {"enabled": true, "headers": ["x-session-id"]}
        })
    }

    fn config() -> ConfigPayload {
        serde_json::from_value(config_json()).unwrap()
    }

    fn status_json() -> Value {
        json!({
            "started_at_ms": 0, "uptime_seconds": 5, "total_requests": 77,
            "requests_by_provider": {}, "requests_by_status": {},
            "affinity": {"enabled": false, "headers": []},
            "translations_completed": 0, "translations_failed": 0,
            "translation_directions": {}
        })
    }

    fn requests_json(from: usize, count: usize, total: usize) -> Value {
        let items: Vec<Value> = (from..from + count)
            .map(|i| {
                json!({
                    "id": format!("r{i}"), "started_at_ms": 0, "finished_at_ms": null,
                    "provider": "zai-1", "model": format!("model-{i:03}"),
                    "status": "completed", "input_tokens": 1, "output_tokens": 1,
                    "cache_read_tokens": null, "cache_creation_tokens": null,
                    "cost_usd": null, "error_message": null
                })
            })
            .collect();
        json!({"items": items, "total_count": total})
    }

    fn usage_json(models: usize) -> Value {
        let models: Vec<Value> = (0..models)
            .map(|i| {
                json!({
                    "model": format!("m{i}"), "provider": "zai", "requests": 1,
                    "input_tokens": 1, "output_tokens": 1, "cache_read_tokens": 0,
                    "cache_creation_tokens": 0, "cost_usd": 0.0
                })
            })
            .collect();
        json!({"from_ms": 0, "to_ms": 1, "daily": [], "models": models})
    }

    fn account_json(names: &[&str]) -> Value {
        let providers: Vec<Value> = names
            .iter()
            .map(|n| {
                json!({"provider": n, "status": "not_supported", "plan": null,
                       "windows": [], "model_usage": null})
            })
            .collect();
        json!({"providers": providers})
    }

    fn oauth_start_json(url: &str) -> Value {
        json!({"authorization_url": url, "state_id": "st-1"})
    }

    /// A signed-in TUI with `config()` loaded, talking to its own mock hub.
    struct Tui {
        server: MockServer,
        client: AdminClient,
        state: AppState,
    }

    impl Tui {
        async fn new() -> Self {
            let server = MockServer::start().await;
            let client = AdminClient::with_token(server.uri(), Some("tok".into()));
            let mut state = AppState::new();
            state.session_path = temp_session_path();
            state.mode = AppMode::Connected;
            state.set_config(Ok(config()));
            Self {
                server,
                client,
                state,
            }
        }

        async fn on_config(section: ConfigSection, selected: usize) -> Self {
            let mut t = Self::new().await;
            t.state.set_view(View::Config);
            t.state.config_section = section;
            t.state.credentials_selected = selected;
            t.state.quota_selected = selected;
            t
        }

        async fn reply(&self, verb: &str, route: &str, status: u16, body: Value) {
            Mock::given(method(verb))
                .and(path(route))
                .respond_with(ResponseTemplate::new(status).set_body_json(body))
                .mount(&self.server)
                .await;
        }

        async fn fail(&self, verb: &str, route: &str, body: &str) {
            Mock::given(method(verb))
                .and(path(route))
                .respond_with(ResponseTemplate::new(500).set_body_string(body))
                .mount(&self.server)
                .await;
        }

        /// `PUT /api/admin/config` stores what it gets, like the hub does.
        async fn accept_config(&self) {
            Mock::given(method("PUT"))
                .and(path("/api/admin/config"))
                .respond_with(|r: &Request| {
                    ResponseTemplate::new(200).set_body_raw(r.body.clone(), "application/json")
                })
                .mount(&self.server)
                .await;
        }

        async fn calls(&self) -> Vec<String> {
            self.server
                .received_requests()
                .await
                .unwrap()
                .iter()
                .map(|r| format!("{} {}", r.method, r.url.path()))
                .collect()
        }

        async fn body_of_last(&self, route: &str) -> Value {
            let all = self.server.received_requests().await.unwrap();
            let last = all.iter().rev().find(|r| r.url.path() == route);
            serde_json::from_slice(&last.expect("no such request").body).unwrap()
        }

        fn press(&mut self, code: KeyCode) {
            self.press_with(code, KeyModifiers::NONE);
        }

        fn press_with(&mut self, code: KeyCode, modifiers: KeyModifiers) {
            handle_key(
                KeyEvent::new(code, modifiers),
                &self.client,
                &mut self.state,
                TERM,
            );
        }

        fn press_times(&mut self, code: KeyCode, times: usize) {
            for _ in 0..times {
                self.press(code);
            }
        }

        fn type_text(&mut self, text: &str) {
            for c in text.chars() {
                self.press(KeyCode::Char(c));
            }
        }

        fn mouse(&mut self, kind: MouseEventKind, column: u16, row: u16) {
            let event = MouseEvent {
                kind,
                column,
                row,
                modifiers: KeyModifiers::NONE,
            };
            handle_mouse(event, TERM, &self.client, &mut self.state);
        }

        fn click(&mut self, column: u16, row: u16) {
            self.mouse(MouseEventKind::Down(MouseButton::Left), column, row);
        }

        fn screen(&self) -> Vec<String> {
            let mut term = Terminal::new(TestBackend::new(TERM.width, TERM.height)).unwrap();
            term.draw(|f| ui::draw(f, &self.state)).unwrap();
            term.backend()
                .buffer()
                .content()
                .chunks(TERM.width as usize)
                .map(|r| r.iter().map(|c| c.symbol()).collect())
                .collect()
        }

        /// Clicks the first cell of `text` where the renderer put it.
        fn click_text(&mut self, text: &str) {
            let screen = self.screen();
            let (row, line) = screen
                .iter()
                .enumerate()
                .find(|(_, l)| l.contains(text))
                .unwrap_or_else(|| panic!("{text:?} is not on screen: {screen:#?}"));
            let column = line[..line.find(text).unwrap()].chars().count();
            self.click(column as u16, row as u16);
        }

        fn form(&self) -> &ProviderFormModal {
            match &self.state.modal {
                Modal::ProviderForm(m) => m,
                other => panic!("expected the credential form, got {other:?}"),
            }
        }

        fn form_mut(&mut self) -> &mut ProviderFormModal {
            match &mut self.state.modal {
                Modal::ProviderForm(m) => m,
                other => panic!("expected the credential form, got {other:?}"),
            }
        }

        fn quota_form(&self) -> &QuotaFormModal {
            match &self.state.modal {
                Modal::QuotaForm(m) => m,
                other => panic!("expected the quota form, got {other:?}"),
            }
        }

        fn form_failure(&self) -> &str {
            match &self.form().state {
                FormState::Failed(e) => e,
                other => panic!("expected a failed form, got {other:?}"),
            }
        }

        fn modal_closed(&self) -> bool {
            matches!(self.state.modal, Modal::None)
        }

        fn flash(&self) -> &str {
            self.state.flash.as_deref().unwrap_or("")
        }

        fn cfg(&self) -> &ConfigPayload {
            self.state.config.as_ref().unwrap().as_ref().unwrap()
        }

        fn credential_names(&self) -> Vec<&str> {
            self.cfg()
                .credentials
                .iter()
                .map(|c| c.name.as_str())
                .collect()
        }

        fn unload_config(&mut self) {
            self.state.config = None;
        }

        fn wait_for_account(&mut self) {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while self.state.account_rx.is_some() {
                assert!(std::time::Instant::now() < deadline, "no account answer");
                drain_account_rx(&mut self.state);
                std::thread::sleep(Duration::from_millis(5));
            }
        }

        /// Opens the add form for `name` with `auth_kind`, focused on Save.
        fn open_login_form(&mut self, name: &str, auth_kind: AuthInputKind) {
            self.press(KeyCode::Char('a'));
            self.type_text(name);
            let form = self.form_mut();
            form.auth_kind = auth_kind;
            form.focused = FormField::Save;
        }

        /// A login waiting for the user to finish in the browser.
        async fn awaiting(auth_kind: AuthInputKind) -> Self {
            let mut t = Self::on_config(ConfigSection::Credentials, 0).await;
            t.open_login_form("claude", auth_kind);
            t.form_mut().state = FormState::OAuthAwaitingCode {
                authorization_url: "http-not-a-real-link".into(),
                state_id: "st-1".into(),
                code_input: String::new(),
                user_code: None,
            };
            t
        }
    }

    fn temp_session_path() -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let n = NEXT.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir()
            .join(format!("llm-hub-tui-flow-{}-{n}", std::process::id()))
            .join("tui.toml")
    }

    // ---- Sign-in ----

    #[tokio::test(flavor = "multi_thread")]
    async fn signing_in_from_the_keyboard_loads_every_tab() {
        let mut t = Tui::new().await;
        t.reply(
            "POST",
            "/auth/login",
            200,
            json!({"token": "fresh", "user": {"id": 1, "username": "admin", "permissions": []}}),
        )
        .await;
        t.reply("GET", "/api/admin/status", 200, status_json())
            .await;
        t.reply("GET", "/api/admin/config", 200, config_json())
            .await;
        t.reply(
            "GET",
            "/api/admin/requests/recent",
            200,
            requests_json(0, 2, 2),
        )
        .await;
        t.reply("GET", "/api/admin/quota/status", 200, json!({"quotas": []}))
            .await;
        t.unload_config();
        show_login(&t.client, &mut t.state);

        t.type_text("admix");
        t.press(KeyCode::Backspace);
        t.press(KeyCode::Char('n'));
        t.press(KeyCode::Tab);
        t.type_text("pw?q");
        t.press(KeyCode::Enter);

        assert_eq!(
            t.body_of_last("/auth/login").await,
            json!({"username": "admin", "password": "pw?q"})
        );
        assert_eq!(t.state.mode, AppMode::Connected);
        assert_eq!(t.state.view, View::Status);
        assert_eq!(t.cfg().credentials.len(), 3);
        assert_eq!(t.state.requests.items.len(), 2);
        let screen = t.screen().concat();
        assert!(screen.contains("Total requests: 77"), "{screen}");
        assert!(screen.contains("(no quotas configured)"), "{screen}");
        session::clear(&t.state.session_path);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn login_focus_moves_both_ways_and_esc_quits() {
        let mut t = Tui::new().await;
        show_login(&t.client, &mut t.state);
        t.press(KeyCode::BackTab);
        assert_eq!(t.state.login.focus, LoginField::ServerUrl);
        t.type_text("/x");
        assert_eq!(t.state.login.server_url, format!("{}/x", t.server.uri()));
        t.press(KeyCode::Up);
        assert_eq!(t.state.login.focus, LoginField::Password);
        t.press(KeyCode::Down);
        assert_eq!(t.state.login.focus, LoginField::ServerUrl);
        t.press(KeyCode::F(1));
        assert!(!t.state.should_quit);
        t.press(KeyCode::Esc);
        assert!(t.state.should_quit);
    }

    #[test]
    fn signing_in_to_an_unreachable_server_shows_why() {
        let client = AdminClient::new("http://127.0.0.1:9");
        let mut state = AppState::new();
        show_login(&client, &mut state);
        state.login.password = "pw".into();
        submit_login(&client, &mut state);
        assert_eq!(state.mode, AppMode::Login);
        assert_eq!(state.login.focus, LoginField::Password);
        let err = state.login.error.unwrap();
        assert!(err.starts_with("transport: "), "{err}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_unsaved_session_still_signs_in_with_a_warning() {
        let mut t = Tui::new().await;
        t.reply(
            "POST",
            "/auth/login",
            200,
            json!({"token": "fresh", "user": {"id": 1, "username": "a", "permissions": []}}),
        )
        .await;
        // The session file's directory cannot be made below a plain file.
        let blocker = temp_session_path().with_file_name("blocker");
        std::fs::create_dir_all(blocker.parent().unwrap()).unwrap();
        std::fs::write(&blocker, "").unwrap();
        t.state.session_path = blocker.join("dir").join("tui.toml");
        show_login(&t.client, &mut t.state);
        t.press(KeyCode::Enter);
        assert_eq!(t.state.mode, AppMode::Connected);
        assert!(
            t.flash()
                .starts_with("signed in; could not save the session: "),
            "{}",
            t.flash()
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_saved_session_that_still_works_skips_the_login_form() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/status", 200, status_json())
            .await;
        t.reply("GET", "/api/admin/config", 200, config_json())
            .await;
        t.unload_config();
        let saved = session::SavedSession {
            server_url: t.server.uri(),
            token: "saved".into(),
        };
        let client = AdminClient::new("http://127.0.0.1:9");
        start(&client, Some(saved), &mut t.state);
        assert_eq!(t.state.mode, AppMode::Connected);
        assert_eq!(client.token().as_deref(), Some("saved"));
        assert_eq!(t.state.status.unwrap().unwrap().total_requests, 77);
        assert_eq!(t.state.config.unwrap().unwrap().port, 8787);
    }

    #[test]
    fn starting_while_the_hub_is_down_keeps_the_session_and_says_so() {
        let mut state = AppState::new();
        state.session_path = temp_session_path();
        let saved = session::SavedSession {
            server_url: "http://127.0.0.1:9".into(),
            token: "saved".into(),
        };
        session::save(&state.session_path, &saved).unwrap();
        let client = AdminClient::new("http://other");
        start(&client, Some(saved.clone()), &mut state);
        assert_eq!(state.mode, AppMode::ProxyRequired);
        assert_eq!(state.view, View::Config);
        assert!(
            state
                .config
                .unwrap()
                .unwrap_err()
                .contains("Proxy is not running")
        );
        assert_eq!(session::load(&state.session_path), Some(saved));
        session::clear(&state.session_path);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_expired_session_drops_the_open_form_and_explains() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.reply("PUT", "/api/admin/config", 401, json!({})).await;
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('y'));
        t.press(KeyCode::Char('a'));
        check_unauthorized(&t.client, &mut t.state);
        assert_eq!(t.state.mode, AppMode::Login);
        assert!(t.modal_closed());
        assert_eq!(t.client.token(), None);
        assert!(
            t.screen()
                .concat()
                .contains("Session expired, sign in again")
        );
    }

    // ---- Global keys ----

    #[tokio::test(flavor = "multi_thread")]
    async fn ctrl_c_quits_even_from_a_modal_but_q_only_closes_help() {
        let mut t = Tui::new().await;
        t.press(KeyCode::Char('?'));
        assert!(matches!(t.state.modal, Modal::Help));
        t.press(KeyCode::Char('x'));
        assert!(matches!(t.state.modal, Modal::Help));
        t.press(KeyCode::Char('q'));
        assert!(t.modal_closed());
        assert!(!t.state.should_quit);

        t.press(KeyCode::Char('?'));
        t.press_with(KeyCode::Char('c'), KeyModifiers::CONTROL);
        assert!(t.state.should_quit);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn digits_switch_tabs_esc_goes_home_and_q_quits() {
        let mut t = Tui::new().await;
        for (key, view) in [
            ('2', View::Config),
            ('1', View::Status),
            ('3', View::Requests),
        ] {
            t.press(KeyCode::Char(key));
            assert_eq!(t.state.view, view, "key {key}");
        }
        t.press(KeyCode::Esc);
        assert_eq!(t.state.view, View::Status);
        t.press(KeyCode::Char('q'));
        assert!(t.state.should_quit);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn refresh_reloads_only_what_the_tab_shows() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/status", 200, status_json())
            .await;
        t.fail("GET", "/api/admin/quota/status", "quota boom").await;
        t.press(KeyCode::Char('r'));
        assert_eq!(
            t.calls().await,
            ["GET /api/admin/status", "GET /api/admin/quota/status"]
        );
        assert_eq!(t.flash(), "refreshed");
        let screen = t.screen().concat();
        assert!(screen.contains("Total requests: 77"), "{screen}");
        assert!(
            screen.contains("error: upstream 500: quota boom"),
            "{screen}"
        );

        t.reply("GET", "/api/admin/config", 200, json!({"port": 1}))
            .await;
        t.press(KeyCode::Char('2'));
        t.press(KeyCode::Char('r'));
        assert_eq!(t.calls().await[2..], ["GET /api/admin/config"]);
        assert_eq!(t.cfg().port, 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn without_a_hub_config_keys_explain_instead_of_calling() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.state.mode = AppMode::ProxyRequired;
        t.press(KeyCode::Char('a'));
        assert!(t.modal_closed(), "the add form needs a hub");
        t.state.set_view(View::Status);
        t.press(KeyCode::Char('r'));
        assert!(t.calls().await.is_empty());
        assert!(
            t.state
                .config
                .unwrap()
                .unwrap_err()
                .contains("Proxy is not running")
        );
    }

    // ---- Usage tab ----

    #[tokio::test(flavor = "multi_thread")]
    async fn usage_loads_once_and_each_range_key_asks_for_its_window() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/usage/summary", 200, usage_json(3))
            .await;
        t.press(KeyCode::Char('4'));
        assert_eq!(t.state.view, View::Usage);
        assert_eq!(t.state.usage.range_preset, Some(RangePreset::Today));
        t.press(KeyCode::Esc);
        t.press(KeyCode::Char('4'));
        assert_eq!(t.calls().await.len(), 1, "a loaded summary is reused");

        for key in ['2', '3', '1', 'r'] {
            t.press(KeyCode::Char(key));
        }
        let spans: Vec<i64> = t
            .server
            .received_requests()
            .await
            .unwrap()
            .iter()
            .map(|r| {
                let q: std::collections::HashMap<_, _> = r.url.query_pairs().collect();
                q["to"].parse::<i64>().unwrap() - q["from"].parse::<i64>().unwrap()
            })
            .collect();
        assert_eq!(spans.len(), 5);
        assert_eq!(spans[1], 604_800_000, "7 days");
        assert_eq!(spans[2], 2_592_000_000, "30 days");
        for today in [spans[0], spans[3], spans[4]] {
            // A local day is at most 25 h long (DST).
            assert!((0..=90_000_000).contains(&today), "{today}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn usage_table_scroll_stops_at_both_ends_and_resets_on_reload() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/usage/summary", 200, usage_json(3))
            .await;
        t.press(KeyCode::Char('4'));
        t.press(KeyCode::Up);
        assert_eq!(t.state.usage.table_offset, 0);
        t.press_times(KeyCode::Down, 5);
        assert_eq!(t.state.usage.table_offset, 2);
        t.mouse(MouseEventKind::ScrollDown, 10, 10);
        assert_eq!(t.state.usage.table_offset, 2);
        t.mouse(MouseEventKind::ScrollUp, 10, 10);
        assert_eq!(t.state.usage.table_offset, 1);
        t.mouse(MouseEventKind::ScrollDown, 10, 10);
        assert_eq!(t.state.usage.table_offset, 2);
        t.press(KeyCode::Up);
        assert_eq!(t.state.usage.table_offset, 1);
        t.press(KeyCode::Char('r'));
        assert_eq!(t.state.usage.table_offset, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_usage_reload_keeps_the_last_summary() {
        let mut t = Tui::new().await;
        t.state.usage.summary = Some(serde_json::from_value(usage_json(1)).unwrap());
        t.fail("GET", "/api/admin/usage/summary", "db locked").await;
        t.press(KeyCode::Char('4'));
        t.press(KeyCode::Char('r'));
        assert_eq!(
            t.state.usage.last_error.as_deref(),
            Some("upstream 500: db locked")
        );
        assert!(!t.state.usage.loading);
        assert_eq!(t.state.usage.summary.unwrap().models[0].model, "m0");
    }

    // ---- Account tab ----

    #[tokio::test(flavor = "multi_thread")]
    async fn account_loads_in_the_background_then_scrolls_by_provider() {
        let mut t = Tui::new().await;
        t.reply(
            "GET",
            "/api/admin/account/usage",
            200,
            account_json(&["one", "two"]),
        )
        .await;
        t.press(KeyCode::Char('5'));
        assert!(t.state.account.loading);
        assert!(t.screen()[3].contains("Loading..."));
        t.wait_for_account();
        assert!(!t.state.account.loading);
        assert!(t.screen()[3].contains("─ one ─"));

        t.press_times(KeyCode::Down, 3);
        assert_eq!(t.state.account.scroll_offset, 1);
        assert!(t.screen()[3].contains("─ two ─"));
        t.press_times(KeyCode::Up, 2);
        assert_eq!(t.state.account.scroll_offset, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_account_reload_reports_and_can_be_retried() {
        let mut t = Tui::new().await;
        t.state.set_view(View::Account);
        t.fail("GET", "/api/admin/account/usage", "nope").await;
        t.press(KeyCode::Char('r'));
        t.wait_for_account();
        assert_eq!(
            t.state.account.last_error.as_deref(),
            Some("upstream 500: nope")
        );
        assert!(!t.state.account.loading);
        t.press(KeyCode::Char('r'));
        assert_eq!(t.state.account.last_error, None);
        t.wait_for_account();
    }

    #[test]
    fn an_account_worker_that_dies_clears_loading() {
        let mut state = AppState::new();
        let (tx, rx) = std::sync::mpsc::channel();
        state.account_rx = Some(rx);
        state.account.loading = true;
        drain_account_rx(&mut state);
        assert!(state.account.loading, "still waiting while it runs");
        drop(tx);
        drain_account_rx(&mut state);
        assert!(!state.account.loading);
        assert!(state.account_rx.is_none());
    }

    // ---- Requests tab ----

    /// 30 loaded requests; 15 rows fit in an 80x24 terminal.
    async fn thirty_requests() -> Tui {
        let mut t = Tui::new().await;
        t.state.set_view(View::Requests);
        t.state
            .set_recent(Ok(serde_json::from_value(requests_json(0, 30, 30)).unwrap()));
        t
    }

    fn cursor(t: &Tui) -> (usize, usize) {
        (t.state.requests.selected, t.state.requests.scroll_offset)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn request_keys_keep_the_selection_in_view() {
        let mut t = thirty_requests().await;
        t.press_times(KeyCode::Down, 14);
        assert_eq!(cursor(&t), (14, 0));
        t.press(KeyCode::Char('j'));
        assert_eq!(cursor(&t), (15, 1));
        let screen = t.screen().concat();
        assert!(screen.contains("model-015") && !screen.contains("model-000"));

        t.press(KeyCode::PageDown);
        assert_eq!(cursor(&t), (29, 15));
        t.press(KeyCode::Down);
        assert_eq!(cursor(&t), (29, 15), "stops at the last row");
        t.press_times(KeyCode::Up, 14);
        assert_eq!(cursor(&t), (15, 15));
        t.press(KeyCode::Char('k'));
        assert_eq!(cursor(&t), (14, 14));
        t.press(KeyCode::PageUp);
        assert_eq!(cursor(&t), (0, 0));
        t.press(KeyCode::End);
        assert_eq!(cursor(&t), (29, 15));
        t.press(KeyCode::Home);
        assert_eq!(cursor(&t), (0, 0));
        assert!(t.calls().await.is_empty(), "everything is already loaded");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_wheel_moves_the_selection_and_scrolls_with_it() {
        let mut t = thirty_requests().await;
        for _ in 0..15 {
            t.mouse(MouseEventKind::ScrollDown, 10, 10);
        }
        assert_eq!(cursor(&t), (15, 1));
        for _ in 0..15 {
            t.mouse(MouseEventKind::ScrollUp, 10, 10);
        }
        assert_eq!(cursor(&t), (0, 0));
        t.mouse(MouseEventKind::ScrollUp, 10, 10);
        assert_eq!(cursor(&t), (0, 0));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_request_row_selects_the_request_drawn_there() {
        let mut t = thirty_requests().await;
        t.click_text("model-004");
        assert_eq!(t.state.requests.selected, 4);
        t.press(KeyCode::End);
        t.click_text("model-020");
        assert_eq!(t.state.requests.selected, 20);
        t.click_text("started ");
        assert_eq!(t.state.requests.selected, 20, "the header is not a row");
    }

    /// 50 of 60 requests loaded, with the last page ready on the server.
    async fn first_page_of_two() -> Tui {
        let mut t = Tui::new().await;
        t.state.set_view(View::Requests);
        t.state
            .set_recent(Ok(serde_json::from_value(requests_json(0, 50, 60)).unwrap()));
        Mock::given(method("GET"))
            .and(path("/api/admin/requests/recent"))
            .and(query_param("limit", "50"))
            .and(query_param("offset", "50"))
            .respond_with(ResponseTemplate::new(200).set_body_json(requests_json(50, 10, 60)))
            .mount(&t.server)
            .await;
        t
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn nearing_the_end_loads_the_next_page_once() {
        type Move = fn(&mut Tui);
        let moves: [(&str, usize, Move); 4] = [
            ("down", 44, |t| t.press(KeyCode::Down)),
            ("page down", 35, |t| t.press(KeyCode::PageDown)),
            ("end", 0, |t| t.press(KeyCode::End)),
            ("wheel", 44, |t| t.mouse(MouseEventKind::ScrollDown, 10, 10)),
        ];
        for (name, from, go) in moves {
            let mut t = first_page_of_two().await;
            t.state.requests.selected = from;
            go(&mut t);
            assert_eq!(t.state.requests.items.len(), 60, "{name}");
            assert_eq!(t.state.requests.items[50].id, "r50", "{name}");
            go(&mut t);
            assert_eq!(t.calls().await.len(), 1, "{name}: nothing more to load");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn moving_far_from_the_end_does_not_load_more() {
        let mut t = first_page_of_two().await;
        t.state.requests.selected = 43;
        t.press(KeyCode::Down);
        assert!(t.calls().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_next_page_keeps_the_loaded_rows() {
        let mut t = Tui::new().await;
        t.state.set_view(View::Requests);
        t.state
            .set_recent(Ok(serde_json::from_value(requests_json(0, 50, 60)).unwrap()));
        t.fail("GET", "/api/admin/requests/recent", "gone").await;
        t.press(KeyCode::End);
        assert_eq!(t.state.requests.items.len(), 50);
        assert_eq!(
            t.state.requests.last_error.as_deref(),
            Some("upstream 500: gone")
        );
        assert!(!t.state.requests.loading, "a retry must be possible");
    }

    // ---- Mouse ----

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_tabs_switches_and_loads_them() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/usage/summary", 200, usage_json(0))
            .await;
        t.reply("GET", "/api/admin/account/usage", 200, account_json(&[]))
            .await;
        for (label, view) in [
            ("3 Requests", View::Requests),
            ("4 Usage", View::Usage),
            ("5 Account", View::Account),
            ("1 Status", View::Status),
        ] {
            t.click_text(label);
            assert_eq!(t.state.view, view, "{label}");
        }
        t.wait_for_account();
        assert!(t.state.account.usage.is_some());
        assert!(t.state.usage.summary.is_some());
        t.click(10, 10);
        t.click(10, 23);
        assert_eq!(t.state.view, View::Status);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_usage_range_loads_it() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/usage/summary", 200, usage_json(0))
            .await;
        t.state.set_view(View::Usage);
        for (label, preset) in [
            ("All", RangePreset::All),
            ("30d", RangePreset::D30),
            ("7d", RangePreset::D7),
            ("Today", RangePreset::Today),
        ] {
            t.click_text(label);
            assert_eq!(t.state.usage.range_preset, Some(preset), "{label}");
        }
        assert_eq!(t.calls().await.len(), 4);
        // The gap after the last label is not a button.
        t.click(60, 3);
        assert_eq!(t.calls().await.len(), 4);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_section_tab_switches_the_config_section() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        for (label, section) in [
            (" Settings ", ConfigSection::Settings),
            (" Quotas ", ConfigSection::Quotas),
            (" Models ", ConfigSection::Models),
            (" Credentials ", ConfigSection::Credentials),
        ] {
            t.click_text(label);
            assert_eq!(t.state.config_section, section, "{label}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_wheel_moves_the_selected_credential() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.mouse(MouseEventKind::ScrollDown, 10, 10);
        assert_eq!(t.state.credentials_selected, 1);
        t.mouse(MouseEventKind::ScrollUp, 10, 10);
        assert_eq!(t.state.credentials_selected, 0);
        t.mouse(MouseEventKind::Moved, 10, 10);
        assert_eq!(t.state.credentials_selected, 0);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_open_modal_swallows_the_mouse() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        for open in ['?', 'a'] {
            t.press(KeyCode::Char(open));
            t.mouse(MouseEventKind::ScrollDown, 10, 10);
            t.click(5, 1);
            assert_eq!(t.state.credentials_selected, 0);
            assert_eq!(t.state.view, View::Config);
            assert!(!t.modal_closed());
            assert_eq!(t.flash(), "", "no login page to re-open");
            t.press(KeyCode::Esc);
        }
    }

    /// The address is no real link, so the platform launcher opens nothing.
    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_pending_login_reopens_its_page() {
        let mut t = Tui::awaiting(AuthInputKind::OAuthAnthropic).await;
        t.click(40, 12);
        // A machine without a launcher (CI) gets the second message.
        assert!(
            t.flash() == "re-opening authorization URL…"
                || t.flash().starts_with("could not open browser: "),
            "{}",
            t.flash()
        );
        assert!(matches!(
            t.form().state,
            FormState::OAuthAwaitingCode { .. }
        ));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn toolbar_actions_match_their_labels() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.reply("GET", "/api/admin/config", 200, json!({"port": 1}))
            .await;
        let mut run = |action| {
            t.state.modal = Modal::None;
            dispatch_toolbar_action(action, &t.client, &mut t.state);
            t.state.modal.clone()
        };
        assert!(matches!(
            run(ProviderAction::Add),
            Modal::ProviderForm(m) if matches!(m.mode, FormMode::Add)
        ));
        assert!(matches!(
            run(ProviderAction::Edit),
            Modal::ProviderForm(m) if m.name == "spare"
        ));
        assert!(matches!(
            run(ProviderAction::Delete),
            Modal::DeleteConfirm(m) if m.credential_name == "spare"
        ));
        assert!(matches!(
            run(ProviderAction::Test),
            Modal::TestProvider(m) if m.credential_name == "spare"
        ));
        assert!(matches!(run(ProviderAction::Refresh), Modal::None));
        assert_eq!(t.cfg().port, 1);
    }

    // ---- Config tab: sections, affinity, quota rules ----

    #[tokio::test(flavor = "multi_thread")]
    async fn section_keys_wrap_around_both_ways() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        for section in [
            ConfigSection::Models,
            ConfigSection::Quotas,
            ConfigSection::Settings,
            ConfigSection::Credentials,
        ] {
            t.press(KeyCode::Right);
            assert_eq!(t.state.config_section, section);
        }
        t.press(KeyCode::Left);
        assert_eq!(t.state.config_section, ConfigSection::Settings);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn toggling_affinity_saves_the_opposite_value() {
        let mut t = Tui::on_config(ConfigSection::Settings, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Char('e'));
        assert_eq!(
            t.body_of_last("/api/admin/config").await["affinity"],
            json!({"enabled": false, "headers": ["x-session-id"]})
        );
        assert!(!t.cfg().affinity.enabled);
        assert_eq!(t.flash(), "affinity disabled");
        t.press(KeyCode::Char('e'));
        assert_eq!(t.flash(), "affinity enabled");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_refused_affinity_toggle_changes_nothing() {
        let mut t = Tui::on_config(ConfigSection::Settings, 0).await;
        t.fail("PUT", "/api/admin/config", "locked").await;
        t.press(KeyCode::Char('e'));
        assert_eq!(t.flash(), "toggle failed: upstream 500: locked");
        assert!(t.cfg().affinity.enabled);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn adding_a_quota_rule_from_the_keyboard() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Char('a'));
        t.type_text("sparex");
        t.press(KeyCode::Backspace);
        for text in ["7d", "10", "20", "30"] {
            t.press(KeyCode::Down);
            t.type_text(text);
        }
        t.press(KeyCode::Down);
        t.press_times(KeyCode::Backspace, 2);
        t.type_text("55");
        t.press(KeyCode::Down);
        // Typing on Save edits nothing.
        t.type_text("z");
        t.press(KeyCode::Enter);

        assert!(t.modal_closed());
        assert_eq!(t.flash(), "quota rule added");
        assert_eq!(
            t.body_of_last("/api/admin/config").await["quota"][2],
            json!({"provider": "spare", "window": "7d", "max_requests": 10,
                   "max_input_tokens": 20, "max_output_tokens": 30, "warn_pct": 55})
        );
        assert_eq!(t.cfg().quota.len(), 3);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn editing_a_quota_rule_replaces_only_that_rule() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Down);
        t.press(KeyCode::Char('e'));
        assert_eq!(t.quota_form().max_input_tokens, "9000");
        t.press_times(KeyCode::Down, 3);
        t.press(KeyCode::Backspace);
        t.press_times(KeyCode::Up, 4);
        assert_eq!(t.quota_form().focused, QuotaField::Save);
        t.press(KeyCode::Enter);

        assert_eq!(t.flash(), "quota rule updated");
        let sent = t.body_of_last("/api/admin/config").await;
        assert_eq!(sent["quota"].as_array().unwrap().len(), 2);
        assert_eq!(sent["quota"][0]["max_requests"], 100);
        assert_eq!(
            sent["quota"][1],
            json!({"provider": "zai-1", "window": "1d", "max_requests": null,
                   "max_input_tokens": 900, "max_output_tokens": null, "warn_pct": 80})
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_quota_form_explains_why_it_cannot_save() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 0).await;
        t.fail("PUT", "/api/admin/config", "bad window").await;
        t.press(KeyCode::Char('a'));
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.quota_form().error.as_deref(),
            Some("provider is required")
        );

        t.press(KeyCode::Down);
        t.type_text("p");
        assert_eq!(t.quota_form().error, None, "typing clears the error");
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(t.quota_form().error.as_deref(), Some("window is required"));

        t.press_times(KeyCode::Down, 2);
        t.type_text("x");
        t.press_times(KeyCode::Up, 2);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.quota_form().error.as_deref(),
            Some("save failed: upstream 500: bad window")
        );
        assert_eq!(t.cfg().quota.len(), 2);

        t.state.mode = AppMode::ProxyRequired;
        t.press(KeyCode::Enter);
        let err = t.quota_form().error.clone().unwrap();
        assert!(err.contains("Proxy is not running"), "{err}");

        t.unload_config();
        t.press(KeyCode::Enter);
        assert_eq!(t.quota_form().error.as_deref(), Some("config not loaded"));

        t.press(KeyCode::F(1));
        assert!(!t.modal_closed());
        t.press(KeyCode::Esc);
        assert!(t.modal_closed());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_quota_edit_whose_rule_vanished_is_refused() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 1).await;
        t.press(KeyCode::Char('e'));
        let mut cfg = config();
        cfg.quota.truncate(1);
        t.state.set_config(Ok(cfg));
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.quota_form().error.as_deref(),
            Some("quota list changed; press Esc and reopen")
        );
        assert!(t.calls().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn deleting_the_last_quota_rule_moves_the_selection_up() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 1).await;
        t.accept_config().await;
        t.press(KeyCode::Char('d'));
        assert_eq!(t.flash(), "quota rule deleted");
        assert_eq!(t.cfg().quota.len(), 1);
        assert_eq!(t.cfg().quota[0].window, "5h");
        assert_eq!(t.state.quota_selected, 0);
        t.press(KeyCode::Char('d'));
        assert!(t.cfg().quota.is_empty());
        // Nothing left: neither key may act.
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('e'));
        assert!(t.modal_closed());
        assert_eq!(t.calls().await.len(), 2);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_refused_quota_delete_keeps_the_rule() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 1).await;
        t.fail("PUT", "/api/admin/config", "locked").await;
        t.press(KeyCode::Char('d'));
        assert_eq!(t.flash(), "delete failed: upstream 500: locked");
        assert_eq!(t.cfg().quota.len(), 2);
        assert_eq!(t.state.quota_selected, 1);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn config_actions_wait_for_the_config() {
        for section in [
            ConfigSection::Credentials,
            ConfigSection::Quotas,
            ConfigSection::Settings,
        ] {
            let mut t = Tui::on_config(section, 0).await;
            t.unload_config();
            for key in ['e', 'd', 't'] {
                t.press(KeyCode::Char(key));
                assert!(t.modal_closed(), "'{key}' in {section:?}");
            }
            assert!(t.calls().await.is_empty(), "{section:?}");
        }
    }

    // ---- Testing a credential ----

    #[tokio::test(flavor = "multi_thread")]
    async fn testing_a_credential_sends_the_typed_model_and_shows_the_result() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.reply(
            "POST",
            "/api/admin/credentials/spare/test",
            200,
            json!({"success": false, "status_code": 402, "latency_ms": 12, "error": "no balance"}),
        )
        .await;
        t.press(KeyCode::Char('t'));
        assert!(t.screen().concat().contains("Model:  deepseek-chat"));
        t.press_times(KeyCode::Backspace, 4);
        t.type_text("v4");
        t.press(KeyCode::Enter);
        assert_eq!(
            t.body_of_last("/api/admin/credentials/spare/test").await,
            json!({"model": "deepseek-v4"})
        );
        let screen = t.screen().concat();
        assert!(
            screen.contains("FAIL • status=402 • latency=12ms"),
            "{screen}"
        );
        assert!(screen.contains("error: no balance"), "{screen}");
        // A finished test takes no more typing.
        t.type_text("x");
        assert!(t.screen().concat().contains("Model:  deepseek-v4 "));
        t.press(KeyCode::Esc);
        assert!(t.modal_closed());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_test_the_hub_refuses_is_shown_as_an_error() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.fail("POST", "/api/admin/credentials/zai-1/test", "nope")
            .await;
        t.press(KeyCode::Char('t'));
        t.press(KeyCode::Enter);
        let screen = t.screen().concat();
        assert!(
            screen.contains("transport error: upstream 500: nope"),
            "{screen}"
        );
    }

    #[test]
    fn the_test_modal_suggests_a_model_of_the_right_vendor() {
        for (kind, model) in [
            ("anthropic", "claude-3-5-haiku-latest"),
            ("zai", "glm-4.5-air"),
            ("openai", "gpt-4o-mini"),
            ("kimi", "kimi-k2-0711-preview"),
            ("groq", ""),
        ] {
            let mut cfg = config();
            cfg.credentials[0].kind = kind.into();
            let mut state = AppState::new();
            state.set_config(Ok(cfg));
            open_test_modal(&mut state);
            let Modal::TestProvider(m) = state.modal else {
                panic!("no test modal for {kind}");
            };
            assert_eq!(m.model_input, model, "{kind}");
        }
    }

    // ---- Deleting a credential ----

    #[tokio::test(flavor = "multi_thread")]
    async fn deleting_a_credential_asks_first_then_saves_without_it() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.accept_config().await;
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('n'));
        assert!(t.modal_closed());
        assert!(t.calls().await.is_empty());

        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('y'));
        assert!(t.modal_closed());
        assert_eq!(t.flash(), "deleted spare");
        assert_eq!(t.credential_names(), ["zai-1", "claude"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_credential_in_use_cannot_be_deleted() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('y'));
        assert!(matches!(t.state.modal, Modal::DeleteConfirm(_)));
        assert!(t.calls().await.is_empty());
        let screen = t.screen().concat();
        assert!(screen.contains("Cannot delete 'zai-1'"), "{screen}");
        assert!(screen.contains("• model 'smart'"), "{screen}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_delete_that_cannot_be_done_says_why() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.fail("PUT", "/api/admin/config", "locked").await;
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('y'));
        assert_eq!(t.flash(), "delete failed: upstream 500: locked");
        assert_eq!(t.credential_names(), ["zai-1", "spare", "claude"]);

        t.press(KeyCode::Char('d'));
        let mut cfg = config();
        cfg.credentials.truncate(1);
        t.state.set_config(Ok(cfg));
        t.press(KeyCode::Char('y'));
        assert_eq!(t.flash(), "delete failed: credential index out of range");
        assert_eq!(t.credential_names(), ["zai-1"]);

        t.state.set_config(Ok(config()));
        t.state.credentials_selected = 1;
        t.press(KeyCode::Char('d'));
        t.unload_config();
        t.press(KeyCode::Char('y'));
        assert_eq!(t.flash(), "delete failed: config not loaded");
    }

    // ---- Credential form ----

    #[tokio::test(flavor = "multi_thread")]
    async fn adding_a_credential_from_the_keyboard() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Char('a'));
        t.type_text("workk");
        t.press(KeyCode::Backspace);
        // Kind, both URLs, format, auth kind, then the auth value.
        t.press_times(KeyCode::Down, 6);
        t.type_text("sk-1");
        t.press_times(KeyCode::Down, 2);
        t.press(KeyCode::Enter);

        assert!(t.modal_closed());
        assert_eq!(t.flash(), "added work");
        let sent = t.body_of_last("/api/admin/config").await;
        assert_eq!(
            sent["credentials"][3],
            json!({
                "name": "work", "kind": "anthropic", "mode": "enabled", "enabled": true,
                "auth": {"type": "api_key", "value": "sk-1"},
                "anthropic_base_url": null, "openai_base_url": null,
                "thinking_mode": null, "format_mode": "both", "max_concurrent": null
            })
        );
        assert_eq!(sent["models"].as_array().unwrap().len(), 2);
        assert_eq!(t.credential_names(), ["zai-1", "spare", "claude", "work"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn editing_a_credential_keeps_what_the_form_does_not_show() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.accept_config().await;
        t.press(KeyCode::Char('e'));
        t.press_times(KeyCode::Down, 2);
        t.type_text("https://a");
        t.press(KeyCode::Down);
        t.type_text("https://o");
        t.form_mut().focused = FormField::Save;
        t.press(KeyCode::Enter);

        assert_eq!(t.flash(), "updated spare");
        let sent = t.body_of_last("/api/admin/config").await;
        assert_eq!(sent["credentials"].as_array().unwrap().len(), 3);
        let spare = &sent["credentials"][1];
        assert_eq!(spare["anthropic_base_url"], "https://a");
        assert_eq!(spare["openai_base_url"], "https://o");
        assert_eq!(spare["auth"], json!({"type": "api_key", "value": "ds-key"}));
        assert_eq!(spare["max_concurrent"], 3);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_save_keeps_the_form_and_enter_retries_it() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        Mock::given(method("PUT"))
            .respond_with(ResponseTemplate::new(500).set_body_string("busy"))
            .up_to_n_times(1)
            .mount(&t.server)
            .await;
        t.accept_config().await;
        t.press(KeyCode::Char('e'));
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(t.form_failure(), "upstream 500: busy");
        // A failed form takes no typing until it is retried.
        t.type_text("x");
        assert_eq!(t.form().name, "zai-1");
        t.press(KeyCode::Enter);
        assert!(t.modal_closed());
        assert_eq!(t.flash(), "updated zai-1");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_invalid_or_stale_form_is_refused_before_saving() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 2).await;
        t.press(KeyCode::Char('a'));
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error.as_deref(), Some("name is required"));
        t.press(KeyCode::Esc);
        assert!(t.modal_closed());

        t.state.credentials_selected = 1;
        t.press(KeyCode::Char('e'));
        t.press(KeyCode::Up);
        let mut cfg = config();
        cfg.credentials.truncate(1);
        t.state.set_config(Ok(cfg));
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form().error.as_deref(),
            Some("credential list changed; press Esc and reopen")
        );

        t.unload_config();
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error.as_deref(), Some("config not loaded"));
        assert!(t.calls().await.is_empty());
    }

    #[test]
    fn left_and_right_cycle_the_focused_choice_only() {
        let mut m = ProviderFormModal::new_for_add();
        m.kind = ProviderKind::Minimax;
        m.error = Some("old".into());

        m.focused = FormField::FormatMode;
        cycle_field_value(&mut m, true);
        assert_eq!(m.format_mode, FormatModeInput::Anthropic);
        assert_eq!(m.error, None);
        cycle_field_value(&mut m, false);
        assert_eq!(m.format_mode, FormatModeInput::Both);

        m.focused = FormField::ThinkingMode;
        cycle_field_value(&mut m, false);
        assert_eq!(m.thinking_mode, ThinkingModeInput::StripAll);
        cycle_field_value(&mut m, true);
        cycle_field_value(&mut m, true);
        assert_eq!(m.thinking_mode, ThinkingModeInput::SplitOnly);

        m.focused = FormField::SanitizeEmptyTools;
        cycle_field_value(&mut m, true);
        assert!(m.sanitize_empty_tools);

        m.focused = FormField::Mode;
        cycle_field_value(&mut m, true);
        assert_eq!(m.provider_mode, ProviderModeInput::Monitor);
        cycle_field_value(&mut m, false);
        cycle_field_value(&mut m, false);
        assert_eq!(m.provider_mode, ProviderModeInput::Disabled);

        m.focused = FormField::AuthKind;
        cycle_field_value(&mut m, true);
        assert_eq!(m.auth_kind, AuthInputKind::Bearer);
        cycle_field_value(&mut m, false);
        cycle_field_value(&mut m, false);
        assert_eq!(m.auth_kind, AuthInputKind::LoginMuse);

        // Leaving MiniMax drops its thinking mode.
        m.focused = FormField::Kind;
        cycle_field_value(&mut m, false);
        assert_eq!(m.kind, ProviderKind::Codex);
        assert_eq!(m.thinking_mode, ThinkingModeInput::Unset);

        m.focused = FormField::Name;
        cycle_field_value(&mut m, true);
        assert_eq!(m.name, "");
        assert_eq!(m.kind, ProviderKind::Codex);
    }

    // ---- Browser logins ----

    #[tokio::test(flavor = "multi_thread")]
    async fn adding_a_login_saves_an_empty_credential_then_starts_the_login() {
        for (auth_kind, vendor, stored) in [
            (
                AuthInputKind::OAuthAnthropic,
                "anthropic",
                json!({"type": "anthropic_oauth", "access_token": "",
                       "refresh_token": "", "expires_at_ms": 0}),
            ),
            (
                AuthInputKind::OAuthOpenAi,
                "openai",
                json!({"type": "openai_oauth", "access_token": "",
                       "refresh_token": "", "expires_at_ms": 0}),
            ),
            (
                AuthInputKind::LoginMuse,
                "muse",
                json!({"type": "bearer", "value": ""}),
            ),
        ] {
            let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
            t.accept_config().await;
            let route = format!("/api/admin/oauth/{vendor}/start");
            t.reply("POST", &route, 200, oauth_start_json("visit example.test"))
                .await;
            t.open_login_form("fresh", auth_kind);
            t.press(KeyCode::Enter);

            assert_eq!(
                t.calls().await,
                ["PUT /api/admin/config".to_string(), format!("POST {route}")]
            );
            assert_eq!(
                t.body_of_last("/api/admin/config").await["credentials"][3]["auth"],
                stored
            );
            assert_eq!(
                t.body_of_last(&route).await,
                json!({"credential_name": "fresh"})
            );
            assert!(matches!(
                &t.form().state,
                FormState::OAuthAwaitingCode { state_id, .. } if state_id == "st-1"
            ));
            assert_eq!(t.flash(), "visit example.test", "{vendor}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_web_login_page_is_handed_to_the_browser() {
        for selected in [None, Some(2)] {
            let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
            t.accept_config().await;
            t.reply(
                "POST",
                "/api/admin/oauth/anthropic/start",
                200,
                oauth_start_json("http-not-a-real-link"),
            )
            .await;
            match selected {
                None => t.open_login_form("fresh", AuthInputKind::OAuthAnthropic),
                Some(i) => {
                    t.state.credentials_selected = i;
                    t.press(KeyCode::Char('e'));
                    t.press(KeyCode::Up);
                }
            }
            t.press(KeyCode::Enter);
            assert!(
                t.flash() == "opening authorization URL in your browser…"
                    || t.flash().starts_with("could not auto-open browser ("),
                "{}",
                t.flash()
            );
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_login_that_failed_to_start_is_retried_without_adding_twice() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.accept_config().await;
        t.fail("POST", "/api/admin/oauth/openai/start", "no route")
            .await;
        t.open_login_form("fresh", AuthInputKind::OAuthOpenAi);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form_failure(),
            "oauth_start failed: upstream 500: no route. Press Enter to retry, or Esc to abort."
        );
        t.press(KeyCode::Enter);
        assert_eq!(
            t.calls().await,
            [
                "PUT /api/admin/config",
                "POST /api/admin/oauth/openai/start",
                "POST /api/admin/oauth/openai/start"
            ]
        );
        assert_eq!(t.cfg().credentials.len(), 4);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_login_is_not_started_for_a_credential_that_was_not_saved() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.fail("PUT", "/api/admin/config", "busy").await;
        t.open_login_form("bad name", AuthInputKind::OAuthAnthropic);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form().error.as_deref(),
            Some("name may contain only letters, digits, '-' and '_'")
        );
        assert!(t.calls().await.is_empty());

        t.form_mut().name = "fresh".into();
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form_failure(),
            "PUT failed (credential not added): upstream 500: busy"
        );
        assert_eq!(t.calls().await, ["PUT /api/admin/config"]);

        t.unload_config();
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error.as_deref(), Some("config not loaded"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn signing_in_again_saves_only_when_a_field_changed() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 2).await;
        t.accept_config().await;
        t.reply(
            "POST",
            "/api/admin/oauth/anthropic/start",
            200,
            oauth_start_json("visit example.test"),
        )
        .await;
        t.press(KeyCode::Char('e'));
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.calls().await,
            ["POST /api/admin/oauth/anthropic/start"],
            "an unchanged credential is not saved"
        );
        assert_eq!(t.flash(), "visit example.test");
        t.press(KeyCode::Esc);

        t.press(KeyCode::Char('e'));
        t.type_text("-2");
        t.press(KeyCode::Up);
        t.press(KeyCode::Enter);
        assert_eq!(
            t.calls().await[1..],
            [
                "PUT /api/admin/config",
                "POST /api/admin/oauth/anthropic/start"
            ]
        );
        let sent = &t.body_of_last("/api/admin/config").await["credentials"][2];
        assert_eq!(sent["name"], "claude-2");
        assert_eq!(
            sent["auth"]["refresh_token"], "rt",
            "the old login works until the new one lands"
        );
        assert_eq!(
            t.body_of_last("/api/admin/oauth/anthropic/start").await,
            json!({"credential_name": "claude-2"})
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_login_edit_that_cannot_proceed_says_why() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 2).await;
        t.fail("PUT", "/api/admin/config", "busy").await;
        t.fail("POST", "/api/admin/oauth/openai/start", "down")
            .await;
        t.fail("POST", "/api/admin/oauth/muse/start", "down too")
            .await;
        t.press(KeyCode::Char('e'));
        for (kind, message) in [
            (AuthInputKind::OAuthOpenAi, "upstream 500: down"),
            (AuthInputKind::LoginMuse, "upstream 500: down too"),
        ] {
            let form = t.form_mut();
            form.auth_kind = kind;
            form.focused = FormField::Save;
            t.press(KeyCode::Enter);
            assert_eq!(t.form_failure(), message);
        }

        t.form_mut().name = "renamed".into();
        t.press(KeyCode::Enter);
        assert_eq!(t.form_failure(), "upstream 500: busy");

        t.form_mut().name = String::new();
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error.as_deref(), Some("name is required"));

        let form = t.form_mut();
        form.name = "claude".into();
        form.auth_kind = AuthInputKind::OAuthAnthropic;
        let mut cfg = config();
        cfg.credentials.truncate(2);
        t.state.set_config(Ok(cfg));
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form().error.as_deref(),
            Some("credential list changed; press Esc and reopen")
        );

        t.unload_config();
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error.as_deref(), Some("config not loaded"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_pasted_code_is_exchanged_and_the_new_config_shown() {
        for (kind, vendor) in [
            (AuthInputKind::OAuthAnthropic, "anthropic"),
            (AuthInputKind::OAuthOpenAi, "openai"),
        ] {
            let mut t = Tui::awaiting(kind).await;
            let route = format!("/api/admin/oauth/{vendor}/complete");
            t.reply(
                "POST",
                &route,
                200,
                json!({"success": true, "error": null, "config": {"port": 4242}}),
            )
            .await;
            t.press(KeyCode::Enter);
            assert_eq!(
                t.form().error.as_deref(),
                Some("paste the authorization code first")
            );
            assert!(t.calls().await.is_empty());

            t.type_text(" ab#cx");
            t.press(KeyCode::Backspace);
            t.press(KeyCode::Enter);
            assert_eq!(
                t.body_of_last(&route).await,
                json!({"state_id": "st-1", "code": "ab#c", "credential_name": "claude"})
            );
            assert!(t.modal_closed());
            assert_eq!(t.flash(), "OAuth complete — claude updated");
            assert_eq!(t.cfg().port, 4242);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_login_answer_without_config_reloads_it() {
        let mut t = Tui::awaiting(AuthInputKind::LoginMuse).await;
        t.reply(
            "POST",
            "/api/admin/oauth/muse/complete",
            200,
            json!({"success": true, "error": null, "config": null}),
        )
        .await;
        t.reply("GET", "/api/admin/config", 200, json!({"port": 99}))
            .await;
        t.press(KeyCode::Enter);
        assert!(t.modal_closed(), "a device login needs no pasted code");
        assert_eq!(t.cfg().port, 99);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_login_not_approved_yet_can_be_checked_again() {
        let mut t = Tui::awaiting(AuthInputKind::LoginMuse).await;
        t.reply(
            "POST",
            "/api/admin/oauth/muse/complete",
            200,
            json!({"success": false, "error": null, "config": null, "pending": true}),
        )
        .await;
        t.press(KeyCode::Enter);
        assert_eq!(
            t.form().error.as_deref(),
            Some("not approved yet — approve in the browser")
        );
        t.press(KeyCode::Enter);
        assert_eq!(t.calls().await.len(), 2);
        assert!(matches!(
            &t.form().state,
            FormState::OAuthAwaitingCode { state_id, .. } if state_id == "st-1"
        ));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_rejected_code_shows_the_reason() {
        let route = "/api/admin/oauth/anthropic/complete";
        for (error, shown) in [
            (json!("invalid_grant"), "invalid_grant"),
            (json!(null), "unknown OAuth failure"),
        ] {
            let mut t = Tui::awaiting(AuthInputKind::OAuthAnthropic).await;
            t.reply(
                "POST",
                route,
                200,
                json!({"success": false, "error": error, "config": null}),
            )
            .await;
            t.type_text("c");
            t.press(KeyCode::Enter);
            assert_eq!(t.form_failure(), shown);
        }

        let mut t = Tui::awaiting(AuthInputKind::OAuthAnthropic).await;
        t.fail("POST", route, "exchange down").await;
        t.type_text("c");
        t.press(KeyCode::Enter);
        assert_eq!(t.form_failure(), "upstream 500: exchange down");
        assert!(
            matches!(
                t.cfg().credentials[2].auth,
                AuthPayload::AnthropicOAuth { .. }
            ),
            "the stored login is untouched"
        );
    }

    // ---- Footer, hit areas and keys against what is drawn ----

    fn footer_colour(t: &Tui, text: &str) -> Color {
        let mut term = Terminal::new(TestBackend::new(TERM.width, TERM.height)).unwrap();
        term.draw(|f| ui::draw(f, &t.state)).unwrap();
        let footer = &t.screen()[23];
        let column = footer[..footer.find(text).unwrap()].chars().count();
        term.backend().buffer()[(column as u16, 23)].fg
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn help_names_the_key_of_every_tab() {
        let mut t = Tui::new().await;
        t.press(KeyCode::Char('?'));
        let screen = t.screen().join("\n");
        assert!(
            screen.contains("1 / 2 / 3 / 4 / 5     switch tab"),
            "{screen}"
        );
        assert!(!screen.contains("usage tab"), "{screen}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_footer_shows_the_result_of_an_action_and_the_missing_hub() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.fail("PUT", "/api/admin/config", "locked").await;
        t.press(KeyCode::Char('d'));
        t.press(KeyCode::Char('y'));
        let footer = t.screen()[23].clone();
        assert!(footer.contains("[?] Help"), "{footer}");
        assert!(
            footer.contains("delete failed: upstream 500: locked"),
            "{footer}"
        );
        assert_eq!(footer_colour(&t, "delete failed"), Color::LightRed);
        t.press(KeyCode::Char('d'));
        assert_eq!(t.flash(), "", "a new action clears the old message");
        t.press(KeyCode::Esc);
        t.state.flash("deleted spare");
        assert_eq!(footer_colour(&t, "deleted spare"), Color::LightGreen);

        t.state.flash = None;
        t.state.mode = AppMode::ProxyRequired;
        let footer = t.screen()[23].clone();
        assert!(footer.contains("Proxy required"), "{footer}");
        t.state.flash("could not save");
        let footer = t.screen()[23].clone();
        assert!(footer.contains("could not save"), "{footer}");
        assert!(footer.contains("Proxy required"), "{footer}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_toolbar_button_runs_it() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.reply("GET", "/api/admin/config", 200, json!({"port": 1}))
            .await;
        t.click_text("[a] Add");
        assert!(matches!(t.form().mode, FormMode::Add));
        t.press(KeyCode::Esc);
        t.click_text("[e/Enter] Edit");
        assert_eq!(t.form().name, "spare");
        t.press(KeyCode::Esc);
        t.click_text("[d] Delete");
        assert!(matches!(&t.state.modal, Modal::DeleteConfirm(m) if m.credential_name == "spare"));
        t.press(KeyCode::Esc);
        t.click_text("[t] Test");
        assert!(matches!(&t.state.modal, Modal::TestProvider(m) if m.credential_name == "spare"));
        t.press(KeyCode::Esc);
        assert!(t.calls().await.is_empty());
        t.click_text("[r] Refresh");
        assert_eq!(t.calls().await, ["GET /api/admin/config"]);
        assert_eq!(t.flash(), "refreshed");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_credential_row_selects_the_credential_drawn_there() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        for (text, index) in [("claude ", 2), ("zai-1 ", 0), ("spare ", 1)] {
            t.click_text(text);
            assert_eq!(t.state.credentials_selected, index, "{text}");
        }
        t.click_text("Base URL");
        assert_eq!(t.state.credentials_selected, 1, "the header is not a row");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn blank_space_on_the_credentials_section_does_nothing() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        let screen = t.screen();
        for (row, line) in screen.iter().enumerate().skip(3) {
            // Clear of every label, button and their padding.
            let cells: Vec<char> = line.chars().collect();
            let is_table_row = ["zai-1", "spare", "claude"]
                .iter()
                .any(|n| line.contains(&format!("│{n}")));
            if is_table_row {
                continue;
            }
            for x in 3..cells.len() - 2 {
                if cells[x - 3..=x + 1].iter().all(|c| *c == ' ') {
                    t.click(x as u16, row as u16);
                    assert!(t.modal_closed(), "({x},{row}) opened a modal");
                }
            }
        }
        assert_eq!(t.state.credentials_selected, 1);
        assert_eq!(t.state.config_section, ConfigSection::Credentials);
        assert!(t.calls().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicks_on_the_read_only_models_only_select() {
        let mut t = Tui::on_config(ConfigSection::Models, 1).await;
        t.click_text("smart");
        assert_eq!(t.state.models_selected, 0);
        t.click_text("*  ");
        assert_eq!(t.state.models_selected, 1);
        for row in 5..22 {
            for column in 0..80 {
                t.click(column, row);
                assert!(t.modal_closed(), "({column},{row})");
            }
        }
        assert_eq!(t.state.credentials_selected, 1);
        assert!(t.calls().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn quota_rows_and_buttons_answer_to_the_mouse() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 0).await;
        t.accept_config().await;
        t.click_text("1d ");
        assert_eq!(t.state.quota_selected, 1);
        assert_eq!(t.state.credentials_selected, 0);
        t.click_text("[a] Add");
        assert!(matches!(t.quota_form().mode, FormMode::Add));
        t.press(KeyCode::Esc);
        t.click_text("[e/Enter] Edit");
        assert_eq!(t.quota_form().window, "1d");
        t.press(KeyCode::Esc);
        assert!(t.calls().await.is_empty());
        t.click_text("[d] Delete");
        let left: Vec<_> = t.cfg().quota.iter().map(|q| q.window.as_str()).collect();
        assert_eq!(left, ["5h"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_the_toggle_on_settings_answers_to_the_mouse() {
        let mut t = Tui::on_config(ConfigSection::Settings, 0).await;
        t.accept_config().await;
        t.click_text("Status:");
        t.click_text("Port:");
        assert!(t.calls().await.is_empty());
        t.click_text("[e] Toggle");
        assert_eq!(t.flash(), "affinity disabled");
        t.click_text("Toggle");
        assert_eq!(t.flash(), "affinity enabled");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn buttons_explain_when_the_hub_is_missing() {
        for (section, button) in [
            (ConfigSection::Credentials, "[a] Add"),
            (ConfigSection::Quotas, "[d] Delete"),
            (ConfigSection::Settings, "[e] Toggle"),
        ] {
            let mut t = Tui::on_config(section, 0).await;
            t.state.mode = AppMode::ProxyRequired;
            t.click_text(button);
            assert_eq!(
                t.state.config.as_ref().unwrap().as_ref().unwrap_err(),
                &proxy_required_message(),
                "{section:?}"
            );
            assert!(t.modal_closed() && t.calls().await.is_empty());
        }
    }

    /// Thirty rows named `row-00`… in every config table.
    async fn long_config(section: ConfigSection) -> Tui {
        let mut t = Tui::on_config(section, 0).await;
        let rows = |make: fn(String) -> Value| -> Vec<Value> {
            (0..30).map(|i| make(format!("row-{i:02}"))).collect()
        };
        let config = json!({
            "port": 1,
            "credentials": rows(|n| json!({"name": n, "kind": "zai",
                "auth": {"type": "bearer", "value": "k"}})),
            "models": rows(|n| json!({"name": n, "targets": []})),
            "quota": rows(|n| json!({"provider": n, "window": "1h"})),
        });
        t.state
            .set_config(Ok(serde_json::from_value(config).unwrap()));
        t
    }

    fn selected(t: &Tui, section: ConfigSection) -> usize {
        match section {
            ConfigSection::Credentials => t.state.credentials_selected,
            ConfigSection::Models => t.state.models_selected,
            _ => t.state.quota_selected,
        }
    }

    /// The names in the table, top to bottom.
    fn drawn(t: &Tui) -> Vec<String> {
        let table = t.screen();
        let footer = table.iter().position(|l| l.contains("elected"));
        table[..footer.unwrap()]
            .iter()
            .filter_map(|l| l.find("row-").map(|at| l[at..at + 6].to_string()))
            .collect()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn long_config_tables_scroll_with_the_selection() {
        for section in [
            ConfigSection::Credentials,
            ConfigSection::Models,
            ConfigSection::Quotas,
        ] {
            let mut t = long_config(section).await;
            let page = drawn(&t).len();
            assert_eq!(drawn(&t)[0], "row-00", "{section:?}");
            t.press_times(KeyCode::Down, 40);
            assert_eq!(selected(&t, section), 29);
            let bottom = drawn(&t);
            assert_eq!(bottom.len(), page, "{section:?}");
            assert_eq!(bottom[page - 1], "row-29", "{section:?}");
            // Moving inside the page does not move the page.
            t.press_times(KeyCode::Up, 3);
            assert_eq!(drawn(&t), bottom, "{section:?}");
            // A click selects the row drawn there and leaves the page alone.
            t.click_text(&bottom[1]);
            assert_eq!(selected(&t, section), 30 - page + 1, "{section:?}");
            assert_eq!(drawn(&t), bottom, "{section:?}");
            t.press_times(KeyCode::Up, 40);
            assert_eq!(drawn(&t)[0], "row-00", "{section:?}");
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_config_that_shrank_is_drawn_from_a_full_page() {
        let mut t = long_config(ConfigSection::Credentials).await;
        t.press_times(KeyCode::Down, 29);
        t.state.set_config(Ok(config()));
        let screen = t.screen().join("\n");
        assert!(screen.contains("zai-1") && screen.contains("claude"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_config_that_did_not_load_has_no_buttons_to_click() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.state.set_config(Err("upstream 500: x".into()));
        for row in 5..22 {
            for column in 0..80 {
                t.click(column, row);
                assert!(t.modal_closed(), "({column},{row})");
            }
        }
        assert!(t.calls().await.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_the_requests_footer_selects_nothing() {
        let mut t = thirty_requests().await;
        t.click_text("Showing");
        assert_eq!(cursor(&t), (0, 0));
        t.click_text("model-014");
        assert_eq!(cursor(&t), (14, 0), "the last drawn row still works");
    }

    /// The renderer never scrolls past the end; a stale offset must not make
    /// clicks disagree with it.
    #[tokio::test(flavor = "multi_thread")]
    async fn clicking_a_request_after_the_list_shrank_selects_the_drawn_one() {
        let mut t = thirty_requests().await;
        t.press(KeyCode::End);
        t.state
            .set_recent(Ok(serde_json::from_value(requests_json(0, 20, 20)).unwrap()));
        t.click_text("model-007");
        assert_eq!(t.state.requests.selected, 7);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn key_4_on_the_usage_tab_asks_for_everything() {
        let mut t = Tui::new().await;
        t.reply("GET", "/api/admin/usage/summary", 200, usage_json(1))
            .await;
        t.press(KeyCode::Char('4'));
        assert_eq!(t.state.usage.range_preset, Some(RangePreset::Today));
        t.press(KeyCode::Char('4'));
        assert_eq!(t.state.view, View::Usage);
        assert_eq!(t.state.usage.range_preset, Some(RangePreset::All));
        assert_eq!(t.calls().await.len(), 2);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn enter_edits_like_e_does() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 1).await;
        t.press(KeyCode::Enter);
        assert_eq!(t.form().name, "spare");

        let mut t = Tui::on_config(ConfigSection::Quotas, 1).await;
        t.press(KeyCode::Enter);
        assert_eq!(t.quota_form().window, "1d");

        let mut t = Tui::on_config(ConfigSection::Settings, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Enter);
        assert!(!t.cfg().affinity.enabled);
    }

    // ---- Quota numbers ----

    /// Adds a rule with these typed values (max requests, input tokens,
    /// output tokens, warn %) and submits it.
    async fn submit_quota(values: [&str; 4]) -> Tui {
        let mut t = Tui::on_config(ConfigSection::Quotas, 0).await;
        t.accept_config().await;
        t.press(KeyCode::Char('a'));
        t.type_text("spare");
        t.press(KeyCode::Down);
        t.type_text("1d");
        for (i, value) in values.iter().enumerate() {
            t.press(KeyCode::Down);
            if i == 3 {
                t.press_times(KeyCode::Backspace, 2);
            }
            t.type_text(value);
        }
        t.press(KeyCode::Down);
        t.press(KeyCode::Enter);
        t
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn quota_limits_accept_digit_separators_and_blank_means_no_limit() {
        let t = submit_quota(["1,000", "2_000_000", " ", "100"]).await;
        assert!(t.modal_closed(), "{:?}", t.state.modal);
        assert_eq!(
            t.body_of_last("/api/admin/config").await["quota"][2],
            json!({"provider": "spare", "window": "1d", "max_requests": 1000,
                   "max_input_tokens": 2_000_000, "max_output_tokens": null, "warn_pct": 100})
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_quota_number_that_cannot_be_read_is_refused() {
        for (values, field) in [
            (["10k", "", "", "80"], "max requests"),
            (["1,5", "", "", "80"], "max requests"),
            (["", ",", "", "80"], "max input tokens"),
            (["", "", "-1", "80"], "max output tokens"),
            (["", "", "99999999999999999999", "80"], "max output tokens"),
            (["", "", "", "300"], "warn %"),
            (["", "", "", "101"], "warn %"),
            (["", "", "", "x"], "warn %"),
            (["", "", "", ""], "warn %"),
        ] {
            let t = submit_quota(values).await;
            let error = t.quota_form().error.clone().unwrap_or_default();
            assert!(error.starts_with(field), "{values:?}: {error:?}");
            assert!(t.calls().await.is_empty(), "{values:?} was saved");
            assert_eq!(t.cfg().quota.len(), 2);
        }
    }

    // ---- Login edits ----

    #[tokio::test(flavor = "multi_thread")]
    async fn a_format_change_is_saved_before_signing_in_again() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 2).await;
        t.accept_config().await;
        t.reply(
            "POST",
            "/api/admin/oauth/anthropic/start",
            200,
            oauth_start_json("visit example.test"),
        )
        .await;
        t.press(KeyCode::Char('e'));
        t.press_times(KeyCode::Down, 4);
        t.press(KeyCode::Right);
        t.form_mut().focused = FormField::Save;
        t.press(KeyCode::Enter);
        assert_eq!(
            t.calls().await,
            [
                "PUT /api/admin/config",
                "POST /api/admin/oauth/anthropic/start"
            ]
        );
        assert_eq!(
            t.body_of_last("/api/admin/config").await["credentials"][2]["format_mode"],
            "anthropic"
        );
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_cancelled_muse_login_can_be_resumed_from_edit() {
        let mut t = Tui::on_config(ConfigSection::Credentials, 0).await;
        t.accept_config().await;
        let route = "/api/admin/oauth/muse/start";
        t.reply("POST", route, 200, oauth_start_json("visit example.test"))
            .await;
        t.open_login_form("fresh", AuthInputKind::LoginMuse);
        t.press(KeyCode::Enter);
        t.press(KeyCode::Esc);

        t.state.credentials_selected = 3;
        t.press(KeyCode::Char('e'));
        let form = t.form_mut();
        form.auth_kind = AuthInputKind::LoginMuse;
        form.focused = FormField::Save;
        t.press(KeyCode::Enter);
        assert_eq!(t.form().error, None);
        assert!(matches!(
            t.form().state,
            FormState::OAuthAwaitingCode { .. }
        ));
        assert_eq!(
            t.calls().await,
            [
                "PUT /api/admin/config",
                "POST /api/admin/oauth/muse/start",
                "POST /api/admin/oauth/muse/start"
            ]
        );
        assert!(matches!(
            &t.cfg().credentials[3].auth,
            AuthPayload::Bearer { value } if value.is_empty()
        ));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_shorter_quota_list_keeps_a_rule_selected() {
        let mut t = Tui::on_config(ConfigSection::Quotas, 1).await;
        let mut cfg = config();
        cfg.quota.truncate(1);
        t.state.set_config(Ok(cfg));
        assert_eq!(t.state.quota_selected, 0);
        t.press(KeyCode::Char('e'));
        assert_eq!(t.quota_form().window, "5h");
    }
}
