"""Visual catalog indexing (3x3 contact sheets + disk cache) and Fair Rotation & Coverage photo solver."""

from __future__ import annotations

import hashlib
import io
import json
import re
import threading
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Optional

from PIL import Image, ImageDraw, ImageOps

from backend.core.fs_utils import atomic_write_text, read_text_with_retry
from backend.core.image_utils import open_image_normalized
from backend.core.openrouter_client import OpenRouterClient


_CACHE_LOCK = threading.Lock()
_GENERIC_SUBJECTS = {
    "",
    "imagen",
    "foto",
    "escena",
    "general",
    "broll",
    "b-roll",
    "fondo",
    "ambiente",
    "paisaje",
    "desconocido",
    "unknown",
    "none",
    "null",
    "n/a",
}


_BUCKET_FOLDER_NAMES = {
    "varios",
    "misc",
    "miscelanea",
    "otros",
    "other",
    "others",
    "general",
    "sistemas",
    "systems",
    "fotos",
    "imagenes",
    "images",
    "photos",
    "recursos",
    "assets",
    "archivo",
    "archivos",
    "mezcla",
    "mix",
    "extra",
    "extras",
    "todos",
    "all",
    "carpeta",
    "subidas sueltas",
    "mis imagenes",
    "del episodio",
    "carpetas subidas",
}

_GENERIC_STOPWORDS = {
    "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "en", "con", "por", "para",
    "sin", "sobre", "entre", "hacia", "desde", "hasta", "que", "como", "cuando", "donde", "este",
    "esta", "estos", "estas", "ese", "esa", "esos", "esas", "the", "a", "an", "of", "in", "on", "at",
    "to", "for", "with", "by", "from", "and", "or", "foto", "imagen", "image", "photo", "img", "pic",
    "file", "archivo", "carpeta", "folder", "copy", "copia", "edit", "final",
}

_VERSION_QUALIFIER_RE = re.compile(
    r"\b(?:v\s*[-_.]?\s*[0-9]{1,4}(?:[.\-_][0-9a-z]+)*"
    r"|(?:ver|version|rev|mk|mark|serie|series|gen|tipo|type|fase|phase|mod|modelo|model)(?:\s+|[-_.])(?:[0-9]{1,4}(?:[.\-_][0-9a-z]+)*|[a-z]\b|[ivx]{1,4}\b))",
    re.IGNORECASE,
)
_ALNUM_TECH_CODE_RE = re.compile(
    r"\b([a-z]{1,6}[/\-_.][0-9]{1,5}(?:[.\-_][0-9]+|[a-z0-9\-])*|[a-z]{1,3}\s+[0-9]{1,4}(?:[a-z]\b|[.\-_][0-9]+)?|[a-z]{1,6}[0-9]{1,5}[a-z0-9\-]*|[0-9]{1,4}[a-z]{1,4}[0-9]{0,3})\b",
    re.IGNORECASE,
)
_PROTOTYPE_MARKERS = {
    "prototipo", "prototype", "concept", "concepto", "beta", "alpha", "maqueta", "mock", "mockup",
    "esquema", "diagrama", "blueprint", "plano", "despiece", "patente",
}


