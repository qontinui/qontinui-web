"""Tests for the ``devenv`` Environments (digital-twin) feature.

Two layers:

* **Layer 1 — pure unit tests (no DB):**
  - :func:`app.services.devenv_drift.diff_envelopes` — the section/key/severity
    rubric (removed/changed/added, critical vs warning sections, schema-version
    override, in-sync identity).
  - :class:`app.schemas.devenv.ConfigEnvelope` — the secret backstop
    (env_contract values coerced to present/absent; nested non-string section
    values rejected) and the additive ``unknown_keys`` field (absent /
    explicit-``{}`` / populated all stay distinguishable through persist).
  - :mod:`app.crud.devenv_machine_crud` — machine-key generation (mk_ prefix,
    sha256 hash, non-secret prefix, uniqueness).

* **Layer 2 — full HTTP integration (real Postgres, auth overridden):**
  Drives the enroll → push-config → set-canonical → drift flow end-to-end
  against the test DB, plus the secret backstop and cross-owner isolation.

  Uses ``httpx.AsyncClient`` + ``ASGITransport`` (NOT ``TestClient``) so the
  request handler runs in the SAME asyncio loop as the shared async DB
  session — mirrors the proven pattern in ``test_pair_codes.py``. The
  function-scoped ``async_db_session`` is bound to a connection whose outer
  transaction is rolled back after each test, so endpoint ``db.commit()``
  calls are visible within the test but never persist.
"""

from __future__ import annotations

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.crud import devenv_machine_crud
from app.models.organization import Organization
from app.schemas.devenv import ConfigEnvelope
from app.services import devenv_drift
from tests._coord_proxy_sleep import patch_coord_proxy_sleep

API_PREFIX = "/api/v1/devenv"


# ===========================================================================
# Layer 1 — pure unit tests (no DB)
# ===========================================================================


def _envelope(
    sections: dict,
    *,
    schema_version: int = 1,
    unknown_keys: dict | None = None,
) -> dict:
    """Build a persisted-shape envelope dict (what JSONB holds).

    ``unknown_keys`` is OMITTED entirely when ``None`` — that is the on-disk
    shape written by a runner predating the field, and several tests below turn
    on omitted-vs-``{}`` being different bytes.
    """
    envelope: dict = {
        "schema_version": schema_version,
        "captured_at": "2026-06-21T00:00:00Z",
        "sections": sections,
    }
    if unknown_keys is not None:
        envelope["unknown_keys"] = unknown_keys
    return envelope


