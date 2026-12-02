from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from PIL import Image

from backend.main import app
from backend.config import Settings, get_settings
from backend.core.photo_intelligence import (
    _build_variant_clusters,
    assign_photos_with_rotation,
    build_two_level_catalog_shortlist,
    enrich_catalog_with_vision,
    extract_technical_identifiers,
    score_folder_and_tech_affinity,
)
from backend.core.pipeline import JobManager
from backend.core.stock_fetcher import StockFetcher
from backend.core.visual_director import _segment_narrative_visual_beats, build_my_folder_storyboard
from backend.core.visual_verifier import verify_storyboard_screen_alignment
from backend.models.job import ClipCandidate, ShotAlternative, StoryboardPlan, StoryboardShot, WordTimestamp
from backend.models.profile import PodcasterProfile


def _save_png(path: Path, color: tuple[int, int, int] = (40, 80, 120)) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (320, 180), color).save(path, format="PNG")
    return path


def _png_bytes() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (320, 180), (20, 40, 70)).save(buf, format="PNG")
    return buf.getvalue()


def test_extract_technical_identifiers_and_folder_affinity(tmp_path: Path) -> None:
    codes = extract_technical_identifiers("Comparativa RTX-4090 frente a RX-7900XTX y revision v2.1")
    assert "rtx-4090" in codes
    assert any("7900" in c for c in codes)
    assert any("v2-1" in c for c in codes)

    p_v2 = {
        "photo_id": "p_v2",
        "title": "Servidor X-200 v2",
        "filename": "servidor_x200_v2.jpg",
        "folder_context": "Hardware / X-200 v2",
        "folder_chain": ["Hardware", "X-200 v2"],
        "canonical_subject": "Servidor X-200 v2",
        "shot_kind": "closeup",
        "technical_ids": extract_technical_identifiers("Hardware / X-200 v2 servidor_x200_v2"),
    }
    p_v1 = {
        "photo_id": "p_v1",
        "title": "Servidor X-200 v1",
        "filename": "servidor_x200_v1.jpg",
        "folder_context": "Hardware / X-200 v1",
        "folder_chain": ["Hardware", "X-200 v1"],
        "canonical_subject": "Servidor X-200 v1",
        "shot_kind": "closeup",
        "technical_ids": extract_technical_identifiers("Hardware / X-200 v1 servidor_x200_v1"),
    }
    chunk = {"spoken_text": "La placa X-200 v2 duplica el ancho de banda", "visual_suggestion": "Servidor X-200 v2"}
    delta_v2, stand_v2 = score_folder_and_tech_affinity(chunk, p_v2)
    delta_v1, stand_v1 = score_folder_and_tech_affinity(chunk, p_v1)
    assert delta_v2 > delta_v1
    assert stand_v2 > stand_v1
    assert delta_v1 < 0


def test_enrich_catalog_with_vision_isolates_cache_per_profile(tmp_path: Path) -> None:
    img = _save_png(tmp_path / "fotos" / "equipo_alfa.png")
    calls = {"n": 0}

    class _FakeLLM:
        settings = type("S", (), {"openrouter_api_key": "sk-or-fake-valid", "processing_dir": tmp_path})()

        def chat_vision_json(self, role: str, sys_prompt: str, usr_text: str, imgs: list[bytes], **kwargs: Any) -> dict[str, Any]:
            calls["n"] += 1
            return {
                "photos": [
                    {
                        "cell": 1,
                        "canonical_subject": f"Sujeto {calls['n']}",
                        "visual_description": f"Descripcion aislada {calls['n']}",
                        "shot_kind": "wide",
                        "safe_as_general_broll": True,
                    }
                ]
            }

    item_a = {
        "photo_id": "p1",
        "abs_path": str(img),
        "filename": img.name,
        "title": "Equipo Alfa",
        "folder_context": "Proyecto A",
        "folder_chain": ["Proyecto A"],
    }
    item_b = dict(item_a)

    llm = _FakeLLM()
    enrich_catalog_with_vision([item_a], llm, project_name="A", cache_dir=tmp_path, profile_id="prof_a")
    enrich_catalog_with_vision([item_b], llm, project_name="B", cache_dir=tmp_path, profile_id="prof_b")

    assert calls["n"] == 2
    assert (tmp_path / "_vision_cache" / "prof_a.json").exists()
    assert (tmp_path / "_vision_cache" / "prof_b.json").exists()
    assert item_a["visual_description"] != item_b["visual_description"]


