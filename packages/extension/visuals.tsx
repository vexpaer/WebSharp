import type { UiStyle } from "./theme";

function buildRoundedStarCubics(
  lobes: number,
  outerR: number,
  innerR: number,
  outerRound: number,
  innerRound: number,
  rotDeg = 0,
) {
  const m = lobes * 2;
  const rot = (rotDeg * Math.PI) / 180;
  const verts: [number, number][] = [];
  const rounds: number[] = [];
  for (let i = 0; i < m; i++) {
    const a = (i / m) * Math.PI * 2 + rot;
    const isOut = i % 2 === 0;
    verts.push([
      50 + (isOut ? outerR : innerR) * Math.cos(a),
      50 + (isOut ? outerR : innerR) * Math.sin(a),
    ]);
    rounds.push(isOut ? outerRound : innerRound);
  }
  const cmds = [];
  for (let i = 0; i < m; i++) {
    const prev = verts[(i + m - 1) % m],
      curr = verts[i],
      next = verts[(i + 1) % m];
    const dx1 = prev[0] - curr[0],
      dy1 = prev[1] - curr[1];
    const dx2 = next[0] - curr[0],
      dy2 = next[1] - curr[1];
    const len1 = Math.hypot(dx1, dy1),
      len2 = Math.hypot(dx2, dy2);
    const u1x = dx1 / len1,
      u1y = dy1 / len1,
      u2x = dx2 / len2,
      u2y = dy2 / len2;
    const dot = Math.max(-0.9999, Math.min(0.9999, u1x * u2x + u1y * u2y));
    const halfAngle = Math.acos(dot) / 2,
      tanHalf = Math.tan(halfAngle);
    const cut = Math.min(
      rounds[i] / Math.max(0.05, tanHalf),
      len1 * 0.495,
      len2 * 0.495,
    );
    const arcR = cut * tanHalf,
      sweep = Math.PI - 2 * halfAngle,
      handle = (4 / 3) * Math.tan(sweep / 4) * arcR;
    const t1x = curr[0] + u1x * cut,
      t1y = curr[1] + u1y * cut;
    const t2x = curr[0] + u2x * cut,
      t2y = curr[1] + u2y * cut;
    cmds.push({
      t1x,
      t1y,
      c1x: t1x - u1x * handle,
      c1y: t1y - u1y * handle,
      c2x: t2x - u2x * handle,
      c2y: t2y - u2y * handle,
      t2x,
      t2y,
    });
  }
  return cmds;
}

function cubicsToSvgPath(
  cmds: ReturnType<typeof buildRoundedStarCubics>,
): string {
  let d = `M${cmds[0].t1x.toFixed(2)} ${cmds[0].t1y.toFixed(2)}`;
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    if (i > 0) d += ` L${c.t1x.toFixed(2)} ${c.t1y.toFixed(2)}`;
    d += ` C${c.c1x.toFixed(2)} ${c.c1y.toFixed(2)} ${c.c2x.toFixed(2)} ${c.c2y.toFixed(2)} ${c.t2x.toFixed(2)} ${c.t2y.toFixed(2)}`;
  }
  return d + " Z";
}

function buildSquirclePath(r: number, n: number): string {
  const steps = 64,
    pts: string[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2,
      ca = Math.cos(a),
      sa = Math.sin(a);
    pts.push(
      `${i === 0 ? "M" : "L"}${(50 + r * Math.sign(ca) * Math.pow(Math.abs(ca), 2 / n)).toFixed(2)} ${(50 + r * Math.sign(sa) * Math.pow(Math.abs(sa), 2 / n)).toFixed(2)}`,
    );
  }
  return pts.join(" ") + " Z";
}

export const SHAPE_COOKIE_7 = cubicsToSvgPath(
  buildRoundedStarCubics(7, 47.5, 38.0, 14.5, 11.5, -90),
);
export const SHAPE_CLOVER_4 = cubicsToSvgPath(
  buildRoundedStarCubics(4, 47.5, 31.0, 19.5, 9.5, 45),
);
export const SHAPE_SQUIRCLE = buildSquirclePath(44.5, 3.4);
export const SHAPE_CIRCLE = "M50 6 A44 44 0 1 1 49.99 6 Z";

export function BrandMark({ size = 26 }: { size?: number }) {
  const iconSize = Math.round(size * 0.52);
  return (
    <span
      className="ws-brand-mark"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.32),
      }}
    >
      <svg
        width={iconSize}
        height={iconSize}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <path
          d="M4.5 7.5L8.2 16.5L12 9.5L15.8 16.5L19.5 7.5"
          stroke="currentColor"
          strokeWidth="2.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

