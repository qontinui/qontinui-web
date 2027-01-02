"""Which storage keys belong to a project.

A project's ``configuration`` is JSON that clients write, so a key read from it
must be checked here before the server signs, stores or deletes that object.
"""

from uuid import UUID

from app.services.storage.base import StorageBackend

#: The first segment of every key the project upload endpoints write.
PROJECT_KEY_KINDS = frozenset({"images", "screenshots", "thumbnails"})


def is_project_key(key: object, project_id: UUID) -> bool:
    """Whether ``key`` names a file uploaded to this project.

    Uploads are stored at ``<kind>/<user id>/<project id>/...``. Segments that a
    store could resolve to another path are refused.
    """
    if not isinstance(key, str) or "\\" in key or "\0" in key:
        return False
    segments = key.split("/")
    return (
        len(segments) >= 4
        and segments[0] in PROJECT_KEY_KINDS
        and segments[2] == str(project_id)
        and not any(segment in ("", ".", "..") for segment in segments)
    )


def own_project_key(
    value: object, project_id: UUID, backend: StorageBackend
) -> str | None:
    """The project's own key that ``value``, a key or an object URL, names.

    ``None`` when it names anything else, a URL outside ``backend`` included.
    """
    if not isinstance(value, str) or value.startswith("data:"):
        return None
    if is_project_key(value, project_id):
        return value
    try:
        key = backend.key_from_object_url(value)
    except ValueError:  # not a parseable URL
        return None
    return key if is_project_key(key, project_id) else None
