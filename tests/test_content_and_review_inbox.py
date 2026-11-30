"""Tests for content_creation dual-track pipeline, image modes, and Bandeja de Revisión APIs."""

from __future__ import annotations

import io
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image

import backend.api.routes_media as rm_mod
import backend.core.pipeline as pl_mod
from backend.config import get_settings
from backend.core.openrouter_client import OpenRouterClient
from backend.core.pipeline import JobManager
from backend.main import app
from backend.models.job import SentenceSegment, WordTimestamp
from backend.models.profile import PodcasterProfile


def _make_png_bytes(color: tuple[int, int, int] = (40, 90, 140)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (640, 360), color).save(buf, format="PNG")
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
            "openrouter_api_key": "sk-or-test-dummy",
            "pexels_api_key": "",
            "pixabay_api_key": "",
        }
    )


def _mock_audio_and_whisper(monkeypatch, duration_sec: float, sentences: list[SentenceSegment]) -> None:
    def _fake_llm(*args, **kwargs):
        user_text = str(kwargs.get("user_content") or (args[2] if len(args) > 2 else ""))
        if "FOTOS DISPONIBLES EN CARPETA DEL USUARIO:" in user_text:
            for line in user_text.splitlines():
                if "saturno_cohete_1969.png" in line and "id='" in line:
                    pid = line.split("id='", 1)[1].split("'", 1)[0]
                    return {
                        "shots": [
                            {
                                "index": 0,
                                "matched_photo_id": pid,
                                "confidence": "high",
                                "stock_query": "saturn rocket launch",
                            }
                        ]
                    }
        return {}

    monkeypatch.setattr(OpenRouterClient, "_execute_with_fallback", _fake_llm)
    words: list[WordTimestamp] = []
    for sent in sentences:
        tokens = [tok for tok in sent.text.split() if tok.strip()]
        if not tokens:
            continue
        step = max(0.05, (sent.end - sent.start) / len(tokens))
        for idx, tok in enumerate(tokens):
            ws = round(sent.start + idx * step, 3)
            we = round(min(sent.end, ws + step * 0.9), 3)
            words.append(WordTimestamp(word=tok, start=ws, end=max(ws + 0.02, we), probability=0.98))

    monkeypatch.setattr(pl_mod, "get_audio_duration", lambda *a, **k: duration_sec)
    monkeypatch.setattr(
        pl_mod,
        "compute_rms_energy_blocks",
        lambda *a, **k: [{"block_index": 0, "start": 0.0, "end": duration_sec, "energy": "alta"}],
    )
    monkeypatch.setattr(pl_mod, "detect_silences", lambda *a, **k: [])
    monkeypatch.setattr(pl_mod, "detect_non_speech_intervals", lambda *a, **k: ([], []))
    monkeypatch.setattr(pl_mod, "transcribe_draft", lambda *a, **k: (sentences, "es"))
    monkeypatch.setattr(pl_mod, "diarize_draft_sentences", lambda src, ss, **k: (ss, ["Hablante 1"]))
    monkeypatch.setattr(pl_mod, "transcribe_spans_precision", lambda *a, **k: words)
    monkeypatch.setattr(
        pl_mod,
        "diarize_clip_words",
        lambda clean_wav_path, clip_words, **k: (clip_words, ["Hablante 1"]),
    )

    def _fake_render_clean_audio(
        source_audio: Path,
        edl_plan,
        output_wav: Path,
        audio_config,
        bg_music_path=None,
        preview_mp3_path=None,
        settings=None,
    ) -> Path:
        output_wav.parent.mkdir(parents=True, exist_ok=True)
        output_wav.write_bytes(b"RIFF" + b"\x00" * 64)
        if preview_mp3_path is not None:
            preview_mp3_path.parent.mkdir(parents=True, exist_ok=True)
            preview_mp3_path.write_bytes(b"ID3" + b"\x00" * 64)
        return output_wav

    monkeypatch.setattr(pl_mod, "render_clean_audio", _fake_render_clean_audio)


