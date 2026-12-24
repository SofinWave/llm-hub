//! Use cases — orchestrators that own no framework deps.

pub mod admin;
pub mod collected_usage;
pub mod credential_kinds;
pub mod find_route;
pub mod handle_messages;
pub mod list_models;
pub mod muse_video;

pub use admin::{
    CompleteAnthropicOAuth, CompleteMuseLogin, CompleteOpenAiOAuth, GetAccountUsage, GetConfig,
    GetQuotaStatus, GetRecentRequests, GetStatus, GetUsageSummary, PatchConfig,
    StartAnthropicOAuth, StartMuseLogin, StartOpenAiOAuth, TestCredential, UpdateConfig,
};
pub use collected_usage::CollectedUsage;
pub use credential_kinds::GetCredentialKinds;
pub use find_route::FindRoute;
pub use handle_messages::{
    CountTokensInput, CountTokensOutput, HandleMessages, HandleMessagesInput, HandleMessagesOutput,
};
pub use list_models::{ListModels, ModelEntry};
pub use muse_video::{JobState, JobView, MuseVideoJobs, StartVideo};
