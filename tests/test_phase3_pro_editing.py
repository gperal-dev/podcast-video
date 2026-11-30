from __future__ import annotations

import subprocess
from pathlib import Path

from PIL import Image

from backend.config import get_settings
from backend.core.audio_analyzer import get_audio_duration
from backend.core.openrouter_client import CostTracker
from backend.core.pro_editing import (
    generate_or_load_living_backdrop,
    plan_pro_storyboard_enhancements,
    resolve_pro_editing_style,
)
from backend.core.profile_store import ProfileStore
from backend.core.video_renderer import render_final_video
from backend.models.job import ClipCandidate, EDLPlan, StoryboardPlan, StoryboardShot
from backend.models.profile import PodcasterProfile


def _save_img(path: Path, size: tuple[int, int], color: tuple[int, int, int]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format="PNG")
    return path


def _make_clip(clip_type: str = "medium", aspect: str = "16:9") -> ClipCandidate:
    return ClipCandidate(
        id="clip_test",
        original_title="Test",
        clip_type=clip_type,  # type: ignore[arg-type]
        aspect_ratio=aspect,  # type: ignore[arg-type]
        score=88,
        slug="test-clip",
        start_sentence_id="s1",
        end_sentence_id="s2",
        orig_start=0.0,
        orig_end=9.0,
    )


def test_resolve_pro_editing_style_auto_and_override() -> None:
    hist_prof = PodcasterProfile(
        id="p1",
        name="Historia Aérea",
        podcast_name="Historia Aérea",
        show_tone="documental histórico oscuro",
    )
    assert resolve_pro_editing_style(hist_prof, {"episode_topic": "Guerra aérea"}, _make_clip("long"))["id"] == "documentary_cinematic"

    tech_prof = PodcasterProfile(
        id="p2",
        name="Tech Lab",
        podcast_name="Tech Lab",
        show_tone="tecnología negocios divulgación moderna",
    )
    assert resolve_pro_editing_style(tech_prof, {"episode_topic": "Arquitectura de IA"}, _make_clip("medium"))["id"] == "modern_editorial"

    assert resolve_pro_editing_style(hist_prof, {}, _make_clip("short_conclusive"))["id"] == "dynamic_retention"

    hist_prof.visual.pro_editing_style = "clean_minimal"
    assert resolve_pro_editing_style(hist_prof, {"episode_topic": "Guerra"}, _make_clip("short_conclusive"))["id"] == "clean_minimal"


def test_generate_or_load_living_backdrop_openrouter_cache_and_fallback(monkeypatch, tmp_path: Path) -> None:
    prof = PodcasterProfile(id="p1", name="Aviación", podcast_name="Aviación")
    style_cfg = resolve_pro_editing_style(prof, {"episode_topic": "Cazas históricos"})

    # 1) Offline fallback when API key empty
    cfg_no_key = get_settings().model_copy(update={"openrouter_api_key": ""})
    bg_offline = generate_or_load_living_backdrop(
        cache_dir=tmp_path / "c1",
        aspect_ratio="16:9",
        visual_bible={"episode_topic": "Aviación"},
        episode_name="Ep1",
        profile=prof,
        style_cfg=style_cfg,
        settings=cfg_no_key,
    )
    assert bg_offline.exists() and bg_offline.stat().st_size > 4096

    # 2) OpenRouter mock records cost & second call hits cache without calling generator again
    gen_calls = {"n": 0}

    def _fake_gen(prompt: str, aspect_ratio: str, output_path: Path, settings=None):
        gen_calls["n"] += 1
        _save_img(output_path, (1920, 1080), (22, 40, 72))
        return {"path": str(output_path), "model_used": "google/gemini-3.1-flash-lite-image", "width": 1920, "height": 1080, "cost_usd": 0.04}

    monkeypatch.setattr("backend.core.pro_editing.generate_thematic_backdrop_image", _fake_gen)
    cfg_key = get_settings().model_copy(update={"openrouter_api_key": "sk-or-test"})
    tracker = CostTracker()

    bg1 = generate_or_load_living_backdrop(
        cache_dir=tmp_path / "c2",
        aspect_ratio="16:9",
        visual_bible={"episode_topic": "Aviación"},
        episode_name="Ep1",
        profile=prof,
        style_cfg=style_cfg,
        settings=cfg_key,
        cost_tracker=tracker,
    )
    bg2 = generate_or_load_living_backdrop(
        cache_dir=tmp_path / "c2",
        aspect_ratio="16:9",
        visual_bible={"episode_topic": "Aviación"},
        episode_name="Ep1",
        profile=prof,
        style_cfg=style_cfg,
        settings=cfg_key,
        cost_tracker=tracker,
    )
    assert bg1 == bg2
    assert gen_calls["n"] == 1
    assert tracker.snapshot().cost_usd >= 0.04


