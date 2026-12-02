"""Visual director v2: Visual Bible coherence, zero gap-fillers, organic pause-snapped pacing, and PD archive support."""

from __future__ import annotations

import hashlib
import json
import os
import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Optional

from backend.core.image_utils import IMAGE_FILE_EXTENSIONS
from backend.core.openrouter_client import OpenRouterClient
from backend.core.photo_intelligence import (
    assign_photos_with_rotation,
    build_two_level_catalog_shortlist,
    enrich_catalog_with_vision,
    extract_technical_identifiers,
)
from backend.models.job import (
    ClipCandidate,
    JobState,
    ShotAlternative,
    ShotReviewStatus,
    StoryboardPlan,
    StoryboardShot,
    WordTimestamp,
)
from backend.models.profile import CustomImage, DEFAULT_MEDIA_PROVIDERS, PodcasterProfile


_IGNORED_SCAN_DIRS = {"__pycache__", "node_modules", ".git", ".venv", "venv", "@eaDir"}


def scan_user_photos_folder(folder_path: Optional[str], base_dir: Path) -> list[dict[str, Any]]:
    """Recursively scan a user-selected folder (unlimited depth) for valid image files."""
    raw = (folder_path or "").strip()
    if not raw:
        return []
    root = Path(raw).expanduser()
    if not root.is_absolute():
        root = (base_dir / root).resolve()
    else:
        root = root.resolve()
    if not root.exists() or not root.is_dir():
        return []

    found: list[Path] = []
    try:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(
                d for d in dirnames if not d.startswith(".") and d not in _IGNORED_SCAN_DIRS
            )
            cur_dir = Path(dirpath)
            for fname in sorted(filenames):
                if fname.startswith("."):
                    continue
                fpath = cur_dir / fname
                if fpath.suffix.lower() in IMAGE_FILE_EXTENSIONS:
                    found.append(fpath)
    except Exception:
        return []

    items: list[dict[str, Any]] = []
    for idx, fpath in enumerate(found):
        try:
            if fpath.stat().st_size < 32:
                continue
        except Exception:
            continue
        abs_str = str(fpath.resolve())
        rel_path = fpath.relative_to(root).as_posix()
        rel_parts = list(fpath.relative_to(root).parts[:-1])
        folder_chain = [root.name, *rel_parts] if root.name else (rel_parts or ["Carpeta"])
        folder_context = " / ".join(folder_chain)
        h6 = hashlib.sha1(abs_str.encode("utf-8", errors="ignore")).hexdigest()[:6]
        title = fpath.stem.replace("_", " ").replace("-", " ").strip() or f"Foto {idx + 1}"
        items.append(
            {
                "photo_id": f"folderimg_{idx + 1:03d}_{h6}",
                "custom_image_id": None,
                "filename": fpath.name,
                "abs_path": abs_str,
                "rel_path": rel_path,
                "folder_chain": folder_chain,
                "folder_context": folder_context,
                "title": title,
                "usage_instructions": "",
                "display_mode": "fullscreen_zoom",
            }
        )
    return items


def _group_words_timed_chunks(
    words: list[WordTimestamp],
    chunk_sec: float = 4.5,
) -> list[dict[str, Any]]:
    """Group mapped words into spoken thought chunks aligned to natural pauses/punctuation."""
    if not words:
        return []
    chunks: list[dict[str, Any]] = []
    cur_words: list[WordTimestamp] = []
    cur_start = words[0].start

    for idx, w in enumerate(words):
        if not cur_words:
            cur_start = w.start
        cur_words.append(w)
        dur = w.end - cur_start
        next_gap = (words[idx + 1].start - w.end) if idx + 1 < len(words) else 1.0
        ends_sentence = w.word.strip().endswith((".", "?", "!"))
        if (dur >= chunk_sec and (ends_sentence or next_gap >= 0.20)) or dur >= chunk_sec * 1.45:
            chunks.append(
                {
                    "start": round(cur_start, 2),
                    "end": round(w.end, 2),
                    "text": " ".join(x.word for x in cur_words),
                }
            )
            cur_words = []

    if cur_words:
        chunks.append(
            {
                "start": round(cur_start, 2),
                "end": round(cur_words[-1].end, 2),
                "text": " ".join(x.word for x in cur_words),
            }
        )
    return chunks


_COMPARISON_WORDS_RE = re.compile(
    r"\b(vs\.?|contra|frente\s+a|a\s+diferencia\s+de|comparad[oa]s?|combinaci[oó]n\s+entre|en\s+comparaci[oó]n\s+con)\b",
    re.IGNORECASE,
)
_DATA_NUMBER_RE = re.compile(
    r"\b(?:\d{4}|\d+(?:[.,]\d+)?\s*(?:%|km|m|mach|tn|t|kg|ms|s|mw|gw|años?|millones|mil|veces))\b",
    re.IGNORECASE,
)


def _extract_visual_entities(
    text: str,
    visual_bible: Optional[dict[str, Any]] = None,
) -> list[str]:
    """Extract concrete visual subjects (models, specs, years, proper nouns) from spoken text."""
    raw = str(text or "")
    if not raw.strip():
        return []
    found: list[str] = []
    seen: set[str] = set()

    def _add(label: str) -> None:
        clean = re.sub(r"\s+", " ", label).strip(".,;:¡!¿?\"'()[]")
        key = clean.lower()
        if clean and key not in seen:
            seen.add(key)
            found.append(clean)

    for code in extract_technical_identifiers(raw):
        _add(code.upper() if "-" in code else code)

    for pn in (visual_bible or {}).get("proper_nouns") or []:
        pn_s = str(pn or "").strip()
        if len(pn_s) >= 3 and re.search(rf"\b{re.escape(pn_s)}\b", raw, re.IGNORECASE):
            _add(pn_s)

    for m in _DATA_NUMBER_RE.finditer(raw):
        _add(m.group(0))

    return found


def _segment_narrative_visual_beats(
    words: list[WordTimestamp],
    visual_bible: Optional[dict[str, Any]] = None,
    is_short: bool = False,
    preset: str = "fast",
    pace_min: float = 2.5,
    pace_max: float = 5.5,
) -> list[dict[str, Any]]:
    """Segment mapped words into dynamic narrative beats alternating fast entity cuts with slow reflective holds."""
    if not words:
        return []

    scale = 0.85 if preset == "ultra_fast" else (1.20 if preset == "relaxed" else (1.08 if preset == "balanced" else 1.0))
    if is_short:
        fast_min = max(1.3, min(pace_min * 0.68, 1.85) * scale)
        fast_max = max(fast_min + 0.8, min(pace_max * 0.65, 3.0) * scale)
        med_min = max(fast_max + 0.2, pace_min * scale)
        med_max = max(med_min + 1.0, pace_max * 0.85 * scale)
        slow_target = max(med_max + 0.4, pace_max * 0.96 * scale)
        hard_max = max(slow_target + 0.8, (pace_max + 1.2) * scale)
    else:
        fast_min = max(1.6, pace_min * 0.65 * scale)
        fast_max = max(fast_min + 1.0, max(3.4, pace_max * 0.65) * scale)
        med_min = max(fast_min + 0.9, max(3.2, pace_min) * scale)
        med_max = max(med_min + 1.2, max(5.2, pace_max * 0.90) * scale)
        slow_target = max(med_max + 0.6, max(6.8, pace_max * 0.98) * scale)
        hard_max = max(slow_target + 1.0, max(9.0, pace_max * 1.15) * scale)

    max_consec_fast = 3 if is_short else 2
    consec_fast = 0
    seen_main_entities: set[str] = set()
    beats: list[dict[str, Any]] = []
    cur_words: list[WordTimestamp] = []
    cur_start = words[0].start
    prev_entities: set[str] = set()

    def _flush_beat(buffer: list[WordTimestamp], force_non_fast: bool = False) -> None:
        nonlocal prev_entities, consec_fast
        if not buffer:
            return
        b_start = round(buffer[0].start, 2)
        b_end = round(buffer[-1].end, 2)
        dur = max(0.1, b_end - b_start)
        txt = " ".join(x.word for x in buffer).strip()
        ents = _extract_visual_entities(txt, visual_bible)
        has_cmp = bool(_COMPARISON_WORDS_RE.search(txt))
        has_data = bool(_DATA_NUMBER_RE.search(txt))
        novel_ents = [e for e in ents if e.lower() not in prev_entities]

        if not force_non_fast and has_cmp and dur <= med_max:
            tier, intent, tr_style = "fast", "comparison", "cut"
        elif not force_non_fast and has_data and dur <= fast_max + 0.8:
            tier, intent, tr_style = "fast", "data_point", "cut"
        elif not force_non_fast and novel_ents and dur <= fast_max + 0.4:
            tier, intent, tr_style = "fast", "entity_reveal", "cut"
        elif dur >= max(4.4 if is_short else 6.0, slow_target * 0.85):
            tier, intent, tr_style = "slow", "reflection", "crossfade"
        else:
            tier, intent, tr_style = "medium", "explanation", "cut"

        consec_fast = (consec_fast + 1) if tier == "fast" else 0
        prev_entities = {e.lower() for e in ents}
        seen_main_entities.update(e.lower() for e in ents)
        beats.append(
            {
                "start": b_start,
                "end": b_end,
                "text": txt,
                "pacing_tier": tier,
                "beat_intent": intent,
                "key_entities": ents[:6],
                "transition_style": tr_style,
            }
        )

    for idx, w in enumerate(words):
        if not cur_words:
            cur_start = w.start
        cur_words.append(w)
        dur = w.end - cur_start
        txt_so_far = " ".join(x.word for x in cur_words)
        ents_so_far = _extract_visual_entities(txt_so_far, visual_bible)
        new_ents = {e.lower() for e in ents_so_far} - prev_entities
        allow_fast = consec_fast < max_consec_fast
        has_fast_signal = allow_fast and bool(
            new_ents or _COMPARISON_WORDS_RE.search(txt_so_far) or _DATA_NUMBER_RE.search(txt_so_far)
        )

        next_gap = (words[idx + 1].start - w.end) if idx + 1 < len(words) else 1.0
        clean_w = w.word.strip()
        ends_sentence = clean_w.endswith((".", "?", "!", "…"))
        ends_clause = ends_sentence or clean_w.endswith((",", ";", ":"))
        strong_pause = next_gap >= 0.35

        next_lookahead = " ".join(x.word for x in words[idx + 1 : idx + 5]) if idx + 1 < len(words) else ""
        next_has_new_ent = allow_fast and (
            bool({e.lower() for e in _extract_visual_entities(next_lookahead, visual_bible)} - {e.lower() for e in ents_so_far})
            or bool(_COMPARISON_WORDS_RE.search(next_lookahead))
        )

        should_cut = False
        force_non_fast = False
        if idx == len(words) - 1:
            should_cut = True
        elif has_fast_signal and dur >= fast_min and (ends_sentence or strong_pause):
            should_cut = True
        elif has_fast_signal and dur >= fast_max and (ends_clause or next_gap >= 0.22):
            should_cut = True
        elif has_fast_signal and dur >= fast_max + 1.2:
            should_cut = True
        elif dur >= med_min and next_has_new_ent and (ends_sentence or strong_pause):
            should_cut = True
        elif dur >= med_max and (ends_sentence or strong_pause):
            should_cut = True
            force_non_fast = not allow_fast
        elif dur >= slow_target and (ends_sentence or ends_clause or next_gap >= 0.25):
            should_cut = True
            force_non_fast = True
        elif dur >= hard_max + 0.4:
            should_cut = True
            force_non_fast = not allow_fast
        elif dur >= hard_max and (ends_sentence or ends_clause or next_gap >= 0.28):
            should_cut = True
            force_non_fast = not allow_fast

        if should_cut:
            _flush_beat(cur_words, force_non_fast=force_non_fast)
            cur_words = []

    if cur_words:
        _flush_beat(cur_words, force_non_fast=(consec_fast >= max_consec_fast))

    # Merge tiny trailing fragment cleanly into preceding beat only when combined duration stays within ceiling
    if (
        len(beats) >= 2
        and (beats[-1]["end"] - beats[-1]["start"]) < 1.2
        and (beats[-1]["end"] - beats[-2]["start"]) <= hard_max + 0.6
    ):
        prev_b = beats[-2]
        last_b = beats.pop()
        prev_b["end"] = last_b["end"]
        prev_b["text"] = f"{prev_b['text']} {last_b['text']}".strip()
        merged_ents = list(dict.fromkeys([*prev_b["key_entities"], *last_b["key_entities"]]))[:6]
        prev_b["key_entities"] = merged_ents

    return beats


def _extract_spoken_context_for_shot(
    words: list[WordTimestamp],
    start: float,
    end: float,
    fallback: str,
) -> str:
    tokens = [w.word for w in words if w.end >= start - 0.3 and w.start <= end + 0.3]
    text = " ".join(tokens).strip()
    return text or fallback


def _snap_to_pause_boundary(
    t: float,
    words: list[WordTimestamp],
    tolerance: float = 0.45,
) -> float:
    """Snap a visual cut slightly to the nearest spoken sentence/pause boundary for organic rhythm."""
    if len(words) < 2:
        return round(t, 2)
    best_t = t
    best_dist = tolerance
    for i in range(len(words) - 1):
        boundary = (words[i].end + words[i + 1].start) * 0.5
        gap = words[i + 1].start - words[i].end
        ends_sent = words[i].word.strip().endswith((".", "?", "!", ","))
        if gap >= 0.15 or ends_sent:
            dist = abs(boundary - t)
            if dist < best_dist:
                best_dist = dist
                best_t = boundary
    return round(best_t, 2)


