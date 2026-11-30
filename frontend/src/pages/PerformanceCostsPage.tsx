import { useEffect, useState } from "react";
import { AlertTriangle, Edit3, Pause, Play } from "lucide-react";
import { api, formatDuration } from "../api/client";
import {
  BarTrendChart,
  HorizontalBarChart,
  LiveCpuChart,
  ModelDonutChart,
} from "../components/StudioCharts";
import type {
  AnalyticsSummary,
  BudgetPeriod,
  CurrencyCode,
  JobState,
  PodcasterProfile,
  TelemetrySnapshot,
} from "../types";

interface PerformanceCostsPageProps {
  profiles: PodcasterProfile[];
  jobs?: JobState[];
  telemetry: TelemetrySnapshot | null;
  currency: CurrencyCode;
  onCurrencyChange: (c: CurrencyCode) => void;
  onInspectJob: (jobId: string) => void;
  onJobsRefresh?: () => void;
  onAnnounce?: (msg: string) => void;
}

function fmtMoney(val: number, cur: CurrencyCode): string {
  const sym = cur === "EUR" ? "€" : "$";
  if (val >= 10) return `${val.toFixed(2).replace(".", ",")} ${sym}`;
  if (val >= 0.1) return `${val.toFixed(3).replace(".", ",")} ${sym}`;
  return `${val.toFixed(4).replace(".", ",")} ${sym}`;
}

