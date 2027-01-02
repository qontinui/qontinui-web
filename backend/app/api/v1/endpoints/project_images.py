"""
API endpoints for project image management.

Handles image uploads, extraction from screenshots, and image management
for project assets used in visual automation workflows.
"""

import asyncio
import uuid
from typing import Any
from uuid import UUID

import structlog
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_async_db, get_current_active_user_async
from app.middleware.error_handler import not_found_error, validation_error
from app.models.organization import PermissionLevel
from app.models.project_assets import ProjectImage
from app.models.user import User
from app.repositories.project_image import (
    project_image_repository,
    project_screenshot_repository,
)
from app.schemas.project_assets import (
    BatchDeleteResponse,
    BatchProjectImageDelete,
    ProjectImageListResponse,
    ProjectImageResponse,
    ProjectImageUpdate,
    ProjectImageUploadResponse,
)
from app.services.image_sniff import ImageRefused
from app.services.project_file_references import (
    flush_row_or_delete_files,
    other_configurations_naming,
)
from app.services.project_image_service import EXTENSION_MAP, project_image_service
from app.utils.permission_utils import check_project_permission

logger = structlog.get_logger(__name__)

router = APIRouter()

# The length of ``ProjectImage.name``.
MAX_NAME_LENGTH = 255


class ImageExtractRequest(BaseModel):
    """Request schema for extracting image from screenshot."""

    screenshot_id: UUID = Field(..., description="ID of source screenshot")
    region: dict[str, int] = Field(
        ..., description="Region to extract: {x, y, width, height}"
    )
    name: str = Field(..., min_length=1, max_length=255, description="Image name")


@router.post("/{project_id}/images/upload")
async def upload_image(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    file: UploadFile = File(...),
    current_user: User = Depends(get_current_active_user_async),
) -> ProjectImageUploadResponse:
    """Upload an image to a project."""
    logger.info(
        "image_upload_request",
        user_id=str(current_user.id),
        project_id=project_id,
        filename=file.filename,
    )

    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.EDIT
    )

    content_type = project_image_service.validate_mime_type(file.content_type)
    file_size = await project_image_service.validate_file_size(file)
    file_contents = await file.read()
    project_image_service.validate_magic_bytes(file_contents, content_type)

    image_id = uuid.uuid4()
    extension = EXTENSION_MAP[content_type]
    # Only the decoded picture counts against the decode budget, so the storage
    # writes below happen after the block.
    thumbnail_bytes: bytes | None = None
    async with project_image_service.decoded_upload(
        file_contents, content_type
    ) as decoded:
        width, height = decoded.image.size
        try:
            thumbnail_bytes, _, _ = await decoded.in_thread(
                project_image_service.generate_thumbnail
            )
        except Exception as e:
            logger.warning("thumbnail_generation_failed", error=str(e))

    # Upload main image. "originals" marks an upload; an image cropped from a
    # screenshot has no such segment.
    s3_key = f"images/{current_user.id}/{project_id}/originals/{image_id}.{extension}"
    s3_metadata = {
        "user_id": str(current_user.id),
        "project_id": project_id,
        "image_id": str(image_id),
    }
    try:
        await asyncio.to_thread(
            project_image_service.upload_image,
            file_data=file_contents,
            s3_key=s3_key,
            content_type=content_type,
            metadata=s3_metadata,
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to upload image: {str(e)}",
        )

    thumbnail_s3_key: str | None = None
    if thumbnail_bytes is not None:
        try:
            thumbnail_key = f"thumbnails/{current_user.id}/{project_id}/{image_id}.webp"
            await asyncio.to_thread(
                project_image_service.upload_thumbnail,
                thumbnail_data=thumbnail_bytes,
                s3_key=thumbnail_key,
                metadata=s3_metadata,
            )
            thumbnail_s3_key = thumbnail_key
        except Exception as e:
            logger.warning("thumbnail_generation_failed", error=str(e))

    # Create database record
    project_image = ProjectImage(
        id=image_id,
        project_id=UUID(project_id),
        user_id=current_user.id,
        name=(file.filename or f"image_{image_id}")[:MAX_NAME_LENGTH],
        s3_key=s3_key,
        thumbnail_s3_key=thumbnail_s3_key,
        width=width,
        height=height,
        size_bytes=file_size,
        source="uploaded",
        extra_metadata={
            "mime_type": content_type,
            "original_filename": file.filename or "unknown",
            "image_type": "other",
        },
    )
    db.add(project_image)
    await flush_row_or_delete_files(db, s3_key, thumbnail_s3_key)
    await db.commit()
    await db.refresh(project_image)

    # Built before the usage is tracked: a failure there expires the row.
    response = ProjectImageUploadResponse(
        image_id=image_id,
        s3_key=s3_key,
        presigned_url=project_image_service.generate_presigned_url(s3_key),
        size=file_size,
        content_type=content_type,
        created_at=project_image.created_at,
        status="completed",
    )

    await project_image_service.track_upload(
        db=db,
        user_id=current_user.id,
        s3_key=s3_key,
        file_size=file_size,
        project_id=project_id,
        metadata={"image_id": str(image_id)},
    )

    return response


