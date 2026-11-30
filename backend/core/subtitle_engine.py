"""ASS subtitle generator with word-by-word karaoke highlighting, safe zones, and custom fonts."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Optional

from PIL import ImageFont

from backend.core.fs_utils import atomic_write_text
from backend.models.job import EditableSubtitleLine, WordTimestamp
from backend.models.profile import AspectRatio, SubtitleStyleConfig


def hex_to_ass_color(hex_color: str, alpha: float = 0.0) -> str:
    """Convert `#RRGGBB` and opacity alpha (0=opaque, 1=transparent) to ASS `&HAABBGGRR`."""
    cleaned = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(cleaned) != 6:
        cleaned = "FFFFFF"
    try:
        r = int(cleaned[0:2], 16)
        g = int(cleaned[2:4], 16)
        b = int(cleaned[4:6], 16)
    except ValueError:
        r, g, b = 255, 255, 255
    a = max(0, min(255, int(round(alpha * 255.0))))
    return f"&H{a:02X}{b:02X}{g:02X}{r:02X}"


def _to_cs(seconds: float) -> int:
    """Convert seconds to non-negative integer centiseconds."""
    return max(0, int(round(float(seconds) * 100.0)))


def _from_cs(cs: int) -> float:
    """Convert integer centiseconds back to seconds."""
    return max(0, int(cs)) / 100.0


def format_ass_time(seconds: float) -> str:
    """Format seconds into ASS timestamp `H:MM:SS.CC` (centiseconds)."""
    total_cs = _to_cs(seconds)
    cs = total_cs % 100
    total_sec = total_cs // 100
    sec = total_sec % 60
    total_min = total_sec // 60
    minutes = total_min % 60
    hours = total_min // 60
    return f"{hours}:{minutes:02d}:{sec:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    """Escape braces and linebreaks for ASS dialogue text."""
    return text.replace("\\", "\\\\").replace("{", r"\{").replace("}", r"\}").replace("\n", r"\N")


def resolve_truetype_family(font_path: Optional[Path], fallback_name: str) -> str:
    """Extract exact font family name embedded in the TTF/OTF file for libass matching."""
    if font_path and font_path.exists():
        try:
            font = ImageFont.truetype(str(font_path), 40)
            family, _ = font.getname()
            if family:
                return family
        except Exception:
            pass
    return fallback_name or "Arial"


def get_canvas_and_safe_margins(aspect: AspectRatio) -> tuple[int, int, int, int, int]:
    """Return `(play_res_x, play_res_y, margin_l, margin_r, margin_v)` respecting platform UI safe zones."""
    if aspect == "9:16":
        # Symmetric horizontal margins keep Alignment=2 truly centered so lines never clip on the left
        return 1080, 1920, 96, 96, 360
    if aspect == "1:1":
        return 1080, 1080, 80, 80, 120
    # 16:9
    return 1920, 1080, 130, 130, 88


def group_words_into_lines(
    words: list[WordTimestamp],
    words_per_line: int,
    uppercase: bool = True,
) -> list[list[WordTimestamp]]:
    """Group surviving words into balanced visual lines respecting pauses and punctuation."""
    surviving = [w for w in words if not w.censored and w.word.strip()]
    if not surviving:
        return []

    lines: list[list[WordTimestamp]] = []
    cur: list[WordTimestamp] = []
    limit = max(1, int(words_per_line))

    for w in surviving:
        tok = w.word.strip().upper() if uppercase else w.word.strip()
        if cur:
            gap = w.start - cur[-1].end
            prev_ends_sentence = cur[-1].word.strip().endswith((".", "?", "!"))
            speaker_changed = bool(cur[-1].speaker and w.speaker and cur[-1].speaker != w.speaker)
            cur_chars = sum(len(x.word) for x in cur) + len(cur)
            max_chars = 26 if limit <= 4 else 42
            too_wide = (cur_chars + len(tok)) > max_chars
            if len(cur) >= limit or gap >= 0.45 or prev_ends_sentence or speaker_changed or too_wide:
                lines.append(cur)
                cur = []
        cur.append(w.model_copy(update={"word": tok}))

    if cur:
        lines.append(cur)
    return lines


def _build_ass_header(
    aspect: AspectRatio,
    style_cfg: SubtitleStyleConfig,
    font_family: str,
    is_short: bool,
) -> str:
    res_x, res_y, ml, mr, mv = get_canvas_and_safe_margins(aspect)
    font_size = style_cfg.font_size_short if is_short else style_cfg.font_size_long

    primary_ass = hex_to_ass_color(style_cfg.primary_color, alpha=0.0)
    secondary_ass = hex_to_ass_color(style_cfg.highlight_color, alpha=0.0)
    outline_ass = hex_to_ass_color(style_cfg.outline_color, alpha=0.0)

    if style_cfg.box_enabled:
        border_style = 3
        back_alpha = max(0.0, min(1.0, 1.0 - float(style_cfg.box_opacity)))
        back_ass = hex_to_ass_color(style_cfg.box_color, alpha=back_alpha)
        outline_color_final = back_ass
        outline_w = max(8.0, float(style_cfg.outline_width) + 6.0)
    else:
        border_style = 1
        back_ass = hex_to_ass_color("#000000", alpha=0.35)
        outline_color_final = outline_ass
        outline_w = float(style_cfg.outline_width)

    return (
        "[Script Info]\n"
        "ScriptType: v4.00+\n"
        "Title: PodcastForge Studio Subtitles\n"
        f"PlayResX: {res_x}\n"
        f"PlayResY: {res_y}\n"
        "WrapStyle: 0\n"
        "ScaledBorderAndShadow: yes\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, "
        "Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,{font_family},{font_size},{primary_ass},{secondary_ass},{outline_color_final},{back_ass},"
        f"-1,0,0,0,100,100,0,0,{border_style},{outline_w:.1f},{style_cfg.shadow_depth:.1f},"
        f"2,{ml},{mr},{mv},1\n\n"
        "[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )


def generate_ass_from_words(
    words: list[WordTimestamp],
    output_ass_path: Path,
    aspect: AspectRatio,
    style_cfg: SubtitleStyleConfig,
    is_short: bool = True,
    font_path: Optional[Path] = None,
    skip_before_sec: float = 0.0,
    speaker_color_map: Optional[dict[str, str]] = None,
) -> list[EditableSubtitleLine]:
    """Generate ASS subtitle file with active word highlighting and return editable phrase lines."""
    output_ass_path.parent.mkdir(parents=True, exist_ok=True)
    font_family = resolve_truetype_family(font_path, style_cfg.font_name)
    header = _build_ass_header(aspect, style_cfg, font_family, is_short)

    cutoff = float(skip_before_sec or 0.0)
    if cutoff > 0.0:
        visible_words = [
            w for w in words
            if w.start >= (cutoff - 0.05) and w.end > cutoff
        ]
    else:
        visible_words = list(words)

    wpl = style_cfg.words_per_line_short if is_short else style_cfg.words_per_line_long
    lines = group_words_into_lines(visible_words, words_per_line=wpl, uppercase=style_cfg.uppercase)

    primary_ass = hex_to_ass_color(style_cfg.primary_color, alpha=0.0)
    default_highlight_ass = hex_to_ass_color(style_cfg.highlight_color, alpha=0.0)
    speaker_ass_map: dict[str, str] = {}
    if style_cfg.speaker_colors_enabled and speaker_color_map:
        for sp_id, hex_col in speaker_color_map.items():
            try:
                speaker_ass_map[sp_id] = hex_to_ass_color(hex_col, alpha=0.0)
            except Exception:
                continue

    events: list[str] = []
    editable_lines: list[EditableSubtitleLine] = []
    prev_end_cs = 0

    for line_idx, line_words in enumerate(lines):
        raw_start = max(cutoff, line_words[0].start) if cutoff > 0.0 else line_words[0].start
        line_start_cs = max(prev_end_cs, _to_cs(raw_start))
        n_tok = len(line_words)

        raw_end = line_words[-1].end
        line_end_cs = max(line_start_cs + max(6, n_tok), _to_cs(raw_end))
        if line_idx + 1 < len(lines):
            next_line_raw_s = max(cutoff, lines[line_idx + 1][0].start) if cutoff > 0.0 else lines[line_idx + 1][0].start
            next_line_start_cs = _to_cs(next_line_raw_s)
            if next_line_start_cs > line_start_cs + n_tok:
                line_end_cs = min(line_end_cs, next_line_start_cs)
            elif next_line_start_cs > line_start_cs:
                line_end_cs = max(line_start_cs + n_tok, min(line_end_cs, next_line_start_cs))

        line_speaker = next((w.speaker for w in line_words if w.speaker), None)
        full_text = " ".join(w.word for w in line_words)
        editable_lines.append(
            EditableSubtitleLine(
                index=line_idx,
                start=round(_from_cs(line_start_cs), 3),
                end=round(_from_cs(line_end_cs), 3),
                text=full_text,
                speaker=line_speaker,
            )
        )

        # Emit strictly monotonic, non-overlapping steps per active word
        cursor_cs = line_start_cs
        for active_i, active_w in enumerate(line_words):
            remaining_after = n_tok - active_i - 1
            step_start_cs = cursor_cs
            if remaining_after == 0:
                step_end_cs = max(step_start_cs + 1, line_end_cs)
            else:
                raw_next_s = max(cutoff, line_words[active_i + 1].start) if cutoff > 0.0 else line_words[active_i + 1].start
                max_end_here = max(step_start_cs + 1, line_end_cs - remaining_after)
                step_end_cs = max(step_start_cs + 1, min(max_end_here, _to_cs(raw_next_s)))
            cursor_cs = step_end_cs
            prev_end_cs = max(prev_end_cs, step_end_cs)

            sp_key = active_w.speaker or line_speaker
            active_hl_ass = speaker_ass_map.get(sp_key or "", default_highlight_ass)

            parts: list[str] = []
            for j, tok in enumerate(line_words):
                safe_tok = escape_ass_text(tok.word)
                if j == active_i:
                    parts.append(f"{{\\c{active_hl_ass}\\fscx106\\fscy106}}{safe_tok}{{\\fscx100\\fscy100}}")
                else:
                    parts.append(f"{{\\c{primary_ass}}}{safe_tok}")
            ass_line = " ".join(parts)
            events.append(
                f"Dialogue: 0,{format_ass_time(_from_cs(step_start_cs))},{format_ass_time(_from_cs(step_end_cs))},Default,,0,0,0,,{ass_line}"
            )

    content = header + "\n".join(events) + ("\n" if events else "")
    output_ass_path.write_text(content, encoding="utf-8")
    return editable_lines


def generate_ass_from_edited_lines(
    edited_lines: list[EditableSubtitleLine],
    output_ass_path: Path,
    aspect: AspectRatio,
    style_cfg: SubtitleStyleConfig,
    is_short: bool = True,
    font_path: Optional[Path] = None,
    skip_before_sec: float = 0.0,
    speaker_color_map: Optional[dict[str, str]] = None,
) -> Path:
    """Regenerate ASS file after user edits subtitle lines in Review mode."""
    output_ass_path.parent.mkdir(parents=True, exist_ok=True)
    font_family = resolve_truetype_family(font_path, style_cfg.font_name)
    header = _build_ass_header(aspect, style_cfg, font_family, is_short)

    cutoff = float(skip_before_sec or 0.0)
    primary_ass = hex_to_ass_color(style_cfg.primary_color, alpha=0.0)
    default_highlight_ass = hex_to_ass_color(style_cfg.highlight_color, alpha=0.0)
    speaker_ass_map: dict[str, str] = {}
    if style_cfg.speaker_colors_enabled and speaker_color_map:
        for sp_id, hex_col in speaker_color_map.items():
            try:
                speaker_ass_map[sp_id] = hex_to_ass_color(hex_col, alpha=0.0)
            except Exception:
                continue

    events: list[str] = []
    prev_end_cs = 0
    for line in edited_lines:
        if cutoff > 0.0 and float(line.end) <= cutoff + 0.05:
            continue
        txt = line.text.strip()
        if not txt:
            continue
        if style_cfg.uppercase:
            txt = txt.upper()
        tokens = txt.split()
        n_tok = len(tokens)
        eff_start_raw = max(cutoff, float(line.start)) if cutoff > 0.0 else float(line.start)
        eff_start_cs = max(prev_end_cs, _to_cs(eff_start_raw))
        eff_end_cs = max(eff_start_cs + max(10, n_tok), _to_cs(float(line.end)))
        total_cs = eff_end_cs - eff_start_cs
        active_hl_ass = speaker_ass_map.get(line.speaker or "", default_highlight_ass)

        cursor_cs = eff_start_cs
        for active_i in range(n_tok):
            s_cs = cursor_cs
            if active_i == n_tok - 1:
                e_cs = eff_end_cs
            else:
                target_end = eff_start_cs + int(round(((active_i + 1) * total_cs) / n_tok))
                e_cs = max(s_cs + 1, min(eff_end_cs - (n_tok - active_i - 1), target_end))
            cursor_cs = e_cs
            prev_end_cs = max(prev_end_cs, e_cs)

            parts: list[str] = []
            for j, tok in enumerate(tokens):
                safe_tok = escape_ass_text(tok)
                if j == active_i:
                    parts.append(f"{{\\c{active_hl_ass}\\fscx106\\fscy106}}{safe_tok}{{\\fscx100\\fscy100}}")
                else:
                    parts.append(f"{{\\c{primary_ass}}}{safe_tok}")
            events.append(
                f"Dialogue: 0,{format_ass_time(_from_cs(s_cs))},{format_ass_time(_from_cs(e_cs))},Default,,0,0,0,,{' '.join(parts)}"
            )

    content = header + "\n".join(events) + ("\n" if events else "")
    output_ass_path.write_text(content, encoding="utf-8")
    return output_ass_path


def format_srt_time(seconds: float) -> str:
    """Format seconds into SubRip timestamp `HH:MM:SS,mmm`."""
    total_ms = max(0, int(round(float(seconds) * 1000.0)))
    ms = total_ms % 1000
    total_sec = total_ms // 1000
    sec = total_sec % 60
    total_min = total_sec // 60
    minutes = total_min % 60
    hours = total_min // 60
    return f"{hours:02d}:{minutes:02d}:{sec:02d},{ms:03d}"


def _wrap_cue_lines(text: str, max_chars_per_line: int = 42, max_lines: int = 2) -> str:
    """Wrap subtitle cue into 1-2 visually balanced lines comfortable for YouTube reading."""
    clean = " ".join((text or "").split()).strip()
    if not clean:
        return ""
    if len(clean) <= max_chars_per_line or max_lines <= 1:
        return clean

    words = clean.split()
    if len(words) == 1:
        return clean

    # Balance across 2 lines near midpoint while respecting max_chars_per_line
    best_split: Optional[int] = None
    best_score = 10**9
    for idx in range(1, len(words)):
        l1 = " ".join(words[:idx])
        l2 = " ".join(words[idx:])
        overflow = max(0, len(l1) - max_chars_per_line) + max(0, len(l2) - max_chars_per_line)
        balance = abs(len(l1) - len(l2))
        score = overflow * 100 + balance
        if score < best_score:
            best_score = score
            best_split = idx

    if best_split is not None:
        return " ".join(words[:best_split]) + "\n" + " ".join(words[best_split:])
    return clean


def _build_pre_block_srt_cues(
    pre_block_text: str,
    pre_block_duration_sec: float,
    max_chars_per_line: int = 42,
    max_lines: int = 2,
) -> list[tuple[float, float, str]]:
    """Split optional opening hook/curtain text evenly within [0.0, pre_block_duration_sec]."""
    clean = " ".join((pre_block_text or "").split()).strip()
    dur = float(pre_block_duration_sec or 0.0)
    if not clean or dur <= 0.25:
        return []

    max_cue_chars = max(24, max_chars_per_line * max_lines)
    words = clean.split()
    groups: list[str] = []
    cur: list[str] = []
    for w in words:
        cand = " ".join([*cur, w])
        if cur and len(cand) > max_cue_chars:
            groups.append(" ".join(cur))
            cur = [w]
        else:
            cur.append(w)
    if cur:
        groups.append(" ".join(cur))

    if not groups:
        return []

    total_chars = max(1, sum(len(g) for g in groups))
    cursor = 0.0
    out: list[tuple[float, float, str]] = []
    for i, grp in enumerate(groups):
        frac = len(grp) / total_chars
        end_t = dur if i == len(groups) - 1 else min(dur, cursor + max(0.35, dur * frac))
        if end_t > cursor + 0.05:
            out.append((cursor, end_t, grp))
        cursor = end_t
    return out


def _write_srt_cues(
    cues: list[tuple[float, float, str]],
    output_srt_path: Path,
    max_chars_per_line: int = 42,
    max_lines: int = 2,
) -> Path:
    """Serialize strictly monotonic non-overlapping SRT cues to UTF-8 file."""
    output_srt_path.parent.mkdir(parents=True, exist_ok=True)
    blocks: list[str] = []
    prev_end_ms = 0
    idx = 0
    for raw_s, raw_e, raw_txt in cues:
        wrapped = _wrap_cue_lines(raw_txt, max_chars_per_line=max_chars_per_line, max_lines=max_lines)
        if not wrapped:
            continue
        s_ms = max(prev_end_ms, int(round(max(0.0, float(raw_s)) * 1000.0)))
        e_ms = max(s_ms + 250, int(round(max(0.25, float(raw_e)) * 1000.0)))
        prev_end_ms = e_ms
        idx += 1
        blocks.append(f"{idx}\n{format_srt_time(s_ms / 1000.0)} --> {format_srt_time(e_ms / 1000.0)}\n{wrapped}\n")

    content = "\n".join(blocks)
    atomic_write_text(output_srt_path, content, encoding="utf-8")
    return output_srt_path


def generate_srt_from_words(
    words: list[WordTimestamp],
    output_srt_path: Path,
    max_chars_per_line: int = 42,
    max_lines: int = 2,
    max_duration_sec: float = 6.5,
    time_offset_sec: float = 0.0,
    pre_block_text: str = "",
    pre_block_duration_sec: float = 0.0,
) -> Path:
    """Generate YouTube-comfortable .srt subtitles (1-2 lines, ~35-42 chars/line) from word timestamps."""
    offset = max(0.0, float(time_offset_sec or 0.0))
    cues: list[tuple[float, float, str]] = _build_pre_block_srt_cues(
        pre_block_text,
        pre_block_duration_sec,
        max_chars_per_line=max_chars_per_line,
        max_lines=max_lines,
    )

    surviving = [w for w in words if not w.censored and w.word.strip()]
    max_cue_chars = max(24, max_chars_per_line * max_lines)
    cur_words: list[WordTimestamp] = []

    def _flush() -> None:
        if not cur_words:
            return
        s_t = max(offset, float(cur_words[0].start) + offset)
        e_t = max(s_t + 0.25, float(cur_words[-1].end) + offset)
        txt = " ".join(x.word.strip() for x in cur_words if x.word.strip())
        if txt:
            cues.append((s_t, e_t, txt))

    for w in surviving:
        tok = w.word.strip()
        if cur_words:
            gap = float(w.start) - float(cur_words[-1].end)
            prev_tok = cur_words[-1].word.strip()
            prev_terminal = prev_tok.endswith((".", "?", "!"))
            speaker_changed = bool(cur_words[-1].speaker and w.speaker and cur_words[-1].speaker != w.speaker)
            cur_text = " ".join(x.word.strip() for x in cur_words)
            cand_len = len(cur_text) + 1 + len(tok)
            cur_dur = float(w.end) - float(cur_words[0].start)
            if (
                prev_terminal
                or gap >= 0.55
                or speaker_changed
                or cand_len > max_cue_chars
                or cur_dur > max_duration_sec
            ):
                _flush()
                cur_words = []
        cur_words.append(w)

    _flush()
    return _write_srt_cues(cues, output_srt_path, max_chars_per_line=max_chars_per_line, max_lines=max_lines)


def generate_srt_from_edited_lines(
    edited_lines: list[EditableSubtitleLine],
    output_srt_path: Path,
    max_chars_per_line: int = 42,
    max_lines: int = 2,
    max_duration_sec: float = 6.5,
    time_offset_sec: float = 0.0,
    pre_block_text: str = "",
    pre_block_duration_sec: float = 0.0,
) -> Path:
    """Generate YouTube-comfortable .srt subtitles from user-edited subtitle lines."""
    offset = max(0.0, float(time_offset_sec or 0.0))
    cues: list[tuple[float, float, str]] = _build_pre_block_srt_cues(
        pre_block_text,
        pre_block_duration_sec,
        max_chars_per_line=max_chars_per_line,
        max_lines=max_lines,
    )

    max_cue_chars = max(24, max_chars_per_line * max_lines)
    buf_text = ""
    buf_start: Optional[float] = None
    buf_end: Optional[float] = None
    buf_speaker: Optional[str] = None

    def _flush_buf() -> None:
        if buf_text.strip() and buf_start is not None and buf_end is not None:
            cues.append((buf_start, max(buf_start + 0.25, buf_end), buf_text.strip()))

    for ln in edited_lines:
        txt = " ".join((ln.text or "").split()).strip()
        if not txt:
            continue
        s_t = max(offset, float(ln.start) + offset)
        e_t = max(s_t + 0.25, float(ln.end) + offset)
        if buf_start is None:
            buf_text = txt
            buf_start = s_t
            buf_end = e_t
            buf_speaker = ln.speaker
            continue

        gap = s_t - float(buf_end or s_t)
        prev_terminal = buf_text.endswith((".", "?", "!"))
        speaker_changed = bool(buf_speaker and ln.speaker and buf_speaker != ln.speaker)
        cand_len = len(buf_text) + 1 + len(txt)
        cand_dur = e_t - buf_start
        if prev_terminal or gap >= 0.60 or speaker_changed or cand_len > max_cue_chars or cand_dur > max_duration_sec:
            _flush_buf()
            buf_text = txt
            buf_start = s_t
            buf_end = e_t
            buf_speaker = ln.speaker
        else:
            buf_text = f"{buf_text} {txt}"
            buf_end = e_t

    _flush_buf()
    return _write_srt_cues(cues, output_srt_path, max_chars_per_line=max_chars_per_line, max_lines=max_lines)


def _call_proofread_llm(llm: Any, sys_p: str, usr_p: str) -> dict[str, Any]:
    try:
        return llm.chat_json("fast", sys_p, usr_p, temperature=0.05, max_tokens=2048, stage="subtitle_proofread")
    except TypeError:
        return llm.chat_json("fast", sys_p, usr_p, temperature=0.05, max_tokens=2048)


def proofread_words_with_context(
    words: list[WordTimestamp],
    llm: Optional[Any],
    visual_bible: Optional[dict[str, Any]] = None,
    episode_name: str = "",
    language: str = "es",
    episode_glossary: Optional[dict[str, str]] = None,
) -> tuple[list[WordTimestamp], int]:
    """Audit and fix Whisper transcription errors using full episode context while preserving exact timestamps."""
    if not words or llm is None:
        return words, 0

    api_key = str(getattr(getattr(llm, "settings", None), "openrouter_api_key", "") or "").strip()
    if not api_key or api_key == "sk-or-test-dummy":
        return words, 0

    bible = visual_bible or {}
    topic = str(bible.get("episode_topic") or episode_name or "").strip()
    era = str(bible.get("era_or_setting") or "").strip()
    nouns = ", ".join(str(x) for x in (bible.get("proper_nouns") or [])[:20] if x)
    glossary_str = ", ".join(f"{k}->{v}" for k, v in list((episode_glossary or {}).items())[:25])

    sys_p = (
        f"Eres corrector ortográfico y contextual de subtítulos profesionales en idioma '{language}'.\n"
        "Recibes palabras numeradas `[idx] palabra` transcritas automáticamente por Whisper.\n"
        "Tu ÚNICA misión es detectar y corregir palabras mal transcritas según el contexto del episodio:\n"
        "- Palabras mal oídas o homófonos imposibles en la frase (ej. 'vaya' vs 'valla', 'echo' vs 'hecho', 'tubo' vs 'tuvo', palabras partidas o deformadas por el audio).\n"
        "- Nombres propios, marcas, lugares, cifras, modelos técnicos o términos históricos mal transcritos.\n"
        "- Tildes o mayúsculas evidentes en nombres propios.\n"
        "REGLAS ESTRICTAS:\n"
        "- PROHIBIDO reescribir el estilo del hablante, resumir, parafrasear o inventar palabras.\n"
        "- PROHIBIDO tocar palabras que ya son correctas aunque sean coloquiales.\n"
        "- Conserva la puntuación final que tuviera la palabra original si aplica.\n"
        "- Si la transcripción está perfecta, devuelve `{\"fixes\": []}`.\n"
        'Responde JSON estricto: {"fixes": [{"index": 12, "word": "palabra_corregida"}]}.'
    )

    replacements: dict[int, str] = {}
    batch_sz = 200
    for b_start in range(0, len(words), batch_sz):
        b_end = min(len(words), b_start + batch_sz)
        pre_ctx = " ".join(w.word.strip() for w in words[max(0, b_start - 15) : b_start] if w.word.strip())
        post_ctx = " ".join(w.word.strip() for w in words[b_end : min(len(words), b_end + 15)] if w.word.strip())
        indexed_tokens = " ".join(
            f"[{i}] {words[i].word.strip()}"
            for i in range(b_start, b_end)
            if words[i].word.strip()
        )
        usr_p = (
            f"Episodio: {episode_name}\n"
            + (f"Tema: {topic}\n" if topic else "")
            + (f"Época/entorno: {era}\n" if era else "")
            + (f"Nombres propios clave: {nouns}\n" if nouns else "")
            + (f"Glosario: {glossary_str}\n" if glossary_str else "")
            + (f"\nContexto previo: {pre_ctx}\n" if pre_ctx else "")
            + f"\nPALABRAS DEL LOTE ({b_start}..{b_end - 1}):\n{indexed_tokens}\n"
            + (f"\nContexto siguiente: {post_ctx}" if post_ctx else "")
        )
        try:
            resp = _call_proofread_llm(llm, sys_p, usr_p)
        except Exception:
            continue
        raw_fixes = resp.get("fixes") or resp.get("corrections") or []
        if not isinstance(raw_fixes, list):
            continue
        for item in raw_fixes:
            if not isinstance(item, dict):
                continue
            try:
                idx = int(item.get("index"))
            except Exception:
                continue
            if not (b_start <= idx < b_end):
                continue
            new_w = re.sub(r"\s+", " ", str(item.get("word") or "").strip())
            if not new_w:
                continue
            parts = new_w.split(" ")
            if len(parts) > 3:
                continue
            if new_w != words[idx].word.strip():
                replacements[idx] = new_w

    if not replacements:
        return words, 0

    out: list[WordTimestamp] = []
    fixes_applied = 0
    for idx, w in enumerate(words):
        rep = replacements.get(idx)
        if rep is None:
            out.append(w)
            continue
        fixes_applied += 1
        parts = rep.split(" ")
        if len(parts) == 1:
            out.append(w.model_copy(update={"word": parts[0]}))
        else:
            s_t = float(w.start)
            e_t = max(s_t + 0.04, float(w.end))
            dur = e_t - s_t
            total_c = max(1, sum(len(p) for p in parts))
            cursor = s_t
            for p_i, p_tok in enumerate(parts):
                frac = len(p_tok) / total_c
                p_end = e_t if p_i == len(parts) - 1 else min(e_t, cursor + dur * frac)
                out.append(
                    WordTimestamp(
                        word=p_tok,
                        start=round(cursor, 3),
                        end=round(max(cursor + 0.02, p_end), 3),
                        probability=w.probability,
                        censored=w.censored,
                        speaker=w.speaker,
                    )
                )
                cursor = p_end

    return out, fixes_applied
