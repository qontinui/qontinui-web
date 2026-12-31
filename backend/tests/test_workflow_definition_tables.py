"""The tables written by hand in ``workflow_definition`` cover the runner's type.

The generated models show what a new field needs: one with a default other than null
refuses null in the runner, and an integer there has a width.
"""

import pytest
from pydantic import BaseModel

from app.services.workflow_definition import _KEYS, _MAXIMUM, _NULL_REFUSED

# Limited by the generated model itself, and item by item in ``validate_definition``.
_LIMITED_ELSEWHERE = {"expectedStatus", "targetedErrorIds"}

_MODELS = pytest.mark.parametrize("model", _KEYS, ids=lambda model: model.__name__)


@_MODELS
def test_a_field_with_a_default_other_than_null_refuses_null(
    model: type[BaseModel],
) -> None:
    refused = _NULL_REFUSED.get(model, frozenset())
    with_default = {
        name
        for name, field in model.model_fields.items()
        if not field.is_required() and field.default is not None
    }
    assert with_default <= refused <= set(model.model_fields)


@_MODELS
def test_every_integer_has_a_maximum(model: type[BaseModel]) -> None:
    integers = {
        name
        for name, field in model.model_fields.items()
        if "int" in str(field.annotation)
    }
    assert integers - _LIMITED_ELSEWHERE == set(_MAXIMUM.get(model, {}))
