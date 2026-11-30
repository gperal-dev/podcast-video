"""Acceptance & regression suite for PodcastForge Studio Editorial & Modular Curtain redesign."""

from __future__ import annotations

import json
import math
import wave
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from backend.config import get_settings
from backend.core.audio_analyzer import get_audio_duration
from backend.core.diarizer import evaluate_speaker_stability
from backend.core.editorial_engine import (
    _audit_and_refine_candidate,
    _run_cold_viewer_test,
    generate_intro_curtain_script,
    resolve_editorial_brief,
    run_editorial_selection,
)
from backend.core.openrouter_client import OpenRouterClient
from backend.core.pipeline import JobManager, _resolve_intro_curtain_policy_and_presentation
from backend.core.profile_store import ProfileStore
from backend.core.subtitle_engine import generate_ass_from_words
from backend.core.video_renderer import render_context_banner_png, render_final_video
from backend.core.visual_director import generate_storyboard
from backend.models.job import (
    ClipCandidate,
    ClipMetadata,
    EDLPlan,
    NarrativeSpan,
    SentenceSegment,
    StoryboardPlan,
    StoryboardShot,
    WordTimestamp,
)
from backend.models.profile import DurationWindow, IntroCurtainConfig, PodcasterProfile


def _make_sentences(count: int = 24, step_sec: float = 4.5, texts: list[str] | None = None) -> list[SentenceSegment]:
    sents: list[SentenceSegment] = []
    for i in range(count):
        t = (
            texts[i]
            if texts and i < len(texts)
            else f"Frase {i + 1} sobre una historia concreta del episodio con principio y final claro."
        )
        sents.append(
            SentenceSegment(
                id=f"S{i + 1:04d}",
                start=round(i * step_sec, 2),
                end=round((i + 1) * step_sec - 0.15, 2),
                text=t,
            )
        )
    return sents


