-- Runs once when the test container starts (docker-compose.test.yml, G12).
-- A normal application role: not a superuser and without BYPASSRLS, so row-level security
-- applies. It owns the test database and creates one schema per test store.
CREATE ROLE crisisline_app LOGIN PASSWORD 'crisisline-test-only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE crisisline_test OWNER crisisline_app;
