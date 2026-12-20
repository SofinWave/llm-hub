use chrono::NaiveDate;

use crate::domain::value_objects::{ModelId, PricePerToken};

/// One row in the pricing store. A single LiteLLM entry produces up to two
/// `ModelPricing` values with different `lookup_key`s — one raw, one with
/// the provider composed in — both carrying the same display `model`.
#[derive(Debug, Clone, PartialEq)]
pub struct ModelPricing {
    pub lookup_key: String,
    pub model: ModelId,
    pub provider_id: String,
    pub input_rate: PricePerToken,
    pub output_rate: PricePerToken,
    pub cache_read_rate: Option<PricePerToken>,
    /// 5-minute (or default) cache write rate per token.
    pub cache_write_rate: Option<PricePerToken>,
    /// 1-hour TTL cache write rate per token (`cache_creation_input_token_cost_above_1hr`).
    pub cache_write_1h_rate: Option<PricePerToken>,
    pub last_synced: NaiveDate,
}
