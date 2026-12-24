//! InMemoryQuota — QuotaPort backed by in-process ring buffers / calendar
//! counters. New rules are seeded from the request log, so counters survive
//! proxy restarts (within the window).

use crate::application::ports::{QuotaPort, QuotaSeedRow};
use crate::domain::RequestUsage;
use crate::domain::quota::{
    CalendarCounter, CalendarUnit, QuotaCheck, QuotaConfig, QuotaSnapshot, QuotaWindow, RingBuffer,
    evaluate,
};
use std::sync::Mutex;

fn now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

enum Counter {
    Rolling(RingBuffer),
    Calendar {
        counter: CalendarCounter,
        unit: CalendarUnit,
    },
}

impl Counter {
    fn new(window: QuotaWindow) -> Self {
        match window {
            QuotaWindow::Rolling { duration_ms } => Counter::Rolling(RingBuffer::new(duration_ms)),
            QuotaWindow::Calendar { unit } => Counter::Calendar {
                counter: CalendarCounter::new(unit, now_epoch_ms()),
                unit,
            },
        }
    }

    fn add(&mut self, now_ms: u64, requests: u64, input_tokens: u64, output_tokens: u64) {
        match self {
            Counter::Rolling(rb) => rb.add(now_ms, requests, input_tokens, output_tokens),
            Counter::Calendar { counter, unit } => {
                counter.add(now_ms, *unit, requests, input_tokens, output_tokens)
            }
        }
    }

    fn totals(&self, now_ms: u64) -> crate::domain::quota::Totals {
        match self {
            Counter::Rolling(rb) => rb.totals(now_ms),
            Counter::Calendar { counter, unit } => counter.totals(now_ms, *unit),
        }
    }

    /// Whether something that happened at `at_ms` counts in the current window.
    fn covers(&self, now_ms: u64, at_ms: u64) -> bool {
        match self {
            Counter::Rolling(rb) => at_ms > now_ms.saturating_sub(rb.duration_ms()),
            Counter::Calendar { counter, unit } => {
                at_ms >= counter.reset_at_ms.saturating_sub(unit.duration_ms())
            }
        }
    }

    fn next_boundary_ms(&self, now_ms: u64) -> u64 {
        match self {
            Counter::Rolling(rb) => rb.next_boundary_ms(now_ms),
            Counter::Calendar { counter, .. } => counter.next_boundary_ms(now_ms),
        }
    }
}

struct Entry {
    config: QuotaConfig,
    counter: Counter,
}

impl Entry {
    fn new(config: QuotaConfig) -> Self {
        let window = config.window;
        Self {
            config,
            counter: Counter::new(window),
        }
    }

    /// Count the past requests that fall in the current window.
    fn seed(&mut self, now_ms: u64, history: &[QuotaSeedRow]) {
        for row in history {
            let at_ms = row.started_at_ms.max(0) as u64;
            if row.provider == self.config.provider && self.counter.covers(now_ms, at_ms) {
                self.add(
                    at_ms,
                    1,
                    row.input_tokens.unwrap_or(0),
                    row.output_tokens.unwrap_or(0),
                );
            }
        }
    }

    fn add(&mut self, now_ms: u64, requests: u64, input_tokens: u64, output_tokens: u64) {
        self.counter
            .add(now_ms, requests, input_tokens, output_tokens);
    }
}

pub struct InMemoryQuota {
    entries: Mutex<Vec<Entry>>,
}

/// No-op quota adapter — passes all checks without enforcement. Used as a
/// placeholder when no quota config is loaded (e.g. in hot-reload paths or
/// test helpers).
pub struct NoopQuota;

impl QuotaPort for NoopQuota {
    fn check(&self, _: &str) -> QuotaCheck {
        QuotaCheck::Ok
    }
    fn record(&self, _: &str, _: &crate::domain::RequestUsage) {}
    fn set_rules(&self, _: Vec<QuotaConfig>, _: &[QuotaSeedRow]) {}
    fn snapshot(&self) -> Vec<QuotaSnapshot> {
        vec![]
    }
}

