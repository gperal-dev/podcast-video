import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Download,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Square,
} from "lucide-react";
import { api, clipTypeLabel, formatDuration } from "../api/client";
import { CpuGauge } from "../components/CpuGauge";
import { LogsDialog } from "../components/LogsDialog";
import { StageVisualizer } from "../components/StageVisualizer";
import { LiveCpuChart } from "../components/StudioCharts";
import { TopicSelectionPanel } from "../components/TopicSelectionPanel";
import type {
  ClipCandidate,
  CurrencyCode,
  JobState,
  PodcasterProfile,
  TelemetrySnapshot,
} from "../types";

interface MonitorPageProps {
  profiles: PodcasterProfile[];
  jobs: JobState[];
  telemetry: TelemetrySnapshot | null;
  selectedJobId: string | null;
  currency: CurrencyCode;
  onSelectJob: (id: string) => void;
  onJobUpdated: (job: JobState) => void;
  onOpenProjectVideos: (profileId: string) => void;
  onOpenReviewInbox?: (jobId: string) => void;
  onAnnounce: (msg: string) => void;
}

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  queued: { label: "En cola", color: "var(--info)", bg: "var(--info-soft)" },
  running: { label: "Creando vídeos", color: "var(--accent)", bg: "var(--accent-soft)" },
  paused: { label: "Pausado", color: "var(--warn)", bg: "var(--warn-soft)" },
  awaiting_topic_selection: { label: "Elegir temas", color: "var(--warn)", bg: "var(--warn-soft)" },
  awaiting_review: { label: "Revisar antes de render", color: "var(--warn)", bg: "var(--warn-soft)" },
  completed: { label: "Completado", color: "var(--ok)", bg: "var(--ok-soft)" },
  failed: { label: "Interrumpido", color: "var(--danger)", bg: "var(--danger-soft)" },
  cancelled: { label: "Cancelado", color: "var(--ink-secondary)", bg: "var(--bg-subtle)" },
};

