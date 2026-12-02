import { useEffect, useState } from "react";
import { Music, ShieldAlert, Trash2, Type, Volume2, X } from "lucide-react";
import { api } from "../api/client";
import { SubtitlePreview } from "./SubtitlePreview";
import {
  ALL_MEDIA_PROVIDERS,
  INTRO_HOOK_TEMPLATES,
  PRO_EDITING_STYLE_OPTIONS,
  VISUAL_PACE_OPTIONS,
  type AspectRatio,
  type ContentAspectMode,
  type FontItem,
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

  const visualMode = draft.image_source_mode || "stock_auto";
  const showStockSettings = visualMode === "stock_auto" || visualMode === "mixed";
  const showFolderFallback = visualMode === "my_folder";

  const tabs: [AdvTab, string][] = isContentCreation
    ? [
        ["subtitles", "Subtítulos"],
        ["audio", "Audio y censura"],
        ["images", "Estilo y stock"],
      ]
    : [
        ["durations", "Ritmo y duración"],
        ["subtitles", "Subtítulos"],
        ["curtains", "Cortinillas y voz IA"],
        ["audio", "Audio y censura"],
        ["images", "Estilo y stock"],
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

          <div className="space-y-3 border-t pt-4 lg:col-span-2" style={{ borderColor: "var(--border-subtle)" }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Ritmo visual de escenas y fotografía
                </h3>
                <p className="text-xs" style={{ color: "var(--ink-secondary)" }}>
                  Elige la cadencia general; el corte siempre respeta el final natural de cada frase.
                </p>
              </div>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium" style={{ color: "var(--ink-primary)" }}>
                <input
                  type="checkbox"
                  checked={draft.visual.dynamic_narrative_pacing ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, dynamic_narrative_pacing: e.target.checked },
                    })
                  }
                  className="h-4 w-4"
                />
                Ritmo narrativo dinámico
              </label>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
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
                    className="studio-card flex flex-col items-start gap-0.5 p-2.5 text-left text-xs transition"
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

            <details className="studio-card-subtle p-3.5 text-xs">
              <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
                Ajuste fino de tiempos y cortes (segundos exactos)
              </summary>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                    Cambio de plano Shorts (mín / máx seg)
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
                    Cambio de plano Largos (mín / máx seg)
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
            </details>
          </div>
        </div>
      </div>

      {/* 2. Subtítulos */}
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

            {draft.subtitles.enabled === false ? (
              <div className="studio-card-subtle p-4 text-xs" style={{ color: "var(--ink-secondary)" }}>
                Los subtítulos quemados están desactivados para este proyecto. El archivo <code>.srt</code> igualmente se genera como respaldo.
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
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
                  <div className="flex items-end">
                    <label className="studio-btn-secondary inline-flex w-full cursor-pointer items-center justify-center gap-1.5 px-3 py-2 font-semibold">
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
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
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
                </div>

                <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <label htmlFor="adv-s-size" className="block font-semibold tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                      Tamaño Short ({draft.subtitles.font_size_short}px)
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
                      className="mt-2 w-full"
                    />
                  </div>
                  <div>
                    <label htmlFor="adv-s-size-long" className="block font-semibold tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                      Tamaño Horizontal / Largo ({draft.subtitles.font_size_long}px)
                    </label>
                    <input
                      id="adv-s-size-long"
                      type="range"
                      min={32}
                      max={80}
                      value={draft.subtitles.font_size_long}
                      onChange={(e) =>
                        onChange({ ...draft, subtitles: { ...draft.subtitles, font_size_long: Number(e.target.value) } })
                      }
                      className="mt-2 w-full"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-4 text-xs font-medium" style={{ color: "var(--ink-secondary)" }}>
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

                  {(draft.subtitles.visual_hook_enabled ?? true) && (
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
                  )}
                </fieldset>

                <details className="studio-card-subtle p-3.5 text-xs">
                  <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
                    Ajuste fino de subtítulos, caja, sombras y colores por hablante
                  </summary>
                  <div className="mt-3 space-y-3">
                    <div className="flex flex-wrap gap-4 font-medium" style={{ color: "var(--ink-secondary)" }}>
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
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Grosor contorno ({draft.subtitles.outline_width})
                        <input
                          type="number"
                          min={0}
                          max={12}
                          value={draft.subtitles.outline_width}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, outline_width: Number(e.target.value) } })
                          }
                          className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Sombra ({draft.subtitles.shadow_depth})
                        <input
                          type="number"
                          min={0}
                          max={10}
                          value={draft.subtitles.shadow_depth}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, shadow_depth: Number(e.target.value) } })
                          }
                          className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Color caja
                        <input
                          type="color"
                          value={draft.subtitles.box_color}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, box_color: e.target.value } })
                          }
                          className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Opacidad caja ({draft.subtitles.box_opacity})
                        <input
                          type="number"
                          step="0.05"
                          min={0.1}
                          max={1}
                          value={draft.subtitles.box_opacity}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, box_opacity: Number(e.target.value) } })
                          }
                          className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Prefijo de gancho
                        <input
                          type="text"
                          value={draft.subtitles.hook_prefix_text || ""}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, hook_prefix_text: e.target.value } })
                          }
                          placeholder="Opcional"
                          className="studio-input mt-1 w-full px-2.5 py-1.5"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Texto CTA final (subtítulo)
                        <input
                          type="text"
                          value={draft.subtitles.cta_text || ""}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, cta_text: e.target.value } })
                          }
                          placeholder="Escucha el episodio completo..."
                          className="studio-input mt-1 w-full px-2.5 py-1.5"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Fondo hook
                        <input
                          type="color"
                          value={draft.subtitles.visual_hook_bg_color || "#0B0F1A"}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, visual_hook_bg_color: e.target.value } })
                          }
                          className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Texto hook
                        <input
                          type="color"
                          value={draft.subtitles.visual_hook_text_color || "#FFFFFF"}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, visual_hook_text_color: e.target.value } })
                          }
                          className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Acento hook
                        <input
                          type="color"
                          value={draft.subtitles.visual_hook_accent_color || "#FFD400"}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, visual_hook_accent_color: e.target.value } })
                          }
                          className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                        />
                      </label>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Opacidad hook
                        <input
                          type="number"
                          step="0.05"
                          min={0.1}
                          max={1}
                          value={draft.subtitles.visual_hook_bg_opacity ?? 0.72}
                          onChange={(e) =>
                            onChange({ ...draft, subtitles: { ...draft.subtitles, visual_hook_bg_opacity: Number(e.target.value) } })
                          }
                          className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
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
                </details>
              </>
            )}
          </div>

          {draft.subtitles.enabled !== false && (
            <div className="lg:col-span-5">
              <SubtitlePreview
                profileId={draft.id || "ejemplo_podcast"}
                subtitles={draft.subtitles}
                visualTone={draft.visual.visual_tone}
              />
            </div>
          )}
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
                <span
                  className="rounded px-2 py-0.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: (ic.mode || (ic.enabled ? "auto_if_needed" : "off")) !== "off" ? "var(--accent-soft)" : "var(--bg-subtle)",
                    color: (ic.mode || (ic.enabled ? "auto_if_needed" : "off")) !== "off" ? "var(--accent)" : "var(--ink-muted)",
                  }}
                >
                  {(ic.mode || (ic.enabled ? "auto_if_needed" : "off")) === "off" ? "Desactivada" : "Activa"}
                </span>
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

              {(ic.mode || (ic.enabled ? "auto_if_needed" : "off")) !== "off" && (
                <>
                  <div className="space-y-2 pt-1">
                    <span className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Modalidad de presentación (qué ve y escucha el espectador)
                    </span>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {(
                        [
                          ["tts_curtain", "Con voz IA mejorada", "Frase periodística + voz TTS previa al clip"],
                          ["visual_banner_no_voice", "Rótulo visual SIN voz IA", "La voz real empieza en t=0.0 con cabecera arriba"],
                          ["visual_card_silent", "Tarjeta visual sin voz (2s)", "Cortinilla gráfica breve + SFX suave sin voz IA"],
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
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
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

                  <details className="studio-card-subtle p-3">
                    <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
                      Ajuste fino de cortinilla inicial (colores, tiempos y formato)
                    </summary>
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                      </div>

                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Color fondo
                          <input
                            type="color"
                            value={ic.bg_primary_color}
                            onChange={(e) => updateIntro({ bg_primary_color: e.target.value })}
                            className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                          />
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Color texto
                          <input
                            type="color"
                            value={ic.text_color}
                            onChange={(e) => updateIntro({ text_color: e.target.value })}
                            className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                          />
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Mín / Máx (s)
                          <div className="mt-1 flex gap-1">
                            <input
                              type="number"
                              step="0.2"
                              min={1}
                              value={ic.min_sec}
                              onChange={(e) => updateIntro({ min_sec: Number(e.target.value) })}
                              className="studio-input w-full px-1.5 py-1 tabular-nums"
                            />
                            <input
                              type="number"
                              step="0.2"
                              max={12}
                              value={ic.max_sec}
                              onChange={(e) => updateIntro({ max_sec: Number(e.target.value) })}
                              className="studio-input w-full px-1.5 py-1 tabular-nums"
                            />
                          </div>
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Rótulo (seg)
                          <input
                            id="adv-ic-banner-dur"
                            type="number"
                            min={2.5}
                            max={8.0}
                            step={0.5}
                            value={ic.banner_duration_sec ?? 4.5}
                            onChange={(e) => updateIntro({ banner_duration_sec: Number(e.target.value) })}
                            className="studio-input mt-1 w-full px-2 py-1 tabular-nums"
                          />
                        </label>
                      </div>

                      <div>
                        <label htmlFor="adv-ic-custom-prompt" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Instrucción personalizada del gancho IA
                        </label>
                        <input
                          id="adv-ic-custom-prompt"
                          type="text"
                          value={ic.custom_hook_prompt || ""}
                          onChange={(e) => updateIntro({ custom_hook_prompt: e.target.value })}
                          placeholder="Opcional: tono o enfoque específico para redactar el hook..."
                          className="studio-input mt-1 w-full px-2.5 py-1.5"
                        />
                      </div>

                      <div className="flex flex-wrap gap-4" style={{ color: "var(--ink-secondary)" }}>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={ic.apply_to_shorts} onChange={(e) => updateIntro({ apply_to_shorts: e.target.checked })} />
                          Shorts
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={ic.apply_to_medium} onChange={(e) => updateIntro({ apply_to_medium: e.target.checked })} />
                          Medios
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={ic.apply_to_long} onChange={(e) => updateIntro({ apply_to_long: e.target.checked })} />
                          Largos
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={ic.transition_sfx} onChange={(e) => updateIntro({ transition_sfx: e.target.checked })} />
                          Sonido transición (SFX)
                        </label>
                      </div>
                    </div>
                  </details>
                </>
              )}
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

              {oc.enabled && (
                <>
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

                  <details className="studio-card-subtle p-3">
                    <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
                      Ajuste fino de cierre final (textos, colores y formatos)
                    </summary>
                    <div className="mt-3 space-y-3">
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Nombre del canal en cierre
                          <input
                            type="text"
                            value={oc.channel_name_text || ""}
                            onChange={(e) => updateOutro({ channel_name_text: e.target.value })}
                            placeholder={draft.podcast_name}
                            className="studio-input mt-1 w-full px-2.5 py-1.5"
                          />
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Texto CTA plataformas
                          <input
                            type="text"
                            value={oc.platform_cta_text || ""}
                            onChange={(e) => updateOutro({ platform_cta_text: e.target.value })}
                            placeholder="Escúchalo en Spotify e iVoox"
                            className="studio-input mt-1 w-full px-2.5 py-1.5"
                          />
                        </label>
                      </div>
                      <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Texto locutado por voz IA (opcional)
                        <input
                          type="text"
                          value={oc.tts_text || ""}
                          onChange={(e) => updateOutro({ tts_text: e.target.value })}
                          placeholder="Auto según podcast"
                          className="studio-input mt-1 w-full px-2.5 py-1.5"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Color fondo
                          <input
                            type="color"
                            value={oc.bg_primary_color}
                            onChange={(e) => updateOutro({ bg_primary_color: e.target.value })}
                            className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                          />
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Color acento
                          <input
                            type="color"
                            value={oc.accent_color}
                            onChange={(e) => updateOutro({ accent_color: e.target.value })}
                            className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                          />
                        </label>
                        <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                          Color texto
                          <input
                            type="color"
                            value={oc.text_color}
                            onChange={(e) => updateOutro({ text_color: e.target.value })}
                            className="studio-input mt-1 h-8 w-full cursor-pointer p-0.5"
                          />
                        </label>
                      </div>
                      <div className="flex flex-wrap gap-4" style={{ color: "var(--ink-secondary)" }}>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={oc.apply_to_shorts} onChange={(e) => updateOutro({ apply_to_shorts: e.target.checked })} />
                          Shorts
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={oc.apply_to_medium} onChange={(e) => updateOutro({ apply_to_medium: e.target.checked })} />
                          Medios
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input type="checkbox" checked={oc.apply_to_long} onChange={(e) => updateOutro({ apply_to_long: e.target.checked })} />
                          Largos
                        </label>
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={oc.use_profile_outro_cta_logo ?? true}
                            onChange={(e) => updateOutro({ use_profile_outro_cta_logo: e.target.checked })}
                          />
                          Mostrar logo CTA
                        </label>
                      </div>
                    </div>
                  </details>
                </>
              )}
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

              {Boolean(draft.audio.bg_music_enabled ?? Boolean(draft.audio.bg_music_filename)) && (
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
              )}
            </div>
          </div>

          <div className="space-y-4 text-xs">
            <div className="space-y-3">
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
              <div className="studio-card-subtle flex min-h-20 flex-wrap content-start gap-2 p-3">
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

            <details className="studio-card-subtle p-3.5 text-xs">
              <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
                Ajuste fino de silencios y masterización (LUFS / crossfade)
              </summary>
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="adv-sil-db" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Umbral silencio (dB)
                  </label>
                  <input
                    id="adv-sil-db"
                    type="number"
                    value={draft.audio.silence_threshold_db}
                    onChange={(e) =>
                      onChange({ ...draft, audio: { ...draft.audio, silence_threshold_db: Number(e.target.value) } })
                    }
                    className="studio-input mt-1 w-full px-2.5 py-1.5 tabular-nums"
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
                    className="studio-input mt-1 w-full px-2.5 py-1.5 tabular-nums"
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
                    className="studio-input mt-1 w-full px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="adv-lufs" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Sonoridad (LUFS)
                  </label>
                  <input
                    id="adv-lufs"
                    type="number"
                    step="1"
                    min={-24}
                    max={-8}
                    value={draft.audio.target_lufs}
                    onChange={(e) =>
                      onChange({ ...draft, audio: { ...draft.audio, target_lufs: Number(e.target.value) } })
                    }
                    className="studio-input mt-1 w-full px-2.5 py-1.5 tabular-nums"
                  />
                </div>
                <div>
                  <label htmlFor="adv-xfade-ms" className="font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Crossfade cortes (ms)
                  </label>
                  <input
                    id="adv-xfade-ms"
                    type="number"
                    step="5"
                    min={0}
                    max={120}
                    value={draft.audio.crossfade_ms}
                    onChange={(e) =>
                      onChange({ ...draft, audio: { ...draft.audio, crossfade_ms: Number(e.target.value) } })
                    }
                    className="studio-input mt-1 w-full px-2.5 py-1.5 tabular-nums"
                  />
                </div>
              </div>
            </details>
          </div>
        </div>
      </div>

      {/* 5. Estilo visual y stock */}
      <div role="tabpanel" aria-labelledby="adv-tab-images" hidden={tab !== "images"}>
        <div className="space-y-5 p-5 text-xs">
          <div className="studio-card-subtle flex flex-wrap items-center justify-between gap-2 p-3.5">
            <div>
              <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
                Fotos propias e imágenes IA del proyecto ({draft.custom_images.length})
              </div>
              <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                Sube carpetas, gestiona tus fotos y genera imágenes de apoyo directamente desde la pestaña <strong>«Mis imágenes»</strong> del proyecto.
              </div>
            </div>
          </div>

          {isContentCreation && (
            <fieldset className="studio-card-subtle space-y-2.5 p-4">
              <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
                Velocidad de cambio de escena y fotografía
              </legend>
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
              <label className="mt-2 flex cursor-pointer items-center gap-2 font-medium" style={{ color: "var(--ink-primary)" }}>
                <input
                  type="checkbox"
                  checked={draft.visual.dynamic_narrative_pacing ?? true}
                  onChange={(e) =>
                    onChange({
                      ...draft,
                      visual: { ...draft.visual, dynamic_narrative_pacing: e.target.checked },
                    })
                  }
                  className="h-4 w-4"
                />
                Ritmo narrativo dinámico (alterna datos y reflexiones sin cortar frases a medias)
              </label>
            </fieldset>
          )}

          {/* Pro editing style, tone, living backgrounds, dual compositions & end-phrase callouts */}
          <fieldset className="studio-card-subtle space-y-3 p-4">
            <legend className="px-1 font-bold" style={{ color: "var(--ink-primary)" }}>
              Estilo de edición profesional y tono visual
            </legend>
            <div>
              <label htmlFor="adv-v-tone" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                Tono visual del montaje (guía búsquedas, fondos y fotografía)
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
                  <strong style={{ color: "var(--ink-primary)" }}>Composiciones dobles (split-screen)</strong>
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
                  <strong style={{ color: "var(--ink-primary)" }}>Fichas de datos al final de frase</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Destaca cifras y años literales del audio sin saturar la pantalla.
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
                  <strong style={{ color: "var(--ink-primary)" }}>Acabado cinematográfico sutil</strong>
                  <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Unifica texturas de archivo y stock manteniendo subtítulos nítidos.
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {showStockSettings && (
            <>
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
            </>
          )}

          {showFolderFallback && (
            <div className="studio-card-subtle space-y-2.5 p-4 text-xs">
              <div className="font-bold" style={{ color: "var(--ink-primary)" }}>
                Cuando falta una foto en «Solo Mi Carpeta»
              </div>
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
                    Completar huecos sin foto con Stock verificado por IA
                  </div>
                  <div className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                    Usa tus fotos donde encajen y solo busca stock neutro verificado para los huecos restantes.
                  </div>
                </div>
              </label>
            </div>
          )}

          <details className="studio-card-subtle p-4 text-xs">
            <summary className="cursor-pointer font-bold" style={{ color: "var(--ink-primary)" }}>
              Ajuste fino de transiciones, verificación IA{isContentCreation ? " y tiempos" : ""}
            </summary>
            <div className="mt-3 space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="studio-card flex cursor-pointer items-start gap-2.5 p-2.5">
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
                    <strong style={{ color: "var(--ink-primary)" }}>Auditoría visual subtítulo↔pantalla</strong>
                    <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      Verifica fotogramas contra el subtítulo sin borrar nunca tus fotos propias.
                    </span>
                  </span>
                </label>
                <label className="studio-card flex cursor-pointer items-start gap-2.5 p-2.5">
                  <input
                    type="checkbox"
                    checked={draft.visual.enable_vlm_stock_check ?? true}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        visual: { ...draft.visual, enable_vlm_stock_check: e.target.checked },
                      })
                    }
                    className="mt-0.5"
                  />
                  <span className="text-[12px]">
                    <strong style={{ color: "var(--ink-primary)" }}>Filtro VLM en candidatos de stock</strong>
                    <span className="block text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                      Descarta vídeos de stock con personas, vehículos o anacronismos.
                    </span>
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center gap-2 font-semibold" style={{ color: "var(--ink-primary)" }}>
                  <input
                    type="checkbox"
                    checked={draft.visual.enable_smooth_transitions ?? true}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        visual: { ...draft.visual, enable_smooth_transitions: e.target.checked },
                      })
                    }
                    className="h-4 w-4"
                  />
                  Transiciones suaves entre planos (crossfade)
                </label>
                <label className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                  Duración transición ({(draft.visual.transition_sec ?? 0.25).toFixed(2)}s)
                  <input
                    type="range"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    value={draft.visual.transition_sec ?? 0.25}
                    onChange={(e) =>
                      onChange({
                        ...draft,
                        visual: { ...draft.visual, transition_sec: Number(e.target.value) },
                      })
                    }
                    className="mt-1 block w-full"
                  />
                </label>
              </div>

              {isContentCreation && (
                <div className="grid grid-cols-1 gap-3 border-t pt-3 sm:grid-cols-2" style={{ borderColor: "var(--border-subtle)" }}>
                  <div>
                    <span className="font-semibold" style={{ color: "var(--ink-primary)" }}>
                      Cambio plano Shorts (mín / máx seg)
                    </span>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        aria-label="Mínimo ritmo Short contenido"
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
                        aria-label="Máximo ritmo Short contenido"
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
                      Cambio plano Largos (mín / máx seg)
                    </span>
                    <div className="mt-1.5 flex gap-2">
                      <input
                        aria-label="Mínimo ritmo Largo contenido"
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
                        aria-label="Máximo ritmo Largo contenido"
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
              )}
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