def test_profile_project_type_and_render_policies() -> None:
    prof_cc = PodcasterProfile(
        id="cc1",
        name="Canal Locución",
        podcast_name="Canal Locución",
        project_type="content_creation",
        image_source_mode="manual",
        render_policy="autopilot",
    )
    assert prof_cc.project_type == "content_creation"
    assert prof_cc.render_policy == "pause_for_review"
    assert prof_cc.intro_curtain.enabled is False
    assert prof_cc.outro_curtain.enabled is False
    assert prof_cc.subtitles.cta_text == ""

    prof_pr = PodcasterProfile(
        id="pr1",
        name="Podcast",
        podcast_name="Podcast",
        project_type="podcast_repurposing",
        image_source_mode="stock_auto",
        render_policy="autopilot",
    )
    assert prof_pr.project_type == "podcast_repurposing"
    assert prof_pr.render_policy == "autopilot"


def test_content_creation_pipeline_manual_and_aspect_by_duration(tmp_path, monkeypatch) -> None:
    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)

    prof = PodcasterProfile(
        id="cc_manual",
        name="Historias Espaciales",
        podcast_name="Historias Espaciales",
        project_type="content_creation",
        image_source_mode="manual",
        content_aspect_mode="auto_by_duration",
    )
    jm.store.save_profile(prof)

    src_short = base / "locucion_corta.mp3"
    src_short.write_bytes(b"ID3" + b"\x00" * 512)
    sents_short = [
        SentenceSegment(id="S0001", start=0.0, end=22.0, text="En 1969 el cohete Saturno V encendió sus motores."),
        SentenceSegment(id="S0002", start=22.0, end=45.0, text="La misión Apolo 11 llevó a la humanidad a la Luna."),
    ]
    _mock_audio_and_whisper(monkeypatch, 45.0, sents_short)

    job_short = jm.create_job(prof.id, src_short)
    res_short = jm.run_job_sync(job_short.job_id)

    assert res_short.status == "awaiting_review", res_short.error_message or res_short.logs[-5:]
    assert len(res_short.clips) == 1
    clip_s = res_short.clips[0]
    assert clip_s.clip_type == "full_content"
    assert clip_s.aspect_ratio == "9:16"
    assert clip_s.intro_curtain_enabled is False
    assert clip_s.outro_curtain_enabled is False
    assert clip_s.visual_hook_enabled is False
    assert clip_s.content_hook is not None
    assert clip_s.content_hook.enabled is False
    assert bool(clip_s.content_hook.suggested_text)
    assert len(clip_s.storyboard.shots) >= 1
    assert all(sh.source_type == "manual_empty" and sh.review_status == "red" for sh in clip_s.storyboard.shots)

    src_long = base / "locucion_larga.mp3"
    src_long.write_bytes(b"ID3" + b"\x00" * 512)
    sents_long = [
        SentenceSegment(id="S0001", start=0.0, end=40.0, text="El Imperio Romano dominó el Mediterráneo durante siglos."),
        SentenceSegment(id="S0002", start=40.0, end=80.0, text="Sus calzadas conectaron provincias desde Britania hasta Egipto."),
        SentenceSegment(id="S0003", start=80.0, end=120.0, text="El legado jurídico e ingeniero perdura hasta nuestros días."),
    ]
    _mock_audio_and_whisper(monkeypatch, 120.0, sents_long)

    job_long = jm.create_job(prof.id, src_long)
    res_long = jm.run_job_sync(job_long.job_id)

    assert res_long.status == "awaiting_review"
    assert len(res_long.clips) == 1
    assert res_long.clips[0].clip_type == "full_content"
    assert res_long.clips[0].aspect_ratio == "16:9"


