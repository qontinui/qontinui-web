#!/bin/bash
# Stop staging environment

set -e

echo "🛑 Stopping Staging Environment"
echo "================================"

docker compose -f docker-compose.staging.yml down

echo ""
echo "✅ Staging services stopped"
echo ""
echo 'To also delete the volumes these services use (destructive):'
echo '  docker compose -f docker-compose.staging.yml down -v'
echo 'That deletes the staging database and the uploaded files (object store).'
echo ''
echo 'It keeps two volumes no service mounts any more:'
echo '  redis_staging_data  Redis 7 data, from before Valkey'
echo '  minio_staging_data  MinIO data, from before the current object store'
echo 'To delete one of them (destructive):'
echo '  docker volume rm <project>_<volume>'
echo ""
