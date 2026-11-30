"""API routes for Podcaster Profiles, custom images, custom fonts, and background music."""

from __future__ import annotations

import json
import shutil
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend.config import get_settings
from backend.core.image_gen import ai_previews_dir, generate_preview_image
from backend.core.image_utils import IMAGE_FILE_EXTENSIONS, normalize_uploaded_image
from backend.core.music_library import list_music_library
from backend.core.profile_store import ProfileStore, slugify
from backend.core.tts_engine import (
    generate_voice_preview,
    get_or_create_profile_outro_tts,
    list_tts_catalog,
    resolve_default_outro_tts_text,
)
from backend.models.profile import (
    AspectRatio,
    CustomImage,
    ImageDisplayMode,
    ImagePriority,
    PodcasterProfile,
)


router = APIRouter(prefix="/api", tags=["profiles"])


def _store() -> ProfileStore:
    return ProfileStore(get_settings())


class DuplicateRequest(BaseModel):
    new_name: Optional[str] = None


class ImageUpdateRequest(BaseModel):
    title: Optional[str] = None
    usage_instructions: Optional[str] = None
    priority: Optional[ImagePriority] = None
    display_mode: Optional[ImageDisplayMode] = None


class GenerateAIImageRequest(BaseModel):
    prompt: str
    aspect_ratio: AspectRatio = "9:16"


class AddAIImageRequest(BaseModel):
    preview_filename: str
    title: str = ""
    usage_instructions: str = ""
    priority: ImagePriority = "alta"
    display_mode: ImageDisplayMode = "fullscreen_zoom"


class TTSPreviewRequest(BaseModel):
    text: str = ""
    engine: str = "edge_tts"
    voice: str = "es-ES-AlvaroNeural"
    rate: str = "+6%"
    openrouter_audio_model: str = "openai/gpt-audio-mini"


class OutroTTSPreviewRequest(BaseModel):
    force: bool = False
    tts_text: Optional[str] = None
    tts_engine: Optional[str] = None
    tts_voice: Optional[str] = None
    tts_rate: Optional[str] = None
    openrouter_audio_model: Optional[str] = None


def _deleted_root() -> Path:
    root = get_settings().profiles_dir / "_deleted"
    root.mkdir(parents=True, exist_ok=True)
    return root


@router.get("/profiles", response_model=list[PodcasterProfile])
def list_profiles() -> list[PodcasterProfile]:
    return _store().list_profiles()


@router.get("/profiles/deleted")
def list_deleted_profiles() -> list[dict[str, Any]]:
    droot = _deleted_root()
    items: list[dict[str, Any]] = []
    for sub in sorted(droot.iterdir(), reverse=True):
        if not sub.is_dir():
            continue
        meta_file = sub / "deleted_meta.json"
        if not meta_file.exists():
            continue
        try:
            items.append(json.loads(meta_file.read_text(encoding="utf-8")))
        except Exception:
            continue
    items.sort(key=lambda x: str(x.get("deleted_at") or ""), reverse=True)
    return items


@router.post("/profiles/deleted/{archive_id}/restore", response_model=PodcasterProfile)
def restore_deleted_profile(archive_id: str) -> PodcasterProfile:
    droot = _deleted_root().resolve()
    arch_dir = (droot / archive_id).resolve()
    if not arch_dir.is_relative_to(droot) or not arch_dir.exists():
        raise HTTPException(status_code=404, detail="Proyecto archivado no encontrado.")
    meta_file = arch_dir / "deleted_meta.json"
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="Metadatos del proyecto archivado no encontrados.")

    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    store = _store()
    base_name = str(meta.get("name") or "Proyecto restaurado").strip()
    podcast_name = str(meta.get("podcast_name") or base_name).strip()
    orig_id = str(meta.get("original_profile_id") or "").strip()

    # Create a fresh base profile linked to the preserved folders
    new_id = orig_id if (orig_id and not store.profile_dir(orig_id).exists()) else slugify(base_name)
    if store.profile_dir(new_id).exists():
        new_id = f"{new_id}_{uuid.uuid4().hex[:4]}"

    restored = PodcasterProfile(
        id=new_id,
        name=base_name,
        podcast_name=podcast_name,
        watch_folder=meta.get("watch_folder") or meta.get("input_folder") or None,
        watch_processed_folder=meta.get("watch_processed_folder") or None,
        watch_enabled=False,
    )
    saved = store.create_profile(restored)
    shutil.rmtree(arch_dir, ignore_errors=True)
    return saved


