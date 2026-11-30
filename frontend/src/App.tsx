import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, CheckSquare, FolderKanban, Mic2, Moon, SlidersHorizontal, Sun } from "lucide-react";
import { api } from "./api/client";
import { CpuGauge } from "./components/CpuGauge";
import { CostsAndSettingsPage } from "./pages/CostsAndSettingsPage";
import { DashboardPage } from "./pages/DashboardPage";
import { MonitorPage } from "./pages/MonitorPage";
import { ReviewInboxPage } from "./pages/ReviewInboxPage";
import type {
  AnalyticsSummary,
  CurrencyCode,
  JobState,
  PodcasterProfile,
  ProjectWatcherStatus,
  SystemStatus,
  TelemetrySnapshot,
  ThemeMode,
} from "./types";

type Section = "projects" | "review_inbox" | "activity" | "costs_settings";

export function App() {
  const [section, setSection] = useState<Section>("projects");
  const [profiles, setProfiles] = useState<PodcasterProfile[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobState[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [watchers, setWatchers] = useState<Record<string, ProjectWatcherStatus>>({});
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      return localStorage.getItem("pf_theme") === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  const [currency, setCurrency] = useState<CurrencyCode>(() => {
    try {
      return localStorage.getItem("pf_currency") === "USD" ? "USD" : "EUR";
    } catch {
      return "EUR";
    }
  });
  const [toast, setToast] = useState<string>("");

  const announce = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 3500);
  }, []);

  const handleThemeChange = (next: ThemeMode) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("pf_theme", next);
    } catch {
      /* ignore */
    }
  };

  const handleCurrencyChange = (next: CurrencyCode) => {
    setCurrency(next);
    try {
      localStorage.setItem("pf_currency", next);
    } catch {
      /* ignore */
    }
  };

  const refreshCore = useCallback(() => {
    Promise.all([
      api.listProfiles(),
      api.listJobs(),
      api.listWatchers(),
      api.getSystemStatus(),
      api.getTelemetry(),
      api.getAnalyticsSummary(30),
    ])
      .then(([pList, jList, wMap, sys, tel, ana]) => {
        setProfiles(pList);
        setJobs(jList);
        if (jList[0] && !selectedJobId) setSelectedJobId(jList[0].job_id);
        setWatchers(wMap);
        setSystemStatus(sys);
        setTelemetry(tel);
        setAnalytics(ana);
      })
      .catch(() => {});
  }, [selectedJobId]);

  useEffect(() => {
    refreshCore();
  }, []);

  // Poll live CPU telemetry and job queue status while tab is visible
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      api.getTelemetry().then(setTelemetry).catch(() => {});
      api.listJobs().then(setJobs).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, []);

  const handleJobsCreated = (newJobs: JobState[]) => {
    setJobs((prev) => {
      const ids = new Set(newJobs.map((n) => n.job_id));
      return [...newJobs, ...prev.filter((j) => !ids.has(j.job_id))];
    });
    if (newJobs[0]) setSelectedJobId(newJobs[0].job_id);
  };

  const handleJobUpdated = (job: JobState) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.job_id === job.job_id);
      if (idx === -1) return [job, ...prev];
      const next = [...prev];
      next[idx] = job;
      return next;
    });
  };

  const handleWatcherUpdated = (profileId: string, status: ProjectWatcherStatus) => {
    setWatchers((prev) => ({ ...prev, [profileId]: status }));
  };

  const activeCount = jobs.filter(
    (j) =>
      j.status === "running" ||
      j.status === "queued" ||
      j.status === "awaiting_topic_selection",
  ).length;

  const reviewVideosCount = jobs
    .filter((j) => j.status === "awaiting_review")
    .reduce((acc, j) => acc + Math.max(1, j.clips.filter((c) => c.enabled).length), 0);

  const navItems: { id: Section; label: string; icon: typeof FolderKanban; count?: number }[] = [
    { id: "projects", label: "Proyectos", icon: FolderKanban },
    { id: "review_inbox", label: "Bandeja de revisión", icon: CheckSquare, count: reviewVideosCount || undefined },
    { id: "activity", label: "Actividad", icon: Activity, count: activeCount || undefined },
    { id: "costs_settings", label: "Gastos y ajustes", icon: SlidersHorizontal },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden lg:flex-row">
      {/* Sober technical sidebar with the 4 requested sections */}
      <aside
        className="relative z-20 flex w-full shrink-0 flex-col border-b lg:h-screen lg:w-60 lg:overflow-y-auto lg:border-r lg:border-b-0"
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}
      >
        <div
          className="flex items-center gap-3 border-b px-5 py-4"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div
            className="flex h-9 w-9 items-center justify-center rounded-lg"
            style={{ backgroundColor: "var(--ink-primary)", color: "var(--bg-surface)" }}
          >
            <Mic2 className="h-4 w-4" aria-hidden="true" />
          </div>
          <div className="text-sm font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
            Automatizar.ai
          </div>
        </div>

        <nav aria-label="Navegación principal" className="flex gap-1 overflow-x-auto p-3 lg:flex-col">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setSection(item.id);
                  if (item.id === "projects") setActiveProjectId(null);
                }}
                className="flex items-center justify-between gap-2.5 rounded-lg px-3 py-2 text-sm whitespace-nowrap transition"
                style={{
                  backgroundColor: active ? "var(--bg-subtle)" : "transparent",
                  color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
                  fontWeight: active ? 600 : 500,
                  borderLeft: active ? "3px solid var(--accent)" : "3px solid transparent",
                }}
              >
                <span className="flex items-center gap-2.5">
                  <Icon
                    className="h-4 w-4 shrink-0"
                    style={{ color: active ? "var(--accent)" : "var(--ink-muted)" }}
                    aria-hidden="true"
                  />
                  {item.label}
                </span>
                {item.count !== undefined && (
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums"
                    style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div
          className="mt-auto hidden flex-col items-center gap-4 border-t px-5 py-4 lg:flex"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {/* Light / Dark switch above CPU */}
          <button
            type="button"
            role="switch"
            aria-checked={theme === "dark"}
            aria-label={theme === "dark" ? "Modo oscuro activado" : "Modo claro activado"}
            onClick={() => handleThemeChange(theme === "dark" ? "light" : "dark")}
            className="flex items-center gap-2.5 rounded-full border px-3 py-1.5 transition"
            style={{
              borderColor: "var(--border-subtle)",
              backgroundColor: "var(--bg-subtle)",
              color: "var(--ink-primary)",
            }}
          >
            <Sun className="h-3.5 w-3.5" style={{ opacity: theme === "light" ? 1 : 0.45 }} />
            <span
              className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors"
              style={{ backgroundColor: theme === "dark" ? "var(--accent)" : "var(--border-strong)" }}
            >
              <span
                className="inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform"
                style={{ transform: theme === "dark" ? "translateX(18px)" : "translateX(3px)" }}
              />
            </span>
            <Moon className="h-3.5 w-3.5" style={{ opacity: theme === "dark" ? 1 : 0.45 }} />
          </button>

          {telemetry && (
            <CpuGauge
              value={telemetry.system_cpu_pct}
              size="md"
              active={(telemetry.queue.running ?? 0) > 0}
            />
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-7">
        <div className="mx-auto max-w-7xl space-y-5">
          {analytics?.budget_exceeded && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm font-semibold"
              style={{
                borderColor: "var(--danger)",
                backgroundColor: "var(--danger-soft)",
                color: "var(--danger)",
              }}
            >
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                Presupuesto superado ({(analytics.budget_spend_eur ?? 0).toFixed(2).replace(".", ",")} € / {(analytics.budget_amount_eur ?? analytics.monthly_budget_eur).toFixed(2).replace(".", ",")} €). Nuevas ejecuciones bloqueadas hasta ampliar el presupuesto.
              </span>
              <button
                type="button"
                onClick={() => setSection("costs_settings")}
                className="rounded px-3 py-1 text-xs font-bold underline"
              >
                Editar presupuesto
              </button>
            </div>
          )}
          {section === "projects" && (
            <DashboardPage
              profiles={profiles}
              jobs={jobs}
              watchers={watchers}
              telemetry={telemetry}
              analytics={analytics}
              systemStatus={systemStatus}
              currency={currency}
              onCurrencyChange={handleCurrencyChange}
              activeProjectId={activeProjectId}
              onOpenProject={setActiveProjectId}
              onOpenMonitor={(jobId) => {
                setSelectedJobId(jobId);
                setSection("activity");
              }}
              onProfilesChanged={setProfiles}
              onJobsCreated={handleJobsCreated}
              onJobUpdated={handleJobUpdated}
              onWatcherUpdated={handleWatcherUpdated}
              onAnnounce={announce}
            />
          )}

          {section === "review_inbox" && (
            <ReviewInboxPage
              profiles={profiles}
              jobs={jobs}
              initialJobId={selectedJobId}
              onJobUpdated={handleJobUpdated}
              onJobsRefresh={refreshCore}
              onOpenActivity={(jobId) => {
                setSelectedJobId(jobId);
                setSection("activity");
              }}
              onAnnounce={announce}
            />
          )}

          {section === "activity" && (
            <MonitorPage
              profiles={profiles}
              jobs={jobs}
              telemetry={telemetry}
              selectedJobId={selectedJobId}
              currency={currency}
              onSelectJob={setSelectedJobId}
              onJobUpdated={handleJobUpdated}
              onOpenProjectVideos={(profileId) => {
                setActiveProjectId(profileId);
                setSection("projects");
              }}
              onOpenReviewInbox={(jobId) => {
                setSelectedJobId(jobId);
                setSection("review_inbox");
              }}
              onAnnounce={announce}
            />
          )}

          {section === "costs_settings" && (
            <CostsAndSettingsPage
              profiles={profiles}
              jobs={jobs}
              telemetry={telemetry}
              theme={theme}
              onThemeChange={handleThemeChange}
              currency={currency}
              onCurrencyChange={handleCurrencyChange}
              systemStatus={systemStatus}
              onInspectJob={(jobId) => {
                setSelectedJobId(jobId);
                setSection("activity");
              }}
              onJobsRefresh={refreshCore}
              onAnnounce={announce}
            />
          )}
        </div>
      </main>

      {/* Centralized polite live region */}
      <div
        role="status"
        aria-live="polite"
        className={`fixed right-5 bottom-5 z-50 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-lg transition ${
          toast ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        style={{
          backgroundColor: "var(--ink-primary)",
          color: "var(--bg-surface)",
          borderColor: "var(--border-strong)",
        }}
      >
        {toast}
      </div>
    </div>
  );
}

export default App;
