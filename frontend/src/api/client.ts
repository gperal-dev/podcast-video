import type {
  AIImagePreviewResponse,
  AnalyticsSummary,
  AppSettings,
  AspectRatio,
  ContentHookConfig,
  DeletedProjectArchive,
  FontItem,
  GalleryItem,
  GlobalLogEntry,
  ImageDisplayMode,
  ImagePriority,
  JobState,
  MusicTrackItem,
  OutroTTSPreviewResponse,
  PodcasterProfile,
  ProjectWatcherStatus,
  ReviewPoolItem,
  ShoppingListResponse,
  StockSearchResult,
  SystemStatus,
  TelemetrySnapshot,
  TTSPreviewResponse,
  TTSVoiceCatalog,
  WatcherStatus,
} from "../types";

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `Error HTTP ${res.status}`;
    try {
      const err = await res.json();
      if (err?.detail) msg = String(err.detail);
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getSystemStatus: () => jsonReq<SystemStatus>("/api/system/status"),
  getTelemetry: () => jsonReq<TelemetrySnapshot>("/api/system/telemetry"),
  runDoctor: (testApis = true) =>
    jsonReq<Record<string, unknown>>(`/api/system/doctor?test_apis=${testApis ? "true" : "false"}`),
  getAnalyticsSummary: (days = 30, profileId?: string) => {
    const q = new URLSearchParams({ days: String(days) });
    if (profileId) q.set("profile_id", profileId);
    return jsonReq<AnalyticsSummary>(`/api/analytics/summary?${q.toString()}`);
  },
  getGlobalLogs: (limit = 400, profileId?: string, level?: string) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (profileId) q.set("profile_id", profileId);
    if (level && level !== "all") q.set("level", level);
    return jsonReq<{ events: GlobalLogEntry[] }>(`/api/logs/global?${q.toString()}`);
  },
  getSettings: () => jsonReq<AppSettings>("/api/settings"),
  updateSettings: (payload: Record<string, unknown>) =>
    jsonReq<AppSettings>("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  listProfiles: () => jsonReq<PodcasterProfile[]>("/api/profiles"),
  createProfile: (profile: PodcasterProfile) =>
    jsonReq<PodcasterProfile>("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile),
    }),
  updateProfile: (profileId: string, profile: PodcasterProfile) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(profile),
    }),
  duplicateProfile: (profileId: string, newName?: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/duplicate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ new_name: newName }),
    }),
  deleteProfile: (profileId: string) =>
    jsonReq<{ status: string; archived?: boolean; profile_id: string; archive_id?: string }>(
      `/api/profiles/${profileId}`,
      { method: "DELETE" },
    ),
  listDeletedProfiles: () => jsonReq<DeletedProjectArchive[]>("/api/profiles/deleted"),
  restoreDeletedProfile: (archiveId: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/deleted/${encodeURIComponent(archiveId)}/restore`, {
      method: "POST",
    }),
  purgeDeletedProfile: (archiveId: string) =>
    jsonReq<{ status: string; archive_id: string }>(
      `/api/profiles/deleted/${encodeURIComponent(archiveId)}`,
      { method: "DELETE" },
    ),

  uploadProfileImage: async (
    profileId: string,
    file: File,
    meta: { title: string; usage_instructions: string; priority: ImagePriority; display_mode: ImageDisplayMode },
  ): Promise<PodcasterProfile> => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("title", meta.title);
    fd.append("usage_instructions", meta.usage_instructions);
    fd.append("priority", meta.priority);
    fd.append("display_mode", meta.display_mode);
    return jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/images`, { method: "POST", body: fd });
  },

  updateProfileImage: (
    profileId: string,
    imageId: string,
    meta: Partial<{ title: string; usage_instructions: string; priority: ImagePriority; display_mode: ImageDisplayMode }>,
  ) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/images/${imageId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(meta),
    }),

  deleteProfileImage: (profileId: string, imageId: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/images/${imageId}`, { method: "DELETE" }),

  generateAIImage: (prompt: string, aspect_ratio: AspectRatio = "9:16") =>
    jsonReq<AIImagePreviewResponse>("/api/ai/generate-image", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, aspect_ratio }),
    }),

  addProfileAIImage: (
    profileId: string,
    payload: {
      preview_filename: string;
      title: string;
      usage_instructions: string;
      priority: ImagePriority;
      display_mode: ImageDisplayMode;
    },
  ) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/images/from-ai`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),

  listFonts: (profileId?: string) =>
    jsonReq<FontItem[]>(profileId ? `/api/fonts?profile_id=${encodeURIComponent(profileId)}` : "/api/fonts"),

  uploadProfileFont: (profileId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/fonts`, { method: "POST", body: fd });
  },

  listMusicLibrary: (profileId?: string) =>
    jsonReq<MusicTrackItem[]>(
      profileId ? `/api/music/library?profile_id=${encodeURIComponent(profileId)}` : "/api/music/library",
    ),

  uploadBgMusic: (profileId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/bg-music`, { method: "POST", body: fd });
  },

  deleteBgMusic: (profileId: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/bg-music`, { method: "DELETE" }),

  getTtsVoices: () => jsonReq<TTSVoiceCatalog>("/api/tts/voices"),
  previewTts: (payload: {
    text: string;
    engine: string;
    voice: string;
    rate: string;
    openrouter_audio_model: string;
  }) =>
    jsonReq<TTSPreviewResponse>("/api/tts/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  uploadOutroAudio: (profileId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/outro-audio`, { method: "POST", body: fd });
  },
  deleteOutroAudio: (profileId: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${profileId}/outro-audio`, { method: "DELETE" }),
  previewProfileOutroTts: (
    profileId: string,
    payload: {
      force?: boolean;
      tts_text?: string;
      tts_engine?: string;
      tts_voice?: string;
      tts_rate?: string;
      openrouter_audio_model?: string;
    } = {},
  ) =>
    jsonReq<OutroTTSPreviewResponse>(`/api/profiles/${profileId}/outro-tts-preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  profileAudioUrl: (profileId: string, filename: string) =>
    `/api/profiles/${encodeURIComponent(profileId)}/audio/${encodeURIComponent(filename)}`,

  listJobs: () => jsonReq<JobState[]>("/api/jobs"),
  getJob: (jobId: string) => jsonReq<JobState>(`/api/jobs/${jobId}`),

  uploadAndStartJob: (
    formData: FormData,
    onProgress: (pct: number) => void,
  ): Promise<JobState> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/jobs");
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as JobState);
          } catch {
            reject(new Error("Respuesta inesperada del servidor."));
          }
        } else {
          try {
            const err = JSON.parse(xhr.responseText);
            reject(new Error(err?.detail || `Error ${xhr.status}`));
          } catch {
            reject(new Error(`Error HTTP ${xhr.status}`));
          }
        }
      };
      xhr.onerror = () => reject(new Error("Error de red subiendo el archivo."));
      xhr.send(formData);
    }),

  cancelJob: (jobId: string) => jsonReq<JobState>(`/api/jobs/${jobId}/cancel`, { method: "POST" }),
  pauseJob: (jobId: string, force = false) =>
    jsonReq<{ paused: boolean; requires_force?: boolean; phase?: string; message?: string; job?: JobState }>(
      `/api/jobs/${jobId}/pause`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      },
    ),
  pauseAllJobs: (force = false) =>
    jsonReq<{ paused: boolean; requires_force?: boolean; risky_job_ids?: string[]; message?: string; paused_job_ids?: string[] }>(
      "/api/jobs/pause-all",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force }),
      },
    ),
  resumeAllJobs: () => jsonReq<{ count: number; jobs: JobState[] }>("/api/jobs/resume-all", { method: "POST" }),
  resumeJob: (jobId: string) => jsonReq<JobState>(`/api/jobs/${jobId}/resume`, { method: "POST" }),
  saveReviewEdits: (jobId: string, clips: unknown[]) =>
    jsonReq<JobState>(`/api/jobs/${jobId}/review`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clips }),
    }),
  approveJob: (jobId: string) => jsonReq<JobState>(`/api/jobs/${jobId}/approve`, { method: "POST" }),
  selectTopics: (
    jobId: string,
    selections: {
      candidate_id?: string | null;
      id?: string;
      clip_type?: string;
      intro_curtain_enabled?: boolean | null;
      title?: string;
    }[],
    pauseBeforeRender?: boolean,
  ) =>
    jsonReq<JobState>(`/api/jobs/${jobId}/select-topics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        selections,
        pause_before_render: pauseBeforeRender,
      }),
    }),
  proposeBlock: (jobId: string, blockIndex: number, clipType = "short_conclusive") =>
    jsonReq<Record<string, unknown>>(`/api/jobs/${jobId}/propose-block`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ block_index: blockIndex, clip_type: clipType }),
    }),
  getJobLogs: (jobId: string) =>
    jsonReq<{ job_id: string; events: Record<string, unknown>[] }>(`/api/jobs/${jobId}/logs`),
  sourceAudioUrl: (jobId: string) =>
    `/api/media/processing/${encodeURIComponent(jobId)}/source-audio`,

  getWatcher: () => jsonReq<WatcherStatus>("/api/watcher"),
  startWatcher: (profileId: string) =>
    jsonReq<WatcherStatus>("/api/watcher/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profile_id: profileId, process_existing: false }),
    }),
  stopWatcher: () => jsonReq<WatcherStatus>("/api/watcher/stop", { method: "POST" }),

  listWatchers: () => jsonReq<Record<string, ProjectWatcherStatus>>("/api/watchers"),
  startProjectWatcher: (
    profileId: string,
    watchDir?: string,
    processExisting = false,
    watchProcessedFolder?: string,
  ) =>
    jsonReq<ProjectWatcherStatus>(`/api/watchers/${encodeURIComponent(profileId)}/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        watch_dir: watchDir || null,
        watch_processed_folder: watchProcessedFolder ?? null,
        process_existing: processExisting,
      }),
    }),
  stopProjectWatcher: (profileId: string) =>
    jsonReq<ProjectWatcherStatus>(`/api/watchers/${encodeURIComponent(profileId)}/stop`, {
      method: "POST",
    }),
  pickFolder: () => jsonReq<{ path: string | null }>("/api/system/pick-folder", { method: "POST" }),
  createFolder: (path: string) =>
    jsonReq<{ path: string }>("/api/system/create-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    }),
  uploadProfileCover: (profileId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<PodcasterProfile>(`/api/profiles/${encodeURIComponent(profileId)}/cover`, {
      method: "POST",
      body: fd,
    });
  },
  deleteProfileCover: (profileId: string) =>
    jsonReq<PodcasterProfile>(`/api/profiles/${encodeURIComponent(profileId)}/cover`, { method: "DELETE" }),
  uploadBatchJobs: (
    formData: FormData,
    onProgress: (pct: number) => void,
  ): Promise<{ count: number; jobs: JobState[] }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/jobs/batch");
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          onProgress(Math.round((ev.loaded / ev.total) * 100));
        }
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as { count: number; jobs: JobState[] });
          } catch {
            reject(new Error("Respuesta inesperada del servidor."));
          }
        } else {
          try {
            const err = JSON.parse(xhr.responseText);
            reject(new Error(err?.detail || `Error ${xhr.status}`));
          } catch {
            reject(new Error(`Error HTTP ${xhr.status}`));
          }
        }
      };
      xhr.onerror = () => reject(new Error("Error de red subiendo el lote."));
      xhr.send(formData);
    }),

  getGallery: (episode?: string, clipType?: string) => {
    const q = new URLSearchParams();
    if (episode) q.set("episode", episode);
    if (clipType && clipType !== "all") q.set("clip_type", clipType);
    const qs = q.toString();
    return jsonReq<GalleryItem[]>(`/api/media/gallery${qs ? `?${qs}` : ""}`);
  },
  openOutputFolder: () => jsonReq<{ status: string; path: string }>("/api/media/open-output", { method: "POST" }),
  shotPreviewUrl: (jobId: string, clipId: string, shotId: string, rev?: string | number) => {
    const base = `/api/media/shot-preview/${encodeURIComponent(jobId)}/${encodeURIComponent(clipId)}/${encodeURIComponent(shotId)}`;
    return rev !== undefined ? `${base}?v=${encodeURIComponent(String(rev))}` : base;
  },
  localImageUrl: (absPath: string, jobId?: string) =>
    `/api/media/local-image?path=${encodeURIComponent(absPath)}${jobId ? `&job_id=${encodeURIComponent(jobId)}` : ""}`,
  shotSecondaryPreviewUrl: (jobId: string, clipId: string, shotId: string, rev?: string | number) => {
    const base = `/api/media/shot-secondary-preview/${encodeURIComponent(jobId)}/${encodeURIComponent(clipId)}/${encodeURIComponent(shotId)}`;
    return rev !== undefined ? `${base}?v=${encodeURIComponent(String(rev))}` : base;
  },
  clipBackdropUrl: (jobId: string, clipId: string, rev?: string | number) => {
    const base = `/api/media/clip-backdrop/${encodeURIComponent(jobId)}/${encodeURIComponent(clipId)}`;
    return rev !== undefined ? `${base}?v=${encodeURIComponent(String(rev))}` : base;
  },
  uploadShotImage: (jobId: string, clipId: string, shotId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/upload-image`,
      { method: "POST", body: fd },
    );
  },
  uploadShotSecondaryImage: (jobId: string, clipId: string, shotId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/upload-secondary-image`,
      { method: "POST", body: fd },
    );
  },
  updateShotPresentation: (
    jobId: string,
    clipId: string,
    shotId: string,
    payload: {
      composition_layout?: "fullscreen" | "framed_backdrop" | "split_dual";
      transition_style?: string;
      secondary_media_path?: string;
      primary_label?: string;
      secondary_label?: string;
      end_callout_label?: string;
      end_callout_value?: string;
      card_title?: string;
      card_subtitle?: string;
    },
  ) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/presentation`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  editShotImage: (
    jobId: string,
    clipId: string,
    shotId: string,
    action: "erase" | "arrow" | "edit" | "text" | "manual",
    mask: Blob | null,
    prompt = "",
  ) => {
    const fd = new FormData();
    fd.append("action", action);
    fd.append("prompt", prompt);
    if (mask) fd.append("mask", mask, "mask.png");
    return jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/edit-image`,
      { method: "POST", body: fd },
    );
  },
  undoShotImage: (jobId: string, clipId: string, shotId: string) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/image-undo`,
      { method: "POST" },
    ),
  redoShotImage: (jobId: string, clipId: string, shotId: string) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/image-redo`,
      { method: "POST" },
    ),
  assignShotAsset: (
    jobId: string,
    clipId: string,
    shotId: string,
    payload: {
      custom_image_id?: string | null;
      approve_current?: boolean;
      stock_candidate?: StockSearchResult;
      stock_query?: string;
    },
  ) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/assign`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  generateShotAIImage: (
    jobId: string,
    clipId: string,
    shotId: string,
    payload: { prompt?: string; preview_filename?: string } = {},
  ) =>
    jsonReq<{ job: JobState; prompt_used: string; preview_url: string }>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/shots/${encodeURIComponent(shotId)}/generate-ai`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  searchStockAssets: (query: string, aspectRatio: AspectRatio = "9:16", profileId?: string) => {
    const q = new URLSearchParams({ query, aspect_ratio: aspectRatio });
    if (profileId) q.set("profile_id", profileId);
    return jsonReq<{ query: string; results: StockSearchResult[] }>(`/api/stock/search?${q.toString()}`);
  },
  renderReviewBatch: (jobIds?: string[]) =>
    jsonReq<{ queued_jobs_count: number; queued_videos_count: number; jobs: JobState[] }>(
      "/api/review/render-batch",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(jobIds ? { job_ids: jobIds } : {}),
      },
    ),
  createJobsFromFolder: (payload: Record<string, unknown>) =>
    jsonReq<{ count: number; jobs: JobState[] }>("/api/jobs/from-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  getReviewPool: (folderPath?: string, profileId?: string) => {
    const q = new URLSearchParams();
    if (folderPath) q.set("folder_path", folderPath);
    if (profileId && profileId !== "all") q.set("profile_id", profileId);
    const qs = q.toString();
    return jsonReq<{ items: ReviewPoolItem[]; linked_folders: string[] }>(
      `/api/review/pool${qs ? `?${qs}` : ""}`,
    );
  },
  uploadReviewPool: (
    files: File[],
    opts?: {
      autoAssign?: boolean;
      overwriteYellow?: boolean;
      overwriteGreen?: boolean;
      jobIds?: string[];
      clipIds?: string[];
      profileId?: string;
    },
  ) => {
    const fd = new FormData();
    const relPaths: string[] = [];
    files.forEach((f) => {
      fd.append("files", f);
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      relPaths.push(rel);
    });
    fd.append("auto_assign", String(opts?.autoAssign ?? true));
    fd.append("overwrite_yellow", String(opts?.overwriteYellow ?? false));
    fd.append("overwrite_green", String(opts?.overwriteGreen ?? false));
    fd.append("relative_paths_json", JSON.stringify(relPaths));
    if (opts?.jobIds) fd.append("job_ids_json", JSON.stringify(opts.jobIds));
    if (opts?.clipIds) fd.append("clip_ids_json", JSON.stringify(opts.clipIds));
    if (opts?.profileId && opts.profileId !== "all") fd.append("profile_id", opts.profileId);
    return jsonReq<{
      uploaded_count: number;
      assigned_count: number;
      pool: ReviewPoolItem[];
      jobs: JobState[];
    }>("/api/review/pool/upload", { method: "POST", body: fd });
  },
  linkReviewPoolFolder: (payload: {
    folder_path: string;
    auto_assign?: boolean;
    overwrite_yellow?: boolean;
    overwrite_green?: boolean;
    job_ids?: string[];
    clip_ids?: string[];
    profile_id?: string;
  }) =>
    jsonReq<{
      folder_path: string;
      found_count: number;
      assigned_count: number;
      pool: ReviewPoolItem[];
      jobs: JobState[];
    }>("/api/review/pool/link-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  removeReviewPoolItem: (absPath: string, profileId?: string) =>
    jsonReq<{ pool: ReviewPoolItem[]; linked_folders: string[] }>("/api/review/pool/remove-item", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        abs_path: absPath,
        ...(profileId && profileId !== "all" ? { profile_id: profileId } : {}),
      }),
    }),
  removeReviewPoolFolder: (folderTreePrefix: string[], profileId?: string) =>
    jsonReq<{ pool: ReviewPoolItem[]; linked_folders: string[] }>("/api/review/pool/remove-folder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folder_tree_prefix: folderTreePrefix,
        ...(profileId && profileId !== "all" ? { profile_id: profileId } : {}),
      }),
    }),
  autoAssignReviewPool: (payload: {
    job_ids?: string[];
    clip_ids?: string[];
    folder_prefix?: string[];
    overwrite_yellow?: boolean;
    overwrite_green?: boolean;
    profile_id?: string;
  }) =>
    jsonReq<{ assigned_count: number; jobs: JobState[] }>("/api/review/auto-assign", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  bulkUpdateReviewShots: (payload: {
    action: "mark_yellow" | "clear_image" | "approve_green";
    targets: { job_id: string; clip_id: string; shot_id: string }[];
  }) =>
    jsonReq<{ updated_count: number; jobs: JobState[] }>("/api/review/shots/bulk-action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  renderSingleReviewClip: (jobId: string, clipId: string) =>
    jsonReq<JobState>(`/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/render`, {
      method: "POST",
    }),
  burnVideoSubtitles: (videoUrl: string, profileId?: string) =>
    jsonReq<{ status: string; burned_subtitles: boolean; video_url: string }>("/api/media/burn-subtitles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video_url: videoUrl, profile_id: profileId || null }),
    }),
  assignShotFromPath: (payload: {
    job_id: string;
    clip_id: string;
    shot_id: string;
    abs_path: string;
    title?: string;
    match_score?: number;
  }) =>
    jsonReq<JobState>("/api/review/assign-from-path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  getReviewShoppingList: (payload?: { job_ids?: string[]; include_all?: boolean }) =>
    jsonReq<ShoppingListResponse>("/api/review/shopping-list", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    }),
  enrichReviewSuggestions: (payload?: { job_ids?: string[]; force?: boolean }) =>
    jsonReq<{ updated_jobs_count: number; jobs: JobState[] }>("/api/review/enrich-suggestions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
    }),
  contentHookAudioUrl: (jobId: string, clipId: string, cacheBust?: string | number) =>
    `/api/media/content-hook/${encodeURIComponent(jobId)}/${encodeURIComponent(clipId)}/audio${
      cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : ""
    }`,
  contentHookImageUrl: (jobId: string, clipId: string, cacheBust?: string | number) =>
    `/api/media/content-hook/${encodeURIComponent(jobId)}/${encodeURIComponent(clipId)}/image${
      cacheBust ? `?v=${encodeURIComponent(String(cacheBust))}` : ""
    }`,
  updateContentHook: (
    jobId: string,
    clipId: string,
    payload: {
      enabled?: boolean;
      text?: string;
      visual_mode?: "standard_design" | "custom_image";
      style_override?: ContentHookConfig["style_override"];
      image_abs_path?: string | null;
      clear_audio?: boolean;
    },
  ) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/content-hook`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
    ),
  uploadContentHookAudio: (
    jobId: string,
    clipId: string,
    file: File,
    sourceMode: "recorded" | "uploaded" = "uploaded",
  ) => {
    const fd = new FormData();
    fd.append("file", file);
    fd.append("source_mode", sourceMode);
    return jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/content-hook/upload-audio`,
      { method: "POST", body: fd },
    );
  },
  generateContentHookTTS: (
    jobId: string,
    clipId: string,
    payload?: { text?: string; engine?: string; voice?: string; rate?: string },
  ) =>
    jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/content-hook/generate-tts`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload || {}),
      },
    ),
  uploadContentHookImage: (jobId: string, clipId: string, file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return jsonReq<JobState>(
      `/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clipId)}/content-hook/upload-image`,
      { method: "POST", body: fd },
    );
  },
};

export function clipTypeLabel(t: string): string {
  switch (t) {
    case "short_cliffhanger":
      return "Short Cliffhanger (Intriga)";
    case "short_conclusive":
      return "Short Conclusivo (Cerrado)";
    case "medium":
      return "Vídeo Medio (5–6 min)";
    case "long":
      return "Vídeo Largo (12 min)";
    case "full_content":
      return "Vídeo Completo (Locución)";
    default:
      return t;
  }
}

export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  return `${m}:${String(rem).padStart(2, "0")}`;
}