export function M3StatusBadge({
  kind,
  styleMode,
  size = "lg",
}: {
  kind: "ok" | "idle" | "off" | "err";
  styleMode: UiStyle;
  size?: "lg" | "md" | "sm" | "xs";
}) {
  const isM3 = styleMode === "m3e";
  let shape = isM3 ? SHAPE_COOKIE_7 : SHAPE_CIRCLE;
  let fill = "var(--ok-petal)";
  let fg = "var(--ok)";
  let cls = "is-running";

  if (kind === "idle") {
    shape = isM3 ? SHAPE_CLOVER_4 : SHAPE_CIRCLE;
    fill = "var(--tonal-strong)";
    fg = "var(--primary)";
    cls = "is-idle";
  } else if (kind === "off") {
    shape = isM3 ? SHAPE_SQUIRCLE : SHAPE_CIRCLE;
    fill = "var(--off-petal)";
    fg = "var(--muted)";
    cls = "is-off";
  } else if (kind === "err") {
    shape = isM3 ? SHAPE_SQUIRCLE : SHAPE_CIRCLE;
    fill = "var(--err-petal)";
    fg = "var(--err)";
    cls = "is-off";
  }

  return (
    <div className={`ws-badge-wrap size-${size} ${cls}`}>
      <div className="ws-badge-halo" />
      <svg viewBox="0 0 100 100" className="ws-badge-shape" aria-hidden="true">
        <path d={shape} fill={fill} />
      </svg>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="ws-badge-glyph"
        aria-hidden="true"
      >
        {kind === "ok" && (
          <path
            d="M5.5 12.6l4.2 4.2L18.5 8"
            stroke={fg}
            strokeWidth="2.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {kind === "idle" && (
          <path
            d="M15.8 14A5.8 5.8 0 0 1 10 6.2a5.8 5.8 0 1 0 7.8 7.8z"
            stroke={fg}
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {kind === "off" && (
          <path
            d="M2 2l20 20M8.5 16.7a5 5 0 0 1 7 0M5 12.6a10 10 0 0 1 5.2-2.4"
            stroke={fg}
            strokeWidth="2.3"
            strokeLinecap="round"
          />
        )}
        {kind === "err" && (
          <path
            d="M18.36 6.64a9 9 0 1 1-12.73 0M12 2v10"
            stroke={fg}
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        )}
      </svg>
    </div>
  );
}

/** 270° open-bottom radial arc gauge adapting cleanly to M3E, Minimal, and iOS Liquid Glass. */
export function ArcGauge({
  id,
  value,
  label,
  sub,
  styleMode,
  dark,
  compact = false,
}: {
  id: string;
  value: number | null | undefined;
  label: string;
  sub?: string;
  styleMode: UiStyle;
  dark: boolean;
  compact?: boolean;
}) {
  const hasVal = typeof value === "number" && Number.isFinite(value);
  const pct = hasVal ? Math.max(0, Math.min(100, Math.round(value))) : 0;
  const cx = 60,
    cy = 58,
    r = 42,
    sw = compact ? 13 : 12;
  const startDeg = 135,
    sweepDeg = 270;
  const rad = (d: number) => (d * Math.PI) / 180;
  const pt = (rr: number, deg: number): [number, number] => [
    cx + rr * Math.cos(rad(deg)),
    cy + rr * Math.sin(rad(deg)),
  ];
  const arcPath = (rr: number, a0: number, a1: number) => {
    const [x0, y0] = pt(rr, a0),
      [x1, y1] = pt(rr, a1);
    const large = a1 - a0 > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${rr} ${rr} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const totalLen = 2 * Math.PI * r * (sweepDeg / 360);
  const fillLen = hasVal ? (totalLen * pct) / 100 : 0;
  const mainD = arcPath(r, startDeg, startDeg + sweepDeg);
  const rOut = r + sw / 2,
    rIn = r - sw / 2;
  const [ix0, iy0] = pt(rIn, startDeg);
  const [ix1, iy1] = pt(rIn, startDeg + sweepDeg);
  const outlineD = [
    arcPath(rOut, startDeg, startDeg + sweepDeg),
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${rIn} ${rIn} 0 1 0 ${ix0.toFixed(2)} ${iy0.toFixed(2)}`,
    "Z",
  ].join(" ");
  const gradId = `wsArc_${id}`;

  return (
    <div className={`ws-gauge-tile ${compact ? "is-compact" : ""}`}>
      <div className={`ws-arc-wrap ${compact ? "is-compact" : ""}`}>
        <svg
          className="ws-arc-svg"
          viewBox="0 0 120 106"
          aria-label={`${label} ${hasVal ? pct + "%" : "—"}`}
        >
          {styleMode === "minimal" ? (
            <>
              <path
                d={outlineD}
                fill="none"
                stroke="var(--fg)"
                strokeOpacity="0.32"
                strokeWidth="1.35"
                strokeLinejoin="miter"
              />
              {hasVal && (
                <path
                  d={mainD}
                  fill="none"
                  stroke="var(--primary)"
                  strokeWidth={sw}
                  strokeLinecap="butt"
                  strokeDasharray={`${fillLen.toFixed(2)} ${(totalLen + 4).toFixed(2)}`}
                />
              )}
            </>
          ) : styleMode === "glass" ? (
            <>
              <defs>
                <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="var(--primary)" />
                  <stop offset="100%" stopColor="var(--gw-orb3)" />
                </linearGradient>
              </defs>
              <path
                d={mainD}
                fill="none"
                stroke={
                  dark ? "rgba(255,255,255,0.13)" : "rgba(255,255,255,0.58)"
                }
                strokeWidth={sw}
                strokeLinecap="round"
              />
              <path
                d={mainD}
                fill="none"
                stroke={
                  dark ? "rgba(255,255,255,0.16)" : "rgba(18,28,60,0.08)"
                }
                strokeWidth="1"
                strokeLinecap="round"
              />
              {hasVal && (
                <path
                  d={mainD}
                  fill="none"
                  stroke={`url(#${gradId})`}
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeDasharray={`${fillLen.toFixed(2)} ${(totalLen + 4).toFixed(2)}`}
                  style={{
                    filter:
                      "drop-shadow(0 0 7px color-mix(in srgb, var(--primary) 48%, transparent))",
                  }}
                />
              )}
            </>
          ) : (
            <>
              <path
                d={mainD}
                fill="none"
                stroke="var(--surface-mid)"
                strokeWidth={sw}
                strokeLinecap="round"
              />
              {hasVal && (
                <path
                  d={mainD}
                  fill="none"
                  stroke="var(--primary)"
                  strokeWidth={sw}
                  strokeLinecap="round"
                  strokeDasharray={`${fillLen.toFixed(2)} ${(totalLen + 4).toFixed(2)}`}
                />
              )}
            </>
          )}
        </svg>
        <div className="ws-arc-num">
          {hasVal ? (
            <>
              {pct}
              <small>%</small>
            </>
          ) : (
            "—"
          )}
        </div>
      </div>
      <div className="ws-arc-meta">
        <span>{label}</span>
        {sub && <span className="ws-mono">{sub}</span>}
      </div>
    </div>
  );
}