def test_assign_photos_hybrid_percentage_scoring_and_mixed_threshold() -> None:
    catalog = [
        {
            "photo_id": "ph_strong",
            "title": "Turbina K-90",
            "filename": "turbina_k90.jpg",
            "folder_context": "Motores / K-90",
            "folder_chain": ["Motores", "K-90"],
            "canonical_subject": "Turbina K-90",
            "shot_kind": "closeup",
            "safe_as_general_broll": True,
            "technical_ids": ["k-90"],
        },
        {
            "photo_id": "ph_weak",
            "title": "Objeto Z-1",
            "filename": "objeto_z1.jpg",
            "folder_context": "Otros / Z-1",
            "folder_chain": ["Otros", "Z-1"],
            "canonical_subject": "Objeto Z-1",
            "shot_kind": "wide",
            "safe_as_general_broll": True,
            "technical_ids": ["z-1"],
        },
    ]
    chunks = [
        {"spoken_text": "La turbina K-90 alcanzó pleno empuje", "visual_suggestion": "Turbina K-90", "key_entities": ["K-90"]},
        {"spoken_text": "La historia cambió por completo", "visual_suggestion": "Ambiente", "key_entities": []},
    ]
    llm_matches = {
        0: {"candidates": [{"photo_id": "ph_strong", "similarity_pct": 82}]},
        1: {"candidates": [{"photo_id": "ph_weak", "similarity_pct": 35}]},
    }
    res = assign_photos_with_rotation(
        scene_count=2,
        catalog=catalog,
        llm_match_by_idx=llm_matches,
        allow_general_fallback=False,
        chunks=chunks,
    )
    assert res[0]["photo"]["photo_id"] == "ph_strong"
    assert res[0]["match_score"] >= 82
    assert res[0]["status"] == "green"
    assert res[1]["photo"] is None
    assert res[1]["status"] == "red"


