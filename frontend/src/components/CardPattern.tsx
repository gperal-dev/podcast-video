const LIGHT_PALETTES: { bg: string; pattern: string }[] = [
  { bg: "#E0F2FE", pattern: "#0284C7" },
  { bg: "#DCFCE7", pattern: "#16A34A" },
  { bg: "#FEF3C7", pattern: "#D97706" },
  { bg: "#F3E8FF", pattern: "#9333EA" },
  { bg: "#FFE4E6", pattern: "#E11D48" },
  { bg: "#E0E7FF", pattern: "#4F46E5" },
  { bg: "#CCFBF1", pattern: "#0D9488" },
  { bg: "#FFEDD5", pattern: "#EA580C" },
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function CardPattern({ seed }: { seed: string }) {
  const h = hashString(seed);
  const palette = LIGHT_PALETTES[h % LIGHT_PALETTES.length];
  const patternKind = h % 4;
  const patId = `pat_${seed.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ backgroundColor: palette.bg }}
    >
      <svg className="h-full w-full" xmlns="http://www.w3.org/2000/svg">
        <defs>
          {patternKind === 0 && (
            <pattern id={patId} width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="6" cy="6" r="2.5" fill={palette.pattern} fillOpacity="0.22" />
              <circle cx="18" cy="18" r="2.5" fill={palette.pattern} fillOpacity="0.22" />
            </pattern>
          )}
          {patternKind === 1 && (
            <pattern
              id={patId}
              width="20"
              height="20"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(35)"
            >
              <line x1="0" y1="0" x2="0" y2="20" stroke={palette.pattern} strokeOpacity="0.2" strokeWidth="4" />
            </pattern>
          )}
          {patternKind === 2 && (
            <pattern id={patId} width="28" height="28" patternUnits="userSpaceOnUse">
              <path
                d="M 28 0 L 0 0 0 28"
                fill="none"
                stroke={palette.pattern}
                strokeOpacity="0.18"
                strokeWidth="2"
              />
            </pattern>
          )}
          {patternKind === 3 && (
            <pattern id={patId} width="32" height="32" patternUnits="userSpaceOnUse">
              <polygon
                points="16,4 28,26 4,26"
                fill="none"
                stroke={palette.pattern}
                strokeOpacity="0.2"
                strokeWidth="2"
              />
            </pattern>
          )}
        </defs>
        <rect width="100%" height="100%" fill={`url(#${patId})`} />
      </svg>
    </div>
  );
}
