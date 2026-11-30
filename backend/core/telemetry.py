"""Real-time system CPU, RAM, and per-project workload telemetry sampler."""

from __future__ import annotations

import ctypes
import os
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from backend.core.pipeline import JobManager

try:
    import psutil  # type: ignore[import-untyped]
except ImportError:
    psutil = None


class _FILETIME(ctypes.Structure):
    _fields_ = [("dwLowDateTime", ctypes.c_uint32), ("dwHighDateTime", ctypes.c_uint32)]


class _MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_uint32),
        ("dwMemoryLoad", ctypes.c_uint32),
        ("ullTotalPhys", ctypes.c_uint64),
        ("ullAvailPhys", ctypes.c_uint64),
        ("ullTotalPageFile", ctypes.c_uint64),
        ("ullAvailPageFile", ctypes.c_uint64),
        ("ullTotalVirtual", ctypes.c_uint64),
        ("ullAvailVirtual", ctypes.c_uint64),
        ("ullAvailExtendedVirtual", ctypes.c_uint64),
    ]


def _filetime_to_int(ft: _FILETIME) -> int:
    return (int(ft.dwHighDateTime) << 32) | int(ft.dwLowDateTime)


def _read_windows_cpu_times() -> Optional[tuple[int, int]]:
    if os.name != "nt":
        return None
    idle = _FILETIME()
    kernel = _FILETIME()
    user = _FILETIME()
    ok = ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user))
    if not ok:
        return None
    idle_t = _filetime_to_int(idle)
    total_t = _filetime_to_int(kernel) + _filetime_to_int(user)
    return idle_t, total_t


def _read_windows_memory() -> Optional[tuple[float, float, float]]:
    if os.name != "nt":
        return None
    mem = _MEMORYSTATUSEX()
    mem.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):
        return None
    total_gb = mem.ullTotalPhys / (1024**3)
    avail_gb = mem.ullAvailPhys / (1024**3)
    used_gb = max(0.0, total_gb - avail_gb)
    pct = float(mem.dwMemoryLoad)
    return round(used_gb, 2), round(total_gb, 2), round(pct, 1)


def _read_linux_cpu_times() -> Optional[tuple[int, int]]:
    stat_path = Path("/proc/stat")
    if not stat_path.exists():
        return None
    try:
        first_line = stat_path.read_text(encoding="utf-8").splitlines()[0]
        parts = first_line.split()
        if not parts or parts[0] != "cpu":
            return None
        nums = [int(x) for x in parts[1:]]
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        total = sum(nums)
        return idle, total
    except Exception:
        return None


def _read_linux_memory() -> Optional[tuple[float, float, float]]:
    mem_path = Path("/proc/meminfo")
    if not mem_path.exists():
        return None
    try:
        info: dict[str, int] = {}
        for line in mem_path.read_text(encoding="utf-8").splitlines():
            if ":" not in line:
                continue
            k, v = line.split(":", 1)
            val_kb = int(v.strip().split()[0])
            info[k.strip()] = val_kb
        total_kb = info.get("MemTotal", 0)
        avail_kb = info.get("MemAvailable", info.get("MemFree", 0))
        if total_kb <= 0:
            return None
        total_gb = total_kb / (1024**2)
        used_gb = max(0.0, (total_kb - avail_kb) / (1024**2))
        pct = (used_gb / total_gb) * 100.0
        return round(used_gb, 2), round(total_gb, 2), round(pct, 1)
    except Exception:
        return None


_PHASE_CPU_WEIGHT = {
    "rendering": 1.0,
    "transcription": 0.85,
    "audio_edit": 0.55,
    "visual_direction": 0.35,
    "editorial": 0.2,
}

_MODE_CPU_WEIGHT = {
    "eco": 0.65,
    "balanced": 1.0,
    "turbo": 1.35,
}


