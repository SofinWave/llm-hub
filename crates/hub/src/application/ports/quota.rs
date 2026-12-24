//! QuotaPort — application-layer interface for usage-quota tracking.

use super::QuotaSeedRow;
use crate::domain::RequestUsage;
use crate::domain::quota::{QuotaCheck, QuotaConfig, QuotaSnapshot};

pub trait QuotaPort: Send + Sync {
    /// Pre-flight check of every rule for the given provider name: a reject
    /// beats a warning, and `Ok` means no rule objects. Caller should reject when it
    /// returns `Reject`, log a warning when `Warn`, and proceed otherwise.
    fn check(&self, provider: &str) -> QuotaCheck;

    /// Post-response record. Adds the request to the counter of
    /// every rule for that provider. Idempotent if no quota config matches.
    fn record(&self, provider: &str, usage: &RequestUsage);

    /// Enforce `rules` from now on. A rule whose provider and window were
    /// already enforced keeps its counter; the others start from `history`.
    fn set_rules(&self, rules: Vec<QuotaConfig>, history: &[QuotaSeedRow]);

    /// Returns a point-in-time snapshot of all configured quotas and their
    /// current counters. Used by the admin endpoint.
    fn snapshot(&self) -> Vec<QuotaSnapshot>;
}