def _normalize_storyboard_coverage(
    shots: list[StoryboardShot],
    duration: float,
    aspect_ratio: str,
    words: list[WordTimestamp],
    fallback_query: str,
    min_shot_sec: float,
    outro_image: Optional[CustomImage] = None,
    cta_title: str = "",
) -> list[StoryboardShot]:
    """Ensure seamless contiguous coverage [0, duration] with ZERO artificial gap-filler micro-shots."""
    dur = max(1.0, float(duration))
    ordered = sorted(shots, key=lambda s: (float(s.start), float(s.end)))

    cleaned: list[StoryboardShot] = []
    cursor = 0.0

    for sh in ordered:
        s = max(cursor, float(sh.start))
        e = min(dur, float(sh.end))

        # Absorb any gap into the previous shot (or pull current shot start back) — NEVER insert podcast filler!
        if s > cursor + 0.02:
            if cleaned:
                cleaned[-1] = cleaned[-1].model_copy(update={"end": round(s, 2)})
                cursor = s
            else:
                s = 0.0

        # Snap cut cleanly toward nearest speech pause
        sh_min_req = 1.2 if getattr(sh, "pacing_tier", "medium") == "fast" else min_shot_sec
        if e < dur - 1.0:
            snapped = _snap_to_pause_boundary(e, words, tolerance=0.45)
            if snapped > cursor + sh_min_req * 0.75 and snapped < dur - 0.8:
                e = snapped

        # Merge ultra-short shots into previous shot so there are no jarring flashes
        merge_floor = 1.2 if getattr(sh, "pacing_tier", "medium") == "fast" else max(1.4, min_shot_sec * 0.60)
        if (e - cursor) < merge_floor and cleaned and e < dur - 0.5:
            cleaned[-1] = cleaned[-1].model_copy(update={"end": round(e, 2)})
            cursor = e
            continue

        if e <= cursor + 0.4:
            continue

        cleaned.append(
            sh.model_copy(
                update={
                    "id": f"shot_{len(cleaned) + 1:02d}",
                    "start": round(cursor, 2),
                    "end": round(e, 2),
                }
            )
        )
        cursor = e

    if not cleaned:
        pace = 4.5 if aspect_ratio == "9:16" else 9.0
        t = 0.0
        while t < dur - 0.1:
            nxt = min(dur, t + pace)
            if dur - nxt < 2.2:
                nxt = dur
            cleaned.append(
                StoryboardShot(
                    id=f"shot_{len(cleaned) + 1:02d}",
                    start=round(t, 2),
                    end=round(nxt, 2),
                    source_type="stock_video",
                    stock_query=fallback_q(fallback_query),
                    reason="Plano continuo atmosférico",
                )
            )
            t = nxt
    elif cursor < dur - 0.02:
        cleaned[-1] = cleaned[-1].model_copy(update={"end": round(dur, 2)})

    # Ensure outro_cta custom image appears cleanly in final ~3s if configured
    if outro_image is not None and dur >= 6.0:
        outro_len = min(3.0, dur * 0.25)
        cut_pt = round(dur - outro_len, 2)
        trimmed: list[StoryboardShot] = []
        for sh in cleaned:
            if sh.start >= cut_pt:
                continue
            if sh.end > cut_pt:
                sh = sh.model_copy(update={"end": cut_pt})
            if sh.end - sh.start >= 0.8:
                trimmed.append(sh)
        if trimmed and trimmed[-1].end < cut_pt:
            trimmed[-1] = trimmed[-1].model_copy(update={"end": cut_pt})
        trimmed.append(
            StoryboardShot(
                id=f"shot_{len(trimmed) + 1:02d}",
                start=cut_pt,
                end=round(dur, 2),
                source_type="custom_image",
                custom_image_id=outro_image.id,
                custom_image_filename=outro_image.filename,
                display_mode="outro_cta",
                card_title=cta_title,
                reason=f"Cierre CTA con imagen {outro_image.title}",
            )
        )
        cleaned = trimmed

    for idx, sh in enumerate(cleaned, start=1):
        sh.id = f"shot_{idx:02d}"
    if cleaned:
        cleaned[0].start = 0.0
        cleaned[-1].end = round(dur, 2)
        if len(cleaned) > 1 and cleaned[0].source_type == "custom_image":
            max_open = 5.0 if aspect_ratio == "9:16" else 7.0
            if cleaned[0].end - cleaned[0].start > max_open and cleaned[1].end > max_open + 1.0:
                cleaned[0] = cleaned[0].model_copy(update={"end": round(max_open, 2)})
                cleaned[1] = cleaned[1].model_copy(update={"start": round(max_open, 2)})
    return cleaned


def fallback_q(q: str) -> str:
    return (q or "").strip() or "cinematic atmospheric scene"


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def _hyper_specific_visual_rules(language: str = "es") -> str:
    return (
        f"REGLAS ESTRICTAS PARA `visual_suggestion` (idioma '{language}'):\n"
        "- PROHIBIDO copiar, citar o resumir literalmente lo que dice el locutor. Describe ÚNICAMENTE QUÉ IMAGEN O ESCENA CONCRETA debe mostrarse en pantalla.\n"
        "- LEE EL GUION COMPLETO PARA RESOLVER REFERENCIAS: si una escena anterior nombra a una persona, obra, dispositivo o lugar concreto y la actual usa un pronombre o apodo, explicita el sujeto real completo.\n"
        "- HIPERESPECIFICIDAD OBLIGATORIA: conserva siempre nombres propios exactos, modelos, versiones o códigos técnicos completos (ej. sufijos/revisiones exactas), lugares, épocas y años cuando se mencionen.\n"
        "- PROHIBIDO ser genérico o vago ('persona pensando', 'objeto moviéndose'): cada sugerencia debe ser clara y autosuficiente (4 a 11 palabras)."
    )


def _fallback_visual_suggestion(spoken: str, stock_query: str = "", language: str = "es") -> str:
    """Create a clean non-transcript image suggestion fallback when LLM is unavailable."""
    sq = (stock_query or "").strip()
    if sq and sq.lower() != "cinematic atmospheric scene":
        if (language or "es").lower().startswith("es"):
            return f"Imagen de {sq}"
        return f"Image of {sq}"
    # Extract capitalized entities / model codes / years rather than raw spoken prose
    raw = re.sub(r"\s+", " ", (spoken or "").strip())
    entities = re.findall(
        r"\b(?:[A-ZÁÉÍÓÚÜÑ][a-zA-Záéíóúüñ0-9\-/]+(?:\s+(?:de\s+|del\s+|la\s+)?[A-ZÁÉÍÓÚÜÑ0-9][a-zA-Záéíóúüñ0-9\-/]+)*|(?:19|20)\d{2})\b",
        raw,
    )
    clean_ents: list[str] = []
    skip = {"Me", "En", "El", "La", "Los", "Las", "Un", "Una", "Cuando", "Si", "Pero", "Y", "Luego"}
    for ent in entities:
        if ent in skip or len(ent) < 2:
            continue
        if ent not in clean_ents:
            clean_ents.append(ent)
        if len(clean_ents) >= 3:
            break
    if clean_ents:
        joined = ", ".join(clean_ents)
        return f"Imagen de {joined}" if (language or "es").lower().startswith("es") else f"Image of {joined}"
    return "Imagen ilustrativa de la escena" if (language or "es").lower().startswith("es") else "Illustrative scene image"


def _is_weak_visual_suggestion(text: str) -> bool:
    t = (text or "").strip()
    if not t:
        return True
    low = t.lower()
    return (
        t.startswith("Imagen sobre:")
        or low.endswith("documentary")
        or low.endswith("atmospheric scene")
        or low in {"imagen ilustrativa de la escena", "illustrative scene image"}
    )


def enrich_clip_visual_suggestions(
    clip: ClipCandidate,
    profile: PodcasterProfile,
    llm: Optional[OpenRouterClient],
    visual_bible: Optional[dict[str, Any]] = None,
    force: bool = False,
) -> bool:
    """Populate or regenerate hyper-specific visual_suggestion across every shot of a clip using full context."""
    if not clip.storyboard or not clip.storyboard.shots:
        return False
    shots = clip.storyboard.shots
    needs = any(force or _is_weak_visual_suggestion(sh.visual_suggestion) for sh in shots)
    if not needs:
        return False

    changed = False
    bible = visual_bible or {}
    lang = profile.language or "es"
    llm_map: dict[int, dict[str, str]] = {}

    if llm is not None and (llm.settings.openrouter_api_key or "").strip():
        sys_p = (
            f"Eres Director Visual documental de máxima precisión histórica y técnica.\n"
            + _hyper_specific_visual_rules(lang)
            + "\nPara cada escena, devuelve:\n"
            "- `visual_suggestion`: descripción concreta e hiperespecífica de la imagen en idioma del usuario.\n"
            "- `stock_query`: búsqueda concreta de 2-4 palabras en INGLÉS.\n"
            'Responde JSON estricto: {"shots": [{"index": 0, "visual_suggestion": "...", "stock_query": "..."}]}.'
        )
        title_ctx = (clip.metadata.titles[0] if clip.metadata.titles else clip.original_title) or clip.summary or ""
        batch_sz = 25
        for b_start in range(0, len(shots), batch_sz):
            b_end = min(len(shots), b_start + batch_sz)
            slice_shots = shots[b_start:b_end]
            if not force and all(not _is_weak_visual_suggestion(s.visual_suggestion) for s in slice_shots):
                continue
            pre_ctx = "\n".join(
                f"[prev {i}] {(shots[i].spoken_text or shots[i].reason or '')[:140]}"
                for i in range(max(0, b_start - 2), b_start)
            )
            post_ctx = "\n".join(
                f"[next {i}] {(shots[i].spoken_text or shots[i].reason or '')[:140]}"
                for i in range(b_end, min(len(shots), b_end + 2))
            )
            usr_p = (
                f"Título del vídeo: {title_ctx}\n"
                f"Tema del proyecto: {profile.name} | {bible.get('episode_topic', '')}\n"
                f"Hilo narrativo: {bible.get('narrative_spine', '')}\n"
                f"Estilo visual: {bible.get('visual_style', profile.visual.visual_tone)}\n\n"
                + (f"CONTEXTO PREVIO (solo referencia):\n{pre_ctx}\n\n" if pre_ctx else "")
                + f"ESCENAS DEL LOTE ({b_start}..{b_end - 1}):\n"
                + "\n".join(
                    f"[{i}] [{shots[i].start:.1f}s-{shots[i].end:.1f}s] {(shots[i].spoken_text or shots[i].reason or '')[:240]}"
                    for i in range(b_start, b_end)
                )
                + (f"\n\nCONTEXTO SIGUIENTE (solo referencia):\n{post_ctx}" if post_ctx else "")
            )
            try:
                resp = llm.chat_json("fast", sys_p, usr_p, temperature=0.15, max_tokens=4096)
                for pos, row in enumerate(resp.get("shots") or resp.get("items") or []):
                    if isinstance(row, dict):
                        try:
                            r_idx = int(row.get("index", b_start + pos))
                        except Exception:
                            r_idx = b_start + pos
                        llm_map[r_idx] = {
                            "visual_suggestion": str(row.get("visual_suggestion") or "").strip(),
                            "stock_query": str(row.get("stock_query") or "").strip(),
                        }
            except Exception:
                continue

    for i, sh in enumerate(shots):
        cur = (sh.visual_suggestion or "").strip()
        should_update = force or _is_weak_visual_suggestion(cur)
        if not should_update:
            continue
        info = llm_map.get(i, {})
        new_sugg = info.get("visual_suggestion") or _fallback_visual_suggestion(
            sh.spoken_text or sh.reason, info.get("stock_query") or sh.stock_query, lang
        )
        if new_sugg and new_sugg != cur:
            sh.visual_suggestion = new_sugg[:180]
            changed = True
        if info.get("stock_query") and (not sh.stock_query or sh.stock_query == "cinematic atmospheric scene"):
            sh.stock_query = info["stock_query"][:100]
            changed = True

    return changed