def test_my_folder_mode_green_yellow_and_empty_folder_red(tmp_path, monkeypatch) -> None:
    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)

    photos_dir = base / "mis_fotos"
    photos_dir.mkdir(parents=True, exist_ok=True)
    saturno_img = photos_dir / "saturno_cohete_1969.png"
    saturno_img.write_bytes(_make_png_bytes((200, 80, 40)))
    generic_img = photos_dir / "paisaje_neutral.png"
    generic_img.write_bytes(_make_png_bytes((40, 140, 90)))

    prof_folder = PodcasterProfile(
        id="cc_folder",
        name="Documental Fotos",
        podcast_name="Documental Fotos",
        project_type="content_creation",
        image_source_mode="my_folder",
        photos_folder_path=str(photos_dir),
        render_policy="pause_for_review",
    )
    jm.store.save_profile(prof_folder)

    src_audio = base / "docu.mp3"
    src_audio.write_bytes(b"ID3" + b"\x00" * 512)
    sents = [
        SentenceSegment(id="S0001", start=0.0, end=15.0, text="Cuando el cohete Saturno despegó en 1969 todo tembló."),
        SentenceSegment(id="S0002", start=15.0, end=30.0, text="Luego la economía agrícola cambió por completo en la región."),
    ]
    _mock_audio_and_whisper(monkeypatch, 30.0, sents)

    job = jm.create_job(prof_folder.id, src_audio)
    res = jm.run_job_sync(job.job_id)
    assert res.status == "awaiting_review", res.error_message or res.logs[-5:]
    shots = res.clips[0].storyboard.shots
    assert len(shots) >= 2
    assert any(
        sh.review_status == "green" and sh.local_media_path and Path(sh.local_media_path).resolve() == saturno_img.resolve()
        for sh in shots
    )
    assert any(sh.review_status == "yellow" and bool(sh.local_media_path) for sh in shots)
    assert all(sh.review_status != "red" for sh in shots)

    empty_dir = base / "carpeta_vacia"
    empty_dir.mkdir(parents=True, exist_ok=True)
    prof_empty = PodcasterProfile(
        id="cc_empty_folder",
        name="Carpeta Vacía",
        podcast_name="Carpeta Vacía",
        project_type="content_creation",
        image_source_mode="my_folder",
        photos_folder_path=str(empty_dir),
        render_policy="autopilot",
    )
    jm.store.save_profile(prof_empty)

    job_empty = jm.create_job(prof_empty.id, src_audio)
    res_empty = jm.run_job_sync(job_empty.job_id)
    assert res_empty.status == "awaiting_review"
    assert all(sh.source_type == "manual_empty" and sh.review_status == "red" for sh in res_empty.clips[0].storyboard.shots)


def test_review_inbox_endpoints_upload_preview_assign_and_render_batch(tmp_path, monkeypatch) -> None:
    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)

    prof = PodcasterProfile(
        id="cc_inbox",
        name="Bandeja Test",
        podcast_name="Bandeja Test",
        project_type="content_creation",
        image_source_mode="manual",
    )
    jm.store.save_profile(prof)

    src_audio = base / "inbox_audio.mp3"
    src_audio.write_bytes(b"ID3" + b"\x00" * 512)
    sents = [
        SentenceSegment(id="S0001", start=0.0, end=12.0, text="Primera escena manual."),
        SentenceSegment(id="S0002", start=12.0, end=24.0, text="Segunda escena manual."),
    ]
    _mock_audio_and_whisper(monkeypatch, 24.0, sents)

    job = jm.create_job(prof.id, src_audio)
    paused = jm.run_job_sync(job.job_id)
    assert paused.status == "awaiting_review", paused.error_message or paused.logs[-5:]
    clip = paused.clips[0]
    assert len(clip.storyboard.shots) >= 1

    resumed_ids: list[str] = []
    monkeypatch.setattr(jm, "start_job_async", lambda job_id: resumed_ids.append(job_id))
    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg)

    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        try:
            # Skipped while red shots exist
            r_blocked = client.post("/api/review/render-batch", json={"job_ids": [paused.job_id]})
            assert r_blocked.status_code == 200
            assert r_blocked.json()["queued_jobs_count"] == 0
            assert resumed_ids == []

            png_bytes = _make_png_bytes((30, 110, 210))
            for idx, shot in enumerate(clip.storyboard.shots):
                r_up = client.post(
                    f"/api/jobs/{paused.job_id}/clips/{clip.id}/shots/{shot.id}/upload-image",
                    files={"file": (f"scene_{idx}.png", png_bytes, "image/png")},
                )
                assert r_up.status_code == 200
                updated_shot = next(
                    s for s in r_up.json()["clips"][0]["storyboard"]["shots"] if s["id"] == shot.id
                )
                assert updated_shot["review_status"] == "green"

            first_shot = clip.storyboard.shots[0]
            r_prev = client.get(f"/api/media/shot-preview/{paused.job_id}/{clip.id}/{first_shot.id}")
            assert r_prev.status_code == 200
            assert r_prev.headers.get("content-type", "").startswith("image/")

            # Simulate yellow approval flow via assign endpoint
            r_assign = client.post(
                f"/api/jobs/{paused.job_id}/clips/{clip.id}/shots/{first_shot.id}/assign",
                json={"approve_current": True},
            )
            assert r_assign.status_code == 200
            approved_shot = next(
                s for s in r_assign.json()["clips"][0]["storyboard"]["shots"] if s["id"] == first_shot.id
            )
            assert approved_shot["review_status"] == "green"

            r_batch = client.post("/api/review/render-batch", json={"job_ids": [paused.job_id]})
            assert r_batch.status_code == 200
            body_batch = r_batch.json()
            assert body_batch["queued_jobs_count"] == 1
            assert body_batch["queued_videos_count"] == 1
            assert body_batch["jobs"][0]["render_policy"] == "autopilot"
            assert resumed_ids == [paused.job_id]

            r_job = client.get(f"/api/jobs/{paused.job_id}")
            assert r_job.status_code == 200
            assert r_job.json()["render_policy"] == "autopilot"
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


