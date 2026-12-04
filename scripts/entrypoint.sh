#!/bin/sh
# Waits for /shared/db-endpoints.env to exist then sources it and starts the service
echo "Waiting for Floci cloud init to complete..."
until [ -f /shared/db-endpoints.env ]; do
  sleep 2
done
echo "Cloud endpoints available:"
cat /shared/db-endpoints.env

# Source the endpoints as env vars
export $(grep -v '^#' /shared/db-endpoints.env | xargs)

# Map generic DB_HOST vars from the RDS endpoint vars
export CATALOG_DB_HOST="${catalog-db_HOST}"
export CATALOG_DB_PORT="${catalog-db_PORT}"
export ACCESS_DB_HOST="${access-db_HOST}"
export ACCESS_DB_PORT="${access-db_PORT}"
export EMPLOYEE_DB_HOST="${employee-db_HOST}"
export EMPLOYEE_DB_PORT="${employee-db_PORT}"
export NOTIFICATION_DB_HOST="${notification-db_HOST}"
export NOTIFICATION_DB_PORT="${notification-db_PORT}"

echo "Starting service: $SERVICE_NAME"
exec node server.js
