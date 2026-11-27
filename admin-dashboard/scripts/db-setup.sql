-- Local PostgreSQL setup for CASEVAC: creates or repairs the two login roles,
-- the database and the `casevac` schema. Safe to run again.
--
-- Run through `npm run db:setup` (scripts/db-setup.mjs), which takes the role
-- names, passwords and database name from DATABASE_URL and
-- DATABASE_MIGRATION_URL in .env.local and passes them in as psql variables:
--   owner_user / owner_pw  — owns the schema; migrations connect as this role
--   app_user   / app_pw    — what the dashboard connects as at run time
--   db                     — database name
\set ON_ERROR_STOP on

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'owner_user') AS need_owner \gset
\if :need_owner
  CREATE ROLE :"owner_user" LOGIN PASSWORD :'owner_pw';
\else
  ALTER ROLE :"owner_user" LOGIN PASSWORD :'owner_pw';
\endif

SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') AS need_app \gset
\if :need_app
  CREATE ROLE :"app_user" LOGIN PASSWORD :'app_pw';
\else
  ALTER ROLE :"app_user" LOGIN PASSWORD :'app_pw';
\endif

SELECT NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db') AS need_db \gset
\if :need_db
  CREATE DATABASE :"db" OWNER :"owner_user";
\else
  ALTER DATABASE :"db" OWNER TO :"owner_user";
\endif

\connect :"db"

CREATE SCHEMA IF NOT EXISTS casevac AUTHORIZATION :"owner_user";
ALTER SCHEMA casevac OWNER TO :"owner_user";
GRANT USAGE ON SCHEMA casevac TO :"app_user";

-- Every table and sequence the owner creates later is usable by the app role.
-- (Migrations narrow this where needed, e.g. no UPDATE/DELETE on clinical events.)
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA casevac
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_user" IN SCHEMA casevac
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";

ALTER ROLE :"owner_user" IN DATABASE :"db" SET search_path = casevac;
ALTER ROLE :"app_user"   IN DATABASE :"db" SET search_path = casevac;

\echo
\echo 'CASEVAC database ready.'
