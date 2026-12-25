-- Free text shown instead of the name, which stays the identifier that models,
-- quota rules and the request log use.
ALTER TABLE credentials ADD COLUMN display_name text;
