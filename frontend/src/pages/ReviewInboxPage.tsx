import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  ListChecks,
  Mic,
  Mic2,
  Pause,
  Play,
  RefreshCw,
  Save,
  Search,
  Sliders,
  Square,
  Upload,
  UploadCloud,
  Wand2,
  X,
} from "lucide-react";
import { api, clipTypeLabel, formatDuration } from "../api/client";
import { ImageEditorModal } from "../components/ImageEditorModal";
import type {
  AspectRatio,
  ClipCandidate,
  ContentHookConfig,
  JobState,
  PodcasterProfile,
  ReviewPoolItem,
  ShoppingListResponse,
  ShotAlternative,
  ShotReviewStatus,
  StockSearchResult,
  StoryboardShot,
} from "../types";

interface ReviewInboxPageProps {
  profiles: PodcasterProfile[];
  jobs: JobState[];
  initialJobId?: string | null;
  onJobUpdated: (job: JobState) => void;
  onJobsRefresh: () => void;
  onOpenActivity: (jobId: string) => void;
  onAnnounce: (msg: string) => void;
}

type InboxViewMode = "batch" | "per_video" | "shopping_list";
type BatchQuickFilter = "all" | "red" | "yellow";

interface PendingShotItem {
  key: string;
  job: JobState;
  profile?: PodcasterProfile;
  clip: ClipCandidate;
  shot: StoryboardShot;
  status: ShotReviewStatus;
}

interface ActiveModalTarget {
  job: JobState;
  clip: ClipCandidate;
  shot: StoryboardShot;
}

const SEMAPHORE_META: Record<
  ShotReviewStatus,
  { color: string; label: string; bg: string; cardBg: string; border: string; text: string }
> = {
  green: {
    color: "#16A34A",
    label: "Listo",
    bg: "var(--ok-soft)",
    cardBg: "rgba(22, 163, 74, 0.10)",
    border: "rgba(22, 163, 74, 0.45)",
    text: "var(--ok)",
  },
  yellow: {
    color: "#D97706",
    label: "Revisar",
    bg: "var(--warn-soft)",
    cardBg: "rgba(217, 119, 6, 0.11)",
    border: "rgba(217, 119, 6, 0.50)",
    text: "var(--warn)",
  },
  red: {
    color: "#DC2626",
    label: "Vacío",
    bg: "var(--danger-soft)",
    cardBg: "rgba(220, 38, 38, 0.11)",
    border: "rgba(220, 38, 38, 0.50)",
    text: "var(--danger)",
  },
};

const POOL_DRAG_PATH_MIME = "application/x-review-pool-path";
const POOL_DRAG_TITLE_MIME = "application/x-review-pool-title";
const IMG_FILE_RE = /\.(png|jpe?g|webp|avif|jfif|bmp|tiff?|gif|ico|heic|heif)$/i;
const VIDEO_FILE_RE = /\.(mp4|mov|webm|mkv|m4v)$/i;
const IMG_ACCEPT = ".png,.jpg,.jpeg,.webp,.avif,.jfif,.bmp,.tiff,.tif,.gif,.heic,.heif,image/*";
const SHOT_MEDIA_ACCEPT = ".png,.jpg,.jpeg,.webp,.avif,.jfif,.bmp,.tiff,.tif,.gif,.heic,.heif,.mp4,.mov,.webm,.mkv,.m4v,image/*,video/*";

const TRANSITION_LABELS: Record<string, string> = {
  cut: "Corte seco",
  fade: "Fundido",
  dissolve: "Disolver",
  fadeblack: "Fundido a negro",
  smoothleft: "Deslizar izq.",
  smoothright: "Deslizar der.",
  wipeleft: "Barrido izq.",
  wiperight: "Barrido der.",
};

const LAYOUT_LABELS: Record<string, string> = {
  fullscreen: "Pantalla completa",
  framed_backdrop: "Fondo vivo enmarcado",
  split_dual: "Doble imagen (comparar)",
};

const STYLE_LABELS: Record<string, string> = {
  documentary_cinematic: "Documental Cinematográfico",
  modern_editorial: "Editorial Moderno",
  dynamic_retention: "Retención Dinámica",
  clean_minimal: "Minimalista Limpio",
};

function shotHasAssignedMedia(shot: StoryboardShot): boolean {
  if (shot.source_type === "title_card" || shot.source_type === "quote_card") return true;
  if (shot.source_type === "manual_empty") return false;
  return Boolean(shot.local_media_path || shot.custom_image_filename);
}

interface PoolTreeNode {
  name: string;
  prefix: string[];
  children: Map<string, PoolTreeNode>;
  items: ReviewPoolItem[];
  totalCount: number;
}

function buildPoolTree(items: ReviewPoolItem[]): PoolTreeNode {
  const root: PoolTreeNode = {
    name: "root",
    prefix: [],
    children: new Map(),
    items: [],
    totalCount: 0,
  };
  for (const item of items) {
    const chain =
      item.folder_tree && item.folder_tree.length > 0
        ? item.folder_tree
        : [item.source === "ai" ? "Generadas con IA" : item.source === "stock" ? "Stock descargado" : "Subidas sueltas"];
    let cur = root;
    cur.totalCount += 1;
    chain.forEach((seg, idx) => {
      let child = cur.children.get(seg);
      if (!child) {
        child = {
          name: seg,
          prefix: chain.slice(0, idx + 1),
          children: new Map(),
          items: [],
          totalCount: 0,
        };
        cur.children.set(seg, child);
      }
      child.totalCount += 1;
      cur = child;
    });
    cur.items.push(item);
  }
  return root;
}

function StatusDot({ color }: { color: string }) {
  return (
    <svg className="h-2.5 w-2.5 shrink-0" viewBox="0 0 10 10" aria-hidden="true">
      <circle cx="5" cy="5" r="4.5" fill={color} />
    </svg>
  );
}

function resolveShotStatus(shot: StoryboardShot): ShotReviewStatus {
  if (shot.source_type === "manual_empty" || shot.review_status === "red") return "red";
  if (shot.review_status === "yellow") return "yellow";
  return "green";
}

function isVideoShot(shot: StoryboardShot): boolean {
  if (shot.source_type === "stock_video") return true;
  return VIDEO_FILE_RE.test(shot.local_media_path || "");
}

function shotSuggestionText(shot: StoryboardShot): string {
  const vs = (shot.visual_suggestion || "").trim();
  if (vs && !vs.startsWith("Imagen sobre:")) return vs;
  const sq = (shot.stock_query || "").trim();
  if (sq && sq.toLowerCase() !== "cinematic atmospheric scene") return `Imagen de ${sq}`;
  return "Sugerencia de imagen pendiente...";
}

function defaultAiPromptForShot(shot: StoryboardShot, profile?: PodcasterProfile): string {
  const base = (shot.visual_suggestion || shot.spoken_text || shot.reason || "").trim();
  const tone = (profile?.visual?.visual_tone || "cinematográfico realista").trim();
  if (!base) return `Escena ${tone}, sin texto ni marcas de agua`;
  return `${base} — estilo visual ${tone}, sin texto ni marcas de agua`;
}