impl InMemoryQuota {
    pub fn new(configs: Vec<QuotaConfig>) -> Self {
        let entries = configs.into_iter().map(Entry::new).collect();
        Self {
            entries: Mutex::new(entries),
        }
    }
}

impl QuotaPort for InMemoryQuota {
    fn check(&self, provider: &str) -> QuotaCheck {
        let now_ms = now_epoch_ms();
        let entries = self.entries.lock().expect("quota mutex poisoned");
        entries
            .iter()
            .filter(|e| e.config.provider == provider)
            .map(|e| {
                evaluate(
                    &e.config,
                    e.counter.totals(now_ms),
                    e.counter.next_boundary_ms(now_ms),
                )
            })
            // Several rules may object: report the one that holds longest.
            .max_by_key(|check| match check {
                QuotaCheck::Ok => (0, 0),
                QuotaCheck::Warn { used_pct, .. } => (1, u64::from(*used_pct)),
                QuotaCheck::Reject { retry_after_ms, .. } => (2, *retry_after_ms),
            })
            .unwrap_or(QuotaCheck::Ok)
    }

    fn record(&self, provider: &str, usage: &RequestUsage) {
        let now_ms = now_epoch_ms();
        let mut entries = self.entries.lock().expect("quota mutex poisoned");
        for entry in entries.iter_mut() {
            if entry.config.provider == provider {
                let input = usage.input_tokens.unwrap_or(0);
                let output = usage.output_tokens.unwrap_or(0);
                entry.add(now_ms, 1, input, output);
            }
        }
    }

    fn set_rules(&self, rules: Vec<QuotaConfig>, history: &[QuotaSeedRow]) {
        let now_ms = now_epoch_ms();
        let mut entries = self.entries.lock().expect("quota mutex poisoned");
        let mut old = std::mem::take(&mut *entries);
        for config in rules {
            let kept = old.iter().position(|e| {
                e.config.provider == config.provider && e.config.window == config.window
            });
            entries.push(match kept {
                Some(i) => Entry {
                    config,
                    counter: old.swap_remove(i).counter,
                },
                None => {
                    let mut entry = Entry::new(config);
                    entry.seed(now_ms, history);
                    entry
                }
            });
        }
    }