@router.post("/{project_id}/images/extract")
async def extract_image_from_screenshot(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    extract_data: ImageExtractRequest,
    current_user: User = Depends(get_current_active_user_async),
) -> Any:
    """Extract an image region from a screenshot."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.EDIT
    )

    screenshot = await project_screenshot_repository.get_by_project(
        db, extract_data.screenshot_id, UUID(project_id)
    )
    if not screenshot:
        raise not_found_error("Screenshot", "screenshot")

    # Validate region
    region = extract_data.region
    required_keys = {"x", "y", "width", "height"}
    if not all(key in region for key in required_keys):
        raise validation_error(
            f"Region must contain: {', '.join(required_keys)}", "region"
        )

    x, y, width, height = region["x"], region["y"], region["width"], region["height"]
    if x < 0 or y < 0 or width <= 0 or height <= 0:
        raise validation_error("Invalid region coordinates", "region")
    if x + width > screenshot.width or y + height > screenshot.height:
        raise validation_error("Region exceeds screenshot boundaries", "region")

    # Download and crop screenshot
    screenshot_data = project_image_service.download_from_storage(screenshot.s3_key)
    if not screenshot_data:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to download screenshot from storage",
        )

    try:
        cropped_data, _, _, cropped_img = project_image_service.crop_image(
            screenshot_data, x, y, width, height
        )
        cropped_size = len(cropped_data)
    except ImageRefused as e:
        raise validation_error(e.message, "screenshot") from e
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to crop image: {str(e)}",
        )

    image_id = uuid.uuid4()

    # Generate thumbnail
    thumbnail_s3_key: str | None = None
    try:
        thumbnail_bytes, _, _ = project_image_service.generate_thumbnail(cropped_img)
        thumbnail_s3_key = f"thumbnails/{current_user.id}/{project_id}/{image_id}.webp"
        project_image_service.upload_thumbnail(
            thumbnail_data=thumbnail_bytes,
            s3_key=thumbnail_s3_key,
            metadata={"user_id": str(current_user.id), "project_id": project_id},
        )
    except Exception:
        thumbnail_s3_key = None
    cropped_img.close()

    # Upload cropped image
    s3_key = f"images/{current_user.id}/{project_id}/{image_id}.png"
    try:
        project_image_service.upload_image(
            file_data=cropped_data,
            s3_key=s3_key,
            content_type="image/png",
            metadata={
                "user_id": str(current_user.id),
                "source_screenshot_id": str(extract_data.screenshot_id),
            },
        )
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to upload extracted image: {str(e)}",
        )

    # Create database record
    project_image = ProjectImage(
        id=image_id,
        project_id=UUID(project_id),
        user_id=current_user.id,
        name=extract_data.name,
        s3_key=s3_key,
        thumbnail_s3_key=thumbnail_s3_key,
        width=width,
        height=height,
        size_bytes=cropped_size,
        source="image_extraction",
        source_screenshot_id=extract_data.screenshot_id,
        source_region=region,
        extra_metadata={"mime_type": "image/png", "image_type": "template"},
    )
    db.add(project_image)
    await flush_row_or_delete_files(db, s3_key, thumbnail_s3_key)
    await db.commit()
    await db.refresh(project_image)

    # Built before the usage is tracked: a failure there expires the row.
    response = project_image_service.build_image_response(project_image)

    await project_image_service.track_upload(
        db=db,
        user_id=current_user.id,
        s3_key=s3_key,
        file_size=cropped_size,
        project_id=project_id,
        metadata={"image_id": str(image_id)},
    )

    return response


@router.get("/{project_id}/images")
async def list_images(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    current_user: User = Depends(get_current_active_user_async),
    source: str | None = Query(None, description="Filter by source type"),
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
) -> ProjectImageListResponse:
    """List images for a project."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.VIEW
    )

    images, total = await project_image_repository.list_by_project(
        db, UUID(project_id), source=source, offset=offset, limit=limit
    )

    return ProjectImageListResponse(
        images=[project_image_service.build_image_response(img) for img in images],
        total=total,
        limit=limit,
        offset=offset,
    )


