from __future__ import annotations

import io
import json
import math
import subprocess
import tempfile
from pathlib import Path
from typing import Any, Optional

from PIL import Image, ImageDraw, ImageOps

from backend.config import Settings
from backend.core.image_utils import IMAGE_FILE_EXTENSIONS, open_image_normalized
from backend.core.openrouter_client import OpenRouterClient
from backend.core.stock_fetcher import StockFetcher
from backend.core.visual_director import _build_neutral_ambient_query
from backend.models.job import ShotAlternative, ShotReviewStatus, StoryboardPlan, StoryboardShot
from backend.models.profile import PodcasterProfile

VIDEO_EXTENSIONS = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"}


def _run_hidden_kwargs() -> dict[str, Any]:
    import sys

    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)}
    return {}


def _probe_video_duration(video_path: Path, settings: Optional[Settings] = None) -> float:
    ffprobe_bin = (
        str(settings.ffprobe_path)
        if (settings and getattr(settings, "ffprobe_path", None))
        else "ffprobe"
    )
    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]
    try:
        res = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
            **_run_hidden_kwargs(),
        )
        val = float((res.stdout or "").strip() or 0.0)
        return val if math.isfinite(val) and val > 0.0 else 0.0
    except Exception:
        return 0.0


def extract_shot_verification_frame(
    media_path: Path,
    shot_duration: float = 3.0,
    settings: Optional[Settings] = None,
    thumb_size: tuple[int, int] = (384, 240),
) -> Optional[Image.Image]:
    """Extract a representative normalized RGB frame from a local image or video clip."""
    if not media_path or not media_path.exists():
        return None
    ext = media_path.suffix.lower()
    if ext in IMAGE_FILE_EXTENSIONS:
        try:
            with open_image_normalized(media_path) as im:
                return ImageOps.fit(im.convert("RGB"), thumb_size, Image.Resampling.LANCZOS)
        except Exception:
            return None

    ffmpeg_bin = (
        str(settings.ffmpeg_path)
        if (settings and getattr(settings, "ffmpeg_path", None))
        else "ffmpeg"
    )
    vid_dur = _probe_video_duration(media_path, settings) if ext in VIDEO_EXTENSIONS else 0.0
    sample_t = max(0.25, min(max(0.5, shot_duration) * 0.45, (vid_dur * 0.45) if vid_dur > 0.8 else 1.2))
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        tmp_jpg = Path(tf.name)
    try:
        for ss in (sample_t, 0.1):
            cmd = [
                ffmpeg_bin,
                "-y",
                "-ss",
                f"{ss:.2f}",
                "-i",
                str(media_path),
                "-frames:v",
                "1",
                "-q:v",
                "3",
                str(tmp_jpg),
            ]
            subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
                **_run_hidden_kwargs(),
            )
            if tmp_jpg.exists() and tmp_jpg.stat().st_size > 200:
                with Image.open(tmp_jpg) as im:
                    return ImageOps.fit(im.convert("RGB"), thumb_size, Image.Resampling.LANCZOS)
    except Exception:
        return None
    finally:
        try:
            tmp_jpg.unlink(missing_ok=True)
        except Exception:
            pass
    return None


def _build_verification_contact_sheet(
    panels: list[tuple[int, Image.Image]],
    cell_w: int = 384,
    cell_h: int = 240,
) -> bytes:
    """Assemble up to 6 numbered verification thumbnails into a crisp 3x2 JPEG contact sheet."""
    cols = min(3, max(1, len(panels)))
    rows = max(1, math.ceil(len(panels) / 3))
    sheet = Image.new("RGB", (cols * cell_w, rows * cell_h), (14, 16, 22))
    draw = ImageDraw.Draw(sheet)

    for pos, (slot_num, thumb) in enumerate(panels[:6]):
        r = pos // 3
        c = pos % 3
        x0 = c * cell_w
        y0 = r * cell_h
        fitted = ImageOps.fit(thumb.convert("RGB"), (cell_w, cell_h), Image.Resampling.LANCZOS)
        sheet.paste(fitted, (x0, y0))
        badge_box = [x0 + 8, y0 + 8, x0 + 62, y0 + 36]
        draw.rectangle(badge_box, fill=(10, 12, 18), outline=(255, 212, 0), width=2)
        draw.text((x0 + 18, y0 + 14), f"[{slot_num}]", fill=(255, 212, 0))

    buf = io.BytesIO()
    sheet.save(buf, format="JPEG", quality=86)
    return buf.getvalue()


