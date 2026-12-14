"""AWS S3 storage backend."""

import mimetypes
from datetime import datetime
from typing import BinaryIO
from urllib.parse import unquote, urlsplit

import boto3
import structlog
from botocore.config import Config
from botocore.exceptions import ClientError
from fastapi import HTTPException, status

from app.core.config import settings
from app.services.storage.base import StorageBackend

logger = structlog.get_logger(__name__)


def _supports_checksum_config() -> bool:
    """True when this botocore's Config knows the checksum-posture options
    (botocore >= 1.36)."""
    return "request_checksum_calculation" in getattr(Config, "OPTION_DEFAULTS", {})


class S3Backend(StorageBackend):
    """AWS S3 storage backend."""

    def __init__(
        self,
        bucket_name: str,
        region: str,
        access_key: str | None = None,
        secret_key: str | None = None,
        endpoint_url: str | None = None,
    ):
        self.bucket_name = bucket_name
        self.region = region
        self.endpoint_url = endpoint_url

        # Configure boto3 client
        s3_addressing_style = "path" if endpoint_url else "auto"
        # A self-hosted store (an endpoint URL: the docker-compose versitygw)
        # gets checksums only where the S3 API requires them. botocore's
        # default since 1.36 adds CRC32 trailers to every PUT, which the store
        # was not conformance-tested with: qontinui-stack's D7 subset runs
        # boto3 with "when_required" (plan
        # 2026-11-22-fetches-stop-depending-on-upstreams). Real AWS keeps the
        # SDK default.
        #
        # pyproject allows boto3 ^1.35, and these two Config options arrived in
        # botocore 1.36 (the same release that made CRC32 the default). On an
        # older botocore the option does not exist AND the default it would
        # override does not exist either, so it is skipped, never passed: an
        # unknown Config kwarg raises TypeError.
        checksum_kwargs: dict[str, str] = {}
        if endpoint_url:
            if _supports_checksum_config():
                checksum_kwargs = {
                    "request_checksum_calculation": "when_required",
                    "response_checksum_validation": "when_required",
                }
            else:
                logger.info(
                    "s3_checksum_config_unsupported_by_botocore", endpoint=endpoint_url
                )
        config = Config(
            region_name=region,
            signature_version="s3v4",
            retries={"max_attempts": 3, "mode": "standard"},
            s3={"addressing_style": s3_addressing_style},
            **checksum_kwargs,
        )

        if endpoint_url:
            self.client = boto3.client(
                "s3",
                endpoint_url=endpoint_url,
                aws_access_key_id=access_key,
                aws_secret_access_key=secret_key,
                config=config,
            )
            self.use_path_style = True
        else:
            if access_key and secret_key:
                self.client = boto3.client(
                    "s3",
                    aws_access_key_id=access_key,
                    aws_secret_access_key=secret_key,
                    config=config,
                )
            else:
                self.client = boto3.client("s3", config=config)
            self.use_path_style = False

        self._ensure_bucket_exists()

    def _ensure_bucket_exists(self):
        """Create bucket if it doesn't exist."""
        try:
            self.client.head_bucket(Bucket=self.bucket_name)
            logger.info("bucket_exists", bucket=self.bucket_name)
        except ClientError as e:
            error_code = e.response["Error"]["Code"]
            if error_code == "404":
                try:
                    if self.region == "us-east-1":
                        self.client.create_bucket(Bucket=self.bucket_name)
                    else:
                        self.client.create_bucket(
                            Bucket=self.bucket_name,
                            CreateBucketConfiguration={
                                "LocationConstraint": self.region
                            },
                        )
                    logger.info("bucket_created", bucket=self.bucket_name)
                except ClientError as create_error:
                    logger.error(
                        "bucket_creation_failed",
                        bucket=self.bucket_name,
                        error=str(create_error),
                    )
                    raise
            elif error_code == "403":
                if settings.ENVIRONMENT == "production":
                    logger.warning(
                        "bucket_access_restricted",
                        bucket=self.bucket_name,
                        message="Received 403 on head_bucket, assuming bucket exists",
                    )
                else:
                    logger.debug(
                        "bucket_access_restricted_dev",
                        bucket=self.bucket_name,
                        message="403 on head_bucket (expected in development)",
                    )
            else:
                logger.error(
                    "bucket_check_failed", bucket=self.bucket_name, error=str(e)
                )
                raise

    def upload_file(
        self,
        file_obj: BinaryIO,
        key: str,
        content_type: str | None = None,
        metadata: dict | None = None,
        cache_control: str | None = None,
    ) -> str:
        """Upload file to S3."""
        try:
            extra_args: dict[str, str | dict[str, str]] = {}

            if content_type:
                extra_args["ContentType"] = content_type
            else:
                guessed_type = mimetypes.guess_type(key)[0]
                if guessed_type:
                    extra_args["ContentType"] = guessed_type

            if metadata:
                extra_args["Metadata"] = {str(k): str(v) for k, v in metadata.items()}

            if cache_control:
                extra_args["CacheControl"] = cache_control
            elif content_type and content_type.startswith("image/"):
                extra_args["CacheControl"] = "max-age=31536000, immutable"

            self.client.upload_fileobj(
                file_obj, self.bucket_name, key, ExtraArgs=extra_args
            )

            logger.info("file_uploaded", key=key, bucket=self.bucket_name)
            return f"https://{self.bucket_name}.s3.{self.region}.amazonaws.com/{key}"

        except ClientError as e:
            logger.error("upload_failed", key=key, error=str(e))
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"Failed to upload file: {str(e)}",
            )

    def download_file(self, key: str) -> bytes:
        """Download file from S3."""
        try:
            response = self.client.get_object(Bucket=self.bucket_name, Key=key)
            body_data: bytes = response["Body"].read()
            return body_data
        except ClientError as e:
            logger.error("download_failed", key=key, error=str(e))
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"File not found: {key}",
            )

    def open_stream(self, key: str) -> BinaryIO:
        """The object's body as a stream (boto3's ``StreamingBody``)."""
        try:
            response = self.client.get_object(Bucket=self.bucket_name, Key=key)
        except ClientError as e:
            logger.error("download_failed", key=key, error=str(e))
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"File not found: {key}",
            )
        body: BinaryIO = response["Body"]
        return body

    def delete_file(self, key: str) -> bool:
        """Delete file from S3."""
        try:
            self.client.delete_object(Bucket=self.bucket_name, Key=key)
            logger.info("file_deleted", key=key, bucket=self.bucket_name)
            return True
        except ClientError as e:
            logger.error("delete_failed", key=key, error=str(e))
            return False

    def key_from_object_url(self, url: str) -> str | None:
        """Invert a virtual-hosted AWS URL, or a path-style one on ``endpoint_url``."""
        parts = urlsplit(url)
        path = unquote(parts.path)
        virtual_hosts = {
            f"{self.bucket_name}.s3.{self.region}.amazonaws.com",
            f"{self.bucket_name}.s3.amazonaws.com",
        }
        if parts.scheme == "https" and parts.netloc in virtual_hosts and len(path) > 1:
            return path[1:]
        if self.endpoint_url:
            endpoint = urlsplit(self.endpoint_url)
            prefix = f"/{self.bucket_name}/"
            if (
                (parts.scheme, parts.netloc) == (endpoint.scheme, endpoint.netloc)
                and path.startswith(prefix)
                and len(path) > len(prefix)
            ):
                return path[len(prefix) :]
        return None

    def get_cdn_url(self, key: str) -> str:
        """Get CDN URL for accessing an image."""
        if settings.USE_CLOUDFRONT and settings.CLOUDFRONT_DOMAIN:
            return f"https://{settings.CLOUDFRONT_DOMAIN}/{key}"
        return self.generate_presigned_url(key, expiration=7 * 24 * 3600)

    def generate_presigned_url(
        self, key: str, expiration: int = 3600, http_method: str = "GET"
    ) -> str:
        """Generate presigned URL for temporary access."""
        try:
            url: str = self.client.generate_presigned_url(
                "get_object" if http_method == "GET" else "put_object",
                Params={"Bucket": self.bucket_name, "Key": key},
                ExpiresIn=expiration,
            )
            return url
        except ClientError as e:
            logger.error("presigned_url_failed", key=key, error=str(e))
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to generate presigned URL",
            )

    def credential_expires_at(self) -> datetime | None:
        """The expiry of the temporary credential this client signs with.

        An assumed role, an EC2 instance profile or an ECS task role gives
        botocore a ``RefreshableCredentials`` carrying its expiry; long-lived
        access keys carry none. botocore exposes no public accessor for it, so
        this reads the signer's credentials defensively and answers None
        whenever that read does not yield a timezone-aware datetime — the
        caller then documents the long-lived-credential assumption rather than
        inventing an expiry.
        """
        try:
            credentials = self.client._request_signer._credentials
        except AttributeError:
            return None
        expiry = getattr(credentials, "_expiry_time", None)
        if isinstance(expiry, datetime) and expiry.tzinfo is not None:
            return expiry
        return None

    def file_exists(self, key: str) -> bool:
        """Check if file exists."""
        try:
            self.client.head_object(Bucket=self.bucket_name, Key=key)
            return True
        except ClientError:
            return False

    def get_file_metadata(self, key: str) -> dict:
        """Get file metadata."""
        try:
            response = self.client.head_object(Bucket=self.bucket_name, Key=key)
            return {
                "size": response["ContentLength"],
                "content_type": response.get("ContentType"),
                "last_modified": response["LastModified"],
                "metadata": response.get("Metadata", {}),
            }
        except ClientError as e:
            logger.error("metadata_fetch_failed", key=key, error=str(e))
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"File not found: {key}",
            )