class TestDiffEnvelopes:
    """:func:`diff_envelopes` — the drift rubric."""

    def test_removed_key_is_critical(self) -> None:
        """A canonical key missing on the target → removed / critical."""
        canonical = _envelope({"services": {"redis": "6379", "pg": "5432"}})
        actual = _envelope({"services": {"redis": "6379"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False
        section = _section(report, "services")
        delta = _delta(section, "pg")
        assert delta.status == "removed"
        assert delta.severity == "critical"
        assert delta.expected == "5432"
        assert delta.actual is None

    def test_versions_change_is_critical(self) -> None:
        """A changed value in the ``versions`` (critical) section → critical."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {"python": "3.11"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.status == "changed"
        assert delta.severity == "critical"
        assert delta.expected == "3.12"
        assert delta.actual == "3.11"
        assert report.severity == "critical"

    def test_services_change_is_warning(self) -> None:
        """A changed value in the ``services`` section → warning."""
        canonical = _envelope({"services": {"redis": "6379"}})
        actual = _envelope({"services": {"redis": "6380"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "services"), "redis")
        assert delta.status == "changed"
        assert delta.severity == "warning"
        assert report.severity == "warning"

    def test_missing_repo_is_warning_not_critical(self) -> None:
        """A repo canonical has and the box lacks → removed / **warning**.

        This is the motivating case of the repos plan, and it is a ``removed``
        delta — the one status that ignores the per-section base severity and
        hardcodes ``critical``. Setting ``_SECTION_BASE_SEVERITY["repos"]``
        alone therefore does NOT reach it; the per-section removed override is
        what does. A box missing ten of the org's repositories must not pin the
        environment rollup to ``critical`` forever, especially when some of
        those repos are private and the developer cannot clone them at all.
        """
        canonical = _envelope(
            {
                "repos": {
                    "repo_qontinui_qontinui-runner": "https://github.com/qontinui/qontinui-runner",
                    "repo_qontinui_qontinui-stack": "https://github.com/qontinui/qontinui-stack",
                }
            }
        )
        actual = _envelope(
            {
                "repos": {
                    "repo_qontinui_qontinui-runner": "https://github.com/qontinui/qontinui-runner"
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "repos"), "repo_qontinui_qontinui-stack")
        assert delta.status == "removed"
        assert delta.severity == "warning"
        assert delta.expected == "https://github.com/qontinui/qontinui-stack"
        assert delta.derived is False
        # Still real drift — softening the severity must not hide it.
        assert report.in_sync is False
        assert report.severity == "warning"

    def test_removed_override_does_not_leak_to_other_sections(self) -> None:
        """Only ``repos`` opts out; every other section keeps ``critical``.

        The override table exists so one section can soften a rule that is right
        everywhere else. A regression that made it global would quietly downgrade
        a missing ``db_schema`` or ``services`` key — the most dangerous drift
        there is — to a warning.
        """
        for section_name in ("services", "versions", "db_schema", "env_contract"):
            canonical = _envelope({section_name: {"a": "1", "b": "2"}})
            actual = _envelope({section_name: {"a": "1"}})
            report = devenv_drift.diff_envelopes(canonical, actual)
            delta = _delta(_section(report, section_name), "b")
            assert delta.status == "removed"
            assert delta.severity == "critical", f"{section_name} must stay critical"

    def test_harness_compliant_sections_with_different_roots_are_in_sync(self) -> None:
        """Two compliant boxes with different workspace roots read ``in_sync``.

        The plan's gate (``2026-09-13-a-new-machine-cannot-discover-apply-or-
        verify-the-fleet-harness-config`` Phase 3). The runner publishes
        ``plans_dir_relative`` root-RELATIVE for exactly this reason: had it
        published the absolute path, ``C:/qontinui-root/qontinui-dev-notes/plans``
        against ``/home/dev/qontinui-root/qontinui-dev-notes/plans`` would be a
        ``changed`` / ``warning`` delta on every pair of machines by
        construction — pinning the rollup at ``warning`` forever, the same
        "drift signal rots" failure ``_REMOVED_SEVERITY_OVERRIDE`` records for
        ``repos``. The first half of this test shows that counterfactual would
        indeed drift; the second shows the shipped rendering does not.
        """
        # Counterfactual: the absolute path would have drifted.
        absolute_a = _envelope(
            {"harness": {"plans_dir": "C:/qontinui-root/qontinui-dev-notes/plans"}}
        )
        absolute_b = _envelope(
            {
                "harness": {
                    "plans_dir": "/home/dev/qontinui-root/qontinui-dev-notes/plans"
                }
            }
        )
        counterfactual = devenv_drift.diff_envelopes(absolute_a, absolute_b)
        assert counterfactual.in_sync is False
        assert counterfactual.severity == "warning"

        # Shipped: the root-relative rendering is identical on every compliant box.
        compliant = {
            "link_claude_dir": "present",
            "link_claude_md": "present",
            "link_dev_start": "present",
            "config_repo": "present",
            "root_settings_hooks": "present",
            "installer_agent_skills": "present",
            "installer_claude_accounts": "present",
            "installer_git_hooks": "present",
            "plans_dir_relative": "qontinui-dev-notes/plans",
            "invariant_class": "(a)",
        }
        canonical = _envelope({"harness": dict(compliant)})
        actual = _envelope({"harness": dict(compliant)})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        assert report.severity == "info"
        # An in-sync section carries no deltas and is not listed at all.
        assert [sec.section for sec in report.sections] == []

    def test_harness_second_plan_corpus_is_warning_drift(self) -> None:
        """A box holding the invariant by clause (c) surfaces as ``warning``.

        Clause (c) — a real ``<root>/plans`` directory beside the tracked
        corpus — is the exact defect plan ``2026-08-21-consolidate-the-two-
        plan-corpora`` spent three weeks closing, re-opened silently. The
        default base severity is ``info``, which keeps a section OUT of the
        environment rollup; ``_SECTION_BASE_SEVERITY["harness"]`` is what
        makes this visible on the dashboard.
        """
        canonical = _envelope(
            {
                "harness": {
                    "plans_dir_relative": "qontinui-dev-notes/plans",
                    "invariant_class": "(a)",
                }
            }
        )
        actual = _envelope(
            {
                "harness": {
                    "plans_dir_relative": "qontinui-dev-notes/plans",
                    "invariant_class": "(c)",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "harness"), "invariant_class")
        assert delta.status == "changed"
        assert delta.severity == "warning"
        assert delta.expected == "(a)"
        assert delta.actual == "(c)"
        assert delta.derived is False
        assert report.in_sync is False
        assert report.severity == "warning"

    def test_harness_missing_on_an_old_runner_is_warning_not_critical(self) -> None:
        """A box whose runner predates the section reads ``removed``/``warning``.

        Such a box publishes no ``harness`` section at all, so every canonical
        key is ``removed`` there and nothing short of a runner upgrade clears
        it — the same shape as a private repo the developer cannot clone. The
        blanket ``removed``-is-``critical`` rule would pin the rollup at
        ``critical`` permanently; ``_REMOVED_SEVERITY_OVERRIDE["harness"]``
        softens it to ``warning`` while keeping it real drift.
        """
        canonical = _envelope(
            {
                "harness": {
                    "plans_dir_relative": "qontinui-dev-notes/plans",
                    "invariant_class": "(a)",
                },
                "services": {"redis": "6379"},
            }
        )
        actual = _envelope({"services": {"redis": "6379"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "harness")
        for key in ("plans_dir_relative", "invariant_class"):
            delta = _delta(section, key)
            assert delta.status == "removed"
            assert delta.severity == "warning", key
        assert report.in_sync is False
        assert report.severity == "warning"

    def test_harness_base_severity_is_registered_as_warning(self) -> None:
        """The registry rows are explicit, not the ``info`` default.

        An unregistered section is indistinguishable from a forgotten one, and
        the default would silently keep harness drift out of the rollup.
        """
        assert devenv_drift._SECTION_BASE_SEVERITY["harness"] == "warning"
        assert devenv_drift._REMOVED_SEVERITY_OVERRIDE["harness"] == "warning"
        assert devenv_drift._section_base_severity("harness") == "warning"
        assert devenv_drift._removed_severity("harness") == "warning"

    def test_harness_state_labels_are_observation_only_never_apply_lines(
        self,
    ) -> None:
        """Every harness key but ``plans_dir_relative`` is a label, not a value.

        The runner builds them all from ``presence()`` / ``link_state()`` /
        ``invariant_class()``, so each value is a VERDICT about the box rather
        than something an operator can set: "set ``link_claude_dir`` to
        ``present``" is not an instruction anyone can carry out, and neither is
        "set ``invariant_class`` to ``(a)``" — the box converges by running the
        Phase 1 bootstrap (or, for the invariant, by a deliberate destructive
        session, which D3 reserves) and the label then follows.

        Unclassified they reach ``buildRemediation``, which allow-lists
        ``changed``/``removed`` and skips only ``derived`` and
        ``observation_only``. It never reads the section policy — and
        ``MachineDriftReport`` does not carry one — so ``report_only`` does not
        keep them out, and ``harness`` has no apply module on the runner at all.
        """
        from app.services import devenv_section_policy as sp

        for key in (
            "link_claude_dir",
            "link_claude_md",
            "link_dev_start",
            "config_repo",
            "root_settings_hooks",
            "installer_agent_skills",
            "installer_claude_accounts",
            "installer_git_hooks",
            "invariant_class",
        ):
            assert sp.is_observation_only_key("harness", key) is True, key

        # The one key whose VALUE is the payload: it names where to point the
        # runner's ``paths.plans_dir``, so it stays a real apply line.
        assert sp.is_observation_only_key("harness", "plans_dir_relative") is False

        # ``link_`` and ``installer_`` are PREFIXES on purpose, not an
        # enumeration: the Phase 1 bootstrap composes the installers, so a link
        # or installer key this table has never seen must be classified the day
        # the runner ships it rather than the day someone remembers to come
        # back here. That is the property that let
        # ``python_installed_interpreter`` land correctly while the oracle's
        # hand-written twin silently missed it.
        assert sp.is_observation_only_key("harness", "link_something_new") is True
        assert sp.is_observation_only_key("harness", "installer_something_new") is True

        # Keyed by SECTION like every other table in that module: these do not
        # leak into other sections, and ``python_installed_`` does not leak here.
        assert sp.is_observation_only_key("versions", "invariant_class") is False
        assert sp.is_observation_only_key("repos", "link_claude_dir") is False
        assert sp.is_observation_only_key("harness", "python_installed_count") is False

        # ``observation_only`` and ``derived`` are different flags with
        # different effects on ``in_sync``; these keys are the box's OWN state.
        assert sp.is_derived_key("harness", "invariant_class") is False

    def test_harness_observation_only_keys_still_break_in_sync(self) -> None:
        """The flag removes the apply line, never the drift.

        This is the whole reason there are two flags rather than one: marking
        these ``derived`` would ALSO drop them out of ``in_sync``, letting a box
        that holds the plan-corpus invariant by clause (c) — a second writable
        corpus — read CLEAN. That is the precise signal
        ``_SECTION_BASE_SEVERITY["harness"] = "warning"`` was registered to
        surface, so ``observation_only`` must not take it back out.
        """
        canonical = _envelope(
            {
                "harness": {
                    "invariant_class": "(a)",
                    "link_claude_dir": "present",
                    "plans_dir_relative": "qontinui-dev-notes/plans",
                }
            }
        )
        actual = _envelope(
            {
                "harness": {
                    "invariant_class": "(c)",
                    "link_claude_dir": "absent",
                    "plans_dir_relative": "unset",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "harness")

        for key in ("invariant_class", "link_claude_dir"):
            delta = _delta(section, key)
            assert delta.observation_only is True, key
            assert delta.derived is False, key
            # Still full drift at full severity — only the apply line is gone.
            assert delta.status == "changed", key
            assert delta.severity == "warning", key

        # The payload-carrying key keeps its remediation line.
        payload = _delta(section, "plans_dir_relative")
        assert payload.observation_only is False
        assert payload.status == "changed"
        assert payload.expected == "qontinui-dev-notes/plans"

        assert report.in_sync is False
        assert report.severity == "warning"

    def test_repos_scope_kind_difference_is_derived_and_info(self) -> None:
        """Capture provenance is reported, never actionable, never drift.

        Two boxes that resolved different KINDS of workspace root did not
        enumerate the same concept — that is worth SEEING, which is why the
        delta is reported at all. But no clone can install a scope, so it must
        not count as machine drift or push the rollup up.
        """
        canonical = _envelope({"repos": {"repos_scope_kind": "declared"}})
        actual = _envelope({"repos": {"repos_scope_kind": "home_default"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "repos"), "repos_scope_kind")
        assert delta.status == "changed"
        assert delta.derived is True
        assert delta.severity == "info"
        assert report.in_sync is True, "a derived-only difference is not drift"

    def test_harness_scope_kind_difference_is_derived_and_info(self) -> None:
        """The harness section's provenance key is reported, never drift.

        Every other ``harness`` key is a probe under the workspace root, so
        the runner publishes which rung resolved that root. Two boxes that
        resolved it differently did not measure the same concept, which is
        worth SEEING — but no remediation installs a scope, and ``harness`` is
        report-only by design, so it must not count as drift. Without the
        ``_DERIVED_KEYS["harness"]`` entry this would break ``in_sync`` on two
        boxes that are otherwise byte-identical, which the plan's Phase 3 gate
        forbids.
        """
        from app.services import devenv_section_policy as sp

        assert sp.is_derived_key("harness", "harness_scope_kind") is True
        # Keyed by SECTION: the ``repos`` and ``versions`` entries do not
        # cover this one, and this one does not leak to them.
        assert sp.is_derived_key("repos", "harness_scope_kind") is False
        assert sp.is_derived_key("harness", "repos_scope_kind") is False
        # A real harness key stays undrived, so genuine drift still counts.
        assert sp.is_derived_key("harness", "invariant_class") is False

        compliant = {
            "link_claude_dir": "present",
            "plans_dir_relative": "qontinui-dev-notes/plans",
            "invariant_class": "(a)",
        }
        canonical = _envelope(
            {"harness": {**compliant, "harness_scope_kind": "declared"}}
        )
        actual = _envelope(
            {"harness": {**compliant, "harness_scope_kind": "home_default"}}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "harness"), "harness_scope_kind")
        assert delta.status == "changed"
        assert delta.derived is True
        assert delta.severity == "info"
        assert report.in_sync is True, "a derived-only difference is not drift"

        # And the section still detects a REAL difference beside it.
        drifted = _envelope(
            {
                "harness": {
                    **compliant,
                    "invariant_class": "(c)",
                    "harness_scope_kind": "home_default",
                }
            }
        )
        real = devenv_drift.diff_envelopes(canonical, drifted)
        assert real.in_sync is False
        assert _delta(_section(real, "harness"), "invariant_class").derived is False

    def test_extra_repo_on_the_target_is_added_and_breaks_in_sync(self) -> None:
        """A repo the box has but canonical does not is `added` — real drift.

        Documented deliberately: it is why the collector filters by an owner
        allowlist. Without that filter a developer's personal checkouts land
        here, and each one breaks ``in_sync`` on a box that is otherwise
        perfectly aligned.
        """
        canonical = _envelope({"repos": {"repos_scope_kind": "declared"}})
        actual = _envelope(
            {
                "repos": {
                    "repos_scope_kind": "declared",
                    "repo_someone_personal-notes": "https://github.com/someone/personal-notes",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "repos"), "repo_someone_personal-notes")
        assert delta.status == "added"
        assert delta.derived is False
        assert delta.severity == "warning"
        assert report.in_sync is False

    def test_claude_accounts_change_is_warning(self) -> None:
        """A changed value in the ``claude_accounts`` section → warning (not info)."""
        canonical = _envelope({"claude_accounts": {"selection_mode": "all"}})
        actual = _envelope({"claude_accounts": {"selection_mode": "single"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "claude_accounts"), "selection_mode")
        assert delta.status == "changed"
        assert delta.severity == "warning"
        assert report.severity == "warning"

    def test_added_key_status_added(self) -> None:
        """A key on the target but not canonical → added."""
        canonical = _envelope({"services": {"redis": "6379"}})
        actual = _envelope({"services": {"redis": "6379", "extra": "1"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "services"), "extra")
        assert delta.status == "added"
        assert delta.expected is None
        assert delta.actual == "1"

    def test_schema_version_mismatch_forces_critical(self) -> None:
        """A schema_version mismatch forces overall critical + the flag."""
        canonical = _envelope({"services": {"redis": "6379"}}, schema_version=1)
        actual = _envelope({"services": {"redis": "6379"}}, schema_version=2)
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.schema_version_mismatch is True
        assert report.expected_schema_version == 1
        assert report.actual_schema_version == 2
        assert report.severity == "critical"
        assert report.in_sync is False

    def test_repo_derived_key_change_is_info_and_flagged(self) -> None:
        """A repo-derived key in the CRITICAL ``versions`` section → info + derived.

        ``runner_crate_version`` is parsed from the ``Cargo.toml`` next to the
        capturing binary, so it reports which source tree captured the config,
        not what the box is. Two binaries on one machine legitimately disagree,
        so calling it critical drift asserts something false.
        """
        canonical = _envelope({"versions": {"runner_crate_version": "1.0.5"}})
        actual = _envelope({"versions": {"runner_crate_version": "1.0.3"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "runner_crate_version")
        assert delta.status == "changed"
        assert delta.derived is True
        assert delta.severity == "info"
        assert report.severity == "info"

    def test_derived_key_prefix_is_also_derived(self) -> None:
        """The ``node_dep_*`` prefix rule applies here too, not just on pull."""
        canonical = _envelope({"versions": {"node_dep_react": "19.0.0"}})
        actual = _envelope({"versions": {"node_dep_react": "18.2.0"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert _delta(_section(report, "versions"), "node_dep_react").derived is True

    def test_python_dep_prefix_is_also_derived(self) -> None:
        """The ``python_dep_*`` prefix rule applies on the drift path too.

        The ``in_sync`` assertion is the operationally load-bearing one: being
        derived is only meaningful because it drops the delta out of the
        ``in_sync`` oracle. The pre-existing derived-stays-in-sync test covers
        the EXPLICIT-key path only, so without this the prefix -> ``in_sync``
        link is unasserted for ``node_dep_`` and ``python_dep_`` alike.
        """
        canonical = _envelope({"versions": {"python_dep_requests": "2.32.3"}})
        actual = _envelope({"versions": {"python_dep_requests": "2.31.0"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python_dep_requests")
        assert delta.derived is True
        assert delta.severity == "info"
        assert report.severity == "info"
        assert report.in_sync is True

    def test_removed_derived_key_is_not_critical(self) -> None:
        """``removed`` is normally always critical — derived keys are the exception."""
        canonical = _envelope({"versions": {"tauri": "2.0.0"}})
        actual = _envelope({"versions": {}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "tauri")
        assert delta.status == "removed"
        assert delta.derived is True
        assert delta.severity == "info"

    def test_derived_only_difference_stays_in_sync(self) -> None:
        """A machine differing ONLY in derived keys is in sync.

        This is the canonical-box-diffs-dirty-against-itself case: the drift is
        visible but it is not machine drift, so it must not fail the oracle.
        """
        canonical = _envelope({"versions": {"node_package_version": "1.0.5"}})
        actual = _envelope({"versions": {"node_package_version": "1.0.3"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        # Still reported — visible, just not drift.
        assert _section(report, "versions") is not None

    def test_observed_toolchain_key_is_not_derived(self) -> None:
        """``python``/``node``/``rustc`` are shelled --version reads → real drift."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {"python": "3.11"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.derived is False
        assert delta.severity == "critical"
        assert report.in_sync is False

    def test_mixed_section_keeps_real_drift(self) -> None:
        """A derived key must not mask a real one sharing its section."""
        canonical = _envelope(
            {"versions": {"python": "3.12", "runner_crate_version": "1.0.5"}}
        )
        actual = _envelope(
            {"versions": {"python": "3.11", "runner_crate_version": "1.0.3"}}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "versions")
        assert _delta(section, "python").severity == "critical"
        assert _delta(section, "runner_crate_version").severity == "info"
        assert section.severity == "critical"
        assert report.in_sync is False

    def test_env_contract_is_flagged_process_scoped_not_suppressed(self) -> None:
        """``env_contract`` deltas are LABELLED, never downgraded or hidden.

        Server-side, a process-scope artifact and a genuinely missing value are
        indistinguishable — so suppressing would hide real missing config.
        """
        canonical = _envelope({"env_contract": {"QONTINUI_API_URL": "present"}})
        actual = _envelope({"env_contract": {}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "env_contract")
        assert section.process_scoped is True
        assert _delta(section, "QONTINUI_API_URL").severity == "critical"
        assert report.in_sync is False

    def test_non_env_contract_sections_are_not_process_scoped(self) -> None:
        """The process-scope flag must not leak onto machine-scoped sections."""
        canonical = _envelope({"services": {"redis": "6379"}})
        actual = _envelope({"services": {"redis": "6380"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert _section(report, "services").process_scoped is False

    def test_identical_envelopes_in_sync(self) -> None:
        """Identical envelopes → in_sync, no section deltas."""
        env = _envelope(
            {
                "versions": {"python": "3.12"},
                "services": {"redis": "6379"},
            }
        )
        report = devenv_drift.diff_envelopes(env, dict(env))

        assert report.in_sync is True
        assert report.sections == []
        assert report.severity == "info"
        assert report.schema_version_mismatch is False


class TestUnmeasuredKeys:
    """``unknown_keys`` — an unmeasured key is ``unknown``, never ``removed``.

    A capture probe that exceeds the runner's budget makes the runner omit the
    key rather than guess a value, and it names the omission in the envelope's
    ``unknown_keys``. Diffing that as ``removed`` would assert the box lacks a
    toolchain nobody looked for — and ``removed`` is always critical, so a slow
    probe alone could drive an install of a version that is already correct.
    """

    def test_unmeasured_key_is_unknown_not_removed(self) -> None:
        """A key named in the target's ``unknown_keys`` → unknown / info."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {}}, unknown_keys={"versions": ["python"]})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.status == "unknown"
        # NOT critical: an information gap, not confirmed drift.
        assert delta.severity == "info"
        assert delta.expected == "3.12"
        assert delta.actual is None
        assert report.severity == "info"

    def test_unmeasured_key_does_not_break_in_sync(self) -> None:
        """A probe timeout must not flip the oracle.

        ``in_sync`` is a claim about the BOX; a budget overrun is a fact about
        the measuring process. Letting it decide would make the verdict depend
        on how busy the machine was during capture — the nondeterminism this
        change exists to remove. The gap is still REPORTED.
        """
        canonical = _envelope({"versions": {"rustc": "1.83.0"}})
        actual = _envelope({"versions": {}}, unknown_keys={"versions": ["rustc"]})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        # Visible, not suppressed.
        assert _delta(_section(report, "versions"), "rustc").status == "unknown"

    def test_genuinely_removed_key_is_still_removed_and_critical(self) -> None:
        """Over-suppression guard: only the NAMED keys become unknown.

        The same envelope carries one unmeasured key and one genuinely absent
        one. Marking the whole capture "unknown" would suppress real drift.
        """
        canonical = _envelope({"versions": {"python": "3.12", "rustc": "1.83.0"}})
        actual = _envelope({"versions": {}}, unknown_keys={"versions": ["rustc"]})
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "versions")
        assert _delta(section, "rustc").status == "unknown"
        python = _delta(section, "python")
        assert python.status == "removed"
        assert python.severity == "critical"
        assert report.severity == "critical"
        assert report.in_sync is False

    def test_envelope_without_unknown_keys_behaves_exactly_as_before(self) -> None:
        """An older runner's envelope (no ``unknown_keys``) → removed / critical."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {}})
        assert "unknown_keys" not in actual
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.status == "removed"
        assert delta.severity == "critical"
        assert report.in_sync is False

    def test_explicit_empty_unknown_keys_is_still_removed(self) -> None:
        """``{}`` is a positive claim that every probe completed → removed."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {}}, unknown_keys={})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.status == "removed"
        assert delta.severity == "critical"

    def test_canonical_side_unmeasured_key_is_unknown_not_added(self) -> None:
        """Symmetric: a key CANONICAL could not measure is not "extra" on peers.

        Otherwise one slow probe on the canonical box marks the key ``added`` at
        the section's severity on every peer that DID measure it — the same
        false claim inverted.
        """
        canonical = _envelope({"versions": {}}, unknown_keys={"versions": ["node"]})
        actual = _envelope({"versions": {"node": "22.1.0"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "node")
        assert delta.status == "unknown"
        assert delta.severity == "info"
        assert delta.expected is None
        assert delta.actual == "22.1.0"
        assert report.in_sync is True

    def test_measured_value_wins_over_a_contradictory_unknown_claim(self) -> None:
        """A runner naming a key it also reported a value for contradicts itself.

        The measured value is the stronger evidence, so the delta stays a real
        ``changed`` — the unknown marker must not become a way to mute drift.
        """
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope(
            {"versions": {"python": "3.11"}}, unknown_keys={"versions": ["python"]}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        delta = _delta(_section(report, "versions"), "python")
        assert delta.status == "changed"
        assert delta.severity == "critical"
        assert report.in_sync is False

    def test_unknown_keys_for_another_section_do_not_leak(self) -> None:
        """The marker is per-SECTION; a same-named key elsewhere is unaffected."""
        canonical = _envelope(
            {"versions": {"python": "3.12"}, "services": {"python": "8000"}}
        )
        actual = _envelope(
            {"versions": {}, "services": {}}, unknown_keys={"versions": ["python"]}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert _delta(_section(report, "versions"), "python").status == "unknown"
        assert _delta(_section(report, "services"), "python").status == "removed"

    def test_malformed_unknown_keys_is_ignored_not_fatal(self) -> None:
        """A misshapen advisory field must not lose the real drift signal."""
        canonical = _envelope({"versions": {"python": "3.12"}})
        actual = _envelope({"versions": {}}, unknown_keys={"versions": "python"})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert _delta(_section(report, "versions"), "python").status == "removed"


class TestUnmeasuredInstalledInventory:
    """``python_installed_probe`` — silence is never success.

    The runner's installed-inventory capture reports ``measured`` when it
    genuinely read the environment and otherwise names the REASON it could not
    (``scope_unusable``, ``python_absent``, ``probe_failed``, ``probe_timeout``,
    ``unparseable_output``), omitting the count/digest/interpreter rather than
    reporting zero packages. The runner's contract is explicit that a consumer
    should match on ``measured`` and treat EVERY other value — including one
    added later — as not-clean, which is the polarity these tests pin. Every other rule in the oracle keys on a DIFFERENCE, so two
    boxes that both failed to measure for the same reason are byte-identical and
    would be reported in sync — parity asserted from two identical notes saying
    nobody looked. These tests pin the rule that closes that hole: a probe value
    other than ``measured``, on either side, breaks ``in_sync`` and says why.
    """

    def test_both_sides_unmeasured_for_the_same_reason_is_not_in_sync(self) -> None:
        """The motivating case: EQUAL captures, and equality proves nothing.

        Nothing differs between these two envelopes — the ordinary delta arms
        produce no finding at all — yet neither box has an installed inventory.
        ``in_sync`` here would be the "reports clean while measuring nothing"
        failure the whole capture exists to remove.
        """
        sections = {
            "versions": {
                "python": "3.13",
                "python_installed_probe": "python_absent",
                "python_installed_scope_kind": "default",
                "python_installed_env_kind": "venv",
            }
        }
        canonical = _envelope(sections)
        actual = _envelope({"versions": dict(sections["versions"])})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False, "an unmeasured environment is not 'in sync'"
        delta = _delta(_section(report, "versions"), "python_installed_probe")
        # The report NAMES the reason on both sides rather than asserting a
        # difference that does not exist.
        assert delta.status == "unverified"
        assert delta.expected == "python_absent"
        assert delta.actual == "python_absent"
        # Not confirmed drift (critical), but not something a rollup may render
        # green either.
        assert delta.severity == "warning"
        assert delta.derived is False
        assert _section(report, "versions").severity == "warning"
        assert report.severity == "warning"

    def test_measured_match_is_in_sync(self) -> None:
        """A GENUINELY measured match still reports clean — for the right reason.

        The guard against the rule over-firing: two boxes that were both read
        with ``measured`` and produced the same digest are in sync, which is the
        whole point of measuring.
        """
        sections = {
            "versions": {
                "python": "3.13",
                "python_installed_probe": "measured",
                "python_installed_scope_kind": "default",
                "python_installed_env_kind": "venv",
                "python_installed_interpreter": "3.13",
                "python_installed_count": "214",
                "python_installed_digest": "sha256:abc123",
            }
        }
        canonical = _envelope(sections)
        actual = _envelope({"versions": dict(sections["versions"])})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        assert report.sections == []
        assert report.severity == "info"

    def test_measured_but_differing_digests_is_ordinary_drift(self) -> None:
        """Real inventory drift is still real drift — the rule swallows nothing.

        Both sides measured, so the attestation arm stays silent and the digest
        difference lands as an ordinary ``changed`` delta at the ``versions``
        section's own severity.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_count": "197",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False
        section = _section(report, "versions")
        digest = _delta(section, "python_installed_digest")
        assert digest.status == "changed"
        assert digest.derived is False
        assert digest.severity == "critical"
        assert report.severity == "critical"
        # The probe agreed and was the measured marker, so it is NOT reported —
        # the attestation arm did not fire on a measured pair.
        assert [
            d.key for d in section.deltas if d.key == "python_installed_probe"
        ] == []

    def test_absent_key_on_both_sides_is_inert(self) -> None:
        """Every runner in the field today: no probe key at all → unchanged.

        Absence is NOT the unmeasured case — it means the capturing runner
        predates the inventory probe. Treating it as unmeasured would mark every
        existing box drifted the moment this rule landed, which is why the rule
        consults values that are present and never an absent key.
        """
        sections = {"versions": {"python": "3.13"}, "services": {"redis": "6379"}}
        canonical = _envelope(sections)
        actual = _envelope(
            {"versions": {"python": "3.13"}, "services": {"redis": "6379"}}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        assert report.sections == []
        assert report.severity == "info"

    def test_one_side_unmeasured_beats_the_changed_arm(self) -> None:
        """``measured`` vs a failure reason: the headline is the failure.

        Symmetric on purpose — an unmeasured CANONICAL makes the comparison just
        as unusable as an unmeasured target, so the same delta is produced
        whichever side declined to measure.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope({"versions": {"python_installed_probe": "probe_timeout"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False
        delta = _delta(_section(report, "versions"), "python_installed_probe")
        assert delta.status == "unverified"
        assert delta.expected == "measured"
        assert delta.actual == "probe_timeout"
        assert delta.severity == "warning"

        # ... and inverted: canonical is the side that could not measure.
        inverted = devenv_drift.diff_envelopes(actual, canonical)
        assert inverted.in_sync is False
        inverted_delta = _delta(
            _section(inverted, "versions"), "python_installed_probe"
        )
        assert inverted_delta.status == "unverified"
        assert inverted_delta.expected == "probe_timeout"
        assert inverted_delta.actual == "measured"

    @pytest.mark.parametrize(
        "reason",
        [
            # The runner's own PythonInventoryProbe::wire variants, read off
            # env_agent/collectors.rs rather than off a plan summary.
            "scope_unusable",
            "python_absent",
            "probe_failed",
            "probe_timeout",
            "unparseable_output",
            # A reason no runner emits yet. The rule is polarised on the ONE
            # measured marker rather than on a list of known failures, so a
            # reason a later runner invents blocks in_sync the day it ships
            # instead of silently reading as clean.
            "some_future_reason_nobody_has_written_yet",
        ],
    )
    def test_every_non_measured_probe_value_blocks_in_sync(self, reason: str) -> None:
        """Anything that is not ``measured`` means the environment was not read."""
        canonical = _envelope({"versions": {"python_installed_probe": reason}})
        actual = _envelope({"versions": {"python_installed_probe": reason}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False
        assert _delta(
            _section(report, "versions"), "python_installed_probe"
        ).actual == (reason)

    def test_rule_is_scoped_to_the_versions_section(self) -> None:
        """A same-named key in another section is not this probe.

        Same conservatism as ``_DERIVED_KEYS`` being section-keyed: the oracle
        must not read a value's MEANING out of a section that never agreed to
        the convention.
        """
        canonical = _envelope({"services": {"python_installed_probe": "python_absent"}})
        actual = _envelope({"services": {"python_installed_probe": "python_absent"}})
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is True
        assert report.sections == []

    def test_incomparable_env_kinds_are_not_reported_as_drift(self) -> None:
        """The mirror failure: a digest difference nobody can act on.

        The inventory digest is a function of WHICH environment was read — the
        interpreter comes off the inherited PATH, so the same box captured from
        an activated venv and from a plain shell yields two different digests
        with nothing wrong on either side. Comparing them manufactures a
        permanent out-of-sync with no apply path, which is the exact inverse of
        reporting an unmeasured box as clean.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "not_venv",
                    "python_installed_count": "97",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "versions")

        for key in ("python_installed_count", "python_installed_digest"):
            delta = _delta(section, key)
            # NOT ``changed``: the two numbers were taken over different
            # environments, so their difference is not evidence of drift.
            assert delta.status == "unverified", key
            assert delta.severity == "warning", key
            assert delta.expected is not None and delta.actual is not None, key
        # The MARKER itself stays an ordinary, actionable difference — the
        # runner emits it un-derived precisely so it cannot be swallowed.
        marker = _delta(section, "python_installed_env_kind")
        assert marker.status == "changed"
        assert marker.derived is False
        # ... and it is still not something an apply can set.
        assert marker.observation_only is True
        # Capped BELOW the versions table's `critical`: at critical the rollup
        # badge for "not comparable" is indistinguishable from real package
        # drift, and there is no remediation line that could ever clear it.
        assert marker.severity == "warning"
        assert _section(report, "versions").severity == "warning"
        assert report.severity == "warning"
        # Neither clean nor silently drifted.
        assert report.in_sync is False

    def test_incomparable_inventories_are_not_reported_as_clean(self) -> None:
        """Equal digests across differing markers are still not evidence.

        Two numbers taken over different environments do not become comparable
        by coming out equal, so the gate fires on the EQUAL case too — the same
        property that makes the unmeasured rule work.
        """
        base = {
            "python_installed_probe": "measured",
            "python_installed_count": "214",
            "python_installed_digest": "sha256:abc123",
        }
        canonical = _envelope(
            {"versions": {**base, "python_installed_scope_kind": "declared"}}
        )
        actual = _envelope(
            {"versions": {**base, "python_installed_scope_kind": "default"}}
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        assert report.in_sync is False
        digest = _delta(_section(report, "versions"), "python_installed_digest")
        assert digest.status == "unverified"
        assert digest.expected == digest.actual == "sha256:abc123"

    def test_agreeing_markers_leave_digest_drift_alone(self) -> None:
        """Over-suppression guard: the gate only fires on DISAGREEING markers.

        Both boxes measured venvs, in the same scope kind, on the same
        interpreter minor — every marker agrees — so their digests are
        comparable and a difference between them is ordinary, actionable drift.
        A gate that fired here would mute the very signal the installed
        inventory exists to produce.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_scope_kind": "default",
                    "python_installed_interpreter": "3.13",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_scope_kind": "default",
                    "python_installed_interpreter": "3.13",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        digest = _delta(_section(report, "versions"), "python_installed_digest")
        assert digest.status == "changed"
        assert digest.severity == "critical"
        assert report.in_sync is False

    @pytest.mark.parametrize(
        ("marker", "value", "expected_status"),
        [
            ("python_installed_env_kind", "venv", "added"),
            ("python_installed_scope_kind", "default", "added"),
            # The sixth key is a marker AND a measurement, so its own status
            # differs: canonical says ``measured`` yet carries no interpreter,
            # which by the runner's invariant can only mean that capture's
            # runner predates the key. That is contract skew (``unknown``,
            # blocking nothing), not "the target has an extra key".
            ("python_installed_interpreter", "3.13", "unknown"),
        ],
    )
    def test_a_marker_on_one_side_only_does_not_gate(
        self, marker: str, value: str, expected_status: str
    ) -> None:
        """A marker only one capture reports is runner skew, not incomparability.

        Refusing to compare on a one-sided marker would let an OLD runner —
        which emits no marker at all — mute a real digest difference on every
        peer that does emit one. Both-sides-present is required, so the marker
        is reported as the ordinary difference (or the skew) it is and the
        DIGEST DRIFT SURVIVES — that last assertion is the point of the test,
        and it holds for all three markers.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    marker: value,
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "versions")
        assert _delta(section, "python_installed_digest").status == "changed"
        assert _delta(section, marker).status == expected_status
        assert report.in_sync is False

    def test_differing_interpreter_minor_gates_the_digest(self) -> None:
        """The blind spot the sixth key was added to close.

        ``env_kind`` alone only separates venv from not-venv, so two boxes on
        3.12 and 3.13 — different interpreters, wholly different site-packages —
        both report ``not_venv``, pass a two-marker gate, and have their digests
        compared as if they measured the same thing. That is precisely the class
        this rule exists to catch, so the interpreter gates too.

        MAJOR.MINOR is what the runner publishes, on purpose: a patch bump does
        not change which packages are installed, so gating on the patch would
        manufacture incomparability where none exists. Nothing here needs to
        know that — the rule compares values — but a fixture carrying a patch
        version would be testing a contract the runner does not offer.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "not_venv",
                    "python_installed_scope_kind": "default",
                    "python_installed_interpreter": "3.12",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "not_venv",
                    "python_installed_scope_kind": "default",
                    "python_installed_interpreter": "3.13",
                    "python_installed_count": "197",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "versions")

        # The two markers that USED to be the whole gate agree here — without
        # the interpreter this pair would have compared clean-or-drifted.
        assert "python_installed_env_kind" not in [d.key for d in section.deltas]
        for key in ("python_installed_count", "python_installed_digest"):
            assert _delta(section, key).status == "unverified", key
            assert _delta(section, key).severity == "warning", key
        interpreter = _delta(section, "python_installed_interpreter")
        assert interpreter.status == "changed"
        assert interpreter.derived is False
        assert interpreter.observation_only is True
        assert report.in_sync is False

    def test_unmeasured_side_reports_the_reason_and_gates_the_numbers(self) -> None:
        """Both rules at once, on the shape a real failure actually produces.

        The runner sets ``python_installed_env_kind = "unknown"`` whenever it
        measured nothing — never ``not_venv`` — so an unmeasurable box trips the
        probe rule AND disagrees on the marker. The report must name the reason
        (that is what the operator acts on) and must not turn canonical's
        numbers into ``removed`` drift on a box that never looked.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "python_absent",
                    "python_installed_env_kind": "unknown",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        section = _section(report, "versions")
        probe = _delta(section, "python_installed_probe")
        assert probe.status == "unverified"
        assert probe.actual == "python_absent"
        for key in ("python_installed_count", "python_installed_digest"):
            assert _delta(section, key).status == "unverified", key
        assert report.in_sync is False

    def test_one_sided_probe_failure_is_never_confirmed_drift(self) -> None:
        """The realistic field case: canonical measured, the peer's probe failed.

        This is what actually happens — one box has a broken or absent Python —
        and it used to come out ``critical`` with ``has_real_drift`` set: the
        interpreter read ``removed`` ("canonical has one, this box does not")
        and ``env_kind`` read ``changed`` (``venv`` -> ``unknown``), both at the
        ``versions`` table's ``critical``, both about a box that never looked,
        and neither clearable because these keys get no remediation line. An
        environment rollup pinned at ``critical`` with no apply path is the
        "drift signal rots" failure this module names as its own risk.

        Every inventory key must therefore land on the evidence-gap side, and
        the report's severity must stay ``warning``.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python": "3.13",
                    "python_installed_probe": "measured",
                    "python_installed_scope_kind": "default",
                    "python_installed_env_kind": "venv",
                    "python_installed_interpreter": "3.13",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python": "3.13",
                    "python_installed_probe": "probe_failed",
                    "python_installed_scope_kind": "default",
                    "python_installed_env_kind": "unknown",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "versions")

        for key in (
            "python_installed_probe",
            "python_installed_env_kind",
            "python_installed_interpreter",
            "python_installed_count",
            "python_installed_digest",
        ):
            delta = _delta(section, key)
            assert delta.status == "unverified", key
            assert delta.severity == "warning", key
        # Not in sync — nobody can say these two agree — but NOT critical, and
        # nothing claims the box is missing something it never looked for.
        assert report.in_sync is False
        assert report.severity == "warning"
        assert section.severity == "warning"
        assert [d.status for d in section.deltas if d.status == "removed"] == []

    def test_env_kind_unknown_is_a_sentinel_not_a_third_environment(self) -> None:
        """``unknown`` means "I did not measure", so it is never a ``changed``.

        The runner writes ``env_kind = "unknown"`` on every failure path and
        asserts the biconditional (``env_kind != "unknown"`` iff measured) in
        its own capture test. Reporting ``venv`` -> ``unknown`` as a difference
        would claim the box's environment changed when what changed is whether
        anyone looked — and would do it at ``critical`` on a key no apply can
        set.

        The polarity is deliberately narrow, unlike the probe's: ``venv`` and
        ``not_venv`` are both real observations, so only the one sentinel value
        counts.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_interpreter": "3.13",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python_installed_probe": "python_absent",
                    "python_installed_env_kind": "unknown",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)

        env_kind = _delta(_section(report, "versions"), "python_installed_env_kind")
        assert env_kind.status == "unverified"
        assert env_kind.severity == "warning"

        # ... while a genuine venv/not_venv difference IS a real difference.
        both_measured = devenv_drift.diff_envelopes(
            _envelope(
                {
                    "versions": {
                        "python_installed_probe": "measured",
                        "python_installed_env_kind": "venv",
                    }
                }
            ),
            _envelope(
                {
                    "versions": {
                        "python_installed_probe": "measured",
                        "python_installed_env_kind": "not_venv",
                    }
                }
            ),
        )
        real = _delta(_section(both_measured, "versions"), "python_installed_env_kind")
        assert real.status == "changed"

    def test_mixed_fleet_rollout_does_not_manufacture_drift(self) -> None:
        """A peer whose runner predates the family is UNKNOWN, not missing six keys.

        The rollout window this change exists to serve: canonical captured by
        the new runner, a peer still on the old one. Without a participation
        check all six keys read ``removed`` at ``critical`` on that peer — a
        false claim (it never looked), unclearable (``observation_only``, so no
        remediation line), and pinned to the environment rollup for as long as
        the rollout takes. The sibling ``python_dep_*`` change was harmless on
        arrival because ``derived`` keys drop out of ``in_sync``;
        ``observation_only`` deliberately gives no such protection, so the skew
        is handled here.

        The accepted residual is asserted too: that peer's inventory is UNKNOWN
        rather than drifted, so it blocks nothing until it upgrades.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python": "3.13",
                    "python_installed_probe": "measured",
                    "python_installed_scope_kind": "default",
                    "python_installed_env_kind": "venv",
                    "python_installed_interpreter": "3.13",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope({"versions": {"python": "3.13"}})
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "versions")

        for delta in section.deltas:
            assert delta.key.startswith("python_installed_"), delta.key
            assert delta.status == "unknown", delta.key
            assert delta.severity == "info", delta.key
        # Visible, but not a verdict: an old capture carries no inventory
        # evidence in either direction.
        assert report.in_sync is True
        assert report.severity == "info"

    def test_temporal_diff_keeps_identical_captures_in_sync(self) -> None:
        """Blocking case: the same oracle also answers "did anything change?".

        ``diff_envelopes`` serves the config-history endpoint, where both
        envelopes are captures of ONE machine and ``in_sync`` means "nothing
        changed between them". "Silence is never success" is a claim about
        PARITY: two captures of one box that are byte-identical genuinely are
        unchanged, even when neither measured anything. Applying the parity rule
        there badges every consecutive pair on a box with a broken Python — and
        would do it for ``from_id == to_id``.
        """
        capture = _envelope(
            {
                "versions": {
                    "python_installed_probe": "python_absent",
                    "python_installed_scope_kind": "default",
                    "python_installed_env_kind": "unknown",
                }
            }
        )

        temporal = devenv_drift.diff_envelopes(capture, dict(capture), temporal=True)
        assert temporal.in_sync is True
        assert temporal.sections == []
        assert temporal.severity == "info"

        # The contrast is the point: the SAME pair compared for parity is not
        # in sync, because there two boxes are being called equal on the
        # strength of two identical notes saying nobody looked.
        parity = devenv_drift.diff_envelopes(capture, dict(capture))
        assert parity.in_sync is False

    def test_temporal_diff_still_reports_what_changed(self) -> None:
        """Switching the rules off must not switch the diff off.

        A box whose inventory actually moved between two captures is exactly
        what the history view exists to show, so the ordinary arms still answer
        — including when the box stopped measuring between them.
        """
        before = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_interpreter": "3.13",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        after = _envelope(
            {
                "versions": {
                    "python_installed_probe": "measured",
                    "python_installed_env_kind": "venv",
                    "python_installed_interpreter": "3.13",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(before, after, temporal=True)

        digest = _delta(_section(report, "versions"), "python_installed_digest")
        assert digest.status == "changed"
        assert report.in_sync is False

    def test_history_endpoint_asks_for_the_temporal_reading(self) -> None:
        """The wiring, not just the capability.

        The parity default is the safe one (a caller that forgets the flag gets
        a noisy row, not a false "in sync"), which is exactly why the ONE caller
        that needs the other reading has to be pinned. The endpoint that uses it
        is DB-backed and cannot run in this layer, so the call site is asserted
        directly — a cheap guard on a line whose only other cover is an
        integration test.
        """
        import inspect

        from app.api.v1.endpoints import devenv as devenv_endpoints

        source = inspect.getsource(devenv_endpoints.get_config_history_diff)
        assert "temporal=True" in source

    def test_inventory_key_table_matches_the_policy_prefix(self) -> None:
        """The two modules must agree about what the family contains.

        This is the guard for how the interpreter defect happened: the policy
        module classifies the family by PREFIX (so it absorbed the runner's
        sixth key silently and correctly) while the oracle declares it KEY BY
        KEY (so it absorbed nothing, and the new key fell through to the
        ``removed`` arm at ``critical``). The oracle needs per-key roles and
        cannot use a prefix, so the two representations stay — but they may
        never disagree about membership.
        """
        from app.services import devenv_section_policy as sp

        for key in devenv_drift._INVENTORY_KEY_ROLES:
            assert sp.is_observation_only_key("versions", key) is True, key
        # Every declared key holds at least one known role, so a typo in the
        # table cannot silently produce a key the verdict function ignores.
        known = {
            devenv_drift._ROLE_ATTESTATION,
            devenv_drift._ROLE_MARKER,
            devenv_drift._ROLE_MEASUREMENT,
        }
        for key, roles in devenv_drift._INVENTORY_KEY_ROLES.items():
            assert roles, key
            assert roles <= known, key

    def test_installed_keys_are_never_classified_derived(self) -> None:
        """The load-bearing negative: derived would INVERT this rule.

        A derived key is reported at ``info`` and dropped from ``in_sync``. So
        registering any ``python_installed_*`` key as derived would not merely
        soften this rule, it would restore exactly the failure it exists to
        prevent — an unmeasured box reporting clean. ``_DERIVED_KEY_PREFIXES``
        must keep only ``node_dep_`` and ``python_dep_``.
        """
        from app.services import devenv_section_policy as sp

        installed = {
            "python_installed_probe": "python_absent",
            "python_installed_scope_kind": "default",
            "python_installed_env_kind": "venv",
            "python_installed_interpreter": "3.13",
            "python_installed_count": "214",
            "python_installed_digest": "sha256:abc123",
        }
        for key in installed:
            assert sp.is_derived_key("versions", key) is False, key
        assert sp.derived_keys_map({"versions": installed}) == {"versions": []}
        assert sp._DERIVED_KEY_PREFIXES == {"versions": ("node_dep_", "python_dep_")}

        # And on the drift path, which is where the classification is spent.
        report = devenv_drift.diff_envelopes(
            _envelope({"versions": dict(installed)}),
            _envelope({"versions": dict(installed)}),
        )
        assert (
            _delta(_section(report, "versions"), "python_installed_probe").derived
            is False
        )

    def test_installed_keys_are_observation_only_not_apply_actions(self) -> None:
        """Measured box state, but nothing an apply can SET.

        The mirror image of the rule above, and the reason it needs a second
        flag rather than ``derived``. ``versions`` is an ``applyable`` section
        and web's remediation builder allow-lists ``changed``/``removed``
        deltas, skipping only ``derived`` ones — so an unflagged
        ``python_installed_digest`` difference becomes the instruction "set
        python_installed_digest to sha256:abc123", which nobody can carry out.
        The box converges by installing packages; the digest follows.

        ``derived=False`` is asserted alongside because the two flags must not
        collapse: derived would ALSO drop these keys out of ``in_sync``, which
        is the failure the whole inventory capture exists to remove.
        """
        canonical = _envelope(
            {
                "versions": {
                    "python": "3.13",
                    "python_installed_probe": "measured",
                    "python_installed_count": "214",
                    "python_installed_digest": "sha256:abc123",
                }
            }
        )
        actual = _envelope(
            {
                "versions": {
                    "python": "3.13",
                    "python_installed_probe": "measured",
                    "python_installed_count": "197",
                    "python_installed_digest": "sha256:def456",
                }
            }
        )
        report = devenv_drift.diff_envelopes(canonical, actual)
        section = _section(report, "versions")

        for key in ("python_installed_count", "python_installed_digest"):
            delta = _delta(section, key)
            assert delta.observation_only is True, key
            # Still full drift: visible, counted, at the section's severity.
            assert delta.derived is False, key
            assert delta.status == "changed", key
            assert delta.severity == "critical", key
        assert report.in_sync is False

    def test_ordinary_keys_are_not_observation_only(self) -> None:
        """The flag is scoped, so it cannot quietly empty a remediation plan.

        An observation-only key is REMOVED from the apply plan, so an
        over-broad rule here does not fail loudly — it silently stops offering
        remediations that were correct. Hence the negative cases and the
        section scoping, exactly as for the derived-key prefixes.
        """
        from app.services import devenv_section_policy as sp

        # Every key the capture emits, verified rather than assumed — the
        # prefix rule is supposed to cover a key added by a later runner round
        # with no server change, and ``python_installed_interpreter`` is the
        # first key to actually test that claim.
        for key in (
            "python_installed_probe",
            "python_installed_scope_kind",
            "python_installed_env_kind",
            "python_installed_interpreter",
            "python_installed_count",
            "python_installed_digest",
        ):
            assert sp.is_observation_only_key("versions", key) is True, key
        assert sp.is_observation_only_key("versions", "python") is False
        assert sp.is_observation_only_key("versions", "python_dep_requests") is False
        assert sp.is_observation_only_key("versions", "node") is False
        # Section-scoped: registered under ``versions`` only.
        assert (
            sp.is_observation_only_key("services", "python_installed_digest") is False
        )

        canonical = _envelope({"versions": {"python": "3.13"}})
        actual = _envelope({"versions": {"python": "3.12"}})
        report = devenv_drift.diff_envelopes(canonical, actual)
        assert _delta(_section(report, "versions"), "python").observation_only is False


class TestConfigEnvelopeUnknownKeys:
    """:class:`ConfigEnvelope` — the ``unknown_keys`` wire field + persistence."""

    def test_absent_stays_none_and_is_omitted_from_stored_config(self) -> None:
        """An older runner's push leaves the persisted bytes exactly as before."""
        env = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={"versions": {"python": "3.12"}},
        )
        assert env.unknown_keys is None
        assert "unknown_keys" not in env.to_stored_config()

    def test_explicit_empty_is_preserved_and_persisted(self) -> None:
        """``{}`` ("everything was measured") must survive as distinct from absent."""
        env = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={"versions": {"python": "3.12"}},
            unknown_keys={},
        )
        assert env.unknown_keys == {}
        assert env.to_stored_config()["unknown_keys"] == {}

    def test_populated_round_trips_as_a_sibling_of_sections(self) -> None:
        """The stored shape mirrors the runner's wire shape."""
        env = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={"versions": {}},
            unknown_keys={"versions": ["rustc", "python"]},
        )
        stored = env.to_stored_config()
        assert set(stored) == {
            "schema_version",
            "captured_at",
            "sections",
            "unknown_keys",
        }
        # Deduped + sorted so list ORDER alone cannot append a history row.
        assert stored["unknown_keys"] == {"versions": ["python", "rustc"]}

    def test_duplicates_are_deduped_and_sorted(self) -> None:
        """Two captures naming the same keys in any order normalize identically."""
        a = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={},
            unknown_keys={"versions": ["rustc", "python", "rustc"]},
        )
        b = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={},
            unknown_keys={"versions": ["python", "rustc"]},
        )
        assert a.unknown_keys == b.unknown_keys == {"versions": ["python", "rustc"]}

    def test_non_list_value_rejected(self) -> None:
        """A bare string is not a key LIST — reject rather than iterate its chars."""
        with pytest.raises(ValidationError):
            ConfigEnvelope(
                captured_at=datetime.now(UTC),
                sections={},
                unknown_keys={"versions": "python"},
            )

    def test_non_string_key_entry_rejected(self) -> None:
        """Entries must be key NAMES."""
        with pytest.raises(ValidationError):
            ConfigEnvelope(
                captured_at=datetime.now(UTC),
                sections={},
                unknown_keys={"versions": [1, 2]},
            )

    def test_non_mapping_rejected(self) -> None:
        """The field is ``section -> [key, ...]``, not a bare list."""
        with pytest.raises(ValidationError):
            ConfigEnvelope(
                captured_at=datetime.now(UTC),
                sections={},
                unknown_keys=["python"],
            )


