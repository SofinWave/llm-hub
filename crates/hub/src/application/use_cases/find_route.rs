//! `GET /api/admin/models/route`: which credential would serve a model name,
//! answered by the router itself so admin clients keep no copy of its rules.

use super::admin::strategy_to_payload;
use crate::application::ports::{Provider, RouteRule};
use hub_api::{ModelRoutePayload, ModelRouteTargetPayload};
use std::sync::Arc;

pub struct FindRoute {
    router: Arc<dyn Provider>,
}

impl FindRoute {
    pub fn new(router: Arc<dyn Provider>) -> Self {
        Self { router }
    }

    pub fn execute(&self, model: &str) -> ModelRoutePayload {
        let Some(found) = self.router.find_route(model) else {
            return ModelRoutePayload::default();
        };
        let (name, strategy) = match found.rule {
            RouteRule::Model { name, strategy } => {
                (Some(name), Some(strategy_to_payload(strategy)))
            }
            RouteRule::Credential => (None, None),
        };
        ModelRoutePayload {
            model: name,
            strategy,
            targets: found
                .targets
                .into_iter()
                .map(|t| ModelRouteTargetPayload {
                    credential: t.credential,
                    model: t.model,
                })
                .collect(),
        }
    }
}