def test_shopping_list_max_per_video_rule(tmp_path) -> None:
    from backend.core.visual_director import build_review_shopping_list
    from backend.models.job import ClipCandidate, JobState, StoryboardPlan, StoryboardShot

    def _shot(sid: str, sugg: str) -> StoryboardShot:
        return StoryboardShot(
            id=sid,
            start=0.0,
            end=5.0,
            source_type="manual_empty",
            visual_suggestion=sugg,
            spoken_text=sugg,
            review_status="red",
        )

    job1 = JobState(
        job_id="job_v1",
        profile_id="p1",
        episode_name="Video 1",
        source_audio_path=str(tmp_path / "a.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c1",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=90,
                slug="video-1",
                start_sentence_id="S0001",
                end_sentence_id="S0003",
                orig_start=0.0,
                orig_end=15.0,
                storyboard=StoryboardPlan(
                    clip_id="c1",
                    aspect_ratio="16:9",
                    duration=15.0,
                    shots=[
                        _shot("shot_01", "Imagen de Elon Musk"),
                        _shot("shot_02", "Foto de Elon Musk"),
                        _shot("shot_03", "Imagen de Marie Curie"),
                    ],
                ),
            )
        ],
    )
    job2 = JobState(
        job_id="job_v2",
        profile_id="p1",
        episode_name="Video 2",
        source_audio_path=str(tmp_path / "b.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c2",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=90,
                slug="video-2",
                start_sentence_id="S0001",
                end_sentence_id="S0005",
                orig_start=0.0,
                orig_end=25.0,
                storyboard=StoryboardPlan(
                    clip_id="c2",
                    aspect_ratio="16:9",
                    duration=25.0,
                    shots=[
                        _shot("shot_01", "Elon Musk"),
                        _shot("shot_02", "Imagen de Elon Musk"),
                        _shot("shot_03", "Retrato de Elon Musk"),
                        _shot("shot_04", "Marie Curie"),
                        _shot("shot_05", "Minecraft"),
                    ],
                ),
            )
        ],
    )

    res = build_review_shopping_list([job1, job2], include_all=False, llm=None, language="es")
    by_lbl = {it["label"]: it["count"] for it in res["items"]}
    assert by_lbl["Elon Musk"] == 3
    assert by_lbl["Marie Curie"] == 1
    assert by_lbl["Minecraft"] == 1
    assert "Elon Musk (3)" in res["text"]
    assert "Marie Curie (1)" in res["text"]
    assert "Minecraft (1)" in res["text"]


