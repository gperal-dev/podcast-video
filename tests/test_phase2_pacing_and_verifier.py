from __future__ import annotations

import io
from pathlib import Path
from types import SimpleNamespace

from PIL import Image

from backend.core.stock_fetcher import StockFetcher
from backend.core.visual_director import (
    _normalize_storyboard_coverage,
    _segment_narrative_visual_beats,
)
from backend.core.visual_verifier import verify_storyboard_screen_alignment
from backend.models.job import StoryboardPlan, StoryboardShot, WordTimestamp
from backend.models.profile import PodcasterProfile


def _make_words(tokens: list[tuple[str, float, float]]) -> list[WordTimestamp]:
    return [WordTimestamp(word=w, start=s, end=e) for w, s, e in tokens]


def _save_solid_png(path: Path, color: tuple[int, int, int]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", (320, 180), color)
    im.save(path, format="PNG")
    return path


def _png_bytes(color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (160, 120), color).save(buf, format="JPEG")
    return buf.getvalue()


def test_dynamic_narrative_beats_vary_between_fast_entities_and_slow_reflections() -> None:
    # Fast sequence mentioning entities/specs + long reflective sequence without entities
    tokens: list[tuple[str, float, float]] = [
        ("En", 0.0, 0.2), ("2025", 0.2, 0.5), ("el", 0.5, 0.7), ("J-10", 0.7, 1.1), ("llevaba", 1.1, 1.4), ("misiles.", 1.4, 1.8),
        ("Pero", 1.9, 2.2), ("frente", 2.2, 2.5), ("al", 2.5, 2.7), ("Rafale", 2.7, 3.1), ("su", 3.1, 3.3), ("radar", 3.3, 3.6), ("alcanza", 3.6, 4.0), ("200 km.", 4.0, 4.5),
        # Continuous reflection (no entities, spans ~7s)
        ("Y", 4.7, 4.9), ("cuando", 4.9, 5.3), ("uno", 5.3, 5.6), ("observa", 5.6, 6.1), ("la", 6.1, 6.3),
        ("historia", 6.3, 6.9), ("completa", 6.9, 7.5), ("de", 7.5, 7.7), ("aquella", 7.7, 8.2), ("decisión", 8.2, 8.8),
        ("estratégica", 8.8, 9.6), ("entiende", 9.6, 10.2), ("por", 10.2, 10.5), ("qué", 10.5, 10.8), ("cambió", 10.8, 11.4), ("todo.", 11.4, 12.0),
    ]
    beats = _segment_narrative_visual_beats(
        _make_words(tokens),
        visual_bible={"proper_nouns": ["Rafale", "J-10"]},
        is_short=False,
        preset="fast",
    )
    assert len(beats) >= 3
    tiers = {b["pacing_tier"] for b in beats}
    assert "fast" in tiers
    assert "slow" in tiers
    durs = [b["end"] - b["start"] for b in beats]
    assert max(durs) - min(durs) >= 2.0


def test_normalize_preserves_fast_beat_above_1200ms() -> None:
    shots = [
        StoryboardShot(
            id="shot_01",
            start=0.0,
            end=1.45,
            source_type="stock_video",
            stock_query="fighter jet radar",
            pacing_tier="fast",
            beat_intent="entity_reveal",
            key_entities=["J-10"],
            transition_style="cut",
        ),
        StoryboardShot(
            id="shot_02",
            start=1.45,
            end=8.0,
            source_type="stock_video",
            stock_query="sunset clouds horizon",
            pacing_tier="slow",
            beat_intent="reflection",
            transition_style="crossfade",
        ),
    ]
    norm = _normalize_storyboard_coverage(
        shots,
        duration=8.0,
        aspect_ratio="16:9",
        words=[],
        fallback_query="clouds",
        min_shot_sec=2.5,
    )
    assert len(norm) == 2
    assert norm[0].pacing_tier == "fast"
    assert round(norm[0].end - norm[0].start, 2) == 1.45
    assert norm[1].transition_style == "crossfade"


def test_visual_verifier_auto_repairs_stock_mismatch(tmp_path: Path) -> None:
    bad_img = _save_solid_png(tmp_path / "bad.png", (180, 20, 20))
    good_img = _save_solid_png(tmp_path / "good.png", (20, 120, 200))

    calls = {"count": 0}

    class _FakeLLM:
        def chat_vision_json(self, role, sys_p, usr_p, imgs, **kwargs):
            calls["count"] += 1
            if calls["count"] == 1:
                return {
                    "verdicts": [
                        {
                            "slot": 1,
                            "status": "failed",
                            "score": 0.15,
                            "issue": "Muestra otro avión distinto",
                            "repair_query": "fighter jet cockpit",
                        }
                    ]
                }
            return {
                "verdicts": [
                    {
                        "slot": 1,
                        "status": "verified",
                        "score": 0.92,
                        "issue": "Encaja con el subtítulo",
                        "repair_query": "",
                    }
                ]
            }

    class _FakeFetcher:
        def fetch_verified_asset(self, **kwargs):
            assert kwargs["query"] == "fighter jet cockpit"
            return ("pexels:999", good_img, "photo", None)

    sb = StoryboardPlan(
        clip_id="clip_1",
        aspect_ratio="16:9",
        duration=4.0,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=4.0,
                source_type="stock_photo",
                local_media_path=str(bad_img),
                stock_query="wrong plane",
                spoken_text="El piloto revisaba la cabina del J-10.",
            )
        ],
    )
    profile = PodcasterProfile(
        id="p1",
        name="Test",
        podcast_name="Test",
        image_source_mode="stock_auto",
    )
    stats = verify_storyboard_screen_alignment(
        storyboard=sb,
        profile=profile,
        llm=_FakeLLM(),  # type: ignore[arg-type]
        stock_fetcher=_FakeFetcher(),  # type: ignore[arg-type]
        visual_bible={"episode_topic": "Aviación"},
        episode_name="Ep 1",
    )
    assert stats["repaired"] == 1
    assert stats["verified"] == 1
    assert sb.shots[0].local_media_path == str(good_img)
    assert sb.shots[0].verification_status == "verified"
    assert sb.shots[0].verification_score >= 0.9


