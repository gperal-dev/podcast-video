"""System telemetry, aggregated cost/performance analytics, global logs, and editable settings API."""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend.config import get_settings, reload_settings, update_env_key
from backend.core.pipeline import JobManager
from backend.core.telemetry import SystemTelemetryMonitor


router = APIRouter(prefix="/api", tags=["system"])


def _jm(request: Request) -> JobManager:
    return request.app.state.job_manager


def _telemetry(request: Request) -> Optional[SystemTelemetryMonitor]:
    return getattr(request.app.state, "telemetry", None)


def _parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def _mask_secret(val: str) -> str:
    clean = (val or "").strip()
    if not clean:
        return ""
    if len(clean) <= 6:
        return "••••"
    return f"••••{clean[-4:]}"


class SettingsUpdateRequest(BaseModel):
    openrouter_api_key: Optional[str] = None
    pexels_api_key: Optional[str] = None
    pixabay_api_key: Optional[str] = None
    openrouter_model_fast: Optional[str] = None
    openrouter_model_editorial: Optional[str] = None
    openrouter_model_editorial_strong: Optional[str] = None
    openrouter_model_image: Optional[str] = None
    whisper_draft_model: Optional[str] = None
    whisper_precision_model: Optional[str] = None
    whisper_device: Optional[str] = None
    whisper_compute_type: Optional[str] = None
    ffmpeg_threads: Optional[int] = Field(default=None, ge=1, le=32)
    max_concurrent_jobs: Optional[int] = Field(default=None, ge=1, le=6)
    default_currency: Optional[str] = None
    monthly_budget_eur: Optional[float] = Field(default=None, ge=0.01, le=100000.0)
    budget_period: Optional[str] = None
    usd_to_eur_rate: Optional[float] = Field(default=None, ge=0.1, le=10.0)


@router.get("/system/telemetry")
def get_system_telemetry(request: Request) -> dict[str, Any]:
    mon = _telemetry(request)
    if mon is not None:
        return mon.get_snapshot()
    # Fallback one-shot snapshot if telemetry monitor wasn't started in test context
    temp_mon = SystemTelemetryMonitor(_jm(request))
    return temp_mon.sample_once() | {"history": []}