def generate_storyboard(
    clip: ClipCandidate,
    profile: PodcasterProfile,
    episode_images: list[CustomImage],
    llm: OpenRouterClient,
    visual_bible: Optional[dict[str, Any]] = None,
    allowed_providers: Optional[list[str]] = None,
    editorial_brief: Optional[Any] = None,
) -> StoryboardPlan:
    """Ask OPENROUTER_MODEL_FAST to build a cohesive, organic StoryboardPlan aligned with Visual Bible & user focus."""
    duration = clip.edl.edited_duration if clip.edl else max(1.0, clip.orig_end - clip.orig_start)
    active_provs = set(
        allowed_providers
        if allowed_providers is not None
        else (profile.visual.allowed_media_providers or list(DEFAULT_MEDIA_PROVIDERS))
    )
    allow_custom = "custom_images" in active_provs
    allow_stock = bool(active_provs & {"pexels", "pixabay"})
    allow_archive_provs = bool(active_provs & {"wikimedia_commons", "internet_archive"})

    all_images = [*profile.custom_images, *episode_images] if allow_custom else []
    image_lookup = {img.id: img for img in all_images}

    story_images = [img for img in all_images if img.display_mode not in ("watermark", "outro_cta")]
    outro_images = [img for img in all_images if img.display_mode == "outro_cta"]
    outro_img = outro_images[0] if outro_images else None

    is_short = clip.clip_type.startswith("short")
    raw_min = profile.visual.short_cut_min_sec if is_short else profile.visual.long_cut_min_sec
    pace_min = max(1.2, min(raw_min, 5.0)) if is_short else max(2.5, raw_min)
    pace_max = profile.visual.short_cut_max_sec if is_short else profile.visual.long_cut_max_sec
    pace_max = max(pace_min + 0.8, pace_max)
    use_dynamic_pacing = bool(getattr(profile.visual, "dynamic_narrative_pacing", True))
    if use_dynamic_pacing and clip.mapped_words:
        chunks = _segment_narrative_visual_beats(
            clip.mapped_words,
            visual_bible=visual_bible,
            is_short=is_short,
            preset=str(getattr(profile.visual, "visual_pace_preset", "fast") or "fast"),
            pace_min=pace_min,
            pace_max=pace_max,
        )
    else:
        chunks = _group_words_timed_chunks(
            clip.mapped_words,
            chunk_sec=(pace_min + pace_max) * 0.5,
        )
    max_shots = max(len(chunks) + 4, int(duration / max(1.6, pace_min)) + 4) if is_short else max(len(chunks) + 4, int(duration / max(2.5, pace_min)) + 5)
    if not chunks:
        chunks = [{"start": 0.0, "end": round(duration, 2), "text": clip.summary or "Narración principal", "pacing_tier": "medium", "beat_intent": "explanation", "key_entities": [], "transition_style": "cut"}]

    bible = visual_bible or {}
    fallback_query = str(bible.get("fallback_query") or "cinematic atmospheric light")
    visual_mood = str(bible.get("visual_mood") or "").strip()
    user_focus_directive = str(bible.get("user_focus_directive") or "").strip()
    if editorial_brief is not None:
        bf_focus = str(getattr(editorial_brief, "user_prompt", "") or getattr(editorial_brief, "focus_prompt", "") or "").strip()
        bf_preset = str(getattr(editorial_brief, "preset", "auto_default") or "auto_default").strip()
        if bf_focus:
            user_focus_directive = bf_focus
        if not visual_mood and hasattr(editorial_brief, "format_visual_mood_hint"):
            visual_mood = str(editorial_brief.format_visual_mood_hint() or "").strip()
        elif not visual_mood and bf_preset == "humor_jokes":
            visual_mood = "comedia expresiva, situaciones cotidianas luminosas, reacciones dinámicas (NO documental solemne)"
        elif not visual_mood and bf_preset == "educational_insights":
            visual_mood = "divulgación moderna clara, demostraciones tangibles y gráficos o escenas didácticas"
    allow_archive = bool(
        allow_archive_provs
        and (
            (profile.visual.enable_public_domain_archives and bible.get("prefer_historical_archive"))
            or not allow_stock
        )
    )

    img_manifest_lines = [
        f"- id='{img.id}' | título='{img.title}' | prioridad={img.priority} | "
        f"modo={img.display_mode} | cuándo usar: {img.usage_instructions or 'cuando encaje temáticamente'}"
        for img in story_images
    ]
    img_manifest = "\n".join(img_manifest_lines) if img_manifest_lines else "Ninguna imagen de historia disponible."

    forbidden = list(profile.visual.forbidden_stock_keywords) + list(bible.get("forbidden_anachronisms") or [])
    forbidden_str = ", ".join(dict.fromkeys(str(x) for x in forbidden if x)) or "ninguna"

    if allow_archive and not allow_stock:
        archive_rule = (
            "- Los proveedores de stock general están desactivados: usa 'archive_media' (o 'custom_image' / tarjetas) para todos los planos externos."
        )
    elif allow_archive:
        archive_rule = (
            "- En temas históricos, PRIORIZA 'archive_media' (hasta 50-55% de los planos) siempre que la voz nombre "
            "aviones históricos, vehículos, máquinas, ubicaciones o personas reales de la época (evita usar stock moderno en esos planos)."
        )
    else:
        archive_rule = "- Usa 'stock_video' principalmente (>= 75% de los planos) y 'stock_photo' solo puntualmente."
    card_instruction = (
        "En vídeos medios/largos, intercala cada 60-90s una 'title_card' o 'quote_card' (4s) para evitar fatiga visual."
        if not is_short
        else "En Shorts evita tarjetas intermedias lentas y mantén fluidez orgánica en vídeo."
    )
    mood_line = f"Tono y estética visual del clip: {visual_mood or 'acorde al contenido real del podcast'}\n"
    if user_focus_directive:
        mood_line += f"Enfoque editorial pedido por el usuario (ADAPTA las búsquedas visuales a este tono): {user_focus_directive}\n"

    sys_prompt = (
        "Eres Director de Fotografía y Montador Visual de alta retención. "
        "Generas un storyboard continuo en JSON con clave 'shots' cubriendo exactamente desde 0.0 hasta la duración total "
        "SIN huecos, respetando fielmente el tono visual pedido (comedia/humor, entrevista, técnica, historia o documental) "
        "y abriendo los primeros 8-10 segundos con movimiento real ('stock_video', 'custom_image' o 'archive_media'), nunca con una sucesión de fotos estáticas genéricas."
    )
    usr_prompt = (
        f"Duración exacta del audio editado: {duration:.2f} segundos.\n"
        f"Formato: {clip.aspect_ratio} | Tipo: {clip.clip_type}\n"
        f"{mood_line}"
        f"BIBLIA VISUAL DEL EPISODIO:\n{json.dumps(bible, ensure_ascii=False)}\n"
        + (
            "RITMO NARRATIVO DINÁMICO OBLIGATORIO (NO ritmo uniforme de PowerPoint):\n"
            "- Alterna cortes RÁPIDOS (1.3-3.0s, `pacing_tier='fast'`) cuando la voz nombra modelos/entidades concretas, comparaciones o datos clave, "
            "con planos SOSTENIDOS/LENTOS (5.0-11.0s, `pacing_tier='slow'`) cuando desarrolla reflexiones o explicaciones continuas sin cambiar de tema.\n"
            "- Respeta los tiempos sugeridos de los tramos del guion; cambia SIEMPRE en pausas o giros narrativos.\n"
            if use_dynamic_pacing
            else f"Ritmo orgánico de cambio de plano: cada {pace_min:.1f}s a {pace_max:.1f}s (cambia en pausas o cambios de idea; MÁXIMO {max_shots} planos en total).\n"
        )
        + f"MÁXIMO {max_shots} planos en total.\n"
        f"Elementos PROHIBIDOS / ANACRONISMOS: {forbidden_str}\n"
        f"{card_instruction}\n\n"
        f"IMÁGENES PROPIAS DEL USUARIO (PRIORÍZALAS SIEMPRE QUE COINCIDA EL TEXTO):\n{img_manifest}\n\n"
        "REGLAS CRÍTICAS PARA QUERIES Y ARCO VISUAL:\n"
        "- ARRANQUE DINÁMICO (PRIMEROS 8-10s): Para `start < 10.0s`, usa SIEMPRE 'stock_video', 'custom_image' o 'archive_media' con movimiento. PROHIBIDO abrir los primeros 8s con una racha de 'stock_photo' estáticas.\n"
        "- Escribe `stock_query` SIEMPRE en INGLÉS, MUY CONCRETA Y CORTA (2 a 4 palabras) sobre ESCENAS REALES FILMABLES o DOCUMENTOS/FOTOS EXISTENTES "
        "acordes al ámbito, tono y época de ESTE clip.\n"
        "- PROHIBIDO describir escenas ficticias rebuscadas o palabras inventadas/mal transcritas en las búsquedas.\n"
        "- PROHIBIDO repetir la misma `stock_query` en dos planos consecutivos: alterna planos generales, planos detalle, entorno, personas u objetos relevantes.\n"
        "- PROHIBIDO pedir conceptos abstractos vacíos ('concept of choice', 'abstract ideas') si existe una escena o lugar concreto acorde al episodio.\n"
        "- PROHIBIDO ilustrar frases hechas, modismos o metáforas de forma literal: ilustra siempre el tema real del discurso según el contexto del episodio.\n"
        f"{archive_rule}\n"
        "- Cada shot debe cubrir de forma contigua el intervalo anterior (sin dejar segundos vacíos entre shots).\n"
        + _hyper_specific_visual_rules(profile.language)
        + "\n- Campos por shot: start (float), end (float), source_type ('custom_image'|'stock_video'|'stock_photo'|'archive_media'|'title_card'|'quote_card'), "
        "custom_image_id (si aplica), stock_query (2-4 palabras concretas en inglés), "
        "contextual_broll_query (2-4 palabras en inglés de escena neutra/ambiental 100% coherente con la época y el audio por si falla la principal), "
        "pacing_tier ('fast'|'medium'|'slow'), beat_intent ('entity_reveal'|'comparison'|'data_point'|'explanation'|'reflection'), "
        "transition_style ('cut'|'crossfade'), visual_suggestion (sugerencia hiperespecífica en idioma del usuario), card_title (si tarjeta), reason (qué dice la voz en ese instante).\n\n"
        "GUION EDITADO CON TIEMPOS:\n"
        + "\n".join(
            f"[{c['start']:.2f}s - {c['end']:.2f}s | {c.get('pacing_tier', 'medium')}] {c['text']}"
            for c in chunks[:180]
        )
    )

    parsed_shots: list[StoryboardShot] = []
    archive_count = 0
    max_archive = len(chunks) + 10 if (allow_archive and not allow_stock) else max(2, int(len(chunks) * 0.55))

    def _parse_shot_rows(raw_rows: list[Any], start_idx: int) -> None:
        nonlocal archive_count
        for offset, item in enumerate(raw_rows):
            if not isinstance(item, dict):
                continue
            idx = start_idx + offset + 1
            stype = str(item.get("source_type", "stock_video")).strip()
            if stype not in {"custom_image", "stock_video", "stock_photo", "archive_media", "title_card", "quote_card"}:
                stype = "stock_video"
            if stype == "archive_media":
                if not allow_archive or archive_count >= max_archive:
                    stype = "stock_video" if allow_stock else ("custom_image" if story_images else "title_card")
                else:
                    archive_count += 1
            elif stype in {"stock_video", "stock_photo"} and not allow_stock:
                if allow_archive:
                    stype = "archive_media"
                    archive_count += 1
                elif story_images:
                    stype = "custom_image"
                else:
                    stype = "title_card"

            cid = item.get("custom_image_id")
            c_img = image_lookup.get(str(cid)) if cid else None
            if stype == "custom_image" and c_img is None:
                if story_images and not allow_stock and not allow_archive:
                    c_img = story_images[(idx - 1) % len(story_images)]
                else:
                    stype = "stock_video" if allow_stock else ("archive_media" if allow_archive else "title_card")

            s_t = float(item.get("start", 0.0))
            e_t = float(item.get("end", 0.0))
            if s_t < 8.0 and stype == "stock_photo" and allow_stock and not bible.get("prefer_historical_archive"):
                stype = "stock_video"

            query = str(item.get("stock_query") or "").strip()
            if stype in {"stock_video", "stock_photo", "archive_media"} and not query:
                query = fallback_query

            spoken_ctx = _extract_spoken_context_for_shot(clip.mapped_words, s_t, e_t, str(item.get("reason") or ""))
            v_sugg = str(item.get("visual_suggestion") or "").strip() or _fallback_visual_suggestion(
                spoken_ctx, query, profile.language
            )
            r_status: ShotReviewStatus = "green" if stype in ("custom_image", "title_card", "quote_card") else "yellow"
            r_note = (
                "Imagen propia del proyecto"
                if stype == "custom_image"
                else ("Tarjeta visual" if stype in ("title_card", "quote_card") else "")
            )
            dur_sh = max(0.1, e_t - s_t)
            raw_tier = str(item.get("pacing_tier") or "").strip().lower()
            p_tier = raw_tier if raw_tier in ("fast", "medium", "slow") else (
                "fast" if dur_sh <= 3.0 else ("slow" if dur_sh >= 5.0 else "medium")
            )
            b_intent = str(item.get("beat_intent") or "").strip()[:40] or (
                "reflection" if p_tier == "slow" else "explanation"
            )
            tr_style = str(item.get("transition_style") or "").strip().lower()
            if tr_style not in ("cut", "crossfade"):
                tr_style = "crossfade" if p_tier == "slow" else "cut"
            k_ents = _extract_visual_entities(spoken_ctx, bible)[:6]
            parsed_shots.append(
                StoryboardShot(
                    id=f"shot_{idx:02d}",
                    start=s_t,
                    end=e_t,
                    source_type=stype,  # type: ignore[arg-type]
                    custom_image_id=c_img.id if c_img else None,
                    custom_image_filename=c_img.filename if c_img else None,
                    display_mode=c_img.display_mode if c_img else "fullscreen_zoom",
                    stock_query=query,
                    contextual_broll_query=str(item.get("contextual_broll_query") or "").strip()[:100],
                    card_title=str(item.get("card_title") or "").strip(),
                    card_subtitle=str(item.get("card_subtitle") or "").strip(),
                    reason=spoken_ctx[:180],
                    spoken_text=spoken_ctx[:320],
                    visual_suggestion=v_sugg[:160],
                    review_status=r_status,
                    review_note=r_note,
                    pacing_tier=p_tier,  # type: ignore[arg-type]
                    beat_intent=b_intent,
                    key_entities=k_ents,
                    transition_style=tr_style,
                )
            )

    try:
        if len(chunks) <= 30:
            resp = llm.chat_json("fast", sys_prompt, usr_prompt, temperature=0.22, max_tokens=8192)
            raw_shots = resp.get("shots") or resp.get("items") or []
            _parse_shot_rows(raw_shots, 0)
        else:
            batch_sz = 25
            base_header = usr_prompt.split("GUION EDITADO CON TIEMPOS:", 1)[0]
            for b_start in range(0, len(chunks), batch_sz):
                b_end = min(len(chunks), b_start + batch_sz)
                b_slice = chunks[b_start:b_end]
                slice_start = float(b_slice[0]["start"]) if b_start > 0 else 0.0
                slice_end = round(duration, 2) if b_end >= len(chunks) else float(chunks[b_end]["start"])
                b_prompt = (
                    base_header
                    + f"INTERVALO EXACTO DE ESTE LOTE: {slice_start:.2f}s a {slice_end:.2f}s (cúbrelo sin huecos).\n"
                    + "GUION EDITADO CON TIEMPOS:\n"
                    + "\n".join(f"[{c['start']:.2f}s - {c['end']:.2f}s] {c['text']}" for c in b_slice)
                )
                try:
                    resp = llm.chat_json("fast", sys_prompt, b_prompt, temperature=0.22, max_tokens=4096)
                    raw_shots = resp.get("shots") or resp.get("items") or []
                    _parse_shot_rows(raw_shots, len(parsed_shots))
                except Exception:
                    continue
    except Exception:
        parsed_shots = []

    normalized = _normalize_storyboard_coverage(
        parsed_shots,
        duration=duration,
        aspect_ratio=clip.aspect_ratio,
        words=clip.mapped_words,
        fallback_query=fallback_query,
        min_shot_sec=pace_min,
        outro_image=outro_img,
        cta_title=profile.subtitles.cta_text,
    )
    for sh in normalized:
        if not sh.spoken_text:
            sh.spoken_text = _extract_spoken_context_for_shot(
                clip.mapped_words, sh.start, sh.end, sh.reason or clip.summary or ""
            )[:320]
        if not sh.visual_suggestion:
            sh.visual_suggestion = _fallback_visual_suggestion(sh.spoken_text, sh.stock_query, profile.language)[:160]
    return StoryboardPlan(
        clip_id=clip.id,
        aspect_ratio=clip.aspect_ratio,
        duration=round(duration, 2),
        shots=normalized,
    )


