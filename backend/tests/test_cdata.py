"""Unit and DB integration tests for the `cdata` CLI manager."""

import pytest

from cdata.cli import _parse_new_args
from cdata.store import TaskStore
from cdata.tasks import FULL_PIPELINE_KEYS, resolve_task, tasks_conflict


def test_full_pipeline_keys_resolve():
    assert FULL_PIPELINE_KEYS == (
        "schools",
        "mp-universities",
        "mp-link-institutions",
        "mp-professors",
        "mp-link-professors",
        "mp-profiles",
        "cedula",
    )
    for k in FULL_PIPELINE_KEYS:
        assert resolve_task(k).key == k


def test_resolve_task_aliases_and_steps():
    assert resolve_task("1").key == "schools"
    assert resolve_task("1.1").key == "fingenieria"
    assert resolve_task("fi").key == "fingenieria"
    assert resolve_task("fes-aragon").key == "fes_aragon"
    assert resolve_task("2").key == "mp-universities"
    assert resolve_task("mp_universities").key == "mp-universities"
    assert resolve_task("7").key == "cedula"
    with pytest.raises(KeyError):
        resolve_task("nonexistent-task")


def test_task_conflicts():
    schools = resolve_task("schools")
    fi = resolve_task("fingenieria")
    fc = resolve_task("fciencias")
    mp_u = resolve_task("mp-universities")
    mp_p = resolve_task("mp-professors")

    assert tasks_conflict(fi, fi) is not None
    assert tasks_conflict(schools, fi) is not None
    assert tasks_conflict(fi, schools) is not None
    assert tasks_conflict(fi, fc) is None  # Different hosts -> allowed in parallel
    assert tasks_conflict(mp_u, mp_p) is not None  # Same host_group -> requires --seq/--after
    assert tasks_conflict(fi, mp_u) is None  # Different hosts -> allowed in parallel


def test_parse_new_args_parallel_and_chain():
    tasks, seq, after, fresh, limit = _parse_new_args(["fingenieria", "fciencias", "--limit", "2"])
    assert tasks == ["fingenieria", "fciencias"]
    assert seq is False
    assert after is None
    assert fresh is False
    assert limit == 2

    tasks, seq, after, fresh, limit = _parse_new_args(["--seq", "2", "3", "4", "--fresh"])
    assert tasks == ["2", "3", "4"]
    assert seq is True
    assert fresh is True

    tasks, seq, after, _, _ = _parse_new_args(["2+3+4+5+6"])
    assert tasks == ["2", "3", "4", "5", "6"]
    assert seq is True

    tasks, seq, after, _, _ = _parse_new_args(["mp-professors", "--after=mp-link-institutions"])
    assert tasks == ["mp-professors"]
    assert after == "mp-link-institutions"


def test_store_enqueue_and_unique_active_constraint():
    store = TaskStore()
    spec = resolve_task("fingenieria")
    row = store.enqueue_task(spec, limit_count=1)
    tid = int(row["id"])
    try:
        assert row["status"] == "queued"
        # Attempting to enqueue same active task_key must raise UniqueViolation
        with pytest.raises(Exception):
            store.enqueue_task(spec, limit_count=1)
        store.update_progress(tid, done=1, total=2, upserted=5, current_item="1001")
        fetched = store.get_task(tid)
        assert fetched is not None
        assert fetched["progress_done"] == 1
        assert fetched["progress_total"] == 2
        assert fetched["items_upserted"] == 5
    finally:
        with store._connect() as conn:
            conn.execute("DELETE FROM ops.cdata_tasks WHERE id = %s", (tid,))


def test_store_get_db_info():
    store = TaskStore()
    info = store.get_db_info()
    assert "totals" in info and "schools" in info
    assert info["totals"]["official.institutions"] == 8
    assert len(info["schools"]) == 8