def _strip_accents_low(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower().strip()


def _normalize_subject_key(raw: str) -> str:
    s = re.sub(r"[^a-z0-9]+", " ", _strip_accents_low(raw)).strip()
    if s in _GENERIC_SUBJECTS or len(s) < 2:
        return ""
    return s


def extract_technical_identifiers(text: str) -> list[str]:
    """Extract normalized alphanumeric model codes, versions, revisions, and distinct technical tokens."""
    low = _strip_accents_low(text or "")
    if not low:
        return []
    found: list[str] = []
    seen: set[str] = set()

    def _add(tok: str) -> None:
        norm = re.sub(r"\s+", "-", re.sub(r"[^a-z0-9]+", "-", tok).strip("-"))
        if len(norm) < 2 or norm.isdigit():
            return
        # Ignore common aspect/resolution noise like 1080p, 4k, 16-9, jpg
        if norm in {"1080p", "720p", "2160p", "4k", "8k", "16-9", "9-16", "jpg", "jpeg", "png", "webp"}:
            return
        if norm not in seen:
            seen.add(norm)
            found.append(norm)

    for m in _ALNUM_TECH_CODE_RE.finditer(low):
        _add(m.group(1))
    for m in _VERSION_QUALIFIER_RE.finditer(low):
        _add(m.group(0))
    return found


def _split_code_root_and_suffix(code: str) -> tuple[str, str]:
    """Split 'x-10b' -> ('x-10', 'b'), 'v2-1' -> ('v', '2-1'), or 'mk-2' -> ('mk', '2') for sub-version conflict detection."""
    m_ver = re.match(r"^(v|ver|version|rev|mk|mark|serie|series|gen|tipo|type|fase|phase|mod|modelo|model)[-_.]?([a-z0-9]+(?:[-_.][a-z0-9]+)*)$", code)
    if m_ver:
        prefix = {"ver": "v", "version": "v", "mark": "mk", "series": "serie", "modelo": "mod", "model": "mod"}.get(m_ver.group(1), m_ver.group(1))
        return prefix, m_ver.group(2)
    m = re.match(r"^([a-z]+-\d+)(?:-?([a-z0-9]+))?$", code)
    if m:
        return m.group(1), (m.group(2) or "")
    m2 = re.match(r"^([a-z]+\d+)([a-z]+)?$", code)
    if m2:
        return m2.group(1), (m2.group(2) or "")
    return code, ""


def _canonical_entity_cluster_key(raw: str) -> str:
    """Normalize variant descriptions of the same model/entity/person while preserving distinct technical codes/versions."""
    s = _normalize_subject_key(raw)
    if not s:
        return ""
    tokens = s.split()
    has_proto = any(t in _PROTOTYPE_MARKERS for t in tokens)

    tech_codes = extract_technical_identifiers(raw or "")
    if tech_codes:
        primary = tech_codes[0]
        if has_proto:
            return f"{primary} prototipo"
        return primary

    filtered = [t for t in tokens if t not in _GENERIC_STOPWORDS and len(t) >= 2]
    if not filtered:
        return ""
    return " ".join(filtered)


def _base_title_cluster_key(title_or_name: str) -> str:
    stem = Path(title_or_name or "").stem if "." in (title_or_name or "") else (title_or_name or "")
    norm = _strip_accents_low(stem)
    # Strip trailing variant counters like _1, -02, (3), copia 2
    cleaned = re.sub(r"(?:[\s_\-]+|\s*\()(?:\d+|copia|copy|v\d+)\)?$", "", norm).strip()
    cleaned = re.sub(r"[^a-z0-9]+", " ", cleaned).strip()
    if len(cleaned) < 4 or cleaned in _GENERIC_SUBJECTS:
        return ""
    return cleaned


def _photo_cache_key(item: dict[str, Any], context_fingerprint: str) -> str:
    abs_p = str(item.get("abs_path") or "")
    meta_sig = abs_p
    try:
        p = Path(abs_p)
        if p.exists() and p.is_file():
            st = p.stat()
            meta_sig = f"{p.resolve()}::{st.st_size}::{st.st_mtime_ns}"
    except Exception:
        pass
    folder_sig = str(item.get("folder_context") or "")
    raw = f"v4||{meta_sig}||{folder_sig}||{context_fingerprint}"
    return hashlib.sha1(raw.encode("utf-8", errors="ignore")).hexdigest()[:20]


def _load_vision_cache(cache_path: Path) -> dict[str, dict[str, Any]]:
    with _CACHE_LOCK:
        if not cache_path.exists():
            return {}
        try:
            data = json.loads(read_text_with_retry(cache_path, encoding="utf-8"))
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return {}


def _save_vision_cache(cache_path: Path, data: dict[str, dict[str, Any]]) -> None:
    with _CACHE_LOCK:
        try:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            # Keep cache bounded to most recent 4000 entries
            if len(data) > 4000:
                keys = list(data.keys())[-3500:]
                data = {k: data[k] for k in keys}
            atomic_write_text(cache_path, json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception:
            pass


def _build_3x3_contact_sheet(paths: list[Path]) -> bytes:
    """Arrange up to 9 local images into a numbered uncropped 3x3 JPEG contact sheet (1020x1020)."""
    cols, rows = 3, 3
    cell = 340
    canvas = Image.new("RGB", (cols * cell, rows * cell), (18, 20, 28))
    draw = ImageDraw.Draw(canvas)

    for idx, p in enumerate(paths[:9]):
        r = idx // cols
        c = idx % cols
        x0 = c * cell
        y0 = r * cell
        try:
            with open_image_normalized(p) as im:
                padded = ImageOps.pad(im.convert("RGB"), (cell - 10, cell - 10), color=(18, 20, 28))
            canvas.paste(padded, (x0 + 5, y0 + 5))
        except Exception:
            draw.rectangle([(x0 + 5, y0 + 5), (x0 + cell - 5, y0 + cell - 5)], fill=(40, 44, 58))

        draw.rounded_rectangle([(x0 + 10, y0 + 10), (x0 + 44, y0 + 36)], radius=6, fill=(255, 212, 0))
        draw.text((x0 + 22, y0 + 16), str(idx + 1), fill=(10, 12, 18))

    buf = io.BytesIO()
    canvas.save(buf, format="JPEG", quality=82)
    return buf.getvalue()


def _specific_folder_parts(item: dict[str, Any]) -> list[str]:
    """Return subfolder names excluding level-0 repository root and generic bucket folders."""
    fchain = [str(x).strip() for x in (item.get("folder_chain") or []) if str(x).strip()]
    # fchain[0] is ALWAYS the root repository folder in scan_user_photos_folder / pool items when len >= 2
    sub = fchain[1:] if len(fchain) >= 2 else []
    if not sub and not fchain:
        fctx = str(item.get("folder_context") or "").strip()
        parts = [p.strip() for p in re.split(r"[/\\]+", fctx) if p.strip()]
        sub = parts[1:] if len(parts) >= 2 else parts
    return [f for f in sub if _normalize_subject_key(f) not in _BUCKET_FOLDER_NAMES]


def _leaf_specific_folder(item: dict[str, Any]) -> str:
    """Normalized key of the deepest specific subfolder (ignoring root repo folder & bucket folders)."""
    parts = _specific_folder_parts(item)
    if not parts:
        return ""
    return _normalize_subject_key(parts[-1])


def _relative_subpath_label(item: dict[str, Any]) -> str:
    """Human-readable folder path excluding root repo folder."""
    fchain = [str(x).strip() for x in (item.get("folder_chain") or []) if str(x).strip()]
    if len(fchain) >= 2:
        return " / ".join(fchain[1:])
    fctx = str(item.get("folder_context") or "").strip()
    parts = [p.strip() for p in re.split(r"[/\\]+", fctx) if p.strip()]
    if len(parts) >= 2:
        return " / ".join(parts[1:])
    return fctx


def _derive_folder_and_tech_hints(item: dict[str, Any]) -> dict[str, Any]:
    """Extract subfolder hierarchy anchor, clean title, and technical codes ignoring the root folder."""
    specific_folders = _specific_folder_parts(item)
    rel_sub = _relative_subpath_label(item)
    filename = str(item.get("filename") or "")
    title = str(item.get("title") or "")
    stem = Path(filename).stem if filename else title
    folder_leaf = specific_folders[-1] if specific_folders else ""
    folder_anchor = " / ".join(specific_folders)
    # Deliberately exclude root folder (fchain[0]) so repo-level codes never pollute every item
    raw_meta = f"{folder_anchor} {title} {stem} {item.get('usage_instructions', '')}".strip()
    tech_ids = extract_technical_identifiers(raw_meta)
    clean_label = " - ".join(part for part in [folder_leaf, stem] if part)
    return {
        "folder_anchor": folder_anchor,
        "folder_leaf": folder_leaf,
        "relative_subpath": rel_sub,
        "technical_ids": tech_ids,
        "folder_subject_hint": clean_label or title or stem,
    }


def enrich_catalog_with_vision(
    catalog: list[dict[str, Any]],
    llm: Optional[OpenRouterClient],
    visual_bible: Optional[dict[str, Any]] = None,
    video_title: str = "",
    project_name: str = "",
    episode_glossary: Optional[dict[str, str]] = None,
    cache_dir: Optional[Path] = None,
    profile_id: str = "",
) -> list[dict[str, Any]]:
    """Visually inspect uncached user photos in 3x3 sheets using subfolder/filename + video context + pixels to build flexible Vision Cards."""
    if not catalog:
        return catalog

    bible = visual_bible or {}
    topic = str(bible.get("episode_topic") or video_title or project_name or "").strip()
    era = str(bible.get("era_or_setting") or "").strip()
    style = str(bible.get("visual_style") or "").strip()
    spine = str(bible.get("narrative_spine") or "").strip()
    nouns = ", ".join(str(x) for x in (bible.get("proper_nouns") or [])[:16] if x)
    glossary_hint = ", ".join(f"{k}={v}" for k, v in list((episode_glossary or {}).items())[:12])
    safe_pid = re.sub(r"[^a-zA-Z0-9_-]", "_", str(profile_id or "global").strip() or "global")
    ctx_fp = hashlib.sha1(f"{safe_pid}|{project_name}|{topic}|{era}|{nouns}".encode("utf-8", errors="ignore")).hexdigest()[:12]

    c_dir = cache_dir or (llm.settings.processing_dir if llm is not None else None)
    cache_path = (c_dir / "_vision_cache" / f"{safe_pid}.json") if c_dir is not None else None
    cache: dict[str, dict[str, Any]] = _load_vision_cache(cache_path) if cache_path else {}

    pending_indices: list[int] = []
    for idx, item in enumerate(catalog):
        hints = _derive_folder_and_tech_hints(item)
        item["technical_ids"] = hints["technical_ids"]
        item["folder_subject_hint"] = hints["folder_subject_hint"]
        item["folder_leaf"] = hints["folder_leaf"]
        item["relative_subpath"] = hints["relative_subpath"]
        ck = _photo_cache_key(item, ctx_fp)
        item["_vision_cache_key"] = ck
        cached = cache.get(ck)
        if isinstance(cached, dict) and (cached.get("visual_story") or cached.get("visual_description")):
            ident = str(cached.get("identity") or cached.get("canonical_subject") or hints["folder_subject_hint"] or "").strip()
            story = str(cached.get("visual_story") or cached.get("visual_description") or "").strip()
            item["identity"] = ident
            item["canonical_subject"] = ident
            item["visual_story"] = story
            item["visual_description"] = story
            item["when_to_use"] = str(cached.get("when_to_use") or "").strip()
            vtags = cached.get("visible_tags") or []
            item["visible_tags"] = [str(t).strip() for t in vtags if str(t).strip()][:8] if isinstance(vtags, list) else []
            item["shot_kind"] = str(cached.get("shot_kind") or "ambient").strip()
            item["safe_as_general_broll"] = bool(cached.get("safe_as_general_broll", True))
            if cached.get("vision_mismatch"):
                item["vision_mismatch"] = str(cached.get("vision_mismatch") or "").strip()
        else:
            if not item.get("canonical_subject") and hints["folder_subject_hint"]:
                item["canonical_subject"] = hints["folder_subject_hint"][:120]
                item["identity"] = hints["folder_subject_hint"][:120]
            pending_indices.append(idx)

    api_key = (getattr(getattr(llm, "settings", None), "openrouter_api_key", "") or "").strip() if llm else ""
    if not pending_indices or llm is None or not api_key or api_key == "sk-or-test-dummy":
        return catalog

    batches = [pending_indices[i : i + 9] for i in range(0, len(pending_indices), 9)]

    sys_prompt = (
        "Eres Archivero Visual experto. Ves un mosaico numerado (1..9) sin recortes con recursos propios del usuario.\n"
        "Tu misión es crear una FICHA VISUAL EXPRESIVA Y FLEXIBLE para que otro editor (que NO verá los píxeles) entienda A LA PERFECCIÓN qué es cada imagen y qué aparece exactamente en ella.\n"
        "CÓMO RAZONAR CADA FOTO (en este orden):\n"
        "1. RUTA Y NOMBRE DE ARCHIVO: La subcarpeta, el archivo y sus códigos/versiones son la PISTA PRINCIPAL sobre la identidad real (modelo, versión exacta, persona, lugar o evento). NO incluyas el nombre genérico de la carpeta raíz salvo que la propia imagen sea sobre ello.\n"
        "2. CONTEXTO DEL VÍDEO: Si el nombre del archivo/carpeta es corto, genérico o ambiguo (ej. 'archivo_3', 'mapa', 'retrato'), crúzalo con el TEMA, HILO NARRATIVO, ÉPOCA y GLOSARIO DEL VÍDEO para deducir con exactitud de qué trata la foto.\n"
        "3. INSPECCIÓN VISUAL REAL: Mira la imagen completa para describir en lenguaje natural rico lo que se ve realmente (acción, encuadre, fondo, objetos secundarios, atmósfera, época aparente, textos/esquemas visibles o tono humorístico/documental) y detectar en `vision_mismatch` solo si la imagen contradice claramente su etiqueta.\n"
        "CAMPOS DE LA FICHA (sé claro y descriptivo, NO encorsetes descripciones):\n"
        "- `identity`: qué es o quién aparece exactamente (conservando sub-versiones o variantes si las hay).\n"
        "- `visual_story`: explicación natural y fiel (12-28 palabras) de todo lo relevante que se ve en la imagen (encuadre, acción, detalles clave, ambiente, si hay texto/diagrama/escala/público/etc.).\n"
        "- `when_to_use`: consejo breve (8-18 palabras) sobre qué momento o idea del guion ilustra mejor (y si requiere mención literal, por ejemplo diagramas o humor).\n"
        "- `visible_tags`: 3 a 8 etiquetas cortas descriptivas del contenido visual.\n"
        "- `shot_kind`: uno de `wide`, `closeup`, `portrait`, `diagram`, `map`, `document`, `ambient`, `humor_anecdote`.\n"
        "- `safe_as_general_broll`: `true` SOLO si es una foto real representativa del tema/protagonista general (nunca `diagram`/`map`/`humor_anecdote`, ni elementos secundarios/competidores, ni retratos específicos aislados).\n"
        "- `vision_mismatch`: vacío \"\" si encaja con ruta+contexto, o aviso breve solo si hay contradicción obvia.\n"
        "Devuelve JSON estricto: {\"photos\": [{\"cell\": 1, \"identity\": \"...\", \"visual_story\": \"...\", \"when_to_use\": \"...\", \"visible_tags\": [\"...\"], \"shot_kind\": \"...\", \"safe_as_general_broll\": true|false, \"vision_mismatch\": \"\"}]}."
    )

    def _inspect_batch(idxs: list[int]) -> list[tuple[int, dict[str, Any]]]:
        paths = [Path(str(catalog[i]["abs_path"])) for i in idxs]
        valid_pairs = [(i, p) for i, p in zip(idxs, paths) if p.exists() and p.is_file()]
        if not valid_pairs:
            return []
        try:
            sheet = _build_3x3_contact_sheet([p for _, p in valid_pairs])
        except Exception:
            return []

        lines = []
        for cell_no, (cat_idx, _) in enumerate(valid_pairs, start=1):
            it = catalog[cat_idx]
            tech = ", ".join(it.get("technical_ids") or [])
            subp = str(it.get("relative_subpath") or it.get("folder_context") or "")
            lines.append(
                f"[{cell_no}] subcarpeta='{subp}' | archivo='{it.get('filename', '')}' | titulo='{it.get('title', '')}'"
                + (f" | codigos_tecnicos=[{tech}]" if tech else "")
                + (f" | nota='{it.get('usage_instructions', '')}'" if it.get("usage_instructions") else "")
            )
        usr_text = (
            f"CONTEXTO DEL VÍDEO:\n"
            f"- Proyecto: {project_name}\n"
            f"- Título: {video_title}\n"
            f"- Tema: {topic}\n"
            + (f"- Hilo narrativo: {spine}\n" if spine else "")
            + (f"- Época/entorno: {era}\n" if era else "")
            + (f"- Estilo: {style}\n" if style else "")
            + (f"- Entidades/nombres clave: {nouns}\n" if nouns else "")
            + (f"- Glosario: {glossary_hint}\n" if glossary_hint else "")
            + "\nFOTOS DEL MOSAICO:\n"
            + "\n".join(lines)
        )
        try:
            resp = llm.chat_vision_json(
                "fast",
                sys_prompt,
                usr_text,
                [sheet],
                temperature=0.1,
                max_tokens=2600,
                stage="photo_catalog_vision",
            )
        except Exception:
            return []

        rows = resp.get("photos") or resp.get("items") or []
        if not isinstance(rows, list):
            return []
        out: list[tuple[int, dict[str, Any]]] = []
        for pos, row in enumerate(rows):
            if not isinstance(row, dict):
                continue
            try:
                cell_n = int(row.get("cell", pos + 1))
            except Exception:
                cell_n = pos + 1
            if 1 <= cell_n <= len(valid_pairs):
                cat_idx = valid_pairs[cell_n - 1][0]
                out.append((cat_idx, row))
        return out

    def _build_cache_entry(it: dict[str, Any], row: dict[str, Any]) -> dict[str, Any]:
        ident = str(
            row.get("identity") or row.get("canonical_subject") or it.get("folder_subject_hint") or ""
        ).strip()[:120]
        story = str(row.get("visual_story") or row.get("visual_description") or "").strip()[:260]
        when = str(row.get("when_to_use") or "").strip()[:180]
        raw_tags = row.get("visible_tags") or []
        vtags = [str(t).strip()[:32] for t in raw_tags if str(t).strip()][:8] if isinstance(raw_tags, list) else []
        skind = str(row.get("shot_kind") or "ambient").strip().lower()
        return {
            "identity": ident,
            "canonical_subject": ident,
            "visual_story": story,
            "visual_description": story,
            "when_to_use": when,
            "visible_tags": vtags,
            "shot_kind": skind,
            "safe_as_general_broll": bool(row.get("safe_as_general_broll", True)),
            "vision_mismatch": str(row.get("vision_mismatch") or "").strip()[:140],
        }

    workers = min(4, max(1, len(batches)))
    cache_updated = False
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_inspect_batch, b) for b in batches]
            for fut in as_completed(futs):
                for cat_idx, row in fut.result():
                    it = catalog[cat_idx]
                    entry = _build_cache_entry(it, row)
                    it.update(entry)
                    if it.get("_vision_cache_key"):
                        cache[it["_vision_cache_key"]] = entry
                        cache_updated = True
    else:
        for b in batches:
            for cat_idx, row in _inspect_batch(b):
                it = catalog[cat_idx]
                entry = _build_cache_entry(it, row)
                it.update(entry)
                if it.get("_vision_cache_key"):
                    cache[it["_vision_cache_key"]] = entry
                    cache_updated = True

    if cache_updated and cache_path is not None:
        _save_vision_cache(cache_path, cache)

    return catalog


