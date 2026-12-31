# Item 1: `babbdb69ed3f2d21` (outside)

The closer changed this where nothing conflicted. `lane` is what a plain rebase gives, `resolved` what the closer made of it.

- File: `backend/app/main.py`, line 766 of the result
- Plan of the lane side: `2026-12-22-deploy-healthy-gates-cannot-clear-since-the-nilan-cutover`
- Released commit `9fdd4a9980f7b15f07e878ecc17caef524a17627`, now `c5893b639d17b204b2e7c177be290aa9e5d6fcac`
- The other side was written by:
- `47f27e49bd9b` feat: a landing page that opens with the statement and shows a project as a film, landed
- `6a7e18a83d95` fix: remove the semantic-search route that ignored project access, landed
- `25e7de8ffbe6` fix: give Redis subscriptions their own pool, and stop losing events (plan 2026-12-26-web-redis-subscribers-share-the-command-pool-and-drop-events-while-idle), landed
- `24801865d36e` refactor: move plan_library.py's service logic to services/plan_library (plan 2026-10-04-web-plan-library-and-memory-endpoints-hold-their-service-logic), landed

## Message of the lane commit

```
fix: /health names the deployed commit and hides exception text

Coord has read no deployed commit for web since production moved to nilan.
/health now returns the same build sha as /api/v1/meta/served-routes, so
coord's health probe can record what is served.

/health is public and printed exception text, which can carry hosts and
users. It now gives the exception class; the log keeps the text.

.qontinui/deploy.toml had no reader left after the AWS deploy went.

Plan: 2026-12-22-deploy-healthy-gates-cannot-clear-since-the-nilan-cutover phases: 2

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Session-Id: 2910ddfb-fb6d-4185-ac92-f2aee99c868d
Session-Name: resume-unit-b89d6e71-start-in-b2a4c95a

```

## Before, Landed

Not shown for a change outside a conflict: the text below is what both sides together give.

## Lane (what a plain rebase gives)

```
                health_status["redis_subscriber_pool"] = {"error": str(e)}
```

## Resolved (what the closer made of it)

```
                    subscriber_client.connection_pool
                )
            except Exception as e:  # noqa: BLE001 - a gauge is not an outage
>>> from here
                health_status["redis_subscriber_pool"] = {"error": type(e).__name__}
<<< to here
                logger.warning("health_check_redis_subscriber_pool_error", error=str(e))
            await redis_client.ping()
            redis_ok = True
```

## Hints for this file

None.