def build_manual_storyboard(
    clip: ClipCandidate,
    profile: PodcasterProfile,
    llm: Optional[OpenRouterClient] = None,
    visual_bible: Optional[dict[str, Any]] = None,
    empty_note: str = "Falta imagen (modo manual)",
) -> StoryboardPlan:
    """Create contiguous scene slots in red/manual_empty state with suggested stock queries for fast Review Inbox filling."""
    duration = clip.edl.edited_duration if clip.edl else max(1.0, clip.orig_end - clip.orig_start)
    is_vertical = clip.aspect_ratio == "9:16"
    pace_min = max(1.2 if is_vertical else 2.5, profile.visual.short_cut_min_sec if is_vertical else profile.visual.long_cut_min_sec)
    pace_max = max(pace_min + 0.8, profile.visual.short_cut_max_sec if is_vertical else profile.visual.long_cut_max_sec)
    if bool(getattr(profile.visual, "dynamic_narrative_pacing", True)) and clip.mapped_words:
        chunks = _segment_narrative_visual_beats(
            clip.mapped_words,
            visual_bible=visual_bible,
            is_short=is_vertical,
            preset=str(getattr(profile.visual, "visual_pace_preset", "fast") or "fast"),
            pace_min=pace_min,
            pace_max=pace_max,
        )
    else:
        chunks = _group_words_timed_chunks(clip.mapped_words, chunk_sec=(pace_min + pace_max) * 0.5)
    if not chunks:
        chunks = [{"start": 0.0, "end": round(duration, 2), "text": clip.summary or "Narración principal", "pacing_tier": "medium", "beat_intent": "explanation", "key_entities": [], "transition_style": "cut"}]

    bible = visual_bible or {}
    fallback_query = str(bible.get("fallback_query") or "cinematic atmospheric scene")
    suggested_queries: list[str] = [""] * len(chunks)
    suggested_labels: list[str] = [""] * len(chunks)
    if llm is not None and chunks:
        sys_p = (
            "Eres Director Visual documental de máxima precisión histórica y técnica.\n"
            + _hyper_specific_visual_rules(profile.language)
            + "\nPara cada frase del guion devuelve: 1) `index` exacto, 2) `query` corta en INGLÉS (2-4 palabras filmables) y "
            "3) `suggestion` concreta e hiperespecífica.\n"
            'Responde JSON: {"items": [{"index": 0, "query": "...", "suggestion": "..."}]}.'
        )
        title_ctx = (clip.metadata.titles[0] if clip.metadata.titles else clip.original_title) or clip.summary or ""
        batch_sz = 25
        for b_start in range(0, len(chunks), batch_sz):
            b_end = min(len(chunks), b_start + batch_sz)
            usr_p = (
                f"Título: {title_ctx} | Tema: {bible.get('episode_topic', '')} | Estilo: {bible.get('visual_style', profile.visual.visual_tone)}\n"
                f"Frases del lote ({b_start}..{b_end - 1}) en orden:\n"
                + "\n".join(f"[{i}] {chunks[i]['text'][:240]}" for i in range(b_start, b_end))
            )
            try:
                resp = llm.chat_json("fast", sys_p, usr_p, temperature=0.15, max_tokens=4096)
                raw_items = resp.get("items") or resp.get("shots") or []
                if isinstance(raw_items, list) and raw_items:
                    for pos, it in enumerate(raw_items):
                        if isinstance(it, dict):
                            try:
                                r_i = int(it.get("index", b_start + pos))
                            except Exception:
                                r_i = b_start + pos
                            if 0 <= r_i < len(chunks):
                                suggested_queries[r_i] = str(it.get("query") or "").strip()
                                suggested_labels[r_i] = str(it.get("suggestion") or "").strip()
                else:
                    raw_q = resp.get("queries") or []
                    if isinstance(raw_q, list):
                        for pos, qv in enumerate(raw_q):
                            if b_start + pos < len(chunks):
                                suggested_queries[b_start + pos] = str(qv).strip()
            except Exception:
                continue

    raw_shots: list[StoryboardShot] = []
    for idx, ch in enumerate(chunks):
        q = suggested_queries[idx] if idx < len(suggested_queries) and suggested_queries[idx] else fallback_query
        spoken = str(ch.get("text") or "").strip()
        v_sugg = (
            suggested_labels[idx]
            if idx < len(suggested_labels) and suggested_labels[idx]
            else _fallback_visual_suggestion(spoken, q, profile.language)
        )
        raw_shots.append(
            StoryboardShot(
                id=f"shot_{idx + 1:02d}",
                start=float(ch["start"]),
                end=float(ch["end"]),
                source_type="manual_empty",
                stock_query=q,
                reason=spoken[:180],
                spoken_text=spoken[:320],
                visual_suggestion=v_sugg[:160],
                review_status="red",
                review_note=empty_note,
                pacing_tier=ch.get("pacing_tier", "medium"),  # type: ignore[arg-type]
                beat_intent=str(ch.get("beat_intent") or "explanation"),
                key_entities=list(ch.get("key_entities") or _extract_visual_entities(spoken, bible)[:6]),
                transition_style=str(ch.get("transition_style") or "cut"),
            )
        )

    normalized = _normalize_storyboard_coverage(
        raw_shots,
        duration=duration,
        aspect_ratio=clip.aspect_ratio,
        words=clip.mapped_words,
        fallback_query=fallback_query,
        min_shot_sec=max(2.5, pace_min * 0.75),
    )
    for sh in normalized:
        sh.source_type = "manual_empty"
        sh.review_status = "red"
        sh.review_note = empty_note
        sh.spoken_text = _extract_spoken_context_for_shot(
            clip.mapped_words, sh.start, sh.end, sh.spoken_text or sh.reason or clip.summary or ""
        )[:320]
        if not sh.visual_suggestion:
            sh.visual_suggestion = _fallback_visual_suggestion(sh.spoken_text, sh.stock_query, profile.language)[:160]
        if not sh.reason:
            sh.reason = sh.spoken_text[:180]
    return StoryboardPlan(
        clip_id=clip.id,
        aspect_ratio=clip.aspect_ratio,
        duration=round(duration, 2),
        shots=normalized,
    )


def _lexical_match_catalog(
    spoken_text: str,
    catalog: list[dict[str, Any]],
    glossary: Optional[dict[str, str]] = None,
) -> tuple[list[str], list[str]]:
    """Deterministic entity/folder/technical-code backup matcher across the user's catalog."""
    raw = str(spoken_text or "")
    for k, v in (glossary or {}).items():
        if k and v and k.lower() in raw.lower():
            raw += f" {v}"
    norm_txt = _strip_accents(raw).lower()
    spoken_codes = set(extract_technical_identifiers(norm_txt))
    spoken_tokens = _content_tokens(norm_txt)
    if not spoken_codes and not spoken_tokens:
        return [], []

    exact_scores: list[tuple[float, str]] = []
    thematic_scores: list[tuple[float, str]] = []
    for p in catalog:
        pid = str(p.get("photo_id") or "")
        if not pid:
            continue
        folder_title_blob = _strip_accents(
            f"{p.get('folder_context', '')} {p.get('title', '')} {p.get('filename', '')} {p.get('canonical_subject', '')}"
        ).lower()
        full_blob = _strip_accents(
            f"{folder_title_blob} {p.get('visual_description', '')} {p.get('usage_instructions', '')}"
        ).lower()
        cat_codes = set(extract_technical_identifiers(folder_title_blob)) | set(p.get("technical_ids") or [])
        code_hits = spoken_codes & cat_codes
        if code_hits:
            score = float(len(code_hits) * 12)
            # Bonus if folder or title tokens also match
            ft_overlap = spoken_tokens & _content_tokens(folder_title_blob)
            score += float(len(ft_overlap) * 3)
            if p.get("safe_as_general_broll", True) and str(p.get("shot_kind") or "").lower() != "diagram":
                score += 0.5
            exact_scores.append((score, pid))
            continue

        c_tokens = _content_tokens(full_blob)
        overlap = spoken_tokens & c_tokens
        if overlap:
            ft_bonus = len(spoken_tokens & _content_tokens(folder_title_blob)) * 0.4
            sc = (len(overlap) / max(1.0, len(c_tokens) ** 0.5)) + ft_bonus
            if len(overlap) >= 2 or sc >= 0.95 or (c_tokens and c_tokens.issubset(spoken_tokens)):
                exact_scores.append((sc + len(overlap), pid))
            elif sc >= 0.45:
                thematic_scores.append((sc, pid))

    exact_scores.sort(reverse=True)
    thematic_scores.sort(reverse=True)
    exact_ids = [pid for sc, pid in exact_scores if sc >= max(1.0, exact_scores[0][0] * 0.7)] if exact_scores else []
    them_ids = [pid for sc, pid in thematic_scores[:6] if pid not in exact_ids]
    return exact_ids, them_ids


def _call_chat_json(
    llm: OpenRouterClient,
    role: str,
    sys_p: str,
    usr_p: str,
    *,
    temperature: float = 0.15,
    max_tokens: int = 4096,
    stage: str = "",
    reasoning_budget: Optional[int] = None,
) -> dict[str, Any]:
    """Call llm.chat_json with optional reasoning_budget while staying compatible with test mocks."""
    try:
        return llm.chat_json(
            role,  # type: ignore[arg-type]
            sys_p,
            usr_p,
            temperature=temperature,
            max_tokens=max_tokens,
            stage=stage,
            reasoning_budget=reasoning_budget,
        )
    except TypeError:
        try:
            return llm.chat_json(
                role,  # type: ignore[arg-type]
                sys_p,
                usr_p,
                temperature=temperature,
                max_tokens=max_tokens,
                stage=stage,
            )
        except TypeError:
            return llm.chat_json(role, sys_p, usr_p, temperature=temperature, max_tokens=max_tokens)  # type: ignore[arg-type]


def _build_ai_decision_fields(
    *,
    requested_visual: str,
    chosen_photo: Optional[dict[str, Any]],
    tier: str,
    is_repeat: bool = False,
    repeated_from_scene: Optional[int] = None,
    confidence: str = "high",
    rationale: str = "",
    critic_flag: str = "",
    use_contextual_stock: bool = False,
    match_score: Optional[int] = None,
) -> tuple[ShotReviewStatus, str, str, str, str]:
    """Build (review_status, ai_requested_visual, ai_decision_badge, ai_decision_detail, review_note)."""
    req = (requested_visual or "").strip()[:160]
    rat = (rationale or "").strip()[:240]
    pct_suffix = f" ({int(match_score)}%)" if match_score is not None and match_score > 0 else ""

    if chosen_photo is None:
        if use_contextual_stock:
            badge = "Ambiente neutro (modo Mixto)"
            detail = rat or "Sin foto específica en tu carpeta; se asignará un plano ambiental neutro atemporal acorde a la escena."
            note = f"{req} → Stock ambiental · {badge}" if req else badge
            return "yellow", req, badge, detail, note[:240]
        badge = "Sin imagen asignada"
        detail = rat or "No se encontró ninguna foto adecuada en tu carpeta para esta escena."
        note = f"{req} → Sin imagen · {badge}" if req else badge
        return "red", req, badge, detail, note[:240]

    res_title = str(chosen_photo.get("title") or chosen_photo.get("filename") or "Foto").strip()
    conf = (confidence or "high").strip().lower()

    if critic_flag == "flag_filler" or tier == "general":
        status: ShotReviewStatus = "yellow"
        badge = f"Foto de apoyo general{pct_suffix}"
        default_detail = f"Sin foto específica para esta escena; se asignó «{res_title}» como apoyo."
    elif is_repeat:
        status = "yellow"
        from_txt = f" (escena #{repeated_from_scene})" if repeated_from_scene else ""
        badge = f"Foto repetida{from_txt}{pct_suffix}"
        default_detail = f"Todas las fotos específicas ya se habían usado; se reutilizó «{res_title}»{from_txt}."
    elif critic_flag == "flag_low" or tier == "thematic" or conf in ("low", "medium") or (match_score is not None and match_score < 88):
        status = "yellow"
        badge = f"Parecido temático{pct_suffix}"
        default_detail = f"Coincidencia aproximada{pct_suffix} con «{res_title}»; conviene verificar."
    else:
        status = "green"
        badge = f"Coincidencia alta{pct_suffix}"
        default_detail = f"Coincidencia directa verificada{pct_suffix} entre el guion y «{res_title}»."

    detail = rat or default_detail
    note = f"{req} → {res_title} · {badge}" if req else f"{res_title} · {badge}"
    return status, req, badge, detail[:260], note[:240]


def _audit_my_folder_assignments(
    *,
    llm: Optional[OpenRouterClient],
    title_ctx: str,
    bible: dict[str, Any],
    chunks: list[dict[str, Any]],
    catalog: list[dict[str, Any]],
    assigned: list[dict[str, Any]],
    match_by_idx: dict[int, dict[str, Any]],
) -> dict[int, dict[str, Any]]:
    """Stage-2 global editorial critic: catches visual mismatches & unnecessary repeats and swaps to UNUSED photos."""
    if llm is None or not (llm.settings.openrouter_api_key or "").strip() or len(chunks) < 2 or len(catalog) < 2:
        return {}

    photo_by_id = {str(p["photo_id"]): p for p in catalog if p.get("photo_id")}
    used_ids = {
        str(slot["photo"]["photo_id"])
        for slot in assigned
        if slot.get("photo") and slot["photo"].get("photo_id")
    }
    unused_photos = [p for p in catalog if str(p.get("photo_id") or "") not in used_ids]

    scene_lines: list[str] = []
    for idx, ch in enumerate(chunks):
        slot = assigned[idx]
        p = slot.get("photo")
        m_info = match_by_idx.get(idx, {})
        req_v = str(m_info.get("requested_visual") or m_info.get("visual_suggestion") or "")[:90]
        if p is not None:
            p_desc = str(p.get("visual_description") or p.get("canonical_subject") or "")[:100]
            rep_tag = f" [REPETIDA de #{slot.get('repeated_from_scene')}]" if slot.get("is_repeat") else ""
            scene_lines.append(
                f"- idx={idx} | habla='{(ch.get('text') or '')[:150]}' | pedida='{req_v}' | "
                f"asignada='{p['photo_id']}' ({p.get('title', '')} | carpeta='{p.get('folder_context', '')}' | desc='{p_desc}') "
                f"| tier={slot.get('tier')}{rep_tag}"
            )
        else:
            scene_lines.append(
                f"- idx={idx} | habla='{(ch.get('text') or '')[:150]}' | pedida='{req_v}' | asignada=NONE"
            )

    unused_lines = [
        f"- photo_id='{p['photo_id']}' | titulo='{p.get('title', '')}' | carpeta='{p.get('folder_context', '')}' | "
        f"sujeto='{p.get('canonical_subject', '')}' | desc='{(p.get('visual_description') or '')[:110]}' | tipo='{p.get('shot_kind', '')}'"
        for p in unused_photos[:180]
    ]

    sys_p = (
        "Eres Editor Jefe de Documental auditando el montaje final de fotos de un vídeo.\n"
        "Tu misión es detectar ÚNICAMENTE los fallos reales y devolver correcciones precisas con sentido común:\n"
        "1. ERRORES CLAROS DE CONTEXTO: fotos clasificadas como `humor_anecdote` (memes, caricaturas o escenas cómicas literales) puestas en escenas serias donde NO se cuenta esa anécdota; modelos/versiones/bandos/personas claramente equivocados (por ejemplo, mostrar el modelo o versión A cuando se habla explícitamente del modelo o versión B); o fotos de otra época totalmente incompatible.\n"
        "2. REPETICIONES EVITABLES: escenas marcadas `[REPETIDA]` donde existe en `FOTOS SIN USAR` una foto válida y coherente con lo que se dice.\n"
        "3. Para cada escena problemática elige una acción:\n"
        "   - `swap`: cambiar por un `new_photo_id` de `FOTOS SIN USAR` que encaje mejor.\n"
        "   - `flag_low`: si no hay mejor foto sin usar pero tiene cierta relación temática, marcarla para revisión humana.\n"
        "   - `flag_filler`: si la foto asignada contradice lo hablado o actúa como mero relleno incoherente.\n"
        "NO incluyas escenas que ya sean coherentes y válidas.\n"
        'Responde JSON estricto: {"corrections": [{"idx": 0, "action": "swap|flag_low|flag_filler", "new_photo_id": "...|null", "reason": "explicación breve en español"}]}.'
    )
    usr_p = (
        f"Título del vídeo: {title_ctx}\n"
        f"Tema: {bible.get('episode_topic', '')} | Época: {bible.get('era_or_setting', '')}\n\n"
        f"ESCENAS ASIGNADAS ({len(chunks)}):\n" + "\n".join(scene_lines) + "\n\n"
        f"FOTOS SIN USAR DISPONIBLES ({len(unused_photos)}):\n"
        + ("\n".join(unused_lines) if unused_lines else "(ninguna foto sin usar)")
    )
    try:
        resp = _call_chat_json(
            llm,
            "fast",
            sys_p,
            usr_p,
            temperature=0.1,
            max_tokens=4500,
            stage="my_folder_critic",
            reasoning_budget=512,
        )
    except Exception:
        return {}

    raw_corr = resp.get("corrections") or []
    if not isinstance(raw_corr, list):
        return {}

    out: dict[int, dict[str, Any]] = {}
    claimed_new_ids: set[str] = set()
    for item in raw_corr:
        if not isinstance(item, dict):
            continue
        try:
            c_idx = int(item.get("idx"))
        except Exception:
            continue
        if not (0 <= c_idx < len(chunks)):
            continue
        action = str(item.get("action") or "").strip().lower()
        if action not in ("swap", "flag_low", "flag_filler"):
            continue
        reason = str(item.get("reason") or "").strip()[:240]
        new_pid = str(item.get("new_photo_id") or "").strip()
        if action == "swap":
            if new_pid and new_pid in photo_by_id and new_pid not in claimed_new_ids:
                claimed_new_ids.add(new_pid)
                out[c_idx] = {"action": "swap", "photo": photo_by_id[new_pid], "reason": reason}
            else:
                out[c_idx] = {"action": "flag_low", "photo": None, "reason": reason}
        else:
            out[c_idx] = {"action": action, "photo": None, "reason": reason}
    return out