def test_review_pool_upload_auto_assign_and_assign_from_path(tmp_path, monkeypatch) -> None:
    from backend.models.job import ClipCandidate, JobState, StoryboardPlan, StoryboardShot

    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)
    prof = PodcasterProfile(
        id="cc_pool",
        name="Pool Test",
        podcast_name="Pool Test",
        project_type="content_creation",
        image_source_mode="manual",
    )
    jm.store.save_profile(prof)

    # Clear OpenRouter key in this test so auto-assign exercises deterministic filename matching offline
    cfg_offline = cfg.model_copy(update={"openrouter_api_key": ""})
    jm_off = JobManager(cfg_offline)

    def _mk_shot(sid: str, sugg: str) -> StoryboardShot:
        return StoryboardShot(
            id=sid,
            start=0.0,
            end=5.0,
            source_type="manual_empty",
            visual_suggestion=sugg,
            spoken_text=sugg,
            review_status="red",
        )

    j1 = JobState(
        job_id="pool_j1",
        profile_id=prof.id,
        episode_name="Ep Pool 1",
        source_audio_path=str(base / "a1.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c1",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=90,
                slug="video-1",
                start_sentence_id="S0001",
                end_sentence_id="S0003",
                orig_start=0.0,
                orig_end=15.0,
                storyboard=StoryboardPlan(
                    clip_id="c1",
                    aspect_ratio="16:9",
                    duration=15.0,
                    shots=[
                        _mk_shot("shot_01", "Imagen de Elon Musk"),
                        _mk_shot("shot_02", "Imagen de Elon Musk saltando"),
                        _mk_shot("shot_03", "Imagen de Marie Curie"),
                    ],
                ),
            )
        ],
    )
    j2 = JobState(
        job_id="pool_j2",
        profile_id=prof.id,
        episode_name="Ep Pool 2",
        source_audio_path=str(base / "a2.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c2",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=90,
                slug="video-2",
                start_sentence_id="S0001",
                end_sentence_id="S0005",
                orig_start=0.0,
                orig_end=25.0,
                storyboard=StoryboardPlan(
                    clip_id="c2",
                    aspect_ratio="16:9",
                    duration=10.0,
                    shots=[_mk_shot("shot_01", "Elon Musk mirando a Marte")],
                ),
            )
        ],
    )
    jm_off._save_job(j1)
    jm_off._save_job(j2)

    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg_offline)
    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm_off
        app.state.settings = cfg_offline
        try:
            png_bytes = _make_png_bytes((50, 120, 200))
            r_up = client.post(
                "/api/review/pool/upload",
                data={"auto_assign": "true", "overwrite_yellow": "false"},
                files=[
                    ("files", ("elon_musk.png", png_bytes, "image/png")),
                    ("files", ("marie_curie.png", png_bytes, "image/png")),
                ],
            )
            assert r_up.status_code == 200
            body_up = r_up.json()
            assert body_up["uploaded_count"] == 2
            # j1 gets 1 Elon + 1 Marie Curie (2nd Elon shot skipped to avoid same-video duplicate), j2 gets 1 Elon -> 3 total
            assert body_up["assigned_count"] == 3

            j1_after = jm_off.load_job("pool_j1")
            j1_shots = j1_after.clips[0].storyboard.shots
            assert j1_shots[0].review_status == "green"
            assert j1_shots[1].review_status == "red"
            assert j1_shots[2].review_status == "green"

            j2_after = jm_off.load_job("pool_j2")
            assert j2_after.clips[0].storyboard.shots[0].review_status == "green"

            # Pool preview + manual assign-from-path onto j1 shot_02
            pool_items = body_up["pool"]
            assert len(pool_items) >= 2
            elon_pool = next(it for it in pool_items if "elon" in it["filename"].lower())

            r_img = client.get(elon_pool["preview_url"])
            assert r_img.status_code == 200

            r_assign_path = client.post(
                "/api/review/assign-from-path",
                json={
                    "job_id": "pool_j1",
                    "clip_id": "c1",
                    "shot_id": "shot_02",
                    "abs_path": elon_pool["abs_path"],
                    "title": elon_pool["title"],
                },
            )
            assert r_assign_path.status_code == 200
            assert r_assign_path.json()["clips"][0]["storyboard"]["shots"][1]["review_status"] == "green"

            # Shopping list endpoint
            r_list = client.post("/api/review/shopping-list", json={"include_all": True})
            assert r_list.status_code == 200
            assert "Elon Musk" in r_list.json()["text"]
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


