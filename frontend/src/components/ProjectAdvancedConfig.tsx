import { useEffect, useState, type DragEvent } from "react";
import { ImagePlus, Music, Plus, ShieldAlert, Trash2, Type, Volume2, X } from "lucide-react";
import { api } from "../api/client";
import { SubtitlePreview } from "./SubtitlePreview";
import {
  ALL_MEDIA_PROVIDERS,
  INTRO_HOOK_TEMPLATES,
  PRO_EDITING_STYLE_OPTIONS,
  VISUAL_PACE_OPTIONS,
  type AIImagePreviewResponse,
  type AspectRatio,
  type ContentAspectMode,
  type FontItem,
  type ImageDisplayMode,
  type ImagePriority,
  type IntroCurtainBgMode,
  type IntroCurtainConfig,
  type IntroCurtainDisplayMode,
  type IntroCurtainMode,
  type IntroCurtainPresentation,
  type MediaProviderId,
  type MusicTrackItem,
  type OutroAudioMode,
  type OutroCurtainConfig,
  type PodcasterProfile,
  type ProEditingStyle,
  type TTSVoiceCatalog,
  type VisualHookStyle,
  type VisualPacePreset,
} from "../types";

export const DEFAULT_INTRO_CURTAIN: IntroCurtainConfig = {
  enabled: true,
  mode: "auto_if_needed",
  presentation_mode: "tts_curtain",
  banner_duration_sec: 4.5,
  apply_to_shorts: true,
  apply_to_medium: true,
  apply_to_long: true,
  hook_template: "auto",
  custom_hook_prompt: "",
  display_mode: "multi_phrase",
  bg_mode: "blurred_clip_video",
  bg_primary_color: "#111214",
  bg_secondary_color: "#1E222A",
  bg_overlay_opacity: 0.68,
  accent_color: "#D94F1E",
  text_color: "#FFFFFF",
  bg_image_id: null,
  badge_text: "",
  tts_enabled: true,
  tts_engine: "edge_tts",
  tts_voice: "es-ES-AlvaroNeural",
  tts_rate: "+6%",
  openrouter_audio_model: "openai/gpt-audio-mini",
  transition_sfx: true,
  min_sec: 2.2,
  max_sec: 6.2,
};

export const DEFAULT_OUTRO_CURTAIN: OutroCurtainConfig = {
  enabled: true,
  apply_to_shorts: true,
  apply_to_medium: true,
  apply_to_long: true,
  duration_sec: 4.5,
  audio_mode: "no_overlap_lcut",
  bg_mode: "blurred_clip_video",
  bg_primary_color: "#111214",
  bg_secondary_color: "#181A1E",
  bg_overlay_opacity: 0.78,
  accent_color: "#D94F1E",
  text_color: "#FFFFFF",
  bg_image_id: null,
  headline_text: "SIGUE EL PODCAST COMPLETO",
  platform_cta_text: "",
  channel_name_text: "",
  use_profile_outro_cta_logo: true,
  tts_enabled: true,
  tts_text: "",
  custom_audio_filename: null,
  custom_audio_volume_db: -3.0,
  podcast_duck_volume_db: -16.0,
  cached_tts_filename: null,
  cached_tts_hash: null,
};

type AdvTab = "durations" | "subtitles" | "curtains" | "audio" | "images";

interface ProjectAdvancedConfigProps {
  draft: PodcasterProfile;
  onChange: (next: PodcasterProfile) => void;
  onEnsurePersisted?: () => Promise<PodcasterProfile>;
  onProfilePersisted?: (saved: PodcasterProfile) => void;
  onAnnounce: (msg: string) => void;
}

