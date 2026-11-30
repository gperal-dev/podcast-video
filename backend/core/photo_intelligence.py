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

_MANUFACTURER_PREFIX_TOKENS = {
    "chengdu",
    "shenyang",
    "dassault",
    "iai",
    "sukhoi",
    "saab",
    "mikoyan",
    "eurofighter",
    "lockheed",
    "northrop",
    "boeing",
    "mcdonnell",
    "caza",
    "cazas",
    "avion",
    "aviones",
    "fighter",
    "jet",
    "stealth",
    "furtivo",
    "motor",
    "radar",
    "mapa",
    "diagrama",
    "blueprint",
    "esquema",
    "proto",
}


def _strip_accents_low(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).lower().strip()


def _normalize_subject_key(raw: str) -> str:
    s = re.sub(r"[^a-z0-9]+", " ", _strip_accents_low(raw)).strip()
    if s in _GENERIC_SUBJECTS or len(s) < 2:
        return ""
    return s


def _canonical_entity_cluster_key(raw: str) -> str:
    """Normalize variant descriptions of the same model/person while never merging distinct model numbers or prototypes."""
    s = _normalize_subject_key(raw)
    if not s:
        return ""
    tokens = s.split()
    has_proto = "prototipo" in tokens or "prototype" in tokens
    # Check explicit aircraft/engine/system designations preserving model numbers
    joined = " ".join(tokens)
    model_match = re.search(
        r"\b(j\s*(?:7|8|9|10|11|15|16|20)|jf\s*17|f\s*(?:15|16|22|35|86)|"
        r"su\s*(?:27|30|35)|mig\s*(?:15|21|29|31)|ws\s*(?:6|10)|al\s*(?:21|31)|"
        r"pl\s*(?:8|10|12|15)|rafale|lavi|viggen|gripen|mirage(?:\s*f\s*1)?|"
        r"typhoon|eurofighter|aesa|song\s+wencong|cachemira)\b",
        joined,
    )
    if model_match:
        code = re.sub(r"\s+", " ", model_match.group(1)).strip()
        # Normalize spaced designations like "j 10" or "ws 10" cleanly
        code = re.sub(r"\b(j|f|su|mig|ws|al|pl|jf)\s+(\d+)\b", r"\1 \2", code)
        if code == "typhoon":
            code = "eurofighter"
        if has_proto:
            return f"{code} prototipo"
        return code

    # Strip leading generic aircraft/manufacturer words for remaining concrete names
    filtered = [t for t in tokens if t not in _MANUFACTURER_PREFIX_TOKENS]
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
    raw = f"v2||{meta_sig}||{context_fingerprint}"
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


