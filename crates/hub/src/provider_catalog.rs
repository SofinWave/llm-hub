//! Providers that need no code of their own: a label, a default URL and a few
//! wire tweaks, listed in `provider_catalog.json`. Adding one is a data change.
//!
//! The list is compiled in rather than fetched, because a base URL decides
//! where a stored API key is sent.

use serde::Deserialize;
use std::sync::LazyLock;

#[derive(Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CatalogEntry {
    /// Stored as the credential's `kind`, so an entry must never be renamed or
    /// removed once released. Also LiteLLM's provider name where it has one:
    /// its price keys are `{slug}/{model}`.
    pub slug: String,
    pub label: String,
    /// Prefill for new credentials. `None` for `custom`.
    #[serde(default)]
    pub openai_base_url: Option<String>,
    /// The upstream only understands `max_tokens`, so a client's
    /// `max_completion_tokens` is renamed on the way out.
    #[serde(default)]
    pub legacy_max_tokens: bool,
}

static CATALOG: LazyLock<Vec<CatalogEntry>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("provider_catalog.json"))
        .expect("provider_catalog.json is valid (checked by tests)")
});

pub fn entries() -> &'static [CatalogEntry] {
    &CATALOG
}

pub fn find(slug: &str) -> Option<&'static CatalogEntry> {
    entries().iter().find(|e| e.slug == slug)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::ProviderKind;
    use std::collections::HashSet;

    #[test]
    fn slugs_are_unique_lowercase_and_do_not_shadow_builtin_kinds() {
        let mut seen = HashSet::new();
        for e in entries() {
            assert!(seen.insert(&e.slug), "duplicate slug {}", e.slug);
            assert_eq!(e.slug, e.slug.trim().to_ascii_lowercase());
            assert_eq!(
                ProviderKind::parse(&e.slug),
                Some(ProviderKind::Compatible(e)),
                "{} is taken by a built-in kind",
                e.slug
            );
        }
    }

    #[test]
    fn urls_are_https_without_a_trailing_slash() {
        for e in entries() {
            match &e.openai_base_url {
                Some(url) => {
                    assert!(url.starts_with("https://"), "{}: {url}", e.slug);
                    assert!(!url.ends_with('/'), "{}: {url}", e.slug);
                }
                None => assert_eq!(e.slug, "custom"),
            }
        }
    }
}