_ANECDOTE_GUARDS: tuple[tuple[tuple[str, ...], tuple[str, ...]], ...] = (
    (("caricatura", "meme", "chiste", "broma", "comico", "cómico", "parodia", "humor"), ("chiste", "broma", "caricatura", "meme", "gracia", "reir", "risa", "parodia", "anecdota")),
)

_NEUTRAL_AMBIENT_POOLS: dict[str, tuple[str, ...]] = {
    "nature_sky": (
        "dramatic dark clouds sky timelapse empty",
        "misty mountain ridge fog dusk empty",
        "golden twilight clouds horizon empty sky",
        "stormy overcast clouds sky moving slow",
        "foggy valley morning mist landscape empty",
        "night stars dark sky clouds slow",
    ),
    "maritime": (
        "dark misty ocean horizon clouds empty",
        "foggy sea waves twilight atmospheric empty",
        "calm dark water reflections mist sunset",
        "stormy ocean mist dramatic sky wide",
    ),
    "historic_stone": (
        "empty misty ancient stone arch shadows",
        "foggy historic alleyway twilight empty rain",
        "dust light shafts dark empty stone hall",
        "aged stone wall shadows warm candlelight blur",
    ),
    "modern_dark": (
        "dark minimal abstract light bokeh blur",
        "soft blue dark studio mist gradient",
        "rain drops dark glass night blur bokeh",
        "minimalist dark shadows light beam abstract",
        "subtle dark atmospheric fog light rays",
    ),
    "general": (
        "dramatic clouds sky timelapse empty",
        "misty landscape horizon dusk empty",
        "dark atmospheric light mist blur",
        "cinematic sunset clouds horizon empty",
        "foggy forest morning mist empty landscape",
        "dark minimal ambient light bokeh blur",
    ),
}


def _is_out_of_context_anecdote_photo(photo: Optional[dict[str, Any]], spoken_text: str) -> bool:
    """Reject humor/anecdote user photos whenever the spoken text does not literally tell that anecdote."""
    if not photo:
        return False
    p_blob = _strip_accents(
        f"{photo.get('filename', '')} {photo.get('title', '')} {photo.get('canonical_subject', '')} {photo.get('visual_description', '')}"
    ).lower()
    s_blob = _strip_accents(spoken_text or "").lower()
    if str(photo.get("shot_kind") or "").lower() == "humor_anecdote":
        if not any(w in s_blob for w in ("chiste", "broma", "meme", "anecdota", "caricatura", "risa", "humor", "curioso")):
            return True
    for photo_keys, spoken_keys in _ANECDOTE_GUARDS:
        if any(pk in p_blob for pk in photo_keys):
            if not any(sk in s_blob for sk in spoken_keys):
                return True
    return False


def _build_neutral_ambient_query(
    visual_bible: Optional[dict[str, Any]],
    idx: int,
    spoken_text: str = "",
    preferred_mood: str = "",
) -> str:
    """Return a strictly neutral, people-free, object-free atmospheric video query matching epoch and tone."""
    pm = (preferred_mood or "").strip().lower()
    if pm in _NEUTRAL_AMBIENT_POOLS:
        pool = _NEUTRAL_AMBIENT_POOLS[pm]
        return pool[idx % len(pool)]
    bible = visual_bible or {}
    blob = _strip_accents(
        f"{bible.get('episode_topic', '')} {bible.get('era_or_setting', '')} {bible.get('visual_style', '')} {spoken_text}"
    ).lower()
    if any(k in blob for k in ("mar", "oceano", "naval", "barco", "flota", "isla", "costa")):
        pool = _NEUTRAL_AMBIENT_POOLS["maritime"]
    elif any(k in blob for k in ("antigu", "medieval", "siglo xix", "siglo xviii", "imperio", "roma", "grecia", "arqueolog", "castillo")):
        pool = _NEUTRAL_AMBIENT_POOLS["historic_stone"]
    elif any(k in blob for k in ("tecnolog", "software", "digital", "datos", "finanz", "empresa", "startup", "codigo", "ciber")):
        pool = _NEUTRAL_AMBIENT_POOLS["modern_dark"]
    elif any(k in blob for k in ("cielo", "nube", "altura", "vuelo", "montana", "guerra", "histori", "militar", "espacio", "tormenta")):
        pool = _NEUTRAL_AMBIENT_POOLS["nature_sky"]
    else:
        pool = _NEUTRAL_AMBIENT_POOLS["general"]
    return pool[idx % len(pool)]


def _format_vision_card_line(p: dict[str, Any], id_field: str = "id") -> str:
    """Render a catalog item's rich Vision Card without exposing level-0 root repository prefixes."""
    pid = str(p.get("photo_id") or p.get("id") or "")
    parts = [f"- {id_field}='{pid}'"]
    subp = str(p.get("relative_subpath") or "").strip()
    if not subp and p.get("folder_context"):
        fc_parts = [x.strip() for x in re.split(r"[/\\]+", str(p["folder_context"])) if x.strip()]
        subp = " / ".join(fc_parts[1:]) if len(fc_parts) >= 2 else str(p["folder_context"])
    if subp:
        parts.append(f"subcarpeta='{subp}'")
    parts.append(f"archivo='{p.get('filename', '')}'")
    if p.get("technical_ids"):
        parts.append(f"codigos=[{','.join(p['technical_ids'][:6])}]")
    ident = str(p.get("identity") or p.get("canonical_subject") or p.get("title") or "").strip()
    if ident:
        parts.append(f"identidad='{ident}'")
    story = str(p.get("visual_story") or p.get("visual_description") or "").strip()
    if story:
        parts.append(f"que_muestra='{story}'")
    if p.get("when_to_use"):
        parts.append(f"cuando_usarla='{p['when_to_use']}'")
    if p.get("visible_tags"):
        parts.append(f"tags=[{','.join(str(t) for t in p['visible_tags'][:6])}]")
    if p.get("shot_kind"):
        parts.append(f"tipo='{p['shot_kind']}'")
    parts.append(f"uso_general={'si' if p.get('safe_as_general_broll', True) else 'no'}")
    if p.get("usage_instructions"):
        parts.append(f"nota='{p['usage_instructions']}'")
    return " | ".join(parts)


def _plan_visual_briefs_from_script(
    *,
    llm: OpenRouterClient,
    profile: PodcasterProfile,
    title_ctx: str,
    bible: dict[str, Any],
    chunks: list[dict[str, Any]],
    episode_glossary: Optional[dict[str, str]] = None,
    mixed_mode: bool = False,
    folder_map_text: str = "",
) -> dict[int, dict[str, Any]]:
    """Phase 2 Specialist (Guionista Visual): reads full script ONLY (zero photo IDs) and defines precise scene briefs."""
    briefs: dict[int, dict[str, Any]] = {}
    if not chunks:
        return briefs

    nouns_str = ", ".join(str(x) for x in (bible.get("proper_nouns") or [])[:20] if x)
    glossary_hint = ", ".join(f"{k}={v}" for k, v in list((episode_glossary or {}).items())[:15])
    mixed_note = (
        "\n- Como está activo el modo Mixto, `contextual_broll_query` debe ser SIEMPRE una escena ambiental neutra (3-5 palabras inglés, sin personas/vehículos/pantallas) acorde a `neutral_mood`."
        if mixed_mode
        else ""
    )
    sys_p = (
        "Eres Guionista Visual documental (Fase de Dirección sobre guion puro). NO ves fotos concretas ni IDs de archivo todavía.\n"
        "Tu única misión es leer los tramos hablados en orden y decidir con máxima precisión qué DEBE verse en cada instante:\n"
        "REGLAS:\n"
        "1. Devuelve un objeto para CADA `index` de `TRAMOS HABLADOS DEL LOTE`.\n"
        "2. Resuelve pronombres o referencias indirectas usando el contexto anterior/siguiente y el hilo narrativo.\n"
        "3. `scene_nature`:\n"
        "   - `concrete_subject`: el tramo menciona una persona, modelo/versión específica, mapa, documento, conflicto, sistema o lugar concreto.\n"
        "   - `general_topic`: habla del tema/protagonista principal en general sin detallar una sub-variante o dato raro.\n"
        "   - `abstract_narration`: reflexión general, crecimiento macroeconómico, cifras de presupuesto, dependencia de proveedores, transición narrativa o advertencia conceptual sin un objeto físico específico en pantalla.\n"
        "4. `resolved_entities`: lista de 0 a 4 nombres/códigos técnicos exactos reales a los que se refiere el tramo.\n"
        "5. `requested_visual`: 5-13 palabras en idioma del proyecto describiendo una escena documental REAL Y FILMABLE. "
        "PROHIBIDO pedir clichés infográficos o de stock imposibles: NO pidas 'gráfico animado', 'gráfico de línea', 'reloj de pared', 'calendario pasando páginas', 'logotipos corporativos', 'presentador mirando a cámara', 'cinta transportadora vacía' ni 'caja negra con sellos'. "
        "Si el tramo habla de cifras abstractas, economía o reflexiones sin sujeto físico claro del archivo, marca `scene_nature: \"abstract_narration\"` y describe una atmósfera documental sobria acorde a la época (NO inventes gráficos ni objetos ajenos); si habla de un sujeto/sistema/mapa que sí encaja con los temas del archivo, pide ver ese sujeto real."
        + mixed_note
        + "\n6. `neutral_mood`: uno de `nature_sky` | `historic_stone` | `maritime` | `modern_dark` | `general`.\n"
        "7. `stock_query` y `contextual_broll_query`: 3-5 palabras en INGLÉS.\n"
        + _hyper_specific_visual_rules(profile.language)
        + '\nResponde JSON estricto: {"shots": [{"index": 0, "scene_nature": "concrete_subject|general_topic|abstract_narration", "resolved_entities": ["..."], "requested_visual": "...", "neutral_mood": "nature_sky|historic_stone|maritime|modern_dark|general", "stock_query": "...", "contextual_broll_query": "..."}]}.'
    )

    batch_sz = len(chunks) if len(chunks) <= 22 else 18
    ranges = [(b_start, min(len(chunks), b_start + batch_sz)) for b_start in range(0, len(chunks), batch_sz)]
    fmap_block = (
        f"MAPA GENERAL DE TEMAS EN LA CARPETA DEL USUARIO (solo referencia orientativa, sin IDs):\n{folder_map_text}\n\n"
        if folder_map_text.strip()
        else ""
    )

    def _run_brief_batch(b_range: tuple[int, int]) -> dict[int, dict[str, Any]]:
        b_start, b_end = b_range
        pre_ctx = "\n".join(f"[prev {i}] {chunks[i]['text'][:150]}" for i in range(max(0, b_start - 3), b_start))
        post_ctx = "\n".join(f"[next {i}] {chunks[i]['text'][:150]}" for i in range(b_end, min(len(chunks), b_end + 3)))
        usr_p = (
            f"Título del vídeo: {title_ctx}\n"
            f"Tema: {bible.get('episode_topic', profile.name)} | Época/entorno: {bible.get('era_or_setting', '')}\n"
            + (f"Hilo narrativo: {bible.get('narrative_spine', '')}\n" if bible.get("narrative_spine") else "")
            + (f"Entidades clave: {nouns_str}\n" if nouns_str else "")
            + (f"Glosario: {glossary_hint}\n" if glossary_hint else "")
            + fmap_block
            + ("\nCONTEXTO PREVIO:\n" + pre_ctx + "\n" if pre_ctx else "")
            + f"\nTRAMOS HABLADOS DEL LOTE ({b_start}..{b_end - 1}):\n"
            + "\n".join(
                f"[{i}] [{chunks[i]['start']:.2f}s-{chunks[i]['end']:.2f}s] {chunks[i]['text'][:240]}"
                for i in range(b_start, b_end)
            )
            + ("\n\nCONTEXTO SIGUIENTE:\n" + post_ctx if post_ctx else "")
        )
        local_out: dict[int, dict[str, Any]] = {}
        try:
            resp = _call_chat_json(
                llm,
                "editorial",
                sys_p,
                usr_p,
                temperature=0.15,
                max_tokens=5000,
                stage="visual_briefs_script",
                reasoning_budget=None,
            )
            raw_s = resp.get("shots") or resp.get("briefs") or resp.get("items") or []
            if isinstance(raw_s, list):
                for pos, row in enumerate(raw_s):
                    if not isinstance(row, dict):
                        continue
                    try:
                        r_idx = int(row.get("index", b_start + pos))
                    except Exception:
                        r_idx = b_start + pos
                    if 0 <= r_idx < len(chunks):
                        local_out[r_idx] = row
        except Exception:
            pass
        return local_out

    if len(ranges) <= 1:
        briefs.update(_run_brief_batch(ranges[0]))
    else:
        with ThreadPoolExecutor(max_workers=min(3, len(ranges))) as pool:
            for part in pool.map(_run_brief_batch, ranges):
                briefs.update(part)
    return briefs


