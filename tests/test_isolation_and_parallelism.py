"""Unit tests for zero cross-podcast contamination, multi-hour scalability, factual checks & parallelism."""

from __future__ import annotations

import inspect
from pathlib import Path
from typing import Any

from backend.config import Settings
from backend.core import editorial_engine, stock_fetcher, visual_director
from backend.core.editorial_engine import (
    _clean_trailing_hook_words,
    _deduplicate_and_audit,
    _plan_distinct_episode_angles,
    apply_glossary_to_sentences,
    compute_adaptive_block_sec,
    verify_clip_factual_alignment,
)
from backend.core.pipeline import resolve_parallelism_budget
from backend.core.stock_fetcher import StockFetcher
from backend.core.transcriber import apply_glossary_to_words
from backend.models.job import (
    ClipCandidate,
    ClipMetadata,
    NarrativeSpan,
    SentenceSegment,
    WordTimestamp,
)
from backend.models.profile import DurationWindow, PodcasterProfile


def test_prompts_have_zero_domain_contamination() -> None:
    """Backend prompt functions must stay domain-agnostic without hardcoded WWII/Spitfire/show examples."""
    forbidden = [
        "Spitfire",
        "Rommel",
        "Shilling",
        "Merlin",
        "Beatrice",
        "Veritasium",
        "Diary of a CEO",
        "aviones reactores",
        "años 30-40",
    ]
    modules_source = "\n".join(
        [
            inspect.getsource(editorial_engine._map_single_block_batch),
            inspect.getsource(editorial_engine._run_cold_viewer_test),
            inspect.getsource(editorial_engine._plan_distinct_episode_angles),
            inspect.getsource(editorial_engine._select_shorts_by_modality),
            inspect.getsource(editorial_engine._select_longform_arcs),
            inspect.getsource(visual_director.generate_storyboard),
            inspect.getsource(stock_fetcher.StockFetcher._vlm_pick_best_candidate),
        ]
    )
    for bad in forbidden:
        assert bad not in modules_source, f"Contaminación detectada en prompts: {bad}"


def test_stock_fetcher_episode_scope_isolation(tmp_path: Path) -> None:
    """Assets cached under episode A must never be returned as cache hits for episode B."""
    cfg = Settings(base_dir=tmp_path)
    fetcher_a = StockFetcher(cfg, episode_scope="ep_scope_A")
    dummy_mp4 = fetcher_a.cache_dir / "pexels_v_123.mp4"
    dummy_mp4.parent.mkdir(parents=True, exist_ok=True)
    dummy_mp4.write_bytes(b"\x00" * 4096)

    fetcher_a._register_asset(
        asset_id="pexels_v_123",
        provider="pexels",
        media_type="video",
        query="modern office meeting laptop",
        orientation="landscape",
        filename=dummy_mp4.name,
        width=1920,
        height=1080,
        episode_scope="ep_scope_A",
    )

    hit_a = fetcher_a._find_cached_asset(
        "modern office meeting laptop",
        media_type="video",
        orientation="landscape",
        used_ids=set(),
        episode_scope="ep_scope_A",
    )
    assert hit_a is not None
    assert hit_a[0] == "pexels_v_123"

    fetcher_b = StockFetcher(cfg, episode_scope="ep_scope_B")
    hit_b = fetcher_b._find_cached_asset(
        "modern office meeting laptop",
        media_type="video",
        orientation="landscape",
        used_ids=set(),
        episode_scope="ep_scope_B",
    )
    assert hit_b is None


