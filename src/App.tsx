import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { EmberEngine, FRP_COLORS } from './engine';
import {
  BIOME_LABELS,
  REGIME_LABELS,
  REGION_LABELS,
  SEVERITY_TIERS,
  isWildfire,
  type DirectionBasis,
  type DriverRegime,
  type FilterState,
  type LayoutMode,
  type RegionFilter,
  type ScaleMode,
  type SeverityTier,
  type SplitKey,
  type ViewMode,
  type Wildfire,
} from './types';

const PANEL_W = 340;
const WIDE_BREAKPOINT = 900;
const VIEWER_INSETS = { top: 56, bottom: 52, left: 28 } as const;
const MOBILE_INSETS = { top: 48, right: 12, bottom: 48, left: 12 } as const;

type PaneMode = 'canvas' | 'both' | 'controls';
type DataStatus = 'loading' | 'live' | 'error';

const MIN_YEAR = 2002;
const MAX_YEAR = 2026;
const DEFAULT_INTENSITY = 0.72;

const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  'aria-hidden': true,
} as const;

const PANE_OPTIONS: ReadonlyArray<{ value: PaneMode; label: string; icon: ReactNode }> = [
  {
    value: 'canvas',
    label: 'Canvas only',
    icon: (
      <svg {...iconProps}>
        <rect x="3" y="3" width="14" height="14" rx="2" fill="currentColor" fillOpacity="0.25" />
      </svg>
    ),
  },
  {
    value: 'both',
    label: 'Canvas and controls',
    icon: (
      <svg {...iconProps}>
        <rect x="3" y="3" width="14" height="14" rx="2" />
        <path d="M3 11h14" />
        <rect x="3" y="3" width="14" height="8" rx="2" fill="currentColor" fillOpacity="0.25" />
      </svg>
    ),
  },
  {
    value: 'controls',
    label: 'Controls only',
    icon: (
      <svg {...iconProps}>
        <path d="M4 6h12M4 10h12M4 14h12" strokeLinecap="round" />
      </svg>
    ),
  },
];

const SPEED_OPTIONS = [
  { label: 'Slower', rate: 2.0, dur: 1.6 },
  { label: 'Normal', rate: 4.0, dur: 0.95 },
  { label: 'Faster', rate: 7.0, dur: 0.65 },
] as const;

const VIEW_OPTIONS = [
  { value: 'direct', label: 'Direct' },
  { value: 'true', label: 'True' },
  { value: 'frp', label: 'Flare' },
  { value: 'weather', label: 'Wind' },
  { value: 'map', label: 'Map' },
] as const satisfies ReadonlyArray<{ value: ViewMode; label: string }>;

const SCALE_OPTIONS = [
  { value: 'real', label: 'Actual' },
  { value: 'equal', label: 'Area' },
  { value: 'distance', label: 'Distance' },
] as const satisfies ReadonlyArray<{ value: ScaleMode; label: string }>;

const DIRECTION_OPTIONS = [
  { value: 'wind', label: 'Wind' },
  { value: 'endpoint', label: 'End point' },
  { value: 'initial', label: 'Initial' },
] as const satisfies ReadonlyArray<{ value: DirectionBasis; label: string }>;

const LEGEND = [
  { color: FRP_COLORS.low, label: 'Low' },
  { color: FRP_COLORS.mod, label: 'High' },
  { color: FRP_COLORS.high, label: 'Intense' },
  { color: FRP_COLORS.extreme, label: 'Firestorm' },
] as const;

const LAYOUT_OPTIONS = [
  { value: 'unified', label: 'Unified' },
  { value: 'split', label: 'Split' },
] as const satisfies ReadonlyArray<{ value: LayoutMode; label: string }>;

const SPLIT_OPTIONS: ReadonlyArray<{ value: SplitKey; label: string; title: string }> = [
  { value: 'region', label: 'Region', title: 'Six global wildfire regions' },
  { value: 'regime', label: 'Regime', title: 'Wind-driven, Plume/PyroCb, Drought, Topography' },
  { value: 'biome', label: 'Biome', title: 'Dominant fuel biome' },
  { value: 'severity', label: 'Severity', title: 'MTBS high-severity burn tiers' },
  { value: 'era', label: 'Era', title: '2002–2015, 2016–2020, 2021–2025' },
  { value: 'weather', label: 'VPD', title: 'ERA5 Vapor Pressure Deficit forcing tiers' },
];

