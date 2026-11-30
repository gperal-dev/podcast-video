"""Interactive image editing for the Review Inbox: brush-marked regions, AI erase/edit and the standard red arrow."""

from __future__ import annotations

import base64
import io
import math
from typing import Any, Optional

import httpx
import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

from backend.config import Settings, get_settings
from backend.core.image_gen import (
    OPENROUTER_CHAT_URL,
    _decode_image_bytes,
    _extract_image_url_from_choice,
)

# Standard arrow look: identical on every image (scaled to image size only).
ARROW_RED = (225, 20, 28, 255)
ARROW_OUTLINE = (255, 255, 255, 255)
_WORK_MAX = 384  # working resolution for mask analysis


# --------------------------------------------------------------------------- #
# Mask helpers
# --------------------------------------------------------------------------- #
def load_mask(mask_bytes: bytes, size: tuple[int, int]) -> Optional[Image.Image]:
    """Decode a brush-stroke PNG (alpha or luminance) into an 'L' mask of ``size``. None if empty."""
    try:
        with Image.open(io.BytesIO(mask_bytes)) as m:
            m = m.convert("RGBA")
            alpha = m.getchannel("A")
            lum = m.convert("L")
            # Strokes are painted with alpha; fall back to luminance for opaque masks.
            mask = alpha if alpha.getextrema()[0] < 255 else lum
            mask = mask.resize(size, Image.LANCZOS).point(lambda v: 255 if v > 24 else 0)
    except Exception:
        return None
    if mask.getbbox() is None:
        return None
    return mask


def _fill_enclosed(mask: Image.Image) -> Image.Image:
    """Interpret the brush mask: if the user circled something (even with a small gap), return interior + border;
    if the user painted directly (open stroke / solid dab), return the brush strokes themselves."""
    from scipy.ndimage import binary_dilation, binary_erosion, binary_fill_holes

    w, h = mask.size
    scale = min(1.0, _WORK_MAX / max(w, h))
    sw, sh = max(1, int(w * scale)), max(1, int(h * scale))
    small = np.asarray(mask.resize((sw, sh), Image.NEAREST)) > 0
    stroke_area = int(small.sum())
    if stroke_area == 0:
        return mask

    # 1. Closed loop -> fill interior + keep borders
    exact_fill = binary_fill_holes(small)
    if int(exact_fill.sum()) > stroke_area * 1.10:
        out = Image.fromarray((exact_fill * 255).astype(np.uint8), "L")
        return out.resize((w, h), Image.NEAREST)

    # 2. Almost-closed loop (small gap when circling) -> dilate, fill holes, erode back, & verify angular enclosure
    ys_s, xs_s = np.nonzero(small)
    box_diag = math.hypot(int(xs_s.max() - xs_s.min()), int(ys_s.max() - ys_s.min()))
    gap_iters = max(4, min(28, int(box_diag * 0.10)))
    struct8 = np.ones((3, 3), dtype=bool)
    dilated = binary_dilation(small, structure=struct8, iterations=gap_iters)
    closed_fill = binary_erosion(binary_fill_holes(dilated), structure=struct8, iterations=gap_iters)
    interior = closed_fill & ~small
    if int(interior.sum()) > stroke_area * 0.15:
        ys_in, xs_in = np.nonzero(interior)
        cy, cx = float(ys_in.mean()), float(xs_in.mean())
        ys_st, xs_st = np.nonzero(small)
        angles = np.arctan2(ys_st - cy, xs_st - cx)
        sectors = np.floor((angles + math.pi) / (2 * math.pi) * 12).astype(int) % 12
        if int(np.unique(sectors).size) >= 8:  # >= 240 degrees around the enclosed region
            combined = small | interior
            out = Image.fromarray((combined * 255).astype(np.uint8), "L")
            return out.resize((w, h), Image.NEAREST)

    # 3. Direct painting / open stroke -> keep the brush drawing itself
    return mask


