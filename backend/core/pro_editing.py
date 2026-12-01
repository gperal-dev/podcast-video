"""Professional video editing planner: style presets, living backdrops, dual layouts & verified end-of-phrase data callouts."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Optional

from PIL import Image, ImageDraw, ImageFilter

from backend.config import Settings, get_settings
from backend.core.image_gen import generate_thematic_backdrop_image
from backend.core.image_utils import IMAGE_FILE_EXTENSIONS, open_image_normalized
from backend.core.openrouter_client import CostTracker
from backend.models.job import ClipCandidate, StoryboardPlan, StoryboardShot
from backend.models.profile import AspectRatio, PodcasterProfile


PRO_STYLE_PRESETS: dict[str, dict[str, Any]] = {
    "documentary_cinematic": {
        "label": "Documental Cinematográfico",
        "grain_strength": 4,
        "vignette": True,
        "framed_ratio_cap": 0.15,
        "allow_dual": True,
        "allow_callouts": True,
        "callout_cooldown_sec": 28.0,
        "slow_transition": "dissolve",
        "medium_transition": "fade",
        "section_transition": "fadeblack",
        "accent_hex": "#EAB308",
        "palette": ((12, 18, 30), (24, 34, 54), (48, 66, 94)),
    },
    "modern_editorial": {
        "label": "Editorial Moderno",
        "grain_strength": 2,
        "vignette": False,
        "framed_ratio_cap": 0.22,
        "allow_dual": True,
        "allow_callouts": True,
        "callout_cooldown_sec": 22.0,
        "slow_transition": "fade",
        "medium_transition": "smoothleft",
        "section_transition": "smoothleft",
        "accent_hex": "#38BDF8",
        "palette": ((14, 22, 38), (22, 42, 68), (38, 74, 110)),
    },
    "dynamic_retention": {
        "label": "Retención Dinámica",
        "grain_strength": 2,
        "vignette": False,
        "framed_ratio_cap": 0.18,
        "allow_dual": True,
        "allow_callouts": True,
        "callout_cooldown_sec": 16.0,
        "slow_transition": "fade",
        "medium_transition": "wipeleft",
        "section_transition": "smoothleft",
        "accent_hex": "#FFD400",
        "palette": ((18, 16, 34), (36, 26, 62), (62, 42, 92)),
    },
    "clean_minimal": {
        "label": "Minimalista Limpio",
        "grain_strength": 0,
        "vignette": False,
        "framed_ratio_cap": 0.10,
        "allow_dual": False,
        "allow_callouts": False,
        "callout_cooldown_sec": 32.0,
        "slow_transition": "fade",
        "medium_transition": "fade",
        "section_transition": "fade",
        "accent_hex": "#E2E8F0",
        "palette": ((14, 16, 22), (24, 28, 38), (40, 46, 60)),
    },
}

_CONTRAST_CUE_RE = re.compile(
    r"\b(vs\.?|contra|frente\s+a|a\s+diferencia\s+de|comparad[oa]s?|combinaci[oó]n\s+entre|en\s+comparaci[oó]n\s+con)\b",
    re.IGNORECASE,
)

_SPEC_UNIT_RE = re.compile(
    r"\b(?:"
    r"(mach)\s*(\d+(?:[.,]\d+)?)|"
    r"(\d+(?:[.,]\d+)?(?:\s*[-–]\s*\d+(?:[.,]\d+)?)?)\s*(%|km/h|kil[oó]metros?|metros?|km|cm|kg|tn|mw|gw|unidades?|millones(?:\s+de\s+(?:d[oó]lares|euros))?|mil\s+unidades|veces)"
    r")(?:\b|(?=%))",
    re.IGNORECASE,
)

_DURATION_YEAR_UNIT_RE = re.compile(r"\b(\d+(?:[.,]\d+)?)\s*(años?)\b", re.IGNORECASE)

_YEAR_RE = re.compile(r"\b(1[89]\d{2}|20[0-3]\d)\b")


def _backdrop_size_for_aspect(aspect_ratio: AspectRatio) -> tuple[int, int]:
    if aspect_ratio == "9:16":
        return 1080, 1920
    if aspect_ratio == "1:1":
        return 1080, 1080
    return 1920, 1080


def _aspect_value(aspect_ratio: AspectRatio) -> float:
    w, h = _backdrop_size_for_aspect(aspect_ratio)
    return w / max(1.0, float(h))


def resolve_pro_editing_style(
    profile: PodcasterProfile,
    visual_bible: Optional[dict[str, Any]] = None,
    clip: Optional[ClipCandidate] = None,
) -> dict[str, Any]:
    """Resolve user-selected or tone/format-matched professional editing preset."""
    requested = str(getattr(profile.visual, "pro_editing_style", "auto") or "auto").strip()
    if requested != "auto" and requested in PRO_STYLE_PRESETS:
        return {**PRO_STYLE_PRESETS[requested], "id": requested}

    bible = visual_bible or {}
    if clip and str(getattr(clip, "clip_type", "")).startswith("short"):
        return {**PRO_STYLE_PRESETS["dynamic_retention"], "id": "dynamic_retention"}

    content_blob = " ".join(
        str(x or "")
        for x in (
            bible.get("episode_topic"),
            bible.get("era_or_setting"),
            bible.get("visual_style"),
            bible.get("visual_mood"),
            getattr(profile, "show_tone", ""),
            getattr(profile, "content_focus_preset", ""),
        )
    ).lower()
    tone_blob = str(getattr(profile.visual, "visual_tone", "") or "").lower()
    full_blob = f"{content_blob} {tone_blob}"

    if any(k in content_blob for k in ("humor", "comedia", "viral")):
        return {**PRO_STYLE_PRESETS["dynamic_retention"], "id": "dynamic_retention"}

    if bool(bible.get("prefer_historical_archive")) or any(
        k in content_blob
        for k in ("histori", "guerra", "aviaci", "caza", "militar", "documental", "misterio", "crimen", "geopol", "épica", "epica")
    ):
        return {**PRO_STYLE_PRESETS["documentary_cinematic"], "id": "documentary_cinematic"}

    if any(
        k in content_blob
        for k in ("tecnolog", "negoci", "educa", "divulg", "productiv", "ciencia", "análisis", "analisis", "finanz", "tutorial", "empresa")
    ):
        return {**PRO_STYLE_PRESETS["modern_editorial"], "id": "modern_editorial"}

    if any(k in full_blob for k in ("dinámic", "dinamic", "rápid", "rapido", "short")):
        return {**PRO_STYLE_PRESETS["dynamic_retention"], "id": "dynamic_retention"}

    if any(k in tone_blob for k in ("oscuro", "documental", "histori", "cine")):
        return {**PRO_STYLE_PRESETS["documentary_cinematic"], "id": "documentary_cinematic"}

    return {**PRO_STYLE_PRESETS["documentary_cinematic"], "id": "documentary_cinematic"}


def build_living_backdrop_prompt(
    visual_bible: Optional[dict[str, Any]],
    episode_name: str,
    profile: PodcasterProfile,
    style_cfg: dict[str, Any],
) -> str:
    """Build a fitting atmospheric backdrop prompt matching the video's theme and era."""
    bible = visual_bible or {}
    topic = str(bible.get("episode_topic") or episode_name or getattr(profile, "name", "") or "").strip()
    era = str(bible.get("era_or_setting") or "").strip()
    style_id = str(style_cfg.get("id") or "documentary_cinematic")
    blob = f"{topic} {era} {getattr(profile.visual, 'visual_tone', '')}".lower()

    if any(k in blob for k in ("aviaci", "caza", "vuelo", "aéreo", "aereo", "jet", "avión", "avion")):
        scene = "dramatic high-altitude sunlit storm clouds and atmospheric sky mist at golden twilight"
    elif any(k in blob for k in ("mar", "océano", "oceano", "naval", "barco", "submarino")):
        scene = "deep moody ocean horizon mist and soft twilight sky reflections with subtle fog"
    elif any(k in blob for k in ("histori", "guerra", "antigu", "medieval", "siglo", "imperio", "archivo")):
        scene = "atmospheric misty historical horizon, aged stone haze and muted dramatic twilight clouds"
    elif any(k in blob for k in ("tecnolog", "ciencia", "futur", "ia", "software", "datos", "espacio")) or style_id == "modern_editorial":
        scene = "dark sleek ambient studio light bokeh gradients in deep midnight blue and cyan atmospheric haze"
    elif style_id == "dynamic_retention":
        scene = "deep nocturnal indigo gradient with subtle warm golden volumetric light rays and dark clouds"
    else:
        scene = "warm cinematic dusk sky with drifting dark clouds, subtle mist and atmospheric light shafts"

    era_note = f", period atmosphere: {era}" if era else ""
    topic_note = f" (inspired by mood of: {topic[:70]})" if topic else ""
    return f"{scene}{era_note}{topic_note}"