@router.get("/analytics/summary")
def get_analytics_summary(
    request: Request,
    days: int = Query(30, ge=0, le=3650),
    profile_id: Optional[str] = Query(None),
) -> dict[str, Any]:
    jm = _jm(request)
    cfg = get_settings()
    mon = _telemetry(request)
    cpu_agg = mon.get_cpu_aggregates() if mon is not None else {"avg_cpu_pct": 0.0, "peak_cpu_pct": 0.0}

    all_jobs = jm.list_jobs()
    now_dt = datetime.now(timezone.utc)
    cutoff_dt = (now_dt - timedelta(days=days)) if days > 0 else None

    filtered_jobs = []
    for job in all_jobs:
        if profile_id and job.profile_id != profile_id:
            continue
        dt = _parse_iso(job.created_at)
        if cutoff_dt is not None and dt is not None and dt < cutoff_dt:
            continue
        filtered_jobs.append(job)

    total_cost_usd = 0.0
    total_cost_eur = 0.0
    total_calls = 0
    total_tokens = 0
    total_audio_sec = 0.0
    total_proc_sec = 0.0
    total_clips = 0
    completed_jobs = 0

    by_day_map: dict[str, dict[str, Any]] = {}
    by_profile_map: dict[str, dict[str, Any]] = {}
    by_model_map: dict[str, dict[str, Any]] = {}
    phase_durs: dict[str, list[float]] = defaultdict(list)
    recent_runs: list[dict[str, Any]] = []

    min_date: Optional[datetime] = None
    max_date: Optional[datetime] = None

    for job in filtered_jobs:
        dt = _parse_iso(job.created_at) or now_dt
        if min_date is None or dt < min_date:
            min_date = dt
        if max_date is None or dt > max_date:
            max_date = dt

        c_usd = float(job.cost.cost_usd or 0.0)
        c_eur = float(job.cost.cost_eur or (c_usd * cfg.usd_to_eur_rate))
        audio_sec = float(job.audio_duration_sec or 0.0)

        proc_sec = 0.0
        for ph in job.phases:
            if ph.duration_sec is not None and ph.duration_sec >= 0:
                proc_sec += float(ph.duration_sec)
                phase_durs[ph.phase].append(float(ph.duration_sec))
            elif ph.started_at and ph.completed_at:
                s_dt = _parse_iso(ph.started_at)
                e_dt = _parse_iso(ph.completed_at)
                if s_dt and e_dt and e_dt >= s_dt:
                    d_s = (e_dt - s_dt).total_seconds()
                    proc_sec += d_s
                    phase_durs[ph.phase].append(d_s)

        if proc_sec <= 0.0:
            upd_dt = _parse_iso(job.updated_at)
            if upd_dt and upd_dt > dt:
                proc_sec = min(86400.0, (upd_dt - dt).total_seconds())

        clips_n = sum(1 for c in job.clips if c.render_completed) if job.status == "completed" else len(job.clips)
        if job.status == "completed":
            completed_jobs += 1

        total_cost_usd += c_usd
        total_cost_eur += c_eur
        total_calls += int(job.cost.total_calls or 0)
        total_tokens += int(job.cost.total_tokens or 0)
        total_audio_sec += audio_sec
        total_proc_sec += proc_sec
        total_clips += clips_n

        day_key = dt.astimezone().strftime("%Y-%m-%d")
        d_entry = by_day_map.setdefault(
            day_key,
            {
                "date": day_key,
                "cost_usd": 0.0,
                "cost_eur": 0.0,
                "jobs": 0,
                "clips": 0,
                "audio_sec": 0.0,
                "processing_sec": 0.0,
            },
        )
        d_entry["cost_usd"] += c_usd
        d_entry["cost_eur"] += c_eur
        d_entry["jobs"] += 1
        d_entry["clips"] += clips_n
        d_entry["audio_sec"] += audio_sec
        d_entry["processing_sec"] += proc_sec

        p_entry = by_profile_map.setdefault(
            job.profile_id,
            {
                "profile_id": job.profile_id,
                "jobs": 0,
                "clips": 0,
                "cost_usd": 0.0,
                "cost_eur": 0.0,
                "audio_sec": 0.0,
                "processing_sec": 0.0,
            },
        )
        p_entry["jobs"] += 1
        p_entry["clips"] += clips_n
        p_entry["cost_usd"] += c_usd
        p_entry["cost_eur"] += c_eur
        p_entry["audio_sec"] += audio_sec
        p_entry["processing_sec"] += proc_sec

        for m_key, m_rec in (job.cost.by_model or {}).items():
            m_entry = by_model_map.setdefault(
                m_key,
                {
                    "model": m_rec.model or m_key,
                    "calls": 0,
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "total_tokens": 0,
                    "cost_usd": 0.0,
                    "cost_eur": 0.0,
                    "total_latency_sec": 0.0,
                },
            )
            m_entry["calls"] += int(m_rec.calls or 0)
            m_entry["prompt_tokens"] += int(m_rec.prompt_tokens or 0)
            m_entry["completion_tokens"] += int(m_rec.completion_tokens or 0)
            m_entry["total_tokens"] += int(m_rec.total_tokens or 0)
            m_usd = float(m_rec.cost_usd or 0.0)
            m_entry["cost_usd"] += m_usd
            m_entry["cost_eur"] += m_usd * cfg.usd_to_eur_rate
            m_entry["total_latency_sec"] += float(m_rec.total_latency_sec or 0.0)

        if len(recent_runs) < 60:
            recent_runs.append(
                {
                    "job_id": job.job_id,
                    "profile_id": job.profile_id,
                    "episode_name": job.episode_name,
                    "status": job.status,
                    "performance_mode": job.performance_mode,
                    "audio_duration_sec": round(audio_sec, 1),
                    "processing_sec": round(proc_sec, 1),
                    "clips_count": clips_n,
                    "total_calls": int(job.cost.total_calls or 0),
                    "total_tokens": int(job.cost.total_tokens or 0),
                    "cost_usd": round(c_usd, 5),
                    "cost_eur": round(c_eur, 5),
                    "created_at": job.created_at,
                }
            )

    jobs_count = len(filtered_jobs)
    audio_hours = total_audio_sec / 3600.0
    proc_hours = total_proc_sec / 3600.0

    # Active span in days for day/month/year cadence rates
    if min_date and max_date:
        active_days = max(1.0, (now_dt - min_date).total_seconds() / 86400.0)
    else:
        active_days = 1.0
    if days > 0:
        active_days = min(float(days), max(1.0, active_days))

    per_hour_usd = (total_cost_usd / audio_hours) if audio_hours > 0.01 else 0.0
    per_podcast_usd = (total_cost_usd / jobs_count) if jobs_count > 0 else 0.0
    per_day_usd = total_cost_usd / active_days
    per_month_usd = per_day_usd * 30.0
    per_year_usd = per_day_usd * 365.0

    def _rate_pair(usd_val: float) -> dict[str, float]:
        return {
            "usd": round(usd_val, 4),
            "eur": round(usd_val * cfg.usd_to_eur_rate, 4),
        }

    by_day = sorted(by_day_map.values(), key=lambda x: x["date"])
    for d in by_day:
        d["cost_usd"] = round(d["cost_usd"], 5)
        d["cost_eur"] = round(d["cost_eur"], 5)

    by_profile = sorted(by_profile_map.values(), key=lambda x: x["cost_usd"], reverse=True)
    for p in by_profile:
        p["cost_usd"] = round(p["cost_usd"], 5)
        p["cost_eur"] = round(p["cost_eur"], 5)

    by_model = sorted(by_model_map.values(), key=lambda x: x["cost_usd"], reverse=True)
    for m in by_model:
        calls = m["calls"]
        m["avg_latency_sec"] = round(m["total_latency_sec"] / calls, 2) if calls > 0 else 0.0
        m["cost_usd"] = round(m["cost_usd"], 5)
        m["cost_eur"] = round(m["cost_eur"], 5)

    phase_labels = {
        "transcription": "Transcripción local",
        "editorial": "Análisis editorial IA",
        "audio_edit": "Audio y EDL",
        "visual_direction": "Dirección visual",
        "rendering": "Renderizado MP4",
    }
    by_phase = [
        {
            "phase": ph,
            "label": phase_labels.get(ph, ph),
            "avg_sec": round(sum(phase_durs[ph]) / len(phase_durs[ph]), 1) if phase_durs[ph] else 0.0,
            "samples": len(phase_durs[ph]),
        }
        for ph in ("transcription", "editorial", "audio_edit", "visual_direction", "rendering")
    ]

    # Spend breakdowns by period (today, 30d, 365d, all-time)
    local_today_start = datetime.now().astimezone().replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    month_cutoff = now_dt - timedelta(days=30)
    year_cutoff = now_dt - timedelta(days=365)
    today_spend_eur = 0.0
    today_spend_usd = 0.0
    month_spend_eur = 0.0
    year_spend_eur = 0.0
    year_spend_usd = 0.0
    all_spend_eur = 0.0
    all_spend_usd = 0.0

    for j in all_jobs:
        if profile_id and j.profile_id != profile_id:
            continue
        jdt = _parse_iso(j.created_at) or now_dt
        j_usd = float(j.cost.cost_usd or 0.0)
        j_eur = float(j.cost.cost_eur or (j_usd * cfg.usd_to_eur_rate))
        all_spend_eur += j_eur
        all_spend_usd += j_usd
        if jdt >= year_cutoff:
            year_spend_eur += j_eur
            year_spend_usd += j_usd
        if jdt >= month_cutoff:
            month_spend_eur += j_eur
        if jdt >= local_today_start:
            today_spend_eur += j_eur
            today_spend_usd += j_usd

    budget_info = jm.compute_budget_status()

    return {
        "days": days,
        "active_days_span": round(active_days, 1),
        "monthly_budget_eur": cfg.monthly_budget_eur,
        "month_spend_eur": round(month_spend_eur, 4),
        "budget_period": budget_info["budget_period"],
        "budget_amount_eur": budget_info["budget_amount_eur"],
        "budget_spend_eur": budget_info["budget_spend_eur"],
        "budget_exceeded": budget_info["budget_exceeded"],
        "period_totals": {
            "today_eur": round(today_spend_eur, 4),
            "today_usd": round(today_spend_usd, 4),
            "month_eur": round(month_spend_eur, 4),
            "month_usd": round(month_spend_eur / max(0.01, cfg.usd_to_eur_rate), 4),
            "year_eur": round(year_spend_eur, 4),
            "year_usd": round(year_spend_usd, 4),
            "all_eur": round(all_spend_eur, 4),
            "all_usd": round(all_spend_usd, 4),
        },
        "totals": {
            "jobs_count": jobs_count,
            "completed_jobs": completed_jobs,
            "clips_count": total_clips,
            "audio_hours_total": round(audio_hours, 2),
            "processing_hours_total": round(proc_hours, 2),
            "cost_usd": round(total_cost_usd, 4),
            "cost_eur": round(total_cost_eur, 4),
            "total_calls": total_calls,
            "total_tokens": total_tokens,
            "avg_cpu_pct": cpu_agg["avg_cpu_pct"],
            "peak_cpu_pct": cpu_agg["peak_cpu_pct"],
        },
        "rates": {
            "hour": _rate_pair(per_hour_usd),
            "podcast": _rate_pair(per_podcast_usd),
            "day": _rate_pair(per_day_usd),
            "month": _rate_pair(per_month_usd),
            "year": _rate_pair(per_year_usd),
        },
        "by_day": by_day,
        "by_profile": by_profile,
        "by_model": by_model,
        "by_phase": by_phase,
        "recent_runs": recent_runs,
    }


