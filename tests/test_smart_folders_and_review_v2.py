"""Tests for recursive folder scanning, multi-format images, variant rotation, review pool tree, bulk actions, single-clip render, and subtitle burning."""

from __future__ import annotations

import io
import json
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

import backend.api.routes_media as rm_mod
from backend.config import get_settings
from backend.core.image_utils import ensure_browser_previewable_path, normalize_uploaded_image
from backend.core.photo_intelligence import assign_photos_with_rotation
from backend.core.pipeline import JobManager
from backend.core.visual_director import auto_assign_review_images, scan_user_photos_folder
from backend.main import app
from backend.models.job import (
    ClipCandidate,
    EditableSubtitleLine,
    JobState,
    StoryboardPlan,
    StoryboardShot,
)
from backend.models.profile import PodcasterProfile


def _make_image_bytes(fmt: str = "PNG", color: tuple[int, int, int] = (40, 100, 160)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (640, 480), color).save(buf, format=fmt)
    return buf.getvalue()


def _isolated_settings(base: Path):
    return get_settings().model_copy(
        update={
            "base_dir": base,
            "profiles_dir": base / "profiles",
            "fonts_dir": base / "profiles" / "_fonts",
            "input_dir": base / "input",
            "processing_dir": base / "processing",
            "cache_stock_dir": base / "cache" / "stock",
            "output_dir": base / "output",
            "openrouter_api_key": "",
            "pexels_api_key": "",
            "pixabay_api_key": "",
        }
    )


def test_recursive_folder_scan_and_multi_format_images(tmp_path) -> None:
    base = Path(tmp_path)
    root = base / "Coleccion_Aviacion"
    deep1 = root / "Aliados" / "Reino Unido" / "Cazas" / "Spitfire"
    deep2 = root / "Eje" / "Alemania"
    deep1.mkdir(parents=True)
    deep2.mkdir(parents=True)

    (root / "portada.png").write_bytes(_make_image_bytes("PNG"))
    (deep1 / "spitfire_1.webp").write_bytes(_make_image_bytes("WEBP"))
    (deep1 / "spitfire_2.bmp").write_bytes(_make_image_bytes("BMP"))
    (deep2 / "bf109.tiff").write_bytes(_make_image_bytes("TIFF"))
    (deep2 / "radar.gif").write_bytes(_make_image_bytes("GIF"))

    # Optional HEIC verification if pillow_heif encoder is available
    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
        (deep1 / "iphone_pic.heic").write_bytes(_make_image_bytes("HEIF"))
        heic_created = True
    except Exception:
        heic_created = False

    scanned = scan_user_photos_folder(str(root), base)
    names = {it["filename"] for it in scanned}
    assert {"portada.png", "spitfire_1.webp", "spitfire_2.bmp", "bf109.tiff", "radar.gif"}.issubset(names)
    if heic_created:
        assert "iphone_pic.heic" in names

    spit = next(it for it in scanned if it["filename"] == "spitfire_1.webp")
    assert spit["folder_chain"] == ["Coleccion_Aviacion", "Aliados", "Reino Unido", "Cazas", "Spitfire"]

    # Transcoding BMP/TIFF to browser-previewable JPEG and normalizing uploaded images
    preview_jpg = ensure_browser_previewable_path(Path(spit["abs_path"]).with_name("spitfire_2.bmp"), base / "thumb_cache")
    assert preview_jpg.suffix.lower() == ".jpg" and preview_jpg.exists()

    norm_out = normalize_uploaded_image(_make_image_bytes("TIFF"), "foto_raw.tiff", base / "norm", "img_norm")
    assert norm_out.suffix.lower() == ".jpg" and norm_out.exists()


def test_variant_rotation_and_green_protection() -> None:
    catalog = [
        {"photo_id": "p1", "title": "Elon Musk 1", "filename": "elon_1.png", "abs_path": "/tmp/elon_1.png", "canonical_subject": "Elon Musk", "shot_kind": "portrait", "safe_as_general_broll": True},
        {"photo_id": "p2", "title": "Elon Musk 2", "filename": "elon_2.png", "abs_path": "/tmp/elon_2.png", "canonical_subject": "Elon Musk", "shot_kind": "wide", "safe_as_general_broll": True},
        {"photo_id": "p3", "title": "Elon Musk 3", "filename": "elon_3.png", "abs_path": "/tmp/elon_3.png", "canonical_subject": "Elon Musk", "shot_kind": "closeup", "safe_as_general_broll": True},
    ]
    # LLM only lists p1, but cluster expansion must discover p2 & p3 and rotate all 3 before repeating
    matches = {i: {"exact_photo_ids": ["p1"], "thematic_photo_ids": []} for i in range(5)}
    slots = assign_photos_with_rotation(scene_count=5, catalog=catalog, llm_match_by_idx=matches)
    chosen_ids = [s["photo"]["photo_id"] for s in slots]
    assert set(chosen_ids[:3]) == {"p1", "p2", "p3"}
    assert all(chosen_ids[i] != chosen_ids[i - 1] for i in range(1, len(chosen_ids)))