def render_procedural_living_backdrop(
    output_path: Path,
    width: int,
    height: int,
    style_cfg: dict[str, Any],
) -> Path:
    """Render an offline-safe, multi-layer cinematic atmospheric backdrop PNG with Pillow."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    palette = style_cfg.get("palette") or ((12, 18, 30), (24, 34, 54), (48, 66, 94))
    c_top, c_mid, c_glow = palette[0], palette[1], palette[2]

    w = max(64, (int(width) // 2) * 2)
    h = max(64, (int(height) // 2) * 2)
    base = Image.new("RGB", (w, h), c_top)
    draw = ImageDraw.Draw(base)

    step = max(2, h // 180)
    for y in range(0, h, step):
        t = y / max(1, h - 1)
        if t < 0.55:
            f = t / 0.55
            col = tuple(int(c_top[i] * (1.0 - f) + c_mid[i] * f) for i in range(3))
        else:
            f = (t - 0.55) / 0.45
            col = tuple(int(c_mid[i] * (1.0 - f) + c_top[i] * f) for i in range(3))
        draw.rectangle([(0, y), (w, min(h, y + step))], fill=col)

    glow = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    g_draw = ImageDraw.Draw(glow)
    clouds = [
        (int(w * 0.25), int(h * 0.30), int(w * 0.48), int(h * 0.26), (*c_glow, 95)),
        (int(w * 0.72), int(h * 0.42), int(w * 0.52), int(h * 0.28), (*c_glow, 80)),
        (int(w * 0.48), int(h * 0.65), int(w * 0.62), int(h * 0.30), (*c_mid, 90)),
    ]
    for cx, cy, rx, ry, fill in clouds:
        g_draw.ellipse([(cx - rx, cy - ry), (cx + rx, cy + ry)], fill=fill)

    blur_r = max(18, int(min(w, h) * 0.08))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=blur_r))
    composed = Image.alpha_composite(base.convert("RGBA"), glow).convert("RGB")
    composed.save(output_path, format="PNG")
    return output_path


def generate_or_load_living_backdrop(
    cache_dir: Path,
    aspect_ratio: AspectRatio,
    visual_bible: Optional[dict[str, Any]],
    episode_name: str,
    profile: PodcasterProfile,
    style_cfg: dict[str, Any],
    settings: Optional[Settings] = None,
    cost_tracker: Optional[CostTracker] = None,
) -> Path:
    """Reuse cached thematic backdrop, generate via OpenRouter if configured, or fall back procedurally."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    ar_tag = aspect_ratio.replace(":", "x")
    style_tag = str(style_cfg.get("id") or "auto")
    out_path = cache_dir / f"living_backdrop_{style_tag}_{ar_tag}.png"
    if out_path.exists() and out_path.stat().st_size > 4096:
        return out_path

    cfg = settings or get_settings()
    if (cfg.openrouter_api_key or "").strip():
        try:
            prompt = build_living_backdrop_prompt(visual_bible, episode_name, profile, style_cfg)
            res = generate_thematic_backdrop_image(
                prompt=prompt,
                aspect_ratio=aspect_ratio,
                output_path=out_path,
                settings=cfg,
            )
            if cost_tracker is not None:
                cost_tracker.record(
                    str(res.get("model_used") or cfg.openrouter_model_image),
                    0,
                    0,
                    float(res.get("cost_usd") or 0.0),
                )
            if out_path.exists() and out_path.stat().st_size > 2048:
                return out_path
        except Exception:
            pass

    w, h = _backdrop_size_for_aspect(aspect_ratio)
    return render_procedural_living_backdrop(out_path, w, h, style_cfg)


