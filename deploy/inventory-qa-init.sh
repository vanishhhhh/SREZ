#!/bin/sh
set -eu

[ "$POSTGRES_DB" = srez_inventory_qa ] && [ "$POSTGRES_USER" = postgres ]
[ -n "$SREZ_INVENTORY_RUNTIME_PASSWORD" ] && [ "$POSTGRES_PASSWORD" != "$SREZ_INVENTORY_RUNTIME_PASSWORD" ]
psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 <<'SQL'
\getenv qa_password SREZ_INVENTORY_RUNTIME_PASSWORD
CREATE ROLE srez_inventory_activation_qa NOLOGIN;
CREATE ROLE srez_inventory_runtime LOGIN PASSWORD :'qa_password';
GRANT srez_inventory_activation_qa TO srez_inventory_runtime;
ALTER DATABASE srez_inventory_qa OWNER TO srez_inventory_runtime;
SQL