def test_review_pool_tree_bulk_actions_and_single_clip_render(tmp_path, monkeypatch) -> None:
    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)

    prof = PodcasterProfile(
        id="p_v2",
        name="Proyecto V2",
        podcast_name="Proyecto V2",
        project_type="podcast_repurposing",
        image_source_mode="manual",
    )
    prof.subtitles.enabled = False
    assert prof.subtitles.enabled is False
    jm.store.save_profile(prof)

    existing_green = base / "fija_verde.png"
    existing_green.write_bytes(_make_image_bytes("PNG", (20, 160, 60)))

    wav1 = base / "c1.wav"
    wav1.write_bytes(b"RIFF" + b"\x00" * 64)

    job = JobState(
        job_id="job_v2_test",
        profile_id=prof.id,
        episode_name="Ep Test",
        source_audio_path=str(base / "src.mp3"),
        status="awaiting_review",
        subtitles_enabled=False,
        clips=[
            ClipCandidate(
                id="c1",
                clip_type="short_conclusive",
                aspect_ratio="9:16",
                score=92,
                slug="clip-1",
                start_sentence_id="S1",
                end_sentence_id="S2",
                orig_start=0.0,
                orig_end=10.0,
                clean_wav_path=str(wav1),
                ass_path=str(base / "subs.ass"),
                subtitle_lines=[EditableSubtitleLine(index=1, start=0.0, end=2.0, text="Hola mundo")],
                storyboard=StoryboardPlan(
                    clip_id="c1",
                    aspect_ratio="9:16",
                    duration=10.0,
                    shots=[
                        StoryboardShot(
                            id="shot_01",
                            start=0.0,
                            end=5.0,
                            source_type="custom_image",
                            local_media_path=str(existing_green),
                            visual_suggestion="Foto fija en verde",
                            review_status="green",
                        ),
                        StoryboardShot(
                            id="shot_02",
                            start=5.0,
                            end=10.0,
                            source_type="manual_empty",
                            visual_suggestion="Cohete Saturno",
                            review_status="red",
                        ),
                    ],
                ),
            ),
            ClipCandidate(
                id="c2",
                clip_type="short_cliffhanger",
                aspect_ratio="9:16",
                score=88,
                slug="clip-2",
                start_sentence_id="S3",
                end_sentence_id="S4",
                orig_start=10.0,
                orig_end=20.0,
                clean_wav_path=str(wav1),
                storyboard=StoryboardPlan(
                    clip_id="c2",
                    aspect_ratio="9:16",
                    duration=10.0,
                    shots=[
                        StoryboardShot(
                            id="shot_01",
                            start=0.0,
                            end=10.0,
                            source_type="manual_empty",
                            visual_suggestion="Cohete Saturno",
                            review_status="red",
                        )
                    ],
                ),
            ),
        ],
    )
    jm._save_job(job)

    # Test auto_assign_review_images with clip_ids filter + green protection
    saturno_img = base / "saturno_cohete.png"
    saturno_img.write_bytes(_make_image_bytes("PNG"))
    res_auto = auto_assign_review_images(
        [job],
        [{"id": "sat_1", "title": "Cohete Saturno", "filename": "saturno_cohete.png", "abs_path": str(saturno_img)}],
        clip_ids={"c1"},
        overwrite_green=False,
    )
    assert res_auto["assigned_count"] == 1
    assert Path(job.clips[0].storyboard.shots[0].local_media_path).resolve() == existing_green.resolve()
    assert job.clips[0].storyboard.shots[1].review_status == "green"
    assert job.clips[1].storyboard.shots[0].review_status == "red"
    jm._save_job(job)

    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg)
    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        try:
            # Nested folder upload into pool preserving folder_tree
            r_up = client.post(
                "/api/review/pool/upload",
                data={
                    "auto_assign": "false",
                    "relative_paths_json": json.dumps(["Historia/Espacio/Apolo/lunar_1.webp"]),
                },
                files=[("files", ("lunar_1.webp", _make_image_bytes("WEBP"), "image/webp"))],
            )
            assert r_up.status_code == 200
            pool = r_up.json()["pool"]
            lunar = next(p for p in pool if "lunar" in p["filename"])
            assert lunar["folder_tree"] == ["Historia", "Espacio", "Apolo"]

            # Remove individual item
            r_del_item = client.post("/api/review/pool/remove-item", json={"abs_path": lunar["abs_path"]})
            assert r_del_item.status_code == 200
            assert not any(p["abs_path"] == lunar["abs_path"] for p in r_del_item.json()["pool"])

            # Bulk action: mark green shot as yellow, then approve back to green
            r_bulk = client.post(
                "/api/review/shots/bulk-action",
                json={
                    "action": "mark_yellow",
                    "targets": [{"job_id": job.job_id, "clip_id": "c1", "shot_id": "shot_01"}],
                },
            )
            assert r_bulk.status_code == 200
            assert r_bulk.json()["updated_count"] == 1
            assert jm.load_job(job.job_id).clips[0].storyboard.shots[0].review_status == "yellow"

            r_bulk_ok = client.post(
                "/api/review/shots/bulk-action",
                json={
                    "action": "approve_green",
                    "targets": [{"job_id": job.job_id, "clip_id": "c1", "shot_id": "shot_01"}],
                },
            )
            assert r_bulk_ok.status_code == 200
            assert jm.load_job(job.job_id).clips[0].storyboard.shots[0].review_status == "green"

            # Single-clip render while c2 still has red shots -> keeps job in awaiting_review
            def _fake_render_final(clip, profile, output_mp4, thumbnail_jpg, **kwargs):
                output_mp4.parent.mkdir(parents=True, exist_ok=True)
                output_mp4.write_bytes(b"MP4DUMMY")
                thumbnail_jpg.write_bytes(_make_image_bytes("JPEG"))
                return output_mp4, thumbnail_jpg

            import backend.core.pipeline as pl_mod

            monkeypatch.setattr(pl_mod, "render_final_video", _fake_render_final)
            monkeypatch.setattr(pl_mod, "get_audio_duration", lambda *a, **k: 10.0)

            r_single = client.post(f"/api/jobs/{job.job_id}/clips/c1/render")
            assert r_single.status_code == 200
            th = jm._active_threads.get(job.job_id)
            if th is not None:
                th.join(timeout=5.0)
            after_j = jm.load_job(job.job_id)
            assert after_j.status == "awaiting_review"
            assert after_j.clips[0].render_completed is True
            assert after_j.clips[0].burned_subtitles is False
            assert after_j.clips[1].render_completed is False

            # Gallery reflects burned_subtitles=False and burn-subtitles endpoint upgrades it to True
            r_gal = client.get("/api/media/gallery")
            assert r_gal.status_code == 200
            gal_items = r_gal.json()
            assert len(gal_items) == 1
            assert gal_items[0]["burned_subtitles"] is False

            monkeypatch.setattr(rm_mod, "burn_subtitles_onto_video", lambda mp4_path, **k: mp4_path)
            r_burn = client.post(
                "/api/media/burn-subtitles",
                json={"video_url": gal_items[0]["video_url"], "profile_id": prof.id},
            )
            assert r_burn.status_code == 200
            assert r_burn.json()["burned_subtitles"] is True

            # Calling burn-subtitles again must be rejected (already has subtitles)
            r_burn_again = client.post(
                "/api/media/burn-subtitles",
                json={"video_url": gal_items[0]["video_url"], "profile_id": prof.id},
            )
            assert r_burn_again.status_code == 400
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


