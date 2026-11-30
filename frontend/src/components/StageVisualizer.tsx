import { useState } from "react";
import { Pause, Play } from "lucide-react";
import type { JobState } from "../types";

interface StageVisualizerProps {
  job: JobState;
}

interface HumanNarration {
  headline: string;
  explanation: string;
  phaseBadge: string;
  visualKind:
    | "queued"
    | "transcription"
    | "editorial"
    | "audio_edit"
    | "visual_direction"
    | "rendering"
    | "awaiting_topics"
    | "awaiting_review"
    | "completed"
    | "failed"
    | "cancelled";
}

function buildHumanNarration(job: JobState): HumanNarration {
  const step = (job.active_step || "").toLowerCase();
  const phaseObj = job.phases.find((p) => p.phase === job.current_phase);
  const substep = phaseObj?.substep || phaseObj?.detail || job.active_step || "";

  if (job.status === "queued") {
    return {
      headline: "En espera dentro de la cola de producción",
      explanation:
        "El episodio ya está guardado en el estudio local y comenzará automáticamente en cuanto se libere un turno de procesamiento.",
      phaseBadge: "En cola",
      visualKind: "queued",
    };
  }
  if (job.status === "awaiting_topic_selection") {
    return {
      headline: "El programa espera que elijas los temas del episodio",
      explanation:
        "El editor editorial ya leyó el episodio completo y ha preparado las mejores historias y fragmentos. Marca abajo los que quieres convertir en vídeo.",
      phaseBadge: "Decisión editorial",
      visualKind: "awaiting_topics",
    };
  }
  if (job.status === "awaiting_review") {
    return {
      headline: "Listo para tu revisión final antes de renderizar",
      explanation:
        "El audio ya está limpio y los planos y subtítulos están montados. Puedes escuchar el resultado, ajustar algún rótulo o pulsar «Aprobar y Renderizar».",
      phaseBadge: "Revisión humana",
      visualKind: "awaiting_review",
    };
  }
  if (job.status === "completed") {
    const doneClips = job.clips.filter((c) => c.render_completed).length || job.clips.length;
    return {
      headline: `Producción completada (${doneClips} vídeos exportados)`,
      explanation:
        "Todos los vídeos, miniaturas, títulos y archivos de licencias se han generado correctamente en la carpeta de salida del proyecto.",
      phaseBadge: "Completado",
      visualKind: "completed",
    };
  }
  if (job.status === "failed") {
    return {
      headline: "La producción se detuvo por una incidencia",
      explanation:
        job.error_message ||
        "Ocurrió un error técnico en esta fase. Todo el progreso anterior está guardado; puedes reanudar desde el último punto.",
      phaseBadge: "Interrumpido",
      visualKind: "failed",
    };
  }
  if (job.status === "cancelled") {
    return {
      headline: "Producción cancelada manualmente",
      explanation: "El proceso fue detenido. Si quieres retomarlo más tarde, puedes reanudarlo desde el checkpoint.",
      phaseBadge: "Cancelado",
      visualKind: "cancelled",
    };
  }

  switch (job.current_phase) {
    case "transcription":
      if (step.includes("silenc") || step.includes("vad") || step.includes("música")) {
        return {
          headline: "Analizando pausas, silencios y música del episodio",
          explanation:
            "El estudio está midiendo dónde hay voz humana real, dónde hay silencios largos y qué tramos tienen cortinas musicales para limpiar el ritmo después.",
          phaseBadge: "Fase 1 · Audio y Transcripción",
          visualKind: "transcription",
        };
      }
      if (step.includes("hablante") || step.includes("diariz")) {
        return {
          headline: "Identificando quién habla en cada momento",
          explanation:
            "Separando las voces del episodio para que después cada interlocutor tenga su color de subtítulo y los cortes respeten las intervenciones.",
          phaseBadge: "Fase 1 · Identificación de voces",
          visualKind: "transcription",
        };
      }
      return {
        headline: "Escuchando y transcribiendo el podcast en tu equipo",
        explanation:
          "Whisper está convirtiendo el audio completo a texto con marcas de tiempo precisas en local, sin enviar el audio ni gastar saldo de IA.",
        phaseBadge: "Fase 1 · Transcripción local",
        visualKind: "transcription",
      };

    case "editorial":
      if (step.includes("juez")) {
        return {
          headline: "El Juez Editorial está verificando que cada clip se entienda solo",
          explanation:
            "Revisando que los fragmentos elegidos tengan un gancho claro al principio, no dejen frases cortadas y se entiendan sin haber oído el podcast entero.",
          phaseBadge: "Fase 2 · Control de calidad",
          visualKind: "editorial",
        };
      }
      if (step.includes("glosario") || step.includes("biblia")) {
        return {
          headline: "Corrigiendo nombres propios y contexto del episodio",
          explanation:
            "Creando un glosario de términos, lugares y protagonistas para que los subtítulos y las búsquedas visuales no cometan errores de ortografía.",
          phaseBadge: "Fase 2 · Contexto editorial",
          visualKind: "editorial",
        };
      }
      return {
        headline: "Buscando los momentos más potentes y narrativos del episodio",
        explanation:
          "Leyendo la transcripción por bloques temáticos según el enfoque de tu proyecto para localizar historias, datos y clips con mejor retención.",
        phaseBadge: "Fase 2 · Análisis editorial",
        visualKind: "editorial",
      };

    case "audio_edit":
      if (step.includes("pasada 2") || step.includes("precis")) {
        return {
          headline: "Afinando palabra por palabra la sincronización del habla",
          explanation:
            "Realizando una segunda lectura de alta precisión solo en los fragmentos seleccionados para clavar el karaoke de los subtítulos al milisegundo.",
          phaseBadge: "Fase 3 · Sincronización fina",
          visualKind: "audio_edit",
        };
      }
      if (step.includes("cortinilla") || step.includes("tts") || step.includes("locución")) {
        return {
          headline: "Generando las locuciones de cortinilla y ajustando niveles",
          explanation:
            "Sintetizando los ganchos hablados si el clip necesita contexto inicial y equilibrando el volumen general del audio a estándar de publicación.",
          phaseBadge: "Fase 3 · Edición de audio",
          visualKind: "audio_edit",
        };
      }
      return {
        headline: "Limpiando silencios, muletillas y editando la pista de audio",
        explanation:
          "Recortando pausas muertas con fundidos suaves para que el ritmo sea ágil y sin saltos bruscos antes de montar el vídeo.",
        phaseBadge: "Fase 3 · Corte y limpieza",
        visualKind: "audio_edit",
      };

    case "visual_direction":
      if (step.includes("subt")) {
        return {
          headline: "Maquetando los subtítulos y el gancho visual de pantalla",
          explanation:
            "Aplicando tu tipografía, colores por hablante y tamaño de línea exacto para formato vertical y horizontal.",
          phaseBadge: "Fase 4 · Subtítulos",
          visualKind: "visual_direction",
        };
      }
      return {
        headline: "El Director Visual está eligiendo planos, archivo y stock",
        explanation:
          "Combinando tus imágenes propias con vídeos y fotografías verificadas libres de derechos que ilustren exactamente lo que se dice en cada segundo.",
        phaseBadge: "Fase 4 · Dirección visual",
        visualKind: "visual_direction",
      };

    case "rendering":
      return {
        headline: "Montando y exportando los vídeos finales en MP4",
        explanation:
          substep ||
          "FFmpeg está uniendo audio masterizado, planos animados, transiciones, cortinillas y subtítulos quemados para entregarte los archivos listos.",
        phaseBadge: "Fase 5 · Renderizado final",
        visualKind: "rendering",
      };

    default:
      return {
        headline: job.active_step || "Procesando episodio",
        explanation: substep || "Ejecutando tareas del flujo de producción.",
        phaseBadge: "En proceso",
        visualKind: "transcription",
      };
  }
}

