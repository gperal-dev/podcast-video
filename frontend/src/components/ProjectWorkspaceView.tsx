import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileAudio,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderSync,
  ImagePlus,
  Mic2,
  Music,
  Play,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Sliders,
  Square,
  Trash2,
  Type,
  UploadCloud,
  X,
} from "lucide-react";
import { api, clipTypeLabel, formatDuration } from "../api/client";
import { CardPattern } from "./CardPattern";
import { CpuGauge } from "./CpuGauge";
import {
  CONTENT_FOCUS_PRESETS,
  type AIImagePreviewResponse,
  type AspectRatio,
  type ContentAspectMode,
  type ContentFocusPreset,
  type ExecutionMode,
  type FocusStrictness,
  type GalleryItem,
  type ImageDisplayMode,
  type ImagePriority,
  type ImageSourceMode,
  type IntroCurtainMode,
  type IntroCurtainPresentation,
  type JobState,
  type MusicTrackItem,
  type PerformanceMode,
  type PodcasterProfile,
  type ProjectWatcherStatus,
  type RenderPolicy,
} from "../types";

type WorkspaceTab = "videos" | "upload" | "images";

const AUDIO_EXT_RE = /\.(mp3|wav|m4a|flac|ogg|aac|opus)$/i;

interface QueuedAudioDraft {
  id: string;
  file: File;
  episodeName: string;
}

interface ProjectWorkspaceViewProps {
  profile: PodcasterProfile;
  jobs: JobState[];
  watcher?: ProjectWatcherStatus;
  cpuPct: number;
  onBack: () => void;
  onOpenConfig: () => void;
  onOpenMonitor: (jobId: string) => void;
  onJobsCreated: (newJobs: JobState[]) => void;
  onProfileUpdated?: (updated: PodcasterProfile) => void;
  onWatcherUpdated: (profileId: string, status: ProjectWatcherStatus) => void;
  onAnnounce: (msg: string) => void;
}

function imageSourceLabel(mode: ImageSourceMode | undefined): string {
  if (mode === "my_folder") return "Mi carpeta de fotos";
  if (mode === "mixed") return "Mixta (Carpeta + Ambiente)";
  if (mode === "manual") return "Manual (Bandeja de revisión)";
  return "Stock automático";
}

function renderPolicyLabel(policy: RenderPolicy | undefined, imgMode: ImageSourceMode | undefined): string {
  if (imgMode === "manual" || policy === "pause_for_review") return "Pausar para revisión";
  return "Piloto automático";
}

function aspectModeLabel(mode: ContentAspectMode | undefined): string {
  if (mode === "9:16") return "Vertical 9:16";
  if (mode === "16:9") return "Horizontal 16:9";
  if (mode === "1:1") return "Cuadrado 1:1";
  return "Automático (<90s 9:16, ≥90s 16:9)";
}