def test_enrich_suggestions_endpoint_hyper_specific(tmp_path, monkeypatch) -> None:
    from backend.models.job import ClipCandidate, JobState, StoryboardPlan, StoryboardShot

    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)
    prof = PodcasterProfile(
        id="cc_enrich",
        name="Aeroespacial",
        podcast_name="Aeroespacial",
        project_type="content_creation",
        image_source_mode="manual",
    )
    jm.store.save_profile(prof)

    job = JobState(
        job_id="enrich_j1",
        profile_id=prof.id,
        episode_name="Motor Raptor",
        source_audio_path=str(base / "raptor.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c1",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=92,
                slug="motor-raptor",
                start_sentence_id="S0001",
                end_sentence_id="S0002",
                orig_start=0.0,
                orig_end=14.0,
                storyboard=StoryboardPlan(
                    clip_id="c1",
                    aspect_ratio="16:9",
                    duration=14.0,
                    shots=[
                        StoryboardShot(
                            id="shot_01",
                            start=0.0,
                            end=7.0,
                            source_type="manual_empty",
                            spoken_text="Me gustaría hablar en este vídeo de Elon Musk y el Raptor 3.",
                            visual_suggestion="",
                            review_status="red",
                        ),
                        StoryboardShot(
                            id="shot_02",
                            start=7.0,
                            end=14.0,
                            source_type="manual_empty",
                            spoken_text="Siendo el mayor millonario del mundo quiere llevarnos a Marte.",
                            visual_suggestion="",
                            review_status="red",
                        ),
                    ],
                ),
            )
        ],
    )
    jm._save_job(job)

    def _fake_llm(*args, **kwargs):
        return {
            "shots": [
                {
                    "index": 0,
                    "visual_suggestion": "Elon Musk junto al motor SpaceX Raptor 3",
                    "stock_query": "SpaceX Raptor rocket engine",
                },
                {
                    "index": 1,
                    "visual_suggestion": "Elon Musk frente a cohete SpaceX Starship rumbo a Marte",
                    "stock_query": "SpaceX Starship Mars rocket",
                },
            ]
        }

    monkeypatch.setattr(OpenRouterClient, "_execute_with_fallback", _fake_llm)
    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg)

    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        try:
            r_enr = client.post("/api/review/enrich-suggestions", json={"job_ids": ["enrich_j1"], "force": False})
            assert r_enr.status_code == 200
            body = r_enr.json()
            assert body["updated_jobs_count"] == 1
            shots = body["jobs"][0]["clips"][0]["storyboard"]["shots"]
            assert shots[0]["visual_suggestion"] == "Elon Musk junto al motor SpaceX Raptor 3"
            assert shots[1]["visual_suggestion"] == "Elon Musk frente a cohete SpaceX Starship rumbo a Marte"
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


def test_content_hook_endpoints_and_stock_pool(tmp_path, monkeypatch) -> None:
    import wave
    import backend.api.routes_jobs as rj_mod
    from backend.models.job import ClipCandidate, JobState, StoryboardPlan, StoryboardShot

    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    cfg.ensure_directories()
    jm = JobManager(cfg)
    prof = PodcasterProfile(
        id="cc_hook",
        name="Canal Gancho",
        podcast_name="Canal Gancho",
        project_type="content_creation",
        image_source_mode="stock_auto",
        render_policy="pause_for_review",
    )
    jm.store.save_profile(prof)

    stock_img = cfg.cache_stock_dir / "raptor3_stock.png"
    stock_img.parent.mkdir(parents=True, exist_ok=True)
    stock_img.write_bytes(_make_png_bytes((20, 100, 180)))

    job = JobState(
        job_id="hook_j1",
        profile_id=prof.id,
        episode_name="Motor Raptor 3",
        project_type="content_creation",
        source_audio_path=str(base / "raptor.mp3"),
        status="awaiting_review",
        clips=[
            ClipCandidate(
                id="c_hook",
                clip_type="full_content",
                aspect_ratio="16:9",
                score=95,
                slug="motor-raptor-3",
                start_sentence_id="S0001",
                end_sentence_id="S0001",
                orig_start=0.0,
                orig_end=10.0,
                visual_hook_enabled=False,
                storyboard=StoryboardPlan(
                    clip_id="c_hook",
                    aspect_ratio="16:9",
                    duration=10.0,
                    shots=[
                        StoryboardShot(
                            id="shot_01",
                            start=0.0,
                            end=10.0,
                            source_type="stock_photo",
                            stock_query="SpaceX Raptor 3 engine",
                            visual_suggestion="Motor SpaceX Raptor 3 en banco de pruebas",
                            local_media_path=str(stock_img),
                            review_status="green",
                        )
                    ],
                ),
            )
        ],
    )
    jm._save_job(job)

    wav_buf = io.BytesIO()
    with wave.open(wav_buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 16000)
    wav_bytes = wav_buf.getvalue()

    def _fake_synth(**kwargs):
        out_p = Path(kwargs["out_wav_path"])
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_bytes(wav_bytes)
        return {"duration_sec": 1.0, "engine": "edge_tts", "voice": "es-ES-AlvaroNeural"}

    resumed: list[str] = []
    monkeypatch.setattr(jm, "start_job_async", lambda jid: resumed.append(jid))
    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg)
    monkeypatch.setattr(rj_mod, "synthesize_speech", _fake_synth)

    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        try:
            # 1. Downloaded stock image must appear in /api/review/pool and stream via local-image
            r_pool = client.get("/api/review/pool")
            assert r_pool.status_code == 200
            pool_items = r_pool.json()["items"]
            stock_hit = next((it for it in pool_items if it["filename"] == "raptor3_stock.png"), None)
            assert stock_hit is not None
            assert stock_hit["source"] == "stock"
            r_stock_prev = client.get(stock_hit["preview_url"])
            assert r_stock_prev.status_code == 200

            # 2. Enable content hook without audio -> render-batch must block it
            r_en = client.post(
                "/api/jobs/hook_j1/clips/c_hook/content-hook",
                json={"enabled": True, "text": "¿Por qué el Raptor 3 no tiene escudo térmico?", "visual_mode": "standard_design"},
            )
            assert r_en.status_code == 200
            assert r_en.json()["clips"][0]["content_hook"]["enabled"] is True

            r_blk = client.post("/api/review/render-batch", json={"job_ids": ["hook_j1"]})
            assert r_blk.status_code == 200
            assert r_blk.json()["queued_jobs_count"] == 0

            # 3. Generate AI voiceover -> audio endpoint works & custom_image without image still blocks
            r_tts = client.post("/api/jobs/hook_j1/clips/c_hook/content-hook/generate-tts", json={})
            assert r_tts.status_code == 200
            assert r_tts.json()["clips"][0]["content_hook"]["audio_mode"] == "ai_tts"

            r_aud = client.get("/api/media/content-hook/hook_j1/c_hook/audio")
            assert r_aud.status_code == 200

            client.post("/api/jobs/hook_j1/clips/c_hook/content-hook", json={"visual_mode": "custom_image"})
            r_blk2 = client.post("/api/review/render-batch", json={"job_ids": ["hook_j1"]})
            assert r_blk2.json()["queued_jobs_count"] == 0

            # 4. Upload custom hook image -> preview works & batch render succeeds
            r_up_img = client.post(
                "/api/jobs/hook_j1/clips/c_hook/content-hook/upload-image",
                files={"file": ("gancho.png", _make_png_bytes((220, 140, 20)), "image/png")},
            )
            assert r_up_img.status_code == 200
            assert client.get("/api/media/content-hook/hook_j1/c_hook/image").status_code == 200

            r_ok = client.post("/api/review/render-batch", json={"job_ids": ["hook_j1"]})
            assert r_ok.status_code == 200
            assert r_ok.json()["queued_jobs_count"] == 1
            assert resumed == ["hook_j1"]
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


