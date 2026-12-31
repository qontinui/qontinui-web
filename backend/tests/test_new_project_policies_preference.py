"""The remembered policy choice for new projects reaches the stored JSON.

``PUT /users/me/preferences`` validates with ``UserPreferencesUpdate``, which
drops a key it does not declare without an error, so a preference declared only
on the read model would look saved and never be.
"""

import pytest
from pydantic import ValidationError

from app.schemas.user import UserPreferences, UserPreferencesUpdate


def test_the_choice_is_stored_and_read_back() -> None:
    update = UserPreferencesUpdate.model_validate({"new_project_policies": "published"})
    stored = {"product_mode": "ai", **update.model_dump(exclude_unset=True)}
    assert stored == {"product_mode": "ai", "new_project_policies": "published"}
    assert UserPreferences(**stored).new_project_policies == "published"


def test_other_updates_leave_it_alone_and_unknown_values_are_refused() -> None:
    other = UserPreferencesUpdate.model_validate({"product_mode": "ai"})
    assert "new_project_policies" not in other.model_dump(exclude_unset=True)
    with pytest.raises(ValidationError):
        UserPreferencesUpdate.model_validate({"new_project_policies": "all"})
