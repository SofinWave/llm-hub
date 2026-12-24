//! Storage adapters: Postgres, in-memory doubles, and the request-log queue.

pub mod async_request_log;
pub mod config_columns;
pub mod memory;
pub mod memory_auth;
pub mod memory_collected_usage;
pub mod memory_mcp;
pub mod memory_muse_bridge;
pub mod muse_videos;
pub mod pg;
pub mod secrets;

pub use async_request_log::AsyncRequestLog;
pub use muse_videos::FsVideoFiles;