def test_glossary_deduplicates_leading_spanish_articles() -> None:
    """Glossary fixes must strip duplicated leading articles like 'la El Alamein' or 'el El Alamein'."""
    glossary = {"alamey": "El Alamein"}
    sent = SentenceSegment(id="S0001", start=0.0, end=3.0, text="Llegaron hasta la alamey al amanecer.")
    fixed_sents = apply_glossary_to_sentences([sent], glossary)
    assert fixed_sents[0].text == "Llegaron hasta El Alamein al amanecer."

    words = [
        WordTimestamp(word="Llegaron", start=0.0, end=0.4, orig_start=0.0, orig_end=0.4),
        WordTimestamp(word="hasta", start=0.4, end=0.8, orig_start=0.4, orig_end=0.8),
        WordTimestamp(word="la", start=0.8, end=1.0, orig_start=0.8, orig_end=1.0),
        WordTimestamp(word="alamey", start=1.0, end=1.5, orig_start=1.0, orig_end=1.5),
    ]
    fixed_words = apply_glossary_to_words(words, glossary)
    assert " ".join(w.word for w in fixed_words) == "Llegaron hasta El Alamein"


def test_adaptive_block_sec_and_unlimited_angles() -> None:
    """Long podcasts >4h (e.g. 60 blocks = 5h-7h) must not be truncated before hour 4."""
    assert compute_adaptive_block_sec(600.0) == 120.0
    assert compute_adaptive_block_sec(3600.0) == 300.0
    assert compute_adaptive_block_sec(14400.0) == 420.0
    assert compute_adaptive_block_sec(28800.0) == 600.0

    captured_prompts: list[str] = []

    class _AngleMockLLM:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            captured_prompts.append(user_prompt)
            return {
                "angles": [
                    {
                        "angle_id": "A1",
                        "angle_theme": "Cierre final en la hora seis",
                        "central_question": "¿Cómo se resolvió todo?",
                        "cold_viewer_context": "Un fundador explica su cierre.",
                        "target_blocks": [59],
                        "recommended_modality": "short_conclusive",
                        "why_distinct": "Cubre el bloque B59",
                    }
                ]
            }

    sentences: list[SentenceSegment] = []
    blocks: list[dict[str, Any]] = []
    block_map: list[dict[str, Any]] = []
    for bi in range(60):
        t0 = bi * 420.0
        s = SentenceSegment(id=f"S{bi + 1:04d}", start=t0, end=t0 + 10.0, text=f"Bloque {bi} contenido único.")
        sentences.append(s)
        blocks.append(
            {
                "block_index": bi,
                "orig_start": s.start,
                "orig_end": s.end,
                "energy": "media",
                "first_id": s.id,
                "last_id": s.id,
                "sentences": [s],
            }
        )
        block_map.append({"block_index": bi, "tema": f"Tema {bi}", "is_ad_or_promo": False})

    prof = PodcasterProfile(id="test_gen", name="Gen", podcast_name="Podcast Genérico")
    angles = _plan_distinct_episode_angles(
        llm=_AngleMockLLM(),  # type: ignore[arg-type]
        profile=prof,
        blocks=blocks,
        block_map=block_map,
        sentences=sentences,
        visual_bible={"episode_topic": "Negocios globales"},
        total_shorts=2,
    )
    assert angles and angles[0]["target_blocks"] == [59]
    assert captured_prompts and "BLOQUE B59" in captured_prompts[0]