class TestConfigEnvelopeBackstop:
    """:class:`ConfigEnvelope` — secret backstop + nesting rejection."""

    def test_env_contract_secret_value_coerced_to_present(self) -> None:
        """A secret env_contract value is stored as "present", not the raw."""
        secret = "postgres://u:secretpw@h/db"
        env = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={"env_contract": {"DATABASE_URL": secret}},
        )
        stored = env.sections["env_contract"]["DATABASE_URL"]
        assert stored == "present"
        assert "secretpw" not in stored
        assert secret not in str(env.sections)

    def test_env_contract_empty_value_is_absent(self) -> None:
        """An empty env_contract value is stored as "absent"."""
        env = ConfigEnvelope(
            captured_at=datetime.now(UTC),
            sections={"env_contract": {"MISSING": ""}},
        )
        assert env.sections["env_contract"]["MISSING"] == "absent"

    def test_nested_section_value_rejected(self) -> None:
        """A nested (non-string) section value raises ValidationError."""
        with pytest.raises(ValidationError):
            ConfigEnvelope(
                captured_at=datetime.now(UTC),
                sections={"services": {"x": {"nested": 1}}},
            )

    def test_list_section_value_rejected(self) -> None:
        """A list section value raises ValidationError."""
        with pytest.raises(ValidationError):
            ConfigEnvelope(
                captured_at=datetime.now(UTC),
                sections={"services": {"x": [1, 2, 3]}},
            )


class TestMachineKeyCrud:
    """:mod:`devenv_machine_crud` — machine-key generation."""

    def test_key_prefix_hash_shape(self) -> None:
        """Generated key: mk_ prefix, sha256 hex hash, non-secret prefix."""
        plaintext, key_hash, key_prefix = devenv_machine_crud.generate_machine_key()

        assert plaintext.startswith("mk_")
        # Hash is the sha256 hex of the FULL plaintext key.
        assert key_hash == devenv_machine_crud.hash_machine_key(plaintext)
        assert len(key_hash) == 64
        assert all(c in "0123456789abcdef" for c in key_hash)
        # Prefix is a non-secret display prefix — a leading slice of the key,
        # never the hash, and short enough that it can't reveal the secret.
        assert plaintext.startswith(key_prefix)
        assert key_prefix.startswith("mk_")
        assert key_prefix != plaintext
        assert key_prefix != key_hash
        assert len(key_prefix) == devenv_machine_crud.MACHINE_KEY_PREFIX_LEN

    def test_two_generations_differ(self) -> None:
        """Two generations yield distinct keys + hashes."""
        a_plain, a_hash, _ = devenv_machine_crud.generate_machine_key()
        b_plain, b_hash, _ = devenv_machine_crud.generate_machine_key()
        assert a_plain != b_plain
        assert a_hash != b_hash

    def test_enrollment_code_alphabet(self) -> None:
        """Enrollment codes are drawn from the unambiguous alphabet."""
        for _ in range(50):
            code = devenv_machine_crud.generate_enrollment_code()
            assert len(code) == devenv_machine_crud.ENROLLMENT_CODE_LENGTH
            for ch in code:
                assert ch in devenv_machine_crud.ENROLLMENT_CODE_ALPHABET
            assert "0" not in code and "O" not in code
            assert "1" not in code and "I" not in code


class TestContentHash:
    """:func:`app.repositories.devenv.compute_content_hash` — canonical JSON."""

    def test_key_order_does_not_change_hash(self) -> None:
        """The same envelope with different dict key order hashes identically."""
        from app.repositories.devenv import compute_content_hash

        a = {
            "schema_version": 1,
            "sections": {
                "services": {"redis": "6379", "pg": "5432"},
                "versions": {"python": "3.12"},
            },
        }
        b = {
            "sections": {
                "versions": {"python": "3.12"},
                "services": {"pg": "5432", "redis": "6379"},
            },
            "schema_version": 1,
        }
        assert compute_content_hash(a) == compute_content_hash(b)
        # Shape sanity: sha256 hex.
        digest = compute_content_hash(a)
        assert len(digest) == 64
        assert all(c in "0123456789abcdef" for c in digest)

    def test_captured_at_excluded_from_hash(self) -> None:
        """A re-capture of identical content dedups despite a moved timestamp."""
        from app.repositories.devenv import compute_content_hash

        sections = {"services": {"redis": "6379"}}
        early = {
            "schema_version": 1,
            "captured_at": "2026-06-21T00:00:00Z",
            "sections": sections,
        }
        late = {
            "schema_version": 1,
            "captured_at": "2026-06-21T00:15:00Z",
            "sections": sections,
        }
        assert compute_content_hash(early) == compute_content_hash(late)

    def test_content_change_changes_hash(self) -> None:
        """A changed section value produces a different hash."""
        from app.repositories.devenv import compute_content_hash

        a = {"schema_version": 1, "sections": {"services": {"redis": "6379"}}}
        b = {"schema_version": 1, "sections": {"services": {"redis": "6380"}}}
        assert compute_content_hash(a) != compute_content_hash(b)


class TestSectionPolicy:
    """:mod:`app.services.devenv_section_policy` — per-section apply policy."""

    def test_known_sections(self) -> None:
        """versions/services apply; env_contract secret; db_schema destructive."""
        from app.services import devenv_section_policy as sp

        assert sp.policy_for("versions") == "applyable"
        assert sp.policy_for("services") == "applyable"
        assert sp.policy_for("env_contract") == "secret_report_only"
        assert sp.policy_for("db_schema") == "destructive_confirm"
        assert sp.policy_for("claude_accounts") == "report_only"

    def test_unknown_section_defaults_report_only(self) -> None:
        """An unrecognized section is conservatively report_only."""
        from app.services import devenv_section_policy as sp

        assert sp.policy_for("something_new") == "report_only"

    def test_repos_is_report_only_until_the_apply_module_exists(self) -> None:
        """``repos`` must not be applyable before the runner can apply it.

        The runner's apply driver returns ``Unsupported`` for an applyable
        section with no module, while its plan renderer simultaneously reports
        "N change(s) are in applyable sections - re-run with --confirm". Marking
        ``repos`` applyable before ``env_agent/apply_repos.rs`` ships therefore
        makes the box advertise an apply it cannot perform. Flip this — and this
        test — in the same change that adds the module.
        """
        from app.services import devenv_section_policy as sp

        assert sp.policy_for("repos") == "report_only"

    def test_harness_is_report_only_by_design(self) -> None:
        """``harness`` is registered ``report_only`` explicitly (plan D3).

        The value coincides with the default, and that is the point of pinning
        it: an unregistered section is indistinguishable from a forgotten one.
        There is no apply module for the harness on purpose — remediating the
        plan-corpus invariant means replacing a real ``plans`` directory, which
        is destructive and stays a deliberate session.
        """
        from app.services import devenv_section_policy as sp

        assert "harness" in sp._SECTION_POLICY
        assert sp.policy_for("harness") == "report_only"

    def test_policy_map(self) -> None:
        """policy_map returns section -> policy for the given names."""
        from app.services import devenv_section_policy as sp

        m = sp.policy_map(["versions", "db_schema", "zzz"])
        assert m == {
            "versions": "applyable",
            "db_schema": "destructive_confirm",
            "zzz": "report_only",
        }


class TestDerivedKeys:
    """:mod:`app.services.devenv_section_policy` — per-KEY derived refinement."""

    def test_versions_repo_derived_keys(self) -> None:
        """Every repo-derived versions key is classified derived, incl. node_dep_*."""
        from app.services import devenv_section_policy as sp

        derived = sp.derived_keys_map(
            {
                "versions": {
                    "runner_crate_version": "0.1.0",
                    "node_package_version": "1.2.3",
                    "node_package_name": "qontinui-runner",
                    "python_constraint": ">=3.12",
                    "tauri": "2.0.0",
                    "node_dep_react": "19.0.0",
                }
            }
        )
        assert sorted(derived["versions"]) == [
            "node_dep_react",
            "node_package_name",
            "node_package_version",
            "python_constraint",
            "runner_crate_version",
            "tauri",
        ]

    def test_python_dep_prefix_is_derived(self) -> None:
        """``python_dep_*`` is repo-derived, and ONLY that exact prefix is.

        The stored value is the DECLARED CONSTRAINT out of a committed
        manifest, not an installed version, so — like ``node_dep_*`` — it
        converges by pulling the repo and can never be an apply action.
        Registering the
        prefix here is a PREREQUISITE for the runner emitting the keys:
        ``is_derived_key`` answers False for an unrecognized prefix, so an
        unregistered ``python_dep_*`` would silently become actionable drift in
        the ``applyable`` ``versions`` section on every box.

        The negative cases are what prove the classification is keyed on the
        prefix rather than being vacuously true for anything Python-ish.
        """
        from app.services import devenv_section_policy as sp

        assert sp.is_derived_key("versions", "python_dep_requests") is True
        assert sp.is_derived_key("versions", "python_dep_pydantic") is True
        # A near-miss key that was never registered stays NOT derived.
        assert sp.is_derived_key("versions", "python_pkg_requests") is False
        assert sp.is_derived_key("versions", "pythondep_requests") is False
        # Machine facts in the same section are untouched by the prefix rule.
        assert sp.is_derived_key("versions", "python") is False
        # Section-scoped: the prefix is registered under ``versions`` only.
        assert sp.is_derived_key("services", "python_dep_requests") is False
        derived = sp.derived_keys_map(
            {
                "versions": {
                    "python": "3.13",
                    "python_dep_requests": "2.32.3",
                    "python_pkg_requests": "2.32.3",
                }
            }
        )
        assert derived == {"versions": ["python_dep_requests"]}

    def test_probe_scope_kind_is_derived(self) -> None:
        """Capture provenance is reported but is never an apply action.

        ``probe_scope_kind`` records WHICH scope the node/python/rustc probes
        ran in. No version manager can install a scope, so it must never be
        counted as actionable drift — but it must still be REPORTED, because a
        runner uses it to decide whether canonical's toolchain numbers are
        comparable with its own at all.
        """
        from app.services import devenv_section_policy as sp

        assert sp.is_derived_key("versions", "probe_scope_kind") is True
        derived = sp.derived_keys_map(
            {"versions": {"node": "22.1.0", "probe_scope_kind": "default"}}
        )
        assert derived == {"versions": ["probe_scope_kind"]}
        # Scoped to `versions` — it is not a blanket key name.
        assert sp.is_derived_key("services", "probe_scope_kind") is False

    def test_repos_scope_kind_is_derived(self) -> None:
        """The repos section's provenance key is reported, never applied.

        ``repos_scope_kind`` names WHICH KIND of workspace-root resolution the
        repo observations were taken under. No clone can install a scope, so it
        must never be counted as actionable drift — but it must still be
        REPORTED, because two boxes that resolved different kinds did not
        enumerate the same concept and their repo lists are not comparable.
        """
        from app.services import devenv_section_policy as sp

        assert sp.is_derived_key("repos", "repos_scope_kind") is True
        derived = sp.derived_keys_map(
            {
                "repos": {
                    "repo_qontinui_qontinui-runner": "https://github.com/qontinui/qontinui-runner",
                    "repos_scope_kind": "discovered",
                }
            }
        )
        assert derived == {"repos": ["repos_scope_kind"]}

    def test_derived_keys_do_not_leak_across_sections(self) -> None:
        """``_DERIVED_KEYS`` is section-keyed and must stay that way.

        ``is_derived_key`` answers False for an unrecognized key (its
        conservative default), so registering a provenance key under one section
        does NOT cover a same-named key in another. Getting this wrong is silent:
        an unregistered provenance key simply keeps its section policy and gets
        counted as an actionable apply action.
        """
        from app.services import devenv_section_policy as sp

        # Each provenance key is derived in its OWN section only.
        assert sp.is_derived_key("versions", "probe_scope_kind") is True
        assert sp.is_derived_key("repos", "probe_scope_kind") is False
        assert sp.is_derived_key("repos", "repos_scope_kind") is True
        assert sp.is_derived_key("versions", "repos_scope_kind") is False
        # A real repo key is never derived — cloning IS the apply action.
        assert sp.is_derived_key("repos", "repo_qontinui_qontinui-stack") is False

    def test_machine_facts_are_not_derived(self) -> None:
        """node/python/rustc are shelled machine facts — they stay applyable."""
        from app.services import devenv_section_policy as sp

        derived = sp.derived_keys_map(
            {"versions": {"node": "22.1.0", "python": "3.13", "rustc": "1.84.0"}}
        )
        assert derived == {"versions": []}

    def test_other_sections_have_no_derived_keys(self) -> None:
        """services/env_contract/db_schema classify to empty lists."""
        from app.services import devenv_section_policy as sp

        derived = sp.derived_keys_map(
            {
                "services": {"redis": "6379"},
                "env_contract": {"DATABASE_URL": "present"},
                "db_schema": {"alembic_head": "abc123"},
            }
        )
        assert derived == {"services": [], "env_contract": [], "db_schema": []}

    def test_unknown_key_is_not_derived(self) -> None:
        """Conservative default: an unrecognized key keeps its section policy."""
        from app.services import devenv_section_policy as sp

        assert sp.is_derived_key("versions", "something_new") is False
        assert sp.is_derived_key("services", "runner_crate_version") is False
        assert sp.derived_keys_map({"versions": {"something_new": "x"}}) == {
            "versions": []
        }

    def test_response_is_valid_without_derived_keys(self) -> None:
        """Additive: a response built without the field still validates (empty)."""
        from uuid import uuid4

        from app.schemas.devenv import CanonicalConfigResponse

        r = CanonicalConfigResponse(
            environment_id=uuid4(),
            sections={"versions": {"python": "3.13"}},
            section_policy={"versions": "applyable"},
        )
        assert r.derived_keys == {}


# ---------------------------------------------------------------------------
# Layer 1 helpers
# ---------------------------------------------------------------------------


def _section(report, name):
    """Return the SectionDrift for ``name`` (asserts it exists)."""
    for sec in report.sections:
        if sec.section == name:
            return sec
    raise AssertionError(f"section {name!r} not in report: {report.sections}")


def _delta(section, key):
    """Return the KeyDelta for ``key`` within a section (asserts it exists)."""
    for delta in section.deltas:
        if delta.key == key:
            return delta
    raise AssertionError(f"key {key!r} not in section {section.section!r}")


# ===========================================================================
# Layer 2 — full HTTP integration (real DB, auth overridden)
# ===========================================================================


def _build_app(*, db_session: AsyncSession, user) -> FastAPI:
    """Build a FastAPI app mounting the devenv routers with overridden deps.

    Overrides ``get_async_db`` → the shared test session and
    ``get_current_active_user_async`` → the real ``test_user`` row (needed
    because ``devenv.*.owner_user_id`` FKs ``auth.users.id``).
    """
    from app.api.deps import (
        current_active_user_optional,
        get_async_db,
        get_current_active_user_async,
    )
    from app.api.v1.endpoints.devenv import router as devenv_router
    from app.api.v1.endpoints.devenv_agent import router as agent_router

    app = FastAPI()

    if user is not None:
        app.dependency_overrides[get_current_active_user_async] = lambda: user
        # The CI-node routes resolve their caller through
        # ``get_audit_actor_principal``, whose operator arm reads this one.
        app.dependency_overrides[current_active_user_optional] = lambda: user

    async def _db_override():
        yield db_session

    app.dependency_overrides[get_async_db] = _db_override
    app.include_router(devenv_router, prefix=API_PREFIX)
    app.include_router(agent_router, prefix=API_PREFIX)
    return app


def _client(app: FastAPI) -> httpx.AsyncClient:
    """An in-process ``httpx.AsyncClient`` against ``app``."""
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(transport=transport, base_url="http://test")


async def _mk_coord_device(db: AsyncSession, *, user_id, hostname: str = "box") -> str:
    """A ``coord.devices`` row PAIRED TO ``user_id``; returns its id as a str.

    ``POST /machines/dispatch-enroll`` authorizes on exactly this row, so every
    dispatch test has to own its target. A test that skipped this and passed a
    bare ``uuid4()`` would now assert a 404 while believing it asserted a
    dispatch.
    """
    from app.models.device import Device

    device = Device(
        device_id=uuid4(),
        user_id=user_id,
        name=hostname,
        hostname=hostname,
        state="healthy",
        capability_user_paired=True,
        paired_at=datetime.now(UTC),
    )
    db.add(device)
    await db.flush()
    return str(device.device_id)


# The credential a caller presents. The browser sends it as the ``access_token``
# COOKIE and never as an ``Authorization`` header, so a route that reads only
# the header forwards coord nothing at all — see ``TestCallerTokenForwarding``.
_CALLER_TOKEN = "caller-session-token"


def _cookie_client(app: FastAPI, token: str = _CALLER_TOKEN) -> httpx.AsyncClient:
    """A client carrying the session as the ``access_token`` cookie ONLY.

    This is the real browser shape: no ``Authorization`` header anywhere.
    """
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(
        transport=transport,
        base_url="http://test",
        cookies={"access_token": token},
    )


def _bearer_client(app: FastAPI, token: str = _CALLER_TOKEN) -> httpx.AsyncClient:
    """A client carrying the session as an ``Authorization: Bearer`` header ONLY."""
    transport = httpx.ASGITransport(app=app)
    return httpx.AsyncClient(
        transport=transport,
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    )


def _config_body(sections: dict, *, unknown_keys: dict | None = None) -> dict:
    """A ConfigEnvelope request body (agent push).

    ``unknown_keys`` is omitted when ``None`` — the body an agent predating the
    field sends.
    """
    body: dict = {
        "schema_version": 1,
        "captured_at": "2026-06-21T12:00:00Z",
        "sections": sections,
    }
    if unknown_keys is not None:
        body["unknown_keys"] = unknown_keys
    return body


@pytest_asyncio.fixture()
async def second_user(async_db_session: AsyncSession):
    """A second real user row, for cross-owner isolation tests."""
    from app.models.user import User

    user = User(
        email=f"other_{uuid4()}@example.com",
        username=f"other_{uuid4().hex[:8]}",
        full_name="Other User",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


@pytest_asyncio.fixture()
async def third_user(async_db_session: AsyncSession):
    """A third real user row — the org NON-member in sharing tests."""
    from app.models.user import User

    user = User(
        email=f"third_{uuid4()}@example.com",
        username=f"third_{uuid4().hex[:8]}",
        full_name="Third User",
        is_active=True,
        is_verified=True,
    )
    async_db_session.add(user)
    await async_db_session.commit()
    await async_db_session.refresh(user)
    return user


class TestDevenvEndToEnd:
    """The enroll → push → canonical → drift flow against real Postgres."""

    @pytest.mark.asyncio
    async def test_full_flow(self, async_db_session: AsyncSession, test_user) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)

        async with _client(app) as client:
            # 1. Create application + environment + two machines.
            r = await client.post(
                f"{API_PREFIX}/applications",
                json={"name": "App", "slug": "app", "description": None},
            )
            assert r.status_code == 201, r.text

            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "Prod", "description": None},
            )
            assert r.status_code == 201, r.text
            env_id = r.json()["id"]

            r = await client.post(f"{API_PREFIX}/machines", json={"name": "machine-a"})
            assert r.status_code == 201, r.text
            body_a = r.json()
            machine_a_id = body_a["id"]
            code_a = body_a["enrollment_code"]
            # The one-time code must be present + key material never exposed.
            assert code_a and "machine_key" not in body_a
            assert "key_hash" not in body_a

            r = await client.post(f"{API_PREFIX}/machines", json={"name": "machine-b"})
            assert r.status_code == 201, r.text
            body_b = r.json()
            machine_b_id = body_b["id"]
            code_b = body_b["enrollment_code"]

            assert code_a != code_b

            # 2. Enroll both machines (no user auth needed for enroll).
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code_a, "machine_id": machine_a_id},
            )
            assert r.status_code == 200, r.text
            enroll_a = r.json()
            key_a = enroll_a["machine_key"]
            assert key_a.startswith("mk_")
            assert enroll_a["machine_id"] == machine_a_id
            # Exactly one environment exists → agent gets it bound.
            assert enroll_a["environment_id"] == env_id

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code_b, "machine_id": machine_b_id},
            )
            assert r.status_code == 200, r.text
            key_b = r.json()["machine_key"]
            assert key_b != key_a

            # 3. Push DIFFERENT config for A and B via X-Machine-Key.
            #    A is the intended canonical; B drifts on db_schema + is
            #    missing a key A has; both include a secret env_contract.
            secret = "postgres://user:topsecret@db/app"
            config_a = _config_body(
                {
                    "db_schema": {"alembic_head": "rev_new"},
                    "services": {"redis": "6379"},
                    "env_contract": {"DATABASE_URL": secret, "API_KEY": "abc123"},
                }
            )
            config_b = _config_body(
                {
                    "db_schema": {"alembic_head": "rev_old"},
                    # NOTE: no "services" section → A's services.redis is removed.
                    "env_contract": {"DATABASE_URL": secret},
                }
            )

            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=config_a,
                headers={"X-Machine-Key": key_a},
            )
            assert r.status_code == 200, r.text
            assert r.json()["ok"] is True

            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=config_b,
                headers={"X-Machine-Key": key_b},
            )
            assert r.status_code == 200, r.text

            # 3b. Secret backstop: drift BEFORE canonical is undefined (422),
            #     so verify the persisted value directly is "present".
            from app.repositories.devenv import config_repo

            row_a = await config_repo.get(
                async_db_session,
                environment_id=UUID(env_id),
                machine_id=UUID(machine_a_id),
            )
            assert row_a is not None
            assert row_a.config["sections"]["env_contract"]["DATABASE_URL"] == "present"
            assert "topsecret" not in str(row_a.config)

            # 4. Set canonical to A.
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": machine_a_id},
            )
            assert r.status_code == 200, r.text
            assert r.json()["canonical_machine_id"] == machine_a_id

            # 5. Environment drift — B should appear with non-empty deltas,
            #    the db_schema change flagged critical, overall critical, and
            #    the secret never leaked.
            r = await client.get(f"{API_PREFIX}/environments/{env_id}/drift")
            assert r.status_code == 200, r.text
            drift = r.json()
            assert drift["severity"] == "critical"
            assert drift["in_sync"] is False
            assert drift["canonical_machine_id"] == machine_a_id

            # Only the non-canonical machine (B) is reported.
            reports = drift["reports"]
            assert len(reports) == 1
            report_b = reports[0]
            assert report_b["machine_id"] == machine_b_id
            assert report_b["sections"]  # non-empty deltas

            db_schema = _find_section(report_b, "db_schema")
            head_delta = _find_delta(db_schema, "alembic_head")
            assert head_delta["status"] == "changed"
            assert head_delta["severity"] == "critical"
            assert head_delta["expected"] == "rev_new"
            assert head_delta["actual"] == "rev_old"

            # A's services.redis is removed on B → critical.
            services = _find_section(report_b, "services")
            redis_delta = _find_delta(services, "redis")
            assert redis_delta["status"] == "removed"
            assert redis_delta["severity"] == "critical"

            # Secret backstop holds across the wire: env_contract shows the
            # API_KEY that A has but B lacks as a removed "present" value —
            # never the raw secret.
            env_contract = _find_section(report_b, "env_contract")
            api_key_delta = _find_delta(env_contract, "API_KEY")
            assert api_key_delta["status"] == "removed"
            assert api_key_delta["expected"] == "present"
            assert "abc123" not in r.text
            assert "topsecret" not in r.text

            # 5b. Single-machine drift for B returns B's full report.
            r = await client.get(
                f"{API_PREFIX}/environments/{env_id}/drift/{machine_b_id}"
            )
            assert r.status_code == 200, r.text
            single = r.json()
            assert single["machine_id"] == machine_b_id
            assert single["severity"] == "critical"
            assert single["in_sync"] is False
            assert single["has_config"] is True

            # 5c. Single-machine drift for A vs itself (canonical) → in sync.
            r = await client.get(
                f"{API_PREFIX}/environments/{env_id}/drift/{machine_a_id}"
            )
            assert r.status_code == 200, r.text
            assert r.json()["in_sync"] is True

    @pytest.mark.asyncio
    async def test_drift_requires_canonical(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Drift with no canonical machine set → 422."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "NoCanon", "description": None},
            )
            assert r.status_code == 201, r.text
            env_id = r.json()["id"]

            r = await client.get(f"{API_PREFIX}/environments/{env_id}/drift")
            assert r.status_code == 422, r.text
            assert r.json()["detail"]["code"] == "no_canonical_machine"

    @pytest.mark.asyncio
    async def test_set_canonical_requires_config(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Setting canonical to a machine with no config → 409."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "EnvX", "description": None},
            )
            env_id = r.json()["id"]
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": "no-config-machine"}
            )
            machine_id = r.json()["id"]

            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": machine_id},
            )
            assert r.status_code == 409, r.text
            assert r.json()["detail"]["code"] == "machine_has_no_config"

    @pytest.mark.asyncio
    async def test_invalid_machine_key_rejected(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Agent config push with a bad/missing key → 401."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "EnvAuth", "description": None},
            )
            env_id = r.json()["id"]

            # Malformed (no mk_ prefix).
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"services": {"a": "1"}}),
                headers={"X-Machine-Key": "not-a-real-key"},
            )
            assert r.status_code == 401, r.text

            # Well-formed prefix but unknown key.
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"services": {"a": "1"}}),
                headers={"X-Machine-Key": "mk_" + "x" * 40},
            )
            assert r.status_code == 401, r.text

    @pytest.mark.asyncio
    async def test_revoked_machine_rejected(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """A revoked machine's key is rejected on agent calls → 403/401."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "EnvRevoke", "description": None},
            )
            env_id = r.json()["id"]
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "revoke-me"})
            body = r.json()
            machine_id = body["id"]
            code = body["enrollment_code"]

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "machine_id": machine_id},
            )
            key = r.json()["machine_key"]

            # Revoke it.
            r = await client.post(f"{API_PREFIX}/machines/{machine_id}/revoke")
            assert r.status_code == 200, r.text
            assert r.json()["revoked"] is True

            # The key no longer authenticates. revoke_machine() clears the
            # key_hash, so the lookup misses entirely → 401 (revoked machines
            # whose hash survived would be 403; either way: not authorized).
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"services": {"a": "1"}}),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code in (401, 403), r.text

    @pytest.mark.asyncio
    async def test_enroll_machine_id_mismatch(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Enrolling with a mismatched machine_id → 409."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "bind-check"})
            code = r.json()["enrollment_code"]

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={
                    "enrollment_code": code,
                    "machine_id": str(uuid4()),  # wrong machine
                },
            )
            assert r.status_code == 409, r.text
            assert r.json()["detail"]["code"] == "machine_id_mismatch"

    @pytest.mark.asyncio
    async def test_enroll_persists_coord_device_id(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Enrolling with a coord_device_id persists the P3 coord bridge."""
        app = _build_app(db_session=async_db_session, user=test_user)
        coord_device_id = str(uuid4())
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": "coord-bridged"}
            )
            assert r.status_code == 201, r.text
            body = r.json()
            machine_id = body["id"]
            # Unbridged at create.
            assert body["coord_device_id"] is None

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={
                    "enrollment_code": body["enrollment_code"],
                    "machine_id": machine_id,
                    "coord_device_id": coord_device_id,
                },
            )
            assert r.status_code == 200, r.text

            # The owner read surface exposes the persisted bridge.
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}")
            assert r.status_code == 200, r.text
            assert r.json()["coord_device_id"] == coord_device_id

    @pytest.mark.asyncio
    async def test_cross_owner_isolation(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A second user cannot see the first user's environment → 404."""
        # User 1 creates an environment.
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "PrivateEnv", "description": None},
            )
            assert r.status_code == 201, r.text
            env_id = r.json()["id"]

        # User 2 (same DB session, different identity) cannot read it.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"


