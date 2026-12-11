#!/bin/sh
# Local provisioning of database logins and databases (runs once, on an empty
# data volume). Mirrors database-design.md §14 (DBD-45):
#   jingle_owner      schema owner; migrations only
#   jingle_app        login of the application role (member of jingle_application)
#   jingle_retention, jingle_readonly   group roles; no local login needed yet
#   edgeflow          EdgeFlow registry user; owns only the separate edgeflow database
# Passwords come from the mounted secret files; none is written here.
set -eu

owner_pw="$(cat /run/secrets/jingle_owner_password)"
app_pw="$(cat /run/secrets/jingle_app_password)"
edgeflow_pw="$(cat /run/secrets/edgeflow_db_password)"

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres \
  -v owner_pw="$owner_pw" -v app_pw="$app_pw" -v edgeflow_pw="$edgeflow_pw" <<'SQL'
CREATE ROLE jingle_application NOLOGIN;
CREATE ROLE jingle_retention NOLOGIN;
CREATE ROLE jingle_readonly NOLOGIN;
CREATE ROLE jingle_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE jingle_app LOGIN PASSWORD :'app_pw' IN ROLE jingle_application;
CREATE ROLE edgeflow LOGIN PASSWORD :'edgeflow_pw';

CREATE DATABASE jingle OWNER jingle_owner;
CREATE DATABASE jingle_test OWNER jingle_owner;
CREATE DATABASE edgeflow OWNER edgeflow;

-- No role may connect to a database it does not need.
REVOKE CONNECT, TEMPORARY ON DATABASE jingle, jingle_test, edgeflow FROM PUBLIC;
GRANT CONNECT ON DATABASE jingle, jingle_test TO jingle_application, jingle_retention, jingle_readonly;
GRANT CONNECT ON DATABASE edgeflow TO edgeflow;
SQL

for db in jingle jingle_test; do
  psql -v ON_ERROR_STOP=1 --username postgres --dbname "$db" -c 'REVOKE CREATE ON SCHEMA public FROM PUBLIC;'
done
