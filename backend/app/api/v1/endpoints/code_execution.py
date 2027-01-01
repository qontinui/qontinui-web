"""Code validation API endpoints for inline Python code and custom functions."""

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api import deps
from app.db.session import get_async_db
from app.models import User
from app.schemas.code_execution import CodeExecutionRequest

router = APIRouter()


@router.post("/validate", response_model=dict)
async def validate_code(
    *,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(deps.current_active_user),
    request: CodeExecutionRequest,
) -> dict:
    """
    Validate Python code without executing it.

    Checks for:
    - Syntax errors
    - Blocked imports
    - Dangerous patterns
    - Whitelist violations

    Returns validation result with any errors found.

    **Example:**
    ```python
    {
        "code": "import os\\nos.system('rm -rf /')",
        "allowed_imports": ["re", "json"]
    }
    ```

    Returns:
    ```python
    {
        "valid": false,
        "errors": [
            {
                "type": "blocked_import",
                "message": "Import of blocked module 'os' is not allowed"
            }
        ]
    }
    ```
    """
    from app.utils.code_validator import CodeValidationError, CodeValidator

    errors: list[dict[str, str | int]] = []

    try:
        # Validate imports
        validator = CodeValidator()
        validator.validate_imports(request.code, request.allowed_imports)
    except CodeValidationError as e:
        errors.append({"type": "import_error", "message": str(e)})

    try:
        # Validate dangerous patterns
        validator.validate_dangerous_patterns(request.code)
    except CodeValidationError as e:
        errors.append({"type": "security_error", "message": str(e)})

    # Check for syntax errors
    try:
        compile(request.code, "<string>", "exec")
    except SyntaxError as e:
        error_dict: dict[str, str | int] = {
            "type": "syntax_error",
            "message": str(e),
        }
        if e.lineno is not None:
            error_dict["line"] = e.lineno
        if e.offset is not None:
            error_dict["offset"] = e.offset
        errors.append(error_dict)

    return {"valid": len(errors) == 0, "errors": errors}


@router.get("/allowed-imports", response_model=dict)
async def get_allowed_imports(
    current_user: User = Depends(deps.current_active_user),
) -> dict:
    """
    Get list of allowed imports for code execution.

    Returns:
    ```python
    {
        "default": ["re", "json", "math", "datetime", ...],
        "blocked": ["os", "sys", "subprocess", ...]
    }
    ```
    """
    from app.core.security.code_policy import BLOCKED_IMPORTS

    default_allowed = [
        "re",
        "json",
        "math",
        "datetime",
        "collections",
        "itertools",
        "functools",
        "typing",
    ]

    return {"default": default_allowed, "blocked": list(BLOCKED_IMPORTS)}


@router.get("/examples", response_model=dict)
async def get_code_examples(
    current_user: User = Depends(deps.current_active_user),
) -> dict:
    """
    Get example code snippets for common use cases.

    Returns a dictionary of categorized code examples.
    """
    examples = {
        "data_extraction": [
            {
                "name": "Extract price from OCR text",
                "description": "Parse dollar amount from text",
                "code": """import re
text = action_result['text']
match = re.search(r'\\$(\\d+\\.\\d{2})', text)
result = float(match.group(1)) if match else 0.0""",
            },
            {
                "name": "Extract email address",
                "description": "Find email in text",
                "code": """import re
text = action_result['text']
match = re.search(r'[\\w\\.-]+@[\\w\\.-]+\\.\\w+', text)
result = match.group(0) if match else None""",
            },
        ],
        "data_validation": [
            {
                "name": "Validate threshold",
                "description": "Check if value exceeds threshold",
                "code": """value = float(action_result.get('value', 0))
threshold = variables.get('threshold', 100)
result = value < threshold""",
            },
            {
                "name": "Check for keyword",
                "description": "Verify keyword exists in text",
                "code": """text = action_result.get('text', '').lower()
keyword = variables.get('keyword', '').lower()
result = keyword in text""",
            },
        ],
        "data_transformation": [
            {
                "name": "Convert to uppercase",
                "description": "Transform text to uppercase",
                "code": """text = action_result.get('text', '')
result = text.upper()""",
            },
            {
                "name": "Split and filter",
                "description": "Split text and filter non-empty",
                "code": """text = action_result.get('text', '')
lines = text.split('\\n')
result = [line.strip() for line in lines if line.strip()]""",
            },
        ],
        "state_management": [
            {
                "name": "Increment counter",
                "description": "Track retry count in state",
                "code": """counter = workflow_state.get('counter', 0)
result = counter + 1
workflow_state['counter'] = result""",
            },
            {
                "name": "Accumulate values",
                "description": "Sum values over multiple runs",
                "code": """value = float(action_result.get('value', 0))
total = workflow_state.get('total', 0.0)
result = total + value
workflow_state['total'] = result""",
            },
        ],
    }

    return examples