# ---------------------------------------------------------------------------
# Layer 2 helpers (operate on JSON dicts, not pydantic models)
# ---------------------------------------------------------------------------


def _find_section(report: dict, name: str) -> dict:
    """Return the section dict named ``name`` from a JSON drift report."""
    for sec in report["sections"]:
        if sec["section"] == name:
            return sec
    raise AssertionError(f"section {name!r} not in report sections")


def _find_delta(section: dict, key: str) -> dict:
    """Return the delta dict for ``key`` within a JSON section."""
    for delta in section["deltas"]:
        if delta["key"] == key:
            return delta
    raise AssertionError(f"key {key!r} not in section {section['section']!r}")


class TestDevenvMachineEnvBinding:
    """Phase 2 P1 — explicit machine→environment binding."""

    @pytest.mark.asyncio
    async def test_create_machine_with_environment_binds(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "env-1", "description": None},
            )
            env_id = r.json()["id"]

            r = await client.post(
                f"{API_PREFIX}/machines",
                json={"name": "bound-machine", "environment_id": env_id},
            )
            assert r.status_code == 201, r.text
            assert r.json()["environment_id"] == env_id

    @pytest.mark.asyncio
    async def test_create_machine_with_foreign_environment_404(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines",
                json={"name": "m", "environment_id": str(uuid4())},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_set_machine_environment_rebind_and_unbind(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "env-a", "description": None},
            )
            env_id = r.json()["id"]
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "rebind-me"})
            machine_id = r.json()["id"]
            assert r.json()["environment_id"] is None

            # Bind.
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/environment",
                json={"environment_id": env_id},
            )
            assert r.status_code == 200, r.text
            assert r.json()["environment_id"] == env_id

            # Unbind (null).
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/environment",
                json={"environment_id": None},
            )
            assert r.status_code == 200, r.text
            assert r.json()["environment_id"] is None

    @pytest.mark.asyncio
    async def test_enroll_honors_explicit_binding_over_multi_env(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """With MULTIPLE environments the v1 auto-bind returns None; an
        explicit binding must still resolve deterministically at enroll."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "env-1", "description": None},
            )
            assert r.status_code == 201, r.text
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "env-2", "description": None},
            )
            env2_id = r.json()["id"]

            r = await client.post(
                f"{API_PREFIX}/machines",
                json={"name": "explicit", "environment_id": env2_id},
            )
            machine_id = r.json()["id"]
            code = r.json()["enrollment_code"]

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "machine_id": machine_id},
            )
            assert r.status_code == 200, r.text
            # Two envs exist, so the v1 heuristic would bind None — the explicit
            # binding wins.
            assert r.json()["environment_id"] == env2_id


class TestDispatchEnroll:
    """Phase 3 — POST /machines/dispatch-enroll creates a machine, binds it to
    the chosen coord device, and dispatches an enroll directive via coord."""

    @pytest.mark.asyncio
    async def test_dispatch_success(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            captured["path"] = path
            captured["body"] = json_body
            captured["headers"] = headers
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        # Cookie-only, the browser shape — the credential must still reach coord.
        async with _cookie_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "dispatch-me", "target_device_id": device_id},
            )
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["dispatched"] is True
        machine = body["machine"]
        # Machine created with a one-time code, bound to the chosen device.
        assert machine["enrollment_code"]
        assert machine["coord_device_id"] == device_id
        assert "machine_key" not in machine and "key_hash" not in machine
        # Coord received the correct directive.
        assert captured["path"] == "/devenv/enroll-dispatch"
        assert captured["body"]["target_device_id"] == device_id
        assert captured["body"]["enrollment_code"] == machine["enrollment_code"]
        assert captured["body"]["machine_id"] == machine["id"]
        assert machine["enrollment_origin"] == "dispatched"
        # ...with the caller's credential, or coord answers 401 and this route
        # reports that refusal inside a 200 body nobody reads.
        assert captured["headers"] == {"Authorization": f"Bearer {_CALLER_TOKEN}"}

    @pytest.mark.asyncio
    async def test_dashboard_created_machine_is_stamped_manual(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The other existing writer stamps its own origin.

        Both writers stamp at creation so every row created from devenv_09
        onward has honest provenance; only rows that PREDATE the column carry
        NULL, which must read as "unknown" rather than being backfilled with a
        guess.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": "manual-origin-box"}
            )
        assert r.status_code == 201, r.text
        assert r.json()["enrollment_origin"] == "manual"

    @pytest.mark.asyncio
    async def test_dispatch_rejection_still_creates_machine(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(400, json={"error": "unknown device"})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "offline-box", "target_device_id": device_id},
            )
        # The machine + code are still created (copy-paste fallback), dispatch soft-fails.
        assert r.status_code == 201, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["detail"]
        assert body["machine"]["enrollment_code"]

    # -- socket-first transport (plan 2026-08-05, decision 1B) ---------------
    #
    # When the device is connected, the directive goes down the device socket
    # web already holds instead of the coord hop. ``dispatched`` must keep the
    # same meaning on both paths so the dashboard needs no change.

    @staticmethod
    def _patch_socket(monkeypatch, *, connected: bool, sent: bool, captured: dict):
        """Point devenv's socket path at a stub manager."""

        class _Manager:
            async def is_connected_redis(self, device_id):
                captured["checked"] = str(device_id)
                return connected

            async def send_devenv_enroll(
                self, device_id, payload, *, require_local_connection=True
            ):
                captured["sent_to"] = str(device_id)
                captured["payload"] = payload
                captured["require_local_connection"] = require_local_connection
                return sent

        async def _fake_redis():
            return object()

        async def _fake_manager(_redis):
            return _Manager()

        monkeypatch.setattr("app.api.v1.endpoints.devenv.get_redis", _fake_redis)
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.get_runner_websocket_manager", _fake_manager
        )

    @pytest.mark.asyncio
    async def test_dispatch_prefers_socket_when_device_connected(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A connected device gets the directive on its own socket, not via coord."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        coord_calls: list = []

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_calls.append(path)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        self._patch_socket(monkeypatch, connected=True, sent=True, captured=captured)

        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "socket-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        body = r.json()
        # Identical `dispatched` semantics — the dashboard cannot tell which
        # transport carried it, which is the point.
        assert body["dispatched"] is True
        machine = body["machine"]
        # Provenance describes WHO asked, not which wire carried it: an
        # operator-pushed machine is `dispatched` on both transports.
        assert machine["enrollment_origin"] == "dispatched"
        # The coord hop was NOT used.
        assert coord_calls == []
        # The socket carried the same directive fields coord's body carries.
        assert captured["sent_to"] == device_id
        assert captured["payload"]["machine_id"] == machine["id"]
        assert captured["payload"]["enrollment_code"] == machine["enrollment_code"]
        # Connectivity was confirmed cross-process, so the send must publish via
        # Redis rather than requiring the socket on THIS replica.
        assert captured["require_local_connection"] is False

    @pytest.mark.asyncio
    async def test_dispatch_falls_back_to_coord_when_not_connected(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """An offline device takes the shipped coord path, unchanged."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        coord_body: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_body.update(json_body)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        self._patch_socket(monkeypatch, connected=False, sent=True, captured=captured)

        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "offline-socket-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        # No socket send was attempted; coord got the directive as before.
        assert "sent_to" not in captured
        assert coord_body["target_device_id"] == device_id

    @pytest.mark.asyncio
    async def test_dispatch_falls_back_when_socket_send_does_not_land(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A connected-but-unreachable device must not silently lose the directive."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        coord_body: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_body.update(json_body)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        self._patch_socket(monkeypatch, connected=True, sent=False, captured=captured)

        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "half-open-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        # The socket was tried, then coord picked it up.
        assert captured["sent_to"]
        assert coord_body["machine_id"]

    @pytest.mark.asyncio
    async def test_dispatch_falls_back_when_redis_unavailable(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Redis being down is not a reason to fail an operator's dispatch."""
        app = _build_app(db_session=async_db_session, user=test_user)
        coord_body: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_body.update(json_body)
            return httpx.Response(200, json={"dispatched": True})

        async def _boom():
            raise RuntimeError("redis unavailable")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        monkeypatch.setattr("app.api.v1.endpoints.devenv.get_redis", _boom)

        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "no-redis-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        assert coord_body["machine_id"]


class TestDispatchEnrollAuthorization:
    """``target_device_id`` must be a device the CALLER owns — on both transports.

    This route used to be authorized only by the transport it happened to take.
    coord's ``POST /devenv/enroll-dispatch`` sits behind ``require_role(admin)``,
    so while the coord hop was the only path, a non-admin could not reach anyone
    else's device through it. The socket transport has no such gate — web holds
    the device's socket itself — so trying the socket FIRST removed the only
    authorization there was: any signed-in user could name any CONNECTED device,
    get a machine row of their own bound to it, and receive that box's
    environment captures from then on.

    So the tests come in pairs: a non-owner must be refused BEFORE anything
    exists, on the socket path and on the coord path alike, and the owner must
    still succeed on both.
    """

    @pytest.mark.asyncio
    async def test_non_owner_cannot_dispatch_to_a_connected_device(
        self, async_db_session: AsyncSession, test_user, second_user, monkeypatch
    ) -> None:
        """The escalation itself: a connected device belonging to someone else."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        coord_calls: list = []

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_calls.append(path)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        TestDispatchEnroll._patch_socket(
            monkeypatch, connected=True, sent=True, captured=captured
        )

        # The device is CONNECTED (so the socket path would have taken it) and
        # belongs to `second_user`, not the caller.
        victim_device = await _mk_coord_device(
            async_db_session, user_id=second_user.id, hostname="victim-box"
        )

        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "steal-me", "target_device_id": victim_device},
            )

        # 404, not 403 — cross-owner ids never leak existence in this module.
        assert r.status_code == 404, r.text
        assert r.json()["detail"]["code"] == "device_not_found"
        # Nothing was dispatched on EITHER transport...
        assert captured == {}
        assert coord_calls == []
        # ...and no machine row was created for the caller.
        from sqlalchemy import select as _select

        from app.models.devenv import Machine as _Machine

        rows = (
            (
                await async_db_session.execute(
                    _select(_Machine.id).where(
                        _Machine.owner_user_id == test_user.id,
                        _Machine.coord_device_id == UUID(victim_device),
                    )
                )
            )
            .scalars()
            .all()
        )
        assert list(rows) == []

    @pytest.mark.asyncio
    async def test_non_owner_is_refused_on_the_coord_path_too(
        self, async_db_session: AsyncSession, test_user, second_user, monkeypatch
    ) -> None:
        """The gate is before the transport choice, not inside one branch.

        With the device OFFLINE the socket arm is skipped entirely, so this is
        the arm that used to be protected by coord's admin role. It must now be
        refused by web itself, without ever asking coord.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        coord_calls: list = []

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_calls.append(path)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        TestDispatchEnroll._patch_socket(
            monkeypatch, connected=False, sent=True, captured=captured
        )

        victim_device = await _mk_coord_device(
            async_db_session, user_id=second_user.id, hostname="offline-victim"
        )
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "steal-me-too", "target_device_id": victim_device},
            )

        assert r.status_code == 404, r.text
        assert coord_calls == []
        assert captured == {}

    @pytest.mark.asyncio
    async def test_unknown_device_is_also_a_404(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A device id with no row reads identically to someone else's."""
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            raise AssertionError("coord must not be reached")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "ghost-box", "target_device_id": str(uuid4())},
            )
        assert r.status_code == 404, r.text
        assert r.json()["detail"]["code"] == "device_not_found"

    @pytest.mark.asyncio
    async def test_owner_still_succeeds_on_the_socket_transport(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Control: the gate admits the owner, so the refusals mean something."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            raise AssertionError("the socket path should have returned first")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        TestDispatchEnroll._patch_socket(
            monkeypatch, connected=True, sent=True, captured=captured
        )

        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="my-connected-box"
        )
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "my-socket-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        assert captured["sent_to"] == device_id

    @pytest.mark.asyncio
    async def test_owner_still_succeeds_on_the_coord_transport(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Control for the offline arm."""
        app = _build_app(db_session=async_db_session, user=test_user)
        coord_body: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            coord_body.update(json_body)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        TestDispatchEnroll._patch_socket(
            monkeypatch, connected=False, sent=True, captured={}
        )

        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="my-offline-box"
        )
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "my-coord-box", "target_device_id": device_id},
            )

        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        assert coord_body["target_device_id"] == device_id


class TestOneLiveMachinePerDeviceIsA409:
    """``devenv_10``'s unique index must never surface as an untyped 500.

    Three shipped writers can breach ``uq_devenv_machine_active_coord_device``,
    and none of them handled ``IntegrityError``: the violation was an untyped
    500 on a poisoned transaction. Each is asserted here to answer **409 with
    the typed ``device_already_has_machine`` code** instead, because a caller
    can act on that and cannot act on a 500.
    """

    @pytest.mark.asyncio
    async def test_agent_enroll_when_the_box_beat_the_human(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The likely one, and with auto-enroll on it is the NORMAL ordering.

        The owner creates a machine by hand (no ``coord_device_id``); before
        they paste the one-liner, the box connects and the engine creates its
        own row bound to that device. Consuming the hand-made code then tries to
        bind a SECOND live row to the same device.
        """
        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)
        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="raced-box"
        )

        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": "manual-first"}
            )
            assert r.status_code == 201, r.text
            code = r.json()["enrollment_code"]

            # The engine gets there first.
            auto = Machine(
                owner_user_id=test_user.id,
                name="auto-created",
                hostname="raced-box",
                coord_device_id=UUID(device_id),
                enrollment_origin="auto",
            )
            async_db_session.add(auto)
            await async_db_session.flush()

            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "coord_device_id": device_id},
            )

        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "device_already_has_machine"

    @pytest.mark.asyncio
    async def test_agent_reenroll_of_the_same_device_is_not_a_conflict(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Control: rotating a machine's OWN binding stays a 200.

        Without this, the pre-check could be "any live row for this device
        conflicts", which would break the ordinary re-enroll of the very
        machine that owns the device.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="rotating-box"
        )

        async with _client(app) as client:
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "rotate-me"})
            assert r.status_code == 201, r.text
            machine_id = r.json()["id"]
            code = r.json()["enrollment_code"]
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "coord_device_id": device_id},
            )
            assert r.status_code == 200, r.text

            # Re-mint and enroll again, same device.
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/regenerate-enrollment"
            )
            assert r.status_code == 200, r.text
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={
                    "enrollment_code": r.json()["enrollment_code"],
                    "coord_device_id": device_id,
                },
            )
        assert r.status_code == 200, r.text

    @pytest.mark.asyncio
    async def test_dispatch_to_a_device_that_already_has_a_machine(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The operator dispatch path — a 409, not a 500 mid-contract.

        The route's documented contract is "the machine + code are ALWAYS
        created and returned"; it cannot honor that for a device that already
        has a live row, so it must say so in the answer rather than blow up
        after the bind.
        """
        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            raise AssertionError("must be refused before any dispatch")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="taken-box"
        )
        async_db_session.add(
            Machine(
                owner_user_id=test_user.id,
                name="already-here",
                hostname="taken-box",
                coord_device_id=UUID(device_id),
                enrollment_origin="auto",
            )
        )
        await async_db_session.flush()

        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "second-row", "target_device_id": device_id},
            )

        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "device_already_has_machine"

    @pytest.mark.asyncio
    async def test_regenerate_cannot_unrevoke_over_a_live_successor(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The sharpest one: revoke + regenerate IS the reversibility story.

        ``regenerate_enrollment`` clears ``revoked_at`` unconditionally. The
        partial index deliberately lets a revoked row sit out of the way, so the
        device can (and with auto-enroll on, does) acquire a NEW live row —
        un-revoking the old one then makes two live rows for one device.
        """
        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)
        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="reversible-box"
        )

        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": "the-old-one"}
            )
            assert r.status_code == 201, r.text
            old_id = r.json()["id"]
            code = r.json()["enrollment_code"]
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "coord_device_id": device_id},
            )
            assert r.status_code == 200, r.text

            # The owner revokes it — the documented one-click undo.
            r = await client.post(f"{API_PREFIX}/machines/{old_id}/revoke")
            assert r.status_code == 200, r.text

            # The box reconnects and the engine gives it a fresh row.
            async_db_session.add(
                Machine(
                    owner_user_id=test_user.id,
                    name="the-new-one",
                    hostname="reversible-box",
                    coord_device_id=UUID(device_id),
                    enrollment_origin="auto",
                )
            )
            await async_db_session.flush()

            r = await client.post(
                f"{API_PREFIX}/machines/{old_id}/regenerate-enrollment"
            )

        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "device_already_has_machine"

    @pytest.mark.asyncio
    async def test_regenerate_on_an_unrevoked_machine_is_unaffected(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Control: the ordinary rotate path keeps working."""
        app = _build_app(db_session=async_db_session, user=test_user)
        device_id = await _mk_coord_device(
            async_db_session, user_id=test_user.id, hostname="plain-rotate-box"
        )
        async with _client(app) as client:
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "plain-box"})
            machine_id = r.json()["id"]
            code = r.json()["enrollment_code"]
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": code, "coord_device_id": device_id},
            )
            assert r.status_code == 200, r.text
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/regenerate-enrollment"
            )
        assert r.status_code == 200, r.text
        assert r.json()["enrollment_code"]


class TestDispatchReposApply:
    """P4 — POST /machines/{id}/repos-apply-dispatch asks a machine's runner to
    reconcile its cloned repositories. The server REQUESTS; the box DECIDES."""

    @pytest.mark.asyncio
    async def test_dispatch_forwards_the_device_and_confirm_flag(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            captured["path"] = path
            captured["body"] = json_body
            captured["headers"] = headers
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        # Cookie-only, the browser shape — the credential must still reach coord.
        async with _cookie_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "repos-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]

            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch",
                json={"confirm": True},
            )

        assert r.status_code == 200, r.text
        assert r.json() == {"dispatched": True, "confirm": True, "detail": None}
        assert captured["path"] == "/devenv/repos-apply-dispatch"
        assert captured["body"] == {
            "target_device_id": device_id,
            "confirm": True,
        }
        assert captured["headers"] == {"Authorization": f"Bearer {_CALLER_TOKEN}"}

    @pytest.mark.asyncio
    async def test_an_omitted_confirm_dispatches_a_dry_run(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """An omitted ``confirm`` must reach coord as ``false``.

        Defence in depth with the runner's own default: a request that forgets
        the field asks for a plan, never for mutation of someone's disk.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            captured["body"] = json_body
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "dryrun-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch", json={}
            )

        assert r.status_code == 200, r.text
        assert captured["body"]["confirm"] is False
        assert r.json()["confirm"] is False

    @pytest.mark.asyncio
    async def test_an_unpaired_machine_is_a_conflict_not_a_soft_failure(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """No bound coord device means there is no runner to ask.

        A retry cannot fix that, so it must not return ``dispatched: false``
        (which invites one) — it is a precondition failure.
        """
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _unreachable(*a, **kw):  # pragma: no cover - must not be called
            raise AssertionError("coord must not be called for an unpaired machine")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _unreachable)
        async with _client(app) as client:
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "unpaired"})
            machine_id = r.json()["id"]
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch", json={}
            )

        assert r.status_code == 409, r.text
        assert r.json()["detail"]["code"] == "machine_not_paired"

    @pytest.mark.asyncio
    async def test_coord_rejection_is_a_soft_failure(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        calls: list[str] = []

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            calls.append(path)
            # First call is the enroll dispatch; the second is ours.
            if path == "/devenv/repos-apply-dispatch":
                return httpx.Response(400, json={"error": "unknown device"})
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "rejecting-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch", json={}
            )

        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is False
        assert r.json()["detail"]

    @pytest.mark.asyncio
    async def test_another_owners_machine_is_404(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _unreachable(*a, **kw):  # pragma: no cover - must not be called
            raise AssertionError("coord must not be called for a foreign machine")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _unreachable)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/{uuid4()}/repos-apply-dispatch", json={}
            )
        assert r.status_code == 404, r.text
        assert r.json()["detail"]["code"] == "machine_not_found"


def _capturing_post(captured: dict):
    """A ``post_to_coord`` double that records what was sent, keyed by path."""

    async def _fake_post(path, *, headers, json_body, log_event, **kw):
        captured[path] = {"headers": headers, "body": json_body}
        return httpx.Response(200, json={"dispatched": True})

    return _fake_post


def _stub_ci_node_reachability(monkeypatch) -> None:
    """Keep ``_ci_node_reachability`` off the network.

    It asks coord whether the device could receive a directive at all; without
    this the CI-node tests would pay a real coord round-trip (and its timeout)
    for a value they do not assert on.
    """

    async def _no_routing(*a, **kw):
        return None

    monkeypatch.setattr("app.services.coord_device.get_device_routing", _no_routing)
    _stub_role(monkeypatch, closed=False)


def _stub_role(monkeypatch, *, closed: bool | None) -> None:
    """Stub the dispatch-role read: open (False), closed (True) or unreadable (None)."""
    from app.api.v1.endpoints.operations import DispatchRoleUnreadable

    async def _role(machine, request, principal):
        if closed is None:
            raise DispatchRoleUnreadable("coord down")
        return closed

    monkeypatch.setattr("app.api.v1.endpoints.devenv._ci_lane_closed_by_role", _role)


def _with_served_error_envelope(app: FastAPI) -> FastAPI:
    """Install the PRODUCTION HTTP error handler, so a refusal reads as served.

    ``_build_app`` keeps FastAPI's default handler, which renders a refusal as
    ``{"detail": "<sentence>"}`` and drops its typed envelope. What the panel
    and an agent actually receive is ``app.middleware.error_handler``'s body:
    ``message`` beside ``refusal``.
    """
    from starlette.exceptions import HTTPException as StarletteHTTPException

    from app.middleware.error_handler import http_exception_handler

    app.add_exception_handler(StarletteHTTPException, http_exception_handler)
    return app


