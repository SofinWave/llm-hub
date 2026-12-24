//! `BridgeRegistry`: one `BridgeHub` per user, so a user's jobs only ever run
//! in that user's own browser.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use tokio::sync::mpsc::UnboundedSender;
use tokio_util::sync::CancellationToken;

use super::BridgeHub;
use crate::application::ports::{
    BridgeStatus, RenderFailure, RenderedVideo, VideoBridge, VideoSpec,
};

#[derive(Default)]
pub struct BridgeRegistry {
    hubs: Mutex<HashMap<i64, Arc<BridgeHub>>>,
}

impl BridgeRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn for_user(&self, user_id: i64) -> Arc<BridgeHub> {
        let mut hubs = self.hubs.lock().expect("bridge registry lock");
        hubs.entry(user_id).or_default().clone()
    }
}

#[async_trait]
impl VideoBridge for BridgeRegistry {
    fn status(&self, user_id: i64) -> BridgeStatus {
        self.for_user(user_id).status()
    }

    async fn render(
        &self,
        user_id: i64,
        spec: VideoSpec,
        progress: UnboundedSender<String>,
        cancel: CancellationToken,
    ) -> Result<RenderedVideo, RenderFailure> {
        self.for_user(user_id).render(spec, progress, cancel).await
    }
}