function StageSvg({ kind }: { kind: HumanNarration["visualKind"] }) {
  const stroke = "var(--ink-primary)";
  const accent = "var(--accent)";
  const muted = "var(--border-strong)";

  switch (kind) {
    case "transcription":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="6" y="10" width="52" height="44" rx="6" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <line x1="18" y1="42" x2="18" y2="24" stroke={accent} strokeWidth="3.5" strokeLinecap="round" className="pf-wave-1" />
          <line x1="27" y1="42" x2="27" y2="18" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" className="pf-wave-2" />
          <line x1="36" y1="42" x2="36" y2="21" stroke={accent} strokeWidth="3.5" strokeLinecap="round" className="pf-wave-3" />
          <line x1="45" y1="42" x2="45" y2="27" stroke={stroke} strokeWidth="3.5" strokeLinecap="round" className="pf-wave-4" />
        </svg>
      );

    case "editorial":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="10" y="9" width="38" height="46" rx="4" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <line x1="17" y1="20" x2="41" y2="20" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" />
          <line x1="17" y1="28" x2="38" y2="28" stroke={muted} strokeWidth="2.5" strokeLinecap="round" />
          <line x1="17" y1="36" x2="34" y2="36" stroke={accent} strokeWidth="2.5" strokeLinecap="round" />
          <g className="pf-scan-beam">
            <circle cx="42" cy="40" r="9" fill="var(--bg-surface)" stroke={accent} strokeWidth="2.2" />
            <line x1="48.5" y1="46.5" x2="55" y2="53" stroke={accent} strokeWidth="2.8" strokeLinecap="round" />
          </g>
        </svg>
      );

    case "audio_edit":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="6" y="14" width="52" height="36" rx="5" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <path d="M12 32 H22 L26 22 L31 41 L36 25 L41 37 L45 32 H52" fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="32" y1="12" x2="32" y2="52" stroke={accent} strokeWidth="2" className="pf-scan-beam" />
        </svg>
      );

    case "visual_direction":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="8" y="13" width="48" height="38" rx="4" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <rect x="13" y="19" width="22" height="16" rx="2" fill="var(--bg-surface)" stroke={accent} strokeWidth="1.8" />
          <path d="M16 32 L22 25 L27 30 L30 27 L33 32" fill="none" stroke={accent} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="40" y1="22" x2="50" y2="22" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" />
          <line x1="40" y1="29" x2="48" y2="29" stroke={muted} strokeWidth="2.2" strokeLinecap="round" />
          <rect x="13" y="40" width="38" height="5" rx="1.5" fill="var(--bg-surface)" stroke={muted} strokeWidth="1.2" />
          <rect x="15" y="41.5" width="14" height="2" rx="1" fill={accent} className="pf-scan-beam" />
        </svg>
      );

    case "rendering":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="8" y="12" width="48" height="40" rx="5" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <g className="pf-spin-gear">
            <circle cx="32" cy="32" r="11" fill="var(--bg-surface)" stroke={accent} strokeWidth="2.4" strokeDasharray="5 3" />
            <circle cx="32" cy="32" r="4" fill={accent} />
          </g>
        </svg>
      );

    case "awaiting_topics":
    case "awaiting_review":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="8" y="12" width="48" height="40" rx="5" fill="var(--warn-soft)" stroke="var(--warn)" strokeWidth="1.6" />
          <rect x="23" y="22" width="6" height="20" rx="1.5" fill="var(--warn)" />
          <rect x="35" y="22" width="6" height="20" rx="1.5" fill="var(--warn)" />
        </svg>
      );

    case "completed":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <circle cx="32" cy="32" r="22" fill="var(--ok-soft)" stroke="var(--ok)" strokeWidth="2" />
          <path d="M22 33 L29 40 L43 24" fill="none" stroke="var(--ok)" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "failed":
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <circle cx="32" cy="32" r="22" fill="var(--danger-soft)" stroke="var(--danger)" strokeWidth="2" />
          <path d="M24 24 L40 40 M40 24 L24 40" fill="none" stroke="var(--danger)" strokeWidth="3" strokeLinecap="round" />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 64 64" width="56" height="56" aria-hidden="true">
          <rect x="10" y="14" width="44" height="36" rx="5" fill="var(--bg-subtle)" stroke={muted} strokeWidth="1.5" />
          <circle cx="24" cy="32" r="3" fill={muted} />
          <circle cx="32" cy="32" r="3" fill={muted} />
          <circle cx="40" cy="32" r="3" fill={muted} />
        </svg>
      );
  }
}

