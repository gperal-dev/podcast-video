"""API routes for podcast upload, job execution, SSE progress stream, review mode, and watcher."""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import subprocess
import urllib.parse
import uuid
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from pydantic import BaseModel
from sse_starlette.sse import EventSourceResponse

from backend.core.audio_analyzer import get_audio_duration
from backend.core.fs_utils import atomic_write_text, read_text_with_retry
from backend.core.image_gen import ai_previews_dir, generate_preview_image
from backend.core.image_utils import IMAGE_FILE_EXTENSIONS, normalize_uploaded_image
from backend.core.openrouter_client import OpenRouterClient
from backend.core.pipeline import JobManager
from backend.core.profile_store import slugify
from backend.core.stock_fetcher import StockFetcher, _target_orientation
from backend.core.tts_engine import synthesize_speech
from backend.core.visual_director import (
    auto_assign_review_images,
    build_review_shopping_list,
    enrich_clip_visual_suggestions,
    scan_user_photos_folder,
)
from backend.core.watcher import AUDIO_EXTENSIONS, FolderWatcher
from backend.models.job import ContentHookConfig, ExecutionMode, PerformanceMode, ShotAlternative
from backend.models.profile import (
    AspectRatio,
    ContentAspectMode,
    CustomImage,
    DEFAULT_MEDIA_PROVIDERS,
    ImageSourceMode,
    MediaProviderId,
    RenderPolicy,
)


router = APIRouter(prefix="/api", tags=["jobs"])


def _jm(request: Request) -> JobManager:
    return request.app.state.job_manager


def _watcher(request: Request) -> FolderWatcher:
    return request.app.state.watcher


class ReviewUpdateRequest(BaseModel):
    clips: list[dict[str, Any]]


class SelectTopicsRequest(BaseModel):
    selections: list[dict[str, Any]]
    pause_before_render: Optional[bool] = None


class ProposeBlockRequest(BaseModel):
    block_index: int
    clip_type: str = "short_conclusive"


class WatcherStartRequest(BaseModel):
    profile_id: str
    process_existing: bool = False


class ProjectWatcherStartRequest(BaseModel):
    watch_dir: Optional[str] = None
    watch_processed_folder: Optional[str] = None
    process_existing: bool = False


class PauseRequest(BaseModel):
    force: bool = False


class FromFolderRequest(BaseModel):
    profile_id: str
    folder_path: str
    performance_mode: PerformanceMode = "balanced"
    shorts_cliffhanger: Optional[int] = None
    shorts_conclusive: Optional[int] = None
    medium_count: Optional[int] = None
    long_count: Optional[int] = None
    execution_mode: Optional[ExecutionMode] = None
    pause_before_render: Optional[bool] = None
    image_source_mode: Optional[ImageSourceMode] = None
    photos_folder_path: Optional[str] = None
    render_policy: Optional[RenderPolicy] = None
    content_aspect_mode: Optional[ContentAspectMode] = None
    subtitles_enabled: Optional[bool] = None
    bg_music_enabled: Optional[bool] = None
    bg_music_mode: Optional[Literal["default", "preset", "custom", "none"]] = None
    bg_music_track_id: Optional[str] = None
    bg_music_volume_db: Optional[float] = None
    user_focus_prompt: str = ""
    content_focus_preset: Optional[str] = None
    focus_strictness: Optional[str] = None
    intro_curtain_mode: Optional[str] = None
    intro_curtain_presentation: Optional[str] = None


class AssignShotRequest(BaseModel):
    custom_image_id: Optional[str] = None
    approve_current: bool = False
    stock_candidate: Optional[dict[str, Any]] = None
    stock_query: Optional[str] = None


class UpdateShotPresentationRequest(BaseModel):
    composition_layout: Optional[Literal["fullscreen", "framed_backdrop", "split_dual"]] = None
    transition_style: Optional[str] = None
    secondary_media_path: Optional[str] = None
    primary_label: Optional[str] = None
    secondary_label: Optional[str] = None
    end_callout_label: Optional[str] = None
    end_callout_value: Optional[str] = None
    card_title: Optional[str] = None
    card_subtitle: Optional[str] = None


_VIDEO_UPLOAD_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}
_ALLOWED_TRANSITION_STYLES = {
    "cut",
    "fade",
    "dissolve",
    "fadeblack",
    "smoothleft",
    "smoothright",
    "wipeleft",
    "wiperight",
}


class GenerateShotAIRequest(BaseModel):
    prompt: Optional[str] = None
    preview_filename: Optional[str] = None


class RenderBatchRequest(BaseModel):
    job_ids: Optional[list[str]] = None


class ReviewLinkFolderRequest(BaseModel):
    folder_path: str
    auto_assign: bool = True
    overwrite_yellow: bool = False
    overwrite_green: bool = False
    job_ids: Optional[list[str]] = None
    clip_ids: Optional[list[str]] = None
    profile_id: Optional[str] = None


class ReviewAutoAssignRequest(BaseModel):
    job_ids: Optional[list[str]] = None
    clip_ids: Optional[list[str]] = None
    folder_prefix: Optional[list[str]] = None
    overwrite_yellow: bool = True
    overwrite_green: bool = False
    profile_id: Optional[str] = None


class ReviewRemoveItemRequest(BaseModel):
    abs_path: str
    profile_id: Optional[str] = None


class ReviewRemoveFolderRequest(BaseModel):
    folder_tree_prefix: list[str]
    profile_id: Optional[str] = None


class BulkShotTarget(BaseModel):
    job_id: str
    clip_id: str
    shot_id: str


class BulkShotsActionRequest(BaseModel):
    action: Literal["mark_yellow", "clear_image", "approve_green"]
    targets: list[BulkShotTarget]


class ReviewAssignFromPathRequest(BaseModel):
    job_id: str
    clip_id: str
    shot_id: str
    abs_path: str
    title: Optional[str] = None
    match_score: Optional[int] = None


class ReviewShoppingListRequest(BaseModel):
    job_ids: Optional[list[str]] = None
    include_all: bool = False


class ReviewEnrichSuggestionsRequest(BaseModel):
    job_ids: Optional[list[str]] = None
    force: bool = False


class ContentHookUpdateRequest(BaseModel):
    enabled: Optional[bool] = None
    text: Optional[str] = None
    visual_mode: Optional[Literal["standard_design", "custom_image"]] = None
    style_override: Optional[dict[str, Any]] = None
    image_abs_path: Optional[str] = None
    clear_audio: bool = False


class ContentHookTTSRequest(BaseModel):
    text: Optional[str] = None
    engine: Optional[str] = None
    voice: Optional[str] = None
    rate: Optional[str] = None


@router.get("/jobs")
def list_jobs(request: Request) -> list[dict[str, Any]]:
    return [j.model_dump(mode="json") for j in _jm(request).list_jobs()]


@router.get("/jobs/{job_id}")
def get_job(request: Request, job_id: str) -> dict[str, Any]:
    try:
        return _jm(request).load_job(job_id).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs")
