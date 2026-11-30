import { useState } from "react";
import { BarChart3, SlidersHorizontal } from "lucide-react";
import { PerformanceCostsPage } from "./PerformanceCostsPage";
import { SettingsPage } from "./SettingsPage";
import type {
  CurrencyCode,
  JobState,
  PodcasterProfile,
  SystemStatus,
  TelemetrySnapshot,
  ThemeMode,
} from "../types";

interface CostsAndSettingsPageProps {
  profiles: PodcasterProfile[];
  jobs: JobState[];
  telemetry: TelemetrySnapshot | null;
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  currency: CurrencyCode;
  onCurrencyChange: (c: CurrencyCode) => void;
  systemStatus: SystemStatus | null;
  onInspectJob: (jobId: string) => void;
  onJobsRefresh: () => void;
  onAnnounce: (msg: string) => void;
}

export function CostsAndSettingsPage({
  profiles,
  jobs,
  telemetry,
  theme,
  onThemeChange,
  currency,
  onCurrencyChange,
  systemStatus,
  onInspectJob,
  onJobsRefresh,
  onAnnounce,
}: CostsAndSettingsPageProps) {
  const [subTab, setSubTab] = useState<"costs" | "settings">("costs");

  return (
    <div className="space-y-5">
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b pb-3"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2" role="tablist" aria-label="Gastos y ajustes">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "costs"}
            onClick={() => setSubTab("costs")}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-bold ${
              subTab === "costs" ? "studio-btn-primary" : "studio-btn-secondary"
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            Gastos y rendimiento
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "settings"}
            onClick={() => setSubTab("settings")}
            className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-bold ${
              subTab === "settings" ? "studio-btn-primary" : "studio-btn-secondary"
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" />
            Ajustes del sistema
          </button>
        </div>
      </div>

      {subTab === "costs" ? (
        <PerformanceCostsPage
          profiles={profiles}
          jobs={jobs}
          telemetry={telemetry}
          currency={currency}
          onCurrencyChange={onCurrencyChange}
          onInspectJob={onInspectJob}
          onJobsRefresh={onJobsRefresh}
          onAnnounce={onAnnounce}
        />
      ) : (
        <SettingsPage
          theme={theme}
          onThemeChange={onThemeChange}
          currency={currency}
          onCurrencyChange={onCurrencyChange}
          systemStatus={systemStatus}
          onProfilesRefresh={onJobsRefresh}
          onAnnounce={onAnnounce}
        />
      )}
    </div>
  );
}
