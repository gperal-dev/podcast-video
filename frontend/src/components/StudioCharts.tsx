import type { TelemetryHistoryPoint } from "../types";

export function LiveCpuChart({
  history,
  height = 148,
}: {
  history: TelemetryHistoryPoint[];
  height?: number;
}) {
  const width = 520;
  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 22;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const pts = history.length > 0 ? history : [{ ts: "", system_cpu_pct: 0, app_cpu_pct: 0, ram_pct: 0 }];
  const denom = Math.max(1, pts.length - 1);

  const sysPoints = pts
    .map((p, idx) => {
      const x = padL + (idx / denom) * plotW;
      const y = padT + plotH - (Math.min(100, Math.max(0, p.system_cpu_pct)) / 100) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const appPoints = pts
    .map((p, idx) => {
      const x = padL + (idx / denom) * plotW;
      const y = padT + plotH - (Math.min(100, Math.max(0, p.app_cpu_pct)) / 100) * plotH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const areaPath =
    pts.length > 1
      ? `M ${padL},${padT + plotH} L ${appPoints.split(" ").join(" L ")} L ${(padL + plotW).toFixed(1)},${padT + plotH} Z`
      : "";

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label="Histórico reciente de uso de CPU"
      >
        {[0, 25, 50, 75, 100].map((v) => {
          const y = padT + plotH - (v / 100) * plotH;
          return (
            <g key={v}>
              <line
                x1={padL}
                y1={y}
                x2={padL + plotW}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth="1"
                strokeDasharray={v === 0 ? undefined : "3 3"}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--ink-muted)"
                className="tabular-nums"
              >
                {v}%
              </text>
            </g>
          );
        })}

        {areaPath && <path d={areaPath} fill="var(--accent)" fillOpacity="0.14" />}

        {pts.length > 1 && (
          <>
            <polyline
              fill="none"
              stroke="var(--ink-secondary)"
              strokeWidth="1.5"
              strokeDasharray="4 3"
              points={sysPoints}
            />
            <polyline
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.2"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={appPoints}
            />
          </>
        )}

        <text x={padL} y={height - 5} fontSize="10" fill="var(--ink-muted)">
          -3 min
        </text>
        <text x={padL + plotW} y={height - 5} textAnchor="end" fontSize="10" fill="var(--ink-muted)">
          Ahora
        </text>
      </svg>

      <div className="mt-1 flex items-center gap-4 text-[11px]" style={{ color: "var(--ink-secondary)" }}>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-0.5 w-3" style={{ backgroundColor: "var(--accent)" }} />
          Carga estudio
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block h-0.5 w-3 border-t border-dashed"
            style={{ borderColor: "var(--ink-secondary)" }}
          />
          CPU total equipo
        </span>
      </div>
    </div>
  );
}

export interface BarTrendPoint {
  label: string;
  value: number;
  secondary?: string;
}

export function BarTrendChart({
  data,
  valueFormatter,
  height = 190,
}: {
  data: BarTrendPoint[];
  valueFormatter: (v: number) => string;
  height?: number;
}) {
  if (data.length === 0) {
    return (
      <div
        className="flex h-40 items-center justify-center text-xs"
        style={{ color: "var(--ink-muted)" }}
      >
        Sin datos registrados en este periodo.
      </div>
    );
  }

  const width = 560;
  const padL = 48;
  const padR = 12;
  const padT = 14;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const maxVal = Math.max(0.0001, ...data.map((d) => d.value));
  const step = plotW / data.length;
  const barW = Math.max(8, Math.min(34, step * 0.62));

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-auto w-full" role="img" aria-label="Evolución de costes">
      {[0, 0.5, 1].map((frac) => {
        const y = padT + plotH - frac * plotH;
        const val = maxVal * frac;
        return (
          <g key={frac}>
            <line
              x1={padL}
              y1={y}
              x2={padL + plotW}
              y2={y}
              stroke="var(--border-subtle)"
              strokeWidth="1"
              strokeDasharray={frac === 0 ? undefined : "3 3"}
            />
            <text
              x={padL - 6}
              y={y + 3}
              textAnchor="end"
              fontSize="10"
              fill="var(--ink-muted)"
              className="tabular-nums"
            >
              {valueFormatter(val)}
            </text>
          </g>
        );
      })}

      {data.map((d, idx) => {
        const barH = Math.max(2, (d.value / maxVal) * plotH);
        const x = padL + idx * step + (step - barW) / 2;
        const y = padT + plotH - barH;
        const showLabel = data.length <= 12 || idx % Math.ceil(data.length / 8) === 0 || idx === data.length - 1;
        return (
          <g key={`${d.label}-${idx}`}>
            <title>
              {d.label}: {valueFormatter(d.value)}
              {d.secondary ? ` (${d.secondary})` : ""}
            </title>
            <rect
              x={x}
              y={y}
              width={barW}
              height={barH}
              rx={2}
              fill="var(--accent)"
              fillOpacity={0.88}
            />
            {showLabel && (
              <text
                x={x + barW / 2}
                y={height - 8}
                textAnchor="middle"
                fontSize="10"
                fill="var(--ink-muted)"
                className="tabular-nums"
              >
                {d.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function HorizontalBarChart({
  items,
  valueFormatter,
}: {
  items: { label: string; value: number; hint?: string }[];
  valueFormatter: (v: number) => string;
}) {
  if (items.length === 0) {
    return (
      <div className="py-8 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
        Todavía no hay métricas disponibles.
      </div>
    );
  }
  const maxVal = Math.max(0.0001, ...items.map((x) => x.value));
  return (
    <div className="space-y-3">
      {items.map((item) => {
        const pct = Math.min(100, Math.max(2, (item.value / maxVal) * 100));
        return (
          <div key={item.label} className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium" style={{ color: "var(--ink-primary)" }}>
                {item.label}
              </span>
              <span className="shrink-0 font-mono tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                {valueFormatter(item.value)}
                {item.hint ? ` · ${item.hint}` : ""}
              </span>
            </div>
            <div
              className="h-2 w-full overflow-hidden rounded-sm"
              style={{ backgroundColor: "var(--bg-subtle)" }}
            >
              <div
                className="h-full rounded-sm transition-all duration-300"
                style={{ width: `${pct}%`, backgroundColor: "var(--accent)" }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

const MODEL_COLORS = ["#D94F1E", "#1E5A8A", "#157A4B", "#B56A00", "#525660", "#7C808B"];

export function ModelDonutChart({
  slices,
  valueFormatter,
}: {
  slices: { label: string; value: number }[];
  valueFormatter: (v: number) => string;
}) {
  const total = slices.reduce((acc, s) => acc + Math.max(0, s.value), 0);
  if (total <= 0) {
    return (
      <div className="py-8 text-center text-xs" style={{ color: "var(--ink-muted)" }}>
        Sin gasto de modelos OpenRouter registrado en este periodo.
      </div>
    );
  }

  const r = 46;
  const cx = 60;
  const cy = 60;
  const circ = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row">
      <svg width="120" height="120" viewBox="0 0 120 120" className="shrink-0" role="img" aria-label="Distribución de gasto por modelo">
        <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--bg-subtle)" strokeWidth="14" />
        {slices.map((s, idx) => {
          const frac = Math.max(0, s.value) / total;
          const len = frac * circ;
          const dashOffset = -offset;
          offset += len;
          return (
            <circle
              key={s.label}
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={MODEL_COLORS[idx % MODEL_COLORS.length]}
              strokeWidth="14"
              strokeDasharray={`${len} ${circ - len}`}
              strokeDashoffset={dashOffset}
              transform={`rotate(-90 ${cx} ${cy})`}
            >
              <title>
                {s.label}: {valueFormatter(s.value)} ({(frac * 100).toFixed(1)}%)
              </title>
            </circle>
          );
        })}
      </svg>

      <div className="min-w-0 flex-1 space-y-2 text-xs">
        {slices.map((s, idx) => {
          const pct = (Math.max(0, s.value) / total) * 100;
          const shortName = s.label.includes("/") ? s.label.split("/").slice(1).join("/") : s.label;
          return (
            <div key={s.label} className="flex items-center justify-between gap-2" title={s.label}>
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-xs"
                  style={{ backgroundColor: MODEL_COLORS[idx % MODEL_COLORS.length] }}
                />
                <span className="truncate font-mono" style={{ color: "var(--ink-primary)" }}>
                  {shortName}
                </span>
              </div>
              <span className="shrink-0 font-mono tabular-nums" style={{ color: "var(--ink-secondary)" }}>
                {valueFormatter(s.value)} ({pct.toFixed(0)}%)
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