def _components(mask: Image.Image, max_items: int = 4) -> list[tuple[int, int, int, int]]:
    """Bounding boxes (full-res px) of separate marked areas, largest first."""
    w, h = mask.size
    scale = min(1.0, _WORK_MAX / max(w, h))
    sw, sh = max(1, int(w * scale)), max(1, int(h * scale))
    small = mask.resize((sw, sh), Image.NEAREST).filter(ImageFilter.MaxFilter(9))
    grid = np.array(small) > 0
    seen = np.zeros_like(grid, dtype=bool)
    boxes: list[tuple[int, int, int, int, int]] = []
    for sy in range(sh):
        for sx in range(sw):
            if not grid[sy, sx] or seen[sy, sx]:
                continue
            stack = [(sy, sx)]
            seen[sy, sx] = True
            x0 = x1 = sx
            y0 = y1 = sy
            count = 0
            while stack:
                cy, cx = stack.pop()
                count += 1
                x0, x1, y0, y1 = min(x0, cx), max(x1, cx), min(y0, cy), max(y1, cy)
                for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                    if 0 <= ny < sh and 0 <= nx < sw and grid[ny, nx] and not seen[ny, nx]:
                        seen[ny, nx] = True
                        stack.append((ny, nx))
            boxes.append((count, x0, y0, x1, y1))
    boxes.sort(reverse=True)
    out = []
    for _, x0, y0, x1, y1 in boxes[:max_items]:
        out.append((int(x0 / scale), int(y0 / scale), int((x1 + 1) / scale), int((y1 + 1) / scale)))
    return out


# --------------------------------------------------------------------------- #
# Standard red arrow (identical look everywhere; placement avoids important content)
# --------------------------------------------------------------------------- #
def _arrow_poly(tip: tuple[float, float], tail: tuple[float, float], unit: float) -> list[tuple[float, float]]:
    tx, ty = tip
    sx, sy = tail
    dx, dy = tx - sx, ty - sy
    length = math.hypot(dx, dy) or 1.0
    ux, uy = dx / length, dy / length
    px, py = -uy, ux
    shaft_w = unit * 0.55
    head_len = unit * 2.4
    head_w = unit * 1.5
    bx, by = tx - ux * head_len, ty - uy * head_len
    return [
        (sx + px * shaft_w / 2, sy + py * shaft_w / 2),
        (bx + px * shaft_w / 2, by + py * shaft_w / 2),
        (bx + px * head_w, by + py * head_w),
        (tx, ty),
        (bx - px * head_w, by - py * head_w),
        (bx - px * shaft_w / 2, by - py * shaft_w / 2),
        (sx - px * shaft_w / 2, sy - py * shaft_w / 2),
    ]


def _draw_arrow_poly(layer: Image.Image, poly: list[tuple[float, float]], unit: float) -> None:
    d = ImageDraw.Draw(layer)
    d.polygon(poly, fill=ARROW_RED)
    d.line(poly + [poly[0]], fill=ARROW_OUTLINE, width=max(2, int(unit * 0.3)), joint="curve")
    d.polygon(poly, fill=ARROW_RED)


