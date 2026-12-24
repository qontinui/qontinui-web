"""
Recording storage manager service.

Manages S3 storage operations for recordings.
"""

from uuid import UUID

import structlog

from app.services.object_storage import S3Backend, object_storage

logger = structlog.get_logger(__name__)


class RecordingStorageManager:
    """Manages S3 storage for recording files."""

    @classmethod
    def delete_recording_files(cls, s3_prefix: str | None) -> int:
        """Delete the S3 files of the recording stored under ``s3_prefix``."""
        return cls._delete_prefix(f"{s3_prefix}/") if s3_prefix else 0

    @classmethod
    def delete_project_files(cls, project_id: UUID) -> int:
        """Delete the S3 files of every recording of a project."""
        return cls._delete_prefix(f"recordings/{project_id}/")

    @staticmethod
    def _delete_prefix(prefix: str) -> int:
        """Delete every file under ``prefix``; a failure is logged, not raised.

        It blocks on the network, so async callers run it in a thread.
        """
        backend = object_storage.backend
        if not isinstance(backend, S3Backend):
            logger.warning("s3_cleanup_skipped", backend_type=type(backend).__name__)
            return 0
        deleted_count = 0
        try:
            pages = backend.client.get_paginator("list_objects_v2").paginate(
                Bucket=backend.bucket_name, Prefix=prefix
            )
            for page in pages:
                keys = [{"Key": obj["Key"]} for obj in page.get("Contents", [])]
                if not keys:
                    continue
                # A page holds at most 1000 keys, which is what one request takes.
                result = backend.client.delete_objects(
                    Bucket=backend.bucket_name, Delete={"Objects": keys, "Quiet": True}
                )
                errors = result.get("Errors", [])
                deleted_count += len(keys) - len(errors)
                if errors:
                    logger.error("s3_delete_failed", prefix=prefix, errors=errors)
        except Exception as e:
            logger.error(
                "s3_cleanup_failed",
                prefix=prefix,
                deleted_count=deleted_count,
                error=str(e),
            )
            return deleted_count
        logger.info(
            "recording_s3_files_deleted", prefix=prefix, deleted_count=deleted_count
        )
        return deleted_count