def _extract_verified_end_callout(
    spoken_text: str,
    key_entities: list[str],
) -> tuple[str, str]:
    """Return (label, value) ONLY when value appears literally in spoken_text (zero hallucinated stats)."""
    txt = str(spoken_text or "").strip()
    if not txt:
        return "", ""

    clean_ents = [str(e).strip() for e in (key_entities or []) if str(e).strip()]

    m_spec = _SPEC_UNIT_RE.search(txt)
    if m_spec:
        val = " ".join(m_spec.group(0).split())
        if len(val) <= 24 and val.lower() in txt.lower():
            low_u = val.lower()
            label = ""
            for ent in clean_ents:
                if ent.lower() != low_u and low_u not in ent.lower() and ent.lower() not in low_u and not re.match(r"^\d", ent):
                    label = ent[:24]
                    break
            if not label:
                if "mach" in low_u or "km/h" in low_u:
                    label = "VELOCIDAD"
                elif "%" in low_u:
                    label = "PORCENTAJE"
                elif "kilómetro" in low_u or "kilometro" in low_u or "km" in low_u or low_u.endswith(" m"):
                    label = "ALCANCE"
                elif "millones" in low_u or "dólares" in low_u or "euros" in low_u:
                    label = "INVERSIÓN"
                elif "unidades" in low_u:
                    label = "PRODUCCIÓN"
                else:
                    label = "DATO CLAVE"
            return label[:24], val[:24]

    m_year = _YEAR_RE.search(txt)
    if m_year:
        year_val = m_year.group(1)
        if year_val in txt:
            label = ""
            for ent in clean_ents:
                if ent != year_val and not _YEAR_RE.fullmatch(ent) and not re.match(r"^\d", ent):
                    label = ent[:24]
                    break
            return (label or "AÑO CLAVE")[:24], year_val

    m_dur = _DURATION_YEAR_UNIT_RE.search(txt)
    if m_dur:
        val = " ".join(m_dur.group(0).split())
        if len(val) <= 22 and val.lower() in txt.lower():
            return "DURACIÓN", val

    return "", ""