    fn snapshot(&self) -> Vec<QuotaSnapshot> {
        let now_ms = now_epoch_ms();
        let entries = self.entries.lock().expect("quota mutex poisoned");
        entries
            .iter()
            .map(|e| QuotaSnapshot {
                config: e.config.clone(),
                totals: e.counter.totals(now_ms),
                next_boundary_ms: e.counter.next_boundary_ms(now_ms),
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::quota::{QuotaCheck, QuotaWindow};

    fn cfg(provider: &str, max_requests: u64) -> QuotaConfig {
        QuotaConfig {
            provider: provider.into(),
            window: QuotaWindow::Rolling {
                duration_ms: 60 * 60 * 1_000,
            }, // 1h
            max_requests: Some(max_requests),
            max_input_tokens: None,
            max_output_tokens: None,
            warn_pct: 80,
        }
    }

    fn usage(input: u64, output: u64) -> RequestUsage {
        RequestUsage {
            input_tokens: Some(input),
            output_tokens: Some(output),
            ..Default::default()
        }
    }

    #[test]
    fn check_returns_ok_when_provider_unconfigured() {
        let quota = InMemoryQuota::new(vec![cfg("anthropic", 100)]);
        assert_eq!(quota.check("zai"), QuotaCheck::Ok);
    }

    #[test]
    fn record_increments_counter_for_configured_provider() {
        let quota = InMemoryQuota::new(vec![cfg("anthropic", 100)]);
        // First record does not trip warn (80 out of 100) yet
        for _ in 0..5 {
            quota.record("anthropic", &usage(10, 5));
        }
        // 5 requests → 5%, well below 80% warn threshold
        assert_eq!(quota.check("anthropic"), QuotaCheck::Ok);
    }

    #[test]
    fn record_ignores_unconfigured_provider() {
        let quota = InMemoryQuota::new(vec![cfg("anthropic", 2)]);
        // Recording for an unknown provider must not panic or affect anthropic.
        quota.record("zai", &usage(1_000_000, 1_000_000));
        assert_eq!(quota.check("anthropic"), QuotaCheck::Ok);
    }

    fn past(provider: &str, ago_ms: u64) -> QuotaSeedRow {
        QuotaSeedRow {
            provider: provider.into(),
            started_at_ms: (now_epoch_ms() - ago_ms) as i64,
            input_tokens: Some(10),
            output_tokens: Some(5),
        }
    }

    fn requests(quota: &InMemoryQuota) -> Vec<u64> {
        let all = quota.snapshot();
        all.iter().map(|s| s.totals.requests).collect()
    }

    fn windowed(max_requests: u64, window: &str) -> QuotaConfig {
        QuotaConfig {
            window: crate::domain::quota::parse_window(window).unwrap(),
            ..cfg("anthropic", max_requests)
        }
    }

    const HOUR: u64 = 3_600_000;

    #[test]
    fn a_new_rule_counts_only_history_inside_its_window() {
        let quota = InMemoryQuota::new(vec![]);
        let history = [
            past("anthropic", 0),
            past("anthropic", 3 * HOUR),
            past("anthropic", 30 * HOUR),
            past("zai", 0),
        ];
        let rules = ["rolling:1h", "rolling:5h", "rolling:7d", "calendar:minute"];
        quota.set_rules(rules.map(|w| windowed(9, w)).to_vec(), &history);
        assert_eq!(requests(&quota)[..3], [1, 2, 3]);
        assert!(requests(&quota)[3] <= 1);
    }

    /// History from before midnight must not fill today's counter.
    #[test]
    fn a_calendar_day_starts_at_midnight() {
        let mut entry = Entry::new(windowed(9, "calendar:day"));
        let now = now_epoch_ms();
        let since_midnight = now % (24 * HOUR);
        entry.seed(now, &[past("anthropic", since_midnight + 60_000)]);
        assert_eq!(entry.counter.totals(now).requests, 0);
        entry.seed(now, &[past("anthropic", since_midnight / 2)]);
        assert_eq!(entry.counter.totals(now).requests, 1);
    }

    #[test]
    fn changing_a_limit_keeps_what_was_counted() {
        let quota = InMemoryQuota::new(vec![windowed(9, "rolling:5h")]);
        quota.record("anthropic", &usage(10, 5));
        quota.set_rules(vec![windowed(1, "rolling:5h")], &[past("anthropic", 0)]);
        assert_eq!(requests(&quota), [1], "history is not counted twice");
        assert!(matches!(
            quota.check("anthropic"),
            QuotaCheck::Reject { .. }
        ));
        quota.set_rules(vec![], &[]);
        assert_eq!(quota.check("anthropic"), QuotaCheck::Ok);
    }

    #[test]
    fn every_rule_of_a_credential_is_enforced() {
        let quota = InMemoryQuota::new(vec![
            windowed(100, "rolling:5h"),
            windowed(2, "rolling:7d"),
            windowed(2, "rolling:1h"),
        ]);
        quota.record("anthropic", &usage(10, 5));
        quota.record("anthropic", &usage(10, 5));
        assert_eq!(requests(&quota), [2, 2, 2]);
        // The client is told to wait for the rule that holds longest.
        assert!(matches!(
            quota.check("anthropic"),
            QuotaCheck::Reject { retry_after_ms, .. } if retry_after_ms > 24 * HOUR
        ));
    }

    #[test]
    fn check_rejects_at_max() {
        let quota = InMemoryQuota::new(vec![cfg("anthropic", 3)]);
        quota.record("anthropic", &usage(10, 5));
        quota.record("anthropic", &usage(10, 5));
        quota.record("anthropic", &usage(10, 5));
        let result = quota.check("anthropic");
        assert!(
            matches!(
                result,
                QuotaCheck::Reject {
                    metric: "requests",
                    ..
                }
            ),
            "expected Reject at max, got {result:?}"
        );
    }
}