def _saliency(image: Image.Image, size: tuple[int, int]) -> np.ndarray:
    """0..1 map of 'important' content: edges/detail (faces, objects, text) plus a mild centre bias."""
    gray = image.convert("L").resize(size, Image.LANCZOS)
    arr = np.asarray(gray, dtype=np.float32)
    gy, gx = np.gradient(arr)
    mag = np.hypot(gx, gy)
    mag = mag / (float(np.percentile(mag, 97)) + 1e-6)
    mag = np.clip(mag, 0, 1)
    blur = Image.fromarray((mag * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(max(2, min(size) // 60)))
    sal = np.asarray(blur, dtype=np.float32) / 255.0
    sal = sal / (sal.max() + 1e-6)
    h, w = sal.shape
    yy, xx = np.mgrid[0:h, 0:w]
    centre = np.exp(-(((xx - w / 2) / (w * 0.45)) ** 2 + ((yy - h / 2) / (h * 0.45)) ** 2))
    return np.clip(sal * 0.85 + centre * 0.2, 0, 1)


def draw_arrows(image: Image.Image, mask: Image.Image) -> Image.Image:
    """Copy of ``image`` with one standard red arrow per marked area, placed where it hides the least."""
    base = image.convert("RGBA")
    w, h = base.size
    ss = 3
    unit = max(8.0, min(w, h) * 0.04)
    gap = unit * 0.5
    margin = unit * 0.5
    base_len = unit * 7.0

    filled = _fill_enclosed(mask)
    wscale = min(1.0, 320 / max(w, h))
    ww, wh = max(1, int(w * wscale)), max(1, int(h * wscale))
    sal = _saliency(image, (ww, wh))
    fmask = np.asarray(filled.resize((ww, wh), Image.NEAREST)) > 0

    def raster(poly: list[tuple[float, float]]) -> np.ndarray:
        im = Image.new("L", (ww, wh), 0)
        ImageDraw.Draw(im).polygon([(x * wscale, y * wscale) for x, y in poly], fill=1)
        return np.asarray(im) > 0

    def inside(px: float, py: float, box: tuple[int, int, int, int]) -> bool:
        ix, iy = int(px * wscale), int(py * wscale)
        if not (0 <= ix < ww and 0 <= iy < wh):
            return False
        return bool(fmask[iy, ix])

    chosen: list[list[tuple[float, float]]] = []
    for box in _components(filled):
        x0, y0, x1, y1 = box
        sx0, sy0, sx1, sy1 = int(x0 * wscale), int(y0 * wscale), int(x1 * wscale) + 1, int(y1 * wscale) + 1
        sub = fmask[sy0:sy1, sx0:sx1]
        ys, xs = np.nonzero(sub)
        if len(xs):
            cx, cy = (xs.mean() + sx0) / wscale, (ys.mean() + sy0) / wscale
        else:
            cx, cy = (x0 + x1) / 2, (y0 + y1) / 2

        best: Optional[tuple[float, list[tuple[float, float]]]] = None
        step = max(1.0, unit * 0.25)
        for ai, ang in enumerate(range(0, 360, 15)):
            ux, uy = math.cos(math.radians(ang)), math.sin(math.radians(ang))
            # walk from the centre outward until leaving the marked area
            t, last_in = 0.0, 0.0
            limit = max(w, h)
            while t < limit:
                px, py = cx + ux * t, cy + uy * t
                if inside(px, py, box):
                    last_in = t
                elif t > last_in + step * 3:
                    break
                t += step
            tip = (cx + ux * (last_in + gap), cy + uy * (last_in + gap))
            for factor in (0.6, 0.85, 1.15):
                length = base_len * factor
                tail = (tip[0] + ux * length, tip[1] + uy * length)
                poly = _arrow_poly(tip, tail, unit)
                fits = all(margin <= px <= w - margin and margin <= py <= h - margin for px, py in poly)
                pm = raster(poly)
                if pm.sum() == 0:
                    continue
                cover = float(sal[pm].mean())
                overlap = float((pm & fmask).mean())
                score = cover + 2.5 * overlap + (0 if fits else 5.0) + 0.1 * factor + ai * 0.0005
                if best is None or score < best[0]:
                    best = (score, poly)
        if best is None:
            continue
        chosen.append(best[1])
        sal[raster(best[1])] = 1.0  # later arrows avoid this one

    layer = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    for poly in chosen:
        _draw_arrow_poly(layer, [(x * ss, y * ss) for x, y in poly], unit * ss)
    layer = layer.resize((w, h), Image.LANCZOS)
    return Image.alpha_composite(base, layer).convert("RGB")


# --------------------------------------------------------------------------- #
# AI erase / edit
# --------------------------------------------------------------------------- #
def _to_data_uri(img: Image.Image, max_side: int = 1536) -> str:
    im = img.convert("RGB")
    if max(im.size) > max_side:
        k = max_side / max(im.size)
        im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _marked_preview(image: Image.Image, region: Image.Image) -> Image.Image:
    base = image.convert("RGB")
    tint = Image.new("RGB", base.size, (255, 0, 60))
    marked = Image.composite(tint, base, region.point(lambda v: int(v * 0.55)))
    edge = ImageChops.subtract(region.filter(ImageFilter.MaxFilter(5)), region)
    return Image.composite(tint, marked, edge)


_RATIOS = {"9:16": 9 / 16, "16:9": 16 / 9, "1:1": 1.0, "3:4": 3 / 4, "4:3": 4 / 3}


def _nearest_ratio(w: int, h: int) -> str:
    r = w / h
    return min(_RATIOS, key=lambda k: abs(_RATIOS[k] - r))


def _fit_to_aspect(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    """Center-crop to the target aspect (no distortion), then resize to ``size``."""
    w, h = size
    tr = w / h
    r = img.width / img.height
    if abs(r - tr) / tr > 0.01:
        if r > tr:
            nw = int(img.height * tr)
            x0 = (img.width - nw) // 2
            img = img.crop((x0, 0, x0 + nw, img.height))
        else:
            nh = int(img.width / tr)
            y0 = (img.height - nh) // 2
            img = img.crop((0, y0, img.width, y0 + nh))
    return img.resize((w, h), Image.LANCZOS)


def _match_colors(result: Image.Image, original: Image.Image, trusted: Image.Image) -> Image.Image:
    """Match the model output's colour statistics to the original using pixels outside the edited area."""
    res = np.asarray(result, dtype=np.float32)
    org = np.asarray(original, dtype=np.float32)
    sel = np.asarray(trusted) > 0
    if sel.sum() < 800:
        return result
    out = res.copy()
    for c in range(3):
        mu_r, sd_r = res[..., c][sel].mean(), res[..., c][sel].std() + 1e-3
        mu_o, sd_o = org[..., c][sel].mean(), org[..., c][sel].std() + 1e-3
        gain = float(np.clip(sd_o / sd_r, 0.8, 1.25))
        out[..., c] = (res[..., c] - mu_r) * gain + mu_o
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB")


def _outline_preview(image: Image.Image, region: Image.Image) -> Image.Image:
    """Original with a bright red outline around the marked region so the object inside stays 100% visible."""
    base = image.convert("RGB")
    w, h = base.size
    stroke = _odd(max(5, min(w, h) * 0.008))
    edge = ImageChops.subtract(region.filter(ImageFilter.MaxFilter(stroke)), region)
    return Image.composite(Image.new("RGB", base.size, (255, 20, 60)), base, edge)


def _describe_region_edit(
    image: Image.Image,
    region: Image.Image,
    erase: bool,
    instruction: str,
    cfg: Settings,
) -> tuple[str, float]:
    """Use a fast vision model to identify what is inside the marked region and write an exact prompt."""
    w, h = image.size
    bbox = region.getbbox()
    pos_hint = ""
    if bbox:
        x0, y0, x1, y1 = bbox
        pos_hint = (
            f"The red outline is around x={int(100 * x0 / w)}%-{int(100 * x1 / w)}%, "
            f"y={int(100 * y0 / h)}%-{int(100 * y1 / h)}% of the image."
        )

    if erase:
        sys_msg = (
            "You look at an image where the user drew a red outline around something they want REMOVED. "
            f"{pos_hint} Identify the exact object, person, text, or element inside the red outline and describe "
            "the background behind/around it. Output ONLY a single concise edit instruction in English for an image "
            "editing model, e.g.: 'Remove the grey fighter jet on the right side of the sky and fill the area "
            "seamlessly with clean blue sky matching the surrounding gradient.' Never mention any red outline."
        )
    else:
        sys_msg = (
            "You look at an image where the user drew a red outline around an area they want EDITED. "
            f"{pos_hint} User request: '{instruction}'. Identify what is inside or at the red outline and output "
            "ONLY a single concise edit instruction in English for an image editing model that applies the user's "
            "request to that exact subject/area while keeping the rest of the photo unchanged. Never mention any red outline."
        )

    headers = {
        "Authorization": f"Bearer {cfg.openrouter_api_key.strip()}",
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8000",
        "X-Title": "PodcastForge Studio",
    }
    outline_uri = _to_data_uri(_outline_preview(image, region), max_side=1024)
    vision_models: list[str] = []
    for m in (cfg.openrouter_model_fast.strip(), "google/gemini-2.5-flash-lite", "google/gemini-2.5-flash"):
        if m and m not in vision_models:
            vision_models.append(m)

    for vm in vision_models:
        payload = {
            "model": vm,
            "max_tokens": 180,
            "temperature": 0.2,
            "usage": {"include": True},
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": sys_msg},
                        {"type": "image_url", "image_url": {"url": outline_uri}},
                    ],
                }
            ],
        }
        try:
            resp = httpx.post(OPENROUTER_CHAT_URL, headers=headers, json=payload, timeout=30.0)
            if resp.status_code >= 400:
                continue
            body = resp.json()
            txt = ((body.get("choices") or [{}])[0].get("message") or {}).get("content")
            if isinstance(txt, str) and txt.strip():
                vcost = float((body.get("usage") or {}).get("cost") or 0.0)
                return txt.strip(), vcost
        except Exception:
            continue

    if erase:
        return (
            f"Remove the object or element located at {pos_hint or 'the marked area'} completely (including its shadow "
            "and reflection) and reconstruct the natural background behind it seamlessly.",
            0.0,
        )
    return (f"At {pos_hint or 'the marked area'}: {instruction}. Keep the rest of the image identical.", 0.0)


def _call_image_model(
    image: Image.Image,
    instruction: str,
    region: Optional[Image.Image],
    erase: bool,
    cfg: Settings,
) -> tuple[Image.Image, dict[str, Any]]:
    """One OpenRouter image-edit call. Returns (result at image.size, usage info incl. cost_usd)."""
    w, h = image.size
    ratio = _nearest_ratio(w, h)
    integ = (
        "Look at the WHOLE picture for context so the result fits the entire scene naturally. "
        "The output must look like ONE original unedited photograph: match the exact lighting direction, colour "
        "temperature, contrast, sharpness, film grain, perspective and scale; blend edges seamlessly with no halo or seam."
    )
    vision_cost = 0.0
    if region is not None:
        smart_prompt, vision_cost = _describe_region_edit(image, region, erase, instruction, cfg)
        prompt_text = (
            f"{smart_prompt} Do NOT change anything else in the image: keep all other subjects, framing, "
            f"aspect ratio and background identical. {integ}"
        )
    else:
        prompt_text = (
            f"Edit this image: {instruction}. Keep the same framing, aspect ratio, subject identity and overall "
            f"style unless the edit requires otherwise. {integ} No text, captions or watermarks."
        )

    content: list[dict[str, Any]] = [
        {"type": "text", "text": prompt_text},
        {"type": "image_url", "image_url": {"url": _to_data_uri(image)}},
    ]

    models: list[str] = []
    for m in (
        cfg.openrouter_model_image.strip(),
        "google/gemini-2.5-flash-image",
        "google/gemini-3.1-flash-lite-image",
        "openai/gpt-5-image-mini",
    ):
        if m and m not in models:
            models.append(m)

    headers = {
        "Authorization": f"Bearer {cfg.openrouter_api_key.strip()}",
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:8000",
        "X-Title": "PodcastForge Studio",
    }
    last_err = "Sin respuesta válida del proveedor de imagen."
    for model in models:
        base_payload: dict[str, Any] = {
            "model": model,
            "modalities": ["image", "text"],
            "messages": [{"role": "user", "content": content}],
            "usage": {"include": True},
        }
        attempts = [{**base_payload, "image_config": {"aspect_ratio": ratio}}, base_payload]
        for ai, payload in enumerate(attempts):
            try:
                resp = httpx.post(OPENROUTER_CHAT_URL, headers=headers, json=payload, timeout=120.0)
                if resp.status_code == 400 and ai == 0:
                    last_err = f"HTTP 400 ({model}): {resp.text[:200]}"
                    continue
                if resp.status_code >= 400:
                    last_err = f"HTTP {resp.status_code} ({model}): {resp.text[:240]}"
                    break
                body = resp.json()
                ref = _extract_image_url_from_choice(body)
                if not ref:
                    last_err = f"El modelo {model} no devolvió ninguna imagen."
                    break
                with Image.open(io.BytesIO(_decode_image_bytes(ref))) as raw:
                    result = _fit_to_aspect(raw.convert("RGB"), (w, h))
            except Exception as exc:
                last_err = f"{model}: {exc}"
                break
            usage = body.get("usage") or {}
            cost = usage.get("cost")
            if cost is None:
                cost = 0.039  # approx. price of one image-model call if the provider omits it
            return result, {
                "model": model,
                "prompt_tokens": int(usage.get("prompt_tokens") or 0),
                "completion_tokens": int(usage.get("completion_tokens") or 0),
                "cost_usd": float(cost) + vision_cost,
            }
    raise RuntimeError(f"No se pudo editar la imagen con IA: {last_err}")


def _work_size(w: int, h: int, limit: int = 640) -> tuple[int, int, float]:
    s = min(1.0, limit / max(w, h))
    return max(1, int(w * s)), max(1, int(h * s)), s


def _odd(n: int) -> int:
    n = max(3, int(n))
    return n if n % 2 else n + 1


def _blend_back(
    original: Image.Image,
    result: Image.Image,
    region: Image.Image,
    erase: bool = True,
) -> Image.Image:
    """Paste the AI result into the original only where the picture really changed.

    The model sees the whole photo, so it may subtly retone the background around the marked area. We
    (1) match global colour, (2) find where content structurally changed (the added/removed object),
    (3) estimate the residual tone shift on unchanged pixels next to it and remove it, and
    (4) feather-blend only that changed area. No halo, no hard cut-out.
    """
    w, h = original.size
    ww, wh, _ = _work_size(w, h)
    reg0 = region.resize((ww, wh), Image.NEAREST)
    grown0 = reg0.filter(ImageFilter.MaxFilter(_odd(min(ww, wh) * 0.1)))
    trusted = ImageChops.invert(grown0).resize((w, h), Image.NEAREST)
    result = _match_colors(result, original, trusted)

    o_small = original.resize((ww, wh), Image.LANCZOS)
    r_small = result.resize((ww, wh), Image.LANCZOS)
    o = np.asarray(o_small.convert("L"), dtype=np.float32)
    r = np.asarray(r_small.convert("L"), dtype=np.float32)
    sig = max(1.5, min(ww, wh) * 0.006)

    def blur(a: np.ndarray, s: float) -> np.ndarray:
        im = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(s))
        return np.asarray(im, dtype=np.float32)

    hp_diff = np.abs((o - blur(o, sig)) - (r - blur(r, sig)))
    hp_diff = blur(np.clip(hp_diff * 4, 0, 255), 2) / 4.0
    abs_diff = blur(np.abs(o - r), 2)

    reg_small = np.asarray(region.resize((ww, wh), Image.NEAREST)) > 0
    k = _odd(min(ww, wh) * (0.05 if erase else 0.12))
    grown_small = np.asarray(
        Image.fromarray((reg_small * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(k))
    ) > 0
    gate = ((hp_diff > 2.2) | (abs_diff > 12.0)) & grown_small
    if gate.sum() < max(20, 0.0003 * ww * wh):
        if float(abs_diff[grown_small].mean()) <= 1.5:
            raise RuntimeError(
                "La IA no ha modificado la zona (devolvió la imagen casi igual). Prueba a marcar un poco más amplio o describir el cambio."
            )
        gate = reg_small

    gate_img = Image.fromarray((gate * 255).astype(np.uint8))
    gate_img = gate_img.filter(ImageFilter.MaxFilter(_odd(min(ww, wh) * 0.035)))
    gate_img = gate_img.filter(ImageFilter.MinFilter(_odd(min(ww, wh) * 0.02)))
    padded = Image.new("L", (ww + 2, wh + 2), 0)
    padded.paste(gate_img, (1, 1))
    ImageDraw.floodfill(padded, (0, 0), 128)
    gate_filled = np.where(np.asarray(padded) == 128, 0, 255).astype(np.uint8)[1:-1, 1:-1]
    gate_np = (gate_filled > 0) & grown_small

    # Tone shift of the model's background vs. the original, measured on pixels we keep untouched.
    keep = grown_small & ~(
        np.asarray(Image.fromarray(gate_np.astype(np.uint8) * 255).filter(ImageFilter.MaxFilter(_odd(min(ww, wh) * 0.06)))) > 0
    )
    res_arr = np.asarray(result, dtype=np.float32)
    if keep.sum() > 150:
        o3 = np.asarray(o_small, dtype=np.float32)
        r3 = np.asarray(r_small, dtype=np.float32)
        off = np.array([(o3[..., c][keep] - r3[..., c][keep]).mean() for c in range(3)], dtype=np.float32)
        off = np.clip(off, -45, 45)
        res_arr = np.clip(res_arr + off, 0, 255)

    feather = max(2.0, min(w, h) * 0.012)
    mask_img = Image.fromarray((gate_np * 255).astype(np.uint8)).resize((w, h), Image.BILINEAR)
    mask_img = mask_img.filter(ImageFilter.GaussianBlur(feather))
    m = (np.asarray(mask_img, dtype=np.float32) / 255.0)[..., None]
    out = np.asarray(original.convert("RGB"), dtype=np.float32) * (1 - m) + res_arr * m
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8), "RGB")


