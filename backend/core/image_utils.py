"""Universal image format support (including HEIC/HEIF, AVIF, TIFF, BMP, GIF, WEBP) and safe normalization."""

from __future__ import annotations

import hashlib
import io
import os
import subprocess
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:
    pass


IMAGE_FILE_EXTENSIONS: set[str] = {
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".avif",
    ".jfif",
    ".bmp",
    ".tiff",
    ".tif",
    ".gif",
    ".ico",
    ".heic",
    ".heif",
}

BROWSER_NEEDS_TRANSCODE_EXTENSIONS: set[str] = {
    ".heic",
    ".heif",
    ".tiff",
    ".tif",
    ".bmp",
    ".ico",
}

_PRESERVE_UPLOAD_EXTS: set[str] = {".png", ".jpg", ".jpeg", ".webp", ".gif"}


def register_heif_support() -> None:
    """Ensure pillow-heif opener is registered when available."""
    try:
        import pillow_heif

        pillow_heif.register_heif_opener()
    except Exception:
        pass


def open_image_normalized(path_or_bytes: Path | bytes) -> Image.Image:
    """Open any supported image (path or raw bytes) with EXIF orientation applied."""
    register_heif_support()
    if isinstance(path_or_bytes, (bytes, bytearray)):
        img = Image.open(io.BytesIO(bytes(path_or_bytes)))
    else:
        img = Image.open(path_or_bytes)
    return ImageOps.exif_transpose(img)


def _ffmpeg_fallback_convert(src_bytes: bytes, orig_ext: str, dst_path: Path, ffmpeg_path: Optional[Path]) -> bool:
    if not ffmpeg_path or not ffmpeg_path.exists():
        return False
    tmp_in = dst_path.parent / f"_tmp_conv_{os.getpid()}{orig_ext}"
    try:
        tmp_in.write_bytes(src_bytes)
        proc = subprocess.run(
            [str(ffmpeg_path), "-hide_banner", "-loglevel", "error", "-y", "-i", str(tmp_in), "-frames:v", "1", str(dst_path)],
            capture_output=True,
            check=False,
        )
        return proc.returncode == 0 and dst_path.exists() and dst_path.stat().st_size > 128
    except Exception:
        return False
    finally:
        try:
            tmp_in.unlink(missing_ok=True)
        except Exception:
            pass


def normalize_uploaded_image(
    src_bytes: bytes,
    orig_filename: str,
    dest_dir: Path,
    stem_prefix: str,
    ffmpeg_path: Optional[Path] = None,
) -> Path:
    """Save an uploaded image safely, transcoding HEIC/TIFF/BMP/AVIF/etc. into browser & FFmpeg friendly PNG/JPG."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    ext = Path(orig_filename or "image.png").suffix.lower()
    if ext not in IMAGE_FILE_EXTENSIONS:
        raise ValueError(f"Formato de imagen no soportado: {ext or '(sin extensión)'}")

    if ext in _PRESERVE_UPLOAD_EXTS:
        # Validate image bytes first, then preserve original format
        try:
            im = open_image_normalized(src_bytes)
            im.load()
            target = dest_dir / f"{stem_prefix}{ext}"
            target.write_bytes(src_bytes)
            return target
        except Exception:
            pass

    # Transcode HEIC, HEIF, AVIF, JFIF, BMP, TIFF, ICO (or fallback) to PNG/JPG
    try:
        im = open_image_normalized(src_bytes)
        has_alpha = im.mode in ("RGBA", "LA") or ("transparency" in getattr(im, "info", {}))
        if has_alpha:
            target = dest_dir / f"{stem_prefix}.png"
            im.convert("RGBA").save(target, format="PNG")
        else:
            target = dest_dir / f"{stem_prefix}.jpg"
            im.convert("RGB").save(target, format="JPEG", quality=92)
        return target
    except Exception as exc:
        target = dest_dir / f"{stem_prefix}.png"
        if _ffmpeg_fallback_convert(src_bytes, ext, target, ffmpeg_path):
            return target
        raise ValueError(f"No se pudo procesar la imagen '{orig_filename}': {exc}") from exc


def ensure_browser_previewable_path(
    img_path: Path,
    cache_dir: Path,
    ffmpeg_path: Optional[Path] = None,
) -> Path:
    """Convert non-browser-native formats (HEIC, TIFF, BMP, ICO) to cached JPEG for browser preview."""
    ext = img_path.suffix.lower()
    if ext not in BROWSER_NEEDS_TRANSCODE_EXTENSIONS:
        return img_path
    cache_dir.mkdir(parents=True, exist_ok=True)
    try:
        st = img_path.stat()
        key_src = f"{img_path.resolve()}::{st.st_size}::{st.st_mtime_ns}"
    except Exception:
        key_src = str(img_path)
    digest = hashlib.sha1(key_src.encode("utf-8", errors="ignore")).hexdigest()[:16]
    cached_jpg = cache_dir / f"{digest}.jpg"
    if cached_jpg.exists() and cached_jpg.stat().st_size > 256:
        return cached_jpg
    try:
        im = open_image_normalized(img_path)
        im.convert("RGB").save(cached_jpg, format="JPEG", quality=90)
        return cached_jpg
    except Exception:
        try:
            raw = img_path.read_bytes()
            if _ffmpeg_fallback_convert(raw, ext, cached_jpg, ffmpeg_path):
                return cached_jpg
        except Exception:
            pass
    return img_path
