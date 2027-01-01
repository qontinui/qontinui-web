#!/bin/bash
# Stop development environment

set -e

echo "🛑 Stopping Development Environment"
echo "===================================="

docker compose -f docker-compose.yml down

echo ""
echo "✅ Development services stopped"
echo ""
echo 'To also delete the volumes these services use (destructive):'
echo '  docker compose -f docker-compose.yml down -v'
echo ''
echo 'It keeps two volumes no service mounts any more:'
echo '  redis_data  Redis 7 data, from before Valkey'
echo '  minio_data  MinIO data, from before the current object store'
echo 'To delete one of them (destructive):'
echo '  docker volume rm <project>_<volume>'
echo 'Postgres runs from qontinui-stack; neither command touches it.'
echo ""