def _build_variant_clusters(catalog: list[dict[str, Any]]) -> dict[str, list[str]]:
    """Group ONLY variants sharing the same specific subfolder (or same clean base filename inside bucket/root folders)."""
    by_leaf_folder: dict[str, list[str]] = {}
    by_base_title: dict[str, list[str]] = {}

    for it in catalog:
        pid = str(it.get("photo_id") or "")
        if not pid:
            continue
        leaf = _leaf_specific_folder(it)
        if leaf:
            by_leaf_folder.setdefault(leaf, []).append(pid)
        else:
            btitle = _base_title_cluster_key(str(it.get("title") or it.get("filename") or ""))
            if btitle:
                by_base_title.setdefault(btitle, []).append(pid)

    peers: dict[str, list[str]] = {}
    for it in catalog:
        pid = str(it.get("photo_id") or "")
        if not pid:
            continue
        group_set: list[str] = [pid]
        leaf = _leaf_specific_folder(it)
        if leaf:
            for peer_id in by_leaf_folder.get(leaf, []):
                if peer_id not in group_set:
                    group_set.append(peer_id)
        else:
            btitle = _base_title_cluster_key(str(it.get("title") or it.get("filename") or ""))
            if btitle:
                for peer_id in by_base_title.get(btitle, []):
                    if peer_id not in group_set:
                        group_set.append(peer_id)
        peers[pid] = group_set
    return peers