def test_bucket_folders_not_merged_and_batched_my_folder_and_pool_subfolders(tmp_path) -> None:
    from backend.core.openrouter_client import OpenRouterClient
    from backend.core.photo_intelligence import _build_variant_clusters
    from backend.core.visual_director import build_my_folder_storyboard
    from backend.models.job import EDLPlan, WordTimestamp

    base = Path(tmp_path)
    j10_root = base / "J10"
    (j10_root / "VARIOS").mkdir(parents=True)
    (j10_root / "SISTEMAS").mkdir(parents=True)
    (j10_root / "RAFALE").mkdir(parents=True)

    (j10_root / "VARIOS" / "INGENIERO DORMIDO.png").write_bytes(_make_image_bytes("PNG"))
    (j10_root / "VARIOS" / "CACHEMIRA 1.jpg").write_bytes(_make_image_bytes("JPEG"))
    (j10_root / "SISTEMAS" / "VS 10.jpg").write_bytes(_make_image_bytes("JPEG"))
    (j10_root / "SISTEMAS" / "AL-31.jpg").write_bytes(_make_image_bytes("JPEG"))
    (j10_root / "RAFALE" / "RAFALE 1.jpg").write_bytes(_make_image_bytes("JPEG"))
    (j10_root / "RAFALE" / "RAFALE 2.jpg").write_bytes(_make_image_bytes("JPEG"))
    (j10_root / "RAFALE" / "RAFALE 3.jpg").write_bytes(_make_image_bytes("JPEG"))

    scanned = scan_user_photos_folder(str(j10_root), base)
    assert len(scanned) == 7
    clusters = _build_variant_clusters(scanned)
    by_name = {it["filename"]: it["photo_id"] for it in scanned}

    # VARIOS & SISTEMAS bucket folders must NOT merge unrelated items
    assert clusters[by_name["INGENIERO DORMIDO.png"]] == [by_name["INGENIERO DORMIDO.png"]]
    assert clusters[by_name["CACHEMIRA 1.jpg"]] == [by_name["CACHEMIRA 1.jpg"]]
    assert clusters[by_name["VS 10.jpg"]] == [by_name["VS 10.jpg"]]
    assert clusters[by_name["AL-31.jpg"]] == [by_name["AL-31.jpg"]]

    # Specific folder RAFALE must still cluster all 3 Rafale variants together
    rafale_cluster = set(clusters[by_name["RAFALE 1.jpg"]])
    assert rafale_cluster == {by_name["RAFALE 1.jpg"], by_name["RAFALE 2.jpg"], by_name["RAFALE 3.jpg"]}

    # Verify multi-batch execution (>20 chunks triggers batched LLM calls) and 100% scene matching
    cfg = _isolated_settings(base)
    cfg = cfg.model_copy(update={"openrouter_api_key": "sk-or-fake"})

    class _BatchLLM(OpenRouterClient):
        def __init__(self):
            self.settings = cfg
            self.calls = 0

        def chat_json(self, role, system_prompt, user_prompt, temperature=0.2, max_tokens=4096, stage=""):
            self.calls += 1
            # Return matches for each chunk line listed in this batch
            import re

            idxs = [int(m.group(1)) for m in re.finditer(r"^\[(\d+)\]\s+\[", user_prompt, flags=re.MULTILINE)]
            return {
                "shots": [
                    {
                        "index": i,
                        "exact_photo_ids": [by_name["RAFALE 1.jpg"]],
                        "thematic_photo_ids": [],
                        "matched_photo_id": by_name["RAFALE 1.jpg"],
                        "confidence": "high",
                        "stock_query": "fighter jet",
                        "contextual_broll_query": "fighter jet sky",
                        "visual_suggestion": f"Caza Rafale en vuelo escena {i}",
                    }
                    for i in idxs
                ]
            }

    words = []
    t = 0.0
    for s_i in range(42):
        for w_txt in ("El", "caza", "Rafale", "vuela."):
            words.append(WordTimestamp(word=w_txt, start=t, end=t + 1.8))
            t += 1.9

    clip = ClipCandidate(
        id="c_batch",
        clip_type="full_content",
        aspect_ratio="16:9",
        score=95,
        slug="batch-test",
        start_sentence_id="S1",
        end_sentence_id="S42",
        orig_start=0.0,
        orig_end=t,
        edl=EDLPlan(clip_id="c_batch", orig_clip_start=0.0, orig_clip_end=t, orig_duration=t, edited_duration=t),
        mapped_words=words,
    )
    prof = PodcasterProfile(
        id="prof_batch",
        name="Aviacion",
        podcast_name="Aviacion",
        project_type="content_creation",
        image_source_mode="my_folder",
        photos_folder_path=str(j10_root),
    )
    llm = _BatchLLM()
    sb = build_my_folder_storyboard(
        clip=clip,
        profile=prof,
        episode_images=[],
        photos_folder_path=str(j10_root),
        base_dir=base,
        llm=llm,
        visual_bible={"episode_topic": "Rafale"},
    )
    assert llm.calls >= 2
    assert len(sb.shots) >= 21
    assert all(sh.source_type == "custom_image" for sh in sb.shots)
    # First 3 unique Rafale variants are green ("Máxima fiabilidad"); subsequent repeats are surfaced as yellow
    assert sum(1 for sh in sb.shots if sh.review_status == "green") == 3
    assert any("repetida" in (sh.ai_decision_badge or "").lower() for sh in sb.shots if sh.review_status == "yellow")

    # Verify _build_review_pool_list includes awaiting_review job photos_folder_path subfolders and real names
    jm = JobManager(cfg)
    jm.store.save_profile(prof)
    job = JobState(
        job_id="job_pool_subfolders",
        profile_id=prof.id,
        episode_name="Ep J10",
        source_audio_path=str(base / "a.mp3"),
        image_source_mode="my_folder",
        photos_folder_path=str(j10_root),
        status="awaiting_review",
        clips=[clip.model_copy(update={"storyboard": sb})],
    )
    jm._save_job(job)

    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        r_pool = client.get("/api/review/pool")
        assert r_pool.status_code == 200
        items = r_pool.json()["items"]
        trees = {tuple(it["folder_tree"]) for it in items}
        assert ("J10", "VARIOS") in trees
        assert ("J10", "SISTEMAS") in trees
        assert ("J10", "RAFALE") in trees
        dorm = next(it for it in items if it["filename"] == "INGENIERO DORMIDO.png")
        assert dorm["title"] == "INGENIERO DORMIDO"