export function StageVisualizer({ job }: StageVisualizerProps) {
  const [motionPaused, setMotionPaused] = useState(false);
  const info = buildHumanNarration(job);
  const isRunning = job.status === "running";

  return (
    <div
      className={`studio-card-subtle flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between ${
        isRunning && !motionPaused ? "pf-anim-active" : ""
      }`}
    >
      <div className="flex items-start gap-4">
        <div className="shrink-0">
          <StageSvg kind={info.visualKind} />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: "var(--ink-secondary)" }}
            >
              {isRunning && (
                <span
                  className="pf-live-dot inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: "var(--accent)" }}
                  aria-hidden="true"
                />
              )}
              {info.phaseBadge}
            </span>
          </div>
          <h3 className="mt-0.5 text-base font-bold leading-snug" style={{ color: "var(--ink-primary)" }}>
            {info.headline}
          </h3>
          <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--ink-secondary)" }}>
            {info.explanation}
          </p>
        </div>
      </div>

      {isRunning && (
        <button
          type="button"
          onClick={() => setMotionPaused((p) => !p)}
          className="studio-btn-secondary inline-flex shrink-0 items-center gap-1.5 self-start px-2.5 py-1.5 text-xs sm:self-center"
        >
          {motionPaused ? (
            <>
              <Play className="h-3.5 w-3.5" aria-hidden="true" /> Reanudar animación
            </>
          ) : (
            <>
              <Pause className="h-3.5 w-3.5" aria-hidden="true" /> Pausar animación
            </>
          )}
        </button>
      )}
    </div>
  );
}
