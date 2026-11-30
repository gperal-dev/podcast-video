import { useMemo, useState, type DragEvent } from "react";
import {
  ArrowLeft,
  Camera,
  Edit3,
  Film,
  Folder,
  FolderPlus,
  Mic2,
  Pause,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { api } from "../api/client";
import { CpuGauge } from "../components/CpuGauge";
import { ProjectCreateModal } from "../components/ProjectCreateModal";
import { ProjectWorkspaceView } from "../components/ProjectWorkspaceView";
import type {
  AnalyticsSummary,
  CurrencyCode,
  JobState,
  PodcasterProfile,
  ProjectType,
  ProjectWatcherStatus,
  SystemStatus,
  TelemetrySnapshot,
} from "../types";

interface DashboardPageProps {
  profiles: PodcasterProfile[];
  jobs: JobState[];
  watchers: Record<string, ProjectWatcherStatus>;
  telemetry: TelemetrySnapshot | null;
  analytics: AnalyticsSummary | null;
  systemStatus: SystemStatus | null;
  currency: CurrencyCode;
  onCurrencyChange: (c: CurrencyCode) => void;
  activeProjectId: string | null;
  onOpenProject: (id: string | null) => void;
  onOpenMonitor: (jobId: string) => void;
  onProfilesChanged: (profiles: PodcasterProfile[]) => void;
  onJobsCreated: (jobs: JobState[]) => void;
  onJobUpdated?: (job: JobState) => void;
  onWatcherUpdated: (profileId: string, status: ProjectWatcherStatus) => void;
  onAnnounce: (msg: string) => void;
}

interface FolderMeta {
  name: string;
  color: string;
}

const FOLDER_COLORS = ["#2563EB", "#16A34A", "#D97706", "#9333EA", "#E11D48", "#0D9488", "#475569"];

const LIGHT_PALETTES: { bg: string; pattern: string }[] = [
  { bg: "#E0F2FE", pattern: "#0284C7" },
  { bg: "#DCFCE7", pattern: "#16A34A" },
  { bg: "#FEF3C7", pattern: "#D97706" },
  { bg: "#F3E8FF", pattern: "#9333EA" },
  { bg: "#FFE4E6", pattern: "#E11D48" },
  { bg: "#E0E7FF", pattern: "#4F46E5" },
  { bg: "#CCFBF1", pattern: "#0D9488" },
  { bg: "#FFEDD5", pattern: "#EA580C" },
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function CardPattern({ seed }: { seed: string }) {
  const h = hashString(seed);
  const palette = LIGHT_PALETTES[h % LIGHT_PALETTES.length];
  const patternKind = h % 4;
  const patId = `pat_${seed.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: palette.bg }}
    >
      <svg className="h-full w-full" xmlns="http://www.w3.org/2000/svg">
        <defs>
          {patternKind === 0 && (
            <pattern id={patId} width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="6" cy="6" r="2.5" fill={palette.pattern} fillOpacity="0.22" />
              <circle cx="18" cy="18" r="2.5" fill={palette.pattern} fillOpacity="0.22" />
            </pattern>
          )}
          {patternKind === 1 && (
            <pattern
              id={patId}
              width="20"
              height="20"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(35)"
            >
              <line x1="0" y1="0" x2="0" y2="20" stroke={palette.pattern} strokeOpacity="0.2" strokeWidth="4" />
            </pattern>
          )}
          {patternKind === 2 && (
            <pattern id={patId} width="28" height="28" patternUnits="userSpaceOnUse">
              <path
                d="M 28 0 L 0 0 0 28"
                fill="none"
                stroke={palette.pattern}
                strokeOpacity="0.18"
                strokeWidth="2"
              />
            </pattern>
          )}
          {patternKind === 3 && (
            <pattern id={patId} width="32" height="32" patternUnits="userSpaceOnUse">
              <polygon
                points="16,4 28,26 4,26"
                fill="none"
                stroke={palette.pattern}
                strokeOpacity="0.2"
                strokeWidth="2"
              />
            </pattern>
          )}
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patId})`} />
      </svg>
    </div>
  );
}

