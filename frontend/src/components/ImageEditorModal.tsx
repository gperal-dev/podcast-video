import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Circle,
  Eraser,
  Loader2,
  MoveUpRight,
  Paintbrush,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  Wand2,
  X,
} from "lucide-react";

export type ImageEditAction = "erase" | "arrow" | "edit" | "text" | "manual";

type ToolMode = "ai_brush" | "pencil" | "manual_arrow" | "rect" | "circle" | "manual_text";

interface Stroke {
  pts: [number, number][];
  size: number;
}

type ManualItem =
  | { kind: "pencil"; pts: [number, number][]; size: number; color: string }
  | { kind: "arrow"; x0: number; y0: number; x1: number; y1: number; size: number; color: string }
  | { kind: "rect"; x0: number; y0: number; x1: number; y1: number; size: number; color: string }
  | { kind: "circle"; x0: number; y0: number; x1: number; y1: number; size: number; color: string }
  | {
      kind: "text";
      x: number;
      y: number;
      text: string;
      font: string;
      size: number;
      color: string;
      outline: boolean;
    };

const QUICK_COLORS = ["#ef4444", "#facc15", "#ffffff", "#000000", "#3b82f6", "#22c55e"];
const FONT_OPTIONS = ["Anton", "Bebas Neue", "Montserrat", "Inter", "Arial"];

interface ImageEditorModalProps {
  src: string;
  title?: string;
  costUsd?: number;
  totalUsd?: number;
  eurRate?: number;
  canUndoImage?: boolean;
  canRedoImage?: boolean;
  onUndoImage?: () => Promise<void>;
  onRedoImage?: () => Promise<void>;
  onClose: () => void;
  onApply: (action: ImageEditAction, mask: Blob | null, prompt: string) => Promise<void>;
}

