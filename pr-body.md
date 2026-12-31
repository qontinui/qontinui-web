Lane `qontinui/qontinui-web/auto-5` batch 1: 7 released plan range(s), rebased onto `main` 77fc30574dc4.

Plan: 2026-12-26-push-devices-route-shadowed-and-sentry-filter-drops-by-text delivers: complete
Plan: 2026-12-26-batch-2782-follow-ups-push-token-logs-reprobe-timeout-down-v-wording delivers: complete
Plan: 2026-12-26-cap-image-pixels-before-pillow-decodes-uploads delivers: complete
Plan: 2026-12-27-slow-image-decodes-and-capture-session-delete-keys delivers: complete
Plan: 2026-12-26-a-find-waits-for-its-target-as-long-as-its-timeout-says phases: 2
Plan: 2026-12-29-the-download-pages-carry-a-visitor-to-a-connected-runner phases: 1

Resolves-Followup: 8b5b0d30-72ad-4299-bf34-ef79a983cfa4

## Per-plan review (D7)

| Plan | Commits (by trailer, after rebase) | Review finding id | Verification banner | Released |
|---|---|---|---|---|
| `2026-12-26-push-devices-route-shadowed-and-sentry-filter-drops-by-text` | 3 commit(s) carrying `Plan: 2026-12-26-push-devices-route-shadowed-and-sentry-filter-drops-by-text` | `review-arm:6c8deab1-2434-485a-9534-7dc8fde31dbc@8b78a3445baef677c9c2883d3d408afc7de0bd1a` | `================ 622 passed, 67 warnings in 440.42s (0:07:20) =================` | 2026-12-26T07:55:28Z at `8b78a3445bae` |
| `2026-12-26-push-devices-route-shadowed-and-sentry-filter-drops-by-text` | 3 commit(s) carrying `Plan: 2026-12-26-push-devices-route-shadowed-and-sentry-filter-drops-by-text` | `review-arm:6c8deab1-2434-485a-9534-7dc8fde31dbc@278f6b8935686048b9a5d905c5ffb083571b3e82` | `================== 3 passed, 35 warnings in 60.37s (0:01:00) ==================` | 2026-12-26T09:07:50Z at `278f6b893568` |
| `2026-12-26-batch-2782-follow-ups-push-token-logs-reprobe-timeout-down-v-wording` | 1 commit(s) carrying `Plan: 2026-12-26-batch-2782-follow-ups-push-token-logs-reprobe-timeout-down-v-wording` | `review-arm:b3b709d8-982b-4055-9530-63907a7922b3@bc713ece2cc18775b7aa043dd9bcf999f3759dc5` | `tests_ran=13 all passed` | 2026-12-26T23:33:49Z at `bc713ece2cc1` |
| `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | 1 commit(s) carrying `Plan: 2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `review-arm:d420a799-b67d-4046-ade0-8cc0add5456d@f6e1cf23bb4df3a06d1d14dd15e08ea90abffa0f` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=134 skipped=0 runner_exit=0 min_tests=none` | 2026-12-27T01:06:12Z at `f6e1cf23bb4d` |
| `2026-12-27-slow-image-decodes-and-capture-session-delete-keys` | 1 commit(s) carrying `Plan: 2026-12-27-slow-image-decodes-and-capture-session-delete-keys` | `review-arm:d420a799-b67d-4046-ade0-8cc0add5456d@12f432059dfa742c59803b821d895f0c27dae2d6` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=345 skipped=0 runner_exit=0 min_tests=none` | 2026-12-27T02:32:51Z at `12f432059dfa` |
| `2026-12-26-a-find-waits-for-its-target-as-long-as-its-timeout-says` | 1 commit(s) carrying `Plan: 2026-12-26-a-find-waits-for-its-target-as-long-as-its-timeout-says` | `review-arm:c8400742-6f8b-4b53-8bc9-bca9bfc958c7@69ae67877efa81e04baaea8fd587af489e05859f` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21336 skipped=16 runner_exit=0 min_tests=none` | 2026-12-27T04:01:18Z at `69ae67877efa` |
| `2026-12-29-the-download-pages-carry-a-visitor-to-a-connected-runner` | 1 commit(s) carrying `Plan: 2026-12-29-the-download-pages-carry-a-visitor-to-a-connected-runner` | `review-arm:99a9f8b3-b6ab-4c59-a63a-3fc99a438d34@d3dc529f54038c1216b7c3a54d321c1a45c04f09` | `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=21351 skipped=8 runner_exit=0 min_tests=none` | 2026-12-29T18:34:39Z at `d3dc529f5403` |

## Rebase proof (D4 step 2)

The closer rebased the batch by hand. Every commit is still there, in order, with its author and message. These changed, and were reviewed as `code-reviewer:a782ef6acc743511c`:

- fix: refuse an over-limit image before decoding it, on every upload path

Every difference from a plain rebase, and the test that would fail if it were wrong (all texts and answers: `refs/lanes/auto-5/resolved/1`):

| Item | Kind | Plan | File | Commit | Test |
|---|---|---|---|---|---|
| `8fba3cc4249eeb83` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/app/services/execution_screenshot_service.py` | `9fb8c4526e54` | none: with both uses gone the import is unused, which a linter reports (ruff F401) and no test does; HEAD has no other use of Image in the module |
| `841aa3450b98b644` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/app/services/execution_screenshot_service.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_full_size_deep_execution_screenshot_gets_a_thumbnail (seen failing with png_thumbnail taken out) and backend/t |
| `5a00b8a88b974b59` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/app/services/screenshot_storage_service.py` | `9fb8c4526e54` | none: with both uses gone the import is unused, which a linter reports (ruff F401) and no test does; HEAD has no other use of Image in the module |
| `982398d62aef92e0` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/app/utils/png_save.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_mode_png_cannot_store_is_converted and backend/tests/test_upload_image_decode.py::test_save_png_clips_a_32_bit |
| `90145136c1123cd9` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/api/test_analytics_counts_recorded_rows.py` | `9fb8c4526e54` | backend/tests/api/test_analytics_counts_recorded_rows.py::test_analytics_counts_what_the_user_created_in_the_period (its module fails to import without io) |
| `791f88c1adf0e098` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/api/test_analytics_counts_recorded_rows.py` | `9fb8c4526e54` | backend/tests/api/test_analytics_counts_recorded_rows.py::test_analytics_counts_what_the_user_created_in_the_period (its module fails to import without Image) |
| `6c4202e67e897f47` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/api/test_analytics_counts_recorded_rows.py` | `9fb8c4526e54` | backend/tests/api/test_analytics_counts_recorded_rows.py::test_analytics_counts_what_the_user_created_in_the_period (the old bytes were seen refused by open_upl |
| `2dae8f593d17d2a0` | outside | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/api/test_analytics_counts_recorded_rows.py` | `9fb8c4526e54` | backend/tests/api/test_analytics_counts_recorded_rows.py::test_analytics_counts_what_the_user_created_in_the_period (open_upload was seen accepting these bytes; |
| `30db962d9d853bb8` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_an_rgb_image_keeps_its_profile and backend/tests/test_upload_image_decode.py::test_over_limit_project_image_is_r |
| `702e66df11d88f5e` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_every_pillow_mode_gets_a_thumbnail and backend/tests/test_upload_image_decode.py::test_over_limit_project_image_ |
| `da7dade9948bb15b` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_execution_screenshot_gets_a_thumbnail |
| `8e62578ffadd5564` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_execution_screenshot_gets_a_thumbnail |
| `2f6512ad146345bd` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_execution_screenshot_gets_a_thumbnail |
| `0b2908c74a2aa93a` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_capture_screenshot_gets_a_thumbnail |
| `9b3d2eeded930010` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_capture_screenshot_gets_a_thumbnail |
| `3877eb670129e5fd` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_16_bit_execution_screenshot_gets_a_thumbnail, backend/tests/test_upload_image_decode.py::test_a_16_bit_capture |
| `c468a530e6b6c401` | conflict | `2026-12-26-cap-image-pixels-before-pillow-decodes-uploads` | `backend/tests/test_upload_image_decode.py` | `9fb8c4526e54` | backend/tests/test_upload_image_decode.py::test_a_full_size_deep_execution_screenshot_gets_a_thumbnail, backend/tests/test_upload_image_decode.py::test_a_full_s |

Full verification of this tree: `test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=13 skipped=2 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=191 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=40 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=26 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=27 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=803 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=484 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=482 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=700 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=648 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=995 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=872 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=642 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=594 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=471 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=156 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=652 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=676 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=722 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=644 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=634 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=582 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=578 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=465 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1084 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=353 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=736 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=501 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=896 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=610 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=430 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=415 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=452 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=625 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=3 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=260 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3810 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3865 skipped=1 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3626 skipped=7 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3640 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3729 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=vitest tests_ran=3809 skipped=0 runner_exit=0 min_tests=none; test-verify: verdict=VERIFIED repo=qontinui-web runner=pytest tests_ran=1185 skipped=0 runner_exit=0 min_tests=none`

These commands fail on this tree and, the same command, on `main` 77fc30574dc4 as well:

- `env -C backend /home/jspinak/.cache/pypoetry/virtualenvs/backend-370J4_2V-py3.12/bin/python -m pytest tests/test_agent_text_unit_import.py -rA --no-cov -p no:cacheprovider`

`git range-diff c649a2624e67..50837f01acb3 77fc30574dc4..5022ae72968e`:

```
1:  d0e84a3ab ! 1:  7257d6187 fix: serve the push-device list and stop Sentry dropping errors by text
    @@ Commit message
         Session-Id: 6c8deab1-2434-485a-9534-7dc8fde31dbc
         Session-Name: resume-unit-a8243010-implement-d3a36ebd
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## backend/app/api/v1/api.py ##
     @@ backend/app/api/v1/api.py: api_router.include_router(
    @@ backend/app/api/v1/api.py: api_router.include_router(events.router, prefix="/eve
     -api_router.include_router(push_devices.router, prefix="/devices", tags=["push-devices"])
      # Clipboard sync relay (cross-device clipboard sharing)
      api_router.include_router(clipboard.router, prefix="/clipboard", tags=["clipboard"])
    - # Client telemetry: the browser beacon's same-origin ingest and coord's window
    + # Project proposals: what visitors send in from the public sign-up page. POST
     
      ## backend/app/core/sentry_config.py ##
     @@ backend/app/core/sentry_config.py: from typing import TYPE_CHECKING, Any, Literal
2:  9062aa563 ! 2:  ec61959af fix: keep push tokens out of Expo error texts
    @@ Commit message
         Session-Id: 6c8deab1-2434-485a-9534-7dc8fde31dbc
         Session-Name: resume-unit-a8243010-implement-d3a36ebd
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## backend/app/services/push_notifications.py ##
     @@ backend/app/services/push_notifications.py: import structlog
3:  b8eedb1d2 ! 3:  0ceab9079 test: do not depend on which push registration logs first
    @@ Commit message
         Session-Id: 6c8deab1-2434-485a-9534-7dc8fde31dbc
         Session-Name: resume-unit-a8243010-implement-d3a36ebd
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## backend/tests/test_push_device_registration_db.py ##
     @@ backend/tests/test_push_device_registration_db.py: async def test_two_concurrent_registrations_of_one_token_both_succeed(
4:  03078610d ! 4:  ea92f87bc docs: say what the stop scripts' `down -v` keeps
    @@ Commit message
         Session-Id: b3b709d8-982b-4055-9530-63907a7922b3
         Session-Name: resume-qontinui-web-2782-post-merge-gaps
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## scripts/stop-dev.sh ##
     @@ scripts/stop-dev.sh: docker compose -f docker-compose.yml down
5:  7c3b91b84 ! 5:  9fb8c4526 fix: refuse an over-limit image before decoding it, on every upload path
    @@ Commit message
         Session-Id: d420a799-b67d-4046-ade0-8cc0add5456d
         Session-Name: resume-unit-a62277e3-follow-up-d8b3b0a4
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## backend/app/api/v1/endpoints/images.py ##
     @@ backend/app/api/v1/endpoints/images.py: from app.middleware.error_handler import (
    @@ backend/app/services/element_detection_service.py: class ElementDetectionService
                      "failed_to_load_screenshot",
     
      ## backend/app/services/execution_screenshot_service.py ##
    +@@ backend/app/services/execution_screenshot_service.py: from datetime import datetime
    + from uuid import UUID
    + 
    + import structlog
    +-from PIL import Image
    + 
    + # Import schemas from qontinui-schemas
    + from qontinui_schemas.api.execution import ExecutionScreenshotResponse, ScreenshotType
     @@ backend/app/services/execution_screenshot_service.py: from sqlalchemy.ext.asyncio import AsyncSession
      from app.models.execution_screenshot import ExecutionScreenshot, ExecutionScreenshotType
      from app.repositories.action_execution import ActionExecutionRepository
      from app.repositories.execution_screenshot import ExecutionScreenshotRepository
     +from app.services.image_decode_guard import open_upload
      from app.services.object_storage import object_storage
    - from app.utils.png_save import save_png
    + from app.utils.png_save import png_thumbnail, save_png
      
     @@ backend/app/services/execution_screenshot_service.py: class ExecutionScreenshotService:
              # Generate and upload thumbnail (200px max)
    @@ backend/app/services/execution_screenshot_service.py: class ExecutionScreenshotS
              try:
     -            img = Image.open(io.BytesIO(content))
     +            img = open_upload(content)
    -             thumb = img.copy()
    -             thumb.thumbnail((200, 200), Image.Resampling.LANCZOS)
    +             thumb = png_thumbnail(img, (200, 200))
                  thumb_buffer = io.BytesIO()
    +             save_png(thumb, thumb_buffer)
     
      ## backend/app/services/image_decode_guard.py (new) ##
     @@
    @@ backend/app/services/screenshot_capture.py: class ScreenshotCapture:
                      )
     
      ## backend/app/services/screenshot_storage_service.py ##
    -@@ backend/app/services/screenshot_storage_service.py: from sqlalchemy.ext.asyncio import AsyncSession
    +@@ backend/app/services/screenshot_storage_service.py: from uuid import UUID
    + 
    + import structlog
    + from fastapi import HTTPException, UploadFile, status
    +-from PIL import Image
    + from sqlalchemy import select
    + from sqlalchemy.ext.asyncio import AsyncSession
      from sqlalchemy.orm import selectinload
      
      from app.models.capture import CaptureScreenshot
    @@ backend/app/services/template_candidate_storage_service.py: class TemplateCandid
                  # Convert to RGB if necessary (WebP doesn't support all modes)
                  if image.mode in ("RGBA", "LA") or (
     
    - ## backend/app/utils/png_save.py ##
    -@@ backend/app/utils/png_save.py: def save_png(image: Image.Image, output: BytesIO) -> None:
    -     """Write ``image`` to ``output`` as a PNG.
    - 
    -     A PNG channel holds at most 16 bits, and Pillow 13 refuses to save a 32-bit
    --    integer (mode ``I``) image as one, where 12.x clipped it to 16 bits. An
    --    uploaded 32-bit TIFF decodes to that mode, so it is clipped here instead.
    -+    integer (mode ``I``) image as one, where 12.x clipped it to 16 bits. So it is
    -+    clipped here instead.
    -     """
    -     if image.mode == "I":
    -         image = image.convert("I;16")
    + ## backend/tests/api/test_analytics_counts_recorded_rows.py ##
    +@@ backend/tests/api/test_analytics_counts_recorded_rows.py: through the served route, because a count of rows only a test inserts proves
    + nothing about what the product records.
    + """
    + 
    ++import io
    + from collections.abc import AsyncGenerator
    + from datetime import UTC, datetime, timedelta
    + from pathlib import Path
    +@@ backend/tests/api/test_analytics_counts_recorded_rows.py: from uuid import UUID, uuid4
    + import httpx
    + import pytest
    + import pytest_asyncio
    ++from PIL import Image
    + from sqlalchemy.ext.asyncio import AsyncSession
    + 
    + from app.api.deps import get_async_db, get_current_active_user_async
    +@@ backend/tests/api/test_analytics_counts_recorded_rows.py: RETIRED_FIELDS = {
    +     "states_created",
    + }
    + NOW = datetime.now(UTC)
    +-PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 100
    + BEFORE_PERIOD = NOW - timedelta(days=45)
    + 
    + 
    ++def _png() -> bytes:
    ++    """A readable image: the upload route refuses bytes that only start like one."""
    ++    out = io.BytesIO()
    ++    Image.new("RGB", (4, 4)).save(out, "PNG")
    ++    return out.getvalue()
    ++
    ++
    ++PNG = _png()
    ++
    ++
    + def _project(owner_id: UUID, created_at: datetime = NOW) -> Project:
    +     return Project(name="p", configuration={}, owner_id=owner_id, created_at=created_at)
    + 
     
      ## backend/tests/fixtures/image_decode/two_tone_lzw.tiff (deleted) ##
      Binary files backend/tests/fixtures/image_decode/two_tone_lzw.tiff and /dev/null differ
    @@ backend/tests/test_upload_image_decode.py: from uuid import uuid4
     -from fastapi import UploadFile
     +from fastapi import FastAPI, HTTPException, UploadFile
     +from fastapi.testclient import TestClient
    - from PIL import Image
    + from PIL import Image, ImageCms
      from qontinui_schemas.api.execution import ScreenshotType
      from starlette.datastructures import Headers
      
    @@ backend/tests/test_upload_image_decode.py: from uuid import uuid4
      from app.services.storage_service import StorageService
      from app.services.template_matcher_service import TemplateMatcherService
     +from app.utils import permission_utils
    -+from app.utils.png_save import save_png
    + from app.utils.png_save import png_thumbnail, save_png
     +from app.worker.tasks import process_uploaded_image
     +from tests.test_image_decode_guard import ico_holding, record_decodes
     +from tests.test_image_sniff import png_header_only
    @@ backend/tests/test_upload_image_decode.py: def stored(monkeypatch: pytest.Monkey
     +    assert png_values(data) == DEEP_VALUES
      
      
    + async def execution_thumbnail(content: bytes, width: int, height: int) -> str:
    +@@ backend/tests/test_upload_image_decode.py: async def capture_thumbnail(content: bytes, monkeypatch: pytest.MonkeyPatch) ->
    +         session_id=session.id,
    +         user_id=uuid4(),
    +         sequence_number=1,
    +-        file=UploadFile(io.BytesIO(content), filename="shot.tiff"),
    ++        file=UploadFile(io.BytesIO(content), filename="shot.png"),
    +     )
    +     assert screenshot.thumbnail_url is not None
    +     return screenshot.thumbnail_url
    + 
    + 
      @pytest.mark.asyncio
     -async def test_a_32_bit_execution_screenshot_gets_a_thumbnail(
     +async def test_a_16_bit_execution_screenshot_gets_a_thumbnail(
          stored: dict[str, bytes],
      ) -> None:
    -     repository = AsyncMock()
    -@@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_execution_screenshot_gets_a_thumbnail(
    -         captured_at=datetime.now(UTC),
    -         width=5,
    -         height=1,
    --        content=wide_pixels(),
    -+        content=deep_pixels(),
    -     )
    --    assert_clipped_to_16_bits(stored[screenshot.thumbnail_url])
    -+    assert png_values(stored[screenshot.thumbnail_url]) == DEEP_VALUES
    +-    url = await execution_thumbnail(wide_pixels(), 5, 1)
    +-    assert_clipped_to_16_bits(stored[url])
    ++    url = await execution_thumbnail(deep_pixels(), 5, 1)
    ++    assert png_values(stored[url]) == DEEP_VALUES
      
      
      @pytest.mark.asyncio
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_execution_scr
     +async def test_a_16_bit_capture_screenshot_gets_a_thumbnail(
          stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
      ) -> None:
    -     session = SimpleNamespace(id=uuid4(), project_id=uuid4())
    -@@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_capture_screenshot_gets_a_thumbnail(
    -         session_id=session.id,
    -         user_id=uuid4(),
    -         sequence_number=1,
    --        file=UploadFile(io.BytesIO(wide_pixels()), filename="shot.tiff"),
    -+        file=UploadFile(io.BytesIO(deep_pixels()), filename="shot.png"),
    -     )
    --    assert_clipped_to_16_bits(stored[screenshot.thumbnail_url])
    -+    assert png_values(stored[screenshot.thumbnail_url]) == DEEP_VALUES
    +-    url = await capture_thumbnail(wide_pixels(), monkeypatch)
    +-    assert_clipped_to_16_bits(stored[url])
    ++    url = await capture_thumbnail(deep_pixels(), monkeypatch)
    ++    assert png_values(stored[url]) == DEEP_VALUES
      
      
      @pytest.mark.asyncio
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
          [png] = sent
     -    assert_clipped_to_16_bits(png)
     +    assert png_values(png) == CLIPPED
    + 
    + 
    + def one_pixel(mode: str, value: Any) -> Image.Image:
    +@@ backend/tests/test_upload_image_decode.py: def test_an_rgb_image_keeps_its_profile() -> None:
    +     assert saved(image).info["icc_profile"] == srgb_profile()
    + 
    + 
    +-def large_palette_alpha() -> bytes:
    +-    """A two-tone ``PA`` TIFF, large enough that a thumbnail resizes it."""
    ++def test_a_large_palette_image_with_alpha_keeps_its_colours() -> None:
    ++    """Resizing a ``PA`` image drops its palette. No accepted upload format opens
    ++    in that mode, so the thumbnail is made directly."""
    +     image = Image.new("P", (400, 400), 0)
    +     image.putpalette((*LEFT, *RIGHT))
    +     image.paste(1, (200, 0, 400, 400))
    +-    tiff = io.BytesIO()
    +-    image.convert("PA").save(tiff, format="TIFF")
    +-    with Image.open(io.BytesIO(tiff.getvalue())) as upload:
    +-        assert upload.mode == "PA"
    +-    return tiff.getvalue()
    ++    thumbnail = saved(png_thumbnail(image.convert("PA"), (200, 200)))
    ++    assert (thumbnail.mode, thumbnail.size) == ("RGBA", (200, 200))
    ++    assert_two_tone(thumbnail)
    + 
    + 
    +-def assert_two_tone_thumbnail(png: bytes) -> None:
    +-    with Image.open(io.BytesIO(png)) as thumbnail:
    +-        assert (thumbnail.format, thumbnail.mode) == ("PNG", "RGBA")
    +-        assert thumbnail.size == (200, 200)
    +-        assert_two_tone(thumbnail)
    ++@pytest.mark.parametrize("mode", Image.MODES)
    ++def test_every_pillow_mode_gets_a_thumbnail(mode: str) -> None:
    ++    image = Image.new(mode, (1000, 500))
    ++    assert saved(png_thumbnail(image, (200, 200))).size == (200, 100)
    ++    assert (image.mode, image.size) == (mode, (1000, 500))
     +
     +
    -+# ── an image over the pixel limit ───────────────────────────────────────
    ++def deep_image(mode: str) -> Image.Image:
    ++    """Two tones of more than 8 bits, the size of a real screenshot."""
    ++    image = Image.new("I", (1920, 1080), 300)
    ++    image.paste(40000, (960, 0, 1920, 1080))  # pasting into I;16 corrupts it
    ++    return image.convert(mode)
    ++
    ++
    ++def deep_screenshot() -> bytes:
    ++    """``deep_image`` as a PNG, the accepted format that holds such pixels."""
    ++    png = io.BytesIO()
    ++    deep_image("I;16").save(png, format="PNG")
    ++    with Image.open(io.BytesIO(png.getvalue())) as upload:
    ++        assert upload.mode == "I;16"
    ++    return png.getvalue()
    ++
    ++
    ++def assert_deep_thumbnail(thumbnail: Image.Image) -> None:
    ++    assert (thumbnail.format, thumbnail.mode) == ("PNG", "I;16")
    ++    assert thumbnail.width == 200
    ++    assert [thumbnail.getpixel((x, 50)) for x in (20, 180)] == [300, 40000]
     +
    ++
    ++@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
    ++def test_a_full_size_deep_image_gets_a_thumbnail(mode: str) -> None:
    ++    assert_deep_thumbnail(saved(png_thumbnail(deep_image(mode), (200, 200))))
    + 
    + 
    + @pytest.mark.asyncio
    +-async def test_a_large_palette_execution_screenshot_keeps_its_colours(
    ++async def test_a_full_size_deep_execution_screenshot_gets_a_thumbnail(
    +     stored: dict[str, bytes],
    + ) -> None:
    +-    url = await execution_thumbnail(large_palette_alpha(), 400, 400)
    +-    assert_two_tone_thumbnail(stored[url])
    ++    url = await execution_thumbnail(deep_screenshot(), 1920, 1080)
    ++    with Image.open(io.BytesIO(stored[url])) as thumbnail:
    ++        assert_deep_thumbnail(thumbnail)
    + 
    + 
    + @pytest.mark.asyncio
    +-async def test_a_large_palette_capture_screenshot_keeps_its_colours(
    ++async def test_a_full_size_deep_capture_screenshot_gets_a_thumbnail(
    +     stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
    + ) -> None:
    +-    url = await capture_thumbnail(large_palette_alpha(), monkeypatch)
    +-    assert_two_tone_thumbnail(stored[url])
    ++    url = await capture_thumbnail(deep_screenshot(), monkeypatch)
    ++    with Image.open(io.BytesIO(stored[url])) as thumbnail:
    ++        assert_deep_thumbnail(thumbnail)
    + 
    + 
    +-@pytest.mark.parametrize("mode", Image.MODES)
    +-def test_every_pillow_mode_gets_a_thumbnail(mode: str) -> None:
    +-    image = Image.new(mode, (1000, 500))
    +-    assert saved(png_thumbnail(image, (200, 200))).size == (200, 100)
    +-    assert (image.mode, image.size) == (mode, (1000, 500))
    ++# ── an image over the pixel limit ───────────────────────────────────────
    + 
     +#: 176,890,000 pixels in a few hundred bytes, and what a refusal says of it.
     +OVER = png_header_only(13_300, 13_300)
     +REFUSAL = "The image is 13300×13300 (176890000 pixels); at most 89478485 are accepted."
    -+
    + 
    +-def deep_screenshot(mode: str) -> bytes:
    +-    """A two-tone TIFF of more than 8 bits, the size of a real screenshot."""
    +-    image = Image.new("I", (1920, 1080), 300)
    +-    image.paste(40000, (960, 0, 1920, 1080))  # pasting into I;16 corrupts it
    +-    tiff = io.BytesIO()
    +-    image.convert(mode).save(tiff, format="TIFF")
    +-    with Image.open(io.BytesIO(tiff.getvalue())) as upload:
    +-        assert upload.mode == mode
    +-    return tiff.getvalue()
     +
     +@pytest.fixture(scope="module")
     +def routes() -> FastAPI:
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +    app = FastAPI()
     +    app.include_router(api_router)
     +    return app
    -+
    -+
    + 
    + 
    +-def assert_deep_thumbnail(png: bytes) -> None:
    +-    with Image.open(io.BytesIO(png)) as thumbnail:
    +-        assert (thumbnail.format, thumbnail.mode) == ("PNG", "I;16")
    +-        assert thumbnail.width == 200
    +-        assert [thumbnail.getpixel((x, 50)) for x in (20, 180)] == [300, 40000]
     +@pytest.fixture
     +def user() -> SimpleNamespace:
     +    now = datetime.now(UTC)
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +    session = AsyncMock()
     +    session.add = Mock()
     +    session.add_all = Mock()
    -+
    + 
     +    async def refresh(row: Any) -> None:
     +        """Fill in what the database would have."""
     +        now = datetime.now(UTC)
     +        for name, value in (("id", uuid4()), ("created_at", now), ("updated_at", now)):
     +            if getattr(row, name, value) is None:
     +                setattr(row, name, value)
    -+
    + 
     +    session.refresh.side_effect = refresh
     +    return session
     +
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +
     +
     +@pytest.mark.usefixtures("client")
    -+@pytest.mark.asyncio
    + @pytest.mark.asyncio
    +-@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
    +-async def test_a_full_size_deep_execution_screenshot_gets_a_thumbnail(
    +-    mode: str, stored: dict[str, bytes]
     +async def test_over_limit_project_image_is_refused_by_the_shadowed_handler(
     +    db: AsyncMock, user: Any, stored: dict[str, bytes]
     +) -> None:
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +
     +def test_extracting_from_an_over_limit_screenshot_is_refused(
     +    client: TestClient, stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
    -+) -> None:
    + ) -> None:
    +-    url = await execution_thumbnail(deep_screenshot(mode), 1920, 1080)
    +-    assert_deep_thumbnail(stored[url])
     +    screenshot = SimpleNamespace(s3_key="old.png", width=13_300, height=13_300)
     +    monkeypatch.setattr(
     +        project_screenshot_repository,
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +    [row] = db.add.call_args.args
     +    assert (row.pixel_data_path, row.thumbnail_url) == (key, None)
     +    assert decoded == []
    -+
    -+
    -+@pytest.mark.asyncio
    + 
    + 
    + @pytest.mark.asyncio
    +-@pytest.mark.parametrize("mode", ["I;16", "I", "F"])
    +-async def test_a_full_size_deep_capture_screenshot_gets_a_thumbnail(
    +-    mode: str, stored: dict[str, bytes], monkeypatch: pytest.MonkeyPatch
     +async def test_over_limit_image_fails_the_thumbnail_job_before_any_process_starts(
     +    stored: dict[str, bytes],
     +    decoded: list[tuple[int, int]],
    @@ backend/tests/test_upload_image_decode.py: async def test_a_32_bit_screenshot_is
     +@pytest.mark.asyncio
     +async def test_a_screenshot_url_storage_did_not_mint_is_the_existing_500(
     +    client: TestClient, db: AsyncMock, served: dict[str, bytes]
    -+) -> None:
    + ) -> None:
    +-    url = await capture_thumbnail(deep_screenshot(mode), monkeypatch)
    +-    assert_deep_thumbnail(stored[url])
     +    screenshot = await capture_screenshot(db)
     +    screenshot.image_url = "https://elsewhere.example/shot.png"
     +    db.execute.return_value = Mock(scalar_one_or_none=lambda: screenshot)
6:  005a5c927 ! 6:  725413f57 fix: refuse images built to decode slowly, and delete a capture session's files
    @@ Commit message
         Session-Id: d420a799-b67d-4046-ade0-8cc0add5456d
         Session-Name: resume-unit-a62277e3-follow-up-d8b3b0a4
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## backend/app/services/image_decode_guard.py ##
     @@ backend/app/services/image_decode_guard.py: image-asset store and accepts fewer formats.
7:  4ad0e576a ! 7:  7c8aa26ef fix: a find's overrides are saved and exported in searchOptions
    @@ Commit message
         Session-Id: c8400742-6f8b-4b53-8bc9-bca9bfc958c7
         Session-Name: resume-unit-5aed7940-starts-183ce7df
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## frontend/src/components/action-properties/DurationOverride.tsx ##
     @@ frontend/src/components/action-properties/DurationOverride.tsx: import { Label } from "@/components/ui/label";
8:  50837f01a ! 8:  5022ae729 fix: /connect-runner without a pairing link says how to connect a runner
    @@ Commit message
         Session-Id: 99a9f8b3-b6ab-4c59-a63a-3fc99a438d34
         Session-Name: resume-2026-12-08-installed-0f6dd414
         Rebased-By: 34fe565b-80ef-49b2-9635-e1638871282e
    +    Rebased-By: 7a498160-dc82-4a1d-84d0-6879367d5250
    +    Rebased-By: 37fa4622-cb6e-4248-a19c-86d1a05a95b4
     
      ## frontend/specs/pages/connect-runner/state-machine.derived.json ##
     @@
```