@router.delete("/profiles/deleted/{archive_id}")
def purge_deleted_profile(archive_id: str) -> dict[str, str]:
    droot = _deleted_root().resolve()
    arch_dir = (droot / archive_id).resolve()
    if not arch_dir.is_relative_to(droot) or not arch_dir.exists():
        raise HTTPException(status_code=404, detail="Proyecto archivado no encontrado.")
    shutil.rmtree(arch_dir, ignore_errors=True)
    return {"status": "purged", "archive_id": archive_id}


@router.post("/profiles", response_model=PodcasterProfile)
def create_profile(payload: PodcasterProfile) -> PodcasterProfile:
    return _store().create_profile(payload)


@router.get("/profiles/{profile_id}", response_model=PodcasterProfile)
def get_profile(profile_id: str) -> PodcasterProfile:
    try:
        return _store().get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.put("/profiles/{profile_id}", response_model=PodcasterProfile)
def update_profile(profile_id: str, payload: PodcasterProfile) -> PodcasterProfile:
    store = _store()
    try:
        store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    payload.id = profile_id
    return store.save_profile(payload)


@router.post("/profiles/{profile_id}/duplicate", response_model=PodcasterProfile)
def duplicate_profile(profile_id: str, body: Optional[DuplicateRequest] = None) -> PodcasterProfile:
    try:
        return _store().duplicate_profile(profile_id, body.new_name if body else None)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/profiles/{profile_id}")