def test_render_content_hook_block_standard_and_custom_image(tmp_path) -> None:
    import wave
    from backend.core.video_renderer import _render_content_hook_block
    from backend.models.job import ClipCandidate, ContentHookConfig

    base = Path(tmp_path)
    cfg = get_settings().model_copy(
        update={
            "base_dir": base,
            "profiles_dir": base / "profiles",
            "fonts_dir": base / "profiles" / "_fonts",
        }
    )
    if not cfg.ffmpeg_path or not cfg.ffmpeg_path.exists():
        import pytest
        pytest.skip("FFmpeg not installed")

    wav_path = base / "hook.wav"
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * 16000)

    img_path = base / "hook_bg.png"
    img_path.write_bytes(_make_png_bytes((35, 95, 195)))
    prof = PodcasterProfile(
        id="p_render_hook",
        name="Canal",
        podcast_name="Canal",
        project_type="content_creation",
    )

    clip_std = ClipCandidate(
        id="c_std",
        clip_type="full_content",
        aspect_ratio="9:16",
        score=90,
        slug="std",
        start_sentence_id="S0001",
        end_sentence_id="S0001",
        orig_start=0.0,
        orig_end=5.0,
        content_hook=ContentHookConfig(
            enabled=True,
            text="SpaceX: ¿Por qué es tan diferente?",
            audio_mode="ai_tts",
            audio_path=str(wav_path),
            audio_duration_sec=1.0,
            visual_mode="standard_design",
        ),
    )
    tmp_std = base / "tmp_std"
    tmp_std.mkdir(parents=True, exist_ok=True)
    mp4_std = _render_content_hook_block(clip_std, prof, tmp_std, 540, 960, cfg, "libx264", None)
    assert mp4_std is not None and mp4_std.exists() and mp4_std.stat().st_size > 4096

    clip_img = clip_std.model_copy(
        update={
            "id": "c_img",
            "content_hook": ContentHookConfig(
                enabled=True,
                text="Elon Musk: ¿Héroe o Villano?",
                audio_mode="recorded",
                audio_path=str(wav_path),
                audio_duration_sec=1.0,
                visual_mode="custom_image",
                image_path=str(img_path),
            ),
        }
    )
    tmp_img = base / "tmp_img"
    tmp_img.mkdir(parents=True, exist_ok=True)
    mp4_img = _render_content_hook_block(clip_img, prof, tmp_img, 540, 960, cfg, "libx264", None)
    assert mp4_img is not None and mp4_img.exists() and mp4_img.stat().st_size > 4096