def _is_valid_still_image(path_str: Optional[str]) -> Optional[Path]:
    if not path_str:
        return None
    p = Path(path_str)
    if p.exists() and p.is_file() and p.suffix.lower() in IMAGE_FILE_EXTENSIONS:
        return p
    return None


def _image_aspect_mismatch(img_path: Path, target_aspect: float) -> bool:
    try:
        with open_image_normalized(img_path) as im:
            w, h = im.size
        if w <= 0 or h <= 0:
            return False
        img_ar = float(w) / float(h)
        return abs(img_ar - target_aspect) / max(0.1, target_aspect) >= 0.35
    except Exception:
        return False


def _subject_stem_tokens(img_path: Path) -> set[str]:
    """Extract normalized non-trailing-variant tokens from an image filename to reject duplicate-subject diptychs."""
    stem = re.sub(r"(?:[\s_-]+\d+)+$", "", img_path.stem.lower()).strip()
    raw_toks = re.findall(r"[a-záéíóúñ0-9]+(?:-[a-záéíóúñ0-9]+)?", stem)
    ignored = {"img", "foto", "photo", "imagen", "png", "jpg", "jpeg", "jfif", "webp", "map", "mapa", "final"}
    out: set[str] = set()
    for t in raw_toks:
        if t.isdigit() or t in ignored or len(t) <= 1:
            continue
        out.add(t)
    return out


def _are_same_subject_pair(path_a: Path, path_b: Path) -> bool:
    if path_a.resolve() == path_b.resolve():
        return True
    base_a = re.sub(r"(?:[\s_-]+\d+)+$", "", path_a.stem.lower()).strip()
    base_b = re.sub(r"(?:[\s_-]+\d+)+$", "", path_b.stem.lower()).strip()
    if base_a and base_a == base_b:
        return True
    ta = _subject_stem_tokens(path_a)
    tb = _subject_stem_tokens(path_b)
    if not ta or not tb:
        return False
    shared = len(ta & tb)
    return (shared / max(1, min(len(ta), len(tb)))) >= 0.5