def _meaningful_tokens(text: str) -> set[str]:
    norm = _normalize_subject_key(text or "")
    return {t for t in norm.split() if len(t) >= 3 and t not in _GENERIC_STOPWORDS}


def score_folder_and_tech_affinity(
    chunk: dict[str, Any],
    item: dict[str, Any],
    episode_glossary: Optional[dict[str, str]] = None,
    for_shortlist: bool = False,
) -> tuple[int, int]:
    """Return (delta_for_llm, standalone_score_0_100) using specific subfolder hierarchy, filename, vision card, and technical IDs."""
    spoken = str(chunk.get("spoken_text") or chunk.get("text") or "")
    sug = str(chunk.get("visual_suggestion") or chunk.get("requested_visual") or "")
    ents = " ".join(str(x) for x in (chunk.get("key_entities") or chunk.get("resolved_entities") or []) if x)
    glossary_extra = ""
    if episode_glossary:
        low_spoken = spoken.lower()
        glossary_extra = " ".join(
            f"{k} {v}" for k, v in episode_glossary.items() if k and str(k).lower() in low_spoken
        )
    chunk_blob = f"{spoken} {sug} {ents} {glossary_extra}".strip()

    specific_folders = _specific_folder_parts(item)
    folder_text = " ".join(specific_folders)
    title_text = f"{item.get('title') or ''} {Path(str(item.get('filename') or '')).stem}"
    subj_text = str(item.get("identity") or item.get("canonical_subject") or "")
    tags_text = " ".join(str(t) for t in (item.get("visible_tags") or []))
    card_extra = " ".join(
        str(x)
        for x in [
            item.get("visual_story") or item.get("visual_description") or "",
            item.get("when_to_use") or "",
            tags_text,
        ]
        if x
    )
    item_meta_blob = f"{folder_text} {title_text} {subj_text} {item.get('usage_instructions') or ''}"

    chunk_codes = extract_technical_identifiers(chunk_blob)
    item_codes = list(
        dict.fromkeys(
            [
                *(item.get("technical_ids") or []),
                *extract_technical_identifiers(
                    f"{folder_text} {title_text} {subj_text} {tags_text} {item.get('usage_instructions') or ''}"
                ),
            ]
        )
    )

    delta = 0
    standalone = 0

    if chunk_codes and item_codes:
        chunk_roots = {_split_code_root_and_suffix(c) for c in chunk_codes}
        item_roots = {_split_code_root_and_suffix(c) for c in item_codes}
        conflict = False
        root_hit = False
        for cr, cs in chunk_roots:
            for ir, isuf in item_roots:
                if cr == ir and (cs or isuf) and cs != isuf:
                    conflict = True
                elif cr == ir:
                    root_hit = True

        exact_hits = set(chunk_codes) & set(item_codes)
        if conflict and len(exact_hits) < len(chunk_codes):
            delta -= 26
            standalone -= 28
        elif exact_hits:
            delta += 14 + min(6, (len(exact_hits) - 1) * 4)
            standalone += 60
        elif root_hit:
            delta += 10
            standalone += 44
        else:
            delta -= 14

    c_toks = _meaningful_tokens(f"{sug} {ents} {spoken}")
    f_toks = _meaningful_tokens(f"{folder_text} {title_text}")
    s_toks = _meaningful_tokens(f"{subj_text} {card_extra}")
    overlap_ft = c_toks & f_toks
    overlap_sub = c_toks & s_toks

    if overlap_ft:
        pts = min(14, len(overlap_ft) * 6)
        delta += pts
        standalone += min(34, len(overlap_ft) * 14)
    if overlap_sub:
        delta += min(8, len(overlap_sub) * 4)
        standalone += min(18, len(overlap_sub) * 6)

    # Penalize literal prototype/diagram/map photos unless spoken/brief text hints at them
    meta_low = _strip_accents_low(f"{item_meta_blob} {item.get('shot_kind', '')}")
    chunk_low = _strip_accents_low(chunk_blob)
    if ("prototipo" in meta_low or "prototype" in meta_low) and not any(
        w in chunk_low for w in ("prototipo", "prototype", "primer vuelo", "prueba", "ensayo", "concepto")
    ):
        delta -= 10
    skind = str(item.get("shot_kind") or "").lower()
    if not for_shortlist and skind in ("diagram", "map", "document") and not any(
        w in chunk_low for w in ("esquema", "mapa", "diagrama", "grafico", "gráfico", "plano", "tabla", "datos", "cifra", "presupuesto", "territorio", "frontera", "region", "región", "pais", "país")
    ):
        delta -= 10
    if skind == "humor_anecdote" and not any(
        w in chunk_low for w in ("chiste", "broma", "meme", "anecdota", "anécdota", "caricatura", "risa", "humor", "curioso")
    ):
        delta -= 25

    standalone = max(0, min(90, standalone))
    return delta, standalone


