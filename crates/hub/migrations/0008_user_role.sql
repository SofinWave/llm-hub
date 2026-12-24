-- What someone who only uses the hub needs: call models, see their own usage,
-- and make their own keys. A role already named "user" is left as it is.
WITH created AS (
    INSERT INTO roles (name) VALUES ('user')
    ON CONFLICT (name) DO NOTHING
    RETURNING id
)
INSERT INTO role_has_permissions (role_id, permission_id)
SELECT c.id, p.id FROM created c CROSS JOIN permissions p
WHERE p.name IN ('llm.invoke:*', 'usage.ingest', 'usage.read', 'extension.connect', 'mcp.use', 'keys.manage');
