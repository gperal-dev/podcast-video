import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Mic2,
  Music,
  Plus,
  Save,
  Sliders,
  UploadCloud,
  X,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import {
  DEFAULT_INTRO_CURTAIN,
  DEFAULT_OUTRO_CURTAIN,
  ProjectAdvancedConfig,
} from "./ProjectAdvancedConfig";
import {
  type ImageSourceMode,
  type MusicTrackItem,
  type PodcasterProfile,
  type ProjectType,
  type RenderPolicy,
} from "../types";

const PLATFORM_OPTIONS = [
  "YouTube",
  "Spotify",
  "iVoox",
  "TikTok",
  "Instagram Reels",
  "Apple Podcasts",
];

const FOCUS_SUGGESTIONS = [
  "Biografías",
  "Lugares",
  "Historias",
  "Misterios",
  "Debates",
  "Datos curiosos",
  "Entrevistas",
  "Consejos prácticos",
];

function buildBlankProfile(template?: PodcasterProfile): PodcasterProfile {
  if (template) {
    const cloned = structuredClone(template);
    cloned.id = "";
    cloned.name = "";
    cloned.podcast_name = "";
    cloned.project_type = "podcast_repurposing";
    cloned.image_source_mode = "stock_auto";
    cloned.photos_folder_path = null;
    cloned.render_policy = "autopilot";
    cloned.content_aspect_mode = "auto_by_duration";
    cloned.channel_users = [];
    cloned.platforms = ["YouTube", "Spotify", "iVoox"];
    cloned.target_platform = "YouTube / Spotify / iVoox";
    cloned.niche_description = "";
    cloned.focus_topics = [];
    cloned.custom_images = [];
    cloned.cover_image = null;
    cloned.folder_group = null;
    cloned.watch_folder = null;
    cloned.watch_enabled = false;
    cloned.editorial_instructions = cloned.editorial_instructions || "";
    cloned.content_focus_preset = cloned.content_focus_preset || "auto_default";
    cloned.user_focus_prompt = cloned.user_focus_prompt || "";
    cloned.focus_strictness = cloned.focus_strictness || "prefer";
    cloned.intro_curtain = { ...DEFAULT_INTRO_CURTAIN, ...(cloned.intro_curtain || {}) };
    cloned.outro_curtain = {
      ...DEFAULT_OUTRO_CURTAIN,
      ...(cloned.outro_curtain || {}),
      cached_tts_filename: null,
      cached_tts_hash: null,
    };
    return cloned;
  }

  return {
    id: "",
    name: "",
    podcast_name: "",
    project_type: "podcast_repurposing",
    image_source_mode: "stock_auto",
    photos_folder_path: null,
    render_policy: "autopilot",
    content_aspect_mode: "auto_by_duration",
    channel_users: [],
    platforms: ["YouTube", "Spotify", "iVoox"],
    target_platform: "YouTube / Spotify / iVoox",
    language: "es",
    niche_description: "",
    focus_topics: [],
    show_tone: "cercano, directo y entretenido",
    editorial_instructions:
      "Prioriza historias memorables, datos contraintuitivos, giros narrativos y momentos con gancho claro.",
    content_focus_preset: "auto_default",
    user_focus_prompt: "",
    focus_strictness: "prefer",
    watch_folder: null,
    watch_enabled: false,
    quotas: {
      shorts_cliffhanger_count: 3,
      shorts_conclusive_count: 3,
      medium_videos_count: 1,
      long_videos_count: 1,
      shorts_window: { min_sec: 35, max_sec: 90 },
      medium_window: { min_sec: 270, max_sec: 420 },
      long_window: { min_sec: 600, max_sec: 840 },
      allow_short_as_teaser: true,
    },
    audio: {
      remove_silences: true,
      silence_threshold_db: -38,
      min_silence_sec: 0.7,
      keep_silence_sec: 0.18,
      censored_words: [],
      crossfade_ms: 20,
      target_lufs: -14,
      level_multi_speaker_voices: true,
      bg_music_enabled: false,
      bg_music_track_id: "doc_deep_haze",
      bg_music_filename: null,
      bg_music_volume_db: -24,
      bg_music_auto_ducking: true,
    },
    custom_images: [],
    visual: {
      visual_tone: "oscuro cinematográfico",
      forbidden_stock_keywords: ["watermarked", "cartoon", "3d text"],
      visual_pace_preset: "fast",
      short_cut_min_sec: 2.5,
      short_cut_max_sec: 4.0,
      long_cut_min_sec: 4.5,
      long_cut_max_sec: 6.8,
      enable_public_domain_archives: true,
      allowed_media_providers: ["custom_images", "pexels", "pixabay", "wikimedia_commons", "internet_archive"],
      enable_vlm_stock_check: true,
      dynamic_narrative_pacing: true,
      enable_screen_verification_audit: true,
      pro_editing_style: "auto",
      enable_living_backgrounds: true,
      enable_dual_compositions: true,
      enable_end_phrase_callouts: true,
      enable_cinematic_grain: true,
      folder_missing_fallback: "reuse_folder",
      enable_smooth_transitions: true,
      transition_sec: 0.25,
      shorts_aspect: "9:16",
      medium_aspect: "16:9",
      long_aspect: "16:9",
      active_aspects: ["9:16", "16:9"],
    },
    subtitles: {
      enabled: true,
      font_name: "Montserrat ExtraBold",
      font_file: "Montserrat-ExtraBold.ttf",
      font_size_short: 68,
      font_size_long: 52,
      primary_color: "#FFFFFF",
      highlight_color: "#FFD400",
      outline_color: "#0B0B0E",
      outline_width: 4,
      shadow_depth: 2,
      box_enabled: false,
      box_color: "#000000",
      box_opacity: 0.55,
      uppercase: true,
      words_per_line_short: 3,
      words_per_line_long: 7,
      hook_prefix_text: "",
      cta_text: "Escucha el episodio completo en iVoox y Spotify",
      visual_hook_enabled: true,
      visual_hook_style: "kinetic_fullscreen",
      visual_hook_bg_color: "#0B0F1A",
      visual_hook_text_color: "#FFFFFF",
      visual_hook_accent_color: "#FFD400",
      visual_hook_bg_opacity: 0.72,
      speaker_colors_enabled: true,
      speaker_palette: ["#FFD400", "#38BDF8", "#4ADE80", "#FB7185", "#C084FC", "#FB923C"],
    },
    intro_curtain: { ...DEFAULT_INTRO_CURTAIN },
    outro_curtain: { ...DEFAULT_OUTRO_CURTAIN },
  };
}