def delete_profile(request: Request, profile_id: str) -> dict[str, Any]:
    store = _store()
    if len(store.list_profiles()) <= 1:
        raise HTTPException(status_code=400, detail="Debe existir al menos un perfil activo.")
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    # Stop project watcher if active
    watcher = getattr(request.app.state, "watcher", None)
    if watcher is not None:
        try:
            watcher.stop_project(profile_id)
        except Exception:
            pass

    cfg = get_settings()
    jm = getattr(request.app.state, "job_manager", None)
    prof_jobs = [j for j in jm.list_jobs() if j.profile_id == profile_id] if jm is not None else []
    output_folders: list[str] = []
    for j in prof_jobs:
        if j.output_dir and Path(j.output_dir).exists():
            if j.output_dir not in output_folders:
                output_folders.append(j.output_dir)

    default_input_dir = (cfg.input_dir / profile_id).resolve()
    has_default_input = default_input_dir.exists() and any(default_input_dir.iterdir())
    watch_dir_path = Path(profile.watch_folder).expanduser() if profile.watch_folder else None
    if watch_dir_path and not watch_dir_path.is_absolute():
        watch_dir_path = (cfg.base_dir / watch_dir_path).resolve()
    has_watch_files = bool(watch_dir_path and watch_dir_path.exists() and any(watch_dir_path.iterdir()))

    has_assets = bool(profile.custom_images or profile.cover_image or profile.audio.bg_music_filename)
    has_content = bool(prof_jobs or output_folders or has_default_input or has_watch_files or has_assets)

    if not has_content:
        store.delete_profile(profile_id)
        return {"status": "deleted", "archived": False, "profile_id": profile_id}

    archive_id = f"{profile_id}_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}"
    arch_dir = _deleted_root() / archive_id
    arch_dir.mkdir(parents=True, exist_ok=True)
    meta = {
        "archive_id": archive_id,
        "original_profile_id": profile_id,
        "name": profile.name,
        "podcast_name": profile.podcast_name,
        "deleted_at": datetime.now(timezone.utc).isoformat(),
        "watch_folder": profile.watch_folder,
        "watch_processed_folder": profile.watch_processed_folder,
        "input_folder": str(default_input_dir) if default_input_dir.exists() else None,
        "output_folders": output_folders,
        "jobs_count": len(prof_jobs),
    }
    (arch_dir / "deleted_meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
    store.delete_profile(profile_id)
    return {"status": "archived", "archived": True, "profile_id": profile_id, "archive_id": archive_id}


@router.post("/profiles/{profile_id}/images", response_model=PodcasterProfile)
def upload_profile_image(
    profile_id: str,
    file: UploadFile = File(...),
    title: str = Form(""),
    usage_instructions: str = Form(""),
    priority: ImagePriority = Form("alta"),
    display_mode: ImageDisplayMode = Form("fullscreen_zoom"),
) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    ext = Path(file.filename or "imagen.png").suffix.lower()
    if ext not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagen no soportado.")

    raw_bytes = file.file.read()
    try:
        dest = normalize_uploaded_image(
            raw_bytes,
            file.filename or "imagen.png",
            store.images_dir(profile_id),
            f"{slugify(Path(file.filename or 'img').stem)}_{uuid.uuid4().hex[:6]}",
            ffmpeg_path=get_settings().ffmpeg_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = dest.name

    img = CustomImage(
        id=f"img_{uuid.uuid4().hex[:8]}",
        filename=safe_name,
        title=title.strip() or Path(file.filename or safe_name).stem,
        usage_instructions=usage_instructions.strip(),
        priority=priority,
        display_mode=display_mode,
    )
    profile.custom_images.append(img)
    return store.save_profile(profile)


@router.put("/profiles/{profile_id}/images/{image_id}", response_model=PodcasterProfile)
def update_profile_image(
    profile_id: str,
    image_id: str,
    body: ImageUpdateRequest,
) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    target = next((i for i in profile.custom_images if i.id == image_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail="Imagen no encontrada en el perfil.")

    if body.title is not None:
        target.title = body.title.strip() or target.title
    if body.usage_instructions is not None:
        target.usage_instructions = body.usage_instructions
    if body.priority is not None:
        target.priority = body.priority
    if body.display_mode is not None:
        target.display_mode = body.display_mode

    return store.save_profile(profile)


@router.delete("/profiles/{profile_id}/images/{image_id}", response_model=PodcasterProfile)
def delete_profile_image(profile_id: str, image_id: str) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    kept: list[CustomImage] = []
    removed: Optional[CustomImage] = None
    for img in profile.custom_images:
        if img.id == image_id:
            removed = img
        else:
            kept.append(img)

    if removed is None:
        raise HTTPException(status_code=404, detail="Imagen no encontrada.")

    fpath = store.images_dir(profile_id) / removed.filename
    if fpath.exists():
        fpath.unlink()
    profile.custom_images = kept
    return store.save_profile(profile)


@router.post("/profiles/{profile_id}/cover", response_model=PodcasterProfile)
def upload_profile_cover(profile_id: str, file: UploadFile = File(...)) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    ext = Path(file.filename or "cover.png").suffix.lower()
    if ext not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagen no soportado.")

    raw_bytes = file.file.read()
    try:
        dest = normalize_uploaded_image(
            raw_bytes,
            file.filename or "cover.png",
            store.images_dir(profile_id),
            f"cover_{uuid.uuid4().hex[:8]}",
            ffmpeg_path=get_settings().ffmpeg_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = dest.name
    if profile.cover_image:
        old = store.images_dir(profile_id) / profile.cover_image
        if old.exists():
            try:
                old.unlink()
            except Exception:
                pass
    profile.cover_image = safe_name
    return store.save_profile(profile)


@router.delete("/profiles/{profile_id}/cover", response_model=PodcasterProfile)
def delete_profile_cover(profile_id: str) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if profile.cover_image:
        old = store.images_dir(profile_id) / profile.cover_image
        if old.exists():
            try:
                old.unlink()
            except Exception:
                pass
        profile.cover_image = None
    return store.save_profile(profile)


@router.get("/profiles/{profile_id}/images/{filename}")
def get_profile_image_file(profile_id: str, filename: str) -> FileResponse:
    store = _store()
    img_dir = store.images_dir(profile_id).resolve()
    target = (img_dir / filename).resolve()
    if not target.is_relative_to(img_dir) or not target.exists():
        raise HTTPException(status_code=404, detail="Archivo de imagen no encontrado.")
    return FileResponse(target)


@router.get("/fonts")
def list_fonts(profile_id: Optional[str] = None) -> list[dict[str, str]]:
    return _store().list_available_fonts(profile_id=profile_id)


@router.get("/fonts/file/{filename}")
def get_font_file(filename: str, profile_id: Optional[str] = None) -> FileResponse:
    store = _store()
    if profile_id:
        pfont = (store.profile_fonts_dir(profile_id) / filename).resolve()
        if pfont.is_relative_to(store.profile_fonts_dir(profile_id).resolve()) and pfont.exists():
            return FileResponse(pfont)
    gfont = (store.fonts_dir / filename).resolve()
    if gfont.is_relative_to(store.fonts_dir.resolve()) and gfont.exists():
        return FileResponse(gfont)
    raise HTTPException(status_code=404, detail="Tipografía no encontrada.")


@router.post("/profiles/{profile_id}/fonts", response_model=PodcasterProfile)
def upload_profile_font(profile_id: str, file: UploadFile = File(...)) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    orig = Path(file.filename or "custom.ttf")
    if orig.suffix.lower() not in {".ttf", ".otf"}:
        raise HTTPException(status_code=400, detail="Solo se permiten fuentes .ttf o .otf.")

    safe_name = f"{slugify(orig.stem)}{orig.suffix.lower()}"
    dest = store.profile_fonts_dir(profile_id) / safe_name
    with dest.open("wb") as out:
        shutil.copyfileobj(file.file, out)

    from backend.core.subtitle_engine import resolve_truetype_family

    profile.subtitles.font_file = safe_name
    profile.subtitles.font_name = resolve_truetype_family(dest, orig.stem)
    return store.save_profile(profile)


@router.get("/music/library")
def get_music_library(profile_id: Optional[str] = None) -> list[dict[str, Any]]:
    """Return bundled royalty-free tracks and optional profile custom music track."""
    cfg = get_settings()
    store = _store()
    prof_audio_dir: Optional[Path] = None
    custom_name: Optional[str] = None
    if profile_id:
        try:
            prof = store.get_profile(profile_id)
            prof_audio_dir = store.audio_dir(profile_id)
            custom_name = prof.audio.bg_music_filename
        except FileNotFoundError:
            pass
    return list_music_library(
        cfg.music_dir,
        profile_audio_dir=prof_audio_dir,
        profile_custom_filename=custom_name,
        profile_id=profile_id,
    )


@router.get("/music/file/{filename}")
def get_bundled_music_file(filename: str) -> FileResponse:
    """Safely serve a bundled royalty-free background music MP3."""
    mdir = get_settings().music_dir.resolve()
    target = (mdir / filename).resolve()
    if not target.is_relative_to(mdir) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Pista musical no encontrada.")
    return FileResponse(target, media_type="audio/mpeg")


@router.post("/profiles/{profile_id}/bg-music", response_model=PodcasterProfile)
def upload_bg_music(profile_id: str, file: UploadFile = File(...)) -> PodcasterProfile:
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    orig = Path(file.filename or "music.mp3")
    if orig.suffix.lower() not in {".mp3", ".wav", ".m4a", ".ogg"}:
        raise HTTPException(status_code=400, detail="Usa un archivo de audio MP3, WAV, M4A u OGG.")

    safe_name = f"bgm_{slugify(orig.stem)}{orig.suffix.lower()}"
    dest = store.audio_dir(profile_id) / safe_name
    with dest.open("wb") as out:
        shutil.copyfileobj(file.file, out)

    profile.audio.bg_music_filename = safe_name
    profile.audio.bg_music_enabled = True
    return store.save_profile(profile)


@router.delete("/profiles/{profile_id}/bg-music", response_model=PodcasterProfile)
def delete_bg_music(profile_id: str) -> PodcasterProfile:
    """Remove custom uploaded background music file from profile, keeping bundled track selection."""
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    old_name = profile.audio.bg_music_filename
    if old_name:
        adir = store.audio_dir(profile_id).resolve()
        old_path = (adir / old_name).resolve()
        if old_path.is_relative_to(adir) and old_path.exists():
            try:
                old_path.unlink()
            except Exception:
                pass
    profile.audio.bg_music_filename = None
    return store.save_profile(profile)


@router.post("/ai/generate-image")
def generate_ai_image_preview(body: GenerateAIImageRequest) -> dict[str, object]:
    """Generate a pre-production preview image via OpenRouter (never used during video pipeline)."""
    try:
        return generate_preview_image(
            prompt=body.prompt,
            aspect_ratio=body.aspect_ratio,
            settings=get_settings(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/ai/previews/{filename}")
def get_ai_preview_file(filename: str) -> FileResponse:
    """Safely serve a generated pre-production AI preview image."""
    pdir = ai_previews_dir(get_settings()).resolve()
    target = (pdir / filename).resolve()
    if not target.is_relative_to(pdir) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Imagen IA de vista previa no encontrada.")
    return FileResponse(target)


@router.post("/profiles/{profile_id}/images/from-ai", response_model=PodcasterProfile)
def add_profile_image_from_ai(profile_id: str, body: AddAIImageRequest) -> PodcasterProfile:
    """Attach a verified pre-production AI preview image onto a podcaster profile."""
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    pdir = ai_previews_dir(get_settings()).resolve()
    src = (pdir / body.preview_filename).resolve()
    if not src.is_relative_to(pdir) or not src.exists() or not src.is_file():
        raise HTTPException(status_code=404, detail="Archivo de vista previa IA no encontrado.")

    safe_name = f"ai_{slugify(body.title or Path(body.preview_filename).stem)}_{uuid.uuid4().hex[:6]}.png"
    dest = store.images_dir(profile_id) / safe_name
    shutil.copy2(src, dest)

    img = CustomImage(
        id=f"img_{uuid.uuid4().hex[:8]}",
        filename=safe_name,
        title=body.title.strip() or Path(safe_name).stem,
        usage_instructions=body.usage_instructions.strip(),
        priority=body.priority,
        display_mode=body.display_mode,
    )
    profile.custom_images.append(img)
    return store.save_profile(profile)


@router.get("/tts/voices")
def get_tts_voices() -> dict[str, object]:
    """Return all available TTS engines, Spanish voices, and runtime availability."""
    return list_tts_catalog(get_settings())


@router.post("/tts/preview")
def create_tts_preview(body: TTSPreviewRequest) -> dict[str, object]:
    """Synthesize (or reuse cached) voice sample preview WAV for UI playback."""
    try:
        return generate_voice_preview(
            text=body.text,
            engine=body.engine,
            voice=body.voice,
            rate=body.rate,
            openrouter_audio_model=body.openrouter_audio_model,
            settings=get_settings(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/tts/previews/{filename}")
def get_tts_preview_file(filename: str) -> FileResponse:
    """Safely serve a cached voice sample preview WAV."""
    pdir = (get_settings().base_dir / "cache" / "tts" / "previews").resolve()
    target = (pdir / filename).resolve()
    if not target.is_relative_to(pdir) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Muestra de voz no encontrada.")
    return FileResponse(target, media_type="audio/wav")


@router.get("/profiles/{profile_id}/audio/{filename}")
def get_profile_audio_file(profile_id: str, filename: str) -> FileResponse:
    """Safely serve audio files stored under a podcaster profile (outro music, cached CTA, BGM)."""
    store = _store()
    adir = store.audio_dir(profile_id).resolve()
    target = (adir / filename).resolve()
    if not target.is_relative_to(adir) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Audio del perfil no encontrado.")
    return FileResponse(target)


@router.post("/profiles/{profile_id}/outro-audio", response_model=PodcasterProfile)
async def upload_profile_outro_audio(profile_id: str, file: UploadFile = File(...)) -> PodcasterProfile:
    """Upload custom closing curtain music/audio for a profile."""
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    orig = Path(file.filename or "outro_music.mp3")
    if orig.suffix.lower() not in {".mp3", ".wav", ".m4a", ".ogg"}:
        raise HTTPException(status_code=400, detail="Usa un archivo MP3, WAV, M4A u OGG.")

    safe_name = f"outro_{slugify(orig.stem)}{orig.suffix.lower()}"
    dest = store.audio_dir(profile_id) / safe_name
    with dest.open("wb") as out:
        shutil.copyfileobj(file.file, out)

    profile.outro_curtain.custom_audio_filename = safe_name
    return store.save_profile(profile)


@router.delete("/profiles/{profile_id}/outro-audio", response_model=PodcasterProfile)
def delete_profile_outro_audio(profile_id: str) -> PodcasterProfile:
    """Detach custom closing curtain audio so profile falls back cleanly to cached AI voice CTA."""
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    old_name = profile.outro_curtain.custom_audio_filename
    if old_name:
        old_path = (store.audio_dir(profile_id) / old_name).resolve()
        if old_path.is_relative_to(store.audio_dir(profile_id).resolve()) and old_path.exists():
            try:
                old_path.unlink()
            except Exception:
                pass
    profile.outro_curtain.custom_audio_filename = None
    return store.save_profile(profile)


@router.post("/profiles/{profile_id}/outro-tts-preview")
def preview_profile_outro_tts(
    profile_id: str,
    body: Optional[OutroTTSPreviewRequest] = None,
) -> dict[str, object]:
    """Generate (or return cached) the profile's single persistent AI closing CTA WAV."""
    store = _store()
    try:
        profile = store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    req = body or OutroTTSPreviewRequest()
    if req.tts_text is not None:
        profile.outro_curtain.tts_text = req.tts_text
    if req.tts_engine:
        profile.intro_curtain.tts_engine = req.tts_engine  # type: ignore[assignment]
    if req.tts_voice:
        profile.intro_curtain.tts_voice = req.tts_voice
    if req.tts_rate:
        profile.intro_curtain.tts_rate = req.tts_rate
    if req.openrouter_audio_model:
        profile.intro_curtain.openrouter_audio_model = req.openrouter_audio_model

    try:
        wav_path, dur, h, cache_hit = get_or_create_profile_outro_tts(
            profile=profile,
            store=store,
            settings=get_settings(),
            force_regen=req.force,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {
        "filename": wav_path.name,
        "url": f"/api/profiles/{profile_id}/audio/{wav_path.name}",
        "duration_sec": round(dur, 3),
        "hash": h,
        "cached": cache_hit,
        "text_used": resolve_default_outro_tts_text(profile),
        "profile": profile.model_dump(mode="json"),
    }
