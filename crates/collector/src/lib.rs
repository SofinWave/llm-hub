//! collector — reads local LLM tool usage and pushes it to llm-hub.

pub mod adapters;
pub mod application;
pub mod config;
pub mod errors;
pub mod runner;
pub mod schedule;
pub mod ui;

pub use errors::FrameworkError;