def _classify_shots_against_catalog(
    *,
    llm: OpenRouterClient,
    profile: PodcasterProfile,
    title_ctx: str,
    bible: dict[str, Any],
    chunks: list[dict[str, Any]],
    briefs_by_idx: dict[int, dict[str, Any]],
    catalog: list[dict[str, Any]],
    episode_glossary: Optional[dict[str, str]] = None,
    mixed_mode: bool = False,
) -> dict[int, dict[str, Any]]:
    """Phase 3 Specialist (Clasificador Texto-Puro): matches scene briefs against 2-level catalog shortlists with 0-100% Top-3 ranking."""
    match_by_idx: dict[int, dict[str, Any]] = {}
    if not chunks or not catalog:
        return match_by_idx

    nouns_str = ", ".join(str(x) for x in (bible.get("proper_nouns") or [])[:20] if x)
    sys_p = _build_my_folder_prompt(profile, mixed_mode=mixed_mode)

    batch_sz = len(chunks) if len(chunks) <= 14 else 12
    ranges = [(b_start, min(len(chunks), b_start + batch_sz)) for b_start in range(0, len(chunks), batch_sz)]

    def _run_classify_batch(b_range: tuple[int, int]) -> dict[int, dict[str, Any]]:
        b_start, b_end = b_range
        batch_briefs: list[dict[str, Any]] = []
        for i in range(b_start, b_end):
            br = briefs_by_idx.get(i) or {}
            req_v = str(br.get("requested_visual") or br.get("visual_suggestion") or "").strip()
            ents = br.get("resolved_entities") or chunks[i].get("key_entities") or []
            batch_briefs.append(
                {
                    "text": chunks[i].get("text") or "",
                    "spoken_text": chunks[i].get("text") or "",
                    "visual_suggestion": req_v,
                    "requested_visual": req_v,
                    "key_entities": ents if isinstance(ents, list) else [],
                    "scene_nature": br.get("scene_nature") or "general_topic",
                }
            )

        folder_map_text, shortlist = build_two_level_catalog_shortlist(
            catalog=catalog,
            batch_briefs=batch_briefs,
            episode_glossary=episode_glossary,
            max_items=160,
        )
        manifest_block = (
            f"MAPA GENERAL DE SUBCARPETAS ({len(catalog)} recursos totales):\n{folder_map_text}\n\n"
            f"FICHAS VISUALES CANDIDATAS PARA ESTE LOTE ({len(shortlist)} seleccionadas):\n"
            + "\n".join(_format_vision_card_line(p, id_field="id") for p in shortlist)
        )

        scene_lines: list[str] = []
        for i in range(b_start, b_end):
            br = briefs_by_idx.get(i) or {}
            req_v = str(br.get("requested_visual") or br.get("visual_suggestion") or "").strip()
            nat = str(br.get("scene_nature") or "").strip()
            ents_s = ", ".join(str(x) for x in (br.get("resolved_entities") or chunks[i].get("key_entities") or [])[:5])
            brief_parts = []
            if req_v:
                brief_parts.append(f"pide='{req_v[:130]}'")
            if nat:
                brief_parts.append(f"naturaleza={nat}")
            if ents_s:
                brief_parts.append(f"entidades=[{ents_s}]")
            brief_str = (" | " + " | ".join(brief_parts)) if brief_parts else ""
            scene_lines.append(
                f"[{i}] [{chunks[i]['start']:.2f}s-{chunks[i]['end']:.2f}s] {chunks[i]['text'][:200]}{brief_str}"
            )

        usr_p = (
            f"Título del vídeo: {title_ctx}\n"
            f"Tema: {bible.get('episode_topic', profile.name)} | Época/entorno: {bible.get('era_or_setting', '')}\n"
            + (f"Entidades clave: {nouns_str}\n" if nouns_str else "")
            + f"{manifest_block}\n\n"
            + f"TRAMOS HABLADOS DEL LOTE ({b_start}..{b_end - 1}):\n"
            + "\n".join(scene_lines)
        )
        local_out: dict[int, dict[str, Any]] = {}
        try:
            resp = _call_chat_json(
                llm,
                "editorial",
                sys_p,
                usr_p,
                temperature=0.1,
                max_tokens=5500,
                stage="my_folder_classifier",
                reasoning_budget=None,
            )
            raw_m = resp.get("shots") or resp.get("items") or []
            if isinstance(raw_m, list):
                for m_pos, m_item in enumerate(raw_m):
                    if not isinstance(m_item, dict):
                        continue
                    try:
                        m_idx = int(m_item.get("index", b_start + m_pos))
                    except Exception:
                        m_idx = b_start + m_pos
                    if 0 <= m_idx < len(chunks):
                        br = briefs_by_idx.get(m_idx) or {}
                        merged = {**br, **m_item}
                        if not merged.get("requested_visual") and br.get("requested_visual"):
                            merged["requested_visual"] = br["requested_visual"]
                        if not merged.get("stock_query") and br.get("stock_query"):
                            merged["stock_query"] = br["stock_query"]
                        if not merged.get("contextual_broll_query") and br.get("contextual_broll_query"):
                            merged["contextual_broll_query"] = br["contextual_broll_query"]
                        local_out[m_idx] = merged
        except Exception:
            pass
        return local_out

    if len(ranges) <= 1:
        match_by_idx.update(_run_classify_batch(ranges[0]))
    else:
        with ThreadPoolExecutor(max_workers=min(3, len(ranges))) as pool:
            for part in pool.map(_run_classify_batch, ranges):
                match_by_idx.update(part)
    return match_by_idx


def _build_my_folder_prompt(profile: PodcasterProfile, mixed_mode: bool = False) -> str:
    mixed_clause = (
        "\n8. MODO MIXTO ACTIVO (REGLA CRÍTICA DE HONESTIDAD): Para `naturaleza=abstract_narration` o cuando NINGUNA ficha muestre lo que se pide o habla en el tramo (ej. tu `rationale` dice 'no hay fotos de...', 'ninguna ficha muestra...', 'requiere creación externa'), "
        "PROHIBIDO inflar puntuaciones: devuelve `candidates: []` (o como máximo 1-2 sugerencias suaves puntuadas `35-49`), `exact_photo_ids: []`, `thematic_photo_ids: []`, `matched_photo_id: null`, `confidence: 'none'`, "
        "y pon en `contextual_broll_query` una búsqueda AMBIENTAL NEUTRA de 3-5 palabras en inglés acorde a la época (sin personas, vehículos ni pantallas).\n"
        if mixed_mode
        else ""
    )
    return (
        "Eres Selector Visual especializado en CLASIFICAR y PUNTUAR Fichas Visuales (solo texto, sin ver píxeles).\n"
        "Recibes el MAPA DE SUBCARPETAS, las FICHAS VISUALES CANDIDATAS (ya interpretadas por Archivero Visual con subcarpeta, identidad, qué muestra y cuándo usarla) y los TRAMOS HABLADOS con su `pide`.\n"
        "REGLAS ESTRICTAS:\n"
        "1. DEVUELVE EXACTAMENTE UN OBJETO PARA CADA `index` DE `TRAMOS HABLADOS` DE ESTE LOTE.\n"
        "2. RESPETA SUBCARPETAS Y VERSIONES: Nunca mezcles una subcarpeta/modelo/versión con otra distinta ni metas diagramas (`tipo='diagram'`/`map`) o humor (`humor_anecdote`) fuera de contexto.\n"
        "3. CALIBRACIÓN HONESTA DE `similarity_pct` (0-100, hasta 4 opciones ordenadas de mayor a menor con `reason` breve en español):\n"
        "   - 88-100: RESERVADO EXCLUSIVAMENTE cuando la foto muestra directamente el sujeto/versión/componente/mapa/escena exacta que se nombra o pide. Si tu propia explicación dice que 'no hay' o que falta un elemento clave, NUNCA des >=88.\n"
        "   - 65-87: coincidencia temática o alternativa razonable (mismo universo/tema pero falta detalle exacto).\n"
        "   - 50-64: relación parcial aceptable (útil como alternativa).\n"
        "   - <50 o `candidates: []`: no encaja.\n"
        "4. SENTIDO COMÚN: Si el tramo describe una cualidad real de un sujeto concreto que SÍ existe en las fichas (y no es un chiste ni otro modelo), las fotos reales de ese sujeto son válidas.\n"
        "5. `requested_visual`: conserva o refina la descripción ideal (5-13 palabras en español).\n"
        "6. Incluye también `exact_photo_ids` (>=88%), `thematic_photo_ids` (50-87%), `matched_photo_id` (mejor o null), `confidence` ('high'|'medium'|'low'|'none') y `rationale` (1 frase en español coherente con la puntuación).\n"
        "7. `stock_query` y `contextual_broll_query`: 3-5 palabras en INGLÉS.\n"
        + mixed_clause
        + _hyper_specific_visual_rules(profile.language)
        + '\nResponde JSON estricto: {"shots": [{"index": 0, "requested_visual": "...", "candidates": [{"photo_id": "...", "similarity_pct": 90, "reason": "..."}], "exact_photo_ids": [], "thematic_photo_ids": [], "matched_photo_id": "...|null", "confidence": "high|medium|low|none", "rationale": "...", "stock_query": "...", "contextual_broll_query": "..."}]}.'
    )