class TestCallerTokenForwarding:
    """The coord-dispatching devenv routes must forward the caller's credential
    from EITHER source the backend's own ``CookieOrBearerScheme`` accepts —
    the ``access_token`` cookie first, then ``Authorization: Bearer``.

    Why this needs dedicated tests: the browser sends the session as the
    COOKIE and never as a header, and all three routes swallow coord's refusal
    into an HTTP **200** — ``dispatched: false`` with a soft detail string for
    the two dispatch routes, ``dispatch_status: 401`` inside the body for the
    CI-node PUT. So a header-only extraction forwards ``{}``, coord refuses for
    want of a credential, and the user is told "we couldn't send it, try again"
    forever. Nothing about that is visible in a status code, so every assertion
    below is on the ``headers`` handed to ``post_to_coord``.
    """

    @pytest.mark.asyncio
    async def test_dispatch_enroll_forwards_a_cookie_only_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _cookie_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "cookie-box", "target_device_id": device_id},
            )
        assert r.status_code == 201, r.text
        assert r.json()["dispatched"] is True
        assert captured["/devenv/enroll-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }

    @pytest.mark.asyncio
    async def test_dispatch_enroll_forwards_a_bearer_header_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The header arm must keep working — the fix adds a source, not swaps one."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "header-box", "target_device_id": device_id},
            )
        assert r.status_code == 201, r.text
        assert captured["/devenv/enroll-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }

    @pytest.mark.asyncio
    async def test_dispatch_enroll_with_no_credential_forwards_no_header(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """No cookie and no header → an empty dict, never a forged ``Bearer None``."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "anon-box", "target_device_id": device_id},
            )
        assert r.status_code == 201, r.text
        assert captured["/devenv/enroll-dispatch"]["headers"] == {}

    @pytest.mark.asyncio
    async def test_repos_apply_forwards_a_cookie_only_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _cookie_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "cookie-repos-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch",
                json={"confirm": True},
            )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is True
        assert captured["/devenv/repos-apply-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }

    @pytest.mark.asyncio
    async def test_repos_apply_forwards_a_bearer_header_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "header-repos-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.post(
                f"{API_PREFIX}/machines/{machine_id}/repos-apply-dispatch",
                json={"confirm": True},
            )
        assert r.status_code == 200, r.text
        assert captured["/devenv/repos-apply-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }

    @pytest.mark.asyncio
    async def test_ci_node_put_forwards_a_cookie_only_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The CI-node PUT is the worst of the three: its refusal rides the body
        as ``dispatch_status: 401`` on a 200, so a missing credential reads as
        "saved but not sent" rather than as an auth failure."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _cookie_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "cookie-ci-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={
                    "enabled": True,
                    "max_concurrent_builds": 2,
                    "repo_allowlist": ["qontinui/qontinui-web"],
                    "min_free_disk_gb": 20,
                },
            )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is True
        assert captured["/devenv/ci-node-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }
        # An explicit capacity is forwarded as the number it is.
        assert (
            captured["/devenv/ci-node-dispatch"]["body"]["ci_node"][
                "max_concurrent_builds"
            ]
            == 2
        )

    @pytest.mark.asyncio
    async def test_ci_node_put_forwards_a_bearer_header_caller(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/machines/dispatch-enroll",
                json={"name": "header-ci-box", "target_device_id": device_id},
            )
            machine_id = r.json()["machine"]["id"]
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False},
            )
        assert r.status_code == 200, r.text
        assert captured["/devenv/ci-node-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_CALLER_TOKEN}"
        }
        # An unset capacity ("use the host's suggestion") is OMITTED from what
        # coord receives, never sent as ``null``: a coord predating the
        # Option-typed relay deserializes it as ``u32`` and would refuse null.
        ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
        assert "max_concurrent_builds" not in ci_node
        assert ci_node["enabled"] is False
        # ...while the stored desired config keeps it as an explicit None, and
        # reads back as such rather than as a number.
        assert r.json()["requested"]["max_concurrent_builds"] is None


def _device_app(*, db_session: AsyncSession) -> FastAPI:
    """The devenv app as a RUNNER sees it: no browser session at all.

    ``current_active_user_optional`` resolves ``None``, so
    ``get_audit_actor_principal`` must take its device arm and verify the
    ``Authorization`` bearer as a coord device JWT.
    """
    from app.api.deps import current_active_user_optional

    app = _build_app(db_session=db_session, user=None)
    app.dependency_overrides[current_active_user_optional] = lambda: None
    return app


_DEVICE_TOKEN = "coord-device-jwt"


def _verified_device(monkeypatch, user) -> None:
    """A coord device JWT that verifies and carries ``user_id`` = ``user``."""
    claims = {
        "sub_type": "device",
        "device_id": str(uuid4()),
        "user_id": str(user.id),
        "tenant_id": str(uuid4()),
    }
    monkeypatch.setattr(
        "app.api.deps._verify_device_jwt",
        AsyncMock(return_value=(claims, user)),
    )


class TestCiNodeDeviceArm:
    """Plan ``2026-09-27-ci-node-shadow-dispatch-never-passes-checkout-race-lost-leases-unfiltered-selection``
    Phase 0b: the CI-node GET/PUT admit a coord device JWT carrying
    ``user_id``, act as that device's owning user, and forward the device's
    bearer to coord's AGENT twin door — because coord's operator door refuses a
    device JWT and the twin refuses a Cognito bearer."""

    _CONFIG = {
        "enabled": True,
        "max_concurrent_builds": 1,
        "repo_allowlist": ["qontinui/qontinui-runner"],
        "min_free_disk_gb": 20,
    }

    async def _owned_machine(self, db: AsyncSession, user, name: str) -> str:
        """A paired machine owned by ``user``, made through the operator door.

        ``post_to_coord`` is stubbed for the enroll only, so setup never dials
        a real coord; each test installs its own capture afterwards.
        """
        app = _build_app(db_session=db, user=user)
        device_id = await _mk_coord_device(db, user_id=user.id, hostname=name)
        with patch("app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})):
            async with _client(app) as client:
                r = await client.post(
                    f"{API_PREFIX}/machines/dispatch-enroll",
                    json={"name": name, "target_device_id": device_id},
                )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    @pytest.mark.asyncio
    async def test_device_jwt_with_user_id_saves_and_routes_to_the_agent_door(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        machine_id = await self._owned_machine(async_db_session, test_user, "dev-box")
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
            assert r.status_code == 200, r.text
            assert r.json()["dispatched"] is True
            # The durable record is the same row the operator panel reads.
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.status_code == 200, got.text
        assert got.json()["requested"]["repo_allowlist"] == ["qontinui/qontinui-runner"]
        assert got.json()["configured"] is True

        # Routed to the twin, never to the operator door...
        assert set(captured) == {"/devenv/agent-ci-node-dispatch"}
        sent = captured["/devenv/agent-ci-node-dispatch"]
        # ...carrying the device's OWN bearer...
        assert sent["headers"] == {"Authorization": f"Bearer {_DEVICE_TOKEN}"}
        # ...and exactly the three keys the twin accepts: it 400s any other
        # key, and a tenant comes from the token, never the body.
        assert set(sent["body"]) == {"target_device_id", "machine_id", "ci_node"}
        assert sent["body"]["machine_id"] == machine_id

    @pytest.mark.asyncio
    async def test_device_arm_forwards_the_verified_header_not_a_stray_cookie(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The device arm was proven by the ``Authorization`` header. A leftover
        ``access_token`` cookie (an expired browser session) must not be what
        reaches coord's agent door in its place."""
        machine_id = await self._owned_machine(async_db_session, test_user, "ck-box")
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
            headers={"Authorization": f"Bearer {_DEVICE_TOKEN}"},
            cookies={"access_token": "stale-browser-session"},
        ) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False},
            )
        assert r.status_code == 200, r.text
        assert captured["/devenv/agent-ci-node-dispatch"]["headers"] == {
            "Authorization": f"Bearer {_DEVICE_TOKEN}"
        }

    @pytest.mark.asyncio
    async def test_device_jwt_without_user_id_is_401_and_nothing_is_written(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The verifier runs for real past the signature check: a token with no
        ``user_id`` has no owning user whose machines it could act on."""
        from app.services.coord_jwks import coord_jwks_client

        machine_id = await self._owned_machine(async_db_session, test_user, "nu-box")
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        monkeypatch.setattr(
            coord_jwks_client,
            "verify_token",
            AsyncMock(
                return_value={
                    "sub_type": "device",
                    "device_id": str(uuid4()),
                    "tenant_id": str(uuid4()),
                }
            ),
        )

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            put = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
            get = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert put.status_code == 401, put.text
        assert get.status_code == 401, get.text
        assert captured == {}

        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _client(owner) as client:
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert r.json()["configured"] is False

    @pytest.mark.asyncio
    async def test_device_of_user_u_cannot_touch_user_v_machine(
        self, async_db_session: AsyncSession, test_user, second_user, monkeypatch
    ) -> None:
        """Ownership, not existence: V's machine answers 404 to U's device on
        both verbs — the same answer as an unknown id — and nothing is saved
        or dispatched."""
        victim_machine = await self._owned_machine(
            async_db_session, second_user, "v-box"
        )
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            put = await client.put(
                f"{API_PREFIX}/machines/{victim_machine}/ci-node", json=self._CONFIG
            )
            get = await client.get(f"{API_PREFIX}/machines/{victim_machine}/ci-node")
            unknown = await client.get(f"{API_PREFIX}/machines/{uuid4()}/ci-node")
        assert put.status_code == 404, put.text
        assert get.status_code == 404, get.text
        assert unknown.status_code == 404
        assert put.json() == unknown.json()
        assert captured == {}

        owner = _build_app(db_session=async_db_session, user=second_user)
        async with _client(owner) as client:
            r = await client.get(f"{API_PREFIX}/machines/{victim_machine}/ci-node")
        assert r.json()["configured"] is False

    @pytest.mark.asyncio
    async def test_a_device_write_coord_refuses_saves_nothing(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Coord's agent door is narrower than this backend's device check and
        is where the operator notification is recorded, so a device-arm write
        it refuses must not reach the durable config the operator reads."""
        machine_id = await self._owned_machine(async_db_session, test_user, "rf-box")

        async def _refuse(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(
                403,
                json={
                    "error": "presenter_class_refused",
                    "message": "This credential class may not configure CI nodes.",
                },
            )

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _refuse)
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 403
        assert body["dispatch_error"] == "presenter_class_refused"
        assert body["configured"] is False
        assert "Nothing was saved" in body["dispatch_detail"]

        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.json()["configured"] is False
        assert got.json()["requested_at"] is None

    @pytest.mark.asyncio
    async def test_an_ambiguous_device_transport_failure_records_the_request(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A timeout (``post_to_coord``'s 504) may have been applied by coord
        (an agent's disable, say), so the device arm records the request
        without claiming it was sent."""
        from fastapi import HTTPException

        machine_id = await self._owned_machine(async_db_session, test_user, "to-504")

        async def _timeout(path, *, headers, json_body, log_event, **kw):
            raise HTTPException(status_code=504, detail="Coord timed out.")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _timeout)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False},
            )
        body = r.json()
        assert r.status_code == 200, r.text
        assert body["dispatched"] is False
        assert body["configured"] is True
        assert body["requested"]["enabled"] is False
        assert body["requested_at"] is not None
        assert body["dispatched_at"] is None
        assert "may already have applied" in body["dispatch_detail"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("status_code", [502, 503])
    async def test_a_device_transport_error_coord_never_saw_saves_nothing(
        self, async_db_session: AsyncSession, test_user, monkeypatch, status_code
    ) -> None:
        """``post_to_coord``'s 502 and 503 both mean the request never reached
        coord's application (a transport error, or every attempt refused at
        connect or by the gateway), so a device write there is not kept: in a
        coord outage a credential coord would refuse must not land here."""
        from fastapi import HTTPException

        machine_id = await self._owned_machine(
            async_db_session, test_user, f"te-{status_code}"
        )

        async def _down(path, *, headers, json_body, log_event, **kw):
            raise HTTPException(status_code=status_code, detail="Coord unreachable.")

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _down)
        _stub_role(monkeypatch, closed=False)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        assert r.json()["configured"] is False
        assert "Nothing was saved" in r.json()["dispatch_detail"]

        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.json()["configured"] is False
        assert got.json()["requested_at"] is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "body",
        [
            {"dispatched": False, "superseded_by_newer": True},
            {"dispatched": False},
        ],
    )
    async def test_a_device_write_coord_declined_saves_nothing(
        self, async_db_session: AsyncSession, test_user, monkeypatch, body
    ) -> None:
        """A 2xx that says nothing was published for this request is not an
        acceptance: the operator's stored config and its verdict stand."""
        machine_id = await self._owned_machine(async_db_session, test_user, "dc-box")
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_ci_node_reachability(monkeypatch)
        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _cookie_client(owner) as client:
            first = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert first.json()["dispatched"] is True

        async def _declined(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(200, json=body)

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _declined)
        _verified_device(monkeypatch, test_user)
        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False},
            )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is False
        assert r.json()["dispatch_error"] is not None
        assert "Nothing was saved" in r.json()["dispatch_detail"]
        assert "saved here" not in r.json()["dispatch_detail"]

        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.json()["requested"]["enabled"] is True
        assert got.json()["requested_at"] == first.json()["requested_at"]
        assert got.json()["dispatch_error"] is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize("coord_answer", ["published", "stored", "timeout"])
    async def test_a_save_landing_during_a_device_dispatch_wins(
        self, async_db_session: AsyncSession, test_user, monkeypatch, coord_answer
    ) -> None:
        """An operator save that lands while a device write is in flight
        reached coord after it, so it is what the runner runs: the device
        write must not overwrite it when coord's answer comes back."""
        from fastapi import HTTPException
        from sqlalchemy import update

        from app.models.devenv import Machine

        machine_id = await self._owned_machine(
            async_db_session, test_user, f"rc-{coord_answer}"
        )
        operator_config = {**self._CONFIG, "repo_allowlist": ["qontinui/operator"]}

        async def _racing(path, *, headers, json_body, log_event, **kw):
            # The operator's save lands while coord is answering the device.
            await async_db_session.execute(
                update(Machine)
                .where(Machine.id == UUID(machine_id))
                .values(
                    ci_node_config=operator_config,
                    ci_node_requested_at=datetime.now(UTC),
                )
                .execution_options(synchronize_session=False)
            )
            await async_db_session.commit()
            if coord_answer == "timeout":
                raise HTTPException(status_code=504, detail="Coord timed out.")
            if coord_answer == "stored":
                return httpx.Response(
                    502, json={"error": "directive_publish_failed", "stored": True}
                )
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _racing)
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)
        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert "not recorded here" in body["dispatch_detail"]
        assert (
            body["dispatch_status"]
            == {
                "published": 200,
                "stored": 502,
                "timeout": None,
            }[coord_answer]
        )
        assert body["requested"]["repo_allowlist"] == ["qontinui/operator"]

        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.json()["requested"]["repo_allowlist"] == ["qontinui/operator"]
        assert got.json()["dispatched_at"] is None

    @pytest.mark.asyncio
    async def test_a_device_write_to_an_unpaired_machine_saves_nothing(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        from sqlalchemy import update

        from app.models.devenv import Machine

        machine_id = await self._owned_machine(async_db_session, test_user, "up-box")
        await async_db_session.execute(
            update(Machine)
            .where(Machine.id == UUID(machine_id))
            .values(coord_device_id=None)
            .execution_options(synchronize_session=False)
        )
        await async_db_session.commit()
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _verified_device(monkeypatch, test_user)
        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        assert r.json()["configured"] is False
        assert "Nothing was saved" in r.json()["dispatch_detail"]
        assert captured == {}

    @pytest.mark.asyncio
    async def test_a_prose_less_401_tells_a_device_its_credential_was_refused(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        machine_id = await self._owned_machine(async_db_session, test_user, "au-box")

        async def _unauth(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(401, json={})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _unauth)
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)
        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        detail = r.json()["dispatch_detail"]
        assert "this device's credential" in detail
        assert "Reload" not in detail

    @pytest.mark.asyncio
    async def test_device_arm_never_forwards_its_jwt_to_the_sso_routing_read(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Coord's routing read is SSO-only: a device caller gets ``unknown``
        reachability without that door ever being asked."""
        machine_id = await self._owned_machine(async_db_session, test_user, "rt-box")
        routing_calls: list = []

        async def _routing(*a, **kw):
            routing_calls.append(kw)
            return {"ws_session_id": "live"}

        monkeypatch.setattr("app.services.coord_device.get_device_routing", _routing)
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_role(monkeypatch, closed=False)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            put = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
            get = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert put.json()["reachability"] == "unknown"
        assert get.json()["reachability"] == "unknown"
        assert routing_calls == []

    @pytest.mark.asyncio
    async def test_operator_session_still_routes_to_the_operator_door(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        machine_id = await self._owned_machine(async_db_session, test_user, "op-box")
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _cookie_client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        assert set(captured) == {"/devenv/ci-node-dispatch"}

    @pytest.mark.asyncio
    async def test_a_device_write_coord_stored_is_saved_with_its_verdict(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Coord's stored-for-next-connect 502 is an acceptance, not a
        refusal: the device-arm write is saved, and the verdict rides the row
        so the operator panel's reload shows it."""
        machine_id = await self._owned_machine(async_db_session, test_user, "st-box")

        async def _stored(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(
                502,
                json={
                    "error": "directive_publish_failed",
                    "message": "stored; publish failed",
                    "stored": True,
                },
            )

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _stored)
        _stub_ci_node_reachability(monkeypatch)
        _verified_device(monkeypatch, test_user)

        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        assert r.json()["configured"] is True
        assert r.json()["dispatch_error"] == "stored_for_next_connect"

        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert got.json()["configured"] is True
        assert got.json()["dispatch_error"] == "stored_for_next_connect"
        assert got.json()["dispatched_at"] is None

    @pytest.mark.asyncio
    async def test_a_refused_device_write_leaves_the_previous_verdict(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A device-arm refusal saved nothing, so it must not overwrite the
        stored verdict of the operator's last save with its own."""
        machine_id = await self._owned_machine(async_db_session, test_user, "pv-box")
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_ci_node_reachability(monkeypatch)
        owner = _build_app(db_session=async_db_session, user=test_user)
        async with _cookie_client(owner) as client:
            first = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert first.json()["dispatched"] is True

        async def _refuse(path, *, headers, json_body, log_event, **kw):
            return httpx.Response(403, json={"error": "presenter_class_refused"})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _refuse)
        _verified_device(monkeypatch, test_user)
        app = _device_app(db_session=async_db_session)
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False},
            )
        assert r.json()["dispatch_error"] == "presenter_class_refused"

        async with _client(owner) as client:
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        body = got.json()
        assert body["requested"]["enabled"] is True
        assert body["dispatch_error"] is None
        assert body["dispatch_status"] is None
        assert body["requested_at"] == first.json()["requested_at"]

    @pytest.mark.asyncio
    async def test_a_closing_role_refuses_the_device_arm_before_it_sends_or_saves(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Plan fleet-machine-roles D8: the role gate runs before EITHER arm
        dispatches or saves, so an agent cannot switch CI on for a machine
        whose role closes the lane — and its refused write changes nothing."""
        machine_id = await self._owned_machine(async_db_session, test_user, "rl-box")
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        _stub_role(monkeypatch, closed=True)
        _verified_device(monkeypatch, test_user)

        app = _with_served_error_envelope(_device_app(db_session=async_db_session))
        async with _bearer_client(app, token=_DEVICE_TOKEN) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
            assert r.status_code == 409, r.text
            assert r.json()["refusal"]["discriminator"] == "role_closes_ci_lane"
            got = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert captured == {}
        assert got.json()["configured"] is False
        assert got.json()["role_closes_ci_lane"] is True

    @pytest.mark.asyncio
    async def test_the_role_is_read_with_the_bearer_that_proved_each_arm(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The role read goes out AS THE CALLER: the device arm forwards its
        verified ``Authorization`` bearer, never a stray ``access_token``
        cookie; the operator arm forwards the browser's cookie session, the
        only credential a browser sends."""
        from app.api.v1.endpoints import devenv as devenv_endpoint

        real_role_read = devenv_endpoint._ci_lane_closed_by_role
        machine_id = await self._owned_machine(async_db_session, test_user, "rb-box")
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_ci_node_reachability(monkeypatch)
        # Undo that helper's role stub: this test stubs the coord read beneath.
        monkeypatch.setattr(devenv_endpoint, "_ci_lane_closed_by_role", real_role_read)
        bearers: list[str | None] = []

        async def _read(device_id, *, bearer, request):
            bearers.append(bearer)
            return False

        monkeypatch.setattr(
            "app.api.v1.endpoints.operations.read_ci_lane_closed_by_role", _read
        )

        _verified_device(monkeypatch, test_user)
        device_app = _device_app(db_session=async_db_session)
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=device_app),
            base_url="http://test",
            headers={"Authorization": f"Bearer {_DEVICE_TOKEN}"},
            cookies={"access_token": "stale-browser-session"},
        ) as client:
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node", json=self._CONFIG
            )
        assert r.status_code == 200, r.text
        assert bearers == [_DEVICE_TOKEN]

        bearers.clear()
        operator_app = _build_app(db_session=async_db_session, user=test_user)
        async with _cookie_client(operator_app) as client:
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert r.status_code == 200, r.text
        assert r.json()["role_closes_ci_lane"] is False
        assert bearers == [_CALLER_TOKEN]


class TestCiNodeModelAccessRoundTrip:
    """``model_access`` — "Let CI steps use this machine's Claude accounts" —
    round-trips through the CI-node PUT/GET and reaches coord's directive only
    when the machine row carries a value (plan
    ``2026-10-13-ci-node-runs-model-dependent-eval-steps`` Phase 4)."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    @pytest.mark.asyncio
    async def test_an_explicit_off_is_stored_forwarded_and_read_back(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "model-off-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "model_access": False},
            )
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["model_access"] is False
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert ci_node["model_access"] is False

            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["model_access"] is False

            # Turning it back on travels as an explicit true.
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "model_access": True},
            )
            assert r.status_code == 200, r.text
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert ci_node["model_access"] is True
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
            assert r.json()["requested"]["model_access"] is True

    @staticmethod
    def _coord_echoing(captured: dict, *, echo_model_access: bool):
        """A coord double whose 2xx echoes ``applied`` — with or without the
        ``model_access`` key, i.e. a coord with or without the field."""

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            captured[path] = {"headers": headers, "body": json_body}
            if "ci_node" not in json_body:  # the enroll dispatch
                return httpx.Response(200, json={"dispatched": True})
            applied = dict(json_body["ci_node"])
            if not echo_model_access:
                applied.pop("model_access", None)
            return httpx.Response(200, json={"dispatched": True, "applied": applied})

        return _fake_post

    @pytest.mark.asyncio
    @pytest.mark.parametrize("value", [False, True])
    async def test_a_coord_that_echoes_the_value_is_delivered(
        self, async_db_session: AsyncSession, test_user, monkeypatch, value: bool
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            self._coord_echoing(captured, echo_model_access=True),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, f"echo-{value}-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "model_access": value},
            )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is True
        assert r.json()["dispatch_error"] is None

    @pytest.mark.asyncio
    async def test_a_coord_predating_the_field_is_not_reported_as_delivered(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """An older coord drops the unknown key with a 2xx; its ``applied``
        echo lacks it. The owner's explicit off must not read as delivered."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            self._coord_echoing(captured, echo_model_access=False),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "old-coord-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "model_access": False},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 200
        assert body["dispatch_error"] == "coord_predates_model_access"
        assert "model-access" in body["dispatch_detail"]
        # Saved here regardless.
        assert body["requested"]["model_access"] is False

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "answer",
        [
            httpx.Response(200, content=b"<html>proxy page</html>"),
            httpx.Response(200, json={"dispatched": True}),
        ],
        ids=["unparseable_body", "no_applied_object"],
    )
    async def test_an_answer_that_cannot_confirm_is_unconfirmed_not_older_coord(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        answer: httpx.Response,
    ) -> None:
        """Only an ``applied`` object lacking the key proves an older coord; an
        unreadable body or a missing ``applied`` is UNKNOWN, said as such."""
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            if "ci_node" not in json_body:  # the enroll dispatch
                return httpx.Response(200, json={"dispatched": True})
            return answer

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "unconfirmed-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "model_access": False},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_error"] == "model_access_unconfirmed"
        assert "unknown" in body["dispatch_detail"]

    @pytest.mark.asyncio
    async def test_a_save_without_the_value_needs_no_echo(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Nothing sent, nothing to confirm: an older coord's echo is fine."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            self._coord_echoing(captured, echo_model_access=False),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "no-value-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True},
            )
        assert r.status_code == 200, r.text
        assert r.json()["dispatched"] is True

    @pytest.mark.asyncio
    async def test_an_untouched_switch_is_not_sent_and_reads_as_not_set(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A save that never set the switch must not speak for it: coord gets
        no key, so the runner keeps whatever consent it already holds."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "model-unset-box")
            # Never configured: the GET reports "not set here", not a guess.
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["model_access"] is None

            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True},
            )
            assert r.status_code == 200, r.text
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert "model_access" not in ci_node
            assert r.json()["requested"]["model_access"] is None


def _coord_echoing_without(captured: dict, *dropped: str):
    """A coord double whose 2xx echoes the published directive as ``applied``,
    minus ``dropped`` — i.e. a coord that predates those fields and silently
    ignores them (its ``CiNodeDirective`` is lenient: no ``deny_unknown_fields``
    on the operator door)."""

    async def _fake_post(path, *, headers, json_body, log_event, **kw):
        captured[path] = {"headers": headers, "body": json_body}
        if "ci_node" not in json_body:  # the enroll dispatch
            return httpx.Response(200, json={"dispatched": True})
        applied = {k: v for k, v in json_body["ci_node"].items() if k not in dropped}
        return httpx.Response(200, json={"dispatched": True, "applied": applied})

    return _fake_post


def _applied(**fields: object) -> httpx.Response:
    return httpx.Response(200, json={"dispatched": True, "applied": fields})


_GRANT_DROPPED_NOTE = (
    "A runner that does not yet keep a toolchain-convergence grant nothing was "
    "sent for reads its absence as a revoke, so on such a runner the settings "
    "that did arrive turned toolchain convergence off."
)


class TestConsentRelayProblem:
    """``_consent_relay_problem`` — whether a save's consent/grant choices
    (``model_access``, ``canonical_converge``) can be counted as delivered,
    judged from coord's ``applied`` echo. Unit-level, so every arm of both
    fields is pinned without a database; the endpoint tests below enter
    through the PUT."""

    @staticmethod
    def _problem(resp: httpx.Response, **cfg: object):
        from app.api.v1.endpoints.devenv import _consent_relay_problem
        from app.schemas.devenv import CiNodeConfig

        return _consent_relay_problem(CiNodeConfig(enabled=True, **cfg), resp)

    @pytest.mark.parametrize(
        "resp",
        [
            httpx.Response(200, content=b"<html>proxy page</html>"),
            httpx.Response(200, json={"dispatched": True}),
            _applied(enabled=True),
        ],
        ids=["unparseable", "no_applied", "applied_without_either"],
    )
    def test_a_save_that_set_neither_has_nothing_to_confirm(
        self, resp: httpx.Response
    ) -> None:
        assert self._problem(resp) is None

    @pytest.mark.parametrize("field", ["model_access", "canonical_converge"])
    @pytest.mark.parametrize("value", [True, False])
    def test_an_echoed_value_is_delivered(self, field: str, value: bool) -> None:
        assert self._problem(_applied(**{field: value}), **{field: value}) is None

    def test_both_echoed_is_delivered(self) -> None:
        resp = _applied(model_access=False, canonical_converge=True)
        assert self._problem(resp, model_access=False, canonical_converge=True) is None

    @pytest.mark.parametrize("value", [True, False])
    def test_a_grant_an_older_coord_dropped_is_not_relayed(self, value: bool) -> None:
        """The realistic deploy order: coord already carries ``model_access``
        but predates ``canonical_converge``, so its echo lacks only the grant.

        The detail must not stop at "did not reach the machine": the directive
        coord DID publish carries no grant, and a runner predating the
        keep-an-unstated-grant fix reads that as a revoke."""
        problem = self._problem(
            _applied(model_access=True),
            model_access=True,
            canonical_converge=value,
        )
        assert problem is not None
        assert problem.code == "coord_predates_canonical_converge"
        assert problem.codes == ["coord_predates_canonical_converge"]
        assert problem.detail == (
            "The coordinator accepted the other settings, but it does not yet carry "
            "the toolchain-convergence grant, so that choice did not reach the "
            f"machine. {_GRANT_DROPPED_NOTE} It is saved here; apply again once the "
            "coordinator is updated."
        )

    @pytest.mark.parametrize(
        ("field", "sent", "echoed"),
        [
            ("canonical_converge", True, False),
            ("canonical_converge", False, True),
            ("canonical_converge", True, None),
            ("model_access", False, True),
        ],
        ids=[
            "grant_true_echo_false",
            "grant_false_echo_true",
            "grant_echo_null",
            "model_access",
        ],
    )
    def test_an_echo_carrying_a_different_value_is_an_echo_mismatch(
        self, field: str, sent: bool, echoed: bool | None
    ) -> None:
        """A coord whose echo CARRIES the key knows the field, so calling it
        older would misname it: a different value is its own code, for both
        fields alike."""
        problem = self._problem(_applied(**{field: echoed}), **{field: sent})
        assert problem is not None
        assert problem.code == f"{field}_echo_mismatch"
        assert problem.codes == [f"{field}_echo_mismatch"]
        assert "with a different value than this save sent" in problem.detail
        assert "does not yet carry" not in problem.detail
        # The coordinator already carries the field, so "once the coordinator
        # is updated" would be the wrong advice.
        assert "once the coordinator is updated" not in problem.detail
        assert problem.detail.endswith(
            "It is saved here; the coordinator carries that choice but changed it, "
            "so apply again; if it still differs, the coordinator is changing it — "
            "report this to support@qontinui.io."
        )

    @pytest.mark.parametrize(
        "resp",
        [
            httpx.Response(200, content=b"<html>proxy page</html>"),
            httpx.Response(200, json={"dispatched": True}),
            httpx.Response(200, json={"dispatched": True, "applied": "yes"}),
            httpx.Response(200, json=[{"applied": {"canonical_converge": True}}]),
        ],
        ids=["unparseable", "no_applied", "applied_not_object", "non_object_body"],
    )
    def test_an_answer_that_cannot_confirm_the_grant_is_unconfirmed(
        self, resp: httpx.Response
    ) -> None:
        problem = self._problem(resp, canonical_converge=True)
        assert problem is not None
        assert problem.code == "canonical_converge_unconfirmed"
        assert problem.codes == ["canonical_converge_unconfirmed"]
        assert (
            "whether the toolchain-convergence grant reached the machine is unknown"
            in problem.detail
        )
        # It may have been dropped, so the possible revoke is said too.
        assert (
            "If it was dropped, a runner that does not yet keep a "
            "toolchain-convergence grant nothing was sent for read its absence as "
            "a revoke and turned toolchain convergence off." in problem.detail
        )

    def test_model_access_codes_and_sentences_are_unchanged(self) -> None:
        """The generalisation must not move the codes the panel matches on, nor
        the sentences an owner already reads, for a model-access-only save.

        The one intentional change to model-access codes and sentences is the
        echo-mismatch edge: an echo carrying ``model_access`` with another
        value now reads ``model_access_echo_mismatch`` instead of
        ``coord_predates_model_access``, which misnamed a coord that does carry
        the field. Every other code and sentence below is byte-identical.

        Separately, and not a code or sentence change: model-access INPUT is
        now ``StrictBool``, so a body carrying ``"true"`` or ``1`` is a 422
        where lax ``bool`` read it as ``True`` (pinned by
        ``test_model_access_accepts_only_a_real_boolean`` and the route's
        ``test_a_non_boolean_choice_is_refused_by_the_route``)."""
        not_relayed = self._problem(_applied(), model_access=False)
        assert not_relayed is not None
        assert (not_relayed.code, not_relayed.detail) == (
            "coord_predates_model_access",
            "The coordinator accepted the other settings, but it does not yet carry "
            "the model-access choice, so that choice did not reach the machine. It is "
            "saved here; apply again once the coordinator is updated.",
        )
        unconfirmed = self._problem(
            httpx.Response(200, json={"dispatched": True}), model_access=False
        )
        assert unconfirmed is not None
        assert (unconfirmed.code, unconfirmed.detail) == (
            "model_access_unconfirmed",
            "The coordinator accepted the settings, but its answer did not say what it "
            "sent, so whether the model-access choice reached the machine is unknown. "
            "It is saved here; apply again to retry.",
        )
        mismatch = self._problem(_applied(model_access=True), model_access=False)
        assert mismatch is not None
        assert mismatch.code == "model_access_echo_mismatch"

    def test_two_dropped_choices_report_the_first_code_and_name_both(self) -> None:
        """One ``dispatch_error`` slot: it carries the first problem in field
        order (a joined value would break the exact match clients key on);
        ``codes`` lists both, and the detail — what the owner reads — names
        BOTH, so neither is lost."""
        problem = self._problem(_applied(), model_access=False, canonical_converge=True)
        assert problem is not None
        assert problem.code == "coord_predates_model_access"
        assert problem.codes == [
            "coord_predates_model_access",
            "coord_predates_canonical_converge",
        ]
        assert (
            "the model-access choice and the toolchain-convergence grant"
            in problem.detail
        )
        assert "those choices did not reach the machine." in problem.detail
        assert _GRANT_DROPPED_NOTE in problem.detail
        assert problem.detail.endswith(
            "They are saved here; apply again once the coordinator is updated."
        )

    def test_a_dropped_and_a_mismatched_choice_are_both_named(self) -> None:
        problem = self._problem(
            _applied(canonical_converge=False),
            model_access=True,
            canonical_converge=True,
        )
        assert problem is not None
        assert problem.code == "coord_predates_model_access"
        assert problem.codes == [
            "coord_predates_model_access",
            "canonical_converge_echo_mismatch",
        ]
        assert "does not yet carry the model-access choice" in problem.detail
        assert (
            "Its answer also carried the toolchain-convergence grant with a different "
            "value than this save sent" in problem.detail
        )
        # The grant was CARRIED (with another value), so no "dropped" note.
        assert _GRANT_DROPPED_NOTE not in problem.detail
        # Closing advice per kind: the dropped choice waits on a coordinator
        # update; the changed one is carried already, so updating is not the
        # remedy; an owner cannot inspect the coordinator, so the advice is to
        # apply again and report a choice that still differs.
        assert problem.detail.endswith(
            "They are saved here. Apply again for the model-access choice once the "
            "coordinator is updated; the coordinator carries the "
            "toolchain-convergence grant but changed it, so apply again; if it still "
            "differs, the coordinator is changing it — report this to support@qontinui.io."
        )

    def test_two_mismatched_choices_close_with_the_plural_advice(self) -> None:
        """Both choices carried, both changed: the plural closing, with no
        "once the coordinator is updated" (the coordinator knows both
        fields)."""
        problem = self._problem(
            _applied(model_access=True, canonical_converge=False),
            model_access=False,
            canonical_converge=True,
        )
        assert problem is not None
        assert problem.code == "model_access_echo_mismatch"
        assert problem.codes == [
            "model_access_echo_mismatch",
            "canonical_converge_echo_mismatch",
        ]
        assert "once the coordinator is updated" not in problem.detail
        assert problem.detail.endswith(
            "They are saved here; the coordinator carries those choices but changed "
            "them, so apply again; if they still differ, the coordinator is changing "
            "them — report this to support@qontinui.io."
        )

    def test_two_unconfirmed_choices_report_the_first_code_and_name_both(self) -> None:
        problem = self._problem(
            httpx.Response(200, content=b"accepted"),
            model_access=True,
            canonical_converge=False,
        )
        assert problem is not None
        assert problem.code == "model_access_unconfirmed"
        assert problem.codes == [
            "model_access_unconfirmed",
            "canonical_converge_unconfirmed",
        ]
        assert (
            "whether the model-access choice and the toolchain-convergence grant "
            "reached the machine is unknown."
        ) in problem.detail
        assert problem.detail.endswith("They are saved here; apply again to retry.")


