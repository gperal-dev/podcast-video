"""Tests for Windows-safe atomic file I/O helpers and concurrent JobManager persistence."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import pytest

from backend.config import Settings
from backend.core import fs_utils
from backend.core.pipeline import JobManager
from backend.models.profile import PodcasterProfile


def test_atomic_write_retries_transient_permission_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """atomic_write_text should retry os.replace on PermissionError and leave no .tmp files."""
    target = tmp_path / "job.json"
    calls = {"n": 0}
    real_replace = os.replace

    def flaky_replace(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        calls["n"] += 1
        if calls["n"] <= 3:
            raise PermissionError(13, "Acceso denegado", str(dst))
        real_replace(src, dst)

    monkeypatch.setattr(fs_utils.os, "replace", flaky_replace)
    monkeypatch.setattr(fs_utils.time, "sleep", lambda _s: None)

    fs_utils.atomic_write_text(target, '{"ok": true}', encoding="utf-8", retries=6)

    assert calls["n"] == 4
    assert target.read_text(encoding="utf-8") == '{"ok": true}'
    leftover_tmps = [p for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert leftover_tmps == []


def test_atomic_write_falls_back_on_persistent_replace_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If os.replace persistently fails with PermissionError, direct write fallback succeeds."""
    target = tmp_path / "job.json"
    target.write_text('{"old": true}', encoding="utf-8")

    def blocked_replace(_src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
        raise PermissionError(13, "Acceso denegado", str(dst))

    monkeypatch.setattr(fs_utils.os, "replace", blocked_replace)
    monkeypatch.setattr(fs_utils.time, "sleep", lambda _s: None)

    fs_utils.atomic_write_text(target, '{"new": 42}', encoding="utf-8", retries=3)

    assert target.read_text(encoding="utf-8") == '{"new": 42}'
    leftover_tmps = [p for p in tmp_path.iterdir() if p.name.endswith(".tmp")]
    assert leftover_tmps == []


def test_concurrent_job_save_and_load(tmp_path: Path) -> None:
    """Concurrent _save_job and load_job calls on the same job_id never fail or corrupt JSON."""
    cfg = Settings(base_dir=tmp_path)
    jm = JobManager(cfg)
    jm.store.save_profile(PodcasterProfile(id="test_prof", name="Test Prof", podcast_name="Test"))

    audio = tmp_path / "ep.mp3"
    audio.write_bytes(b"fake")
    job = jm.create_job(profile_id="test_prof", source_audio_path=audio, episode_name="ep")

    def writer(i: int) -> None:
        j = jm.load_job(job.job_id)
        j.overall_progress_pct = float(i % 100)
        jm._save_job(j)

    def reader(_i: int) -> str:
        loaded = jm.load_job(job.job_id)
        return loaded.job_id

    with ThreadPoolExecutor(max_workers=8) as pool:
        futs = []
        for idx in range(24):
            futs.append(pool.submit(writer, idx))
            futs.append(pool.submit(reader, idx))
        for fut in futs:
            fut.result()

    final = jm.load_job(job.job_id)
    assert final.job_id == job.job_id
    job_dir = jm.job_dir(job.job_id)
    assert [p for p in job_dir.iterdir() if p.name.endswith(".tmp")] == []
