interface CpuGaugeProps {
  value: number;
  size?: "sm" | "md" | "lg";
  label?: string;
  sublabel?: string;
  active?: boolean;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = endAngle - startAngle <= 180 ? "0" : "1";
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 0 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function CpuGauge({
  value,
  size = "md",
  label,
  sublabel,
  active = false,
}: CpuGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const startAngle = -120;
  const endAngle = 120;
  const totalSpan = endAngle - startAngle;
  const valueAngle = startAngle + (clamped / 100) * totalSpan;

  const dims =
    size === "sm"
      ? { w: 108, h: 86, stroke: 7, r: 36, font: 16, needleLen: 27 }
      : size === "lg"
        ? { w: 186, h: 142, stroke: 10, r: 62, font: 26, needleLen: 48 }
        : { w: 144, h: 112, stroke: 8, r: 48, font: 20, needleLen: 37 };

  const cx = dims.w / 2;
  const cy = size === "sm" ? 48 : size === "lg" ? 80 : 64;

  const strokeColor =
    clamped >= 85
      ? "var(--danger)"
      : clamped >= 60
        ? "var(--warn)"
        : active || clamped > 2
          ? "var(--accent)"
          : "var(--ink-muted)";

  const ticks = [0, 25, 50, 75, 100];
  const minorTicks = [12.5, 37.5, 62.5, 87.5];
  const needleTip = polarToCartesian(cx, cy, dims.needleLen, valueAngle);

  return (
    <div className="inline-flex flex-col items-center select-none">
      <svg
        width={dims.w}
        height={dims.h}
        viewBox={`0 0 ${dims.w} ${dims.h}`}
        role="img"
        aria-label={`${label ? `${label}: ` : ""}Uso de CPU ${clamped.toFixed(0)} por ciento`}
        className="overflow-visible"
      >
        {/* Calibrated background track */}
        <path
          d={describeArc(cx, cy, dims.r, startAngle, endAngle)}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth={dims.stroke}
          strokeLinecap="round"
        />

        {/* High load zone marker (85-100%) */}
        <path
          d={describeArc(cx, cy, dims.r, startAngle + 0.85 * totalSpan, endAngle)}
          fill="none"
          stroke="var(--danger)"
          strokeOpacity={0.28}
          strokeWidth={dims.stroke}
          strokeLinecap="round"
        />

        {/* Active value arc */}
        {clamped > 0.5 && (
          <path
            d={describeArc(cx, cy, dims.r, startAngle, Math.max(startAngle + 1.5, valueAngle))}
            fill="none"
            stroke={strokeColor}
            strokeWidth={dims.stroke}
            strokeLinecap="round"
            style={{ transition: "stroke 200ms ease" }}
          />
        )}

        {/* Major ticks */}
        {ticks.map((pct) => {
          const ang = startAngle + (pct / 100) * totalSpan;
          const p1 = polarToCartesian(cx, cy, dims.r - dims.stroke / 2 - 2, ang);
          const p2 = polarToCartesian(cx, cy, dims.r - dims.stroke / 2 - 7, ang);
          return (
            <line
              key={pct}
              x1={p1.x}
              y1={p1.y}
              x2={p2.x}
              y2={p2.y}
              stroke="var(--border-strong)"
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          );
        })}

        {/* Minor ticks */}
        {size !== "sm" &&
          minorTicks.map((pct) => {
            const ang = startAngle + (pct / 100) * totalSpan;
            const p1 = polarToCartesian(cx, cy, dims.r - dims.stroke / 2 - 2, ang);
            const p2 = polarToCartesian(cx, cy, dims.r - dims.stroke / 2 - 5, ang);
            return (
              <line
                key={pct}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke="var(--border-subtle)"
                strokeWidth={1}
                strokeLinecap="round"
              />
            );
          })}

        {/* Mechanical needle */}
        <line
          x1={cx}
          y1={cy}
          x2={needleTip.x}
          y2={needleTip.y}
          stroke="var(--ink-primary)"
          strokeWidth={size === "sm" ? 1.8 : 2.2}
          strokeLinecap="round"
          style={{ transition: "all 280ms cubic-bezier(0.22, 1, 0.36, 1)" }}
        />
        <circle cx={cx} cy={cy} r={size === "sm" ? 3.2 : 4.2} fill="var(--ink-primary)" />
        <circle cx={cx} cy={cy} r={size === "sm" ? 1.3 : 1.7} fill="var(--bg-surface)" />

        {/* Center digital readout */}
        <text
          x={cx}
          y={cy + (size === "sm" ? 21 : size === "lg" ? 33 : 26)}
          textAnchor="middle"
          fill="var(--ink-primary)"
          fontSize={dims.font}
          fontWeight={700}
          className="tabular-nums"
          style={{ fontFamily: "IBM Plex Mono, monospace" }}
        >
          {clamped.toFixed(0)}%
        </text>
        {size !== "sm" && (
          <text
            x={cx}
            y={cy + (size === "lg" ? 47 : 38)}
            textAnchor="middle"
            fill="var(--ink-muted)"
            fontSize={10}
            fontWeight={600}
            letterSpacing="0.06em"
          >
            CPU
          </text>
        )}
      </svg>

      {label && (
        <span className="mt-0.5 text-center text-xs font-semibold" style={{ color: "var(--ink-primary)" }}>
          {label}
        </span>
      )}
      {sublabel && (
        <span className="text-center text-[11px] tabular-nums" style={{ color: "var(--ink-secondary)" }}>
          {sublabel}
        </span>
      )}
    </div>
  );
}