def build_two_level_catalog_shortlist(
    catalog: list[dict[str, Any]],
    batch_briefs: list[dict[str, Any]],
    episode_glossary: Optional[dict[str, str]] = None,
    max_items: int = 160,
) -> tuple[str, list[dict[str, Any]]]:
    """Level-1 subfolder directory map + Level-2 shortlisted rich Vision Cards for a batch of scene briefs."""
    if not catalog:
        return "(catálogo vacío)", []

    # Level 1: Compact subfolder directory summary (always visible regardless of catalog size)
    folder_groups: dict[str, list[dict[str, Any]]] = {}
    for it in catalog:
        subp = str(it.get("relative_subpath") or "").strip()
        if not subp:
            fc = str(it.get("folder_context") or "General")
            parts = [p.strip() for p in re.split(r"[/\\]+", fc) if p.strip()]
            subp = parts[-1] if len(parts) >= 2 else fc
        folder_groups.setdefault(subp or "General", []).append(it)

    map_lines: list[str] = []
    for fname, grp in sorted(folder_groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        samples = []
        for g in grp[:3]:
            lbl = str(g.get("identity") or g.get("canonical_subject") or g.get("title") or g.get("filename") or "")[:45]
            if lbl and lbl not in samples:
                samples.append(lbl)
        map_lines.append(f"- {fname} ({len(grp)} fotos): {', '.join(samples)}")
    folder_map_text = "\n".join(map_lines[:35])

    if len(catalog) <= max_items or not batch_briefs:
        return folder_map_text, list(catalog[:max_items])

    by_pid = {str(it.get("photo_id") or ""): it for it in catalog if it.get("photo_id")}
    # Best score per photo across the batch, plus round-robin top-4 reservation per scene
    global_best: dict[str, int] = {}
    chosen_ids: list[str] = []
    chosen_set: set[str] = set()

    def _add_pid(pid: str) -> None:
        if pid in by_pid and pid not in chosen_set and len(chosen_ids) < max_items:
            chosen_set.add(pid)
            chosen_ids.append(pid)

    per_scene_ranked: list[list[tuple[int, str]]] = []
    for brief in batch_briefs:
        scored_scene: list[tuple[int, str]] = []
        for it in catalog:
            pid = str(it.get("photo_id") or "")
            if not pid:
                continue
            delta, stand = score_folder_and_tech_affinity(brief, it, episode_glossary, for_shortlist=True)
            total = max(0, stand + max(-15, min(20, delta)))
            if total > 0 and not _leaf_specific_folder(it):
                total += 5
            if total > global_best.get(pid, -1):
                global_best[pid] = total
            if total > 0:
                scored_scene.append((total, pid))
        scored_scene.sort(key=lambda x: -x[0])
        per_scene_ranked.append(scored_scene)

    for rank in range(4):
        for scored_scene in per_scene_ranked:
            if len(chosen_ids) >= max_items:
                break
            if rank < len(scored_scene):
                _add_pid(scored_scene[rank][1])

    # Guarantee up to 2 fresh variants from each top global cluster/subfolder so rotation stays possible
    ranked_global = sorted(global_best.items(), key=lambda kv: -kv[1])
    per_leaf_cnt: dict[str, int] = {}
    for pid in chosen_ids:
        lf = _leaf_specific_folder(by_pid[pid]) or str(pid)
        per_leaf_cnt[lf] = per_leaf_cnt.get(lf, 0) + 1

    for pid, sc in ranked_global:
        if len(chosen_ids) >= max_items:
            break
        if sc <= 0:
            break
        lf = _leaf_specific_folder(by_pid[pid]) or str(pid)
        if per_leaf_cnt.get(lf, 0) < 3:
            _add_pid(pid)
            per_leaf_cnt[lf] = per_leaf_cnt.get(lf, 0) + 1

    # Add up to 4 safe general B-roll photos for thematic coverage
    for it in catalog:
        if len(chosen_ids) >= max_items:
            break
        pid = str(it.get("photo_id") or "")
        if it.get("safe_as_general_broll", True) and str(it.get("shot_kind") or "").lower() not in ("diagram", "map", "humor_anecdote"):
            _add_pid(pid)

    for pid, _ in ranked_global:
        if len(chosen_ids) >= max_items:
            break
        _add_pid(pid)

    return folder_map_text, [by_pid[pid] for pid in chosen_ids if pid in by_pid]


def assign_photos_with_rotation(
    scene_count: int,
    catalog: list[dict[str, Any]],
    llm_match_by_idx: dict[int, dict[str, Any]],
    episode_use_counts: Optional[dict[str, int]] = None,
    allow_general_fallback: bool = True,
    initial_clip_counts: Optional[dict[str, int]] = None,
    initial_last_photo_id: Optional[str] = None,
    scene_positions: Optional[list[int]] = None,
    existing_photo_by_pos: Optional[dict[int, str]] = None,
    protagonist_hint: str = "",
    chunks: Optional[list[dict[str, Any]]] = None,
    episode_glossary: Optional[dict[str, str]] = None,
    min_mixed_score: int = 50,
    green_threshold: int = 88,
) -> list[dict[str, Any]]:
    """Fair Rotation & Hybrid 0-100% Similarity Solver: combines LLM similarity_pct with folder/filename/tech scores, rotates subfolder variants, and returns Top-2 alternatives."""
    photo_by_id = {str(p["photo_id"]): p for p in catalog if p.get("photo_id")}
    if not photo_by_id or scene_count <= 0:
        return [
            {"photo": None, "tier": "none", "status": "red", "match_score": 0, "alternatives": []}
            for _ in range(scene_count)
        ]

    peers_map = _build_variant_clusters(catalog)
    clip_counts: dict[str, int] = {pid: int((initial_clip_counts or {}).get(pid, 0)) for pid in photo_by_id}
    ep_counts: dict[str, int] = episode_use_counts if episode_use_counts is not None else {}

    def _expand_ids(raw_ids: list[str]) -> list[str]:
        out: list[str] = []
        for rid in raw_ids:
            s = str(rid or "").strip()
            if s in photo_by_id:
                for p in peers_map.get(s, [s]):
                    if p not in out:
                        out.append(p)
        return out

    # Build per-scene scored candidate map {photo_id: score_0_100}, LLM candidate reasons, and legacy tier lists
    per_scene_scores: list[dict[str, int]] = []
    per_scene_reasons: list[dict[str, str]] = []
    per_scene_exact: list[list[str]] = []
    per_scene_thematic: list[list[str]] = []
    direct_ids_per_scene: list[set[str]] = []

    for idx in range(scene_count):
        m = llm_match_by_idx.get(idx, {}) or {}
        score_map: dict[str, int] = {}
        reason_map: dict[str, str] = {}

        # 1) New 0-100% candidate schema
        raw_cands = m.get("candidates") or []
        if isinstance(raw_cands, list):
            for c in raw_cands:
                if not isinstance(c, dict):
                    continue
                pid = str(c.get("photo_id") or "").strip()
                if pid not in photo_by_id:
                    continue
                try:
                    pct = max(0, min(100, int(round(float(c.get("similarity_pct", 0))))))
                except Exception:
                    pct = 0
                if pct > score_map.get(pid, -1):
                    score_map[pid] = pct
                rsn = str(c.get("reason") or "").strip()
                if rsn:
                    reason_map[pid] = rsn

        # 2) Legacy exact_photo_ids / thematic_photo_ids / matched_photo_id compatibility
        raw_exact = m.get("exact_photo_ids") or []
        raw_them = m.get("thematic_photo_ids") or []
        if not isinstance(raw_exact, list):
            raw_exact = []
        if not isinstance(raw_them, list):
            raw_them = []

        mid = str(m.get("matched_photo_id") or "").strip()
        conf = str(m.get("confidence") or "").strip().lower()
        if mid and mid in photo_by_id:
            if conf in ("high", "exact", ""):
                if mid not in raw_exact:
                    raw_exact = [mid, *raw_exact]
            elif conf in ("medium", "thematic", "low") and mid not in raw_them:
                raw_them = [mid, *raw_them]

        for x in raw_exact:
            pid = str(x or "").strip()
            if pid in photo_by_id:
                score_map.setdefault(pid, max(green_threshold, 90))
        for x in raw_them:
            pid = str(x or "").strip()
            if pid in photo_by_id:
                default_them = 52 if conf == "low" else 68
                score_map.setdefault(pid, default_them)

        # Deterministic folder/filename/tech-ID affinity refinement (and rescue ONLY when LLM didn't respond)
        llm_responded = bool(m)
        has_llm_cands = isinstance(raw_cands, list) and any(
            isinstance(rc, dict) and str(rc.get("photo_id") or "").strip() in photo_by_id
            for rc in raw_cands
        )
        chunk = chunks[idx] if (chunks and idx < len(chunks) and isinstance(chunks[idx], dict)) else None
        if chunk is not None:
            scene_nat = str(chunk.get("scene_nature") or "").strip().lower()
            ch_codes_set: set[str] = set()
            if has_llm_cands:
                ch_blob = (
                    f"{chunk.get('spoken_text') or chunk.get('text') or ''} "
                    f"{chunk.get('visual_suggestion') or chunk.get('requested_visual') or ''} "
                    f"{' '.join(str(x) for x in (chunk.get('key_entities') or chunk.get('resolved_entities') or []) if x)}"
                )
                ch_codes_set = set(extract_technical_identifiers(ch_blob))

            for pid, base_sc in list(score_map.items()):
                delta, _ = score_folder_and_tech_affinity(chunk, photo_by_id[pid], episode_glossary)
                if has_llm_cands:
                    if scene_nat == "abstract_narration":
                        adjusted = max(0, base_sc + min(0, delta))
                    elif delta < 0:
                        adjusted = max(0, base_sc + max(-25, delta))
                    elif delta > 0:
                        it_ref = photo_by_id[pid]
                        it_codes_set = set(it_ref.get("technical_ids") or []) | set(
                            extract_technical_identifiers(
                                f"{it_ref.get('title', '')} {it_ref.get('identity', '')} {' '.join(str(t) for t in (it_ref.get('visible_tags') or []))}"
                            )
                        )
                        if ch_codes_set and (ch_codes_set & it_codes_set):
                            adjusted = min(100, base_sc + min(6, delta))
                        else:
                            capped = base_sc + min(3, delta)
                            adjusted = min(green_threshold - 1, capped) if base_sc < green_threshold else min(100, capped)
                    else:
                        adjusted = base_sc
                    score_map[pid] = adjusted
                else:
                    score_map[pid] = max(0, min(100, base_sc + delta))

            # Deterministic rescue ONLY when no LLM response exists for this scene (never override Classifier 'none')
            if not llm_responded and (not score_map or max(score_map.values(), default=0) < 55):
                for pid, item in photo_by_id.items():
                    if pid in score_map:
                        continue
                    _, stand = score_folder_and_tech_affinity(chunk, item, episode_glossary)
                    if stand >= 48:
                        score_map[pid] = min(78, stand)

        # Propagate strictly within same specific-subfolder variant cluster
        direct_ids = set(score_map.keys())
        expanded_scores = dict(score_map)
        expanded_reasons = dict(reason_map)
        for pid, sc in list(score_map.items()):
            for peer_id in peers_map.get(pid, [pid]):
                if peer_id == pid:
                    peer_sc = sc
                elif sc >= green_threshold:
                    peer_sc = max(green_threshold, sc - 1)
                else:
                    peer_sc = max(0, sc - 3)
                if peer_sc > expanded_scores.get(peer_id, -1):
                    expanded_scores[peer_id] = peer_sc
                if peer_id not in expanded_reasons and pid in reason_map:
                    expanded_reasons[peer_id] = reason_map[pid]

        exact_list = [pid for pid, sc in sorted(expanded_scores.items(), key=lambda kv: -kv[1]) if sc >= green_threshold]
        them_list = [pid for pid, sc in sorted(expanded_scores.items(), key=lambda kv: -kv[1]) if 50 <= sc < green_threshold]
        if chunks is None and not raw_cands:
            exact_exp = _expand_ids([str(x) for x in raw_exact])
            them_exp = [pid for pid in _expand_ids([str(x) for x in raw_them]) if pid not in exact_exp]
            exact_list = exact_exp
            them_list = them_exp

        direct_ids_per_scene.append(direct_ids)
        per_scene_scores.append(expanded_scores)
        per_scene_reasons.append(expanded_reasons)
        per_scene_exact.append(exact_list)
        per_scene_thematic.append(them_list)

    # Scarcity reservation: identify photos that are the ONLY 1-2 exact matches for some future scene
    reserved_for_future: dict[str, int] = {}
    for idx in range(scene_count):
        ex = per_scene_exact[idx]
        if 1 <= len(ex) <= 2:
            for pid in ex:
                reserved_for_future[pid] = max(reserved_for_future.get(pid, -1), idx)

    def _pick_best(
        pool_ids: list[str],
        cur_idx: int,
        adj_pids: set[str],
        last_kind: str,
        respect_reserved: bool = True,
        allow_same_when_single: bool = False,
        score_map: Optional[dict[str, int]] = None,
    ) -> Optional[dict[str, Any]]:
        if not pool_ids:
            return None
        non_adj = [pid for pid in pool_ids if pid not in adj_pids]
        if not non_adj:
            if allow_same_when_single:
                non_adj = list(pool_ids)
            else:
                return None
        if respect_reserved:
            non_res = [
                pid
                for pid in non_adj
                if reserved_for_future.get(pid, -1) <= cur_idx or clip_counts.get(pid, 0) > 0
            ]
            if non_res:
                non_adj = non_res

        wants_diagram = any(
            str(photo_by_id[did].get("shot_kind") or "").lower() in ("diagram", "map", "document")
            for did in direct_ids_per_scene[cur_idx]
        )

        def _sort_key(pid: str) -> tuple[int, int, int, int, int, int]:
            c_cnt = clip_counts.get(pid, 0)
            e_cnt = ep_counts.get(pid, 0)
            kind = str(photo_by_id[pid].get("shot_kind") or "ambient").lower()
            diag_pen = 1 if (not wants_diagram and kind in ("diagram", "map")) else 0
            same_kind = 1 if (last_kind and kind == last_kind and len(non_adj) > 1) else 0
            raw_sc = int((score_map or {}).get(pid, 50))
            eff_bucket = -(raw_sc // 10)
            return (1 if c_cnt > 0 else 0, diag_pen, c_cnt, eff_bucket, e_cnt, same_kind)

        chosen_id = min(non_adj, key=_sort_key)
        return photo_by_id[chosen_id]

    general_pool = [
        str(p["photo_id"])
        for p in catalog
        if p.get("photo_id")
        and p.get("safe_as_general_broll", True)
        and str(p.get("shot_kind") or "").lower() not in ("diagram", "map", "humor_anecdote")
    ] or [
        str(p["photo_id"]) for p in catalog if p.get("photo_id") and p.get("safe_as_general_broll", True)
    ] or list(photo_by_id.keys())

    prot_key = _canonical_entity_cluster_key(protagonist_hint)
    if prot_key and len(general_pool) > 3:
        prot_matches = [
            pid
            for pid in general_pool
            if prot_key
            in _canonical_entity_cluster_key(
                f"{photo_by_id[pid].get('canonical_subject', '')} {photo_by_id[pid].get('title', '')} {' '.join(_specific_folder_parts(photo_by_id[pid]))}"
            )
            and "prototipo" not in _normalize_subject_key(
                f"{photo_by_id[pid].get('canonical_subject', '')} {' '.join(_specific_folder_parts(photo_by_id[pid]))}"
            )
        ]
        non_bucket_prot = [
            pid for pid in prot_matches if bool(_leaf_specific_folder(photo_by_id[pid]))
        ]
        if len(non_bucket_prot) >= 3:
            general_pool = non_bucket_prot
        elif len(prot_matches) >= 3:
            general_pool = prot_matches

    results: list[dict[str, Any]] = []
    assigned_by_pos: dict[int, str] = dict(existing_photo_by_pos or {})
    first_used_scene: dict[str, int] = {}
    for s_pos, s_pid in sorted(assigned_by_pos.items()):
        first_used_scene.setdefault(str(s_pid), int(s_pos) + 1)

    last_kind = (
        str(photo_by_id[initial_last_photo_id].get("shot_kind") or "")
        if initial_last_photo_id and initial_last_photo_id in photo_by_id
        else ""
    )

    def _build_top2_alternatives(
        idx_s: int,
        chosen_pid: Optional[str],
        sc_map: dict[str, int],
        rsn_map: dict[str, str],
        chunk_s: Optional[dict[str, Any]],
    ) -> list[dict[str, Any]]:
        ranked_pool: dict[str, int] = dict(sc_map)
        if len([k for k, v in ranked_pool.items() if k != chosen_pid and v >= 40]) < 2 and chunk_s is not None:
            for pid_cand, item_cand in photo_by_id.items():
                if pid_cand in ranked_pool or pid_cand == chosen_pid:
                    continue
                if str(item_cand.get("shot_kind") or "").lower() == "humor_anecdote":
                    continue
                delta_c, stand_c = score_folder_and_tech_affinity(chunk_s, item_cand, episode_glossary)
                est = max(0, min(75, stand_c + max(-15, min(10, delta_c))))
                if est >= 30:
                    ranked_pool[pid_cand] = est
            # Fallback to safe general B-roll if still < 2 alternatives
            if len([k for k in ranked_pool if k != chosen_pid]) < 2:
                for pid_gp in general_pool:
                    if pid_gp != chosen_pid and pid_gp not in ranked_pool:
                        ranked_pool[pid_gp] = 35
                        if len([k for k in ranked_pool if k != chosen_pid]) >= 4:
                            break

        chosen_leaf = _leaf_specific_folder(photo_by_id[chosen_pid]) if (chosen_pid and chosen_pid in photo_by_id) else ""
        # Order candidates: higher score, prefer unused & distinct folder from chosen if score close
        candidates_sorted = sorted(
            [(pid, sc) for pid, sc in ranked_pool.items() if pid != chosen_pid and pid in photo_by_id and sc >= 30],
            key=lambda kv: (
                -kv[1],
                1 if (chosen_leaf and _leaf_specific_folder(photo_by_id[kv[0]]) == chosen_leaf) else 0,
                clip_counts.get(kv[0], 0),
            ),
        )
        picked_alts: list[dict[str, Any]] = []
        seen_paths_alt: set[str] = set()
        if chosen_pid and chosen_pid in photo_by_id:
            seen_paths_alt.add(str(photo_by_id[chosen_pid].get("abs_path") or ""))
        for pid, sc in candidates_sorted:
            it = photo_by_id[pid]
            ap = str(it.get("abs_path") or "")
            if not ap or ap in seen_paths_alt:
                continue
            seen_paths_alt.add(ap)
            subp = str(it.get("relative_subpath") or it.get("folder_context") or "").strip()
            rsn = rsn_map.get(pid) or str(it.get("when_to_use") or it.get("visual_story") or it.get("visual_description") or "")
            picked_alts.append(
                {
                    "photo_id": pid,
                    "abs_path": ap,
                    "filename": str(it.get("filename") or ""),
                    "title": str(it.get("title") or it.get("identity") or Path(ap).stem),
                    "folder_context": subp,
                    "match_score": int(max(0, min(100, sc))),
                    "reason": rsn[:180],
                }
            )
            if len(picked_alts) >= 2:
                break
        return picked_alts

    for idx in range(scene_count):
        pos = scene_positions[idx] if scene_positions and idx < len(scene_positions) else idx
        adj_pids: set[str] = set()
        if (pos - 1) in assigned_by_pos:
            adj_pids.add(assigned_by_pos[pos - 1])
        elif idx == 0 and initial_last_photo_id:
            adj_pids.add(initial_last_photo_id)
        if (pos + 1) in assigned_by_pos:
            adj_pids.add(assigned_by_pos[pos + 1])

        chosen: Optional[dict[str, Any]] = None
        tier = "none"
        status = "red"
        match_score = 0
        sc_map = per_scene_scores[idx]
        rsn_map = per_scene_reasons[idx]
        chunk_cur = chunks[idx] if (chunks and idx < len(chunks) and isinstance(chunks[idx], dict)) else None
        scene_nature = str((chunk_cur or {}).get("scene_nature") or "").strip().lower()

        if per_scene_exact[idx]:
            exact_cand = _pick_best(
                per_scene_exact[idx],
                idx,
                adj_pids,
                last_kind,
                respect_reserved=False,
                allow_same_when_single=(allow_general_fallback and len(photo_by_id) == 1),
                score_map=sc_map,
            )
            if exact_cand is not None:
                ex_pid = str(exact_cand["photo_id"])
                if clip_counts.get(ex_pid, 0) > 0 and per_scene_thematic[idx]:
                    unused_them = [
                        pid for pid in per_scene_thematic[idx] if clip_counts.get(pid, 0) == 0 and pid not in adj_pids
                    ]
                    if unused_them:
                        alt_cand = _pick_best(
                            unused_them,
                            idx,
                            adj_pids,
                            last_kind,
                            respect_reserved=True,
                            allow_same_when_single=False,
                            score_map=sc_map,
                        )
                        if alt_cand is not None:
                            chosen = alt_cand
                            tier = "thematic"
                            status = "yellow"
                if chosen is None:
                    chosen = exact_cand
                    tier = "exact"
                    status = "green"
        if chosen is None and per_scene_thematic[idx]:
            chosen = _pick_best(
                per_scene_thematic[idx],
                idx,
                adj_pids,
                last_kind,
                respect_reserved=True,
                allow_same_when_single=(allow_general_fallback and len(photo_by_id) == 1),
                score_map=sc_map,
            )
            if chosen is not None:
                tier = "thematic"
                status = "yellow"
        if chosen is not None:
            match_score = int(sc_map.get(str(chosen["photo_id"]), green_threshold if tier == "exact" else 68))
            if not allow_general_fallback and (
                match_score < min_mixed_score or (scene_nature == "abstract_narration" and match_score < 72)
            ):
                chosen = None
                tier = "none"
                status = "red"
                match_score = 0

        if chosen is None and allow_general_fallback:
            chosen = _pick_best(
                general_pool,
                idx,
                adj_pids,
                last_kind,
                respect_reserved=True,
                allow_same_when_single=True,
                score_map=sc_map,
            )
            if chosen is not None:
                tier = "general"
                status = "yellow"
                match_score = int(sc_map.get(str(chosen["photo_id"]), 40))

        is_repeat = False
        repeated_from_scene: Optional[int] = None
        chosen_pid_str: Optional[str] = None
        if chosen is not None:
            chosen_pid_str = str(chosen["photo_id"])
            if clip_counts.get(chosen_pid_str, 0) > 0:
                is_repeat = True
                repeated_from_scene = first_used_scene.get(chosen_pid_str)
                status = "yellow"
            else:
                first_used_scene.setdefault(chosen_pid_str, int(pos) + 1)
            clip_counts[chosen_pid_str] = clip_counts.get(chosen_pid_str, 0) + 1
            ep_counts[chosen_pid_str] = ep_counts.get(chosen_pid_str, 0) + 1
            assigned_by_pos[pos] = chosen_pid_str
            last_kind = str(chosen.get("shot_kind") or "")
            if status == "green" and match_score < green_threshold:
                status = "yellow"

        alternatives = _build_top2_alternatives(idx, chosen_pid_str, sc_map, rsn_map, chunk_cur)

        results.append(
            {
                "photo": chosen,
                "tier": tier,
                "status": status,
                "match_score": match_score,
                "alternatives": alternatives,
                "is_repeat": is_repeat,
                "repeated_from_scene": repeated_from_scene,
            }
        )

    return results
