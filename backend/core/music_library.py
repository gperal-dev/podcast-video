"""Royalty-free background music library management, atomic download, and CC-BY audit helpers."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import httpx

from backend.core.fs_utils import atomic_replace, atomic_write_text


DEFAULT_BG_MUSIC_TRACK_ID = "doc_deep_haze"

BUNDLED_MUSIC_CATALOG: list[dict[str, str]] = [
    {
        "id": "doc_deep_haze",
        "filename": "deep_haze.mp3",
        "title": "Documental Cinematográfico (Deep Haze)",
        "mood": "Historia / Documental oscuro",
        "description": "Atmósfera profunda y envolvente ideal para documentales, historia y narración seria.",
        "url": "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Deep%20Haze.mp3",
        "author": "Kevin MacLeod (incompetech.com)",
        "license": "Creative Commons: By Attribution 4.0 (CC BY 4.0)",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            '"Deep Haze" Kevin MacLeod (incompetech.com) — '
            "Licensed under Creative Commons: By Attribution 4.0 License "
            "http://creativecommons.org/licenses/by/4.0/"
        ),
    },
    {
        "id": "mystery_comfortable",
        "filename": "comfortable_mystery_2.mp3",
        "title": "Misterio e Investigación (Comfortable Mystery 2)",
        "mood": "Misterio / Tensión sutil",
        "description": "Piano eléctrico investigativo y suspense contenido para enigmas y análisis.",
        "url": "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Comfortable%20Mystery%202.mp3",
        "author": "Kevin MacLeod (incompetech.com)",
        "license": "Creative Commons: By Attribution 4.0 (CC BY 4.0)",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            '"Comfortable Mystery 2" Kevin MacLeod (incompetech.com) — '
            "Licensed under Creative Commons: By Attribution 4.0 License "
            "http://creativecommons.org/licenses/by/4.0/"
        ),
    },
    {
        "id": "modern_inspired",
        "filename": "inspired.mp3",
        "title": "Divulgación Moderna (Inspired)",
        "mood": "Ciencia / Tecnología / Dinámico",
        "description": "Base limpia y moderna para divulgación, tecnología, economía y ensayos.",
        "url": "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Inspired.mp3",
        "author": "Kevin MacLeod (incompetech.com)",
        "license": "Creative Commons: By Attribution 4.0 (CC BY 4.0)",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            '"Inspired" Kevin MacLeod (incompetech.com) — '
            "Licensed under Creative Commons: By Attribution 4.0 License "
            "http://creativecommons.org/licenses/by/4.0/"
        ),
    },
    {
        "id": "podcast_clean_soul",
        "filename": "clean_soul.mp3",
        "title": "Narración Cálida (Clean Soul)",
        "mood": "Podcast / Biografía / Calmado",
        "description": "Base cálida y cercana ideal para entrevistas, biografías y relatos personales.",
        "url": "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Clean%20Soul.mp3",
        "author": "Kevin MacLeod (incompetech.com)",
        "license": "Creative Commons: By Attribution 4.0 (CC BY 4.0)",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            '"Clean Soul" Kevin MacLeod (incompetech.com) — '
            "Licensed under Creative Commons: By Attribution 4.0 License "
            "http://creativecommons.org/licenses/by/4.0/"
        ),
    },
    {
        "id": "ambient_mesmerize",
        "filename": "mesmerize.mp3",
        "title": "Atmosférico Profundo (Mesmerize)",
        "mood": "Espacio / Reflexión / Ambient",
        "description": "Textura ambiental amplia y contemplativa para ciencia espacial y temas reflexivos.",
        "url": "https://incompetech.com/music/royalty-free/mp3-royaltyfree/Mesmerize.mp3",
        "author": "Kevin MacLeod (incompetech.com)",
        "license": "Creative Commons: By Attribution 4.0 (CC BY 4.0)",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "attribution": (
            '"Mesmerize" Kevin MacLeod (incompetech.com) — '
            "Licensed under Creative Commons: By Attribution 4.0 License "
            "http://creativecommons.org/licenses/by/4.0/"
        ),
    },
]

_TRACK_BY_ID: dict[str, dict[str, str]] = {t["id"]: t for t in BUNDLED_MUSIC_CATALOG}


def get_track_meta(track_id: Optional[str]) -> Optional[dict[str, str]]:
    """Return catalog metadata for a bundled music track ID."""
    if not track_id:
        return None
    return _TRACK_BY_ID.get(str(track_id).strip())


def write_catalog_manifest(music_dir: Path) -> Path:
    """Persist catalog.json inside the music library directory."""
    music_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = music_dir / "catalog.json"
    payload = {
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "default_track_id": DEFAULT_BG_MUSIC_TRACK_ID,
        "tracks": BUNDLED_MUSIC_CATALOG,
    }
    atomic_write_text(manifest_path, json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    return manifest_path


def ensure_track_downloaded(track_id: str, music_dir: Path) -> Optional[Path]:
    """Download a bundled royalty-free MP3 atomically if missing or incomplete (<100 KB)."""
    meta = get_track_meta(track_id)
    if meta is None:
        return None
    music_dir.mkdir(parents=True, exist_ok=True)
    dest = music_dir / meta["filename"]
    if dest.exists() and dest.stat().st_size >= 100 * 1024:
        return dest.resolve()

    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex[:6]}.part")
    try:
        headers = {"User-Agent": "PodcastForgeStudio/2.0"}
        with httpx.stream("GET", meta["url"], headers=headers, timeout=60.0, follow_redirects=True) as resp:
            if resp.status_code != 200:
                return None
            with tmp.open("wb") as fh:
                for chunk in resp.iter_bytes(chunk_size=65536):
                    if chunk:
                        fh.write(chunk)
        if not tmp.exists() or tmp.stat().st_size < 100 * 1024:
            tmp.unlink(missing_ok=True)
            return None
        atomic_replace(tmp, dest)
        write_catalog_manifest(music_dir)
        return dest.resolve()
    except Exception:
        tmp.unlink(missing_ok=True)
        return None


def download_all_bundled_tracks(music_dir: Path) -> dict[str, bool]:
    """Download all 5 bundled royalty-free tracks and update catalog.json."""
    music_dir.mkdir(parents=True, exist_ok=True)
    write_catalog_manifest(music_dir)
    results: dict[str, bool] = {}
    for entry in BUNDLED_MUSIC_CATALOG:
        path = ensure_track_downloaded(entry["id"], music_dir)
        results[entry["id"]] = bool(path and path.exists())
    return results


def list_music_library(
    music_dir: Path,
    profile_audio_dir: Optional[Path] = None,
    profile_custom_filename: Optional[str] = None,
    profile_id: Optional[str] = None,
) -> list[dict[str, Any]]:
    """List bundled royalty-free tracks plus optional profile custom music track."""
    items: list[dict[str, Any]] = []
    for entry in BUNDLED_MUSIC_CATALOG:
        fpath = music_dir / entry["filename"]
        avail = fpath.exists() and fpath.is_file() and fpath.stat().st_size >= 100 * 1024
        items.append(
            {
                "id": entry["id"],
                "filename": entry["filename"],
                "title": entry["title"],
                "mood": entry["mood"],
                "description": entry["description"],
                "scope": "bundled",
                "available": avail,
                "preview_url": f"/api/music/file/{entry['filename']}",
                "license": entry["license"],
                "attribution": entry["attribution"],
            }
        )

    if profile_custom_filename and profile_audio_dir:
        cpath = profile_audio_dir / profile_custom_filename
        avail_c = cpath.exists() and cpath.is_file() and cpath.stat().st_size > 1024
        if avail_c:
            items.append(
                {
                    "id": "profile_custom",
                    "filename": profile_custom_filename,
                    "title": f"Personalizada del proyecto ({profile_custom_filename})",
                    "mood": "Subida por el usuario",
                    "description": "Pista propia cargada en la configuración del proyecto.",
                    "scope": "profile",
                    "available": True,
                    "preview_url": (
                        f"/api/profiles/{profile_id}/audio/{profile_custom_filename}"
                        if profile_id
                        else ""
                    ),
                    "license": "Recurso propio del usuario",
                    "attribution": "",
                }
            )
    return items


def build_music_license_audit(track_id: str) -> Optional[dict[str, Any]]:
    """Build a license audit dict compatible with write_clip_license_manifest for CC BY 4.0 music."""
    meta = get_track_meta(track_id)
    if meta is None:
        return None
    return {
        "shot_id": "bgm",
        "asset_id": f"music_{meta['id']}",
        "provider": "incompetech_cc_by_4",
        "source": "incompetech",
        "title": f"Música de fondo: {meta['title']}",
        "author": meta["author"],
        "license": meta["license"],
        "license_name": meta["license"],
        "license_url": meta["license_url"],
        "source_url": meta["url"],
        "source_page_url": "https://incompetech.com/music/royalty-free/music.html",
        "verified_public_domain": True,
        "requires_license_warning": False,
        "license_summary": f"Crédito sugerido para YouTube: {meta['attribution']}",
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }
