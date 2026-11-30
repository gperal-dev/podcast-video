"""Watchdog monitor on input/ and per-project folders for unattended automatic podcast processing."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Optional

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

from backend.config import Settings, get_settings
from backend.core.pipeline import JobManager


AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".opus"}


class _AudioDropHandler(FileSystemEventHandler):
    def __init__(self, watcher: "FolderWatcher", profile_id: Optional[str] = None) -> None:
        self.watcher = watcher
        self.profile_id = profile_id

    def on_created(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self.watcher._schedule_candidate(Path(str(event.src_path)), profile_id=self.profile_id)

    def on_moved(self, event: FileSystemEvent) -> None:
        dest = getattr(event, "dest_path", None)
        if not event.is_directory and dest:
            self.watcher._schedule_candidate(Path(str(dest)), profile_id=self.profile_id)


class FolderWatcher:
    """Watches global input/ and per-project folders, queuing auto jobs when audio files settle."""

    def __init__(self, job_manager: JobManager, settings: Optional[Settings] = None) -> None:
        self.settings = settings or get_settings()
        self.job_manager = job_manager
        self._lock = threading.Lock()
        self._observer: Optional[Observer] = None
        self._running = False
        self._profile_id: Optional[str] = None
        self._processed_count = 0
        self._inflight: set[str] = set()
        self._seen_file = self.settings.processing_dir / "watcher_seen.json"
        self._project_watchers: dict[str, dict[str, Any]] = {}

    def _load_seen(self) -> dict[str, dict[str, Any]]:
        if self._seen_file.exists():
            try:
                data = json.loads(self._seen_file.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    return data
            except Exception:
                pass
        return {}

    def _save_seen(self, data: dict[str, dict[str, Any]]) -> None:
        self._seen_file.parent.mkdir(parents=True, exist_ok=True)
        self._seen_file.write_text(json.dumps(data, indent=2), encoding="utf-8")

    @staticmethod
    def _seen_key(path: Path, profile_id: Optional[str], legacy: bool = False) -> str:
        if legacy:
            return path.name
        return f"{profile_id or '_global'}::{str(path.resolve())}"

    def _snapshot_existing_files(self, folder: Optional[Path] = None, profile_id: Optional[str] = None) -> None:
        """Record pre-existing files on watcher start so old samples aren't auto-retriggered."""
        target_dir = folder or self.settings.input_dir
        legacy = folder is None and profile_id is None
        if not target_dir.exists():
            return
        seen = self._load_seen()
        for fpath in target_dir.iterdir():
            if fpath.is_file() and fpath.suffix.lower() in AUDIO_EXTENSIONS:
                skey = self._seen_key(fpath, profile_id, legacy=legacy)
                if skey not in seen:
                    st = fpath.stat()
                    seen[skey] = {"size": st.st_size, "mtime": st.st_mtime}
        self._save_seen(seen)

    def _resolve_project_dir(self, profile_id: str, watch_dir: Optional[str] = None) -> Path:
        raw = (watch_dir or "").strip()
        if not raw:
            return (self.settings.input_dir / profile_id).resolve()
        candidate = Path(raw).expanduser()
        if not candidate.is_absolute():
            candidate = self.settings.base_dir / candidate
        return candidate.resolve()

    def _schedule_candidate(self, path: Path, profile_id: Optional[str] = None) -> None:
        if path.suffix.lower() not in AUDIO_EXTENSIONS:
            return
        with self._lock:
            if profile_id is None:
                if not self._running or not self._profile_id:
                    return
                target_profile = self._profile_id
                is_legacy = True
            else:
                pw = self._project_watchers.get(profile_id)
                if not pw or not pw.get("running"):
                    return
                target_profile = profile_id
                is_legacy = False

            key = f"{target_profile}::{str(path.resolve())}"
            if key in self._inflight:
                return
            self._inflight.add(key)

        threading.Thread(
            target=self._wait_and_queue,
            args=(path, target_profile, is_legacy, key),
            daemon=True,
        ).start()

    def _wait_and_queue(self, path: Path, profile_id: str, is_legacy: bool, inflight_key: str) -> None:
        try:
            prev_size = -1
            stable_ticks = 0
            for _ in range(30):
                if not path.exists():
                    return
                size = path.stat().st_size
                if size > 0 and size == prev_size:
                    stable_ticks += 1
                    if stable_ticks >= 2:
                        break
                else:
                    stable_ticks = 0
                    prev_size = size
                time.sleep(1.0)

            if not path.exists():
                return
            st = path.stat()
            skey = self._seen_key(path, None if is_legacy else profile_id, legacy=is_legacy)
            with self._lock:
                seen = self._load_seen()
                prev = seen.get(skey)
                if prev and prev.get("size") == st.st_size and abs(float(prev.get("mtime", 0)) - st.st_mtime) < 1.0:
                    return
                seen[skey] = {"size": st.st_size, "mtime": st.st_mtime}
                self._save_seen(seen)

            job = self.job_manager.create_job(
                profile_id=profile_id,
                source_audio_path=path,
                episode_name=path.stem,
                auto_mode=True,
            )
            self.job_manager.start_job_async(job.job_id)
            with self._lock:
                if is_legacy:
                    self._processed_count += 1
                else:
                    pw = self._project_watchers.get(profile_id)
                    if pw is not None:
                        pw["processed_count"] = int(pw.get("processed_count", 0)) + 1
        finally:
            with self._lock:
                self._inflight.discard(inflight_key)

    def start(self, profile_id: str, process_existing: bool = False) -> dict[str, Any]:
        self.job_manager.store.get_profile(profile_id)
        with self._lock:
            if self._running:
                self._profile_id = profile_id
                return self.status()

            self.settings.input_dir.mkdir(parents=True, exist_ok=True)
            if not process_existing:
                self._snapshot_existing_files()

            self._profile_id = profile_id
            obs = Observer()
            obs.schedule(_AudioDropHandler(self, profile_id=None), str(self.settings.input_dir), recursive=False)
            obs.start()
            self._observer = obs
            self._running = True
            return self.status()

    def start_project(
        self,
        profile_id: str,
        watch_dir: Optional[str] = None,
        process_existing: bool = False,
    ) -> dict[str, Any]:
        profile = self.job_manager.store.get_profile(profile_id)
        target_dir = self._resolve_project_dir(profile_id, watch_dir or profile.watch_folder)
        target_dir.mkdir(parents=True, exist_ok=True)

        old_obs: Optional[Observer] = None
        with self._lock:
            existing = self._project_watchers.get(profile_id)
            if existing and existing.get("observer") is not None:
                old_obs = existing["observer"]

        if old_obs is not None:
            try:
                old_obs.stop()
                old_obs.join(timeout=3.0)
            except Exception:
                pass

        if not process_existing:
            with self._lock:
                self._snapshot_existing_files(folder=target_dir, profile_id=profile_id)

        obs = Observer()
        obs.schedule(_AudioDropHandler(self, profile_id=profile_id), str(target_dir), recursive=False)
        obs.start()

        with self._lock:
            prev_count = int((self._project_watchers.get(profile_id) or {}).get("processed_count", 0))
            self._project_watchers[profile_id] = {
                "running": True,
                "profile_id": profile_id,
                "watch_dir": str(target_dir),
                "processed_count": prev_count,
                "observer": obs,
            }

        profile.watch_folder = str(target_dir)
        profile.watch_enabled = True
        self.job_manager.store.save_profile(profile)

        if process_existing:
            for fpath in sorted(target_dir.iterdir()):
                if fpath.is_file() and fpath.suffix.lower() in AUDIO_EXTENSIONS:
                    self._schedule_candidate(fpath, profile_id=profile_id)

        return self.project_status(profile_id)

    def stop_project(self, profile_id: str) -> dict[str, Any]:
        profile = self.job_manager.store.get_profile(profile_id)
        obs: Optional[Observer] = None
        with self._lock:
            pw = self._project_watchers.get(profile_id)
            if pw:
                obs = pw.get("observer")
                pw["observer"] = None
                pw["running"] = False

        if obs is not None:
            try:
                obs.stop()
                obs.join(timeout=4.0)
            except Exception:
                pass

        profile.watch_enabled = False
        self.job_manager.store.save_profile(profile)
        return self.project_status(profile_id)

    def project_status(self, profile_id: str) -> dict[str, Any]:
        profile = self.job_manager.store.get_profile(profile_id)
        with self._lock:
            pw = self._project_watchers.get(profile_id)
            running = bool(pw and pw.get("running"))
            watch_dir = (pw and pw.get("watch_dir")) or profile.watch_folder or str(
                (self.settings.input_dir / profile_id).resolve()
            )
            processed = int(pw.get("processed_count", 0)) if pw else 0
        return {
            "profile_id": profile_id,
            "running": running,
            "watch_dir": watch_dir,
            "processed_count": processed,
        }

    def status_all(self) -> dict[str, dict[str, Any]]:
        result: dict[str, dict[str, Any]] = {}
        for prof in self.job_manager.store.list_profiles():
            result[prof.id] = self.project_status(prof.id)
        return result

    def restore_enabled_watchers(self) -> None:
        for prof in self.job_manager.store.list_profiles():
            if prof.watch_enabled:
                try:
                    self.start_project(prof.id, prof.watch_folder, process_existing=False)
                except Exception:
                    continue

    def stop(self) -> dict[str, Any]:
        project_obs: list[Observer] = []
        with self._lock:
            obs = self._observer
            self._observer = None
            self._running = False
            for pw in self._project_watchers.values():
                if pw.get("observer") is not None:
                    project_obs.append(pw["observer"])
                    pw["observer"] = None
                pw["running"] = False
        if obs is not None:
            obs.stop()
            obs.join(timeout=5.0)
        for p_obs in project_obs:
            try:
                p_obs.stop()
                p_obs.join(timeout=3.0)
            except Exception:
                pass
        return self.status()

    def status(self) -> dict[str, Any]:
        return {
            "running": self._running,
            "profile_id": self._profile_id,
            "input_dir": str(self.settings.input_dir),
            "processed_count": self._processed_count,
        }
