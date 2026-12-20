-- Store the 1-hour TTL cache write price alongside the 5-minute price.
ALTER TABLE pricing
    ADD COLUMN cache_write_1h_per_token double precision;