def test_visual_verifier_never_overwrites_custom_image_in_mixed_mode(tmp_path: Path) -> None:
    user_img = _save_png(tmp_path / "user_photo.png", (10, 120, 80))
    stock_video = tmp_path / "ambient.mp4"
    stock_video.write_bytes(b"fake-video-bytes")

    sb = StoryboardPlan(
        clip_id="clip_1",
        aspect_ratio="16:9",
        duration=10.0,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=10.0,
                source_type="custom_image",
                local_media_path=str(user_img),
                custom_image_filename=user_img.name,
                stock_query="retrato",
                reason="Escena con foto propia",
                spoken_text="Escena con foto propia",
                review_status="green",
            )
        ],
    )
    prof = PodcasterProfile(
        id="p_mix",
        name="Mixto",
        podcast_name="Podcast",
        image_source_mode="mixed",
        render_policy="pause_for_review",
    )

    class _MockLLM:
        settings = type("S", (), {"openrouter_api_key": "sk-or-test"})()

        def chat_vision_json(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            return {
                "verdicts": [
                    {
                        "slot": 1,
                        "status": "failed",
                        "score": 0.2,
                        "issue": "Metáfora literal distinta",
                        "repair_query": "fighter jet cockpit",
                    }
                ]
            }

    fetcher = StockFetcher(Settings(cache_stock_dir=tmp_path / "cache"))
    fetcher.fetch_verified_asset = lambda *a, **kw: ("stk_1", stock_video, "video", {"provider": "pexels"})  # type: ignore[method-assign]

    verify_storyboard_screen_alignment(
        storyboard=sb,
        profile=prof,
        llm=_MockLLM(),  # type: ignore[arg-type]
        stock_fetcher=fetcher,
        settings=Settings(processing_dir=tmp_path),
    )

    assert sb.shots[0].source_type == "custom_image"
    assert sb.shots[0].local_media_path == str(user_img)


def test_stock_fetcher_ambient_only_strict_no_fallback_or_vlm_bypass(tmp_path: Path) -> None:
    sf = StockFetcher(Settings(cache_stock_dir=tmp_path / "stock_cache"), profile_id="proj_clean")
    seen_queries: list[str] = []

    def _fake_pexels_videos(q: str, orientation: str, used: set[str], forbidden: list[str]) -> list[dict[str, Any]]:
        seen_queries.append(q)
        return [
            {
                "asset_id": "px_person",
                "provider": "pexels",
                "media_type": "video",
                "label": "Office meeting with people and laptop",
                "width": 1920,
                "height": 1080,
                "thumb_url": "http://example.invalid/t1.jpg",
                "url": "http://example.invalid/v1.mp4",
                "ext": ".mp4",
            },
            {
                "asset_id": "px_clouds",
                "provider": "pexels",
                "media_type": "video",
                "label": "Dark atmospheric clouds horizon sky",
                "width": 1920,
                "height": 1080,
                "thumb_url": "http://example.invalid/t2.jpg",
                "url": "http://example.invalid/v2.mp4",
                "ext": ".mp4",
            },
        ]

    sf._collect_pexels_videos = _fake_pexels_videos  # type: ignore[method-assign]
    sf._collect_pixabay_videos = lambda *a, **kw: []  # type: ignore[method-assign]
    sf._collect_pexels_photos = lambda *a, **kw: []  # type: ignore[method-assign]
    sf._collect_pixabay_photos = lambda *a, **kw: []  # type: ignore[method-assign]
    sf._vlm_pick_best_candidate = lambda cands, *a, **kw: (None, None)  # type: ignore[method-assign]

    class _MockLLM:
        settings = type("S", (), {"openrouter_api_key": "sk-or-test"})()

    hit = sf.fetch_verified_asset(
        query="dramatic clouds sky empty",
        aspect_ratio="16:9",
        visual_bible={"fallback_query": "FORBIDDEN_THEMATIC_VEHICLE"},
        llm=_MockLLM(),  # type: ignore[arg-type]
        enable_vlm=True,
        allowed_providers=["pexels"],
        ambient_only=True,
    )
    assert hit is None
    assert "FORBIDDEN_THEMATIC_VEHICLE" not in seen_queries


def test_long_pacing_respects_user_window_and_sentence_boundaries() -> None:
    # Build 20s narration with commas inside sentences and clear periods around 8-10s
    words_spec = [
        ("En", 0.0, 0.3), ("aquel", 0.3, 0.7), ("año,", 0.7, 1.1),
        ("mientras", 1.1, 1.6), ("los", 1.6, 1.9), ("ingenieros", 1.9, 2.6), ("revisaban,", 2.6, 3.2),
        ("el", 3.2, 3.5), ("sistema", 3.5, 4.1), ("X-90", 4.1, 4.6), ("seguía", 4.6, 5.2),
        ("avanzando", 5.2, 6.0), ("con", 6.0, 6.4), ("mucha", 6.4, 7.0), ("calma.", 7.0, 8.2),
        ("Después", 8.3, 9.0), ("comenzó", 9.0, 9.7), ("una", 9.7, 10.1), ("nueva", 10.1, 10.7),
        ("etapa,", 10.7, 11.4), ("donde", 11.4, 12.1), ("cada", 12.1, 12.8), ("detalle", 12.8, 13.7),
        ("técnico", 13.7, 14.5), ("importaba", 14.5, 15.5), ("bastante", 15.5, 16.5), ("más.", 16.5, 17.5),
    ]
    words = [WordTimestamp(word=w, start=s, end=e) for w, s, e in words_spec]
    beats = _segment_narrative_visual_beats(
        words,
        visual_bible={"proper_nouns": ["X-90"]},
        is_short=False,
        preset="balanced",
        pace_min=7.0,
        pace_max=12.0,
    )
    assert len(beats) == 2
    assert beats[0]["text"].endswith("calma.")
    assert (beats[0]["end"] - beats[0]["start"]) >= 7.0
    assert beats[1]["text"].endswith("más.")


def test_review_pool_profile_isolation(tmp_path: Path, monkeypatch) -> None:
    cfg = get_settings()
    test_settings = Settings(
        base_dir=cfg.base_dir,
        profiles_dir=tmp_path / "profiles",
        fonts_dir=cfg.fonts_dir,
        music_dir=cfg.music_dir,
        input_dir=tmp_path / "input",
        processing_dir=tmp_path / "processing",
        cache_stock_dir=tmp_path / "cache_stock",
        output_dir=tmp_path / "output",
        ffmpeg_path=cfg.ffmpeg_path,
        ffprobe_path=cfg.ffprobe_path,
    )
    test_settings.ensure_directories()
    jm = JobManager(test_settings)
    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = test_settings
        try:
            r_up_a = client.post(
                "/api/review/pool/upload",
                data={"auto_assign": "false", "profile_id": "proj_alpha"},
                files=[("files", ("alpha_photo.png", _png_bytes(), "image/png"))],
            )
            assert r_up_a.status_code == 200
            r_up_b = client.post(
                "/api/review/pool/upload",
                data={"auto_assign": "false", "profile_id": "proj_beta"},
                files=[("files", ("beta_photo.png", _png_bytes(), "image/png"))],
            )
            assert r_up_b.status_code == 200

            pool_a = client.get("/api/review/pool?profile_id=proj_alpha").json()["items"]
            pool_b = client.get("/api/review/pool?profile_id=proj_beta").json()["items"]
            assert len(pool_a) == 1 and "alpha" in pool_a[0]["filename"]
            assert len(pool_b) == 1 and "beta" in pool_b[0]["filename"]
        finally:
            app.state.job_manager = old_jm
            app.state.settings = old_settings


def test_root_folder_never_merges_distinct_subfolders() -> None:
    cat = [
        {
            "photo_id": "a1",
            "title": "Vista frontal A",
            "filename": "img_01.jpg",
            "folder_chain": ["Root_X10", "SubA"],
            "folder_context": "Root_X10 / SubA",
            "canonical_subject": "Modulo Alpha",
        },
        {
            "photo_id": "a2",
            "title": "Vista lateral A",
            "filename": "img_02.jpg",
            "folder_chain": ["Root_X10", "SubA"],
            "folder_context": "Root_X10 / SubA",
            "canonical_subject": "Modulo Alpha",
        },
        {
            "photo_id": "b1",
            "title": "Vista frontal B",
            "filename": "img_03.jpg",
            "folder_chain": ["Root_X10", "SubB"],
            "folder_context": "Root_X10 / SubB",
            "canonical_subject": "Modulo Beta",
        },
        {
            "photo_id": "b2",
            "title": "Vista lateral B",
            "filename": "img_04.jpg",
            "folder_chain": ["Root_X10", "SubB"],
            "folder_context": "Root_X10 / SubB",
            "canonical_subject": "Modulo Beta",
        },
    ]
    clusters = _build_variant_clusters(cat)
    assert set(clusters["a1"]) == {"a1", "a2"}
    assert set(clusters["b1"]) == {"b1", "b2"}
    assert set(clusters["a1"]) != set(clusters["b1"])


def test_enrich_catalog_creates_flexible_v4_vision_cards(tmp_path: Path) -> None:
    p_path = _save_png(tmp_path / "Root_X10" / "SubA" / "unit_k1_bench.png", (30, 90, 140))

    class _CardLLM:
        settings = type("S", (), {"openrouter_api_key": "sk-or-test"})()

        def chat_vision_json(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            return {
                "items": [
                    {
                        "id": "p_k1",
                        "identity": "Unidad K1 en banco de pruebas",
                        "visual_story": "Primer plano técnico de la unidad K1 montada sobre soporte de laboratorio.",
                        "when_to_use": "Al explicar los ensayos de potencia y rendimiento del sistema K1.",
                        "visible_tags": ["k1", "banco", "laboratorio"],
                        "shot_kind": "closeup",
                        "safe_as_general_broll": False,
                        "vision_mismatch": False,
                    }
                ]
            }

    item = {
        "photo_id": "p_k1",
        "title": "unit k1 bench",
        "filename": "unit_k1_bench.png",
        "abs_path": str(p_path),
        "folder_chain": ["Root_X10", "SubA"],
        "folder_context": "Root_X10 / SubA",
    }
    enrich_catalog_with_vision(
        [item],
        _CardLLM(),
        visual_bible={"episode_topic": "Evolución de motores industriales K1", "narrative_spine": "De prototipo a serie"},
        video_title="Análisis del sistema K1",
        cache_dir=tmp_path,
        profile_id="prof_cards",
    )
    assert item["identity"] == "Unidad K1 en banco de pruebas"
    assert "ensayos de potencia" in item["when_to_use"]
    assert "k1" in item["visible_tags"]
    assert item["shot_kind"] == "closeup"
    cache_file = tmp_path / "_vision_cache" / "prof_cards.json"
    assert cache_file.exists()
    cached_json = json.loads(cache_file.read_text(encoding="utf-8"))
    assert len(cached_json) == 1
    card_val = next(iter(cached_json.values()))
    assert card_val["identity"] == "Unidad K1 en banco de pruebas"
    assert "ensayos de potencia" in card_val["when_to_use"]
    assert "k1" in card_val["visible_tags"]


def test_two_level_catalog_shortlist_narrows_large_repo() -> None:
    catalog: list[dict[str, Any]] = []
    for i in range(55):
        sub = f"Carpeta_{i // 5:02d}"
        if i in (51, 52):
            sub = "Unit_K2_Especial"
        catalog.append(
            {
                "photo_id": f"ph_{i}",
                "title": f"Imagen {i}" if i not in (51, 52) else f"Unit_K2 detalle {i}",
                "filename": f"foto_{i}.jpg" if i not in (51, 52) else f"unit_k2_{i}.jpg",
                "folder_chain": ["Root_Repo", sub],
                "folder_context": f"Root_Repo / {sub}",
                "relative_subpath": sub,
                "identity": f"Elemento {sub}",
                "when_to_use": f"Escenas sobre {sub}",
                "technical_ids": extract_technical_identifiers(f"{sub} {i}"),
            }
        )
    folder_map, shortlist = build_two_level_catalog_shortlist(
        catalog,
        batch_briefs=[
            {
                "text": "Hablamos ahora del diseño térmico de Unit_K2",
                "requested_visual": "Vista técnica de Unit_K2",
                "resolved_entities": ["Unit_K2"],
            }
        ],
        max_items=36,
    )
    assert "Unit_K2_Especial" in folder_map
    assert len(shortlist) <= 36
    sl_ids = {p["photo_id"] for p in shortlist}
    assert "ph_51" in sl_ids and "ph_52" in sl_ids


def test_two_phase_director_saves_top2_alternatives_and_ambient_mixed(tmp_path: Path) -> None:
    photos_dir = tmp_path / "Repo_Test"
    k1_a = _save_png(photos_dir / "Unit_K1" / "k1_main.png", (30, 80, 130))
    k1_b = _save_png(photos_dir / "Unit_K1" / "k1_alt.png", (40, 90, 140))
    k2_a = _save_png(photos_dir / "Unit_K2" / "k2_main.png", (130, 60, 40))

    class _DirectorClassifierLLM:
        settings = type("S", (), {"openrouter_api_key": ""})()

        def __init__(self) -> None:
            self.roles: list[str] = []
            self.stages: list[str] = []

        def chat_json(self, role: str, sys_p: str, usr_p: str, **kwargs: Any) -> dict[str, Any]:
            self.roles.append(role)
            if "Guionista Visual" in sys_p:
                self.stages.append("brief")
                return {
                    "shots": [
                        {
                            "index": 0,
                            "scene_nature": "concrete_subject",
                            "resolved_entities": ["Unit_K1"],
                            "requested_visual": "Primer plano de Unit_K1 en operación",
                            "neutral_mood": "modern_dark",
                            "stock_query": "industrial machine close up",
                            "contextual_broll_query": "dark laboratory light",
                        },
                        {
                            "index": 1,
                            "scene_nature": "abstract_narration",
                            "resolved_entities": [],
                            "requested_visual": "Atmósfera neutra sobria sobre incertidumbre",
                            "neutral_mood": "modern_dark",
                            "stock_query": "dark clouds horizon",
                            "contextual_broll_query": "dark clouds horizon empty",
                        },
                    ]
                }
            self.stages.append("classify")
            cat_ids = []
            import re as _re
            for m in _re.finditer(r"id='([^']+)'[^\n]+archivo='([^']+)'", usr_p):
                cat_ids.append((m.group(1), m.group(2)))
            by_name = {fn: pid for pid, fn in cat_ids}
            return {
                "shots": [
                    {
                        "index": 0,
                        "requested_visual": "Primer plano de Unit_K1 en operación",
                        "candidates": [
                            {"photo_id": by_name["k1_main.png"], "similarity_pct": 92, "reason": "Subcarpeta exacta Unit_K1"},
                            {"photo_id": by_name["k1_alt.png"], "similarity_pct": 81, "reason": "Ángulo alternativo de Unit_K1"},
                            {"photo_id": by_name["k2_main.png"], "similarity_pct": 54, "reason": "Comparativa con Unit_K2"},
                        ],
                        "confidence": "high",
                        "rationale": "Coincidencia exacta con Unit_K1.",
                        "stock_query": "industrial turbine",
                        "contextual_broll_query": "dark mist blur",
                    },
                    {
                        "index": 1,
                        "requested_visual": "Atmósfera neutra sobria sobre incertidumbre",
                        "candidates": [
                            {"photo_id": by_name["k2_main.png"], "similarity_pct": 62, "reason": "Opción temática general"},
                            {"photo_id": by_name["k1_alt.png"], "similarity_pct": 55, "reason": "Plano secundario suave"},
                        ],
                        "confidence": "low",
                        "rationale": "Narración abstracta; mejor plano neutro.",
                        "stock_query": "dark atmospheric fog",
                        "contextual_broll_query": "dark atmospheric fog",
                    },
                ]
            }

    words = [
        WordTimestamp(word="Unit_K1", start=0.0, end=1.2),
        WordTimestamp(word="funciona", start=1.2, end=3.2),
        WordTimestamp(word="bien.", start=3.2, end=7.5),
        WordTimestamp(word="Nadie", start=7.6, end=9.5),
        WordTimestamp(word="sabe", start=9.5, end=11.5),
        WordTimestamp(word="lo", start=11.5, end=13.0),
        WordTimestamp(word="futuro.", start=13.0, end=15.0),
    ]
    clip = ClipCandidate(
        id="clip_01",
        original_title="Análisis técnico",
        clip_type="medium",
        aspect_ratio="16:9",
        score=90,
        slug="analisis-tecnico",
        start_sentence_id="s1",
        end_sentence_id="s2",
        orig_start=0.0,
        orig_end=15.0,
        mapped_words=words,
        edited_duration_sec=15.0,
    )
    prof = PodcasterProfile(
        id="p_test_dir",
        name="Canal Técnico",
        podcast_name="Canal",
        image_source_mode="mixed",
    )
    llm = _DirectorClassifierLLM()
    sb = build_my_folder_storyboard(
        clip=clip,
        profile=prof,
        episode_images=[],
        photos_folder_path=str(photos_dir),
        base_dir=tmp_path,
        llm=llm,  # type: ignore[arg-type]
        visual_bible={"episode_topic": "Sistemas Unit_K1 y Unit_K2"},
        processing_dir=tmp_path,
        mixed_mode=True,
    )
    assert "editorial" in llm.roles
    assert llm.stages == ["brief", "classify"]
    assert len(sb.shots) == 2
    s0, s1 = sb.shots[0], sb.shots[1]
    assert s0.source_type == "custom_image"
    assert Path(s0.local_media_path or "").resolve() == k1_a.resolve()
    assert s0.match_score is not None and s0.match_score >= 88
    assert s0.review_status == "green"
    assert len(s0.suggested_alternatives) == 2
    assert s1.source_type == "stock_video"
    assert s1.review_status == "yellow"
    assert len(s1.suggested_alternatives) == 2


def test_selective_verifier_skips_high_conf_green_and_promotes_alternative(tmp_path: Path) -> None:
    img_green = _save_png(tmp_path / "SubA" / "high_conf.png", (10, 120, 40))
    img_warn = _save_png(tmp_path / "SubB" / "warn_curr.png", (120, 40, 20))
    img_alt1 = _save_png(tmp_path / "SubA" / "alt_better.png", (20, 80, 160))

    sb = StoryboardPlan(
        clip_id="clip_v",
        aspect_ratio="16:9",
        duration=16.0,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=8.0,
                source_type="custom_image",
                local_media_path=str(img_green),
                custom_image_filename=img_green.name,
                reason="Escena confirmada",
                spoken_text="Escena confirmada",
                review_status="green",
                match_score=92,
            ),
            StoryboardShot(
                id="shot_02",
                start=8.0,
                end=16.0,
                source_type="custom_image",
                local_media_path=str(img_warn),
                custom_image_filename=img_warn.name,
                reason="Escena dudosa",
                spoken_text="Menciona exactamente SubA",
                review_status="yellow",
                match_score=64,
                suggested_alternatives=[
                    ShotAlternative(
                        photo_id="alt_1",
                        abs_path=str(img_alt1),
                        filename=img_alt1.name,
                        title="alt_better",
                        folder_context="SubA",
                        match_score=82,
                        reason="Subcarpeta SubA correcta",
                    )
                ],
            ),
        ],
    )
    prof = PodcasterProfile(
        id="p_verif",
        name="Verif",
        podcast_name="Pod",
        image_source_mode="mixed",
    )

    class _AwareVerifierLLM:
        settings = type("S", (), {"openrouter_api_key": "sk-or-test"})()

        def __init__(self) -> None:
            self.seen_user_texts: list[str] = []

        def chat_vision_json(self, role: str, sys_p: str, user_text: str, imgs: list[bytes], **kwargs: Any) -> dict[str, Any]:
            self.seen_user_texts.append(user_text)
            return {
                "verdicts": [
                    {
                        "slot": 1,
                        "status": "failed",
                        "score": 0.25,
                        "prefer_alternative": 1,
                        "issue": "La alternativa 1 coincide mejor con SubA.",
                        "repair_query": "neutral dark sky",
                    }
                ]
            }

    vllm = _AwareVerifierLLM()
    stats = verify_storyboard_screen_alignment(
        storyboard=sb,
        profile=prof,
        llm=vllm,  # type: ignore[arg-type]
        visual_bible={"episode_topic": "Tema técnico"},
        episode_name="Ep 1",
    )
    assert len(vllm.seen_user_texts) == 1
    assert "shot_01" not in vllm.seen_user_texts[0]
    assert "carpeta='SubB'" in vllm.seen_user_texts[0]
    assert "parecido=64%" in vllm.seen_user_texts[0]
    assert sb.shots[0].verification_status == "verified"
    assert Path(sb.shots[1].local_media_path or "").resolve() == img_alt1.resolve()
    assert sb.shots[1].review_status == "yellow"
    assert any(Path(a.abs_path).resolve() == img_warn.resolve() for a in sb.shots[1].suggested_alternatives)
    assert stats["repaired"] == 1


