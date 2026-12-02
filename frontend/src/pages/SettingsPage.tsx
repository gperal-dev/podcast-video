import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Eye, EyeOff, Folder, FolderOpen, RefreshCw, RotateCcw, Save, Trash2 } from "lucide-react";
import { api } from "../api/client";
import type { AppSettings, BudgetPeriod, CurrencyCode, DeletedProjectArchive, FontItem, SystemStatus, ThemeMode } from "../types";

type SettingsTab = "interface" | "apis" | "hardware" | "doctor" | "restore";

interface SettingsPageProps {
  theme: ThemeMode;
  onThemeChange: (t: ThemeMode) => void;
  currency: CurrencyCode;
  onCurrencyChange: (c: CurrencyCode) => void;
  systemStatus: SystemStatus | null;
  onProfilesRefresh?: () => void;
  onAnnounce: (msg: string) => void;
}

export function SettingsPage({
  currency,
  onCurrencyChange,
  systemStatus,
  onProfilesRefresh,
  onAnnounce,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>("interface");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [fonts, setFonts] = useState<FontItem[]>([]);
  const [deletedProjects, setDeletedProjects] = useState<DeletedProjectArchive[]>([]);
  const [saving, setSaving] = useState(false);

  const [openrouterKey, setOpenrouterKey] = useState("");
  const [pexelsKey, setPexelsKey] = useState("");
  const [pixabayKey, setPixabayKey] = useState("");
  const [showOrKey, setShowOrKey] = useState(false);

  const [doctorLoading, setDoctorLoading] = useState(false);
  const [doctorResult, setDoctorResult] = useState<Record<string, unknown> | null>(null);
  const [apiCheckLoading, setApiCheckLoading] = useState(false);
  const [apiStatus, setApiStatus] = useState<{
    checked: boolean;
    allOk: boolean;
    failed: string[];
    openrouter?: boolean;
    pexels?: boolean;
    pixabay?: boolean;
  } | null>(null);

  useEffect(() => {
    api.getSettings().then(setSettings).catch(() => {});
    api.listFonts().then(setFonts).catch(() => {});
    api.listDeletedProfiles().then(setDeletedProjects).catch(() => {});
  }, []);

  const autoSavePatch = async (patch: Record<string, unknown>, msg = "Guardado automáticamente.") => {
    try {
      const updated = await api.updateSettings(patch);
      setSettings(updated);
      onAnnounce(msg);
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error guardando ajuste.");
    }
  };

  const saveHardwareSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await api.updateSettings({
        whisper_draft_model: settings.whisper_draft_model,
        whisper_precision_model: settings.whisper_precision_model,
        whisper_device: settings.whisper_device,
        whisper_compute_type: settings.whisper_compute_type,
        ffmpeg_threads: settings.ffmpeg_threads,
        max_concurrent_jobs: settings.max_concurrent_jobs,
      });
      setSettings(updated);
      onAnnounce("Ajustes de hardware y cola guardados.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "No se pudieron guardar los ajustes.");
    } finally {
      setSaving(false);
    }
  };

  const checkApis = async () => {
    setApiCheckLoading(true);
    try {
      const res = await api.runDoctor(true);
      const apis = (res.apis || {}) as Record<string, { ok?: boolean; configured?: boolean }>;
      const orOk = Boolean(apis.openrouter?.ok);
      const pxOk = Boolean(apis.pexels?.ok);
      const pbOk = Boolean(apis.pixabay?.ok);
      const failed: string[] = [];
      if (!orOk) failed.push("OpenRouter");
      if (!pxOk) failed.push("Pexels");
      if (!pbOk) failed.push("Pixabay");
      setApiStatus({
        checked: true,
        allOk: failed.length === 0,
        failed,
        openrouter: orOk,
        pexels: pxOk,
        pixabay: pbOk,
      });
      onAnnounce("Comprobación de APIs completada.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error comprobando APIs.");
    } finally {
      setApiCheckLoading(false);
    }
  };

  const runDoctor = async () => {
    setDoctorLoading(true);
    try {
      const res = await api.runDoctor(true);
      setDoctorResult(res);
      onAnnounce("Diagnóstico completado.");
    } catch (err) {
      onAnnounce(err instanceof Error ? err.message : "Error ejecutando diagnóstico.");
    } finally {
      setDoctorLoading(false);
    }
  };

  const tabs: [SettingsTab, string][] = [
    ["interface", "Moneda y presupuesto"],
    ["apis", "APIs y modelos IA"],
    ["hardware", "Hardware y cola"],
    ["doctor", "Diagnóstico y carpetas"],
    ["restore", `Restaurar proyectos (${deletedProjects.length})`],
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--ink-primary)" }}>
            Ajustes
          </h1>
          <p className="mt-0.5 text-sm" style={{ color: "var(--ink-secondary)" }}>
            Los cambios en presupuesto, claves y modelos se guardan automáticamente.
          </p>
        </div>
      </div>

      <div className="studio-card overflow-hidden">
        <div role="tablist" aria-label="Categorías de ajustes" className="px-5">
          {tabs.map(([id, label], idx) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`set-tab-${id}`}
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
                  document.getElementById(`set-tab-${nextId}`)?.focus();
                }
              }}
              className="px-4 py-3.5 text-sm whitespace-nowrap transition"
            >
              {label}
            </button>
          ))}
        </div>

        {/* Tab 1: Currency & Budget */}
        <div role="tabpanel" aria-labelledby="set-tab-interface" hidden={tab !== "interface"}>
          <div className="p-6">
            {settings && (
              <div className="max-w-2xl space-y-4 text-xs">
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Moneda y presupuesto
                </h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <label htmlFor="set-currency" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Moneda preferida
                    </label>
                    <select
                      id="set-currency"
                      value={currency}
                      onChange={(e) => {
                        const c = e.target.value as CurrencyCode;
                        onCurrencyChange(c);
                        autoSavePatch({ default_currency: c });
                      }}
                      className="studio-input mt-1 w-full px-3 py-2 text-sm"
                    >
                      <option value="EUR">EUR (€)</option>
                      <option value="USD">USD ($)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-budget-period" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Tipo de presupuesto
                    </label>
                    <select
                      id="set-budget-period"
                      value={settings.budget_period || "monthly"}
                      onChange={(e) => {
                        const bp = e.target.value as BudgetPeriod;
                        setSettings({ ...settings, budget_period: bp });
                        autoSavePatch({ budget_period: bp });
                      }}
                      className="studio-input mt-1 w-full px-3 py-2 text-sm"
                    >
                      <option value="daily">Diario</option>
                      <option value="monthly">Mensual (30d)</option>
                      <option value="yearly">Anual</option>
                      <option value="fixed">Fijo total</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-budget" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Límite (€)
                    </label>
                    <input
                      id="set-budget"
                      type="number"
                      min={0.01}
                      step={0.5}
                      value={settings.monthly_budget_eur}
                      onChange={(e) =>
                        setSettings({ ...settings, monthly_budget_eur: Number(e.target.value) })
                      }
                      onBlur={(e) => autoSavePatch({ monthly_budget_eur: Math.max(0.01, Number(e.target.value) || 25) })}
                      className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                  <div>
                    <label htmlFor="set-fx" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Cambio USD → EUR
                    </label>
                    <input
                      id="set-fx"
                      type="number"
                      min={0.1}
                      step={0.01}
                      value={settings.usd_to_eur_rate}
                      onChange={(e) =>
                        setSettings({ ...settings, usd_to_eur_rate: Number(e.target.value) })
                      }
                      onBlur={(e) => autoSavePatch({ usd_to_eur_rate: Math.max(0.1, Number(e.target.value) || 0.92) })}
                      className="studio-input mt-1 w-full px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Tab 2: APIs & AI Models */}
        <div role="tabpanel" aria-labelledby="set-tab-apis" hidden={tab !== "apis"}>
          {settings && (
            <div className="grid grid-cols-1 gap-6 p-6 text-xs md:grid-cols-2">
              <div className="space-y-4">
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Claves de servicio (.env)
                </h2>
                <div>
                  <label htmlFor="set-or-key" className="flex items-center justify-between font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    <span>OpenRouter API Key</span>
                    <span className="font-mono">
                      {settings.openrouter_configured ? `Configurada (${settings.openrouter_api_key_masked})` : "Falta"}
                    </span>
                  </label>
                  <div className="mt-1 flex gap-2">
                    <input
                      id="set-or-key"
                      type={showOrKey ? "text" : "password"}
                      value={openrouterKey}
                      onChange={(e) => setOpenrouterKey(e.target.value)}
                      onBlur={() => {
                        if (openrouterKey.trim()) {
                          autoSavePatch({ openrouter_api_key: openrouterKey.trim() }, "Clave OpenRouter guardada.");
                          setOpenrouterKey("");
                        }
                      }}
                      placeholder="Introduce una nueva clave solo si quieres sustituirla"
                      className="studio-input flex-1 px-3 py-2 font-mono text-xs"
                      style={
                        apiStatus?.checked
                          ? {
                              borderColor: apiStatus.openrouter ? "var(--ok)" : "var(--danger)",
                              backgroundColor: apiStatus.openrouter ? "var(--ok-soft)" : "var(--danger-soft)",
                            }
                          : undefined
                      }
                    />
                    <button
                      type="button"
                      aria-pressed={showOrKey}
                      aria-label={showOrKey ? "Ocultar clave OpenRouter" : "Mostrar clave OpenRouter"}
                      onClick={() => setShowOrKey((s) => !s)}
                      className="studio-btn-secondary px-3"
                    >
                      {showOrKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label htmlFor="set-px-key" className="flex items-center justify-between font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    <span>Pexels API Key</span>
                    <span className="font-mono">
                      {settings.pexels_configured ? `Configurada (${settings.pexels_api_key_masked})` : "Opcional"}
                    </span>
                  </label>
                  <input
                    id="set-px-key"
                    type="password"
                    value={pexelsKey}
                    onChange={(e) => setPexelsKey(e.target.value)}
                    onBlur={() => {
                      if (pexelsKey.trim()) {
                        autoSavePatch({ pexels_api_key: pexelsKey.trim() }, "Clave Pexels guardada.");
                        setPexelsKey("");
                      }
                    }}
                    placeholder="Dejar vacío para conservar la actual"
                    className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                    style={
                      apiStatus?.checked
                        ? {
                            borderColor: apiStatus.pexels ? "var(--ok)" : "var(--danger)",
                            backgroundColor: apiStatus.pexels ? "var(--ok-soft)" : "var(--danger-soft)",
                          }
                        : undefined
                    }
                  />
                </div>

                <div>
                  <label htmlFor="set-pb-key" className="flex items-center justify-between font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    <span>Pixabay API Key</span>
                    <span className="font-mono">
                      {settings.pixabay_configured ? `Configurada (${settings.pixabay_api_key_masked})` : "Opcional"}
                    </span>
                  </label>
                  <input
                    id="set-pb-key"
                    type="password"
                    value={pixabayKey}
                    onChange={(e) => setPixabayKey(e.target.value)}
                    onBlur={() => {
                      if (pixabayKey.trim()) {
                        autoSavePatch({ pixabay_api_key: pixabayKey.trim() }, "Clave Pixabay guardada.");
                        setPixabayKey("");
                      }
                    }}
                    placeholder="Dejar vacío para conservar la actual"
                    className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                    style={
                      apiStatus?.checked
                        ? {
                            borderColor: apiStatus.pixabay ? "var(--ok)" : "var(--danger)",
                            backgroundColor: apiStatus.pixabay ? "var(--ok-soft)" : "var(--danger-soft)",
                          }
                        : undefined
                    }
                  />
                </div>

                <div className="studio-card-subtle space-y-2 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={apiCheckLoading}
                      onClick={checkApis}
                      className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${apiCheckLoading ? "animate-spin" : ""}`} />
                      {apiCheckLoading ? "Comprobando..." : "Comprobar que funcionan"}
                    </button>
                    <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
                      Se hará un pequeño cargo al hacer una petición con la API.
                    </span>
                  </div>
                  {apiStatus?.checked && (
                    <div
                      className="rounded px-3 py-2 text-xs font-bold"
                      style={{
                        backgroundColor: apiStatus.allOk ? "var(--ok-soft)" : "var(--danger-soft)",
                        color: apiStatus.allOk ? "var(--ok)" : "var(--danger)",
                      }}
                    >
                      {apiStatus.allOk
                        ? "Sí, todas funcionan correctamente."
                        : `No — Falla: ${apiStatus.failed.join(", ")}`}
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                    Modelos de IA utilizados
                  </h2>
                  <button
                    type="button"
                    title="Restaurar configuración por defecto (Económico)"
                    aria-label="Restaurar configuración actual de modelos"
                    onClick={() => {
                      const defs = settings.default_models;
                      if (!defs) return;
                      setSettings({ ...settings, ...defs });
                      autoSavePatch(defs, "Configuración económica por defecto restaurada.");
                    }}
                    className="studio-btn-secondary inline-flex h-7 w-7 items-center justify-center rounded-full"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* 2 quick preset profiles: Economic (default) vs Maximum Precision */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {(() => {
                    const budgetCfg = settings.model_presets?.budget || {
                      label: "Económico · Calidad/Precio (Recomendado)",
                      openrouter_model_fast: "openai/gpt-4.1-mini",
                      openrouter_model_editorial: "deepseek/deepseek-v3.2",
                      openrouter_model_editorial_strong: "openai/gpt-4.1-mini",
                      openrouter_model_image: "google/gemini-2.5-flash-image",
                    };
                    const precCfg = settings.model_presets?.precision || {
                      label: "Máxima Precisión",
                      openrouter_model_fast: "google/gemini-3.6-flash",
                      openrouter_model_editorial: "deepseek/deepseek-v3.2",
                      openrouter_model_editorial_strong: "google/gemini-3.8-flash",
                      openrouter_model_image: "google/gemini-2.5-flash-image",
                    };
                    const isBudget =
                      settings.openrouter_model_fast === budgetCfg.openrouter_model_fast &&
                      settings.openrouter_model_editorial_strong === budgetCfg.openrouter_model_editorial_strong;
                    const isPrec =
                      settings.openrouter_model_fast === precCfg.openrouter_model_fast &&
                      settings.openrouter_model_editorial_strong === precCfg.openrouter_model_editorial_strong;
                    return (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const patch = {
                              openrouter_model_fast: budgetCfg.openrouter_model_fast,
                              openrouter_model_editorial: budgetCfg.openrouter_model_editorial,
                              openrouter_model_editorial_strong: budgetCfg.openrouter_model_editorial_strong,
                              openrouter_model_image: budgetCfg.openrouter_model_image,
                            };
                            setSettings({ ...settings, ...patch });
                            autoSavePatch(patch, "Perfil Económico (Calidad/Precio) activado.");
                          }}
                          className="studio-card flex flex-col items-start gap-1 p-3 text-left transition"
                          style={{
                            borderWidth: isBudget ? "2px" : "1px",
                            borderColor: isBudget ? "var(--accent)" : "var(--border-subtle)",
                            backgroundColor: isBudget ? "var(--accent-soft)" : "var(--bg-surface)",
                          }}
                        >
                          <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                            Económico · Calidad/Precio (Por defecto)
                          </span>
                          <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                            ~0,15–0,25 $ por vídeo · GPT-4.1 Mini + DeepSeek v3.2. Visión y precisión técnica sólidas al mínimo coste.
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const patch = {
                              openrouter_model_fast: precCfg.openrouter_model_fast,
                              openrouter_model_editorial: precCfg.openrouter_model_editorial,
                              openrouter_model_editorial_strong: precCfg.openrouter_model_editorial_strong,
                              openrouter_model_image: precCfg.openrouter_model_image,
                            };
                            setSettings({ ...settings, ...patch });
                            autoSavePatch(patch, "Perfil Máxima Precisión activado.");
                          }}
                          className="studio-card flex flex-col items-start gap-1 p-3 text-left transition"
                          style={{
                            borderWidth: isPrec ? "2px" : "1px",
                            borderColor: isPrec ? "var(--accent)" : "var(--border-subtle)",
                            backgroundColor: isPrec ? "var(--accent-soft)" : "var(--bg-surface)",
                          }}
                        >
                          <span className="font-bold" style={{ color: "var(--ink-primary)" }}>
                            Máxima Precisión
                          </span>
                          <span className="text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                            Gemini 3.6 / 3.8 Flash + DeepSeek v3.2. Mayor rigor visual y semántico en proyectos exigentes.
                          </span>
                        </button>
                      </>
                    );
                  })()}
                </div>

                <details className="studio-card-subtle p-3">
                  <summary className="cursor-pointer font-semibold" style={{ color: "var(--ink-primary)" }}>
                    Editar IDs de modelos manualmente ({settings.openrouter_model_fast})
                  </summary>
                  <div className="mt-3 space-y-3">
                    <div>
                      <label htmlFor="set-m-fast" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Modelo rápido y visión (selección de fotos y verificación)
                      </label>
                      <input
                        id="set-m-fast"
                        type="text"
                        value={settings.openrouter_model_fast}
                        onChange={(e) => setSettings({ ...settings, openrouter_model_fast: e.target.value })}
                        onBlur={(e) => autoSavePatch({ openrouter_model_fast: e.target.value })}
                        className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-m-ed" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Modelo editorial principal
                      </label>
                      <input
                        id="set-m-ed"
                        type="text"
                        value={settings.openrouter_model_editorial}
                        onChange={(e) => setSettings({ ...settings, openrouter_model_editorial: e.target.value })}
                        onBlur={(e) => autoSavePatch({ openrouter_model_editorial: e.target.value })}
                        className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-m-strong" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Modelo experto (reparación compleja)
                      </label>
                      <input
                        id="set-m-strong"
                        type="text"
                        value={settings.openrouter_model_editorial_strong}
                        onChange={(e) =>
                          setSettings({ ...settings, openrouter_model_editorial_strong: e.target.value })
                        }
                        onBlur={(e) => autoSavePatch({ openrouter_model_editorial_strong: e.target.value })}
                        className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label htmlFor="set-m-img" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                        Modelo de imágenes (pre-producción)
                      </label>
                      <input
                        id="set-m-img"
                        type="text"
                        value={settings.openrouter_model_image}
                        onChange={(e) => setSettings({ ...settings, openrouter_model_image: e.target.value })}
                        onBlur={(e) => autoSavePatch({ openrouter_model_image: e.target.value })}
                        className="studio-input mt-1 w-full px-3 py-2 font-mono text-xs"
                      />
                    </div>
                  </div>
                </details>
              </div>
            </div>
          )}
        </div>

        {/* Tab 3: Hardware & Concurrency */}
        <div role="tabpanel" aria-labelledby="set-tab-hardware" hidden={tab !== "hardware"}>
          {settings && (
            <form onSubmit={saveHardwareSettings} className="space-y-6 p-6 text-xs">
              <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="space-y-4">
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Cola de ejecución y FFmpeg
                </h2>
                <div>
                  <label htmlFor="set-max-jobs" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Episodios procesándose en paralelo ({settings.max_concurrent_jobs})
                  </label>
                  <input
                    id="set-max-jobs"
                    type="range"
                    min={1}
                    max={6}
                    value={settings.max_concurrent_jobs}
                    onChange={(e) =>
                      setSettings({ ...settings, max_concurrent_jobs: Number(e.target.value) })
                    }
                    className="mt-2 w-full"
                  />
                  <p className="mt-1 text-[11px]" style={{ color: "var(--ink-muted)" }}>
                    Si subes varios podcasts a la vez, los demás esperan ordenados en la cola sin saturar tu procesador.
                  </p>
                </div>

                <div>
                  <label htmlFor="set-ff-threads" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                    Hilos de CPU por renderizado FFmpeg
                  </label>
                  <input
                    id="set-ff-threads"
                    type="number"
                    min={1}
                    max={32}
                    value={settings.ffmpeg_threads}
                    onChange={(e) =>
                      setSettings({ ...settings, ffmpeg_threads: Number(e.target.value) })
                    }
                    className="studio-input mt-1 w-32 px-3 py-2 font-mono text-sm tabular-nums"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Transcripción local Whisper
                </h2>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="set-wh-draft" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Modelo Pasada 1 (borrador)
                    </label>
                    <select
                      id="set-wh-draft"
                      value={settings.whisper_draft_model}
                      onChange={(e) => setSettings({ ...settings, whisper_draft_model: e.target.value })}
                      className="studio-input mt-1 w-full px-3 py-2"
                    >
                      <option value="tiny">tiny</option>
                      <option value="base">base</option>
                      <option value="small">small</option>
                      <option value="medium">medium</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-wh-prec" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Modelo Pasada 2 (precisión)
                    </label>
                    <select
                      id="set-wh-prec"
                      value={settings.whisper_precision_model}
                      onChange={(e) => setSettings({ ...settings, whisper_precision_model: e.target.value })}
                      className="studio-input mt-1 w-full px-3 py-2"
                    >
                      <option value="small">small</option>
                      <option value="medium">medium</option>
                      <option value="large-v3">large-v3</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-wh-dev" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Dispositivo
                    </label>
                    <select
                      id="set-wh-dev"
                      value={settings.whisper_device}
                      onChange={(e) => setSettings({ ...settings, whisper_device: e.target.value })}
                      className="studio-input mt-1 w-full px-3 py-2"
                    >
                      <option value="auto">Automático</option>
                      <option value="cpu">CPU</option>
                      <option value="cuda">GPU CUDA</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="set-wh-comp" className="block font-semibold" style={{ color: "var(--ink-secondary)" }}>
                      Precisión numérica
                    </label>
                    <select
                      id="set-wh-comp"
                      value={settings.whisper_compute_type}
                      onChange={(e) => setSettings({ ...settings, whisper_compute_type: e.target.value })}
                      className="studio-input mt-1 w-full px-3 py-2"
                    >
                      <option value="int8">int8 (rápido CPU)</option>
                      <option value="float16">float16 (GPU)</option>
                      <option value="float32">float32</option>
                    </select>
                  </div>
                </div>
              </div>
              </div>
              <div className="flex justify-end border-t pt-4" style={{ borderColor: "var(--border-subtle)" }}>
                <button type="submit" disabled={saving} className="studio-btn-primary inline-flex items-center gap-2 px-4 py-2 text-sm">
                  <Save className="h-4 w-4" aria-hidden="true" />
                  {saving ? "Guardando..." : "Guardar ajustes"}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Tab 4: Diagnostics & Folders */}
        <div role="tabpanel" aria-labelledby="set-tab-doctor" hidden={tab !== "doctor"}>
          <div className="space-y-5 p-6 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                  Comprobación del sistema y rutas locales
                </h2>
                <p style={{ color: "var(--ink-secondary)" }}>
                  Verifica FFmpeg, aceleración por hardware, Whisper y conectividad con OpenRouter/Stock.
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await api.openOutputFolder();
                    onAnnounce("Carpeta output/ abierta.");
                  }}
                  className="studio-btn-secondary inline-flex items-center gap-1.5 px-3 py-2"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" /> Abrir output/
                </button>
                <button
                  type="button"
                  disabled={doctorLoading}
                  onClick={runDoctor}
                  className="studio-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${doctorLoading ? "animate-spin" : ""}`} aria-hidden="true" />
                  {doctorLoading ? "Comprobando..." : "Ejecutar diagnóstico completo"}
                </button>
              </div>
            </div>

            {systemStatus && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["FFmpeg + libass", systemStatus.ffmpeg_ok && systemStatus.libass_ok ? "Operativo" : "Revisar", systemStatus.ffmpeg_ok],
                  ["Encoder vídeo", systemStatus.selected_encoder, true],
                  ["Whisper", `${systemStatus.whisper_device} (${systemStatus.whisper_compute_type})`, true],
                  ["OpenRouter", systemStatus.openrouter_configured ? "Conectado" : "Falta clave", systemStatus.openrouter_configured],
                ].map(([k, v, ok]) => (
                  <div key={String(k)} className="studio-card-subtle p-3">
                    <div style={{ color: "var(--ink-muted)" }}>{k}</div>
                    <div className="mt-1 flex items-center gap-1.5 font-mono font-bold" style={{ color: ok ? "var(--ink-primary)" : "var(--warn)" }}>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" style={{ color: ok ? "var(--ok)" : "var(--warn)" }} />
                      {v}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {settings && (
              <div className="studio-card-subtle space-y-1 p-4 font-mono text-[11px]">
                <div>Carpeta de entrada: {settings.input_dir}</div>
                <div>Carpeta de salida: {settings.output_dir}</div>
                <div>Carpeta de proyectos: {settings.profiles_dir}</div>
                <div>Tipografías disponibles: {fonts.length}</div>
              </div>
            )}

            {doctorResult && (
              <pre
                className="max-h-72 overflow-auto rounded-lg p-4 font-mono text-[11px]"
                style={{ backgroundColor: "var(--console-bg)", color: "var(--console-ink)" }}
              >
                {JSON.stringify(doctorResult, null, 2)}
              </pre>
            )}
          </div>
        </div>

        {/* Tab 5: Restore deleted projects */}
        <div role="tabpanel" aria-labelledby="set-tab-restore" hidden={tab !== "restore"}>
          <div className="space-y-4 p-6 text-xs">
            <div>
              <h2 className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                Proyectos borrados con contenido o carpetas
              </h2>
              <p className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>
                Al restaurar un proyecto se crea un proyecto base nuevo vinculado a las carpetas que tenía asociadas para no perder ningún material.
              </p>
            </div>

            {deletedProjects.length === 0 ? (
              <div className="studio-card-subtle py-10 text-center" style={{ color: "var(--ink-muted)" }}>
                No hay proyectos borrados archivados.
              </div>
            ) : (
              <div className="space-y-3">
                {deletedProjects.map((dp) => (
                  <div key={dp.archive_id} className="studio-card-subtle flex flex-wrap items-center justify-between gap-4 p-4">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-sm font-bold" style={{ color: "var(--ink-primary)" }}>
                        {dp.name}{" "}
                        <span className="text-xs font-normal" style={{ color: "var(--ink-muted)" }}>
                          ({dp.podcast_name})
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                        {dp.watch_folder && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Folder className="h-3 w-3" /> Vigilada: {dp.watch_folder}
                          </span>
                        )}
                        {dp.input_folder && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Folder className="h-3 w-3" /> Entrada: {dp.input_folder}
                          </span>
                        )}
                        {dp.watch_processed_folder && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Folder className="h-3 w-3" /> Procesados: {dp.watch_processed_folder}
                          </span>
                        )}
                        {dp.output_folders && dp.output_folders.length > 0 && (
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Folder className="h-3 w-3" /> Salida: {dp.output_folders.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const restored = await api.restoreDeletedProfile(dp.archive_id);
                            setDeletedProjects((prev) => prev.filter((x) => x.archive_id !== dp.archive_id));
                            onProfilesRefresh?.();
                            onAnnounce(`Proyecto base «${restored.name}» restaurado.`);
                          } catch (err) {
                            onAnnounce(err instanceof Error ? err.message : "Error restaurando proyecto.");
                          }
                        }}
                        className="studio-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold"
                      >
                        <RotateCcw className="h-3.5 w-3.5" /> Restaurar
                      </button>
                      <button
                        type="button"
                        title="Eliminar del archivo definitivamente"
                        onClick={async () => {
                          await api.purgeDeletedProfile(dp.archive_id);
                          setDeletedProjects((prev) => prev.filter((x) => x.archive_id !== dp.archive_id));
                          onAnnounce("Archivo eliminado definitivamente.");
                        }}
                        className="studio-btn-secondary p-1.5"
                        style={{ color: "var(--danger)" }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