def _call_chat_vision_json(
    llm: OpenRouterClient,
    sys_prompt: str,
    user_text: str,
    image_bytes_list: list[bytes],
    *,
    stage: str = "screen_verifier",
) -> dict[str, Any]:
    """Invoke llm.chat_vision_json safely across real clients and simplified unit-test mocks."""
    try:
        return llm.chat_vision_json(
            "fast",
            sys_prompt,
            user_text,
            image_bytes_list,
            temperature=0.1,
            max_tokens=1600,
            stage=stage,
        )
    except TypeError:
        try:
            return llm.chat_vision_json("fast", sys_prompt, user_text, image_bytes_list, temperature=0.1, max_tokens=1600)
        except TypeError:
            return llm.chat_vision_json("fast", sys_prompt, user_text, image_bytes_list)


def _evaluate_shots_batch(
    shots_batch: list[tuple[int, StoryboardShot, Image.Image]],
    *,
    llm: OpenRouterClient,
    visual_bible: dict[str, Any],
    episode_name: str,
    mixed_mode: bool = False,
) -> dict[int, dict[str, Any]]:
    """Run one batched VLM audit call for up to 6 shots and map results back to shot indices."""
    panels = [(pos + 1, im) for pos, (_, _, im) in enumerate(shots_batch)]
    sheet_bytes = _build_verification_contact_sheet(panels)

    bible_summary = (
        f"Episodio: {episode_name or visual_bible.get('episode_topic', '')} | "
        f"Tema: {visual_bible.get('episode_topic', '')} | "
        f"Época/entorno: {visual_bible.get('era_or_setting', '')} | "
        f"Anacronismos prohibidos: {', '.join(str(x) for x in (visual_bible.get('forbidden_anachronisms') or [])) or 'ninguno'}"
    )
    lines = []
    for pos, (_, sh, _) in enumerate(shots_batch):
        slot = pos + 1
        spoken = (sh.spoken_text or sh.reason or "").strip()[:220]
        wanted = (sh.ai_requested_visual or sh.visual_suggestion or sh.stock_query or "").strip()[:140]
        ents = ", ".join(sh.key_entities or [])
        amb_tag = " [AMBIENTE_NEUTRO_MIXTO]" if (mixed_mode and sh.source_type == "stock_video") else ""
        extra_ctx = ""
        if sh.source_type == "custom_image":
            meta_bits: list[str] = []
            if sh.local_media_path:
                lp = Path(sh.local_media_path)
                meta_bits.append(f"carpeta='{lp.parent.name}'")
                meta_bits.append(f"archivo='{sh.custom_image_filename or lp.name}'")
            elif sh.custom_image_filename:
                meta_bits.append(f"archivo='{sh.custom_image_filename}'")
            if sh.match_score is not None:
                meta_bits.append(f"parecido={int(sh.match_score)}%")
            if sh.suggested_alternatives:
                alts_s = ", ".join(
                    f"alt{ai + 1}:'{a.title or a.filename}'({a.folder_context or '-'}, {a.match_score or 0}%)"
                    for ai, a in enumerate(sh.suggested_alternatives[:2])
                )
                meta_bits.append(f"alternativas=[{alts_s}]")
            if meta_bits:
                extra_ctx = " | " + " ".join(meta_bits)
        lines.append(
            f"[{slot}] tipo={sh.source_type}{amb_tag}{extra_ctx} | entidades=[{ents}] | subtítulo=\"{spoken}\" | esperado=\"{wanted}\""
        )

    sys_prompt = (
        "Eres Auditor Visual Jefe de posproducción. Tienes en pantalla un mosaico numerado [1..N] con los fotogramas REALES "
        "que van a salir encima de cada subtítulo.\n"
        "Evalúa con rigor documental si cada imagen/fotograma encaja con lo que DICE el subtítulo en ese segundo y con la época del episodio:\n"
        "- `verified` (score 0.70..1.0): la imagen muestra exactamente o acompaña de forma coherente y limpia al subtítulo, sin marcas de agua ni anacronismos.\n"
        "- `warning` (score 0.40..0.69): relación parcial o genérica/ambiental aceptable, o leve duda visual para revisar.\n"
        "- `failed` (score 0.0..0.39): error grave — muestra otro modelo/vehículo/persona distinto al citado, anacronismo moderno en tema histórico, "
        "caricatura/meme fuera de lugar, marca de agua visible, texto basura o escena completamente desconectada.\n"
        "- REGLA `[AMBIENTE_NEUTRO_MIXTO]`: si el plano lleva esa etiqueta es un vídeo ambiental neutro de relleno en modo Mixto (cielo, nubes, paisaje, horizonte, luces desenfocadas o atmósfera general). "
        "Considéralo `verified` (score >= 0.75) siempre que sea limpio, neutro y coherente con la época/tono; NO lo suspendas solo porque no muestre literalmente el objeto nombrado en el subtítulo, "
        "y suspéndelo ÚNICAMENTE si muestra personas en primer plano fuera de contexto, vehículos erróneos, oficinas modernas anacrónicas o marcas de agua.\n"
        "- REGLA DE SENTIDO COMÚN PARA FOTOS PROPIAS (`tipo=custom_image`): evalúalas CON SU `carpeta`, `archivo`, `parecido` y píxeles. "
        "Respeta la identidad indicada por la subcarpeta/archivo cuando el subtítulo describe ese sujeto (incluso rasgos abstractos), y suspende (`failed`) SOLO si hay contradicción obvia "
        "(carpeta/modelo distinto al citado, anacronismo grave o caricatura/meme en escena seria). Si el plano falla o flojea y una de `alternativas=[alt1:..., alt2:...]` encaja claramente mejor, indica `prefer_alternative: 1` o `2` (si no, `0`).\n"
        "Cuando devuelvas `failed` o `warning`, sugiere `repair_query` (2-4 palabras en INGLÉS de escena real/ambiental coherente).\n"
        "Responde JSON estricto:\n"
        '{"verdicts": [{"slot": 1, "status": "verified|warning|failed", "score": 0.9, "prefer_alternative": 0, "issue": "explicación breve en español", "repair_query": "english query"}]}'
    )
    user_text = f"{bible_summary}\n\nPLANOS A AUDITAR:\n" + "\n".join(lines)

    resp = _call_chat_vision_json(llm, sys_prompt, user_text, [sheet_bytes], stage="screen_verifier")
    raw_verdicts = resp.get("verdicts") or resp.get("items") or []
    out: dict[int, dict[str, Any]] = {}
    if not isinstance(raw_verdicts, list):
        return out

    for item in raw_verdicts:
        if not isinstance(item, dict):
            continue
        try:
            slot = int(item.get("slot"))
        except Exception:
            continue
        if not (1 <= slot <= len(shots_batch)):
            continue
        shot_idx = shots_batch[slot - 1][0]
        st = str(item.get("status") or "verified").strip().lower()
        if st not in ("verified", "warning", "failed"):
            st = "warning"
        try:
            sc = max(0.0, min(1.0, float(item.get("score", 0.85 if st == "verified" else (0.55 if st == "warning" else 0.2)))))
        except Exception:
            sc = 0.85 if st == "verified" else (0.55 if st == "warning" else 0.2)
        try:
            pref_alt = int(item.get("prefer_alternative") or 0)
        except Exception:
            pref_alt = 0
        if pref_alt not in (1, 2):
            pref_alt = 0
        out[shot_idx] = {
            "status": st,
            "score": round(sc, 2),
            "prefer_alternative": pref_alt,
            "issue": str(item.get("issue") or "").strip()[:180],
            "repair_query": str(item.get("repair_query") or "").strip()[:80],
        }
    return out


