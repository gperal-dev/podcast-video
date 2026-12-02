"""API routes for gallery listing, secure Range-enabled media streaming, downloads, and output folder opening."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import time
import urllib.parse
from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend.config import get_settings
from backend.core.audio_analyzer import get_audio_duration
from backend.core.image_gen import ai_previews_dir
from backend.core.image_utils import IMAGE_FILE_EXTENSIONS, ensure_browser_previewable_path
from backend.core.subtitle_engine import (
    generate_ass_from_edited_lines,
    generate_ass_from_words,
    generate_srt_from_edited_lines,
    generate_srt_from_words,
)
from backend.core.transcriber import transcribe_spans_precision
from backend.core.video_renderer import burn_subtitles_onto_video
from backend.models.job import EditableSubtitleLine, WordTimestamp


router = APIRouter(prefix="/api/media", tags=["media"])


class BurnSubtitlesRequest(BaseModel):
    video_url: str
    profile_id: Optional[str] = None


@router.get("/gallery")
def list_gallery(
    episode: Optional[str] = Query(None),
    clip_type: Optional[str] = Query(None),
) -> list[dict[str, Any]]:
    """Scan output/ directory for rendered videos and sidecar metadata."""
    settings = get_settings()
    out_root = settings.output_dir.resolve()
    items: list[dict[str, Any]] = []
    if not out_root.exists():
        return items

    for mp4_path in sorted(out_root.rglob("*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True):
        rel = mp4_path.relative_to(out_root).as_posix()
        meta_path = mp4_path.with_suffix(".json")
        thumb_path = mp4_path.with_suffix(".jpg")
        sidecar: dict[str, Any] = {}
        if meta_path.exists():
            try:
                sidecar = json.loads(meta_path.read_text(encoding="utf-8"))
            except Exception:
                pass

        ep_name = sidecar.get("episode_name") or mp4_path.parent.name
        c_type = sidecar.get("clip_type") or "short_conclusive"
        if episode and episode.lower() not in ep_name.lower() and episode.lower() not in mp4_path.parent.name.lower():
            continue
        if clip_type and clip_type != "all" and c_type != clip_type:
            continue

        thumb_rel = thumb_path.relative_to(out_root).as_posix() if thumb_path.exists() else None
        lic_path = mp4_path.with_suffix(".licencias.txt")
        lic_rel = lic_path.relative_to(out_root).as_posix() if lic_path.exists() else None
        srt_path = mp4_path.with_suffix(".srt")
        srt_rel = srt_path.relative_to(out_root).as_posix() if srt_path.exists() else None
        items.append(
            {
                "id": sidecar.get("clip_id") or mp4_path.stem,
                "job_id": sidecar.get("job_id"),
                "profile_id": sidecar.get("profile_id"),
                "project_type": sidecar.get("project_type", "podcast_repurposing"),
                "burned_subtitles": bool(sidecar.get("burned_subtitles", True)),
                "folder": mp4_path.parent.name,
                "episode_name": ep_name,
                "clip_type": c_type,
                "aspect_ratio": sidecar.get("aspect_ratio", "9:16"),
                "score": int(sidecar.get("score", 80)),
                "duration_sec": float(sidecar.get("duration_sec", 0.0)),
                "size_bytes": mp4_path.stat().st_size,
                "video_filename": mp4_path.name,
                "video_url": f"/api/media/output/{rel}",
                "thumbnail_url": f"/api/media/output/{thumb_rel}" if thumb_rel else None,
                "license_manifest_url": f"/api/media/output/{lic_rel}?download=1" if lic_rel else None,
                "srt_url": f"/api/media/output/{srt_rel}?download=1" if srt_rel else None,
                "srt_filename": srt_path.name if srt_rel else None,
                "summary": sidecar.get("summary", ""),
                "metadata": sidecar.get("metadata", {}),
                "narrative_archetype": sidecar.get("narrative_archetype", "mini_historia"),
                "speakers_detected": sidecar.get("speakers_detected", []),
                "speaker_color_map": sidecar.get("speaker_color_map", {}),
                "visual_hook_enabled": sidecar.get("visual_hook_enabled"),
                "visual_credits_audit": sidecar.get("visual_credits_audit", []),
                "license_warnings": sidecar.get("license_warnings", []),
                "standalone_packaging": sidecar.get("standalone_packaging", {}),
                "created_at": sidecar.get("created_at", ""),
            }
        )

    items.sort(key=lambda x: (x["folder"], -x["score"]))
    return items


@router.api_route("/output/{subpath:path}", methods=["GET", "HEAD"])
def stream_output_file(subpath: str, download: bool = False) -> FileResponse:
    settings = get_settings()
    root = settings.output_dir.resolve()
    target = (root / subpath).resolve()
    if not target.is_relative_to(root) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Archivo multimedia no encontrado.")

    headers = {}
    if download:
        headers["Content-Disposition"] = f'attachment; filename="{target.name}"'
    return FileResponse(target, headers=headers)


@router.api_route("/processing/{job_id}/source-audio", methods=["GET", "HEAD"])
def stream_source_audio(job_id: str) -> FileResponse:
    """Stream the source episode audio for Semi-Auto segment previewing."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    src_path = Path(str(job_data.get("source_audio_path") or ""))
    if not src_path.exists() or not src_path.is_file():
        raise HTTPException(status_code=404, detail="Audio fuente no encontrado.")
    return FileResponse(src_path)


