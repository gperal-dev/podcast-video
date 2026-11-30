import { useEffect, useMemo, useRef, useState } from "react";
import { Download, RefreshCw, X } from "lucide-react";
import { api } from "../api/client";
import type { GlobalLogEntry, JobState, PodcasterProfile } from "../types";

interface LogsDialogProps {
  open: boolean;
  onClose: () => void;
  profiles: PodcasterProfile[];
  jobs: JobState[];
  initialProfileId?: string | null;
  initialJobId?: string | null;
}

export function LogsDialog({
  open,
  onClose,
  profiles,
  jobs,
  initialProfileId = null,
  initialJobId = null,
}: LogsDialogProps) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const [scopeProfileId, setScopeProfileId] = useState<string>(initialProfileId || "all");
  const [scopeJobId, setScopeJobId] = useState<string>(initialJobId || "all");
  const [levelFilter, setLevelFilter] = useState<"all" | "info" | "warning" | "error" | "llm">("all");
  const [hideHeartbeat, setHideHeartbeat] = useState(true);
  const [search, setSearch] = useState("");
  const [events, setEvents] = useState<GlobalLogEntry[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setScopeProfileId(initialProfileId || "all");
      setScopeJobId(initialJobId || "all");
      if (dlgRef.current && !dlgRef.current.open) {
        dlgRef.current.showModal();
      }
    } else if (dlgRef.current?.open) {
      dlgRef.current.close();
    }
  }, [open, initialProfileId, initialJobId]);

  useEffect(() => {
    const dlg = dlgRef.current;
    if (!dlg || "closedBy" in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dlg.close();
    };
    dlg.addEventListener("pointerdown", onDown);
    dlg.addEventListener("pointerup", onUp);
    return () => {
      dlg.removeEventListener("pointerdown", onDown);
      dlg.removeEventListener("pointerup", onUp);
    };
  }, []);

  const loadLogs = async () => {
    setLoading(true);
    try {
      if (scopeJobId !== "all") {
        const res = await api.getJobLogs(scopeJobId);
        const jobMeta = jobs.find((j) => j.job_id === scopeJobId);
        const mapped: GlobalLogEntry[] = (res.events || []).map((ev) => ({
          job_id: scopeJobId,
          profile_id: jobMeta?.profile_id || "",
          episode_name: jobMeta?.episode_name || scopeJobId,
          ts: String(ev.ts || ""),
          level: String(ev.level || (ev.type === "llm_call" ? "info" : "info")),
          message: String(
            ev.message ||
              (ev.type === "llm_call"
                ? `LLM ${ev.model || ""}: ${ev.prompt_tokens || 0} in / ${ev.completion_tokens || 0} out ($${Number(ev.cost_usd || 0).toFixed(4)})`
                : JSON.stringify(ev)),
          ),
        }));
        setEvents(mapped);
      } else {
        const res = await api.getGlobalLogs(
          600,
          scopeProfileId !== "all" ? scopeProfileId : undefined,
        );
        setEvents(res.events || []);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      loadLogs().catch(() => {});
    }
  }, [open, scopeProfileId, scopeJobId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((ev) => {
      if (hideHeartbeat && ev.message.startsWith("[Latido]")) return false;
      if (levelFilter === "llm" && !ev.message.startsWith("LLM ")) return false;
      if (levelFilter === "warning" && ev.level !== "warning") return false;
      if (levelFilter === "error" && ev.level !== "error") return false;
      if (levelFilter === "info" && ev.level !== "info") return false;
      if (
        q &&
        !ev.message.toLowerCase().includes(q) &&
        !ev.episode_name.toLowerCase().includes(q) &&
        !ev.profile_id.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [events, hideHeartbeat, levelFilter, search]);

  const profileJobs = useMemo(
    () => (scopeProfileId === "all" ? jobs : jobs.filter((j) => j.profile_id === scopeProfileId)),
    [jobs, scopeProfileId],
  );

  const exportLogs = () => {
    const blob = new Blob([JSON.stringify(filtered, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `podcastforge_logs_${scopeProfileId}_${scopeJobId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog
      ref={dlgRef}
      aria-labelledby="logs-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={onClose}
    >
      {open && (
      <div
        className="flex max-h-[88vh] w-[min(94vw,68rem)] flex-col overflow-hidden rounded-[10px] border shadow-2xl"
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-3.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div>
            <h1 id="logs-dialog-title" className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
              Registro de Actividad y Diagnóstico
            </h1>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Consulta los eventos por proyecto individual o de forma general en todo el estudio.
            </p>
          </div>
          <button
            type="button"
            onClick={() => dlgRef.current?.close()}
            aria-label="Cerrar registros"
            autoFocus
            className="studio-btn-secondary p-1.5"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div
          className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-xs"
          style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
        >
          <select
            aria-label="Filtrar logs por proyecto"
            value={scopeProfileId}
            onChange={(e) => {
              setScopeProfileId(e.target.value);
              setScopeJobId("all");
            }}
            className="studio-input px-2.5 py-1.5 text-xs font-medium"
          >
            <option value="all">Todos los proyectos (General)</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar logs por episodio"
            value={scopeJobId}
            onChange={(e) => setScopeJobId(e.target.value)}
            className="studio-input max-w-xs px-2.5 py-1.5 text-xs font-medium"
          >
            <option value="all">Todos los episodios del ámbito</option>
            {profileJobs.map((j) => (
              <option key={j.job_id} value={j.job_id}>
                {j.episode_name} ({j.status})
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1">
            {(
              [
                ["all", "Todos"],
                ["llm", "IA / LLM"],
                ["warning", "Avisos"],
                ["error", "Errores"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setLevelFilter(k)}
                className={
                  levelFilter === k
                    ? "studio-btn-primary px-2.5 py-1 text-xs"
                    : "studio-btn-secondary px-2.5 py-1 text-xs"
                }
              >
                {lbl}
              </button>
            ))}
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 px-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
            <input
              type="checkbox"
              checked={hideHeartbeat}
              onChange={(e) => setHideHeartbeat(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            Ocultar latidos
          </label>

          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar texto..."
            aria-label="Buscar en los logs"
            className="studio-input ml-auto w-44 px-2.5 py-1 text-xs"
          />

          <button type="button" onClick={loadLogs} className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Actualizar
          </button>
          <button type="button" onClick={exportLogs} className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs">
            <Download className="h-3.5 w-3.5" aria-hidden="true" /> Exportar JSON
          </button>
        </div>

        <div
          className="flex-1 overflow-y-auto p-4 font-mono text-xs tabular-nums"
          style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)" }}
        >
          {loading ? (
            <div className="py-10 text-center" style={{ color: "var(--console-muted)" }}>
              Cargando registros...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center" style={{ color: "var(--console-muted)" }}>
              No hay entradas para los filtros actuales.
            </div>
          ) : (
            <div className="space-y-1">
              {filtered.map((ev, idx) => (
                <div
                  key={`${ev.job_id}-${idx}`}
                  className="leading-relaxed"
                  style={{
                    color:
                      ev.level === "error"
                        ? "#f87171"
                        : ev.level === "warning"
                          ? "#fbbf24"
                          : ev.message.startsWith("LLM ")
                            ? "#4ade80"
                            : "var(--console-ink)",
                  }}
                >
                  <span style={{ color: "var(--console-muted)" }}>{ev.ts.slice(11, 19)}</span>{" "}
                  <span style={{ color: "#93c5fd" }}>[{ev.profile_id || "studio"}]</span>{" "}
                  <span style={{ color: "var(--console-muted)" }}>({ev.episode_name})</span>{" "}
                  <span>{ev.message}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      )}
    </dialog>
  );
}