def test_edl_fast_concat_zero_drift_and_continuous_ken_burns_and_repeat_downgrade() -> None:
    from backend.core.audio_editor import build_edl_for_spans
    from backend.core.video_renderer import _build_ken_burns_vf
    from backend.core.visual_director import _build_ai_decision_fields
    from backend.models.job import WordTimestamp
    from backend.models.profile import AudioEditConfig

    # 1. >20 segments triggers fast_concat -> crossfade_in_sec MUST be 0.0 (zero drift)
    silences = [(i * 10.0 + 8.0, i * 10.0 + 9.5) for i in range(25)]
    words = [
        WordTimestamp(word=f"w{i}", start=i * 10.0 + 1.0, end=i * 10.0 + 2.0)
        for i in range(25)
    ]
    edl, _, mapped = build_edl_for_spans(
        clip_id="c_long",
        spans=[(0.0, 250.0)],
        words=words,
        silence_intervals=silences,
        audio_config=AudioEditConfig(remove_silences=True, min_silence_sec=0.5, crossfade_ms=40),
    )
    assert len(edl.segments) > 20
    assert all(seg.crossfade_in_sec == 0.0 for seg in edl.segments)
    exact_sum = sum(seg.orig_end - seg.orig_start for seg in edl.segments)
    assert abs(edl.edited_duration - exact_sum) < 0.005
    assert mapped and mapped[-1].end <= edl.edited_duration + 0.01

    # 2. Continuous Ken Burns across 4 alternating moves (never freezes at 4s)
    vfs = [_build_ken_burns_vf(frames=360, width=1920, height=1080, shot_idx=i) for i in range(4)]
    assert len(set(vfs)) == 4
    assert all("min(on/359,1)" in vf and "d=360" in vf for vf in vfs)

    # 3. Repeated photo is downgraded to yellow with clear incident badge
    catalog = [
        {"photo_id": "p1", "title": "AL-31", "filename": "AL-31.jpg", "abs_path": "/x/AL-31.jpg", "folder_chain": ["SISTEMAS"], "folder_context": "SISTEMAS"},
    ]
    assigned = assign_photos_with_rotation(
        scene_count=2,
        catalog=catalog,
        llm_match_by_idx={
            0: {"exact_photo_ids": ["p1"], "confidence": "high"},
            1: {"exact_photo_ids": ["p1"], "confidence": "high"},
        },
        allow_general_fallback=True,
    )
    assert assigned[0]["status"] == "green" and assigned[0]["is_repeat"] is False
    assert assigned[1]["status"] == "yellow" and assigned[1]["is_repeat"] is True
    assert assigned[1]["repeated_from_scene"] == 1

    st, req, badge, detail, note = _build_ai_decision_fields(
        requested_visual="Motor ruso AL-31FN en detalle",
        chosen_photo=catalog[0],
        tier="exact",
        is_repeat=True,
        repeated_from_scene=1,
    )
    assert st == "yellow"
    assert "repetida" in badge.lower()
    assert "#1" in badge
    assert "Motor ruso AL-31FN" in note and "AL-31" in note