/** Fullscreen image editor: AI brush (erase/edit/arrow) + manual tools (pencil, arrow, rect, circle, text). */
export function ImageEditorModal({
  src,
  title,
  costUsd = 0,
  totalUsd = 0,
  eurRate = 0.92,
  canUndoImage = false,
  canRedoImage = false,
  onUndoImage,
  onRedoImage,
  onClose,
  onApply,
}: ImageEditorModalProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [natSize, setNatSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  // Separate layers: AI selection strokes vs. manual drawing items
  const aiStrokesRef = useRef<Stroke[]>([]);
  const aiRedoRef = useRef<Stroke[]>([]);
  const manualItemsRef = useRef<ManualItem[]>([]);
  const manualRedoRef = useRef<ManualItem[]>([]);
  const previewItemRef = useRef<ManualItem | null>(null);
  const drawingRef = useRef(false);
  const inFlightRef = useRef(false);

  const [tool, setTool] = useState<ToolMode>("ai_brush");
  const [brush, setBrush] = useState(24);
  const [color, setColor] = useState("#ef4444");
  const [fontFamily, setFontFamily] = useState("Anton");
  const [fontSize, setFontSize] = useState(64);
  const [textOutline, setTextOutline] = useState(true);
  const [manualText, setManualText] = useState("TEXTO");

  const [prompt, setPrompt] = useState("");
  const [overlayText, setOverlayText] = useState("");
  const [busy, setBusy] = useState<ImageEditAction | "history" | null>(null);
  const [error, setError] = useState("");
  const [aiCount, setAiCount] = useState(0);
  const [aiRedoCount, setAiRedoCount] = useState(0);
  const [manualCount, setManualCount] = useState(0);
  const [manualRedoCount, setManualRedoCount] = useState(0);
  const [loaded, setLoaded] = useState(false);

  // Measure available stage area precisely so canvas matches 100% of the visible image (no dead bottom strip).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      setStageSize({ w: Math.max(100, r.width - 20), h: Math.max(100, r.height - 20) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const dispSize = (() => {
    if (!natSize.w || !natSize.h || !stageSize.w || !stageSize.h) return { w: 0, h: 0 };
    const k = Math.min(stageSize.w / natSize.w, stageSize.h / natSize.h);
    return { w: Math.max(1, Math.floor(natSize.w * k)), h: Math.max(1, Math.floor(natSize.h * k)) };
  })();

  const syncCounts = () => {
    setAiCount(aiStrokesRef.current.length);
    setAiRedoCount(aiRedoRef.current.length);
    setManualCount(manualItemsRef.current.length);
    setManualRedoCount(manualRedoRef.current.length);
  };

  const handleLoad = () => {
    const img = imgRef.current;
    const cv = canvasRef.current;
    if (!img || !cv || !img.naturalWidth) return;
    cv.width = img.naturalWidth;
    cv.height = img.naturalHeight;
    setNatSize({ w: img.naturalWidth, h: img.naturalHeight });
    aiStrokesRef.current = [];
    aiRedoRef.current = [];
    manualItemsRef.current = [];
    manualRedoRef.current = [];
    previewItemRef.current = null;
    syncCounts();
    const ctx = cv.getContext("2d");
    if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    setLoaded(true);
  };

  // When src changes, clear old strokes immediately so they never overlap the incoming image,
  // and handle already-cached images where onLoad may fire synchronously.
  useEffect(() => {
    setLoaded(false);
    aiStrokesRef.current = [];
    aiRedoRef.current = [];
    manualItemsRef.current = [];
    manualRedoRef.current = [];
    previewItemRef.current = null;
    drawingRef.current = false;
    syncCounts();
    const cv = canvasRef.current;
    if (cv) {
      const ctx = cv.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    }
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      handleLoad();
    }
  }, [src]);

  const drawManualArrow = (
    ctx: CanvasRenderingContext2D,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    size: number,
    col: string,
  ) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 4) return;
    const ux = dx / len;
    const uy = dy / len;
    const px = -uy;
    const py = ux;
    const shaftW = Math.max(4, size * 0.45);
    const headLen = Math.min(len * 0.55, Math.max(18, size * 2.1));
    const headW = Math.max(14, size * 1.35);
    const bx = x1 - ux * headLen;
    const by = y1 - uy * headLen;
    ctx.beginPath();
    ctx.moveTo(x0 + (px * shaftW) / 2, y0 + (py * shaftW) / 2);
    ctx.lineTo(bx + (px * shaftW) / 2, by + (py * shaftW) / 2);
    ctx.lineTo(bx + px * headW, by + py * headW);
    ctx.lineTo(x1, y1);
    ctx.lineTo(bx - px * headW, by - py * headW);
    ctx.lineTo(bx - (px * shaftW) / 2, by - (py * shaftW) / 2);
    ctx.lineTo(x0 - (px * shaftW) / 2, y0 - (py * shaftW) / 2);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(2, size * 0.22);
    ctx.strokeStyle = col.toLowerCase() === "#ffffff" ? "#000000" : "#ffffff";
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.fill();
  };

  const renderManualToCtx = (ctx: CanvasRenderingContext2D, items: ManualItem[]) => {
    for (const it of items) {
      if (it.kind === "pencil") {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = it.color;
        ctx.fillStyle = it.color;
        ctx.lineWidth = it.size;
        if (it.pts.length === 1) {
          ctx.beginPath();
          ctx.arc(it.pts[0][0], it.pts[0][1], it.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(it.pts[0][0], it.pts[0][1]);
          for (const p of it.pts.slice(1)) ctx.lineTo(p[0], p[1]);
          ctx.stroke();
        }
      } else if (it.kind === "arrow") {
        drawManualArrow(ctx, it.x0, it.y0, it.x1, it.y1, it.size, it.color);
      } else if (it.kind === "rect") {
        ctx.strokeStyle = it.color;
        ctx.lineWidth = it.size;
        ctx.lineJoin = "miter";
        ctx.strokeRect(it.x0, it.y0, it.x1 - it.x0, it.y1 - it.y0);
      } else if (it.kind === "circle") {
        const cx = (it.x0 + it.x1) / 2;
        const cy = (it.y0 + it.y1) / 2;
        const rx = Math.abs(it.x1 - it.x0) / 2;
        const ry = Math.abs(it.y1 - it.y0) / 2;
        ctx.strokeStyle = it.color;
        ctx.lineWidth = it.size;
        ctx.beginPath();
        ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (it.kind === "text") {
        ctx.font = `900 ${it.size}px "${it.font}", Arial, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const lines = it.text.split("\n");
        const lh = it.size * 1.1;
        let y = it.y - ((lines.length - 1) * lh) / 2;
        for (const ln of lines) {
          if (it.outline) {
            ctx.lineJoin = "round";
            ctx.lineWidth = Math.max(4, it.size * 0.16);
            ctx.strokeStyle = it.color.toLowerCase() === "#000000" ? "#ffffff" : "#000000";
            ctx.strokeText(ln, it.x, y);
          }
          ctx.fillStyle = it.color;
          ctx.fillText(ln, it.x, y);
          y += lh;
        }
      }
    }
  };

  const redraw = () => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cv.width, cv.height);

    // 1. Manual items (+ live preview shape)
    const items = previewItemRef.current ? [...manualItemsRef.current, previewItemRef.current] : manualItemsRef.current;
    renderManualToCtx(ctx, items);

    // 2. AI selection mask strokes (translucent magenta)
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(255, 40, 90, 0.58)";
    ctx.fillStyle = "rgba(255, 40, 90, 0.58)";
    for (const s of aiStrokesRef.current) {
      ctx.lineWidth = s.size;
      if (s.pts.length === 1) {
        ctx.beginPath();
        ctx.arc(s.pts[0][0], s.pts[0][1], s.size / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(s.pts[0][0], s.pts[0][1]);
        for (const p of s.pts.slice(1)) ctx.lineTo(p[0], p[1]);
        ctx.stroke();
      }
    }
  };

  const toCanvasPoint = (e: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const cv = canvasRef.current!;
    const r = cv.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * cv.width, ((e.clientY - r.top) / r.height) * cv.height];
  };

  const scaleFactor = () => {
    const cv = canvasRef.current;
    if (!cv) return 1;
    const r = cv.getBoundingClientRect();
    return cv.width / Math.max(r.width, 1);
  };

  const onDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (busy || !loaded || inFlightRef.current) return;
    const pt = toCanvasPoint(e);
    const k = scaleFactor();
    const natBrush = Math.max(4, brush * k);

    if (tool === "manual_text") {
      if (!manualText.trim()) {
        setError("Escribe primero el texto que quieres colocar.");
        return;
      }
      setError("");
      manualItemsRef.current.push({
        kind: "text",
        x: pt[0],
        y: pt[1],
        text: manualText,
        font: fontFamily,
        size: Math.max(16, fontSize * k * 0.8),
        color,
        outline: textOutline,
      });
      manualRedoRef.current = [];
      syncCounts();
      redraw();
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    setError("");

    if (tool === "ai_brush") {
      aiStrokesRef.current.push({ pts: [pt], size: natBrush });
      aiRedoRef.current = [];
    } else if (tool === "pencil") {
      previewItemRef.current = { kind: "pencil", pts: [pt], size: natBrush * 0.55, color };
      manualRedoRef.current = [];
    } else if (tool === "manual_arrow") {
      previewItemRef.current = { kind: "arrow", x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1], size: natBrush * 0.6, color };
      manualRedoRef.current = [];
    } else if (tool === "rect") {
      previewItemRef.current = { kind: "rect", x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1], size: Math.max(3, natBrush * 0.35), color };
      manualRedoRef.current = [];
    } else if (tool === "circle") {
      previewItemRef.current = { kind: "circle", x0: pt[0], y0: pt[1], x1: pt[0], y1: pt[1], size: Math.max(3, natBrush * 0.35), color };
      manualRedoRef.current = [];
    }
    redraw();
  };

  const onMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const pt = toCanvasPoint(e);
    if (tool === "ai_brush") {
      aiStrokesRef.current[aiStrokesRef.current.length - 1].pts.push(pt);
    } else if (previewItemRef.current) {
      const it = previewItemRef.current;
      if (it.kind === "pencil") it.pts.push(pt);
      else if (it.kind === "arrow" || it.kind === "rect" || it.kind === "circle") {
        it.x1 = pt[0];
        it.y1 = pt[1];
      }
    }
    redraw();
  };

  const onUp = () => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    if (previewItemRef.current) {
      manualItemsRef.current.push(previewItemRef.current);
      previewItemRef.current = null;
    }
    syncCounts();
    redraw();
  };

  const runHistory = async (fn?: () => Promise<void>) => {
    if (!fn || busy || !loaded || inFlightRef.current) return;
    inFlightRef.current = true;
    setError("");
    setBusy("history");
    try {
      await fn();
      setLoaded(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo completar la acción.");
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const undo = () => {
    if (tool !== "ai_brush" && manualItemsRef.current.length > 0) {
      manualRedoRef.current.push(manualItemsRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (aiStrokesRef.current.length > 0) {
      aiRedoRef.current.push(aiStrokesRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (manualItemsRef.current.length > 0) {
      manualRedoRef.current.push(manualItemsRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (canUndoImage) {
      void runHistory(onUndoImage);
    }
  };

  const redo = () => {
    if (tool !== "ai_brush" && manualRedoRef.current.length > 0) {
      manualItemsRef.current.push(manualRedoRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (aiRedoRef.current.length > 0) {
      aiStrokesRef.current.push(aiRedoRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (manualRedoRef.current.length > 0) {
      manualItemsRef.current.push(manualRedoRef.current.pop()!);
      syncCounts();
      redraw();
    } else if (canRedoImage) {
      void runHistory(onRedoImage);
    }
  };

  const clearCanvas = () => {
    aiStrokesRef.current = [];
    aiRedoRef.current = [];
    manualItemsRef.current = [];
    manualRedoRef.current = [];
    previewItemRef.current = null;
    syncCounts();
    redraw();
  };

  const handlersRef = useRef({ undo, redo, onClose, busy });
  handlersRef.current = { undo, redo, onClose, busy };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = handlersRef.current;
      const typing = (e.target as HTMLElement | null)?.tagName === "INPUT";
      if (e.key === "Escape" && !h.busy) {
        h.onClose();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !typing) {
        const k = e.key.toLowerCase();
        if (k === "z" && !e.shiftKey) {
          e.preventDefault();
          h.undo();
        } else if (k === "y" || (k === "z" && e.shiftKey)) {
          e.preventDefault();
          h.redo();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const exportOffscreen = async (mode: "ai" | "manual"): Promise<Blob | null> => {
    const cv = canvasRef.current;
    if (!cv) return null;
    const off = document.createElement("canvas");
    off.width = cv.width;
    off.height = cv.height;
    const ctx = off.getContext("2d");
    if (!ctx) return null;
    if (mode === "manual") {
      renderManualToCtx(ctx, manualItemsRef.current);
    } else {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = "rgba(255, 40, 90, 0.9)";
      ctx.fillStyle = "rgba(255, 40, 90, 0.9)";
      for (const s of aiStrokesRef.current) {
        ctx.lineWidth = s.size;
        if (s.pts.length === 1) {
          ctx.beginPath();
          ctx.arc(s.pts[0][0], s.pts[0][1], s.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.moveTo(s.pts[0][0], s.pts[0][1]);
          for (const p of s.pts.slice(1)) ctx.lineTo(p[0], p[1]);
          ctx.stroke();
        }
      }
    }
    return await new Promise<Blob | null>((res) => off.toBlob((b) => res(b), "image/png"));
  };

  const run = async (action: ImageEditAction) => {
    if (busy || !loaded || inFlightRef.current) return;
    setError("");
    const hasAiMask = aiStrokesRef.current.length > 0;
    const hasManual = manualItemsRef.current.length > 0;

    if ((action === "erase" || action === "arrow") && !hasAiMask) {
      setTool("ai_brush");
      setError("Pinta primero con el pincel de Selección IA la zona que quieres señalar o borrar.");
      return;
    }
    if (action === "manual" && !hasManual) {
      setError("Dibuja primero con lápiz, flecha, cuadrado, círculo o texto manual.");
      return;
    }
    const text = action === "text" ? overlayText : prompt;
    if ((action === "edit" || action === "text") && !text.trim()) {
      setError(action === "text" ? "Escribe el texto que quieres añadir." : "Escribe qué modificación quieres.");
      return;
    }

    inFlightRef.current = true;
    setBusy(action);
    try {
      const blob =
        action === "manual" ? await exportOffscreen("manual") : hasAiMask ? await exportOffscreen("ai") : null;
      await onApply(action, blob, text.trim());
      setLoaded(false);
      aiStrokesRef.current = [];
      aiRedoRef.current = [];
      manualItemsRef.current = [];
      manualRedoRef.current = [];
      previewItemRef.current = null;
      syncCounts();
      const cv = canvasRef.current;
      if (cv) {
        const ctx = cv.getContext("2d");
        if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
      }
      if (action === "edit") setPrompt("");
      if (action === "text") setOverlayText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo aplicar la edición.");
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  const isWorking = Boolean(busy) || !loaded;
  const hasAiStrokes = aiCount > 0;
  const hasManualItems = manualCount > 0;
  const canUndo = hasAiStrokes || hasManualItems || canUndoImage;
  const canRedo = aiRedoCount > 0 || manualRedoCount > 0 || canRedoImage;
  const btn = "rounded-md bg-white/10 px-2.5 py-1.5 text-[11px] font-bold hover:bg-white/20 disabled:opacity-35";
  const toolBtn = (active: boolean) =>
    `inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[11px] font-bold transition ${
      active ? "bg-white text-black shadow" : "bg-white/10 text-white hover:bg-white/20"
    }`;

  return (
    <div className="fixed inset-0 z-[70] flex flex-col bg-black/95" role="dialog" aria-modal="true" aria-label="Editor de imagen">
      {/* Header with version navigation arrows */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 text-white">
        <div className="min-w-0 truncate text-sm font-bold">{title || "Editar imagen"}</div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 rounded-md bg-white/10 p-1">
            <button
              type="button"
              onClick={() => void runHistory(onUndoImage)}
              disabled={!canUndoImage || isWorking}
              title="Volver a la imagen anterior"
              aria-label="Imagen anterior"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-bold hover:bg-white/20 disabled:opacity-30"
            >
              <ArrowLeft className="h-4 w-4" /> Anterior
            </button>
            <button
              type="button"
              onClick={() => void runHistory(onRedoImage)}
              disabled={!canRedoImage || isWorking}
              title="Ir a la imagen siguiente"
              aria-label="Imagen siguiente"
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-bold hover:bg-white/20 disabled:opacity-30"
            >
              Siguiente <ArrowRight className="h-4 w-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={!!isWorking}
            aria-label="Cerrar"
            className="rounded-md bg-white/10 p-2 hover:bg-white/20 disabled:opacity-40"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Stage: wrapper matches exact scaled image box so canvas covers 100% with zero dead strip */}
      <div ref={stageRef} className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-2">
        <div
          className="relative"
          style={dispSize.w > 0 ? { width: dispSize.w, height: dispSize.h } : undefined}
        >
          <img
            ref={imgRef}
            src={src}
            alt="Imagen a editar"
            onLoad={handleLoad}
            draggable={false}
            className={dispSize.w > 0 ? "block h-full w-full select-none" : "block max-h-[60vh] max-w-full select-none"}
          />
          <canvas
            ref={canvasRef}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            className="absolute inset-0 h-full w-full touch-none"
            style={{
              cursor: isWorking ? "wait" : tool === "manual_text" ? "text" : "crosshair",
              pointerEvents: isWorking ? "none" : "auto",
            }}
          />
          {(busy || !loaded) && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/45 text-white">
              <Loader2 className="h-8 w-8 animate-spin" />
            </div>
          )}
        </div>
      </div>

      {/* Toolbar */}
      <div className="space-y-2 border-t border-white/10 bg-black/75 px-4 py-2.5 text-white">
        {error && <p className="text-xs font-semibold text-red-300">{error}</p>}

        {/* Row 1: Tool picker + color + size + undo/redo + AI quick actions + save manual */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" onClick={() => setTool("ai_brush")} className={toolBtn(tool === "ai_brush")} title="Pincel de selección para IA">
            <Paintbrush className="h-3.5 w-3.5" /> Selección IA
          </button>
          <button
            type="button"
            onClick={() => run("erase")}
            disabled={!hasAiStrokes || isWorking}
            title="Borra con IA lo marcado con Selección IA"
            className="rounded-md bg-red-600 px-2.5 py-1.5 text-[11px] font-bold hover:bg-red-500 disabled:opacity-35"
          >
            <Eraser className="mr-1 inline h-3.5 w-3.5" /> {busy === "erase" ? "Borrando..." : "Borrar selección"}
          </button>
          <button
            type="button"
            onClick={() => run("arrow")}
            disabled={!hasAiStrokes || isWorking}
            title="Añade flecha roja automática apuntando a lo marcado"
            className="rounded-md bg-amber-500 px-2.5 py-1.5 text-[11px] font-bold text-black hover:bg-amber-400 disabled:opacity-35"
          >
            <ArrowUpRight className="mr-1 inline h-3.5 w-3.5" /> {busy === "arrow" ? "Señalando..." : "Señalar con flecha"}
          </button>

          <span className="mx-1 h-5 w-px bg-white/20" />

          {/* Manual tools right next to Señalar con flecha */}
          <button type="button" onClick={() => setTool("pencil")} className={toolBtn(tool === "pencil")} title="Lápiz manual (pintar)">
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setTool("manual_arrow")} className={toolBtn(tool === "manual_arrow")} title="Flecha manual (mantén y arrastra)">
            <MoveUpRight className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setTool("rect")} className={toolBtn(tool === "rect")} title="Cuadrado / rectángulo (mantén y arrastra)">
            <Square className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setTool("circle")} className={toolBtn(tool === "circle")} title="Círculo / elipse (mantén y arrastra)">
            <Circle className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={() => setTool("manual_text")} className={toolBtn(tool === "manual_text")} title="Texto manual (clic en la imagen)">
            <Type className="h-3.5 w-3.5" />
          </button>

          {/* Color picker for manual tools */}
          {tool !== "ai_brush" && (
            <div className="ml-1 flex items-center gap-1 rounded-md bg-white/10 px-1.5 py-1">
              <input
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                aria-label="Color"
                className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
              />
              {QUICK_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-label={`Color ${c}`}
                  className="h-4 w-4 rounded-full border"
                  style={{
                    backgroundColor: c,
                    borderColor: color.toLowerCase() === c ? "#fff" : "rgba(255,255,255,0.3)",
                    transform: color.toLowerCase() === c ? "scale(1.15)" : undefined,
                  }}
                />
              ))}
            </div>
          )}

          {tool !== "manual_text" && (
            <label className="ml-1 inline-flex items-center gap-1.5 text-[11px] text-white/80">
              Grosor
              <input
                type="range"
                min={6}
                max={90}
                value={brush}
                onChange={(e) => setBrush(Number(e.target.value))}
                aria-label="Grosor"
                className="w-20"
              />
            </label>
          )}

          <button type="button" onClick={undo} disabled={!canUndo || isWorking} title="Deshacer (Ctrl+Z)" className={btn}>
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={redo} disabled={!canRedo || isWorking} title="Rehacer (Ctrl+Y)" className={btn}>
            <Redo2 className="h-3.5 w-3.5" />
          </button>
          <button type="button" onClick={clearCanvas} disabled={(!hasAiStrokes && !hasManualItems) || isWorking} title="Limpiar lienzo" className={btn}>
            <Trash2 className="h-3.5 w-3.5" />
          </button>

          {hasManualItems && (
            <button
              type="button"
              onClick={() => run("manual")}
              disabled={!!isWorking}
              className="ml-auto rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-bold hover:bg-emerald-500 disabled:opacity-35"
            >
              <Check className="mr-1 inline h-3.5 w-3.5" /> {busy === "manual" ? "Guardando..." : "Guardar dibujo en imagen"}
            </button>
          )}
        </div>

        {/* Row 2 (when manual_text active): text, font, size, outline */}
        {tool === "manual_text" && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-white/5 p-2">
            <input
              type="text"
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder="Texto a poner al hacer clic en la imagen…"
              className="min-w-[180px] flex-1 rounded-md border border-white/20 bg-white/10 px-2.5 py-1.5 text-xs text-white placeholder:text-white/50"
            />
            <select
              value={fontFamily}
              onChange={(e) => setFontFamily(e.target.value)}
              aria-label="Fuente"
              className="rounded-md border border-white/20 bg-neutral-900 px-2 py-1.5 text-xs text-white"
            >
              {FONT_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-white/80">
              Tamaño
              <input
                type="range"
                min={20}
                max={140}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-24"
              />
              <span className="w-7 text-right font-mono">{fontSize}</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-white/85">
              <input type="checkbox" checked={textOutline} onChange={(e) => setTextOutline(e.target.checked)} />
              Borde
            </label>
            <span className="text-[11px] text-white/60">Haz clic en la imagen para colocarlo</span>
          </div>
        )}

        {/* Row 3: Quick fixed-style text (house style) */}
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={overlayText}
            onChange={(e) => setOverlayText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isWorking) run("text");
            }}
            placeholder={hasAiStrokes ? "Texto fijo (blanco/negro) en la zona marcada…" : "Texto fijo (blanco/negro) abajo en la imagen…"}
            className="min-w-[200px] flex-1 rounded-md border border-white/20 bg-white/10 px-3 py-1.5 text-xs text-white placeholder:text-white/50"
          />
          <button
            type="button"
            onClick={() => run("text")}
            disabled={!!isWorking}
            title="Letras grandes blancas con borde negro grueso (estilo fijo)"
            className="rounded-md bg-white/15 px-3 py-1.5 text-[11px] font-bold hover:bg-white/25 disabled:opacity-35"
          >
            <Type className="mr-1 inline h-3.5 w-3.5" /> {busy === "text" ? "Escribiendo..." : "Texto estilo fijo"}
          </button>
        </div>

        {/* Row 4: AI cost (right, above modify button) + AI prompt */}
        <div className="flex justify-end">
          <div className="rounded-md bg-white/10 px-3 py-1 text-right text-[11px] leading-tight text-white/85" title="Gasto de IA acumulado">
            <div>
              Gasto IA en esta imagen: <strong className="text-white">${costUsd.toFixed(3)}</strong> (~{(costUsd * eurRate).toFixed(3)} €)
            </div>
            <div className="text-white/60">Total del vídeo: ${totalUsd.toFixed(3)} (~{(totalUsd * eurRate).toFixed(3)} €)</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !isWorking) run("edit");
            }}
            placeholder={hasAiStrokes ? "Qué cambiar con IA en la zona marcada…" : "Qué cambiar con IA en toda la imagen…"}
            className="min-w-[200px] flex-1 rounded-md border border-white/20 bg-white/10 px-3 py-1.5 text-xs text-white placeholder:text-white/50"
          />
          <button
            type="button"
            onClick={() => run("edit")}
            disabled={!!isWorking}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-[11px] font-bold hover:bg-blue-500 disabled:opacity-35"
          >
            <Wand2 className="mr-1 inline h-3.5 w-3.5" />
            {busy === "edit" ? "Editando..." : hasAiStrokes ? "Modificar zona con IA" : "Modificar imagen con IA"}
          </button>
        </div>
      </div>
    </div>
  );
}