async def create_and_start_job(
    request: Request,
    profile_id: str = Form(...),
    episode_name: str = Form(""),
    shorts_cliffhanger: Optional[int] = Form(None),
    shorts_conclusive: Optional[int] = Form(None),
    medium_count: Optional[int] = Form(None),
    long_count: Optional[int] = Form(None),
    auto_mode: bool = Form(True),
    execution_mode: Optional[ExecutionMode] = Form(None),
    performance_mode: PerformanceMode = Form("balanced"),
    pause_before_render: bool = Form(False),
    visual_hook_enabled: Optional[bool] = Form(None),
    visual_hook_style: Optional[str] = Form(None),
    allowed_media_providers: Optional[str] = Form(None),
    intro_curtain_enabled: Optional[bool] = Form(None),
    outro_curtain_enabled: Optional[bool] = Form(None),
    user_focus_prompt: str = Form(""),
    content_focus_preset: Optional[str] = Form(None),
    focus_strictness: Optional[str] = Form(None),
    intro_curtain_mode: Optional[str] = Form(None),
    intro_curtain_presentation: Optional[str] = Form(None),
    image_source_mode: Optional[ImageSourceMode] = Form(None),
    photos_folder_path: Optional[str] = Form(None),
    render_policy: Optional[RenderPolicy] = Form(None),
    content_aspect_mode: Optional[ContentAspectMode] = Form(None),
    subtitles_enabled: Optional[bool] = Form(None),
    bg_music_enabled: Optional[bool] = Form(None),
    bg_music_mode: Optional[str] = Form(None),
    bg_music_track_id: Optional[str] = Form(None),
    bg_music_volume_db: Optional[float] = Form(None),
    save_analytics_report: bool = Form(False),
    audio_file: UploadFile = File(...),
    bg_music_file: Optional[UploadFile] = File(default=None),
    episode_images_meta: str = Form("[]"),
    episode_image_files: list[UploadFile] = File(default=[]),
    episode_ai_images: str = Form("[]"),
) -> dict[str, Any]:
    jm = _jm(request)
    try:
        jm.store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    orig_audio = Path(audio_file.filename or "podcast.mp3")
    if orig_audio.suffix.lower() not in AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Formato no soportado ({orig_audio.suffix}). Usa MP3, WAV, M4A, FLAC, OGG o AAC.",
        )

    parsed_providers: Optional[list[MediaProviderId]] = None
    if allowed_media_providers is not None and allowed_media_providers.strip():
        try:
            raw_p = json.loads(allowed_media_providers)
            if isinstance(raw_p, list):
                valid_set = set(DEFAULT_MEDIA_PROVIDERS)
                filtered_p = [str(x) for x in raw_p if str(x) in valid_set]
                if filtered_p:
                    parsed_providers = filtered_p  # type: ignore[assignment]
        except Exception:
            pass

    # Create job first to get its directory, then stream upload cleanly without holding file in RAM
    temp_job = jm.create_job(
        profile_id=profile_id,
        source_audio_path=jm.settings.input_dir / orig_audio.name,
        episode_name=episode_name.strip() or orig_audio.stem,
        shorts_cliffhanger=shorts_cliffhanger,
        shorts_conclusive=shorts_conclusive,
        medium_count=medium_count,
        long_count=long_count,
        auto_mode=auto_mode,
        execution_mode=execution_mode,
        performance_mode=performance_mode,
        pause_before_render=pause_before_render,
        episode_images=[],
        visual_hook_enabled=visual_hook_enabled,
        visual_hook_style=visual_hook_style,
        allowed_media_providers=parsed_providers,
        intro_curtain_enabled=intro_curtain_enabled,
        outro_curtain_enabled=outro_curtain_enabled,
        save_analytics_report=save_analytics_report,
        user_focus_prompt=user_focus_prompt,
        content_focus_preset=content_focus_preset,
        focus_strictness=focus_strictness,
        intro_curtain_mode=intro_curtain_mode,
        intro_curtain_presentation=intro_curtain_presentation,
        image_source_mode=image_source_mode,
        photos_folder_path=photos_folder_path,
        render_policy=render_policy,
        content_aspect_mode=content_aspect_mode,
        subtitles_enabled=subtitles_enabled,
        bg_music_enabled=bg_music_enabled,
        bg_music_mode=bg_music_mode,
        bg_music_track_id=bg_music_track_id,
        bg_music_volume_db=bg_music_volume_db,
    )

    jdir = jm.job_dir(temp_job.job_id)
    audio_dir = jdir / "source_audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    saved_audio = audio_dir / f"{slugify(orig_audio.stem)}{orig_audio.suffix.lower()}"

    with saved_audio.open("wb") as out_f:
        while chunk := await audio_file.read(1024 * 1024):
            out_f.write(chunk)

    if bg_music_file is not None and (bg_music_file.filename or "").strip():
        bgm_orig = Path(bg_music_file.filename or "bgm.mp3")
        if bgm_orig.suffix.lower() not in {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"}:
            raise HTTPException(
                status_code=400,
                detail="Formato de música de fondo no soportado. Usa MP3, WAV, M4A, OGG, FLAC o AAC.",
            )
        bgm_dir = jdir / "bg_music"
        bgm_dir.mkdir(parents=True, exist_ok=True)
        saved_bgm = bgm_dir / f"bgm_{slugify(bgm_orig.stem)}{bgm_orig.suffix.lower()}"
        with saved_bgm.open("wb") as out_b:
            while chunk := await bg_music_file.read(1024 * 1024):
                out_b.write(chunk)
        temp_job.bg_music_enabled = True
        temp_job.bg_music_mode = "custom"
        temp_job.bg_music_custom_path = str(saved_bgm.resolve())

    # Save optional episode-specific images
    try:
        meta_list = json.loads(episode_images_meta or "[]")
    except Exception:
        meta_list = []

    ep_dir = jm.episode_images_dir(temp_job.job_id)
    ep_images: list[CustomImage] = []
    for idx, up_img in enumerate(episode_image_files):
        ext = Path(up_img.filename or "ep.png").suffix.lower()
        if ext not in IMAGE_FILE_EXTENSIONS:
            continue
        raw_bytes = await up_img.read()
        try:
            dest = normalize_uploaded_image(
                raw_bytes,
                up_img.filename or "ep.png",
                ep_dir,
                f"ep_{idx}_{uuid.uuid4().hex[:6]}",
                ffmpeg_path=jm.settings.ffmpeg_path,
            )
        except ValueError:
            continue
        safe_img = dest.name
        m = meta_list[idx] if idx < len(meta_list) and isinstance(meta_list[idx], dict) else {}
        ep_images.append(
            CustomImage(
                id=f"epimg_{uuid.uuid4().hex[:8]}",
                filename=safe_img,
                title=str(m.get("title") or Path(up_img.filename or safe_img).stem),
                usage_instructions=str(m.get("usage_instructions") or "Usar en momentos clave del episodio"),
                priority=m.get("priority", "alta"),
                display_mode=m.get("display_mode", "fullscreen_zoom"),
            )
        )

    # Attach pre-generated AI preview images chosen before job creation
    try:
        ai_list = json.loads(episode_ai_images or "[]")
    except Exception:
        ai_list = []
    pdir = ai_previews_dir(jm.settings).resolve()
    for idx, ai_item in enumerate(ai_list if isinstance(ai_list, list) else []):
        if not isinstance(ai_item, dict):
            continue
        prev_name = str(ai_item.get("preview_filename") or "").strip()
        if not prev_name:
            continue
        src_ai = (pdir / prev_name).resolve()
        if not src_ai.is_relative_to(pdir) or not src_ai.exists() or not src_ai.is_file():
            continue
        safe_ai = f"ep_ai_{idx}_{uuid.uuid4().hex[:6]}.png"
        shutil.copy2(src_ai, ep_dir / safe_ai)
        ep_images.append(
            CustomImage(
                id=f"epimg_{uuid.uuid4().hex[:8]}",
                filename=safe_ai,
                title=str(ai_item.get("title") or Path(prev_name).stem),
                usage_instructions=str(ai_item.get("usage_instructions") or "Usar en momentos clave del episodio"),
                priority=ai_item.get("priority", "alta"),
                display_mode=ai_item.get("display_mode", "fullscreen_zoom"),
            )
        )

    temp_job.source_audio_path = str(saved_audio.resolve())
    temp_job.episode_images = ep_images
    jm._save_job(temp_job)
    jm.start_job_async(temp_job.job_id)
    return temp_job.model_dump(mode="json")


@router.post("/jobs/batch")
async def create_batch_jobs(
    request: Request,
    profile_id: str = Form(...),
    episode_names: str = Form("[]"),
    shorts_cliffhanger: Optional[int] = Form(None),
    shorts_conclusive: Optional[int] = Form(None),
    medium_count: Optional[int] = Form(None),
    long_count: Optional[int] = Form(None),
    auto_mode: bool = Form(True),
    execution_mode: Optional[ExecutionMode] = Form(None),
    performance_mode: PerformanceMode = Form("balanced"),
    pause_before_render: bool = Form(False),
    visual_hook_enabled: Optional[bool] = Form(None),
    visual_hook_style: Optional[str] = Form(None),
    allowed_media_providers: Optional[str] = Form(None),
    intro_curtain_enabled: Optional[bool] = Form(None),
    outro_curtain_enabled: Optional[bool] = Form(None),
    user_focus_prompt: str = Form(""),
    content_focus_preset: Optional[str] = Form(None),
    focus_strictness: Optional[str] = Form(None),
    intro_curtain_mode: Optional[str] = Form(None),
    intro_curtain_presentation: Optional[str] = Form(None),
    image_source_mode: Optional[ImageSourceMode] = Form(None),
    photos_folder_path: Optional[str] = Form(None),
    render_policy: Optional[RenderPolicy] = Form(None),
    content_aspect_mode: Optional[ContentAspectMode] = Form(None),
    subtitles_enabled: Optional[bool] = Form(None),
    bg_music_enabled: Optional[bool] = Form(None),
    bg_music_mode: Optional[str] = Form(None),
    bg_music_track_id: Optional[str] = Form(None),
    bg_music_volume_db: Optional[float] = Form(None),
    save_analytics_report: bool = Form(False),
    audio_files: list[UploadFile] = File(...),
    bg_music_file: Optional[UploadFile] = File(default=None),
    episode_images_meta: str = Form("[]"),
    episode_image_files: list[UploadFile] = File(default=[]),
    episode_ai_images: str = Form("[]"),
) -> dict[str, Any]:
    jm = _jm(request)
    try:
        jm.store.get_profile(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if not audio_files:
        raise HTTPException(status_code=400, detail="Debes seleccionar al menos un archivo de audio.")

    try:
        parsed_names = json.loads(episode_names or "[]")
        if not isinstance(parsed_names, list):
            parsed_names = []
    except Exception:
        parsed_names = []

    parsed_providers: Optional[list[MediaProviderId]] = None
    if allowed_media_providers is not None and allowed_media_providers.strip():
        try:
            raw_p = json.loads(allowed_media_providers)
            if isinstance(raw_p, list):
                valid_set = set(DEFAULT_MEDIA_PROVIDERS)
                filtered_p = [str(x) for x in raw_p if str(x) in valid_set]
                if filtered_p:
                    parsed_providers = filtered_p  # type: ignore[assignment]
        except Exception:
            pass

    try:
        meta_list = json.loads(episode_images_meta or "[]")
    except Exception:
        meta_list = []

    try:
        ai_list = json.loads(episode_ai_images or "[]")
    except Exception:
        ai_list = []

    # Buffer shared uploaded images once so they can be copied into each batch job
    shared_upload_bytes: list[tuple[str, str, bytes, dict[str, Any]]] = []
    for idx, up_img in enumerate(episode_image_files):
        ext = Path(up_img.filename or "ep.png").suffix.lower()
        if ext not in IMAGE_FILE_EXTENSIONS:
            continue
        raw_bytes = await up_img.read()
        m = meta_list[idx] if idx < len(meta_list) and isinstance(meta_list[idx], dict) else {}
        shared_upload_bytes.append((up_img.filename or f"ep_{idx}{ext}", ext, raw_bytes, m))

    shared_bgm_bytes: Optional[tuple[str, bytes]] = None
    if bg_music_file is not None and (bg_music_file.filename or "").strip():
        bgm_orig = Path(bg_music_file.filename or "bgm.mp3")
        if bgm_orig.suffix.lower() not in {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac"}:
            raise HTTPException(
                status_code=400,
                detail="Formato de música de fondo no soportado. Usa MP3, WAV, M4A, OGG, FLAC o AAC.",
            )
        shared_bgm_bytes = (
            f"bgm_{slugify(bgm_orig.stem)}{bgm_orig.suffix.lower()}",
            await bg_music_file.read(),
        )

    pdir = ai_previews_dir(jm.settings).resolve()

    created_jobs: list[dict[str, Any]] = []
    for f_idx, audio_file in enumerate(audio_files):
        orig_audio = Path(audio_file.filename or "podcast.mp3")
        if orig_audio.suffix.lower() not in AUDIO_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=f"Formato no soportado ({orig_audio.name}). Usa MP3, WAV, M4A, FLAC, OGG o AAC.",
            )

        custom_name = str(parsed_names[f_idx]).strip() if f_idx < len(parsed_names) else ""
        ep_title = custom_name or orig_audio.stem

        temp_job = jm.create_job(
            profile_id=profile_id,
            source_audio_path=jm.settings.input_dir / orig_audio.name,
            episode_name=ep_title,
            shorts_cliffhanger=shorts_cliffhanger,
            shorts_conclusive=shorts_conclusive,
            medium_count=medium_count,
            long_count=long_count,
            auto_mode=auto_mode,
            execution_mode=execution_mode,
            performance_mode=performance_mode,
            pause_before_render=pause_before_render,
            episode_images=[],
            visual_hook_enabled=visual_hook_enabled,
            visual_hook_style=visual_hook_style,
            allowed_media_providers=parsed_providers,
            intro_curtain_enabled=intro_curtain_enabled,
            outro_curtain_enabled=outro_curtain_enabled,
            save_analytics_report=save_analytics_report,
            user_focus_prompt=user_focus_prompt,
            content_focus_preset=content_focus_preset,
            focus_strictness=focus_strictness,
            intro_curtain_mode=intro_curtain_mode,
            intro_curtain_presentation=intro_curtain_presentation,
            image_source_mode=image_source_mode,
            photos_folder_path=photos_folder_path,
            render_policy=render_policy,
            content_aspect_mode=content_aspect_mode,
            subtitles_enabled=subtitles_enabled,
            bg_music_enabled=bg_music_enabled,
            bg_music_mode=bg_music_mode,
            bg_music_track_id=bg_music_track_id,
            bg_music_volume_db=bg_music_volume_db,
        )
        jdir = jm.job_dir(temp_job.job_id)
        audio_dir = jdir / "source_audio"
        audio_dir.mkdir(parents=True, exist_ok=True)
        saved_audio = audio_dir / f"{slugify(orig_audio.stem)}{orig_audio.suffix.lower()}"
        with saved_audio.open("wb") as out_f:
            while chunk := await audio_file.read(1024 * 1024):
                out_f.write(chunk)

        if shared_bgm_bytes is not None:
            bgm_name, bgm_data = shared_bgm_bytes
            bgm_dir = jdir / "bg_music"
            bgm_dir.mkdir(parents=True, exist_ok=True)
            saved_bgm = bgm_dir / bgm_name
            saved_bgm.write_bytes(bgm_data)
            temp_job.bg_music_enabled = True
            temp_job.bg_music_mode = "custom"
            temp_job.bg_music_custom_path = str(saved_bgm.resolve())

        ep_dir = jm.episode_images_dir(temp_job.job_id)
        ep_images: list[CustomImage] = []
        for idx, (orig_name, ext, raw_bytes, m) in enumerate(shared_upload_bytes):
            try:
                dest = normalize_uploaded_image(
                    raw_bytes,
                    orig_name,
                    ep_dir,
                    f"ep_{idx}_{uuid.uuid4().hex[:6]}",
                    ffmpeg_path=jm.settings.ffmpeg_path,
                )
            except ValueError:
                continue
            safe_img = dest.name
            ep_images.append(
                CustomImage(
                    id=f"epimg_{uuid.uuid4().hex[:8]}",
                    filename=safe_img,
                    title=str(m.get("title") or Path(orig_name).stem or f"Imagen {idx + 1}"),
                    usage_instructions=str(m.get("usage_instructions") or "Usar en momentos clave del episodio"),
                    priority=m.get("priority", "alta"),
                    display_mode=m.get("display_mode", "fullscreen_zoom"),
                )
            )

        for idx, ai_item in enumerate(ai_list if isinstance(ai_list, list) else []):
            if not isinstance(ai_item, dict):
                continue
            prev_name = str(ai_item.get("preview_filename") or "").strip()
            if not prev_name:
                continue
            src_ai = (pdir / prev_name).resolve()
            if not src_ai.is_relative_to(pdir) or not src_ai.exists() or not src_ai.is_file():
                continue
            safe_ai = f"ep_ai_{idx}_{uuid.uuid4().hex[:6]}.png"
            shutil.copy2(src_ai, ep_dir / safe_ai)
            ep_images.append(
                CustomImage(
                    id=f"epimg_{uuid.uuid4().hex[:8]}",
                    filename=safe_ai,
                    title=str(ai_item.get("title") or Path(prev_name).stem),
                    usage_instructions=str(ai_item.get("usage_instructions") or "Usar en momentos clave del episodio"),
                    priority=ai_item.get("priority", "alta"),
                    display_mode=ai_item.get("display_mode", "fullscreen_zoom"),
                )
            )

        temp_job.source_audio_path = str(saved_audio.resolve())
        temp_job.episode_images = ep_images
        jm._save_job(temp_job)
        jm.start_job_async(temp_job.job_id)
        created_jobs.append(jm.load_job(temp_job.job_id).model_dump(mode="json"))

    return {"count": len(created_jobs), "jobs": created_jobs}


@router.post("/jobs/pause-all")
def pause_all_jobs(request: Request, body: Optional[PauseRequest] = None) -> dict[str, Any]:
    force = bool(body.force) if body else False
    return _jm(request).pause_all_jobs(force=force)


@router.post("/jobs/resume-all")
def resume_all_jobs(request: Request) -> dict[str, Any]:
    resumed = _jm(request).resume_all_jobs()
    return {"count": len(resumed), "jobs": resumed}


@router.post("/jobs/{job_id}/pause")
def pause_job(request: Request, job_id: str, body: Optional[PauseRequest] = None) -> dict[str, Any]:
    force = bool(body.force) if body else False
    try:
        return _jm(request).pause_job(job_id, force=force)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/cancel")
def cancel_job(request: Request, job_id: str) -> dict[str, Any]:
    try:
        return _jm(request).cancel_job(job_id).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/resume")
def resume_job(request: Request, job_id: str) -> dict[str, Any]:
    jm = _jm(request)
    try:
        job = jm.load_job(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    job.status = "queued"
    job.error_message = None
    jm._save_job(job)
    jm.start_job_async(job_id)
    return job.model_dump(mode="json")


@router.put("/jobs/{job_id}/review")
def update_review(request: Request, job_id: str, body: ReviewUpdateRequest) -> dict[str, Any]:
    try:
        return _jm(request).update_review_edits(job_id, body.clips).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/approve")
def approve_review(request: Request, job_id: str) -> dict[str, Any]:
    try:
        return _jm(request).approve_and_resume(job_id).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/select-topics")
def select_topics(request: Request, job_id: str, body: SelectTopicsRequest) -> dict[str, Any]:
    try:
        return _jm(request).confirm_topic_selection(
            job_id=job_id,
            selections=body.selections,
            pause_before_render=body.pause_before_render,
        ).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/jobs/{job_id}/propose-block")
def propose_block(request: Request, job_id: str, body: ProposeBlockRequest) -> dict[str, Any]:
    try:
        return _jm(request).propose_topic_from_block(
            job_id=job_id,
            block_index=body.block_index,
            clip_type=body.clip_type,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/jobs/{job_id}/logs")
def get_job_logs(request: Request, job_id: str) -> dict[str, Any]:
    try:
        return {"job_id": job_id, "events": _jm(request).get_full_logs(job_id)}
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.get("/jobs/{job_id}/events")
async def stream_job_events(request: Request, job_id: str) -> EventSourceResponse:
    jm = _jm(request)
    try:
        initial = jm.load_job(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    loop = asyncio.get_running_loop()
    queue = jm.subscribe(job_id, loop)

    async def event_generator():
        try:
            init_payload = jm._sse_state_payload(initial)
            yield {"event": "state", "data": json.dumps(init_payload["job"])}
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(queue.get(), timeout=15.0)
                    yield {"event": evt.get("type", "state"), "data": json.dumps(evt.get("job", evt))}
                except asyncio.TimeoutError:
                    yield {"event": "ping", "data": "{}"}
        finally:
            jm.unsubscribe(job_id, queue)

    return EventSourceResponse(event_generator())


@router.get("/watcher")
def watcher_status(request: Request) -> dict[str, Any]:
    return _watcher(request).status()


@router.post("/watcher/start")
def watcher_start(request: Request, body: WatcherStartRequest) -> dict[str, Any]:
    try:
        return _watcher(request).start(body.profile_id, process_existing=body.process_existing)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/watcher/stop")
def watcher_stop(request: Request) -> dict[str, Any]:
    return _watcher(request).stop()


@router.get("/watchers")
def list_project_watchers(request: Request) -> dict[str, dict[str, Any]]:
    return _watcher(request).status_all()


@router.post("/watchers/{profile_id}/start")
def start_project_watcher(
    request: Request,
    profile_id: str,
    body: Optional[ProjectWatcherStartRequest] = None,
) -> dict[str, Any]:
    req = body or ProjectWatcherStartRequest()
    try:
        if req.watch_processed_folder is not None:
            jm = _jm(request)
            prof = jm.store.get_profile(profile_id)
            prof.watch_processed_folder = req.watch_processed_folder.strip() or None
            jm.store.save_profile(prof)
        return _watcher(request).start_project(
            profile_id=profile_id,
            watch_dir=req.watch_dir,
            process_existing=req.process_existing,
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/watchers/{profile_id}/stop")
def stop_project_watcher(request: Request, profile_id: str) -> dict[str, Any]:
    try:
        return _watcher(request).stop_project(profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.post("/jobs/from-folder")
def create_jobs_from_folder(request: Request, body: FromFolderRequest) -> dict[str, Any]:
    """Scan a local folder on disk and enqueue all audio files in order."""
    jm = _jm(request)
    try:
        jm.store.get_profile(body.profile_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    raw_dir = Path(body.folder_path.strip()).expanduser()
    if not raw_dir.is_absolute():
        raw_dir = (jm.settings.base_dir / raw_dir).resolve()
    else:
        raw_dir = raw_dir.resolve()
    if not raw_dir.exists() or not raw_dir.is_dir():
        raise HTTPException(status_code=400, detail="La carpeta indicada no existe.")

    audio_paths = sorted(
        [p for p in raw_dir.iterdir() if p.is_file() and p.suffix.lower() in AUDIO_EXTENSIONS],
        key=lambda p: p.name.lower(),
    )
    if not audio_paths:
        raise HTTPException(status_code=400, detail="No se encontraron archivos de audio compatibles en la carpeta.")

    created_jobs: list[dict[str, Any]] = []
    for fpath in audio_paths:
        job = jm.create_job(
            profile_id=body.profile_id,
            source_audio_path=fpath,
            episode_name=fpath.stem,
            shorts_cliffhanger=body.shorts_cliffhanger,
            shorts_conclusive=body.shorts_conclusive,
            medium_count=body.medium_count,
            long_count=body.long_count,
            execution_mode=body.execution_mode,
            performance_mode=body.performance_mode,
            pause_before_render=bool(body.pause_before_render),
            user_focus_prompt=body.user_focus_prompt,
            content_focus_preset=body.content_focus_preset,
            focus_strictness=body.focus_strictness,
            intro_curtain_mode=body.intro_curtain_mode,
            intro_curtain_presentation=body.intro_curtain_presentation,
            image_source_mode=body.image_source_mode,
            photos_folder_path=body.photos_folder_path,
            render_policy=body.render_policy,
            content_aspect_mode=body.content_aspect_mode,
            subtitles_enabled=body.subtitles_enabled,
            bg_music_enabled=body.bg_music_enabled,
            bg_music_mode=body.bg_music_mode,
            bg_music_track_id=body.bg_music_track_id,
            bg_music_volume_db=body.bg_music_volume_db,
        )
        jm.start_job_async(job.job_id)
        created_jobs.append(jm.load_job(job.job_id).model_dump(mode="json"))

    return {"count": len(created_jobs), "jobs": created_jobs}


@router.get("/stock/search")
def search_stock_assets(
    request: Request,
    query: str = Query(..., min_length=1),
    aspect_ratio: AspectRatio = Query("9:16"),
    profile_id: Optional[str] = Query(None),
) -> dict[str, Any]:
    """Search Pexels, Pixabay, and public-domain archives for live Review Inbox shot picking."""
    jm = _jm(request)
    fetcher = StockFetcher(jm.settings)
    orientation = _target_orientation(aspect_ratio)
    forbidden: list[str] = []
    allowed = set(DEFAULT_MEDIA_PROVIDERS)
    if profile_id:
        try:
            prof = jm.store.get_profile(profile_id)
            forbidden = list(prof.visual.forbidden_stock_keywords or [])
            if prof.visual.allowed_media_providers:
                allowed = set(prof.visual.allowed_media_providers)
        except FileNotFoundError:
            pass

    results: list[dict[str, Any]] = []
    used: set[str] = set()
    q_clean = query.strip()
    if "pexels" in allowed:
        results.extend(fetcher._collect_pexels_photos(q_clean, orientation, used, forbidden)[:6])
        results.extend(fetcher._collect_pexels_videos(q_clean, orientation, used, forbidden)[:4])
    if "pixabay" in allowed:
        results.extend(fetcher._collect_pixabay_photos(q_clean, orientation, used, forbidden)[:4])
        results.extend(fetcher._collect_pixabay_videos(q_clean, orientation, used, forbidden)[:3])
    if allowed & {"wikimedia_commons", "internet_archive"}:
        try:
            arch = fetcher.archive_fetcher.search_candidates(
                q_clean,
                aspect_ratio,
                used_ids=used,
                allowed_providers=allowed & {"wikimedia_commons", "internet_archive"},
            )
            results.extend(arch[:4])
        except Exception:
            pass

    return {"query": q_clean, "results": results[:20]}


def _find_job_clip_shot(jm: JobManager, job_id: str, clip_id: str, shot_id: str):
    try:
        job = jm.load_job(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    clip = next((c for c in job.clips if c.id == clip_id), None)
    if clip is None or clip.storyboard is None:
        raise HTTPException(status_code=404, detail="Clip o storyboard no encontrado.")
    shot = next((s for s in clip.storyboard.shots if s.id == shot_id), None)
    if shot is None:
        raise HTTPException(status_code=404, detail="Plano no encontrado.")
    return job, clip, shot


def _record_image_cost(jm: JobManager, job: Any, shot: Any, usage: dict[str, Any]) -> None:
    """Add an AI image call to the job total (CostMetrics) and to the shot-level counter."""
    from backend.core.openrouter_client import CostTracker

    cost = float(usage.get("cost_usd") or 0.0)
    tracker = CostTracker(initial=job.cost, usd_to_eur=jm.settings.usd_to_eur_rate)
    tracker.record(
        str(usage.get("model") or "image"),
        int(usage.get("prompt_tokens") or 0),
        int(usage.get("completion_tokens") or 0),
        cost,
    )
    job.cost = tracker.snapshot()
    shot.ai_cost_usd = round(float(getattr(shot, "ai_cost_usd", 0.0) or 0.0) + cost, 6)


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/upload-image")
async def upload_shot_image(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    ext = Path(file.filename or "imagen.png").suffix.lower()
    is_video = ext in _VIDEO_UPLOAD_EXTENSIONS
    if not is_video and ext not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagen o vídeo no soportado.")

    ep_dir = jm.episode_images_dir(job.job_id)
    raw_bytes = await file.read()
    if is_video:
        ep_dir.mkdir(parents=True, exist_ok=True)
        safe_name = f"shot_{slugify(shot_id)}_{uuid.uuid4().hex[:6]}{ext}"
        dest = ep_dir / safe_name
        dest.write_bytes(raw_bytes)
        vid_title = Path(file.filename or safe_name).stem
        shot.source_type = "stock_video"
        shot.custom_image_id = None
        shot.custom_image_filename = None
        shot.display_mode = "fullscreen_zoom"
        shot.composition_layout = "fullscreen"
        shot.secondary_media_path = None
        shot.local_media_path = str(dest.resolve())
        shot.stock_asset_id = None
        shot.review_status = "green"
        shot.verification_status = "verified"
        shot.verification_score = 1.0
        shot.verification_note = ""
        shot.review_note = f"Vídeo subido: {vid_title}"
        jm._append_log(job, f"[{clip.id}/{shot.id}] Vídeo subido en Bandeja de Revisión: {vid_title}.")
        jm._save_job(job)
        return job.model_dump(mode="json")

    try:
        dest = normalize_uploaded_image(
            raw_bytes,
            file.filename or "imagen.png",
            ep_dir,
            f"shot_{slugify(shot_id)}_{uuid.uuid4().hex[:6]}",
            ffmpeg_path=jm.settings.ffmpeg_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = dest.name

    img_id = f"epimg_{uuid.uuid4().hex[:8]}"
    img_title = Path(file.filename or safe_name).stem
    job.episode_images.append(
        CustomImage(
            id=img_id,
            filename=safe_name,
            title=img_title,
            usage_instructions=f"Asignada en bandeja de revisión ({shot_id})",
            priority="alta",
            display_mode="fullscreen_zoom",
        )
    )
    shot.source_type = "custom_image"
    shot.custom_image_id = img_id
    shot.custom_image_filename = safe_name
    shot.display_mode = "fullscreen_zoom"
    shot.local_media_path = str(dest.resolve())
    shot.stock_asset_id = None
    shot.review_status = "green"
    shot.verification_status = "verified"
    shot.verification_score = 1.0
    shot.verification_note = ""
    shot.review_note = f"Imagen subida: {img_title}"
    jm._append_log(job, f"[{clip.id}/{shot.id}] Imagen subida en Bandeja de Revisión: {img_title}.")
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/upload-secondary-image")
async def upload_shot_secondary_image(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    ext = Path(file.filename or "imagen.png").suffix.lower()
    if ext not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="La segunda imagen de comparación debe ser una imagen válida.")

    ep_dir = jm.episode_images_dir(job.job_id)
    raw_bytes = await file.read()
    try:
        dest = normalize_uploaded_image(
            raw_bytes,
            file.filename or "imagen2.png",
            ep_dir,
            f"shot_{slugify(shot_id)}_sec_{uuid.uuid4().hex[:6]}",
            ffmpeg_path=jm.settings.ffmpeg_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    shot.secondary_media_path = str(dest.resolve())
    shot.composition_layout = "split_dual"
    jm._append_log(job, f"[{clip.id}/{shot.id}] Segunda imagen de comparación subida.")
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/assign")
def assign_shot_asset(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    body: AssignShotRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    profile = jm.store.get_profile(job.profile_id)

    if body.approve_current:
        if shot.source_type == "manual_empty":
            raise HTTPException(status_code=400, detail="No puedes validar un hueco vacío sin imagen.")
        shot.review_status = "green"
        shot.verification_status = "verified"
        shot.verification_score = max(float(getattr(shot, "verification_score", 0.0) or 0.0), 0.9)
        shot.verification_note = ""
        shot.review_note = "Validado por el usuario"
        jm._save_job(job)
        return job.model_dump(mode="json")

    if body.custom_image_id:
        all_imgs = {img.id: img for img in [*profile.custom_images, *job.episode_images]}
        img = all_imgs.get(body.custom_image_id)
        if img is None:
            raise HTTPException(status_code=404, detail="Imagen propia no encontrada.")
        resolved = jm.store.resolve_custom_image_path(profile.id, img, jm.episode_images_dir(job.job_id))
        shot.source_type = "custom_image"
        shot.custom_image_id = img.id
        shot.custom_image_filename = img.filename
        shot.display_mode = img.display_mode
        shot.local_media_path = str(resolved) if resolved else None
        shot.stock_asset_id = None
        shot.review_status = "green"
        shot.verification_status = "verified"
        shot.verification_score = 1.0
        shot.verification_note = ""
        shot.review_note = f"Imagen propia: {img.title}"
        jm._save_job(job)
        return job.model_dump(mode="json")

    if body.stock_candidate:
        cand = dict(body.stock_candidate)
        fetcher = StockFetcher(jm.settings)
        dl = fetcher._download_candidate(
            cand,
            query=str(body.stock_query or shot.stock_query or cand.get("label") or "stock"),
            orientation=_target_orientation(clip.aspect_ratio),
        )
        if not dl:
            raise HTTPException(status_code=502, detail="No se pudo descargar el recurso de stock seleccionado.")
        asset_id, lpath, actual_t, audit_info = dl
        shot.stock_asset_id = asset_id
        shot.local_media_path = str(lpath)
        shot.custom_image_id = None
        shot.custom_image_filename = None
        shot.stock_query = str(body.stock_query or shot.stock_query or cand.get("label") or "")
        if actual_t.startswith("archive") or (audit_info and audit_info.get("provider") in ("wikimedia_commons", "internet_archive")):
            shot.source_type = "archive_media"
        elif actual_t == "photo":
            shot.source_type = "stock_photo"
        else:
            shot.source_type = "stock_video"
            shot.composition_layout = "fullscreen"
            shot.secondary_media_path = None
        shot.review_status = "green"
        shot.verification_status = "verified"
        shot.verification_score = 1.0
        shot.verification_note = ""
        shot.review_note = f"Stock elegido ({(audit_info or {}).get('provider', actual_t)})"
        if audit_info:
            clip.visual_credits_audit = [
                a for a in clip.visual_credits_audit if a.get("shot_id") != shot.id
            ] + [{"shot_id": shot.id, **audit_info}]
        jm._save_job(job)
        return job.model_dump(mode="json")

    raise HTTPException(status_code=400, detail="Debes indicar una acción válida para el plano.")


@router.patch("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/presentation")
def update_shot_presentation(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    body: UpdateShotPresentationRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)

    if body.composition_layout is not None:
        shot.composition_layout = body.composition_layout
        if body.composition_layout == "fullscreen":
            shot.secondary_media_path = None
            shot.primary_label = ""
            shot.secondary_label = ""

    if body.transition_style is not None:
        tr = body.transition_style.strip().lower()
        if tr not in _ALLOWED_TRANSITION_STYLES:
            raise HTTPException(status_code=400, detail="Estilo de transición no válido.")
        shot.transition_style = tr

    if body.secondary_media_path is not None:
        raw_sec = body.secondary_media_path.strip()
        if not raw_sec:
            shot.secondary_media_path = None
            if shot.composition_layout == "split_dual":
                shot.composition_layout = "fullscreen"
        else:
            sec_target = _resolve_allowed_image_path(request, jm, raw_sec)
            shot.secondary_media_path = str(sec_target)
            if shot.composition_layout != "split_dual":
                shot.composition_layout = "split_dual"

    if body.primary_label is not None:
        shot.primary_label = body.primary_label.strip()[:24]
    if body.secondary_label is not None:
        shot.secondary_label = body.secondary_label.strip()[:24]
    if body.end_callout_label is not None:
        shot.end_callout_label = body.end_callout_label.strip()[:24]
    if body.end_callout_value is not None:
        shot.end_callout_value = body.end_callout_value.strip()[:24]
    if body.card_title is not None:
        shot.card_title = body.card_title.strip()[:120]
    if body.card_subtitle is not None:
        shot.card_subtitle = body.card_subtitle.strip()[:180]

    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/generate-ai")
def generate_shot_ai_image(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    body: Optional[GenerateShotAIRequest] = None,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    profile = jm.store.get_profile(job.profile_id)
    req = body or GenerateShotAIRequest()
    ep_dir = jm.episode_images_dir(job.job_id)
    pdir = ai_previews_dir(jm.settings).resolve()

    prompt_used = (req.prompt or "").strip()
    if not prompt_used:
        spoken_bit = (shot.spoken_text or shot.reason or "").strip()
        tone_bit = (profile.visual.visual_tone or "cinematic photorealistic").strip()
        prompt_used = f"{spoken_bit} — estilo visual {tone_bit}, sin texto ni marcas de agua".strip(" —")

    if req.preview_filename:
        src_ai = (pdir / req.preview_filename).resolve()
        if not src_ai.is_relative_to(pdir) or not src_ai.exists():
            raise HTTPException(status_code=404, detail="Imagen IA previa no encontrada.")
        prev_url = f"/api/ai/previews/{req.preview_filename}"
    else:
        try:
            gen = generate_preview_image(
                prompt=prompt_used,
                aspect_ratio=clip.aspect_ratio,
                settings=jm.settings,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        src_ai = (pdir / str(gen["preview_filename"])).resolve()
        prev_url = str(gen["preview_url"])
        _record_image_cost(
            jm,
            job,
            shot,
            {"model": gen.get("model_used", "image"), "cost_usd": float(gen.get("cost_usd") or 0.0)},
        )

    safe_ai = f"shot_ai_{slugify(shot_id)}_{uuid.uuid4().hex[:6]}.png"
    dest = ep_dir / safe_ai
    shutil.copy2(src_ai, dest)
    img_id = f"epimg_{uuid.uuid4().hex[:8]}"
    job.episode_images.append(
        CustomImage(
            id=img_id,
            filename=safe_ai,
            title=f"IA {shot_id}",
            usage_instructions=prompt_used[:180],
            priority="alta",
            display_mode="fullscreen_zoom",
        )
    )
    shot.source_type = "custom_image"
    shot.custom_image_id = img_id
    shot.custom_image_filename = safe_ai
    shot.display_mode = "fullscreen_zoom"
    shot.local_media_path = str(dest.resolve())
    shot.stock_asset_id = None
    shot.review_status = "green"
    shot.review_note = "Generada con IA en Bandeja de Revisión"
    jm._append_log(job, f"[{clip.id}/{shot.id}] Imagen generada con IA y aplicada.")
    jm._save_job(job)
    return {"job": job.model_dump(mode="json"), "prompt_used": prompt_used, "preview_url": prev_url}


_IMAGE_STATE_KEYS = (
    "source_type",
    "custom_image_id",
    "custom_image_filename",
    "display_mode",
    "stock_asset_id",
    "local_media_path",
)


def _shot_image_state(shot: Any) -> dict[str, Any]:
    return {k: getattr(shot, k, None) for k in _IMAGE_STATE_KEYS}


def _apply_shot_image_state(shot: Any, state: dict[str, Any]) -> None:
    for k in _IMAGE_STATE_KEYS:
        setattr(shot, k, state.get(k))


def _shot_history_step(request: Request, job_id: str, clip_id: str, shot_id: str, undo: bool) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    src, dst = (shot.image_history, shot.image_redo) if undo else (shot.image_redo, shot.image_history)
    if not src:
        raise HTTPException(status_code=400, detail="No hay más cambios que " + ("deshacer." if undo else "rehacer."))
    state = src.pop()
    dst.append(_shot_image_state(shot))
    _apply_shot_image_state(shot, state)
    jm._append_log(job, f"[{clip.id}/{shot.id}] Edición de imagen " + ("deshecha." if undo else "rehecha."))
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/image-undo")
def undo_shot_image(request: Request, job_id: str, clip_id: str, shot_id: str) -> dict[str, Any]:
    return _shot_history_step(request, job_id, clip_id, shot_id, True)


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/image-redo")
def redo_shot_image(request: Request, job_id: str, clip_id: str, shot_id: str) -> dict[str, Any]:
    return _shot_history_step(request, job_id, clip_id, shot_id, False)


@router.post("/jobs/{job_id}/clips/{clip_id}/shots/{shot_id}/edit-image")
async def edit_shot_image(
    request: Request,
    job_id: str,
    clip_id: str,
    shot_id: str,
    action: str = Form(...),
    prompt: str = Form(""),
    mask: Optional[UploadFile] = File(None),
) -> dict[str, Any]:
    """Edit the shot's current image: 'erase' marked area, 'arrow' on marked area, or free AI 'edit'."""
    from io import BytesIO
    from PIL import Image

    from backend.core.image_edit import ai_edit_image, draw_arrows, draw_fixed_text, load_mask

    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, job_id, clip_id, shot_id)
    if action not in ("erase", "arrow", "edit", "text", "manual"):
        raise HTTPException(status_code=400, detail="Acción de edición no válida.")
    src = Path(shot.local_media_path) if shot.local_media_path else None
    if src is None or not src.exists() or src.suffix.lower() not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Este plano no tiene una imagen editable.")

    try:
        with Image.open(src) as im:
            original = im.convert("RGB")
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"No se pudo abrir la imagen: {exc}") from exc

    mask_bytes = await mask.read() if mask is not None else b""
    region = load_mask(mask_bytes, original.size) if (mask_bytes and action != "manual") else None
    if action in ("erase", "arrow") and region is None:
        raise HTTPException(status_code=400, detail="Marca primero con el pincel la zona deseada.")
    if action == "manual" and not mask_bytes:
        raise HTTPException(status_code=400, detail="No hay dibujo manual que guardar.")
    if action in ("edit", "text") and not prompt.strip():
        raise HTTPException(
            status_code=400,
            detail="Escribe el texto que quieres añadir." if action == "text" else "Escribe qué modificación quieres.",
        )

    try:
        if action == "manual":
            with Image.open(BytesIO(mask_bytes)) as ov:
                overlay = ov.convert("RGBA").resize(original.size, Image.LANCZOS)
            result = Image.alpha_composite(original.convert("RGBA"), overlay).convert("RGB")
            note = "Edición manual en Bandeja de Revisión"
        elif action == "arrow":
            result = draw_arrows(original, region)  # type: ignore[arg-type]
            note = "Flecha roja añadida en Bandeja de Revisión"
        elif action == "erase":
            result, usage = await asyncio.to_thread(ai_edit_image, original, "", region, True, jm.settings)
            _record_image_cost(jm, job, shot, usage)
            note = "Zona borrada con IA en Bandeja de Revisión"
        elif action == "text":
            result = draw_fixed_text(original, prompt, region)
            note = "Texto añadido en Bandeja de Revisión"
        else:
            result, usage = await asyncio.to_thread(ai_edit_image, original, prompt.strip(), region, False, jm.settings)
            _record_image_cost(jm, job, shot, usage)
            note = "Imagen editada con IA en Bandeja de Revisión"
    except RuntimeError as exc:
        jm._append_log(job, f"[{clip.id}/{shot.id}] Error en edit-image ({action}): {exc}", level="error")
        jm._save_job(job)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    ep_dir = jm.episode_images_dir(job.job_id)
    fname = f"shot_edit_{slugify(shot_id)}_{uuid.uuid4().hex[:6]}.png"
    dest = ep_dir / fname
    result.save(dest, format="PNG")
    img_id = f"epimg_{uuid.uuid4().hex[:8]}"
    job.episode_images.append(
        CustomImage(
            id=img_id,
            filename=fname,
            title=f"Edición {shot_id}",
            usage_instructions=(prompt.strip() or note)[:180],
            priority="alta",
            display_mode=shot.display_mode or "fullscreen_zoom",
        )
    )
    shot.image_history.append(_shot_image_state(shot))
    del shot.image_history[:-30]
    shot.image_redo = []
    shot.source_type = "custom_image"
    shot.custom_image_id = img_id
    shot.custom_image_filename = fname
    shot.local_media_path = str(dest.resolve())
    shot.stock_asset_id = None
    shot.review_status = "green"
    shot.review_note = note
    jm._append_log(job, f"[{clip.id}/{shot.id}] {note}.")
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/review/render-batch")
def render_review_batch(
    request: Request,
    body: Optional[RenderBatchRequest] = None,
) -> dict[str, Any]:
    """Queue all awaiting_review jobs (or selected job_ids) whose enabled clips have 0 red/empty shots."""
    jm = _jm(request)
    target_ids = set(body.job_ids) if (body and body.job_ids) else None
    all_jobs = jm.list_jobs()
    queued_jobs: list[dict[str, Any]] = []
    queued_videos = 0

    for j in all_jobs:
        if j.status != "awaiting_review":
            continue
        if target_ids is not None and j.job_id not in target_ids:
            continue
        enabled_clips = [c for c in j.clips if c.enabled]
        if not enabled_clips:
            continue
        has_red = any(
            (sh.source_type == "manual_empty" or sh.review_status == "red")
            for c in enabled_clips
            if c.storyboard
            for sh in c.storyboard.shots
        )
        has_incomplete_hook = any(
            c.content_hook is not None
            and c.content_hook.enabled
            and (
                not (c.content_hook.audio_path and Path(c.content_hook.audio_path).exists())
                or (
                    c.content_hook.visual_mode == "custom_image"
                    and not (c.content_hook.image_path and Path(c.content_hook.image_path).exists())
                )
            )
            for c in enabled_clips
        )
        if has_red or has_incomplete_hook:
            continue
        approved = jm.approve_and_resume(j.job_id)
        queued_jobs.append(approved.model_dump(mode="json"))
        queued_videos += len(enabled_clips)

    return {
        "queued_jobs_count": len(queued_jobs),
        "queued_videos_count": queued_videos,
        "jobs": queued_jobs,
    }


def _pool_scope_key(profile_id: Optional[str] = None) -> str:
    clean = (profile_id or "").strip()
    if not clean or clean.lower() == "all":
        return ""
    return slugify(clean) or clean


def _review_pool_root_dir(jm: JobManager) -> Path:
    d = (jm.settings.processing_dir / "_review_pool").resolve()
    d.mkdir(parents=True, exist_ok=True)
    return d


def _review_pool_dir(jm: JobManager, profile_id: Optional[str] = None) -> Path:
    root = _review_pool_root_dir(jm)
    scope = _pool_scope_key(profile_id)
    if not scope:
        return root
    d = (root / scope).resolve()
    d.mkdir(parents=True, exist_ok=True)
    return d


def _review_manifest_path(jm: JobManager, profile_id: Optional[str] = None) -> Path:
    return _review_pool_dir(jm, profile_id=profile_id) / "manifest.json"


def _load_review_manifest(jm: JobManager, profile_id: Optional[str] = None) -> dict[str, Any]:
    mpath = _review_manifest_path(jm, profile_id=profile_id)
    base: dict[str, Any] = {"linked_folders": [], "hidden_paths": [], "folder_labels": {}}
    if mpath.exists():
        try:
            raw = json.loads(read_text_with_retry(mpath, encoding="utf-8"))
            if isinstance(raw, dict):
                base["linked_folders"] = [str(x) for x in (raw.get("linked_folders") or []) if str(x).strip()]
                base["hidden_paths"] = [str(x) for x in (raw.get("hidden_paths") or []) if str(x).strip()]
                fl = raw.get("folder_labels")
                if isinstance(fl, dict):
                    base["folder_labels"] = {str(k): str(v) for k, v in fl.items()}
        except Exception:
            pass
    return base


def _save_review_manifest(jm: JobManager, manifest: dict[str, Any], profile_id: Optional[str] = None) -> None:
    mpath = _review_manifest_path(jm, profile_id=profile_id)
    atomic_write_text(mpath, json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


def _get_linked_review_folders(
    request: Request,
    jm: Optional[JobManager] = None,
    profile_id: Optional[str] = None,
) -> list[str]:
    jm_obj = jm or _jm(request)
    scope = _pool_scope_key(profile_id) or "_global"
    manifest = _load_review_manifest(jm_obj, profile_id=profile_id)
    merged: list[str] = []
    for p in manifest["linked_folders"]:
        if p not in merged:
            merged.append(p)
    if scope == "_global":
        mem_folders = getattr(request.app.state, "review_linked_folders", None) or []
        for p in mem_folders:
            sp = str(p)
            if sp and sp not in merged:
                merged.append(sp)
        request.app.state.review_linked_folders = merged
    else:
        by_scope = getattr(request.app.state, "review_linked_folders_by_scope", None) or {}
        for p in (by_scope.get(scope) or []):
            sp = str(p)
            if sp and sp not in merged:
                merged.append(sp)
        by_scope[scope] = merged
        request.app.state.review_linked_folders_by_scope = by_scope
    return merged


def _register_linked_review_folder(
    request: Request,
    folder_path: Path,
    jm: Optional[JobManager] = None,
    profile_id: Optional[str] = None,
) -> None:
    jm_obj = jm or _jm(request)
    scope = _pool_scope_key(profile_id) or "_global"
    res = str(folder_path.resolve())
    manifest = _load_review_manifest(jm_obj, profile_id=profile_id)
    if res not in manifest["linked_folders"]:
        manifest["linked_folders"].append(res)
    # Unhide any previously hidden paths inside this freshly linked folder
    manifest["hidden_paths"] = [
        hp for hp in manifest["hidden_paths"] if not Path(hp).resolve().is_relative_to(folder_path.resolve())
    ]
    _save_review_manifest(jm_obj, manifest, profile_id=profile_id)

    if scope == "_global":
        folders = getattr(request.app.state, "review_linked_folders", None)
        if folders is None:
            folders = []
            request.app.state.review_linked_folders = folders
        if res not in folders:
            folders.append(res)
    else:
        by_scope = getattr(request.app.state, "review_linked_folders_by_scope", None)
        if by_scope is None:
            by_scope = {}
            request.app.state.review_linked_folders_by_scope = by_scope
        folders = by_scope.setdefault(scope, [])
        if res not in folders:
            folders.append(res)


def _is_path_used_in_any_job(jm: JobManager, target_abs: str) -> bool:
    for job in jm.list_jobs():
        for clip in job.clips:
            if not clip.storyboard:
                continue
            for sh in clip.storyboard.shots:
                if sh.local_media_path:
                    try:
                        if str(Path(sh.local_media_path).resolve()) == target_abs:
                            return True
                    except Exception:
                        if str(sh.local_media_path) == target_abs:
                            return True
    return False


def _build_review_pool_list(
    request: Request,
    jm: JobManager,
    extra_folder: Optional[str] = None,
    profile_id: Optional[str] = None,
) -> list[dict[str, Any]]:
    clean_pid = _pool_scope_key(profile_id)
    raw_pid = (profile_id or "").strip()
    is_scoped = bool(clean_pid)
    pool_root = _review_pool_root_dir(jm)
    pool_dir = _review_pool_dir(jm, profile_id=profile_id)
    manifest = _load_review_manifest(jm, profile_id=profile_id)
    hidden_set = set(manifest["hidden_paths"])
    folder_labels: dict[str, str] = manifest.get("folder_labels") or {}
    items: list[dict[str, Any]] = []
    seen_paths: set[str] = set()

    # 1. Images uploaded directly into Review Inbox pool (flat or nested under folders/)
    pool_files: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(pool_dir):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        cur_d = Path(dirpath)
        for fn in sorted(filenames):
            fp = cur_d / fn
            if fp.suffix.lower() in IMAGE_FILE_EXTENSIONS:
                pool_files.append(fp)
    pool_files.sort(key=lambda p: p.stat().st_mtime, reverse=True)

    folders_root = (pool_dir / "folders").resolve()
    for fpath in pool_files:
        abs_str = str(fpath.resolve())
        if abs_str in seen_paths or abs_str in hidden_set:
            continue
        seen_paths.add(abs_str)
        rel_from_root = fpath.resolve().relative_to(pool_root).as_posix()
        raw_title = fpath.stem
        clean_title = raw_title.rsplit("_", 1)[0] if len(raw_title) > 8 and "_" in raw_title else raw_title
        clean_title = clean_title.replace("_", " ").replace("-", " ").strip() or fpath.name

        if fpath.resolve().is_relative_to(folders_root):
            rel_parts = list(fpath.resolve().relative_to(folders_root).parts[:-1])
            folder_tree = [folder_labels.get(seg, seg) for seg in rel_parts] if rel_parts else ["Carpetas subidas"]
        else:
            folder_tree = ["Subidas sueltas"]

        items.append(
            {
                "id": f"pool_{rel_from_root}",
                "title": clean_title,
                "filename": fpath.name,
                "abs_path": abs_str,
                "preview_url": f"/api/media/review-pool/{urllib.parse.quote(rel_from_root)}",
                "source": "uploaded",
                "folder_tree": folder_tree,
                "group_key": " / ".join(folder_tree),
            }
        )

    # 2. Linked PC folders in Review Inbox AND photos_folder_path of awaiting_review jobs/profiles (scoped when profile_id is set)
    folder_candidates: list[str] = list(_get_linked_review_folders(request, jm, profile_id=profile_id))
    awaiting_jobs = [
        j
        for j in jm.list_jobs()
        if j.status == "awaiting_review" and (not is_scoped or j.profile_id == raw_pid)
    ]
    for job in awaiting_jobs:
        if (job.photos_folder_path or "").strip():
            folder_candidates.append((job.photos_folder_path or "").strip())
        try:
            prof_j = jm.store.get_profile(job.profile_id)
            if (prof_j.photos_folder_path or "").strip():
                folder_candidates.append((prof_j.photos_folder_path or "").strip())
        except Exception:
            pass
    if is_scoped:
        try:
            prof_direct = jm.store.get_profile(raw_pid)
            if (prof_direct.photos_folder_path or "").strip():
                folder_candidates.append((prof_direct.photos_folder_path or "").strip())
        except Exception:
            pass
    if extra_folder and extra_folder.strip():
        folder_candidates.append(extra_folder.strip())

    seen_folders: set[str] = set()
    unique_folder_candidates: list[str] = []
    for fld in folder_candidates:
        try:
            res_f = str(Path(fld).expanduser().resolve())
        except Exception:
            res_f = fld
        if res_f not in seen_folders:
            seen_folders.add(res_f)
            unique_folder_candidates.append(fld)

    for fld in unique_folder_candidates:
        for ph in scan_user_photos_folder(fld, jm.settings.base_dir):
            abs_str = str(ph["abs_path"])
            if abs_str in seen_paths or abs_str in hidden_set:
                continue
            seen_paths.add(abs_str)
            fchain = list(ph.get("folder_chain") or [Path(fld).name or "Carpeta"])
            items.append(
                {
                    "id": ph["photo_id"],
                    "title": ph["title"],
                    "filename": ph["filename"],
                    "abs_path": abs_str,
                    "preview_url": f"/api/media/local-image?path={urllib.parse.quote(abs_str)}",
                    "source": "linked_folder",
                    "folder_tree": fchain,
                    "group_key": " / ".join(fchain),
                }
            )

    # 3. Profile/Episode images + AI/uploaded/downloaded shot assets of awaiting_review jobs
    seen_profs_for_pool: set[str] = set()
    target_prof_ids = [raw_pid] if is_scoped else []
    for job in awaiting_jobs:
        if job.profile_id not in target_prof_ids:
            target_prof_ids.append(job.profile_id)
    for pid_pool in target_prof_ids:
        if pid_pool in seen_profs_for_pool:
            continue
        seen_profs_for_pool.add(pid_pool)
        try:
            prof_obj = jm.store.get_profile(pid_pool)
            for pimg in prof_obj.custom_images:
                if pimg.display_mode in ("watermark", "outro_cta"):
                    continue
                resolved_p = jm.store.resolve_custom_image_path(prof_obj.id, pimg, None)
                if not resolved_p or not resolved_p.exists() or not resolved_p.is_file():
                    continue
                abs_str = str(resolved_p.resolve())
                if abs_str in seen_paths or abs_str in hidden_set:
                    continue
                seen_paths.add(abs_str)
                ftree = ["Mis imágenes", prof_obj.name]
                items.append(
                    {
                        "id": pimg.id,
                        "custom_image_id": pimg.id,
                        "title": pimg.title or Path(pimg.filename).stem,
                        "filename": pimg.filename,
                        "abs_path": abs_str,
                        "preview_url": f"/api/profiles/{urllib.parse.quote(prof_obj.id)}/images/{urllib.parse.quote(pimg.filename)}",
                        "source": "profile",
                        "folder_tree": ftree,
                        "group_key": " / ".join(ftree),
                    }
                )
        except Exception:
            pass

    for job in awaiting_jobs:
        ep_dir = jm.episode_images_dir(job.job_id)
        for img in reversed(job.episode_images):
            fpath = (ep_dir / img.filename).resolve()
            if not fpath.exists() or not fpath.is_file():
                continue
            abs_str = str(fpath)
            if abs_str in seen_paths or abs_str in hidden_set:
                continue
            seen_paths.add(abs_str)
            is_ai_img = img.filename.startswith("shot_ai_")
            ftree = ["Generadas con IA"] if is_ai_img else ["Del episodio", job.episode_name]
            items.append(
                {
                    "id": img.id,
                    "custom_image_id": img.id,
                    "title": img.title or Path(img.filename).stem,
                    "filename": img.filename,
                    "abs_path": abs_str,
                    "preview_url": f"/api/media/processing/{urllib.parse.quote(job.job_id)}/episode_images/{urllib.parse.quote(img.filename)}",
                    "source": "ai" if is_ai_img else "episode",
                    "folder_tree": ftree,
                    "group_key": " / ".join(ftree),
                }
            )
        for clip in job.clips:
            if not clip.enabled or not clip.storyboard:
                continue
            for sh in clip.storyboard.shots:
                lpath = (sh.local_media_path or "").strip()
                if not lpath:
                    continue
                p_obj = Path(lpath)
                if p_obj.suffix.lower() not in IMAGE_FILE_EXTENSIONS or not p_obj.exists() or not p_obj.is_file():
                    continue
                abs_str = str(p_obj.resolve())
                if abs_str in seen_paths or abs_str in hidden_set:
                    continue
                seen_paths.add(abs_str)
                is_stk = sh.source_type in ("stock_photo", "archive_media")
                ftree = ["Stock descargado"] if is_stk else ["Del episodio", job.episode_name]
                clean_title = (
                    (sh.visual_suggestion or sh.stock_query or p_obj.stem).strip()[:60]
                    if is_stk
                    else (p_obj.stem.replace("_", " ").replace("-", " ").strip() or p_obj.name)
                )
                items.append(
                    {
                        "id": sh.stock_asset_id or f"shot_{job.job_id}_{sh.id}",
                        "title": clean_title,
                        "filename": p_obj.name,
                        "abs_path": abs_str,
                        "preview_url": f"/api/media/local-image?path={urllib.parse.quote(abs_str)}",
                        "source": "stock" if is_stk else "episode",
                        "folder_tree": ftree,
                        "group_key": " / ".join(ftree),
                    }
                )

    # 4. Global ai_previews_dir ONLY when unscoped (avoid leaking previews across isolated projects)
    pdir = ai_previews_dir(jm.settings).resolve()
    if not is_scoped and pdir.exists():
        for pf in sorted(pdir.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)[:40]:
            if not pf.is_file() or pf.suffix.lower() not in IMAGE_FILE_EXTENSIONS:
                continue
            abs_str = str(pf.resolve())
            if abs_str in seen_paths or abs_str in hidden_set:
                continue
            seen_paths.add(abs_str)
            ftree = ["Generadas con IA"]
            items.append(
                {
                    "id": f"aiprev_{pf.name}",
                    "title": f"IA {pf.stem[-6:]}",
                    "filename": pf.name,
                    "abs_path": abs_str,
                    "preview_url": f"/api/ai/previews/{urllib.parse.quote(pf.name)}",
                    "source": "ai",
                    "folder_tree": ftree,
                    "group_key": " / ".join(ftree),
                }
            )

    return items


@router.get("/review/pool")
def get_review_pool(
    request: Request,
    folder_path: Optional[str] = Query(None),
    profile_id: Optional[str] = Query(None),
) -> dict[str, Any]:
    jm = _jm(request)
    return {
        "items": _build_review_pool_list(request, jm, extra_folder=folder_path, profile_id=profile_id),
        "linked_folders": _get_linked_review_folders(request, jm, profile_id=profile_id),
    }


@router.post("/review/pool/upload")
async def upload_review_pool_images(
    request: Request,
    files: list[UploadFile] = File(...),
    auto_assign: bool = Form(True),
    overwrite_yellow: bool = Form(False),
    overwrite_green: bool = Form(False),
    job_ids_json: Optional[str] = Form(None),
    clip_ids_json: Optional[str] = Form(None),
    relative_paths_json: Optional[str] = Form(None),
    profile_id: Optional[str] = Form(None),
) -> dict[str, Any]:
    jm = _jm(request)
    pool_root = _review_pool_root_dir(jm)
    pool_dir = _review_pool_dir(jm, profile_id=profile_id)
    manifest = _load_review_manifest(jm, profile_id=profile_id)
    folder_labels: dict[str, str] = manifest.get("folder_labels") or {}
    uploaded_items: list[dict[str, Any]] = []

    rel_paths: list[str] = []
    if relative_paths_json:
        try:
            parsed_rp = json.loads(relative_paths_json)
            if isinstance(parsed_rp, list):
                rel_paths = [str(x or "") for x in parsed_rp]
        except Exception:
            rel_paths = []

    for idx, f in enumerate(files):
        raw_rel = (rel_paths[idx] if idx < len(rel_paths) else "") or (f.filename or "img.png")
        rel_obj = Path(raw_rel.replace("\\", "/"))
        ext = rel_obj.suffix.lower()
        if ext not in IMAGE_FILE_EXTENSIONS:
            continue

        raw_bytes = await f.read()
        dir_parts = [p for p in rel_obj.parts[:-1] if p and p not in (".", "..", "/", "\\")]
        if dir_parts:
            safe_segs: list[str] = []
            readable_segs: list[str] = []
            for seg in dir_parts:
                s_seg = slugify(seg) or "carpeta"
                safe_segs.append(s_seg)
                readable_segs.append(seg)
                folder_labels[s_seg] = seg
            dest_dir = pool_dir / "folders" / Path(*safe_segs)
            folder_tree = readable_segs
        else:
            dest_dir = pool_dir
            folder_tree = ["Subidas sueltas"]

        stem = slugify(rel_obj.stem or "imagen") or "imagen"
        try:
            dest = normalize_uploaded_image(
                raw_bytes,
                rel_obj.name,
                dest_dir,
                f"{stem}_{uuid.uuid4().hex[:6]}",
                ffmpeg_path=jm.settings.ffmpeg_path,
            )
        except ValueError:
            continue

        abs_str = str(dest.resolve())
        rel_from_pool = dest.resolve().relative_to(pool_root).as_posix()
        manifest["hidden_paths"] = [hp for hp in manifest["hidden_paths"] if hp != abs_str]
        uploaded_items.append(
            {
                "id": f"pool_{rel_from_pool}",
                "title": rel_obj.stem or stem,
                "filename": dest.name,
                "abs_path": abs_str,
                "folder_tree": folder_tree,
                "folder_context": " / ".join(folder_tree),
            }
        )

    manifest["folder_labels"] = folder_labels
    _save_review_manifest(jm, manifest, profile_id=profile_id)

    if not uploaded_items:
        raise HTTPException(status_code=400, detail="No se subieron imágenes válidas.")

    assigned_count = 0
    if auto_assign:
        target_ids: Optional[set[str]] = None
        if job_ids_json:
            try:
                parsed_ids = json.loads(job_ids_json)
                if isinstance(parsed_ids, list):
                    target_ids = {str(x) for x in parsed_ids}
            except Exception:
                target_ids = None
        target_clips: Optional[set[str]] = None
        if clip_ids_json:
            try:
                parsed_cids = json.loads(clip_ids_json)
                if isinstance(parsed_cids, list):
                    target_clips = {str(x) for x in parsed_cids}
            except Exception:
                target_clips = None

        raw_pid = (profile_id or "").strip()
        scope_pid = raw_pid if raw_pid and raw_pid.lower() != "all" else ""
        awaiting = [
            j
            for j in jm.list_jobs()
            if j.status == "awaiting_review"
            and (target_ids is None or j.job_id in target_ids)
            and (not scope_pid or j.profile_id == scope_pid)
        ]
        llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
        res_assign = auto_assign_review_images(
            awaiting,
            uploaded_items,
            llm=llm,
            overwrite_yellow=overwrite_yellow,
            overwrite_green=overwrite_green,
            clip_ids=target_clips,
        )
        assigned_count = int(res_assign["assigned_count"])
        touched = set(res_assign["touched_job_ids"])
        for j in awaiting:
            if j.job_id in touched:
                jm._append_log(j, f"Bandeja de Revisión: {assigned_count} escena(s) completadas automáticamente.")
                jm._save_job(j)

    return {
        "uploaded_count": len(uploaded_items),
        "assigned_count": assigned_count,
        "pool": _build_review_pool_list(request, jm, profile_id=profile_id),
        "jobs": [j.model_dump(mode="json") for j in jm.list_jobs()],
    }


@router.post("/review/pool/link-folder")
def link_review_pool_folder(
    request: Request,
    body: ReviewLinkFolderRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    raw = (body.folder_path or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="Debes indicar una carpeta.")
    target_dir = Path(raw).expanduser()
    if not target_dir.is_absolute():
        target_dir = (jm.settings.base_dir / target_dir).resolve()
    else:
        target_dir = target_dir.resolve()
    if not target_dir.exists() or not target_dir.is_dir():
        raise HTTPException(status_code=404, detail=f"Carpeta no encontrada: {raw}")

    _register_linked_review_folder(request, target_dir, jm, profile_id=body.profile_id)
    scanned = scan_user_photos_folder(str(target_dir), jm.settings.base_dir)
    candidates = [
        {
            "id": ph["photo_id"],
            "title": ph["title"],
            "filename": ph["filename"],
            "abs_path": ph["abs_path"],
            "folder_tree": ph.get("folder_chain") or [target_dir.name],
            "folder_context": ph.get("folder_context") or target_dir.name,
        }
        for ph in scanned
    ]

    assigned_count = 0
    raw_pid = (body.profile_id or "").strip()
    scope_pid = raw_pid if raw_pid and raw_pid.lower() != "all" else ""
    if body.auto_assign and candidates:
        target_ids = set(body.job_ids) if body.job_ids else None
        target_clips = set(body.clip_ids) if body.clip_ids else None
        awaiting = [
            j
            for j in jm.list_jobs()
            if j.status == "awaiting_review"
            and (target_ids is None or j.job_id in target_ids)
            and (not scope_pid or j.profile_id == scope_pid)
        ]
        llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
        res_assign = auto_assign_review_images(
            awaiting,
            candidates,
            llm=llm,
            overwrite_yellow=body.overwrite_yellow,
            overwrite_green=body.overwrite_green,
            clip_ids=target_clips,
        )
        assigned_count = int(res_assign["assigned_count"])
        touched = set(res_assign["touched_job_ids"])
        for j in awaiting:
            if j.job_id in touched:
                jm._append_log(j, f"Carpeta enlazada en Bandeja: {assigned_count} escena(s) asignadas.")
                jm._save_job(j)

    return {
        "folder_path": str(target_dir),
        "found_count": len(candidates),
        "assigned_count": assigned_count,
        "pool": _build_review_pool_list(request, jm, profile_id=body.profile_id),
        "jobs": [j.model_dump(mode="json") for j in jm.list_jobs()],
    }


@router.post("/review/pool/remove-item")
def remove_review_pool_item(
    request: Request,
    body: ReviewRemoveItemRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    pool_dir = _review_pool_dir(jm, profile_id=body.profile_id)
    try:
        resolved = Path(body.abs_path).expanduser().resolve()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Ruta inválida.") from exc
    abs_str = str(resolved)
    manifest = _load_review_manifest(jm, profile_id=body.profile_id)

    if resolved.is_relative_to(pool_dir) and resolved.exists() and resolved.is_file():
        if not _is_path_used_in_any_job(jm, abs_str):
            try:
                resolved.unlink()
            except Exception:
                if abs_str not in manifest["hidden_paths"]:
                    manifest["hidden_paths"].append(abs_str)
        else:
            if abs_str not in manifest["hidden_paths"]:
                manifest["hidden_paths"].append(abs_str)
    else:
        if abs_str not in manifest["hidden_paths"]:
            manifest["hidden_paths"].append(abs_str)

    _save_review_manifest(jm, manifest, profile_id=body.profile_id)
    return {
        "pool": _build_review_pool_list(request, jm, profile_id=body.profile_id),
        "linked_folders": _get_linked_review_folders(request, jm, profile_id=body.profile_id),
    }


@router.post("/review/pool/remove-folder")
def remove_review_pool_folder(
    request: Request,
    body: ReviewRemoveFolderRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    prefix = [str(x).strip() for x in (body.folder_tree_prefix or []) if str(x).strip()]
    if not prefix:
        raise HTTPException(status_code=400, detail="Carpeta vacía.")

    pool_dir = _review_pool_dir(jm, profile_id=body.profile_id)
    manifest = _load_review_manifest(jm, profile_id=body.profile_id)
    current_pool = _build_review_pool_list(request, jm, profile_id=body.profile_id)

    # If prefix is a single root segment matching a linked folder name, unlink it completely
    if len(prefix) == 1:
        kept_links: list[str] = []
        for lf in list(manifest["linked_folders"]):
            if Path(lf).name == prefix[0]:
                continue
            kept_links.append(lf)
        manifest["linked_folders"] = kept_links
        scope = _pool_scope_key(body.profile_id) or "_global"
        if scope == "_global":
            request.app.state.review_linked_folders = list(kept_links)
        else:
            by_scope = getattr(request.app.state, "review_linked_folders_by_scope", None) or {}
            by_scope[scope] = list(kept_links)
            request.app.state.review_linked_folders_by_scope = by_scope

    for item in current_pool:
        ft = list(item.get("folder_tree") or [])
        if len(ft) >= len(prefix) and ft[: len(prefix)] == prefix:
            abs_str = str(item.get("abs_path") or "")
            if not abs_str:
                continue
            p_obj = Path(abs_str)
            if p_obj.is_relative_to(pool_dir) and p_obj.exists() and p_obj.is_file() and not _is_path_used_in_any_job(jm, abs_str):
                try:
                    p_obj.unlink()
                    continue
                except Exception:
                    pass
            if abs_str not in manifest["hidden_paths"]:
                manifest["hidden_paths"].append(abs_str)

    # Clean empty subdirectories inside _review_pool/folders
    folders_root = pool_dir / "folders"
    if folders_root.exists():
        for sub in sorted(folders_root.rglob("*"), reverse=True):
            if sub.is_dir():
                try:
                    if not any(sub.iterdir()):
                        sub.rmdir()
                except Exception:
                    pass

    _save_review_manifest(jm, manifest, profile_id=body.profile_id)
    return {
        "pool": _build_review_pool_list(request, jm, profile_id=body.profile_id),
        "linked_folders": _get_linked_review_folders(request, jm, profile_id=body.profile_id),
    }


@router.post("/review/auto-assign")
def run_review_auto_assign(
    request: Request,
    body: Optional[ReviewAutoAssignRequest] = None,
) -> dict[str, Any]:
    jm = _jm(request)
    req = body or ReviewAutoAssignRequest()
    pool = _build_review_pool_list(request, jm, profile_id=req.profile_id)
    if req.folder_prefix:
        pref = [str(x).strip() for x in req.folder_prefix if str(x).strip()]
        pool = [
            it
            for it in pool
            if len(it.get("folder_tree") or []) >= len(pref) and list(it.get("folder_tree") or [])[: len(pref)] == pref
        ]

    if not pool:
        return {"assigned_count": 0, "jobs": [j.model_dump(mode="json") for j in jm.list_jobs()]}

    candidates = [
        {
            "id": it["id"],
            "custom_image_id": it.get("custom_image_id"),
            "title": it["title"],
            "filename": it["filename"],
            "abs_path": it["abs_path"],
            "folder_tree": it.get("folder_tree") or [],
            "folder_context": it.get("group_key") or "",
        }
        for it in pool
    ]
    target_ids = set(req.job_ids) if req.job_ids else None
    target_clips = set(req.clip_ids) if req.clip_ids else None
    raw_pid = (req.profile_id or "").strip()
    scope_pid = raw_pid if raw_pid and raw_pid.lower() != "all" else ""
    awaiting = [
        j
        for j in jm.list_jobs()
        if j.status == "awaiting_review"
        and (target_ids is None or j.job_id in target_ids)
        and (not scope_pid or j.profile_id == scope_pid)
    ]
    llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
    res_assign = auto_assign_review_images(
        awaiting,
        candidates,
        llm=llm,
        overwrite_yellow=req.overwrite_yellow,
        overwrite_green=req.overwrite_green,
        clip_ids=target_clips,
    )
    assigned_count = int(res_assign["assigned_count"])
    touched = set(res_assign["touched_job_ids"])
    for j in awaiting:
        if j.job_id in touched:
            jm._append_log(j, f"Auto-asignación IA en Bandeja: {assigned_count} escena(s) completadas.")
            jm._save_job(j)

    return {
        "assigned_count": assigned_count,
        "jobs": [j.model_dump(mode="json") for j in jm.list_jobs()],
    }


@router.post("/review/shots/bulk-action")
def bulk_update_review_shots(
    request: Request,
    body: BulkShotsActionRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    if not body.targets:
        return {"updated_count": 0, "jobs": []}

    by_job: dict[str, list[BulkShotTarget]] = {}
    for tgt in body.targets:
        by_job.setdefault(tgt.job_id, []).append(tgt)

    updated_count = 0
    touched_jobs: list[dict[str, Any]] = []
    for jid, items in by_job.items():
        try:
            job = jm.load_job(jid)
        except FileNotFoundError:
            continue
        clip_map = {c.id: c for c in job.clips}
        job_changed = False
        for tgt in items:
            clip = clip_map.get(tgt.clip_id)
            if not clip or not clip.storyboard:
                continue
            sh = next((s for s in clip.storyboard.shots if s.id == tgt.shot_id), None)
            if sh is None:
                continue
            if body.action == "mark_yellow":
                if sh.source_type != "manual_empty":
                    sh.review_status = "yellow"
                    sh.review_note = "Marcado como dudoso para revisión"
                    updated_count += 1
                    job_changed = True
            elif body.action == "clear_image":
                sh.source_type = "manual_empty"
                sh.local_media_path = None
                sh.custom_image_id = None
                sh.custom_image_filename = None
                sh.stock_asset_id = None
                sh.review_status = "red"
                sh.review_note = "Imagen retirada manualmente"
                updated_count += 1
                job_changed = True
            elif body.action == "approve_green":
                if sh.source_type != "manual_empty":
                    sh.review_status = "green"
                    sh.review_note = "Validado en bloque"
                    updated_count += 1
                    job_changed = True
        if job_changed:
            jm._append_log(job, f"Acción en bloque ({body.action}): {updated_count} escena(s) actualizadas.")
            jm._save_job(job)
            touched_jobs.append(job.model_dump(mode="json"))

    return {"updated_count": updated_count, "jobs": touched_jobs}


@router.post("/jobs/{job_id}/clips/{clip_id}/render")
def render_single_review_clip(
    request: Request,
    job_id: str,
    clip_id: str,
) -> dict[str, Any]:
    jm = _jm(request)
    try:
        return jm.render_single_clip_async(job_id, clip_id).model_dump(mode="json")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _find_job_clip(jm: JobManager, job_id: str, clip_id: str):
    try:
        job = jm.load_job(job_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    clip = next((c for c in job.clips if c.id == clip_id), None)
    if clip is None:
        raise HTTPException(status_code=404, detail="Clip no encontrado.")
    return job, clip


def _resolve_allowed_image_path(
    request: Request,
    jm: JobManager,
    raw_path: str,
    job: Optional[Any] = None,
) -> Path:
    try:
        target = Path(raw_path).expanduser().resolve()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Ruta de imagen inválida.") from exc
    if target.suffix.lower() not in IMAGE_FILE_EXTENSIONS or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Imagen no encontrada en disco.")

    allowed_roots: list[Path] = [
        jm.settings.processing_dir.resolve(),
        jm.settings.profiles_dir.resolve(),
        jm.settings.cache_stock_dir.resolve(),
        ai_previews_dir(jm.settings).resolve(),
        jm.settings.base_dir.resolve(),
    ]
    for fld in _get_linked_review_folders(request, jm):
        allowed_roots.append(Path(fld).resolve())
    if job is not None:
        j_prof_id = getattr(job, "profile_id", None)
        if j_prof_id:
            for fld in _get_linked_review_folders(request, jm, profile_id=j_prof_id):
                allowed_roots.append(Path(fld).resolve())
        j_pf = (getattr(job, "photos_folder_path", None) or "").strip()
        if j_pf:
            jp_res = Path(j_pf).expanduser()
            allowed_roots.append((jp_res if jp_res.is_absolute() else jm.settings.base_dir / jp_res).resolve())
    for prof in jm.store.list_profiles():
        pf = (getattr(prof, "photos_folder_path", None) or "").strip()
        if pf:
            p_res = Path(pf).expanduser()
            allowed_roots.append((p_res if p_res.is_absolute() else jm.settings.base_dir / p_res).resolve())
    if not any(target.is_relative_to(r) for r in allowed_roots):
        raise HTTPException(status_code=403, detail="Ruta fuera de las carpetas permitidas.")
    return target


@router.post("/review/assign-from-path")
def assign_shot_from_path(
    request: Request,
    body: ReviewAssignFromPathRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip, shot = _find_job_clip_shot(jm, body.job_id, body.clip_id, body.shot_id)
    target = _resolve_allowed_image_path(request, jm, body.abs_path, job=job)
    target_str = str(target)

    shot.image_history.append(_shot_image_state(shot))
    del shot.image_history[:-30]
    shot.image_redo = []

    prev_abs = str(shot.local_media_path or "").strip()
    prev_was_custom = shot.source_type == "custom_image" and bool(prev_abs)
    prev_alt: Optional[ShotAlternative] = None
    if prev_was_custom:
        try:
            prev_res = str(Path(prev_abs).resolve())
        except Exception:
            prev_res = prev_abs
        if prev_res != target_str:
            prev_p = Path(prev_res)
            prev_alt = ShotAlternative(
                photo_id=shot.custom_image_id or shot.custom_image_filename or prev_p.stem,
                abs_path=prev_res,
                filename=shot.custom_image_filename or prev_p.name,
                title=prev_p.stem,
                folder_context=prev_p.parent.name if prev_p.parent.name else "",
                match_score=int(shot.match_score or 50),
                reason="Opción anterior reemplazada en revisión",
            )

    chosen_score = body.match_score
    remaining_alts: list[ShotAlternative] = []
    for alt in (shot.suggested_alternatives or []):
        try:
            alt_res = str(Path(alt.abs_path).resolve()) if alt.abs_path else ""
        except Exception:
            alt_res = str(alt.abs_path or "")
        if alt_res == target_str:
            if chosen_score is None:
                chosen_score = alt.match_score
            continue
        remaining_alts.append(alt)
    if prev_alt is not None:
        remaining_alts.append(prev_alt)
    shot.suggested_alternatives = remaining_alts[:2]

    label = (body.title or target.stem).strip() or target.name
    shot.source_type = "custom_image"
    shot.custom_image_id = None
    shot.custom_image_filename = target.name
    shot.display_mode = "fullscreen_zoom"
    shot.local_media_path = target_str
    shot.stock_asset_id = None
    shot.review_status = "green"
    shot.verification_status = "verified"
    shot.verification_score = 1.0
    shot.verification_note = ""
    if chosen_score is not None:
        shot.match_score = max(0, min(100, int(chosen_score)))
        shot.ai_decision_badge = f"Elegida de sugerencias ({shot.match_score}%)"
    else:
        shot.match_score = None
        shot.ai_decision_badge = "Elegida desde banco"
    shot.review_note = f"Asignada desde banco ({label})"
    jm._append_log(job, f"[{clip.id}/{shot.id}] Imagen asignada desde banco: {label}.")
    jm._save_job(job)
    return job.model_dump(mode="json")


def _enrich_awaiting_jobs(
    jm: JobManager,
    jobs: list[Any],
    force: bool = False,
) -> int:
    llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
    updated_count = 0
    for job in jobs:
        if job.status != "awaiting_review":
            continue
        try:
            prof = jm.store.get_profile(job.profile_id)
        except Exception:
            continue
        job_changed = False
        for clip in job.clips:
            if not clip.enabled or not clip.storyboard:
                continue
            if enrich_clip_visual_suggestions(clip, prof, llm, force=force):
                job_changed = True
        if job_changed:
            jm._save_job(job)
            updated_count += 1
    return updated_count


@router.post("/review/enrich-suggestions")
def enrich_review_suggestions(
    request: Request,
    body: Optional[ReviewEnrichSuggestionsRequest] = None,
) -> dict[str, Any]:
    """Backfill or regenerate hyper-specific visual_suggestion on awaiting_review jobs."""
    jm = _jm(request)
    req = body or ReviewEnrichSuggestionsRequest()
    target_ids = set(req.job_ids) if req.job_ids else None
    awaiting = [
        j
        for j in jm.list_jobs()
        if j.status == "awaiting_review" and (target_ids is None or j.job_id in target_ids)
    ]
    updated_count = _enrich_awaiting_jobs(jm, awaiting, force=req.force)
    return {
        "updated_jobs_count": updated_count,
        "jobs": [j.model_dump(mode="json") for j in awaiting],
    }


@router.post("/review/shopping-list")
def get_review_shopping_list(
    request: Request,
    body: Optional[ReviewShoppingListRequest] = None,
) -> dict[str, Any]:
    jm = _jm(request)
    req = body or ReviewShoppingListRequest()
    target_ids = set(req.job_ids) if req.job_ids else None
    awaiting = [
        j
        for j in jm.list_jobs()
        if j.status == "awaiting_review" and (target_ids is None or j.job_id in target_ids)
    ]
    _enrich_awaiting_jobs(jm, awaiting, force=False)
    lang = "es"
    if awaiting:
        try:
            lang = jm.store.get_profile(awaiting[0].profile_id).language or "es"
        except Exception:
            lang = "es"
    llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
    return build_review_shopping_list(awaiting, include_all=req.include_all, llm=llm, language=lang)


def _ensure_clip_content_hook(clip: Any) -> ContentHookConfig:
    if clip.content_hook is None:
        sugg = (
            (clip.metadata.hook_text or "").strip()
            or (clip.metadata.cliffhanger_question or "").strip()
            or (clip.metadata.titles[0] if clip.metadata.titles else clip.original_title)
        )
        clip.content_hook = ContentHookConfig(enabled=False, suggested_text=sugg[:200], text=sugg[:200])
    return clip.content_hook


@router.post("/jobs/{job_id}/clips/{clip_id}/content-hook")
def update_content_hook(
    request: Request,
    job_id: str,
    clip_id: str,
    body: ContentHookUpdateRequest,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip = _find_job_clip(jm, job_id, clip_id)
    hook = _ensure_clip_content_hook(clip)

    if body.enabled is not None:
        hook.enabled = bool(body.enabled)
    if body.text is not None:
        hook.text = body.text.strip()[:240]
    if body.visual_mode is not None:
        hook.visual_mode = body.visual_mode
    if body.style_override is not None:
        hook.style_override = body.style_override
    if body.image_abs_path is not None:
        if body.image_abs_path.strip():
            resolved = _resolve_allowed_image_path(request, jm, body.image_abs_path)
            hook.image_path = str(resolved)
            hook.visual_mode = "custom_image"
        else:
            hook.image_path = None
    if body.clear_audio:
        hook.audio_mode = "none"
        hook.audio_path = None
        hook.audio_duration_sec = 0.0

    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/content-hook/upload-audio")
async def upload_content_hook_audio(
    request: Request,
    job_id: str,
    clip_id: str,
    file: UploadFile = File(...),
    source_mode: str = Form("uploaded"),
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip = _find_job_clip(jm, job_id, clip_id)
    hook = _ensure_clip_content_hook(clip)

    ext = Path(file.filename or "hook.webm").suffix.lower() or ".webm"
    if ext not in {".mp3", ".wav", ".m4a", ".ogg", ".webm", ".aac", ".opus"}:
        raise HTTPException(status_code=400, detail="Formato de audio no soportado.")

    cdir = jm.job_dir(job.job_id) / "clips" / clip.id
    cdir.mkdir(parents=True, exist_ok=True)
    raw_dest = cdir / f"hook_raw_{uuid.uuid4().hex[:6]}{ext}"
    with raw_dest.open("wb") as out_f:
        shutil.copyfileobj(file.file, out_f)

    final_dest = raw_dest
    if ext in {".webm", ".ogg", ".opus"} and jm.settings.ffmpeg_path and jm.settings.ffmpeg_path.exists():
        wav_dest = cdir / f"hook_audio_{uuid.uuid4().hex[:6]}.wav"
        proc = subprocess.run(
            [
                str(jm.settings.ffmpeg_path),
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(raw_dest),
                "-ar",
                "44100",
                "-ac",
                "2",
                str(wav_dest),
            ],
            capture_output=True,
            check=False,
        )
        if proc.returncode == 0 and wav_dest.exists() and wav_dest.stat().st_size > 256:
            final_dest = wav_dest

    dur_sec = 0.0
    try:
        dur_sec = round(float(get_audio_duration(final_dest, jm.settings)), 3)
    except Exception:
        dur_sec = 3.0

    hook.audio_mode = "recorded" if source_mode == "recorded" else "uploaded"
    hook.audio_path = str(final_dest.resolve())
    hook.audio_duration_sec = max(0.5, dur_sec)
    hook.enabled = True
    jm._append_log(job, f"[{clip.id}] Audio del gancho ({hook.audio_mode}, {hook.audio_duration_sec:.1f}s) guardado.")
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/content-hook/generate-tts")
def generate_content_hook_tts(
    request: Request,
    job_id: str,
    clip_id: str,
    body: Optional[ContentHookTTSRequest] = None,
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip = _find_job_clip(jm, job_id, clip_id)
    profile = jm.store.get_profile(job.profile_id)
    hook = _ensure_clip_content_hook(clip)
    req = body or ContentHookTTSRequest()

    tts_text = (req.text or hook.text or hook.suggested_text or "").strip()
    if not tts_text:
        raise HTTPException(status_code=400, detail="Escribe el texto del gancho antes de locutar con IA.")

    hook.text = tts_text[:240]
    cdir = jm.job_dir(job.job_id) / "clips" / clip.id
    cdir.mkdir(parents=True, exist_ok=True)
    out_wav = cdir / f"hook_tts_{uuid.uuid4().hex[:6]}.wav"

    ic = profile.intro_curtain
    llm = OpenRouterClient(jm.settings) if (jm.settings.openrouter_api_key or "").strip() else None
    try:
        res = synthesize_speech(
            text=tts_text,
            out_wav_path=out_wav,
            engine=req.engine or getattr(ic, "tts_engine", "edge_tts"),
            voice=req.voice or getattr(ic, "tts_voice", "es-ES-AlvaroNeural"),
            rate=req.rate or getattr(ic, "tts_rate", "+6%"),
            openrouter_audio_model=getattr(ic, "openrouter_audio_model", "openai/gpt-audio-mini"),
            target_lufs=float(profile.audio.target_lufs or -14.0),
            settings=jm.settings,
            openrouter_client=llm,
            trim_silence=True,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"No se pudo locutar el gancho con IA: {exc}") from exc

    hook.audio_mode = "ai_tts"
    hook.audio_path = str(out_wav.resolve())
    hook.audio_duration_sec = round(float(res.get("duration_sec") or 3.0), 3)
    hook.enabled = True
    jm._append_log(job, f"[{clip.id}] Locución IA del gancho generada ({hook.audio_duration_sec:.1f}s).")
    jm._save_job(job)
    return job.model_dump(mode="json")


@router.post("/jobs/{job_id}/clips/{clip_id}/content-hook/upload-image")
async def upload_content_hook_image(
    request: Request,
    job_id: str,
    clip_id: str,
    file: UploadFile = File(...),
) -> dict[str, Any]:
    jm = _jm(request)
    job, clip = _find_job_clip(jm, job_id, clip_id)
    hook = _ensure_clip_content_hook(clip)

    ext = Path(file.filename or "hook.png").suffix.lower()
    if ext not in IMAGE_FILE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Formato de imagen no soportado (usa PNG, JPG o WEBP).")

    ep_dir = jm.episode_images_dir(job.job_id)
    raw_bytes = await file.read()
    try:
        dest = normalize_uploaded_image(
            raw_bytes,
            file.filename or "hook.png",
            ep_dir,
            f"hook_{slugify(clip.id)[:16]}_{uuid.uuid4().hex[:6]}",
            ffmpeg_path=jm.settings.ffmpeg_path,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    safe_name = dest.name

    img_title = f"Gancho · {Path(file.filename or safe_name).stem}"
    job.episode_images.append(
        CustomImage(
            id=f"epimg_{uuid.uuid4().hex[:8]}",
            filename=safe_name,
            title=img_title,
            usage_instructions="Imagen para gancho de apertura",
            priority="alta",
            display_mode="fullscreen_zoom",
        )
    )
    hook.image_path = str(dest.resolve())
    hook.visual_mode = "custom_image"
    hook.enabled = True
    jm._append_log(job, f"[{clip.id}] Imagen del gancho subida: {img_title}.")
    jm._save_job(job)
    return job.model_dump(mode="json")