export function ProjectWorkspaceView({
  profile,
  jobs,
  watcher,
  cpuPct,
  onBack,
  onOpenConfig,
  onOpenMonitor,
  onJobsCreated,
  onProfileUpdated,
  onWatcherUpdated,
  onAnnounce,
}: ProjectWorkspaceViewProps) {
  const isContentCreation = profile.project_type === "content_creation";
  const [tab, setTab] = useState<WorkspaceTab>("videos");

  // Unified upload queue state (supports 1 audio, N ordered audios, or folder upload)
  const [audioQueue, setAudioQueue] = useState<QueuedAudioDraft[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Linked PC folder panel inside Upload box
  const [showFolderLink, setShowFolderLink] = useState(false);
  const [watchDirInput, setWatchDirInput] = useState(
    watcher?.watch_dir || profile.watch_folder || `input/${profile.id}`,
  );
  const [watchProcessedInput, setWatchProcessedInput] = useState(profile.watch_processed_folder || "");
  const [autoWatchOnFolder, setAutoWatchOnFolder] = useState(Boolean(watcher?.running));
  const [folderBusy, setFolderBusy] = useState(false);

  // Per-upload configuration override (collapsed by default; shows project defaults)
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [ovImageSource, setOvImageSource] = useState<ImageSourceMode>(profile.image_source_mode || "stock_auto");
  const [ovPhotosFolder, setOvPhotosFolder] = useState<string>(profile.photos_folder_path || "");
  const [ovRenderPolicy, setOvRenderPolicy] = useState<RenderPolicy>(
    profile.image_source_mode === "manual" ? "pause_for_review" : profile.render_policy || "autopilot",
  );
  const [ovAspectMode, setOvAspectMode] = useState<ContentAspectMode>(
    profile.content_aspect_mode || "auto_by_duration",
  );
  const [shortsCliff, setShortsCliff] = useState(profile.quotas.shorts_cliffhanger_count);
  const [shortsConcl, setShortsConcl] = useState(profile.quotas.shorts_conclusive_count);
  const [mediumCount, setMediumCount] = useState(profile.quotas.medium_videos_count);
  const [longCount, setLongCount] = useState(profile.quotas.long_videos_count);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>(
    profile.render_policy === "pause_for_review" || profile.image_source_mode === "manual"
      ? "review_before_render"
      : "auto",
  );
  const [performanceMode, setPerformanceMode] = useState<PerformanceMode>("balanced");
  const [focusPreset, setFocusPreset] = useState<ContentFocusPreset>(profile.content_focus_preset || "auto_default");
  const [userFocusPrompt, setUserFocusPrompt] = useState<string>(profile.user_focus_prompt || "");
  const [focusStrictness, setFocusStrictness] = useState<FocusStrictness>(profile.focus_strictness || "prefer");
  const [introModeOverride, setIntroModeOverride] = useState<"inherit" | IntroCurtainMode>("inherit");
  const [introPresOverride, setIntroPresOverride] = useState<"inherit" | IntroCurtainPresentation>("inherit");
  const [ovSubtitlesEnabled, setOvSubtitlesEnabled] = useState<boolean>(profile.subtitles?.enabled !== false);
  const [ovBgMusicEnabled, setOvBgMusicEnabled] = useState<boolean>(
    Boolean(profile.audio?.bg_music_enabled ?? Boolean(profile.audio?.bg_music_filename)),
  );
  const [bgMusicChoice, setBgMusicChoice] = useState<"default" | "preset" | "custom">("default");
  const [bgMusicTrackId, setBgMusicTrackId] = useState<string>(profile.audio?.bg_music_track_id || "doc_deep_haze");
  const [bgMusicCustomFile, setBgMusicCustomFile] = useState<File | null>(null);
  const [musicLibrary, setMusicLibrary] = useState<MusicTrackItem[]>([]);
  const [burningVideoUrl, setBurningVideoUrl] = useState<string | null>(null);

  // "Mis imágenes" tab state
  const [imgDrag, setImgDrag] = useState(false);
  const [photosFolderDraft, setPhotosFolderDraft] = useState(profile.photos_folder_path || "");
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiAspect, setAiAspect] = useState<AspectRatio>(isContentCreation ? "16:9" : "9:16");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiPreview, setAiPreview] = useState<AIImagePreviewResponse | null>(null);
  const [aiTitle, setAiTitle] = useState("");
  const [aiUsage, setAiUsage] = useState("");
  const [aiPriority, setAiPriority] = useState<ImagePriority>("alta");
  const [aiMode, setAiMode] = useState<ImageDisplayMode>("fullscreen_zoom");
  const [aiSaving, setAiSaving] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Videos gallery state
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [galleryLoading, setGalleryLoading] = useState(false);
  const [videoSearch, setVideoSearch] = useState("");
  const [openEpisodeFolder, setOpenEpisodeFolder] = useState<string | null>(null);
  const [selectedVideo, setSelectedVideo] = useState<GalleryItem | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showBg, setShowBg] = useState(true);

  const audioInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const bgMusicInputRef = useRef<HTMLInputElement>(null);
  const videoDlgRef = useRef<HTMLDialogElement>(null);

  const resetOverridesToProfile = () => {
    const imgSrc: ImageSourceMode = profile.image_source_mode || "stock_auto";
    const rPol: RenderPolicy = imgSrc === "manual" ? "pause_for_review" : profile.render_policy || "autopilot";
    setOvImageSource(imgSrc);
    setOvPhotosFolder(profile.photos_folder_path || "");
    setOvRenderPolicy(rPol);
    setOvAspectMode(profile.content_aspect_mode || "auto_by_duration");
    setShortsCliff(profile.quotas.shorts_cliffhanger_count);
    setShortsConcl(profile.quotas.shorts_conclusive_count);
    setMediumCount(profile.quotas.medium_videos_count);
    setLongCount(profile.quotas.long_videos_count);
    setExecutionMode(rPol === "pause_for_review" ? "review_before_render" : "auto");
    setPerformanceMode("balanced");
    setFocusPreset(profile.content_focus_preset || "auto_default");
    setUserFocusPrompt(profile.user_focus_prompt || "");
    setFocusStrictness(profile.focus_strictness || "prefer");
    setIntroModeOverride("inherit");
    setIntroPresOverride("inherit");
    setOvSubtitlesEnabled(profile.subtitles?.enabled !== false);
    setOvBgMusicEnabled(Boolean(profile.audio?.bg_music_enabled ?? Boolean(profile.audio?.bg_music_filename)));
    setBgMusicChoice("default");
    setBgMusicTrackId(profile.audio?.bg_music_track_id || "doc_deep_haze");
    setBgMusicCustomFile(null);
  };

  useEffect(() => {
    resetOverridesToProfile();
    api.listMusicLibrary(profile.id).then(setMusicLibrary).catch(() => {});
    setWatchDirInput(watcher?.watch_dir || profile.watch_folder || `input/${profile.id}`);
    setWatchProcessedInput(profile.watch_processed_folder || "");
    setAutoWatchOnFolder(Boolean(watcher?.running));
    setPhotosFolderDraft(profile.photos_folder_path || "");
    setOpenEpisodeFolder(null);
    setOverrideOpen(false);
  }, [profile.id, profile.project_type, profile.image_source_mode, profile.render_policy, profile.photos_folder_path, profile.audio?.bg_music_enabled, profile.audio?.bg_music_track_id, profile.audio?.bg_music_filename, watcher?.watch_dir]);

  const projectJobs = useMemo(
    () => jobs.filter((j) => j.profile_id === profile.id),
    [jobs, profile.id],
  );
  const projectJobIds = useMemo(
    () => new Set(projectJobs.map((j) => j.job_id)),
    [projectJobs],
  );

  const loadVideos = async () => {
    setGalleryLoading(true);
    try {
      const items = await api.getGallery();
      setGallery(items.filter((it) => it.job_id && projectJobIds.has(it.job_id)));
    } finally {
      setGalleryLoading(false);
    }
  };

  useEffect(() => {
    if (tab === "videos") {
      loadVideos().catch(() => {});
    }
  }, [tab, projectJobs.length]);

  useEffect(() => {
    const dlg = videoDlgRef.current;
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

  const addAudiosToQueue = (files: FileList | File[] | null, sortByName = false) => {
    if (!files) return;
    const arr = Array.from(files).filter((f) => AUDIO_EXT_RE.test(f.name));
    if (arr.length === 0) {
      setErrorMsg("No se detectaron archivos de audio válidos (MP3, WAV, M4A, FLAC, OGG, AAC, OPUS).");
      return;
    }
    if (sortByName) {
      arr.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    }
    const items: QueuedAudioDraft[] = arr.map((f) => ({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      file: f,
      episodeName: f.name.replace(/\.[^/.]+$/, ""),
    }));
    setAudioQueue((prev) => [...prev, ...items]);
    setErrorMsg(null);
  };

  const moveQueueItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= audioQueue.length) return;
    setAudioQueue((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return next;
    });
  };

  const effImgSource: ImageSourceMode = overrideOpen ? ovImageSource : profile.image_source_mode || "stock_auto";
  const effRenderPolicy: RenderPolicy =
    effImgSource === "manual"
      ? "pause_for_review"
      : overrideOpen
        ? ovRenderPolicy
        : profile.render_policy || "autopilot";
  const effExecMode: ExecutionMode =
    effRenderPolicy === "pause_for_review"
      ? isContentCreation
        ? "review_before_render"
        : overrideOpen && executionMode === "semi_auto"
          ? "semi_auto"
          : "review_before_render"
      : isContentCreation
        ? "auto"
        : overrideOpen
          ? executionMode
          : "auto";
  const effPauseBeforeRender = effRenderPolicy === "pause_for_review" || effExecMode === "review_before_render";
  const effBgMusicEnabled = overrideOpen
    ? ovBgMusicEnabled
    : Boolean(profile.audio?.bg_music_enabled ?? Boolean(profile.audio?.bg_music_filename));

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (audioQueue.length === 0) {
      setErrorMsg("Añade uno o varios archivos de audio, o selecciona una carpeta con audios.");
      return;
    }
    setErrorMsg(null);
    setUploading(true);
    setUploadPct(0);
    try {
      const fd = new FormData();
      fd.append("profile_id", profile.id);
      fd.append("image_source_mode", effImgSource);
      if (effImgSource === "my_folder" || effImgSource === "mixed") {
        fd.append("photos_folder_path", (overrideOpen ? ovPhotosFolder : profile.photos_folder_path || "").trim());
      }
      fd.append("render_policy", effRenderPolicy);
      if (isContentCreation) {
        fd.append("content_aspect_mode", overrideOpen ? ovAspectMode : profile.content_aspect_mode || "auto_by_duration");
      } else {
        fd.append("shorts_cliffhanger", String(overrideOpen ? shortsCliff : profile.quotas.shorts_cliffhanger_count));
        fd.append("shorts_conclusive", String(overrideOpen ? shortsConcl : profile.quotas.shorts_conclusive_count));
        fd.append("medium_count", String(overrideOpen ? mediumCount : profile.quotas.medium_videos_count));
        fd.append("long_count", String(overrideOpen ? longCount : profile.quotas.long_videos_count));
        if (overrideOpen && introModeOverride !== "inherit") {
          fd.append("intro_curtain_mode", introModeOverride);
          fd.append("intro_curtain_enabled", String(introModeOverride !== "off"));
        }
        if (overrideOpen && introPresOverride !== "inherit") {
          fd.append("intro_curtain_presentation", introPresOverride);
        }
      }
      fd.append("execution_mode", effExecMode);
      fd.append("performance_mode", overrideOpen ? performanceMode : "balanced");
      fd.append("pause_before_render", String(effPauseBeforeRender));
      fd.append("auto_mode", String(!effPauseBeforeRender && effExecMode === "auto"));
      fd.append("subtitles_enabled", String(overrideOpen ? ovSubtitlesEnabled : profile.subtitles?.enabled !== false));
      fd.append("bg_music_enabled", String(effBgMusicEnabled));
      if (!effBgMusicEnabled) {
        fd.append("bg_music_mode", "none");
      } else if (bgMusicChoice === "custom" && bgMusicCustomFile) {
        fd.append("bg_music_mode", "custom");
        fd.append("bg_music_file", bgMusicCustomFile);
      } else if (bgMusicChoice === "preset") {
        fd.append("bg_music_mode", "preset");
        fd.append("bg_music_track_id", bgMusicTrackId);
      } else {
        fd.append("bg_music_mode", "default");
      }
      fd.append("content_focus_preset", overrideOpen ? focusPreset : profile.content_focus_preset || "auto_default");
      fd.append("user_focus_prompt", (overrideOpen ? userFocusPrompt : profile.user_focus_prompt || "").trim());
      fd.append("focus_strictness", overrideOpen ? focusStrictness : profile.focus_strictness || "prefer");

      if (audioQueue.length === 1) {
        const only = audioQueue[0];
        fd.append("episode_name", only.episodeName.trim() || only.file.name.replace(/\.[^/.]+$/, ""));
        fd.append("audio_file", only.file);
        const created = await api.uploadAndStartJob(fd, setUploadPct);
        onJobsCreated([created]);
        setAudioQueue([]);
        onAnnounce(
          effPauseBeforeRender
            ? `Preparando «${created.episode_name}» para la Bandeja de revisión.`
            : `Producción iniciada: ${created.episode_name}`,
        );
        onOpenMonitor(created.job_id);
      } else {
        fd.append("episode_names", JSON.stringify(audioQueue.map((q) => q.episodeName.trim())));
        for (const q of audioQueue) {
          fd.append("audio_files", q.file);
        }
        const res = await api.uploadBatchJobs(fd, setUploadPct);
        onJobsCreated(res.jobs);
        setAudioQueue([]);
        onAnnounce(
          effPauseBeforeRender
            ? `${res.count} audios en cola; pasarán a la Bandeja de revisión.`
            : `${res.count} audios añadidos a la cola de producción.`,
        );
        if (res.jobs[0]) onOpenMonitor(res.jobs[0].job_id);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudieron procesar los audios.");
    } finally {
      setUploading(false);
    }
  };

  const handleLinkFolderAndProcess = async (processNow: boolean) => {
    const dir = watchDirInput.trim();
    if (!dir) {
      setErrorMsg("Indica una carpeta válida del ordenador.");
      return;
    }
    setFolderBusy(true);
    setErrorMsg(null);
    try {
      if (autoWatchOnFolder) {
        const wStatus = await api.startProjectWatcher(
          profile.id,
          dir,
          false,
          watchProcessedInput.trim(),
        );
        onWatcherUpdated(profile.id, wStatus);
      } else if (watcher?.running) {
        const wStatus = await api.stopProjectWatcher(profile.id);
        onWatcherUpdated(profile.id, wStatus);
      }

      if (processNow) {
        const res = await api.createJobsFromFolder({
          profile_id: profile.id,
          folder_path: dir,
          performance_mode: overrideOpen ? performanceMode : "balanced",
          image_source_mode: effImgSource,
          photos_folder_path:
            effImgSource === "my_folder" || effImgSource === "mixed"
              ? overrideOpen
                ? ovPhotosFolder
                : profile.photos_folder_path
              : null,
          render_policy: effRenderPolicy,
          content_aspect_mode: isContentCreation ? (overrideOpen ? ovAspectMode : profile.content_aspect_mode) : null,
          execution_mode: effExecMode,
          pause_before_render: effPauseBeforeRender,
          shorts_cliffhanger: isContentCreation ? 0 : overrideOpen ? shortsCliff : undefined,
          shorts_conclusive: isContentCreation ? 0 : overrideOpen ? shortsConcl : undefined,
          medium_count: isContentCreation ? 0 : overrideOpen ? mediumCount : undefined,
          long_count: isContentCreation ? 0 : overrideOpen ? longCount : undefined,
          user_focus_prompt: (overrideOpen ? userFocusPrompt : profile.user_focus_prompt || "").trim(),
          content_focus_preset: overrideOpen ? focusPreset : profile.content_focus_preset,
          focus_strictness: overrideOpen ? focusStrictness : profile.focus_strictness,
          subtitles_enabled: overrideOpen ? ovSubtitlesEnabled : profile.subtitles?.enabled !== false,
          bg_music_enabled: effBgMusicEnabled,
          bg_music_mode: !effBgMusicEnabled ? "none" : bgMusicChoice === "preset" ? "preset" : "default",
          bg_music_track_id: bgMusicChoice === "preset" ? bgMusicTrackId : undefined,
        });
        onJobsCreated(res.jobs);
        onAnnounce(`${res.count} audios de la carpeta añadidos en orden a la cola.`);
        if (res.jobs[0]) onOpenMonitor(res.jobs[0].job_id);
      } else {
        onAnnounce(
          autoWatchOnFolder
            ? `Carpeta enlazada en modo automático: ${dir}`
            : `Vigilancia automática actualizada para ${profile.name}`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error con la carpeta enlazada.");
    } finally {
      setFolderBusy(false);
    }
  };

  const handleUploadProfileImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      let latest = profile;
      for (const f of Array.from(files)) {
        latest = await api.uploadProfileImage(profile.id, f, {
          title: f.name.replace(/\.[^/.]+$/, ""),
          usage_instructions: "",
          priority: "alta",
          display_mode: "fullscreen_zoom",
        });
      }
      onProfileUpdated?.(latest);
      onAnnounce("Imágenes guardadas en «Mis imágenes».");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error subiendo imágenes.");
    }
  };

  const handleSavePhotosFolder = async (nextFolder: string) => {
    try {
      const updated = await api.updateProfile(profile.id, {
        ...profile,
        photos_folder_path: nextFolder.trim() || null,
      });
      onProfileUpdated?.(updated);
      onAnnounce("Carpeta de fotos del proyecto guardada.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo guardar la carpeta de fotos.");
    }
  };

  const handleBurnSubtitlesForItem = async (item: GalleryItem) => {
    if (item.burned_subtitles !== false) return;
    setBurningVideoUrl(item.video_url);
    try {
      const res = await api.burnVideoSubtitles(item.video_url, profile.id);
      await loadVideos();
      setSelectedVideo((prev) =>
        prev && prev.video_url === item.video_url
          ? { ...prev, burned_subtitles: true, video_url: res.video_url }
          : prev,
      );
      onAnnounce(`Subtítulos añadidos correctamente a «${item.metadata.titles?.[0] || item.video_filename}».`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudieron añadir los subtítulos al vídeo.");
    } finally {
      setBurningVideoUrl(null);
    }
  };

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    onAnnounce("Copiado al portapapeles.");
    window.setTimeout(() => setCopiedKey(null), 1500);
  };

  const activeJobs = projectJobs.filter((j) => j.status === "running" || j.status === "queued");

  const tabs: [WorkspaceTab, string][] = [
    ["videos", "Vídeos"],
    ["upload", "Nuevo vídeo / Subir"],
    ["images", `Mis imágenes (${profile.custom_images.length})`],
  ];

  const coverUrl = profile.cover_image
    ? `/api/profiles/${encodeURIComponent(profile.id)}/images/${encodeURIComponent(profile.cover_image)}`
    : null;

  return (
    <div className="relative space-y-6">
      {showBg && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-0 overflow-hidden lg:left-60"
        >
          {coverUrl ? (
            <img src={coverUrl} alt="" className="h-full w-full object-cover opacity-35" />
          ) : (
            <div className="h-full w-full opacity-35">
              <CardPattern seed={profile.id + profile.name} />
            </div>
          )}
        </div>
      )}

      {/* Header */}
      <div className="studio-card relative z-10 flex flex-wrap items-center justify-between gap-6 p-6">
        <div className="min-w-0 flex-1 space-y-2.5">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline"
            style={{ color: "var(--accent)" }}
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Volver a Proyectos
          </button>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-3xl font-extrabold tracking-tight sm:text-4xl" style={{ color: "var(--ink-primary)" }}>
              {profile.name}
            </h1>
            <span
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold"
              style={{
                backgroundColor: isContentCreation ? "var(--info-soft)" : "var(--accent-soft)",
                color: isContentCreation ? "var(--info)" : "var(--accent)",
              }}
            >
              {isContentCreation ? <Film className="h-3.5 w-3.5" /> : <Mic2 className="h-3.5 w-3.5" />}
              {isContentCreation ? "Crear contenido" : "Reutilización de podcast"}
            </span>
          </div>
          <div className="text-sm font-semibold" style={{ color: "var(--ink-secondary)" }}>
            Canal: {profile.podcast_name} · Imágenes: {imageSourceLabel(profile.image_source_mode)} · Render:{" "}
            {renderPolicyLabel(profile.render_policy, profile.image_source_mode)}
          </div>
        </div>

        <div className="flex items-center gap-5">
          <CpuGauge value={cpuPct} size="lg" label="CPU proyecto" active={cpuPct > 0.5} />
          <div className="flex flex-col items-end gap-2">
            <button
              type="button"
              onClick={() => setShowBg((s) => !s)}
              title={showBg ? "Ocultar imagen de fondo" : "Mostrar imagen de fondo"}
              aria-label={showBg ? "Ocultar imagen de fondo" : "Mostrar imagen de fondo"}
              className="studio-btn-secondary inline-flex items-center justify-center p-2"
            >
              {showBg ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
            </button>
            <button type="button" onClick={onOpenConfig} className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs">
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" /> Configuración del proyecto
            </button>
            {activeJobs[0] && (
              <button
                type="button"
                onClick={() => onOpenMonitor(activeJobs[0].job_id)}
                className="studio-btn-primary inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs"
              >
                Ver en Actividad ({activeJobs.length})
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Exactly 3 internal tabs: Vídeos | Nuevo vídeo / Subir | Mis imágenes */}
      <div className="studio-card relative z-10 overflow-hidden">
        <div role="tablist" aria-label="Secciones del proyecto" className="px-5">
          {tabs.map(([id, label], idx) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`ws-tab-${id}`}
              tabIndex={tab === id ? 0 : -1}
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              onKeyDown={(e) => {
                let nextIdx: number | null = null;
                if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
                else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
                if (nextIdx !== null) {
                  e.preventDefault();
                  const nextId = tabs[nextIdx][0];
                  setTab(nextId);
                  document.getElementById(`ws-tab-${nextId}`)?.focus();
                }
              }}
              className="px-4 py-3.5 text-sm whitespace-nowrap transition"
            >
              {label}
            </button>
          ))}
        </div>

        {/* TAB 1: Vídeos */}
        <div role="tabpanel" aria-labelledby="ws-tab-videos" hidden={tab !== "videos"}>
          <div className="space-y-4 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                  Vídeos generados de «{profile.name}»
                </h3>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Organizados por episodio o locución. Haz clic para previsualizar o descargar.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" style={{ color: "var(--ink-muted)" }} />
                  <input
                    type="search"
                    value={videoSearch}
                    onChange={(e) => setVideoSearch(e.target.value)}
                    placeholder="Buscar vídeo..."
                    className="studio-input py-1.5 pr-3 pl-8 text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await api.openOutputFolder();
                    onAnnounce("Carpeta output/ abierta.");
                  }}
                  className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" /> Abrir output/
                </button>
              </div>
            </div>

            {galleryLoading ? (
              <div className="py-10 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
                Cargando vídeos...
              </div>
            ) : gallery.length === 0 ? (
              <div className="studio-card-subtle py-12 text-center">
                <Film className="mx-auto h-8 w-8" style={{ color: "var(--ink-muted)" }} aria-hidden="true" />
                <p className="mt-2 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Todavía no hay vídeos renderizados en este proyecto.
                </p>
                <button
                  type="button"
                  onClick={() => setTab("upload")}
                  className="studio-btn-primary mt-3 px-4 py-2 text-xs font-semibold"
                >
                  Ir a Nuevo vídeo / Subir
                </button>
              </div>
            ) : (() => {
              const q = videoSearch.trim().toLowerCase();
              const filtered = q
                ? gallery.filter(
                    (it) =>
                      it.episode_name.toLowerCase().includes(q) ||
                      (it.metadata.titles?.[0] || "").toLowerCase().includes(q) ||
                      it.video_filename.toLowerCase().includes(q) ||
                      (it.summary || "").toLowerCase().includes(q),
                  )
                : gallery;

              const foldersMap = new Map<string, GalleryItem[]>();
              for (const item of filtered) {
                const epKey = item.episode_name || item.folder || "Sin título";
                const arr = foldersMap.get(epKey) || [];
                arr.push(item);
                foldersMap.set(epKey, arr);
              }
              const folderKeys = Array.from(foldersMap.keys());

              if (folderKeys.length === 0) {
                return (
                  <div className="studio-card-subtle py-10 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
                    No hay resultados para «{videoSearch}».
                  </div>
                );
              }

              if (openEpisodeFolder && foldersMap.has(openEpisodeFolder)) {
                const items = foldersMap.get(openEpisodeFolder) || [];
                return (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setOpenEpisodeFolder(null)}
                        className="inline-flex items-center gap-1.5 text-xs font-bold hover:underline"
                        style={{ color: "var(--accent)" }}
                      >
                        <ArrowLeft className="h-3.5 w-3.5" /> Volver a carpetas
                      </button>
                      <span className="text-xs font-bold" style={{ color: "var(--ink-primary)" }}>
                        {openEpisodeFolder} ({items.length} {items.length === 1 ? "vídeo" : "vídeos"})
                      </span>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      {items.map((item) => (
                        <article key={item.video_url} className="studio-card flex flex-col overflow-hidden">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVideo(item);
                              videoDlgRef.current?.showModal();
                            }}
                            className="group relative aspect-video w-full overflow-hidden bg-neutral-900 text-left"
                          >
                            {item.thumbnail_url ? (
                              <img
                                src={item.thumbnail_url}
                                alt={item.metadata.titles?.[0] || item.video_filename}
                                className="h-full w-full object-cover opacity-90 transition group-hover:scale-105"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-neutral-500">
                                <Film className="h-8 w-8" />
                              </div>
                            )}
                            {item.clip_type !== "full_content" && (
                              <span
                                className="absolute top-2 left-2 rounded px-2 py-0.5 text-[11px] font-bold text-white tabular-nums"
                                style={{ backgroundColor: "var(--accent)" }}
                              >
                                {item.score}/100
                              </span>
                            )}
                            <span className="absolute right-2 bottom-2 rounded bg-black/80 px-2 py-0.5 text-[11px] font-medium text-white tabular-nums">
                              {formatDuration(item.duration_sec)} · {item.aspect_ratio}
                            </span>
                          </button>
                          <div className="flex flex-1 flex-col justify-between p-3.5 text-xs">
                            <div>
                              <div className="font-semibold uppercase tracking-wide" style={{ color: "var(--accent)", fontSize: "10px" }}>
                                {clipTypeLabel(item.clip_type)}
                              </div>
                              <h4 className="mt-1 line-clamp-2 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                                {item.metadata.titles?.[0] || item.video_filename}
                              </h4>
                              <p className="mt-1 line-clamp-2" style={{ color: "var(--ink-secondary)" }}>
                                {item.summary}
                              </p>
                            </div>
                            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2.5" style={{ borderColor: "var(--border-subtle)" }}>
                              <span className="truncate" style={{ color: "var(--ink-muted)" }}>{item.episode_name}</span>
                              <div className="flex flex-wrap gap-1.5">
                                <button
                                  type="button"
                                  disabled={item.burned_subtitles !== false || burningVideoUrl === item.video_url}
                                  onClick={() => handleBurnSubtitlesForItem(item)}
                                  title={item.burned_subtitles === false ? "Añadir subtítulos a este vídeo" : "Este vídeo ya tiene subtítulos"}
                                  className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 disabled:cursor-not-allowed disabled:opacity-45"
                                >
                                  <Type className="h-3 w-3" aria-hidden="true" />
                                  {burningVideoUrl === item.video_url
                                    ? "Subtitulando..."
                                    : item.burned_subtitles === false
                                      ? "Añadir subtítulos"
                                      : "Con subtítulos"}
                                </button>
                                <a
                                  href={`${item.video_url}?download=1`}
                                  className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1"
                                >
                                  <Download className="h-3 w-3" aria-hidden="true" /> MP4
                                </a>
                                {item.srt_url && (
                                  <a
                                    href={item.srt_url}
                                    className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1"
                                  >
                                    <Download className="h-3 w-3" aria-hidden="true" /> .SRT
                                  </a>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedVideo(item);
                                    videoDlgRef.current?.showModal();
                                  }}
                                  className="studio-btn-primary px-2.5 py-1"
                                >
                                  Ver
                                </button>
                              </div>
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  </div>
                );
              }

              return (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {folderKeys.map((epKey) => {
                    const epItems = foldersMap.get(epKey) || [];
                    const thumb = epItems.find((x) => x.thumbnail_url)?.thumbnail_url;
                    return (
                      <button
                        key={epKey}
                        type="button"
                        onClick={() => setOpenEpisodeFolder(epKey)}
                        className="studio-card group flex items-center gap-3.5 p-4 text-left transition hover:opacity-90"
                      >
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border" style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)" }}>
                          {thumb ? (
                            <img src={thumb} alt={epKey} className="h-full w-full object-cover" />
                          ) : (
                            <Folder className="h-6 w-6" style={{ color: "var(--accent)" }} />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <Folder className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                            <span className="truncate text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                              {epKey}
                            </span>
                          </div>
                          <div className="mt-1 text-xs font-mono tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                            {epItems.length} {epItems.length === 1 ? "vídeo" : "vídeos"}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        </div>

        {/* TAB 2: Nuevo vídeo / Subir (Unified single, ordered multi-audio, folder upload, and folder linking) */}
        <div role="tabpanel" aria-labelledby="ws-tab-upload" hidden={tab !== "upload"}>
          <form onSubmit={handleUploadSubmit} className="grid grid-cols-1 gap-6 p-6 lg:grid-cols-12">
            {/* Left 7 columns: Single unified dropzone + queue + folder linking */}
            <div className="space-y-4 lg:col-span-7">
              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-lg border px-4 py-2.5 text-xs font-medium"
                  style={{ backgroundColor: "var(--danger-soft)", borderColor: "var(--danger)", color: "var(--danger)" }}
                >
                  {errorMsg}
                </div>
              )}

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e: DragEvent<HTMLDivElement>) => {
                  e.preventDefault();
                  setDragActive(false);
                  addAudiosToQueue(e.dataTransfer.files);
                }}
                className="flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-9 text-center transition"
                style={{
                  borderColor: dragActive || audioQueue.length > 0 ? "var(--accent)" : "var(--border-strong)",
                  backgroundColor: dragActive ? "var(--accent-soft)" : "var(--bg-subtle)",
                }}
              >
                <input
                  ref={audioInputRef}
                  type="file"
                  multiple
                  accept=".mp3,.wav,.m4a,.flac,.ogg,.aac,.opus"
                  className="sr-only"
                  onChange={(e) => {
                    addAudiosToQueue(e.target.files);
                    e.target.value = "";
                  }}
                />
                <input
                  ref={folderInputRef}
                  type="file"
                  multiple
                  {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                  className="sr-only"
                  onChange={(e) => {
                    addAudiosToQueue(e.target.files, true);
                    e.target.value = "";
                  }}
                />

                <UploadCloud className="h-10 w-10" style={{ color: "var(--accent)" }} aria-hidden="true" />
                <p className="mt-2.5 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  {isContentCreation
                    ? "Arrastra 1 locución, varios audios en orden o una carpeta completa"
                    : "Arrastra 1 podcast, varios episodios en orden o una carpeta completa"}
                </p>
                <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
                  MP3, WAV, M4A, FLAC, OGG, AAC · Puedes combinar archivos o enlazar una carpeta automática
                </p>

                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => audioInputRef.current?.click()}
                    className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                  >
                    <FileAudio className="h-3.5 w-3.5" /> Elegir audio(s)
                  </button>
                  <button
                    type="button"
                    onClick={() => folderInputRef.current?.click()}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> Subir carpeta con audios
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFolderLink((s) => !s)}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                    style={
                      watcher?.running
                        ? { borderColor: "var(--ok)", color: "var(--ok)" }
                        : undefined
                    }
                  >
                    <FolderSync className="h-3.5 w-3.5" />
                    {watcher?.running ? "Carpeta enlazada (Activa)" : "Enlazar carpeta del PC"}
                  </button>
                </div>
              </div>

              {/* Linked PC folder panel (manual scan + optional automatic watcher) */}
              {showFolderLink && (
                <div className="studio-card-subtle space-y-3 border p-4 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                      Carpeta enlazada del ordenador
                    </span>
                    <span
                      className="rounded px-2 py-0.5 text-[11px] font-semibold"
                      style={{
                        backgroundColor: watcher?.running ? "var(--ok-soft)" : "var(--bg-surface)",
                        color: watcher?.running ? "var(--ok)" : "var(--ink-secondary)",
                      }}
                    >
                      {watcher?.running ? "Vigilancia automática activa" : "Sin vigilancia automática"}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={watchDirInput}
                      onChange={(e) => setWatchDirInput(e.target.value)}
                      placeholder={`input/${profile.id}`}
                      className="studio-input min-w-0 flex-1 px-2.5 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await api.pickFolder();
                        if (res.path) setWatchDirInput(res.path);
                      }}
                      className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    >
                      <FolderOpen className="h-3.5 w-3.5" /> Examinar
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const target = watchDirInput.trim() || `input/${profile.id}`;
                        const res = await api.createFolder(target);
                        setWatchDirInput(res.path);
                        onAnnounce(`Carpeta lista: ${res.path}`);
                      }}
                      className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    >
                      <FolderPlus className="h-3.5 w-3.5" /> Crear
                    </button>
                  </div>

                  <div>
                    <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Carpeta donde mover los audios ya procesados (opcional)
                    </label>
                    <div className="mt-1 flex gap-2">
                      <input
                        type="text"
                        value={watchProcessedInput}
                        onChange={(e) => setWatchProcessedInput(e.target.value)}
                        placeholder="Vacío para dejarlos en su sitio"
                        className="studio-input min-w-0 flex-1 px-2.5 py-1.5 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.pickFolder();
                          if (res.path) setWatchProcessedInput(res.path);
                        }}
                        className="studio-btn-secondary px-2.5 py-1.5 font-semibold"
                      >
                        Examinar
                      </button>
                    </div>
                  </div>

                  <label className="flex cursor-pointer items-center gap-2 font-medium" style={{ color: "var(--ink-primary)" }}>
                    <input
                      type="checkbox"
                      checked={autoWatchOnFolder}
                      onChange={(e) => setAutoWatchOnFolder(e.target.checked)}
                      className="h-4 w-4"
                    />
                    Dejar en automático la búsqueda de nuevos audios en esta carpeta
                  </label>

                  <div className="flex flex-wrap justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={folderBusy}
                      onClick={() => handleLinkFolderAndProcess(false)}
                      className="studio-btn-secondary px-3 py-1.5 font-semibold"
                    >
                      Guardar enlace automático
                    </button>
                    <button
                      type="button"
                      disabled={folderBusy}
                      onClick={() => handleLinkFolderAndProcess(true)}
                      className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold"
                    >
                      <Play className="h-3.5 w-3.5" />
                      {folderBusy ? "Leyendo carpeta..." : "Procesar audios de esta carpeta ahora"}
                    </button>
                  </div>
                </div>
              )}

              {/* Ordered queue of selected audio files */}
              {audioQueue.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold">
                    <span>
                      {audioQueue.length === 1
                        ? "1 audio listo (puedes editar su título)"
                        : `${audioQueue.length} audios en orden de procesado`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setAudioQueue([])}
                      className="hover:underline"
                      style={{ color: "var(--danger)" }}
                    >
                      Vaciar lista
                    </button>
                  </div>
                  <div className="divide-y rounded-lg border" style={{ borderColor: "var(--border-subtle)" }}>
                    {audioQueue.map((item, idx) => (
                      <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold"
                            style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                          >
                            {idx + 1}
                          </span>
                          <FileAudio className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
                          <input
                            type="text"
                            value={item.episodeName}
                            onChange={(e) => {
                              const val = e.target.value;
                              setAudioQueue((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, episodeName: val } : x)),
                              );
                            }}
                            placeholder="Título del vídeo / episodio"
                            className="studio-input min-w-0 flex-1 px-2 py-1 text-xs font-medium"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="mr-1 font-mono text-[11px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
                            {(item.file.size / (1024 * 1024)).toFixed(1)} MB
                          </span>
                          {audioQueue.length > 1 && (
                            <>
                              <button
                                type="button"
                                disabled={idx === 0}
                                onClick={() => moveQueueItem(idx, -1)}
                                title="Subir orden"
                                className="studio-btn-secondary p-1 disabled:opacity-30"
                              >
                                <ArrowUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={idx === audioQueue.length - 1}
                                onClick={() => moveQueueItem(idx, 1)}
                                title="Bajar orden"
                                className="studio-btn-secondary p-1 disabled:opacity-30"
                              >
                                <ArrowDown className="h-3 w-3" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            aria-label={`Quitar ${item.file.name}`}
                            onClick={() => setAudioQueue((prev) => prev.filter((_, i) => i !== idx))}
                            className="studio-btn-secondary p-1"
                            style={{ color: "var(--danger)" }}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Optional Background Music selector / per-video uploader below audio upload */}
              {effBgMusicEnabled && (
                <div className="studio-card-subtle space-y-3 border p-4 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold" style={{ color: "var(--ink-primary)" }}>
                      <Music className="h-4 w-4" style={{ color: "var(--accent)" }} />
                      Música de fondo para este vídeo
                    </div>
                    <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      Volumen proyecto: {profile.audio?.bg_music_volume_db ?? -24} dB · Auto-ducking
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <button
                      type="button"
                      onClick={() => {
                        setBgMusicChoice("default");
                        setBgMusicCustomFile(null);
                      }}
                      className={`px-3 py-2 text-left text-xs font-semibold ${
                        bgMusicChoice === "default" ? "studio-btn-primary" : "studio-btn-secondary"
                      }`}
                    >
                      Usar por defecto
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBgMusicChoice("preset");
                        setBgMusicCustomFile(null);
                      }}
                      className={`px-3 py-2 text-left text-xs font-semibold ${
                        bgMusicChoice === "preset" ? "studio-btn-primary" : "studio-btn-secondary"
                      }`}
                    >
                      Elegir del pack (5 pistas)
                    </button>
                    <button
                      type="button"
                      onClick={() => bgMusicInputRef.current?.click()}
                      className={`px-3 py-2 text-left text-xs font-semibold ${
                        bgMusicChoice === "custom" ? "studio-btn-primary" : "studio-btn-secondary"
                      }`}
                    >
                      Subir música propia
                    </button>
                    <input
                      ref={bgMusicInputRef}
                      type="file"
                      accept=".mp3,.wav,.m4a,.ogg,.flac,.aac"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0] || null;
                        if (f) {
                          setBgMusicCustomFile(f);
                          setBgMusicChoice("custom");
                        }
                        e.target.value = "";
                      }}
                    />
                  </div>

                  {bgMusicChoice === "default" && (
                    <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      Se usará la música configurada en el proyecto:{" "}
                      <strong style={{ color: "var(--ink-primary)" }}>
                        {profile.audio?.bg_music_filename ||
                          musicLibrary.find((t) => t.id === (profile.audio?.bg_music_track_id || "doc_deep_haze"))?.title ||
                          "Documental Cinematográfico (Deep Haze)"}
                      </strong>
                    </div>
                  )}

                  {bgMusicChoice === "preset" && (
                    <div className="space-y-2">
                      <select
                        value={bgMusicTrackId}
                        onChange={(e) => setBgMusicTrackId(e.target.value)}
                        className="studio-input w-full px-2.5 py-1.5 text-xs"
                      >
                        {musicLibrary
                          .filter((t) => t.scope === "bundled")
                          .map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.title} — {t.mood}
                            </option>
                          ))}
                      </select>
                      {(() => {
                        const tr = musicLibrary.find((t) => t.id === bgMusicTrackId);
                        return tr?.preview_url ? (
                          <audio controls preload="none" src={tr.preview_url} className="h-8 w-full" />
                        ) : null;
                      })()}
                    </div>
                  )}

                  {bgMusicChoice === "custom" && (
                    <div className="flex items-center justify-between gap-2 rounded border px-3 py-2" style={{ borderColor: "var(--border-subtle)" }}>
                      <span className="truncate font-medium" style={{ color: "var(--ink-primary)" }}>
                        {bgMusicCustomFile ? bgMusicCustomFile.name : "Ningún archivo seleccionado"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setBgMusicCustomFile(null);
                          setBgMusicChoice("default");
                        }}
                        className="text-[11px] font-semibold hover:underline"
                        style={{ color: "var(--danger)" }}
                      >
                        Usar por defecto
                      </button>
                    </div>
                  )}
                </div>
              )}

              {uploading && (
                <div>
                  <div className="flex justify-between text-xs font-medium tabular-nums">
                    <span>Subiendo archivos al estudio...</span>
                    <span>{uploadPct}%</span>
                  </div>
                  <progress value={uploadPct} max={100} className="mt-1 h-2 w-full overflow-hidden rounded" />
                </div>
              )}
            </div>

            {/* Right 5 columns: Project defaults summary + toggleable per-batch override */}
            <div className="space-y-4 lg:col-span-5">
              <div className="studio-card-subtle space-y-4 p-4 text-xs">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                      Configuración que se aplicará
                    </h3>
                    <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      {overrideOpen
                        ? "Editando valores únicamente para esta subida."
                        : "Valores por defecto configurados en este proyecto."}
                    </p>
                  </div>
                  {overrideOpen && (
                    <button
                      type="button"
                      onClick={() => {
                        resetOverridesToProfile();
                        setOverrideOpen(false);
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold hover:underline"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      <RotateCcw className="h-3 w-3" /> Restablecer
                    </button>
                  )}
                </div>

                {/* Read-only summary of active behavior */}
                <dl className="studio-card space-y-2 p-3">
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Tipo de vía</dt>
                    <dd className="font-bold" style={{ color: "var(--ink-primary)" }}>
                      {isContentCreation ? "Crear contenido (1 vídeo íntegro)" : "Reutilización de podcast"}
                    </dd>
                  </div>
                  {isContentCreation ? (
                    <div className="flex justify-between gap-2">
                      <dt style={{ color: "var(--ink-secondary)" }}>Formato de vídeo</dt>
                      <dd className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                        {aspectModeLabel(overrideOpen ? ovAspectMode : profile.content_aspect_mode)}
                      </dd>
                    </div>
                  ) : (
                    <div className="flex justify-between gap-2">
                      <dt style={{ color: "var(--ink-secondary)" }}>Piezas por audio</dt>
                      <dd className="font-semibold tabular-nums" style={{ color: "var(--ink-primary)" }}>
                        {(overrideOpen ? shortsCliff + shortsConcl : profile.quotas.shorts_cliffhanger_count + profile.quotas.shorts_conclusive_count)}{" "}
                        Shorts · {overrideOpen ? mediumCount : profile.quotas.medium_videos_count} Medios ·{" "}
                        {overrideOpen ? longCount : profile.quotas.long_videos_count} Largos
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Origen de imágenes</dt>
                    <dd className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {imageSourceLabel(effImgSource)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Renderizado</dt>
                    <dd className="font-semibold" style={{ color: effPauseBeforeRender ? "var(--warn)" : "var(--ok)" }}>
                      {renderPolicyLabel(effRenderPolicy, effImgSource)}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Subtítulos</dt>
                    <dd className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {(overrideOpen ? ovSubtitlesEnabled : profile.subtitles?.enabled !== false)
                        ? "Con subtítulos (+ .SRT)"
                        : "Sin quemar (+ .SRT)"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Música de fondo</dt>
                    <dd className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {effBgMusicEnabled
                        ? bgMusicChoice === "custom" && bgMusicCustomFile
                          ? `Propia (${bgMusicCustomFile.name})`
                          : bgMusicChoice === "preset"
                            ? musicLibrary.find((t) => t.id === bgMusicTrackId)?.title || "Pista seleccionada"
                            : "Activa (por defecto)"
                        : "Desactivada"}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt style={{ color: "var(--ink-secondary)" }}>Cortinillas</dt>
                    <dd className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {isContentCreation
                        ? "Desactivadas (no aplica)"
                        : profile.intro_curtain?.mode === "off"
                          ? "Sin cortinilla inicial"
                          : "Según perfil"}
                    </dd>
                  </div>
                </dl>

                <button
                  type="button"
                  onClick={() => setOverrideOpen((o) => !o)}
                  className="studio-btn-secondary flex w-full items-center justify-center gap-1.5 py-2 text-xs font-semibold"
                >
                  <Sliders className="h-3.5 w-3.5" />
                  {overrideOpen
                    ? "Ocultar cambios puntuales"
                    : "Cambiar configuración solamente para estos vídeos"}
                </button>

                {overrideOpen && (
                  <div className="studio-card space-y-3.5 p-3.5">
                    {isContentCreation ? (
                      <div>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Formato del vídeo
                        </label>
                        <select
                          value={ovAspectMode}
                          onChange={(e) => setOvAspectMode(e.target.value as ContentAspectMode)}
                          className="studio-input mt-1 w-full px-2.5 py-1.5 text-xs"
                        >
                          <option value="auto_by_duration">Automático (&lt;90s 9:16, ≥90s 16:9)</option>
                          <option value="9:16">Vertical (9:16)</option>
                          <option value="16:9">Horizontal (16:9)</option>
                          <option value="1:1">Cuadrado (1:1)</option>
                        </select>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                            Shorts Intriga
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={30}
                            value={shortsCliff}
                            onChange={(e) => setShortsCliff(Number(e.target.value))}
                            className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                            Shorts Conclusivos
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={30}
                            value={shortsConcl}
                            onChange={(e) => setShortsConcl(Number(e.target.value))}
                            className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                            Vídeos Medios
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            value={mediumCount}
                            onChange={(e) => setMediumCount(Number(e.target.value))}
                            className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                            Vídeos Largos
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={10}
                            value={longCount}
                            onChange={(e) => setLongCount(Number(e.target.value))}
                            className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                          />
                        </div>
                      </div>
                    )}

                    <div>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        ¿De dónde salen las imágenes?
                      </label>
                      <select
                        value={ovImageSource}
                        onChange={(e) => {
                          const next = e.target.value as ImageSourceMode;
                          setOvImageSource(next);
                          if (next === "manual") setOvRenderPolicy("pause_for_review");
                        }}
                        className="studio-input mt-1 w-full px-2.5 py-1.5 text-xs"
                      >
                        <option value="stock_auto">Stock automático</option>
                        <option value="my_folder">Mi carpeta de fotos</option>
                        <option value="mixed">Mixta (Carpeta + Ambiente)</option>
                        <option value="manual">Manual (Bandeja de revisión)</option>
                      </select>
                      {(ovImageSource === "my_folder" || ovImageSource === "mixed") && (
                        <div className="mt-1.5 flex gap-1.5">
                          <input
                            type="text"
                            value={ovPhotosFolder}
                            onChange={(e) => setOvPhotosFolder(e.target.value)}
                            placeholder="Ruta de carpeta de fotos..."
                            className="studio-input min-w-0 flex-1 px-2 py-1 font-mono text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await api.pickFolder();
                              if (res.path) setOvPhotosFolder(res.path);
                            }}
                            className="studio-btn-secondary px-2 py-1 text-[11px]"
                          >
                            Examinar
                          </button>
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        ¿Cuándo renderizar?
                      </label>
                      <select
                        value={ovImageSource === "manual" ? "pause_for_review" : ovRenderPolicy}
                        disabled={ovImageSource === "manual"}
                        onChange={(e) => setOvRenderPolicy(e.target.value as RenderPolicy)}
                        className="studio-input mt-1 w-full px-2.5 py-1.5 text-xs disabled:opacity-50"
                      >
                        <option value="autopilot">Piloto automático</option>
                        <option value="pause_for_review">Pausar para revisión (Bandeja)</option>
                      </select>
                    </div>

                    <label className="studio-card-subtle flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs">
                      <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                        Incluir subtítulos en los vídeos
                      </span>
                      <input
                        type="checkbox"
                        checked={ovSubtitlesEnabled}
                        onChange={(e) => setOvSubtitlesEnabled(e.target.checked)}
                        className="h-4 w-4"
                      />
                    </label>

                    <label className="studio-card-subtle flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs">
                      <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                        Incluir música de fondo
                      </span>
                      <input
                        type="checkbox"
                        checked={ovBgMusicEnabled}
                        onChange={(e) => setOvBgMusicEnabled(e.target.checked)}
                        className="h-4 w-4"
                      />
                    </label>

                    {!isContentCreation && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <select
                          aria-label="Modo de flujo"
                          value={executionMode}
                          onChange={(e) => setExecutionMode(e.target.value as ExecutionMode)}
                          className="studio-input px-2 py-1.5 text-xs"
                        >
                          <option value="auto">Flujo automático</option>
                          <option value="semi_auto">Semi-automático (elegir temas)</option>
                          <option value="review_before_render">Revisar antes de render</option>
                        </select>
                        <select
                          aria-label="Cortinilla"
                          value={introModeOverride}
                          onChange={(e) => setIntroModeOverride(e.target.value as "inherit" | IntroCurtainMode)}
                          className="studio-input px-2 py-1.5 text-xs"
                        >
                          <option value="inherit">Cortinilla del proyecto</option>
                          <option value="auto_if_needed">Solo si falta contexto</option>
                          <option value="always">Siempre</option>
                          <option value="off">Sin cortinilla</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <span className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Velocidad / CPU
                      </span>
                      <div className="mt-1 grid grid-cols-3 gap-1.5">
                        {(
                          [
                            ["eco", "Eco"],
                            ["balanced", "Equilibrado"],
                            ["turbo", "Turbo"],
                          ] as [PerformanceMode, string][]
                        ).map(([m, lbl]) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setPerformanceMode(m)}
                            className={`py-1 text-xs ${performanceMode === m ? "studio-btn-primary" : "studio-btn-secondary"}`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Directriz puntual de enfoque (opcional)
                      </label>
                      <div className="mt-1 grid grid-cols-2 gap-1.5">
                        <select
                          value={focusPreset}
                          onChange={(e) => setFocusPreset(e.target.value as ContentFocusPreset)}
                          className="studio-input px-2 py-1 text-xs"
                        >
                          {CONTENT_FOCUS_PRESETS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        <select
                          value={focusStrictness}
                          onChange={(e) => setFocusStrictness(e.target.value as FocusStrictness)}
                          className="studio-input px-2 py-1 text-xs"
                        >
                          <option value="prefer">Priorizar enfoque</option>
                          <option value="strict">Estricto</option>
                        </select>
                      </div>
                      <input
                        type="text"
                        value={userFocusPrompt}
                        onChange={(e) => setUserFocusPrompt(e.target.value)}
                        placeholder="Instrucción específica para estos vídeos..."
                        className="studio-input mt-1.5 w-full px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={uploading || audioQueue.length === 0}
                  className="studio-btn-primary flex w-full items-center justify-center gap-2 py-2.5 text-sm"
                >
                  <Play className="h-4 w-4" aria-hidden="true" />
                  {uploading
                    ? `Subiendo (${uploadPct}%)...`
                    : effPauseBeforeRender
                      ? audioQueue.length > 1
                        ? `Procesar ${audioQueue.length} audios para Revisión`
                        : "Preparar para Bandeja de Revisión"
                      : audioQueue.length > 1
                        ? `Crear vídeos de ${audioQueue.length} audios`
                        : isContentCreation
                          ? "Crear vídeo"
                          : "Crear vídeos"}
                </button>
              </div>
            </div>
          </form>
        </div>

        {/* TAB 3: Mis imágenes */}
        <div role="tabpanel" aria-labelledby="ws-tab-images" hidden={tab !== "images"}>
          <div className="space-y-5 p-6 text-xs">
            {/* Folder path selector for "Mi carpeta de fotos" */}
            <div className="studio-card-subtle space-y-2 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                    Carpeta local de fotos del proyecto
                  </div>
                  <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Usada automáticamente cuando el origen de imágenes es «Mi carpeta de fotos» o «Mixta».
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={photosFolderDraft}
                  onChange={(e) => setPhotosFolderDraft(e.target.value)}
                  placeholder="Ruta de tu carpeta de fotos en el PC..."
                  className="studio-input min-w-0 flex-1 px-3 py-2 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const res = await api.pickFolder();
                    if (res.path) {
                      setPhotosFolderDraft(res.path);
                      await handleSavePhotosFolder(res.path);
                    }
                  }}
                  className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 font-semibold"
                >
                  <FolderOpen className="h-3.5 w-3.5" /> Examinar
                </button>
                <button
                  type="button"
                  onClick={() => handleSavePhotosFolder(photosFolderDraft)}
                  className="studio-btn-primary px-3.5 py-2 font-semibold"
                >
                  Guardar carpeta
                </button>
              </div>
            </div>

            {/* Drag & drop upload to profile.custom_images */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setImgDrag(true);
              }}
              onDragLeave={() => setImgDrag(false)}
              onDrop={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                setImgDrag(false);
                handleUploadProfileImages(e.dataTransfer.files);
              }}
              className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-6 text-center transition"
              style={{
                borderColor: imgDrag ? "var(--accent)" : "var(--border-strong)",
                backgroundColor: imgDrag ? "var(--accent-soft)" : "var(--bg-subtle)",
              }}
            >
              <ImagePlus className="h-8 w-8" style={{ color: "var(--accent)" }} aria-hidden="true" />
              <p className="mt-2 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
                Arrastra aquí fotos, logos o recursos gráficos permanentes del proyecto
              </p>
              <label className="studio-btn-primary mt-3 cursor-pointer px-4 py-1.5 text-xs font-semibold">
                Seleccionar imágenes
                <input
                  type="file"
                  multiple
                  accept=".png,.jpg,.jpeg,.webp,.avif,.jfif,.bmp,.tiff,.tif,.gif,.heic,.heif,image/*"
                  className="sr-only"
                  onChange={(e) => {
                    handleUploadProfileImages(e.target.files);
                    e.target.value = "";
                  }}
                />
              </label>
            </div>

            {/* AI image generator */}
            <div className="studio-card-subtle space-y-3 p-4">
              <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Generar imagen de apoyo con IA
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  value={aiPrompt}
                  onChange={(e) => setAiPrompt(e.target.value)}
                  placeholder="Describe la escena o gráfico que necesitas..."
                  className="studio-input px-3 py-2 sm:col-span-7"
                />
                <select
                  value={aiAspect}
                  onChange={(e) => setAiAspect(e.target.value as AspectRatio)}
                  className="studio-input px-2.5 py-2 sm:col-span-2"
                >
                  <option value="9:16">9:16</option>
                  <option value="16:9">16:9</option>
                  <option value="1:1">1:1</option>
                </select>
                <button
                  type="button"
                  disabled={aiGenerating || !aiPrompt.trim()}
                  onClick={async () => {
                    setAiGenerating(true);
                    setAiError(null);
                    try {
                      const res = await api.generateAIImage(aiPrompt.trim(), aiAspect);
                      setAiPreview(res);
                      if (!aiTitle.trim()) setAiTitle(aiPrompt.trim().slice(0, 48));
                    } catch (err) {
                      setAiError(err instanceof Error ? err.message : "Error generando imagen IA");
                    } finally {
                      setAiGenerating(false);
                    }
                  }}
                  className="studio-btn-secondary px-3 py-2 font-semibold sm:col-span-3"
                >
                  {aiGenerating ? "Generando..." : "Generar vista previa"}
                </button>
              </div>
              {aiError && <p style={{ color: "var(--danger)" }}>{aiError}</p>}
              {aiPreview && (
                <div className="studio-card flex flex-col gap-3 p-3 sm:flex-row">
                  <img src={aiPreview.preview_url} alt={aiTitle} className="h-24 w-24 shrink-0 rounded object-cover" />
                  <div className="grid flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
                    <input
                      type="text"
                      value={aiTitle}
                      onChange={(e) => setAiTitle(e.target.value)}
                      placeholder="Título"
                      className="studio-input px-2.5 py-1.5"
                    />
                    <select
                      value={aiPriority}
                      onChange={(e) => setAiPriority(e.target.value as ImagePriority)}
                      className="studio-input px-2 py-1.5"
                    >
                      <option value="alta">Prioridad Alta</option>
                      <option value="media">Prioridad Media</option>
                      <option value="baja">Prioridad Baja</option>
                    </select>
                    <select
                      value={aiMode}
                      onChange={(e) => setAiMode(e.target.value as ImageDisplayMode)}
                      className="studio-input px-2 py-1.5"
                    >
                      <option value="fullscreen_zoom">Pantalla completa</option>
                      <option value="pip_overlay">Recuadro (PiP)</option>
                      <option value="watermark">Marca de agua</option>
                    </select>
                    <input
                      type="text"
                      value={aiUsage}
                      onChange={(e) => setAiUsage(e.target.value)}
                      placeholder="Cuándo mostrarla..."
                      className="studio-input px-2.5 py-1.5 sm:col-span-2"
                    />
                    <button
                      type="button"
                      disabled={aiSaving}
                      onClick={async () => {
                        setAiSaving(true);
                        try {
                          const updated = await api.addProfileAIImage(profile.id, {
                            preview_filename: aiPreview.preview_filename,
                            title: aiTitle.trim() || "Imagen IA",
                            usage_instructions: aiUsage.trim(),
                            priority: aiPriority,
                            display_mode: aiMode,
                          });
                          onProfileUpdated?.(updated);
                          setAiPreview(null);
                          setAiPrompt("");
                          setAiTitle("");
                          setAiUsage("");
                          onAnnounce("Imagen IA añadida a «Mis imágenes».");
                        } catch (err) {
                          setAiError(err instanceof Error ? err.message : "No se pudo guardar");
                        } finally {
                          setAiSaving(false);
                        }
                      }}
                      className="studio-btn-primary px-3 py-1.5 font-semibold"
                    >
                      {aiSaving ? "Guardando..." : "Guardar imagen"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Existing saved project images */}
            {profile.custom_images.length === 0 ? (
              <div className="studio-card-subtle py-10 text-center" style={{ color: "var(--ink-muted)" }}>
                Todavía no hay imágenes guardadas en este proyecto.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {profile.custom_images.map((img) => (
                  <div key={img.id} className="studio-card flex gap-3 p-3">
                    <img
                      src={`/api/profiles/${encodeURIComponent(profile.id)}/images/${encodeURIComponent(img.filename)}`}
                      alt={img.title}
                      className="h-20 w-20 shrink-0 rounded object-cover"
                    />
                    <div className="flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <input
                          type="text"
                          defaultValue={img.title}
                          onBlur={async (e) => {
                            const val = e.target.value.trim();
                            if (val && val !== img.title) {
                              const upd = await api.updateProfileImage(profile.id, img.id, { title: val });
                              onProfileUpdated?.(upd);
                            }
                          }}
                          className="studio-input flex-1 px-2 py-1 font-semibold"
                        />
                        <button
                          type="button"
                          aria-label={`Eliminar ${img.title}`}
                          onClick={async () => {
                            const upd = await api.deleteProfileImage(profile.id, img.id);
                            onProfileUpdated?.(upd);
                            onAnnounce("Imagen eliminada.");
                          }}
                          className="studio-btn-secondary p-1.5"
                          style={{ color: "var(--danger)" }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <input
                        type="text"
                        defaultValue={img.usage_instructions}
                        onBlur={async (e) => {
                          if (e.target.value !== img.usage_instructions) {
                            const upd = await api.updateProfileImage(profile.id, img.id, {
                              usage_instructions: e.target.value,
                            });
                            onProfileUpdated?.(upd);
                          }
                        }}
                        placeholder="Cuándo mostrar esta imagen..."
                        className="studio-input w-full px-2 py-1"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Native <dialog> video player */}
      <dialog
        ref={videoDlgRef}
        aria-labelledby="ws-video-dlg-title"
        {...({ closedby: "any" } as Record<string, string>)}
        onClose={() => setSelectedVideo(null)}
      >
        {selectedVideo && (
          <div
            className="flex max-h-[90vh] w-[min(94vw,62rem)] flex-col overflow-hidden rounded-[10px] border shadow-2xl"
            style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
          >
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: "var(--border-subtle)" }}>
              <div>
                <h1 id="ws-video-dlg-title" className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                  {selectedVideo.metadata.titles?.[0] || selectedVideo.video_filename}
                </h1>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  {clipTypeLabel(selectedVideo.clip_type)}
                  {selectedVideo.clip_type !== "full_content" ? ` · Puntuación ${selectedVideo.score}/100` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => videoDlgRef.current?.close()}
                aria-label="Cerrar reproductor"
                className="studio-btn-secondary p-1.5"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 lg:grid-cols-12">
              <div className="flex flex-col items-center justify-center gap-3 rounded-lg bg-neutral-950 p-3 lg:col-span-6">
                <video
                  key={selectedVideo.video_url}
                  controls
                  autoPlay
                  poster={selectedVideo.thumbnail_url || undefined}
                  src={selectedVideo.video_url}
                  className="max-h-[60vh] w-auto rounded"
                />
                <div className="flex w-full flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={selectedVideo.burned_subtitles !== false || burningVideoUrl === selectedVideo.video_url}
                    onClick={() => handleBurnSubtitlesForItem(selectedVideo)}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Type className="h-3.5 w-3.5" />
                    {burningVideoUrl === selectedVideo.video_url
                      ? "Añadiendo subtítulos..."
                      : selectedVideo.burned_subtitles === false
                        ? "Añadir subtítulos a este vídeo"
                        : "Vídeo ya con subtítulos"}
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedVideo.srt_url && (
                      <a
                        href={selectedVideo.srt_url}
                        className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                      >
                        <Download className="h-3.5 w-3.5" /> Descargar .SRT
                      </a>
                    )}
                    <a
                      href={`${selectedVideo.video_url.split("?")[0]}?download=1`}
                      className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                    >
                      <Download className="h-3.5 w-3.5" /> Descargar MP4
                    </a>
                  </div>
                </div>
              </div>
              <div className="space-y-4 text-xs lg:col-span-6">
                <div>
                  <h2 className="font-bold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>
                    Títulos sugeridos
                  </h2>
                  <div className="mt-1.5 space-y-1.5">
                    {(selectedVideo.metadata.titles || []).map((t, idx) => (
                      <div key={idx} className="studio-card-subtle flex items-center justify-between gap-2 px-3 py-2">
                        <span className="font-medium">{t}</span>
                        <button type="button" onClick={() => copyText(`t-${idx}`, t)} className="studio-btn-secondary inline-flex shrink-0 items-center gap-1 px-2 py-1">
                          {copiedKey === `t-${idx}` ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} Copiar
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
                <div>
                  <div className="flex items-center justify-between">
                    <h2 className="font-bold uppercase tracking-wide" style={{ color: "var(--ink-muted)" }}>Descripción</h2>
                    <button type="button" onClick={() => copyText("desc", selectedVideo.metadata.description || "")} className="font-semibold hover:underline" style={{ color: "var(--accent)" }}>
                      Copiar
                    </button>
                  </div>
                  <p className="studio-card-subtle mt-1 whitespace-pre-wrap p-3">{selectedVideo.metadata.description}</p>
                </div>
                {selectedVideo.license_warnings && selectedVideo.license_warnings.length > 0 && (
                  <div className="rounded border p-3" style={{ borderColor: "var(--warn)", backgroundColor: "var(--warn-soft)" }}>
                    <div className="flex items-center gap-1.5 font-bold">
                      <AlertTriangle className="h-3.5 w-3.5" /> Aviso de licencia
                    </div>
                    <ul className="mt-1 list-disc pl-4">
                      {selectedVideo.license_warnings.map((lw, i) => <li key={i}>{lw}</li>)}
                    </ul>
                  </div>
                )}
                {selectedVideo.visual_credits_audit && selectedVideo.visual_credits_audit.length > 0 && (
                  <div className="studio-card-subtle flex items-center justify-between p-3">
                    <span className="inline-flex items-center gap-1.5 font-semibold" style={{ color: "var(--ok)" }}>
                      <ShieldCheck className="h-4 w-4" /> {selectedVideo.visual_credits_audit.length} planos verificados
                    </span>
                    {selectedVideo.license_manifest_url && (
                      <a href={selectedVideo.license_manifest_url} className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1">
                        <Download className="h-3 w-3" /> .licencias.txt
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