@router.get("/logs/global")
def get_global_logs(
    request: Request,
    limit: int = Query(400, ge=20, le=2000),
    profile_id: Optional[str] = Query(None),
    level: Optional[str] = Query(None),
) -> dict[str, Any]:
    jm = _jm(request)
    events: list[dict[str, Any]] = []
    for job in jm.list_jobs()[:40]:
        if profile_id and job.profile_id != profile_id:
            continue
        for entry in (job.logs or [])[-120:]:
            lvl = str(entry.get("level") or "info")
            if level and level != "all" and lvl != level:
                continue
            events.append(
                {
                    "job_id": job.job_id,
                    "profile_id": job.profile_id,
                    "episode_name": job.episode_name,
                    "ts": str(entry.get("ts") or ""),
                    "level": lvl,
                    "message": str(entry.get("message") or ""),
                }
            )
    events.sort(key=lambda x: x["ts"])
    return {"events": events[-limit:]}


@router.get("/settings")
def get_app_settings() -> dict[str, Any]:
    cfg = get_settings()
    return {
        "openrouter_configured": bool(cfg.openrouter_api_key),
        "openrouter_api_key_masked": _mask_secret(cfg.openrouter_api_key),
        "pexels_configured": bool(cfg.pexels_api_key),
        "pexels_api_key_masked": _mask_secret(cfg.pexels_api_key),
        "pixabay_configured": bool(cfg.pixabay_api_key),
        "pixabay_api_key_masked": _mask_secret(cfg.pixabay_api_key),
        "openrouter_model_fast": cfg.openrouter_model_fast,
        "openrouter_model_editorial": cfg.openrouter_model_editorial,
        "openrouter_model_editorial_strong": cfg.openrouter_model_editorial_strong,
        "openrouter_model_image": cfg.openrouter_model_image,
        "whisper_draft_model": cfg.whisper_draft_model,
        "whisper_precision_model": cfg.whisper_precision_model,
        "whisper_device": cfg.whisper_device,
        "whisper_compute_type": cfg.whisper_compute_type,
        "ffmpeg_threads": cfg.ffmpeg_threads,
        "max_concurrent_jobs": cfg.max_concurrent_jobs,
        "default_currency": cfg.default_currency,
        "monthly_budget_eur": cfg.monthly_budget_eur,
        "budget_period": getattr(cfg, "budget_period", "monthly"),
        "usd_to_eur_rate": cfg.usd_to_eur_rate,
        "input_dir": str(cfg.input_dir),
        "output_dir": str(cfg.output_dir),
        "profiles_dir": str(cfg.profiles_dir),
        "default_models": {
            "openrouter_model_fast": "openai/gpt-4.1-mini",
            "openrouter_model_editorial": "deepseek/deepseek-v3.2",
            "openrouter_model_editorial_strong": "openai/gpt-4.1-mini",
            "openrouter_model_image": "google/gemini-2.5-flash-image",
        },
        "model_presets": {
            "budget": {
                "label": "Económico · Calidad/Precio (Por defecto)",
                "openrouter_model_fast": "openai/gpt-4.1-mini",
                "openrouter_model_editorial": "deepseek/deepseek-v3.2",
                "openrouter_model_editorial_strong": "openai/gpt-4.1-mini",
                "openrouter_model_image": "google/gemini-2.5-flash-image",
            },
            "precision": {
                "label": "Máxima Precisión",
                "openrouter_model_fast": "google/gemini-3.6-flash",
                "openrouter_model_editorial": "deepseek/deepseek-v3.2",
                "openrouter_model_editorial_strong": "google/gemini-3.8-flash",
                "openrouter_model_image": "google/gemini-2.5-flash-image",
            },
        },
    }