def test_assign_from_path_swaps_alternative_and_serves_local_image(tmp_path: Path) -> None:
    cfg = get_settings()
    test_settings = Settings(
        base_dir=cfg.base_dir,
        profiles_dir=tmp_path / "profiles",
        fonts_dir=cfg.fonts_dir,
        music_dir=cfg.music_dir,
        input_dir=tmp_path / "input",
        processing_dir=tmp_path / "processing",
        cache_stock_dir=tmp_path / "cache_stock",
        output_dir=tmp_path / "output",
        ffmpeg_path=cfg.ffmpeg_path,
        ffprobe_path=cfg.ffprobe_path,
    )
    test_settings.ensure_directories()
    jm = JobManager(test_settings)
    prof = PodcasterProfile(id="prof_swap", name="Canal Swap", podcast_name="Pod Swap")
    jm.store.save_profile(prof)
    user_photos = tmp_path / "external_bank" / "SubA"
    img_old = _save_png(user_photos / "old.png", (80, 30, 30))
    img_alt = _save_png(user_photos / "alt.png", (30, 120, 60))

    from backend.models.job import JobState

    job = JobState(
        job_id="job_swap_alt",
        profile_id=prof.id,
        episode_name="Ep Swap",
        source_audio_path=str(tmp_path / "ep.mp3"),
        photos_folder_path=str(tmp_path / "external_bank"),
        clips=[
            ClipCandidate(
                id="clip_01",
                original_title="Clip Swap",
                clip_type="short_cliffhanger",
                aspect_ratio="9:16",
                score=88,
                slug="clip-swap",
                start_sentence_id="s1",
                end_sentence_id="s1",
                orig_start=0.0,
                orig_end=5.0,
                storyboard=StoryboardPlan(
                    clip_id="clip_01",
                    aspect_ratio="9:16",
                    duration=5.0,
                    shots=[
                        StoryboardShot(
                            id="shot_01",
                            start=0.0,
                            end=5.0,
                            source_type="custom_image",
                            local_media_path=str(img_old),
                            custom_image_filename="old.png",
                            review_status="yellow",
                            match_score=65,
                            suggested_alternatives=[
                                ShotAlternative(
                                    photo_id="alt_p",
                                    abs_path=str(img_alt),
                                    filename="alt.png",
                                    title="alt",
                                    folder_context="SubA",
                                    match_score=84,
                                    reason="Mejor encuadre",
                                )
                            ],
                        )
                    ],
                ),
            )
        ],
    )
    jm._save_job(job)

    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = test_settings
        try:
            r_img = client.get("/api/media/local-image", params={"path": str(img_alt), "job_id": job.job_id})
            assert r_img.status_code == 200

            r_swap = client.post(
                "/api/review/assign-from-path",
                json={
                    "job_id": job.job_id,
                    "clip_id": "clip_01",
                    "shot_id": "shot_01",
                    "abs_path": str(img_alt),
                    "title": "alt",
                    "match_score": 84,
                },
            )
            assert r_swap.status_code == 200
            upd_shot = r_swap.json()["clips"][0]["storyboard"]["shots"][0]
            assert upd_shot["review_status"] == "green"
            assert upd_shot["match_score"] == 84
            assert Path(upd_shot["local_media_path"]).resolve() == img_alt.resolve()
            assert len(upd_shot["image_history"]) == 1
            assert any(Path(a["abs_path"]).resolve() == img_old.resolve() for a in upd_shot["suggested_alternatives"])
        finally:
            app.state.job_manager = old_jm
            app.state.settings = old_settings


