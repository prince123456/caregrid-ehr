#!/bin/sh
# Creates the two database roles CareGrid needs. Runs once, on first start of the Postgres volume.
#   caregrid_owner  owns the schema, runs migrations and seeds (never used by the running API)
#   caregrid_app    runtime role: no superuser, no BYPASSRLS, owns nothing -> RLS always applies
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE caregrid_owner LOGIN PASSWORD '${CAREGRID_OWNER_PASSWORD}';
CREATE ROLE caregrid_app LOGIN PASSWORD '${CAREGRID_APP_PASSWORD}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
CREATE DATABASE caregrid OWNER caregrid_owner;
CREATE DATABASE keycloak OWNER caregrid_owner;
SQL
