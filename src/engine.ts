import { LAND } from './land';
import {
  REGION_GROUPS,
  severityTierOf,
  type ColorMetric,
  type SplitKey,
  type ViewMode,
  type ViewState,
  type Wildfire,
} from './types';

const BG = '#08090C';
const TRANSITION_MS = 780;
const MAP_CENTER_LON = -10;
const RING_KM = [10, 25, 50] as const;
const MODES: readonly ViewMode[] = ['isochrone', 'frp', 'envelope', 'weather', 'map'];
const MIN_ZOOM = 0.45;
const MAX_ZOOM = 24;
const MAX_PANELS = 6;
const N_ANGLES = 36;
const D_THETA = (Math.PI * 2) / N_ANGLES;
const COS_A = Float32Array.from({ length: N_ANGLES }, (_, i) => Math.sin(i * D_THETA));
const SIN_A = Float32Array.from({ length: N_ANGLES }, (_, i) => -Math.cos(i * D_THETA));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Camera {
  z: number;
  tx: number;
  ty: number;
}

export const FRP_COLORS = {
  low: '#7C2D12',
  mod: '#DC2626',
  high: '#F97316',
  extreme: '#FEF08A',
} as const;

export const SEVERITY_COLORS = {
  low: '#14B8A6',
  mod: '#F59E0B',
  high: '#EF4444',
  extreme: '#FDA4AF',
} as const;

export const WEATHER_COLORS = {
  low: '#38BDF8',
  mod: '#A78BFA',
  high: '#F43F5E',
  extreme: '#FDE047',
} as const;

type ColorStop = readonly [number, number, number, number];

function buildLut(stops: readonly ColorStop[], maxVal: number): string[] {
  const out: string[] = [];
  for (let v = 0; v <= 255; v++) {
    const val = (v / 255) * maxVal;
    let a = stops[0];
    let b = stops[stops.length - 1];
    for (let i = 0; i < stops.length - 1; i++) {
      if (val <= stops[i + 1][0]) {
        a = stops[i];
        b = stops[i + 1];
        break;
      }
    }
    const t = Math.min(1, Math.max(0, (val - a[0]) / Math.max(1e-6, b[0] - a[0])));
    const r = Math.round(a[1] + (b[1] - a[1]) * t);
    const g = Math.round(a[2] + (b[2] - a[2]) * t);
    const bl = Math.round(a[3] + (b[3] - a[3]) * t);
    out.push(`rgb(${r},${g},${bl})`);
  }
  return out;
}

// Thermal infrared / radiative power palette (MW)
const FRP_LUT = buildLut(
  [
    [0, 0x58, 0x1c, 0x87],
    [1200, 0xb9, 0x1c, 0x1c],
    [3800, 0xf9, 0x73, 0x16],
    [7800, 0xfb, 0xbf, 0x24],
    [13500, 0xfe, 0xf9, 0xc3],
  ],
  14500,
);

// MTBS dNBR burn severity palette
const SEV_LUT = buildLut(
  [
    [220, 0x0d, 0x94, 0x88],
    [450, 0xf5, 0x9e, 0x0b],
    [660, 0xef, 0x44, 0x44],
    [840, 0xfb, 0x71, 0x85],
    [1000, 0xff, 0xe4, 0xe6],
  ],
  1050,
);

// ERA5 Fire Weather Index (FWI) palette
const FWI_LUT = buildLut(
  [
    [15, 0x38, 0xbd, 0xf8],
    [45, 0xa7, 0x8b, 0xfa],
    [78, 0xf4, 0x3f, 0x5e],
    [115, 0xfd, 0xe0, 0x47],
    [140, 0xfe, 0xf9, 0xc3],
  ],
  145,
);