def test_explicit_classifier_none_not_overridden_by_lexical_in_mixed(tmp_path: Path) -> None:
    photos_dir = tmp_path / "Repo_Strict"
    _save_png(photos_dir / "VARIOS" / "sistema_industrial.png", (30, 80, 120))
    _save_png(photos_dir / "UNIT_K1" / "k1_proto.png", (50, 90, 140))

    class _NoneClassifierLLM:
        settings = type("S", (), {"openrouter_api_key": ""})()

        def chat_json(self, role: str, sys_p: str, usr_p: str, **kwargs: Any) -> dict[str, Any]:
            if "Guionista Visual" in sys_p:
                return {
                    "shots": [
                        {
                            "index": 0,
                            "scene_nature": "abstract_narration",
                            "resolved_entities": [],
                            "requested_visual": "Atmósfera industrial sobria y neutra",
                            "neutral_mood": "modern_dark",
                            "stock_query": "dark mist light",
                            "contextual_broll_query": "dark clouds horizon empty",
                        }
                    ]
                }
            return {
                "shots": [
                    {
                        "index": 0,
                        "requested_visual": "Atmósfera industrial sobria y neutra",
                        "candidates": [],
                        "exact_photo_ids": [],
                        "thematic_photo_ids": [],
                        "matched_photo_id": None,
                        "confidence": "none",
                        "rationale": "Narración abstracta; no hay fotos adecuadas.",
                        "stock_query": "dark clouds sky",
                        "contextual_broll_query": "dark mist blur",
                    }
                ]
            }

    words = [
        WordTimestamp(word="El", start=0.0, end=0.8),
        WordTimestamp(word="sistema", start=0.8, end=2.0),
        WordTimestamp(word="industrial", start=2.0, end=4.0),
        WordTimestamp(word="creció.", start=4.0, end=7.5),
    ]
    clip = ClipCandidate(
        id="clip_none",
        original_title="Narración abstracta",
        clip_type="medium",
        aspect_ratio="16:9",
        score=85,
        slug="narracion-abstracta",
        start_sentence_id="s1",
        end_sentence_id="s1",
        orig_start=0.0,
        orig_end=7.5,
        mapped_words=words,
        edited_duration_sec=7.5,
    )
    prof = PodcasterProfile(
        id="p_strict_none",
        name="Canal",
        podcast_name="Canal",
        image_source_mode="mixed",
    )
    sb = build_my_folder_storyboard(
        clip=clip,
        profile=prof,
        episode_images=[],
        photos_folder_path=str(photos_dir),
        base_dir=tmp_path,
        llm=_NoneClassifierLLM(),  # type: ignore[arg-type]
        visual_bible={"episode_topic": "Economía e industria"},
        processing_dir=tmp_path,
        mixed_mode=True,
    )
    assert len(sb.shots) == 1
    assert sb.shots[0].source_type == "stock_video"
    assert sb.shots[0].review_status == "yellow"


