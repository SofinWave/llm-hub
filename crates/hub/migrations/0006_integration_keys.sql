-- The browser extension and MCP clients now present virtual keys.
INSERT INTO permissions (name) VALUES ('extension.connect'), ('mcp.use');
INSERT INTO role_has_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'admin' AND p.name IN ('extension.connect', 'mcp.use');

DELETE FROM muse_bridge WHERE key IN ('bridge_token', 'mcp_token');
