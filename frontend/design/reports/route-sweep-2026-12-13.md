# Design-guide route sweep, 2026-12-13

`design-kit validate-guide` run over every static route of qontinui-web, recorded unchanged in
[`route-sweep-2026-12-13.json`](route-sweep-2026-12-13.json) (sha256
`f2c31558b77f1a3ffc6d5081097eb857e1f3ea034f1e50ea23bc85cfb7323c14`). It is a measurement. Nothing
gates on it and nothing schedules it.

Plan: `2026-11-21-design-kit-compiler-gaps-and-the-unrequired-design-guide-check`, Phase 8.

## Run

| | |
|---|---|
| Workflow run | `e2e-playwright-stack.yml` `workflow_dispatch` [49102676560](https://github.com/qontinui/qontinui-web/actions/runs/49102676560), `design_guide_sweep=true`, `design_guide_sweep_timeout_ms=30000` |
| Sized by | 10-route sample [49101693849](https://github.com/qontinui/qontinui-web/actions/runs/49101693849): slowest route 3.9 s |
| Report `run_id` | `1797161147062-5317` |
| Commit swept | `dc4465784273d31d0322ec9480997287ce1642b7` |
| Kit | `@qontinui/design-kit` `0.4.0` (tag `v0.4.0`, `1b3011421603ecee991bf60c0aa486b7f3d2ab2e`) |
| Instrument | `@qontinui/ui-bridge-wrapper@0.12.0` |
| Server | production build (`PLAYWRIGHT_WEB_SERVER=prod`) at `http://localhost:3001`, authed storage state |
| Guide | `src/config/qontinui-web.styleguide.uibridge.json` |
| Completeness | `reached_end: true`, `complete: true`; no harness errors; slowest route 10.8 s |

Pages: 308. Static (swept): 270, all 270 swept and recorded. Not swept: 38, all for a dynamic segment.

## Counts by exit code

| Exit | Meaning | Routes |
|---|---|---|
| 1 | at least one rule failed | 254 |
| 3 | UNKNOWN, no verdict | 16 |
| 0 | pass | 0 |

## Counts by rule

| Rule | Severity | Routes failing | Elements failing |
|---|---|---|---|
| `button-state-declaration` | error | 247 | 10627 |
| `font-size-on-scale` | error | 254 | 5393 |
| `heading-size-on-scale` | error | 157 | 1124 |
| `palette-background-color` | error | 246 | 1121 |
| `palette-color` | error | 245 | 654 |
| `border-radius-on-scale` | error | 206 | 349 |

Total failures: 19268 on 254 routes.

**What stands out:**
- 458 of the 654 `palette-color` failures report a computed colour of `rgba(0, 0, 0, 0)` (transparent text). That is an instrument or element-selection question before it is a palette one.
- No `palette-color` failure carries one of `theme.ts`'s grey literals (`#E4E4E7`, `#A1A1AA`, `#71717A`, `#52525B`), in `rgb()` or any other form. 7 failures carry Tailwind v4 zinc *utility* colours that sit near them: 5 `zinc-400` (`oklch(0.705 0.015 286.067)`, about `#9F9FA9`, not `#A1A1AA`) on 2 routes and 2 `zinc-200` (`oklch(0.92 0.004 286.32)`, `#E4E4E7`) on 1 route, from `dark:text-zinc-*` classes on `/demo` and `/build/workflows`, not from `theme.ts`. `theme.ts`'s greys reach charts drawn from its values, which this DOM sweep does not attribute.
- `font-size-on-scale` fails on 5393 elements on 254 routes. The guide's scale is the package `typeScale` at `type.unit` 0.5 (11, 12, 14, 22, 28, 32 px); the app's Tailwind utilities render 12-36 px.

## UNKNOWN (exit 3)

- `/`: `unknown(redirected)`
- `/admin`: `unknown(redirected)`
- `/admin/coord`: `unknown(redirected)`
- `/admin/coord/plan-library`: `unknown(redirected)`
- `/auth/callback`: `unknown(redirected)`
- `/automation-builder/web-extraction`: `unknown(redirected)`
- `/build/workflows/generate`: `unknown(redirected)`
- `/co-pilot`: `unknown(redirected)`
- `/dashboard`: `unknown(redirected)`
- `/dev/grounding`: `unknown(instrument-cannot-read)`
- `/dev/grounding/isolated`: `unknown(instrument-cannot-read)`
- `/login`: `unknown(redirected)`
- `/operations`: `unknown(redirected)`
- `/organizations`: `unknown(redirected)`
- `/schedule`: `unknown(redirected)`
- `/settings`: `unknown(redirected)`

A redirect means the instrument was answered by a different URL, so a verdict there would not be a verdict on the target. `/dev/grounding*` could not be read by the instrument.

## Not swept (dynamic segment)

- `/admin/coord/agents/[agent_id]` (`(app)/admin/coord/agents/[agent_id]/page.tsx`): dynamic segment
- `/admin/coord/computers/[computerId]` (`(app)/admin/coord/computers/[computerId]/page.tsx`): dynamic segment
- `/admin/coord/memory/[name]` (`(app)/admin/coord/memory/[name]/page.tsx`): dynamic segment
- `/admin/coord/memory/[name]/version/[version]` (`(app)/admin/coord/memory/[name]/version/[version]/page.tsx`): dynamic segment
- `/admin/coord/questions/[id]` (`(app)/admin/coord/questions/[id]/page.tsx`): dynamic segment
- `/admin/coord/subprojects/[id]` (`(app)/admin/coord/subprojects/[id]/page.tsx`): dynamic segment
- `/admin/coord/topics/[id]` (`(app)/admin/coord/topics/[id]/page.tsx`): dynamic segment
- `/admin/coord/work-units/[slug]` (`(app)/admin/coord/work-units/[slug]/page.tsx`): dynamic segment
- `/admin/datasets/[id]` (`(app)/admin/datasets/[id]/page.tsx`): dynamic segment
- `/ai-tasks/[id]` (`(app)/ai-tasks/[id]/page.tsx`): dynamic segment
- `/captures/[sessionId]` (`(app)/captures/[sessionId]/page.tsx`): dynamic segment
- `/chat/[id]` (`(app)/chat/[id]/page.tsx`): dynamic segment
- `/environments/[envId]` (`(app)/environments/[envId]/page.tsx`): dynamic segment
- `/marketplace/[slug]` (`(app)/marketplace/[slug]/page.tsx`): dynamic segment
- `/organizations/[id]/members` (`(app)/organizations/[id]/members/page.tsx`): dynamic segment
- `/organizations/[id]` (`(app)/organizations/[id]/page.tsx`): dynamic segment
- `/organizations/[id]/settings` (`(app)/organizations/[id]/settings/page.tsx`): dynamic segment
- `/overview/documents/[id]` (`(app)/overview/documents/[id]/page.tsx`): dynamic segment
- `/overview/wiki/[slug]` (`(app)/overview/wiki/[slug]/page.tsx`): dynamic segment
- `/projects/[projectId]/rag` (`(app)/projects/[projectId]/rag/page.tsx`): dynamic segment
- `/projects/[projectId]/testing/coverage` (`(app)/projects/[projectId]/testing/coverage/page.tsx`): dynamic segment
- `/projects/[projectId]/testing/deficiencies` (`(app)/projects/[projectId]/testing/deficiencies/page.tsx`): dynamic segment
- `/projects/[projectId]/testing/integration` (`(app)/projects/[projectId]/testing/integration/page.tsx`): dynamic segment
- `/projects/[projectId]/testing` (`(app)/projects/[projectId]/testing/page.tsx`): dynamic segment
- `/projects/[projectId]/testing/runs/[runId]` (`(app)/projects/[projectId]/testing/runs/[runId]/page.tsx`): dynamic segment
- `/qa-dashboard/runs/[id]` (`(app)/qa-dashboard/runs/[id]/page.tsx`): dynamic segment
- `/recordings/[id]` (`(app)/recordings/[id]/page.tsx`): dynamic segment
- `/runs/[id]/drift/[entryId]` (`(app)/runs/[id]/drift/[entryId]/page.tsx`): dynamic segment
- `/runs/[id]/drift` (`(app)/runs/[id]/drift/page.tsx`): dynamic segment
- `/runs/[id]` (`(app)/runs/[id]/page.tsx`): dynamic segment
- `/sessions/[key]` (`(app)/sessions/[key]/page.tsx`): dynamic segment
- `/sessions/repository/[id]` (`(app)/sessions/repository/[id]/page.tsx`): dynamic segment
- `/testing/runs/[id]` (`(app)/testing/runs/[id]/page.tsx`): dynamic segment
- `/vga/builder/[id]` (`(app)/vga/builder/[id]/page.tsx`): dynamic segment
- `/vga/runs/[runId]` (`(app)/vga/runs/[runId]/page.tsx`): dynamic segment
- `/workflows/[id]/schedules` (`(app)/workflows/[id]/schedules/page.tsx`): dynamic segment
- `/wrappers/[id]` (`(app)/wrappers/[id]/page.tsx`): dynamic segment
- `/demo/[id]` (`demo/[id]/page.tsx`): dynamic segment

## What this does not decide

- **The greys.** `src/config/theme.ts` renders `text.secondary` `#E4E4E7` and `text.muted` `#71717A`, where the palette authority `@qontinui/design-tokens` declares `#B4B4B4` and `#8A8A8A`. The served visual system says the package wins. This report records the divergence (coord `domain_spec/visual-system`, Known divergence item 4) and changes no colour.
- **The type scale.** `type.unit` 0.5 was authored by #2302. This report changes no scale value. The leading and tracking divergence between the guide and the app's Tailwind defaults is recorded in Known divergence item 5.
- **The two undeclared roles.** `text.tertiary` and `text.disabled` were `undeclared` at the swept commit. Policy decided them on 2026-12-04 (finding `3a1e62fc`): both resolve to `text.muted`. That is applied in the source by qontinui-web#2574, not by this report.