def verify_storyboard_screen_alignment(
    *,
    storyboard: StoryboardPlan,
    profile: PodcasterProfile,
    llm: Optional[OpenRouterClient],
    stock_fetcher: Optional[StockFetcher] = None,
    visual_bible: Optional[dict[str, Any]] = None,
    episode_name: str = "",
    settings: Optional[Settings] = None,
    episode_scope: str = "",
    used_asset_ids: Optional[set[str]] = None,
    allowed_providers: Optional[list[str]] = None,
) -> dict[str, int]:
    """Double-check every assigned frame against its spoken subtitle, auto-repairing mismatches once when allowed."""
    stats = {"checked": 0, "verified": 0, "repaired": 0, "warning": 0, "failed": 0}
    if not bool(getattr(profile.visual, "enable_screen_verification_audit", True)):
        return stats

    bible = visual_bible or {}
    mixed_mode = profile.image_source_mode == "mixed"
    render_policy = getattr(profile, "render_policy", "autopilot")
    prefer_archive = bool(bible.get("prefer_historical_archive") and profile.visual.enable_public_domain_archives)

    auditable: list[tuple[int, StoryboardShot, Image.Image]] = []
    for idx, sh in enumerate(storyboard.shots):
        if sh.source_type in ("title_card", "quote_card"):
            sh.verification_status = "verified"
            sh.verification_score = 1.0
            sh.verification_note = sh.verification_note or "Tarjeta editorial generada."
            continue
        if sh.source_type == "manual_empty":
            sh.verification_status = "failed"
            sh.verification_score = 0.0
            sh.verification_note = "Pendiente de asignar imagen."
            continue
        p = Path(sh.local_media_path) if sh.local_media_path else None
        if p is None or not p.exists():
            sh.verification_status = "failed"
            sh.verification_score = 0.0
            sh.verification_note = "Archivo visual no encontrado en disco."
            sh.review_status = "red"
            stats["failed"] += 1
            continue
        frame = extract_shot_verification_frame(p, max(1.0, sh.end - sh.start), settings=settings)
        if frame is None:
            sh.verification_status = "failed"
            sh.verification_score = 0.0
            sh.verification_note = "No se pudo extraer fotograma válido del recurso."
            sh.review_status = "red"
            stats["failed"] += 1
            continue
        if (
            sh.source_type == "custom_image"
            and sh.review_status == "green"
            and sh.match_score is not None
            and sh.match_score >= 88
        ):
            sh.verification_status = "verified"
            sh.verification_score = round(min(1.0, max(0.88, sh.match_score / 100.0)), 2)
            sh.verification_note = sh.verification_note or f"Selección de alta confianza ({int(sh.match_score)}%)."
            stats["checked"] += 1
            stats["verified"] += 1
            continue
        auditable.append((idx, sh, frame))

    if not auditable:
        return stats
    if llm is None:
        return stats

    verdicts: dict[int, dict[str, Any]] = {}
    for b_start in range(0, len(auditable), 6):
        batch = auditable[b_start : b_start + 6]
        try:
            verdicts.update(
                _evaluate_shots_batch(
                    batch,
                    llm=llm,
                    visual_bible=bible,
                    episode_name=episode_name,
                    mixed_mode=mixed_mode,
                )
            )
        except Exception:
            continue

    repair_candidates: list[tuple[int, StoryboardShot, Image.Image]] = []
    for idx, sh, _frame in auditable:
        v = verdicts.get(idx)
        if not v:
            continue
        stats["checked"] += 1
        st = v["status"]
        sc = float(v["score"])
        pref_alt = int(v.get("prefer_alternative") or 0)
        issue = v["issue"]
        repair_q = v["repair_query"]

        if (
            sh.source_type == "custom_image"
            and pref_alt in (1, 2)
            and (st == "failed" or (st == "warning" and sc < 0.55))
            and (pref_alt - 1) < len(sh.suggested_alternatives)
        ):
            alt = sh.suggested_alternatives[pref_alt - 1]
            alt_path = Path(alt.abs_path) if alt.abs_path else None
            if alt_path is not None and alt_path.exists() and alt_path.is_file():
                prev_alt: Optional[ShotAlternative] = None
                if sh.local_media_path:
                    prev_p = Path(sh.local_media_path)
                    prev_alt = ShotAlternative(
                        photo_id=sh.custom_image_id or sh.custom_image_filename or prev_p.stem,
                        abs_path=str(sh.local_media_path),
                        filename=sh.custom_image_filename or prev_p.name,
                        title=prev_p.stem,
                        folder_context=prev_p.parent.name if prev_p.parent.name else "",
                        match_score=sh.match_score or 50,
                        reason="Selección previa antes de ajuste del verificador",
                    )
                remaining_alts = [
                    a for ai, a in enumerate(sh.suggested_alternatives) if ai != (pref_alt - 1)
                ]
                if prev_alt is not None and prev_alt.abs_path != str(alt_path):
                    remaining_alts.append(prev_alt)
                sh.suggested_alternatives = remaining_alts[:2]
                sh.local_media_path = str(alt_path)
                sh.custom_image_filename = alt.filename or alt_path.name
                sh.custom_image_id = None
                sh.match_score = alt.match_score
                sh.review_status = "yellow"
                sh.verification_status = "warning"
                sh.verification_score = max(0.6, round((alt.match_score or 65) / 100.0, 2))
                pct_txt = f" ({alt.match_score}%)" if alt.match_score else ""
                sh.ai_decision_badge = f"Alternativa promovida{pct_txt}"
                sh.verification_note = f"Verificador promovió «{alt.title or alt_path.name}»: {issue or 'mejor ajuste visual'}"[:240]
                if not sh.review_note:
                    sh.review_note = sh.verification_note
                stats["repaired"] += 1
                stats["warning"] += 1
                continue

        can_auto_repair = bool(
            stock_fetcher is not None
            and sh.source_type in ("stock_video", "stock_photo", "archive_media")
        )

        if st == "failed" or (st == "warning" and sc < 0.45):
            if can_auto_repair and stock_fetcher is not None:
                use_ambient = mixed_mode
                ambient_ctx_q = _build_neutral_ambient_query(bible, idx + 7, sh.spoken_text or sh.reason or "")
                fallback_q = ambient_ctx_q if use_ambient else (
                    repair_q or sh.contextual_broll_query or str(bible.get("fallback_query") or "dramatic clouds sky timelapse")
                )
                pref_t = "video" if use_ambient else (
                    "archive_media" if (sh.source_type == "archive_media" or prefer_archive) else ("photo" if sh.source_type == "stock_photo" else "video")
                )
                if used_asset_ids is not None and sh.stock_asset_id:
                    used_asset_ids.add(sh.stock_asset_id)
                rep = stock_fetcher.fetch_verified_asset(
                    query=fallback_q,
                    aspect_ratio=storyboard.aspect_ratio,
                    prefer_type=pref_t,
                    used_ids=used_asset_ids,
                    forbidden_keywords=profile.visual.forbidden_stock_keywords,
                    spoken_context=sh.spoken_text or sh.reason,
                    visual_bible=bible,
                    llm=llm,
                    enable_vlm=profile.visual.enable_vlm_stock_check,
                    allow_archive=False if use_ambient else (profile.visual.enable_public_domain_archives and bool(bible.get("prefer_historical_archive"))),
                    allowed_providers=allowed_providers or list(profile.visual.allowed_media_providers),
                    episode_scope=episode_scope,
                    contextual_broll_query=(_build_neutral_ambient_query(bible, idx + 11, sh.spoken_text or sh.reason or "") if use_ambient else (sh.contextual_broll_query or fallback_q)),
                    ambient_only=use_ambient,
                    profile_id=profile.id,
                )
                if rep is not None:
                    new_id, new_path, new_mtype, _ = rep
                    new_frame = extract_shot_verification_frame(new_path, max(1.0, sh.end - sh.start), settings=settings)
                    if new_frame is not None:
                        sh.local_media_path = str(new_path)
                        sh.stock_asset_id = new_id
                        sh.stock_query = fallback_q
                        if sh.source_type != "archive_media":
                            sh.source_type = "stock_photo" if new_mtype == "photo" else "stock_video"
                        if mixed_mode:
                            sh.custom_image_id = None
                            sh.custom_image_filename = None
                            sh.review_status = "yellow"
                            sh.ai_decision_badge = "Ambiente neutro (autocorregido)"
                            sh.review_note = f"{sh.ai_requested_visual} → Ambiente neutro (autocorregido)" if sh.ai_requested_visual else "Ambiente neutro (autocorregido)"
                        repair_candidates.append((idx, sh, new_frame))
                        continue

            sh.verification_status = "failed"
            sh.verification_score = sc
            sh.verification_note = issue or "La imagen en pantalla no coincide con el subtítulo."
            if not sh.review_note:
                sh.review_note = sh.verification_note
            has_existing_video = sh.source_type in ("stock_video", "stock_photo", "archive_media") and bool(sh.local_media_path)
            if mixed_mode and has_existing_video:
                sh.review_status = "yellow"
            else:
                sh.review_status = "red" if (render_policy == "pause_for_review" or sc < 0.35) else "yellow"
            stats["failed"] += 1
        elif st == "warning":
            sh.verification_status = "warning"
            sh.verification_score = sc
            sh.verification_note = issue or "Coincidencia parcial; revisar si conviene otro plano."
            if sh.review_status == "green" and sc < 0.55:
                sh.review_status = "yellow"
            stats["warning"] += 1
        else:
            sh.verification_status = "verified"
            sh.verification_score = sc
            sh.verification_note = issue or "Verificado visualmente con el subtítulo."
            stats["verified"] += 1

    # Re-audit auto-repaired shots once
    if repair_candidates:
        re_verdicts: dict[int, dict[str, Any]] = {}
        for b_start in range(0, len(repair_candidates), 6):
            batch = repair_candidates[b_start : b_start + 6]
            try:
                re_verdicts.update(
                    _evaluate_shots_batch(
                        batch,
                        llm=llm,
                        visual_bible=bible,
                        episode_name=episode_name,
                        mixed_mode=mixed_mode,
                    )
                )
            except Exception:
                continue

        for idx, sh, _ in repair_candidates:
            rv = re_verdicts.get(idx)
            if rv is None:
                sh.verification_status = "warning"
                sh.verification_score = 0.6
                sh.verification_note = "Plano reemplazado automáticamente."
                stats["repaired"] += 1
                stats["warning"] += 1
                continue
            rst = rv["status"]
            rsc = float(rv["score"])
            r_issue = rv["issue"]
            if rst == "failed" or rsc < 0.45:
                sh.verification_status = "failed"
                sh.verification_score = rsc
                sh.verification_note = r_issue or "No se encontró reemplazo exacto tras autocorrección."
                has_existing_video = sh.source_type in ("stock_video", "stock_photo", "archive_media") and bool(sh.local_media_path)
                sh.review_status = "yellow" if (mixed_mode and has_existing_video) else ("red" if render_policy == "pause_for_review" else "yellow")
                stats["failed"] += 1
            elif rst == "warning":
                sh.verification_status = "warning"
                sh.verification_score = rsc
                sh.verification_note = f"Autocorregido (revisar): {r_issue}".strip(": ")
                sh.review_status = "yellow" if sh.review_status != "red" else "red"
                stats["repaired"] += 1
                stats["warning"] += 1
            else:
                sh.verification_status = "verified"
                sh.verification_score = rsc
                sh.verification_note = f"Autocorregido y verificado: {r_issue}".strip(": ")
                if sh.review_status == "red":
                    sh.review_status = "yellow" if mixed_mode else "green"
                stats["repaired"] += 1
                stats["verified"] += 1

    return stats