@router.get("/{project_id}/images/{image_id}")
async def get_image(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    image_id: str,
    current_user: User = Depends(get_current_active_user_async),
) -> ProjectImageResponse:
    """Get a single project image with fresh presigned URL."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.VIEW
    )

    image = await project_image_repository.get_by_project(
        db, UUID(image_id), UUID(project_id)
    )
    if not image:
        raise not_found_error("Image", "image")

    return project_image_service.build_image_response(image)


@router.patch("/{project_id}/images/{image_id}")
async def update_image(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    image_id: str,
    update_data: ProjectImageUpdate,
    current_user: User = Depends(get_current_active_user_async),
) -> ProjectImageResponse:
    """Update project image metadata."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.EDIT
    )

    image = await project_image_repository.get_by_project(
        db, UUID(image_id), UUID(project_id)
    )
    if not image:
        raise not_found_error("Image", "image")

    update_dict = update_data.model_dump(exclude_unset=True)

    # Neither has an empty value, so a null leaves it as it is.
    for field in ["name", "image_type"]:
        if update_dict.get(field) is None:
            update_dict.pop(field, None)

    if "name" in update_dict:
        image.name = update_dict["name"]

    # The response reads these keys back as typed fields, so free-form metadata
    # must not set them: a wrong type would make every later read fail.
    fields = {"description", "image_type", "tags"}
    metadata = update_dict.get("metadata") or {}
    # A new dict: the column does not see a change made inside the old one.
    image.extra_metadata = {
        **(image.extra_metadata or {}),
        **{k: v for k, v in metadata.items() if k not in fields | {"mime_type"}},
        **{k: v for k, v in update_dict.items() if k in fields},
    }

    await db.commit()
    await db.refresh(image)

    return project_image_service.build_image_response(image)


@router.delete(
    "/{project_id}/images/{image_id}", status_code=status.HTTP_204_NO_CONTENT
)
async def delete_image(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    image_id: str,
    current_user: User = Depends(get_current_active_user_async),
) -> None:
    """Delete a project image from S3 and database."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.EDIT
    )

    image = await project_image_repository.get_by_project(
        db, UUID(image_id), UUID(project_id)
    )
    if not image:
        raise not_found_error("Image", "image")

    in_use = await other_configurations_naming(db, UUID(project_id))
    # A file another project names stays stored, and so stays counted.
    if image.s3_key not in in_use:
        # Without the row nothing names the file, so a failed delete keeps both.
        if not project_image_service.delete_from_storage(image.s3_key):
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail="The image could not be deleted from storage. Try again.",
            )
        # The usage row belongs to the uploader, who need not be the caller.
        await project_image_service.delete_storage_record(
            db, image.s3_key, image.user_id
        )
    if image.thumbnail_s3_key and image.thumbnail_s3_key not in in_use:
        project_image_service.delete_from_storage(image.thumbnail_s3_key)

    await project_image_repository.delete_image(db, image)


@router.post("/{project_id}/images/batch-delete")
async def batch_delete_images(
    *,
    db: AsyncSession = Depends(get_async_db),
    project_id: str,
    delete_data: BatchProjectImageDelete,
    current_user: User = Depends(get_current_active_user_async),
) -> BatchDeleteResponse:
    """Batch delete multiple images."""
    await check_project_permission(
        db, UUID(project_id), current_user.id, PermissionLevel.EDIT
    )

    deleted_count = 0
    failed_ids: list[UUID] = []
    errors: list[str] = []
    in_use = await other_configurations_naming(db, UUID(project_id))

    for image_id in delete_data.image_ids:
        try:
            image = await project_image_repository.get_by_project(
                db, image_id, UUID(project_id)
            )
            if not image:
                failed_ids.append(image_id)
                errors.append(f"Image {image_id} not found")
                continue

            if image.s3_key not in in_use:
                if not project_image_service.delete_from_storage(image.s3_key):
                    failed_ids.append(image_id)
                    errors.append(f"Image {image_id} could not be deleted from storage")
                    continue
                await project_image_service.delete_storage_record(
                    db, image.s3_key, image.user_id
                )
            if image.thumbnail_s3_key and image.thumbnail_s3_key not in in_use:
                project_image_service.delete_from_storage(image.thumbnail_s3_key)

            await db.delete(image)
            deleted_count += 1
        except Exception as e:
            failed_ids.append(image_id)
            errors.append(f"Image {image_id}: {str(e)}")

    await db.commit()

    return BatchDeleteResponse(
        deleted_count=deleted_count,
        failed_ids=failed_ids,
        errors=errors,
    )