export function MonitorPage({
  profiles,
  jobs,
  telemetry,
  selectedJobId,
  currency,
  onSelectJob,
  onJobUpdated,
  onOpenProjectVideos,
  onOpenReviewInbox,
  onAnnounce,
}: MonitorPageProps) {
  const [generalMode, setGeneralMode] = useState<boolean>(true);
  const activeJob = useMemo(
    () => jobs.find((j) => j.job_id === selectedJobId) || jobs[0] || null,
    [jobs, selectedJobId],
  );

  const [reviewDraft, setReviewDraft] = useState<ClipCandidate[]>([]);
  const [savingReview, setSavingReview] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [logsDlgOpen, setLogsDlgOpen] = useState(false);
  const [logsScopeProfile, setLogsScopeProfile] = useState<string | null>(null);
  const [logsScopeJob, setLogsScopeJob] = useState<string | null>(null);
  const inlineLogsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeJob) {
      setReviewDraft(activeJob.clips);
    }
  }, [activeJob?.job_id, activeJob?.updated_at]);

  useEffect(() => {
    if (!activeJob || (activeJob.status !== "running" && activeJob.status !== "queued")) return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [activeJob?.job_id, activeJob?.status]);

  useEffect(() => {
    if (!activeJob) return;
    if (activeJob.status !== "running" && activeJob.status !== "queued") return;
    const es = new EventSource(`/api/jobs/${activeJob.job_id}/events`);
    es.addEventListener("state", (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as JobState;
        onJobUpdated(parsed);
      } catch {
        /* ignore */
      }
    });
    return () => es.close();
  }, [activeJob?.job_id, activeJob?.status]);

  useEffect(() => {
    const el = inlineLogsRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [activeJob?.logs.length]);

  const profileMap = useMemo(() => {
    const m = new Map<string, PodcasterProfile>();
    for (const p of profiles) m.set(p.id, p);
    return m;
  }, [profiles]);

  const activeProfile = activeJob ? profileMap.get(activeJob.profile_id) : undefined;
  const availableImages = useMemo(
    () => [...(activeProfile?.custom_images || []), ...(activeJob?.episode_images || [])],
    [activeProfile, activeJob],
  );

  const openLogsFor = (profileId: string | null, jobId: string | null) => {
    setLogsScopeProfile(profileId);
    setLogsScopeJob(jobId);
    setLogsDlgOpen(true);
  };

  const handleSaveReview = async (andApprove: boolean) => {
    if (!activeJob) return;
    setSavingReview(true);
    try {
      const payload = reviewDraft.map((c) => ({
        id: c.id,
        enabled: c.enabled,
        visual_hook_enabled: c.visual_hook_enabled,
        intro_curtain_enabled: c.intro_curtain_enabled,
        intro_curtain_presentation: c.intro_curtain_presentation ?? "tts_curtain",
        intro_curtain_text: c.intro_curtain_text ?? "",
        intro_curtain_banner_text: c.intro_curtain_banner_text ?? c.intro_curtain_text ?? "",
        outro_curtain_enabled: c.outro_curtain_enabled,
        titles: c.metadata.titles,
        subtitle_lines: c.subtitle_lines,
        storyboard_shots: c.storyboard?.shots.map((s) => ({
          id: s.id,
          custom_image_id: s.custom_image_id || null,
          stock_query: s.stock_query,
        })),
      }));
      let updated = await api.saveReviewEdits(activeJob.job_id, payload);
      if (andApprove) {
        updated = await api.approveJob(activeJob.job_id);
        onAnnounce("Revisión aprobada. Renderizando vídeos finales...");
      } else {
        onAnnounce("Borrador de revisión guardado.");
      }
      onJobUpdated(updated);
    } finally {
      setSavingReview(false);
    }
  };

  // Queue buckets
  const runningJobs = jobs.filter((j) => j.status === "running");
  const queuedJobs = jobs.filter((j) => j.status === "queued");
  const awaitingJobs = jobs.filter(
    (j) => j.status === "awaiting_review" || j.status === "awaiting_topic_selection",
  );
  const recentDoneJobs = jobs
    .filter((j) => j.status === "completed" || j.status === "failed" || j.status === "cancelled" || j.status === "paused")
    .slice(0, 8);

  // Sort projects: 0=running, 1=waiting/queued, 2=paused/interrupted, 3=idle
  const sortedProfiles = useMemo(() => {
    const rankOf = (profId: string): number => {
      const pJobs = jobs.filter((j) => j.profile_id === profId);
      if (pJobs.some((j) => j.status === "running")) return 0;
      if (pJobs.some((j) => j.status === "queued" || j.status === "awaiting_review" || j.status === "awaiting_topic_selection")) return 1;
      if (pJobs.some((j) => j.status === "paused" || j.status === "failed" || j.status === "cancelled")) return 2;
      return 3;
    };
    return [...profiles].sort((a, b) => rankOf(a.id) - rankOf(b.id));
  }, [profiles, jobs]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
          Actividad
        </h1>

        {!generalMode && (
          <button
            type="button"
            onClick={() => setGeneralMode(true)}
            className="studio-btn-secondary px-3.5 py-2 text-xs font-semibold"
          >
            Ver todos en general
          </button>
        )}
      </div>

      {/* Main 2-column layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left 7 columns: General Active Episodes OR Selected Episode Inspector */}
        <div className="space-y-5 lg:col-span-7">
          {generalMode ? (
            <>
              {runningJobs.length === 0 && awaitingJobs.length === 0 ? (
                <div className="studio-card p-10 text-center">
                  <Activity className="mx-auto h-9 w-9" style={{ color: "var(--ink-muted)" }} aria-hidden="true" />
                  <h2 className="mt-3 text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                    No hay episodios procesándose ahora mismo
                  </h2>
                  <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                    Cuando inicies una producción o selecciones un proyecto de la derecha, verás sus fases aquí en grande.
                  </p>
                </div>
              ) : (
                <div className="space-y-5">
                  {[...runningJobs, ...awaitingJobs].map((job) => {
                    const prof = profileMap.get(job.profile_id);
                    const stMeta = STATUS_META[job.status] || STATUS_META.queued;
                    return (
                      <div key={job.job_id} className="studio-card space-y-4 p-5">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h2 className="text-lg font-bold" style={{ color: "var(--ink-primary)" }}>
                                {job.episode_name}
                              </h2>
                              <span
                                className="rounded px-2 py-0.5 text-[11px] font-semibold"
                                style={{ backgroundColor: stMeta.bg, color: stMeta.color }}
                              >
                                {stMeta.label}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                              {prof?.name || job.profile_id} · {job.overall_progress_pct.toFixed(0)}%
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectJob(job.job_id);
                              setGeneralMode(false);
                            }}
                            className="studio-btn-primary px-3 py-1.5 text-xs"
                          >
                            Inspeccionar
                          </button>
                        </div>

                        <StageVisualizer job={job} />

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                          {job.phases.map((ph) => {
                            const barPct = ph.status === "completed" ? 100 : ph.progress_pct;
                            const barColor =
                              ph.status === "completed"
                                ? "var(--ok)"
                                : ph.status === "running"
                                  ? "var(--accent)"
                                  : ph.status === "failed"
                                    ? "var(--danger)"
                                    : "var(--border-strong)";
                            return (
                              <div key={ph.phase} className="studio-card-subtle p-2.5 text-xs">
                                <div className="flex items-center justify-between gap-1 font-semibold">
                                  <span className="truncate" style={{ color: "var(--ink-primary)" }}>{ph.label}</span>
                                  <span className="font-mono text-[10px] tabular-nums">{barPct.toFixed(0)}%</span>
                                </div>
                                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-sm" style={{ backgroundColor: "var(--bg-surface)" }}>
                                  <div className="h-full transition-all duration-300" style={{ width: `${Math.min(100, Math.max(0, barPct))}%`, backgroundColor: barColor }} />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Collapsible General Logs in General View */}
              <details className="studio-card overflow-hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs">
                  <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    ▸ Logs generales
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      openLogsFor(null, null);
                    }}
                    className="font-semibold hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    Abrir consola completa
                  </button>
                </summary>
                <div
                  className="max-h-52 overflow-y-auto border-t p-3.5 font-mono text-[11px] tabular-nums"
                  style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)", borderColor: "var(--border-subtle)" }}
                >
                  {jobs
                    .flatMap((j) =>
                      (j.logs || []).slice(-10).map((l) => ({ ...l, ep: j.episode_name })),
                    )
                    .filter((l) => !l.message.startsWith("[Latido]"))
                    .slice(-50)
                    .map((log, i) => (
                      <div key={i} className="leading-relaxed">
                        <span style={{ color: "var(--console-muted)" }}>{log.ts.slice(11, 19)} [{log.ep}]</span>{" "}
                        <span>{log.message}</span>
                      </div>
                    ))}
                </div>
              </details>
            </>
          ) : !activeJob ? (
            <div className="studio-card p-12 text-center">
              <Activity className="mx-auto h-9 w-9" style={{ color: "var(--ink-muted)" }} aria-hidden="true" />
              <h2 className="mt-3 text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                Ningún trabajo seleccionado
              </h2>
              <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Entra en un proyecto desde el Dashboard para subir uno o varios podcasts.
              </p>
            </div>
          ) : (
            <>
              <div className="studio-card space-y-4 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold" style={{ color: "var(--ink-primary)" }}>
                        {activeJob.episode_name}
                      </h2>
                      <span
                        className="rounded px-2 py-0.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: (STATUS_META[activeJob.status] || STATUS_META.queued).bg,
                          color: (STATUS_META[activeJob.status] || STATUS_META.queued).color,
                        }}
                      >
                        {(STATUS_META[activeJob.status] || STATUS_META.queued).label}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                      Proyecto: {activeProfile?.name || activeJob.profile_id} · Audio:{" "}
                      {formatDuration(activeJob.audio_duration_sec)} · Modo:{" "}
                      {activeJob.performance_mode || "balanced"}
                      {activeJob.status === "running" && (
                        <>
                          {" "}
                          · Latido hace{" "}
                          {Math.max(
                            0,
                            Math.round((nowMs - Date.parse(activeJob.heartbeat_at || activeJob.updated_at)) / 1000),
                          )}
                          s
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(activeJob.status === "running" ||
                      activeJob.status === "queued" ||
                      activeJob.status === "awaiting_topic_selection" ||
                      activeJob.status === "awaiting_review") && (
                      <button
                        type="button"
                        onClick={async () => onJobUpdated(await api.cancelJob(activeJob.job_id))}
                        className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                        style={{ color: "var(--danger)" }}
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" /> Cancelar
                      </button>
                    )}
                    {(activeJob.status === "failed" || activeJob.status === "cancelled" || activeJob.status === "paused") && (
                      <button
                        type="button"
                        onClick={async () => onJobUpdated(await api.resumeJob(activeJob.job_id))}
                        className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Reanudar
                      </button>
                    )}
                    {activeJob.status === "completed" && (
                      <button
                        type="button"
                        onClick={() => onOpenProjectVideos(activeJob.profile_id)}
                        className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" /> Ver vídeos
                      </button>
                    )}
                  </div>
                </div>

                {/* Human-readable stage explanation + animated SVG */}
                <StageVisualizer job={activeJob} />

                {/* Global progress bar */}
                <div>
                  <div className="flex justify-between text-xs font-semibold tabular-nums">
                    <span style={{ color: "var(--ink-secondary)" }}>Progreso global</span>
                    <span className="font-mono" style={{ color: "var(--ink-primary)" }}>
                      {activeJob.overall_progress_pct.toFixed(0)}%
                    </span>
                  </div>
                  <div
                    className="mt-1.5 h-2.5 w-full overflow-hidden rounded-sm"
                    style={{ backgroundColor: "var(--bg-subtle)" }}
                  >
                    <div
                      className="h-full transition-all duration-300"
                      style={{
                        width: `${Math.min(100, Math.max(0, activeJob.overall_progress_pct))}%`,
                        backgroundColor:
                          activeJob.status === "completed"
                            ? "var(--ok)"
                            : activeJob.status === "failed"
                              ? "var(--danger)"
                              : "var(--accent)",
                      }}
                    />
                  </div>
                </div>

                {/* 5 phases */}
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                  {activeJob.phases.map((ph) => {
                    const barPct = ph.status === "completed" ? 100 : ph.progress_pct;
                    const barColor =
                      ph.status === "completed"
                        ? "var(--ok)"
                        : ph.status === "running"
                          ? "var(--accent)"
                          : ph.status === "failed"
                            ? "var(--danger)"
                            : "var(--border-strong)";
                    const liveElapsed =
                      ph.status === "running" && ph.started_at
                        ? Math.max(0, Math.round((nowMs - Date.parse(ph.started_at)) / 1000))
                        : ph.duration_sec != null
                          ? Math.round(ph.duration_sec)
                          : null;

                    return (
                      <div
                        key={ph.phase}
                        className="studio-card-subtle p-2.5 text-xs"
                        style={{
                          borderColor:
                            ph.status === "running"
                              ? "var(--accent)"
                              : ph.status === "completed"
                                ? "var(--ok)"
                                : "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-1 font-semibold">
                          <span className="truncate" style={{ color: "var(--ink-primary)" }}>
                            {ph.label}
                          </span>
                          <span className="font-mono text-[10px] tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                            {barPct.toFixed(0)}%
                          </span>
                        </div>
                        <div
                          className="mt-1.5 h-1.5 w-full overflow-hidden rounded-sm"
                          style={{ backgroundColor: "var(--bg-surface)" }}
                        >
                          <div
                            className="h-full transition-all duration-300"
                            style={{ width: `${Math.min(100, Math.max(0, barPct))}%`, backgroundColor: barColor }}
                          />
                        </div>
                        <div className="mt-1.5 flex items-center justify-between text-[10px] tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                          <span>{liveElapsed != null ? formatDuration(liveElapsed) : "—"}</span>
                          {(ph.items_total ?? 0) > 0 && (
                            <span>
                              {ph.items_done ?? 0}/{ph.items_total}
                            </span>
                          )}
                          {ph.status === "running" && ph.eta_sec && ph.eta_sec > 2 ? (
                            <span>~{formatDuration(ph.eta_sec)}</span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Metrics + Live CPU curve */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                <div className="studio-card p-4 md:col-span-7">
                  <div className="mb-2 flex items-center justify-between text-xs">
                    <span className="font-bold uppercase tracking-wider" style={{ color: "var(--ink-secondary)" }}>
                      Telemetría CPU en vivo
                    </span>
                    <span className="font-mono tabular-nums" style={{ color: "var(--ink-primary)" }}>
                      Global {(telemetry?.system_cpu_pct ?? 0).toFixed(0)}% · Proyecto{" "}
                      {(telemetry?.per_profile_cpu[activeJob.profile_id] ?? 0).toFixed(1)}%
                    </span>
                  </div>
                  <LiveCpuChart history={telemetry?.history ?? []} height={125} />
                </div>

                <div className="studio-card flex flex-col justify-between p-4 text-xs md:col-span-5">
                  <div>
                    <div className="font-bold uppercase tracking-wider" style={{ color: "var(--ink-secondary)" }}>
                      Coste y métricas IA del episodio
                    </div>
                    <div className="mt-2 font-mono text-2xl font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
                      {currency === "EUR"
                        ? `${activeJob.cost.cost_eur.toFixed(4)} €`
                        : `$${activeJob.cost.cost_usd.toFixed(4)}`}
                    </div>
                  </div>
                  <dl className="mt-3 space-y-1.5 border-t pt-3 tabular-nums" style={{ borderColor: "var(--border-subtle)" }}>
                    <div className="flex justify-between">
                      <dt style={{ color: "var(--ink-secondary)" }}>Llamadas LLM</dt>
                      <dd className="font-mono font-semibold">{activeJob.cost.total_calls}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt style={{ color: "var(--ink-secondary)" }}>Tokens totales</dt>
                      <dd className="font-mono font-semibold">{activeJob.cost.total_tokens.toLocaleString()}</dd>
                    </div>
                    <div className="flex justify-between">
                      <dt style={{ color: "var(--ink-secondary)" }}>Juez Editorial</dt>
                      <dd className="font-mono font-semibold">
                        {Number(activeJob.live_metrics?.judge_accepted ?? 0)}/
                        {Number(activeJob.live_metrics?.judge_evaluated ?? 0)} aprobados
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt style={{ color: "var(--ink-secondary)" }}>Transcripción local</dt>
                      <dd className="font-mono font-semibold" style={{ color: "var(--ok)" }}>
                        0.00
                      </dd>
                    </div>
                  </dl>
                </div>
              </div>

              {activeJob.warnings.length > 0 && (
                <div
                  className="rounded-lg border p-3.5 text-xs"
                  style={{ borderColor: "var(--warn)", backgroundColor: "var(--warn-soft)", color: "var(--ink-primary)" }}
                >
                  <div className="flex items-center gap-1.5 font-bold">
                    <AlertTriangle className="h-4 w-4" style={{ color: "var(--warn)" }} /> Avisos del motor
                  </div>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {activeJob.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeJob.status === "awaiting_topic_selection" && (
                <TopicSelectionPanel job={activeJob} onJobUpdated={onJobUpdated} onAnnounce={onAnnounce} />
              )}

              {activeJob.status === "awaiting_review" && (
                <section className="studio-card space-y-3 p-5" style={{ borderColor: "var(--warn)" }}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                        Listo en Bandeja de Revisión ({reviewDraft.filter((c) => c.enabled).length} activos)
                      </h3>
                      <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                        Completa imágenes, revisa escenas con semáforo o edita subtítulos en la nueva Bandeja de Revisión.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {onOpenReviewInbox && (
                        <button
                          type="button"
                          onClick={() => onOpenReviewInbox(activeJob.job_id)}
                          className="studio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold"
                        >
                          Ir a Bandeja de revisión
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingReview}
                        onClick={() => handleSaveReview(true)}
                        className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" /> Aprobar directo
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {false && activeJob.status === "awaiting_review" && (
                <section className="studio-card space-y-4 p-5" style={{ borderColor: "var(--warn)" }}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                        Revisión previa al renderizado ({reviewDraft.filter((c) => c.enabled).length} activos)
                      </h3>
                      <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                        Escucha el audio limpio, ajusta planos o corrige líneas de subtítulo antes de exportar.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingReview}
                        onClick={() => handleSaveReview(false)}
                        className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs"
                      >
                        <Save className="h-3.5 w-3.5" aria-hidden="true" /> Guardar borrador
                      </button>
                      <button
                        type="button"
                        disabled={savingReview}
                        onClick={() => handleSaveReview(true)}
                        className="studio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" /> Aprobar y Renderizar
                      </button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    {reviewDraft.map((clip, cIdx) => (
                      <div key={clip.id} className="studio-card-subtle space-y-3 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="flex cursor-pointer items-center gap-2 text-sm font-bold">
                            <input
                              type="checkbox"
                              checked={clip.enabled}
                              onChange={(e) =>
                                setReviewDraft((prev) =>
                                  prev.map((x, i) => (i === cIdx ? { ...x, enabled: e.target.checked } : x)),
                                )
                              }
                              className="h-4 w-4"
                            />
                            <span>{clip.metadata.titles[0] || clip.slug}</span>
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-semibold tabular-nums">
                              {clip.score}/100 · {clipTypeLabel(clip.clip_type)} ·{" "}
                              {formatDuration(clip.edl?.edited_duration || clip.estimated_post_cut_sec)}
                            </span>
                            <label className="flex cursor-pointer items-center gap-1">
                              <input
                                type="checkbox"
                                checked={Boolean(clip.intro_curtain_enabled)}
                                onChange={(e) =>
                                  setReviewDraft((prev) =>
                                    prev.map((x, i) =>
                                      i === cIdx ? { ...x, intro_curtain_enabled: e.target.checked } : x,
                                    ),
                                  )
                                }
                              />
                              Cortinilla
                            </label>
                            {Boolean(clip.intro_curtain_enabled) && (
                              <select
                                aria-label={`Modalidad cortinilla ${clip.id}`}
                                value={clip.intro_curtain_presentation || "tts_curtain"}
                                onChange={(e) =>
                                  setReviewDraft((prev) =>
                                    prev.map((x, i) =>
                                      i === cIdx
                                        ? {
                                            ...x,
                                            intro_curtain_presentation: e.target.value as
                                              | "tts_curtain"
                                              | "visual_banner_no_voice"
                                              | "visual_card_silent",
                                          }
                                        : x,
                                    ),
                                  )
                                }
                                className="studio-input px-1.5 py-0.5 text-[11px]"
                              >
                                <option value="tts_curtain">Voz IA (Opción A)</option>
                                <option value="visual_banner_no_voice">Rótulo visual sin voz</option>
                                <option value="visual_card_silent">Tarjeta breve sin voz</option>
                              </select>
                            )}
                            {clip.truncated_ending && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-bold"
                                style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
                              >
                                Final recortado por duración
                              </span>
                            )}
                            <label className="flex cursor-pointer items-center gap-1">
                              <input
                                type="checkbox"
                                checked={Boolean(clip.outro_curtain_enabled)}
                                onChange={(e) =>
                                  setReviewDraft((prev) =>
                                    prev.map((x, i) =>
                                      i === cIdx ? { ...x, outro_curtain_enabled: e.target.checked } : x,
                                    ),
                                  )
                                }
                              />
                              Cierre
                            </label>
                          </div>
                        </div>

                        {clip.preview_audio_path && (
                          <audio
                            controls
                            preload="metadata"
                            src={`/api/media/processing/${encodeURIComponent(activeJob.job_id)}/clips/${encodeURIComponent(clip.id)}/preview.mp3`}
                            className="w-full"
                          />
                        )}

                        {clip.visual_credits_audit && clip.visual_credits_audit.length > 0 && (
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--ok)" }}>
                              <ShieldCheck className="h-3.5 w-3.5" /> {clip.visual_credits_audit.length} planos auditados
                            </span>
                            <a
                              href={`/api/media/processing/${encodeURIComponent(activeJob.job_id)}/clips/${encodeURIComponent(clip.id)}/licencias.txt?download=1`}
                              className="inline-flex items-center gap-1 hover:underline"
                            >
                              <Download className="h-3 w-3" /> .licencias.txt
                            </a>
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                            {clip.storyboard?.shots.map((sh, sIdx) => (
                              <div key={sh.id} className="studio-card flex items-center justify-between gap-2 p-2">
                                <span className="font-mono text-[11px] tabular-nums">
                                  {sh.start.toFixed(1)}s–{sh.end.toFixed(1)}s
                                </span>
                                {sh.source_type !== "title_card" && sh.source_type !== "quote_card" && (
                                  <select
                                    aria-label={`Imagen plano ${sh.id}`}
                                    value={sh.custom_image_id || ""}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setReviewDraft((prev) =>
                                        prev.map((cl, i) => {
                                          if (i !== cIdx || !cl.storyboard) return cl;
                                          const nextShots = cl.storyboard.shots.map((s, j) =>
                                            j === sIdx
                                              ? {
                                                  ...s,
                                                  source_type: val ? ("custom_image" as const) : ("stock_video" as const),
                                                  custom_image_id: val || null,
                                                }
                                              : s,
                                          );
                                          return { ...cl, storyboard: { ...cl.storyboard, shots: nextShots } };
                                        }),
                                      );
                                    }}
                                    className="studio-input max-w-[14rem] px-2 py-1 text-[11px]"
                                  >
                                    <option value="">Stock ({sh.stock_query || "auto"})</option>
                                    {availableImages.map((im) => (
                                      <option key={im.id} value={im.id}>
                                        {im.title}
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            ))}
                          </div>
                          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
                            {clip.subtitle_lines.map((ln, lIdx) => (
                              <div key={ln.index} className="flex items-center gap-2">
                                <span className="w-12 shrink-0 font-mono text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
                                  {ln.start.toFixed(1)}s
                                </span>
                                <input
                                  type="text"
                                  value={ln.text}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setReviewDraft((prev) =>
                                      prev.map((cl, i) =>
                                        i === cIdx
                                          ? {
                                              ...cl,
                                              subtitle_lines: cl.subtitle_lines.map((line, j) =>
                                                j === lIdx ? { ...line, text: val } : line,
                                              ),
                                            }
                                          : cl,
                                      ),
                                    );
                                  }}
                                  className="studio-input w-full px-2 py-1 text-xs"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Compact Inline Console Preview (collapsible, closed by default) */}
              <details className="studio-card overflow-hidden">
                <summary
                  className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs"
                >
                  <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    ▸ Últimos eventos del trabajo ({activeJob.logs.filter((l) => !l.message.startsWith("[Latido]")).length})
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      openLogsFor(activeJob.profile_id, activeJob.job_id);
                    }}
                    className="font-semibold hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    Abrir consola completa
                  </button>
                </summary>
                <div
                  ref={inlineLogsRef}
                  className="max-h-52 overflow-y-auto border-t p-3.5 font-mono text-[11px] tabular-nums"
                  style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)", borderColor: "var(--border-subtle)" }}
                >
                  {activeJob.logs
                    .filter((l) => !l.message.startsWith("[Latido]"))
                    .slice(-60)
                    .map((log, i) => (
                      <div key={i} className="leading-relaxed">
                        <span style={{ color: "var(--console-muted)" }}>{log.ts.slice(11, 19)}</span>{" "}
                        <span>{log.message}</span>
                      </div>
                    ))}
                </div>
              </details>

              {/* Collapsible Project Logs */}
              <details className="studio-card overflow-hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs">
                  <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    ▸ Logs de este proyecto
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      openLogsFor(activeJob.profile_id, null);
                    }}
                    className="font-semibold hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    Abrir consola completa
                  </button>
                </summary>
                <div
                  className="max-h-52 overflow-y-auto border-t p-3.5 font-mono text-[11px] tabular-nums"
                  style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)", borderColor: "var(--border-subtle)" }}
                >
                  {jobs
                    .filter((j) => j.profile_id === activeJob.profile_id)
                    .flatMap((j) => (j.logs || []).slice(-15).map((l) => ({ ...l, ep: j.episode_name })))
                    .filter((l) => !l.message.startsWith("[Latido]"))
                    .slice(-50)
                    .map((log, i) => (
                      <div key={i} className="leading-relaxed">
                        <span style={{ color: "var(--console-muted)" }}>{log.ts.slice(11, 19)} [{log.ep}]</span>{" "}
                        <span>{log.message}</span>
                      </div>
                    ))}
                </div>
              </details>

              {/* Collapsible General Logs */}
              <details className="studio-card overflow-hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-2.5 text-xs">
                  <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    ▸ Logs generales
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.preventDefault();
                      openLogsFor(null, null);
                    }}
                    className="font-semibold hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    Abrir consola completa
                  </button>
                </summary>
                <div
                  className="max-h-52 overflow-y-auto border-t p-3.5 font-mono text-[11px] tabular-nums"
                  style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)", borderColor: "var(--border-subtle)" }}
                >
                  {jobs
                    .flatMap((j) => (j.logs || []).slice(-10).map((l) => ({ ...l, ep: j.episode_name })))
                    .filter((l) => !l.message.startsWith("[Latido]"))
                    .slice(-50)
                    .map((log, i) => (
                      <div key={i} className="leading-relaxed">
                        <span style={{ color: "var(--console-muted)" }}>{log.ts.slice(11, 19)} [{log.ep}]</span>{" "}
                        <span>{log.message}</span>
                      </div>
                    ))}
                </div>
              </details>
            </>
          )}
        </div>

        {/* Right 5 columns: 2-col Sorted Projects + Execution Queue below */}
        <aside className="space-y-4 lg:col-span-5" aria-label="Proyectos y cola de ejecución">
          {/* 2-col Project Cards */}
          <div className="grid grid-cols-2 gap-3">
            {sortedProfiles.map((prof) => {
              const profJobs = jobs.filter((j) => j.profile_id === prof.id);
              const running = profJobs.find((j) => j.status === "running");
              const focusJob =
                running ||
                profJobs.find((j) => j.status === "awaiting_review" || j.status === "awaiting_topic_selection") ||
                profJobs.find((j) => j.status === "queued") ||
                profJobs.find((j) => j.status === "paused" || j.status === "failed" || j.status === "cancelled") ||
                null;
              const cpu = telemetry?.per_profile_cpu[prof.id] ?? 0;
              const isSelected = !generalMode && activeJob?.profile_id === prof.id;

              return (
                <button
                  key={prof.id}
                  type="button"
                  onClick={() => {
                    if (focusJob) {
                      onSelectJob(focusJob.job_id);
                      setGeneralMode(false);
                    } else {
                      openLogsFor(prof.id, null);
                    }
                  }}
                  className="studio-card flex flex-col items-center justify-between gap-2 p-3 text-center transition"
                  style={{
                    borderColor: isSelected ? "var(--accent)" : "var(--border-subtle)",
                  }}
                >
                  <div className="w-full truncate text-xs font-bold" style={{ color: "var(--ink-primary)" }}>
                    {prof.name}
                  </div>
                  <CpuGauge value={cpu} size="md" active={Boolean(running)} />
                  <div className="w-full text-[11px]">
                    {running ? (
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate" style={{ color: "var(--ink-secondary)" }}>{running.episode_name}</span>
                        <span className="font-mono font-bold tabular-nums" style={{ color: "var(--accent)" }}>
                          {running.overall_progress_pct.toFixed(0)}%
                        </span>
                      </div>
                    ) : focusJob ? (
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate" style={{ color: "var(--ink-muted)" }}>{focusJob.episode_name}</span>
                        <span className="font-mono font-semibold tabular-nums" style={{ color: (STATUS_META[focusJob.status] || STATUS_META.queued).color }}>
                          {focusJob.overall_progress_pct.toFixed(0)}%
                        </span>
                      </div>
                    ) : (
                      <span style={{ color: "var(--ink-muted)" }}>—</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="studio-card p-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Cola de ejecución
              </h2>
              <span className="font-mono text-xs tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                {runningJobs.length} activos · {queuedJobs.length} esperando
              </span>
            </div>

            {/* Active now (collapsible, closed by default) */}
            <details className="space-y-2">
              <summary className="cursor-pointer list-none text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--ink-muted)" }}>
                ▸ En ejecución ({runningJobs.length})
              </summary>
              {runningJobs.length === 0 ? (
                <p className="pt-1 text-xs" style={{ color: "var(--ink-muted)" }}>Ningún episodio ejecutándose.</p>
              ) : (
                <div className="space-y-2 pt-1">
                  {runningJobs.map((j) => (
                    <button
                      key={j.job_id}
                      type="button"
                      onClick={() => onSelectJob(j.job_id)}
                      className="studio-card-subtle w-full p-3 text-left transition"
                      style={{
                        borderColor: activeJob?.job_id === j.job_id ? "var(--accent)" : "var(--border-subtle)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-bold" style={{ color: "var(--ink-primary)" }}>
                          {j.episode_name}
                        </span>
                        <span className="font-mono font-bold tabular-nums" style={{ color: "var(--accent)" }}>
                          {j.overall_progress_pct.toFixed(0)}%
                        </span>
                      </div>
                      <div className="mt-0.5 truncate text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                        {profileMap.get(j.profile_id)?.name || j.profile_id} · {j.active_step || j.current_phase}
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-sm" style={{ backgroundColor: "var(--bg-surface)" }}>
                        <div
                          className="h-full transition-all"
                          style={{ width: `${j.overall_progress_pct}%`, backgroundColor: "var(--accent)" }}
                        />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </details>

            {/* Queued pending (collapsible, closed by default) */}
            <details className="space-y-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
              <summary className="cursor-pointer list-none text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--ink-muted)" }}>
                ▸ En cola pendientes ({queuedJobs.length})
              </summary>
              {queuedJobs.length === 0 ? (
                <p className="pt-1 text-xs" style={{ color: "var(--ink-muted)" }}>No hay episodios pendientes en cola.</p>
              ) : (
                <div className="space-y-2 pt-1">
                  {queuedJobs.map((j, idx) => (
                    <div
                      key={j.job_id}
                      className="studio-card-subtle flex items-center justify-between gap-2 p-2.5 text-xs"
                    >
                      <button type="button" onClick={() => onSelectJob(j.job_id)} className="min-w-0 flex-1 text-left">
                        <div className="truncate font-semibold" style={{ color: "var(--ink-primary)" }}>
                          #{idx + 1} · {j.episode_name}
                        </div>
                        <div className="truncate text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                          {profileMap.get(j.profile_id)?.name || j.profile_id}
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Cancelar ${j.episode_name}`}
                        onClick={async () => onJobUpdated(await api.cancelJob(j.job_id))}
                        className="studio-btn-secondary p-1"
                        style={{ color: "var(--danger)" }}
                      >
                        <Square className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </details>

            {/* Awaiting user action */}
            {awaitingJobs.length > 0 && (
              <div className="space-y-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--warn)" }}>
                  Requieren tu decisión ({awaitingJobs.length})
                </div>
                {awaitingJobs.map((j) => (
                  <button
                    key={j.job_id}
                    type="button"
                    onClick={() => onSelectJob(j.job_id)}
                    className="studio-card-subtle w-full p-2.5 text-left text-xs"
                    style={{ borderColor: "var(--warn)" }}
                  >
                    <div className="truncate font-bold" style={{ color: "var(--ink-primary)" }}>
                      {j.episode_name}
                    </div>
                    <div className="text-[11px]" style={{ color: "var(--warn)" }}>
                      {STATUS_META[j.status]?.label}
                    </div>
                  </button>
                ))}
              </div>
            )}

            {/* Recent completed/stopped (collapsible, closed by default) */}
            {recentDoneJobs.length > 0 && (
              <details className="space-y-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                <summary className="cursor-pointer list-none text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--ink-muted)" }}>
                  ▸ Historial reciente ({recentDoneJobs.length})
                </summary>
                <div className="space-y-1.5 pt-1">
                  {recentDoneJobs.map((j) => {
                    const m = STATUS_META[j.status] || STATUS_META.completed;
                    return (
                      <button
                        key={j.job_id}
                        type="button"
                        onClick={() => onSelectJob(j.job_id)}
                        className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition hover:opacity-80"
                        style={{
                          backgroundColor:
                            activeJob?.job_id === j.job_id ? "var(--bg-subtle)" : "transparent",
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium" style={{ color: "var(--ink-primary)" }}>
                            {j.episode_name}
                          </div>
                          <div className="truncate text-[10px]" style={{ color: "var(--ink-muted)" }}>
                            {profileMap.get(j.profile_id)?.name || j.profile_id}
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] font-semibold" style={{ color: m.color }}>
                          {m.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </details>
            )}
          </div>
        </aside>
      </div>

      <LogsDialog
        open={logsDlgOpen}
        onClose={() => setLogsDlgOpen(false)}
        profiles={profiles}
        jobs={jobs}
        initialProfileId={logsScopeProfile}
        initialJobId={logsScopeJob}
      />
    </div>
  );
}
