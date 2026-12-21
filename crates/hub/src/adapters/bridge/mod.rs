//! Bridge to the LLM Hub Chrome extension (currently used for muse.ai video renders).

pub mod hub;
pub mod protocol;

pub use hub::BridgeHub;