def test_similarity_pct_75_without_tech_code_not_inflated_to_green() -> None:
    catalog = [
        {
            "photo_id": "ph_gen",
            "title": "Planta industrial moderna",
            "filename": "planta_industrial.jpg",
            "folder_context": "Repo / VARIOS",
            "folder_chain": ["Repo", "VARIOS"],
            "relative_subpath": "VARIOS",
            "canonical_subject": "Planta industrial moderna",
            "identity": "Planta industrial moderna",
            "visual_story": "Nave de producción con maquinaria automatizada",
            "when_to_use": "Explicar crecimiento económico e industrial",
            "visible_tags": ["planta", "industrial", "crecimiento"],
            "shot_kind": "wide",
            "safe_as_general_broll": True,
            "technical_ids": [],
        }
    ]
    chunks = [
        {
            "spoken_text": "La economía industrial creció de forma sostenida durante la década",
            "visual_suggestion": "Crecimiento económico en planta industrial",
            "scene_nature": "general_topic",
            "key_entities": [],
        }
    ]
    res = assign_photos_with_rotation(
        scene_count=1,
        catalog=catalog,
        llm_match_by_idx={0: {"candidates": [{"photo_id": "ph_gen", "similarity_pct": 75, "reason": "Temático"}]}},
        allow_general_fallback=False,
        chunks=chunks,
        green_threshold=88,
    )
    assert res[0]["photo"]["photo_id"] == "ph_gen"
    assert res[0]["match_score"] < 88
    assert res[0]["status"] == "yellow"


