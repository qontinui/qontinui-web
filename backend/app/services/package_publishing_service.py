"""
Package publishing service.

Provides business logic for publishing packages and versions with security scanning.
Extracted from code_packages.py for SRP compliance.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import UUID

import structlog
from sqlalchemy.exc import IntegrityError, InvalidRequestError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.exc import StaleDataError

from app.crud import code_package as crud
from app.models.code_package import CodePackage, PackageVersion, SecurityScanStatus
from app.schemas.code_package import PackageCreate, PackageUpdate, VersionCreate
from app.services.code_security import CodeSecurityScanner, SecurityStatus

logger = structlog.get_logger(__name__)

# PostgreSQL SQLSTATEs.
_UNIQUE_VIOLATION = "23505"
_FOREIGN_KEY_VIOLATION = "23503"


class PackageNotFoundError(Exception):
    """Raised when a package is not found."""


class PackageOwnershipError(Exception):
    """Raised when user doesn't own the package."""


class PackageNameTakenError(Exception):
    """Raised when another package already has the requested name."""

    def __init__(self, name: str):
        super().__init__(f"A package named '{name}' already exists")


class PackageCategoryNotFoundError(Exception):
    """Raised when a package names a category that does not exist."""

    def __init__(self, category_id: int):
        super().__init__(f"Package category {category_id} does not exist")


class PackageVersionExistsError(Exception):
    """Raised when a package already has the version being published."""

    def __init__(self, version: str):
        super().__init__(f"Version {version} already exists")


class SecurityScanFailedError(Exception):
    """Raised when security scan fails for a version."""

    def __init__(self, message: str, scan_result: dict):
        super().__init__(message)
        self.scan_result = scan_result