def enrich_catalog_with_vision(
    catalog: list[dict[str, Any]],
    llm: Optional[OpenRouterClient],
    visual_bible: Optional[dict[str, Any]] = None,
    video_title: str = "",
    project_name: str = "",
    episode_glossary: Optional[dict[str, str]] = None,
    cache_dir: Optional[Path] = None,
) -> list[dict[str, Any]]:
    """Visually inspect uncached user photos in 3x3 contact sheets WITH full video context and cache results."""
    if not catalog:
        return catalog

    bible = visual_bible or {}
    topic = str(bible.get("episode_topic") or video_title or project_name or "").strip()
    era = str(bible.get("era_or_setting") or "").strip()
    style = str(bible.get("visual_style") or "").strip()
    spine = str(bible.get("narrative_spine") or "").strip()
    nouns = ", ".join(str(x) for x in (bible.get("proper_nouns") or [])[:16] if x)
    glossary_hint = ", ".join(f"{k}={v}" for k, v in list((episode_glossary or {}).items())[:12])
    ctx_fp = hashlib.sha1(f"{project_name}|{topic}|{era}|{nouns}".encode("utf-8", errors="ignore")).hexdigest()[:12]

    c_dir = cache_dir or (llm.settings.processing_dir if llm is not None else None)
    cache_path = (c_dir / "_photo_vision_cache.json") if c_dir is not None else None
    cache: dict[str, dict[str, Any]] = _load_vision_cache(cache_path) if cache_path else {}

    pending_indices: list[int] = []
    for idx, item in enumerate(catalog):
        ck = _photo_cache_key(item, ctx_fp)
        item["_vision_cache_key"] = ck
        cached = cache.get(ck)
        if isinstance(cached, dict) and cached.get("visual_description"):
            item["canonical_subject"] = str(cached.get("canonical_subject") or "").strip()
            item["visual_description"] = str(cached.get("visual_description") or "").strip()
            item["shot_kind"] = str(cached.get("shot_kind") or "ambient").strip()
            item["safe_as_general_broll"] = bool(cached.get("safe_as_general_broll", True))
        else:
            pending_indices.append(idx)

    api_key = (getattr(getattr(llm, "settings", None), "openrouter_api_key", "") or "").strip() if llm else ""
    if not pending_indices or llm is None or not api_key or api_key == "sk-or-test-dummy":
        return catalog

    batches = [pending_indices[i : i + 9] for i in range(0, len(pending_indices), 9)]

    sys_prompt = (
        "Eres Archivero Visual experto. Ves un mosaico numerado (1..9) sin recortes con fotos propias del usuario.\n"
        "Debes identificar CON PRECISIÓN qué muestra cada foto apoyándote en la imagen, el CONTEXTO DEL VÍDEO, las carpetas del archivo y su nombre.\n"
        "REGLAS:\n"
        "- En `canonical_subject`, identifica el sujeto exacto y concreto combinando imagen + archivo/carpeta (ej. 'J-10', 'J-10 prototipo', 'F-16', 'Su-27', 'Rafale', 'IAI Lavi', 'J-7', 'J-8', 'J-9', 'J-11', 'J-20', 'JF-17', 'Motor WS-10', 'Motor WS-6', 'Motor AL-31', 'Motor AL-21', 'Radar AESA', 'Song Wencong', 'Mapa de Cachemira', 'Mapa de China', 'Ingeniero dormido en pizarra', 'Ingeniero daltónico', 'Sala de diseño', 'Piloto pakistaní', 'Desfile militar chino'). Si ves 'VS 10' o 'WS-10B' corresponde al 'Motor WS-10'; si ves 'VS 6', al 'Motor WS-6'.\n"
        "- Pon `safe_as_general_broll`: true SOLO cuando sea una FOTO real (`wide` o `closeup`, NUNCA `diagram`, mapa, dibujo o caricatura) del PROTAGONISTA PRINCIPAL del vídeo en vuelo/operación estándar o plano atmosférico neutro del tema principal.\n"
        "- Pon `safe_as_general_broll`: false en prototipos amarillos, aviones rivales/comparados/anteriores (ej. F-16, Rafale, Su-27, Lavi, J-7, J-8, J-9, J-11, J-20, JF-17, MiG, Mirage, Gripen, Viggen, Eurofighter, F-15, F-35, F-86), motores, radares, mapas, diagramas, personas concretas o anécdotas específicas.\n"
        "Devuelve JSON estricto: {\"photos\": [{\"cell\": 1, \"canonical_subject\": \"Sujeto exacto corto\", "
        "\"visual_description\": \"qué aparece en la foto en 6-14 palabras\", "
        "\"shot_kind\": \"portrait|closeup|wide|diagram|ambient\", \"safe_as_general_broll\": true|false}]}."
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
            lines.append(
                f"[{cell_no}] archivo='{it.get('filename', '')}' | titulo='{it.get('title', '')}' | "
                f"carpeta='{it.get('folder_context', '')}'"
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
                max_tokens=1800,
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

    workers = min(4, max(1, len(batches)))
    cache_updated = False
    if workers > 1:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [pool.submit(_inspect_batch, b) for b in batches]
            for fut in as_completed(futs):
                for cat_idx, row in fut.result():
                    it = catalog[cat_idx]
                    entry = {
                        "canonical_subject": str(row.get("canonical_subject") or "").strip()[:100],
                        "visual_description": str(row.get("visual_description") or "").strip()[:180],
                        "shot_kind": str(row.get("shot_kind") or "ambient").strip().lower(),
                        "safe_as_general_broll": bool(row.get("safe_as_general_broll", True)),
                    }
                    it.update(entry)
                    if it.get("_vision_cache_key"):
                        cache[it["_vision_cache_key"]] = entry
                        cache_updated = True
    else:
        for b in batches:
            for cat_idx, row in _inspect_batch(b):
                it = catalog[cat_idx]
                entry = {
                    "canonical_subject": str(row.get("canonical_subject") or "").strip()[:100],
                    "visual_description": str(row.get("visual_description") or "").strip()[:180],
                    "shot_kind": str(row.get("shot_kind") or "ambient").strip().lower(),
                    "safe_as_general_broll": bool(row.get("safe_as_general_broll", True)),
                }
                it.update(entry)
                if it.get("_vision_cache_key"):
                    cache[it["_vision_cache_key"]] = entry
                    cache_updated = True

    if cache_updated and cache_path is not None:
        _save_vision_cache(cache_path, cache)

    return catalog


def _build_variant_clusters(catalog: list[dict[str, Any]]) -> dict[str, list[str]]:
    """Group catalog photo_ids sharing canonical subject, specific subfolder, or base title without merging bucket folders."""
    by_subject: dict[str, list[str]] = {}
    by_base_title: dict[str, list[str]] = {}
    by_leaf_folder: dict[str, list[str]] = {}

    for it in catalog:
        pid = str(it.get("photo_id") or "")
        if not pid:
            continue
        btitle = _base_title_cluster_key(str(it.get("title") or it.get("filename") or ""))
        fchain = it.get("folder_chain") or []
        leaf_raw = _normalize_subject_key(str(fchain[-1])) if isinstance(fchain, list) and len(fchain) >= 2 else ""
        in_bucket = bool(leaf_raw and leaf_raw in _BUCKET_FOLDER_NAMES)

        subj = _canonical_entity_cluster_key(str(it.get("canonical_subject") or ""))
        title_entity = _canonical_entity_cluster_key(btitle)
        # In bucket folders (VARIOS/SISTEMAS), don't lump an item into a generic global entity (like J-10) if its filename names something else (e.g. SONG WECONG 2)
        if subj and not (in_bucket and title_entity and subj != title_entity):
            by_subject.setdefault(subj, []).append(pid)
        if btitle:
            by_base_title.setdefault(btitle, []).append(pid)
        if not in_bucket and isinstance(fchain, list) and len(fchain) >= 2:
            leaf = _canonical_entity_cluster_key(str(fchain[-1]))
            if leaf:
                by_leaf_folder.setdefault(leaf, []).append(pid)

    peers: dict[str, list[str]] = {}
    for it in catalog:
        pid = str(it.get("photo_id") or "")
        if not pid:
            continue
        group_set: list[str] = [pid]
        btitle = _base_title_cluster_key(str(it.get("title") or it.get("filename") or ""))
        fchain = it.get("folder_chain") or []
        leaf_raw = _normalize_subject_key(str(fchain[-1])) if isinstance(fchain, list) and len(fchain) >= 2 else ""
        in_bucket = bool(leaf_raw and leaf_raw in _BUCKET_FOLDER_NAMES)

        subj = _canonical_entity_cluster_key(str(it.get("canonical_subject") or ""))
        title_entity = _canonical_entity_cluster_key(btitle)
        if in_bucket and title_entity and subj != title_entity:
            subj = ""
        leaf = _canonical_entity_cluster_key(str(fchain[-1])) if (isinstance(fchain, list) and len(fchain) >= 2 and not in_bucket) else ""

        for src_map, k in ((by_subject, subj), (by_base_title, btitle), (by_leaf_folder, leaf)):
            if k:
                for peer_id in src_map.get(k, []):
                    if peer_id not in group_set:
                        group_set.append(peer_id)
        peers[pid] = group_set
    return peers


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
) -> list[dict[str, Any]]:
    """Fair Rotation & Coverage Solver: rotates subject variants, reserves scarce photos, and avoids adjacent repeats."""
    photo_by_id = {str(p["photo_id"]): p for p in catalog if p.get("photo_id")}
    if not photo_by_id or scene_count <= 0:
        return [{"photo": None, "tier": "none", "status": "red"} for _ in range(scene_count)]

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

    # Parse exact & thematic candidate lists per scene (supports both multi-ID and legacy single-ID format)
    per_scene_exact: list[list[str]] = []
    per_scene_thematic: list[list[str]] = []
    direct_ids_per_scene: list[set[str]] = []
    for idx in range(scene_count):
        m = llm_match_by_idx.get(idx, {}) or {}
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

        direct_ids_per_scene.append({str(x).strip() for x in [*raw_exact, *raw_them] if str(x).strip() in photo_by_id})
        exact_exp = _expand_ids([str(x) for x in raw_exact])
        them_exp = [pid for pid in _expand_ids([str(x) for x in raw_them]) if pid not in exact_exp]
        per_scene_exact.append(exact_exp)
        per_scene_thematic.append(them_exp)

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
            str(photo_by_id[did].get("shot_kind") or "").lower() == "diagram"
            for did in direct_ids_per_scene[cur_idx]
        )

        def _sort_key(pid: str) -> tuple[int, int, int, int, int]:
            c_cnt = clip_counts.get(pid, 0)
            e_cnt = ep_counts.get(pid, 0)
            kind = str(photo_by_id[pid].get("shot_kind") or "ambient").lower()
            diag_pen = 1 if (not wants_diagram and kind == "diagram") else 0
            same_kind = 1 if (last_kind and kind == last_kind and len(non_adj) > 1) else 0
            return (1 if c_cnt > 0 else 0, c_cnt, diag_pen, e_cnt, same_kind)

        chosen_id = min(non_adj, key=_sort_key)
        return photo_by_id[chosen_id]

    general_pool = [
        str(p["photo_id"])
        for p in catalog
        if p.get("photo_id")
        and p.get("safe_as_general_broll", True)
        and str(p.get("shot_kind") or "").lower() != "diagram"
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
                f"{photo_by_id[pid].get('canonical_subject', '')} {photo_by_id[pid].get('title', '')} {photo_by_id[pid].get('folder_context', '')}"
            )
            and "prototipo" not in _normalize_subject_key(
                f"{photo_by_id[pid].get('canonical_subject', '')} {photo_by_id[pid].get('folder_context', '')}"
            )
        ]
        non_bucket_prot = [
            pid
            for pid in prot_matches
            if _normalize_subject_key(
                str((photo_by_id[pid].get("folder_chain") or [""])[-1])
            )
            not in _BUCKET_FOLDER_NAMES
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

        if per_scene_exact[idx]:
            exact_cand = _pick_best(
                per_scene_exact[idx],
                idx,
                adj_pids,
                last_kind,
                respect_reserved=False,
                allow_same_when_single=(allow_general_fallback and len(photo_by_id) == 1),
            )
            if exact_cand is not None:
                ex_pid = str(exact_cand["photo_id"])
                if clip_counts.get(ex_pid, 0) > 0 and per_scene_thematic[idx]:
                    # Every exact candidate was already used in this video: prefer an UNUSED thematic alternative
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
            )
            if chosen is not None:
                tier = "thematic"
                status = "yellow"
        if chosen is None and allow_general_fallback:
            chosen = _pick_best(
                general_pool,
                idx,
                adj_pids,
                last_kind,
                respect_reserved=True,
                allow_same_when_single=True,
            )
            if chosen is not None:
                tier = "general"
                status = "yellow"

        is_repeat = False
        repeated_from_scene: Optional[int] = None
        if chosen is not None:
            pid = str(chosen["photo_id"])
            if clip_counts.get(pid, 0) > 0:
                is_repeat = True
                repeated_from_scene = first_used_scene.get(pid)
                # Never silently mark a repeated photo as green — surface it for review!
                status = "yellow"
            else:
                first_used_scene.setdefault(pid, int(pos) + 1)
            clip_counts[pid] = clip_counts.get(pid, 0) + 1
            ep_counts[pid] = ep_counts.get(pid, 0) + 1
            assigned_by_pos[pos] = pid
            last_kind = str(chosen.get("shot_kind") or "")

        results.append(
            {
                "photo": chosen,
                "tier": tier,
                "status": status,
                "is_repeat": is_repeat,
                "repeated_from_scene": repeated_from_scene,
            }
        )

    return results