def test_verify_clip_factual_alignment_detects_mismatch() -> None:
    """Post-Pass-2 factual verifier flags titles/intros that contradict the spoken transcript."""
    prof = PodcasterProfile(id="test_gen", name="Gen", podcast_name="Podcast Genérico")
    clip = ClipCandidate(
        id="c1",
        clip_type="short_cliffhanger",
        aspect_ratio="9:16",
        start_sentence_id="S0001",
        end_sentence_id="S0002",
        orig_start=0.0,
        orig_end=15.0,
        score=85,
        slug="test_clip",
        summary="Las defensas fueron superadas.",
        intro_curtain_enabled=True,
        intro_curtain_text="En 2020 consiguieron frenar la caída desde el primer día.",
        metadata=ClipMetadata(titles=["Cómo detuvieron la crisis en un día"], hook_text="Frenaron la crisis al instante"),
        mapped_words=[
            WordTimestamp(word="En", start=0.0, end=0.2, orig_start=0.0, orig_end=0.2),
            WordTimestamp(word="realidad", start=0.2, end=0.6, orig_start=0.2, orig_end=0.6),
            WordTimestamp(word="fueron", start=0.6, end=1.0, orig_start=0.6, orig_end=1.0),
            WordTimestamp(word="arrollados", start=1.0, end=1.5, orig_start=1.0, orig_end=1.5),
            WordTimestamp(word="y", start=1.5, end=1.6, orig_start=1.5, orig_end=1.6),
            WordTimestamp(word="perdieron.", start=1.6, end=2.2, orig_start=1.6, orig_end=2.2),
        ],
    )

    class _MismatchLLM:
        def chat_json(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            return {
                "intro_accurate": False,
                "metadata_accurate": False,
                "issues": ["El audio dice que fueron arrollados y perdieron, no que detuvieron la crisis."],
                "suggested_fix_focus": "Reflejar que sufrieron un colapso total.",
            }

    res_bad = verify_clip_factual_alignment(clip, prof, {"episode_topic": "Empresas"}, _MismatchLLM())  # type: ignore[arg-type]
    assert res_bad["aligned"] is False
    assert res_bad["intro_accurate"] is False
    assert res_bad["metadata_accurate"] is False
    assert len(res_bad["issues"]) == 1

    class _OkLLM:
        def chat_json(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            return {
                "intro_accurate": True,
                "metadata_accurate": True,
                "issues": [],
                "suggested_fix_focus": "",
            }

    res_ok = verify_clip_factual_alignment(clip, prof, {"episode_topic": "Empresas"}, _OkLLM())  # type: ignore[arg-type]
    assert res_ok["aligned"] is True


def test_parallelism_budget_and_concurrent_dedup_audit() -> None:
    """Performance presets scale workers monotonically and parallel Blind Judge preserves priority order."""
    eco = resolve_parallelism_budget("eco")
    bal = resolve_parallelism_budget("balanced")
    tur = resolve_parallelism_budget("turbo")
    assert eco["llm_workers"] < bal["llm_workers"] < tur["llm_workers"]
    assert eco["stock_workers"] < bal["stock_workers"] < tur["stock_workers"]
    assert eco["render_clip_workers"] <= bal["render_clip_workers"] <= tur["render_clip_workers"]

    topics = [
        "bitcoin mineria energetica islandia servidores refrigeracion criptomonedas",
        "cirugia robotica hospital barcelona quirofano precision laser",
        "arquitectura madera sostenible edificios tokio ingenieria estructural",
        "observatorio astronomia telescopios desierto chile estrellas galaxias",
    ]
    sentences = [
        SentenceSegment(
            id=f"S{i + 1:04d}",
            start=i * 3.0,
            end=(i + 1) * 3.0,
            text=f"Caso estudio sobre {topics[i // 14]} detalle tramo {i + 1}.",
        )
        for i in range(42)
    ]
    id_to_idx = {s.id: i for i, s in enumerate(sentences)}

    def _mk_cand(cid: str, s_i: int, e_i: int, sc: int, theme: str) -> ClipCandidate:
        return ClipCandidate(
            id=cid,
            clip_type="short_conclusive",
            aspect_ratio="9:16",
            start_sentence_id=sentences[s_i].id,
            end_sentence_id=sentences[e_i].id,
            orig_start=sentences[s_i].start,
            orig_end=sentences[e_i].end,
            estimated_post_cut_sec=sentences[e_i].end - sentences[s_i].start,
            score=sc,
            slug=cid,
            angle_theme=theme,
            summary=f"Historia sobre {theme}",
            narrative_spans=[
                NarrativeSpan(
                    start_sentence_id=sentences[s_i].id,
                    end_sentence_id=sentences[e_i].id,
                    orig_start=sentences[s_i].start,
                    orig_end=sentences[e_i].end,
                    role="core",
                )
            ],
            metadata=ClipMetadata(titles=[f"Título {theme}"], hook_text=f"Gancho {theme}"),
        )

    cands = [
        _mk_cand("c_high", 0, 11, 95, "Alpha estrategia"),
        _mk_cand("c_mid", 14, 25, 88, "Beta logística"),
        _mk_cand("c_low", 28, 39, 76, "Gamma expansión"),
    ]

    class _FastJudgeLLM:
        def chat_json(self, role: str, system_prompt: str, user_prompt: str, **kwargs: Any) -> dict[str, Any]:
            return {
                "who": "Laura en Madrid",
                "what_and_context": "Laura explica su estrategia completa con cifras claras.",
                "opening_4_6s_clear": True,
                "opening_issue": "",
                "central_question_or_conflict": "¿Qué decisión tomó Laura?",
                "resolution_answered": True,
                "has_spoiler": False,
                "answer_or_mystery_stated": "Queda explicado el resultado completo.",
                "clean_start": True,
                "clean_end": True,
                "splices_coherent": True,
                "broken_splices": [],
                "orphan_or_meta_refs": [],
                "missing_context_items": [],
                "edit_operations": [],
                "director_instructions": "",
                "comprehension_score": 9,
                "story_interest_score": 9,
                "hook_strength": 9,
                "context_clarity": 9,
                "clean_boundaries": 9,
                "resolution_score": 9,
                "standalone_summary": "Laura detalla su decisión completa.",
            }

    prof = PodcasterProfile(id="test_gen", name="Gen", podcast_name="Podcast Genérico")
    winners = _deduplicate_and_audit(
        candidates=cands,
        requested=2,
        existing_short_spans=[],
        longform_spans=[],
        allow_short_as_teaser=True,
        clip_type="short_conclusive",
        sentences=sentences,
        id_to_idx=id_to_idx,
        window=DurationWindow(min_sec=20.0, max_sec=60.0),
        silence_intervals=[],
        energy_blocks=[],
        profile=prof,
        llm=_FastJudgeLLM(),  # type: ignore[arg-type]
        allow_fallback=False,
        llm_workers=4,
    )
    assert len(winners) == 2
    assert winners[0].angle_theme == "Alpha estrategia"
    assert winners[1].angle_theme == "Beta logística"


def test_hook_truncation_and_download_audit_isolation(tmp_path: Path) -> None:
    """Truncated '¿...' hooks trim cleanly and reusing cached bytes returns fresh episode query audit."""
    assert _clean_trailing_hook_words("Misión suicida en Libia: ¿quién cortó") == "Misión suicida en Libia"
    assert _clean_trailing_hook_words("La gran pregunta de") == "La gran pregunta"

    cfg = Settings(base_dir=tmp_path)
    fetcher = StockFetcher(cfg, episode_scope="ep_new")
    fpath = fetcher.cache_dir / "pexels_v_999.mp4"
    fpath.parent.mkdir(parents=True, exist_ok=True)
    fpath.write_bytes(b"\x00" * 4096)

    old_audit = fetcher._build_stock_license_audit(
        asset_id="pexels_v_999",
        provider="pexels",
        title="old clip",
        author="Author",
        source_url="https://example.com",
        query="old unrelated podcast query",
    )
    fetcher._register_asset(
        asset_id="pexels_v_999",
        provider="pexels",
        media_type="video",
        query="old unrelated podcast query",
        orientation="landscape",
        filename=fpath.name,
        width=1920,
        height=1080,
        audit=old_audit,
        episode_scope="ep_old",
    )

    cand = {
        "asset_id": "pexels_v_999",
        "provider": "pexels",
        "media_type": "video",
        "label": "new clip",
        "author": "Author",
        "source_url": "https://example.com",
        "ext": ".mp4",
        "width": 1920,
        "height": 1080,
        "url": "https://example.com/v.mp4",
    }
    res = fetcher._download_candidate(cand, query="modern podcast microphone studio", orientation="landscape", episode_scope="ep_new")
    assert res is not None
    _, _, _, fresh_audit = res
    assert fresh_audit is not None
    assert fresh_audit["query"] == "modern podcast microphone studio"