class SystemTelemetryMonitor:
    """Background sampler tracking live host CPU/RAM and attributing active load across projects."""

    def __init__(self, job_manager: JobManager, sample_interval_sec: float = 1.5) -> None:
        self.job_manager = job_manager
        self.sample_interval_sec = max(0.5, sample_interval_sec)
        self._lock = threading.RLock()
        self._stop_ev = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._history: deque[dict[str, Any]] = deque(maxlen=120)
        self._prev_cpu_sample: Optional[tuple[int, int]] = None
        self._baseline_cpu_pct: float = 4.0
        self._latest: dict[str, Any] = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "system_cpu_pct": 0.0,
            "app_cpu_pct": 0.0,
            "ram_used_gb": 0.0,
            "ram_total_gb": 0.0,
            "ram_pct": 0.0,
            "cpu_cores": max(1, os.cpu_count() or 4),
            "per_profile_cpu": {},
            "per_job_cpu": {},
            "queue": {"running": 0, "queued": 0, "awaiting": 0},
        }
        self._job_cpu_stats: dict[str, dict[str, float]] = {}

        if psutil is not None:
            try:
                psutil.cpu_percent(interval=None)
            except Exception:
                pass
        else:
            self._prev_cpu_sample = _read_windows_cpu_times() or _read_linux_cpu_times()

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop_ev.clear()
            self._thread = threading.Thread(
                target=self._loop,
                daemon=True,
                name="pf-telemetry-monitor",
            )
            self._thread.start()
        self.sample_once()

    def stop(self) -> None:
        self._stop_ev.set()
        th = self._thread
        if th and th.is_alive():
            th.join(timeout=2.5)

    def _loop(self) -> None:
        while not self._stop_ev.wait(self.sample_interval_sec):
            try:
                self.sample_once()
            except Exception:
                continue

    def _measure_cpu_pct(self) -> float:
        if psutil is not None:
            try:
                return round(max(0.0, min(100.0, float(psutil.cpu_percent(interval=None)))), 1)
            except Exception:
                pass

        cur = _read_windows_cpu_times() or _read_linux_cpu_times()
        if cur is None:
            return 0.0
        prev = self._prev_cpu_sample
        self._prev_cpu_sample = cur
        if prev is None:
            return 0.0
        d_idle = cur[0] - prev[0]
        d_total = cur[1] - prev[1]
        if d_total <= 0:
            return 0.0
        busy_pct = (1.0 - (d_idle / d_total)) * 100.0
        return round(max(0.0, min(100.0, busy_pct)), 1)

    def _measure_memory(self) -> tuple[float, float, float]:
        if psutil is not None:
            try:
                vm = psutil.virtual_memory()
                return (
                    round(vm.used / (1024**3), 2),
                    round(vm.total / (1024**3), 2),
                    round(float(vm.percent), 1),
                )
            except Exception:
                pass
        mem = _read_windows_memory() or _read_linux_memory()
        return mem if mem is not None else (0.0, 0.0, 0.0)

    def sample_once(self) -> dict[str, Any]:
        sys_cpu = self._measure_cpu_pct()
        ram_used, ram_total, ram_pct = self._measure_memory()
        snap = self.job_manager.get_runtime_snapshot()

        running_jobs: list[dict[str, Any]] = snap.get("running_jobs", [])
        if not running_jobs:
            # Track gentle idle baseline when pipeline is completely idle
            self._baseline_cpu_pct = round(self._baseline_cpu_pct * 0.8 + sys_cpu * 0.2, 1)
            app_cpu = 0.0
            per_profile: dict[str, float] = {}
            per_job: dict[str, float] = {}
        else:
            app_cpu = round(max(min(sys_cpu, max(2.5, sys_cpu - min(self._baseline_cpu_pct, sys_cpu * 0.45))), 0.0), 1)
            weights: list[tuple[dict[str, Any], float]] = []
            total_w = 0.0
            for rj in running_jobs:
                pw = _PHASE_CPU_WEIGHT.get(str(rj.get("current_phase") or ""), 0.5)
                mw = _MODE_CPU_WEIGHT.get(str(rj.get("performance_mode") or "balanced"), 1.0)
                w = pw * mw
                weights.append((rj, w))
                total_w += w
            per_profile = {}
            per_job = {}
            denom = total_w if total_w > 0 else 1.0
            for rj, w in weights:
                share = round(app_cpu * (w / denom), 1)
                jid = str(rj["job_id"])
                pid = str(rj["profile_id"])
                per_job[jid] = share
                per_profile[pid] = round(per_profile.get(pid, 0.0) + share, 1)

                st = self._job_cpu_stats.setdefault(jid, {"samples": 0.0, "sum": 0.0, "peak": 0.0})
                st["samples"] += 1.0
                st["sum"] += share
                if share > st["peak"]:
                    st["peak"] = share

        ts_now = datetime.now(timezone.utc).isoformat()
        point = {
            "ts": ts_now,
            "system_cpu_pct": sys_cpu,
            "app_cpu_pct": app_cpu,
            "ram_pct": ram_pct,
        }
        payload = {
            "ts": ts_now,
            "system_cpu_pct": sys_cpu,
            "app_cpu_pct": app_cpu,
            "ram_used_gb": ram_used,
            "ram_total_gb": ram_total,
            "ram_pct": ram_pct,
            "cpu_cores": max(1, os.cpu_count() or 4),
            "per_profile_cpu": per_profile,
            "per_job_cpu": per_job,
            "queue": snap.get("counts", {"running": 0, "queued": 0, "awaiting": 0}),
        }
        with self._lock:
            self._history.append(point)
            self._latest = payload
        return payload

    def get_snapshot(self) -> dict[str, Any]:
        with self._lock:
            snap = dict(self._latest)
            snap["history"] = list(self._history)
            return snap

    def get_cpu_aggregates(self) -> dict[str, float]:
        with self._lock:
            if not self._history:
                return {"avg_cpu_pct": 0.0, "peak_cpu_pct": 0.0}
            vals = [float(p["system_cpu_pct"]) for p in self._history]
            return {
                "avg_cpu_pct": round(sum(vals) / len(vals), 1),
                "peak_cpu_pct": round(max(vals), 1),
            }