const REGION_OPTIONS: ReadonlyArray<{ value: RegionFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'WUS', label: 'West US' },
  { value: 'CAN', label: 'Canada' },
  { value: 'AUS', label: 'Australia' },
  { value: 'MED', label: 'Med.' },
  { value: 'OTHER', label: 'Global' },
];

const REGIME_FILTER_OPTIONS: ReadonlyArray<{ value: DriverRegime | 'all'; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'wind', label: 'Wind' },
  { value: 'plume', label: 'PyroCb' },
  { value: 'drought', label: 'Drought' },
  { value: 'topo', label: 'Topo' },
];

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (v: T) => void;
}) {
  const compact = options.length > 4;
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-9 gap-0.5 rounded-lg bg-white/[0.04] p-0.5 ring-1 ring-white/10"
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            id={`btn-${label.toLowerCase().replace(/\s+/g, '-')}-${o.value}`}
            type="button"
            title={o.label}
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={`flex-1 whitespace-nowrap rounded-md font-medium transition-all duration-200 ${
              compact ? 'px-1 text-[10px] tracking-normal' : 'px-2 text-[11px] tracking-wide'
            } ${
              active
                ? 'bg-orange-500/30 text-orange-100 ring-1 ring-orange-400/40'
                : 'text-slate-400 hover:bg-white/5 hover:text-white'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-500">{title}</h2>
      {children}
    </section>
  );
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<EmberEngine | null>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const methodDialogRef = useRef<HTMLDialogElement>(null);

  const [data, setData] = useState<Wildfire[]>([]);
  const [status, setStatus] = useState<DataStatus>('loading');
  const [mode, setMode] = useState<ViewMode>('direct');
  const [layout, setLayout] = useState<LayoutMode>('unified');
  const [splitBy, setSplitBy] = useState<SplitKey>('regime');
  const [scale, setScale] = useState<ScaleMode>('real');
  const [directionBy, setDirectionBy] = useState<DirectionBasis>('endpoint');
  const [region, setRegion] = useState<RegionFilter>('all');
  const [regime, setRegime] = useState<DriverRegime | 'all'>('all');
  const [yearMin, setYearMin] = useState(MIN_YEAR);
  const [yearMax, setYearMax] = useState(MAX_YEAR);
  const [severities, setSeverities] = useState<readonly SeverityTier[]>(SEVERITY_TIERS);
  const [intensity, setIntensity] = useState(DEFAULT_INTENSITY);
  const [progress, setProgress] = useState(1);

  const [pane, setPane] = useState<PaneMode>('both');
  const [hovered, setHovered] = useState<Wildfire | null>(null);
  const [visible, setVisible] = useState({ count: 0, totalHa: 0 });
  const [wide, setWide] = useState(() => window.innerWidth >= WIDE_BREAKPOINT);
  const [menuOpen, setMenuOpen] = useState(true);
  const menuOpenRef = useRef(true);
  const autoPlayedRef = useRef(false);

  const [playState, setPlayState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [speedIdx, setSpeedIdx] = useState(1);
  const [playLabel, setPlayLabel] = useState<string | null>(null);

  const filters: FilterState = useMemo(
    () => ({ region, yearMin, yearMax, severities, regime }),
    [region, yearMin, yearMax, severities, regime],
  );

  // Engine lifecycle
  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    const engine = new EmberEngine(canvas, {
      onHover: setHovered,
      onSelect: () => {},
      onVisibleCount: (count, totalHa) => setVisible({ count, totalHa }),
      onPlayClock: setPlayLabel,
      onPlayEnd: () => setPlayState('idle'),
    });
    engineRef.current = engine;
    const fit = () => {
      const isWide = window.innerWidth >= WIDE_BREAKPOINT;
      setWide(isWide);
      engine.setInsets(isWide ? { ...VIEWER_INSETS, right: PANEL_W } : MOBILE_INSETS);
      engine.setShift(isWide && !menuOpenRef.current ? (PANEL_W - VIEWER_INSETS.left) / 2 : 0);
    };
    fit();
    engine.start();
    const ro = new ResizeObserver(() => {
      engine.resize();
      fit();
    });
    ro.observe(stage);
    return () => {
      ro.disconnect();
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    menuOpenRef.current = menuOpen;
    if (window.innerWidth >= WIDE_BREAKPOINT) {
      engineRef.current?.setShift(menuOpen ? 0 : (PANEL_W - VIEWER_INSETS.left) / 2);
    }
  }, [menuOpen]);

  useEffect(() => {
    engineRef.current?.setData(data);
    engineRef.current?.setView({ mode, layout, splitBy, scale, directionBy, colorBy: 'frp', filters, progress, showWeatherOverlay: true, showVenation: true });
    // First load: start the smooth chronological timelapse straight away (like Vortex)
    if (data.length > 0 && !autoPlayedRef.current) {
      autoPlayedRef.current = true;
      const sp = SPEED_OPTIONS[speedIdx];
      engineRef.current?.playStart(sp.rate, sp.dur);
      setPlayState('playing');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  useEffect(() => {
    engineRef.current?.setView({ mode, layout, splitBy, scale, directionBy, colorBy: 'frp', filters, progress, showWeatherOverlay: true, showVenation: true });
  }, [mode, layout, splitBy, scale, directionBy, filters, progress]);

  useEffect(() => {
    engineRef.current?.setIntensity(intensity);
  }, [intensity]);

  // Fetch static wildfire dataset
  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${import.meta.env.BASE_URL}wildfires.json`, { signal: ctrl.signal });
        if (!res.ok) throw new Error('HTTP error');
        const json: unknown = await res.json();
        if (!Array.isArray(json)) throw new Error('Invalid JSON');
        const valid = json.filter(isWildfire);
        if (valid.length === 0) throw new Error('Empty dataset');
        setData(valid);
        setStatus('live');
      } catch {
        if (!ctrl.signal.aborted) setStatus('error');
      }
    })();
    return () => ctrl.abort();
  }, []);

  const startPlay = () => {
    const sp = SPEED_OPTIONS[speedIdx];
    engineRef.current?.playStart(sp.rate, sp.dur);
    setPlayState('playing');
  };
  const togglePlay = () => {
    if (playState === 'idle') startPlay();
    else setPlayState(engineRef.current?.playToggle() ? 'playing' : 'paused');
  };
  const stopPlay = () => {
    engineRef.current?.playStop();
    setPlayState('idle');
  };
  const changeSpeed = (i: number) => {
    setSpeedIdx(i);
    engineRef.current?.playSetSpeed(SPEED_OPTIONS[i].rate, SPEED_OPTIONS[i].dur);
  };

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    const r = stageRef.current?.getBoundingClientRect();
    engineRef.current?.setPointer(e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0));
    const tip = tooltipRef.current;
    if (tip) {
      const w = 276;
      const h = tip.offsetHeight || 220;
      const x = Math.min(e.clientX + 18, window.innerWidth - w - 12);
      const y = Math.min(e.clientY + 18, window.innerHeight - h - 12);
      tip.style.transform = `translate(${x}px, ${y}px)`;
    }
  }, []);

  const onPointerLeave = useCallback(() => engineRef.current?.setPointer(null), []);

  const toggleSeverity = (tier: SeverityTier) => {
    setSeverities((prev) => {
      if (!prev.includes(tier)) return SEVERITY_TIERS.filter((t) => t === tier || prev.includes(t));
      return prev.length > 1 ? prev.filter((t) => t !== tier) : prev;
    });
  };

  return (
    <main
      className="relative flex h-full w-full select-none flex-col bg-[#08090C] min-[900px]:relative min-[900px]:block"
      onPointerMove={onPointerMove}
      onPointerDown={onPointerMove}
      onPointerLeave={onPointerLeave}
    >
      {/* Canvas Stage */}
      <div
        ref={stageRef}
        className={`relative overflow-hidden min-[900px]:absolute min-[900px]:inset-0 min-[900px]:block min-[900px]:h-auto min-[900px]:min-h-0 ${
          pane === 'both'
            ? 'h-[50dvh] min-h-[260px] shrink-0'
            : pane === 'canvas'
              ? 'min-h-0 flex-1'
              : 'hidden'
        }`}
      >
        <canvas
          ref={canvasRef}
          id="ember-canvas"
          aria-label="Global wildfire isochrone and meteorological visualization"
          className="absolute inset-0 block"
        />

        {/* Top-left floating title block (compact stacked layout) */}
        <header className="em-fade-in pointer-events-none absolute left-3 top-3 flex flex-col gap-0.5 min-[900px]:left-6 min-[900px]:top-5">
          <h1 className="text-sm font-light tracking-[0.45em] text-orange-100/90 min-[900px]:text-lg">
            EMBER
          </h1>
          <p className="text-[10.5px] text-slate-400 min-[900px]:text-xs">
            Global Wildfires
          </p>
          <p className="font-mono text-[10px] text-slate-500 min-[900px]:text-[11px]">
            {visible.count.toLocaleString()} fires
          </p>
          <p className="font-mono text-[10px] text-slate-500 min-[900px]:text-[11px]">
            {(visible.totalHa / 1e6).toFixed(1)}M ha burned
          </p>
        </header>

        {/* Playback date readout */}
        {playLabel && (
          <div className="pointer-events-none absolute bottom-12 left-3 font-mono text-lg tracking-wide text-orange-200/85 min-[900px]:bottom-14 min-[900px]:left-7 min-[900px]:text-2xl">
            {playLabel}
          </div>
        )}

        {/* Chronological playback controls (bottom-left) */}
        <div
          className="absolute bottom-3 left-3 z-10 flex h-9 items-center overflow-hidden rounded-lg border border-white/10 bg-[#0B0D12]/75 backdrop-blur-xl min-[900px]:bottom-4 min-[900px]:left-7"
          onPointerMove={(e) => e.stopPropagation()}
          onPointerEnter={onPointerLeave}
        >
          <button
            id="btn-play"
            type="button"
            onClick={togglePlay}
            aria-label={playState === 'playing' ? 'Pause' : playState === 'paused' ? 'Resume' : 'Play chronologically'}
            title={playState === 'playing' ? 'Pause' : playState === 'paused' ? 'Resume' : 'Play chronologically'}
            className="flex h-9 w-9 items-center justify-center text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            {playState === 'playing' ? (
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <rect x="2.2" y="1.75" width="2" height="8.5" rx="0.6" />
                <rect x="7.8" y="1.75" width="2" height="8.5" rx="0.6" />
              </svg>
            ) : (
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <path d="M3 1.75L10 6L3 10.25Z" />
              </svg>
            )}
          </button>
          <div className="relative flex h-9 items-center">
            <select
              id="select-speed"
              aria-label="Playback speed"
              title="Playback speed"
              value={speedIdx}
              onChange={(e) => changeSpeed(Number(e.target.value))}
              className={`h-9 cursor-pointer appearance-none bg-transparent pl-2 text-xs text-slate-400 outline-none transition hover:text-white ${
                playState === 'idle' ? 'pr-8' : 'pr-6'
              }`}
            >
              {SPEED_OPTIONS.map((o, i) => (
                <option key={o.label} value={i} className="bg-[#0B0D12]">
                  {o.label}
                </option>
              ))}
            </select>
            <svg
              width="10"
              height="10"
              viewBox="0 0 10 10"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`pointer-events-none absolute text-slate-400 ${
                playState === 'idle' ? 'right-3' : 'right-1.5'
              }`}
            >
              <path d="M2.25 3.75L5 6.5L7.75 3.75" />
            </svg>
          </div>
          {playState !== 'idle' && (
            <button
              id="btn-stop"
              type="button"
              onClick={stopPlay}
              aria-label="Stop playback"
              title="Stop"
              className="flex h-9 w-9 items-center justify-center text-slate-300 transition hover:bg-white/10 hover:text-white"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                <rect x="2.5" y="2.5" width="7" height="7" rx="1" />
              </svg>
            </button>
          )}
        </div>

        {/* Zoom controls (bottom-right of stage) */}
        <div
          className="absolute bottom-3 flex flex-col items-end gap-2 min-[900px]:bottom-4"
          style={{ right: wide ? (menuOpen ? PANEL_W + 20 : 20) : 12 }}
        >
          <div
            className="flex overflow-hidden rounded-lg border border-white/10 bg-[#0B0D12]/75 backdrop-blur-xl"
            onPointerMove={(e) => e.stopPropagation()}
            onPointerEnter={onPointerLeave}
          >
            {(
              [
                ['btn-zoom-out', 'Zoom out', '−', () => engineRef.current?.zoomBy(1 / 1.5)],
                ['btn-zoom-reset', 'Reset view', '⟲', () => engineRef.current?.resetCamera()],
                ['btn-zoom-in', 'Zoom in', '+', () => engineRef.current?.zoomBy(1.5)],
              ] as const
            ).map(([id, label, glyph, fn]) => (
              <button
                key={id}
                id={id}
                type="button"
                aria-label={label}
                title={label}
                onClick={fn}
                className="h-9 w-9 font-mono text-base text-slate-400 transition hover:bg-white/10 hover:text-white"
              >
                {glyph}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Mobile pane switcher */}
      <div
        role="group"
        aria-label="Visible panes"
        className="absolute right-2 top-2 z-20 flex items-center gap-0.5 rounded-md border border-white/10 bg-[#0B0D12]/80 p-0.5 backdrop-blur-xl min-[900px]:hidden"
      >
        {PANE_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={pane === o.value}
            aria-label={o.label}
            title={o.label}
            onClick={() => setPane(o.value)}
            className={`flex h-6 w-7 items-center justify-center rounded transition [&>svg]:h-3.5 [&>svg]:w-3.5 ${
              pane === o.value ? 'bg-orange-500/35 text-orange-100' : 'text-slate-400 hover:bg-white/10 hover:text-white'
            }`}
          >
            {o.icon}
          </button>
        ))}
      </div>

      {/* Desktop panel collapse toggle */}
      <button
        id="btn-menu-toggle"
        type="button"
        aria-label={menuOpen ? 'Hide controls' : 'Show controls'}
        aria-expanded={menuOpen}
        title={menuOpen ? 'Hide controls' : 'Show controls'}
        onClick={() => setMenuOpen((o) => !o)}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerEnter={onPointerLeave}
        className="absolute top-4 z-30 hidden h-7 w-7 items-center justify-center rounded-md border border-white/10 bg-[#0B0D12]/80 font-mono text-sm text-slate-400 backdrop-blur-xl transition-[right,color] duration-300 hover:text-white min-[900px]:flex"
        style={{ right: menuOpen ? PANEL_W + 12 : 12 }}
      >
        {menuOpen ? '›' : '‹'}
      </button>

      {/* Docked right control panel */}
      <aside
        id="hud-panel"
        className={`overflow-y-auto overscroll-contain border-t border-white/10 bg-[#0B0D12] p-4 min-[900px]:absolute min-[900px]:right-0 min-[900px]:top-0 min-[900px]:block min-[900px]:h-full min-[900px]:w-[340px] min-[900px]:flex-none min-[900px]:border-l min-[900px]:border-t-0 min-[900px]:bg-[#0B0D12]/90 min-[900px]:p-5 min-[900px]:shadow-[-20px_0_60px_rgba(0,0,0,0.5)] min-[900px]:backdrop-blur-xl min-[900px]:transition-transform min-[900px]:duration-300 ${
          menuOpen ? '' : 'min-[900px]:pointer-events-none min-[900px]:translate-x-full'
        } ${
          pane === 'canvas' ? 'hidden' : pane === 'controls' ? 'min-h-0 flex-1 pt-12' : 'min-h-0 flex-1'
        }`}
        onPointerMove={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onPointerEnter={onPointerLeave}
      >
        <div className="space-y-5">
          <Section title="Analytical View">
            <Segmented label="View" value={mode} options={VIEW_OPTIONS} onChange={setMode} />
            <div className="grid grid-cols-1 gap-2">
              <div className={`space-y-1 transition-opacity ${mode === 'map' ? 'opacity-40' : ''}`}>
                <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-slate-500">
                  Spread Scale
                </span>
                <Segmented label="Spread scale" value={scale} options={SCALE_OPTIONS} onChange={setScale} />
              </div>
              <div className={`space-y-1 transition-opacity ${mode !== 'direct' && mode !== 'frp' ? 'opacity-40' : ''}`}>
                <span className="block font-mono text-[9.5px] uppercase tracking-[0.16em] text-slate-500">
                  Shape Direction
                </span>
                <Segmented label="Shape direction" value={directionBy} options={DIRECTION_OPTIONS} onChange={setDirectionBy} />
              </div>
            </div>
            <p className="text-[10px] leading-snug text-slate-500">
              {mode === 'direct'
                ? `${
                    directionBy === 'wind'
                      ? 'Aligned to prevailing ERA5 wind upward'
                      : directionBy === 'initial'
                        ? 'Aligned to each fire’s initial spread heading upward'
                        : 'Aligned to each fire’s final start-to-end point upward'
                  } (wind arrow on hover) · ${
                    scale === 'real'
                      ? 'true kilometres from ignition.'
                      : scale === 'distance'
                        ? 'fixed start-to-end reach along the spread direction.'
                        : 'equal-area normalized footprints.'
                  }`
                : mode === 'true'
                  ? `True geographic compass bearings (N/E/S/W, wind vector shown on hover) · ${
                      scale === 'real'
                        ? 'true kilometres from ignition.'
                        : scale === 'distance'
                          ? 'fixed start-to-end reach along the spread direction.'
                          : 'equal-area normalized footprints.'
                    }`
                  : mode === 'frp'
                    ? 'Real fire silhouettes arranged by land burned (left→right) and peak heat power (bottom→top).'
                    : mode === 'weather'
                      ? 'Wind tunnel: each real fire silhouette pushed right by its peak wind speed, rising by air dryness.'
                      : 'Global geographic atlas showing actual burned-area silhouettes on Natural Earth coastlines.'}
            </p>
          </Section>

          <Section title="Isochrone Progression">
            <div className="flex items-center gap-2 font-mono text-[10px] text-slate-500">
              <span>0%</span>
              <input
                id="slider-progress"
                aria-label="Isochrone expansion progression"
                type="range"
                className="em-range min-w-0 flex-1"
                min={0}
                max={1}
                step={0.01}
                value={progress}
                onChange={(e) => setProgress(+e.target.value)}
                onDoubleClick={() => setProgress(1)}
              />
              <span>100%</span>
              <span className="w-9 text-right text-xs text-orange-300">{Math.round(progress * 100)}%</span>
            </div>
          </Section>

          <Section title="Layout">
            <Segmented label="Layout" value={layout} options={LAYOUT_OPTIONS} onChange={setLayout} />
            {layout === 'split' && (
              <div
                role="group"
                aria-label="Split by"
                className="grid grid-cols-3 gap-0.5 rounded-lg bg-white/[0.04] p-0.5 ring-1 ring-white/10"
              >
                {SPLIT_OPTIONS.map((o) => {
                  const active = o.value === splitBy;
                  return (
                    <button
                      key={o.value}
                      id={`btn-split-${o.value}`}
                      type="button"
                      aria-pressed={active}
                      title={o.title}
                      onClick={() => setSplitBy(o.value)}
                      className={`h-8 whitespace-nowrap rounded-md px-1 text-[10.5px] font-medium transition-all duration-200 ${
                        active ? 'bg-orange-500/30 text-orange-100' : 'text-slate-400 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
            )}
          </Section>

          <Section title="Region & Driver Regime">
            <div className="flex flex-wrap gap-1.5">
              {REGION_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  aria-pressed={region === o.value}
                  onClick={() => setRegion(o.value)}
                  className={`rounded-full px-2.5 py-1 text-[10.5px] ring-1 transition-all duration-200 ${
                    region === o.value
                      ? 'bg-orange-500/20 text-orange-200 ring-orange-400/60 shadow-[0_0_12px_rgba(249,115,22,0.28)]'
                      : 'text-slate-400 ring-white/10 hover:text-white hover:ring-white/30'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <Segmented label="Regime" value={regime} options={REGIME_FILTER_OPTIONS} onChange={setRegime} />
          </Section>

          <Section title="Temporal Range">
            <div className="flex items-center gap-3 font-mono text-xs text-slate-300">
              <span className="w-9 text-right">{yearMin}</span>
              <div className="em-dual flex-1">
                <div className="absolute left-0 right-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-white/15" />
                <div
                  className="absolute top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-orange-400/75"
                  style={{
                    left: `calc(6px + (100% - 12px) * ${(yearMin - MIN_YEAR) / (MAX_YEAR - MIN_YEAR)})`,
                    right: `calc(6px + (100% - 12px) * ${1 - (yearMax - MIN_YEAR) / (MAX_YEAR - MIN_YEAR)})`,
                  }}
                />
                <input
                  aria-label="Earliest year"
                  type="range"
                  className="em-range"
                  style={{ zIndex: yearMin >= MAX_YEAR - 1 ? 2 : 1 }}
                  min={MIN_YEAR}
                  max={MAX_YEAR}
                  value={yearMin}
                  onChange={(e) => setYearMin(Math.min(+e.target.value, yearMax))}
                />
                <input
                  aria-label="Latest year"
                  type="range"
                  className="em-range"
                  min={MIN_YEAR}
                  max={MAX_YEAR}
                  value={yearMax}
                  onChange={(e) => setYearMax(Math.max(+e.target.value, yearMin))}
                />
              </div>
              <span className="w-9">{yearMax}</span>
            </div>
          </Section>

          <Section title="Burn Severity (dNBR)">
            <div className="flex gap-1.5">
              {SEVERITY_TIERS.map((tier) => {
                const on = severities.includes(tier);
                const color = tier === 3 ? '#F43F5E' : tier === 2 ? '#F97316' : '#14B8A6';
                const label = tier === 3 ? 'Extreme' : tier === 2 ? 'High' : 'Moderate';
                return (
                  <button
                    key={tier}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleSeverity(tier)}
                    className={`flex flex-1 items-center justify-center gap-1.5 rounded-full py-1 text-[10.5px] ring-1 transition-all duration-200 ${
                      on ? 'bg-white/[0.07] text-white ring-white/40' : 'text-slate-500 ring-white/10 hover:text-white'
                    }`}
                  >
                    <span
                      className="h-1.5 w-1.5 rounded-full"
                      style={{ background: color, opacity: on ? 1 : 0.25, boxShadow: on ? `0 0 8px ${color}` : 'none' }}
                    />
                    {label}
                  </button>
                );
              })}
            </div>
          </Section>

          <Section title="Thermal Intensity">
            <div className="flex items-center gap-2 font-mono text-[10px] text-slate-500">
              <span>softer</span>
              <input
                aria-label="Thermal line intensity"
                type="range"
                className="em-range min-w-0 flex-1"
                min={0.3}
                max={1.8}
                step={0.05}
                value={intensity}
                onChange={(e) => setIntensity(+e.target.value)}
                onDoubleClick={() => setIntensity(DEFAULT_INTENSITY)}
              />
              <span>brighter</span>
              <span className="w-9 text-right text-xs text-slate-300">{`${intensity.toFixed(2)}×`}</span>
            </div>
          </Section>

          <footer className="space-y-2.5 border-t border-white/10 pt-4">
            <div className="flex items-center justify-between gap-2">
              {LEGEND.map((l) => (
                <div key={l.label} className="flex items-center gap-1 whitespace-nowrap text-[9.5px] text-slate-400">
                  <span
                    className="h-[3px] w-2.5 rounded-full"
                    style={{ background: l.color, boxShadow: `0 0 8px ${l.color}` }}
                  />
                  {l.label}
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between font-mono text-[10px] text-slate-500">
              <span>
                {visible.count} of {data.length} events shown
              </span>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => methodDialogRef.current?.showModal()}
                  className="text-slate-400 underline decoration-white/20 underline-offset-2 transition hover:text-orange-300"
                >
                  Method
                </button>
                <span className="flex items-center gap-1.5">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      status === 'live' ? 'bg-emerald-400' : status === 'loading' ? 'animate-pulse bg-amber-400' : 'bg-rose-500'
                    }`}
                  />
                  {status === 'live' ? 'wildfires.json' : status === 'loading' ? 'loading…' : 'data error'}
                </span>
              </div>
            </div>
          </footer>
        </div>
      </aside>

      {/* Hover Inspector Card */}
      <div
        ref={tooltipRef}
        id="hover-card"
        role="status"
        aria-live="polite"
        className={`pointer-events-none fixed left-0 top-0 z-30 w-[276px] rounded-xl border border-white/20 bg-[#0B0D12]/90 p-4 shadow-[0_14px_44px_rgba(0,0,0,0.75)] backdrop-blur-xl transition-opacity duration-150 ${
          hovered ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {hovered && (
          <>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-base font-light tracking-wide text-white">{hovered.name}</span>
              <span className="font-mono text-xs text-orange-300">{hovered.year}</span>
            </div>
            <div className="mt-0.5 font-mono text-[9.5px] uppercase tracking-wider text-slate-400">
              {REGION_LABELS[hovered.region]} · {BIOME_LABELS[hovered.biome]}
            </div>
            <div className="mt-1 font-mono text-[9.5px] text-sky-300/90">
              {REGIME_LABELS[hovered.regime]}
            </div>
            <dl className="mt-3 space-y-1.5 border-t border-white/10 pt-2.5 font-mono text-[11px]">
              <Row k="Burned area" v={`${hovered.area_ha.toLocaleString()} ha`} />
              <Row
                k="Fire-wide FRP"
                v={`${hovered.peak_frp.toLocaleString()} MW (${hovered.frp_density_mw_km2} MW/km²)`}
                accent="text-orange-300"
              />
              <Row k="Biomass (FRE)" v={`~${hovered.biomass_mt.toFixed(2)} Mt dry`} />
              <Row
                k={`${hovered.severity_source} High Sev.`}
                v={`${hovered.severity_high_pct}% (dNBR ${hovered.mean_dnbr})`}
                accent="text-rose-300"
              />
              <Row
                k="ERA5 Peak Wind"
                v={`${hovered.peak_wind_kmh} km/h · VPD ${hovered.peak_vpd_kpa} kPa`}
                accent="text-sky-300"
              />
              <Row k="FFWI / HDW" v={`${hovered.peak_fwi} · ${hovered.peak_hdw} (${hovered.min_rh_pct}% RH)`} />
              <Row k="L/B Ratio / Dur." v={`${hovered.elongation.toFixed(2)}× · ${hovered.duration_days}d`} />
            </dl>
          </>
        )}
      </div>

      {/* Scientific Methodology & Data Provenance Dialog */}
      <dialog
        ref={methodDialogRef}
        onClick={(e) => {
          if (e.target === methodDialogRef.current) methodDialogRef.current?.close();
        }}
        className="m-auto max-w-lg rounded-xl border border-white/15 bg-[#0B0D12]/95 p-6 text-slate-200 shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-sm"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-mono text-xs uppercase tracking-[0.2em] text-orange-300">
              Scientific Methodology & Provenance
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Physical parameterizations & dataset boundaries for EMBER
            </p>
          </div>
          <button
            type="button"
            onClick={() => methodDialogRef.current?.close()}
            aria-label="Close methodology dialog"
            className="flex h-7 w-7 items-center justify-center rounded-md text-xs text-slate-400 hover:bg-white/10 hover:text-white"
          >
            ✕
          </button>
        </div>
        <div className="mt-4 space-y-3 text-xs leading-relaxed text-slate-300">
          <p>
            <strong className="text-white">Historical Event Totals:</strong> Ignition coordinates, start dates, active durations,
            and final burned areas (ha) reflect documented records across 65 global megafires (2002–2025).
          </p>
          <p>
            <strong className="text-white">Isochrone Geometry (Area-Constrained FBP Model):</strong> 12 nested progression rings
            are synthesized around the pinned ignition origin using the Alexander (1985) / Canadian FBP System Length-to-Breadth
            elliptical relation coupled with synoptic wind-shift vectors, scaled so each ring&apos;s enclosed polygon area exactly
            matches cumulative burned hectares.
          </p>
          <p>
            <strong className="text-white">Thermodynamics & Fire Weather:</strong> Vapor Pressure Deficit (VPD) is strictly
            derived from 2m Tmax and min RH via the Tetens saturation vapor pressure equation. Fire weather indices use the
            exact Fosberg Fire Weather Index (FFWI, 1978) and NOAA Hot-Dry-Windy Index (HDW = U[m/s] × VPD[hPa], Srock et al.
            2018). Running <code className="rounded bg-white/10 px-1 py-0.5 font-mono text-[10.5px]">npm run data</code> fetches
            live daily ECMWF ERA5 Archive series via Open-Meteo.
          </p>
          <p>
            <strong className="text-white">Radiative Power & Burn Severity:</strong> FRP represents scene-integrated fire-wide
            radiative power (MODIS/VIIRS scale); dry biomass consumption uses Wooster et al. (2005) (0.368 kg MJ⁻¹ FRE).
            Severity provenance is attributed regionally: <em>MTBS</em> (US), <em>NBAC</em> (Canada), <em>FESM</em> (Australia),
            <em>EFFIS</em> (Mediterranean), and <em>Landsat dNBR</em> (Global).
          </p>
        </div>
      </dialog>
    </main>
  );
}

function Row({ k, v, accent }: { k: string; v: string; accent?: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-slate-500">{k}</dt>
      <dd className={accent ?? 'text-slate-100'}>{v}</dd>
    </div>
  );
}