export function PerformanceCostsPage({
  profiles,
  jobs = [],
  telemetry,
  currency,
  onCurrencyChange,
  onInspectJob,
  onJobsRefresh,
  onAnnounce,
}: PerformanceCostsPageProps) {
  const [days, setDays] = useState<number>(30);
  const [profileFilter, setProfileFilter] = useState<string>("");
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetAmountInput, setBudgetAmountInput] = useState<number>(25);
  const [budgetPeriodInput, setBudgetPeriodInput] = useState<BudgetPeriod>("monthly");
  const [pauseConfirmMsg, setPauseConfirmMsg] = useState<string | null>(null);

  const loadSummary = () => {
    setLoading(true);
    api
      .getAnalyticsSummary(days, profileFilter || undefined)
      .then((res) => {
        setSummary(res);
        setBudgetAmountInput(res.budget_amount_eur ?? res.monthly_budget_eur ?? 25);
        setBudgetPeriodInput(res.budget_period ?? "monthly");
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadSummary();
  }, [days, profileFilter]);

  const activeJobsCount = jobs.filter((j) => j.status === "running" || j.status === "queued").length;
  const pausedJobsCount = jobs.filter((j) => j.status === "paused").length;

  const handlePauseAll = async (force = false) => {
    try {
      const res = await api.pauseAllJobs(force);
      if (res.requires_force) {
        setPauseConfirmMsg(
          res.message ||
            "No se puede pausar actualmente: peligro de perder todo el progreso de la fase actual.",
        );
        return;
      }
      setPauseConfirmMsg(null);
      onJobsRefresh?.();
      onAnnounce?.("Todos los trabajos activos han sido pausados.");
    } catch (err) {
      onAnnounce?.(err instanceof Error ? err.message : "Error al pausar trabajos.");
    }
  };

  const handleResumeAll = async () => {
    try {
      const res = await api.resumeAllJobs();
      onJobsRefresh?.();
      onAnnounce?.(`${res.count} trabajos reanudados.`);
    } catch (err) {
      onAnnounce?.(err instanceof Error ? err.message : "Error al reanudar trabajos.");
    }
  };

  const handleSaveBudget = async () => {
    try {
      await api.updateSettings({
        monthly_budget_eur: Math.max(0.01, Number(budgetAmountInput) || 25),
        budget_period: budgetPeriodInput,
      });
      setEditingBudget(false);
      loadSummary();
      onJobsRefresh?.();
      onAnnounce?.("Presupuesto actualizado.");
    } catch (err) {
      onAnnounce?.(err instanceof Error ? err.message : "No se pudo guardar el presupuesto.");
    }
  };

  const totalCost = summary ? (currency === "EUR" ? summary.totals.cost_eur : summary.totals.cost_usd) : 0;
  const perPodcast = summary ? (currency === "EUR" ? summary.rates.podcast.eur : summary.rates.podcast.usd) : 0;
  const perHour = summary ? (currency === "EUR" ? summary.rates.hour.eur : summary.rates.hour.usd) : 0;
  const avgProcSec =
    summary && summary.totals.jobs_count > 0
      ? (summary.totals.processing_hours_total * 3600) / summary.totals.jobs_count
      : 0;

  const budgetLimit = summary ? (summary.budget_amount_eur ?? summary.monthly_budget_eur ?? 25) : 25;
  const budgetSpend = summary ? (summary.budget_spend_eur ?? summary.month_spend_eur ?? 0) : 0;
  const budgetPct = budgetLimit > 0 ? Math.min(100, (budgetSpend / budgetLimit) * 100) : 0;
  const budgetPeriodLabel = (() => {
    const p = summary?.budget_period || "monthly";
    if (p === "daily") return "Presupuesto diario";
    if (p === "yearly") return "Presupuesto anual";
    if (p === "fixed") return "Presupuesto fijo";
    return "Presupuesto 30d";
  })();

  const profileNameMap = new Map(profiles.map((p) => [p.id, p.name]));

  return (
    <div className="space-y-6">
      {/* Header + Controls */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
            Rendimiento y Gastos
          </h1>
          <p className="mt-0.5 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Desglose completo de tiempo de proceso, gasto en modelos IA y carga de CPU.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {activeJobsCount > 0 && (
            <button
              type="button"
              onClick={() => handlePauseAll(false)}
              className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
            >
              <Pause className="h-3.5 w-3.5" /> Pausar todo ({activeJobsCount})
            </button>
          )}
          {pausedJobsCount > 0 && (
            <button
              type="button"
              onClick={handleResumeAll}
              className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
            >
              <Play className="h-3.5 w-3.5" /> Reanudar todo ({pausedJobsCount})
            </button>
          )}
          <div className="flex gap-1">
            {[
              [7, "7 días"],
              [30, "30 días"],
              [0, "Todo"],
            ].map(([d, lbl]) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(Number(d))}
                className={days === d ? "studio-btn-primary px-3 py-1.5" : "studio-btn-secondary px-3 py-1.5"}
              >
                {lbl}
              </button>
            ))}
          </div>

          <select
            aria-label="Filtrar analíticas por proyecto"
            value={profileFilter}
            onChange={(e) => setProfileFilter(e.target.value)}
            className="studio-input px-3 py-1.5"
          >
            <option value="">Todos los proyectos</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 rounded border p-0.5" style={{ borderColor: "var(--border-subtle)" }}>
            {(["EUR", "USD"] as CurrencyCode[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => onCurrencyChange(c)}
                className="rounded px-2 py-1 font-semibold"
                style={
                  currency === c
                    ? { backgroundColor: "var(--ink-primary)", color: "var(--bg-surface)" }
                    : { color: "var(--ink-secondary)" }
                }
              >
                {c}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <div className="studio-card p-4">
          <div className="text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>Gasto total</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
            {fmtMoney(totalCost, currency)}
          </div>
          <div className="mt-1 text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
            {summary?.totals.total_calls.toLocaleString() ?? 0} llamadas IA
          </div>
        </div>

        <div className="studio-card p-4">
          <div className="text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>Coste por podcast</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
            {fmtMoney(perPodcast, currency)}
          </div>
          <div className="mt-1 text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
            {summary?.totals.jobs_count ?? 0} episodios · {summary?.totals.clips_count ?? 0} vídeos
          </div>
        </div>

        <div className="studio-card p-4">
          <div className="text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>Coste / hora audio</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
            {fmtMoney(perHour, currency)}
          </div>
          <div className="mt-1 text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
            {summary?.totals.audio_hours_total.toFixed(1) ?? "0.0"} h analizadas
          </div>
        </div>

        <div className="studio-card p-4">
          <div className="text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>Tiempo medio / episodio</div>
          <div className="mt-1 font-mono text-2xl font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
            {formatDuration(avgProcSec)}
          </div>
          <div className="mt-1 text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
            CPU media {summary?.totals.avg_cpu_pct.toFixed(0) ?? 0}% · Pico {summary?.totals.peak_cpu_pct.toFixed(0) ?? 0}%
          </div>
        </div>

        <div className="studio-card p-4">
          <div className="flex items-center justify-between text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>
            <span>{budgetPeriodLabel}</span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono tabular-nums">{budgetPct.toFixed(0)}%</span>
              <button
                type="button"
                onClick={() => setEditingBudget((e) => !e)}
                title="Editar presupuesto"
                aria-label="Editar presupuesto"
                className="rounded p-0.5 hover:opacity-80"
                style={{ color: "var(--accent)" }}
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          {editingBudget ? (
            <div className="mt-2 space-y-2 text-xs">
              <div className="flex gap-1.5">
                <input
                  type="number"
                  min={0.01}
                  step={0.5}
                  value={budgetAmountInput}
                  onChange={(e) => setBudgetAmountInput(Number(e.target.value))}
                  className="studio-input w-20 px-2 py-1 font-mono text-xs tabular-nums"
                />
                <select
                  value={budgetPeriodInput}
                  onChange={(e) => setBudgetPeriodInput(e.target.value as BudgetPeriod)}
                  className="studio-input flex-1 px-2 py-1 text-xs"
                >
                  <option value="daily">Diario</option>
                  <option value="monthly">Mensual (30d)</option>
                  <option value="yearly">Anual</option>
                  <option value="fixed">Fijo total</option>
                </select>
              </div>
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => setEditingBudget(false)} className="studio-btn-secondary px-2 py-1 text-[11px]">
                  Cancelar
                </button>
                <button type="button" onClick={handleSaveBudget} className="studio-btn-primary px-2 py-1 text-[11px]">
                  Guardar
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mt-1 font-mono text-lg font-bold tabular-nums" style={{ color: "var(--ink-primary)" }}>
                {budgetSpend.toFixed(2).replace(".", ",")} / {budgetLimit.toFixed(0)} €
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-sm" style={{ backgroundColor: "var(--bg-subtle)" }}>
                <div
                  className="h-full transition-all"
                  style={{
                    width: `${budgetPct}%`,
                    backgroundColor: summary?.budget_exceeded || budgetPct >= 85 ? "var(--danger)" : "var(--accent)",
                  }}
                />
              </div>
              {summary?.budget_exceeded && (
                <div className="mt-1.5 flex items-center gap-1 text-[11px] font-bold" style={{ color: "var(--danger)" }}>
                  <AlertTriangle className="h-3 w-3" /> Presupuesto superado
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="studio-card p-5 lg:col-span-7">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Evolución diaria de gasto IA
            </h2>
            <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
              {loading ? "Actualizando..." : `${summary?.by_day.length ?? 0} días con actividad`}
            </span>
          </div>
          <BarTrendChart
            data={(summary?.by_day ?? []).map((d) => ({
              label: d.date.slice(5),
              value: currency === "EUR" ? d.cost_eur : d.cost_usd,
              secondary: `${d.jobs} episodios`,
            }))}
            valueFormatter={(v) => fmtMoney(v, currency)}
          />
        </section>

        <section className="studio-card p-5 lg:col-span-5">
          <h2 className="mb-4 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
            Distribución de gasto por modelo
          </h2>
          <ModelDonutChart
            slices={(summary?.by_model ?? []).map((m) => ({
              label: m.model,
              value: currency === "EUR" ? m.cost_eur : m.cost_usd,
            }))}
            valueFormatter={(v) => fmtMoney(v, currency)}
          />
        </section>

        <section className="studio-card p-5 lg:col-span-5">
          <h2 className="mb-4 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
            Tiempo medio por fase del proceso
          </h2>
          <HorizontalBarChart
            items={(summary?.by_phase ?? []).map((ph) => ({
              label: ph.label,
              value: ph.avg_sec,
              hint: `${ph.samples} muestras`,
            }))}
            valueFormatter={(v) => formatDuration(v)}
          />
        </section>

        <section className="studio-card p-5 lg:col-span-7">
          <div className="mb-4 grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <h2 className="mb-3 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Gasto por proyecto
              </h2>
              <HorizontalBarChart
                items={(summary?.by_profile ?? []).map((p) => ({
                  label: profileNameMap.get(p.profile_id) || p.profile_id,
                  value: currency === "EUR" ? p.cost_eur : p.cost_usd,
                  hint: `${p.jobs} ep.`,
                }))}
                valueFormatter={(v) => fmtMoney(v, currency)}
              />
            </div>
            <div>
              <h2 className="mb-3 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Carga reciente de CPU
              </h2>
              <LiveCpuChart history={telemetry?.history ?? []} height={140} />
            </div>
          </div>
        </section>
      </div>

      {/* Recent Productions Table (collapsible, closed by default) */}
      <details className="studio-card overflow-hidden">
        <summary className="cursor-pointer list-none px-5 py-3.5 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
          ▸ Histórico de ejecuciones ({summary?.recent_runs.length ?? 0})
        </summary>
        <div className="overflow-x-auto border-t" style={{ borderColor: "var(--border-subtle)" }}>
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr
                className="border-b text-[11px] uppercase tracking-wider"
                style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
              >
                <th className="px-4 py-2.5">Episodio</th>
                <th className="px-4 py-2.5">Proyecto</th>
                <th className="px-4 py-2.5">Audio</th>
                <th className="px-4 py-2.5">Tiempo proceso</th>
                <th className="px-4 py-2.5">Vídeos</th>
                <th className="px-4 py-2.5">Tokens</th>
                <th className="px-4 py-2.5 text-right">Coste</th>
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums" style={{ borderColor: "var(--border-subtle)" }}>
              {(summary?.recent_runs ?? []).map((r) => (
                <tr key={r.job_id} className="hover:opacity-85">
                  <td className="px-4 py-2.5 font-semibold" style={{ color: "var(--ink-primary)" }}>
                    <button
                      type="button"
                      onClick={() => onInspectJob(r.job_id)}
                      className="text-left hover:underline"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      {r.episode_name}
                    </button>
                  </td>
                  <td className="px-4 py-2.5" style={{ color: "var(--ink-secondary)" }}>
                    {profileNameMap.get(r.profile_id) || r.profile_id}
                  </td>
                  <td className="px-4 py-2.5 font-mono">{formatDuration(r.audio_duration_sec)}</td>
                  <td className="px-4 py-2.5 font-mono">{formatDuration(r.processing_sec)}</td>
                  <td className="px-4 py-2.5 font-mono">{r.clips_count}</td>
                  <td className="px-4 py-2.5 font-mono">{r.total_tokens.toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-right font-mono font-bold">
                    {fmtMoney(currency === "EUR" ? r.cost_eur : r.cost_usd, currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {pauseConfirmMsg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="studio-card w-full max-w-md space-y-4 p-6">
            <h3 className="text-base font-bold" style={{ color: "var(--danger)" }}>
              No se puede pausar actualmente
            </h3>
            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              {pauseConfirmMsg} Peligro de perder todo el progreso de la fase actual.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPauseConfirmMsg(null)}
                className="studio-btn-secondary px-3.5 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handlePauseAll(true)}
                className="studio-btn-primary px-3.5 py-2 text-xs font-semibold"
                style={{ backgroundColor: "var(--danger)" }}
              >
                Pausar de todos modos
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