interface ProjectCreateModalProps {
  open: boolean;
  editingProfile: PodcasterProfile | null;
  templateProfile?: PodcasterProfile;
  onClose: () => void;
  onSaved: (profile: PodcasterProfile, isNew: boolean) => void;
  onAnnounce: (msg: string) => void;
}

type EditTab = "type_name" | "images" | "details" | "advanced";

export function ProjectCreateModal({
  open,
  editingProfile,
  templateProfile,
  onClose,
  onSaved,
  onAnnounce,
}: ProjectCreateModalProps) {
  const dlgRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<PodcasterProfile>(() => buildBlankProfile(templateProfile));
  const [step, setStep] = useState<number>(1);
  const [advMode, setAdvMode] = useState<"standard" | "custom">("standard");
  const [editTab, setEditTab] = useState<EditTab>("type_name");

  const [userInput, setUserInput] = useState("");
  const [customPlatform, setCustomPlatform] = useState("");
  const [customFocus, setCustomFocus] = useState("");
  const [musicLibrary, setMusicLibrary] = useState<MusicTrackItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      api.listMusicLibrary().then(setMusicLibrary).catch(() => {});
      if (editingProfile) {
        const cloned = structuredClone(editingProfile);
        cloned.channel_users = cloned.channel_users || [];
        cloned.platforms =
          cloned.platforms && cloned.platforms.length > 0
            ? cloned.platforms
            : (cloned.target_platform || "")
                .split("/")
                .map((s) => s.trim())
                .filter(Boolean);
        cloned.focus_topics = cloned.focus_topics || [];
        setDraft(cloned);
        setEditTab("type_name");
      } else {
        setDraft(buildBlankProfile(templateProfile));
        setStep(1);
        setAdvMode("standard");
      }
      setErrorMsg(null);
      setUserInput("");
      setCustomPlatform("");
      setCustomFocus("");
      if (dlgRef.current && !dlgRef.current.open) {
        dlgRef.current.showModal();
      }
    } else if (dlgRef.current?.open) {
      dlgRef.current.close();
    }
  }, [open, editingProfile, templateProfile]);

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

  const isContentCreation = draft.project_type === "content_creation";
  const effectiveImageSource: ImageSourceMode = draft.image_source_mode || "stock_auto";
  const effectiveRenderPolicy: RenderPolicy =
    effectiveImageSource === "manual" ? "pause_for_review" : draft.render_policy || "autopilot";

  // Step definitions depend on project type:
  // content_creation: 1 Tipo -> 2 Nombre y canal -> 3 Imágenes -> 4 Finalizar
  // podcast_repurposing: 1 Tipo -> 2 Nombre y canal -> 3 Imágenes -> 4 Canal y enfoque -> 5 Finalizar
  const stepLabels = isContentCreation
    ? ["Tipo", "Nombre", "Imágenes", "Final"]
    : ["Tipo", "Nombre", "Imágenes", "Detalles", "Final"];
  const maxStep = stepLabels.length;
  const isFinalStep = step === maxStep;
  const isPodcastDetailsStep = !isContentCreation && step === 4;

  const handleProjectTypeChange = (nextType: ProjectType) => {
    setDraft((prev) => ({
      ...prev,
      project_type: nextType,
      intro_curtain:
        nextType === "content_creation"
          ? { ...(prev.intro_curtain || DEFAULT_INTRO_CURTAIN), enabled: false, mode: "off" }
          : { ...(prev.intro_curtain || DEFAULT_INTRO_CURTAIN) },
      outro_curtain:
        nextType === "content_creation"
          ? { ...(prev.outro_curtain || DEFAULT_OUTRO_CURTAIN), enabled: false }
          : { ...(prev.outro_curtain || DEFAULT_OUTRO_CURTAIN) },
      subtitles: {
        ...prev.subtitles,
        cta_text:
          nextType === "content_creation" && prev.subtitles.cta_text.toLowerCase().includes("ivoox")
            ? ""
            : prev.subtitles.cta_text,
      },
    }));
    if (nextType === "content_creation" && step > 4) {
      setStep(4);
    }
  };

  const handleImageSourceChange = (mode: ImageSourceMode) => {
    setDraft((prev) => ({
      ...prev,
      image_source_mode: mode,
      render_policy: mode === "manual" ? "pause_for_review" : prev.render_policy || "autopilot",
    }));
  };

  const addUser = () => {
    const clean = userInput.trim();
    if (!clean) return;
    if (!draft.channel_users.includes(clean)) {
      setDraft({ ...draft, channel_users: [...draft.channel_users, clean] });
    }
    setUserInput("");
  };

  const togglePlatform = (plat: string) => {
    const exists = draft.platforms.includes(plat);
    const next = exists ? draft.platforms.filter((p) => p !== plat) : [...draft.platforms, plat];
    setDraft({
      ...draft,
      platforms: next,
      target_platform: next.join(" / ") || draft.target_platform,
    });
  };

  const toggleFocus = (topic: string) => {
    const exists = draft.focus_topics.includes(topic);
    const next = exists ? draft.focus_topics.filter((t) => t !== topic) : [...draft.focus_topics, topic];
    setDraft({ ...draft, focus_topics: next });
  };

  const ensureCreatedForAdvanced = async (): Promise<PodcasterProfile> => {
    if (draft.id) return draft;
    const toCreate = structuredClone(draft);
    if (!toCreate.name.trim()) {
      toCreate.name = toCreate.podcast_name.trim() || "Nuevo Proyecto";
    }
    if (!toCreate.podcast_name.trim()) {
      toCreate.podcast_name = toCreate.name;
    }
    const created = await api.createProfile(toCreate);
    setDraft(created);
    onSaved(created, true);
    return created;
  };

  const handleSubmit = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!draft.name.trim() || !draft.podcast_name.trim()) {
      setErrorMsg("Completa el nombre del proyecto y el nombre del canal.");
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      const payload: PodcasterProfile = {
        ...draft,
        target_platform: draft.platforms.length > 0 ? draft.platforms.join(" / ") : draft.target_platform,
      };
      if (draft.id) {
        const updated = await api.updateProfile(draft.id, payload);
        onSaved(updated, !editingProfile);
        onAnnounce(editingProfile ? `Proyecto «${updated.name}» actualizado.` : `Proyecto «${updated.name}» creado.`);
      } else {
        const created = await api.createProfile(payload);
        onSaved(created, true);
        onAnnounce(`Proyecto «${created.name}» creado.`);
      }
      dlgRef.current?.close();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo guardar el proyecto.");
    } finally {
      setSaving(false);
    }
  };

  const handleAdvanceStep = () => {
    if (step === 2 && (!draft.name.trim() || !draft.podcast_name.trim())) {
      setErrorMsg("Completa el nombre del proyecto y el nombre del canal.");
      return;
    }
    setErrorMsg(null);
    setStep((s) => Math.min(maxStep, s + 1));
  };

  const handleWizardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (tag === "TEXTAREA" || tag === "BUTTON" || target.dataset.enterLocal === "true") return;
    e.preventDefault();
    if (!isFinalStep) {
      handleAdvanceStep();
    } else if (advMode === "standard" && !saving) {
      handleSubmit();
    }
  };

  /* -------------------- Reusable Clean Sections -------------------- */

  const typeSelectionSection = (
    <div className="space-y-3">
      <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
        ¿Qué tipo de proyecto quieres crear?
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => handleProjectTypeChange("podcast_repurposing")}
          className="studio-card relative flex min-h-[210px] flex-col items-center justify-center gap-4 p-6 text-center transition hover:shadow-md"
          style={{
            borderWidth: "2px",
            borderColor: !isContentCreation ? "var(--accent)" : "var(--border-subtle)",
            backgroundColor: !isContentCreation ? "var(--accent-soft)" : "var(--bg-surface)",
          }}
        >
          {!isContentCreation && (
            <span
              className="absolute top-3.5 right-3.5 flex h-6 w-6 items-center justify-center rounded-full text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
            </span>
          )}
          <div
            className="flex h-16 w-16 items-center justify-center rounded-2xl border"
            style={{
              backgroundColor: !isContentCreation ? "var(--bg-surface)" : "var(--bg-subtle)",
              borderColor: !isContentCreation ? "var(--accent)" : "var(--border-subtle)",
              color: "var(--accent)",
            }}
          >
            <Mic2 className="h-8 w-8" strokeWidth={1.8} />
          </div>
          <div className="space-y-1">
            <div className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
              Reutilizar Podcast
            </div>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Extrae clips y vídeos de tus episodios.
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => handleProjectTypeChange("content_creation")}
          className="studio-card relative flex min-h-[210px] flex-col items-center justify-center gap-4 p-6 text-center transition hover:shadow-md"
          style={{
            borderWidth: "2px",
            borderColor: isContentCreation ? "var(--info)" : "var(--border-subtle)",
            backgroundColor: isContentCreation ? "var(--info-soft)" : "var(--bg-surface)",
          }}
        >
          {isContentCreation && (
            <span
              className="absolute top-3.5 right-3.5 flex h-6 w-6 items-center justify-center rounded-full text-white"
              style={{ backgroundColor: "var(--info)" }}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={2.6} />
            </span>
          )}
          <div
            className="flex h-16 w-16 items-center justify-center rounded-2xl border"
            style={{
              backgroundColor: isContentCreation ? "var(--bg-surface)" : "var(--bg-subtle)",
              borderColor: isContentCreation ? "var(--info)" : "var(--border-subtle)",
              color: "var(--info)",
            }}
          >
            <Film className="h-8 w-8" strokeWidth={1.8} />
          </div>
          <div className="space-y-1">
            <div className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
              Crear Contenido
            </div>
            <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Convierte una locución en un vídeo completo.
            </p>
          </div>
        </button>
      </div>
    </div>
  );

  const nameAndChannelSection = (
    <div className="space-y-4">
      <div>
        <label htmlFor="proj-name" className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          Nombre del proyecto <span style={{ color: "var(--danger)" }}>*</span>
        </label>
        <input
          id="proj-name"
          type="text"
          required
          autoFocus={!editingProfile}
          value={draft.name}
          onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          placeholder={isContentCreation ? "Ej. Documentales Espaciales" : "Ej. Crónicas Históricas"}
          className="studio-input mt-1.5 w-full px-3.5 py-2.5 text-sm"
        />
      </div>

      <div>
        <label htmlFor="proj-channel" className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          {isContentCreation ? "Nombre del canal" : "Nombre del podcast"} <span style={{ color: "var(--danger)" }}>*</span>
        </label>
        <input
          id="proj-channel"
          name="podcast_name"
          type="text"
          required
          value={draft.podcast_name}
          onChange={(e) => setDraft({ ...draft, podcast_name: e.target.value })}
          placeholder={isContentCreation ? "Ej. Historia Viva" : "Ej. Crónicas de la Historia"}
          className="studio-input mt-1.5 w-full px-3.5 py-2.5 text-sm"
        />
      </div>
    </div>
  );

  const imageAndRenderSection = (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
          ¿De dónde salen las fotos?
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <button
            type="button"
            onClick={() => handleImageSourceChange("stock_auto")}
            className="studio-card flex min-h-[140px] flex-col items-center justify-center gap-3 p-4 text-center transition hover:shadow-sm"
            style={{
              borderWidth: effectiveImageSource === "stock_auto" ? "2px" : "1px",
              borderColor: effectiveImageSource === "stock_auto" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveImageSource === "stock_auto" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <ImageIcon
              className="h-7 w-7"
              style={{ color: effectiveImageSource === "stock_auto" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <span className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Stock automático
            </span>
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Bancos de stock
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleImageSourceChange("my_folder")}
            className="studio-card flex min-h-[140px] flex-col items-center justify-center gap-3 p-4 text-center transition hover:shadow-sm"
            style={{
              borderWidth: effectiveImageSource === "my_folder" ? "2px" : "1px",
              borderColor: effectiveImageSource === "my_folder" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveImageSource === "my_folder" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <FolderOpen
              className="h-7 w-7"
              style={{ color: effectiveImageSource === "my_folder" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <span className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Mi carpeta de fotos
            </span>
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Tus propias imágenes
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleImageSourceChange("mixed")}
            className="studio-card flex min-h-[140px] flex-col items-center justify-center gap-3 p-4 text-center transition hover:shadow-sm"
            style={{
              borderWidth: effectiveImageSource === "mixed" ? "2px" : "1px",
              borderColor: effectiveImageSource === "mixed" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveImageSource === "mixed" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <Layers
              className="h-7 w-7"
              style={{ color: effectiveImageSource === "mixed" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <span className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Mixta
            </span>
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Tu carpeta + stock ambiental neutro
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleImageSourceChange("manual")}
            className="studio-card flex min-h-[140px] flex-col items-center justify-center gap-3 p-4 text-center transition hover:shadow-sm"
            style={{
              borderWidth: effectiveImageSource === "manual" ? "2px" : "1px",
              borderColor: effectiveImageSource === "manual" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveImageSource === "manual" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <UploadCloud
              className="h-7 w-7"
              style={{ color: effectiveImageSource === "manual" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <span className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Manual
            </span>
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              Las añades en revisión
            </span>
          </button>
        </div>

        {(effectiveImageSource === "my_folder" || effectiveImageSource === "mixed") && (
          <div className="pt-2">
            <label htmlFor="proj-photos-folder" className="block text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>
              Carpeta de fotos
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="proj-photos-folder"
                type="text"
                value={draft.photos_folder_path || ""}
                onChange={(e) => setDraft({ ...draft, photos_folder_path: e.target.value })}
                placeholder="Ruta de tu carpeta..."
                className="studio-input min-w-0 flex-1 px-3 py-2 font-mono text-xs"
              />
              <button
                type="button"
                onClick={async () => {
                  const res = await api.pickFolder();
                  if (res.path) setDraft((prev) => ({ ...prev, photos_folder_path: res.path }));
                }}
                className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
              >
                <FolderOpen className="h-4 w-4" /> Examinar
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-3 border-t pt-5" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
            ¿Cuándo se renderiza el vídeo?
          </span>
          {effectiveImageSource === "manual" && (
            <span
              className="rounded px-2.5 py-1 text-xs font-bold"
              style={{ backgroundColor: "var(--warn-soft)", color: "var(--warn)" }}
            >
              Obligatorio en Manual
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            disabled={effectiveImageSource === "manual"}
            onClick={() => setDraft({ ...draft, render_policy: "autopilot" })}
            className="studio-card flex min-h-[96px] items-center gap-4 p-5 text-left transition disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              borderWidth: effectiveRenderPolicy === "autopilot" ? "2px" : "1px",
              borderColor: effectiveRenderPolicy === "autopilot" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveRenderPolicy === "autopilot" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <Zap
              className="h-7 w-7 shrink-0"
              style={{ color: effectiveRenderPolicy === "autopilot" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <div>
              <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Piloto automático
              </div>
              <div className="mt-0.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Exporta al terminar
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => setDraft({ ...draft, render_policy: "pause_for_review" })}
            className="studio-card flex min-h-[96px] items-center gap-4 p-5 text-left transition"
            style={{
              borderWidth: effectiveRenderPolicy === "pause_for_review" ? "2px" : "1px",
              borderColor: effectiveRenderPolicy === "pause_for_review" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: effectiveRenderPolicy === "pause_for_review" ? "var(--accent-soft)" : "var(--bg-surface)",
            }}
          >
            <ClipboardCheck
              className="h-7 w-7 shrink-0"
              style={{ color: effectiveRenderPolicy === "pause_for_review" ? "var(--accent)" : "var(--ink-secondary)" }}
            />
            <div>
              <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Pausar para revisión
              </div>
              <div className="mt-0.5 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Pasa por Bandeja
              </div>
            </div>
          </button>
        </div>
      </div>

      <div className="space-y-4 border-t pt-5" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
            ¿Quieres subtítulos en los vídeos?
          </span>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>
            <input
              type="checkbox"
              checked={draft.subtitles.enabled !== false}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  subtitles: { ...draft.subtitles, enabled: e.target.checked },
                })
              }
              className="h-4 w-4"
            />
            Incluir subtítulos
          </label>
        </div>

        <div className="space-y-2 border-t pt-4" style={{ borderColor: "var(--border-subtle)" }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
                ¿Quieres música de fondo en los vídeos?
              </span>
              <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                Con auto-ducking suave al hablar. Puedes cambiar o subir otra al crear cada vídeo.
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold" style={{ color: "var(--ink-secondary)" }}>
              <input
                type="checkbox"
                checked={Boolean(draft.audio.bg_music_enabled)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    audio: {
                      ...draft.audio,
                      bg_music_enabled: e.target.checked,
                      bg_music_track_id: draft.audio.bg_music_track_id || "doc_deep_haze",
                    },
                  })
                }
                className="h-4 w-4"
              />
              Incluir música de fondo
            </label>
          </div>

          {Boolean(draft.audio.bg_music_enabled) && musicLibrary.length > 0 && (
            <div className="studio-card-subtle flex flex-wrap items-center gap-3 p-3 text-xs">
              <Music className="h-4 w-4 shrink-0" style={{ color: "var(--accent)" }} />
              <div className="min-w-[200px] flex-1">
                <label htmlFor="proj-bgm-track" className="block text-[11px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Pista libre de derechos por defecto
                </label>
                <select
                  id="proj-bgm-track"
                  value={draft.audio.bg_music_track_id || "doc_deep_haze"}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      audio: { ...draft.audio, bg_music_track_id: e.target.value },
                    })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-1.5 text-xs"
                >
                  {musicLibrary
                    .filter((t) => t.scope === "bundled")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title} — {t.mood}
                      </option>
                    ))}
                </select>
              </div>
              {(() => {
                const chosen = musicLibrary.find((t) => t.id === (draft.audio.bg_music_track_id || "doc_deep_haze"));
                return chosen?.preview_url ? (
                  <audio controls preload="none" src={chosen.preview_url} className="h-8 max-w-[230px]" />
                ) : null;
              })()}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const podcastDetailsSection = (
    <div className="space-y-4">
      <div>
        <label htmlFor="proj-users" className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          Presentadores
        </label>
        <div className="mt-1 flex gap-2">
          <input
            id="proj-users"
            type="text"
            data-enter-local="true"
            value={userInput}
            onChange={(e) => setUserInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                addUser();
              }
            }}
            placeholder="@usuario o nombre"
            className="studio-input flex-1 px-3 py-1.5 text-sm"
          />
          <button type="button" onClick={addUser} className="studio-btn-secondary px-3 py-1.5 text-xs">
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        {draft.channel_users.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {draft.channel_users.map((u) => (
              <span
                key={u}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-xs font-medium"
                style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-primary)" }}
              >
                {u}
                <button
                  type="button"
                  aria-label={`Quitar ${u}`}
                  onClick={() =>
                    setDraft({ ...draft, channel_users: draft.channel_users.filter((x) => x !== u) })
                  }
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <span className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          Plataformas
        </span>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {PLATFORM_OPTIONS.map((plat) => {
            const active = draft.platforms.includes(plat);
            return (
              <button
                key={plat}
                type="button"
                onClick={() => togglePlatform(plat)}
                className={`px-2.5 py-1 text-xs ${active ? "studio-btn-primary" : "studio-btn-secondary"}`}
              >
                {plat}
              </button>
            );
          })}
        </div>
        <div className="mt-2 flex gap-2">
          <input
            type="text"
            data-enter-local="true"
            value={customPlatform}
            onChange={(e) => setCustomPlatform(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                const p = customPlatform.trim();
                if (p && !draft.platforms.includes(p)) togglePlatform(p);
                setCustomPlatform("");
              }
            }}
            placeholder="Otra plataforma..."
            className="studio-input flex-1 px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={() => {
              const p = customPlatform.trim();
              if (p && !draft.platforms.includes(p)) togglePlatform(p);
              setCustomPlatform("");
            }}
            className="studio-btn-secondary px-3 py-1.5 text-xs"
          >
            Añadir
          </button>
        </div>
      </div>

      <div>
        <label htmlFor="proj-niche" className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          Temática
        </label>
        <input
          id="proj-niche"
          name="niche_description"
          type="text"
          value={draft.niche_description}
          onChange={(e) => setDraft({ ...draft, niche_description: e.target.value })}
          placeholder="Ej. Historia, ciencia y curiosidades"
          className="studio-input mt-1 w-full px-3 py-2 text-sm"
        />
      </div>

      {!isContentCreation && (
        <div>
          <span className="block text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
            Enfoque de clips
          </span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {FOCUS_SUGGESTIONS.map((topic) => {
              const active = draft.focus_topics.includes(topic);
              return (
                <button
                  key={topic}
                  type="button"
                  onClick={() => toggleFocus(topic)}
                  className={`px-2.5 py-1 text-xs ${active ? "studio-btn-primary" : "studio-btn-secondary"}`}
                >
                  {topic}
                </button>
              );
            })}
            {draft.focus_topics
              .filter((t) => !FOCUS_SUGGESTIONS.includes(t))
              .map((extra) => (
                <button
                  key={extra}
                  type="button"
                  onClick={() => toggleFocus(extra)}
                  className="studio-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs"
                >
                  {extra} <X className="h-3 w-3" />
                </button>
              ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input
              type="text"
              data-enter-local="true"
              value={customFocus}
              onChange={(e) => setCustomFocus(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const val = customFocus.trim();
                  if (val && !draft.focus_topics.includes(val)) toggleFocus(val);
                  setCustomFocus("");
                }
              }}
              placeholder="Otro tema..."
              className="studio-input flex-1 px-3 py-1.5 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                const val = customFocus.trim();
                if (val && !draft.focus_topics.includes(val)) toggleFocus(val);
                setCustomFocus("");
              }}
              className="studio-btn-secondary px-3 py-1.5 text-xs"
            >
              Añadir
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const finalStepSection = (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <button
          type="button"
          onClick={() => setAdvMode("standard")}
          className="studio-card relative flex flex-col items-start gap-2 p-5 text-left transition"
          style={{
            borderWidth: advMode === "standard" ? "2px" : "1px",
            borderColor: advMode === "standard" ? "var(--accent)" : "var(--border-subtle)",
            backgroundColor: advMode === "standard" ? "var(--accent-soft)" : "var(--bg-surface)",
          }}
        >
          <div className="flex w-full items-center justify-between">
            <span className="inline-flex items-center gap-2 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              <CheckCircle2 className="h-4 w-4" style={{ color: "var(--accent)" }} />
              Estándar
            </span>
            {advMode === "standard" && <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />}
          </div>
          <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
            Usa los ajustes recomendados de subtítulos y audio.
          </p>
        </button>

        <button
          type="button"
          onClick={() => setAdvMode("custom")}
          className="studio-card relative flex flex-col items-start gap-2 p-5 text-left transition"
          style={{
            borderWidth: advMode === "custom" ? "2px" : "1px",
            borderColor: advMode === "custom" ? "var(--accent)" : "var(--border-subtle)",
            backgroundColor: advMode === "custom" ? "var(--accent-soft)" : "var(--bg-surface)",
          }}
        >
          <div className="flex w-full items-center justify-between">
            <span className="inline-flex items-center gap-2 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              <Sliders className="h-4 w-4" style={{ color: "var(--accent)" }} />
              Personalizar
            </span>
            {advMode === "custom" && <Check className="h-4 w-4" style={{ color: "var(--accent)" }} />}
          </div>
          <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
            Ajusta subtítulos, audio{isContentCreation ? " e imágenes" : ", cuotas y cortinillas"}.
          </p>
        </button>
      </div>

      {advMode === "custom" && (
        <ProjectAdvancedConfig
          draft={draft}
          onChange={setDraft}
          onEnsurePersisted={ensureCreatedForAdvanced}
          onProfilePersisted={(saved) => {
            setDraft(saved);
            onSaved(saved, !editingProfile);
          }}
          onAnnounce={onAnnounce}
        />
      )}
    </div>
  );

  const isWide = Boolean(editingProfile) || (isFinalStep && advMode === "custom");

  return (
    <dialog
      ref={dlgRef}
      aria-labelledby="project-modal-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={onClose}
    >
      <div
        className={`flex max-h-[90vh] flex-col overflow-hidden rounded-[10px] border shadow-2xl transition-all ${
          isWide ? "w-[min(95vw,66rem)]" : "w-[min(95vw,46rem)]"
        }`}
        style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-strong)" }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between gap-4 border-b px-6 py-4"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="min-w-0 flex-1">
            <h1 id="project-modal-title" className="text-base font-bold" style={{ color: "var(--ink-primary)" }}>
              {editingProfile ? `Configuración: ${editingProfile.name}` : "Nuevo proyecto"}
            </h1>
            {!editingProfile && (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {stepLabels.map((lbl, idx) => {
                  const sNum = idx + 1;
                  const active = sNum === step;
                  const done = sNum < step;
                  return (
                    <div key={lbl} className="flex items-center gap-1.5">
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold"
                        style={{
                          backgroundColor: active
                            ? "var(--accent)"
                            : done
                              ? "var(--accent-soft)"
                              : "var(--bg-subtle)",
                          color: active ? "#FFFFFF" : done ? "var(--accent)" : "var(--ink-muted)",
                        }}
                      >
                        {sNum}. {lbl}
                      </span>
                      {idx < stepLabels.length - 1 && (
                        <span className="text-[10px]" style={{ color: "var(--ink-muted)" }}>
                          /
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => dlgRef.current?.close()}
            aria-label="Cerrar ventana"
            className="studio-btn-secondary shrink-0 p-1.5"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {editingProfile ? (
          <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
            <div role="tablist" className="flex gap-1 border-b px-6 pt-2" style={{ borderColor: "var(--border-subtle)" }}>
              {(
                [
                  ["type_name", "Proyecto"],
                  ["images", "Imágenes y render"],
                  ["details", isContentCreation ? "Canal" : "Podcast y enfoque"],
                  ["advanced", "Avanzado"],
                ] as [EditTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={editTab === id}
                  onClick={() => setEditTab(id)}
                  className="px-4 py-2.5 text-xs font-semibold whitespace-nowrap transition"
                  style={{
                    color: editTab === id ? "var(--accent)" : "var(--ink-secondary)",
                    borderBottom: editTab === id ? "2px solid var(--accent)" : "2px solid transparent",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex-1 overflow-y-auto p-6">
              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border px-4 py-2.5 text-xs font-medium"
                  style={{ backgroundColor: "var(--danger-soft)", borderColor: "var(--danger)", color: "var(--danger)" }}
                >
                  {errorMsg}
                </div>
              )}

              {editTab === "type_name" && (
                <div className="space-y-6">
                  {typeSelectionSection}
                  {nameAndChannelSection}
                </div>
              )}
              {editTab === "images" && imageAndRenderSection}
              {editTab === "details" && podcastDetailsSection}
              {editTab === "advanced" && (
                <ProjectAdvancedConfig
                  draft={draft}
                  onChange={setDraft}
                  onEnsurePersisted={ensureCreatedForAdvanced}
                  onProfilePersisted={(saved) => {
                    setDraft(saved);
                    onSaved(saved, false);
                  }}
                  onAnnounce={onAnnounce}
                />
              )}
            </div>

            <div
              className="flex items-center justify-end gap-3 border-t px-6 py-4"
              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)" }}
            >
              <button type="button" onClick={() => dlgRef.current?.close()} className="studio-btn-secondary px-4 py-2 text-xs font-semibold">
                Cancelar
              </button>
              <button type="submit" disabled={saving} className="studio-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold">
                <Save className="h-3.5 w-3.5" aria-hidden="true" />
                {saving ? "Guardando..." : "Guardar cambios"}
              </button>
            </div>
          </form>
        ) : (
          <div onKeyDown={handleWizardKeyDown} className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 overflow-y-auto p-6">
              {errorMsg && (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border px-4 py-2.5 text-xs font-medium"
                  style={{ backgroundColor: "var(--danger-soft)", borderColor: "var(--danger)", color: "var(--danger)" }}
                >
                  {errorMsg}
                </div>
              )}

              {step === 1 && typeSelectionSection}
              {step === 2 && nameAndChannelSection}
              {step === 3 && imageAndRenderSection}
              {isPodcastDetailsStep && podcastDetailsSection}
              {isFinalStep && finalStepSection}
            </div>

            {/* Stepper Footer */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-t px-6 py-4"
              style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-subtle)" }}
            >
              <div>
                {step > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setStep((s) => Math.max(1, s - 1));
                    }}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" /> Atrás
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {isPodcastDetailsStep && (
                  <button
                    type="button"
                    onClick={() => {
                      const std = buildBlankProfile(templateProfile);
                      setDraft((prev) => ({
                        ...prev,
                        channel_users: std.channel_users,
                        platforms: std.platforms,
                        target_platform: std.target_platform,
                        niche_description: std.niche_description,
                        focus_topics: std.focus_topics,
                      }));
                      setErrorMsg(null);
                      setStep(maxStep);
                    }}
                    className="studio-btn-secondary px-3.5 py-2 text-xs font-semibold"
                  >
                    Omitir
                  </button>
                )}

                {!isFinalStep ? (
                  <button
                    type="button"
                    onClick={handleAdvanceStep}
                    className="studio-btn-primary inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold"
                  >
                    Siguiente <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSubmit()}
                    className="studio-btn-primary inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold"
                  >
                    <Check className="h-3.5 w-3.5" />
                    {saving ? "Creando..." : "Crear proyecto"}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