def build_my_folder_storyboard(
    clip: ClipCandidate,
    profile: PodcasterProfile,
    episode_images: list[CustomImage],
    photos_folder_path: Optional[str],
    base_dir: Path,
    llm: Optional[OpenRouterClient],
    visual_bible: Optional[dict[str, Any]] = None,
    store: Any = None,
    episode_images_dir: Optional[Path] = None,
    episode_use_counts: Optional[dict[str, int]] = None,
    episode_glossary: Optional[dict[str, str]] = None,
    processing_dir: Optional[Path] = None,
    mixed_mode: bool = False,
) -> StoryboardPlan:
    """Assign user's folder/profile photos per scene with vision indexing, batched context matching, variant rotation, and optional contextual stock fallback."""
    catalog: list[dict[str, Any]] = []
    seen_paths: set[str] = set()

    for ph in scan_user_photos_folder(photos_folder_path, base_dir):
        if ph["abs_path"] not in seen_paths:
            seen_paths.add(ph["abs_path"])
            catalog.append(ph)

    for img in [*profile.custom_images, *episode_images]:
        if img.display_mode in ("watermark", "outro_cta"):
            continue
        resolved: Optional[Path] = None
        if store is not None:
            resolved = store.resolve_custom_image_path(profile.id, img, episode_images_dir)
        if resolved and resolved.exists():
            abs_str = str(resolved.resolve())
            if abs_str not in seen_paths:
                seen_paths.add(abs_str)
                catalog.append(
                    {
                        "photo_id": img.id,
                        "custom_image_id": img.id,
                        "filename": img.filename,
                        "abs_path": abs_str,
                        "folder_chain": ["Mis imágenes"],
                        "folder_context": "Mis imágenes",
                        "title": img.title,
                        "usage_instructions": img.usage_instructions,
                        "display_mode": img.display_mode,
                    }
                )

    if not catalog:
        if mixed_mode:
            # In Mixta mode with an empty folder, leave neutral-ambient stock slots marked for review
            return build_manual_storyboard(
                clip=clip,
                profile=profile,
                llm=llm,
                visual_bible=visual_bible,
                empty_note="Sin fotos en carpeta (modo Mixto)",
            )
        return build_manual_storyboard(
            clip=clip,
            profile=profile,
            llm=llm,
            visual_bible=visual_bible,
            empty_note="Falta imagen (no hay fotos válidas en tu carpeta)",
        )

    duration = clip.edl.edited_duration if clip.edl else max(1.0, clip.orig_end - clip.orig_start)
    is_vertical = clip.aspect_ratio == "9:16"
    pace_min = max(1.2 if is_vertical else 2.5, profile.visual.short_cut_min_sec if is_vertical else profile.visual.long_cut_min_sec)
    pace_max = max(pace_min + 0.8, profile.visual.short_cut_max_sec if is_vertical else profile.visual.long_cut_max_sec)
    if bool(getattr(profile.visual, "dynamic_narrative_pacing", True)) and clip.mapped_words:
        chunks = _segment_narrative_visual_beats(
            clip.mapped_words,
            visual_bible=visual_bible,
            is_short=is_vertical,
            preset=str(getattr(profile.visual, "visual_pace_preset", "fast") or "fast"),
            pace_min=pace_min,
            pace_max=pace_max,
        )
    else:
        chunks = _group_words_timed_chunks(clip.mapped_words, chunk_sec=(pace_min + pace_max) * 0.5)
    if not chunks:
        chunks = [{"start": 0.0, "end": round(duration, 2), "text": clip.summary or "Narración principal", "pacing_tier": "medium", "beat_intent": "explanation", "key_entities": [], "transition_style": "cut"}]

    bible = visual_bible or {}
    fallback_query = str(bible.get("fallback_query") or "cinematic atmospheric scene")
    title_ctx = (clip.metadata.titles[0] if clip.metadata.titles else clip.original_title) or clip.summary or ""

    # Visually index uncached user photos with full video context (3x3 contact sheets), isolated per profile
    enrich_catalog_with_vision(
        catalog=catalog,
        llm=llm,
        visual_bible=bible,
        video_title=title_ctx,
        project_name=profile.name,
        episode_glossary=episode_glossary,
        cache_dir=processing_dir,
        profile_id=profile.id,
    )

    briefs_by_idx: dict[int, dict[str, Any]] = {}
    match_by_idx: dict[int, dict[str, Any]] = {}
    if llm is not None:
        folder_map_text, _ = build_two_level_catalog_shortlist(
            catalog=catalog,
            batch_briefs=[],
            episode_glossary=episode_glossary,
            max_items=160,
        )
        briefs_by_idx = _plan_visual_briefs_from_script(
            llm=llm,
            profile=profile,
            title_ctx=title_ctx,
            bible=bible,
            chunks=chunks,
            episode_glossary=episode_glossary,
            mixed_mode=mixed_mode,
            folder_map_text=folder_map_text,
        )
        for idx, ch in enumerate(chunks):
            br = briefs_by_idx.get(idx) or {}
            if br.get("scene_nature"):
                ch["scene_nature"] = br["scene_nature"]
            if br.get("resolved_entities"):
                ch["resolved_entities"] = br["resolved_entities"]
            if br.get("requested_visual"):
                ch["visual_suggestion"] = br["requested_visual"]
            if br.get("neutral_mood"):
                ch["neutral_mood"] = br["neutral_mood"]

        match_by_idx = _classify_shots_against_catalog(
            llm=llm,
            profile=profile,
            title_ctx=title_ctx,
            bible=bible,
            chunks=chunks,
            briefs_by_idx=briefs_by_idx,
            catalog=catalog,
            episode_glossary=episode_glossary,
            mixed_mode=mixed_mode,
        )

    # Deterministic lexical backup ONLY if LLM is None/unconfigured or omitted an index (never override Classifier's 'none')
    classifier_succeeded = bool(match_by_idx)
    for idx, ch in enumerate(chunks):
        if idx in match_by_idx:
            continue
        lex_exact, lex_them = _lexical_match_catalog(
            f"{ch.get('visual_suggestion') or ''} {ch.get('text') or ''}",
            catalog,
            glossary=episode_glossary,
        )
        if lex_exact or lex_them:
            if classifier_succeeded:
                # Crashed LLM batch recovery stays thematic (yellow) so missing matches don't auto-pass as 90% green
                match_by_idx[idx] = {
                    "exact_photo_ids": [],
                    "thematic_photo_ids": [*lex_exact, *lex_them][:6],
                    "matched_photo_id": (lex_exact or lex_them)[0],
                    "confidence": "medium",
                }
            else:
                match_by_idx[idx] = {
                    "exact_photo_ids": lex_exact,
                    "thematic_photo_ids": lex_them,
                    "matched_photo_id": lex_exact[0] if lex_exact else (lex_them[0] if lex_them else None),
                    "confidence": "high" if lex_exact else "medium",
                }

    use_contextual_stock = mixed_mode or (
        getattr(profile.visual, "folder_missing_fallback", "reuse_folder") == "contextual_stock"
    )
    assigned = assign_photos_with_rotation(
        scene_count=len(chunks),
        catalog=catalog,
        llm_match_by_idx=match_by_idx,
        episode_use_counts=episode_use_counts,
        allow_general_fallback=not use_contextual_stock,
        protagonist_hint=f"{title_ctx} {bible.get('episode_topic', '')}",
        chunks=chunks,
        episode_glossary=episode_glossary,
        green_threshold=88,
    )

    # Phase 2+3+4 (Guionista Visual + Clasificador 2-niveles + Verificador informado)
    # supersede the legacy full-catalog critic when llm is present.
    critic_fixes: dict[int, dict[str, Any]] = {}

    prefer_archive = bool(bible.get("prefer_historical_archive") and profile.visual.enable_public_domain_archives)
    raw_shots: list[StoryboardShot] = []

    for idx, ch in enumerate(chunks):
        spoken = str(ch.get("text") or "").strip()
        m_info = match_by_idx.get(idx, {})
        q = str(m_info.get("stock_query") or fallback_query).strip() or fallback_query
        ctx_q = str(m_info.get("contextual_broll_query") or "").strip()

        slot = assigned[idx]
        chosen_photo = slot["photo"]
        tier = slot["tier"]
        shot_match_score: Optional[int] = slot.get("match_score") if chosen_photo is not None else None
        is_repeat = bool(slot.get("is_repeat", False))
        repeated_from = slot.get("repeated_from_scene")
        confidence = str(m_info.get("confidence") or ("high" if tier == "exact" else "medium"))
        rationale = str(m_info.get("rationale") or "").strip()
        critic_flag = ""

        c_fix = critic_fixes.get(idx)
        if c_fix:
            c_action = c_fix["action"]
            if c_action == "swap" and c_fix.get("photo") is not None:
                chosen_photo = c_fix["photo"]
                tier = "exact"
                shot_match_score = max(78, int(shot_match_score or 78))
                is_repeat = False
                repeated_from = None
                confidence = "high"
                if c_fix.get("reason"):
                    rationale = f"Ajuste editorial: {c_fix['reason']}"
            elif c_action in ("flag_low", "flag_filler"):
                if mixed_mode and c_action == "flag_filler":
                    chosen_photo = None
                    tier = "none"
                    shot_match_score = None
                    is_repeat = False
                    repeated_from = None
                    confidence = "none"
                else:
                    critic_flag = c_action
                if c_fix.get("reason"):
                    rationale = c_fix["reason"]

        if chosen_photo is not None and _is_out_of_context_anecdote_photo(chosen_photo, spoken):
            chosen_photo = None
            tier = "none"
            shot_match_score = None
            is_repeat = False
            repeated_from = None
            confidence = "none"
            rationale = "Foto anecdótica descartada al no narrarse esa anécdota en este tramo."

        v_sugg = str(m_info.get("requested_visual") or m_info.get("visual_suggestion") or "").strip()
        if _is_weak_visual_suggestion(v_sugg):
            if chosen_photo and (chosen_photo.get("visual_description") or chosen_photo.get("canonical_subject")):
                v_sugg = str(chosen_photo.get("visual_description") or chosen_photo.get("canonical_subject") or "").strip()
            else:
                v_sugg = _fallback_visual_suggestion(spoken, q, profile.language)

        r_status, ai_req, ai_badge, ai_detail, r_note = _build_ai_decision_fields(
            requested_visual=v_sugg,
            chosen_photo=chosen_photo,
            tier=tier,
            is_repeat=is_repeat,
            repeated_from_scene=repeated_from,
            confidence=confidence,
            rationale=rationale,
            critic_flag=critic_flag,
            use_contextual_stock=use_contextual_stock,
            match_score=shot_match_score,
        )

        ch_tier = ch.get("pacing_tier", "medium")
        ch_intent = str(ch.get("beat_intent") or "explanation")
        ch_ents = list(ch.get("key_entities") or _extract_visual_entities(spoken, bible)[:6])
        ch_tr = str(ch.get("transition_style") or ("crossfade" if ch_tier == "slow" else "cut"))
        shot_alts = [
            ShotAlternative(**alt)
            for alt in (slot.get("alternatives") or [])[:2]
            if isinstance(alt, dict) and alt.get("abs_path")
        ]
        if chosen_photo is not None:
            raw_shots.append(
                StoryboardShot(
                    id=f"shot_{idx + 1:02d}",
                    start=float(ch["start"]),
                    end=float(ch["end"]),
                    source_type="custom_image",
                    custom_image_id=chosen_photo.get("custom_image_id"),
                    custom_image_filename=chosen_photo["filename"],
                    display_mode=chosen_photo.get("display_mode", "fullscreen_zoom"),
                    stock_query=q,
                    contextual_broll_query=ctx_q,
                    local_media_path=chosen_photo["abs_path"],
                    reason=spoken[:180],
                    spoken_text=spoken[:320],
                    visual_suggestion=v_sugg[:160],
                    review_status=r_status,
                    review_note=r_note,
                    ai_requested_visual=ai_req,
                    ai_decision_badge=ai_badge,
                    ai_decision_detail=ai_detail,
                    match_score=shot_match_score,
                    suggested_alternatives=shot_alts,
                    pacing_tier=ch_tier,  # type: ignore[arg-type]
                    beat_intent=ch_intent,
                    key_entities=ch_ents,
                    transition_style=ch_tr,
                )
            )
        else:
            # Missing match and mixed/contextual_stock enabled: resolve via context-safe ambient stock in Phase 4
            stock_stype = "stock_video" if mixed_mode else ("archive_media" if prefer_archive else "stock_video")
            pref_mood = str(ch.get("neutral_mood") or "").strip()
            ambient_q = _build_neutral_ambient_query(bible, idx, spoken, preferred_mood=pref_mood) if mixed_mode else (ctx_q or q)
            ambient_ctx = _build_neutral_ambient_query(bible, idx + 3, spoken, preferred_mood=pref_mood) if mixed_mode else ctx_q
            if mixed_mode:
                ai_badge = "Ambiente neutro (modo Mixto)"
                ai_detail = (
                    "Sin foto específica en tu carpeta; se asignó stock ambiental neutro "
                    "acorde a la época para revisar."
                )
                r_note = f"{ai_req} → {ai_badge}" if ai_req else ai_badge
            raw_shots.append(
                StoryboardShot(
                    id=f"shot_{idx + 1:02d}",
                    start=float(ch["start"]),
                    end=float(ch["end"]),
                    source_type=stock_stype,  # type: ignore[arg-type]
                    stock_query=ambient_q,
                    contextual_broll_query=ambient_ctx,
                    reason=spoken[:180],
                    spoken_text=spoken[:320],
                    visual_suggestion=v_sugg[:160],
                    review_status="yellow" if mixed_mode else r_status,
                    review_note=r_note,
                    ai_requested_visual=ai_req,
                    ai_decision_badge=ai_badge,
                    ai_decision_detail=ai_detail,
                    suggested_alternatives=shot_alts,
                    pacing_tier=ch_tier,  # type: ignore[arg-type]
                    beat_intent=ch_intent,
                    key_entities=ch_ents,
                    transition_style=ch_tr,
                )
            )

    normalized = _normalize_storyboard_coverage(
        raw_shots,
        duration=duration,
        aspect_ratio=clip.aspect_ratio,
        words=clip.mapped_words,
        fallback_query=fallback_query,
        min_shot_sec=max(2.5, pace_min * 0.75),
    )
    for sh in normalized:
        sh.spoken_text = _extract_spoken_context_for_shot(
            clip.mapped_words, sh.start, sh.end, sh.spoken_text or sh.reason or clip.summary or ""
        )[:320]
        if not sh.visual_suggestion:
            sh.visual_suggestion = _fallback_visual_suggestion(sh.spoken_text, sh.stock_query, profile.language)[:160]
    return StoryboardPlan(
        clip_id=clip.id,
        aspect_ratio=clip.aspect_ratio,
        duration=round(duration, 2),
        shots=normalized,
    )


_CONCEPT_PREFIX_RE = re.compile(
    r"^(?:imagen|foto|fotograf[ií]a|retrato|captura|ilustraci[oó]n|escena|vista|dibujo|image|photo|picture|scene)\s+(?:de|del|de\s+la|de\s+los|de\s+las|sobre|of|about)\s+",
    re.IGNORECASE,
)


def _normalize_shopping_label(raw_label: str) -> str:
    txt = re.sub(r"\s+", " ", (raw_label or "").strip()).strip(".,;:¡!¿?\"'()[]")
    txt = _CONCEPT_PREFIX_RE.sub("", txt).strip()
    if not txt:
        return "Imagen general"
    words = txt.split()
    return " ".join(words[:10])


def build_review_shopping_list(
    jobs: list[JobState],
    include_all: bool = False,
    llm: Optional[OpenRouterClient] = None,
    language: str = "es",
) -> dict[str, Any]:
    """Build a shopping-list of unique visual concepts across awaiting_review videos using max-per-video counts."""
    entries: list[dict[str, Any]] = []
    for job in jobs:
        if job.status != "awaiting_review":
            continue
        for clip in job.clips:
            if not clip.enabled or not clip.storyboard:
                continue
            vkey = f"{job.job_id}::{clip.id}"
            for sh in clip.storyboard.shots:
                if not include_all:
                    is_pending = sh.source_type == "manual_empty" or sh.review_status in ("red", "yellow")
                    if not is_pending:
                        continue
                raw_sugg = (sh.visual_suggestion or "").strip()
                spoken = (sh.spoken_text or sh.reason or "").strip()
                entries.append(
                    {
                        "idx": len(entries),
                        "vkey": vkey,
                        "visual_suggestion": raw_sugg,
                        "spoken_text": spoken,
                        "stock_query": (sh.stock_query or "").strip(),
                    }
                )

    if not entries:
        return {"items": [], "text": "", "total_images_needed": 0}

    llm_labels: dict[int, str] = {}
    if llm is not None and (llm.settings.openrouter_api_key or "").strip():
        sys_p = (
            f"Agrupas sugerencias visuales de vídeos en conceptos exactos en idioma '{language}' para hacer la lista de imágenes a preparar.\n"
            "REGLAS:\n"
            "- Parte estrictamente de `sugerencia` (NO inventes temas genéricos de la transcripción).\n"
            "- CONSERVA modelos exactos, versiones técnicas, variantes, lugares, épocas y personas (NO fusiones versiones distintas como v1 con v2 ni bandos distintos).\n"
            "- Solo asigna el MISMO nombre corto cuando varias sugerencias pidan el mismo sujeto o modelo exacto.\n"
            'Responde JSON estricto: {"items": [{"idx": 0, "label": "Nombre exacto"}]}.'
        )
        usr_p = "ESCENAS:\n" + "\n".join(
            f"[{e['idx']}] sugerencia='{(e['visual_suggestion'] or e['stock_query'])[:140]}'"
            for e in entries[:250]
        )
        try:
            resp = llm.chat_json("fast", sys_p, usr_p, temperature=0.1, max_tokens=4096)
            raw_list = resp.get("items") or []
            if isinstance(raw_list, list):
                for row in raw_list:
                    if isinstance(row, dict) and "idx" in row and row.get("label"):
                        llm_labels[int(row["idx"])] = str(row["label"]).strip()
        except Exception:
            llm_labels = {}

    per_video_counts: dict[str, dict[str, int]] = {}
    display_label_by_key: dict[str, str] = {}
    examples_by_key: dict[str, list[str]] = {}

    for e in entries:
        raw_lbl = llm_labels.get(e["idx"]) or e["visual_suggestion"] or e["stock_query"]
        clean_lbl = _normalize_shopping_label(raw_lbl)
        key = _strip_accents(clean_lbl).lower()
        if key not in display_label_by_key:
            display_label_by_key[key] = clean_lbl
        v_map = per_video_counts.setdefault(e["vkey"], {})
        v_map[key] = v_map.get(key, 0) + 1
        ex_list = examples_by_key.setdefault(key, [])
        sample = e["visual_suggestion"] or e["stock_query"]
        if sample and sample not in ex_list and len(ex_list) < 3:
            ex_list.append(sample[:120])

    # Exact max-per-video aggregation rule:
    # Video A has Topic A (2), Video B has Topic A (3) -> Topic A (3)
    items: list[dict[str, Any]] = []
    for key, disp in display_label_by_key.items():
        counts_per_vid = [vm.get(key, 0) for vm in per_video_counts.values() if vm.get(key, 0) > 0]
        if not counts_per_vid:
            continue
        max_count = max(counts_per_vid)
        items.append(
            {
                "label": disp,
                "count": max_count,
                "videos_count": len(counts_per_vid),
                "examples": examples_by_key.get(key, []),
            }
        )

    items.sort(key=lambda x: (-int(x["count"]), -int(x["videos_count"]), str(x["label"]).lower()))
    text = "\n".join(f"{it['label']} ({it['count']})" for it in items)
    return {
        "items": items,
        "text": text,
        "total_images_needed": sum(int(it["count"]) for it in items),
    }


_STOPWORDS = {
    "imagen", "foto", "escena", "sobre", "para", "como", "cuando", "donde", "desde",
    "esta", "este", "estos", "estas", "todo", "toda", "todos", "todas", "unas", "unos",
    "with", "from", "this", "that", "into", "about", "image", "photo", "shot", "png", "jpg", "jpeg", "webp",
}