def ai_edit_image(
    image: Image.Image,
    instruction: str,
    region: Optional[Image.Image] = None,
    erase: bool = False,
    settings: Optional[Settings] = None,
) -> tuple[Image.Image, dict[str, Any]]:
    """AI erase/edit. The model always sees the WHOLE photo; the marked area only says where to act."""
    cfg = settings or get_settings()
    if not cfg.openrouter_api_key.strip():
        raise RuntimeError("Falta OPENROUTER_API_KEY en .env para editar imágenes con IA.")
    original = image.convert("RGB")

    if region is None:
        return _call_image_model(original, instruction, None, erase, cfg)

    region = _fill_enclosed(region)
    result, usage = _call_image_model(original, instruction, region, erase, cfg)
    return _blend_back(original, result, region, erase=erase), usage


# --------------------------------------------------------------------------- #
# Fixed-style text: big white letters with a thick black outline (identical everywhere)
# --------------------------------------------------------------------------- #
def _text_font(size: int):
    from pathlib import Path

    from PIL import ImageFont

    fonts = Path(__file__).resolve().parents[2] / "profiles" / "_fonts"
    for name in ("Anton-Regular.ttf", "Montserrat-ExtraBold.ttf", "Inter-Bold.ttf"):
        fp = fonts / name
        if fp.exists():
            return ImageFont.truetype(str(fp), size)
    for fallback in ("arialbd.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(fallback, size)
        except OSError:
            continue
    return ImageFont.load_default()


def draw_fixed_text(image: Image.Image, text: str, region: Optional[Image.Image] = None) -> Image.Image:
    """Write ``text`` inside the marked area (or lower third) in the fixed house style."""
    text = " ".join((text or "").split()).upper()
    if not text:
        raise ValueError("Escribe el texto que quieres añadir.")
    base = image.convert("RGB")
    w, h = base.size

    if region is not None and region.getbbox():
        region = _fill_enclosed(region)
        x0, y0, x1, y1 = region.getbbox()
        bw, bh = x1 - x0, y1 - y0
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        bw, bh = max(bw, w * 0.35), max(bh, h * 0.10)  # keep the text legible for tiny selections
    else:
        bw, bh = w * 0.9, h * 0.22
        cx, cy = w / 2, h * 0.80
    bw, bh = min(bw, w * 0.96), min(bh, h * 0.9)
    cx = min(max(cx, bw / 2), w - bw / 2)

    probe = ImageDraw.Draw(Image.new("L", (4, 4)))

    def layout(size: int) -> tuple[list[str], int, int, int]:
        font = _text_font(size)
        stroke = max(3, int(size * 0.16))
        max_w = bw - 2 * stroke
        lines: list[str] = []
        cur = ""
        for word in text.split():
            trial = f"{cur} {word}".strip()
            if probe.textlength(trial, font=font) <= max_w or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = word
        lines.append(cur)
        line_h = int(size * 1.05)
        widest = max(probe.textlength(ln, font=font) for ln in lines)
        return lines, line_h, stroke, int(widest)

    lo, hi = 12, int(min(h * 0.2, bh))
    best = lo
    while lo <= hi:
        mid = (lo + hi) // 2
        lines, line_h, stroke, widest = layout(mid)
        if len(lines) * line_h + 2 * stroke <= bh and widest + 2 * stroke <= bw:
            best, lo = mid, mid + 1
        else:
            hi = mid - 1
    lines, line_h, stroke, _ = layout(best)
    font = _text_font(best)

    ss = 2
    layer = Image.new("RGBA", (w * ss, h * ss), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    sfont = _text_font(best * ss)
    total_h = len(lines) * line_h
    y = cy - total_h / 2 + line_h / 2
    y = min(max(y, total_h / 2 + stroke), h - total_h / 2 - stroke) if total_h + 2 * stroke < h else y
    for ln in lines:
        x = cx
        d.text(
            (x * ss, y * ss),
            ln,
            font=sfont,
            fill=(255, 255, 255, 255),
            stroke_width=stroke * ss,
            stroke_fill=(0, 0, 0, 255),
            anchor="mm",
        )
        y += line_h
    layer = layer.resize((w, h), Image.LANCZOS)
    return Image.alpha_composite(base.convert("RGBA"), layer).convert("RGB")
