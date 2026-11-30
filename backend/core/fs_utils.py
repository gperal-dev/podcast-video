"""Windows-safe atomic filesystem helpers with transient lock retry & fallback."""

from __future__ import annotations

import os
import random
import threading
import time
import uuid
from pathlib import Path

_RETRYABLE_WINERRORS = (5, 32, 33)


def _is_retryable_lock_error(exc: OSError) -> bool:
    if isinstance(exc, PermissionError):
        return True
    return getattr(exc, "winerror", None) in _RETRYABLE_WINERRORS


def atomic_replace(
    src: Path,
    dst: Path,
    retries: int = 15,
    initial_delay: float = 0.02,
    max_delay: float = 0.25,
) -> None:
    """Replace ``dst`` with ``src``, retrying transient Windows file locks."""
    attempts = max(1, int(retries))
    delay = max(0.001, float(initial_delay))
    for attempt in range(attempts):
        try:
            os.replace(src, dst)
            return
        except OSError as exc:
            if not _is_retryable_lock_error(exc) or attempt >= attempts - 1:
                raise
            jitter = random.uniform(0.0, delay * 0.25)
            time.sleep(min(max_delay, delay) + jitter)
            delay = min(max_delay, delay * 1.6)


def atomic_write_text(
    target: Path,
    content: str,
    encoding: str = "utf-8",
    retries: int = 15,
) -> None:
    """Atomically write text to ``target`` using a unique temp file and retry/fallback."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(
        f".{target.name}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex[:6]}.tmp"
    )
    try:
        tmp.write_text(content, encoding=encoding)
        try:
            atomic_replace(tmp, target, retries=retries)
            return
        except OSError as exc:
            if not _is_retryable_lock_error(exc):
                raise
            tmp.unlink(missing_ok=True)
            # Last-resort direct write for stubborn AV/indexer locks on Windows
            for fb_attempt in range(5):
                try:
                    target.write_text(content, encoding=encoding)
                    return
                except OSError as fb_exc:
                    if not _is_retryable_lock_error(fb_exc) or fb_attempt >= 4:
                        raise
                    time.sleep(0.05)
    finally:
        tmp.unlink(missing_ok=True)


def read_text_with_retry(
    target: Path,
    encoding: str = "utf-8",
    retries: int = 10,
    initial_delay: float = 0.015,
    max_delay: float = 0.15,
) -> str:
    """Read text from ``target``, retrying transient Windows sharing/access locks."""
    attempts = max(1, int(retries))
    delay = max(0.001, float(initial_delay))
    for attempt in range(attempts):
        try:
            return target.read_text(encoding=encoding)
        except OSError as exc:
            if not _is_retryable_lock_error(exc) or attempt >= attempts - 1:
                raise
            jitter = random.uniform(0.0, delay * 0.25)
            time.sleep(min(max_delay, delay) + jitter)
            delay = min(max_delay, delay * 1.6)
    raise RuntimeError(f"Unexpected retry termination reading {target}")