def _content_tokens(text: str) -> set[str]:
    norm = _strip_accents((text or "").lower())
    toks = re.findall(r"[a-z0-9]+", norm)
    return {t for t in toks if len(t) >= 3 and not t.isdigit() and t not in _STOPWORDS}


def auto_assign_review_images(
    jobs: list[JobState],
    image_candidates: list[dict[str, Any]],
    llm: Optional[OpenRouterClient] = None,
    overwrite_yellow: bool = False,
    overwrite_green: bool = False,
    clip_ids: Optional[set[str]] = None,
) -> dict[str, Any]:
    """Match uploaded/linked pool images to awaiting_review shots with vision indexing and variant rotation, respecting green shots."""
    if not image_candidates:
        return {"assigned_count": 0, "touched_job_ids": []}

    # Normalize candidates into catalog format with photo_id
    catalog: list[dict[str, Any]] = []
    seen_cids: set[str] = set()
    for c in image_candidates:
        cid = str(c.get("id") or "").strip()
        abs_p = str(c.get("abs_path") or "").strip()
        if not cid or not abs_p or cid in seen_cids:
            continue
        seen_cids.add(cid)
        catalog.append(
            {
                **c,
                "photo_id": cid,
                "folder_context": c.get("folder_context")
                or (" / ".join(c["folder_tree"]) if isinstance(c.get("folder_tree"), list) else ""),
                "folder_chain": c.get("folder_tree") or c.get("folder_chain") or [],
            }
        )
    if not catalog:
        return {"assigned_count": 0, "touched_job_ids": []}

    video_groups: list[dict[str, Any]] = []
    for job in jobs:
        if job.status != "awaiting_review":
            continue
        for clip in job.clips:
            if not clip.enabled or not clip.storyboard:
                continue
            if clip_ids is not None and clip.id not in clip_ids:
                continue
            shots_to_fill: list[tuple[int, StoryboardShot]] = []
            existing_counts: dict[str, int] = {}
            path_to_pid = {}
            for p in catalog:
                try:
                    path_to_pid[str(Path(str(p["abs_path"])).resolve())] = str(p["photo_id"])
                except Exception:
                    path_to_pid[str(p["abs_path"])] = str(p["photo_id"])

            for s_idx, sh in enumerate(clip.storyboard.shots):
                if sh.local_media_path and sh.source_type != "manual_empty":
                    try:
                        rp = str(Path(sh.local_media_path).resolve())
                    except Exception:
                        rp = str(sh.local_media_path)
                    if rp in path_to_pid:
                        pid = path_to_pid[rp]
                        existing_counts[pid] = existing_counts.get(pid, 0) + 1

                if sh.review_status == "green" and sh.source_type != "manual_empty" and not overwrite_green:
                    continue
                is_target = (
                    sh.source_type == "manual_empty"
                    or sh.review_status == "red"
                    or (overwrite_yellow and sh.review_status == "yellow")
                    or (overwrite_green and sh.review_status == "green")
                )
                if is_target:
                    shots_to_fill.append((s_idx, sh))
            if shots_to_fill:
                video_groups.append(
                    {
                        "job": job,
                        "clip": clip,
                        "shots_to_fill": shots_to_fill,
                        "existing_counts": existing_counts,
                    }
                )

    if not video_groups:
        return {"assigned_count": 0, "touched_job_ids": []}

    # Index and match strictly per (profile_id, job) so one project's context never contaminates another
    vision_cache_by_profile: dict[str, list[dict[str, Any]]] = {}
    assigned_count = 0
    touched_job_ids: set[str] = set()
    ep_counts_by_profile: dict[str, dict[str, int]] = {}

    for grp in video_groups:
        job = grp["job"]
        clip = grp["clip"]
        shots_to_fill: list[tuple[int, StoryboardShot]] = grp["shots_to_fill"]
        existing_counts: dict[str, int] = grp["existing_counts"]
        video_title = (clip.metadata.titles[0] if clip.metadata.titles else clip.original_title) or job.episode_name
        prof_key = str(getattr(job, "profile_id", "") or "global")

        if prof_key not in vision_cache_by_profile:
            job_catalog = [dict(item) for item in catalog]
            enrich_catalog_with_vision(
                catalog=job_catalog,
                llm=llm,
                visual_bible=job.visual_bible or {},
                video_title=video_title,
                project_name=job.episode_name,
                episode_glossary=job.episode_glossary or {},
                cache_dir=llm.settings.processing_dir if llm is not None else None,
                profile_id=prof_key,
            )
            vision_cache_by_profile[prof_key] = job_catalog
        job_catalog = vision_cache_by_profile[prof_key]
        cand_by_id = {str(c["photo_id"]): c for c in job_catalog}
        ep_counts = ep_counts_by_profile.setdefault(prof_key, {})

        match_by_local_idx: dict[int, dict[str, Any]] = {}
        if llm is not None and (llm.settings.openrouter_api_key or "").strip():
            sys_p = (
                "Eres Selector Visual documental. Emparejas Fichas Visuales con huecos de escena en revisión usando subcarpeta/archivo/identidad/cuándo-usar y puntuación 0-100%.\n"
                "DEVUELVE UN OBJETO PARA CADA `idx` DE `ESCENAS` DE ESTE LOTE.\n"
                "Para cada hueco devuelve:\n"
                "- `requested_visual`: 5-12 palabras en español describiendo la imagen ideal\n"
                "- `candidates`: hasta 4 opciones ordenadas por `similarity_pct` (0-100; 88-100 exacto, 50-87 alternativo/temático válido, <50 descartar), cada una con `reason` breve\n"
                "- `exact_image_ids`, `thematic_image_ids`, `image_id` principal (o null), `confidence` ('high'|'medium'|'low'|'none'), y `rationale` (1 frase corta en español).\n"
                'Responde JSON: {"matches": [{"idx": 0, "requested_visual": "...", "candidates": [{"photo_id": "...", "similarity_pct": 90, "reason": "..."}], "exact_image_ids": [], "thematic_image_ids": [], "image_id": "...|null", "confidence": "high|medium|low|none", "rationale": "..."}]}.'
            )
            batch_sz = len(shots_to_fill) if len(shots_to_fill) <= 14 else 12
            for b_start in range(0, len(shots_to_fill), batch_sz):
                b_end = min(len(shots_to_fill), b_start + batch_sz)
                batch_briefs = [
                    {
                        "text": sh.spoken_text or sh.reason or "",
                        "requested_visual": sh.ai_requested_visual or sh.visual_suggestion or "",
                        "resolved_entities": list(sh.key_entities or []),
                    }
                    for _, sh in shots_to_fill[b_start:b_end]
                ]
                folder_map_txt, shortlist = build_two_level_catalog_shortlist(
                    job_catalog,
                    batch_briefs,
                    episode_glossary=job.episode_glossary or {},
                    max_items=160,
                )
                imgs_block = "\n".join(_format_vision_card_line(c, id_field="image_id") for c in shortlist)
                shots_txt = "\n".join(
                    f"- idx={local_i} | [{sh.start:.1f}s-{sh.end:.1f}s] sugerencia='{(sh.visual_suggestion or '')[:110]}' | texto='{(sh.spoken_text or sh.reason or '')[:160]}'"
                    for local_i, (_, sh) in list(enumerate(shots_to_fill))[b_start:b_end]
                )
                usr_p = (
                    f"Título del vídeo: {video_title}\n"
                    f"Tema: {(job.visual_bible or {}).get('episode_topic', job.episode_name)}\n"
                    + (f"{folder_map_txt}\n\n" if folder_map_txt else "")
                    + f"FICHAS VISUALES CANDIDATAS ({len(shortlist)} de {len(job_catalog)}):\n{imgs_block}\n\nESCENAS DEL LOTE ({b_start}..{b_end - 1}):\n{shots_txt}"
                )
                try:
                    resp = _call_chat_json(
                        llm,
                        "editorial",
                        sys_p,
                        usr_p,
                        temperature=0.1,
                        max_tokens=6000,
                        stage="review_auto_assign",
                        reasoning_budget=None,
                    )
                    for pos, row in enumerate(resp.get("matches") or []):
                        if not isinstance(row, dict):
                            continue
                        try:
                            r_idx = int(row.get("idx", b_start + pos))
                        except Exception:
                            r_idx = b_start + pos
                        # Compatibility: also support 'key' if a mock returns key-based matches
                        if "key" in row and "idx" not in row:
                            k_str = str(row["key"])
                            for li, (_, s_obj) in enumerate(shots_to_fill):
                                if f"{job.job_id}::{clip.id}::{s_obj.id}" == k_str:
                                    r_idx = li
                                    break
                        ex_ids = [str(x).strip() for x in (row.get("exact_image_ids") or []) if str(x).strip()]
                        th_ids = [str(x).strip() for x in (row.get("thematic_image_ids") or []) if str(x).strip()]
                        main_id = str(row.get("image_id") or "").strip()
                        conf = str(row.get("confidence") or ("high" if main_id else "none")).strip().lower()
                        raw_cands = row.get("candidates") or []
                        norm_cands = []
                        if isinstance(raw_cands, list):
                            for rc in raw_cands:
                                if isinstance(rc, dict) and (rc.get("photo_id") or rc.get("image_id")):
                                    norm_cands.append({
                                        "photo_id": str(rc.get("photo_id") or rc.get("image_id")).strip(),
                                        "similarity_pct": rc.get("similarity_pct", 0),
                                        "reason": rc.get("reason", ""),
                                    })
                        match_by_local_idx[r_idx] = {
                            "candidates": norm_cands,
                            "exact_photo_ids": ex_ids,
                            "thematic_photo_ids": th_ids,
                            "matched_photo_id": main_id,
                            "confidence": conf,
                            "requested_visual": str(row.get("requested_visual") or "").strip(),
                            "rationale": str(row.get("rationale") or "").strip(),
                        }
                except Exception:
                    continue

        # Lexical fallback ONLY if LLM didn't return anything for this scene
        has_llm_key = bool(llm is not None and (llm.settings.openrouter_api_key or "").strip())
        for local_i, (_, sh) in enumerate(shots_to_fill):
            if local_i in match_by_local_idx:
                continue
            lex_ex, lex_th = _lexical_match_catalog(
                f"{sh.visual_suggestion} {sh.spoken_text} {sh.stock_query} {sh.reason}",
                job_catalog,
                glossary=job.episode_glossary or {},
            )
            if lex_ex or lex_th:
                if has_llm_key:
                    match_by_local_idx[local_i] = {
                        "exact_photo_ids": [],
                        "thematic_photo_ids": [*lex_ex, *lex_th][:6],
                        "matched_photo_id": (lex_ex or lex_th)[0],
                        "confidence": "medium",
                    }
                else:
                    match_by_local_idx[local_i] = {
                        "exact_photo_ids": lex_ex,
                        "thematic_photo_ids": lex_th,
                        "matched_photo_id": lex_ex[0] if lex_ex else (lex_th[0] if lex_th else ""),
                        "confidence": "high" if lex_ex else "medium",
                    }

        # Track existing photos by their real storyboard index so adjacent repeats are prevented without blocking non-adjacent shots
        existing_photo_by_pos: dict[int, str] = {}
        for s_pos, s_obj in enumerate(clip.storyboard.shots):
            if s_obj.local_media_path and s_obj.source_type != "manual_empty":
                try:
                    rp = str(Path(s_obj.local_media_path).resolve())
                except Exception:
                    rp = str(s_obj.local_media_path)
                for p in job_catalog:
                    try:
                        if str(Path(str(p["abs_path"])).resolve()) == rp:
                            existing_photo_by_pos[s_pos] = str(p["photo_id"])
                            break
                    except Exception:
                        pass

        chunk_contexts = [
            {
                "spoken_text": sh.spoken_text or sh.reason or "",
                "visual_suggestion": sh.visual_suggestion or "",
                "key_entities": sh.key_entities or [],
            }
            for _, sh in shots_to_fill
        ]
        assigned_slots = assign_photos_with_rotation(
            scene_count=len(shots_to_fill),
            catalog=job_catalog,
            llm_match_by_idx=match_by_local_idx,
            episode_use_counts=ep_counts,
            allow_general_fallback=False,
            initial_clip_counts=existing_counts,
            scene_positions=[s_pos for s_pos, _ in shots_to_fill],
            existing_photo_by_pos=existing_photo_by_pos,
            protagonist_hint=f"{video_title} {(job.visual_bible or {}).get('episode_topic', '')}",
            chunks=chunk_contexts,
            episode_glossary=job.episode_glossary or {},
            green_threshold=88,
        )

        for local_i, (_, sh) in enumerate(shots_to_fill):
            slot = assigned_slots[local_i]
            shot_alts = [
                ShotAlternative(**alt)
                for alt in (slot.get("alternatives") or [])[:2]
                if isinstance(alt, dict) and alt.get("abs_path")
            ]
            chosen = slot["photo"]
            if chosen is None:
                if shot_alts:
                    sh.suggested_alternatives = shot_alts
                    touched_job_ids.add(job.job_id)
                continue
            try:
                abs_resolved = str(Path(str(chosen["abs_path"])).resolve())
            except Exception:
                abs_resolved = str(chosen["abs_path"])

            m_loc = match_by_local_idx.get(local_i, {})
            req_vis = str(m_loc.get("requested_visual") or sh.visual_suggestion or sh.spoken_text or "").strip()
            shot_sc: Optional[int] = slot.get("match_score")
            r_status, ai_req, ai_badge, ai_detail, r_note = _build_ai_decision_fields(
                requested_visual=req_vis,
                chosen_photo=chosen,
                tier=slot["tier"],
                is_repeat=bool(slot.get("is_repeat", False)),
                repeated_from_scene=slot.get("repeated_from_scene"),
                confidence=str(m_loc.get("confidence") or ("high" if slot["tier"] == "exact" else "medium")),
                rationale=str(m_loc.get("rationale") or ""),
                match_score=shot_sc,
            )
            sh.source_type = "custom_image"
            sh.custom_image_id = chosen.get("custom_image_id") or chosen.get("photo_id")
            sh.custom_image_filename = str(chosen.get("filename") or Path(abs_resolved).name)
            sh.display_mode = "fullscreen_zoom"
            sh.local_media_path = abs_resolved
            sh.stock_asset_id = None
            sh.review_status = r_status
            sh.review_note = r_note
            sh.ai_requested_visual = ai_req
            sh.ai_decision_badge = ai_badge
            sh.ai_decision_detail = ai_detail
            sh.match_score = shot_sc
            sh.suggested_alternatives = shot_alts
            assigned_count += 1
            touched_job_ids.add(job.job_id)

    return {
        "assigned_count": assigned_count,
        "touched_job_ids": sorted(touched_job_ids),
    }