@router.put("/settings")
def update_app_settings(request: Request, body: SettingsUpdateRequest) -> dict[str, Any]:
    cfg = get_settings()
    env_path = cfg.env_file

    key_map: list[tuple[str, Optional[Any]]] = [
        ("OPENROUTER_MODEL_FAST", body.openrouter_model_fast),
        ("OPENROUTER_MODEL_EDITORIAL", body.openrouter_model_editorial),
        ("OPENROUTER_MODEL_EDITORIAL_STRONG", body.openrouter_model_editorial_strong),
        ("OPENROUTER_MODEL_IMAGE", body.openrouter_model_image),
        ("WHISPER_DRAFT_MODEL", body.whisper_draft_model),
        ("WHISPER_PRECISION_MODEL", body.whisper_precision_model),
        ("WHISPER_DEVICE", body.whisper_device),
        ("WHISPER_COMPUTE_TYPE", body.whisper_compute_type),
        ("FFMPEG_THREADS", body.ffmpeg_threads),
        ("MAX_CONCURRENT_JOBS", body.max_concurrent_jobs),
        ("DEFAULT_CURRENCY", body.default_currency.upper() if body.default_currency else None),
        ("MONTHLY_BUDGET_EUR", body.monthly_budget_eur),
        ("BUDGET_PERIOD", body.budget_period.lower() if body.budget_period in ("daily", "monthly", "yearly", "fixed") else None),
        ("USD_TO_EUR_RATE", body.usd_to_eur_rate),
    ]

    # Only update secret API keys when user actually supplies a non-empty, non-masked new value
    for env_key, raw_secret in [
        ("OPENROUTER_API_KEY", body.openrouter_api_key),
        ("PEXELS_API_KEY", body.pexels_api_key),
        ("PIXABAY_API_KEY", body.pixabay_api_key),
    ]:
        if raw_secret is not None:
            cleaned = raw_secret.strip()
            if cleaned and not cleaned.startswith("••••"):
                update_env_key(env_key, cleaned, env_path)

    for env_key, val in key_map:
        if val is not None and str(val).strip() != "":
            update_env_key(env_key, str(val).strip(), env_path)

    fresh = reload_settings()
    jm = _jm(request)
    jm.settings = fresh
    if body.max_concurrent_jobs is not None:
        jm.set_max_concurrent_jobs(fresh.max_concurrent_jobs)
    return get_app_settings()


class CreateFolderRequest(BaseModel):
    path: str


@router.post("/system/pick-folder")
def pick_folder_dialog() -> dict[str, Optional[str]]:
    """Open native OS folder picker dialog and return selected path."""
    import tkinter as tk
    from tkinter import filedialog

    selected: Optional[str] = None
    try:
        root = tk.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        chosen = filedialog.askdirectory(title="Seleccionar carpeta")
        root.destroy()
        if chosen:
            selected = chosen
    except Exception:
        selected = None
    return {"path": selected}


@router.post("/system/create-folder")
def create_folder_endpoint(body: CreateFolderRequest) -> dict[str, str]:
    """Create a folder on disk (relative to workspace or absolute) and return its resolved path."""
    from pathlib import Path

    cfg = get_settings()
    raw = (body.path or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="Debes indicar una ruta o nombre de carpeta.")
    target = Path(raw).expanduser()
    if not target.is_absolute():
        target = (cfg.base_dir / target).resolve()
    else:
        target = target.resolve()
    target.mkdir(parents=True, exist_ok=True)
    return {"path": str(target)}