export function metricColor(metric: ColorMetric, frp: number, dnbr: number, fwi: number): string {
  if (metric === 'severity') {
    return SEV_LUT[Math.max(0, Math.min(255, Math.round((dnbr / 1050) * 255)))];
  }
  if (metric === 'weather') {
    return FWI_LUT[Math.max(0, Math.min(255, Math.round((fwi / 145) * 255)))];
  }
  return FRP_LUT[Math.max(0, Math.min(255, Math.round((frp / 14500) * 255)))];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

class Tween {
  private from: number[];
  private to: number[];
  private start = -Infinity;
  constructor(initial: number[], private readonly duration: number) {
    this.from = initial.slice();
    this.to = initial.slice();
  }
  value(now: number): number[] {
    const e = easeInOutCubic(clamp01((now - this.start) / this.duration));
    return this.from.map((f, i) => lerp(f, this.to[i], e));
  }
  retarget(to: number[], now: number): void {
    this.from = this.value(now);
    this.to = to.slice();
    this.start = now;
  }
}

interface Vein {
  /** Isochrone step index at which this vein emerges */
  step: number;
  /** Start point on midrib (km from ignition) */
  x0: number;
  y0: number;
  /** Quadratic Bézier control point (km, swept forward along midrib) */
  cx: number;
  cy: number;
  /** End point at lateral flank lobe (km) */
  x1: number;
  y1: number;
}

interface Prepared {
  w: Wildfire;
  nSteps: number;
  grp: number;
  pgrp: number;
  /** Equal-area normalization factor so final radius matches canonical radius 1.0 */
  eqScale: number;
  /** Maximum radius in km of the final isochrone */
  maxR: number;
  /** Rotation angle (rad) to align prevailing spread bearing due North (up) */
  windRot: number;
  /** Peak FRP step index */
  peakStepIdx: number;
  /** Map unwrapped lon relative to MAP_CENTER_LON */
  mlon: number;
  mlat: number;
  /** Leaf-like primary spine (petiole at (0,0) -> midrib nodes in km) */
  midX: Float32Array;
  midY: Float32Array;
  /** Secondary lateral flank veins branching off the midrib */
  veins: Vein[];
  alpha: number;
  target: boolean;
  /** Cached screen anchor & bounding box for fast hit testing */
  hitX: number;
  hitY: number;
  hitR: number;
  /** Cached final-ring screen polygon for precise isochrone hit testing */
  polyX: Float32Array;
  polyY: Float32Array;
  /** Cached curve points for FRP / Envelope / Weather hover hit testing */
  curveX: Float32Array;
  curveY: Float32Array;
}

interface Geo {
  cx: number;
  cy: number;
  vw: number;
  vh: number;
  kKm: number; // px per km (Real mode)
  rEq: number; // canonical radius px (Equal-area / Wind-aligned mode)
  mk: number; // px per degree (Map)
  // Plot box inside panel for FRP / Envelope / Weather views
  px0: number;
  px1: number;
  py0: number;
  py1: number;
}

export interface EngineCallbacks {
  onHover: (w: Wildfire | null) => void;
  onSelect: (w: Wildfire | null) => void;
  onVisibleCount: (count: number, totalHa: number) => void;
  onPlayClock?: (label: string | null) => void;
  onPlayEnd?: () => void;
}

export class EmberEngine {
  private readonly ctx: CanvasRenderingContext2D;
  private fires: Prepared[] = [];
  private view: ViewState | null = null;
  private modeTween = new Tween([1, 0, 0, 0, 0], TRANSITION_MS);
  /** 0 = equal area, 1 = real km */
  private scaleTween = new Tween([0], TRANSITION_MS);
  /** 1 = wind-aligned (head-fire up, default), 0 = true geographic bearing */
  private alignTween = new Tween([1], TRANSITION_MS);
  private splitTween = new Tween([0], TRANSITION_MS);
  private swapTween = new Tween([0], TRANSITION_MS);
  private swapActive = false;

  private W = 0;
  private H = 0;
  private dpr = 1;
  private raf = 0;
  private last = 0;
  private running = false;

  private intensity = 0.72;
  private pointer: { x: number; y: number } | null = null;
  private hovered: Prepared | null = null;
  private selected: Prepared | null = null;
  private focusDim = 0;
  private lastCount = -1;
  private lastHa = -1;

  private insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  private rect = { x0: 0, y0: 0, w: 1, h: 1 };
  private shift = 0;
  private shiftTarget = 0;
  private lift = 0;
  private liftTarget = 0;
  private intro = 1;
  private reach90 = 32; // km

  private curLayout: { split: boolean; key: SplitKey } = { split: false, key: 'region' };
  private wantLayout: { split: boolean; key: SplitKey } = { split: false, key: 'region' };
  private splitTarget = 0;
  private nGroups = 1;
  private panelLabels: string[] = ['GLOBAL MEGAFIRES'];
  private grid = { cols: 1, rows: 1 };
  private geos: Geo[] = Array.from({ length: MAX_PANELS }, () => this.blankGeo());
  private prevSnap = {
    n: 1,
    labels: [] as string[],
    geos: Array.from({ length: MAX_PANELS }, () => this.blankGeo()),
    grid: { cols: 1, rows: 1 },
  };
  private scratchGeo: Geo = this.blankGeo();

  private cam: Camera = { z: 1, tx: 0, ty: 0 };
  private camTarget: Camera = { z: 1, tx: 0, ty: 0 };
  private pointers = new Map<number, { x: number; y: number }>();
  private dragging = false;
  private dragTravel = 0;

  private play = { active: false, running: false, clock: 2002, t1: 2026, rate: 2.2, dur: 1.6, month: -1 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly cb: EngineCallbacks) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('2D canvas unsupported');
    this.ctx = ctx;
    this.resize();
    canvas.style.touchAction = 'none';
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('dblclick', this.resetCamera);
    this.updateCursor();
  }

  private blankGeo(): Geo {
    return { cx: 0, cy: 0, vw: 1, vh: 1, kKm: 4, rEq: 100, mk: 1, px0: 0, px1: 1, py0: 0, py1: 1 };
  }

  // ---------- camera ----------

  private zoomAt(px: number, py: number, factor: number, immediate = false): void {
    const t = this.camTarget;
    const z1 = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, t.z * factor));
    const r = z1 / t.z;
    t.tx = px - (px - t.tx) * r;
    t.ty = py - (py - t.ty) * r;
    t.z = z1;
    if (immediate) Object.assign(this.cam, t);
  }

  zoomBy(factor: number): void {
    this.zoomAt(this.rect.x0 + this.rect.w / 2, this.rect.y0 + this.rect.h / 2, factor);
  }

  resetCamera = (): void => {
    this.camTarget = { z: 1, tx: 0, ty: 0 };
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const speed = e.ctrlKey ? 0.01 : 0.0015;
    const r = this.canvas.getBoundingClientRect();
    this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * unit * speed));
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.dragTravel = 0;
  };

  private onPointerMove = (e: PointerEvent): void => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    if (this.pointers.size === 1) {
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      this.dragTravel += Math.abs(dx) + Math.abs(dy);
      if (this.dragTravel > 4) {
        this.camTarget.tx += dx;
        this.camTarget.ty += dy;
        this.cam.tx += dx;
        this.cam.ty += dy;
        if (!this.dragging) {
          this.dragging = true;
          this.updateCursor();
        }
      }
    } else if (this.pointers.size === 2) {
      const other = [...this.pointers.entries()].find(([id]) => id !== e.pointerId)![1];
      const d0 = Math.hypot(prev.x - other.x, prev.y - other.y);
      const d1 = Math.hypot(cur.x - other.x, cur.y - other.y);
      const m0 = { x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2 };
      const m1 = { x: (cur.x + other.x) / 2, y: (cur.y + other.y) / 2 };
      this.camTarget.tx += m1.x - m0.x;
      this.camTarget.ty += m1.y - m0.y;
      this.cam.tx += m1.x - m0.x;
      this.cam.ty += m1.y - m0.y;
      if (d0 > 0) {
        const r = this.canvas.getBoundingClientRect();
        this.zoomAt(m1.x - r.left, m1.y - r.top, d1 / d0, true);
      }
      this.dragging = true;
    }
    this.pointers.set(e.pointerId, cur);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const wasClick = this.dragTravel <= 5 && this.pointers.size === 1;
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0 && this.dragging) {
      this.dragging = false;
      this.updateCursor();
    }
    if (wasClick) {
      if (this.hovered) {
        this.setSelected(this.selected === this.hovered ? null : this.hovered);
      } else if (this.selected) {
        this.setSelected(null);
      }
    }
  };

  private updateCursor(): void {
    this.canvas.style.cursor = this.dragging ? 'grabbing' : this.hovered ? 'pointer' : 'grab';
  }

  // ---------- public API ----------

  setData(wildfires: Wildfire[]): void {
    this.fires = wildfires.map((w) => this.prepare(w));
    this.intro = this.fires.length > 0 ? 0 : 1;
    this.assignGroups(this.curLayout.key);
    const reaches = this.fires.map((p) => p.maxR).sort((a, b) => a - b);
    this.reach90 = Math.max(15, reaches[Math.floor(reaches.length * 0.88)] ?? 38);
    this.setHover(null);
    this.setSelected(null);
    this.applyFilters();
  }

  setView(next: ViewState): void {
    const now = performance.now();
    const prev = this.view;
    this.view = next;
    if (!prev || prev.mode !== next.mode) {
      this.modeTween.retarget(MODES.map((m) => (m === next.mode ? 1 : 0)), now);
    }
    if (!prev || prev.scale !== next.scale) {
      this.scaleTween.retarget([next.scale === 'real' ? 1 : 0], now);
    }
    if (!prev || prev.align !== next.align) {
      this.alignTween.retarget([next.align === 'wind' ? 1 : 0], now);
    }
    this.wantLayout = { split: next.layout === 'split', key: next.splitBy };
    this.reconcileLayout(now);
    if (prev && (prev.mode !== next.mode || prev.layout !== next.layout || prev.splitBy !== next.splitBy)) {
      this.resetCamera();
    }
    this.applyFilters();
  }

  selectById(id: string | null): void {
    if (!id) {
      this.setSelected(null);
      return;
    }
    const found = this.fires.find((p) => p.w.id === id) ?? null;
    this.setSelected(found);
  }

  setIntensity(v: number): void {
    this.intensity = Math.min(2, Math.max(0.25, v));
  }

  setInsets(insets: Insets): void {
    this.insets = insets;
  }

  setShift(px: number): void {
    this.shiftTarget = px;
  }

  /** Smoothly lifts the stage center upward (e.g. when the bottom TelemetryStrip is open). */
  setLift(px: number): void {
    this.liftTarget = px;
  }

  setPointer(x: number | null, y = 0): void {
    this.pointer = x === null ? null : { x, y };
  }

  playStart(rate: number, dur: number): void {
    const f = this.view?.filters;
    const pl = this.play;
    pl.active = true;
    pl.running = true;
    pl.rate = rate;
    pl.dur = dur;
    pl.clock = f ? f.yearMin : 2002;
    pl.t1 = f ? f.yearMax + 1 : 2026;
    pl.month = -1;
    this.setHover(null);
  }

  playToggle(): boolean {
    if (!this.play.active) return false;
    this.play.running = !this.play.running;
    return this.play.running;
  }

  playSetSpeed(rate: number, dur: number): void {
    this.play.rate = rate;
    this.play.dur = dur;
  }

  playStop(): void {
    this.play.active = false;
    this.play.running = false;
    this.cb.onPlayClock?.(null);
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    const host = this.canvas.parentElement;
    this.W = Math.max(1, host?.clientWidth ?? window.innerWidth);
    this.H = Math.max(1, host?.clientHeight ?? window.innerHeight);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
    this.canvas.style.width = `${this.W}px`;
    this.canvas.style.height = `${this.H}px`;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    const c = this.canvas;
    c.removeEventListener('wheel', this.onWheel);
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerUp);
    c.removeEventListener('dblclick', this.resetCamera);
  }

  // ---------- data preparation & grouping ----------

  private prepare(w: Wildfire): Prepared {
    const nSteps = w.steps.length;
    const lastR = w.steps[nSteps - 1].radii_km;
    let maxR = 0.5;
    for (let a = 0; a < lastR.length; a++) {
      if (lastR[a] > maxR) maxR = lastR[a];
    }
    // Equivalent circular radius in km for equal-area normalization: sqrt(area_km2 / pi)
    const eqRadiusKm = Math.sqrt(Math.max(1, w.area_ha / 100) / Math.PI);
    const eqScale = 1 / Math.max(0.4, eqRadiusKm);

    let peakStepIdx = 0;
    let bestFrp = -1;
    for (let i = 0; i < nSteps; i++) {
      if (w.steps[i].frp_mw > bestFrp) {
        bestFrp = w.steps[i].frp_mw;
        peakStepIdx = i;
      }
    }

    const mlon = ((((w.lon - MAP_CENTER_LON + 180) % 360) + 360) % 360) - 180;

    // Precompute botanical leaf venation: petiole (0,0) -> midrib mean-spread spine -> lateral veins
    const midX = new Float32Array(nSteps + 1);
    const midY = new Float32Array(nSteps + 1);
    midX[0] = 0;
    midY[0] = 0;
    const stepAngles = new Float32Array(nSteps);

    for (let s = 0; s < nSteps; s++) {
      const rad = w.steps[s].radii_km;
      // Area-weighted polar centroid (proportional to r^3 * unit_vec / sum(r^2))
      let sx = 0;
      let sy = 0;
      let sw = 0;
      for (let a = 0; a < N_ANGLES; a++) {
        const r = rad[a];
        const r2 = r * r;
        sx += r2 * r * COS_A[a];
        sy += r2 * r * SIN_A[a];
        sw += r2;
      }
      const cx = (sx / Math.max(1e-6, sw)) * (2 / 3);
      const cy = (sy / Math.max(1e-6, sw)) * (2 / 3);
      // Mean spread heading angle (clockwise from North: atan2(x, -y))
      const ang = Math.atan2(cx, -cy);
      stepAngles[s] = ang;

      // Radius of perimeter along the mean heading so the midrib reaches gracefully toward the apex
      const sectorF = (((ang / (Math.PI * 2)) % 1) + 1) % 1;
      const aIdx = Math.floor(sectorF * N_ANGLES) % N_ANGLES;
      const aNext = (aIdx + 1) % N_ANGLES;
      const aFrac = sectorF * N_ANGLES - Math.floor(sectorF * N_ANGLES);
      const rHead = lerp(rad[aIdx], rad[aNext], aFrac);

      // Blend from centroid near the petiole to 92% of the outer head-fire apex at final step
      const tProg = (s + 1) / nSteps;
      const reach = lerp(Math.hypot(cx, cy) * 1.15, rHead * 0.92, Math.pow(tProg, 1.35));
      midX[s + 1] = Math.sin(ang) * reach;
      midY[s + 1] = -Math.cos(ang) * reach;
    }

    // Smooth the midrib lightly (1-2-1 moving average on interior nodes) for an organic botanical curve
    for (let s = 1; s < nSteps; s++) {
      midX[s] = midX[s - 1] * 0.22 + midX[s] * 0.56 + midX[s + 1] * 0.22;
      midY[s] = midY[s - 1] * 0.22 + midY[s] * 0.56 + midY[s + 1] * 0.22;
    }

    // Secondary lateral veins branching port (-1) & starboard (+1) from the midrib to flank lobes
    const veins: Vein[] = [];
    const branchSteps = [2, 4, 6, 8, 10];
    for (const s of branchSteps) {
      if (s >= nSteps) continue;
      const x0 = midX[s];
      const y0 = midY[s];
      const ang = stepAngles[s];
      const txDir = Math.sin(ang);
      const tyDir = -Math.cos(ang);
      // Sample target perimeter on the outer ring at step min(nSteps-1, s+1) for natural forward sweep
      const targetStep = Math.min(nSteps - 1, s + 1);
      const rad = w.steps[targetStep].radii_km;

      for (const side of [-1, 1] as const) {
        // Find the strongest lateral lobe in [34°, 88°] off the midrib on this side
        let bestScore = -1;
        let bestX = x0;
        let bestY = y0;
        for (let a = 0; a < N_ANGLES; a++) {
          const theta = a * D_THETA;
          let diff = theta - ang;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const deg = (diff * 180) / Math.PI;
          const absDeg = side * deg;
          if (absDeg >= 32 && absDeg <= 88) {
            const px = COS_A[a] * rad[a] * 0.86;
            const py = SIN_A[a] * rad[a] * 0.86;
            const score = rad[a] * (1 - Math.abs(absDeg - 56) / 90);
            if (score > bestScore) {
              bestScore = score;
              bestX = px;
              bestY = py;
            }
          }
        }
        const dist = Math.hypot(bestX - x0, bestY - y0);
        if (dist > 0.25) {
          // Control point sweeps gently forward along the midrib tangent like a leaf vein
          const cx = lerp(x0, bestX, 0.42) + txDir * dist * 0.24;
          const cy = lerp(y0, bestY, 0.42) + tyDir * dist * 0.24;
          veins.push({ step: targetStep, x0, y0, cx, cy, x1: bestX, y1: bestY });
        }
      }
    }

    return {
      w,
      nSteps,
      grp: 0,
      pgrp: 0,
      eqScale,
      maxR,
      windRot: -(w.prevailing_deg * Math.PI) / 180,
      peakStepIdx,
      mlon,
      mlat: w.lat,
      midX,
      midY,
      veins,
      alpha: 0,
      target: false,
      hitX: 0,
      hitY: 0,
      hitR: 12,
      polyX: new Float32Array(N_ANGLES),
      polyY: new Float32Array(N_ANGLES),
      curveX: new Float32Array(nSteps),
      curveY: new Float32Array(nSteps),
    };
  }

  private assignGroups(key: SplitKey): void {
    let labels: string[];
    let fn: (p: Prepared) => number;
    switch (key) {
      case 'region': {
        const order = ['WUS', 'CAN', 'AUS', 'MED', 'SAM', 'SIB'];
        labels = ['WESTERN US', 'CANADA & BOREAL', 'AUSTRALIA', 'MEDITERRANEAN', 'SOUTH AMERICA', 'SIBERIA & AFRICA'];
        fn = (p) => (p.w.region === 'AFR' ? 5 : Math.max(0, order.indexOf(p.w.region)));
        break;
      }
      case 'regime':
        labels = ['WIND-DRIVEN (FOEHN)', 'PLUME / PYROCB', 'DROUGHT / HEATWAVE', 'TOPOGRAPHY'];
        fn = (p) => (p.w.regime === 'wind' ? 0 : p.w.regime === 'plume' ? 1 : p.w.regime === 'drought' ? 2 : 3);
        break;
      case 'biome':
        labels = ['TEMPERATE CONIFER', 'CHAPARRAL & SHRUB', 'BOREAL FOREST', 'EUCALYPT', 'GRASSLAND'];
        fn = (p) =>
          p.w.biome === 'conifer' ? 0 : p.w.biome === 'chaparral' ? 1 : p.w.biome === 'boreal' ? 2 : p.w.biome === 'eucalypt' ? 3 : 4;
        break;
      case 'severity':
        labels = ['MODERATE SEVERITY', 'HIGH SEVERITY (26–41%)', 'EXTREME SEVERITY (42%+)'];
        fn = (p) => severityTierOf(p.w.severity_high_pct) - 1;
        break;
      case 'era':
        labels = ['2002 – 2015', '2016 – 2020', '2021 – 2025'];
        fn = (p) => (p.w.year <= 2015 ? 0 : p.w.year <= 2020 ? 1 : 2);
        break;
      case 'weather':
        labels = ['VPD < 4.0 kPa', 'VPD 4.0 – 5.4 kPa', 'EXTREME VPD > 5.4 kPa'];
        fn = (p) => (p.w.peak_vpd_kpa < 4.0 ? 0 : p.w.peak_vpd_kpa <= 5.4 ? 1 : 2);
        break;
      default:
        labels = ['WESTERN US', 'CANADA & BOREAL', 'AUSTRALIA', 'MEDITERRANEAN', 'SOUTH AMERICA', 'SIBERIA & GLOBAL'];
        fn = () => 0;
    }
    for (const p of this.fires) {
      p.grp = Math.min(labels.length - 1, Math.max(0, fn(p)));
      p.pgrp = p.grp;
    }
    this.panelLabels = labels;
    this.nGroups = labels.length;
  }

  private assignGroupsKeepPrev(key: SplitKey): void {
    const prev = this.fires.map((p) => p.pgrp);
    this.assignGroups(key);
    this.fires.forEach((p, i) => (p.pgrp = prev[i]));
  }

  private reconcileLayout(now: number): void {
    const cur = this.curLayout;
    const want = this.wantLayout;
    const setTarget = (v: number): void => {
      if (this.splitTarget !== v) {
        this.splitTarget = v;
        this.splitTween.retarget([v], now);
      }
    };
    const same = cur.split === want.split && (!want.split || cur.key === want.key);
    if (same) {
      setTarget(cur.split ? 1 : 0);
      return;
    }
    if (cur.split && want.split) {
      const ps = this.prevSnap;
      ps.n = this.nGroups;
      ps.labels = this.panelLabels;
      for (const p of this.fires) p.pgrp = p.grp;
      this.assignGroupsKeepPrev(want.key);
      this.curLayout = { split: true, key: want.key };
      this.swapTween = new Tween([0], TRANSITION_MS);
      this.swapTween.retarget([1], now);
      this.swapActive = true;
      return;
    }
    if (cur.split) {
      setTarget(0);
      if (this.splitTween.value(now)[0] > 0.003) return;
      if (!want.split) {
        this.curLayout = { split: false, key: cur.key };
        return;
      }
    }
    this.curLayout = { split: want.split, key: want.split ? want.key : cur.key };
    if (want.split) this.assignGroups(want.key);
    setTarget(want.split ? 1 : 0);
  }

  private applyFilters(): void {
    if (!this.view) return;
    const f = this.view.filters;
    const regions = REGION_GROUPS[f.region];
    let count = 0;
    let totalHa = 0;
    for (const p of this.fires) {
      const w = p.w;
      p.target =
        regions.includes(w.region) &&
        w.year >= f.yearMin &&
        w.year <= f.yearMax &&
        f.severities.includes(severityTierOf(w.severity_high_pct)) &&
        (f.regime === 'all' || w.regime === f.regime);
      if (p.target) {
        count++;
        totalHa += w.area_ha;
      }
    }
    if (this.hovered && !this.hovered.target) this.setHover(null);
    if (this.selected && !this.selected.target) this.setSelected(null);
    if (count !== this.lastCount || totalHa !== this.lastHa) {
      this.lastCount = count;
      this.lastHa = totalHa;
      this.cb.onVisibleCount(count, totalHa);
    }
  }

  private setHover(p: Prepared | null): void {
    if (this.hovered === p) return;
    this.hovered = p;
    this.cb.onHover(p ? p.w : null);
    this.updateCursor();
  }

  private setSelected(p: Prepared | null): void {
    if (this.selected === p) return;
    this.selected = p;
    this.cb.onSelect(p ? p.w : null);
  }

  // ---------- main loop ----------

  private frame = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    try {
      this.update(dt);
      this.draw(now);
    } catch (err) {
      console.error('[ember] frame error', err);
    }
  };

  private update(dt: number): void {
    const fade = 1 - Math.exp(-dt * 9);
    for (const p of this.fires) {
      const t = p.target ? 1 : 0;
      p.alpha += (t - p.alpha) * fade;
      if (Math.abs(t - p.alpha) < 0.002) p.alpha = t;
    }
    const focused = this.hovered || this.selected;
    this.focusDim += ((focused ? 1 : 0) - this.focusDim) * (1 - Math.exp(-dt * 10));
    this.shift += (this.shiftTarget - this.shift) * (1 - Math.exp(-dt * 10));
    if (Math.abs(this.shiftTarget - this.shift) < 0.05) this.shift = this.shiftTarget;
    this.lift += (this.liftTarget - this.lift) * (1 - Math.exp(-dt * 9));
    if (Math.abs(this.liftTarget - this.lift) < 0.05) this.lift = this.liftTarget;
    this.reconcileLayout(performance.now());
    if (this.intro < 1) this.intro = Math.min(1, this.intro + dt / 1.4);

    const pl = this.play;
    if (pl.active && pl.running) {
      pl.clock += pl.rate * dt;
      const m = Math.floor(pl.clock * 12);
      if (m !== pl.month) {
        pl.month = m;
        const y = Math.floor(pl.clock);
        this.cb.onPlayClock?.(`${MONTHS[Math.min(11, Math.floor((pl.clock - y) * 12))]} ${y}`);
      }
      if (pl.clock > pl.t1 + pl.dur * pl.rate + 0.9 * pl.rate) {
        this.playStop();
        this.cb.onPlayEnd?.();
      }
    }

    const ease = 1 - Math.exp(-dt * 14);
    const c = this.cam;
    const t = this.camTarget;
    c.z += (t.z - c.z) * ease;
    c.tx += (t.tx - c.tx) * ease;
    c.ty += (t.ty - c.ty) * ease;
    if (Math.abs(t.z - c.z) < 1e-4 && Math.abs(t.tx - c.tx) < 0.01 && Math.abs(t.ty - c.ty) < 0.01) {
      Object.assign(c, t);
    }
  }

  private computeGeos(now: number): { w: number[]; s: number; wsReal: number; wAlign: number } {
    const w = this.modeTween.value(now);
    const wsReal = this.scaleTween.value(now)[0];
    const wAlign = this.alignTween.value(now)[0];
    const s = this.splitTween.value(now)[0];
    const { right, top, bottom } = this.insets;
    const left = this.insets.left + this.shift;
    const Vw = Math.max(240, this.W - left - right);
    const Vh = Math.max(240, this.H - top - bottom - this.lift);
    this.rect = { x0: left, y0: top, w: Vw, h: Vh };
    this.grid = this.fillLayout(this.nGroups, s, this.geos);
    if (this.swapActive) {
      this.prevSnap.grid = this.fillLayout(this.prevSnap.n, s, this.prevSnap.geos);
      if (this.swapTween.value(now)[0] >= 0.999) this.swapActive = false;
    }
    return { w, s, wsReal, wAlign };
  }

  private fillLayout(n: number, s: number, geos: Geo[]): { cols: number; rows: number } {
    const { x0: left, y0: top, w: Vw, h: Vh } = this.rect;
    let cols = 1;
    let rows = 1;
    if (n > 1) {
      let best = Infinity;
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        const score = Math.abs(Math.log(Vw / c / (Vh / r))) + 0.5 * (c * r - n);
        if (score < best) {
          best = score;
          cols = c;
          rows = r;
        }
      }
    }
    const vw = lerp(Vw, Vw / cols, s);
    const vh = lerp(Vh, Vh / rows, s);
    const m = Math.min(vw, vh);
    const kKm = (0.37 * m) / this.reach90;
    const rEq = 0.23 * m;
    const mk = Math.min((vw * 0.94) / 360, (vh * 0.88) / 150);
    const padX = Math.max(68, Math.min(86, vw * 0.12));
    const padY = Math.max(36, Math.min(58, vh * 0.11));

    for (let h = 0; h < MAX_PANELS; h++) {
      const g = geos[h];
      const col = h % cols;
      const row = Math.floor(h / cols);
      g.cx = left + lerp(Vw / 2, ((col + 0.5) * Vw) / cols, s);
      g.cy = top + lerp(Vh / 2, ((row + 0.5) * Vh) / rows, s);
      g.vw = vw;
      g.vh = vh;
      g.kKm = kKm;
      g.rEq = rEq;
      g.mk = mk;
      g.px0 = g.cx - vw / 2 + padX;
      g.px1 = g.cx + vw / 2 - padX * 0.65;
      g.py0 = g.cy - vh / 2 + padY * 0.8;
      g.py1 = g.cy + vh / 2 - padY;
    }
    return { cols, rows };
  }

  private blendGeo(out: Geo, a: Geo, b: Geo, e: number): Geo {
    out.cx = lerp(a.cx, b.cx, e);
    out.cy = lerp(a.cy, b.cy, e);
    out.vw = lerp(a.vw, b.vw, e);
    out.vh = lerp(a.vh, b.vh, e);
    out.kKm = lerp(a.kKm, b.kKm, e);
    out.rEq = lerp(a.rEq, b.rEq, e);
    out.mk = lerp(a.mk, b.mk, e);
    out.px0 = lerp(a.px0, b.px0, e);
    out.px1 = lerp(a.px1, b.px1, e);
    out.py0 = lerp(a.py0, b.py0, e);
    out.py1 = lerp(a.py1, b.py1, e);
    return out;
  }

  // ---------- rendering ----------

  private draw(now: number): void {
    const { ctx, W, H, dpr } = this;
    const { w, s, wsReal, wAlign } = this.computeGeos(now);
    const [wIso, wFrp, wEnv, wWx, wMap] = w;
    const wsEq = 1 - wsReal;
    const wsWind = wAlign;
    const swapE = this.swapActive ? this.swapTween.value(now)[0] : 1;
    const ax = swapE;
    const colorBy = this.view?.colorBy ?? 'frp';
    const progress = this.view?.progress ?? 1;
    const showWx = this.view?.showWeatherOverlay ?? true;
    const showVenation = this.view?.showVenation ?? true;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);

    // Subtle atmospheric radial vignette behind the stage
    const vg = ctx.createRadialGradient(
      this.rect.x0 + this.rect.w * 0.5,
      this.rect.y0 + this.rect.h * 0.5,
      20,
      this.rect.x0 + this.rect.w * 0.5,
      this.rect.y0 + this.rect.h * 0.5,
      Math.max(this.rect.w, this.rect.h) * 0.72,
    );
    vg.addColorStop(0, 'rgba(249, 115, 22, 0.045)');
    vg.addColorStop(0.5, 'rgba(153, 27, 27, 0.015)');
    vg.addColorStop(1, 'rgba(8, 9, 12, 0)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);

    // Guides / axes per view
    if (wMap * ax > 0.01) this.drawLand(wMap * ax, s);
    if (wIso * ax > 0.01) this.drawIsochroneGuides(wIso * ax, wsReal, wsWind, s, showWx);
    if (wFrp * ax > 0.01) this.drawFrpAxes(wFrp * ax, s);
    if (wEnv * ax > 0.01) this.drawEnvelopeAxes(wEnv * ax, wsReal, s);
    if (wWx * ax > 0.01) this.drawWeatherAxes(wWx * ax, s);

    if (s > 0.005) {
      this.drawPanelChrome(s * ax, this.grid, this.panelLabels, this.geos, this.nGroups);
      if (this.swapActive) {
        const ps = this.prevSnap;
        this.drawPanelChrome(s * (1 - swapE), ps.grid, ps.labels, ps.geos, ps.n);
      }
    }

    // Determine dominant view for hit testing
    const activeMode: ViewMode =
      wIso >= 0.5 ? 'isochrone' : wFrp >= 0.5 ? 'frp' : wEnv >= 0.5 ? 'envelope' : wWx >= 0.5 ? 'weather' : 'map';

    // Clip per split panel when split is settled
    const clipSplit = s > 0.02 && !this.swapActive;
    const clipTo = (h: number): void => {
      const { cols, rows } = this.grid;
      const r = this.rect;
      const col = h % cols;
      const row = Math.floor(h / cols);
      const x0 = col === 0 ? 0 : r.x0 + (col * r.w) / cols;
      const x1 = col === cols - 1 ? W : r.x0 + ((col + 1) * r.w) / cols;
      const y0 = row === 0 ? 0 : r.y0 + (row * r.h) / rows;
      const y1 = row === rows - 1 ? H : r.y0 + ((row + 1) * r.h) / rows;
      ctx.beginPath();
      ctx.rect(x0, y0, x1 - x0, y1 - y0);
      ctx.clip();
    };

    const dimMul = 1 - this.focusDim * 0.84;
    const density = clamp01(Math.pow(24 / Math.max(this.lastCount, 1), 0.42));
    const baseScale = Math.max(0.32, density) * this.intensity;

    const focusFire = this.hovered ?? this.selected;

    for (let h = 0; h < this.nGroups; h++) {
      if (clipSplit) {
        ctx.save();
        clipTo(h);
      }
      if (wIso > 0.01)
        this.drawIsochroneLayer(h, wIso, wsReal, wsEq, wsWind, swapE, colorBy, progress, dimMul, baseScale, showVenation, focusFire);
      if (wFrp > 0.01) this.drawFrpLayer(h, wFrp, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (wEnv > 0.01) this.drawEnvelopeLayer(h, wEnv, wsReal, swapE, colorBy, progress, dimMul, baseScale, showWx, focusFire);
      if (wWx > 0.01) this.drawWeatherLayer(h, wWx, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (wMap > 0.01) this.drawMapLayer(h, wMap, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (clipSplit) ctx.restore();
    }

    // Highlighted (hovered or pinned) wildfire on top in crisp incandescent detail
    if (focusFire && focusFire.alpha > 0.01) {
      if (clipSplit) {
        ctx.save();
        clipTo(focusFire.grp);
      }
      this.drawFocusedFire(focusFire, w, wsReal, wsEq, wsWind, swapE, colorBy, progress, showWx, showVenation);
      if (clipSplit) ctx.restore();
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    this.updateHover(activeMode);
  }

  /** Computes playback/intro/scrub fractional step index (0..nSteps-1) for one fire, or -1 if not yet ignited. */
  private stepFraction(p: Prepared, progress: number): { fracStep: number; growing: boolean } {
    const pl = this.play;
    if (pl.active) {
      if (pl.clock < p.w.t0) return { fracStep: -1, growing: false };
      const f = clamp01((pl.clock - p.w.t0) / (pl.dur * pl.rate));
      return { fracStep: f * (p.nSteps - 1) * progress, growing: f < 1 };
    }
    const easeIntro = 1 - Math.pow(1 - this.intro, 3);
    return { fracStep: easeIntro * progress * (p.nSteps - 1), growing: false };
  }

  private geoFor(p: Prepared, swapE: number): Geo {
    return this.swapActive
      ? this.blendGeo(this.scratchGeo, this.prevSnap.geos[p.pgrp], this.geos[p.grp], swapE)
      : this.geos[p.grp];
  }

  // ---------- View 1: Isochrone Expansion (Origin-Pinned) ----------

  private drawIsochroneGuides(alpha: number, wsReal: number, wsWind: number, s: number, showWx: boolean): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';

    for (let h = 0; h < this.nGroups; h++) {
      const a = h === 0 ? alpha : alpha * s;
      if (a < 0.005) continue;
      const g = this.geos[h];
      const ox = g.cx * z + tx;
      const oy = g.cy * z + ty;

      // Subtle compass crosshairs
      const crossR = Math.min(g.vw, g.vh) * 0.42 * z;
      ctx.setLineDash([2, 6]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#94A3B8';
      ctx.globalAlpha = a * 0.14;
      ctx.beginPath();
      ctx.moveTo(ox - crossR, oy);
      ctx.lineTo(ox + crossR, oy);
      ctx.moveTo(ox, oy - crossR);
      ctx.lineTo(ox, oy + crossR);
      ctx.stroke();

      // Concentric real-km rings (visible in Real km mode)
      if (wsReal > 0.02) {
        ctx.setLineDash([3, 7]);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        for (const km of RING_KM) {
          const r = km * g.kKm * z;
          ctx.globalAlpha = a * wsReal * 0.25;
          ctx.strokeStyle = '#94A3B8';
          ctx.beginPath();
          ctx.arc(ox, oy, r, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = a * wsReal * 0.72;
          ctx.fillStyle = '#CBD5E1';
          ctx.fillText(`${km} KM`, ox + 6, oy - r - 3);
        }
      }

      // Equal-area reference ring (when not in Real km mode)
      if (1 - wsReal > 0.02) {
        const r = g.rEq * z;
        ctx.setLineDash([2, 8]);
        ctx.globalAlpha = a * (1 - wsReal) * 0.18;
        ctx.strokeStyle = '#FDBA74';
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Cardinal or Wind-aligned axis labels
      ctx.setLineDash([]);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.globalAlpha = a * 0.55;
      ctx.fillStyle = wsWind > 0.5 ? '#FDBA74' : '#94A3B8';
      if (wsWind > 0.5) {
        ctx.fillText('▲ HEAD-FIRE (DOWNWIND)', ox, oy - crossR - 12);
        ctx.fillStyle = '#64748B';
        ctx.fillText('BACKING FIRE (UPWIND)', ox, oy + crossR + 12);
      } else {
        ctx.fillText('N', ox, oy - crossR - 10);
        ctx.fillText('S', ox, oy + crossR + 10);
        ctx.fillText('E', ox + crossR + 12, oy);
        ctx.fillText('W', ox - crossR - 12, oy);
      }

      // ERA5 Wind Vector Rose overlay (subtle needles radiating from ignition)
      if (showWx) {
        ctx.lineWidth = 1;
        for (const p of this.fires) {
          if (p.grp !== h || p.alpha < 0.05) continue;
          const rot = wsWind * p.windRot;
          const ang = (p.w.prevailing_deg * Math.PI) / 180 + rot;
          const len = (18 + (p.w.peak_wind_kmh / 150) * Math.min(g.vw, g.vh) * 0.22) * z;
          ctx.globalAlpha = a * p.alpha * 0.14;
          ctx.strokeStyle = metricColor('weather', p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
          ctx.beginPath();
          ctx.moveTo(ox, oy);
          ctx.lineTo(ox + Math.sin(ang) * len, oy - Math.cos(ang) * len);
          ctx.stroke();
        }
      }

      // Pinned ignition origin core with subtle living-ember breathing pulse
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0024);
      const glowR = (10 + pulse * 6) * Math.min(1.6, Math.sqrt(z));
      const coreGrad = ctx.createRadialGradient(ox, oy, 0.5, ox, oy, glowR);
      coreGrad.addColorStop(0, 'rgba(254, 243, 199, 0.85)');
      coreGrad.addColorStop(0.35, 'rgba(249, 115, 22, 0.32)');
      coreGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
      ctx.globalAlpha = a;
      ctx.fillStyle = coreGrad;
      ctx.beginPath();
      ctx.arc(ox, oy, glowR, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = a * 0.95;
      ctx.fillStyle = '#FEF3C7';
      ctx.beginPath();
      ctx.arc(ox, oy, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = a * (0.24 + 0.16 * pulse);
      ctx.beginPath();
      ctx.arc(ox, oy, 6.5 + pulse * 2.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#F97316';
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Draws a smooth closed Catmull-Rom-like midpoint quadratic curve through N_ANGLES vertices. */
  private traceSmoothClosed(xs: Float32Array, ys: Float32Array): void {
    const { ctx } = this;
    const n = xs.length;
    ctx.beginPath();
    const xLast = (xs[n - 1] + xs[0]) * 0.5;
    const yLast = (ys[n - 1] + ys[0]) * 0.5;
    ctx.moveTo(xLast, yLast);
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const mx = (xs[i] + xs[next]) * 0.5;
      const my = (ys[i] + ys[next]) * 0.5;
      ctx.quadraticCurveTo(xs[i], ys[i], mx, my);
    }
    ctx.closePath();
  }

  private projectRing(
    p: Prepared,
    stepIdx: number,
    g: Geo,
    wsReal: number,
    wsEq: number,
    wsWind: number,
    outX: Float32Array,
    outY: Float32Array,
  ): void {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const pxPerKm = wsReal * g.kKm + wsEq * (g.rEq * p.eqScale);
    const rot = wsWind * p.windRot;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const radii = p.w.steps[stepIdx].radii_km;
    for (let a = 0; a < N_ANGLES; a++) {
      const rPx = radii[a] * pxPerKm * z;
      const ux = COS_A[a];
      const uy = SIN_A[a];
      const rx = ux * cosR - uy * sinR;
      const ry = ux * sinR + uy * cosR;
      outX[a] = ox + rx * rPx;
      outY[a] = oy + ry * rPx;
    }
  }

  /** Projects a local fire coordinate (km from ignition) into screen pixels. */
  private toScreenKm(
    p: Prepared,
    kx: number,
    ky: number,
    g: Geo,
    wsReal: number,
    wsEq: number,
    wsWind: number,
  ): [number, number] {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const pxPerKm = (wsReal * g.kKm + wsEq * (g.rEq * p.eqScale)) * z;
    const rot = wsWind * p.windRot;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const rx = kx * cosR - ky * sinR;
    const ry = kx * sinR + ky * cosR;
    return [ox + rx * pxPerKm, oy + ry * pxPerKm];
  }

  /** Draws the botanical petiole, tapered midrib, and curved lateral leaf veins for one fire. */
  private drawFireVenation(
    p: Prepared,
    maxIdx: number,
    g: Geo,
    wsReal: number,
    wsEq: number,
    wsWind: number,
    colorBy: ColorMetric,
    alpha: number,
    focused: boolean,
  ): void {
    if (alpha < 0.008 || maxIdx < 1) return;
    const { ctx } = this;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Primary spine: petiole (0,0) -> tapered midrib segments up to maxIdx + 1
    const lastNode = Math.min(p.nSteps, maxIdx + 1);
    for (let s = 1; s <= lastNode; s++) {
      const [x0, y0] = this.toScreenKm(p, p.midX[s - 1], p.midY[s - 1], g, wsReal, wsEq, wsWind);
      const [x1, y1] = this.toScreenKm(p, p.midX[s], p.midY[s], g, wsReal, wsEq, wsWind);
      const taper = 1 - (s - 1) / Math.max(1, p.nSteps); // 1.0 at petiole -> ~0.1 at apex
      const st = p.w.steps[Math.min(p.nSteps - 1, s - 1)];
      ctx.strokeStyle = focused ? '#FEF3C7' : metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
      ctx.lineWidth = focused ? 0.9 + 1.5 * taper : 0.45 + 0.75 * taper;
      ctx.globalAlpha = focused ? Math.min(0.95, alpha * (0.55 + 0.4 * taper)) : Math.min(0.65, alpha * (0.28 + 0.35 * taper));
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // 2. Secondary lateral veins branching gracefully off the midrib into flank lobes
    for (const v of p.veins) {
      if (v.step > maxIdx) continue;
      const [x0, y0] = this.toScreenKm(p, v.x0, v.y0, g, wsReal, wsEq, wsWind);
      const [cx, cy] = this.toScreenKm(p, v.cx, v.cy, g, wsReal, wsEq, wsWind);
      const [x1, y1] = this.toScreenKm(p, v.x1, v.y1, g, wsReal, wsEq, wsWind);
      const st = p.w.steps[v.step];
      ctx.strokeStyle = focused ? '#FDBA74' : metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
      ctx.lineWidth = focused ? 1.0 : 0.55;
      ctx.globalAlpha = focused ? Math.min(0.75, alpha * 0.62) : Math.min(0.45, alpha * 0.24);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx, cy, x1, y1);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawIsochroneLayer(
    h: number,
    wIso: number,
    wsReal: number,
    wsEq: number,
    wsWind: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    showVenation: boolean,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const tmpX = new Float32Array(N_ANGLES);
    const tmpY = new Float32Array(N_ANGLES);

    for (const p of this.fires) {
      if (p.grp !== h || p.alpha < 0.005) continue;
      const g = this.geoFor(p, swapE);
      const { fracStep, growing } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;

      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));
      // Save outermost visible ring for hover hit-testing
      this.projectRing(p, maxIdx, g, wsReal, wsEq, wsWind, p.polyX, p.polyY);
      p.hitX = g.cx * this.cam.z + this.cam.tx;
      p.hitY = g.cy * this.cam.z + this.cam.ty;

      if (p === focusFire) continue;

      // Draw nested isochrones with dual-pass optical bloom on the outermost active front
      const baseA = p.alpha * wIso * dimMul * baseScale;
      for (let sIdx = 0; sIdx <= maxIdx; sIdx++) {
        const isOuter = sIdx === maxIdx;
        if (!isOuter && sIdx % 3 !== 1) continue;
        const st = p.w.steps[sIdx];
        this.projectRing(p, sIdx, g, wsReal, wsEq, wsWind, tmpX, tmpY);
        this.traceSmoothClosed(tmpX, tmpY);
        const col = metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
        ctx.strokeStyle = col;
        if (isOuter) {
          // Pass 1: wide atmospheric thermal halo
          ctx.lineWidth = growing ? 5.5 : 4.2;
          ctx.globalAlpha = Math.min(0.45, baseA * (growing ? 0.24 : 0.12));
          ctx.stroke();
          // Pass 2: crisp incandescent filament
          ctx.lineWidth = growing ? 1.75 : 1.15;
          ctx.globalAlpha = Math.min(0.88, baseA * (growing ? 0.9 : 0.48));
          ctx.stroke();

          // Subtle head-fire ember node at the farthest downwind crest
          if (growing || p.w.peak_frp >= 9000) {
            let bestA = 0;
            let bestR = -1;
            const rad = st.radii_km;
            for (let a = 0; a < N_ANGLES; a++) {
              if (rad[a] > bestR) {
                bestR = rad[a];
                bestA = a;
              }
            }
            ctx.fillStyle = '#FEF08A';
            ctx.globalAlpha = Math.min(0.9, baseA * (growing ? 0.95 : 0.55));
            ctx.beginPath();
            ctx.arc(tmpX[bestA], tmpY[bestA], growing ? 2.2 : 1.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.lineWidth = 0.7;
          ctx.globalAlpha = Math.min(0.55, baseA * 0.16);
          ctx.stroke();
        }
      }

      if (showVenation) {
        this.drawFireVenation(p, maxIdx, g, wsReal, wsEq, wsWind, colorBy, baseA, false);
      }
    }
    ctx.restore();
  }

  // ---------- View 2: Flare (Radiative Power × Burn Severity Constellation) ----------

  /** Maps (severity_high_pct, peak_frp) -> (x, y) in an open horizon-to-sky thermal field. */
  private flareToXY(g: Geo, sevHighPct: number, frpMw: number): [number, number] {
    const { z, tx, ty } = this.cam;
    // Left -> Right: Burn severity (16% -> 64% high-severity burn)
    const fx = clamp01((sevHighPct - 16) / 48);
    // Bottom -> Top: Fire Radiative Power (log-scaled 1,800 -> 15,000 MW)
    const fy = clamp01((Math.log10(Math.max(1500, frpMw)) - 3.2) / 1.0);
    const x = lerp(g.px0, g.px1, fx) * z + tx;
    const y = lerp(g.py1 - 14, g.py0 + 18, fy) * z + ty;
    return [x, y];
  }

  private drawFrpAxes(alpha: number, s: number): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';

    for (let h = 0; h < this.nGroups; h++) {
      const a = h === 0 ? alpha : alpha * s;
      if (a < 0.005) continue;
      const g = this.geos[h];
      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yTop = g.py0 * z + ty;
      const yBot = g.py1 * z + ty;

      // Soft glowing ash horizon line (no boxy chart frame)
      const hGrad = ctx.createLinearGradient(x0, yBot, x1, yBot);
      hGrad.addColorStop(0, 'rgba(20, 184, 166, 0.35)');
      hGrad.addColorStop(0.5, 'rgba(249, 115, 22, 0.45)');
      hGrad.addColorStop(1, 'rgba(244, 63, 94, 0.55)');
      ctx.strokeStyle = hGrad;
      ctx.lineWidth = 1.2;
      ctx.globalAlpha = a * 0.7;
      ctx.beginPath();
      ctx.moveTo(x0, yBot);
      ctx.lineTo(x1, yBot);
      ctx.stroke();

      // Whisper-soft horizontal thermal altitude bands (3 GW, 6 GW, 12 GW)
      ctx.setLineDash([2, 10]);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 0.8;
      for (const [mw, lbl] of [
        [3000, '3 GW'],
        [6500, '6.5 GW'],
        [12000, '12 GW · PYROCB'],
      ] as const) {
        const [, gy] = this.flareToXY(g, 30, mw);
        ctx.globalAlpha = a * 0.1;
        ctx.beginPath();
        ctx.moveTo(x0, gy);
        ctx.lineTo(x1, gy);
        ctx.stroke();
        ctx.globalAlpha = a * 0.42;
        ctx.fillStyle = '#94A3B8';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, x1, gy - 3);
      }
      ctx.setLineDash([]);

      // Intuitive human-readable edge anchors
      ctx.globalAlpha = a * 0.58;
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#5EEAD4';
      ctx.fillText('← LIGHTER SURFACE BURN', x0, yBot + 10);
      ctx.textAlign = 'right';
      ctx.fillStyle = '#FDA4AF';
      ctx.fillText('EXTREME CROWN SCORCH →', x1, yBot + 10);

      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FDBA74';
      ctx.globalAlpha = a * 0.52;
      ctx.fillText('↑ HIGHER HEAT POWER (FRP) · SIZE = BURNED AREA', x0, yTop - 6);
    }
    ctx.restore();
  }

  private drawFrpLayer(
    h: number,
    wFrp: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    const { z, ty } = this.cam;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    for (const p of this.fires) {
      if (p.grp !== h || p.alpha < 0.005) continue;
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;
      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));
      const stCur = p.w.steps[maxIdx];

      // Bloom rises smoothly from horizon to its peak FRP altitude as progress advances
      const rise = clamp01((maxIdx + 1) / p.nSteps);
      const [bx, byTarget] = this.flareToXY(g, p.w.severity_high_pct, p.w.peak_frp);
      const yBot = g.py1 * z + ty;
      const by = lerp(yBot, byTarget, rise);

      // Radius proportional to burned area (sculptural ember flower)
      const areaNorm = clamp01((Math.log10(Math.max(500, p.w.area_ha)) - 2.7) / 3.4);
      const bloomR = (10 + areaNorm * 28) * Math.sqrt(z);

      // Store stem & crown for hover hit-testing
      p.hitX = bx;
      p.hitY = by;
      p.hitR = Math.max(12, bloomR);
      for (let i = 0; i <= maxIdx; i++) {
        p.curveX[i] = bx;
        p.curveY[i] = lerp(yBot, by, i / Math.max(1, maxIdx));
      }

      if (p === focusFire) continue;
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      const baseA = p.alpha * wFrp * dimMul * Math.min(1.15, baseScale * 1.15);

      // Delicate rising thermal filament / ember stem from the ash horizon to the bloom
      const stemGrad = ctx.createLinearGradient(bx, yBot, bx, by);
      stemGrad.addColorStop(0, 'rgba(249,115,22,0)');
      stemGrad.addColorStop(0.7, col);
      stemGrad.addColorStop(1, '#FEF3C7');
      ctx.strokeStyle = stemGrad;
      ctx.lineWidth = 0.85;
      ctx.globalAlpha = Math.min(0.6, baseA * 0.32);
      ctx.beginPath();
      ctx.moveTo(bx, yBot);
      ctx.lineTo(bx, by);
      ctx.stroke();

      // Soft ambient thermal aura around the rising bloom
      const aura = ctx.createRadialGradient(bx, by, 1, bx, by, bloomR * 1.45);
      aura.addColorStop(0, col);
      aura.addColorStop(0.5, col);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.globalAlpha = Math.min(0.45, baseA * 0.24);
      ctx.beginPath();
      ctx.arc(bx, by, bloomR * 1.45, 0, Math.PI * 2);
      ctx.fill();

      // Sculptural miniature isochrone blossom (true fire shape!) centered at (bx, by)
      const rad = stCur.radii_km;
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.15;
      ctx.globalAlpha = Math.min(0.92, baseA * 0.72);
      ctx.beginPath();
      for (let a = 0; a < N_ANGLES; a += 2) {
        const rr = rad[a] * p.eqScale * bloomR * 0.72;
        const x = bx + COS_A[a] * rr;
        const y = by + SIN_A[a] * rr;
        if (a === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();

      // Glowing ember core dot
      ctx.fillStyle = '#FEF3C7';
      ctx.globalAlpha = Math.min(0.9, baseA * 0.75);
      ctx.beginPath();
      ctx.arc(bx, by, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------- View 3: Pulse (Symmetric Ignition -> Containment Flame Rhythms) ----------

  private drawEnvelopeAxes(alpha: number, wsReal: number, s: number): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';

    for (let h = 0; h < this.nGroups; h++) {
      const a = h === 0 ? alpha : alpha * s;
      if (a < 0.005) continue;
      const g = this.geos[h];
      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yMid = ((g.py0 + g.py1) * 0.5) * z + ty;
      const yTop = g.py0 * z + ty;
      const yBot = g.py1 * z + ty;

      // Quiet dotted central spine from Ignition to Containment (Vortex Flow aesthetic)
      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      ctx.globalAlpha = a * 0.25;
      ctx.beginPath();
      ctx.moveTo(x0, yMid);
      ctx.lineTo(x1, yMid);
      ctx.stroke();
      ctx.setLineDash([]);

      // Glowing Ignition origin dot on the left
      ctx.globalAlpha = a * 0.85;
      ctx.fillStyle = '#FEF3C7';
      ctx.beginPath();
      ctx.arc(x0, yMid, 3, 0, Math.PI * 2);
      ctx.fill();

      // Subtle time milestones along the bottom (no cluttered grid box)
      const ticks = wsReal > 0.5 ? ['DAY 0', '15 DAYS', '30 DAYS', '60 DAYS+'] : ['IGNITION', 'EARLY RUN', 'MID-LIFE', 'CONTAINMENT'];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ticks.forEach((lbl, i) => {
        const fx = i / (ticks.length - 1);
        const gx = lerp(x0, x1, fx);
        ctx.globalAlpha = a * 0.55;
        ctx.fillStyle = i === 0 ? '#FEF3C7' : '#94A3B8';
        ctx.fillText(lbl, gx, yBot + 10);
      });

      // Poetic intuitive hemisphere whispers
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FDBA74';
      ctx.globalAlpha = a * 0.55;
      ctx.fillText('↑ SPREAD SURGE (EXPANSION RATE)', x0, yTop - 6);
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#FB7185';
      ctx.fillText('↓ HEAT PULSE (FIRE RADIATIVE POWER)', x0, yBot - 2);
    }
    ctx.restore();
  }

  private drawEnvelopeLayer(
    h: number,
    wEnv: number,
    wsReal: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    showWx: boolean,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    const sumVpd = new Float32Array(12);
    let nCohort = 0;

    for (const p of this.fires) {
      if (p.grp !== h || p.alpha < 0.005) continue;
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;
      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));

      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yMid = ((g.py0 + g.py1) * 0.5) * z + ty;
      const halfH = ((g.py1 - g.py0) * 0.42) * z;

      // Compute step-by-step spread surge (normalized incremental area) & FRP wave
      const surges = new Float32Array(p.nSteps);
      let maxSurge = 1;
      for (let i = 0; i < p.nSteps; i++) {
        const dA = i === 0 ? p.w.steps[0].area_ha : Math.max(0, p.w.steps[i].area_ha - p.w.steps[i - 1].area_ha);
        surges[i] = dA;
        if (dA > maxSurge) maxSurge = dA;
      }

      nCohort++;
      const topY = new Float32Array(maxIdx + 1);
      const botY = new Float32Array(maxIdx + 1);
      for (let i = 0; i <= maxIdx; i++) {
        const st = p.w.steps[i];
        const tNorm = wsReal > 0.5 ? clamp01(st.hour / (75 * 24)) : i / (p.nSteps - 1);
        const sx = lerp(x0, x1, tNorm);
        const surgeNorm = surges[i] / maxSurge;
        const frpNorm = st.frp_mw / 14500;
        p.curveX[i] = sx;
        p.curveY[i] = yMid - surgeNorm * halfH * 0.88;
        topY[i] = p.curveY[i];
        botY[i] = yMid + frpNorm * halfH * 0.92;
        if (i < 12) sumVpd[i] += st.vpd_kpa;
      }
      const pk = Math.min(maxIdx, p.peakStepIdx);
      p.hitX = p.curveX[pk];
      p.hitY = p.curveY[pk];
      p.hitR = 14;

      if (p === focusFire) continue;
      const baseA = p.alpha * wEnv * dimMul * baseScale;
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);

      // Soft glowing translucent flame-ribbon body between upper surge & lower FRP pulse
      if (maxIdx >= 1) {
        ctx.fillStyle = col;
        ctx.globalAlpha = Math.min(0.16, baseA * 0.065);
        ctx.beginPath();
        ctx.moveTo(p.curveX[0], yMid);
        for (let i = 0; i <= maxIdx; i++) ctx.lineTo(p.curveX[i], topY[i]);
        for (let i = maxIdx; i >= 0; i--) ctx.lineTo(p.curveX[i], botY[i]);
        ctx.closePath();
        ctx.fill();

        // Smooth luminous upper surge filament & lower FRP filament
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.05;
        ctx.globalAlpha = Math.min(0.75, baseA * 0.42);
        ctx.beginPath();
        for (let i = 0; i <= maxIdx; i++) {
          if (i === 0) ctx.moveTo(p.curveX[i], topY[i]);
          else ctx.lineTo(p.curveX[i], topY[i]);
        }
        ctx.stroke();

        ctx.lineWidth = 0.9;
        ctx.globalAlpha = Math.min(0.6, baseA * 0.3);
        ctx.beginPath();
        for (let i = 0; i <= maxIdx; i++) {
          if (i === 0) ctx.moveTo(p.curveX[i], botY[i]);
          else ctx.lineTo(p.curveX[i], botY[i]);
        }
        ctx.stroke();
      }
    }

    // Subtle atmospheric VPD breath curve when Weather Overlay is enabled
    if (showWx && nCohort > 0) {
      const g = this.geos[h];
      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yMid = ((g.py0 + g.py1) * 0.5) * z + ty;
      const halfH = ((g.py1 - g.py0) * 0.42) * z;
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = '#38BDF8';
      ctx.setLineDash([3, 6]);
      ctx.lineWidth = 1.3;
      ctx.globalAlpha = wEnv * 0.5;
      ctx.beginPath();
      for (let i = 0; i < 12; i++) {
        const sx = lerp(x0, x1, i / 11);
        const sy = yMid - clamp01(sumVpd[i] / nCohort / 6.5) * halfH;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  // ---------- View 4: Atmosphere (Celestial Polar ERA5 Wind & Aridity Compass) ----------

  /** Maps ERA5 (spread_deg, wind_kmh) into polar compass coordinates around panel center. */
  private atmoToXY(g: Geo, deg: number, windKmh: number): [number, number] {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const maxR = Math.min(g.vw, g.vh) * 0.4 * z;
    const r = clamp01(windKmh / 145) * maxR;
    const rad = (deg * Math.PI) / 180;
    return [ox + Math.sin(rad) * r, oy - Math.cos(rad) * r];
  }

  private drawWeatherAxes(alpha: number, s: number): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';

    for (let h = 0; h < this.nGroups; h++) {
      const a = h === 0 ? alpha : alpha * s;
      if (a < 0.005) continue;
      const g = this.geos[h];
      const ox = g.cx * z + tx;
      const oy = g.cy * z + ty;
      const maxR = Math.min(g.vw, g.vh) * 0.4 * z;

      // Concentric wind-force rings (40, 80, 120 km/h)
      ctx.setLineDash([2, 8]);
      ctx.lineWidth = 1;
      for (const [kmh, lbl] of [
        [40, '40 KM/H · BREEZE'],
        [80, '80 KM/H · GALE'],
        [120, '120 KM/H · FOEHN'],
      ] as const) {
        const r = (kmh / 145) * maxR;
        ctx.globalAlpha = a * 0.2;
        ctx.strokeStyle = kmh >= 120 ? '#FB7185' : '#38BDF8';
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = a * 0.55;
        ctx.fillStyle = kmh >= 120 ? '#FDA4AF' : '#94A3B8';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, ox + 6, oy - r - 3);
      }

      // 8-point subtle compass rays
      ctx.strokeStyle = '#94A3B8';
      ctx.globalAlpha = a * 0.1;
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + Math.sin(ang) * maxR, oy - Math.cos(ang) * maxR);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Cardinal wind-push compass labels
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#BAE6FD';
      ctx.globalAlpha = a * 0.6;
      const cardR = maxR + 16;
      ctx.fillText('N', ox, oy - cardR);
      ctx.fillText('S', ox, oy + cardR);
      ctx.fillText('E', ox + cardR, oy);
      ctx.fillText('W', ox - cardR, oy);

      // Calm core dot
      ctx.globalAlpha = a * 0.7;
      ctx.fillStyle = '#38BDF8';
      ctx.beginPath();
      ctx.arc(ox, oy, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  private drawWeatherLayer(
    h: number,
    wWx: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    for (const p of this.fires) {
      if (p.grp !== h || p.alpha < 0.005) continue;
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;
      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));

      const ox = g.cx * z + tx;
      const oy = g.cy * z + ty;
      for (let i = 0; i <= maxIdx; i++) {
        const st = p.w.steps[i];
        const [sx, sy] = this.atmoToXY(g, st.spread_deg, st.wind_kmh);
        p.curveX[i] = sx;
        p.curveY[i] = sy;
      }
      const pk = Math.min(maxIdx, p.peakStepIdx);
      p.hitX = p.curveX[pk];
      p.hitY = p.curveY[pk];
      p.hitR = 12;

      if (p === focusFire) continue;
      const baseA = p.alpha * wWx * dimMul * Math.min(1.15, baseScale * 1.15);

      // Flowing wind-stream filament from calm center -> daily wind shifts -> blowup peak
      const stPk = p.w.steps[pk];
      const col = metricColor(colorBy, stPk.frp_mw, stPk.dnbr, stPk.fwi);
      ctx.strokeStyle = col;
      ctx.lineWidth = 0.8;
      ctx.globalAlpha = Math.min(0.45, baseA * 0.24);
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(p.curveX[0], p.curveY[0]);
      ctx.stroke();

      for (let i = 1; i <= maxIdx; i++) {
        const st = p.w.steps[i];
        ctx.strokeStyle = metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
        ctx.lineWidth = 1.0 + clamp01(st.vpd_kpa / 7.5) * 2.2;
        ctx.globalAlpha = Math.min(0.85, baseA * (0.25 + 0.55 * (i / p.nSteps)));
        ctx.beginPath();
        ctx.moveTo(p.curveX[i - 1], p.curveY[i - 1]);
        ctx.lineTo(p.curveX[i], p.curveY[i]);
        ctx.stroke();
      }

      // Glowing ember pearl at peak blowup wind state, sized by VPD dryness
      const pearlR = (3.2 + clamp01(p.w.peak_vpd_kpa / 8) * 5.5) * Math.sqrt(z);
      const aura = ctx.createRadialGradient(p.hitX, p.hitY, 0.5, p.hitX, p.hitY, pearlR * 2.1);
      aura.addColorStop(0, '#FEF3C7');
      aura.addColorStop(0.4, col);
      aura.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = aura;
      ctx.globalAlpha = Math.min(0.9, baseA * 0.78);
      ctx.beginPath();
      ctx.arc(p.hitX, p.hitY, pearlR * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // ---------- View 5: Global Geography Map ----------

  private drawLand(alpha: number, s: number): void {
    const { ctx, H } = this;
    const { z, tx, ty } = this.cam;
    for (let h = 0; h < this.nGroups; h++) {
      const a = h === 0 ? alpha : alpha * s;
      if (a < 0.005) continue;
      const g = this.geos[h];
      ctx.save();
      ctx.beginPath();
      ctx.rect((g.cx - g.vw / 2) * z + tx, 0, g.vw * z, H);
      ctx.clip();
      // Subtle 30° cartographic graticule & equator/tropics hairlines
      ctx.lineWidth = 0.6;
      ctx.strokeStyle = `rgba(148,163,184,${0.065 * a})`;
      ctx.beginPath();
      for (let lon = -180; lon <= 180; lon += 30) {
        const gx = (g.cx + (lon - MAP_CENTER_LON) * g.mk) * z + tx;
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, H);
      }
      for (let lat = -60; lat <= 60; lat += 30) {
        const gy = (g.cy - lat * g.mk) * z + ty;
        ctx.moveTo((g.cx - g.vw / 2) * z + tx, gy);
        ctx.lineTo((g.cx + g.vw / 2) * z + tx, gy);
      }
      ctx.stroke();

      // Emphasized Equator hairline
      ctx.strokeStyle = `rgba(253,186,116,${0.12 * a})`;
      ctx.beginPath();
      const eqY = g.cy * z + ty;
      ctx.moveTo((g.cx - g.vw / 2) * z + tx, eqY);
      ctx.lineTo((g.cx + g.vw / 2) * z + tx, eqY);
      ctx.stroke();

      ctx.lineWidth = 0.75;
      ctx.fillStyle = `rgba(148,163,184,${0.065 * a})`;
      ctx.strokeStyle = `rgba(148,163,184,${0.28 * a})`;
      for (const off of [-360, 0, 360]) {
        for (const ring of LAND) {
          ctx.beginPath();
          for (let i = 0; i < ring.length; i++) {
            const x = (g.cx + (ring[i][0] + off - MAP_CENTER_LON) * g.mk) * z + tx;
            const y = (g.cy - ring[i][1] * g.mk) * z + ty;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  private drawMapLayer(
    h: number,
    wMap: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    const { z, tx, ty } = this.cam;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';

    for (const p of this.fires) {
      if (p.grp !== h || p.alpha < 0.005) continue;
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;

      const sx = (g.cx + p.mlon * g.mk) * z + tx;
      const sy = (g.cy - p.mlat * g.mk) * z + ty;
      // Compact, land-faithful marker sizing (avoids oversized bubbles spilling over coastlines)
      const areaFactor = clamp01((Math.log10(Math.max(500, p.w.area_ha)) - 2.7) / 3.4);
      const coreR = (1.8 + areaFactor * 2.2) * Math.min(2.2, Math.sqrt(z));
      const glowR = (5.0 + areaFactor * 6.5) * Math.min(2.8, Math.sqrt(z));
      p.hitX = sx;
      p.hitY = sy;
      p.hitR = Math.max(8, glowR);

      if (p === focusFire) continue;
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      const baseA = p.alpha * wMap * dimMul * Math.min(1.2, baseScale * 1.25);

      // Tight thermal glow localized on the landmass
      const grad = ctx.createRadialGradient(sx, sy, 0.4, sx, sy, glowR);
      grad.addColorStop(0, col);
      grad.addColorStop(0.45, col);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = Math.min(0.85, baseA * 0.65);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(sx, sy, glowR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp incandescent ignition pinpoint at exact (lon, lat)
      ctx.fillStyle = '#FEF3C7';
      ctx.globalAlpha = Math.min(0.95, baseA * 0.9);
      ctx.beginPath();
      ctx.arc(sx, sy, coreR * 0.65, 0, Math.PI * 2);
      ctx.fill();

      // When zoomed in, reveal compact true-orientation isochrone contour around the pin
      if (z > 1.6) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1;
        ctx.globalAlpha = Math.min(0.9, baseA * clamp01((z - 1.6) / 1.5) * 0.85);
        const rad = p.w.steps[Math.min(p.nSteps - 1, Math.floor(fracStep))].radii_km;
        const kmToPx = (g.mk / 111.19) * z * 2.5; // gently exaggerated 2.5x only when zoomed in
        ctx.beginPath();
        for (let a = 0; a < N_ANGLES; a += 2) {
          const rr = Math.max(coreR, rad[a] * kmToPx);
          const x = sx + COS_A[a] * rr;
          const y = sy + SIN_A[a] * rr;
          if (a === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ---------- Focused (Hovered or Pinned) Wildfire Highlight ----------

  private drawFocusedFire(
    p: Prepared,
    w: number[],
    wsReal: number,
    wsEq: number,
    wsWind: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    showWx: boolean,
    showVenation: boolean,
  ): void {
    const { ctx } = this;
    const [wIso, wFrp, wEnv, wWx, wMap] = w;
    const g = this.geoFor(p, swapE);
    const { fracStep } = this.stepFraction(p, progress);
    if (fracStep < 0) return;
    const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));

    ctx.save();
    ctx.globalCompositeOperation = 'source-over';

    if (wIso > 0.4) {
      const tmpX = new Float32Array(N_ANGLES);
      const tmpY = new Float32Array(N_ANGLES);
      const { z, tx, ty } = this.cam;
      const ox = g.cx * z + tx;
      const oy = g.cy * z + ty;

      // Radial thermal gradient fill inside outermost isochrone
      this.projectRing(p, maxIdx, g, wsReal, wsEq, wsWind, tmpX, tmpY);
      let maxScreenR = 24;
      let crestA = 0;
      for (let a = 0; a < N_ANGLES; a++) {
        const d = Math.hypot(tmpX[a] - ox, tmpY[a] - oy);
        if (d > maxScreenR) {
          maxScreenR = d;
          crestA = a;
        }
      }
      this.traceSmoothClosed(tmpX, tmpY);
      const fillGrad = ctx.createRadialGradient(ox, oy, 2, ox, oy, maxScreenR);
      fillGrad.addColorStop(0, 'rgba(254, 240, 138, 0.22)');
      fillGrad.addColorStop(0.35, 'rgba(249, 115, 22, 0.14)');
      fillGrad.addColorStop(0.8, 'rgba(185, 28, 28, 0.08)');
      fillGrad.addColorStop(1, 'rgba(8, 9, 12, 0.02)');
      ctx.fillStyle = fillGrad;
      ctx.fill();

      // Draw ALL temporal isochrone rings of the focused fire so progression is crystal clear
      for (let sIdx = 0; sIdx <= maxIdx; sIdx++) {
        const isOuter = sIdx === maxIdx;
        const st = p.w.steps[sIdx];
        this.projectRing(p, sIdx, g, wsReal, wsEq, wsWind, tmpX, tmpY);
        this.traceSmoothClosed(tmpX, tmpY);
        ctx.strokeStyle = isOuter ? '#FFFFFF' : metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
        ctx.lineWidth = isOuter ? 2.1 : 1.05;
        ctx.shadowColor = isOuter ? 'rgba(254,240,138,0.85)' : 'transparent';
        ctx.shadowBlur = isOuter ? 14 : 0;
        ctx.globalAlpha = isOuter ? 1 : 0.28 + 0.58 * (sIdx / Math.max(1, maxIdx));
        ctx.stroke();
      }
      ctx.shadowBlur = 0;

      // Highlighted petiole, midrib & lateral leaf veins inside the focused spread
      if (showVenation) {
        this.drawFireVenation(p, maxIdx, g, wsReal, wsEq, wsWind, colorBy, 1, true);
      }

      // Delicate editorial isochrone timestamp callout at the head-fire crest
      const stOut = p.w.steps[maxIdx];
      const cxCrest = tmpX[crestA];
      const cyCrest = tmpY[crestA];
      const dxC = cxCrest - ox;
      const dyC = cyCrest - oy;
      const lenC = Math.max(1, Math.hypot(dxC, dyC));
      const lx = cxCrest + (dxC / lenC) * 14;
      const ly = cyCrest + (dyC / lenC) * 14;
      ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillStyle = '#FEF3C7';
      ctx.globalAlpha = 0.85;
      ctx.textAlign = dxC >= 0 ? 'left' : 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`T+${Math.round(stOut.hour / 24)}d · ${stOut.area_ha.toLocaleString()} ha`, lx, ly);

      // ERA5 wind vector arrow radiating from pinned ignition origin
      if (showWx) {
        const rot = wsWind * p.windRot;
        const stCur = p.w.steps[maxIdx];
        const ang = (stCur.spread_deg * Math.PI) / 180 + rot;
        const vecLen = Math.min(g.vw, g.vh) * 0.24 * z;
        const vx = ox + Math.sin(ang) * vecLen;
        const vy = oy - Math.cos(ang) * vecLen;
        ctx.strokeStyle = '#38BDF8';
        ctx.fillStyle = '#38BDF8';
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(vx, vy);
        ctx.stroke();
        // Arrowhead
        const head = 7;
        ctx.beginPath();
        ctx.moveTo(vx, vy);
        ctx.lineTo(vx - Math.sin(ang - 0.4) * head, vy + Math.cos(ang - 0.4) * head);
        ctx.lineTo(vx - Math.sin(ang + 0.4) * head, vy + Math.cos(ang + 0.4) * head);
        ctx.closePath();
        ctx.fill();
        // Crisp pill badge so ERA5 vector label never clashes with bright isochrone lines
        const fromDeg = (stCur.spread_deg + 180) % 360;
        const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
        const compass = dirs[Math.round(fromDeg / 45) % 8];
        const lbl = `FROM ${compass} ${fromDeg}° · ${stCur.wind_kmh} km/h · VPD ${stCur.vpd_kpa} kPa · HDW ${stCur.hdw}`;
        ctx.font = '10px "JetBrains Mono", ui-monospace, monospace';
        const tw = ctx.measureText(lbl).width;
        const bx = vx + 10;
        const by = vy - 10;
        ctx.globalAlpha = 0.88;
        ctx.fillStyle = '#08090C';
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(bx - 6, by - 7, tw + 12, 18, 5);
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = '#BAE6FD';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl, bx, by + 2);
      }

      // Luminous ignition origin pin
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(ox, oy, 3.8, 0, Math.PI * 2);
      ctx.fill();
    } else if (wFrp > 0.4) {
      const { z, ty } = this.cam;
      const yBot = g.py1 * z + ty;
      const bx = p.hitX;
      const by = p.hitY;
      const bloomR = Math.max(14, p.hitR);

      // Glowing white-gold stem from ash horizon up to bloom
      ctx.strokeStyle = 'rgba(254, 243, 199, 0.75)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(bx, yBot);
      ctx.lineTo(bx, by);
      ctx.stroke();

      // Highlighted sculptural isochrone flower
      const rad = p.w.steps[maxIdx].radii_km;
      ctx.strokeStyle = '#FFFFFF';
      ctx.fillStyle = 'rgba(249, 115, 22, 0.18)';
      ctx.shadowColor = 'rgba(254, 240, 138, 0.9)';
      ctx.shadowBlur = 14;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let a = 0; a < N_ANGLES; a++) {
        const rr = rad[a] * p.eqScale * bloomR * 0.76;
        const x = bx + COS_A[a] * rr;
        const y = by + SIN_A[a] * rr;
        if (a === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(bx, by, 3.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (wWx > 0.4 || wEnv > 0.4) {
      ctx.strokeStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(255,255,255,0.8)';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 2.4;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (let i = 0; i <= maxIdx; i++) {
        if (i === 0) ctx.moveTo(p.curveX[i], p.curveY[i]);
        else ctx.lineTo(p.curveX[i], p.curveY[i]);
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Peak marker
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(p.hitX, p.hitY, 4.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (wMap > 0.4) {
      ctx.strokeStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(255,255,255,0.85)';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(p.hitX, p.hitY, Math.min(11, Math.max(7, p.hitR * 0.9)), 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(p.hitX, p.hitY, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  private drawPanelChrome(
    alpha: number,
    grid: { cols: number; rows: number },
    labels: string[],
    geos: Geo[],
    n: number,
  ): void {
    if (alpha < 0.005) return;
    const { ctx, W, H, dpr } = this;
    const { cols, rows } = grid;
    const r = this.rect;
    ctx.save();
    ctx.globalAlpha = alpha * 0.45;
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1 / dpr + 0.25;
    ctx.beginPath();
    for (let c = 1; c < cols; c++) {
      const dx = Math.round(r.x0 + (c * r.w) / cols) + 0.5;
      ctx.moveTo(dx, 0);
      ctx.lineTo(dx, H);
    }
    for (let rr = 1; rr < rows; rr++) {
      const dy = Math.round(r.y0 + (rr * r.h) / rows) + 0.5;
      ctx.moveTo(0, dy);
      ctx.lineTo(W, dy);
    }
    ctx.stroke();

    ctx.font = `${n > 3 ? 9 : 10}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#94A3B8';
    ctx.globalAlpha = alpha * 0.85;
    const cellW = r.w / cols;
    for (let h = 0; h < n; h++) {
      const g = geos[h];
      const col = h % cols;
      const row = Math.floor(h / cols);
      const lift = cols >= 3 && row === rows - 1 && (col === 0 || col === cols - 1) ? 46 : 0;
      const y = g.cy + r.h / rows / 2 - 6 - lift;
      ctx.fillText(labels[h] ?? '', g.cx, y, Math.max(40, cellW - 8));
    }
    ctx.restore();
  }

  // ---------- hover hit testing ----------

  private updateHover(mode: ViewMode): void {
    const ptr = this.pointer;
    if (!ptr || this.dragging || this.play.active) {
      this.setHover(null);
      return;
    }
    let best: Prepared | null = null;
    let bestD2 = mode === 'isochrone' ? 14 * 14 : 18 * 18;

    for (const p of this.fires) {
      if (!p.target || p.alpha < 0.5) continue;
      if (mode === 'isochrone') {
        for (let a = 0; a < N_ANGLES; a++) {
          const next = (a + 1) % N_ANGLES;
          const d2 = segDist2(ptr.x, ptr.y, p.polyX[a], p.polyY[a], p.polyX[next], p.polyY[next]);
          if (d2 < bestD2) {
            bestD2 = d2;
            best = p;
          }
        }
      } else if (mode === 'map' || mode === 'frp') {
        const dx = ptr.x - p.hitX;
        const dy = ptr.y - p.hitY;
        const d2 = dx * dx + dy * dy;
        const lim = Math.max(14, p.hitR);
        if (d2 < lim * lim && d2 < bestD2) {
          bestD2 = d2;
          best = p;
        }
      } else {
        for (let i = 1; i < p.nSteps; i++) {
          const d2 = segDist2(ptr.x, ptr.y, p.curveX[i - 1], p.curveY[i - 1], p.curveX[i], p.curveY[i]);
          if (d2 < bestD2) {
            bestD2 = d2;
            best = p;
          }
        }
      }
    }
    this.setHover(best);
  }
}

function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 === 0 ? 0 : ((px - ax) * abx + (py - ay) * aby) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (ax + abx * t);
  const dy = py - (ay + aby * t);
  return dx * dx + dy * dy;
}