def test_vlm_identified_tech_code_bridging_and_round_robin_shortlist() -> None:
    catalog: list[dict[str, Any]] = []
    for i in range(55):
        sub = f"Bloque_{i // 10:02d}"
        catalog.append(
            {
                "photo_id": f"bulk_{i}",
                "title": f"Elemento alfa {i}",
                "filename": f"elemento_alfa_{i}.jpg",
                "folder_chain": ["Root_X", sub],
                "folder_context": f"Root_X / {sub}",
                "relative_subpath": sub,
                "identity": f"Elemento alfa numero {i}",
                "when_to_use": "Escenas generales alfa",
                "visible_tags": ["alfa", "modulo"],
                "technical_ids": [],
            }
        )
    # 1-of-1 photo inside bucket folder with a generic/typo filename, identified by VLM card as MK-9
    mk9_item = {
        "photo_id": "ph_mk9",
        "title": "foto rara 01",
        "filename": "img_typo_01.jpg",
        "folder_chain": ["Root_X", "SISTEMAS"],
        "folder_context": "Root_X / SISTEMAS",
        "relative_subpath": "SISTEMAS",
        "identity": "Diagrama técnico del módulo MK-9",
        "visual_story": "Esquema técnico detallado del controlador MK-9",
        "when_to_use": "Explicar el controlador MK-9",
        "visible_tags": ["MK-9", "diagrama", "controlador"],
        "shot_kind": "diagram",
        "technical_ids": extract_technical_identifiers("img_typo_01"),
    }
    catalog.append(mk9_item)

    # Verify VLM tech-code bridging boosts MK-9 affinity strongly
    delta, stand = score_folder_and_tech_affinity(
        {"spoken_text": "El módulo MK-9 mejora la estabilidad", "visual_suggestion": "Esquema del MK-9", "key_entities": ["MK-9"]},
        mk9_item,
    )
    assert delta >= 10
    assert stand >= 50

    # Verify 12-scene batch with heavy first scenes does NOT starve scene 11 requesting MK-9
    batch_briefs = [
        {"text": f"Elemento alfa {i} en operación", "requested_visual": f"Vista de elemento alfa {i}", "key_entities": ["alfa"]}
        for i in range(11)
    ]
    batch_briefs.append(
        {"text": "El controlador técnico MK-9 fue clave", "requested_visual": "Diagrama del MK-9", "key_entities": ["MK-9"]}
    )
    _, shortlist = build_two_level_catalog_shortlist(catalog, batch_briefs, max_items=36)
    assert len(shortlist) <= 36
    assert any(it["photo_id"] == "ph_mk9" for it in shortlist)