export function ProjectAdvancedConfig({
  draft,
  onChange,
  onEnsurePersisted,
  onProfilePersisted,
  onAnnounce,
}: ProjectAdvancedConfigProps) {
  const isContentCreation = draft.project_type === "content_creation";
  const [tab, setTab] = useState<AdvTab>(isContentCreation ? "subtitles" : "durations");
  const [fonts, setFonts] = useState<FontItem[]>([]);
  const [newWord, setNewWord] = useState("");
  const [newBadStock, setNewBadStock] = useState("");
  const [imgDrag, setImgDrag] = useState(false);

  const [aiPrompt, setAiPrompt] = useState("");
  const [aiAspect, setAiAspect] = useState<AspectRatio>("9:16");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiPreview, setAiPreview] = useState<AIImagePreviewResponse | null>(null);
  const [aiTitle, setAiTitle] = useState("");
  const [aiUsage, setAiUsage] = useState("");
  const [aiPriority, setAiPriority] = useState<ImagePriority>("alta");
  const [aiMode, setAiMode] = useState<ImageDisplayMode>("fullscreen_zoom");
  const [aiSaving, setAiSaving] = useState(false);

  const [ttsCatalog, setTtsCatalog] = useState<TTSVoiceCatalog | null>(null);
  const [sampleText, setSampleText] = useState("¿Sabías este dato sorprendente? Quédate, porque lo que vas a escuchar cambia todo.");
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleUrl, setSampleUrl] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const [outroTtsLoading, setOutroTtsLoading] = useState(false);
  const [outroAudioPreviewUrl, setOutroAudioPreviewUrl] = useState<string | null>(null);
  const [outroTtsMsg, setOutroTtsMsg] = useState<string | null>(null);
  const [curtainPreviewPane, setCurtainPreviewPane] = useState<"intro" | "outro">("intro");
  const [curtainPreviewAspect, setCurtainPreviewAspect] = useState<"9:16" | "16:9">("9:16");
  const [musicLibrary, setMusicLibrary] = useState<MusicTrackItem[]>([]);

  useEffect(() => {
    api.getTtsVoices().then((cat) => {
      setTtsCatalog(cat);
      if (cat.sample_text_default) setSampleText(cat.sample_text_default);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    api.listFonts(draft.id || undefined).then(setFonts).catch(() => {});
    api.listMusicLibrary(draft.id || undefined).then(setMusicLibrary).catch(() => {});
    const oc = draft.outro_curtain;
    if (draft.id && oc?.cached_tts_filename) {
      setOutroAudioPreviewUrl(api.profileAudioUrl(draft.id, oc.cached_tts_filename));
    } else {
      setOutroAudioPreviewUrl(null);
    }
  }, [draft.id]);

  const ic = { ...DEFAULT_INTRO_CURTAIN, ...(draft.intro_curtain || {}) };
  const oc = { ...DEFAULT_OUTRO_CURTAIN, ...(draft.outro_curtain || {}) };

  const updateIntro = (patch: Partial<IntroCurtainConfig>) =>
    onChange({ ...draft, intro_curtain: { ...ic, ...patch } });
  const updateOutro = (patch: Partial<OutroCurtainConfig>) =>
    onChange({ ...draft, outro_curtain: { ...oc, ...patch } });

  const resolvePersistedId = async (): Promise<PodcasterProfile> => {
    if (draft.id) return draft;
    if (onEnsurePersisted) return await onEnsurePersisted();
    throw new Error("Guarda primero el proyecto para adjuntar archivos.");
  };

  const addCensoredWord = () => {
    const clean = newWord.trim();
    if (!clean) return;
    if (!draft.audio.censored_words.includes(clean)) {
      onChange({
        ...draft,
        audio: { ...draft.audio, censored_words: [...draft.audio.censored_words, clean] },
      });
    }
    setNewWord("");
  };

  const handleUploadImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const base = await resolvePersistedId();
    let latest = base;
    for (const file of Array.from(files)) {
      latest = await api.uploadProfileImage(base.id, file, {
        title: file.name.replace(/\.[^/.]+$/, ""),
        usage_instructions: "",
        priority: "alta",
        display_mode: "fullscreen_zoom",
      });
    }
    onChange(structuredClone(latest));
    onProfilePersisted?.(latest);
    onAnnounce("Imágenes añadidas al proyecto.");
  };

  const handleDropImages = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setImgDrag(false);
    handleUploadImages(e.dataTransfer.files).catch(() => {});
  };

  const tabs: [AdvTab, string][] = isContentCreation
    ? [
        ["subtitles", "Subtítulos y estilo"],
        ["audio", "Audio y censura"],
        ["images", `Imágenes y stock (${draft.custom_images.length})`],
      ]
    : [
        ["durations", "Duración y cuotas"],
        ["subtitles", "Subtítulos y estilo"],
        ["curtains", "Cortinillas y voz IA"],
        ["audio", "Audio y censura"],
        ["images", `Imágenes y stock (${draft.custom_images.length})`],
      ];

  useEffect(() => {
    if (isContentCreation && (tab === "durations" || tab === "curtains")) {
      setTab("subtitles");
    }
  }, [isContentCreation, tab]);

  return (
    <div className="studio-card overflow-hidden">
      <div role="tablist" aria-label="Configuración avanzada del proyecto" className="px-4">
        {tabs.map(([id, label], idx) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`adv-tab-${id}`}
            tabIndex={tab === id ? 0 : -1}
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              let nextIdx: number | null = null;
              if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
              else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
              else if (e.key === "Home") nextIdx = 0;
              else if (e.key === "End") nextIdx = tabs.length - 1;
              if (nextIdx !== null) {
                e.preventDefault();
                const nextId = tabs[nextIdx][0];
                setTab(nextId);
                document.getElementById(`adv-tab-${nextId}`)?.focus();
              }
            }}
            className="px-4 py-3 text-xs whitespace-nowrap transition"
          >
            {label}
          </button>
        ))}
      </div>

      {/* 1. Duración y cuotas */}
      <div role="tabpanel" aria-labelledby="adv-tab-durations" hidden={tab !== "durations"}>
        <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-2">
          <div className="space-y-4">
            <h3 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Cantidad de vídeos por episodio
            </h3>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label htmlFor="adv-q-cliff" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Shorts Cliffhanger (intriga)
                </label>
                <input
                  id="adv-q-cliff"
                  type="number"
                  min={0}
                  max={30}
                  value={draft.quotas.shorts_cliffhanger_count}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      quotas: { ...draft.quotas, shorts_cliffhanger_count: Number(e.target.value) },
                    })
                  }
                  className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-q-concl" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Shorts Conclusivos (cerrados)
                </label>
                <input
                  id="adv-q-concl"
                  type="number"
                  min={0}
                  max={30}
                  value={draft.quotas.shorts_conclusive_count}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      quotas: { ...draft.quotas, shorts_conclusive_count: Number(e.target.value) },
                    })
                  }
                  className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-q-med" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Vídeos Medios
                </label>
                <input
                  id="adv-q-med"
                  type="number"
                  min={0}
                  max={10}
                  value={draft.quotas.medium_videos_count}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      quotas: { ...draft.quotas, medium_videos_count: Number(e.target.value) },
                    })
                  }
                  className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-q-long" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Vídeos Largos
                </label>
                <input
                  id="adv-q-long"
                  type="number"
                  min={0}
                  max={10}
                  value={draft.quotas.long_videos_count}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      quotas: { ...draft.quotas, long_videos_count: Number(e.target.value) },
                    })
                  }
                  className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                />
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
              <input
                type="checkbox"
                checked={draft.quotas.allow_short_as_teaser}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    quotas: { ...draft.quotas, allow_short_as_teaser: e.target.checked },
                  })
                }
                className="h-4 w-4"
              />
              Permitir que un Short coincida como avance (teaser) de un vídeo medio o largo
            </label>
          </div>

          <div className="space-y-4">
            <h3 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
              Ventanas de duración objetivo (segundos) y formato
            </h3>
            <div className="studio-card-subtle grid grid-cols-1 gap-3 p-3.5 text-xs sm:grid-cols-3">
              <div>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>Shorts (seg)</span>
                <div className="mt-1.5 flex gap-1.5">
                  <input
                    aria-label="Mínimo Shorts segundos"
                    type="number"
                    value={draft.quotas.shorts_window.min_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          shorts_window: { ...draft.quotas.shorts_window, min_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                  <input
                    aria-label="Máximo Shorts segundos"
                    type="number"
                    value={draft.quotas.shorts_window.max_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          shorts_window: { ...draft.quotas.shorts_window, max_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>Medios (seg)</span>
                <div className="mt-1.5 flex gap-1.5">
                  <input
                    aria-label="Mínimo Medios segundos"
                    type="number"
                    value={draft.quotas.medium_window.min_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          medium_window: { ...draft.quotas.medium_window, min_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                  <input
                    aria-label="Máximo Medios segundos"
                    type="number"
                    value={draft.quotas.medium_window.max_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          medium_window: { ...draft.quotas.medium_window, max_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>Largos (seg)</span>
                <div className="mt-1.5 flex gap-1.5">
                  <input
                    aria-label="Mínimo Largos segundos"
                    type="number"
                    value={draft.quotas.long_window.min_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          long_window: { ...draft.quotas.long_window, min_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                  <input
                    aria-label="Máximo Largos segundos"
                    type="number"
                    value={draft.quotas.long_window.max_sec}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        quotas: {
                          ...draft.quotas,
                          long_window: { ...draft.quotas.long_window, max_sec: Number(e.target.value) },
                        },
                      })
                    }
                    className="studio-input w-full px-2 py-1.5 tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div>
                <label htmlFor="adv-ar-short" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Relación Shorts
                </label>
                <select
                  id="adv-ar-short"
                  value={draft.visual.shorts_aspect}
                  onChange={(e) =>
                    onChange({ ...draft, visual: { ...draft.visual, shorts_aspect: e.target.value as AspectRatio } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2"
                >
                  <option value="9:16">9:16 Vertical</option>
                  <option value="1:1">1:1 Cuadrado</option>
                </select>
              </div>
              <div>
                <label htmlFor="adv-ar-med" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Relación Medios
                </label>
                <select
                  id="adv-ar-med"
                  value={draft.visual.medium_aspect}
                  onChange={(e) =>
                    onChange({ ...draft, visual: { ...draft.visual, medium_aspect: e.target.value as AspectRatio } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2"
                >
                  <option value="16:9">16:9 Horizontal</option>
                  <option value="1:1">1:1 Cuadrado</option>
                </select>
              </div>
              <div>
                <label htmlFor="adv-ar-long" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Relación Largos
                </label>
                <select
                  id="adv-ar-long"
                  value={draft.visual.long_aspect}
                  onChange={(e) =>
                    onChange({ ...draft, visual: { ...draft.visual, long_aspect: e.target.value as AspectRatio } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2"
                >
                  <option value="16:9">16:9 Horizontal</option>
                  <option value="1:1">1:1 Cuadrado</option>
                </select>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Subtítulos y estilo visual */}
      <div role="tabpanel" aria-labelledby="adv-tab-subtitles" hidden={tab !== "subtitles"}>
        <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <label className="studio-card-subtle flex cursor-pointer items-center justify-between gap-3 p-3.5 text-xs">
              <div>
                <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
                  Incluir subtítulos quemados en el vídeo
                </div>
                <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                  Si lo desactivas, el vídeo sale limpio y podrás añadir los subtítulos después desde «Vídeos».
                </div>
              </div>
              <input
                type="checkbox"
                checked={draft.subtitles.enabled !== false}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    subtitles: { ...draft.subtitles, enabled: e.target.checked },
                  })
                }
                className="h-4 w-4 shrink-0"
              />
            </label>
            {isContentCreation && (
              <div className="studio-card-subtle flex flex-wrap items-center justify-between gap-3 p-3.5 text-xs">
                <div>
                  <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
                    Formato del vídeo (Crear Contenido)
                  </div>
                  <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Por defecto automático (&lt;90s vertical 9:16, ≥90s horizontal 16:9).
                  </div>
                </div>
                <select
                  aria-label="Formato del vídeo"
                  value={draft.content_aspect_mode || "auto_by_duration"}
                  onChange={(e) => onChange({ ...draft, content_aspect_mode: e.target.value as ContentAspectMode })}
                  className="studio-input px-3 py-2 text-xs font-semibold"
                >
                  <option value="auto_by_duration">Automático según duración</option>
                  <option value="9:16">Vertical (9:16)</option>
                  <option value="16:9">Horizontal (16:9)</option>
                  <option value="1:1">Cuadrado (1:1)</option>
                </select>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <label htmlFor="adv-v-tone" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Tono visual del montaje
                </label>
                <input
                  id="adv-v-tone"
                  type="text"
                  value={draft.visual.visual_tone}
                  onChange={(e) =>
                    onChange({ ...draft, visual: { ...draft.visual, visual_tone: e.target.value } })
                  }
                  className="studio-input mt-1 w-full px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label htmlFor="adv-s-font" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Tipografía de subtítulos
                </label>
                <select
                  id="adv-s-font"
                  value={draft.subtitles.font_file}
                  onChange={(e) => {
                    const chosen = fonts.find((f) => f.filename === e.target.value);
                    onChange({
                      ...draft,
                      subtitles: {
                        ...draft.subtitles,
                        font_file: e.target.value,
                        font_name: chosen?.display_name || e.target.value,
                      },
                    });
                  }}
                  className="studio-input mt-1 w-full px-3 py-2 text-sm"
                >
                  {fonts.map((f) => (
                    <option key={f.filename} value={f.filename}>
                      {f.display_name} ({f.scope === "profile" ? "Propia" : "Incluida"})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="studio-btn-secondary inline-flex cursor-pointer items-center gap-1.5 px-3 py-1.5 font-semibold">
                <Type className="h-3.5 w-3.5" style={{ color: "var(--accent)" }} aria-hidden="true" />
                Subir fuente .ttf / .otf
                <input
                  type="file"
                  accept=".ttf,.otf"
                  className="sr-only"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const base = await resolvePersistedId();
                    const updated = await api.uploadProfileFont(base.id, f);
                    onChange(structuredClone(updated));
                    onProfilePersisted?.(updated);
                    setFonts(await api.listFonts(base.id));
                    onAnnounce("Tipografía personalizada cargada.");
                  }}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
              <div>
                <label htmlFor="adv-c-prim" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Color texto
                </label>
                <input
                  id="adv-c-prim"
                  type="color"
                  value={draft.subtitles.primary_color}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, primary_color: e.target.value } })
                  }
                  className="studio-input mt-1 h-9 w-full cursor-pointer p-1"
                />
              </div>
              <div>
                <label htmlFor="adv-c-high" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Palabra activa
                </label>
                <input
                  id="adv-c-high"
                  type="color"
                  value={draft.subtitles.highlight_color}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, highlight_color: e.target.value } })
                  }
                  className="studio-input mt-1 h-9 w-full cursor-pointer p-1"
                />
              </div>
              <div>
                <label htmlFor="adv-c-out" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Contorno
                </label>
                <input
                  id="adv-c-out"
                  type="color"
                  value={draft.subtitles.outline_color}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, outline_color: e.target.value } })
                  }
                  className="studio-input mt-1 h-9 w-full cursor-pointer p-1"
                />
              </div>
              <div>
                <label htmlFor="adv-s-size" className="block font-semibold tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                  Tamaño Short ({draft.subtitles.font_size_short})
                </label>
                <input
                  id="adv-s-size"
                  type="range"
                  min={40}
                  max={96}
                  value={draft.subtitles.font_size_short}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, font_size_short: Number(e.target.value) } })
                  }
                  className="mt-3 w-full"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.subtitles.uppercase}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, uppercase: e.target.checked } })
                  }
                  className="h-4 w-4"
                />
                MAYÚSCULAS
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.subtitles.box_enabled}
                  onChange={(e) =>
                    onChange({ ...draft, subtitles: { ...draft.subtitles, box_enabled: e.target.checked } })
                  }
                  className="h-4 w-4"
                />
                Caja de fondo semitransparente
              </label>
              <label className="flex items-center gap-2">
                Palabras/línea Short:
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={draft.subtitles.words_per_line_short}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      subtitles: { ...draft.subtitles, words_per_line_short: Number(e.target.value) },
                    })
                  }
                  className="studio-input w-16 px-2 py-1 tabular-nums"
                />
              </label>
              <label className="flex items-center gap-2">
                Palabras/línea Largo:
                <input
                  type="number"
                  min={2}
                  max={14}
                  value={draft.subtitles.words_per_line_long}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      subtitles: { ...draft.subtitles, words_per_line_long: Number(e.target.value) },
                    })
                  }
                  className="studio-input w-16 px-2 py-1 tabular-nums"
                />
              </label>
            </div>

            <div className="studio-card-subtle grid grid-cols-1 gap-3 p-3.5 text-xs sm:grid-cols-2">
              <div>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                  Ritmo cambio plano Shorts (seg)
                </span>
                <div className="mt-1.5 flex gap-2">
                  <input
                    aria-label="Mínimo ritmo Short"
                    type="number"
                    step="0.5"
                    min={1}
                    value={draft.visual.short_cut_min_sec}
                    onChange={(e) =>
                      onChange({ ...draft, visual: { ...draft.visual, short_cut_min_sec: Number(e.target.value) } })
                    }
                    className="studio-input w-full px-2.5 py-1.5 tabular-nums"
                  />
                  <input
                    aria-label="Máximo ritmo Short"
                    type="number"
                    step="0.5"
                    min={1.5}
                    value={draft.visual.short_cut_max_sec}
                    onChange={(e) =>
                      onChange({ ...draft, visual: { ...draft.visual, short_cut_max_sec: Number(e.target.value) } })
                    }
                    className="studio-input w-full px-2.5 py-1.5 tabular-nums"
                  />
                </div>
              </div>
              <div>
                <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                  Ritmo cambio plano Largos (seg)
                </span>
                <div className="mt-1.5 flex gap-2">
                  <input
                    aria-label="Mínimo ritmo Largo"
                    type="number"
                    step="0.5"
                    min={2}
                    value={draft.visual.long_cut_min_sec}
                    onChange={(e) =>
                      onChange({ ...draft, visual: { ...draft.visual, long_cut_min_sec: Number(e.target.value) } })
                    }
                    className="studio-input w-full px-2.5 py-1.5 tabular-nums"
                  />
                  <input
                    aria-label="Máximo ritmo Largo"
                    type="number"
                    step="0.5"
                    min={3}
                    value={draft.visual.long_cut_max_sec}
                    onChange={(e) =>
                      onChange({ ...draft, visual: { ...draft.visual, long_cut_max_sec: Number(e.target.value) } })
                    }
                    className="studio-input w-full px-2.5 py-1.5 tabular-nums"
                  />
                </div>
              </div>
            </div>

            <fieldset className="studio-card-subtle space-y-3 p-3.5 text-xs">
              <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
                Gancho visual inicial (pantalla completa)
              </legend>
              <label className="flex cursor-pointer items-center gap-2 font-medium" style={{ color: "var(--ink-secondary)" }}>
                <input
                  type="checkbox"
                  checked={draft.subtitles.visual_hook_enabled ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      subtitles: { ...draft.subtitles, visual_hook_enabled: e.target.checked },
                    })
                  }
                  className="h-4 w-4"
                />
                Mostrar gancho visual 100% pantalla con lo que dice la voz inicial
              </label>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    ["kinetic_fullscreen", "Cinético dinámico"],
                    ["editorial_card", "Tarjeta editorial"],
                    ["bold_minimal", "Minimal con progreso"],
                  ] as [VisualHookStyle, string][]
                ).map(([val, lbl]) => (
                  <label
                    key={val}
                    className="studio-card flex cursor-pointer items-center gap-2 px-2.5 py-2 font-medium"
                    style={{
                      borderColor:
                        (draft.subtitles.visual_hook_style ?? "kinetic_fullscreen") === val
                          ? "var(--accent)"
                          : "var(--border-subtle)",
                    }}
                  >
                    <input
                      type="radio"
                      name="adv_visual_hook_style"
                      checked={(draft.subtitles.visual_hook_style ?? "kinetic_fullscreen") === val}
                      onChange={() =>
                        onChange({
                          ...draft,
                          subtitles: { ...draft.subtitles, visual_hook_style: val },
                        })
                      }
                      className="h-3.5 w-3.5"
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="studio-card-subtle flex flex-wrap items-center justify-between gap-4 p-3.5 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-semibold" style={{ color: "var(--ink-primary)" }}>
                <input
                  type="checkbox"
                  checked={draft.subtitles.speaker_colors_enabled ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      subtitles: { ...draft.subtitles, speaker_colors_enabled: e.target.checked },
                    })
                  }
                  className="h-4 w-4"
                />
                Color automático por hablante
              </label>
              <div className="flex flex-wrap gap-1.5">
                {(draft.subtitles.speaker_palette || []).slice(0, 6).map((hex, pIdx) => (
                  <input
                    key={pIdx}
                    type="color"
                    aria-label={`Color hablante ${pIdx + 1}`}
                    value={hex}
                    onChange={(e) => {
                      const next = [...(draft.subtitles.speaker_palette || [])];
                      next[pIdx] = e.target.value;
                      onChange({ ...draft, subtitles: { ...draft.subtitles, speaker_palette: next } });
                    }}
                    className="h-6 w-7 cursor-pointer rounded border"
                    style={{ borderColor: "var(--border-strong)" }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-5">
            <SubtitlePreview
              profileId={draft.id || "ejemplo_podcast"}
              subtitles={draft.subtitles}
              visualTone={draft.visual.visual_tone}
            />
          </div>
        </div>
      </div>

      {/* 3. Cortinillas y voz IA */}
      <div role="tabpanel" aria-labelledby="adv-tab-curtains" hidden={tab !== "curtains"}>
        <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-7">
            <div className="studio-card-subtle p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                <Volume2 className="h-4 w-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
                Voz IA para cortinilla inicial y cierre
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(ttsCatalog?.engines || []).map((eng) => {
                  const active = ic.tts_engine === eng.id;
                  return (
                    <button
                      key={eng.id}
                      type="button"
                      onClick={() => {
                        const firstVoice = eng.voices[0]?.id || ic.tts_voice;
                        updateIntro({ tts_engine: eng.id, tts_voice: firstVoice });
                        setSampleUrl(null);
                        setSampleError(null);
                      }}
                      className="studio-card p-2.5 text-left text-xs transition"
                      style={{ borderColor: active ? "var(--accent)" : "var(--border-subtle)" }}
                    >
                      <div className="font-bold" style={{ color: "var(--ink-primary)" }}>{eng.label}</div>
                      <div className="mt-0.5 text-[11px]" style={{ color: "var(--ink-secondary)" }}>{eng.cost_note}</div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="adv-tts-voice" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Locutor / Voz
                  </label>
                  <select
                    id="adv-tts-voice"
                    value={ic.tts_voice}
                    onChange={(e) => updateIntro({ tts_voice: e.target.value })}
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  >
                    {(
                      ttsCatalog?.engines.find((e) => e.id === ic.tts_engine)?.voices || [
                        { id: ic.tts_voice, label: ic.tts_voice, gender: "M" },
                      ]
                    ).map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="adv-tts-rate" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Velocidad
                  </label>
                  <select
                    id="adv-tts-rate"
                    value={ic.tts_rate}
                    onChange={(e) => updateIntro({ tts_rate: e.target.value })}
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  >
                    <option value="-8%">Pausada (-8%)</option>
                    <option value="+0%">Natural (0%)</option>
                    <option value="+6%">Ágil (+6%)</option>
                    <option value="+12%">Dinámica (+12%)</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  aria-label="Frase de prueba de voz"
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  className="studio-input flex-1 px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={sampleLoading}
                  onClick={async () => {
                    setSampleLoading(true);
                    setSampleError(null);
                    try {
                      const res = await api.previewTts({
                        text: sampleText,
                        engine: ic.tts_engine,
                        voice: ic.tts_voice,
                        rate: ic.tts_rate,
                        openrouter_audio_model: ic.openrouter_audio_model,
                      });
                      setSampleUrl(`${res.url}?t=${Date.now()}`);
                    } catch (err) {
                      setSampleError(err instanceof Error ? err.message : "Error generando muestra");
                    } finally {
                      setSampleLoading(false);
                    }
                  }}
                  className="studio-btn-secondary inline-flex shrink-0 items-center justify-center gap-1.5 px-3 py-1.5 text-xs"
                >
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {sampleLoading ? "Sintetizando..." : "Escuchar prueba"}
                </button>
              </div>
              {sampleError && <p className="text-xs" style={{ color: "var(--danger)" }}>{sampleError}</p>}
              {sampleUrl && <audio controls autoPlay src={sampleUrl} className="w-full" />}
            </div>

            {/* Intro curtain */}
            <div className="studio-card p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  1. Cortinilla inicial de contexto
                </h4>
                <label className="flex cursor-pointer items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={ic.enabled && (ic.mode || "auto_if_needed") !== "off"}
                    onChange={(e) =>
                      updateIntro({
                        enabled: e.target.checked,
                        mode: e.target.checked ? (ic.mode === "off" || !ic.mode ? "auto_if_needed" : ic.mode) : "off",
                      })
                    }
                    className="h-4 w-4"
                  />
                  Activada
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    ["auto_if_needed", "Solo si falta contexto (Recomendado)"],
                    ["always", "Siempre al inicio"],
                    ["off", "Desactivada (audio original autosuficiente)"],
                  ] as [IntroCurtainMode, string][]
                ).map(([mVal, title]) => (
                  <label
                    key={mVal}
                    className="studio-card-subtle flex cursor-pointer items-center gap-2 p-2.5 font-medium"
                    style={{ borderColor: (ic.mode || (ic.enabled ? "auto_if_needed" : "off")) === mVal ? "var(--accent)" : "var(--border-subtle)" }}
                  >
                    <input
                      type="radio"
                      name="adv_ic_mode"
                      checked={(ic.mode || (ic.enabled ? "auto_if_needed" : "off")) === mVal}
                      onChange={() => updateIntro({ mode: mVal, enabled: mVal !== "off" })}
                      className="h-3.5 w-3.5"
                    />
                    <span>{title}</span>
                  </label>
                ))}
              </div>

              <div className="space-y-2 pt-1">
                <span className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Modalidad de presentación (qué ve y escucha el espectador)
                </span>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      ["tts_curtain", "Con voz IA mejorada (Opción A)", "Frase periodística concreta + voz TTS previa al clip"],
                      ["visual_banner_no_voice", "Rótulo visual SIN voz IA", "La voz real del podcast empieza en t=0.0 con cabecera arriba"],
                      ["visual_card_silent", "Tarjeta visual sin voz (1.8-2.5s)", "Cortinilla gráfica breve + SFX suave sin locución IA"],
                    ] as [IntroCurtainPresentation, string, string][]
                  ).map(([pVal, pTitle, pDesc]) => {
                    const activePres = (ic.presentation_mode || "tts_curtain") === pVal;
                    return (
                      <label
                        key={pVal}
                        className="studio-card-subtle flex cursor-pointer flex-col gap-0.5 p-2.5"
                        style={{ borderColor: activePres ? "var(--accent)" : "var(--border-subtle)" }}
                      >
                        <span className="flex items-center gap-2 font-semibold" style={{ color: "var(--ink-primary)" }}>
                          <input
                            type="radio"
                            name="adv_ic_pres"
                            checked={activePres}
                            onChange={() => updateIntro({ presentation_mode: pVal, tts_enabled: pVal === "tts_curtain" })}
                            className="h-3.5 w-3.5"
                          />
                          {pTitle}
                        </span>
                        <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>{pDesc}</span>
                      </label>
                    );
                  })}
                </div>
                {(ic.presentation_mode || "tts_curtain") === "visual_banner_no_voice" && (
                  <div className="flex items-center gap-3 pt-1">
                    <label htmlFor="adv-ic-banner-dur" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Duración del rótulo superior (seg):
                    </label>
                    <input
                      id="adv-ic-banner-dur"
                      type="number"
                      min={2.5}
                      max={8.0}
                      step={0.5}
                      value={ic.banner_duration_sec ?? 4.5}
                      onChange={(e) => updateIntro({ banner_duration_sec: Number(e.target.value) })}
                      className="studio-input w-24 px-2 py-1 text-xs tabular-nums"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="adv-ic-tpl" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Plantilla gancho
                  </label>
                  <select
                    id="adv-ic-tpl"
                    value={ic.hook_template}
                    onChange={(e) => updateIntro({ hook_template: e.target.value })}
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  >
                    {INTRO_HOOK_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="adv-ic-disp" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Presentación en pantalla
                  </label>
                  <select
                    id="adv-ic-disp"
                    value={ic.display_mode}
                    onChange={(e) => updateIntro({ display_mode: e.target.value as IntroCurtainDisplayMode })}
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  >
                    <option value="multi_phrase">Frases secuenciales</option>
                    <option value="single_screen">Pantalla única karaoke</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="adv-ic-bg" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Fondo cortinilla
                  </label>
                  <select
                    id="adv-ic-bg"
                    value={ic.bg_mode}
                    onChange={(e) => updateIntro({ bg_mode: e.target.value as IntroCurtainBgMode })}
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  >
                    <option value="blurred_clip_video">Clip difuminado</option>
                    <option value="solid_gradient">Color sólido</option>
                    <option value="custom_image">Imagen propia</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="adv-ic-badge" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Etiqueta superior
                  </label>
                  <input
                    id="adv-ic-badge"
                    type="text"
                    value={ic.badge_text}
                    onChange={(e) => updateIntro({ badge_text: e.target.value })}
                    placeholder="Auto"
                    className="studio-input mt-1 w-full px-2.5 py-2"
                  />
                </div>
                <div>
                  <label htmlFor="adv-ic-acc" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Color acento
                  </label>
                  <input
                    id="adv-ic-acc"
                    type="color"
                    value={ic.accent_color}
                    onChange={(e) => updateIntro({ accent_color: e.target.value })}
                    className="studio-input mt-1 h-9 w-full cursor-pointer p-1"
                  />
                </div>
              </div>
            </div>

            {/* Outro curtain */}
            <div className="studio-card p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  2. Cortinilla final de cierre
                </h4>
                <label className="flex cursor-pointer items-center gap-2 font-semibold">
                  <input
                    type="checkbox"
                    checked={oc.enabled}
                    onChange={(e) => updateOutro({ enabled: e.target.checked })}
                    className="h-4 w-4"
                  />
                  Activada
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="adv-oc-head" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Titular cierre
                  </label>
                  <input
                    id="adv-oc-head"
                    type="text"
                    value={oc.headline_text}
                    onChange={(e) => updateOutro({ headline_text: e.target.value })}
                    className="studio-input mt-1 w-full px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label htmlFor="adv-oc-dur" className="block font-semibold tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                    Duración ({oc.duration_sec.toFixed(1)}s)
                  </label>
                  <input
                    id="adv-oc-dur"
                    type="range"
                    min={2.5}
                    max={10}
                    step={0.5}
                    value={oc.duration_sec}
                    onChange={(e) => updateOutro({ duration_sec: Number(e.target.value) })}
                    className="mt-2.5 w-full"
                  />
                </div>
                <div>
                  <label htmlFor="adv-oc-amode" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Mezcla audio cierre
                  </label>
                  <select
                    id="adv-oc-amode"
                    value={oc.audio_mode}
                    onChange={(e) => updateOutro({ audio_mode: e.target.value as OutroAudioMode })}
                    className="studio-input mt-1 w-full px-2.5 py-1.5"
                  >
                    <option value="no_overlap_lcut">L-Cut limpio (sin pisar voz)</option>
                    <option value="duck_podcast_bg">Podcast baja de fondo</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label className="studio-btn-secondary inline-flex cursor-pointer items-center gap-1.5 px-3 py-1.5 text-xs">
                  <Music className="h-3.5 w-3.5" aria-hidden="true" />
                  {oc.custom_audio_filename ? `Audio: ${oc.custom_audio_filename}` : "Subir jingle / música de cierre"}
                  <input
                    type="file"
                    accept=".mp3,.wav,.m4a,.ogg"
                    className="sr-only"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const base = await resolvePersistedId();
                      const saved = await api.uploadOutroAudio(base.id, f);
                      onChange(structuredClone(saved));
                      onProfilePersisted?.(saved);
                      onAnnounce("Audio propio de cierre guardado.");
                    }}
                  />
                </label>
                {oc.custom_audio_filename && (
                  <button
                    type="button"
                    onClick={async () => {
                      const base = await resolvePersistedId();
                      const saved = await api.deleteOutroAudio(base.id);
                      onChange(structuredClone(saved));
                      onProfilePersisted?.(saved);
                    }}
                    className="studio-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 text-xs"
                    style={{ color: "var(--danger)" }}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Quitar audio
                  </button>
                )}

                {!oc.custom_audio_filename && (
                  <button
                    type="button"
                    disabled={outroTtsLoading}
                    onClick={async () => {
                      setOutroTtsLoading(true);
                      setOutroTtsMsg(null);
                      try {
                        const base = await resolvePersistedId();
                        const res = await api.previewProfileOutroTts(base.id, {
                          force: false,
                          tts_text: oc.tts_text,
                          tts_engine: ic.tts_engine,
                          tts_voice: ic.tts_voice,
                          tts_rate: ic.tts_rate,
                          openrouter_audio_model: ic.openrouter_audio_model,
                        });
                        onChange(structuredClone(res.profile));
                        onProfilePersisted?.(res.profile);
                        setOutroAudioPreviewUrl(`${res.url}?t=${Date.now()}`);
                        setOutroTtsMsg(`Cierre listo (${res.duration_sec.toFixed(1)}s): «${res.text_used}»`);
                      } catch (err) {
                        setOutroTtsMsg(err instanceof Error ? err.message : "Error generando audio de cierre");
                      } finally {
                        setOutroTtsLoading(false);
                      }
                    }}
                    className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {outroTtsLoading ? "Generando..." : "Previsualizar cierre IA"}
                  </button>
                )}
              </div>
              {outroTtsMsg && <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>{outroTtsMsg}</p>}
              {outroAudioPreviewUrl && <audio controls src={outroAudioPreviewUrl} className="w-full" />}
            </div>
          </div>

          <div className="lg:col-span-5">
            <div className="rounded-lg bg-neutral-900 p-4 text-white">
              <div className="mb-3 flex items-center justify-between gap-2 text-xs">
                <div className="flex gap-1 rounded bg-neutral-800 p-1">
                  <button
                    type="button"
                    onClick={() => setCurtainPreviewPane("intro")}
                    className="rounded px-2.5 py-1 font-medium"
                    style={curtainPreviewPane === "intro" ? { backgroundColor: "var(--accent)", color: "#fff" } : undefined}
                  >
                    Cortinilla Inicial
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurtainPreviewPane("outro")}
                    className="rounded px-2.5 py-1 font-medium"
                    style={curtainPreviewPane === "outro" ? { backgroundColor: "var(--accent)", color: "#fff" } : undefined}
                  >
                    Cierre Final
                  </button>
                </div>
                <div className="flex gap-1 rounded bg-neutral-800 p-1">
                  <button
                    type="button"
                    onClick={() => setCurtainPreviewAspect("9:16")}
                    className="rounded px-2 py-1"
                    style={curtainPreviewAspect === "9:16" ? { backgroundColor: "#3f3f46" } : undefined}
                  >
                    9:16
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurtainPreviewAspect("16:9")}
                    className="rounded px-2 py-1"
                    style={curtainPreviewAspect === "16:9" ? { backgroundColor: "#3f3f46" } : undefined}
                  >
                    16:9
                  </button>
                </div>
              </div>

              {curtainPreviewPane === "intro" ? (
                <div
                  className={`mx-auto flex flex-col items-center justify-center rounded-lg border border-neutral-700 p-5 text-center ${
                    curtainPreviewAspect === "9:16" ? "aspect-[9/16] max-w-[240px]" : "aspect-video w-full"
                  }`}
                  style={{ backgroundColor: ic.bg_primary_color }}
                >
                  <div className="relative w-full rounded-lg border-2 bg-neutral-950/90 px-4 py-5" style={{ borderColor: ic.accent_color }}>
                    <span
                      className="absolute -top-2.5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded px-2.5 py-0.5 text-[10px] font-bold text-neutral-950"
                      style={{ backgroundColor: ic.accent_color }}
                    >
                      {(ic.badge_text || "¿LO SABÍAS?").toUpperCase()}
                    </span>
                    <div className="mt-2 text-sm font-bold leading-snug" style={{ color: ic.text_color }}>
                      {ic.display_mode === "multi_phrase"
                        ? `${ic.hook_template === "auto" ? "¿Sabías este dato sobre" : ic.hook_template.replace("...", "")} el episodio de hoy?`
                        : sampleText}
                    </div>
                  </div>
                </div>
              ) : (
                <div
                  className={`mx-auto flex flex-col items-center justify-center rounded-lg border border-neutral-700 p-5 text-center ${
                    curtainPreviewAspect === "9:16" ? "aspect-[9/16] max-w-[240px]" : "aspect-video w-full"
                  }`}
                  style={{ backgroundColor: oc.bg_primary_color }}
                >
                  <div className="w-full rounded-lg border-2 bg-neutral-950/90 px-4 py-5" style={{ borderColor: oc.accent_color }}>
                    <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: oc.accent_color }}>
                      {oc.headline_text || "SIGUE EL PODCAST COMPLETO"}
                    </div>
                    <div className="mt-2 text-base font-bold" style={{ color: oc.text_color }}>
                      {oc.channel_name_text || draft.podcast_name || "Tu Podcast"}
                    </div>
                    <div
                      className="mt-3 inline-block rounded px-3 py-1 text-[11px] font-semibold text-neutral-950"
                      style={{ backgroundColor: oc.accent_color }}
                    >
                      {oc.platform_cta_text || `Escúchalo en ${draft.platforms?.join(" · ") || draft.target_platform}`}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 4. Audio y censura */}
      <div role="tabpanel" aria-labelledby="adv-tab-audio" hidden={tab !== "audio"}>
        <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-2">
          <div className="space-y-4 text-xs">
            <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
              <input
                type="checkbox"
                checked={draft.audio.remove_silences}
                onChange={(e) =>
                  onChange({ ...draft, audio: { ...draft.audio, remove_silences: e.target.checked } })
                }
                className="h-4 w-4"
              />
              Recortar silencios y pausas largas automáticamente
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
              <input
                type="checkbox"
                checked={draft.audio.level_multi_speaker_voices ?? true}
                onChange={(e) =>
                  onChange({ ...draft, audio: { ...draft.audio, level_multi_speaker_voices: e.target.checked } })
                }
                className="h-4 w-4"
              />
              Nivelar volumen entre múltiples hablantes (dynaudnorm)
            </label>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label htmlFor="adv-sil-db" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Umbral (dB)
                </label>
                <input
                  id="adv-sil-db"
                  type="number"
                  value={draft.audio.silence_threshold_db}
                  onChange={(e) =>
                    onChange({ ...draft, audio: { ...draft.audio, silence_threshold_db: Number(e.target.value) } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2 tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-sil-min" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Silencio mín. (s)
                </label>
                <input
                  id="adv-sil-min"
                  type="number"
                  step="0.1"
                  value={draft.audio.min_silence_sec}
                  onChange={(e) =>
                    onChange({ ...draft, audio: { ...draft.audio, min_silence_sec: Number(e.target.value) } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2 tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="adv-sil-keep" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Margen natural (s)
                </label>
                <input
                  id="adv-sil-keep"
                  type="number"
                  step="0.02"
                  value={draft.audio.keep_silence_sec}
                  onChange={(e) =>
                    onChange({ ...draft, audio: { ...draft.audio, keep_silence_sec: Number(e.target.value) } })
                  }
                  className="studio-input mt-1 w-full px-2.5 py-2 tabular-nums"
                />
              </div>
            </div>

            <div className="studio-card-subtle space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
                  <Music className="h-4 w-4" style={{ color: "var(--accent)" }} aria-hidden="true" />
                  Música de fondo y volumen
                </div>
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.audio.bg_music_enabled ?? Boolean(draft.audio.bg_music_filename))}
                    onChange={(e) =>
                      onChange({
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
                  Activar música de fondo
                </label>
              </div>

              <div className="space-y-2.5 text-xs">
                <div>
                  <label htmlFor="adv-bgm-track" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Pista por defecto (pack libre de derechos para YouTube)
                  </label>
                  <select
                    id="adv-bgm-track"
                    value={draft.audio.bg_music_track_id || "doc_deep_haze"}
                    onChange={(e) =>
                      onChange({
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
                  const activePreview = draft.audio.bg_music_filename && draft.id
                    ? api.profileAudioUrl(draft.id, draft.audio.bg_music_filename)
                    : musicLibrary.find((t) => t.id === (draft.audio.bg_music_track_id || "doc_deep_haze"))?.preview_url;
                  return activePreview ? (
                    <audio controls preload="none" src={activePreview} className="h-8 w-full" />
                  ) : null;
                })()}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span style={{ color: "var(--ink-secondary)" }}>
                    Pista propia del proyecto:{" "}
                    <strong style={{ color: "var(--ink-primary)" }}>
                      {draft.audio.bg_music_filename || "Usando pista del pack"}
                    </strong>
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="studio-btn-secondary cursor-pointer px-2.5 py-1 font-semibold">
                      Subir pista propia
                      <input
                        type="file"
                        accept=".mp3,.wav,.m4a,.ogg"
                        aria-label="Subir música de fondo"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          const base = await resolvePersistedId();
                          const updated = await api.uploadBgMusic(base.id, f);
                          onChange(structuredClone(updated));
                          onProfilePersisted?.(updated);
                          api.listMusicLibrary(base.id).then(setMusicLibrary).catch(() => {});
                          onAnnounce("Música de fondo cargada.");
                        }}
                        className="sr-only"
                      />
                    </label>
                    {draft.audio.bg_music_filename && draft.id && (
                      <button
                        type="button"
                        onClick={async () => {
                          const updated = await api.deleteBgMusic(draft.id);
                          onChange(structuredClone(updated));
                          onProfilePersisted?.(updated);
                          api.listMusicLibrary(draft.id).then(setMusicLibrary).catch(() => {});
                          onAnnounce("Pista propia quitada; se usará el pack por defecto.");
                        }}
                        className="studio-btn-secondary px-2.5 py-1 font-semibold"
                        style={{ color: "var(--danger)" }}
                      >
                        Quitar propia
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <label className="flex-1 text-xs tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                    Volumen música: <strong>{draft.audio.bg_music_volume_db} dB</strong>
                    <input
                      type="range"
                      min={-42}
                      max={-10}
                      value={draft.audio.bg_music_volume_db}
                      onChange={(e) =>
                        onChange({ ...draft, audio: { ...draft.audio, bg_music_volume_db: Number(e.target.value) } })
                      }
                      className="mt-1 block w-full"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 font-medium" style={{ color: "var(--ink-primary)" }}>
                    <input
                      type="checkbox"
                      checked={draft.audio.bg_music_auto_ducking ?? true}
                      onChange={(e) =>
                        onChange({ ...draft, audio: { ...draft.audio, bg_music_auto_ducking: e.target.checked } })
                      }
                      className="h-4 w-4"
                    />
                    Auto-ducking al hablar
                  </label>
                </div>
              </div>
            </div>
          </div>

          <div className="space-y-3 text-xs">
            <div className="flex items-center gap-2 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
              <ShieldAlert className="h-4 w-4" style={{ color: "var(--danger)" }} aria-hidden="true" />
              Palabras censuradas (corte limpio)
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                aria-label="Añadir palabra prohibida"
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCensoredWord();
                  }
                }}
                placeholder="Ej. palabra o marca..."
                className="studio-input flex-1 px-3 py-2 text-xs"
              />
              <button type="button" onClick={addCensoredWord} className="studio-btn-secondary px-3 py-2 text-xs">
                Añadir
              </button>
            </div>
            <div className="studio-card-subtle flex min-h-24 flex-wrap content-start gap-2 p-3">
              {draft.audio.censored_words.length === 0 ? (
                <span style={{ color: "var(--ink-muted)" }}>Sin palabras censuradas.</span>
              ) : (
                draft.audio.censored_words.map((w, idx) => (
                  <span
                    key={w + idx}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium"
                    style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
                  >
                    {w}
                    <button
                      type="button"
                      aria-label={`Quitar ${w}`}
                      onClick={() =>
                        onChange({
                          ...draft,
                          audio: {
                            ...draft.audio,
                            censored_words: draft.audio.censored_words.filter((_, i) => i !== idx),
                          },
                        })
                      }
                    >
                      <X className="h-3 w-3" aria-hidden="true" />
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Imágenes y fuentes de stock */}
      <div role="tabpanel" aria-labelledby="adv-tab-images" hidden={tab !== "images"}>
        <div className="space-y-5 p-5 text-xs">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setImgDrag(true);
            }}
            onDragLeave={() => setImgDrag(false)}
            onDrop={handleDropImages}
            className="flex flex-col items-center justify-center rounded-lg border border-dashed p-5 text-center transition"
            style={{
              borderColor: imgDrag ? "var(--accent)" : "var(--border-strong)",
              backgroundColor: imgDrag ? "var(--accent-soft)" : "var(--bg-subtle)",
            }}
          >
            <ImagePlus className="h-7 w-7" style={{ color: "var(--accent)" }} aria-hidden="true" />
            <p className="mt-1.5 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
              Arrastra fotos del presentador, logos o recursos gráficos del canal
            </p>
            <label className="studio-btn-primary mt-3 cursor-pointer px-3.5 py-1.5 text-xs">
              Seleccionar imágenes
              <input
                type="file"
                multiple
                accept=".png,.jpg,.jpeg,.webp,.avif,.jfif,.bmp,.tiff,.tif,.gif,.heic,.heif,image/*"
                className="sr-only"
                onChange={(e) => {
                  handleUploadImages(e.target.files).catch((err) => {
                    onAnnounce(err instanceof Error ? err.message : "Error subiendo imágenes");
                  });
                }}
              />
            </label>
          </div>

          {/* Pre-production AI Image generator */}
          <div className="studio-card-subtle p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Generación de imagen de apoyo (Pre-producción)
              </span>
              <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                Opcional antes de crear vídeos
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                aria-label="Descripción de la imagen"
                value={aiPrompt}
                onChange={(e) => setAiPrompt(e.target.value)}
                placeholder="Describe la escena o gráfico que necesitas..."
                className="studio-input px-3 py-2 sm:col-span-7"
              />
              <select
                aria-label="Relación de aspecto imagen"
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
                    setAiError(err instanceof Error ? err.message : "Error generando imagen");
                  } finally {
                    setAiGenerating(false);
                  }
                }}
                className="studio-btn-secondary px-3 py-2 sm:col-span-3"
              >
                {aiGenerating ? "Generando..." : "Generar vista previa"}
              </button>
            </div>
            {aiError && <p style={{ color: "var(--danger)" }}>{aiError}</p>}
            {aiPreview && (
              <div className="studio-card flex flex-col gap-3 p-3 sm:flex-row">
                <img
                  src={aiPreview.preview_url}
                  alt={aiTitle || "Vista previa"}
                  className="h-24 w-24 shrink-0 rounded object-cover"
                />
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
                    <option value="outro_cta">Cierre CTA</option>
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
                        const base = await resolvePersistedId();
                        const updated = await api.addProfileAIImage(base.id, {
                          preview_filename: aiPreview.preview_filename,
                          title: aiTitle.trim() || "Imagen IA",
                          usage_instructions: aiUsage.trim(),
                          priority: aiPriority,
                          display_mode: aiMode,
                        });
                        onChange(structuredClone(updated));
                        onProfilePersisted?.(updated);
                        setAiPreview(null);
                        setAiPrompt("");
                        setAiTitle("");
                        setAiUsage("");
                        onAnnounce("Imagen añadida al proyecto.");
                      } catch (err) {
                        setAiError(err instanceof Error ? err.message : "No se pudo guardar");
                      } finally {
                        setAiSaving(false);
                      }
                    }}
                    className="studio-btn-primary inline-flex items-center justify-center gap-1 px-3 py-1.5"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    {aiSaving ? "Guardando..." : "Añadir"}
                  </button>
                </div>
              </div>
            )}
          </div>

          {draft.custom_images.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {draft.custom_images.map((img, idx) => (
                <div key={img.id} className="studio-card flex gap-3 p-3">
                  <img
                    src={`/api/profiles/${encodeURIComponent(draft.id)}/images/${encodeURIComponent(img.filename)}`}
                    alt={img.title}
                    className="h-20 w-20 shrink-0 rounded object-cover"
                  />
                  <div className="flex-1 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        aria-label="Título imagen"
                        value={img.title}
                        onChange={(e) =>
                          onChange({
                            ...draft,
                            custom_images: draft.custom_images.map((x, i) =>
                              i === idx ? { ...x, title: e.target.value } : x,
                            ),
                          })
                        }
                        className="studio-input flex-1 px-2 py-1 font-semibold"
                      />
                      <button
                        type="button"
                        aria-label={`Eliminar ${img.title}`}
                        onClick={async () => {
                          const updated = await api.deleteProfileImage(draft.id, img.id);
                          onChange(structuredClone(updated));
                          onProfilePersisted?.(updated);
                        }}
                        className="studio-btn-secondary p-1.5"
                        style={{ color: "var(--danger)" }}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <input
                      type="text"
                      aria-label="Instrucciones de uso"
                      value={img.usage_instructions}
                      onChange={(e) =>
                        onChange({
                          ...draft,
                          custom_images: draft.custom_images.map((x, i) =>
                            i === idx ? { ...x, usage_instructions: e.target.value } : x,
                          ),
                        })
                      }
                      placeholder="Cuándo mostrar esta imagen..."
                      className="studio-input w-full px-2 py-1"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Visual pacing selector (4 options, faster default) */}
          <fieldset className="studio-card-subtle space-y-2.5 p-4">
            <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
              Velocidad de cambio de escena y fotografía
            </legend>
            <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
              Controla cada cuántos segundos cambia la imagen o el plano durante el vídeo.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {VISUAL_PACE_OPTIONS.map((opt) => {
                const inferredPreset: VisualPacePreset =
                  draft.visual.visual_pace_preset ||
                  (draft.visual.long_cut_max_sec <= 5.2
                    ? "ultra_fast"
                    : draft.visual.long_cut_max_sec <= 7.5
                      ? "fast"
                      : draft.visual.long_cut_max_sec <= 10.5
                        ? "balanced"
                        : "relaxed");
                const active = inferredPreset === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...draft,
                        visual: {
                          ...draft.visual,
                          visual_pace_preset: opt.id,
                          short_cut_min_sec: opt.shortMin,
                          short_cut_max_sec: opt.shortMax,
                          long_cut_min_sec: opt.longMin,
                          long_cut_max_sec: opt.longMax,
                        },
                      })
                    }
                    className="studio-card flex flex-col items-start gap-0.5 p-2.5 text-left transition"
                    style={{
                      borderWidth: active ? "2px" : "1px",
                      borderColor: active ? "var(--accent)" : "var(--border-subtle)",
                      backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {opt.label}
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.dynamic_narrative_pacing ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, dynamic_narrative_pacing: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Ritmo narrativo dinámico (sin efecto PowerPoint)</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Alterna cortes rápidos (1.2–3s) en datos/modelos con planos largos en reflexiones.
                  </span>
                </span>
              </label>
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.enable_screen_verification_audit ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, enable_screen_verification_audit: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Doble auditoría visual subtítulo↔pantalla</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Verifica fotogramas reales contra lo hablado y autocorrige desajustes o anacronismos.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {/* Pro editing style, OpenRouter living backgrounds, dual compositions & end-phrase callouts */}
          <fieldset className="studio-card-subtle space-y-2.5 p-4">
            <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
              Estilo de edición profesional y composiciones
            </legend>
            <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
              Por defecto usa el modo <strong>Automático</strong>, que adapta el acabado visual al tono de cada vídeo (documental, editorial o retención dinámica).
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {PRO_EDITING_STYLE_OPTIONS.map((opt) => {
                const curStyle: ProEditingStyle = draft.visual.pro_editing_style || "auto";
                const active = curStyle === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      onChange({
                        ...draft,
                        visual: { ...draft.visual, pro_editing_style: opt.id },
                      })
                    }
                    className="studio-card flex flex-col items-start gap-0.5 p-2.5 text-left transition"
                    style={{
                      borderWidth: active ? "2px" : "1px",
                      borderColor: active ? "var(--accent)" : "var(--border-subtle)",
                      backgroundColor: active ? "var(--accent-soft)" : "var(--bg-surface)",
                    }}
                  >
                    <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {opt.label}
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.enable_living_backgrounds ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, enable_living_backgrounds: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Fondos vivos temáticos (OpenRouter)</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Genera fondos atmosféricos acordes al vídeo y enmarca fotos para evitar recortes.
                  </span>
                </span>
              </label>
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.enable_dual_compositions ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, enable_dual_compositions: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Composiciones dobles (2 imágenes / split-screen)</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Muestra dos imágenes en paralelo al comparar modelos, datos o perspectivas.
                  </span>
                </span>
              </label>
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.enable_end_phrase_callouts ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, enable_end_phrase_callouts: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Fichas de datos precisas al final de frase</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Destaca puntualmente cifras y años literales del audio sin saturar la pantalla.
                  </span>
                </span>
              </label>
              <label className="studio-card-subtle flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="checkbox"
                  checked={draft.visual.enable_cinematic_grain ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, enable_cinematic_grain: e.target.checked },
                    })
                  }
                  className="mt-0.5"
                />
                <span className="text-[12px]">
                  <strong style={{ color: "var(--ink-primary)" }}>Acabado cinematográfico sutil (grano y viñeta)</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Unifica texturas de archivo y stock manteniendo subtítulos 100% nítidos.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {/* Media providers & forbidden stock words */}
          <fieldset className="studio-card-subtle space-y-2.5 p-4">
            <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
              Fuentes de vídeo e imagen permitidas
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ALL_MEDIA_PROVIDERS.map((prov) => {
                const currentProvs: MediaProviderId[] =
                  draft.visual.allowed_media_providers && draft.visual.allowed_media_providers.length > 0
                    ? draft.visual.allowed_media_providers
                    : ALL_MEDIA_PROVIDERS.map((p) => p.id);
                const checked = currentProvs.includes(prov.id);
                return (
                  <label
                    key={prov.id}
                    className="studio-card flex cursor-pointer items-start gap-2.5 p-2.5"
                    style={{ borderColor: checked ? "var(--ok)" : "var(--border-subtle)" }}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        let next = e.target.checked
                          ? [...currentProvs, prov.id]
                          : currentProvs.filter((x) => x !== prov.id);
                        if (next.length === 0) next = ["custom_images"];
                        onChange({
                          ...draft,
                          visual: {
                            ...draft.visual,
                            allowed_media_providers: next,
                            enable_public_domain_archives:
                              next.includes("wikimedia_commons") || next.includes("internet_archive"),
                          },
                        });
                      }}
                      className="mt-0.5 h-4 w-4"
                    />
                    <div>
                      <div className="font-semibold" style={{ color: "var(--ink-primary)" }}>{prov.label}</div>
                      <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>{prov.licenseBadge} · {prov.desc}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          </fieldset>

          <details className="studio-card-subtle p-4 text-xs">
            <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
              Opciones avanzadas para carpeta propia (relleno cuando falta una foto)
            </summary>
            <div className="mt-3 space-y-2.5">
              <p className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                Decide qué hace la IA cuando en «Mi carpeta de fotos» o «Manual + Carpeta» un tramo del audio no tiene ninguna imagen coincidente:
              </p>
              <label className="studio-card flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="radio"
                  name="adv-folder-fallback"
                  checked={(draft.visual.folder_missing_fallback || "reuse_folder") === "reuse_folder"}
                  onChange={() =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, folder_missing_fallback: "reuse_folder" },
                    })
                  }
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    Reutilizar otra foto general de mi misma carpeta (Por defecto)
                  </div>
                  <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Nunca mezcla imágenes externas; rota fotos generales de tu carpeta sin repetir planos seguidos.
                  </div>
                </div>
              </label>
              <label className="studio-card flex cursor-pointer items-start gap-2.5 p-2.5">
                <input
                  type="radio"
                  name="adv-folder-fallback"
                  checked={draft.visual.folder_missing_fallback === "contextual_stock"}
                  onChange={() =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, folder_missing_fallback: "contextual_stock" },
                    })
                  }
                  className="mt-0.5"
                />
                <div>
                  <div className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    Completar huecos sin foto con Stock verificado por IA (coherente con época y audio)
                  </div>
                  <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Usa tus fotos donde encajen y solo busca stock neutro verificado visualmente para los huecos restantes sin conflicto con la época.
                  </div>
                </div>
              </label>
            </div>
          </details>

          <div className="space-y-2">
            <label htmlFor="adv-bad-stock" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
              Términos excluidos en búsquedas de stock
            </label>
            <div className="flex gap-2">
              <input
                id="adv-bad-stock"
                type="text"
                value={newBadStock}
                onChange={(e) => setNewBadStock(e.target.value)}
                placeholder="Ej. cartoon, watermark"
                className="studio-input flex-1 px-3 py-1.5"
              />
              <button
                type="button"
                onClick={() => {
                  if (!newBadStock.trim()) return;
                  onChange({
                    ...draft,
                    visual: {
                      ...draft.visual,
                      forbidden_stock_keywords: [...draft.visual.forbidden_stock_keywords, newBadStock.trim()],
                    },
                  });
                  setNewBadStock("");
                }}
                className="studio-btn-secondary px-3 py-1.5"
              >
                Añadir
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {draft.visual.forbidden_stock_keywords.map((kw, i) => (
                <span
                  key={kw + i}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5"
                  style={{ backgroundColor: "var(--bg-subtle)", color: "var(--ink-primary)" }}
                >
                  {kw}
                  <button
                    type="button"
                    aria-label={`Quitar ${kw}`}
                    onClick={() =>
                      onChange({
                        ...draft,
                        visual: {
                          ...draft.visual,
                          forbidden_stock_keywords: draft.visual.forbidden_stock_keywords.filter((_, idx) => idx !== i),
                        },
                      })
                    }
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
