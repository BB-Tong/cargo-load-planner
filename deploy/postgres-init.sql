-- Non-superuser, NOBYPASSRLS runtime database role for SmartPack KD.
-- Runs automatically on first PostgreSQL container initialization.

\set app_user ''
\set app_password ''
\getenv app_user POSTGRES_APP_USER
\getenv app_password POSTGRES_APP_PASSWORD

SELECT set_config('smartpack.init_app_user', :'app_user', false) \g /dev/null
SELECT set_config('smartpack.init_app_password', :'app_password', false) \g /dev/null

DO $$
DECLARE
  v_user TEXT := COALESCE(NULLIF(current_setting('smartpack.init_app_user', true), ''), 'smartpack_app');
  v_password TEXT := NULLIF(current_setting('smartpack.init_app_password', true), '');
BEGIN
  IF v_user = current_user THEN
    RAISE EXCEPTION 'POSTGRES_APP_USER (%) must be distinct from POSTGRES_ADMIN_USER (%)', v_user, current_user;
  END IF;
  IF v_password IS NULL OR v_password ~* '(replace[-_]?with|change[-_]?me)' THEN
    RAISE EXCEPTION 'POSTGRES_APP_PASSWORD must be set to a non-default password';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = v_user) THEN
    EXECUTE format(
      'CREATE ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
      v_user,
      v_password
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD %L',
      v_user,
      v_password
    );
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), v_user);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', v_user);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', v_user);
  EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', v_user);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', v_user);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', v_user);
END $$;