class TestCiNodeCanonicalConvergeRoundTrip:
    """``canonical_converge`` — the device's toolchain-convergence grant —
    through the route the panel uses, ``PUT /devenv/machines/{id}/ci-node``
    (plan ``2026-11-28-a-coord-relayed-ci-node-directive-revokes-the-canonical-convergence-grant``
    Phase 3). A save carries the key only when the owner chose Grant or
    Revoke; "Leave as set on the machine" carries none, so a runner carrying
    that plan's Phase 1 keeps the grant it holds."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    @pytest.mark.asyncio
    async def test_a_grant_is_forwarded_delivered_and_read_back(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The arming check: Grant answers ``dispatched: true`` with no
        ``coord_predates_canonical_converge``, against a coord that echoes the
        key back. Revoke then travels as an explicit false."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            _coord_echoing_without(captured),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "grant-box")
            # The mount prefix is spelled out (not built from API_PREFIX) so the
            # request is visibly the route the panel calls: PUT /devenv/machines/{id}/ci-node.
            url = f"/api/v1/devenv/machines/{machine_id}/ci-node"
            assert url.startswith(API_PREFIX)
            r = await client.put(
                url, json={"enabled": True, "canonical_converge": True}
            )
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["dispatched"] is True
            assert body["dispatch_error"] is None
            assert body["consent_relay_errors"] is None
            assert body["dispatched_at"] is not None
            assert body["requested"]["canonical_converge"] is True
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert ci_node["canonical_converge"] is True
            # The grant rides alone: an unset model-access choice still sends
            # no key of its own.
            assert "model_access" not in ci_node

            r = await client.get(url)
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["canonical_converge"] is True

            r = await client.put(
                url, json={"enabled": True, "canonical_converge": False}
            )
            assert r.status_code == 200, r.text
            assert r.json()["dispatched"] is True
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert ci_node["canonical_converge"] is False
            r = await client.get(url)
            assert r.json()["requested"]["canonical_converge"] is False

    @pytest.mark.asyncio
    async def test_leave_as_set_on_the_machine_sends_no_key(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The other half of the arming check: a save that never chose sends
        no key — so a runner carrying Phase 1 KEEPS its grant — and needs no
        echo, even from a coord that predates the field."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            _coord_echoing_without(captured, "canonical_converge"),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "leave-grant-box")
            # The mount prefix is spelled out (not built from API_PREFIX) so the
            # request is visibly the route the panel calls: PUT /devenv/machines/{id}/ci-node.
            url = f"/api/v1/devenv/machines/{machine_id}/ci-node"
            assert url.startswith(API_PREFIX)
            r = await client.get(url)
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["canonical_converge"] is None

            r = await client.put(url, json={"enabled": True})
            assert r.status_code == 200, r.text
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert "canonical_converge" not in ci_node
            assert r.json()["dispatched"] is True
            assert r.json()["requested"]["canonical_converge"] is None

            # An explicit JSON null is the same "not set here".
            r = await client.put(
                url, json={"enabled": True, "canonical_converge": None}
            )
            assert r.status_code == 200, r.text
            ci_node = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert "canonical_converge" not in ci_node
            assert r.json()["dispatched"] is True

    @pytest.mark.asyncio
    async def test_a_coord_predating_the_grant_is_not_reported_as_delivered(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A coord that already carries ``model_access`` but predates
        ``canonical_converge`` drops the grant with a 2xx. The owner's Grant
        must not read as delivered; the other settings were still handed off,
        so ``dispatched_at`` moves."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            _coord_echoing_without(captured, "canonical_converge"),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "old-coord-grant-box")
            r = await client.put(
                # The route the panel calls, spelled out: PUT /devenv/machines/{id}/ci-node.
                f"/api/v1/devenv/machines/{machine_id}/ci-node",
                json={
                    "enabled": True,
                    "model_access": True,
                    "canonical_converge": True,
                },
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 200
        assert body["dispatch_error"] == "coord_predates_canonical_converge"
        assert body["consent_relay_errors"] == ["coord_predates_canonical_converge"]
        assert "toolchain-convergence grant" in body["dispatch_detail"]
        assert "model-access" not in body["dispatch_detail"]
        # The directive that DID arrive carried no grant: on an older runner
        # that revoked it, and the owner is told so.
        assert _GRANT_DROPPED_NOTE in body["dispatch_detail"]
        assert body["dispatched_at"] is not None
        assert body["requested"]["canonical_converge"] is True

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "answer",
        [
            httpx.Response(200, content=b"<html>proxy page</html>"),
            httpx.Response(200, json={"dispatched": True}),
        ],
        ids=["unparseable_body", "no_applied_object"],
    )
    async def test_an_answer_that_cannot_confirm_the_grant_is_unconfirmed(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        answer: httpx.Response,
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            if "ci_node" not in json_body:  # the enroll dispatch
                return httpx.Response(200, json={"dispatched": True})
            return answer

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "unconfirmed-grant-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "canonical_converge": False},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_error"] == "canonical_converge_unconfirmed"
        assert body["consent_relay_errors"] == ["canonical_converge_unconfirmed"]
        assert "unknown" in body["dispatch_detail"]
        assert "turned toolchain convergence off" in body["dispatch_detail"]

    @pytest.mark.asyncio
    async def test_two_dropped_choices_are_both_named(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A coord predating both fields: the one code slot carries the first
        (``model_access``, byte-identical to before), ``consent_relay_errors``
        lists both, and the detail the owner reads names the grant too."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord",
            _coord_echoing_without(captured, "model_access", "canonical_converge"),
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "both-dropped-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={
                    "enabled": True,
                    "model_access": False,
                    "canonical_converge": True,
                },
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_error"] == "coord_predates_model_access"
        assert body["consent_relay_errors"] == [
            "coord_predates_model_access",
            "coord_predates_canonical_converge",
        ]
        assert "model-access choice" in body["dispatch_detail"]
        assert "toolchain-convergence grant" in body["dispatch_detail"]

    @pytest.mark.asyncio
    async def test_a_coord_echoing_another_grant_is_an_echo_mismatch(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A coord that carries the field but echoes another value is not an
        older coord, and is not called one."""
        app = _build_app(db_session=async_db_session, user=test_user)

        async def _fake_post(path, *, headers, json_body, log_event, **kw):
            if "ci_node" not in json_body:  # the enroll dispatch
                return httpx.Response(200, json={"dispatched": True})
            applied = dict(json_body["ci_node"], canonical_converge=False)
            return httpx.Response(200, json={"dispatched": True, "applied": applied})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _fake_post)
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "echo-mismatch-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "canonical_converge": True},
            )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["dispatched"] is False
        assert body["dispatch_error"] == "canonical_converge_echo_mismatch"
        assert body["consent_relay_errors"] == ["canonical_converge_echo_mismatch"]
        assert "with a different value than this save sent" in body["dispatch_detail"]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("field", ["canonical_converge", "model_access"])
    @pytest.mark.parametrize(
        "value",
        ["yes", "on", "1", 1, "true"],
        ids=["yes", "on", "str1", "int1", "true"],
    )
    async def test_a_non_boolean_choice_is_refused_by_the_route(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        field: str,
        value: object,
    ) -> None:
        """A consent or grant is a JSON boolean and nothing else: the lax
        coercion that read ``"yes"`` as a grant is refused with a 422, nothing
        is saved and nothing reaches coord."""
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, f"strict-{field}-box")
            url = f"{API_PREFIX}/machines/{machine_id}/ci-node"
            r = await client.put(url, json={"enabled": True, field: value})
            assert r.status_code == 422, r.text
            assert "/devenv/ci-node-dispatch" not in captured
            r = await client.get(url)
            assert r.json()["configured"] is False


class _CiNodeCoordTransport:
    """Stands in for ``httpx.AsyncClient`` UNDER ``post_to_coord``.

    The enroll dispatch gets a 200; every CI-node dispatch attempt gets
    ``answer``. Stubbing the transport rather than ``post_to_coord`` keeps the
    proxy's gateway-retry policy in the path, which is where a 502 is decided.
    """

    def __init__(self, answer: httpx.Response) -> None:
        self.answer = answer
        self.ci_node_attempts = 0

    def __call__(self, *args, **kwargs) -> _CiNodeCoordTransport:
        return self

    async def __aenter__(self) -> _CiNodeCoordTransport:
        return self

    async def __aexit__(self, *exc) -> bool:
        return False

    def scoped_httpx(self) -> object:
        """An ``httpx`` stand-in for ``coord_proxy`` ONLY: ``AsyncClient`` is
        this transport, every other attribute the real module's. Patching
        ``httpx.AsyncClient`` itself would also replace the test's own ASGI
        client, which is an ``httpx.AsyncClient`` too."""
        transport = self

        class _ScopedHttpx:
            AsyncClient = transport

            def __getattr__(self, name: str) -> object:
                return getattr(httpx, name)

        return _ScopedHttpx()

    async def post(self, url: str, **kwargs) -> httpx.Response:
        if url.endswith("/devenv/ci-node-dispatch"):
            self.ci_node_attempts += 1
            return self.answer
        return httpx.Response(200, json={"dispatched": True})


_STORED_DETAIL = (
    "A runner that fetches saved settings on connect receives them the next "
    "time it connects; otherwise apply them again once it is connected."
)
_COORD_PUBLISH_FAILED_MESSAGE = "The directive could not be published (redis down)."


def _publish_failed(status: int, extra: dict) -> httpx.Response:
    body = {
        "error": "directive_publish_failed",
        "message": _COORD_PUBLISH_FAILED_MESSAGE,
    }
    body.update(extra)
    return httpx.Response(status, json=body)