export function DashboardPage({
  profiles,
  jobs,
  watchers,
  telemetry,
  activeProjectId,
  onOpenProject,
  onOpenMonitor,
  onProfilesChanged,
  onJobsCreated,
  onJobUpdated,
  onWatcherUpdated,
  onAnnounce,
}: DashboardPageProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | ProjectType>("all");
  const [foldersMeta, setFoldersMeta] = useState<FolderMeta[]>(() => {
    try {
      const raw = localStorage.getItem("aa_folders_meta");
      const parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* ignore */
    }
    return [];
  });
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0]);
  const [editingFolder, setEditingFolder] = useState<{ oldName: string; name: string; color: string } | null>(null);
  const [openFolderName, setOpenFolderName] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const [draggingProfileId, setDraggingProfileId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<PodcasterProfile | null>(null);
  const [deletingProject, setDeletingProject] = useState<PodcasterProfile | null>(null);
  const [pauseConfirmJob, setPauseConfirmJob] = useState<{ jobId: string; message: string } | null>(null);

  const persistFoldersMeta = (next: FolderMeta[]) => {
    setFoldersMeta(next);
    try {
      localStorage.setItem("aa_folders_meta", JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const openedProject = useMemo(
    () => profiles.find((p) => p.id === activeProjectId) || null,
    [profiles, activeProjectId],
  );

  // Filter profiles by search query and project type (kept above conditional return for hook order)
  const qNorm = searchQuery.trim().toLowerCase();
  const filteredProfiles = useMemo(
    () =>
      profiles.filter((p) => {
        const pType: ProjectType = p.project_type || "podcast_repurposing";
        if (typeFilter !== "all" && pType !== typeFilter) return false;
        if (qNorm) {
          const hay = `${p.name} ${p.podcast_name} ${p.folder_group || ""}`.toLowerCase();
          if (!hay.includes(qNorm)) return false;
        }
        return true;
      }),
    [profiles, typeFilter, qNorm],
  );

  const handleProjectSaved = (saved: PodcasterProfile, isNew: boolean) => {
    if (isNew) {
      onProfilesChanged([...profiles.filter((p) => p.id !== saved.id), saved]);
    } else {
      onProfilesChanged(profiles.map((p) => (p.id === saved.id ? saved : p)));
    }
  };

  const handleCreateFolder = () => {
    const clean = newFolderName.trim();
    if (!clean) return;
    if (!foldersMeta.some((f) => f.name.toLowerCase() === clean.toLowerCase())) {
      persistFoldersMeta([...foldersMeta, { name: clean, color: newFolderColor }]);
    }
    setNewFolderName("");
    setNewFolderOpen(false);
    onAnnounce(`Carpeta «${clean}» creada.`);
  };

  const handleSaveFolderEdit = async () => {
    if (!editingFolder) return;
    const cleanNew = editingFolder.name.trim();
    if (!cleanNew) return;
    const { oldName, color } = editingFolder;

    const exists = foldersMeta.some((f) => f.name === oldName);
    const nextMeta = exists
      ? foldersMeta.map((f) => (f.name === oldName ? { name: cleanNew, color } : f))
      : [...foldersMeta, { name: cleanNew, color }];
    persistFoldersMeta(nextMeta);

    if (cleanNew !== oldName) {
      const affected = profiles.filter((p) => p.folder_group === oldName);
      const updatedList = await Promise.all(
        affected.map((p) => api.updateProfile(p.id, { ...p, folder_group: cleanNew })),
      );
      const mapUpd = new Map(updatedList.map((u) => [u.id, u]));
      onProfilesChanged(profiles.map((p) => mapUpd.get(p.id) || p));
      if (openFolderName === oldName) setOpenFolderName(cleanNew);
    }
    setEditingFolder(null);
    onAnnounce(`Carpeta «${cleanNew}» actualizada.`);
  };

  const handleDeleteFolder = async (folderName: string) => {
    persistFoldersMeta(foldersMeta.filter((f) => f.name !== folderName));
    const affected = profiles.filter((p) => p.folder_group === folderName);
    if (affected.length > 0) {
      const updatedList = await Promise.all(
        affected.map((p) => api.updateProfile(p.id, { ...p, folder_group: null })),
      );
      const mapUpd = new Map(updatedList.map((u) => [u.id, u]));
      onProfilesChanged(profiles.map((p) => mapUpd.get(p.id) || p));
    }
    if (openFolderName === folderName) setOpenFolderName(null);
    onAnnounce(`Carpeta «${folderName}» eliminada.`);
  };

  const handleMoveProjectToFolder = async (profileId: string, folderName: string | null) => {
    const prof = profiles.find((p) => p.id === profileId);
    if (!prof || (prof.folder_group || null) === folderName) return;
    try {
      const updated = await api.updateProfile(prof.id, {
        ...prof,
        folder_group: folderName || null,
      });
      onProfilesChanged(profiles.map((p) => (p.id === updated.id ? updated : p)));
      onAnnounce(folderName ? `«${prof.name}» movido a «${folderName}».` : `«${prof.name}» sacado al Dashboard.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo mover el proyecto.");
    }
  };

  const handleCoverUpload = async (profileId: string, file: File | undefined) => {
    if (!file) return;
    try {
      const updated = await api.uploadProfileCover(profileId, file);
      onProfilesChanged(profiles.map((p) => (p.id === updated.id ? updated : p)));
      onAnnounce("Imagen de portada actualizada.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo subir la portada.");
    }
  };

  const handleDeleteProject = async (prof: PodcasterProfile) => {
    try {
      const res = await api.deleteProfile(prof.id);
      onProfilesChanged(profiles.filter((p) => p.id !== prof.id));
      setDeletingProject(null);
      if (res.archived) {
        onAnnounce(`Proyecto «${prof.name}» archivado en Ajustes → Restaurar proyectos.`);
      } else {
        onAnnounce(`Proyecto «${prof.name}» eliminado.`);
      }
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo borrar el proyecto.");
    }
  };

  const handlePauseFromCard = async (jobId: string, force = false) => {
    try {
      const res = await api.pauseJob(jobId, force);
      if (res.requires_force) {
        setPauseConfirmJob({
          jobId,
          message:
            res.message ||
            "No se puede pausar actualmente: peligro de perder todo el progreso de la fase actual.",
        });
        return;
      }
      setPauseConfirmJob(null);
      if (res.job && onJobUpdated) {
        onJobUpdated(res.job);
      }
      onAnnounce("Trabajo pausado. Se guardó el progreso hasta el último checkpoint.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo pausar el trabajo.");
    }
  };

  if (openedProject) {
    return (
      <>
        <ProjectWorkspaceView
          profile={openedProject}
          jobs={jobs}
          watcher={watchers[openedProject.id]}
          cpuPct={telemetry?.per_profile_cpu[openedProject.id] ?? 0}
          onBack={() => onOpenProject(null)}
          onOpenConfig={() => {
            setEditingProfile(openedProject);
            setModalOpen(true);
          }}
          onOpenMonitor={onOpenMonitor}
          onJobsCreated={onJobsCreated}
          onProfileUpdated={(updated) =>
            onProfilesChanged(profiles.map((p) => (p.id === updated.id ? updated : p)))
          }
          onWatcherUpdated={onWatcherUpdated}
          onAnnounce={onAnnounce}
        />

        <ProjectCreateModal
          open={modalOpen}
          editingProfile={editingProfile}
          templateProfile={profiles[0]}
          onClose={() => setModalOpen(false)}
          onSaved={handleProjectSaved}
          onAnnounce={onAnnounce}
        />
      </>
    );
  }

  // Combine folders from localStorage + any folder_group on filtered profiles
  const folderColorMap = new Map<string, string>(foldersMeta.map((f) => [f.name, f.color]));
  const folderProjectsMap = new Map<string, PodcasterProfile[]>();
  if (!qNorm && typeFilter === "all") {
    for (const f of foldersMeta) {
      folderProjectsMap.set(f.name, []);
    }
  }
  const looseProfiles: PodcasterProfile[] = [];
  for (const p of filteredProfiles) {
    const fg = p.folder_group?.trim();
    if (fg && !qNorm && typeFilter === "all") {
      const arr = folderProjectsMap.get(fg) || [];
      arr.push(p);
      folderProjectsMap.set(fg, arr);
      if (!folderColorMap.has(fg)) folderColorMap.set(fg, FOLDER_COLORS[0]);
    } else {
      looseProfiles.push(p);
    }
  }
  const folderNames = Array.from(folderProjectsMap.keys()).sort((a, b) => a.localeCompare(b));

  const renderProjectCard = (prof: PodcasterProfile) => {
    const profJobs = jobs.filter((j) => j.profile_id === prof.id);
    const runningJob = profJobs.find((j) => j.status === "running");
    const watcherState = watchers[prof.id];
    const isListening = Boolean(watcherState?.running && !runningJob);
    const isActive = Boolean(runningJob);
    const profCpu = telemetry?.per_profile_cpu[prof.id] ?? 0;
    const isContentCreation = prof.project_type === "content_creation";
    const isReviewPolicy = prof.render_policy === "pause_for_review" || prof.image_source_mode === "manual";

    const circleColor = isActive ? "#16A34A" : isListening ? "#EAB308" : "#9CA3AF";
    const coverUrl = prof.cover_image
      ? `/api/profiles/${encodeURIComponent(prof.id)}/images/${encodeURIComponent(prof.cover_image)}`
      : null;

    return (
      <article
        key={prof.id}
        draggable
        onDragStart={(e: DragEvent<HTMLElement>) => {
          e.dataTransfer.setData("text/plain", prof.id);
          setDraggingProfileId(prof.id);
        }}
        onDragEnd={() => {
          setDraggingProfileId(null);
          setDragOverTarget(null);
        }}
        onClick={() => onOpenProject(prof.id)}
        className="studio-card group relative flex cursor-pointer flex-col justify-between overflow-hidden p-4 transition hover:shadow-md"
      >
        <div>
          {/* Top Visual Box + Status Circle */}
          <div
            className="relative h-36 w-full overflow-hidden rounded-lg border"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            {coverUrl ? (
              <img src={coverUrl} alt={prof.name} className="h-full w-full object-cover" />
            ) : (
              <CardPattern seed={prof.id + prof.name} />
            )}

            <span
              className="absolute top-2.5 right-2.5 h-3.5 w-3.5 rounded-full border-2 border-white shadow-sm"
              style={{ backgroundColor: circleColor }}
              title={isActive ? "Creando vídeo" : isListening ? "Escuchando carpeta" : "Inactivo"}
            />

            {/* Cover upload + delete buttons */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-2 bottom-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100"
            >
              <label
                className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold shadow-sm"
                style={{ backgroundColor: "rgba(15, 23, 42, 0.72)", color: "#FFFFFF" }}
                title="Cambiar imagen de portada"
              >
                <Camera className="h-3 w-3" />
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp"
                  className="hidden"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => handleCoverUpload(prof.id, e.target.files?.[0])}
                />
              </label>
              {profiles.length > 1 && (
                <button
                  type="button"
                  title="Borrar proyecto"
                  onClick={() => setDeletingProject(prof)}
                  className="rounded-md p-1.5 text-white shadow-sm"
                  style={{ backgroundColor: "rgba(220, 38, 38, 0.85)" }}
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          <h3
            className="mt-3 truncate text-lg font-bold tracking-tight"
            style={{ color: "var(--ink-primary)" }}
          >
            {prof.name}
          </h3>
          <p className="truncate text-xs" style={{ color: "var(--ink-muted)" }}>
            {prof.podcast_name}
          </p>

          {isActive && runningJob && (
            <div className="mt-2.5">
              <div
                className="h-3 w-full overflow-hidden rounded-full border"
                style={{ backgroundColor: "var(--bg-subtle)", borderColor: "var(--border-subtle)" }}
              >
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(4, Math.min(100, runningJob.overall_progress_pct))}%`,
                    backgroundColor: "#16A34A",
                  }}
                />
              </div>
            </div>
          )}

          {isListening && (
            <div className="mt-2.5">
              <div
                className="relative flex h-5 w-full items-center justify-center overflow-hidden rounded-full border text-[11px] font-semibold"
                style={{
                  backgroundColor: "rgba(234, 179, 8, 0.14)",
                  borderColor: "rgba(234, 179, 8, 0.45)",
                  color: "#A16207",
                }}
              >
                <span className="animate-pulse">Esperando...</span>
              </div>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-bold"
              style={{
                backgroundColor: isContentCreation ? "var(--info-soft)" : "var(--accent-soft)",
                color: isContentCreation ? "var(--info)" : "var(--accent)",
              }}
            >
              {isContentCreation ? <Film className="h-3 w-3" /> : <Mic2 className="h-3 w-3" />}
              {isContentCreation ? "Creación de contenido" : "Reutilización de podcast"}
            </span>
            <span
              className="rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
            >
              {isReviewPolicy ? "Revisión" : "Piloto auto"}
            </span>
            {isActive && runningJob && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlePauseFromCard(runningJob.job_id, false);
                }}
                title="Pausar trabajo"
                aria-label="Pausar trabajo"
                className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold"
              >
                <Pause className="h-3 w-3" />
              </button>
            )}
          </div>

          {(isActive || isListening) && (
            <div className="shrink-0">
              <CpuGauge value={profCpu} size="sm" active={isActive} />
            </div>
          )}
        </div>
      </article>
    );
  };

  const renderFolderCard = (fname: string) => {
    const borderColor = folderColorMap.get(fname) || FOLDER_COLORS[0];
    const items = folderProjectsMap.get(fname) || [];
    const isDropTarget = dragOverTarget === `folder:${fname}`;

    return (
      <article
        key={`folder_${fname}`}
        onDragOver={(e: DragEvent<HTMLElement>) => {
          e.preventDefault();
          setDragOverTarget(`folder:${fname}`);
        }}
        onDragLeave={() => {
          if (dragOverTarget === `folder:${fname}`) setDragOverTarget(null);
        }}
        onDrop={(e: DragEvent<HTMLElement>) => {
          e.preventDefault();
          setDragOverTarget(null);
          const pid = e.dataTransfer.getData("text/plain");
          if (pid) handleMoveProjectToFolder(pid, fname);
        }}
        onClick={() => setOpenFolderName(fname)}
        className="studio-card group relative flex cursor-pointer flex-col justify-between overflow-hidden border-2 p-4 transition hover:shadow-md"
        style={{
          borderColor,
          transform: isDropTarget ? "scale(1.02)" : undefined,
        }}
      >
        <div>
          <div
            className="relative flex h-36 w-full items-center justify-center rounded-lg border"
            style={{
              borderColor: `${borderColor}40`,
              backgroundColor: `${borderColor}14`,
            }}
          >
            <Folder className="h-16 w-16" style={{ color: borderColor }} />

            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute right-2 bottom-2 flex items-center gap-1 opacity-0 transition group-hover:opacity-100"
            >
              <button
                type="button"
                title="Editar carpeta"
                onClick={() => setEditingFolder({ oldName: fname, name: fname, color: borderColor })}
                className="rounded-md p-1.5 text-white shadow-sm"
                style={{ backgroundColor: "rgba(15, 23, 42, 0.78)" }}
              >
                <Edit3 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                title="Borrar carpeta"
                onClick={() => handleDeleteFolder(fname)}
                className="rounded-md p-1.5 text-white shadow-sm"
                style={{ backgroundColor: "rgba(220, 38, 38, 0.85)" }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <h3
            className="mt-3 truncate text-lg font-bold tracking-tight"
            style={{ color: "var(--ink-primary)" }}
          >
            {fname}
          </h3>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setOpenFolderName(fname);
            }}
            className="studio-btn-primary px-4 py-2 text-xs font-bold uppercase tracking-wider"
          >
            ENTRA
          </button>
          <span className="font-mono text-xs font-semibold tabular-nums" style={{ color: "var(--ink-muted)" }}>
            {items.length}
          </span>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
          Proyectos
        </h1>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setEditingProfile(null);
              setModalOpen(true);
            }}
            className="studio-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nuevo proyecto
          </button>

          <button
            type="button"
            onClick={() => setNewFolderOpen((o) => !o)}
            className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold"
          >
            <FolderPlus className="h-3.5 w-3.5" />
            Nueva carpeta
          </button>
        </div>
      </div>

      {/* Search & Quick Type Filter */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative min-w-[16rem] flex-1 max-w-md">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--ink-muted)" }}
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar proyectos por nombre o canal..."
            aria-label="Buscar proyectos"
            className="studio-input w-full py-2 pr-3 pl-9 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filtrar por tipo de proyecto">
          {(
            [
              ["all", `Todos (${profiles.length})`],
              [
                "podcast_repurposing",
                `Reutilización de podcast (${profiles.filter((p) => (p.project_type || "podcast_repurposing") === "podcast_repurposing").length})`,
              ],
              [
                "content_creation",
                `Creación de contenido (${profiles.filter((p) => p.project_type === "content_creation").length})`,
              ],
            ] as ["all" | ProjectType, string][]
          ).map(([fid, lbl]) => (
            <button
              key={fid}
              type="button"
              onClick={() => setTypeFilter(fid)}
              className={`px-3 py-1.5 text-xs font-semibold ${
                typeFilter === fid ? "studio-btn-primary" : "studio-btn-secondary"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Inline create folder bar */}
      {newFolderOpen && (
        <div className="studio-card flex flex-wrap items-center gap-3 p-3.5 text-xs">
          <Folder className="h-4 w-4 shrink-0" style={{ color: newFolderColor }} />
          <input
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleCreateFolder();
            }}
            placeholder="Nombre de la carpeta (ej. Historia, Clientes...)"
            className="studio-input min-w-0 flex-1 px-3 py-1.5"
          />
          <div className="flex items-center gap-1.5">
            {FOLDER_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setNewFolderColor(c)}
                className="h-5 w-5 rounded-full border-2"
                style={{
                  backgroundColor: c,
                  borderColor: newFolderColor === c ? "var(--ink-primary)" : "transparent",
                }}
              />
            ))}
            <input
              type="color"
              value={newFolderColor}
              onChange={(e) => setNewFolderColor(e.target.value)}
              className="h-6 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
              title="Color personalizado"
            />
          </div>
          <button type="button" onClick={handleCreateFolder} className="studio-btn-primary px-3 py-1.5">
            Crear carpeta
          </button>
          <button type="button" onClick={() => setNewFolderOpen(false)} className="studio-btn-secondary px-3 py-1.5">
            Cancelar
          </button>
        </div>
      )}

      {/* Main full-width Projects & Folders grid */}
      <div className="space-y-5">
        {openFolderName && !qNorm && typeFilter === "all" ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onDragOver={(e: DragEvent<HTMLButtonElement>) => {
                  e.preventDefault();
                  setDragOverTarget("loose");
                }}
                onDragLeave={() => {
                  if (dragOverTarget === "loose") setDragOverTarget(null);
                }}
                onDrop={(e: DragEvent<HTMLButtonElement>) => {
                  e.preventDefault();
                  setDragOverTarget(null);
                  const pid = e.dataTransfer.getData("text/plain");
                  if (pid) handleMoveProjectToFolder(pid, null);
                }}
                onClick={() => setOpenFolderName(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition"
                style={{
                  color: "var(--accent)",
                  borderColor: dragOverTarget === "loose" ? "var(--accent)" : "var(--border-subtle)",
                  backgroundColor: dragOverTarget === "loose" ? "var(--accent-soft)" : "var(--bg-surface)",
                }}
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {draggingProfileId ? "Suelta aquí para sacar a Proyectos" : "Volver a Proyectos"}
              </button>
              <div className="flex items-center gap-2 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                <Folder className="h-4 w-4" style={{ color: folderColorMap.get(openFolderName) || FOLDER_COLORS[0] }} />
                <span>{openFolderName}</span>
              </div>
            </div>

            {(folderProjectsMap.get(openFolderName) || []).length === 0 ? (
              <div className="studio-card p-8 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
                Carpeta vacía. Arrastra cualquier proyecto aquí desde Proyectos.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {(folderProjectsMap.get(openFolderName) || []).map(renderProjectCard)}
              </div>
            )}
          </div>
        ) : filteredProfiles.length === 0 && folderNames.length === 0 ? (
          <div className="studio-card p-10 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
            No hay proyectos que coincidan con tu búsqueda o filtro actual.
          </div>
        ) : (
          <div
            onDragOver={(e: DragEvent<HTMLDivElement>) => {
              e.preventDefault();
              setDragOverTarget("loose");
            }}
            onDragLeave={() => {
              if (dragOverTarget === "loose") setDragOverTarget(null);
            }}
            onDrop={(e: DragEvent<HTMLDivElement>) => {
              e.preventDefault();
              setDragOverTarget(null);
              const pid = e.dataTransfer.getData("text/plain");
              if (pid) handleMoveProjectToFolder(pid, null);
            }}
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
          >
            {folderNames.map(renderFolderCard)}
            {looseProfiles.map(renderProjectCard)}
          </div>
        )}
      </div>

      {/* Edit Folder Modal */}
      {editingFolder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="studio-card w-full max-w-sm space-y-4 p-5 text-xs">
            <h3 className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
              Editar carpeta
            </h3>
            <div>
              <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                Nombre
              </label>
              <input
                type="text"
                value={editingFolder.name}
                onChange={(e) => setEditingFolder({ ...editingFolder, name: e.target.value })}
                className="studio-input mt-1 w-full px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                Color del borde
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setEditingFolder({ ...editingFolder, color: c })}
                    className="h-6 w-6 rounded-full border-2"
                    style={{
                      backgroundColor: c,
                      borderColor: editingFolder.color === c ? "var(--ink-primary)" : "transparent",
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={editingFolder.color}
                  onChange={(e) => setEditingFolder({ ...editingFolder, color: e.target.value })}
                  className="h-7 w-8 cursor-pointer rounded border-0 bg-transparent p-0"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditingFolder(null)} className="studio-btn-secondary px-3 py-1.5">
                Cancelar
              </button>
              <button type="button" onClick={handleSaveFolderEdit} className="studio-btn-primary px-3 py-1.5">
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Project Confirmation Modal */}
      {deletingProject && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="studio-card w-full max-w-md space-y-4 p-6">
            <h3 className="text-base font-bold" style={{ color: "var(--danger)" }}>
              Borrar proyecto «{deletingProject.name}»
            </h3>
            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              Si el proyecto tiene contenido generado o archivos en su carpeta de entrada, se archivará en <strong>Ajustes → Restaurar proyectos</strong> con sus carpetas intactas. Si está vacío, se borrará directamente.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingProject(null)}
                className="studio-btn-secondary px-3.5 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handleDeleteProject(deletingProject)}
                className="studio-btn-primary px-3.5 py-2 text-xs font-semibold"
                style={{ backgroundColor: "var(--danger)" }}
              >
                Borrar proyecto
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Risky Pause Confirmation Modal */}
      {pauseConfirmJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="studio-card w-full max-w-md space-y-4 p-6">
            <h3 className="text-base font-bold" style={{ color: "var(--danger)" }}>
              No se puede pausar actualmente
            </h3>
            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              {pauseConfirmJob.message} Peligro de perder todo el progreso de la fase actual.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPauseConfirmJob(null)}
                className="studio-btn-secondary px-3.5 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => handlePauseFromCard(pauseConfirmJob.jobId, true)}
                className="studio-btn-primary px-3.5 py-2 text-xs font-semibold"
                style={{ backgroundColor: "var(--danger)" }}
              >
                Pausar de todos modos
              </button>
            </div>
          </div>
        </div>
      )}

      <ProjectCreateModal
        open={modalOpen}
        editingProfile={editingProfile}
        templateProfile={profiles[0]}
        onClose={() => setModalOpen(false)}
        onSaved={handleProjectSaved}
        onAnnounce={onAnnounce}
      />
    </div>
  );
}
