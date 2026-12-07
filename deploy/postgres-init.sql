-- Non-superuser, NOBYPASSRLS runtime database role for SmartPack KD.
-- Runs automatically on first PostgreSQL container initialization.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'smartpack_app') THEN
    CREATE ROLE smartpack_app WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      NOBYPASSRLS
      PASSWORD 'smartpack_app_change_me';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO smartpack_app', current_database());
END $$;

GRANT USAGE ON SCHEMA public TO smartpack_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO smartpack_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO smartpack_app;