class TestCiNodeStoredButUnpublished:
    """Under plan ``2026-11-22-ci-node-directive-replays-on-connect`` Phase 2,
    coord stores every accepted CI-node directive before publishing it, and the
    runner fetches the stored one on connect (Phase 3). A failed publish after a
    successful store is a 502 carrying ``stored: true``: the PUT must say the
    machine applies the settings on its next connect, under its own
    ``dispatch_error``, not report a refusal or an unreachable coord (Phase
    2b). Every other answer keeps today's reading exactly, which is what makes
    this safe to deploy before coord emits the field.

    These run through the real ``post_to_coord`` (only its transport and its
    backoff sleep are stubbed), because that proxy retries every 502 as a
    gateway failure unless the caller recognises it."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    async def _put(
        self, async_db_session, test_user, monkeypatch, answer, name
    ) -> tuple[dict, int]:
        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _CiNodeCoordTransport(answer)
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        with patch_coord_proxy_sleep():
            async with _bearer_client(app) as client:
                machine_id = await self._machine(client, device_id, name)
                r = await client.put(
                    f"{API_PREFIX}/machines/{machine_id}/ci-node",
                    json={"enabled": True},
                )
        assert r.status_code == 200, r.text
        return r.json(), transport.ci_node_attempts

    @pytest.mark.asyncio
    async def test_ci_node_stored_but_unpublished_applies_on_next_connect(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        body, attempts = await self._put(
            async_db_session,
            test_user,
            monkeypatch,
            _publish_failed(502, {"stored": True}),
            "stored-502-box",
        )
        # Coord's own answer, taken on the first attempt: not retried (each
        # retry would store and try to publish the directive again).
        assert attempts == 1
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 502
        # A web-owned code, distinct from coord's refusal code, so a client
        # can tell deferred from refused without reading prose.
        assert body["dispatch_error"] == "stored_for_next_connect"
        assert body["dispatch_detail"] == _STORED_DETAIL
        # Nothing reached the machine now, so nothing may read as "sent".
        assert body["dispatched_at"] is None
        assert body["requested"]["enabled"] is True

    @pytest.mark.asyncio
    async def test_ci_node_stored_keeps_an_earlier_dispatched_at(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A machine sent settings before keeps that send's timestamp when a
        later save is stored but not published."""
        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _CiNodeCoordTransport(
            httpx.Response(200, json={"dispatched": True})
        )
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        with patch_coord_proxy_sleep():
            async with _bearer_client(app) as client:
                machine_id = await self._machine(client, device_id, "earlier-box")
                url = f"{API_PREFIX}/machines/{machine_id}/ci-node"
                first = await client.put(url, json={"enabled": True})
                assert first.status_code == 200, first.text
                sent_at = first.json()["dispatched_at"]
                assert sent_at is not None
                transport.answer = _publish_failed(502, {"stored": True})
                second = await client.put(url, json={"enabled": False})
        assert second.status_code == 200, second.text
        body = second.json()
        assert body["dispatch_error"] == "stored_for_next_connect"
        assert body["dispatched_at"] == sent_at

    @pytest.mark.asyncio
    async def test_ci_node_set_config_handler_reports_stored_for_next_connect(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """The same outcome, entered through the route handler itself (what
        the FastAPI router calls) with the real ``post_to_coord`` below it."""
        from starlette.requests import Request

        from app.api.deps import ActorPrincipal
        from app.api.v1.endpoints.devenv import set_ci_node_config
        from app.schemas.devenv import CiNodeConfig

        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _CiNodeCoordTransport(_publish_failed(502, {"stored": True}))
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "handler-box")
        request = Request(
            {
                "type": "http",
                "method": "PUT",
                "path": f"{API_PREFIX}/machines/{machine_id}/ci-node",
                "headers": [(b"authorization", f"Bearer {_CALLER_TOKEN}".encode())],
                "query_string": b"",
            }
        )
        with patch_coord_proxy_sleep():
            response = await set_ci_node_config(
                UUID(machine_id),
                CiNodeConfig(enabled=True),
                request,
                db=async_db_session,
                principal=ActorPrincipal(user=test_user, kind="operator"),
            )
        assert transport.ci_node_attempts == 1
        assert response.dispatched is False
        assert response.dispatch_status == 502
        assert response.dispatch_error == "stored_for_next_connect"
        assert response.dispatch_detail == _STORED_DETAIL

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "answer",
        [
            _publish_failed(502, {}),
            _publish_failed(502, {"stored": False}),
            _publish_failed(502, {"stored": "true"}),
            httpx.Response(502, content=b"<html>bad gateway</html>"),
            httpx.Response(502, json=[{"stored": True}]),
            httpx.Response(502, json={"error": "other", "stored": True}),
            _publish_failed(503, {"stored": True}),
            _publish_failed(504, {"stored": True}),
        ],
        ids=[
            "absent_older_coord",
            "stored_false",
            "stored_not_a_bool",
            "unparseable_body",
            "non_object_body",
            "stored_beside_another_error_code",
            "stored_beside_a_503",
            "stored_beside_a_504",
        ],
    )
    async def test_ci_node_502_without_stored_true_reads_as_today(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        answer: httpx.Response,
    ) -> None:
        """Today a 502 is a gateway failure to ``post_to_coord``: retried to
        exhaustion, then reported as coord being unavailable. Unchanged."""
        body, attempts = await self._put(
            async_db_session, test_user, monkeypatch, answer, "not-stored-502-box"
        )
        assert attempts == 3
        assert body["dispatched"] is False
        assert body["dispatch_status"] is None
        assert body["dispatch_error"] is None
        assert body["dispatch_detail"] == (
            "Coord is temporarily unavailable (likely a rolling deploy); retry shortly."
        )
        assert body["dispatched_at"] is None

    @pytest.mark.asyncio
    @pytest.mark.parametrize("status", [400, 404], ids=["a_400", "a_404"])
    async def test_ci_node_stored_beside_a_refusal_is_still_a_refusal(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        status: int,
    ) -> None:
        body, attempts = await self._put(
            async_db_session,
            test_user,
            monkeypatch,
            _publish_failed(status, {"stored": True}),
            f"stored-beside-{status}-box",
        )
        assert attempts == 1
        assert body["dispatched"] is False
        assert body["dispatch_status"] == status
        assert body["dispatch_error"] == "directive_publish_failed"
        # Today's reading: coord's own message, verbatim.
        assert body["dispatch_detail"] == _COORD_PUBLISH_FAILED_MESSAGE

    @pytest.mark.asyncio
    async def test_ci_node_200_carrying_stored_true_is_delivered_as_today(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        body, attempts = await self._put(
            async_db_session,
            test_user,
            monkeypatch,
            httpx.Response(200, json={"dispatched": True, "stored": True}),
            "stored-200-box",
        )
        assert attempts == 1
        assert body["dispatched"] is True
        assert body["dispatch_error"] is None
        assert body["dispatched_at"] is not None


_SUPERSEDED_DETAIL = (
    "The coordinator already holds a newer settings change for this machine "
    "and will use it instead of this one, so the settings saved here may not "
    "be what the machine is using."
)
_SUPERSEDED_BODY = {"dispatched": False, "stored": False, "superseded_by_newer": True}


class TestCiNodeSupersededByNewer:
    """Coord answers 200 ``{"dispatched": false, "superseded_by_newer": true}``
    when a concurrent, newer directive for the same device won its store race
    (qontinui-coord#4406): nothing was published for THIS request, so the PUT
    must not report it as delivered. A 2xx whose body carries no
    ``dispatched: false`` keeps today's delivered reading."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    async def _two_puts(
        self,
        async_db_session,
        test_user,
        monkeypatch,
        second_answer,
        name,
        second_payload: dict | None = None,
    ) -> tuple[str, dict, int]:
        """A first PUT coord delivers, then a second PUT answered with
        ``second_answer``. Returns the first send's ``dispatched_at``, the
        second PUT's body, and the dispatch attempt count."""
        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _CiNodeCoordTransport(
            httpx.Response(200, json={"dispatched": True})
        )
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        with patch_coord_proxy_sleep():
            async with _bearer_client(app) as client:
                machine_id = await self._machine(client, device_id, name)
                url = f"{API_PREFIX}/machines/{machine_id}/ci-node"
                first = await client.put(url, json={"enabled": True})
                assert first.status_code == 200, first.text
                sent_at = first.json()["dispatched_at"]
                assert sent_at is not None
                transport.answer = second_answer
                second = await client.put(
                    url, json=second_payload or {"enabled": False}
                )
        assert second.status_code == 200, second.text
        return sent_at, second.json(), transport.ci_node_attempts

    @pytest.mark.asyncio
    async def test_superseded_200_is_not_delivered(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        sent_at, body, attempts = await self._two_puts(
            async_db_session,
            test_user,
            monkeypatch,
            httpx.Response(200, json=_SUPERSEDED_BODY),
            "superseded-box",
        )
        assert attempts == 2
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 200
        assert body["dispatch_error"] == "superseded_by_newer"
        assert body["dispatch_detail"] == _SUPERSEDED_DETAIL
        # Nothing was published for this request: the earlier send's
        # timestamp stands.
        assert body["dispatched_at"] == sent_at
        # The save itself still landed.
        assert body["requested"]["enabled"] is False

    @pytest.mark.asyncio
    async def test_superseded_wins_over_the_model_access_relay_check(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """A superseded body carries no ``applied`` echo, so a save that set
        ``model_access`` would read as ``model_access_unconfirmed`` if the
        relay check ran first. It must read as superseded."""
        sent_at, body, _ = await self._two_puts(
            async_db_session,
            test_user,
            monkeypatch,
            httpx.Response(200, json=_SUPERSEDED_BODY),
            "superseded-model-access-box",
            second_payload={"enabled": False, "model_access": True},
        )
        assert body["dispatched"] is False
        assert body["dispatch_error"] == "superseded_by_newer"
        assert body["dispatched_at"] == sent_at

    @pytest.mark.asyncio
    async def test_dispatched_false_without_a_known_reason_is_not_delivered(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """``dispatched: false`` with no ``superseded_by_newer: true`` is still
        not a delivery, and is not given the superseded copy."""
        sent_at, body, _ = await self._two_puts(
            async_db_session,
            test_user,
            monkeypatch,
            httpx.Response(
                200, json={"dispatched": False, "superseded_by_newer": "yes"}
            ),
            "not-dispatched-box",
        )
        assert body["dispatched"] is False
        assert body["dispatch_status"] == 200
        assert body["dispatch_error"] == "coord_not_dispatched"
        assert body["dispatched_at"] == sent_at

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "answer",
        [
            httpx.Response(200, json={"dispatched": True}),
            httpx.Response(200, json={"ok": True}),
            httpx.Response(200, json={"dispatched": "false"}),
            httpx.Response(200, json=[{"dispatched": False}]),
            httpx.Response(200, content=b"accepted"),
        ],
        ids=[
            "dispatched_true",
            "field_absent_older_coord",
            "dispatched_not_a_bool",
            "non_object_body",
            "non_json_body",
        ],
    )
    async def test_200_without_dispatched_false_is_delivered_as_today(
        self,
        async_db_session: AsyncSession,
        test_user,
        monkeypatch,
        answer: httpx.Response,
    ) -> None:
        sent_at, body, attempts = await self._two_puts(
            async_db_session, test_user, monkeypatch, answer, "delivered-box"
        )
        assert attempts == 2
        assert body["dispatched"] is True
        assert body["dispatch_error"] is None
        assert body["dispatched_at"] is not None
        assert body["dispatched_at"] >= sent_at


_REFUSAL_MESSAGE = "The repo allowlist may not contain a wildcard."


class _NestedSaveTransport(_CiNodeCoordTransport):
    """Coord for a lost race: the FIRST CI-node dispatch (save A's) issues a
    whole second PUT (save B) through the app before it answers ``answer``.

    The tests share one ``db_session`` through an in-process ASGI client, so
    two requests cannot interleave on their own; running B inside A's
    ``post_to_coord`` is what puts a newer save between A's save and A's
    verdict write. B's own dispatch is answered ``nested_answer``."""

    def __init__(self, answer: httpx.Response, nested_answer: httpx.Response) -> None:
        super().__init__(answer)
        self.nested_answer = nested_answer
        self.client: httpx.AsyncClient | None = None
        self.url = ""
        self.nested_payload: dict = {}
        self.nested_body: dict | None = None
        self._armed = False

    def arm(self, client: httpx.AsyncClient, url: str, payload: dict) -> None:
        self.client, self.url, self.nested_payload = client, url, payload
        self._armed = True

    async def post(self, url: str, **kwargs) -> httpx.Response:
        if url.endswith("/devenv/ci-node-dispatch") and self._armed:
            self._armed = False
            self.ci_node_attempts += 1
            outer = self.answer
            self.answer = self.nested_answer
            assert self.client is not None
            r = await self.client.put(self.url, json=self.nested_payload)
            assert r.status_code == 200, r.text
            self.nested_body = r.json()
            self.answer = outer
            return outer
        return await super().post(url, **kwargs)


class TestCiNodeDispatchVerdictSurvivesReload:
    """Plan ``2026-11-25-ci-node-dispatch-verdict-survives-reload`` Phase 2:
    the PUT stores its dispatch verdict on the machine row, keyed to the save
    it is about, and a GET serves it back in ``dispatch_status`` /
    ``dispatch_error`` / ``dispatch_detail`` with ``dispatched`` still
    ``None``. Before this a GET carried no verdict, so after a reload the
    panel re-enabled exactly the re-send a superseded PUT forbids."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return str(r.json()["machine"]["id"])

    async def _put_then_get(
        self,
        async_db_session,
        test_user,
        monkeypatch,
        answers: list[httpx.Response],
        name: str,
    ) -> tuple[list[dict], dict]:
        """One PUT per answer (alternating ``enabled``), then a GET."""
        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _CiNodeCoordTransport(answers[0])
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        puts: list[dict] = []
        with patch_coord_proxy_sleep():
            async with _bearer_client(app) as client:
                machine_id = await self._machine(client, device_id, name)
                url = f"{API_PREFIX}/machines/{machine_id}/ci-node"
                for i, answer in enumerate(answers):
                    transport.answer = answer
                    r = await client.put(url, json={"enabled": i % 2 == 0})
                    assert r.status_code == 200, r.text
                    puts.append(r.json())
                got = await client.get(url)
        assert got.status_code == 200, got.text
        return puts, got.json()

    @pytest.mark.asyncio
    async def test_superseded_verdict_survives_a_reload(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(a)"""
        _, body = await self._put_then_get(
            async_db_session,
            test_user,
            monkeypatch,
            [httpx.Response(200, json=_SUPERSEDED_BODY)],
            "reload-superseded-box",
        )
        # A read attempted nothing, so it never claims an attempt.
        assert body["dispatched"] is None
        assert body["dispatch_status"] == 200
        assert body["dispatch_error"] == "superseded_by_newer"
        assert body["dispatch_detail"] == _SUPERSEDED_DETAIL
        assert body["dispatched_at"] is None
        assert body["consent_relay_errors"] is None

    @pytest.mark.asyncio
    async def test_refusal_verdict_survives_a_reload(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(b) a fixable 400 refusal keeps coord's status, code and message."""
        _, body = await self._put_then_get(
            async_db_session,
            test_user,
            monkeypatch,
            [
                httpx.Response(
                    400,
                    json={
                        "error": "repo_allowlist_wildcard",
                        "message": _REFUSAL_MESSAGE,
                    },
                )
            ],
            "reload-refused-box",
        )
        assert body["dispatched"] is None
        assert body["dispatch_status"] == 400
        assert body["dispatch_error"] == "repo_allowlist_wildcard"
        assert body["dispatch_detail"] == _REFUSAL_MESSAGE

    @pytest.mark.asyncio
    async def test_stored_for_next_connect_verdict_survives_a_reload(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(b) the deferred outcome, too."""
        _, body = await self._put_then_get(
            async_db_session,
            test_user,
            monkeypatch,
            [_publish_failed(502, {"stored": True})],
            "reload-stored-box",
        )
        assert body["dispatched"] is None
        assert body["dispatch_status"] == 502
        assert body["dispatch_error"] == "stored_for_next_connect"
        assert body["dispatch_detail"] == _STORED_DETAIL
        assert body["dispatched_at"] is None

    @pytest.mark.asyncio
    async def test_a_later_delivered_save_clears_the_verdict(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(c)"""
        puts, body = await self._put_then_get(
            async_db_session,
            test_user,
            monkeypatch,
            [
                httpx.Response(200, json=_SUPERSEDED_BODY),
                httpx.Response(200, json={"dispatched": True}),
            ],
            "reload-cleared-box",
        )
        assert puts[0]["dispatch_error"] == "superseded_by_newer"
        assert puts[1]["dispatched"] is True
        assert body["dispatched"] is None
        assert body["dispatch_status"] is None
        assert body["dispatch_error"] is None
        assert body["dispatch_detail"] is None
        assert body["dispatched_at"] == puts[1]["dispatched_at"]
        assert body["dispatched_at"] is not None

    @pytest.mark.asyncio
    async def test_a_transport_failure_records_no_verdict(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(e) coord never answered: no code to store, and the previous
        save's verdict is not left attached to these settings either."""
        puts, body = await self._put_then_get(
            async_db_session,
            test_user,
            monkeypatch,
            [
                httpx.Response(200, json=_SUPERSEDED_BODY),
                # A bare 502 is a gateway failure: retried, then a transport error.
                httpx.Response(502, content=b"<html>bad gateway</html>"),
            ],
            "reload-transport-box",
        )
        assert puts[1]["dispatch_status"] is None
        assert puts[1]["dispatch_error"] is None
        assert body["dispatched"] is None
        assert body["dispatch_status"] is None
        assert body["dispatch_error"] is None
        assert body["dispatch_detail"] is None
        assert body["dispatched_at"] is None

    @pytest.mark.asyncio
    async def test_a_row_with_no_verdict_reads_as_before(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(f) a saved config whose verdict columns are NULL (a row from before
        the columns) reads exactly as a GET always has."""
        from sqlalchemy import update as sa_update

        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "reload-legacy-box")
            await async_db_session.execute(
                sa_update(Machine)
                .where(Machine.id == UUID(machine_id))
                .values(
                    ci_node_config={"enabled": True},
                    ci_node_requested_at=datetime.now(UTC),
                    ci_node_dispatch_status=None,
                    ci_node_dispatch_error=None,
                    ci_node_dispatch_detail=None,
                )
            )
            await async_db_session.commit()
            # The Core UPDATE bypassed the identity map: reload the row the
            # endpoint will be handed.
            row = await async_db_session.get(Machine, UUID(machine_id))
            assert row is not None
            await async_db_session.refresh(row)
            r = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["configured"] is True
        assert body["requested"]["enabled"] is True
        assert body["dispatched"] is None
        assert body["dispatch_status"] is None
        assert body["dispatch_error"] is None
        assert body["dispatch_detail"] is None
        assert body["dispatched_at"] is None
        assert body["consent_relay_errors"] is None

    async def _lost_race(
        self,
        async_db_session,
        test_user,
        monkeypatch,
        *,
        a_answer: httpx.Response,
        b_answer: httpx.Response,
        name: str,
    ) -> tuple[dict, dict, dict]:
        """Save A, then — while A's dispatch is in flight — save B, which
        dispatches and records its verdict first. Returns (A's PUT body,
        B's PUT body, a GET after both)."""
        app = _build_app(db_session=async_db_session, user=test_user)
        transport = _NestedSaveTransport(a_answer, b_answer)
        monkeypatch.setattr("app.services.coord_proxy.httpx", transport.scoped_httpx())
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        with patch_coord_proxy_sleep():
            async with _bearer_client(app) as client:
                machine_id = await self._machine(client, device_id, name)
                url = f"{API_PREFIX}/machines/{machine_id}/ci-node"
                transport.arm(client, url, {"enabled": False})
                a = await client.put(url, json={"enabled": True})
                assert a.status_code == 200, a.text
                got = await client.get(url)
        assert got.status_code == 200, got.text
        assert transport.ci_node_attempts == 2
        assert transport.nested_body is not None
        return a.json(), transport.nested_body, got.json()

    @pytest.mark.asyncio
    async def test_a_stale_verdict_does_not_overwrite_a_newer_saves_slot(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(d) B (newer) is refused; A (older) then comes back superseded. The
        GET must show B's refusal: A's verdict is about settings that are no
        longer the saved ones."""
        a, b, body = await self._lost_race(
            async_db_session,
            test_user,
            monkeypatch,
            a_answer=httpx.Response(200, json=_SUPERSEDED_BODY),
            b_answer=httpx.Response(
                400,
                json={"error": "repo_allowlist_wildcard", "message": _REFUSAL_MESSAGE},
            ),
            name="race-verdict-box",
        )
        # Each caller still gets its own in-hand verdict.
        assert a["dispatch_error"] == "superseded_by_newer"
        assert b["dispatch_error"] == "repo_allowlist_wildcard"
        # The saved settings are B's, and so is the stored verdict.
        assert body["requested"]["enabled"] is False
        assert body["requested_at"] == b["requested_at"]
        assert body["dispatch_status"] == 400
        assert body["dispatch_error"] == "repo_allowlist_wildcard"
        assert body["dispatch_detail"] == _REFUSAL_MESSAGE

    @pytest.mark.asyncio
    async def test_a_stale_delivery_does_not_move_dispatched_at(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """(g) B (newer) is superseded, so its settings were never sent; A
        (older) then comes back delivered. ``dispatched_at`` must not move past
        B's save, or the panel would read B's settings as sent — and A's
        all-NULL "delivered" verdict must not clear B's."""
        a, _b, body = await self._lost_race(
            async_db_session,
            test_user,
            monkeypatch,
            a_answer=httpx.Response(200, json={"dispatched": True}),
            b_answer=httpx.Response(200, json=_SUPERSEDED_BODY),
            name="race-dispatched-at-box",
        )
        assert a["dispatched"] is True
        assert body["requested"]["enabled"] is False
        assert body["dispatched_at"] is None
        assert body["dispatch_error"] == "superseded_by_newer"


async def _new_user(db: AsyncSession, label: str):
    """Create + persist a real ``auth.users`` row (devenv FKs require one)."""
    from app.models.user import User

    user = User(
        email=f"{label}_{uuid4()}@example.com",
        username=f"{label}_{uuid4().hex[:8]}",
        full_name=f"{label} user",
        is_active=True,
        is_verified=True,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _new_org(db: AsyncSession, owner):
    """Create an ``auth.organizations`` row owned by ``owner``."""
    from app.models.organization import Organization

    org = Organization(
        name=f"Org {uuid4().hex[:8]}",
        slug=f"org-{uuid4().hex[:12]}",
        owner_id=owner.id,
        settings={},
        is_active=True,
    )
    db.add(org)
    await db.commit()
    await db.refresh(org)
    return org


async def _add_member(db: AsyncSession, org, user, role: str) -> None:
    """Add a ``auth.team_members`` row (org, user, role)."""
    from app.models.organization import TeamMember

    db.add(
        TeamMember(
            organization_id=org.id,
            user_id=user.id,
            role=role,
            permissions={},
        )
    )
    await db.commit()


class TestOrgSharing:
    """P4 — org/team sharing of environments via ``organization_id``.

    Org + membership rows are created directly through the models (no need
    to drive the org endpoints). The devenv access model under test:
    owner/admin/member → edit, viewer → view-only (403 ``read_only_access``
    on edit routes), helper → no devenv access (404), non-member → 404.
    Sharing/unsharing itself is owner-only.
    """

    async def _seed_shared_env(
        self, db: AsyncSession, owner, *, role_members: dict | None = None
    ) -> tuple[Organization, str]:
        """Create an org (owner enrolled with role ``owner``) + a shared env.

        ``role_members`` maps user -> role for extra memberships. Returns
        ``(org, env_id)``. The org is typed as what ``_new_org`` builds — an
        ``object`` annotation here made ``org.id`` at the call sites a mypy
        ``attr-defined`` error under the pre-commit hook's file-scoped run.
        """
        org = await _new_org(db, owner)
        await _add_member(db, org, owner, "owner")
        for user, role in (role_members or {}).items():
            await _add_member(db, org, user, role)

        app = _build_app(db_session=db, user=owner)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": f"Shared-{uuid4().hex[:8]}", "description": None},
            )
            assert r.status_code == 201, r.text
            env_id = r.json()["id"]
            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"organization_id": str(org.id)},
            )
            assert r.status_code == 200, r.text
            assert r.json()["organization_id"] == str(org.id)
        return org, env_id

    @pytest.mark.asyncio
    async def test_shared_env_visible_to_member(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """An org-shared env is readable + listed for a ``member``."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["owner_user_id"] == str(test_user.id)
            r = await client.get(f"{API_PREFIX}/environments")
            assert env_id in {e["id"] for e in r.json()}

    @pytest.mark.asyncio
    async def test_not_visible_to_non_member(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A user outside the org gets the never-leak 404."""
        _org, env_id = await self._seed_shared_env(async_db_session, test_user)
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_helper_gets_nothing(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """``helper`` has no devenv access at all — same 404 as a non-member."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "helper"}
        )
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 404, r.text
            r = await client.get(f"{API_PREFIX}/environments")
            assert env_id not in {e["id"] for e in r.json()}

    @pytest.mark.asyncio
    async def test_viewer_can_get_but_not_edit(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """``viewer`` reads the shared env but edit routes 403 read_only_access."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "viewer"}
        )
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 200, r.text

            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"description": "viewer edit attempt"},
            )
            assert r.status_code == 403, r.text
            assert r.json()["detail"]["code"] == "read_only_access"

            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": str(uuid4())},
            )
            assert r.status_code == 403, r.text
            assert r.json()["detail"]["code"] == "read_only_access"

    @pytest.mark.asyncio
    async def test_member_can_set_canonical_and_is_audited(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A ``member`` sets canonical on a shared env (owner's machine) and
        the canonical change log attributes the change to the member."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        # Owner enrolls a machine + pushes a config for the shared env.
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            r = await client.post(
                f"{API_PREFIX}/machines",
                json={"name": f"owner-box-{uuid4().hex[:6]}"},
            )
            body = r.json()
            machine_id = body["id"]
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": body["enrollment_code"]},
            )
            key = r.json()["machine_key"]
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.13"}}),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code == 200, r.text

        # The member designates that (foreign-owned) machine as canonical.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": machine_id},
            )
            assert r.status_code == 200, r.text
            assert r.json()["canonical_machine_id"] == machine_id

            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 1
            assert hist[0]["to_machine_id"] == machine_id
            assert hist[0]["changed_by_user_id"] == str(second_user.id)

    @pytest.mark.asyncio
    async def test_owner_can_share_and_unshare(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """Owner shares (set) then unshares (explicit null); member loses access."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            # Unshare via explicit null (exclude_unset distinguishes it from
            # field-absent).
            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"organization_id": None},
            )
            assert r.status_code == 200, r.text
            assert r.json()["organization_id"] is None
        # The former member can no longer see it.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}")
            assert r.status_code == 404, r.text

    @pytest.mark.asyncio
    async def test_member_cannot_change_sharing(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """Sharing is the OWNER's call — an edit-capable member gets 403."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"organization_id": None},
            )
            assert r.status_code == 403, r.text
            assert r.json()["detail"]["code"] == "owner_only_operation"

    @pytest.mark.asyncio
    async def test_share_into_foreign_org_rejected(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """Sharing into an org the owner has no edit membership in → 403,
        on both the update route and create-with-org."""
        foreign_org = await _new_org(async_db_session, second_user)
        await _add_member(async_db_session, foreign_org, second_user, "owner")

        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": f"Mine-{uuid4().hex[:8]}", "description": None},
            )
            env_id = r.json()["id"]
            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"organization_id": str(foreign_org.id)},
            )
            assert r.status_code == 403, r.text
            assert r.json()["detail"]["code"] == "organization_access_denied"

            r = await client.post(
                f"{API_PREFIX}/environments",
                json={
                    "name": f"Born-shared-{uuid4().hex[:8]}",
                    "organization_id": str(foreign_org.id),
                },
            )
            assert r.status_code == 403, r.text
            assert r.json()["detail"]["code"] == "organization_access_denied"

    @pytest.mark.asyncio
    async def test_drift_on_shared_env_visible_to_member(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """Drift on a shared env shows the owner's machines to a member."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        # Owner: two machines with configs, canonical = A.
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            machines = {}
            for name, py in (("drift-a", "3.13"), ("drift-b", "3.11")):
                r = await client.post(
                    f"{API_PREFIX}/machines",
                    json={"name": f"{name}-{uuid4().hex[:6]}"},
                )
                body = r.json()
                r = await client.post(
                    f"{API_PREFIX}/agent/enroll",
                    json={"enrollment_code": body["enrollment_code"]},
                )
                key = r.json()["machine_key"]
                r = await client.put(
                    f"{API_PREFIX}/agent/environments/{env_id}/config",
                    json=_config_body({"versions": {"python": py}}),
                    headers={"X-Machine-Key": key},
                )
                assert r.status_code == 200, r.text
                machines[name] = body["id"]
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": machines["drift-a"]},
            )
            assert r.status_code == 200, r.text

        # Member: reads env drift + single-machine drift for the owner's box.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(f"{API_PREFIX}/environments/{env_id}/drift")
            assert r.status_code == 200, r.text
            drift = r.json()
            assert drift["canonical_machine_id"] == machines["drift-a"]
            assert len(drift["reports"]) == 1
            assert drift["reports"][0]["machine_id"] == machines["drift-b"]
            assert drift["reports"][0]["in_sync"] is False

            r = await client.get(
                f"{API_PREFIX}/environments/{env_id}/drift/{machines['drift-b']}"
            )
            assert r.status_code == 200, r.text
            assert r.json()["machine_id"] == machines["drift-b"]

    @pytest.mark.asyncio
    async def test_config_history_on_shared_env_visible_to_member(
        self, async_db_session: AsyncSession, test_user, second_user, third_user
    ) -> None:
        """Config-history is authorized through the ENVIRONMENT, like drift.

        The config-history routes predate org sharing and were owner-scoped.
        They resolve through ``_resolve_env_machine_or_404``, which now goes
        through ``get_viewable`` — so a member reads the owner's machine
        timeline on a shared env, while a non-member still 404s on the env.
        """
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        # Owner: one machine that reports two DISTINCT configs (two captures).
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            r = await client.post(
                f"{API_PREFIX}/machines", json={"name": f"hist-{uuid4().hex[:6]}"}
            )
            machine_id = r.json()["id"]
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": r.json()["enrollment_code"]},
            )
            key = r.json()["machine_key"]
            for py in ("3.13", "3.11"):
                r = await client.put(
                    f"{API_PREFIX}/agent/environments/{env_id}/config",
                    json=_config_body({"versions": {"python": py}}),
                    headers={"X-Machine-Key": key},
                )
                assert r.status_code == 200, r.text

        history_url = (
            f"{API_PREFIX}/environments/{env_id}/machines/{machine_id}/config-history"
        )

        # Member: sees the owner's machine timeline through the shared env.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(history_url)
            assert r.status_code == 200, r.text
            assert len(r.json()) == 2

        # Non-member: the env is not viewable, so it does not exist to them.
        app3 = _build_app(db_session=async_db_session, user=third_user)
        async with _client(app3) as client:
            r = await client.get(history_url)
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_member_machine_agent_report_and_pull_on_shared_env(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A member's machine (bound to the owner's shared env) can report
        config and pull the canonical config through the agent surface; a
        demotion to viewer kills report (404, never-leak), removal kills the
        pull too."""
        from sqlalchemy import select as sa_select

        from app.models.organization import TeamMember

        org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )

        # Owner: a machine with config, designated canonical (the pull target).
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            r = await client.post(
                f"{API_PREFIX}/machines",
                json={"name": f"own-canon-{uuid4().hex[:6]}"},
            )
            owner_machine = r.json()
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": owner_machine["enrollment_code"]},
            )
            owner_key = r.json()["machine_key"]
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.13"}}),
                headers={"X-Machine-Key": owner_key},
            )
            assert r.status_code == 200, r.text
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": owner_machine["id"]},
            )
            assert r.status_code == 200, r.text

        # Member: their own machine, explicitly bound to the SHARED env.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.post(
                f"{API_PREFIX}/machines",
                json={
                    "name": f"member-box-{uuid4().hex[:6]}",
                    "environment_id": env_id,
                },
            )
            assert r.status_code == 201, r.text
            member_machine = r.json()
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={"enrollment_code": member_machine["enrollment_code"]},
            )
            assert r.status_code == 200, r.text
            # Explicit binding resolves the FOREIGN (shared) env at enroll.
            assert r.json()["environment_id"] == env_id
            member_key = r.json()["machine_key"]

            # Report config into the shared env (owner has edit via `member`).
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.12"}}),
                headers={"X-Machine-Key": member_key},
            )
            assert r.status_code == 200, r.text

            # Pull the canonical config — canonical machine belongs to the
            # env owner, and its name still resolves.
            r = await client.get(
                f"{API_PREFIX}/agent/environments/{env_id}/canonical-config",
                headers={"X-Machine-Key": member_key},
            )
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["canonical_machine_id"] == owner_machine["id"]
            assert body["canonical_machine_name"] == owner_machine["name"]
            assert body["sections"]["versions"]["python"] == "3.13"

            # Demote the member to viewer: report loses edit -> 404
            # (never-leak on the agent surface), but the pull (view) stays.
            membership = (
                await async_db_session.execute(
                    sa_select(TeamMember).where(
                        TeamMember.organization_id == org.id,
                        TeamMember.user_id == second_user.id,
                    )
                )
            ).scalar_one()
            membership.role = "viewer"
            await async_db_session.commit()

            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.12"}}),
                headers={"X-Machine-Key": member_key},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

            r = await client.get(
                f"{API_PREFIX}/agent/environments/{env_id}/canonical-config",
                headers={"X-Machine-Key": member_key},
            )
            assert r.status_code == 200, r.text

            # Remove the membership entirely: the pull 404s too.
            await async_db_session.delete(membership)
            await async_db_session.commit()
            r = await client.get(
                f"{API_PREFIX}/agent/environments/{env_id}/canonical-config",
                headers={"X-Machine-Key": member_key},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_member_cannot_bind_shared_env_to_private_app(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """PATCHing a shared env's application_id to an app the ENV OWNER
        cannot view (the member's private app) → 404 application_not_found."""
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={second_user: "member"}
        )
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.post(
                f"{API_PREFIX}/applications",
                json={
                    "name": "Member Private",
                    "slug": f"member-private-{uuid4().hex[:8]}",
                    "description": None,
                },
            )
            assert r.status_code == 201, r.text
            private_app_id = r.json()["id"]

            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"application_id": private_app_id},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "application_not_found"

    @pytest.mark.asyncio
    async def test_admin_role_user_can_edit(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """An ``admin`` member may update shared-env content (not sharing)."""
        admin_user = await _new_user(async_db_session, "admin")
        _org, env_id = await self._seed_shared_env(
            async_db_session, test_user, role_members={admin_user: "admin"}
        )
        app2 = _build_app(db_session=async_db_session, user=admin_user)
        async with _client(app2) as client:
            r = await client.patch(
                f"{API_PREFIX}/environments/{env_id}",
                json={"description": "edited by admin"},
            )
            assert r.status_code == 200, r.text
            assert r.json()["description"] == "edited by admin"


class TestUnknownKeysWire:
    """The unmeasured-key marker survives the agent PUT → JSONB → drift GET.

    The layer-1 tests above cover the classification; this covers the WIRE —
    the field used to be dropped on the floor by ``ConfigEnvelope`` (extra
    fields ignored) and by ``to_stored_config`` (three keys copied), so the
    marker never reached the diff no matter how correct the diff was.
    """

    async def _seed(self, client: httpx.AsyncClient) -> tuple[str, str, str, str]:
        """env + two enrolled machines. Returns (env_id, a_id, key_a, key_b)."""
        r = await client.post(
            f"{API_PREFIX}/environments", json={"name": "Unknowns", "description": None}
        )
        env_id = r.json()["id"]
        r = await client.post(f"{API_PREFIX}/machines", json={"name": "canon"})
        a = r.json()
        r = await client.post(f"{API_PREFIX}/machines", json={"name": "slow-box"})
        b = r.json()
        r = await client.post(
            f"{API_PREFIX}/agent/enroll",
            json={"enrollment_code": a["enrollment_code"], "machine_id": a["id"]},
        )
        key_a = r.json()["machine_key"]
        r = await client.post(
            f"{API_PREFIX}/agent/enroll",
            json={"enrollment_code": b["enrollment_code"], "machine_id": b["id"]},
        )
        key_b = r.json()["machine_key"]
        return env_id, a["id"], key_a, key_b

    @pytest.mark.asyncio
    async def test_unknown_keys_persist_and_reach_the_drift_report(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """A pushed ``unknown_keys`` is stored and turns removed → unknown."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, key_a, key_b = await self._seed(client)

            await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.12", "node": "22"}}),
                headers={"X-Machine-Key": key_a},
            )
            # B measured `node` and matched; its `python` probe timed out. The
            # older behavior called that a critical `removed`.
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body(
                    {"versions": {"node": "22"}},
                    unknown_keys={"versions": ["python"]},
                ),
                headers={"X-Machine-Key": key_b},
            )
            assert r.status_code == 200, r.text

            # Persisted as a sibling of `sections`, not dropped.
            from app.repositories.devenv import config_repo

            row = await config_repo.get(
                async_db_session,
                environment_id=UUID(env_id),
                machine_id=UUID(r.json()["machine_id"]),
            )
            assert row is not None
            assert row.config["unknown_keys"] == {"versions": ["python"]}

            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )
            r = await client.get(f"{API_PREFIX}/environments/{env_id}/drift")
            assert r.status_code == 200, r.text
            drift = r.json()

            report = drift["reports"][0]
            section = next(s for s in report["sections"] if s["section"] == "versions")
            delta = next(d for d in section["deltas"] if d["key"] == "python")
            assert delta["status"] == "unknown"
            assert delta["severity"] == "info"
            # A probe timeout must not report the fleet as critically drifted.
            assert drift["severity"] == "info"
            assert drift["in_sync"] is True

    @pytest.mark.asyncio
    async def test_agent_omitting_the_field_is_unchanged_end_to_end(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """An older agent's push stores no ``unknown_keys`` and still drifts."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, key_a, key_b = await self._seed(client)

            await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {"python": "3.12"}}),
                headers={"X-Machine-Key": key_a},
            )
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=_config_body({"versions": {}}),
                headers={"X-Machine-Key": key_b},
            )
            assert r.status_code == 200, r.text

            from app.repositories.devenv import config_repo

            row = await config_repo.get(
                async_db_session,
                environment_id=UUID(env_id),
                machine_id=UUID(r.json()["machine_id"]),
            )
            assert row is not None
            # Absent, not an empty dict — the stored shape is byte-identical to
            # what a pre-field runner always wrote.
            assert "unknown_keys" not in row.config

            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )
            r = await client.get(f"{API_PREFIX}/environments/{env_id}/drift")
            drift = r.json()
            section = next(
                s for s in drift["reports"][0]["sections"] if s["section"] == "versions"
            )
            delta = next(d for d in section["deltas"] if d["key"] == "python")
            assert delta["status"] == "removed"
            assert delta["severity"] == "critical"
            assert drift["in_sync"] is False


