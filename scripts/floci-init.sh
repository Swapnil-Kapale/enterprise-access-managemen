#!/bin/sh
set -e

ENDPOINT="http://floci:4566"
REGION="us-east-1"
AWS="aws --endpoint-url=$ENDPOINT --region $REGION"
OUTPUT="/shared/db-endpoints.env"

echo "Waiting for Floci to be ready..."
until curl -sf "$ENDPOINT/health" > /dev/null; do sleep 2; done
echo "Floci is ready."

# Create SQS queue (idempotent)
$AWS sqs create-queue --queue-name access-decisions 2>/dev/null || true
echo "SQS queue ready."

> $OUTPUT  # always overwrite with fresh IPs

create_or_get_rds() {
  ID=$1; ENGINE=$2; DBNAME=$3

  # Try to create — ignore AlreadyExists error
  $AWS rds create-db-instance \
    --db-instance-identifier "$ID" \
    --db-instance-class db.t3.micro \
    --engine "$ENGINE" \
    --master-username postgres \
    --master-user-password postgres \
    --db-name "$DBNAME" 2>/dev/null || true

  # Wait until available
  for i in $(seq 1 30); do
    STATUS=$($AWS rds describe-db-instances --db-instance-identifier "$ID" \
      --query 'DBInstances[0].DBInstanceStatus' --output text 2>/dev/null || echo "not-found")
    echo "  $ID: $STATUS"
    [ "$STATUS" = "available" ] && break
    sleep 3
  done

  # Always fetch current endpoint (works whether we just created or it already existed)
  ADDR=$($AWS rds describe-db-instances --db-instance-identifier "$ID" \
    --query 'DBInstances[0].Endpoint.Address' --output text)
  PORT=$($AWS rds describe-db-instances --db-instance-identifier "$ID" \
    --query 'DBInstances[0].Endpoint.Port' --output text)

  echo "$ID -> $ADDR:$PORT"
  echo "${ID}_HOST=$ADDR" >> $OUTPUT
  echo "${ID}_PORT=$PORT" >> $OUTPUT
}

create_or_get_rds "catalog-db"      "mysql"    "catalog_db"
create_or_get_rds "access-db"       "postgres" "access_db"
create_or_get_rds "employee-db"     "postgres" "employee_db"
create_or_get_rds "notification-db" "postgres" "notification_db"

QUEUE_URL=$($AWS sqs get-queue-url --queue-name access-decisions \
  --query QueueUrl --output text)
echo "SQS_QUEUE_URL=$QUEUE_URL" >> $OUTPUT

echo "All cloud resources provisioned."
cat $OUTPUT