def test_plan_pro_storyboard_enhancements_layouts_callouts_and_cooldown(tmp_path: Path) -> None:
    p_tall = _save_img(tmp_path / "tall.png", (500, 900), (140, 50, 50))
    p_wide_a = _save_img(tmp_path / "a.png", (1280, 720), (50, 90, 160))
    p_wide_b = _save_img(tmp_path / "b.png", (1280, 720), (60, 140, 90))
    p_wide_c = _save_img(tmp_path / "c.png", (1280, 720), (90, 60, 140))

    sb = StoryboardPlan(
        clip_id="c1",
        aspect_ratio="16:9",
        duration=22.0,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=3.5,
                source_type="stock_photo",
                local_media_path=str(p_tall),
                spoken_text="En 1998 voló por primera vez.",
                key_entities=["J-10", "1998"],
                pacing_tier="medium",
                beat_intent="entity_reveal",
            ),
            StoryboardShot(
                id="shot_02",
                start=3.5,
                end=7.0,
                source_type="stock_photo",
                local_media_path=str(p_wide_a),
                spoken_text="El J-10 frente al Rafale alcanzo Mach 2.2.",
                key_entities=["J-10", "Rafale", "Mach 2.2"],
                pacing_tier="fast",
                beat_intent="comparison",
            ),
            StoryboardShot(
                id="shot_03",
                start=7.0,
                end=11.0,
                source_type="stock_photo",
                local_media_path=str(p_wide_b),
                spoken_text="Con un alcance de 1850 km en mision.",
                key_entities=["1850 km"],
                pacing_tier="medium",
                beat_intent="data_point",
            ),
            StoryboardShot(
                id="shot_04",
                start=11.0,
                end=22.0,
                source_type="stock_photo",
                local_media_path=str(p_wide_c),
                spoken_text="A lo largo de la historia nadie esperaba esto sin cifras.",
                key_entities=[],
                pacing_tier="slow",
                beat_intent="reflection",
            ),
        ],
    )
    prof = PodcasterProfile(id="p1", name="Doc", podcast_name="Doc")
    style_cfg = resolve_pro_editing_style(prof, {"episode_topic": "Historia"}, _make_clip("medium"))
    stats = plan_pro_storyboard_enhancements(
        storyboard=sb,
        profile=prof,
        visual_bible={"episode_topic": "Historia"},
        style_cfg=style_cfg,
    )

    # Tall 9:16 image on 16:9 canvas must be framed over living backdrop (zero harsh crop)
    assert sb.shots[0].composition_layout == "framed_backdrop"
    assert sb.shots[0].end_callout_value == "1998"
    assert sb.shots[0].end_callout_value in sb.shots[0].spoken_text

    # Comparison shot gets split_dual with distinct partner image
    assert sb.shots[1].composition_layout == "split_dual"
    assert sb.shots[1].secondary_media_path is not None
    assert Path(sb.shots[1].secondary_media_path) != p_wide_a
    # Cooldown prevents shot_02 & shot_03 from spamming callouts right after shot_01
    assert sb.shots[1].end_callout_value == ""
    assert sb.shots[2].end_callout_value == ""
    assert sb.shots[3].end_callout_value == ""

    # Contextual transition rules
    assert sb.shots[1].transition_style == "cut"
    assert sb.shots[3].transition_style == style_cfg["slow_transition"]
    assert stats["split_dual"] == 1
    assert stats["framed_backdrop"] >= 1


