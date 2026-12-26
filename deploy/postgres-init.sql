-- Non-superuser, NOBYPASSRLS runtime database role for SmartPack KD.
-- Runs automatically on first PostgreSQL container initialization.
--
-- Boundary of this shared psql entry (also embedded by `db:migrate -- --initialize-role`):
--   1. It creates a new dedicated role only when the name does not exist yet.
--   2. For an existing role it never changes the password, attributes or owners;
--      it only accepts a role carrying this exact database's purpose comment
--      (`smartpack-runtime:<database oid>`), then re-validates restrictions and
--      idempotently grants CONNECT/USAGE.
--   3. Any pre-existing/legacy cluster role without that verifiable purpose
--      comment, or with a comment bound to another database, is rejected:
--      `Existing runtime identity requires dedicated ownership verification`.
--      It never adopts, modifies or re-password an unverifiable existing role.

\set app_user ''
\set app_password ''
\getenv app_user POSTGRES_APP_USER
\getenv app_password POSTGRES_APP_PASSWORD

SELECT set_config('smartpack.init_app_user', :'app_user', false) \g /dev/null
SELECT set_config('smartpack.init_app_password', :'app_password', false) \g /dev/null

-- BEGIN SHARED INITIALIZATION
DO $$
DECLARE
  v_user TEXT := NULLIF(current_setting('smartpack.init_app_user', true), '');
  v_password TEXT := NULLIF(current_setting('smartpack.init_app_password', true), '');
BEGIN
  PERFORM pg_advisory_xact_lock(20261207, 1);
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Explicit application identity is required';
  END IF;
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
    EXECUTE format('COMMENT ON ROLE %I IS %L', v_user, 'smartpack-runtime:' || (SELECT oid::text FROM pg_database WHERE datname = current_database()));
  ELSE
    IF shobj_description((SELECT oid FROM pg_roles WHERE rolname = v_user), 'pg_authid') IS DISTINCT FROM
      'smartpack-runtime:' || (SELECT oid::text FROM pg_database WHERE datname = current_database()) THEN
      RAISE EXCEPTION 'Existing runtime identity requires dedicated ownership verification';
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = v_user
    AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
      OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
    AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspowner = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datdba = r.oid)
    AND NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.proowner = r.oid AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema')
    AND NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE t.typowner = r.oid AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema')
    AND NOT EXISTS (SELECT 1 FROM pg_default_acl WHERE defaclrole = r.oid)) THEN
    RAISE EXCEPTION 'Runtime identity is not dedicated and restricted';
  END IF;

  EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), v_user);
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', v_user);
END $$;