@router.api_route("/processing/{job_id}/{subpath:path}", methods=["GET", "HEAD"])
def stream_processing_file(job_id: str, subpath: str, download: bool = False) -> FileResponse:
    """Safely serve audio previews, thumbnails, and license manifests inside processing/<job_id>/."""
    settings = get_settings()
    root = (settings.processing_dir / job_id).resolve()
    target = (root / subpath).resolve()
    if not target.is_relative_to(root) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Recurso de procesamiento no encontrado.")
    headers = {}
    if download:
        headers["Content-Disposition"] = f'attachment; filename="{target.name}"'
    return FileResponse(target, headers=headers)


@router.get("/shot-preview/{job_id}/{clip_id}/{shot_id}")
def get_shot_preview_media(job_id: str, clip_id: str, shot_id: str) -> FileResponse:
    """Serve the actual local image or stock video assigned to a StoryboardShot for Review Inbox previewing."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    clips = job_data.get("clips") or []
    clip = next((c for c in clips if c.get("id") == clip_id), None)
    if not clip or not clip.get("storyboard"):
        raise HTTPException(status_code=404, detail="Storyboard del clip no encontrado.")
    shots = clip["storyboard"].get("shots") or []
    shot = next((s for s in shots if s.get("id") == shot_id), None)
    if not shot:
        raise HTTPException(status_code=404, detail="Plano no encontrado.")
    if shot.get("source_type") == "manual_empty":
        raise HTTPException(status_code=404, detail="Plano vacío sin imagen asignada.")

    candidates: list[Path] = []
    if shot.get("local_media_path"):
        candidates.append(Path(str(shot["local_media_path"])))
    fname = shot.get("custom_image_filename")
    if fname:
        candidates.append(settings.processing_dir / job_id / "episode_images" / str(fname))
        prof_id = str(job_data.get("profile_id") or "")
        if prof_id:
            candidates.append(settings.profiles_dir / prof_id / "images" / str(fname))
        p_folder = str(job_data.get("photos_folder_path") or "").strip()
        if p_folder:
            pf = Path(p_folder).expanduser()
            if not pf.is_absolute():
                pf = settings.base_dir / pf
            candidates.append(pf / str(fname))

    for cand in candidates:
        if cand.exists() and cand.is_file():
            if cand.suffix.lower() in IMAGE_FILE_EXTENSIONS:
                cand = ensure_browser_previewable_path(
                    cand,
                    settings.processing_dir / "_thumb_cache",
                    ffmpeg_path=settings.ffmpeg_path,
                )
            return FileResponse(cand, headers={"Cache-Control": "no-cache"})
    raise HTTPException(status_code=404, detail="Archivo multimedia del plano no encontrado en disco.")


@router.get("/shot-secondary-preview/{job_id}/{clip_id}/{shot_id}")
def get_shot_secondary_preview_media(job_id: str, clip_id: str, shot_id: str) -> FileResponse:
    """Serve the optional 2nd comparison image assigned to a split_dual StoryboardShot."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    clips = job_data.get("clips") or []
    clip = next((c for c in clips if c.get("id") == clip_id), None)
    if not clip or not clip.get("storyboard"):
        raise HTTPException(status_code=404, detail="Storyboard del clip no encontrado.")
    shots = clip["storyboard"].get("shots") or []
    shot = next((s for s in shots if s.get("id") == shot_id), None)
    if not shot or not shot.get("secondary_media_path"):
        raise HTTPException(status_code=404, detail="El plano no tiene segunda imagen asignada.")
    cand = Path(str(shot["secondary_media_path"]))
    if not cand.exists() or not cand.is_file():
        raise HTTPException(status_code=404, detail="Segunda imagen no encontrada en disco.")
    if cand.suffix.lower() in IMAGE_FILE_EXTENSIONS:
        cand = ensure_browser_previewable_path(
            cand,
            settings.processing_dir / "_thumb_cache",
            ffmpeg_path=settings.ffmpeg_path,
        )
    return FileResponse(cand, headers={"Cache-Control": "no-cache"})


