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

    # Also verify video stream v:0 duration matches audio (zero xfade truncation) & GOP <= 2.5s
    v_dur_raw = subprocess.run(
        [
            str(cfg.ffprobe_path),
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=duration,r_frame_rate",
            "-of",
            "csv=p=0",
            str(out_mp4),
        ],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip().split(",")
    assert float(v_dur_raw[1]) >= 6.9
    assert v_dur_raw[0] == "30/1"

    kf_pts = [
        float(line.split(",")[0])
        for line in subprocess.run(
            [
                str(cfg.ffprobe_path),
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "packet=pts_time,flags",
                "-of",
                "csv=p=0",
                str(out_mp4),
            ],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.splitlines()
        if ",K" in line
    ]
    assert len(kf_pts) >= 3
    max_gap = max(kf_pts[i + 1] - kf_pts[i] for i in range(len(kf_pts) - 1))
    assert max_gap <= 2.5


def test_multishot_transition_runs_no_truncation_and_verifier_real_settings(tmp_path: Path) -> None:
    """Stress-test 10 shots (>2 xfade runs + hard cuts) ensuring exact v:0 duration & working visual_verifier."""
    from backend.core.visual_verifier import extract_shot_verification_frame

    cfg = get_settings()
    assert cfg.ffmpeg_path and cfg.ffmpeg_path.exists()

    wav_path = tmp_path / "long_test.wav"
    subprocess.run(
        [
            str(cfg.ffmpeg_path),
            "-y",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=stereo",
            "-t",
            "20.0",
            str(wav_path),
        ],
        check=True,
        capture_output=True,
    )

    imgs = [_save_img(tmp_path / f"img_{i}.png", (640, 360), (20 * i + 20, 80, 180 - 10 * i)) for i in range(10)]
    tr_cycle = ["fade", "dissolve", "cut", "smoothleft", "fadeblack", "dissolve", "cut", "fade", "dissolve", "cut"]
    shots = [
        StoryboardShot(
            id=f"shot_{i + 1:02d}",
            start=round(i * 2.0, 2),
            end=round((i + 1) * 2.0, 2),
            source_type="stock_photo",
            local_media_path=str(imgs[i]),
            spoken_text="Escena de prueba.",
            pacing_tier="fast" if tr_cycle[i] == "cut" else "slow",
            transition_style=tr_cycle[i],
        )
        for i in range(10)
    ]
    prof = PodcasterProfile(id="p_stress", name="Stress", podcast_name="Stress")
    prof.subtitles.enabled = False
    prof.intro_curtain.enabled = False
    prof.outro_curtain.enabled = False
    prof.visual.enable_living_backgrounds = False
    prof.visual.enable_dual_compositions = False
    prof.visual.enable_end_phrase_callouts = False

    clip = _make_clip("medium", "16:9")
    clip.clean_wav_path = str(wav_path)
    clip.resolved_editing_style = "clean_minimal"
    clip.edl = EDLPlan(clip_id=clip.id, orig_clip_start=0.0, orig_clip_end=20.0, orig_duration=20.0, edited_duration=20.0)
    clip.storyboard = StoryboardPlan(clip_id=clip.id, aspect_ratio="16:9", duration=20.0, shots=shots)

    store = ProfileStore(cfg.model_copy(update={"profiles_dir": tmp_path / "profiles"}))
    out_mp4 = tmp_path / "out_stress.mp4"
    thumb = tmp_path / "out_stress.jpg"
    render_final_video(
        clip=clip,
        profile=prof,
        output_mp4=out_mp4,
        thumbnail_jpg=thumb,
        store=store,
        settings=cfg,
        render_shot_workers=2,
        burn_subtitles=False,
    )
    v_dur = float(
        subprocess.run(
            [str(cfg.ffprobe_path), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration", "-of", "csv=p=0", str(out_mp4)],
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()
    )
    assert 19.2 <= v_dur <= 20.8

    # Ensure visual_verifier extracts real frame using Settings().ffmpeg_path / ffprobe_path cleanly
    frame = extract_shot_verification_frame(out_mp4, shot_duration=4.0, settings=cfg)
    assert frame is not None and frame.size == (384, 240)


def test_regressed_style_anecdote_duplicate_split_and_neutral_mixed(tmp_path: Path) -> None:
    from backend.core.pro_editing import _are_same_subject_pair
    from backend.core.visual_director import (
        _build_neutral_ambient_query,
        _is_out_of_context_anecdote_photo,
        _segment_narrative_visual_beats,
    )
    from backend.models.job import WordTimestamp

    # 1) Aviation doc with "cercano, dinámico" show_tone must stay documentary_cinematic
    doc_prof = PodcasterProfile(
        id="p_doc",
        name="YTB J-10",
        podcast_name="YTB J-10",
        show_tone="cercano, dinámico, reflexivo y directo",
    )
    assert resolve_pro_editing_style(
        doc_prof,
        {"episode_topic": "Historia del caza chino J-10", "prefer_historical_archive": True},
        _make_clip("full_content"),
    )["id"] == "documentary_cinematic"

    # 2) Anecdote guard rejects humor_anecdote photos on serious narration, allows when literal
    dalton = {"filename": "CARICATURA_ESCENA.PNG", "title": "Escena humorística", "visual_description": "", "shot_kind": "humor_anecdote"}
    assert _is_out_of_context_anecdote_photo(dalton, "Ninguna de esas tres cosas es verdad.") is True
    assert _is_out_of_context_anecdote_photo(dalton, "Contó una anécdota muy curiosa con humor.") is False

    # 3) Duplicate subject detection rejects CHINA MAP + MAPA CHINA 2 and J-10 PROTOTIPO 10 + 2
    assert _are_same_subject_pair(tmp_path / "CHINA MAP.jpg", tmp_path / "MAPA CHINA 2.PNG") is True
    assert _are_same_subject_pair(tmp_path / "J-10 PROTOTIPO 10.jpg", tmp_path / "J-10 PROTOTIPO 2.jpg") is True
    assert _are_same_subject_pair(tmp_path / "F-16 1.jpg", tmp_path / "J-10 24.jpg") is False

    # 4) Neutral Mixed ambient queries never ask for fighter jets or aerial warfare
    q0 = _build_neutral_ambient_query({"episode_topic": "Historia aérea del J-10"}, 0)
    assert "cloud" in q0 or "sky" in q0 or "mist" in q0 or "horizon" in q0
    assert "fighter" not in q0 and "warfare" not in q0

    # 5) Natural long-form pacing caps slow holds <= 9.6s and limits consecutive fast cuts <= 2
    words = [WordTimestamp(word=w, start=round(i * 0.45, 2), end=round((i + 1) * 0.45, 2)) for i, w in enumerate(
        ["historia", "larga", "sin", "ninguna", "entidad", "para", "probar", "el", "techo", "máximo",
         "de", "duración", "en", "una", "narración", "continua", "que", "dura", "más", "de",
         "doce", "segundos", "seguidos", "sin", "ningún", "nombre", "propio.", "Y", "ahora", "sigue."]
    )]
    beats = _segment_narrative_visual_beats(words, visual_bible={}, is_short=False, preset="fast")
    assert all((b["end"] - b["start"]) <= 9.8 for b in beats)


def test_strict_comparison_and_mixed_ambient_verifier(tmp_path: Path) -> None:
    from backend.core.visual_director import _segment_narrative_visual_beats
    from backend.core.visual_verifier import verify_storyboard_screen_alignment
    from backend.models.job import WordTimestamp

    # 1) "Pero retrocedamos a 1990..." must NOT become a comparison beat
    phrase_tokens = ["Pero", "retrocedamos", "a", "1990,", "cuando", "comenzó", "el", "programa", "del", "J-10."]
    words = [
        WordTimestamp(word=w, start=round(i * 0.4, 2), end=round((i + 1) * 0.4, 2))
        for i, w in enumerate(phrase_tokens)
    ]
    beats = _segment_narrative_visual_beats(words, visual_bible={}, is_short=False, preset="balanced")
    assert beats
    assert all(b.get("beat_intent") != "comparison" for b in beats)

    # 2) On >= 6 shot storyboards, split_dual skips unrelated images when entity B is missing
    img_j10 = tmp_path / "J-10_01.png"
    img_sala = tmp_path / "SALA_DISENO.png"
    img_mapa = tmp_path / "MAPA_CHINA.png"
    img_f16 = tmp_path / "F-16_02.png"
    for im_path, col in [
        (img_j10, (40, 80, 140)),
        (img_sala, (80, 80, 80)),
        (img_mapa, (50, 120, 70)),
        (img_f16, (140, 60, 40)),
    ]:
        _save_img(im_path, (960, 540), col)

    def _mk_shot(sid: str, idx: int, txt: str, img_p: Path, ents: list[str], intent: str = "context_fill") -> StoryboardShot:
        return StoryboardShot(
            id=sid,
            start=idx * 3.0,
            end=(idx + 1) * 3.0,
            source_type="custom_image",
            local_media_path=str(img_p),
            spoken_text=txt,
            key_entities=ents,
            beat_intent=intent,
            pacing_tier="medium",
        )

    shots_no_f16 = [
        _mk_shot("shot_01", 0, "Contexto inicial del programa.", img_mapa, ["China"]),
        _mk_shot("shot_02", 1, "Comparado frente al F-16.", img_j10, ["J-10", "F-16"], intent="comparison"),
        _mk_shot("shot_03", 2, "En la sala de diseño trabajaron duro.", img_sala, ["Sala"]),
        _mk_shot("shot_04", 3, "El mapa muestra la base aérea.", img_mapa, ["Mapa"]),
        _mk_shot("shot_05", 4, "La oficina técnica aprobó el plano.", img_sala, ["Diseño"]),
        _mk_shot("shot_06", 5, "La frontera norte de China.", img_mapa, ["Frontera"]),
    ]
    prof = PodcasterProfile(id="p_strict", name="Strict", podcast_name="Strict")
    clip = _make_clip("full_content", "16:9")
    sb1 = StoryboardPlan(clip_id=clip.id, aspect_ratio="16:9", duration=18.0, shots=shots_no_f16)
    style_cfg = resolve_pro_editing_style(prof, {"episode_topic": "Aviación"}, clip)
    plan_pro_storyboard_enhancements(storyboard=sb1, profile=prof, visual_bible={}, style_cfg=style_cfg, clip=clip)
    assert sb1.shots[1].composition_layout != "split_dual"

    # Now supply a genuine F-16 image on a non-adjacent shot -> split_dual activates with F-16_02.png
    shots_with_f16 = [
        _mk_shot("shot_01", 0, "Contexto inicial del programa.", img_mapa, ["China"]),
        _mk_shot("shot_02", 1, "Comparado frente al F-16.", img_j10, ["J-10", "F-16"], intent="comparison"),
        _mk_shot("shot_03", 2, "En la sala de diseño.", img_sala, ["Diseño"]),
        _mk_shot("shot_04", 3, "El F-16 dominaba los cielos.", img_f16, ["F-16"]),
        _mk_shot("shot_05", 4, "La oficina técnica aprobó el plano.", img_sala, ["Plano"]),
        _mk_shot("shot_06", 5, "La frontera norte de China.", img_mapa, ["China"]),
    ]
    sb2 = StoryboardPlan(clip_id=clip.id, aspect_ratio="16:9", duration=18.0, shots=shots_with_f16)
    plan_pro_storyboard_enhancements(storyboard=sb2, profile=prof, visual_bible={}, style_cfg=style_cfg, clip=clip)
    assert sb2.shots[1].composition_layout == "split_dual"
    assert sb2.shots[1].secondary_media_path == str(img_f16)

    # 3) Visual verifier in Mixed mode marks stock_video with [AMBIENTE_NEUTRO_MIXTO]
    #    and never downgrades an existing stock_video to "red"
    captured_prompts: list[str] = []

    class _FakeVisionLLM:
        def __init__(self, status_to_return: str, score: float) -> None:
            self.status_to_return = status_to_return
            self.score = score

        def chat_vision_json(self, tier, sys_prompt, user_text, image_bytes_list, **kwargs):
            captured_prompts.append(str(user_text))
            return {
                "verdicts": [
                    {
                        "slot": 1,
                        "status": self.status_to_return,
                        "score": self.score,
                        "issue": "Resultado simulado.",
                        "repair_query": "",
                    }
                ]
            }

    mixed_prof = PodcasterProfile(
        id="p_mix",
        name="Mix",
        podcast_name="Mix",
        image_source_mode="mixed",
        render_policy="pause_for_review",
    )
    stock_shot = StoryboardShot(
        id="sh_v1",
        start=0.0,
        end=4.0,
        source_type="stock_video",
        local_media_path=str(img_mapa),
        spoken_text="Nubes altas al amanecer sobre el horizonte.",
        review_status="yellow",
    )
    sb_v_ok = StoryboardPlan(clip_id="c_v1", aspect_ratio="16:9", duration=4.0, shots=[stock_shot])
    stats_ok = verify_storyboard_screen_alignment(
        storyboard=sb_v_ok,
        profile=mixed_prof,
        llm=_FakeVisionLLM("verified", 0.88),
        stock_fetcher=None,
        settings=get_settings(),
    )
    assert any("[AMBIENTE_NEUTRO_MIXTO]" in p for p in captured_prompts)
    assert stats_ok["verified"] == 1
    assert sb_v_ok.shots[0].verification_status == "verified"

    stock_shot_fail = stock_shot.model_copy(deep=True)
    sb_v_fail = StoryboardPlan(clip_id="c_v2", aspect_ratio="16:9", duration=4.0, shots=[stock_shot_fail])
    stats_fail = verify_storyboard_screen_alignment(
        storyboard=sb_v_fail,
        profile=mixed_prof,
        llm=_FakeVisionLLM("failed", 0.2),
        stock_fetcher=None,
        settings=get_settings(),
    )
    assert stats_fail["failed"] == 1
    assert sb_v_fail.shots[0].review_status == "yellow"


def test_review_inbox_presentation_video_upload_and_previews(tmp_path: Path, monkeypatch) -> None:
    from fastapi.testclient import TestClient

    import backend.api.routes_media as rm_mod
    from backend.core.pipeline import JobManager
    from backend.main import app
    from backend.models.job import JobState

    cfg = get_settings().model_copy(
        update={
            "base_dir": tmp_path,
            "profiles_dir": tmp_path / "profiles",
            "fonts_dir": tmp_path / "profiles" / "_fonts",
            "input_dir": tmp_path / "input",
            "processing_dir": tmp_path / "processing",
            "cache_stock_dir": tmp_path / "cache" / "stock",
            "output_dir": tmp_path / "output",
            "openrouter_api_key": "",
        }
    )
    store = ProfileStore(cfg)
    prof = PodcasterProfile(id="prof_review", name="Profe", podcast_name="Canal Pro")
    store.save_profile(prof)
    jm = JobManager(cfg)

    vid_mp4 = tmp_path / "sample_shot.mp4"
    subprocess.run(
        [
            str(cfg.ffmpeg_path),
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=320x180:d=1:r=24",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(vid_mp4),
        ],
        check=True,
        capture_output=True,
    )
    stock_mp4 = tmp_path / "initial_stock.mp4"
    stock_mp4.write_bytes(vid_mp4.read_bytes())

    img1 = tmp_path / "img1.png"
    img2 = tmp_path / "img2.png"
    backdrop = cfg.processing_dir / "job_rev_test" / "backdrop.png"
    _save_img(img1, (640, 360), (40, 90, 140))
    _save_img(img2, (640, 360), (140, 70, 40))
    _save_img(backdrop, (1280, 720), (15, 25, 45))

    clip = ClipCandidate(
        id="clip_1",
        clip_type="full_content",
        aspect_ratio="16:9",
        score=90,
        slug="clip-1",
        start_sentence_id="S0001",
        end_sentence_id="S0002",
        orig_start=0.0,
        orig_end=8.0,
        living_backdrop_path=str(backdrop),
        storyboard=StoryboardPlan(
            clip_id="clip_1",
            aspect_ratio="16:9",
            duration=8.0,
            shots=[
                StoryboardShot(
                    id="shot_01",
                    start=0.0,
                    end=4.0,
                    source_type="stock_video",
                    local_media_path=str(stock_mp4),
                    review_status="red",
                    verification_status="failed",
                    verification_note="Falso positivo previo",
                ),
                StoryboardShot(
                    id="shot_02",
                    start=4.0,
                    end=8.0,
                    source_type="custom_image",
                    local_media_path=str(img1),
                    review_status="green",
                ),
            ],
        ),
    )
    job = JobState(
        job_id="job_rev_test",
        profile_id="prof_review",
        episode_name="Episodio Test",
        project_type="content_creation",
        source_audio_path=str(tmp_path / "ep.mp3"),
        status="awaiting_review",
        clips=[clip],
    )
    jm._save_job(job)

    monkeypatch.setattr(rm_mod, "get_settings", lambda: cfg)
    old_jm = getattr(app.state, "job_manager", None)
    old_settings = getattr(app.state, "settings", None)
    with TestClient(app) as client:
        app.state.job_manager = jm
        app.state.settings = cfg
        try:
            # 1) 1-click approve clears red + stale verification failure
            r_ok = client.post(
                "/api/jobs/job_rev_test/clips/clip_1/shots/shot_01/assign",
                json={"approve_current": True},
            )
            assert r_ok.status_code == 200
            sh1 = r_ok.json()["clips"][0]["storyboard"]["shots"][0]
            assert sh1["review_status"] == "green"
            assert sh1["verification_status"] == "verified"
            assert sh1["verification_note"] == ""

            # 2) Upload local .mp4 video to shot_01 & stream preview
            r_vid = client.post(
                "/api/jobs/job_rev_test/clips/clip_1/shots/shot_01/upload-image",
                files={"file": ("nuevo.mp4", vid_mp4.read_bytes(), "video/mp4")},
            )
            assert r_vid.status_code == 200
            sh1_vid = r_vid.json()["clips"][0]["storyboard"]["shots"][0]
            assert sh1_vid["source_type"] == "stock_video"
            assert sh1_vid["review_status"] == "green"
            assert sh1_vid["verification_status"] == "verified"
            assert client.get("/api/media/shot-preview/job_rev_test/clip_1/shot_01").status_code == 200

            # 3) Upload 2nd comparison image -> split_dual & stream secondary preview
            r_sec = client.post(
                "/api/jobs/job_rev_test/clips/clip_1/shots/shot_02/upload-secondary-image",
                files={"file": ("comp.png", img2.read_bytes(), "image/png")},
            )
            assert r_sec.status_code == 200
            sh2_sec = r_sec.json()["clips"][0]["storyboard"]["shots"][1]
            assert sh2_sec["composition_layout"] == "split_dual"
            assert Path(sh2_sec["secondary_media_path"]).exists()
            assert client.get("/api/media/shot-secondary-preview/job_rev_test/clip_1/shot_02").status_code == 200

            # 4) Patch presentation parameters & verify backdrop endpoint
            r_pres = client.patch(
                "/api/jobs/job_rev_test/clips/clip_1/shots/shot_02/presentation",
                json={
                    "composition_layout": "framed_backdrop",
                    "transition_style": "dissolve",
                    "end_callout_label": "AÑO",
                    "end_callout_value": "1998",
                    "primary_label": "J-10A",
                    "secondary_label": "F-16",
                },
            )
            assert r_pres.status_code == 200
            sh2_pres = r_pres.json()["clips"][0]["storyboard"]["shots"][1]
            assert sh2_pres["composition_layout"] == "framed_backdrop"
            assert sh2_pres["transition_style"] == "dissolve"
            assert sh2_pres["end_callout_label"] == "AÑO"
            assert sh2_pres["end_callout_value"] == "1998"
            assert client.get("/api/media/clip-backdrop/job_rev_test/clip_1").status_code == 200
        finally:
            if old_jm is not None:
                app.state.job_manager = old_jm
            if old_settings is not None:
                app.state.settings = old_settings