def test_render_clean_audio_long_edl_fast_concat(tmp_path) -> None:
    import wave
    from backend.core.audio_editor import render_clean_audio
    from backend.models.job import EDLPlan, EDLSegment
    from backend.models.profile import AudioEditConfig

    base = Path(tmp_path)
    cfg = get_settings()
    if not cfg.ffmpeg_path or not cfg.ffmpeg_path.exists():
        import pytest
        pytest.skip("FFmpeg not installed")

    src_wav = base / "long_src.wav"
    with wave.open(str(src_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(b"\x00\x00" * (16000 * 15))

    segs = []
    out_t = 0.0
    for i in range(25):
        os_t = i * 0.55
        oe_t = os_t + 0.45
        segs.append(
            EDLSegment(
                index=i,
                orig_start=os_t,
                orig_end=oe_t,
                out_start=out_t,
                out_end=out_t + 0.45,
                crossfade_in_sec=0.02 if i > 0 else 0.0,
            )
        )
        out_t += 0.45

    edl = EDLPlan(
        clip_id="c_fast",
        orig_clip_start=0.0,
        orig_clip_end=15.0,
        segments=segs,
        orig_duration=15.0,
        edited_duration=round(out_t, 3),
    )
    out_wav = base / "clean_fast.wav"
    res = render_clean_audio(src_wav, edl, out_wav, AudioEditConfig(), settings=cfg)
    assert res.exists() and res.stat().st_size > 4096


def test_long_content_creation_skips_slow_pass2_whisper(tmp_path, monkeypatch) -> None:
    base = Path(tmp_path)
    cfg = _isolated_settings(base)
    jm = JobManager(cfg)

    prof = PodcasterProfile(
        id="cc_long_fast",
        name="Historia Larga",
        podcast_name="Historia Larga",
        project_type="content_creation",
        image_source_mode="manual",
    )
    jm.store.save_profile(prof)

    src_audio = base / "historia_33min.mp3"
    src_audio.write_bytes(b"ID3" + b"\x00" * 512)
    sents = [
        SentenceSegment(
            id="S0001",
            start=0.0,
            end=210.0,
            text="En 1942 comenzó la batalla aérea nocturna sobre la línea Kammhuber.",
            words=[
                WordTimestamp(word="En", start=0.2, end=0.5),
                WordTimestamp(word="1942", start=0.6, end=1.2),
                WordTimestamp(word="comenzó", start=1.3, end=2.0),
                WordTimestamp(word="la", start=2.1, end=2.3),
                WordTimestamp(word="línea", start=2.4, end=2.9),
                WordTimestamp(word="Kammhuber.", start=3.0, end=3.8),
            ],
        ),
        SentenceSegment(
            id="S0002",
            start=210.0,
            end=420.0,
            text="Los radares Würzburg guiaban a los cazas nocturnos alemanes.",
            words=[
                WordTimestamp(word="Los", start=210.2, end=210.5),
                WordTimestamp(word="radares", start=210.6, end=211.3),
                WordTimestamp(word="Würzburg", start=211.4, end=212.2),
                WordTimestamp(word="alemanes.", start=212.3, end=213.2),
            ],
        ),
    ]
    _mock_audio_and_whisper(monkeypatch, 420.0, sents)

    def _forbid_pass2(*a, **k):
        raise AssertionError("transcribe_spans_precision should NOT run for >300s content_creation audio")

    monkeypatch.setattr(pl_mod, "transcribe_spans_precision", _forbid_pass2)

    job = jm.create_job(prof.id, src_audio)
    res = jm.run_job_sync(job.job_id)
    assert res.status == "awaiting_review", res.error_message or res.logs[-5:]
    assert len(res.clips[0].mapped_words) >= 8
    assert res.clips[0].storyboard is not None
    assert all(sh.review_status == "red" for sh in res.clips[0].storyboard.shots)