@router.get("/clip-backdrop/{job_id}/{clip_id}")
def get_clip_living_backdrop(job_id: str, clip_id: str) -> FileResponse:
    """Serve the resolved living_backdrop_path image for a clip inside Review Inbox WYSIWYG preview."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    clips = job_data.get("clips") or []
    clip = next((c for c in clips if c.get("id") == clip_id), None)
    if not clip or not clip.get("living_backdrop_path"):
        raise HTTPException(status_code=404, detail="El clip no tiene fondo vivo generado.")
    target = Path(str(clip["living_backdrop_path"])).resolve()
    if not target.is_relative_to(settings.processing_dir.resolve()) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Fondo vivo no encontrado en disco.")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})


@router.get("/review-pool/{filename:path}")
def get_review_pool_image(filename: str) -> FileResponse:
    """Serve an image uploaded directly into the global Review Inbox image pool."""
    settings = get_settings()
    root = (settings.processing_dir / "_review_pool").resolve()
    target = (root / filename).resolve()
    if not target.is_relative_to(root) or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Imagen del banco de revisión no encontrada.")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})


@router.get("/local-image")
def get_linked_local_image(
    request: Request,
    path: str = Query(...),
    job_id: Optional[str] = Query(default=None),
) -> FileResponse:
    """Serve a local image file restricted to app directories or explicitly linked review folders."""
    settings = get_settings()
    try:
        target = Path(path).expanduser().resolve()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="Ruta de imagen inválida.") from exc
    if target.suffix.lower() not in IMAGE_FILE_EXTENSIONS or not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Imagen no encontrada.")

    allowed_roots: list[Path] = [
        settings.processing_dir.resolve(),
        settings.profiles_dir.resolve(),
        settings.cache_stock_dir.resolve(),
        ai_previews_dir(settings).resolve(),
        settings.base_dir.resolve(),
    ]
    linked = getattr(request.app.state, "review_linked_folders", None) or []
    for folder in linked:
        try:
            allowed_roots.append(Path(folder).resolve())
        except Exception:
            continue
    by_scope = getattr(request.app.state, "review_linked_folders_by_scope", None) or {}
    if isinstance(by_scope, dict):
        for scope_folders in by_scope.values():
            for folder in (scope_folders or []):
                try:
                    allowed_roots.append(Path(folder).resolve())
                except Exception:
                    continue

    jm = getattr(request.app.state, "job_manager", None)
    if jm is not None:
        if job_id:
            try:
                job_obj = jm.load_job(job_id)
                j_pf = (getattr(job_obj, "photos_folder_path", None) or "").strip()
                if j_pf:
                    jp_res = Path(j_pf).expanduser()
                    allowed_roots.append((jp_res if jp_res.is_absolute() else settings.base_dir / jp_res).resolve())
            except Exception:
                pass
        try:
            for prof in jm.store.list_profiles():
                pf = (getattr(prof, "photos_folder_path", None) or "").strip()
                if pf:
                    p_res = Path(pf).expanduser()
                    allowed_roots.append((p_res if p_res.is_absolute() else settings.base_dir / p_res).resolve())
        except Exception:
            pass

    if not any(target.is_relative_to(root) for root in allowed_roots):
        raise HTTPException(status_code=403, detail="Acceso denegado a esa ruta de imagen.")
    served = ensure_browser_previewable_path(
        target,
        settings.processing_dir / "_thumb_cache",
        ffmpeg_path=settings.ffmpeg_path,
    )
    return FileResponse(served, headers={"Cache-Control": "no-cache"})


@router.get("/content-hook/{job_id}/{clip_id}/audio")
def get_content_hook_audio(job_id: str, clip_id: str) -> FileResponse:
    """Serve the audio attached to a clip's standalone content_hook."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    clip = next((c for c in (job_data.get("clips") or []) if c.get("id") == clip_id), None)
    hook = (clip or {}).get("content_hook") or {}
    ap = (hook.get("audio_path") or "").strip()
    if not ap:
        raise HTTPException(status_code=404, detail="Audio del gancho no encontrado.")
    target = Path(ap).resolve()
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Archivo de audio del gancho no encontrado en disco.")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})


