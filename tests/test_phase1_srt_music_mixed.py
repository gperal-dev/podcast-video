"""Phase 1 tests: YouTube SRT export, contextual proofreading, 5-track music library + auto-ducking, and Mixed mode."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

from fastapi.testclient import TestClient

from backend.config import Settings, get_settings
from backend.core.audio_editor import render_clean_audio
from backend.core.music_library import BUNDLED_MUSIC_CATALOG, list_music_library
from backend.core.pipeline import JobManager
from backend.core.subtitle_engine import (
    generate_srt_from_edited_lines,
    generate_srt_from_words,
    proofread_words_with_context,
)
from backend.core.visual_director import build_my_folder_storyboard
from backend.main import app
from backend.models.job import ClipCandidate, EDLPlan, EDLSegment, EditableSubtitleLine, WordTimestamp
from backend.models.profile import AudioEditConfig, PodcasterProfile


def test_srt_generation_youtube_wrapping_and_preblock(tmp_path: Path) -> None:
    words = [
        WordTimestamp(word="En", start=0.2, end=0.4),
        WordTimestamp(word="el", start=0.4, end=0.55),
        WordTimestamp(word="año", start=0.55, end=0.8),
        WordTimestamp(word="mil", start=0.8, end=1.0),
        WordTimestamp(word="novecientos", start=1.0, end=1.5),
        WordTimestamp(word="cuarenta", start=1.5, end=1.9),
        WordTimestamp(word="y", start=1.9, end=2.0),
        WordTimestamp(word="cuatro", start=2.0, end=2.35),
        WordTimestamp(word="comenzó", start=2.35, end=2.8),
        WordTimestamp(word="todo.", start=2.8, end=3.2),
        WordTimestamp(word="Nadie", start=3.9, end=4.3),
        WordTimestamp(word="lo", start=4.3, end=4.5),
        WordTimestamp(word="esperaba.", start=4.5, end=5.1),
    ]
    out_srt = tmp_path / "video.srt"
    generate_srt_from_words(
        words=words,
        output_srt_path=out_srt,
        max_chars_per_line=42,
        max_lines=2,
        time_offset_sec=3.0,
        pre_block_text="¿Sabías cómo cambió la historia ese día?",
        pre_block_duration_sec=3.0,
    )
    txt = out_srt.read_text(encoding="utf-8")
    assert "00:00:00,000 --> 00:00:03,000" in txt
    assert "¿Sabías cómo cambió la historia ese día?" in txt
    assert "00:00:03,200 --> 00:00:06,200" in txt
    assert "00:00:06,900 --> 00:00:08,100" in txt

    blocks = [b.strip() for b in txt.strip().split("\n\n") if b.strip()]
    for blk in blocks:
        lines = blk.splitlines()
        assert len(lines) >= 3
        text_lines = lines[2:]
        assert 1 <= len(text_lines) <= 2
        for tl in text_lines:
            assert len(tl) <= 44

    edited_srt = tmp_path / "edited.srt"
    generate_srt_from_edited_lines(
        edited_lines=[
            EditableSubtitleLine(index=0, start=0.1, end=1.4, text="Primera línea editada"),
            EditableSubtitleLine(index=1, start=1.5, end=2.9, text="y segunda parte final."),
        ],
        output_srt_path=edited_srt,
        time_offset_sec=2.0,
    )
    edited_txt = edited_srt.read_text(encoding="utf-8")
    assert "00:00:02,100 --> 00:00:04,900" in edited_txt
    assert "Primera línea editada\ny segunda parte final." in edited_txt


def test_proofread_words_with_context_preserves_timestamps() -> None:
    words = [
        WordTimestamp(word="El", start=0.0, end=0.2, speaker="SPEAKER_01"),
        WordTimestamp(word="caza", start=0.2, end=0.5, speaker="SPEAKER_01"),
        WordTimestamp(word="espacio", start=0.5, end=0.9, speaker="SPEAKER_01"),
        WordTimestamp(word="J10", start=0.9, end=1.4, speaker="SPEAKER_01"),
        WordTimestamp(word="voló.", start=1.4, end=1.9, speaker="SPEAKER_01"),
    ]

    class _FakeLLM:
        settings = SimpleNamespace(openrouter_api_key="sk-or-real-test")

        def chat_json(self, *args, **kwargs):
            return {
                "fixes": [
                    {"index": 2, "word": "chino"},
                    {"index": 3, "word": "J-10"},
                    {"index": 999, "word": "ignorar"},
                ]
            }

    corrected, n_fixes = proofread_words_with_context(
        words=words,
        llm=_FakeLLM(),
        visual_bible={"episode_topic": "Caza Chengdu J-10"},
        episode_name="Historia del J-10",
    )
    assert n_fixes == 2
    assert [w.word for w in corrected] == ["El", "caza", "chino", "J-10", "voló."]
    assert corrected[2].start == 0.5 and corrected[2].end == 0.9
    assert corrected[3].speaker == "SPEAKER_01"


def test_audio_edit_config_compat_and_auto_ducking_ffmpeg(tmp_path: Path) -> None:
    legacy_cfg = AudioEditConfig(bg_music_filename="custom.mp3")
    assert legacy_cfg.bg_music_enabled is True

    settings = get_settings()
    if not settings.ffmpeg_path or not settings.ffmpeg_path.exists():
        return

    voice_wav = tmp_path / "voice.wav"
    bgm_wav = tmp_path / "bgm.wav"
    out_wav = tmp_path / "mixed.wav"
    subprocess.run(
        [
            str(settings.ffmpeg_path),
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=4",
            str(voice_wav),
        ],
        check=True,
    )
    subprocess.run(
        [
            str(settings.ffmpeg_path),
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=220:duration=4",
            str(bgm_wav),
        ],
        check=True,
    )

    edl = EDLPlan(
        clip_id="clip_01",
        orig_clip_start=0.0,
        orig_clip_end=4.0,
        orig_duration=4.0,
        edited_duration=4.0,
        segments=[EDLSegment(index=0, orig_start=0.0, orig_end=4.0, out_start=0.0, out_end=4.0)],
    )
    cfg = AudioEditConfig(bg_music_enabled=True, bg_music_volume_db=-24.0, bg_music_auto_ducking=True)
    res = render_clean_audio(
        source_audio=voice_wav,
        edl_plan=edl,
        output_wav=out_wav,
        audio_config=cfg,
        bg_music_path=bgm_wav,
        settings=settings,
        bg_music_volume_override_db=-20.0,
    )
    assert res.exists() and res.stat().st_size > 10000


def test_music_library_and_gallery_srt_endpoints(tmp_path: Path, monkeypatch) -> None:
    # Verify bundled catalog has 5 tracks and list_music_library works
    assert len(BUNDLED_MUSIC_CATALOG) == 5
    cfg = get_settings()
    items = list_music_library(cfg.music_dir)
    assert len(items) == 5
    assert all(it["available"] for it in items)

    # Check API endpoints using isolated output_dir for gallery test
    out_dir = tmp_path / "output"
    ep_dir = out_dir / "2026-11-30_test"
    ep_dir.mkdir(parents=True)
    mp4 = ep_dir / "demo.mp4"
    mp4.write_bytes(b"fake-mp4-bytes")
    srt = ep_dir / "demo.srt"
    srt.write_text("1\n00:00:00,000 --> 00:00:01,500\nHola mundo\n", encoding="utf-8")
    (ep_dir / "demo.json").write_text(
        json.dumps({"clip_id": "c1", "episode_name": "Test Ep", "burned_subtitles": False}),
        encoding="utf-8",
    )

    test_settings = Settings(
        base_dir=cfg.base_dir,
        profiles_dir=tmp_path / "profiles",
        fonts_dir=cfg.fonts_dir,
        music_dir=cfg.music_dir,
        input_dir=tmp_path / "input",
        processing_dir=tmp_path / "processing",
        cache_stock_dir=tmp_path / "cache_stock",
        output_dir=out_dir,
        ffmpeg_path=cfg.ffmpeg_path,
        ffprobe_path=cfg.ffprobe_path,
    )
    test_settings.ensure_directories()
    monkeypatch.setattr("backend.api.routes_profiles.get_settings", lambda: test_settings)
    monkeypatch.setattr("backend.api.routes_media.get_settings", lambda: test_settings)

    client = TestClient(app)
    r_lib = client.get("/api/music/library")
    assert r_lib.status_code == 200
    assert len(r_lib.json()) == 5

    r_gal = client.get("/api/media/gallery")
    assert r_gal.status_code == 200
    gal_items = r_gal.json()
    assert len(gal_items) == 1
    assert gal_items[0]["srt_filename"] == "demo.srt"
    assert gal_items[0]["srt_url"] == "/api/media/output/2026-11-30_test/demo.srt?download=1"


def test_mixed_mode_respects_autopilot_and_fills_missing_with_ambient(tmp_path: Path) -> None:
    prof_mixed = PodcasterProfile(
        id="mix_prof",
        name="Mixta Autopilot",
        podcast_name="Canal Mixto",
        image_source_mode="mixed",
        render_policy="autopilot",
        audio=AudioEditConfig(bg_music_enabled=True, bg_music_track_id="doc_deep_haze"),
    )
    assert prof_mixed.image_source_mode == "mixed"
    assert prof_mixed.render_policy == "autopilot"

    # Build a small photos folder with 1 concrete image and 2 spoken chunks where 1 lacks a folder photo
    photos_dir = tmp_path / "photos"
    photos_dir.mkdir()
    from PIL import Image

    Image.new("RGB", (640, 480), (20, 40, 80)).save(photos_dir / "avion_f16.jpg")

    jm = JobManager(
        Settings(
            base_dir=tmp_path,
            profiles_dir=tmp_path / "profiles",
            fonts_dir=tmp_path / "fonts",
            music_dir=tmp_path / "music",
            input_dir=tmp_path / "input",
            processing_dir=tmp_path / "processing",
            cache_stock_dir=tmp_path / "cache",
            output_dir=tmp_path / "output",
        )
    )
    jm.store.save_profile(prof_mixed)
    src_audio = tmp_path / "ep.mp3"
    src_audio.write_bytes(b"ID3")
    job = jm.create_job(profile_id="mix_prof", source_audio_path=src_audio)
    assert job.image_source_mode == "mixed"
    assert job.render_policy == "autopilot"
    assert job.pause_before_render is False
    assert job.auto_mode is True

    clip = ClipCandidate(
        id="clip_01",
        clip_type="short_conclusive",
        aspect_ratio="9:16",
        score=88,
        slug="test-mixto",
        start_sentence_id="S0001",
        end_sentence_id="S0002",
        orig_start=0.0,
        orig_end=8.0,
        edl=EDLPlan(
            clip_id="clip_01",
            orig_clip_start=0.0,
            orig_clip_end=8.0,
            orig_duration=8.0,
            edited_duration=8.0,
            segments=[EDLSegment(index=0, orig_start=0.0, orig_end=8.0, out_start=0.0, out_end=8.0)],
        ),
        mapped_words=[
            WordTimestamp(word="El", start=0.1, end=0.6),
            WordTimestamp(word="caza", start=0.6, end=1.2),
            WordTimestamp(word="F-16", start=1.2, end=2.2),
            WordTimestamp(word="despegó", start=2.2, end=2.9),
            WordTimestamp(word="rápido.", start=2.9, end=3.6),
            WordTimestamp(word="La", start=4.2, end=4.7),
            WordTimestamp(word="tormenta", start=4.7, end=5.6),
            WordTimestamp(word="cubrió", start=5.6, end=6.4),
            WordTimestamp(word="el", start=6.4, end=6.8),
            WordTimestamp(word="horizonte.", start=6.8, end=7.8),
        ],
    )

    class _FakeMixLLM:
        settings = SimpleNamespace(openrouter_api_key="sk-or-real-test")

        def chat_vision_json(self, *args, **kwargs):
            return {
                "photos": [
                    {
                        "cell": 1,
                        "canonical_subject": "F-16",
                        "visual_description": "Caza F-16 en pista",
                        "shot_kind": "wide",
                        "safe_as_general_broll": False,
                    }
                ]
            }

        def chat_json(self, *args, **kwargs):
            import re

            usr_txt = str(args[2] if len(args) > 2 else "")
            m_pid = re.search(r"id='(folderimg_[^']+)'", usr_txt)
            pid = m_pid.group(1) if m_pid else None
            return {
                "shots": [
                    {
                        "index": 0,
                        "requested_visual": "Caza F-16 despegando",
                        "exact_photo_ids": [pid] if pid else [],
                        "thematic_photo_ids": [],
                        "matched_photo_id": pid,
                        "confidence": "high",
                        "rationale": "Coincide F-16",
                        "stock_query": "f16 fighter jet",
                        "contextual_broll_query": "dark runway dusk clouds",
                        "visual_suggestion": "Caza F-16 en pista",
                    },
                    {
                        "index": 1,
                        "requested_visual": "Tormenta en el horizonte",
                        "exact_photo_ids": [],
                        "thematic_photo_ids": [],
                        "matched_photo_id": None,
                        "confidence": "none",
                        "rationale": "Sin foto de tormenta en carpeta",
                        "stock_query": "stormy clouds horizon",
                        "contextual_broll_query": "dramatic dark storm clouds",
                        "visual_suggestion": "Nubes de tormenta en el horizonte",
                    },
                ]
            }

    sb = build_my_folder_storyboard(
        clip=clip,
        profile=prof_mixed,
        episode_images=[],
        photos_folder_path=str(photos_dir),
        base_dir=tmp_path,
        llm=_FakeMixLLM(),
        visual_bible={"episode_topic": "Aviación militar", "era_or_setting": "Años 90"},
        processing_dir=tmp_path / "processing",
        mixed_mode=True,
    )
    assert len(sb.shots) == 2
    assert sb.shots[0].source_type == "custom_image"
    assert sb.shots[1].source_type in ("stock_video", "archive_media")
    assert sb.shots[1].review_status == "yellow"
    assert "Ambiente neutro" in sb.shots[1].ai_decision_badge
