//! Frameworks ring: axum-specific glue + drivers.

pub mod access;
pub mod admin;
pub mod auth;
pub mod collected;
pub mod error;
pub mod handler;
pub mod listen;
pub mod mcp;
pub mod muse_bridge;
pub mod openapi;
pub mod server;
pub mod stream;

pub use admin::{AdminState, build_admin_router};
pub use error::ProxyError;
pub use muse_bridge::{MuseState, build_muse_router};
pub use server::build_router;