export function GlassWallpaper({ scoped = false }: { scoped?: boolean }) {
  return (
    <div
      className={`ws-glass-wallpaper ${scoped ? "is-scoped" : ""}`}
      aria-hidden="true"
    >
      <svg
        className="ws-glass-wallpaper-svg"
        viewBox="0 0 1440 900"
        preserveAspectRatio="none"
      >
        <defs>
          <linearGradient id="wsGwRib1" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--gw-orb1)" stopOpacity="0.7" />
            <stop offset="55%" stopColor="var(--gw-orb2)" stopOpacity="0.5" />
            <stop offset="100%" stopColor="var(--gw-orb3)" stopOpacity="0.6" />
          </linearGradient>
          <linearGradient id="wsGwRib2" x1="1" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--gw-orb3)" stopOpacity="0.6" />
            <stop offset="100%" stopColor="var(--gw-orb4)" stopOpacity="0.5" />
          </linearGradient>
        </defs>
        <path
          d="M-80 260 C 260 60, 560 480, 960 220 C 1200 60, 1360 160, 1540 90 L 1540 420 C 1220 520, 860 300, 480 540 C 200 710, 40 520, -80 560 Z"
          fill="url(#wsGwRib1)"
        />
        <path
          d="M-80 760 C 280 560, 620 820, 1020 580 C 1260 440, 1400 560, 1540 480 L 1540 940 L -80 940 Z"
          fill="url(#wsGwRib2)"
        />
      </svg>
    </div>
  );
}