def test_visual_verifier_flags_my_folder_mismatch_without_overwriting(tmp_path: Path) -> None:
    user_img = _save_solid_png(tmp_path / "user.png", (120, 120, 40))

    class _FailLLM:
        def chat_vision_json(self, role, sys_p, usr_p, imgs, **kwargs):
            return {
                "verdicts": [
                    {
                        "slot": 1,
                        "status": "failed",
                        "score": 0.2,
                        "issue": "Anacronismo o modelo incorrecto frente al audio",
                        "repair_query": "cockpit clouds",
                    }
                ]
            }

    sb = StoryboardPlan(
        clip_id="clip_1",
        aspect_ratio="16:9",
        duration=4.0,
        shots=[
            StoryboardShot(
                id="shot_01",
                start=0.0,
                end=4.0,
                source_type="custom_image",
                local_media_path=str(user_img),
                spoken_text="En 1988 probaron el primer prototipo.",
                review_status="yellow",
            )
        ],
    )
    profile = PodcasterProfile(
        id="p1",
        name="Test",
        podcast_name="Test",
        image_source_mode="my_folder",
    )
    profile.render_policy = "pause_for_review"

    stats = verify_storyboard_screen_alignment(
        storyboard=sb,
        profile=profile,
        llm=_FailLLM(),  # type: ignore[arg-type]
        stock_fetcher=None,
        visual_bible={"episode_topic": "Historia"},
    )
    assert stats["failed"] == 1
    assert sb.shots[0].local_media_path == str(user_img)
    assert sb.shots[0].verification_status == "failed"
    assert sb.shots[0].review_status == "red"
    assert "incorrecto" in sb.shots[0].verification_note.lower()


def test_stock_fetcher_vlm_runs_on_single_candidate_and_falls_back_on_reject(monkeypatch, tmp_path: Path) -> None:
    fetcher = StockFetcher(
        settings=SimpleNamespace(
            cache_stock_dir=tmp_path / "cache",
            pexels_api_key="px-test",
            pixabay_api_key="",
        )
    )

    monkeypatch.setattr(
        "backend.core.stock_fetcher.httpx.get",
        lambda *a, **kw: SimpleNamespace(status_code=200, content=_png_bytes((30, 80, 140))),
    )

    # 1) Single candidate must NOT bypass VLM check anymore
    vlm_called = {"n": 0}

    class _RejectFirstLLM:
        def chat_vision_json(self, role, sys_p, usr_p, imgs, **kwargs):
            vlm_called["n"] += 1
            return {"selected": 0, "refined_query": ""}

    picked, _ = fetcher._vlm_pick_best_candidate(
        [{"provider": "pexels", "media_type": "video", "width": 1920, "height": 1080, "thumb_url": "http://x/1.jpg", "label": "single"}],
        "bad query",
        "Hablamos del caza J-10 en 1998",
        {"episode_topic": "Aviación"},
        _RejectFirstLLM(),  # type: ignore[arg-type]
    )
    assert vlm_called["n"] == 1
    assert picked is None

    # 2) fetch_verified_asset advances to fallback query instead of returning rejected cands[0]
    queries_searched: list[str] = []

    def _fake_collect(q, orientation, used, forbidden):
        queries_searched.append(q)
        return [
            {
                "id": f"px:{q}",
                "provider": "pexels",
                "media_type": "video",
                "width": 1920,
                "height": 1080,
                "thumb_url": "http://x/t.jpg",
                "download_url": "http://x/v.mp4",
                "label": q,
            }
        ]

    class _RejectPrimaryAcceptFallbackLLM:
        def chat_vision_json(self, role, sys_p, usr_p, imgs, **kwargs):
            if "wrong primary" in usr_p:
                return {"selected": 0, "refined_query": ""}
            return {"selected": 1, "refined_query": ""}

    fetcher._collect_pexels_videos = _fake_collect  # type: ignore[method-assign]
    fetcher._download_candidate = lambda cand, q, orient, episode_scope="": (cand["id"], tmp_path / "ok.mp4", "video", {"provider": "pexels", "title": q})  # type: ignore[method-assign]

    res = fetcher.fetch_verified_asset(
        query="wrong primary",
        aspect_ratio="16:9",
        prefer_type="video",
        spoken_context="Escena de nubes al atardecer",
        visual_bible={"fallback_query": "sunset clouds sky"},
        llm=_RejectPrimaryAcceptFallbackLLM(),  # type: ignore[arg-type]
        enable_vlm=True,
        allowed_providers=["pexels"],
        contextual_broll_query="sunset clouds sky",
    )
    assert res is not None
    assert "sunset clouds sky" in queries_searched
    assert res[0] == "px:sunset clouds sky"