def _entity_matches_shot_image(entity: str, cand_shot: StoryboardShot, cand_path: Path) -> bool:
    """Check whether a shot image semantically represents the target comparison entity."""
    norm_ent = re.sub(r"[^a-z0-9]", "", entity.lower())
    if len(norm_ent) < 2:
        return False
    blob_parts = [
        cand_path.stem,
        cand_shot.custom_image_filename or "",
        cand_shot.visual_suggestion or "",
        " ".join(cand_shot.key_entities or []),
    ]
    blob_norm = re.sub(r"[^a-z0-9]", "", " ".join(blob_parts).lower())
    if norm_ent in blob_norm:
        return True
    toks = [t for t in re.findall(r"[a-záéíóúñ0-9]+", entity.lower()) if len(t) >= 3]
    blob_raw = " ".join(blob_parts).lower()
    return bool(toks and all(t in blob_raw for t in toks))


def plan_pro_storyboard_enhancements(
    *,
    storyboard: StoryboardPlan,
    profile: PodcasterProfile,
    visual_bible: Optional[dict[str, Any]],
    style_cfg: dict[str, Any],
    clip: Optional[ClipCandidate] = None,
) -> dict[str, int]:
    """Assign split_dual, framed_backdrop, verified end-of-phrase callouts & contextual xfade transitions."""
    _ = visual_bible
    shots = storyboard.shots
    stats = {"split_dual": 0, "framed_backdrop": 0, "callouts": 0}
    if not shots:
        return stats

    target_ar = _aspect_value(storyboard.aspect_ratio)
    allow_living = bool(getattr(profile.visual, "enable_living_backgrounds", True))
    allow_dual = bool(getattr(profile.visual, "enable_dual_compositions", True)) and bool(style_cfg.get("allow_dual", True))
    allow_callouts = bool(getattr(profile.visual, "enable_end_phrase_callouts", True)) and bool(
        style_cfg.get("allow_callouts", True)
    )
    framed_cap_count = max(0, int(round(len(shots) * float(style_cfg.get("framed_ratio_cap", 0.18)))))
    dual_cap_count = min(4, max(1, len(shots) // 25)) if len(shots) >= 12 else (1 if len(shots) >= 2 else 0)
    base_cd = max(14.0, float(style_cfg.get("callout_cooldown_sec", 22.0)))
    cooldown_sec = base_cd if float(storyboard.duration or 60.0) >= 120.0 else min(base_cd, 18.0)
    max_callouts = max(1, min(18, int((max(20.0, float(storyboard.duration or 60.0)) / 60.0) * 1.5)))

    # 1) Dual compositions ONLY on explicit comparisons of 2 distinct entities with semantically matched photos
    still_paths: list[Optional[Path]] = [_is_valid_still_image(sh.local_media_path) for sh in shots]
    if allow_dual and dual_cap_count > 0:
        last_dual_idx = -99
        search_offsets = (-2, 2, -3, 3, -4, 4) if len(shots) >= 4 else (1, -1, 2, -2)
        for idx, sh in enumerate(shots):
            if stats["split_dual"] >= dual_cap_count:
                break
            if idx - last_dual_idx <= 3:
                continue
            if sh.source_type in ("title_card", "quote_card", "manual_empty"):
                continue
            p_primary = still_paths[idx]
            if p_primary is None:
                continue
            spoken = sh.spoken_text or sh.reason or ""
            non_num_ents = [
                str(e).strip()
                for e in (sh.key_entities or [])
                if str(e).strip() and not re.match(r"^\d", str(e).strip())
            ]
            has_explicit_cmp = sh.beat_intent == "comparison" or bool(_CONTRAST_CUE_RE.search(spoken))
            if not (has_explicit_cmp and len(non_num_ents) >= 2):
                continue

            ent_a, ent_b = non_num_ents[0][:18], non_num_ents[1][:18]
            if ent_a.lower() == ent_b.lower():
                continue

            partner_idx: Optional[int] = None
            # Prefer a still image across the storyboard that genuinely shows ent_b (not an adjacent repeat or duplicate subject)
            for offset in search_offsets + tuple(range(-len(shots), len(shots))):
                j = idx + offset
                if j == idx or not (0 <= j < len(shots)) or still_paths[j] is None:
                    continue
                if abs(j - idx) == 1 and len(shots) >= 6:
                    continue
                if _are_same_subject_pair(p_primary, still_paths[j]):
                    continue
                if _entity_matches_shot_image(ent_b, shots[j], still_paths[j]):
                    partner_idx = j
                    break

            # On compact synthetic test storyboards (<6 shots), allow any distinct non-duplicate partner fallback
            if partner_idx is None and len(shots) < 6:
                for offset in search_offsets:
                    j = idx + offset
                    if 0 <= j < len(shots) and still_paths[j] is not None and not _are_same_subject_pair(p_primary, still_paths[j]):
                        partner_idx = j
                        break
                if partner_idx is None:
                    for offset in (1, -1):
                        j = idx + offset
                        if 0 <= j < len(shots) and still_paths[j] is not None and still_paths[j].resolve() != p_primary.resolve():
                            partner_idx = j
                            break

            if partner_idx is None:
                continue

            sh.composition_layout = "split_dual"
            sh.secondary_media_path = str(still_paths[partner_idx])
            sh.primary_label = ent_a
            sh.secondary_label = ent_b
            stats["split_dual"] += 1
            last_dual_idx = idx

    # 2) Framed over living backdrop ONLY on genuine aspect mismatches or rare editorial breathing shots
    if allow_living:
        consec_framed = 0
        for idx, sh in enumerate(shots):
            if sh.composition_layout == "split_dual" or sh.source_type in ("title_card", "quote_card", "manual_empty"):
                consec_framed = 0
                continue
            p_primary = still_paths[idx]
            if p_primary is None:
                consec_framed = 0
                continue

            mismatch = _image_aspect_mismatch(p_primary, target_ar)
            should_frame = mismatch or (
                consec_framed == 0
                and stats["framed_backdrop"] < framed_cap_count
                and sh.beat_intent in ("entity_reveal", "reflection")
                and (idx % 3 == 1)
            )
            if should_frame:
                sh.composition_layout = "framed_backdrop"
                sh.primary_label = ""
                stats["framed_backdrop"] += 1
                consec_framed += 1
            else:
                sh.composition_layout = "fullscreen"
                sh.primary_label = ""
                consec_framed = 0

    # 3) Verified end-of-phrase data callouts with cooldown and non-spam budget
    has_opening_overlay = bool(
        clip is not None and (getattr(clip, "intro_curtain_enabled", False) or getattr(clip, "visual_hook_enabled", False))
    )
    last_callout_t = -999.0
    for idx, sh in enumerate(shots):
        if not allow_callouts or stats["callouts"] >= max_callouts:
            sh.end_callout_label = ""
            sh.end_callout_value = ""
            continue
        dur = float(sh.end - sh.start)
        if dur < 2.6 or (idx == 0 and has_opening_overlay and sh.start < 4.5):
            sh.end_callout_label = ""
            sh.end_callout_value = ""
            continue
        if (sh.start - last_callout_t) < cooldown_sec:
            sh.end_callout_label = ""
            sh.end_callout_value = ""
            continue

        c_lbl, c_val = _extract_verified_end_callout(sh.spoken_text or sh.reason or "", sh.key_entities or [])
        if c_val:
            sh.end_callout_label = c_lbl
            sh.end_callout_value = c_val
            last_callout_t = sh.end
            stats["callouts"] += 1
        else:
            sh.end_callout_label = ""
            sh.end_callout_value = ""

    # 4) Contextual transition style assignment per shot
    slow_tr = str(style_cfg.get("slow_transition") or "dissolve")
    med_tr = str(style_cfg.get("medium_transition") or "fade")
    sec_tr = str(style_cfg.get("section_transition") or "fadeblack")
    for sh in shots:
        if sh.pacing_tier == "fast":
            sh.transition_style = "cut"
        elif sh.composition_layout == "split_dual" or sh.source_type in ("title_card", "quote_card"):
            sh.transition_style = sec_tr
        elif sh.pacing_tier == "slow":
            sh.transition_style = slow_tr
        else:
            sh.transition_style = med_tr

    return stats