def _write_tone_wav(path: Path, dur_sec: float = 4.0) -> Path:
    sr = 16000
    t = np.linspace(0.0, dur_sec, int(sr * dur_sec), endpoint=False)
    sig = 0.25 * np.sin(2.0 * math.pi * 220.0 * t)
    pcm = np.clip(sig * 32767.0, -32767, 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    return path


def test_backwards_compatibility_profiles_and_legacy_dicts() -> None:
    """Existing profile.json files & legacy config dicts deserialize cleanly with safe defaults."""
    profiles_dir = Path("profiles")
    loaded_count = 0
    for pf in profiles_dir.glob("*/profile.json"):
        raw = json.loads(pf.read_text(encoding="utf-8"))
        prof = PodcasterProfile.model_validate(raw)
        assert prof.id
        assert prof.intro_curtain.mode in ("off", "auto_if_needed", "always")
        assert prof.intro_curtain.presentation_mode in ("tts_curtain", "visual_banner_no_voice", "visual_card_silent")
        loaded_count += 1
    assert loaded_count >= 1

    # Legacy minimal dict without new fields
    legacy = PodcasterProfile.model_validate({"id": "legacy", "name": "Legacy", "podcast_name": "Old Show"})
    assert legacy.content_focus_preset == "auto_default"
    assert legacy.user_focus_prompt == ""
    assert legacy.focus_strictness == "prefer"
    assert legacy.intro_curtain.mode == "auto_if_needed"
    assert legacy.intro_curtain.presentation_mode == "tts_curtain"

    # Sync validator: mode="off" <-> enabled=False
    ic_off = IntroCurtainConfig(mode="off")
    assert ic_off.enabled is False
    ic_dis = IntroCurtainConfig(enabled=False)
    assert ic_dis.mode == "off"


def test_user_focus_3_scenarios_and_strict_soft_cap() -> None:
    """EditorialBrief + Prompts adapt cleanly across default, humor, and strict topic modes."""
    sents = _make_sentences(count=20, step_sec=5.0)
    base_profile = PodcasterProfile(
        id="p_focus",
        name="P",
        podcast_name="Show X",
        niche_description="Charla general",
        editorial_instructions="Prioriza historias memorables, datos contraintuitivos, giros narrativos y momentos con gancho claro.",
    )

    # 1. Default without custom user focus -> default memorable/magnetic criterion
    brief_default = resolve_editorial_brief(base_profile)
    assert brief_default.has_custom_focus is False
    assert brief_default.is_strict is False
    assert "CRITERIO EDITORIAL POR DEFECTO" in brief_default.prompt_block()

    # 2. Humor focus -> prompts switch away from solemn drama and reflect humor across pipeline
    humor_profile = base_profile.model_copy(
        update={
            "content_focus_preset": "humor_jokes",
            "user_focus_prompt": "Céntrate solo en chistes y momentos graciosos",
        }
    )
    brief_humor = resolve_editorial_brief(humor_profile)
    assert brief_humor.has_custom_focus is True
    assert "HUMOR" in brief_humor.prompt_block().upper()
    assert "cómico" in brief_humor.format_visual_mood_hint().lower()

    captured_prompts: list[tuple[str, str]] = []

    class _HumorCaptureLLM:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            captured_prompts.append((system_prompt, user_prompt))
            if "Biblia Visual" in user_prompt or "glossary" in user_prompt:
                return {
                    "episode_topic": "Anécdotas entre amigos",
                    "era_or_setting": "Estudio actual",
                    "visual_bible": {"visual_mood": "comedia expresiva", "fallback_query": "friends laughing studio"},
                }
            if "angles" in user_prompt:
                return {"angles": []}
            if "MODALIDAD: SHORTS" in user_prompt:
                return {
                    "clips": [
                        {
                            "spans": [{"start_sentence_id": "S0001", "end_sentence_id": "S0008", "role": "core"}],
                            "score": 90,
                            "summary": "Chiste completo sobre el taxi.",
                            "titles": ["El chiste del taxi"],
                        }
                    ]
                }
            if "PRUEBA DE ESPECTADOR FRÍO" in user_prompt:
                return {
                    "who": "Carlos y Marta",
                    "what_and_context": "Cuentan una broma en directo.",
                    "opening_4_6s_clear": True,
                    "unresolved_opening_references": [],
                    "topic_shifts": [],
                    "splices_coherent": True,
                    "broken_splices": [],
                    "resolution_answered": True,
                    "clean_start": True,
                    "clean_end": True,
                    "matches_user_focus": True,
                    "user_focus_score": 9,
                    "comprehension_score": 9,
                    "hook_strength": 8,
                    "context_clarity": 9,
                    "clean_boundaries": 9,
                    "resolution_score": 9,
                    "explanation_completeness": 9,
                    "standalone_summary": "Chiste completo.",
                }
            if "shots" in system_prompt or "storyboard" in system_prompt.lower():
                return {
                    "shots": [
                        {"start": 0.0, "end": 10.0, "source_type": "stock_video", "stock_query": "people laughing cafe", "reason": "chiste"}
                    ]
                }
            return {}

    humor_llm = _HumorCaptureLLM()
    humor_clips, _, _, _, vb = run_editorial_selection(
        sentences=sents,
        energy_blocks=[],
        silence_intervals=[],
        profile=humor_profile,
        llm=humor_llm,  # type: ignore[arg-type]
        req_cliffhanger=0,
        req_conclusive=1,
        req_medium=0,
        req_long=0,
        editorial_brief=brief_humor,
    )
    assert len(humor_clips) == 1
    assert any("Céntrate solo en chistes" in up for _, up in captured_prompts)
    assert any("NO penalices" in sp or "NO penalices" in up for sp, up in captured_prompts)

    # 3. Strict topic focus -> rejects off-topic candidates AND enforces soft cap (0 clips instead of filler)
    topic_profile = base_profile.model_copy(
        update={
            "content_focus_preset": "specific_topic",
            "user_focus_prompt": "solo hablar sobre la guerra fría",
            "focus_strictness": "strict",
        }
    )
    brief_topic = resolve_editorial_brief(topic_profile)
    assert brief_topic.is_strict is True

    class _StrictRejectLLM:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            if "Biblia Visual" in user_prompt or "glossary" in user_prompt:
                return {"episode_topic": "Recetas de cocina", "visual_bible": {}}
            if "angles" in user_prompt:
                return {"angles": []}
            if "MODALIDAD: SHORTS" in user_prompt:
                return {
                    "clips": [
                        {
                            "spans": [{"start_sentence_id": "S0001", "end_sentence_id": "S0008", "role": "core"}],
                            "score": 88,
                            "summary": "Hablan de paella.",
                            "titles": ["Receta de paella"],
                        }
                    ]
                }
            if "PRUEBA DE ESPECTADOR FRÍO" in user_prompt:
                return {
                    "who": "Luis",
                    "what_and_context": "Cocina paella valenciana.",
                    "opening_4_6s_clear": True,
                    "unresolved_opening_references": [],
                    "topic_shifts": [],
                    "splices_coherent": True,
                    "broken_splices": [],
                    "resolution_answered": True,
                    "clean_start": True,
                    "clean_end": True,
                    "matches_user_focus": False,
                    "user_focus_score": 1,
                    "comprehension_score": 9,
                    "hook_strength": 8,
                    "context_clarity": 9,
                    "clean_boundaries": 9,
                    "resolution_score": 9,
                    "explanation_completeness": 9,
                }
            if "REPARACIÓN EDITORIAL" in user_prompt:
                return {"action": "reject", "issue": "No trata sobre la guerra fría", "refined_spans": []}
            return {}

    strict_clips, warnings, _, _, _ = run_editorial_selection(
        sentences=sents,
        energy_blocks=[],
        silence_intervals=[],
        profile=topic_profile,
        llm=_StrictRejectLLM(),  # type: ignore[arg-type]
        req_cliffhanger=0,
        req_conclusive=3,
        req_medium=0,
        req_long=0,
        editorial_brief=brief_topic,
    )
    assert strict_clips == []
    assert any("techo blando" in w.lower() or "parcial" in w.lower() for w in warnings)


def test_cold_viewer_v2_orphan_refs_topic_shifts_and_cross_model() -> None:
    """Cold Viewer v2 rejects orphan opening pronouns & topic shifts deterministically, and uses cross-model auditor."""
    settings = get_settings()
    client = OpenRouterClient(settings)
    assert client._candidate_models("auditor")[0] == settings.openrouter_model_editorial_strong

    sents = _make_sentences(
        count=10,
        step_sec=4.5,
        texts=[
            "Eso que decías ayer sobre él no tiene sentido ninguno.",
            "Luego se fueron todos y cambiaron el proyecto entero.",
            "Por otro lado me compré unas zapatillas nuevas en Madrid.",
            "Y así cerramos este bloque.",
            *[f"Frase relleno {i}." for i in range(6)],
        ],
    )
    id_to_idx = {s.id: i for i, s in enumerate(sents)}
    cand = ClipCandidate(
        id="cv2_1",
        clip_type="short_conclusive",
        aspect_ratio="9:16",
        score=85,
        slug="cv2-test",
        start_sentence_id="S0001",
        end_sentence_id="S0006",
        orig_start=0.0,
        orig_end=27.0,
        estimated_post_cut_sec=26.0,
        narrative_spans=[NarrativeSpan(start_sentence_id="S0001", end_sentence_id="S0006", orig_start=0.0, orig_end=27.0, role="core")],
        metadata=ClipMetadata(titles=["Test"]),
    )

    roles_seen: list[str] = []

    class _ColdV2Mock:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            roles_seen.append(role)
            if "PRUEBA DE ESPECTADOR FRÍO" in user_prompt:
                # Even if LLM puts high scores and opening_4_6s_clear=True, unresolved refs & topic shifts force failure!
                return {
                    "who": "Él",
                    "what_and_context": "Un proyecto y unas zapatillas.",
                    "opening_4_6s_clear": True,
                    "unresolved_opening_references": ["Eso que decías", "él"],
                    "topic_shifts": ["Salto brusco a zapatillas en S0003"],
                    "splices_coherent": True,
                    "broken_splices": [],
                    "resolution_answered": True,
                    "clean_start": True,
                    "clean_end": True,
                    "comprehension_score": 9,
                    "hook_strength": 8,
                    "context_clarity": 9,
                    "clean_boundaries": 9,
                    "resolution_score": 9,
                    "explanation_completeness": 8,
                }
            if "REPARACIÓN EDITORIAL" in user_prompt:
                return {"action": "reject", "issue": "Irrecuperable", "refined_spans": []}
            return {}

    ev = _run_cold_viewer_test(cand, sents, id_to_idx, _ColdV2Mock(), model_role="auditor")  # type: ignore[arg-type]
    assert roles_seen[0] == "auditor"
    assert ev["passed_full"] is False
    assert ev["opening_4_6s_clear"] is False
    assert ev["splices_coherent"] is False
    assert ev["needs_ai_intro_curtain"] is True

    # Under intro_policy_override="off", candidate with unresolved opening + rejected repair MUST be discarded
    profile_off = PodcasterProfile(
        id="p_off",
        name="Off",
        podcast_name="Off",
        intro_curtain=IntroCurtainConfig(mode="off"),
    )
    res_off = _audit_and_refine_candidate(
        cand=cand,
        sentences=sents,
        id_to_idx=id_to_idx,
        target_window=DurationWindow(min_sec=15.0, max_sec=60.0),
        silence_intervals=[],
        audio_config=profile_off.audio,
        energy_blocks=[],
        llm=_ColdV2Mock(),  # type: ignore[arg-type]
        profile=profile_off,
        intro_policy_override="off",
    )
    assert res_off is None


def test_intro_curtain_3_modes_and_real_ffmpeg_visual_banner(tmp_path: Path) -> None:
    """Tests Option A editorial curtain generation, policy decoupling, safe-zone banners, and real FFmpeg render."""
    # 1. Option A script uses editorial/editorial_strong (never fast) and filters clickbait
    profile = PodcasterProfile(
        id="p_ic",
        name="IC",
        podcast_name="Historia Hoy",
        intro_curtain=IntroCurtainConfig(
            mode="auto_if_needed",
            presentation_mode="visual_banner_no_voice",
            banner_duration_sec=3.0,
        ),
    )
    clip_stub = ClipCandidate(
        id="short_ic",
        clip_type="short_conclusive",
        aspect_ratio="9:16",
        score=90,
        slug="spitfire",
        start_sentence_id="S0001",
        end_sentence_id="S0002",
        orig_start=0.0,
        orig_end=2.7,
        summary="El fallo del carburador del Spitfire en 1940.",
        mapped_words=[
            WordTimestamp(word="En", start=0.0, end=0.2),
            WordTimestamp(word="1940", start=0.2, end=0.6),
            WordTimestamp(word="el", start=0.6, end=0.8),
            WordTimestamp(word="motor", start=0.8, end=1.2),
            WordTimestamp(word="se", start=1.2, end=1.4),
            WordTimestamp(word="paraba", start=1.4, end=1.9),
            WordTimestamp(word="al", start=1.9, end=2.1),
            WordTimestamp(word="picar.", start=2.1, end=2.7),
        ],
    )

    tiers_used: list[str] = []

    class _OptionAMock:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            tiers_used.append(role)
            if role == "editorial":
                # First try returns banned clickbait -> must fall through to editorial_strong!
                return {
                    "spoken_hook": "No vas a creer lo que pasó con este avión militar en el cielo.",
                    "visual_context_banner": "No vas a creer lo que pasó",
                    "phrases": ["No vas a creer", "lo que pasó."],
                    "badge": "HISTORIA",
                }
            return {
                "spoken_hook": "En 1940, Beatrice Shilling resolvió el fallo del carburador del caza británico Spitfire.",
                "visual_context_banner": "1940: el fallo crítico del Spitfire en picado",
                "phrases": [
                    "En 1940, Beatrice Shilling",
                    "resolvió el fallo del carburador",
                    "del caza británico Spitfire.",
                ],
                "badge": "AVIACIÓN 1940",
            }

    ic_res = generate_intro_curtain_script(
        clip_stub,
        profile,
        {"episode_topic": "Aviación WWII", "era_or_setting": "Reino Unido 1940"},
        _OptionAMock(),  # type: ignore[arg-type]
    )
    assert "fast" not in tiers_used
    assert tiers_used == ["editorial", "editorial_strong"]
    assert "Beatrice Shilling" in ic_res["spoken_hook"]
    assert "Spitfire" in ic_res["visual_context_banner"]

    # 2. Policy & presentation resolution across all modes
    assert _resolve_intro_curtain_policy_and_presentation("off", "tts_curtain", None, profile.intro_curtain, "short_conclusive")[0] == "off"
    assert _resolve_intro_curtain_policy_and_presentation("always", "visual_banner_no_voice", None, profile.intro_curtain, "short_conclusive") == ("always", "visual_banner_no_voice")
    assert _resolve_intro_curtain_policy_and_presentation("auto_if_needed", "visual_card_silent", None, profile.intro_curtain, "short_conclusive") == ("auto_if_needed", "visual_card_silent")

    # 3. Safe-zone PNG generation for 9:16, 16:9, 1:1
    for aspect, (w, h) in [("9x16", (1080, 1920)), ("16x9", (1920, 1080)), ("1x1", (1080, 1080))]:
        out_png = tmp_path / f"banner_{aspect}.png"
        render_context_banner_png(out_png, w, h, ic_res["visual_context_banner"], badge_text=ic_res["badge"])
        with Image.open(out_png) as im:
            assert im.size == (w, h)
            assert im.mode == "RGBA"

    # 4. Real FFmpeg render of visual_banner_no_voice: audio starts at t=0.0 (no TTS prepended) & ASS burns cleanly
    cfg = get_settings().model_copy(
        update={
            "base_dir": tmp_path,
            "profiles_dir": tmp_path / "profiles",
            "processing_dir": tmp_path / "processing",
            "output_dir": tmp_path / "output",
            "cache_dir": tmp_path / "cache",
        }
    )
    store = ProfileStore(cfg)
    store.save_profile(profile)

    wav_path = _write_tone_wav(tmp_path / "clean_body.wav", dur_sec=3.6)
    words = [
        WordTimestamp(word="En", start=0.05, end=0.35),
        WordTimestamp(word="mil", start=0.40, end=0.75),
        WordTimestamp(word="novecientos", start=0.80, end=1.40),
        WordTimestamp(word="cuarenta", start=1.45, end=2.00),
        WordTimestamp(word="todo", start=2.05, end=2.50),
        WordTimestamp(word="cambió.", start=2.55, end=3.30),
    ]
    ass_path = tmp_path / "subs.ass"
    generate_ass_from_words(words, ass_path, "9:16", profile.subtitles, is_short=True, skip_before_sec=0.0)
    ass_txt = ass_path.read_text(encoding="utf-8")
    assert "Dialogue: 0,0:00:00." in ass_txt  # starts right at t=0.0 over host voice

    clip_render = ClipCandidate(
        id="banner_render_01",
        clip_type="short_conclusive",
        aspect_ratio="9:16",
        score=92,
        slug="banner-render",
        start_sentence_id="S0001",
        end_sentence_id="S0002",
        orig_start=0.0,
        orig_end=3.6,
        clean_wav_path=str(wav_path),
        ass_path=str(ass_path),
        mapped_words=words,
        edl=EDLPlan(clip_id="banner_render_01", orig_clip_start=0.0, orig_clip_end=3.6, orig_duration=3.6, edited_duration=3.6),
        intro_curtain_enabled=True,
        intro_curtain_presentation="visual_banner_no_voice",
        intro_curtain_text=ic_res["spoken_hook"],
        intro_curtain_banner_text=ic_res["visual_context_banner"],
        intro_curtain_badge=ic_res["badge"],
        intro_curtain_duration_sec=0.0,
        outro_curtain_enabled=False,
        visual_hook_enabled=False,
        storyboard=StoryboardPlan(
            clip_id="banner_render_01",
            aspect_ratio="9:16",
            duration=3.6,
            shots=[
                StoryboardShot(
                    id="shot_01",
                    start=0.0,
                    end=3.6,
                    source_type="title_card",
                    card_title="Spitfire 1940",
                )
            ],
        ),
        metadata=ClipMetadata(titles=["Spitfire 1940"]),
    )
    out_mp4 = tmp_path / "final_banner.mp4"
    thumb_jpg = tmp_path / "thumb.jpg"
    render_final_video(clip_render, profile, out_mp4, thumb_jpg, store=store, settings=cfg)
    assert out_mp4.exists() and out_mp4.stat().st_size > 10_000
    rendered_dur = get_audio_duration(out_mp4, cfg)
    assert abs(rendered_dur - 3.6) < 0.45  # No TTS intro block prepended; real audio starts at t=0.0


def test_diarizer_stability_visual_dynamism_and_job_persistence(tmp_path: Path) -> None:
    """Tests speaker stability shield, Visual Director opening dynamism, and JobManager overrides persistence."""
    # 1. Clean 2-speaker turns >=2s -> stable
    clean_words = [
        WordTimestamp(word="Hola", start=0.0, end=1.0, speaker="SPEAKER_01"),
        WordTimestamp(word="mundo", start=1.1, end=2.5, speaker="SPEAKER_01"),
        WordTimestamp(word="qué", start=2.6, end=3.6, speaker="SPEAKER_02"),
        WordTimestamp(word="tal", start=3.7, end=5.2, speaker="SPEAKER_02"),
    ]
    ok_clean, conf_clean, _ = evaluate_speaker_stability(clean_words)
    assert ok_clean is True and conf_clean >= 0.55

    # 2. Rapid erratic flips <1.35s -> unstable fallback triggered
    noisy_words = [
        WordTimestamp(word=f"w{i}", start=i * 0.5, end=(i + 1) * 0.5 - 0.05, speaker="SPEAKER_01" if i % 2 == 0 else "SPEAKER_02")
        for i in range(12)
    ]
    ok_noisy, conf_noisy, note_noisy = evaluate_speaker_stability(noisy_words)
    assert ok_noisy is False and conf_noisy < 0.55 and "color único" in note_noisy.lower()

    # 3. Visual Director promotes opening static stock_photo (<8s) to stock_video
    class _StaticOpenMock:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            assert "ARRANQUE DINÁMICO" in user_prompt
            return {
                "shots": [
                    {"start": 0.0, "end": 4.0, "source_type": "stock_photo", "stock_query": "comedy stage mic", "reason": "inicio"},
                    {"start": 4.0, "end": 8.0, "source_type": "stock_photo", "stock_query": "friends laughing bar", "reason": "chiste"},
                    {"start": 8.0, "end": 12.0, "source_type": "stock_photo", "stock_query": "city street night", "reason": "cierre"},
                ]
            }

    prof = PodcasterProfile(
        id="p_vis",
        name="Vis",
        podcast_name="Comedia FM",
        content_focus_preset="humor_jokes",
        user_focus_prompt="solo chistes",
    )
    clip_v = ClipCandidate(
        id="v1",
        clip_type="short_conclusive",
        aspect_ratio="9:16",
        score=88,
        slug="v1",
        start_sentence_id="S0001",
        end_sentence_id="S0003",
        orig_start=0.0,
        orig_end=12.0,
        edl=EDLPlan(clip_id="v1", orig_clip_start=0.0, orig_clip_end=12.0, orig_duration=12.0, edited_duration=12.0),
        mapped_words=[
            WordTimestamp(word="Chiste", start=0.0, end=4.0),
            WordTimestamp(word="en", start=4.0, end=8.0),
            WordTimestamp(word="directo", start=8.0, end=12.0),
        ],
    )
    sb = generate_storyboard(
        clip_v,
        prof,
        episode_images=[],
        llm=_StaticOpenMock(),  # type: ignore[arg-type]
        visual_bible={"episode_topic": "Humor"},
        editorial_brief=resolve_editorial_brief(prof),
    )
    assert sb.shots[0].source_type == "stock_video"
    assert sb.shots[1].source_type == "stock_video"

    # 4. JobManager persists editorial focus & intro curtain overrides
    cfg = get_settings().model_copy(
        update={
            "base_dir": tmp_path,
            "profiles_dir": tmp_path / "profiles",
            "processing_dir": tmp_path / "processing",
            "output_dir": tmp_path / "output",
            "cache_dir": tmp_path / "cache",
        }
    )
    jm = JobManager(cfg)
    jm.store.save_profile(prof)
    src = tmp_path / "ep.mp3"
    src.write_bytes(b"ID3" + b"\x00" * 64)
    job = jm.create_job(
        profile_id=prof.id,
        source_audio_path=src,
        user_focus_prompt="solo chistes",
        content_focus_preset="humor_jokes",
        focus_strictness="strict",
        intro_curtain_mode="always",
        intro_curtain_presentation="visual_banner_no_voice",
    )
    reloaded = jm.load_job(job.job_id)
    assert reloaded.user_focus_prompt == "solo chistes"
    assert reloaded.content_focus_preset == "humor_jokes"
    assert reloaded.focus_strictness == "strict"
    assert reloaded.intro_curtain_mode == "always"
    assert reloaded.intro_curtain_presentation == "visual_banner_no_voice"
