#![cfg(feature = "pg-tests")]
//! `PgMuseBridgeStore` against a real Postgres (`mise run test:pg`).

use hub::adapters::storage::pg::muse_bridge::PgMuseBridgeStore;
use hub::application::errors::ProxyError;
use hub::application::ports::MuseBridgeSettings;
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn tokens_are_created_once_and_stable(pool: PgPool) {
    let store = PgMuseBridgeStore::new(pool.clone());
    let a = store.bridge_token().await.unwrap();
    assert_eq!(a.len(), 43);
    assert_eq!(store.bridge_token().await.unwrap(), a);
    assert_ne!(store.mcp_token().await.unwrap(), a);
    let second = PgMuseBridgeStore::new(pool);
    assert_eq!(second.bridge_token().await.unwrap(), a);
}

#[sqlx::test(migrations = "./migrations")]
async fn rotate_changes_both_tokens(pool: PgPool) {
    let store = PgMuseBridgeStore::new(pool);
    let (b, m) = (
        store.bridge_token().await.unwrap(),
        store.mcp_token().await.unwrap(),
    );
    store.rotate_tokens().await.unwrap();
    assert_ne!(store.bridge_token().await.unwrap(), b);
    assert_ne!(store.mcp_token().await.unwrap(), m);
}

#[sqlx::test(migrations = "./migrations")]
async fn timeout_defaults_to_900_and_validates(pool: PgPool) {
    let store = PgMuseBridgeStore::new(pool);
    assert_eq!(store.job_timeout_secs().await.unwrap(), 900);
    assert!(matches!(
        store.set_job_timeout_secs(30).await,
        Err(ProxyError::BadRequest(_))
    ));
    assert!(store.set_job_timeout_secs(7201).await.is_err());
    store.set_job_timeout_secs(600).await.unwrap();
    assert_eq!(store.job_timeout_secs().await.unwrap(), 600);
}