@router.get("/content-hook/{job_id}/{clip_id}/image")
def get_content_hook_image(job_id: str, clip_id: str) -> FileResponse:
    """Serve the custom image attached to a clip's standalone content_hook."""
    settings = get_settings()
    job_file = (settings.processing_dir / job_id / "job.json").resolve()
    if not job_file.is_relative_to(settings.processing_dir.resolve()) or not job_file.exists():
        raise HTTPException(status_code=404, detail="Trabajo no encontrado.")
    job_data = json.loads(job_file.read_text(encoding="utf-8"))
    clip = next((c for c in (job_data.get("clips") or []) if c.get("id") == clip_id), None)
    hook = (clip or {}).get("content_hook") or {}
    ip = (hook.get("image_path") or "").strip()
    if not ip:
        raise HTTPException(status_code=404, detail="Imagen del gancho no encontrada.")
    target = Path(ip).resolve()
    if not target.exists() or not target.is_file():
        raise HTTPException(status_code=404, detail="Archivo de imagen del gancho no encontrado en disco.")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})


@router.post("/burn-subtitles")
def burn_subtitles_to_generated_video(request: Request, body: BurnSubtitlesRequest) -> dict[str, Any]:
    """Burn subtitles onto an already generated video that was rendered without subtitles."""
    settings = get_settings()
    out_root = settings.output_dir.resolve()

    raw_url = (body.video_url or "").strip()
    if "?" in raw_url:
        raw_url = raw_url.split("?", 1)[0]
    prefix = "/api/media/output/"
    if prefix not in raw_url:
        raise HTTPException(status_code=400, detail="URL de vídeo inválida.")
    rel_sub = urllib.parse.unquote(raw_url.split(prefix, 1)[1]).lstrip("/")
    mp4_path = (out_root / rel_sub).resolve()
    if not mp4_path.is_relative_to(out_root) or not mp4_path.exists() or not mp4_path.is_file():
        raise HTTPException(status_code=404, detail="Vídeo generado no encontrado en disco.")

    meta_path = mp4_path.with_suffix(".json")
    sidecar: dict[str, Any] = {}
    if meta_path.exists():
        try:
            sidecar = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            sidecar = {}

    if sidecar.get("burned_subtitles", True) is True:
        raise HTTPException(status_code=400, detail="Este vídeo ya tiene subtítulos integrados.")

    jm = getattr(request.app.state, "job_manager", None)
    if jm is None:
        from backend.core.pipeline import JobManager

        jm = JobManager(settings)

    req_prof_id = body.profile_id or sidecar.get("profile_id")
    profile = None
    if req_prof_id:
        try:
            profile = jm.store.get_profile(str(req_prof_id))
        except FileNotFoundError:
            profile = None
    if profile is None:
        profs = jm.store.list_profiles()
        if not profs:
            raise HTTPException(status_code=404, detail="No se encontró un perfil para estilizar los subtítulos.")
        profile = profs[0]

    font_path = jm.store.resolve_font_path(profile.id, profile.subtitles.font_file)
    aspect = str(sidecar.get("aspect_ratio") or "9:16")
    if aspect not in ("9:16", "16:9", "1:1"):
        aspect = "9:16"
    is_short = str(sidecar.get("clip_type") or "").startswith("short") or aspect == "9:16"

    job_obj = None
    clip_obj = None
    if sidecar.get("job_id") and sidecar.get("clip_id"):
        try:
            job_obj = jm.load_job(str(sidecar["job_id"]))
            clip_obj = next((c for c in job_obj.clips if c.id == sidecar["clip_id"]), None)
        except Exception:
            job_obj = None
            clip_obj = None

    with tempfile.TemporaryDirectory(prefix="pf_burn_subs_") as tmp_str:
        tmp_dir = Path(tmp_str)
        tmp_ass = tmp_dir / "subs.ass"
        offset = float(sidecar.get("pre_block_duration_sec") or 0.0)
        ass_ready = False

        if clip_obj is not None and clip_obj.subtitle_lines:
            shifted_lines = [
                EditableSubtitleLine(
                    index=ln.index,
                    start=round(max(0.0, float(ln.start) + offset), 3),
                    end=round(max(0.05, float(ln.end) + offset), 3),
                    text=ln.text,
                    speaker=ln.speaker,
                )
                for ln in clip_obj.subtitle_lines
            ]
            generate_ass_from_edited_lines(
                edited_lines=shifted_lines,
                output_ass_path=tmp_ass,
                aspect=aspect,  # type: ignore[arg-type]
                style_cfg=profile.subtitles,
                is_short=is_short,
                font_path=font_path,
                speaker_color_map=clip_obj.speaker_color_map,
            )
            ass_ready = True
        elif clip_obj is not None and clip_obj.mapped_words:
            shifted_words = [
                WordTimestamp(
                    word=w.word,
                    start=round(max(0.0, float(w.start) + offset), 3),
                    end=round(max(0.05, float(w.end) + offset), 3),
                    probability=w.probability,
                    censored=w.censored,
                    speaker=w.speaker,
                )
                for w in clip_obj.mapped_words
            ]
            generate_ass_from_words(
                words=shifted_words,
                output_ass_path=tmp_ass,
                aspect=aspect,  # type: ignore[arg-type]
                style_cfg=profile.subtitles,
                is_short=is_short,
                font_path=font_path,
                speaker_color_map=clip_obj.speaker_color_map,
            )
            ass_ready = True

        if not ass_ready:
            dur = float(sidecar.get("duration_sec") or 0.0)
            if dur <= 0.2:
                try:
                    dur = get_audio_duration(mp4_path, settings)
                except Exception:
                    dur = 60.0
            transcribed_words = transcribe_spans_precision(
                mp4_path,
                [(0.0, max(1.0, dur))],
                language=profile.language or "es",
                work_dir=tmp_dir,
                settings=settings,
            )
            if not transcribed_words:
                raise HTTPException(status_code=400, detail="No se detectó voz en el vídeo para generar subtítulos.")
            generate_ass_from_words(
                words=transcribed_words,
                output_ass_path=tmp_ass,
                aspect=aspect,  # type: ignore[arg-type]
                style_cfg=profile.subtitles,
                is_short=is_short,
                font_path=font_path,
            )

        burn_subtitles_onto_video(mp4_path=mp4_path, ass_path=tmp_ass, font_path=font_path, settings=settings)

        out_srt = mp4_path.with_suffix(".srt")
        if not out_srt.exists():
            pre_txt = str(sidecar.get("intro_curtain_text") or "").strip()
            if clip_obj is not None and clip_obj.subtitle_lines and getattr(clip_obj, "subtitles_edited", False):
                generate_srt_from_edited_lines(
                    edited_lines=clip_obj.subtitle_lines,
                    output_srt_path=out_srt,
                    time_offset_sec=offset,
                    pre_block_text=pre_txt,
                    pre_block_duration_sec=offset,
                )
            elif clip_obj is not None and clip_obj.mapped_words:
                generate_srt_from_words(
                    words=clip_obj.mapped_words,
                    output_srt_path=out_srt,
                    time_offset_sec=offset,
                    pre_block_text=pre_txt,
                    pre_block_duration_sec=offset,
                )
            elif clip_obj is not None and clip_obj.subtitle_lines:
                generate_srt_from_edited_lines(
                    edited_lines=clip_obj.subtitle_lines,
                    output_srt_path=out_srt,
                    time_offset_sec=offset,
                    pre_block_text=pre_txt,
                    pre_block_duration_sec=offset,
                )

    sidecar["burned_subtitles"] = True
    if mp4_path.with_suffix(".srt").exists():
        sidecar["srt_filename"] = mp4_path.with_suffix(".srt").name
    if meta_path.exists():
        meta_path.write_text(json.dumps(sidecar, indent=2, ensure_ascii=False), encoding="utf-8")
    if job_obj is not None and clip_obj is not None:
        clip_obj.burned_subtitles = True
        jm._append_log(job_obj, f"[{clip_obj.id}] Subtítulos añadidos posteriormente sobre el vídeo generado.")
        jm._save_job(job_obj)

    rel_out = mp4_path.relative_to(out_root).as_posix()
    return {
        "status": "ok",
        "burned_subtitles": True,
        "video_url": f"/api/media/output/{rel_out}?v={int(time.time())}",
    }


@router.post("/open-output")
def open_output_folder() -> dict[str, str]:
    settings = get_settings()
    out_dir = settings.output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    try:
        if os.name == "nt":
            os.startfile(str(out_dir))  # type: ignore[attr-defined]
        elif os.uname().sysname == "Darwin":
            subprocess.Popen(["open", str(out_dir)])
        else:
            subprocess.Popen(["xdg-open", str(out_dir)])
        return {"status": "opened", "path": str(out_dir)}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"No se pudo abrir la carpeta: {exc}") from exc
