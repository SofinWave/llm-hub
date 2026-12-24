#![cfg(feature = "pg-tests")]
//! `PgMcpStore` against a real Postgres (`mise run test:pg`).

use hub::adapters::storage::pg::mcp::PgMcpStore;
use hub::application::ports::{McpCall, McpStore};
use sqlx::PgPool;

#[sqlx::test(migrations = "./migrations")]
async fn tools_turn_off_and_on(pool: PgPool) {
    let store = PgMcpStore::new(pool);
    assert!(store.disabled_tools().await.unwrap().is_empty());
    for _ in 0..2 {
        store.set_tool_enabled("a", false).await.unwrap();
    }
    assert_eq!(
        store.disabled_tools().await.unwrap(),
        ["a".to_string()].into()
    );
    store.set_tool_enabled("a", true).await.unwrap();
    assert!(store.disabled_tools().await.unwrap().is_empty());
}

#[sqlx::test(migrations = "./migrations")]
async fn calls_are_listed_newest_first_with_names(pool: PgPool) {
    let mut users = vec![];
    for name in ["ann", "bob"] {
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id",
        )
        .bind(name)
        .fetch_one(&pool)
        .await
        .unwrap();
        users.push(id);
    }
    let key: i64 = sqlx::query_scalar(
        "INSERT INTO api_keys (user_id, name, prefix, key_hash)
         VALUES ($1, 'laptop', 'p', 'h') RETURNING id",
    )
    .bind(users[0])
    .fetch_one(&pool)
    .await
    .unwrap();
    let store = PgMcpStore::new(pool.clone());
    for (user_id, api_key_id, tool, error) in [
        (users[0], Some(key), "first", None),
        (users[1], None, "second", Some("no browser".to_string())),
    ] {
        store
            .record_call(McpCall {
                user_id,
                api_key_id,
                tool: tool.into(),
                error,
                duration_ms: 12,
            })
            .await
            .unwrap();
    }

    let all = store.recent_calls(None, 10).await.unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].tool, "second");
    assert_eq!(all[0].error.as_deref(), Some("no browser"));
    assert_eq!(all[0].username.as_deref(), Some("bob"));
    assert_eq!(all[1].key_name.as_deref(), Some("laptop"));
    assert_eq!(all[1].duration_ms, 12);
    assert_eq!(store.recent_calls(None, 1).await.unwrap().len(), 1);

    let anns = store.recent_calls(Some(users[0]), 10).await.unwrap();
    assert_eq!(anns.len(), 1);
    assert_eq!(anns[0].tool, "first");

    // The history outlives the user.
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(users[1])
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(
        store.recent_calls(None, 10).await.unwrap()[0].username,
        None
    );
}