class TestCanonicalAuditAndPull:
    """P1 (pull model) — canonical audit trail + the machine pull surface."""

    async def _seed_env_two_enrolled_machines(
        self, client: httpx.AsyncClient
    ) -> tuple[str, str, str, str, str]:
        """Create env + machines A,B, enroll both, push A's + B's config.

        Returns (env_id, machine_a_id, machine_b_id, key_a, key_b).
        A carries a secret env_contract so pull secret-safety is testable.
        """
        r = await client.post(
            f"{API_PREFIX}/environments", json={"name": "Sync", "description": None}
        )
        env_id = r.json()["id"]

        r = await client.post(f"{API_PREFIX}/machines", json={"name": "machine-a"})
        body_a = r.json()
        machine_a_id, code_a = body_a["id"], body_a["enrollment_code"]
        r = await client.post(f"{API_PREFIX}/machines", json={"name": "machine-b"})
        body_b = r.json()
        machine_b_id, code_b = body_b["id"], body_b["enrollment_code"]

        r = await client.post(
            f"{API_PREFIX}/agent/enroll",
            json={"enrollment_code": code_a, "machine_id": machine_a_id},
        )
        key_a = r.json()["machine_key"]
        r = await client.post(
            f"{API_PREFIX}/agent/enroll",
            json={"enrollment_code": code_b, "machine_id": machine_b_id},
        )
        key_b = r.json()["machine_key"]

        await client.put(
            f"{API_PREFIX}/agent/environments/{env_id}/config",
            json=_config_body(
                {
                    "versions": {"python": "3.13"},
                    "services": {"redis": "6379"},
                    "env_contract": {"DATABASE_URL": "postgres://u:topsecret@h/d"},
                }
            ),
            headers={"X-Machine-Key": key_a},
        )
        await client.put(
            f"{API_PREFIX}/agent/environments/{env_id}/config",
            json=_config_body({"versions": {"python": "3.11"}}),
            headers={"X-Machine-Key": key_b},
        )
        return env_id, machine_a_id, machine_b_id, key_a, key_b

    @pytest.mark.asyncio
    async def test_canonical_changes_are_audited(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Every canonical (re)designation is recorded who/when/from->to;
        a no-op re-designation is not."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, b_id, _, _ = await self._seed_env_two_enrolled_machines(
                client
            )

            # No changes yet.
            r = await client.get(
                f"{API_PREFIX}/environments/{env_id}/canonical-history"
            )
            assert r.status_code == 200, r.text
            assert r.json() == []

            # First designation A: from None -> A, attributed to the user.
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )
            assert r.status_code == 200, r.text
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 1
            assert hist[0]["from_machine_id"] is None
            assert hist[0]["to_machine_id"] == a_id
            assert hist[0]["changed_by_user_id"] == str(test_user.id)
            assert hist[0]["changed_at"].endswith("Z")

            # Re-point to B → a second record with the A -> B transition.
            # NOTE: assert on the SET of transitions, not positional order:
            # this test harness wraps every request in ONE transaction, so
            # Postgres now() (transaction-start time) is identical for both
            # rows and ORDER BY changed_at DESC is a tie. In production each
            # change is its own transaction with a distinct timestamp.
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": b_id},
            )
            assert r.status_code == 200, r.text
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 2
            transitions = {(h["from_machine_id"], h["to_machine_id"]) for h in hist}
            assert transitions == {(None, a_id), (a_id, b_id)}

            # No-op re-designation of B (already canonical) is NOT recorded.
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": b_id},
            )
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 2

    @pytest.mark.asyncio
    async def test_canonical_note_round_trips(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The optional "why" travels from the request into the audit row.

        The column, the response field and the UI row all existed; nothing
        could WRITE one until ``SetCanonicalRequest.note`` did.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, b_id, _, _ = await self._seed_env_two_enrolled_machines(
                client
            )
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id, "note": "  a-box rebuilt on 3.12  "},
            )
            assert r.status_code == 200, r.text

            # A note-less designation stays null (the field is optional).
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": b_id},
            )
            assert r.status_code == 200, r.text

            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            # Same-transaction rows tie on changed_at — key by transition.
            notes = {h["to_machine_id"]: h["note"] for h in hist}
            assert notes[a_id] == "a-box rebuilt on 3.12"  # trimmed
            assert notes[b_id] is None

    @pytest.mark.asyncio
    async def test_blank_canonical_note_is_stored_as_null(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """A whitespace-only note is no note — never an empty string.

        Readers test the note for truthiness (the UI renders the line only
        when it is non-null); `""` would be a third state meaning nothing.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, _, _, _ = await self._seed_env_two_enrolled_machines(client)
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id, "note": "   "},
            )
            assert r.status_code == 200, r.text
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 1
            assert hist[0]["note"] is None

    @pytest.mark.asyncio
    async def test_overlong_canonical_note_is_rejected(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The note is bounded — the audit trail is not a free-text dumping
        ground, and the UI renders it inline."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, _, _, _ = await self._seed_env_two_enrolled_machines(client)
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id, "note": "x" * 501},
            )
            assert r.status_code == 422, r.text

    @pytest.mark.asyncio
    async def test_history_pages_without_gaps_or_repeats(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """limit/offset page the audit trail deterministically.

        The load-bearing part is the ``id`` tiebreaker in the repository sort:
        ``changed_at`` defaults to Postgres ``now()`` (transaction time), so
        these three rows share a timestamp exactly. Ordering on the timestamp
        alone would let the two pages skip or repeat a row.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, b_id, _, _ = await self._seed_env_two_enrolled_machines(
                client
            )
            for machine_id in (a_id, b_id, a_id):
                r = await client.put(
                    f"{API_PREFIX}/environments/{env_id}/canonical",
                    json={"machine_id": machine_id},
                )
                assert r.status_code == 200, r.text

            async def page(limit: int, offset: int) -> list[str]:
                r = await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                    f"?limit={limit}&offset={offset}"
                )
                assert r.status_code == 200, r.text
                return [h["id"] for h in r.json()]

            first, second = await page(2, 0), await page(2, 2)
            assert len(first) == 2
            assert len(second) == 1
            # Disjoint, and together the whole history.
            assert set(first).isdisjoint(second)
            assert set(first) | set(second) == set(await page(50, 0))

    @pytest.mark.asyncio
    async def test_history_resolves_display_names(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """History rows carry the actor email + from/to machine names.

        Resolved server-side by LEFT JOIN so the UI never renders a raw UUID
        and never issues a per-row lookup.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, b_id, _, _ = await self._seed_env_two_enrolled_machines(
                client
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": b_id},
            )
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 2
            # Same-transaction rows share now(), so ORDER BY changed_at DESC
            # is a tie here — assert on the SET of transitions, not position.
            named = {(h["from_machine_name"], h["to_machine_name"]) for h in hist}
            assert named == {(None, "machine-a"), ("machine-a", "machine-b")}
            assert {h["changed_by_email"] for h in hist} == {test_user.email}

    @pytest.mark.asyncio
    async def test_history_survives_machine_deletion_with_null_name(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The load-bearing case: deleting a machine must NOT drop its audit
        rows — the ids are soft refs, so the row stays and the name is None."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, b_id, _, _ = await self._seed_env_two_enrolled_machines(
                client
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": b_id},
            )

            r = await client.delete(f"{API_PREFIX}/machines/{a_id}")
            assert r.status_code == 204, r.text

            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            # Both audit rows survive the deletion.
            assert len(hist) == 2
            # The soft-ref ids are untouched — only the resolved name is gone.
            assert {h["to_machine_id"] for h in hist} == {a_id, b_id}
            named = {(h["from_machine_name"], h["to_machine_name"]) for h in hist}
            assert named == {(None, None), (None, "machine-b")}

    @pytest.mark.asyncio
    async def test_history_null_actor_yields_null_email(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """``changed_by_user_id`` is FK SET NULL — a null actor resolves to a
        null email rather than erroring or dropping the row."""
        from app.repositories.devenv import canonical_log_repo

        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, _, _, _ = await self._seed_env_two_enrolled_machines(client)
            await canonical_log_repo.record(
                async_db_session,
                environment_id=UUID(env_id),
                from_machine_id=None,
                to_machine_id=UUID(a_id),
                changed_by_user_id=None,
            )
            await async_db_session.commit()

            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert len(hist) == 1
            assert hist[0]["changed_by_user_id"] is None
            assert hist[0]["changed_by_email"] is None
            assert hist[0]["to_machine_name"] == "machine-a"

    @pytest.mark.asyncio
    async def test_audit_records_active_tenant_best_effort(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The active-tenant header is captured onto the audit row when sent."""
        app = _build_app(db_session=async_db_session, user=test_user)
        tenant_id = str(uuid4())
        async with _client(app) as client:
            env_id, a_id, _, _, _ = await self._seed_env_two_enrolled_machines(client)
            r = await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
                headers={"X-Qontinui-Active-Tenant": tenant_id},
            )
            assert r.status_code == 200, r.text
            hist = (
                await client.get(
                    f"{API_PREFIX}/environments/{env_id}/canonical-history"
                )
            ).json()
            assert hist[0]["tenant_id"] == tenant_id

    @pytest.mark.asyncio
    async def test_pull_canonical_config(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """A machine pulls the canonical config + per-section policy, secret-free."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, a_id, _, _, key_b = await self._seed_env_two_enrolled_machines(
                client
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )

            # Machine B pulls what to reconcile toward (canonical = A).
            r = await client.get(
                f"{API_PREFIX}/agent/environments/{env_id}/canonical-config",
                headers={"X-Machine-Key": key_b},
            )
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["canonical_machine_id"] == a_id
            assert body["canonical_machine_name"] == "machine-a"
            assert body["sections"]["versions"]["python"] == "3.13"
            # Policy delivered alongside so the runner knows what it may apply.
            assert body["section_policy"]["versions"] == "applyable"
            assert body["section_policy"]["env_contract"] == "secret_report_only"
            # Per-key refinement rides along: python is a machine fact, so the
            # applyable versions section reports no derived keys here.
            assert body["derived_keys"]["versions"] == []
            assert body["derived_keys"]["env_contract"] == []
            # Secret-free: env_contract is present/absent, never the raw value.
            assert body["sections"]["env_contract"]["DATABASE_URL"] == "present"
            assert "topsecret" not in r.text

    @pytest.mark.asyncio
    async def test_pull_requires_canonical(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Pulling with no canonical set → 422 no_canonical_machine."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            _env, _a, _b, _ka, key_b = await self._seed_env_two_enrolled_machines(
                client
            )
            r = await client.get(
                f"{API_PREFIX}/agent/environments/{_env}/canonical-config",
                headers={"X-Machine-Key": key_b},
            )
            assert r.status_code == 422, r.text
            assert r.json()["detail"]["code"] == "no_canonical_machine"

    @pytest.mark.asyncio
    async def test_pull_cross_owner_404(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A machine can only pull its own owner's environment (else 404)."""
        # Owner 1: env + canonical A.
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            env_id, a_id, _b, _ka, _kb = await self._seed_env_two_enrolled_machines(
                client
            )
            await client.put(
                f"{API_PREFIX}/environments/{env_id}/canonical",
                json={"machine_id": a_id},
            )

        # Owner 2: a machine of their own, whose key must NOT reach env_id.
        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.post(f"{API_PREFIX}/machines", json={"name": "intruder"})
            body = r.json()
            r = await client.post(
                f"{API_PREFIX}/agent/enroll",
                json={
                    "enrollment_code": body["enrollment_code"],
                    "machine_id": body["id"],
                },
            )
            key_intruder = r.json()["machine_key"]
            r = await client.get(
                f"{API_PREFIX}/agent/environments/{env_id}/canonical-config",
                headers={"X-Machine-Key": key_intruder},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"


class TestConfigHistory:
    """P2 — append-only config-history timeline + point-to-point diff."""

    async def _seed_enrolled_machine(
        self, client: httpx.AsyncClient
    ) -> tuple[str, str, str]:
        """Create env + one enrolled machine. Returns (env_id, machine_id, key)."""
        r = await client.post(
            f"{API_PREFIX}/environments", json={"name": "Hist", "description": None}
        )
        env_id = r.json()["id"]
        r = await client.post(f"{API_PREFIX}/machines", json={"name": "hist-machine"})
        body = r.json()
        machine_id, code = body["id"], body["enrollment_code"]
        r = await client.post(
            f"{API_PREFIX}/agent/enroll",
            json={"enrollment_code": code, "machine_id": machine_id},
        )
        key = r.json()["machine_key"]
        return env_id, machine_id, key

    @staticmethod
    def _body(sections: dict, captured_at: str) -> dict:
        return {"schema_version": 1, "captured_at": captured_at, "sections": sections}

    @pytest.mark.asyncio
    async def test_history_dedup_diff_and_prune(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Identical re-push adds no row; a change appends; diff shows it;
        prune caps the timeline and reports counts."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            env_id, machine_id, key = await self._seed_enrolled_machine(client)
            history_url = (
                f"{API_PREFIX}/environments/{env_id}"
                f"/machines/{machine_id}/config-history"
            )

            # 1. Push a config, then re-push the IDENTICAL envelope → 1 row.
            sections_v1 = {"services": {"redis": "6379"}}
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=self._body(sections_v1, "2026-07-01T10:00:00Z"),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code == 200, r.text
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=self._body(sections_v1, "2026-07-01T10:15:00Z"),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code == 200, r.text

            r = await client.get(history_url)
            assert r.status_code == 200, r.text
            hist = r.json()
            assert len(hist) == 1
            # Metadata only — NEVER a config body in the list payload.
            assert "config" not in hist[0]
            assert hist[0]["source"] == "agent"
            assert hist[0]["schema_version"] == 1
            assert len(hist[0]["content_hash"]) == 64

            # 2. Push a CHANGED envelope → a second row, newest first.
            sections_v2 = {"services": {"redis": "6380"}}
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=self._body(sections_v2, "2026-07-02T10:00:00Z"),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code == 200, r.text

            hist = (await client.get(history_url)).json()
            assert len(hist) == 2
            assert hist[0]["captured_at"] == "2026-07-02T10:00:00Z"
            assert hist[1]["captured_at"] == "2026-07-01T10:00:00Z"
            assert hist[0]["content_hash"] != hist[1]["content_hash"]
            newer_id, older_id = hist[0]["id"], hist[1]["id"]

            # 3. Diff older -> newer surfaces the changed key.
            r = await client.get(
                f"{history_url}/diff",
                params={"from_id": older_id, "to_id": newer_id},
            )
            assert r.status_code == 200, r.text
            diff = r.json()
            assert diff["machine_id"] == machine_id
            assert diff["from_id"] == older_id
            assert diff["to_id"] == newer_id
            assert diff["in_sync"] is False
            delta = _find_delta(_find_section(diff, "services"), "redis")
            assert delta["status"] == "changed"
            assert delta["expected"] == "6379"
            assert delta["actual"] == "6380"

            # 3b. A diff id from nowhere → 404 (missing or foreign pair).
            r = await client.get(
                f"{history_url}/diff",
                params={"from_id": str(uuid4()), "to_id": newer_id},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "config_history_entry_not_found"

            # 4. Prune with keep_per_pair=1 deletes the older row + reports it.
            from app.repositories.devenv import config_history_repo

            pruned = await config_history_repo.prune(async_db_session, keep_per_pair=1)
            assert pruned == [(UUID(env_id), UUID(machine_id), 1)]

            hist = (await client.get(history_url)).json()
            assert len(hist) == 1
            assert hist[0]["id"] == newer_id

    @pytest.mark.asyncio
    async def test_history_cross_owner_404(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """Another owner cannot read a machine's history (404, not 403)."""
        app1 = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app1) as client:
            env_id, machine_id, key = await self._seed_enrolled_machine(client)
            r = await client.put(
                f"{API_PREFIX}/agent/environments/{env_id}/config",
                json=self._body(
                    {"services": {"redis": "6379"}}, "2026-07-01T10:00:00Z"
                ),
                headers={"X-Machine-Key": key},
            )
            assert r.status_code == 200, r.text

        app2 = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app2) as client:
            r = await client.get(
                f"{API_PREFIX}/environments/{env_id}"
                f"/machines/{machine_id}/config-history"
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"


class TestAutoEnrollPolicyApi:
    """``GET``/``PUT /devenv/auto-enroll-policy`` (plan 2026-08-05, Phase 5).

    The surface that makes the connect-time engine visible and reversible. The
    thing worth testing hardest is what it says when the engine would do
    NOTHING: several environments and no target is a permanent silent no-op,
    and the response has to name it rather than reporting a healthy "enabled".
    """

    @pytest.mark.asyncio
    async def test_response_carries_the_deployment_flag_beside_the_owners(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        """Both halves, because either alone is a half-truth.

        ``DEVENV_AUTO_ENROLL_ENABLED`` ships FALSE and the owner's ``enabled``
        defaults TRUE, so for the whole rollout window a response carrying only
        the owner's half describes an engine that returns ``disabled_globally``
        before reading a row as if it were healthy. The panel keys its dominant
        status off this field, so its absence is what the green-on bug was made
        of.
        """
        from app.core.config import settings

        app = _build_app(db_session=async_db_session, user=test_user)

        monkeypatch.setattr(settings, "DEVENV_AUTO_ENROLL_ENABLED", False)
        async with _client(app) as client:
            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            body = r.json()
            # The rollout default: the owner wants it on, the engine is off.
            assert body["enabled"] is True
            assert body["globally_enabled"] is False

        monkeypatch.setattr(settings, "DEVENV_AUTO_ENROLL_ENABLED", True)
        async with _client(app) as client:
            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.json()["globally_enabled"] is True

        # The PUT reports it too — a save must not answer with a shape the GET
        # would contradict.
        async with _client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": True, "target_environment_id": None},
            )
            assert r.status_code == 200, r.text
            assert r.json()["globally_enabled"] is True

    @pytest.mark.asyncio
    async def test_absent_row_reads_as_enabled_and_unconfigured(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """No row = enabled (decision 3), and the GET must not create one."""
        from sqlalchemy import select

        from app.models.devenv import AutoEnrollPolicy

        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["enabled"] is True
            assert body["configured"] is False
            assert body["target_environment_id"] is None
            assert body["updated_at"] is None

        # Reading must not materialise state: the default has to keep working
        # for the owners who never open this surface.
        row = await async_db_session.scalar(
            select(AutoEnrollPolicy).where(
                AutoEnrollPolicy.owner_user_id == test_user.id
            )
        )
        assert row is None

    @pytest.mark.asyncio
    async def test_single_environment_is_the_effective_target(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """One environment resolves without a stated target (the shipped rule)."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.post(
                f"{API_PREFIX}/environments", json={"name": "Only", "description": None}
            )
            assert r.status_code == 201, r.text
            env_id = r.json()["id"]

            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["environment_count"] == 1
            assert body["effective_environment_id"] == env_id

    @pytest.mark.asyncio
    async def test_two_environments_no_target_is_reported_as_unresolved(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """The ambiguous state: enabled, but nothing would actually happen.

        This is the case Phase 5 exists for. ``enabled`` alone would read as
        healthy; ``effective_environment_id: null`` with ``environment_count``
        above one is what tells the UI that every new box is being skipped.
        """
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            for name in ("Alpha", "Beta"):
                r = await client.post(
                    f"{API_PREFIX}/environments",
                    json={"name": name, "description": None},
                )
                assert r.status_code == 201, r.text

            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["enabled"] is True
            assert body["environment_count"] == 2
            assert body["effective_environment_id"] is None

    @pytest.mark.asyncio
    async def test_put_sets_target_and_resolves_it(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Naming a target disambiguates, and the row round-trips."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            ids = []
            for name in ("Alpha", "Beta"):
                r = await client.post(
                    f"{API_PREFIX}/environments",
                    json={"name": name, "description": None},
                )
                assert r.status_code == 201, r.text
                ids.append(r.json()["id"])

            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": True, "target_environment_id": ids[1]},
            )
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["configured"] is True
            assert body["target_environment_id"] == ids[1]
            assert body["effective_environment_id"] == ids[1]
            assert body["updated_at"] is not None

            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.json()["target_environment_id"] == ids[1]

    @pytest.mark.asyncio
    async def test_put_disable_round_trips(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """Opting out is one write, and it is what the GET reports back."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": False, "target_environment_id": None},
            )
            assert r.status_code == 200, r.text
            assert r.json()["enabled"] is False

            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            body = r.json()
            assert body["enabled"] is False
            assert body["configured"] is True

    @pytest.mark.asyncio
    async def test_put_rejects_unknown_environment(
        self, async_db_session: AsyncSession, test_user
    ) -> None:
        """A dangling target is refused rather than stored as a silent no-op."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": True, "target_environment_id": str(uuid4())},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_put_rejects_another_owners_environment(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """A foreign environment is a 404 — never stored, and never confirmed."""
        app_other = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app_other) as client:
            r = await client.post(
                f"{API_PREFIX}/environments",
                json={"name": "Theirs", "description": None},
            )
            assert r.status_code == 201, r.text
            foreign_env_id = r.json()["id"]

        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": True, "target_environment_id": foreign_env_id},
            )
            assert r.status_code == 404, r.text
            assert r.json()["detail"]["code"] == "environment_not_found"

    @pytest.mark.asyncio
    async def test_policy_is_owner_scoped(
        self, async_db_session: AsyncSession, test_user, second_user
    ) -> None:
        """One owner's opt-out never leaks into another owner's policy."""
        app = _build_app(db_session=async_db_session, user=test_user)
        async with _client(app) as client:
            r = await client.put(
                f"{API_PREFIX}/auto-enroll-policy",
                json={"enabled": False, "target_environment_id": None},
            )
            assert r.status_code == 200, r.text

        app_other = _build_app(db_session=async_db_session, user=second_user)
        async with _client(app_other) as client:
            r = await client.get(f"{API_PREFIX}/auto-enroll-policy")
            assert r.status_code == 200, r.text
            assert r.json()["enabled"] is True
            assert r.json()["configured"] is False


class TestCiNodeDerivedFromRole:
    """Plan fleet-machine-roles D8: the dispatch role decides whether a machine
    runs CI; ``ci_node_config`` keeps the per-machine consent (allowlist...)."""

    async def _machine(self, client, device_id: str, name: str) -> str:
        r = await client.post(
            f"{API_PREFIX}/machines/dispatch-enroll",
            json={"name": name, "target_device_id": device_id},
        )
        assert r.status_code == 201, r.text
        return r.json()["machine"]["id"]

    @pytest.mark.asyncio
    async def test_enabled_true_is_refused_409_when_the_role_closes_ci(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _with_served_error_envelope(
            _build_app(db_session=async_db_session, user=test_user)
        )
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        _stub_role(monkeypatch, closed=True)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "closed-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "repo_allowlist": ["qontinui/a"]},
            )
            assert r.status_code == 409, r.text
            body = r.json()
            assert body["refusal"]["discriminator"] == "role_closes_ci_lane"
            assert body["refusal"]["code"] == "conflict"
            # The typed next step: open the page where the role is changed.
            assert body["refusal"]["next_action"] == {
                "kind": "open_page",
                "target": "/admin/coord/devops",
            }
            assert "does not run CI" in body["message"]
            # Nothing stored, nothing sent.
            assert "/devenv/ci-node-dispatch" not in captured
            g = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
            assert g.json()["configured"] is False
            assert g.json()["role_closes_ci_lane"] is True
            # Allowlist curation with the switch OFF is still allowed.
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": False, "repo_allowlist": ["qontinui/a"]},
            )
            assert r.status_code == 200, r.text

    @pytest.mark.asyncio
    async def test_enabled_true_fails_closed_when_the_role_is_unreadable(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _with_served_error_envelope(
            _build_app(db_session=async_db_session, user=test_user)
        )
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_ci_node_reachability(monkeypatch)
        _stub_role(monkeypatch, closed=None)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "unread-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True},
            )
            assert r.status_code == 503, r.text
            body = r.json()
            assert body["refusal"]["discriminator"] == "role_unreadable"
            assert body["refusal"]["next_action"]["kind"] == "retry_later"
            # The reason the role could not be established is in the sentence.
            assert "coord down" in body["message"]
            # An unreadable role is UNKNOWN on read, never "open".
            g = await client.get(f"{API_PREFIX}/machines/{machine_id}/ci-node")
            assert g.json()["role_closes_ci_lane"] is None

    @pytest.mark.asyncio
    async def test_a_closed_role_keeps_a_stored_true_and_never_publishes_it(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        app = _build_app(db_session=async_db_session, user=test_user)
        captured: dict = {}
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post(captured)
        )
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "keep-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "repo_allowlist": ["qontinui/a"]},
            )
            assert r.status_code == 200, r.text
            _stub_role(monkeypatch, closed=True)
            # The panel edits the allowlist and preserves the stored `true`.
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True, "repo_allowlist": ["qontinui/a", "qontinui/b"]},
            )
            assert r.status_code == 200, r.text
            assert r.json()["requested"]["enabled"] is True
            assert r.json()["requested"]["repo_allowlist"] == [
                "qontinui/a",
                "qontinui/b",
            ]
            # ...but what reaches the runner is off.
            sent = captured["/devenv/ci-node-dispatch"]["body"]["ci_node"]
            assert sent["enabled"] is False
            assert sent["repo_allowlist"] == ["qontinui/a", "qontinui/b"]

    @pytest.mark.asyncio
    async def test_a_device_missing_from_the_roster_says_so(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        from app.api.v1.endpoints.operations import DispatchRoleNotInRoster

        app = _with_served_error_envelope(
            _build_app(db_session=async_db_session, user=test_user)
        )
        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv.post_to_coord", _capturing_post({})
        )
        _stub_ci_node_reachability(monkeypatch)

        async def _missing(machine, request, principal):
            raise DispatchRoleNotInRoster("absent")

        monkeypatch.setattr(
            "app.api.v1.endpoints.devenv._ci_lane_closed_by_role", _missing
        )
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "absent-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={"enabled": True},
            )
        assert r.status_code == 409, r.text
        body = r.json()
        assert body["refusal"]["discriminator"] == "role_not_in_roster"
        assert body["refusal"]["next_action"] == {
            "kind": "set_setting",
            "target": "the project selector",
        }
        # Not a transient: retrying in the same project cannot help.
        assert "roster" in body["message"] and "project" in body["message"]
        assert "Try again" not in body["message"]

    @pytest.mark.asyncio
    async def test_republish_round_trip_never_touches_the_stored_row(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        from app.api.v1.endpoints.devenv import republish_stored_ci_node_config
        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)
        _stub_ci_node_reachability(monkeypatch)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "rt-box")
            r = await client.put(
                f"{API_PREFIX}/machines/{machine_id}/ci-node",
                json={
                    "enabled": True,
                    "max_concurrent_builds": 3,
                    "repo_allowlist": ["qontinui/qontinui-web", "qontinui/coord"],
                    "min_free_disk_gb": 25,
                },
            )
            assert r.status_code == 200, r.text

        machine = await async_db_session.get(Machine, UUID(machine_id))
        await async_db_session.refresh(machine)

        def snapshot() -> tuple:
            return (
                repr(machine.ci_node_config),
                machine.ci_node_requested_at,
                machine.ci_node_dispatched_at,
            )

        before = snapshot()
        sent: list[dict] = []

        async def _post(path, *, headers, json_body, log_event, **kw):
            assert path == "/devenv/ci-node-dispatch"
            sent.append(json_body)
            return httpx.Response(200, json={"dispatched": True})

        monkeypatch.setattr("app.api.v1.endpoints.devenv.post_to_coord", _post)

        # testbed -> workhorse -> testbed
        for force_disabled in (True, False, True):
            out = await republish_stored_ci_node_config(
                machine,
                coord_headers={"Authorization": "Bearer tok"},
                force_disabled=force_disabled,
            )
            assert out["status"] == "published"
            await async_db_session.refresh(machine)
            assert snapshot() == before  # byte-identical stored row

        assert [b["ci_node"]["enabled"] for b in sent] == [False, True, False]
        for b in sent:
            assert b["ci_node"]["repo_allowlist"] == [
                "qontinui/qontinui-web",
                "qontinui/coord",
            ]
            assert b["ci_node"]["max_concurrent_builds"] == 3
            assert b["target_device_id"] == device_id

    @pytest.mark.asyncio
    async def test_republish_with_no_stored_config_is_skipped_not_invented(
        self, async_db_session: AsyncSession, test_user, monkeypatch
    ) -> None:
        from app.api.v1.endpoints.devenv import republish_stored_ci_node_config
        from app.models.devenv import Machine

        app = _build_app(db_session=async_db_session, user=test_user)
        device_id = await _mk_coord_device(async_db_session, user_id=test_user.id)
        async with _bearer_client(app) as client:
            machine_id = await self._machine(client, device_id, "fresh-box")
        machine = await async_db_session.get(Machine, UUID(machine_id))
        out = await republish_stored_ci_node_config(
            machine, coord_headers={"Authorization": "Bearer tok"}, force_disabled=True
        )
        assert out == {"status": "skipped", "reason": "no_stored_config"}