export function ReviewInboxPage({
  profiles,
  jobs,
  initialJobId,
  onJobUpdated,
  onJobsRefresh,
  onOpenActivity,
  onAnnounce,
}: ReviewInboxPageProps) {
  const awaitingJobs = useMemo(
    () => jobs.filter((j) => j.status === "awaiting_review"),
    [jobs],
  );
  const profileMap = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);

  const [viewMode, setViewMode] = useState<InboxViewMode>("batch");
  const [quickFilter, setQuickFilter] = useState<BatchQuickFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [episodeFilter, setEpisodeFilter] = useState<string>("all");
  const [collapsedVideos, setCollapsedVideos] = useState<Record<string, boolean>>({});
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [renderingBatch, setRenderingBatch] = useState(false);
  const [enrichingSuggestions, setEnrichingSuggestions] = useState(false);
  const enrichedOnceRef = useRef<Set<string>>(new Set());

  // Content Hook card state (recording, drafts, style customization, drag)
  const [hookTextDrafts, setHookTextDrafts] = useState<Record<string, string>>({});
  const [hookBusyKey, setHookBusyKey] = useState<string | null>(null);
  const [hookDragKey, setHookDragKey] = useState<string | null>(null);
  const [hookStyleOpen, setHookStyleOpen] = useState<Record<string, boolean>>({});
  const [recordingHookKey, setRecordingHookKey] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<BlobPart[]>([]);

  // Image Pool (right-hand vertical bank + folder link / multi-upload auto-assign)
  const [poolItems, setPoolItems] = useState<ReviewPoolItem[]>([]);
  const [linkedFolders, setLinkedFolders] = useState<string[]>([]);
  const [poolBusy, setPoolBusy] = useState(false);
  const [poolDragOver, setPoolDragOver] = useState(false);
  const [showLinkFolderInput, setShowLinkFolderInput] = useState(false);
  const [linkFolderInput, setLinkFolderInput] = useState("");
  const [poolSearch, setPoolSearch] = useState("");
  const [collapsedPoolFolders, setCollapsedPoolFolders] = useState<Record<string, boolean>>({});
  const [horizontalFolderFilter, setHorizontalFolderFilter] = useState<string>("all");
  const poolFilesInputRef = useRef<HTMLInputElement | null>(null);
  const poolFolderInputRef = useRef<HTMLInputElement | null>(null);
  const perVideoFolderInputRef = useRef<HTMLInputElement | null>(null);
  const [perVideoFolderTarget, setPerVideoFolderTarget] = useState<{ jobId: string; clipId: string } | null>(null);

  // Multi-shot selection & bulk actions
  const [selectedShotKeys, setSelectedShotKeys] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  // Pre-rendered player pause-on-missing-image state
  const [prerenderPlaying, setPrerenderPlaying] = useState(false);
  const [prerenderPausedForMissing, setPrerenderPausedForMissing] = useState<string | null>(null);
  const [prerenderDragOver, setPrerenderDragOver] = useState(false);

  // Shopping list view
  const [shoppingList, setShoppingList] = useState<ShoppingListResponse | null>(null);
  const [shoppingLoading, setShoppingLoading] = useState(false);
  const [shoppingIncludeAll, setShoppingIncludeAll] = useState(false);

  // Audio snippet player for Batch cards
  const snippetAudioRef = useRef<HTMLAudioElement | null>(null);
  const [playingSnippetKey, setPlayingSnippetKey] = useState<string | null>(null);
  const snippetEndRef = useRef<number>(0);

  // Stock search modal
  const [stockTarget, setStockTarget] = useState<ActiveModalTarget | null>(null);
  const [stockQuery, setStockQuery] = useState("");
  const [stockResults, setStockResults] = useState<StockSearchResult[]>([]);
  const [stockLoading, setStockLoading] = useState(false);
  const [stockApplyingId, setStockApplyingId] = useState<string | null>(null);

  // AI image generation modal
  const [aiTarget, setAiTarget] = useState<ActiveModalTarget | null>(null);
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiGenerating, setAiGenerating] = useState(false);

  // Per-video fine review state
  const [selectedVideoKey, setSelectedVideoKey] = useState<string>("");
  const [selectedShotId, setSelectedShotId] = useState<string>("");
  const [previewTime, setPreviewTime] = useState(0);
  const [savingVideo, setSavingVideo] = useState(false);
  const [subtitleEdits, setSubtitleEdits] = useState<Record<number, string>>({});
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const needIds = awaitingJobs
      .filter(
        (j) =>
          !enrichedOnceRef.current.has(j.job_id) &&
          j.clips.some(
            (c) =>
              c.enabled &&
              c.storyboard?.shots.some((sh) => {
                const vs = (sh.visual_suggestion || "").trim();
                return !vs || vs.startsWith("Imagen sobre:");
              }),
          ),
      )
      .map((j) => j.job_id);
    if (needIds.length === 0) return;
    needIds.forEach((id) => enrichedOnceRef.current.add(id));
    setEnrichingSuggestions(true);
    api
      .enrichReviewSuggestions({ job_ids: needIds, force: false })
      .then((res) => {
        for (const j of res.jobs || []) onJobUpdated(j);
      })
      .catch(() => {})
      .finally(() => setEnrichingSuggestions(false));
  }, [awaitingJobs]);

  // All pending videos
  const pendingVideos = useMemo(() => {
    const list: {
      vKey: string;
      job: JobState;
      profile?: PodcasterProfile;
      clip: ClipCandidate;
      redCount: number;
      yellowCount: number;
      greenCount: number;
      shots: PendingShotItem[];
    }[] = [];
    for (const job of awaitingJobs) {
      const prof = profileMap.get(job.profile_id);
      for (const clip of job.clips) {
        if (!clip.enabled || !clip.storyboard || clip.render_completed) continue;
        let redCount = 0;
        let yellowCount = 0;
        let greenCount = 0;
        const shots: PendingShotItem[] = [];
        for (const sh of clip.storyboard.shots) {
          const st = resolveShotStatus(sh);
          if (st === "red") redCount += 1;
          else if (st === "yellow") yellowCount += 1;
          else greenCount += 1;
          shots.push({
            key: `${job.job_id}::${clip.id}::${sh.id}`,
            job,
            profile: prof,
            clip,
            shot: sh,
            status: st,
          });
        }
        list.push({
          vKey: `${job.job_id}::${clip.id}`,
          job,
          profile: prof,
          clip,
          redCount,
          yellowCount,
          greenCount,
          shots,
        });
      }
    }
    return list;
  }, [awaitingJobs, profileMap]);

  const allShotItems = useMemo(
    () => pendingVideos.flatMap((v) => v.shots),
    [pendingVideos],
  );

  const isClipHookReady = (c: ClipCandidate): boolean => {
    const ch = c.content_hook;
    if (!ch || !ch.enabled) return true;
    if (!ch.audio_path) return false;
    if (ch.visual_mode === "custom_image" && !ch.image_path) return false;
    return true;
  };

  const readyJobs = useMemo(
    () =>
      awaitingJobs.filter((j) => {
        const enabledClips = j.clips.filter((c) => c.enabled && !c.render_completed);
        if (enabledClips.length === 0) return false;
        return !enabledClips.some(
          (c) =>
            c.storyboard?.shots.some((sh) => resolveShotStatus(sh) === "red") ||
            !isClipHookReady(c),
        );
      }),
    [awaitingJobs],
  );

  const readyVideosCount = useMemo(
    () => readyJobs.reduce((acc, j) => acc + j.clips.filter((c) => c.enabled && !c.render_completed).length, 0),
    [readyJobs],
  );

  const totalRedCount = useMemo(
    () => allShotItems.filter((it) => it.status === "red").length,
    [allShotItems],
  );
  const totalYellowCount = useMemo(
    () => allShotItems.filter((it) => it.status === "yellow").length,
    [allShotItems],
  );

  // Select initial video for Per-video view
  useEffect(() => {
    if (pendingVideos.length === 0) {
      setSelectedVideoKey("");
      return;
    }
    if (initialJobId) {
      const match = pendingVideos.find((v) => v.job.job_id === initialJobId);
      if (match && !selectedVideoKey) {
        setSelectedVideoKey(match.vKey);
        return;
      }
    }
    if (!selectedVideoKey || !pendingVideos.some((v) => v.vKey === selectedVideoKey)) {
      setSelectedVideoKey(pendingVideos[0].vKey);
    }
  }, [pendingVideos, initialJobId, selectedVideoKey]);

  const activeVideoEntry = useMemo(
    () => pendingVideos.find((v) => v.vKey === selectedVideoKey) || pendingVideos[0] || null,
    [pendingVideos, selectedVideoKey],
  );

  const activeProfileId = useMemo(
    () =>
      projectFilter !== "all"
        ? projectFilter
        : activeVideoEntry?.job.profile_id || awaitingJobs[0]?.profile_id || undefined,
    [projectFilter, activeVideoEntry?.job.profile_id, awaitingJobs],
  );

  const loadPool = async () => {
    try {
      const res = await api.getReviewPool(undefined, activeProfileId);
      setPoolItems(res.items || []);
      setLinkedFolders(res.linked_folders || []);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    loadPool();
  }, [awaitingJobs.length, activeProfileId]);

  useEffect(() => {
    if (!activeVideoEntry) {
      setSubtitleEdits({});
      setSelectedShotId("");
      return;
    }
    const mapSub: Record<number, string> = {};
    for (const ln of activeVideoEntry.clip.subtitle_lines || []) {
      mapSub[ln.index] = ln.text;
    }
    setSubtitleEdits(mapSub);
    const firstShot = activeVideoEntry.clip.storyboard?.shots[0]?.id || "";
    if (!selectedShotId || !activeVideoEntry.clip.storyboard?.shots.some((s) => s.id === selectedShotId)) {
      setSelectedShotId(firstShot);
    }
  }, [activeVideoEntry?.vKey]);

  // Snippet audio stop watcher
  useEffect(() => {
    const el = snippetAudioRef.current;
    if (!el) return;
    const onTime = () => {
      if (playingSnippetKey && el.currentTime >= snippetEndRef.current) {
        el.pause();
        setPlayingSnippetKey(null);
      }
    };
    const onEnded = () => setPlayingSnippetKey(null);
    el.addEventListener("timeupdate", onTime);
    el.addEventListener("ended", onEnded);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      el.removeEventListener("ended", onEnded);
    };
  }, [playingSnippetKey]);

  const loadShoppingList = async (includeAll = shoppingIncludeAll) => {
    if (awaitingJobs.length === 0) {
      setShoppingList({ items: [], text: "", total_images_needed: 0 });
      return;
    }
    setShoppingLoading(true);
    try {
      const targetJobIds =
        episodeFilter !== "all"
          ? [episodeFilter]
          : projectFilter !== "all"
            ? awaitingJobs.filter((j) => j.profile_id === projectFilter).map((j) => j.job_id)
            : undefined;
      const res = await api.getReviewShoppingList({
        job_ids: targetJobIds,
        include_all: includeAll,
      });
      setShoppingList(res);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo generar la lista de imágenes.");
    } finally {
      setShoppingLoading(false);
    }
  };

  useEffect(() => {
    if (viewMode === "shopping_list") {
      loadShoppingList(shoppingIncludeAll);
    }
  }, [viewMode, shoppingIncludeAll, projectFilter, episodeFilter, awaitingJobs.length]);

  const activeProjectsInInbox = useMemo(() => {
    const seen = new Map<string, string>();
    for (const j of awaitingJobs) {
      const p = profileMap.get(j.profile_id);
      seen.set(j.profile_id, p?.name || j.profile_id);
    }
    return Array.from(seen.entries());
  }, [awaitingJobs, profileMap]);

  const groupedFilteredVideos = useMemo(() => {
    return pendingVideos
      .filter((v) => {
        if (projectFilter !== "all" && v.job.profile_id !== projectFilter) return false;
        if (episodeFilter !== "all" && v.job.job_id !== episodeFilter) return false;
        return true;
      })
      .map((v) => ({
        ...v,
        filteredShots: v.shots.filter((it) => (quickFilter === "all" ? true : it.status === quickFilter)),
      }))
      .filter((v) => v.filteredShots.length > 0);
  }, [pendingVideos, quickFilter, projectFilter, episodeFilter]);

  const currentShotInPreview = useMemo(() => {
    if (!activeVideoEntry?.clip.storyboard) return null;
    const shots = activeVideoEntry.clip.storyboard.shots;
    const byTime = shots.find((s) => previewTime >= s.start && previewTime <= s.end);
    if (byTime) return byTime;
    return shots.find((s) => s.id === selectedShotId) || shots[0] || null;
  }, [activeVideoEntry, previewTime, selectedShotId]);

  const activeEditSubtitles = useMemo(() => {
    if (!activeVideoEntry) return [];
    const lines = activeVideoEntry.clip.subtitle_lines || [];
    if (currentShotInPreview) {
      const overlapping = lines.filter(
        (ln) => ln.end > currentShotInPreview.start + 0.05 && ln.start < currentShotInPreview.end - 0.05,
      );
      if (overlapping.length > 0) return overlapping;
    }
    const atTime = lines.find((ln) => previewTime >= ln.start && previewTime <= ln.end);
    return atTime ? [atTime] : [];
  }, [activeVideoEntry, currentShotInPreview, previewTime]);

  const filteredPoolItems = useMemo(() => {
    const q = poolSearch.trim().toLowerCase();
    if (!q) return poolItems;
    return poolItems.filter(
      (it) =>
        it.title.toLowerCase().includes(q) ||
        it.filename.toLowerCase().includes(q) ||
        (it.group_key || "").toLowerCase().includes(q),
    );
  }, [poolItems, poolSearch]);

  const poolTree = useMemo(() => buildPoolTree(filteredPoolItems), [filteredPoolItems]);

  const horizontalFolderOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of poolItems) {
      const rootFolder = it.folder_tree?.[0] || "Subidas sueltas";
      set.add(rootFolder);
    }
    return Array.from(set);
  }, [poolItems]);

  const horizontalPoolItems = useMemo(() => {
    if (horizontalFolderFilter === "all") return poolItems;
    return poolItems.filter((it) => (it.folder_tree?.[0] || "Subidas sueltas") === horizontalFolderFilter);
  }, [poolItems, horizontalFolderFilter]);

  /* ------------------------- Handlers ------------------------- */

  const togglePlaySnippet = (item: PendingShotItem) => {
    const el = snippetAudioRef.current;
    if (!el) return;
    if (playingSnippetKey === item.key) {
      el.pause();
      setPlayingSnippetKey(null);
      return;
    }
    const audioUrl = `/api/media/processing/${encodeURIComponent(item.job.job_id)}/clips/${encodeURIComponent(item.clip.id)}/preview.mp3`;
    if (el.src !== new URL(audioUrl, window.location.origin).href) {
      el.src = audioUrl;
    }
    snippetEndRef.current = Math.max(item.shot.start + 0.5, item.shot.end);
    el.currentTime = Math.max(0, item.shot.start);
    el.play().catch(() => {});
    setPlayingSnippetKey(item.key);
  };

  const [editTarget, setEditTarget] = useState<{ jobId: string; clipId: string; shotId: string } | null>(null);
  const editJob = editTarget ? jobs.find((j) => j.job_id === editTarget.jobId) : undefined;
  const editShot = editTarget
    ? editJob?.clips.find((c) => c.id === editTarget.clipId)?.storyboard?.shots.find((s) => s.id === editTarget.shotId)
    : undefined;
  const editRev = `${editJob?.updated_at || ""}_${editShot?.custom_image_id || editShot?.custom_image_filename || ""}`;
  const editSrc = editTarget
    ? api.shotPreviewUrl(editTarget.jobId, editTarget.clipId, editTarget.shotId, editRev)
    : null;
  const editTitle = editShot ? shotSuggestionText(editShot) : "Editar imagen";

  const handleUploadImageForShot = async (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    file: File | undefined,
  ) => {
    if (!file) return;
    if (!IMG_FILE_RE.test(file.name) && !VIDEO_FILE_RE.test(file.name) && !file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      onAnnounce("Formato no soportado. Sube una imagen o vídeo (.mp4, .mov, .webm).");
      return;
    }
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.uploadShotImage(job.job_id, clip.id, shot.id, file);
      onJobUpdated(updated);
      loadPool();
      const labelWord = VIDEO_FILE_RE.test(file.name) || file.type.startsWith("video/") ? "Vídeo" : "Imagen";
      onAnnounce(`${labelWord} aplicado en ${clip.metadata.titles?.[0] || clip.slug} (${shot.id}).`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo subir el recurso.");
    } finally {
      setBusyKey(null);
    }
  };

  const [presentationDrafts, setPresentationDrafts] = useState<
    Record<
      string,
      {
        end_callout_label: string;
        end_callout_value: string;
        primary_label: string;
        secondary_label: string;
        card_title: string;
        card_subtitle: string;
      }
    >
  >({});

  const getPresentationDraft = (shotKey: string, shot: StoryboardShot) =>
    presentationDrafts[shotKey] || {
      end_callout_label: shot.end_callout_label || "",
      end_callout_value: shot.end_callout_value || "",
      primary_label: shot.primary_label || "",
      secondary_label: shot.secondary_label || "",
      card_title: shot.card_title || "",
      card_subtitle: shot.card_subtitle || "",
    };

  const setPresentationField = (
    shotKey: string,
    shot: StoryboardShot,
    field: "end_callout_label" | "end_callout_value" | "primary_label" | "secondary_label" | "card_title" | "card_subtitle",
    val: string,
  ) => {
    setPresentationDrafts((prev) => ({
      ...prev,
      [shotKey]: {
        ...(prev[shotKey] || {
          end_callout_label: shot.end_callout_label || "",
          end_callout_value: shot.end_callout_value || "",
          primary_label: shot.primary_label || "",
          secondary_label: shot.secondary_label || "",
          card_title: shot.card_title || "",
          card_subtitle: shot.card_subtitle || "",
        }),
        [field]: val,
      },
    }));
  };

  const handleUpdateShotPresentation = async (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    payload: Parameters<typeof api.updateShotPresentation>[3],
  ) => {
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.updateShotPresentation(job.job_id, clip.id, shot.id, payload);
      onJobUpdated(updated);
      setPresentationDrafts((prev) => {
        if (!prev[key]) return prev;
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      onAnnounce(`Presentación en pantalla actualizada (${shot.id}).`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo actualizar la presentación.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleUploadSecondaryForShot = async (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    file: File | undefined,
  ) => {
    if (!file) return;
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.uploadShotSecondaryImage(job.job_id, clip.id, shot.id, file);
      onJobUpdated(updated);
      onAnnounce(`Segunda imagen de comparación aplicada en ${shot.id}.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo subir la segunda imagen.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleDropSecondaryOnShot = async (
    e: DragEvent<HTMLElement>,
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    const poolPath = e.dataTransfer.getData(POOL_DRAG_PATH_MIME);
    if (poolPath) {
      await handleUpdateShotPresentation(job, clip, shot, {
        secondary_media_path: poolPath,
        composition_layout: "split_dual",
      });
      return;
    }
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleUploadSecondaryForShot(job, clip, shot, file);
    }
  };

  const handleDropOnShot = async (
    e: DragEvent<HTMLElement>,
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
  ) => {
    e.preventDefault();
    setDragKey(null);
    const poolPath = e.dataTransfer.getData(POOL_DRAG_PATH_MIME);
    if (poolPath) {
      const poolTitle = e.dataTransfer.getData(POOL_DRAG_TITLE_MIME);
      const key = `${job.job_id}::${clip.id}::${shot.id}`;
      setBusyKey(key);
      try {
        const updated = await api.assignShotFromPath({
          job_id: job.job_id,
          clip_id: clip.id,
          shot_id: shot.id,
          abs_path: poolPath,
          title: poolTitle || undefined,
        });
        onJobUpdated(updated);
        onAnnounce(`Imagen «${poolTitle || shot.id}» asignada.`);
      } catch (err) {
        onAnnounce(err instanceof Error ? err.message : "No se pudo asignar la imagen.");
      } finally {
        setBusyKey(null);
      }
      return;
    }
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleUploadImageForShot(job, clip, shot, file);
    }
  };

  const handleApplyAlternative = async (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    alt: ShotAlternative
  ) => {
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.assignShotFromPath({
        job_id: job.job_id,
        clip_id: clip.id,
        shot_id: shot.id,
        abs_path: alt.abs_path,
        title: alt.title || alt.filename,
        match_score: alt.match_score,
      });
      onJobUpdated(updated);
      onAnnounce(`Alternativa «${alt.title || alt.filename}» aplicada.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo aplicar la alternativa.");
    } finally {
      setBusyKey(null);
    }
  };

  const currentSubtitleInPreview = useMemo(() => {
    if (!activeVideoEntry) return "";
    const lines = activeVideoEntry.clip.subtitle_lines || [];
    const hit = lines.find((ln) => previewTime >= ln.start && previewTime <= ln.end);
    if (hit) return subtitleEdits[hit.index] ?? hit.text;
    if (currentShotInPreview) {
      const shHit = lines.find(
        (ln) => ln.start >= currentShotInPreview.start - 0.3 && ln.start <= currentShotInPreview.end,
      );
      if (shHit) return subtitleEdits[shHit.index] ?? shHit.text;
    }
    return "";
  }, [activeVideoEntry, previewTime, subtitleEdits, currentShotInPreview]);

  const handlePoolFilesUpload = async (
    fileList: FileList | File[] | null,
    target?: { jobId: string; clipId: string } | null,
  ) => {
    if (!fileList) return;
    const imgs = Array.from(fileList).filter((f) => IMG_FILE_RE.test(f.name));
    if (imgs.length === 0) {
      onAnnounce("No se encontraron imágenes válidas.");
      return;
    }
    setPoolBusy(true);
    try {
      const res = await api.uploadReviewPool(imgs, {
        autoAssign: true,
        overwriteYellow: Boolean(target),
        overwriteGreen: false,
        jobIds: target ? [target.jobId] : undefined,
        clipIds: target ? [target.clipId] : undefined,
        profileId: activeProfileId,
      });
      setPoolItems(res.pool || []);
      for (const j of res.jobs || []) {
        onJobUpdated(j);
      }
      onJobsRefresh();
      onAnnounce(
        `${res.uploaded_count} ${res.uploaded_count === 1 ? "imagen subida" : "imágenes subidas"} · ${res.assigned_count} escena(s) asignadas automáticamente.`,
      );
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error subiendo imágenes al banco.");
    } finally {
      setPoolBusy(false);
    }
  };

  const handleLinkFolder = async (
    explicitPath?: string,
    target?: { jobId: string; clipId: string } | null,
  ) => {
    let targetDir = (explicitPath || "").trim();
    if (!targetDir) {
      try {
        const picked = await api.pickFolder();
        if (picked.path) targetDir = picked.path;
      } catch {
        setShowLinkFolderInput(true);
        return;
      }
    }
    if (!targetDir) {
      setShowLinkFolderInput(true);
      return;
    }
    setPoolBusy(true);
    try {
      const res = await api.linkReviewPoolFolder({
        folder_path: targetDir,
        auto_assign: true,
        overwrite_yellow: Boolean(target),
        overwrite_green: false,
        job_ids: target ? [target.jobId] : undefined,
        clip_ids: target ? [target.clipId] : undefined,
        profile_id: activeProfileId,
      });
      setPoolItems(res.pool || []);
      for (const j of res.jobs || []) {
        onJobUpdated(j);
      }
      onJobsRefresh();
      setShowLinkFolderInput(false);
      setLinkFolderInput("");
      loadPool();
      onAnnounce(
        `Carpeta enlazada (${res.found_count} fotos) · ${res.assigned_count} escena(s) completadas automáticamente.`,
      );
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo enlazar la carpeta.");
    } finally {
      setPoolBusy(false);
    }
  };

  const handleRemovePoolItem = async (absPath: string) => {
    setPoolBusy(true);
    try {
      const res = await api.removeReviewPoolItem(absPath, activeProfileId);
      setPoolItems(res.pool || []);
      setLinkedFolders(res.linked_folders || []);
      onAnnounce("Imagen eliminada del banco.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo quitar la imagen.");
    } finally {
      setPoolBusy(false);
    }
  };

  const handleRemovePoolFolder = async (prefix: string[]) => {
    setPoolBusy(true);
    try {
      const res = await api.removeReviewPoolFolder(prefix, activeProfileId);
      setPoolItems(res.pool || []);
      setLinkedFolders(res.linked_folders || []);
      onAnnounce(`Carpeta «${prefix[prefix.length - 1]}» quitada del banco.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo quitar la carpeta.");
    } finally {
      setPoolBusy(false);
    }
  };

  const toggleShotSelected = (key: string) => {
    setSelectedShotKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectVideoShots = (shots: PendingShotItem[], mode: "all" | "green" | "yellow" | "none") => {
    setSelectedShotKeys((prev) => {
      const next = new Set(prev);
      for (const it of shots) next.delete(it.key);
      if (mode !== "none") {
        for (const it of shots) {
          if (mode === "all" || it.status === mode) next.add(it.key);
        }
      }
      return next;
    });
  };

  const handleBulkShotsAction = async (action: "mark_yellow" | "clear_image" | "approve_green") => {
    if (selectedShotKeys.size === 0) return;
    const targets = Array.from(selectedShotKeys)
      .map((k) => {
        const [job_id, clip_id, shot_id] = k.split("::");
        return job_id && clip_id && shot_id ? { job_id, clip_id, shot_id } : null;
      })
      .filter((x): x is { job_id: string; clip_id: string; shot_id: string } => Boolean(x));
    if (targets.length === 0) return;

    setBulkBusy(true);
    try {
      const res = await api.bulkUpdateReviewShots({ action, targets });
      for (const j of res.jobs || []) onJobUpdated(j);
      setSelectedShotKeys(new Set());
      onAnnounce(`Actualizadas ${res.updated_count} escena(s) en bloque.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo aplicar la acción en bloque.");
    } finally {
      setBulkBusy(false);
    }
  };

  const handleAssignPoolItemToShot = async (
    poolImg: ReviewPoolItem,
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    resumePlaybackAfter = false,
  ) => {
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.assignShotFromPath({
        job_id: job.job_id,
        clip_id: clip.id,
        shot_id: shot.id,
        abs_path: poolImg.abs_path,
        title: poolImg.title || undefined,
      });
      onJobUpdated(updated);
      if (prerenderPausedForMissing === shot.id) {
        setPrerenderPausedForMissing(null);
      }
      if (resumePlaybackAfter && previewAudioRef.current) {
        previewAudioRef.current.play().catch(() => {});
        setPrerenderPlaying(true);
      }
      onAnnounce(`Imagen «${poolImg.title}» aplicada.`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo asignar la imagen.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveYellowShot = async (job: JobState, clip: ClipCandidate, shot: StoryboardShot) => {
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    setBusyKey(key);
    try {
      const updated = await api.assignShotAsset(job.job_id, clip.id, shot.id, { approve_current: true });
      onJobUpdated(updated);
      onAnnounce("Plano validado en verde.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo validar el plano.");
    } finally {
      setBusyKey(null);
    }
  };

  const openStockSearchModal = async (job: JobState, clip: ClipCandidate, shot: StoryboardShot) => {
    const initialQ = (shot.stock_query || "cinematic scene").trim();
    setStockTarget({ job, clip, shot });
    setStockQuery(initialQ);
    setStockResults([]);
    setStockLoading(true);
    try {
      const res = await api.searchStockAssets(initialQ, clip.aspect_ratio as AspectRatio, job.profile_id);
      setStockResults(res.results || []);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error buscando en stock.");
    } finally {
      setStockLoading(false);
    }
  };

  const runStockSearch = async () => {
    if (!stockTarget || !stockQuery.trim()) return;
    setStockLoading(true);
    try {
      const res = await api.searchStockAssets(
        stockQuery.trim(),
        stockTarget.clip.aspect_ratio as AspectRatio,
        stockTarget.job.profile_id,
      );
      setStockResults(res.results || []);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error buscando en stock.");
    } finally {
      setStockLoading(false);
    }
  };

  const applyStockCandidate = async (cand: StockSearchResult) => {
    if (!stockTarget) return;
    setStockApplyingId(cand.asset_id);
    try {
      const updated = await api.assignShotAsset(
        stockTarget.job.job_id,
        stockTarget.clip.id,
        stockTarget.shot.id,
        { stock_candidate: cand, stock_query: stockQuery.trim() || stockTarget.shot.stock_query },
      );
      onJobUpdated(updated);
      setStockTarget(null);
      loadPool();
      onAnnounce("Recurso de stock aplicado al plano.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo descargar el recurso de stock.");
    } finally {
      setStockApplyingId(null);
    }
  };

  const openAiModal = (job: JobState, clip: ClipCandidate, shot: StoryboardShot) => {
    const prof = profileMap.get(job.profile_id);
    setAiTarget({ job, clip, shot });
    setAiPrompt(defaultAiPromptForShot(shot, prof));
  };

  const handleGenerateAiForShot = async () => {
    if (!aiTarget || !aiPrompt.trim()) return;
    setAiGenerating(true);
    try {
      const res = await api.generateShotAIImage(
        aiTarget.job.job_id,
        aiTarget.clip.id,
        aiTarget.shot.id,
        { prompt: aiPrompt.trim() },
      );
      onJobUpdated(res.job);
      loadPool();
      setAiTarget(null);
      onAnnounce("Imagen IA generada, añadida al banco y aplicada.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudo generar la imagen IA.");
    } finally {
      setAiGenerating(false);
    }
  };

  const handleRenderBatch = async () => {
    if (readyJobs.length === 0) return;
    setRenderingBatch(true);
    try {
      const res = await api.renderReviewBatch(readyJobs.map((j) => j.job_id));
      for (const j of res.jobs) {
        onJobUpdated(j);
      }
      onJobsRefresh();
      onAnnounce(`Renderizando lote: ${res.queued_videos_count} vídeos enviados a producción.`);
      if (res.jobs[0]) {
        onOpenActivity(res.jobs[0].job_id);
      }
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error al lanzar el renderizado del lote.");
    } finally {
      setRenderingBatch(false);
    }
  };

  const handleSavePerVideoSubtitles = async (andRender = false) => {
    if (!activeVideoEntry) return;
    const { job, clip } = activeVideoEntry;
    setSavingVideo(true);
    try {
      const updatedClips = job.clips.map((c) => {
        if (c.id !== clip.id) return { id: c.id };
        return {
          id: c.id,
          enabled: c.enabled,
          subtitle_lines: c.subtitle_lines.map((ln) => ({
            ...ln,
            text: subtitleEdits[ln.index] ?? ln.text,
          })),
        };
      });
      let updated = await api.saveReviewEdits(job.job_id, updatedClips);
      if (andRender) {
        updated = await api.renderSingleReviewClip(job.job_id, clip.id);
        onAnnounce("Vídeo enviado a renderizar.");
        onJobsRefresh();
      } else {
        onAnnounce("Subtítulos guardados.");
      }
      onJobUpdated(updated);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error guardando cambios.");
    } finally {
      setSavingVideo(false);
    }
  };

  const handleDownloadShoppingTxt = () => {
    if (!shoppingList || !shoppingList.text) return;
    const blob = new Blob([shoppingList.text + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "lista_imagenes.txt";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onAnnounce("Lista descargada como lista_imagenes.txt.");
  };

  const handleCopyShoppingTxt = async () => {
    if (!shoppingList || !shoppingList.text) return;
    try {
      await navigator.clipboard.writeText(shoppingList.text);
      onAnnounce("Lista copiada al portapapeles.");
    } catch {
      onAnnounce("No se pudo copiar automáticamente.");
    }
  };

  const handleRegenerateSuggestions = async () => {
    const ids =
      episodeFilter !== "all"
        ? [episodeFilter]
        : projectFilter !== "all"
          ? awaitingJobs.filter((j) => j.profile_id === projectFilter).map((j) => j.job_id)
          : awaitingJobs.map((j) => j.job_id);
    if (ids.length === 0) return;
    setEnrichingSuggestions(true);
    try {
      const res = await api.enrichReviewSuggestions({ job_ids: ids, force: true });
      for (const j of res.jobs || []) onJobUpdated(j);
      onAnnounce(`Sugerencias visuales regeneradas en ${res.updated_jobs_count} trabajo(s).`);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudieron regenerar las sugerencias.");
    } finally {
      setEnrichingSuggestions(false);
    }
  };

  const stopHookRecording = () => {
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      /* ignore */
    }
    setRecordingHookKey(null);
  };

  const startHookRecording = async (job: JobState, clip: ClipCandidate) => {
    const hKey = `${job.job_id}::${clip.id}`;
    if (recordingHookKey === hKey) {
      stopHookRecording();
      return;
    }
    if (recordingHookKey) {
      stopHookRecording();
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      onAnnounce("Tu navegador no permite grabar micrófono aquí. Usa «Subir audio» o «Locución IA».");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordedChunksRef.current = [];
      const rec = new MediaRecorder(stream);
      mediaRecorderRef.current = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        mediaStreamRef.current = null;
        const blob = new Blob(recordedChunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 128) return;
        const ext = (rec.mimeType || "").includes("ogg") ? "ogg" : "webm";
        const file = new File([blob], `gancho_grabado.${ext}`, { type: blob.type });
        setHookBusyKey(hKey);
        try {
          const updated = await api.uploadContentHookAudio(job.job_id, clip.id, file, "recorded");
          onJobUpdated(updated);
          onAnnounce("Gancho grabado y aplicado.");
        } catch (err) {
          onAnnounce(err instanceof Error ? err.message : "No se pudo guardar el audio grabado.");
        } finally {
          setHookBusyKey(null);
        }
      };
      rec.start();
      setRecordingHookKey(hKey);
    } catch {
      onAnnounce("Permiso de micrófono denegado o no disponible.");
    }
  };

  const renderContentHookCard = (job: JobState, clip: ClipCandidate) => {
    const isContentCreation = job.project_type === "content_creation" || clip.clip_type === "full_content";
    if (!isContentCreation) return null;
    const prof = profileMap.get(job.profile_id);
    const hKey = `${job.job_id}::${clip.id}`;
    const hook: ContentHookConfig = clip.content_hook || {
      enabled: false,
      suggested_text:
        clip.metadata.hook_text || clip.metadata.cliffhanger_question || clip.metadata.titles?.[0] || "",
      text: clip.metadata.hook_text || clip.metadata.cliffhanger_question || clip.metadata.titles?.[0] || "",
      audio_mode: "none",
      audio_path: null,
      audio_duration_sec: 0,
      visual_mode: "standard_design",
      image_path: null,
      style_override: null,
    };
    const draftText = hookTextDrafts[hKey] ?? (hook.text || hook.suggested_text || "");
    const isBusy = hookBusyKey === hKey;
    const isRec = recordingHookKey === hKey;
    const isDrag = hookDragKey === hKey;
    const ov = hook.style_override || {};
    const usingDefaults = ov.use_project_defaults !== false;
    const styleExpanded = Boolean(hookStyleOpen[hKey]);
    const hasAudio = Boolean(hook.audio_path);
    const hasImage = Boolean(hook.image_path);
    const hookMissingReq =
      hook.enabled && (!hasAudio || (hook.visual_mode === "custom_image" && !hasImage));

    const saveHookPatch = async (patch: Parameters<typeof api.updateContentHook>[2], msg?: string) => {
      setHookBusyKey(hKey);
      try {
        const upd = await api.updateContentHook(job.job_id, clip.id, patch);
        onJobUpdated(upd);
        if (msg) onAnnounce(msg);
      } catch (err) {
        onAnnounce(err instanceof Error ? err.message : "No se pudo actualizar el gancho.");
      } finally {
        setHookBusyKey(null);
      }
    };

    return (
      <article
        key={`${hKey}::hook`}
        className="flex flex-col justify-between gap-3 rounded-lg p-3.5 text-xs transition"
        style={{
          border: "2px solid #F59E0B",
          backgroundColor: "rgba(245, 158, 11, 0.14)",
        }}
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[10px] font-extrabold uppercase tracking-wide"
              style={{ backgroundColor: "rgba(245, 158, 11, 0.25)", color: "#F59E0B" }}
            >
              <StatusDot color="#F59E0B" />
              GANCHO detectado · Opcional
            </span>

            <button
              type="button"
              role="switch"
              aria-checked={hook.enabled}
              disabled={isBusy}
              onClick={() =>
                saveHookPatch(
                  { enabled: !hook.enabled, text: draftText },
                  !hook.enabled ? "Gancho activado para este vídeo." : "Gancho desactivado.",
                )
              }
              className="inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] font-bold transition"
              style={{
                borderColor: hook.enabled ? "#F59E0B" : "var(--border-strong)",
                backgroundColor: hook.enabled ? "#D97706" : "var(--bg-surface)",
                color: hook.enabled ? "#FFFFFF" : "var(--ink-secondary)",
              }}
            >
              <span>{hook.enabled ? "Activado" : "Desactivado"}</span>
            </button>
          </div>

          <p className="text-[11px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
            Este puede ser un buen gancho para el vídeo:
          </p>

          <div className="flex gap-1.5">
            <textarea
              rows={2}
              value={draftText}
              onChange={(e) => setHookTextDrafts((prev) => ({ ...prev, [hKey]: e.target.value }))}
              placeholder="Escribe o edita la frase del gancho..."
              className="studio-input flex-1 px-2.5 py-1.5 text-xs font-semibold"
            />
            {draftText.trim() !== (hook.text || "").trim() && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => saveHookPatch({ text: draftText }, "Texto del gancho guardado.")}
                className="studio-btn-primary self-start px-2.5 py-1.5 text-[11px] font-semibold"
              >
                <Save className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 3 Audio options */}
        <div className="space-y-2 rounded-md p-2.5" style={{ backgroundColor: "rgba(0,0,0,0.10)" }}>
          <div className="text-[10px] font-bold uppercase tracking-wide" style={{ color: "var(--ink-secondary)" }}>
            Audio del gancho {hook.enabled && !hasAudio ? "(Necesario para activar)" : ""}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => startHookRecording(job, clip)}
              className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-semibold transition ${
                isRec ? "studio-btn-primary" : "studio-btn-secondary"
              }`}
              style={isRec ? { backgroundColor: "#DC2626" } : undefined}
            >
              {isRec ? <Square className="h-3 w-3" /> : <Mic className="h-3 w-3" />}
              {isRec ? "Detener" : "Grabar"}
            </button>

            <label className="studio-btn-secondary inline-flex cursor-pointer items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-semibold">
              <Upload className="h-3 w-3" /> Subir audio
              <input
                type="file"
                accept=".mp3,.wav,.m4a,.ogg,.webm,.aac"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  setHookBusyKey(hKey);
                  try {
                    const upd = await api.uploadContentHookAudio(job.job_id, clip.id, f, "uploaded");
                    onJobUpdated(upd);
                    onAnnounce("Audio del gancho subido.");
                  } catch (err) {
                    onAnnounce(err instanceof Error ? err.message : "Error subiendo audio del gancho.");
                  } finally {
                    setHookBusyKey(null);
                  }
                }}
              />
            </label>

            <button
              type="button"
              disabled={isBusy}
              onClick={async () => {
                setHookBusyKey(hKey);
                try {
                  const upd = await api.generateContentHookTTS(job.job_id, clip.id, { text: draftText });
                  onJobUpdated(upd);
                  onAnnounce("Gancho locutado por IA.");
                } catch (err) {
                  onAnnounce(err instanceof Error ? err.message : "Error locutando el gancho con IA.");
                } finally {
                  setHookBusyKey(null);
                }
              }}
              className="studio-btn-secondary inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-semibold"
            >
              <Wand2 className="h-3 w-3" /> Locutar IA
            </button>
          </div>

          {hasAudio && (
            <div className="space-y-1 pt-1">
              <audio
                controls
                preload="metadata"
                src={api.contentHookAudioUrl(job.job_id, clip.id, job.updated_at)}
                className="h-8 w-full"
              />
              <div className="flex items-center justify-between text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                <span>
                  {hook.audio_mode === "recorded"
                    ? "Voz grabada"
                    : hook.audio_mode === "ai_tts"
                      ? "Locución IA"
                      : "Audio subido"}{" "}
                  · {hook.audio_duration_sec.toFixed(1)}s
                </span>
                <button
                  type="button"
                  onClick={() => saveHookPatch({ clear_audio: true }, "Audio del gancho quitado.")}
                  className="underline hover:opacity-80"
                >
                  Quitar audio
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Visual Choice: mandatory when switch is ON */}
        {hook.enabled && (
          <div className="space-y-2 border-t pt-2.5" style={{ borderColor: "rgba(245, 158, 11, 0.35)" }}>
            <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wide" style={{ color: "var(--ink-primary)" }}>
              <span>Aspecto del gancho (obligatorio)</span>
              {hookMissingReq && (
                <span style={{ color: "#DC2626" }}>
                  {!hasAudio ? "Falta audio" : "Falta imagen"}
                </span>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => saveHookPatch({ visual_mode: "standard_design" })}
                className={`px-2 py-1.5 text-[11px] font-semibold ${
                  hook.visual_mode === "standard_design" ? "studio-btn-primary" : "studio-btn-secondary"
                }`}
              >
                Diseño estándar
              </button>
              <button
                type="button"
                onClick={() => saveHookPatch({ visual_mode: "custom_image" })}
                className={`px-2 py-1.5 text-[11px] font-semibold ${
                  hook.visual_mode === "custom_image" ? "studio-btn-primary" : "studio-btn-secondary"
                }`}
              >
                Imagen para este momento
              </button>
            </div>

            {hook.visual_mode === "standard_design" ? (
              <div className="space-y-2 rounded-md p-2 text-[11px]" style={{ backgroundColor: "var(--bg-surface)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: "var(--ink-secondary)" }}>
                    {usingDefaults ? "Diseño por defecto del proyecto" : "Diseño personalizado en este gancho"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setHookStyleOpen((prev) => ({ ...prev, [hKey]: !styleExpanded }))}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[10px] font-semibold"
                  >
                    <Sliders className="h-3 w-3" /> {styleExpanded ? "Cerrar" : "Editar diseño"}
                  </button>
                </div>

                {styleExpanded && (
                  <div className="space-y-2 border-t pt-2" style={{ borderColor: "var(--border-subtle)" }}>
                    <div className="grid grid-cols-3 gap-2">
                      <label className="block text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                        Fondo
                        <input
                          type="color"
                          value={ov.bg_color || prof?.subtitles.visual_hook_bg_color || "#0B0F1A"}
                          onChange={(e) =>
                            saveHookPatch({
                              style_override: { ...ov, use_project_defaults: false, bg_color: e.target.value },
                            })
                          }
                          className="mt-0.5 h-7 w-full cursor-pointer rounded border"
                        />
                      </label>
                      <label className="block text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                        Texto
                        <input
                          type="color"
                          value={ov.text_color || prof?.subtitles.visual_hook_text_color || "#FFFFFF"}
                          onChange={(e) =>
                            saveHookPatch({
                              style_override: { ...ov, use_project_defaults: false, text_color: e.target.value },
                            })
                          }
                          className="mt-0.5 h-7 w-full cursor-pointer rounded border"
                        />
                      </label>
                      <label className="block text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                        Acento
                        <input
                          type="color"
                          value={ov.accent_color || prof?.subtitles.visual_hook_accent_color || "#FFD400"}
                          onChange={(e) =>
                            saveHookPatch({
                              style_override: { ...ov, use_project_defaults: false, accent_color: e.target.value },
                            })
                          }
                          className="mt-0.5 h-7 w-full cursor-pointer rounded border"
                        />
                      </label>
                    </div>
                    {!usingDefaults && (
                      <button
                        type="button"
                        onClick={() =>
                          saveHookPatch(
                            { style_override: { use_project_defaults: true } },
                            "Restaurado diseño por defecto del proyecto.",
                          )
                        }
                        className="studio-btn-secondary w-full py-1 text-[10px] font-semibold"
                      >
                        Usar configuración por defecto del proyecto
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <label
                onDragOver={(e: DragEvent<HTMLLabelElement>) => {
                  e.preventDefault();
                  setHookDragKey(hKey);
                }}
                onDragLeave={() => {
                  if (hookDragKey === hKey) setHookDragKey(null);
                }}
                onDrop={async (e: DragEvent<HTMLLabelElement>) => {
                  e.preventDefault();
                  setHookDragKey(null);
                  const poolPath = e.dataTransfer.getData(POOL_DRAG_PATH_MIME);
                  if (poolPath) {
                    await saveHookPatch({ image_abs_path: poolPath, visual_mode: "custom_image" }, "Imagen asignada al gancho.");
                    return;
                  }
                  const f = e.dataTransfer.files?.[0];
                  if (!f) return;
                  setHookBusyKey(hKey);
                  try {
                    const upd = await api.uploadContentHookImage(job.job_id, clip.id, f);
                    onJobUpdated(upd);
                    loadPool();
                    onAnnounce("Imagen del gancho subida.");
                  } catch (err) {
                    onAnnounce(err instanceof Error ? err.message : "No se pudo subir la imagen del gancho.");
                  } finally {
                    setHookBusyKey(null);
                  }
                }}
                className="relative flex h-28 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-lg border-2 border-dashed text-center transition"
                style={{
                  borderColor: isDrag ? "var(--accent)" : "#F59E0B",
                  backgroundColor: isDrag ? "var(--accent-soft)" : "var(--bg-surface)",
                }}
              >
                <input
                  type="file"
                  accept={IMG_ACCEPT}
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    setHookBusyKey(hKey);
                    try {
                      const upd = await api.uploadContentHookImage(job.job_id, clip.id, f);
                      onJobUpdated(upd);
                      loadPool();
                      onAnnounce("Imagen del gancho subida.");
                    } catch (err) {
                      onAnnounce(err instanceof Error ? err.message : "No se pudo subir la imagen del gancho.");
                    } finally {
                      setHookBusyKey(null);
                    }
                  }}
                />
                {hasImage ? (
                  <>
                    <img
                      src={api.contentHookImageUrl(job.job_id, clip.id, job.updated_at)}
                      alt="Imagen del gancho"
                      className="h-full w-full object-cover"
                    />
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-white">
                      Cambiar imagen
                    </span>
                  </>
                ) : (
                  <div className="px-2">
                    <ImagePlus className="mx-auto h-5 w-5" style={{ color: "#D97706" }} />
                    <span className="mt-1 block text-[11px] font-bold" style={{ color: "var(--ink-primary)" }}>
                      Arrastra foto del banco o del PC
                    </span>
                  </div>
                )}
              </label>
            )}
          </div>
        )}
      </article>
    );
  };

  /* ------------------------- Render Right-hand Vertical Image Bank ------------------------- */

  const renderPoolTreeNode = (node: PoolTreeNode, depth = 0) => {
    const key = node.prefix.join("/");
    const isCollapsed = Boolean(collapsedPoolFolders[key]);
    const childNodes = Array.from(node.children.values());

    return (
      <div
        key={key}
        className="rounded-md border"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: depth === 0 ? "var(--bg-subtle)" : "var(--bg-surface)",
        }}
      >
        <div className="flex items-center justify-between gap-1 px-2 py-1.5">
          <button
            type="button"
            onClick={() =>
              setCollapsedPoolFolders((prev) => ({ ...prev, [key]: !isCollapsed }))
            }
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[11px] font-bold"
            style={{ color: "var(--ink-primary)" }}
          >
            {isCollapsed ? (
              <ChevronRight className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--ink-secondary)" }} />
            ) : (
              <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--ink-secondary)" }} />
            )}
            <Folder className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--accent)" }} />
            <span className="truncate">{node.name}</span>
            <span className="shrink-0 text-[10px] font-normal tabular-nums" style={{ color: "var(--ink-muted)" }}>
              ({node.totalCount})
            </span>
          </button>
          <button
            type="button"
            title={`Quitar carpeta «${node.name}» del banco`}
            aria-label={`Quitar carpeta ${node.name}`}
            onClick={() => handleRemovePoolFolder(node.prefix)}
            className="rounded p-0.5 transition hover:bg-black/10"
            style={{ color: "var(--ink-muted)" }}
          >
            <X className="h-3 w-3" />
          </button>
        </div>

        {!isCollapsed && (
          <div className="space-y-1.5 border-t p-2" style={{ borderColor: "var(--border-subtle)" }}>
            {childNodes.map((child) => renderPoolTreeNode(child, depth + 1))}
            {node.items.length > 0 && (
              <div className="grid grid-cols-2 gap-1.5">
                {node.items.map((img) => (
                  <div
                    key={img.abs_path}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(POOL_DRAG_PATH_MIME, img.abs_path);
                      e.dataTransfer.setData(POOL_DRAG_TITLE_MIME, img.title);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    className="group relative cursor-grab overflow-hidden rounded border active:cursor-grabbing"
                    style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
                    title={`Arrastra «${img.title}» a cualquier escena`}
                  >
                    <button
                      type="button"
                      title={`Quitar «${img.title}» del banco`}
                      aria-label={`Quitar ${img.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemovePoolItem(img.abs_path);
                      }}
                      className="absolute top-1 right-1 z-10 flex h-5 w-5 items-center justify-center rounded-full bg-black/75 text-white opacity-0 transition group-hover:opacity-100 focus:opacity-100"
                    >
                      <X className="h-3 w-3" />
                    </button>
                    <div className="aspect-square w-full overflow-hidden bg-neutral-900">
                      <img
                        src={img.preview_url}
                        alt={img.title}
                        loading="lazy"
                        className="h-full w-full object-cover transition group-hover:scale-105"
                      />
                    </div>
                    <div className="truncate px-1.5 py-1 text-[10px] font-medium" style={{ color: "var(--ink-primary)" }}>
                      {img.title}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderRightImageBank = (
    <aside className="xl:sticky xl:top-4 xl:self-start">
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            setPoolDragOver(true);
          }
        }}
        onDragLeave={() => setPoolDragOver(false)}
        onDrop={(e) => {
          setPoolDragOver(false);
          if (e.dataTransfer.files?.length) {
            e.preventDefault();
            handlePoolFilesUpload(e.dataTransfer.files);
          }
        }}
        className="studio-card flex max-h-[calc(100vh-2rem)] flex-col overflow-hidden transition"
        style={{
          borderColor: poolDragOver ? "var(--accent)" : "var(--border-subtle)",
          backgroundColor: poolDragOver ? "var(--accent-soft)" : "var(--bg-surface)",
        }}
      >
        <div className="space-y-2 border-b p-3.5" style={{ borderColor: "var(--border-subtle)" }}>
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold" style={{ color: "var(--ink-primary)" }}>
              <ImageIcon className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} />
              Banco de imágenes ({poolItems.length})
            </span>
            <button
              type="button"
              onClick={() => loadPool()}
              title="Actualizar banco"
              className="studio-btn-secondary p-1"
            >
              <RefreshCw className={`h-3 w-3 ${poolBusy ? "animate-spin" : ""}`} />
            </button>
          </div>
          <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
            Carpetas desplegables. Arrastra cualquier foto o suelta nuevas aquí.
          </p>
          {poolItems.length > 0 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3 w-3 -translate-y-1/2" style={{ color: "var(--ink-muted)" }} />
              <input
                type="search"
                value={poolSearch}
                onChange={(e) => setPoolSearch(e.target.value)}
                placeholder="Filtrar fotos o carpetas..."
                className="studio-input w-full py-1 pr-2.5 pl-7 text-[11px]"
              />
            </div>
          )}
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {filteredPoolItems.length === 0 ? (
            <div className="rounded-lg border border-dashed p-5 text-center text-[11px]" style={{ borderColor: "var(--border-strong)", color: "var(--ink-muted)" }}>
              <UploadCloud className="mx-auto h-6 w-6" />
              <p className="mt-2 font-semibold" style={{ color: "var(--ink-secondary)" }}>
                {poolItems.length === 0 ? "Sin imágenes en el banco" : "Sin resultados en el filtro"}
              </p>
              <p className="mt-0.5">
                Sube imágenes sueltas, carpetas o genera con IA.
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {Array.from(poolTree.children.values()).map((node) => renderPoolTreeNode(node, 0))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );

  /* ------------------------- Main WYSIWYG Preview & Editor ------------------------- */

  const renderClipEditingSummary = (job: JobState, clip: ClipCandidate) => {
    const shots = clip.storyboard?.shots || [];
    if (shots.length === 0) return null;
    const framedCount = shots.filter((s) => s.composition_layout === "framed_backdrop").length;
    const dualCount = shots.filter((s) => s.composition_layout === "split_dual").length;
    const calloutCount = shots.filter((s) => Boolean((s.end_callout_value || "").trim())).length;
    const styleName = STYLE_LABELS[clip.resolved_editing_style || ""] || clip.resolved_editing_style || "Estándar";
    const backdropUrl = clip.living_backdrop_path
      ? api.clipBackdropUrl(job.job_id, clip.id, job.updated_at)
      : null;

    return (
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-[11px]"
        style={{ borderColor: "var(--border-subtle)", backgroundColor: "rgba(0,0,0,0.12)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          {backdropUrl && (
            <img
              src={backdropUrl}
              alt="Fondo vivo del vídeo"
              title="Fondo vivo temático generado para composiciones y tarjetas"
              className="h-6 w-10 rounded border object-cover"
              style={{ borderColor: "var(--border-subtle)" }}
            />
          )}
          <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
            Edición en pantalla: {styleName}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2" style={{ color: "var(--ink-secondary)" }}>
          <span>📺 {shots.length - framedCount - dualCount} completa</span>
          <span>·</span>
          <span>✨ {framedCount} fondo vivo</span>
          <span>·</span>
          <span>🖼️ {dualCount} doble imagen</span>
          <span>·</span>
          <span>📊 {calloutCount} fichas datos</span>
        </div>
      </div>
    );
  };

  const renderShotVisualCanvas = ({
    job,
    clip,
    shot,
    profile,
    isLargePreview = false,
    isPlayingPreview = false,
    onImageClick,
  }: {
    job: JobState;
    clip: ClipCandidate;
    shot: StoryboardShot;
    profile?: PodcasterProfile;
    isLargePreview?: boolean;
    isPlayingPreview?: boolean;
    onImageClick?: () => void;
  }) => {
    const rev = `${job.updated_at}_${shot.custom_image_id || shot.custom_image_filename || ""}_${shot.secondary_media_path || ""}`;
    const hasMedia = shotHasAssignedMedia(shot);
    const primaryUrl = hasMedia && shot.source_type !== "title_card" && shot.source_type !== "quote_card"
      ? api.shotPreviewUrl(job.job_id, clip.id, shot.id, rev)
      : null;
    const secondaryUrl = shot.secondary_media_path
      ? api.shotSecondaryPreviewUrl(job.job_id, clip.id, shot.id, rev)
      : null;
    const backdropUrl = clip.living_backdrop_path
      ? api.clipBackdropUrl(job.job_id, clip.id, job.updated_at)
      : null;
    const layout = shot.composition_layout || "fullscreen";
    const accent = profile?.subtitles?.highlight_color || "#EAB308";
    const hasCallout = Boolean((shot.end_callout_value || "").trim());

    const calloutOverlay = hasCallout ? (
      <div
        className={`pointer-events-none absolute top-2 left-2 z-20 flex items-stretch gap-1.5 rounded-md border px-2 py-1 shadow-lg ${
          isLargePreview ? "max-w-[65%]" : "max-w-[78%]"
        }`}
        style={{
          backgroundColor: "rgba(12, 16, 26, 0.88)",
          borderColor: "rgba(255,255,255,0.22)",
        }}
        title="Se muestra en los últimos segundos de la frase"
      >
        <div className="w-1 shrink-0 rounded-full" style={{ backgroundColor: accent }} />
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[9px] font-semibold tracking-wider text-slate-300 uppercase">
            {shot.end_callout_label || "DATO CLAVE"} · FIN FRASE
          </div>
          <div className={`${isLargePreview ? "text-xs" : "text-[11px]"} truncate font-extrabold text-white`}>
            {shot.end_callout_value}
          </div>
        </div>
      </div>
    ) : null;

    if (shot.source_type === "title_card" || shot.source_type === "quote_card") {
      return (
        <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-950 p-3 text-center">
          {backdropUrl && (
            <img src={backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-35 blur-[2px]" />
          )}
          <div className="relative z-10 max-w-[90%] space-y-1">
            <div className="mx-auto h-1 w-10 rounded-full" style={{ backgroundColor: accent }} />
            <div className={`${isLargePreview ? "text-sm" : "text-xs"} font-extrabold text-white`}>
              {shot.card_title || shot.reason || "Tarjeta editorial"}
            </div>
            {shot.card_subtitle && (
              <div className="text-[10px] text-slate-200">{shot.card_subtitle}</div>
            )}
          </div>
          {calloutOverlay}
        </div>
      );
    }

    if (!primaryUrl) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center p-3 text-center">
          <UploadCloud className="h-6 w-6" style={{ color: "var(--danger)" }} />
          <p className="mt-1 font-bold" style={{ color: "var(--ink-primary)" }}>
            Arrastra una foto o vídeo
          </p>
          <p className="text-[10px]" style={{ color: "var(--ink-secondary)" }}>
            del banco derecho o de tu PC
          </p>
        </div>
      );
    }

    if (layout === "split_dual" && !isVideoShot(shot)) {
      const isVertical = clip.aspect_ratio === "9:16";
      const bothLabels = Boolean(
        shot.primary_label?.trim() &&
          shot.secondary_label?.trim() &&
          shot.primary_label.trim().toLowerCase() !== shot.secondary_label.trim().toLowerCase(),
      );
      return (
        <div
          className="relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-950 p-2"
          onClick={onImageClick}
        >
          {backdropUrl && (
            <img src={backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-80 blur-[2px]" />
          )}
          <div
            className={`relative z-10 flex h-full w-full items-center justify-center gap-1.5 ${
              isVertical ? "flex-col py-3" : "flex-row px-1.5 py-2"
            }`}
          >
            <div className="relative h-full w-full flex-1 overflow-hidden rounded-md border border-white/25 bg-black/50 shadow-lg">
              <img src={primaryUrl} alt="Comparativa 1" className="h-full w-full object-cover" />
              {bothLabels && (
                <span className="absolute bottom-1 left-1 rounded bg-black/80 px-1.5 py-0.5 text-[9px] font-bold text-white">
                  {shot.primary_label}
                </span>
              )}
            </div>
            <div
              className={isVertical ? "h-0.5 w-16 shrink-0" : "h-3/4 w-0.5 shrink-0"}
              style={{ backgroundColor: accent }}
            />
            <div className="relative flex h-full w-full flex-1 items-center justify-center overflow-hidden rounded-md border border-white/25 bg-black/60 shadow-lg">
              {secondaryUrl ? (
                <>
                  <img src={secondaryUrl} alt="Comparativa 2" className="h-full w-full object-cover" />
                  {bothLabels && (
                    <span className="absolute bottom-1 left-1 rounded bg-black/80 px-1.5 py-0.5 text-[9px] font-bold text-white">
                      {shot.secondary_label}
                    </span>
                  )}
                </>
              ) : (
                <span className="px-2 text-center text-[10px] font-semibold text-amber-300">
                  Falta 2ª imagen (arrastra abajo)
                </span>
              )}
            </div>
          </div>
          {calloutOverlay}
        </div>
      );
    }

    if (layout === "framed_backdrop" && !isVideoShot(shot)) {
      return (
        <div
          className={`relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-950 ${
            onImageClick ? "cursor-zoom-in" : ""
          } ${isLargePreview ? "p-4" : "p-2.5"}`}
          onClick={onImageClick}
        >
          {backdropUrl && (
            <img src={backdropUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-85 blur-[2px]" />
          )}
          <img
            src={primaryUrl}
            alt={shot.id}
            className="relative z-10 max-h-[86%] max-w-[86%] rounded-md border border-white/25 object-contain shadow-2xl transition-transform duration-700"
            style={{ transform: isPlayingPreview ? "scale(1.04)" : "scale(1.0)" }}
          />
          {calloutOverlay}
        </div>
      );
    }

    if (isVideoShot(shot)) {
      return (
        <div className="relative h-full w-full bg-black">
          <video
            key={shot.id + rev}
            src={primaryUrl}
            controls={!isLargePreview}
            muted
            loop
            playsInline
            autoPlay
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full object-cover"
          />
          <span className="pointer-events-none absolute top-1.5 right-1.5 z-20 rounded bg-black/75 px-1.5 py-0.5 text-[9px] font-bold text-amber-300">
            VÍDEO
          </span>
          {calloutOverlay}
        </div>
      );
    }

    return (
      <div className={`relative h-full w-full overflow-hidden ${onImageClick ? "cursor-zoom-in" : ""}`} onClick={onImageClick}>
        <img
          key={shot.id + rev}
          src={primaryUrl}
          alt={shot.id}
          className="h-full w-full object-cover transition-transform duration-700"
          style={{ transform: isPlayingPreview ? "scale(1.06)" : "scale(1.0)" }}
        />
        {calloutOverlay}
      </div>
    );
  };

  const renderShotPresentationEditor = (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    compact = false,
  ) => {
    const sKey = `${job.job_id}::${clip.id}::${shot.id}`;
    const draft = getPresentationDraft(sKey, shot);
    const curLayout = shot.composition_layout || "fullscreen";
    const curTrans = shot.transition_style || "cut";
    const rev = `${job.updated_at}_${shot.secondary_media_path || ""}`;
    const hasSecondary = Boolean(shot.secondary_media_path);
    const body = (
      <div
        className="space-y-2.5 text-[11px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label className="mb-0.5 block font-semibold" style={{ color: "var(--ink-secondary)" }}>
              Cómo se verá en pantalla
            </label>
            <select
              value={curLayout}
              disabled={busyKey === sKey || isVideoShot(shot)}
              onChange={(e) =>
                handleUpdateShotPresentation(job, clip, shot, {
                  composition_layout: e.target.value as "fullscreen" | "framed_backdrop" | "split_dual",
                })
              }
              className="studio-input w-full px-2 py-1 text-[11px]"
            >
              <option value="fullscreen">Pantalla completa</option>
              <option value="framed_backdrop">Enmarcado sobre fondo vivo</option>
              <option value="split_dual">Doble imagen (comparación)</option>
            </select>
          </div>
          <div>
            <label className="mb-0.5 block font-semibold" style={{ color: "var(--ink-secondary)" }}>
              Transición siguiente
            </label>
            <select
              value={curTrans}
              disabled={busyKey === sKey}
              onChange={(e) =>
                handleUpdateShotPresentation(job, clip, shot, {
                  transition_style: e.target.value,
                })
              }
              className="studio-input w-full px-2 py-1 text-[11px]"
            >
              {Object.entries(TRANSITION_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* End-of-phrase data callout editor */}
        <div className="rounded-md border p-2" style={{ borderColor: "var(--border-subtle)", backgroundColor: "rgba(0,0,0,0.08)" }}>
          <div className="mb-1 font-semibold" style={{ color: "var(--ink-primary)" }}>
            📊 Texto destacado en pantalla (final de frase)
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1fr_auto_auto]">
            <input
              type="text"
              value={draft.end_callout_label}
              onChange={(e) => setPresentationField(sKey, shot, "end_callout_label", e.target.value)}
              placeholder="Etiqueta (ej. ALCANCE)"
              maxLength={24}
              className="studio-input px-2 py-1 text-[11px]"
            />
            <input
              type="text"
              value={draft.end_callout_value}
              onChange={(e) => setPresentationField(sKey, shot, "end_callout_value", e.target.value)}
              placeholder="Dato literal (ej. 200 km)"
              maxLength={24}
              className="studio-input px-2 py-1 text-[11px]"
            />
            <button
              type="button"
              disabled={busyKey === sKey}
              onClick={() =>
                handleUpdateShotPresentation(job, clip, shot, {
                  end_callout_label: draft.end_callout_label,
                  end_callout_value: draft.end_callout_value,
                })
              }
              className="studio-btn-primary px-2.5 py-1 text-[11px] font-semibold"
            >
              Guardar
            </button>
            {shot.end_callout_value && (
              <button
                type="button"
                disabled={busyKey === sKey}
                onClick={() =>
                  handleUpdateShotPresentation(job, clip, shot, {
                    end_callout_label: "",
                    end_callout_value: "",
                  })
                }
                className="studio-btn-secondary px-2 py-1 text-[11px]"
              >
                Quitar
              </button>
            )}
          </div>
        </div>

        {/* Split-dual 2nd comparison image + labels */}
        {curLayout === "split_dual" && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
            onDrop={(e) => handleDropSecondaryOnShot(e, job, clip, shot)}
            className="space-y-1.5 rounded-md border border-dashed p-2"
            style={{ borderColor: "rgba(56,189,248,0.45)", backgroundColor: "rgba(56,189,248,0.06)" }}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                🖼️ 2ª imagen (comparación)
              </span>
              <div className="flex items-center gap-1.5">
                <label className="studio-btn-secondary inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[10px] font-semibold">
                  <ImagePlus className="h-3 w-3" /> Cambiar 2ª
                  <input
                    type="file"
                    accept={IMG_ACCEPT}
                    className="sr-only"
                    onChange={(e) => {
                      handleUploadSecondaryForShot(job, clip, shot, e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
                {hasSecondary && (
                  <button
                    type="button"
                    onClick={() =>
                      handleUpdateShotPresentation(job, clip, shot, {
                        secondary_media_path: "",
                        composition_layout: "fullscreen",
                      })
                    }
                    className="studio-btn-secondary px-2 py-0.5 text-[10px]"
                  >
                    Quitar doble
                  </button>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {hasSecondary ? (
                <img
                  src={api.shotSecondaryPreviewUrl(job.job_id, clip.id, shot.id, rev)}
                  alt="2ª imagen"
                  className="h-10 w-16 shrink-0 rounded border object-cover"
                  style={{ borderColor: "var(--border-subtle)" }}
                />
              ) : (
                <div className="flex h-10 w-16 shrink-0 items-center justify-center rounded border border-dashed text-[9px] text-amber-300">
                  Arrastra foto
                </div>
              )}
              <div className="grid flex-1 grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={draft.primary_label}
                  onChange={(e) => setPresentationField(sKey, shot, "primary_label", e.target.value)}
                  placeholder="Etiqueta izq."
                  maxLength={20}
                  className="studio-input px-2 py-1 text-[11px]"
                />
                <input
                  type="text"
                  value={draft.secondary_label}
                  onChange={(e) => setPresentationField(sKey, shot, "secondary_label", e.target.value)}
                  placeholder="Etiqueta der."
                  maxLength={20}
                  className="studio-input px-2 py-1 text-[11px]"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  handleUpdateShotPresentation(job, clip, shot, {
                    primary_label: draft.primary_label,
                    secondary_label: draft.secondary_label,
                  })
                }
                className="studio-btn-secondary px-2 py-1 text-[11px] font-semibold"
              >
                OK
              </button>
            </div>
          </div>
        )}

        {(shot.source_type === "title_card" || shot.source_type === "quote_card") && (
          <div className="space-y-1.5 rounded-md border p-2" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="font-semibold" style={{ color: "var(--ink-primary)" }}>
              Texto de la tarjeta editorial
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_1fr_auto]">
              <input
                type="text"
                value={draft.card_title}
                onChange={(e) => setPresentationField(sKey, shot, "card_title", e.target.value)}
                placeholder="Título en pantalla"
                className="studio-input px-2 py-1 text-[11px]"
              />
              <input
                type="text"
                value={draft.card_subtitle}
                onChange={(e) => setPresentationField(sKey, shot, "card_subtitle", e.target.value)}
                placeholder="Subtítulo opcional"
                className="studio-input px-2 py-1 text-[11px]"
              />
              <button
                type="button"
                onClick={() =>
                  handleUpdateShotPresentation(job, clip, shot, {
                    card_title: draft.card_title,
                    card_subtitle: draft.card_subtitle,
                  })
                }
                className="studio-btn-primary px-2.5 py-1 text-[11px] font-semibold"
              >
                Guardar
              </button>
            </div>
          </div>
        )}
      </div>
    );

    if (compact) {
      return (
        <details
          onClick={(e) => e.stopPropagation()}
          className="mt-1.5 rounded-md border text-[11px]"
          style={{ borderColor: "var(--border-subtle)", backgroundColor: "rgba(0,0,0,0.06)" }}
        >
          <summary className="flex cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 font-semibold" style={{ color: "var(--ink-primary)" }}>
            <span className="truncate">
              🎬 {LAYOUT_LABELS[curLayout] || curLayout} · {TRANSITION_LABELS[curTrans] || curTrans}
              {shot.end_callout_value ? ` · 📊 ${shot.end_callout_value}` : ""}
            </span>
            <span className="shrink-0 text-[10px]" style={{ color: "var(--accent)" }}>
              Editar pantalla
            </span>
          </summary>
          <div className="border-t p-2.5" style={{ borderColor: "var(--border-subtle)" }}>
            {body}
          </div>
        </details>
      );
    }

    return (
      <div className="studio-card-subtle space-y-2 p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
            Qué saldrá en pantalla en esta escena ({formatDuration(shot.end - shot.start)})
          </span>
          <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
            {LAYOUT_LABELS[curLayout] || curLayout} · {TRANSITION_LABELS[curTrans] || curTrans}
          </span>
        </div>
        {body}
      </div>
    );
  };

  /* ------------------------- Main JSX ------------------------- */

  const renderAiDecisionDropdown = (shot: StoryboardShot, status: ShotReviewStatus) => {
    const requested = (shot.ai_requested_visual || shot.visual_suggestion || "").trim() || "Escena del guion";
    const rawFile =
      shot.custom_image_filename ||
      (shot.local_media_path ? shot.local_media_path.split(/[\\/]/).pop() || "" : "");
    const resulting =
      shot.source_type === "manual_empty"
        ? "Sin imagen"
        : rawFile
          ? rawFile.replace(/\.[^.]+$/, "")
          : shot.source_type === "stock_video" || shot.source_type === "stock_photo" || shot.source_type === "archive_media"
            ? `Stock (${shot.stock_query || "contextual"})`
            : shot.source_type;
    const rawBadge =
      (shot.ai_decision_badge || "").trim() ||
      (status === "green"
        ? "Máxima fiabilidad"
        : status === "red"
          ? shotHasAssignedMedia(shot)
            ? "Fallo de verificación (revisar)"
            : "Sin imagen asignada"
          : "Revisión recomendada");
    const badge =
      typeof shot.match_score === "number" && shot.match_score > 0 && !rawBadge.includes("%")
        ? `${rawBadge} (${Math.round(shot.match_score)}%)`
        : rawBadge;
    const detail = (shot.ai_decision_detail || shot.review_note || "").trim();
    const dotColor = status === "green" ? "#16A34A" : status === "red" ? "#DC2626" : "#D97706";
    const badgeBg =
      status === "green"
        ? "rgba(22, 163, 74, 0.12)"
        : status === "red"
          ? "rgba(220, 38, 38, 0.12)"
          : "rgba(217, 119, 6, 0.14)";
    const badgeText =
      status === "green" ? "#15803D" : status === "red" ? "#B91C1C" : "#B45309";

    return (
      <details
        onClick={(e) => e.stopPropagation()}
        className="mt-2 rounded-md border text-[11px]"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: "var(--bg-surface)",
        }}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-1.5 select-none">
          <span className="flex min-w-0 items-center gap-1.5 font-semibold" style={{ color: "var(--ink-secondary)" }}>
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: dotColor }}
            />
            <span className="truncate">Decisión IA: {badge}</span>
          </span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-70" style={{ color: "var(--ink-muted)" }} />
        </summary>
        <div
          className="space-y-1.5 border-t px-2.5 py-2"
          style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)" }}
        >
          <div className="leading-snug" style={{ color: "var(--ink-primary)" }}>
            <span className="font-semibold">«{requested}»</span>{" "}
            <span style={{ color: "var(--ink-muted)" }}>→</span>{" "}
            <span className="font-bold">{resulting}</span>
          </div>
          <div>
            <span
              className="inline-block rounded px-1.5 py-0.5 text-[10px] font-bold"
              style={{ backgroundColor: badgeBg, color: badgeText }}
            >
              {badge}
            </span>
          </div>
          {detail && (
            <p className="leading-snug text-[10.5px]" style={{ color: "var(--ink-secondary)" }}>
              {detail}
            </p>
          )}
        </div>
      </details>
    );
  };

  const renderSuggestedAlternatives = (
    job: JobState,
    clip: ClipCandidate,
    shot: StoryboardShot,
    status: ShotReviewStatus
  ) => {
    const alts = (shot.suggested_alternatives || []).slice(0, 2);
    if (status === "green" || alts.length === 0) return null;
    const key = `${job.job_id}::${clip.id}::${shot.id}`;
    const isBusy = busyKey === key;

    return (
      <div
        onClick={(e) => e.stopPropagation()}
        className="mt-2 rounded-md border px-2.5 py-2 text-[11px]"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: "var(--bg-surface)",
        }}
      >
        <div
          className="mb-1.5 text-[10px] font-bold tracking-wide uppercase"
          style={{ color: "var(--ink-muted)" }}
        >
          Otras opciones sugeridas
        </div>
        <div className="flex flex-col gap-1.5">
          {alts.map((alt, idx) => {
            const label = alt.title || alt.filename || `Opción ${idx + 1}`;
            const pct = typeof alt.match_score === "number" && alt.match_score > 0 ? Math.round(alt.match_score) : null;
            const tooltip = [alt.folder_context, label, alt.reason].filter(Boolean).join(" · ");
            return (
              <div
                key={`${alt.photo_id || alt.abs_path}-${idx}`}
                title={tooltip}
                className="flex items-center gap-2 rounded border px-1.5 py-1"
                style={{
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-subtle)",
                }}
              >
                <img
                  src={api.localImageUrl(alt.abs_path, job.job_id)}
                  alt={label}
                  className="h-9 w-12 shrink-0 rounded object-cover"
                  loading="lazy"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className="truncate font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {label}
                    </span>
                    {pct !== null && (
                      <span
                        className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-bold tabular-nums"
                        style={{
                          backgroundColor: pct >= 88 ? "rgba(22, 163, 74, 0.14)" : "rgba(217, 119, 6, 0.14)",
                          color: pct >= 88 ? "#15803D" : "#B45309",
                        }}
                      >
                        {pct}%
                      </span>
                    )}
                  </div>
                  {(alt.folder_context || alt.reason) && (
                    <div className="truncate text-[10px]" style={{ color: "var(--ink-muted)" }}>
                      {alt.folder_context ? `${alt.folder_context} · ` : ""}
                      {alt.reason}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplyAlternative(job, clip, shot, alt)}
                  className="shrink-0 rounded px-2 py-1 text-[10px] font-bold transition-opacity disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--ink-primary)",
                  }}
                >
                  Usar
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5 pb-24">
      <audio ref={snippetAudioRef} className="hidden" />
      <input
        ref={poolFilesInputRef}
        type="file"
        multiple
        accept={IMG_ACCEPT}
        className="sr-only"
        onChange={(e) => {
          handlePoolFilesUpload(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={poolFolderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        className="sr-only"
        onChange={(e) => {
          handlePoolFilesUpload(e.target.files);
          e.target.value = "";
        }}
      />
      <input
        ref={perVideoFolderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
        className="sr-only"
        onChange={(e) => {
          const tgt = perVideoFolderTarget;
          setPerVideoFolderTarget(null);
          handlePoolFilesUpload(e.target.files, tgt);
          e.target.value = "";
        }}
      />

      {/* Header + 3-view toggle */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
            Bandeja de revisión
          </h1>
          <p className="mt-0.5 flex flex-wrap items-center gap-2.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
            <span>
              {pendingVideos.length} {pendingVideos.length === 1 ? "vídeo pendiente" : "vídeos pendientes"}
            </span>
            <span className="inline-flex items-center gap-1">
              <StatusDot color="#DC2626" /> {totalRedCount} pendientes
            </span>
            <span className="inline-flex items-center gap-1">
              <StatusDot color="#D97706" /> {totalYellowCount} a revisar
            </span>
          </p>
        </div>

        <div
          className="flex flex-wrap items-center gap-1 rounded-lg border p-1 text-xs"
          style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-surface)" }}
          role="tablist"
          aria-label="Modo de revisión"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "batch"}
            onClick={() => setViewMode("batch")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 font-semibold transition ${
              viewMode === "batch" ? "studio-btn-primary" : ""
            }`}
            style={viewMode !== "batch" ? { color: "var(--ink-secondary)" } : undefined}
          >
            <Layers className="h-3.5 w-3.5" />
            Completar en lote
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "per_video"}
            onClick={() => setViewMode("per_video")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 font-semibold transition ${
              viewMode === "per_video" ? "studio-btn-primary" : ""
            }`}
            style={viewMode !== "per_video" ? { color: "var(--ink-secondary)" } : undefined}
          >
            <Eye className="h-3.5 w-3.5" />
            Por vídeo
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "shopping_list"}
            onClick={() => setViewMode("shopping_list")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 font-semibold transition ${
              viewMode === "shopping_list" ? "studio-btn-primary" : ""
            }`}
            style={viewMode !== "shopping_list" ? { color: "var(--ink-secondary)" } : undefined}
          >
            <ListChecks className="h-3.5 w-3.5" />
            Lista de imágenes
          </button>
        </div>
      </div>

      {awaitingJobs.length === 0 ? (
        <div className="studio-card p-12 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10" style={{ color: "var(--ok)" }} />
          <h2 className="mt-3 text-base font-bold" style={{ color: "var(--ink-primary)" }}>
            Tu Bandeja de revisión está limpia
          </h2>
          <p className="mt-1 text-xs" style={{ color: "var(--ink-secondary)" }}>
            Los proyectos con «Pausar para revisión» o «Manual» aparecerán aquí listos para completar.
          </p>
        </div>
      ) : viewMode === "shopping_list" ? (
        /* ============================ VIEW 3: LISTA DE IMÁGENES (.txt) ============================ */
        <div className="studio-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4" style={{ borderColor: "var(--border-subtle)" }}>
            <div>
              <h2 className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                Lista de imágenes a preparar
              </h2>
              <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                Cada concepto muestra el máximo necesario dentro de un mismo vídeo para reutilizar entre vídeos distintos.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium" style={{ color: "var(--ink-secondary)" }}>
                <input
                  type="checkbox"
                  checked={shoppingIncludeAll}
                  onChange={(e) => setShoppingIncludeAll(e.target.checked)}
                />
                Incluir escenas ya completadas
              </label>
              <button
                type="button"
                disabled={shoppingLoading}
                onClick={() => loadShoppingList(shoppingIncludeAll)}
                className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${shoppingLoading ? "animate-spin" : ""}`} />
                Recalcular
              </button>
              <button
                type="button"
                disabled={!shoppingList || shoppingList.items.length === 0}
                onClick={handleCopyShoppingTxt}
                className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold disabled:opacity-45"
              >
                <Copy className="h-3.5 w-3.5" />
                Copiar
              </button>
              <button
                type="button"
                disabled={!shoppingList || shoppingList.items.length === 0}
                onClick={handleDownloadShoppingTxt}
                className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" />
                Descargar .txt
              </button>
            </div>
          </div>

          {shoppingLoading ? (
            <div className="py-12 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
              Analizando escenas y agrupando imágenes necesarias...
            </div>
          ) : !shoppingList || shoppingList.items.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
              No hay imágenes pendientes en esta selección.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="space-y-2 lg:col-span-7">
                {shoppingList.items.map((it) => (
                  <div
                    key={it.label}
                    className="studio-card-subtle flex items-center justify-between gap-3 px-4 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
                        {it.label} ({it.count})
                      </div>
                      {it.examples.length > 0 && (
                        <div className="truncate text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                          {it.examples[0]}
                        </div>
                      )}
                    </div>
                    <span
                      className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-bold"
                      style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent)" }}
                    >
                      {it.videos_count} {it.videos_count === 1 ? "vídeo" : "vídeos"}
                    </span>
                  </div>
                ))}
              </div>

              <div className="lg:col-span-5">
                <div className="studio-card-subtle space-y-2 p-4 text-xs">
                  <div className="flex items-center justify-between font-bold" style={{ color: "var(--ink-primary)" }}>
                    <span>Vista previa lista_imagenes.txt</span>
                    <span style={{ color: "var(--accent)" }}>{shoppingList.total_images_needed} fotos total</span>
                  </div>
                  <pre
                    className="max-h-96 overflow-y-auto rounded-lg border p-3 font-mono text-xs whitespace-pre-wrap"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--ink-primary)",
                    }}
                  >
                    {shoppingList.text}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : viewMode === "batch" ? (
        /* ============================ VIEW 1: MODO LOTES + BANCO VERTICAL ============================ */
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_290px]">
          <div className="min-w-0 space-y-4">
            {/* Unified Compact Toolbar: Filters + Project/Video + Quick Auto-Assign Uploads */}
            <div className="studio-card space-y-2.5 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setQuickFilter("all")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold ${
                    quickFilter === "all" ? "studio-btn-primary" : "studio-btn-secondary"
                  }`}
                >
                  <span>Todos ({allShotItems.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuickFilter("red")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold ${
                    quickFilter === "red" ? "studio-btn-primary" : "studio-btn-secondary"
                  }`}
                >
                  <StatusDot color={quickFilter === "red" ? "#FFFFFF" : "#DC2626"} />
                  <span>Pendientes ({totalRedCount})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuickFilter("yellow")}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold ${
                    quickFilter === "yellow" ? "studio-btn-primary" : "studio-btn-secondary"
                  }`}
                >
                  <StatusDot color={quickFilter === "yellow" ? "#FFFFFF" : "#D97706"} />
                  <span>A revisar ({totalYellowCount})</span>
                </button>

                <span className="hidden h-5 w-px sm:inline-block" style={{ backgroundColor: "var(--border-subtle)" }} />

                <select
                  aria-label="Filtrar por proyecto"
                  value={projectFilter}
                  onChange={(e) => {
                    setProjectFilter(e.target.value);
                    setEpisodeFilter("all");
                  }}
                  className="studio-input px-2.5 py-1.5 text-xs"
                >
                  <option value="all">Todos los proyectos</option>
                  {activeProjectsInInbox.map(([pid, pname]) => (
                    <option key={pid} value={pid}>
                      {pname}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filtrar por vídeo"
                  value={episodeFilter}
                  onChange={(e) => setEpisodeFilter(e.target.value)}
                  className="studio-input max-w-[220px] px-2.5 py-1.5 text-xs"
                >
                  <option value="all">Todos los vídeos</option>
                  {awaitingJobs
                    .filter((j) => projectFilter === "all" || j.profile_id === projectFilter)
                    .map((j) => (
                      <option key={j.job_id} value={j.job_id}>
                        {j.episode_name}
                      </option>
                    ))}
                </select>

                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={poolBusy}
                    onClick={() => poolFilesInputRef.current?.click()}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    title="Subir imágenes sueltas y asignarlas automáticamente por IA"
                  >
                    <ImagePlus className="h-3.5 w-3.5" /> Subir imágenes
                  </button>
                  <button
                    type="button"
                    disabled={poolBusy}
                    onClick={() => poolFolderInputRef.current?.click()}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    title="Subir una carpeta con imágenes y autocompletar"
                  >
                    <FolderPlus className="h-3.5 w-3.5" /> Subir carpeta
                  </button>
                  <button
                    type="button"
                    disabled={poolBusy}
                    onClick={() => handleLinkFolder()}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    title="Enlazar una carpeta del PC y asignar imágenes automáticamente"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> Enlazar carpeta
                  </button>
                  <button
                    type="button"
                    disabled={enrichingSuggestions}
                    onClick={handleRegenerateSuggestions}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    title="Regenerar sugerencias visuales hiperespecíficas"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${enrichingSuggestions ? "animate-spin" : ""}`} /> Sugerencias
                  </button>
                </div>
              </div>

              {(showLinkFolderInput || linkedFolders.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 border-t pt-2" style={{ borderColor: "var(--border-subtle)" }}>
                  {showLinkFolderInput && (
                    <>
                      <input
                        type="text"
                        value={linkFolderInput}
                        onChange={(e) => setLinkFolderInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && linkFolderInput.trim()) handleLinkFolder(linkFolderInput);
                        }}
                        placeholder="Ruta de tu carpeta de fotos..."
                        className="studio-input min-w-[220px] flex-1 px-2.5 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={poolBusy || !linkFolderInput.trim()}
                        onClick={() => handleLinkFolder(linkFolderInput)}
                        className="studio-btn-primary px-3 py-1 text-xs font-semibold"
                      >
                        Aplicar
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowLinkFolderInput(false)}
                        className="studio-btn-secondary px-2 py-1 text-xs"
                      >
                        Cancelar
                      </button>
                    </>
                  )}
                  {linkedFolders.map((fld) => (
                    <span
                      key={fld}
                      className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px]"
                      style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                    >
                      <FolderOpen className="h-3 w-3" /> {fld}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Video Accordions */}
            {groupedFilteredVideos.length === 0 ? (
              <div className="studio-card p-10 text-center text-xs">
                <CheckCircle2 className="mx-auto h-8 w-8" style={{ color: "var(--ok)" }} />
                <p className="mt-2 font-bold" style={{ color: "var(--ink-primary)" }}>
                  No hay escenas en este filtro.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedFilteredVideos.map((vid) => {
                  const isCollapsed = Boolean(collapsedVideos[vid.vKey]);
                  const videoTitle = vid.clip.metadata.titles?.[0] || vid.job.episode_name;
                  return (
                    <section
                      key={vid.vKey}
                      className="studio-card overflow-hidden"
                    >
                      {/* Accordion Header with Video Title + Project + Counts */}
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ backgroundColor: "var(--bg-subtle)" }}>
                        <button
                          type="button"
                          onClick={() =>
                            setCollapsedVideos((prev) => ({ ...prev, [vid.vKey]: !isCollapsed }))
                          }
                          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                        >
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4 shrink-0" style={{ color: "var(--ink-secondary)" }} />
                          ) : (
                            <ChevronDown className="h-4 w-4 shrink-0" style={{ color: "var(--ink-secondary)" }} />
                          )}
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] font-semibold"
                            style={{ backgroundColor: "var(--bg-surface)", color: "var(--ink-secondary)" }}
                          >
                            {vid.job.project_type === "content_creation" ? (
                              <Film className="h-3 w-3" />
                            ) : (
                              <Mic2 className="h-3 w-3" />
                            )}
                            {vid.profile?.name || vid.job.profile_id}
                          </span>
                          <span className="truncate text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                            {videoTitle}
                          </span>
                          <span className="shrink-0 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                            ({vid.filteredShots.length})
                          </span>
                        </button>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1" style={{ color: "var(--danger)" }}>
                            <StatusDot color="#DC2626" /> {vid.redCount}
                          </span>
                          <span className="inline-flex items-center gap-1" style={{ color: "var(--warn)" }}>
                            <StatusDot color="#D97706" /> {vid.yellowCount}
                          </span>
                          <span className="inline-flex items-center gap-1" style={{ color: "var(--ok)" }}>
                            <StatusDot color="#16A34A" /> {vid.greenCount}
                          </span>
                          <button
                            type="button"
                            disabled={poolBusy}
                            onClick={() => {
                              setPerVideoFolderTarget({ jobId: vid.job.job_id, clipId: vid.clip.id });
                              perVideoFolderInputRef.current?.click();
                            }}
                            title="Subir una carpeta y asignar fotos solo a este vídeo (respetando verdes)"
                            className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px]"
                          >
                            <FolderPlus className="h-3 w-3" /> + Carpeta IA
                          </button>
                          <button
                            type="button"
                            onClick={() => selectVideoShots(vid.shots, "all")}
                            className="studio-btn-secondary px-2 py-1 text-[11px]"
                            title="Seleccionar todas las escenas de este vídeo"
                          >
                            Sel. todas
                          </button>
                          <button
                            type="button"
                            onClick={() => selectVideoShots(vid.shots, "green")}
                            className="studio-btn-secondary px-2 py-1 text-[11px]"
                            title="Seleccionar solo las escenas con check verde"
                          >
                            Sel. verdes
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedVideoKey(vid.vKey);
                              setSelectedShotId(vid.clip.storyboard?.shots[0]?.id || "");
                              setPreviewTime(0);
                              setPrerenderPausedForMissing(null);
                              setViewMode("per_video");
                            }}
                            className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px]"
                          >
                            <Eye className="h-3 w-3" /> Revisar vídeo
                          </button>
                        </div>
                      </div>

                      {!isCollapsed && (
                        <>
                          {renderClipEditingSummary(vid.job, vid.clip)}
                          <div className="grid grid-cols-1 gap-3.5 p-4 md:grid-cols-2 lg:grid-cols-3">
                            {renderContentHookCard(vid.job, vid.clip)}
                            {vid.filteredShots.map((item) => {
                              const { job, profile, clip, shot, status, key } = item;
                              const meta = SEMAPHORE_META[status];
                              const isDrag = dragKey === key;
                              const isBusy = busyKey === key;
                              const hasMedia = shotHasAssignedMedia(shot);
                              const profImgs = [...(profile?.custom_images || []), ...(job.episode_images || [])];

                              return (
                                <article
                                  key={key}
                                  className="flex flex-col justify-between gap-2.5 rounded-lg border p-3.5 text-xs transition"
                                  style={{
                                    borderColor: isDrag ? "var(--accent)" : meta.border,
                                    backgroundColor: meta.cardBg,
                                  }}
                                >
                                  {/* Card Top: Status + Exact Visual Suggestion (NO video title / project name here) */}
                                  <div className="space-y-2">
                                    <div className="flex items-center justify-between gap-2">
                                      <div className="flex items-center gap-2">
                                        <input
                                          type="checkbox"
                                          aria-label={`Seleccionar escena ${shot.id}`}
                                          checked={selectedShotKeys.has(key)}
                                          onChange={() => toggleShotSelected(key)}
                                          className="h-3.5 w-3.5 cursor-pointer"
                                        />
                                        <span
                                          className="inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-[10px] font-bold"
                                          style={{ backgroundColor: meta.bg, color: meta.text }}
                                        >
                                          <StatusDot color={meta.color} />
                                          {status === "red" && hasMedia ? "Revisar fallo" : meta.label}
                                        </span>
                                      {shot.pacing_tier && (
                                        <span
                                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{
                                            backgroundColor: "rgba(255,255,255,0.06)",
                                            color: "var(--ink-secondary)",
                                          }}
                                          title={shot.beat_intent ? `Intención narrativa: ${shot.beat_intent}` : "Ritmo del plano"}
                                        >
                                          {shot.pacing_tier === "fast"
                                            ? "⚡ Corte rápido"
                                            : shot.pacing_tier === "slow"
                                              ? "🌊 Plano lento"
                                              : "🎬 Medio"}
                                        </span>
                                      )}
                                      {shot.verification_status && shot.verification_status !== "pending" && (
                                        <span
                                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{
                                            backgroundColor:
                                              shot.verification_status === "verified"
                                                ? "rgba(34,197,94,0.14)"
                                                : shot.verification_status === "warning"
                                                  ? "rgba(234,179,8,0.16)"
                                                  : "rgba(239,68,68,0.16)",
                                            color:
                                              shot.verification_status === "verified"
                                                ? "#4ade80"
                                                : shot.verification_status === "warning"
                                                  ? "#facc15"
                                                  : "#f87171",
                                          }}
                                          title={shot.verification_note || "Estado de auditoría subtítulo↔pantalla"}
                                        >
                                          {shot.verification_status === "verified"
                                            ? "✓ Verificado"
                                            : shot.verification_status === "warning"
                                              ? "⚠ Revisar encaje"
                                              : "✕ Desajuste"}
                                        </span>
                                      )}
                                      {shot.composition_layout === "split_dual" && (
                                        <span
                                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{ backgroundColor: "rgba(56,189,248,0.14)", color: "#38bdf8" }}
                                          title="Composición de 2 imágenes en pantalla dividida"
                                        >
                                          🖼️ Doble imagen
                                        </span>
                                      )}
                                      {shot.composition_layout === "framed_backdrop" && (
                                        <span
                                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{ backgroundColor: "rgba(168,85,247,0.14)", color: "#c084fc" }}
                                          title="Imagen enmarcada sobre fondo vivo animado"
                                        >
                                          ✨ Fondo vivo
                                        </span>
                                      )}
                                      {shot.end_callout_value && (
                                        <span
                                          className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                                          style={{ backgroundColor: "rgba(250,204,21,0.14)", color: "#facc15" }}
                                          title="Ficha de dato verificado al final de la frase"
                                        >
                                          📊 {shot.end_callout_label ? `${shot.end_callout_label}: ` : ""}{shot.end_callout_value}
                                        </span>
                                      )}
                                    </div>
                                    <span
                                      className="font-mono text-[11px] font-semibold tabular-nums"
                                      style={{ color: "var(--ink-secondary)" }}
                                    >
                                      {formatDuration(shot.start)}–{formatDuration(shot.end)}
                                    </span>
                                  </div>
                                  {shot.verification_note && shot.verification_status && shot.verification_status !== "verified" && (
                                    <div
                                      className="rounded px-2 py-1 text-[10px] font-medium"
                                      style={{
                                        backgroundColor:
                                          shot.verification_status === "failed"
                                            ? "rgba(239,68,68,0.12)"
                                            : "rgba(234,179,8,0.12)",
                                        color:
                                          shot.verification_status === "failed" ? "#fca5a5" : "#fde047",
                                      }}
                                    >
                                      Auditoría visual: {shot.verification_note}
                                    </div>
                                  )}

                                  <div
                                    className="text-sm font-bold leading-snug"
                                    style={{ color: "var(--ink-primary)" }}
                                    title={shotSuggestionText(shot)}
                                  >
                                    {shotSuggestionText(shot)}
                                  </div>

                                  {/* Exact spoken phrase + snippet audio button */}
                                  <div
                                    className="flex items-start justify-between gap-2 rounded-md p-2"
                                    style={{ backgroundColor: "rgba(0,0,0,0.08)" }}
                                  >
                                    <p className="line-clamp-2 flex-1 text-[11px] leading-relaxed italic" style={{ color: "var(--ink-secondary)" }}>
                                      “{shot.spoken_text || shot.reason || "Escena sin texto transcrito"}”
                                    </p>
                                    {clip.preview_audio_path && (
                                      <button
                                        type="button"
                                        onClick={() => togglePlaySnippet(item)}
                                        title="Escuchar estos segundos exactos"
                                        aria-label="Escuchar frase exacta"
                                        className="studio-btn-secondary flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                                      >
                                        {playingSnippetKey === key ? (
                                          <Pause className="h-3 w-3" style={{ color: "var(--accent)" }} />
                                        ) : (
                                          <Play className="h-3 w-3" style={{ color: "var(--accent)" }} />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Dropzone / Current WYSIWYG Preview (accepts PC files + right-hand bank items) */}
                                <div
                                  onDragOver={(e: DragEvent<HTMLDivElement>) => {
                                    e.preventDefault();
                                    setDragKey(key);
                                  }}
                                  onDragLeave={() => {
                                    if (dragKey === key) setDragKey(null);
                                  }}
                                  onDrop={(e) => handleDropOnShot(e, job, clip, shot)}
                                  className="relative flex h-40 flex-col items-center justify-center overflow-hidden rounded-lg border-2 border-dashed text-center transition"
                                  style={{
                                    borderColor: isDrag ? "var(--accent)" : meta.border,
                                    backgroundColor: isDrag ? "var(--accent-soft)" : "var(--bg-surface)",
                                  }}
                                >
                                  {isBusy ? (
                                    <span className="font-semibold" style={{ color: "var(--accent)" }}>
                                      Aplicando recurso...
                                    </span>
                                  ) : hasMedia ? (
                                    renderShotVisualCanvas({
                                      job,
                                      clip,
                                      shot,
                                      profile,
                                      onImageClick: () =>
                                        setEditTarget({ jobId: job.job_id, clipId: clip.id, shotId: shot.id }),
                                    })
                                  ) : (
                                    <label className="flex h-full w-full cursor-pointer flex-col items-center justify-center px-3">
                                      <input
                                        type="file"
                                        accept={SHOT_MEDIA_ACCEPT}
                                        className="sr-only"
                                        onChange={(e) => {
                                          handleUploadImageForShot(job, clip, shot, e.target.files?.[0]);
                                          e.target.value = "";
                                        }}
                                      />
                                      <UploadCloud className="mx-auto h-6 w-6" style={{ color: "var(--danger)" }} />
                                      <p className="mt-1 font-bold" style={{ color: "var(--ink-primary)" }}>
                                        Arrastra foto o vídeo
                                      </p>
                                      <p className="text-[10px]" style={{ color: "var(--ink-secondary)" }}>
                                        del banco derecho o de tu PC
                                      </p>
                                    </label>
                                  )}
                                </div>

                                {/* Card Actions */}
                                <div className="space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <label className="studio-btn-secondary inline-flex cursor-pointer items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold">
                                      <ImagePlus className="h-3 w-3" /> Subir
                                      <input
                                        type="file"
                                        accept={SHOT_MEDIA_ACCEPT}
                                        className="sr-only"
                                        onChange={(e) => {
                                          handleUploadImageForShot(job, clip, shot, e.target.files?.[0]);
                                          e.target.value = "";
                                        }}
                                      />
                                    </label>
                                    <button
                                      type="button"
                                      onClick={() => openStockSearchModal(job, clip, shot)}
                                      className="studio-btn-secondary inline-flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold"
                                    >
                                      <Search className="h-3 w-3" /> Stock
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openAiModal(job, clip, shot)}
                                      className="studio-btn-secondary inline-flex flex-1 items-center justify-center gap-1 px-2 py-1.5 text-[11px] font-semibold"
                                    >
                                      <Wand2 className="h-3 w-3" /> Generar IA
                                    </button>
                                    {hasMedia && (status === "yellow" || status === "red") && (
                                      <button
                                        type="button"
                                        onClick={() => handleApproveYellowShot(job, clip, shot)}
                                        title="Validar este recurso en verde"
                                        className="studio-btn-primary inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold"
                                      >
                                        <Check className="h-3 w-3" /> OK
                                      </button>
                                    )}
                                  </div>

                                  {profImgs.length > 0 && (
                                    <select
                                      aria-label={`Elegir imagen propia para ${shot.id}`}
                                      value={shot.custom_image_id || ""}
                                      onChange={async (e) => {
                                        const cid = e.target.value;
                                        if (!cid) return;
                                        setBusyKey(key);
                                        try {
                                          const upd = await api.assignShotAsset(job.job_id, clip.id, shot.id, {
                                            custom_image_id: cid,
                                          });
                                          onJobUpdated(upd);
                                        } finally {
                                          setBusyKey(null);
                                        }
                                      }}
                                      className="studio-input w-full px-2 py-1 text-[11px]"
                                    >
                                      <option value="">Usar de «Mis imágenes»...</option>
                                      {profImgs.map((im) => (
                                        <option key={im.id} value={im.id}>
                                          {im.title}
                                        </option>
                                      ))}
                                    </select>
                                  )}
                                </div>
                                {renderShotPresentationEditor(job, clip, shot, true)}
                                {renderAiDecisionDropdown(shot, status)}
                                {renderSuggestedAlternatives(job, clip, shot, status)}
                              </article>
                            );
                          })}
                          </div>
                        </>
                      )}
                    </section>
                  );
                })}
              </div>
            )}
          </div>

          {renderRightImageBank}
        </div>
      ) : (
        /* ============================ VIEW 2: POR VÍDEO + BANCO VERTICAL ============================ */
        activeVideoEntry && (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_290px]">
            <div className="min-w-0 space-y-4">
              {/* Video selector bar + Per-video Folder Auto-IA + Render single video */}
              <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="font-bold" style={{ color: "var(--ink-primary)" }}>
                    Vídeo:
                  </label>
                  <select
                    value={activeVideoEntry.vKey}
                    onChange={(e) => {
                      setSelectedVideoKey(e.target.value);
                      setPreviewTime(0);
                      setPrerenderPlaying(false);
                      setPrerenderPausedForMissing(null);
                    }}
                    className="studio-input max-w-md px-3 py-1.5 text-xs font-semibold"
                  >
                    {pendingVideos.map((v) => (
                      <option key={v.vKey} value={v.vKey}>
                        [{v.profile?.name || v.job.profile_id}] {v.clip.metadata.titles?.[0] || v.job.episode_name} — Pend. {v.redCount} · Revisar {v.yellowCount} · OK {v.greenCount}
                      </option>
                    ))}
                  </select>
                  <span className="rounded px-2 py-1 font-semibold" style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-secondary)" }}>
                    {clipTypeLabel(activeVideoEntry.clip.clip_type)} · {activeVideoEntry.clip.aspect_ratio}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={poolBusy}
                    onClick={() => {
                      setPerVideoFolderTarget({
                        jobId: activeVideoEntry.job.job_id,
                        clipId: activeVideoEntry.clip.id,
                      });
                      perVideoFolderInputRef.current?.click();
                    }}
                    title="Subir carpeta con fotos y asignarlas automáticamente por IA a este vídeo"
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
                  >
                    <FolderPlus className="h-3.5 w-3.5" /> Subir carpeta a este vídeo
                  </button>
                  <button
                    type="button"
                    disabled={poolBusy}
                    onClick={() =>
                      handleLinkFolder(undefined, {
                        jobId: activeVideoEntry.job.job_id,
                        clipId: activeVideoEntry.clip.id,
                      })
                    }
                    title="Enlazar carpeta del PC y asignar fotos automáticamente por IA a este vídeo"
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> Enlazar carpeta
                  </button>
                  <button
                    type="button"
                    disabled={savingVideo}
                    onClick={() => handleSavePerVideoSubtitles(false)}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
                  >
                    <Save className="h-3.5 w-3.5" /> Guardar
                  </button>
                  <button
                    type="button"
                    disabled={savingVideo || activeVideoEntry.redCount > 0 || !isClipHookReady(activeVideoEntry.clip)}
                    onClick={() => handleSavePerVideoSubtitles(true)}
                    className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 font-semibold disabled:opacity-45"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {activeVideoEntry.redCount > 0
                      ? `Faltan ${activeVideoEntry.redCount} pendientes`
                      : !isClipHookReady(activeVideoEntry.clip)
                        ? "Completa el gancho"
                        : "Renderizar este vídeo"}
                  </button>
                </div>
              </div>

              <div className="studio-card overflow-hidden">
                {renderClipEditingSummary(activeVideoEntry.job, activeVideoEntry.clip)}
              </div>

              <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
                {/* Left 6 cols: Ordered scenes with image thumbnail preview (NO inline subtitle input) */}
                <div className="space-y-2.5 lg:col-span-6">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
                    <span className="font-bold" style={{ color: "var(--ink-secondary)" }}>
                      Escenas del vídeo ({activeVideoEntry.shots.length})
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => selectVideoShots(activeVideoEntry.shots, "all")}
                        className="studio-btn-secondary px-2 py-0.5 text-[11px]"
                      >
                        Sel. todas
                      </button>
                      <button
                        type="button"
                        onClick={() => selectVideoShots(activeVideoEntry.shots, "green")}
                        className="studio-btn-secondary px-2 py-0.5 text-[11px]"
                      >
                        Sel. verdes
                      </button>
                      <button
                        type="button"
                        onClick={() => selectVideoShots(activeVideoEntry.shots, "none")}
                        className="studio-btn-secondary px-2 py-0.5 text-[11px]"
                      >
                        Limpiar
                      </button>
                    </div>
                  </div>

                  {renderContentHookCard(activeVideoEntry.job, activeVideoEntry.clip)}
                  {(activeVideoEntry.clip.storyboard?.shots || []).map((sh, sIdx) => {
                    const st = resolveShotStatus(sh);
                    const meta = SEMAPHORE_META[st];
                    const isSel = currentShotInPreview?.id === sh.id;
                    const sKey = `${activeVideoEntry.job.job_id}::${activeVideoEntry.clip.id}::${sh.id}`;
                    const hasMedia = shotHasAssignedMedia(sh);
                    const thumbSrc =
                      hasMedia && sh.source_type !== "title_card" && sh.source_type !== "quote_card"
                        ? api.shotPreviewUrl(
                            activeVideoEntry.job.job_id,
                            activeVideoEntry.clip.id,
                            sh.id,
                            activeVideoEntry.job.updated_at,
                          )
                        : null;

                    return (
                      <div
                        key={sh.id}
                        onClick={() => {
                          setSelectedShotId(sh.id);
                          setPreviewTime(sh.start + 0.05);
                          setPrerenderPausedForMissing(null);
                          if (previewAudioRef.current) {
                            previewAudioRef.current.currentTime = sh.start;
                          }
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragKey(sKey);
                        }}
                        onDragLeave={() => {
                          if (dragKey === sKey) setDragKey(null);
                        }}
                        onDrop={(e) => handleDropOnShot(e, activeVideoEntry.job, activeVideoEntry.clip, sh)}
                        className="cursor-pointer rounded-lg border p-3 text-xs transition"
                        style={{
                          borderColor:
                            dragKey === sKey
                              ? "var(--accent)"
                              : isSel
                                ? "var(--ink-primary)"
                                : meta.border,
                          backgroundColor: meta.cardBg,
                        }}
                      >
                        <div className="flex gap-3">
                          {/* Left thumbnail preview inside the scene card */}
                          <div
                            className="relative flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-neutral-900"
                            style={{ borderColor: meta.border }}
                          >
                            {thumbSrc ? (
                              isVideoShot(sh) ? (
                                <>
                                  <video
                                    src={thumbSrc}
                                    muted
                                    playsInline
                                    preload="metadata"
                                    className="h-full w-full object-cover"
                                  />
                                  <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/75 px-1 py-0.5 text-[9px] font-bold text-amber-300">
                                    VÍDEO
                                  </span>
                                </>
                              ) : (
                                <img
                                  src={thumbSrc}
                                  alt={sh.id}
                                  className="h-full w-full object-cover"
                                />
                              )
                            ) : (
                              <div className="px-1 text-center text-[10px] font-semibold text-neutral-300">
                                <UploadCloud className="mx-auto h-4 w-4 text-red-400" />
                                <span className="mt-0.5 block">Sin foto</span>
                              </div>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <input
                                  type="checkbox"
                                  aria-label={`Seleccionar escena ${sIdx + 1}`}
                                  checked={selectedShotKeys.has(sKey)}
                                  onChange={() => toggleShotSelected(sKey)}
                                  className="h-3.5 w-3.5 cursor-pointer"
                                />
                                <span
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-bold"
                                  style={{ backgroundColor: meta.bg, color: meta.text }}
                                >
                                  <StatusDot color={meta.color} /> Escena {sIdx + 1}
                                </span>
                                <span className="font-mono text-[11px] tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                                  {formatDuration(sh.start)}–{formatDuration(sh.end)}
                                </span>
                              </div>

                              <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <label className="studio-btn-secondary inline-flex cursor-pointer items-center gap-1 px-2 py-1 text-[11px] font-semibold">
                                  <ImagePlus className="h-3 w-3" /> Subir
                                  <input
                                    type="file"
                                    accept={SHOT_MEDIA_ACCEPT}
                                    className="sr-only"
                                    onChange={(e) => {
                                      handleUploadImageForShot(
                                        activeVideoEntry.job,
                                        activeVideoEntry.clip,
                                        sh,
                                        e.target.files?.[0],
                                      );
                                      e.target.value = "";
                                    }}
                                  />
                                </label>
                                <button
                                  type="button"
                                  onClick={() => openStockSearchModal(activeVideoEntry.job, activeVideoEntry.clip, sh)}
                                  className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold"
                                >
                                  <Search className="h-3 w-3" /> Stock
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openAiModal(activeVideoEntry.job, activeVideoEntry.clip, sh)}
                                  className="studio-btn-secondary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold"
                                >
                                  <Wand2 className="h-3 w-3" /> IA
                                </button>
                                {hasMedia && (st === "yellow" || st === "red") && (
                                  <button
                                    type="button"
                                    onClick={() => handleApproveYellowShot(activeVideoEntry.job, activeVideoEntry.clip, sh)}
                                    className="studio-btn-primary inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold"
                                  >
                                    <Check className="h-3 w-3" /> OK
                                  </button>
                                )}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1 text-[10px]">
                              {sh.composition_layout && sh.composition_layout !== "fullscreen" && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-semibold"
                                  style={{ backgroundColor: "rgba(56,189,248,0.16)", color: "#7dd3fc" }}
                                >
                                  {sh.composition_layout === "split_dual" ? "🖼️ Doble" : "✨ Fondo vivo"}
                                </span>
                              )}
                              {sh.end_callout_value && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-semibold"
                                  style={{ backgroundColor: "rgba(234,179,8,0.16)", color: "#fde047" }}
                                >
                                  📊 {sh.end_callout_value}
                                </span>
                              )}
                              {sh.transition_style && sh.transition_style !== "cut" && (
                                <span
                                  className="rounded px-1.5 py-0.5 font-semibold"
                                  style={{ backgroundColor: "rgba(255,255,255,0.08)", color: "var(--ink-secondary)" }}
                                >
                                  🎬 {TRANSITION_LABELS[sh.transition_style] || sh.transition_style}
                                </span>
                              )}
                            </div>

                            <div className="font-bold leading-snug" style={{ color: "var(--ink-primary)" }}>
                              {shotSuggestionText(sh)}
                            </div>
                            <p className="line-clamp-2 text-[11px] italic" style={{ color: "var(--ink-secondary)" }}>
                              “{sh.spoken_text || sh.reason}”
                            </p>
                          </div>
                        </div>
                        {renderAiDecisionDropdown(sh, st)}
                        {renderSuggestedAlternatives(activeVideoEntry.job, activeVideoEntry.clip, sh, st)}
                      </div>
                    );
                  })}
                </div>

                {/* Right 6 cols: Pre-rendered Video Player + Editable Subtitle Box + Horizontal Image Bank */}
                <div className="lg:col-span-6">
                  <div className="studio-card sticky top-4 space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                        Reproductor prerenderizado
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono tabular-nums" style={{ color: "var(--ink-muted)" }}>
                          {formatDuration(previewTime)} /{" "}
                          {formatDuration(activeVideoEntry.clip.storyboard?.duration || 0)}
                        </span>
                        {activeVideoEntry.clip.preview_audio_path && (
                          <button
                            type="button"
                            onClick={() => {
                              const el = previewAudioRef.current;
                              if (!el) return;
                              if (prerenderPlaying) {
                                el.pause();
                                setPrerenderPlaying(false);
                              } else {
                                setPrerenderPausedForMissing(null);
                                el.play().catch(() => {});
                                setPrerenderPlaying(true);
                              }
                            }}
                            className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-[11px] font-semibold"
                          >
                            {prerenderPlaying ? (
                              <>
                                <Pause className="h-3 w-3" /> Pausar
                              </>
                            ) : (
                              <>
                                <Play className="h-3 w-3" /> Reproducir vídeo prerenderizado
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Interactive Preview Canvas (dropzone + pause-at-end when scene has no image) */}
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        setPrerenderDragOver(true);
                      }}
                      onDragLeave={() => setPrerenderDragOver(false)}
                      onDrop={(e) => {
                        setPrerenderDragOver(false);
                        if (!currentShotInPreview) return;
                        const wasPausedMissing = prerenderPausedForMissing === currentShotInPreview.id;
                        handleDropOnShot(e, activeVideoEntry.job, activeVideoEntry.clip, currentShotInPreview);
                        if (wasPausedMissing) {
                          setPrerenderPausedForMissing(null);
                        }
                      }}
                      className="flex items-center justify-center rounded-lg bg-neutral-950 p-3 transition"
                      style={
                        prerenderDragOver
                          ? { outline: "2px solid var(--accent)", outlineOffset: "2px" }
                          : undefined
                      }
                    >
                      <div
                        className="relative flex w-full items-center justify-center overflow-hidden rounded bg-neutral-900"
                        style={{
                          aspectRatio:
                            activeVideoEntry.clip.aspect_ratio === "9:16"
                              ? "9 / 16"
                              : activeVideoEntry.clip.aspect_ratio === "1:1"
                                ? "1 / 1"
                                : "16 / 9",
                          maxHeight: "48vh",
                          maxWidth: activeVideoEntry.clip.aspect_ratio === "9:16" ? "15rem" : "100%",
                        }}
                      >
                        {currentShotInPreview && shotHasAssignedMedia(currentShotInPreview) ? (
                          renderShotVisualCanvas({
                            job: activeVideoEntry.job,
                            clip: activeVideoEntry.clip,
                            shot: currentShotInPreview,
                            profile: activeVideoEntry.profile,
                            isLargePreview: true,
                            isPlayingPreview: prerenderPlaying,
                            onImageClick: () =>
                              setEditTarget({
                                jobId: activeVideoEntry.job.job_id,
                                clipId: activeVideoEntry.clip.id,
                                shotId: currentShotInPreview.id,
                              }),
                          })
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center p-5 text-center text-xs text-neutral-200">
                            <UploadCloud className="h-8 w-8 text-amber-400" />
                            <p className="mt-2 text-sm font-extrabold">Añadir imagen o vídeo</p>
                            {currentShotInPreview && (
                              <p className="mt-1 text-[11px] text-neutral-300">
                                {shotSuggestionText(currentShotInPreview)}
                              </p>
                            )}
                            {prerenderPausedForMissing && (
                              <p className="mt-2 rounded bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-300">
                                Pausado al finalizar la escena · Arrastra o elige abajo
                              </p>
                            )}
                          </div>
                        )}

                        {currentSubtitleInPreview && (
                          <div className="pointer-events-none absolute inset-x-3 bottom-5 flex justify-center">
                            <div
                              className="rounded-md px-3 py-1.5 text-center text-sm font-extrabold tracking-wide shadow-lg"
                              style={{
                                backgroundColor: "rgba(0,0,0,0.68)",
                                color: activeVideoEntry.profile?.subtitles.highlight_color || "#FFD400",
                                textShadow: "0 2px 4px rgba(0,0,0,0.9)",
                              }}
                            >
                              {activeVideoEntry.profile?.subtitles.uppercase
                                ? currentSubtitleInPreview.toUpperCase()
                                : currentSubtitleInPreview}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {activeVideoEntry.clip.preview_audio_path && (
                      <audio
                        ref={previewAudioRef}
                        controls
                        preload="metadata"
                        src={`/api/media/processing/${encodeURIComponent(activeVideoEntry.job.job_id)}/clips/${encodeURIComponent(activeVideoEntry.clip.id)}/preview.mp3`}
                        onPlay={() => setPrerenderPlaying(true)}
                        onPause={() => setPrerenderPlaying(false)}
                        onEnded={() => setPrerenderPlaying(false)}
                        onTimeUpdate={(e) => {
                          const el = e.target as HTMLAudioElement;
                          const t = el.currentTime;
                          setPreviewTime(t);
                          const shots = activeVideoEntry.clip.storyboard?.shots || [];
                          const cur = shots.find((s) => t >= s.start && t <= s.end);
                          if (cur) {
                            if (selectedShotId !== cur.id) setSelectedShotId(cur.id);
                            const missing = !shotHasAssignedMedia(cur);
                            if (
                              missing &&
                              !el.paused &&
                              t >= cur.end - 0.12 &&
                              prerenderPausedForMissing !== cur.id
                            ) {
                              el.pause();
                              setPrerenderPlaying(false);
                              setPrerenderPausedForMissing(cur.id);
                              onAnnounce("Escena sin imagen pausada al final de la frase. Añade una imagen para continuar.");
                            }
                          }
                        }}
                        className="w-full"
                      />
                    )}

                    {currentShotInPreview &&
                      renderShotPresentationEditor(
                        activeVideoEntry.job,
                        activeVideoEntry.clip,
                        currentShotInPreview,
                        false,
                      )}

                    {/* Editable subtitle block below the player for the active/clicked scene */}
                    <div className="studio-card-subtle space-y-2 p-3 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                          Subtítulo de la escena seleccionada
                        </span>
                        <button
                          type="button"
                          disabled={savingVideo}
                          onClick={() => handleSavePerVideoSubtitles(false)}
                          className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold"
                        >
                          <Save className="h-3 w-3" /> Guardar texto
                        </button>
                      </div>
                      {activeEditSubtitles.length === 0 ? (
                        <p className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                          Pulsa en cualquier escena de la izquierda para editar su subtítulo aquí.
                        </p>
                      ) : (
                        <div className="space-y-1.5">
                          {activeEditSubtitles.map((ln) => (
                            <div key={ln.index} className="flex items-center gap-2">
                              <span className="w-12 shrink-0 font-mono text-[10px] tabular-nums" style={{ color: "var(--ink-muted)" }}>
                                {formatDuration(ln.start)}
                              </span>
                              <input
                                type="text"
                                value={subtitleEdits[ln.index] ?? ln.text}
                                onChange={(e) =>
                                  setSubtitleEdits((prev) => ({ ...prev, [ln.index]: e.target.value }))
                                }
                                className="studio-input flex-1 px-2.5 py-1.5 text-xs font-medium"
                              />
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Horizontal scrollable Image Bank right under the player */}
                    <div className="space-y-2 border-t pt-3 text-xs" style={{ borderColor: "var(--border-subtle)" }}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                          Banco rápido (haz clic o arrastra al reproductor)
                        </span>
                        {horizontalFolderOptions.length > 0 && (
                          <select
                            aria-label="Filtrar carpeta banco horizontal"
                            value={horizontalFolderFilter}
                            onChange={(e) => setHorizontalFolderFilter(e.target.value)}
                            className="studio-input px-2 py-1 text-[11px]"
                          >
                            <option value="all">Todas las carpetas ({poolItems.length})</option>
                            {horizontalFolderOptions.map((fn) => (
                              <option key={fn} value={fn}>
                                {fn}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      {horizontalPoolItems.length === 0 ? (
                        <p className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                          No hay imágenes en el banco todavía. Sube o enlaza una carpeta arriba.
                        </p>
                      ) : (
                        <div className="flex gap-2 overflow-x-auto pb-2">
                          {horizontalPoolItems.map((img) => (
                            <button
                              key={img.abs_path}
                              type="button"
                              draggable
                              onDragStart={(e) => {
                                e.dataTransfer.setData(POOL_DRAG_PATH_MIME, img.abs_path);
                                e.dataTransfer.setData(POOL_DRAG_TITLE_MIME, img.title);
                                e.dataTransfer.effectAllowed = "copy";
                              }}
                              onClick={() => {
                                if (!currentShotInPreview) return;
                                const shouldResume = prerenderPausedForMissing === currentShotInPreview.id;
                                handleAssignPoolItemToShot(
                                  img,
                                  activeVideoEntry.job,
                                  activeVideoEntry.clip,
                                  currentShotInPreview,
                                  shouldResume,
                                );
                              }}
                              title={`Aplicar o arrastrar «${img.title}» a la escena actual`}
                              className="group w-20 shrink-0 overflow-hidden rounded-md border text-left transition hover:shadow"
                              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)" }}
                            >
                              <div className="aspect-square w-20 overflow-hidden bg-neutral-900">
                                <img
                                  src={img.preview_url}
                                  alt={img.title}
                                  loading="lazy"
                                  className="h-full w-full object-cover transition group-hover:scale-105"
                                />
                              </div>
                              <div className="truncate px-1 py-0.5 text-[10px] font-medium" style={{ color: "var(--ink-primary)" }}>
                                {img.title}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {renderRightImageBank}
          </div>
        )
      )}

      {/* Multi-select Bulk Actions Bar */}
      {awaitingJobs.length > 0 && selectedShotKeys.size > 0 && (
        <div
          className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center gap-2 rounded-xl border px-4 py-2.5 text-xs shadow-2xl"
          style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
        >
          <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
            {selectedShotKeys.size} {selectedShotKeys.size === 1 ? "escena" : "escenas"}
          </span>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkShotsAction("mark_yellow")}
            className="studio-btn-secondary px-2.5 py-1.5 font-semibold"
          >
            Marcar dudosas (quitar check)
          </button>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkShotsAction("clear_image")}
            className="studio-btn-secondary px-2.5 py-1.5 font-semibold"
            style={{ color: "var(--danger)" }}
          >
            Quitar imágenes
          </button>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => handleBulkShotsAction("approve_green")}
            className="studio-btn-primary px-2.5 py-1.5 font-semibold"
          >
            Validar en verde
          </button>
          <button
            type="button"
            onClick={() => setSelectedShotKeys(new Set())}
            className="studio-btn-secondary p-1.5"
            aria-label="Limpiar selección"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Floating Batch Render CTA */}
      {awaitingJobs.length > 0 && viewMode === "batch" && (
        <div
          className="fixed right-6 bottom-6 z-30 flex items-center gap-3 rounded-xl border px-4 py-3 shadow-2xl"
          style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
        >
          <div className="text-xs">
            <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
              {totalRedCount === 0
                ? "Todos los huecos completados"
                : `Faltan ${totalRedCount} pendientes por resolver`}
            </div>
            <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
              {readyVideosCount} {readyVideosCount === 1 ? "vídeo listo" : "vídeos listos"} de {pendingVideos.length}
            </div>
          </div>
          <button
            type="button"
            disabled={renderingBatch || readyVideosCount === 0}
            onClick={handleRenderBatch}
            className="studio-btn-primary inline-flex items-center gap-2 px-4 py-2.5 text-xs font-bold disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5" />
            {renderingBatch ? "Enviando lote..." : `Renderizar lote (${readyVideosCount} vídeos)`}
          </button>
        </div>
      )}

      {/* Fullscreen image editor (brush: erase / arrow / AI edit) */}
      {editTarget && editSrc && (
        <ImageEditorModal
          src={editSrc}
          title={editTitle}
          canUndoImage={(editShot?.image_history?.length ?? 0) > 0}
          canRedoImage={(editShot?.image_redo?.length ?? 0) > 0}
          onUndoImage={async () => {
            const updated = await api.undoShotImage(editTarget.jobId, editTarget.clipId, editTarget.shotId);
            onJobUpdated(updated);
          }}
          onRedoImage={async () => {
            const updated = await api.redoShotImage(editTarget.jobId, editTarget.clipId, editTarget.shotId);
            onJobUpdated(updated);
          }}
          costUsd={editShot?.ai_cost_usd ?? 0}
          totalUsd={editJob?.cost?.cost_usd ?? 0}
          eurRate={editJob?.cost && editJob.cost.cost_usd > 0 ? editJob.cost.cost_eur / editJob.cost.cost_usd : 0.92}
          onClose={() => setEditTarget(null)}
          onApply={async (action, mask, prompt) => {
            const updated = await api.editShotImage(
              editTarget.jobId,
              editTarget.clipId,
              editTarget.shotId,
              action,
              mask,
              prompt,
            );
            onJobUpdated(updated);
            loadPool();
            onAnnounce(
              action === "manual"
                ? "Edición manual guardada en la imagen."
                : action === "text"
                ? "Texto añadido a la imagen."
                : action === "arrow"
                ? "Flecha roja añadida a la imagen."
                : action === "erase"
                  ? "Zona borrada con IA."
                  : "Imagen modificada con IA.",
            );
          }}
        />
      )}

      {/* Stock Search Modal */}
      {stockTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="studio-card flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b px-5 py-3.5" style={{ borderColor: "var(--border-subtle)" }}>
              <div>
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Buscar stock libre de derechos
                </h2>
                <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                  {shotSuggestionText(stockTarget.shot)}
                </p>
              </div>
              <button type="button" onClick={() => setStockTarget(null)} className="studio-btn-secondary p-1.5">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex gap-2 border-b p-4" style={{ borderColor: "var(--border-subtle)" }}>
              <input
                type="text"
                value={stockQuery}
                onChange={(e) => setStockQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") runStockSearch();
                }}
                placeholder="Búsqueda en inglés (2-4 palabras)..."
                className="studio-input flex-1 px-3 py-2 text-xs"
              />
              <button
                type="button"
                disabled={stockLoading}
                onClick={runStockSearch}
                className="studio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
              >
                <Search className="h-3.5 w-3.5" /> {stockLoading ? "Buscando..." : "Buscar"}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {stockLoading ? (
                <div className="py-12 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
                  Consultando bancos de stock...
                </div>
              ) : stockResults.length === 0 ? (
                <div className="py-12 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
                  Sin resultados. Prueba con otras palabras en inglés.
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {stockResults.map((res) => (
                    <button
                      key={res.asset_id}
                      type="button"
                      disabled={Boolean(stockApplyingId)}
                      onClick={() => applyStockCandidate(res)}
                      className="studio-card group overflow-hidden text-left transition hover:shadow-md"
                    >
                      <div className="relative h-32 w-full bg-neutral-900">
                        <img src={res.thumb_url} alt={res.label} className="h-full w-full object-cover" />
                        <span className="absolute top-1.5 left-1.5 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white uppercase">
                          {res.provider} · {res.media_type}
                        </span>
                      </div>
                      <div className="p-2 text-[11px]">
                        <div className="truncate font-semibold" style={{ color: "var(--ink-primary)" }}>
                          {stockApplyingId === res.asset_id ? "Descargando..." : res.label || res.asset_id}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* AI Image Generation Modal */}
      {aiTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="studio-card w-full max-w-lg space-y-4 p-5 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Generar imagen con IA
              </h2>
              <button type="button" onClick={() => setAiTarget(null)} className="studio-btn-secondary p-1">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-lg p-3" style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-primary)" }}>
              <div className="font-bold">{shotSuggestionText(aiTarget.shot)}</div>
              <div className="mt-1 italic" style={{ color: "var(--ink-secondary)" }}>
                “{aiTarget.shot.spoken_text || aiTarget.shot.reason}”
              </div>
            </div>

            <div>
              <label className="block font-semibold" style={{ color: "var(--ink-primary)" }}>
                Prompt visual (editable)
              </label>
              <textarea
                rows={3}
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                className="studio-input mt-1 w-full px-3 py-2 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAiTarget(null)} className="studio-btn-secondary px-3.5 py-2 font-semibold">
                Cancelar
              </button>
              <button
                type="button"
                disabled={aiGenerating || !aiPrompt.trim()}
                onClick={handleGenerateAiForShot}
                className="studio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 font-semibold"
              >
                <Wand2 className="h-3.5 w-3.5" />
                {aiGenerating ? "Generando..." : "Generar y aplicar"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