def test_render_final_video_end_to_end_pro_compositions(tmp_path: Path) -> None:
    cfg = get_settings()
    assert cfg.ffmpeg_path and cfg.ffmpeg_path.exists()

    wav_path = tmp_path / "clean.wav"
    subprocess.run(
        [
            str(cfg.ffmpeg_path),
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            "7.5",
            str(wav_path),
        ],
        check=True,
        capture_output=True,
    )

    p_tall = _save_img(tmp_path / "tall.png", (480, 800), (160, 70, 50))
    p_a = _save_img(tmp_path / "plane_a.png", (960, 540), (40, 100, 180))
    p_b = _save_img(tmp_path / "plane_b.png", (960, 540), (70, 150, 100))

    prof = PodcasterProfile(
        id="p_pro_test",
        name="Test Pro",
        podcast_name="Test Pro",
    )
    prof.visual.pro_editing_style = "documentary_cinematic"
    prof.subtitles.enabled = False
    prof.intro_curtain.enabled = False
    prof.outro_curtain.enabled = False

    clip = _make_clip("medium", "16:9")
    clip.clean_wav_path = str(wav_path)
    clip.resolved_editing_style = "documentary_cinematic"
    clip.edl = EDLPlan(
        clip_id=clip.id,
        orig_clip_start=0.0,
        orig_clip_end=7.5,
        orig_duration=7.5,
        edited_duration=7.5,
    )
    clip.storyboard = StoryboardPlan(
        clip_id=clip.id,
        aspect_ratio="16:9",
        duration=7.5,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=2.7,
                source_type="stock_photo",
                local_media_path=str(p_tall),
                spoken_text="En 2005 entró en servicio activo.",
                key_entities=["J-10", "2005"],
                pacing_tier="medium",
                beat_intent="entity_reveal",
            ),
            StoryboardShot(
                id="shot_02",
                start=2.7,
                end=5.2,
                source_type="stock_photo",
                local_media_path=str(p_a),
                spoken_text="Comparado frente al Rafale.",
                key_entities=["J-10", "Rafale"],
                pacing_tier="fast",
                beat_intent="comparison",
            ),
            StoryboardShot(
                id="shot_03",
                start=5.2,
                end=7.5,
                source_type="stock_photo",
                local_media_path=str(p_b),
                spoken_text="Su velocidad punta alcanza Mach 2.2 a gran altura.",
                key_entities=["Velocidad", "Mach 2.2"],
                pacing_tier="slow",
                beat_intent="reflection",
            ),
        ],
    )

    style_cfg = resolve_pro_editing_style(prof, {"episode_topic": "Aviación"}, clip)
    cfg_no_key = cfg.model_copy(update={"openrouter_api_key": ""})
    lbg = generate_or_load_living_backdrop(
        cache_dir=tmp_path / "bg",
        aspect_ratio="16:9",
        visual_bible={"episode_topic": "Aviación"},
        episode_name="Ep Test",
        profile=prof,
        style_cfg=style_cfg,
        settings=cfg_no_key,
    )
    clip.living_backdrop_path = str(lbg)
    plan_pro_storyboard_enhancements(
        storyboard=clip.storyboard,
        profile=prof,
        visual_bible={"episode_topic": "Aviación"},
        style_cfg=style_cfg,
        clip=clip,
    )
    assert clip.storyboard.shots[0].composition_layout == "framed_backdrop"
    assert clip.storyboard.shots[0].end_callout_value == "2005"
    assert clip.storyboard.shots[1].composition_layout == "split_dual"

    prof_settings = cfg.model_copy(update={"profiles_dir": tmp_path / "profiles"})
    store = ProfileStore(prof_settings)
    out_mp4 = tmp_path / "out" / "final_pro.mp4"
    thumb_jpg = tmp_path / "out" / "final_pro.jpg"
    render_final_video(
        clip=clip,
        profile=prof,
        output_mp4=out_mp4,
        thumbnail_jpg=thumb_jpg,
        store=store,
        settings=cfg,
        llm=None,
        render_shot_workers=1,
        burn_subtitles=False,
    )
    assert out_mp4.exists() and out_mp4.stat().st_size > 10_000
    assert thumb_jpg.exists()
    out_dur = get_audio_duration(out_mp4, cfg)
    assert 6.9 <= out_dur <= 8.2

    probe_dim = subprocess.run(
        [
            str(cfg.ffprobe_path),
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "csv=p=0:s=x",
            str(out_mp4),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    assert probe_dim.stdout.strip() == "1920x1080"
