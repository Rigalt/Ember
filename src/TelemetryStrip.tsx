import { REGIME_LABELS, REGION_LABELS, type Wildfire } from './types';

interface TelemetryStripProps {
  fire: Wildfire;
  progress: number;
  onProgressChange: (p: number) => void;
  onClose: () => void;
}

/**
 * Floating meteorological telemetry strip for a pinned wildfire.
 * Cross-references temporal Isochrone Area, NASA FIRMS FRP (MW),
 * MTBS Burn Severity breakdown, and ERA5 Wind/VPD forcing.
 */
export function TelemetryStrip({ fire, progress, onProgressChange, onClose }: TelemetryStripProps) {
  const steps = fire.steps;
  const n = steps.length;
  const activeIdx = Math.min(n - 1, Math.max(0, Math.round(progress * (n - 1))));
  const cur = steps[activeIdx];

  const maxFrp = Math.max(1, ...steps.map((s) => s.frp_mw));
  const maxArea = Math.max(1, fire.area_ha);
  const maxWind = Math.max(40, ...steps.map((s) => s.wind_kmh));
  const maxVpd = Math.max(2, ...steps.map((s) => s.vpd_kpa));

  const W = 280;
  const H = 64;
  const xAt = (i: number) => (i / Math.max(1, n - 1)) * W;

  const frpPath = steps
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${(H - (s.frp_mw / maxFrp) * (H - 8) - 4).toFixed(1)}`)
    .join(' ');
  const areaPath = steps
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${(H - (s.area_ha / maxArea) * (H - 8) - 4).toFixed(1)}`)
    .join(' ');
  const windPath = steps
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${(H - (s.wind_kmh / maxWind) * (H - 8) - 4).toFixed(1)}`)
    .join(' ');
  const vpdPath = steps
    .map((s, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${(H - (s.vpd_kpa / maxVpd) * (H - 8) - 4).toFixed(1)}`)
    .join(' ');

  const scrubX = xAt(activeIdx);

  return (
    <div
      className="em-fade-in z-20 w-[min(640px,calc(100vw-24px))] rounded-xl border border-white/15 bg-[#0B0D12]/90 p-3.5 shadow-[0_18px_50px_rgba(0,0,0,0.75)] backdrop-blur-xl"
      onPointerMove={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-baseline gap-2">
            <h3 className="text-sm font-medium tracking-wide text-white">{fire.name}</h3>
            <span className="font-mono text-[11px] text-orange-300/90">{fire.start_date}</span>
            <span className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-[9.5px] uppercase tracking-wider text-slate-400">
              {fire.sensor}
            </span>
            <span className="rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9.5px] tracking-wider text-sky-300/90 ring-1 ring-sky-400/20">
              {fire.weather_source}
            </span>
          </div>
          <p className="mt-0.5 font-mono text-[10px] text-slate-400">
            {fire.location} · {REGION_LABELS[fire.region]} · {REGIME_LABELS[fire.regime]}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Unpin wildfire"
          className="flex h-6 w-6 items-center justify-center rounded-md text-xs text-slate-400 transition hover:bg-white/10 hover:text-white"
        >
          ✕
        </button>
      </div>

      {/* Synchronized FRP × Area + ERA5 Weather Sparklines */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2">
          <div className="mb-1 flex items-center justify-between font-mono text-[9.5px] uppercase tracking-wider">
            <span className="text-orange-400">FRP (MW) · Burn Area</span>
            <span className="text-slate-300">
              {cur.frp_mw.toLocaleString()} MW · {cur.area_ha.toLocaleString()} ha
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-full overflow-visible">
            <path d={`${areaPath} L${W},${H} L0,${H} Z`} fill="rgba(249,115,22,0.12)" />
            <path d={areaPath} fill="none" stroke="#FDBA74" strokeWidth="1.2" strokeDasharray="3 2" opacity="0.7" />
            <path d={frpPath} fill="none" stroke="#F97316" strokeWidth="1.8" />
            <line x1={scrubX} y1={0} x2={scrubX} y2={H} stroke="#FFFFFF" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
            <circle
              cx={scrubX}
              cy={H - (cur.frp_mw / maxFrp) * (H - 8) - 4}
              r="3"
              fill="#FEF08A"
            />
          </svg>
        </div>

        <div className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2">
          <div className="mb-1 flex items-center justify-between font-mono text-[9.5px] uppercase tracking-wider">
            <span className="text-sky-400">ERA5 Wind · VPD</span>
            <span className="text-slate-300">
              {cur.wind_kmh} km/h · {cur.vpd_kpa} kPa · {cur.rh_pct}% RH
            </span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-full overflow-visible">
            <path d={vpdPath} fill="none" stroke="#FB7185" strokeWidth="1.5" opacity="0.85" />
            <path d={windPath} fill="none" stroke="#38BDF8" strokeWidth="1.7" />
            <line x1={scrubX} y1={0} x2={scrubX} y2={H} stroke="#FFFFFF" strokeWidth="1" strokeDasharray="2 2" opacity="0.65" />
            <circle
              cx={scrubX}
              cy={H - (cur.wind_kmh / maxWind) * (H - 8) - 4}
              r="3"
              fill="#38BDF8"
            />
          </svg>
        </div>
      </div>

      {/* Bottom row: Isochrone scrubber + MTBS severity breakdown bar */}
      <div className="mt-2.5 flex flex-col gap-2 border-t border-white/10 pt-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-1 items-center gap-2.5 font-mono text-[10px] text-slate-400">
          <span className="whitespace-nowrap text-slate-300">T+{Math.round(cur.hour / 24)}d</span>
          <input
            type="range"
            aria-label="Isochrone progression"
            className="em-range min-w-0 flex-1"
            min={0.08}
            max={1}
            step={0.01}
            value={progress}
            onChange={(e) => onProgressChange(+e.target.value)}
          />
          <span className="whitespace-nowrap">
            FFWI <strong className="text-amber-300">{cur.fwi}</strong> · HDW <strong className="text-sky-300">{cur.hdw}</strong> · {cur.temp_c}°C
          </span>
        </div>

        <div className="flex items-center gap-2 font-mono text-[9.5px] text-slate-400">
          <span>{fire.severity_source}</span>
          <div
            className="flex h-2 w-24 overflow-hidden rounded-full bg-white/10"
            title={`${fire.severity_source} High / Moderate / Low Burn Severity`}
          >
            <div style={{ width: `${fire.severity_high_pct}%` }} className="bg-rose-500" />
            <div style={{ width: `${fire.severity_mod_pct}%` }} className="bg-amber-400" />
            <div style={{ width: `${fire.severity_low_pct}%` }} className="bg-teal-400" />
          </div>
          <span className="text-rose-300">{fire.severity_high_pct}% Hi</span>
        </div>
      </div>
    </div>
  );
}