class PackagePublishingService:
    """
    Service for package publishing operations.

    Handles:
    - Creating new packages
    - Publishing new versions with security scanning
    - Updating and deleting packages
    """

    async def create_package(
        self,
        db: AsyncSession,
        user_id: UUID,
        package_data: PackageCreate,
    ) -> CodePackage:
        """
        Create a new package.

        Args:
            db: Database session
            user_id: ID of the user creating the package
            package_data: Package creation data

        Returns:
            Created CodePackage

        Raises:
            PackageNameTakenError: Another package has this name
            PackageCategoryNotFoundError: The named category does not exist
        """
        # The slug IS the name: `PackageBase` admits only [a-z0-9-].
        if await crud.get_package_by_slug(db, package_data.name):
            raise PackageNameTakenError(package_data.name)
        await self._require_category(db, package_data.category_id)

        try:
            package = await crud.create_package(db, user_id, package_data)
        except IntegrityError as exc:
            # The checks above are not the guarantee, the constraints are: a
            # concurrent write can land between the two.
            await db.rollback()
            if getattr(exc.orig, "sqlstate", None) == _UNIQUE_VIOLATION:
                raise PackageNameTakenError(package_data.name) from exc
            self._raise_if_category_gone(exc, package_data.category_id)
            raise
        logger.info("package_created", package_id=package.id, user_id=str(user_id))
        return package

    async def _require_category(
        self, db: AsyncSession, category_id: int | None
    ) -> None:
        """Raise unless ``category_id`` is absent or names a category."""
        if category_id is None:
            return
        if await crud.get_category_by_id(db, category_id) is None:
            raise PackageCategoryNotFoundError(category_id)

    @staticmethod
    def _raise_if_category_gone(exc: IntegrityError, category_id: int | None) -> None:
        """Raise when the write failed because the category was just deleted."""
        sqlstate = getattr(exc.orig, "sqlstate", None)
        if category_id is not None and sqlstate == _FOREIGN_KEY_VIOLATION:
            raise PackageCategoryNotFoundError(category_id) from exc

    @staticmethod
    @asynccontextmanager
    async def _package_can_vanish(
        db: AsyncSession, package_id: int
    ) -> AsyncIterator[None]:
        """
        Answer "not found" when a write failed because the package was deleted
        after the ownership check. Any other failure is raised unchanged.
        """
        try:
            yield
        except (StaleDataError, InvalidRequestError) as exc:
            # An UPDATE that matched no row, or a reload of a row that is gone.
            await db.rollback()
            if await crud.get_package_by_id(db, package_id) is None:
                raise PackageNotFoundError(f"Package {package_id} not found") from exc
            raise

    async def get_package_with_ownership(
        self,
        db: AsyncSession,
        package_id: int,
        user_id: UUID,
    ) -> CodePackage:
        """
        Get package and verify ownership.

        Args:
            db: Database session
            package_id: Package ID
            user_id: User ID to verify ownership

        Returns:
            CodePackage if found and owned by user

        Raises:
            PackageNotFoundError: Package not found
            PackageOwnershipError: User doesn't own the package
        """
        package = await crud.get_package_by_id(db, package_id)
        if not package:
            raise PackageNotFoundError(f"Package {package_id} not found")

        if package.author_id != user_id:
            raise PackageOwnershipError(
                f"User {user_id} doesn't own package {package_id}"
            )

        return package

    async def publish_version(
        self,
        db: AsyncSession,
        package_id: int,
        version_data: VersionCreate,
        user_id: UUID,
    ) -> PackageVersion:
        """
        Publish a new version of a package with security scanning.

        Args:
            db: Database session
            package_id: Package ID
            version_data: Version creation data
            user_id: User ID for ownership verification

        Returns:
            Created PackageVersion

        Raises:
            PackageNotFoundError: Package not found
            PackageOwnershipError: User doesn't own the package
            SecurityScanFailedError: Security scan failed
            PackageVersionExistsError: The package already has this version
        """
        # Verify ownership
        package = await self.get_package_with_ownership(db, package_id, user_id)

        # Create version with PENDING security status
        try:
            async with self._package_can_vanish(db, package_id):
                version = await crud.publish_version(db, package_id, version_data)
        except IntegrityError as exc:
            await db.rollback()
            sqlstate = getattr(exc.orig, "sqlstate", None)
            if sqlstate == _UNIQUE_VIOLATION:
                raise PackageVersionExistsError(version_data.version) from exc
            if sqlstate == _FOREIGN_KEY_VIOLATION:
                # The package was deleted after the ownership check.
                raise PackageNotFoundError(f"Package {package_id} not found") from exc
            raise

        # Run security scan
        scanner = CodeSecurityScanner()
        scan_result = scanner.scan_code(
            version_data.code_content, verified=bool(package.is_verified)
        )

        # Update version with scan results
        scan_status_map = {
            SecurityStatus.PASSED: SecurityScanStatus.PASSED.value,
            SecurityStatus.WARNING: SecurityScanStatus.PASSED.value,  # Allow with warnings
            SecurityStatus.FAILED: SecurityScanStatus.FAILED.value,
        }

        async with self._package_can_vanish(db, package_id):
            version = await crud.update_version_security_scan(
                db,
                version,
                scan_status_map[scan_result.status],
                scan_result.model_dump(),
            )

        # Reject if security scan failed
        if scan_result.status == SecurityStatus.FAILED:
            logger.warning(
                "version_publish_rejected",
                package_id=package_id,
                version_id=version.id,
                user_id=str(user_id),
                risk_score=scan_result.risk_score,
            )
            raise SecurityScanFailedError(
                # The refused version is stored, so its number cannot be reused.
                f"Security scan failed. Version {version_data.version} is now used: "
                "publish the corrected code under a new version number",
                scan_result.model_dump(),
            )

        # Log warning if has warnings
        if scan_result.status == SecurityStatus.WARNING:
            logger.info(
                "version_published_with_warnings",
                package_id=package_id,
                version_id=version.id,
                user_id=str(user_id),
                warnings_count=len(
                    [i for i in scan_result.issues if i.severity.value == "medium"]
                ),
            )

        logger.info(
            "version_published",
            package_id=package_id,
            version_id=version.id,
            version=version.version,
            user_id=str(user_id),
        )
        return version

    async def update_package(
        self,
        db: AsyncSession,
        package_id: int,
        update_data: PackageUpdate,
        user_id: UUID,
    ) -> CodePackage:
        """
        Update package metadata.

        Args:
            db: Database session
            package_id: Package ID
            update_data: Update data
            user_id: User ID for ownership verification

        Returns:
            Updated CodePackage

        Raises:
            PackageNotFoundError: Package not found
            PackageOwnershipError: User doesn't own the package
            PackageCategoryNotFoundError: The named category does not exist
        """
        package = await self.get_package_with_ownership(db, package_id, user_id)
        await self._require_category(db, update_data.category_id)
        try:
            async with self._package_can_vanish(db, package_id):
                package = await crud.update_package(db, package, update_data)
        except IntegrityError as exc:
            await db.rollback()
            self._raise_if_category_gone(exc, update_data.category_id)
            raise
        logger.info("package_updated", package_id=package_id, user_id=str(user_id))
        return package

    async def delete_package(
        self,
        db: AsyncSession,
        package_id: int,
        user_id: UUID,
    ) -> None:
        """
        Delete a package.

        Args:
            db: Database session
            package_id: Package ID
            user_id: User ID for ownership verification

        Raises:
            PackageNotFoundError: Package not found
            PackageOwnershipError: User doesn't own the package
        """
        package = await self.get_package_with_ownership(db, package_id, user_id)
        await crud.delete_package(db, package)
        logger.info("package_deleted", package_id=package_id, user_id=str(user_id))


# Singleton instance for dependency injection
package_publishing_service = PackagePublishingService()
