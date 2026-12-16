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
const N_ANGLES = 18;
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
  low: '#7F1D1D',
  mod: '#B91C1C',
  high: '#EF4444',
  extreme: '#F97316',
} as const;

export const SEVERITY_COLORS = {
  low: '#10B981',
  mod: '#14B8A6',
  high: '#FACC15',
  extreme: '#F43F5E',
} as const;

export const WEATHER_COLORS = {
  low: '#38BDF8',
  mod: '#3B82F6',
  high: '#A855F7',
  extreme: '#F43F5E',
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

// Deep blazing fire-red radiative power palette (MW)
const FRP_LUT = buildLut(
  [
    [0, 0x6b, 0x14, 0x14],
    [1800, 0x99, 0x1b, 0x1b],
    [4500, 0xdc, 0x26, 0x26],
    [8500, 0xef, 0x44, 0x44],
    [13800, 0xf9, 0x73, 0x16],
  ],
  14500,
);

// Burn Damage / Severity palette (emerald -> teal -> gold -> scorched magenta across actual dNBR 420–830 range)
const SEV_LUT = buildLut(
  [
    [400, 0x10, 0xb9, 0x81],
    [540, 0x14, 0xb8, 0xa6],
    [655, 0xfa, 0xcc, 0x15],
    [740, 0xf4, 0x3f, 0x5e],
    [840, 0xff, 0x80, 0xb5],
  ],
  850,
);

// Atmospheric Wind & Fire Weather palette (cyan -> cobalt -> vivid violet -> warning rose across actual FFWI 25–145)
const FWI_LUT = buildLut(
  [
    [25, 0x38, 0xbd, 0xf8],
    [60, 0x3b, 0x82, 0xf6],
    [95, 0xa8, 0x55, 0xf7],
    [125, 0xf4, 0x3f, 0x5e],
    [145, 0xfd, 0xa4, 0xaf],
  ],
  145,
);

export function metricColor(metric: ColorMetric, frp: number, dnbr: number, fwi: number): string {
  if (metric === 'severity') {
    return SEV_LUT[Math.max(0, Math.min(255, Math.round((dnbr / 850) * 255)))];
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
  /** Equal-distance normalization factor: 1 / (start-to-end reach along prevailing spread direction in km) */
  distScale: number;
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
  rEq: number; // canonical radius px (Equal-area mode)
  rDist: number; // fixed start-to-end reach px (Equal-distance mode)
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
  /** [real, equal, distance] weights */
  private scaleTween = new Tween([0, 1, 0], TRANSITION_MS);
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
    return { cx: 0, cy: 0, vw: 1, vh: 1, kKm: 4, rEq: 100, rDist: 140, mk: 1, px0: 0, px1: 1, py0: 0, py1: 1 };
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
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0 && this.dragging) {
      this.dragging = false;
      this.updateCursor();
    }
  };

  private updateCursor(): void {
    this.canvas.style.cursor = this.dragging ? 'grabbing' : this.hovered ? 'crosshair' : 'grab';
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
      this.scaleTween.retarget(
        [next.scale === 'real' ? 1 : 0, next.scale === 'equal' ? 1 : 0, next.scale === 'distance' ? 1 : 0],
        now,
      );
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

    // Exact start-to-end reach (km) from ignition (0,0) along prevailing spread direction
    const sectorF = (((w.prevailing_deg / 360) % 1) + 1) % 1;
    const a0 = Math.floor(sectorF * N_ANGLES) % N_ANGLES;
    const a1 = (a0 + 1) % N_ANGLES;
    const aFrac = sectorF * N_ANGLES - Math.floor(sectorF * N_ANGLES);
    const headReachKm = lerp(lastR[a0], lastR[a1], aFrac);
    const distScale = 1 / Math.max(0.5, headReachKm);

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
      distScale,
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
      if (pl.clock > pl.t1 + pl.dur * pl.rate * 0.65) {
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

  private computeGeos(now: number): { w: number[]; s: number; ws: number[]; wAlign: number } {
    const w = this.modeTween.value(now);
    const ws = this.scaleTween.value(now);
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
    return { w, s, ws, wAlign };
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
    const rDist = 0.34 * m;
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
      g.rDist = rDist;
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
    out.rDist = lerp(a.rDist, b.rDist, e);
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
    const { w, s, ws, wAlign } = this.computeGeos(now);
    const [wIso, wFrp, wEnv, wWx, wMap] = w;
    const [wsReal, wsEq, wsDist] = ws;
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
    if (wIso * ax > 0.01) this.drawIsochroneGuides(wIso * ax, wsReal, wsDist, wsWind, s, showWx);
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
    const density = clamp01(Math.pow(36 / Math.max(this.lastCount, 1), 0.52));
    const baseScale = Math.max(0.22, density) * this.intensity;

    const focusFire = this.hovered ?? this.selected;

    for (let h = 0; h < this.nGroups; h++) {
      if (clipSplit) {
        ctx.save();
        clipTo(h);
      }
      if (wIso > 0.01)
        this.drawIsochroneLayer(h, wIso, wsReal, wsEq, wsDist, wsWind, swapE, colorBy, progress, dimMul, baseScale, showVenation, focusFire);
      if (wFrp > 0.01) this.drawFrpLayer(h, wFrp, wsReal, wsEq, wsDist, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (wEnv > 0.01) this.drawEnvelopeLayer(h, wEnv, wsReal, swapE, colorBy, progress, dimMul, baseScale, showWx, focusFire);
      if (wWx > 0.01) this.drawWeatherLayer(h, wWx, wsReal, wsEq, wsDist, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (wMap > 0.01) this.drawMapLayer(h, wMap, swapE, colorBy, progress, dimMul, baseScale, focusFire);
      if (clipSplit) ctx.restore();
    }

    // Highlighted (hovered or pinned) wildfire on top in crisp incandescent detail
    if (focusFire && focusFire.alpha > 0.01) {
      if (clipSplit) {
        ctx.save();
        clipTo(focusFire.grp);
      }
      this.drawFocusedFire(focusFire, w, wsReal, wsEq, wsDist, wsWind, swapE, colorBy, progress, showWx, showVenation);
      if (clipSplit) ctx.restore();
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    this.updateHover(activeMode);
  }

  /** Computes playback/intro/scrub fractional step index (0..nSteps-1) for one fire, or -1 if not yet ignited. */
  private stepFraction(p: Prepared, progress: number): { fracStep: number; growing: boolean } {
    if (progress <= 0.001) return { fracStep: -1, growing: false };
    const pl = this.play;
    if (pl.active) {
      if (pl.clock < p.w.t0) return { fracStep: -1, growing: false };
      const f = clamp01((pl.clock - p.w.t0) / (pl.dur * pl.rate));
      const eased = 1 - Math.pow(1 - f, 2.2);
      return { fracStep: eased * (p.nSteps - 1) * progress, growing: f < 1 };
    }
    const easeIntro = 1 - Math.pow(1 - this.intro, 3);
    return { fracStep: easeIntro * progress * (p.nSteps - 1), growing: progress < 1 };
  }

  private geoFor(p: Prepared, swapE: number): Geo {
    return this.swapActive
      ? this.blendGeo(this.scratchGeo, this.prevSnap.geos[p.pgrp], this.geos[p.grp], swapE)
      : this.geos[p.grp];
  }

  // ---------- View 1: Isochrone Expansion (Origin-Pinned) ----------

  private drawIsochroneGuides(alpha: number, wsReal: number, wsDist: number, wsWind: number, s: number, showWx: boolean): void {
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

      // Equal-area reference ring
      if (1 - wsReal - wsDist > 0.02) {
        const r = g.rEq * z;
        ctx.setLineDash([2, 8]);
        ctx.globalAlpha = a * Math.max(0, 1 - wsReal - wsDist) * 0.18;
        ctx.strokeStyle = '#FDBA74';
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Fixed-distance reference ring + downwind end-point anchor (in Equal distance mode)
      if (wsDist > 0.02) {
        const r = g.rDist * z;
        ctx.setLineDash([2, 8]);
        ctx.globalAlpha = a * wsDist * 0.24;
        ctx.strokeStyle = '#FCA5A5';
        ctx.beginPath();
        ctx.arc(ox, oy, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        if (wsWind > 0.5) {
          ctx.globalAlpha = a * wsDist * 0.85;
          ctx.fillStyle = '#FEF3C7';
          ctx.beginPath();
          ctx.arc(ox, oy - r, 2.8, 0, Math.PI * 2);
          ctx.fill();
        }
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

  /** Smoothly projects an isochrone ring at any fractional step (0..nSteps-1) for silky 60fps timelapse growth. */
  private projectRingSmooth(
    p: Prepared,
    fracStep: number,
    g: Geo,
    wsReal: number,
    wsEq: number,
    wsDist: number,
    wsWind: number,
    outX: Float32Array,
    outY: Float32Array,
  ): void {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const pxPerKm = wsReal * g.kKm + wsEq * (g.rEq * p.eqScale) + wsDist * (g.rDist * p.distScale);
    const rot = wsWind * p.windRot;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const i0 = Math.min(p.nSteps - 1, Math.max(0, Math.floor(fracStep)));
    const i1 = Math.min(p.nSteps - 1, i0 + 1);
    const t = fracStep - Math.floor(fracStep);
    const r0 = p.w.steps[i0].radii_km;
    const r1 = p.w.steps[i1].radii_km;
    // Grow smoothly from 0 at ignition (fracStep < 1 blends from 0 -> step 0)
    const growIn = fracStep < 1 ? easeInOutCubic(clamp01(fracStep)) : 1;
    for (let a = 0; a < N_ANGLES; a++) {
      const rKm = (fracStep < 1 ? r0[a] * growIn : lerp(r0[a], r1[a], t));
      const rPx = rKm * pxPerKm * z;
      const ux = COS_A[a];
      const uy = SIN_A[a];
      const rx = ux * cosR - uy * sinR;
      const ry = ux * sinR + uy * cosR;
      outX[a] = ox + rx * rPx;
      outY[a] = oy + ry * rPx;
    }
  }

  private projectRing(
    p: Prepared,
    stepIdx: number,
    g: Geo,
    wsReal: number,
    wsEq: number,
    wsDist: number,
    wsWind: number,
    outX: Float32Array,
    outY: Float32Array,
  ): void {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const pxPerKm = wsReal * g.kKm + wsEq * (g.rEq * p.eqScale) + wsDist * (g.rDist * p.distScale);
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
    wsDist: number,
    wsWind: number,
  ): [number, number] {
    const { z, tx, ty } = this.cam;
    const ox = g.cx * z + tx;
    const oy = g.cy * z + ty;
    const pxPerKm = (wsReal * g.kKm + wsEq * (g.rEq * p.eqScale) + wsDist * (g.rDist * p.distScale)) * z;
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
    wsDist: number,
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
      const [x0, y0] = this.toScreenKm(p, p.midX[s - 1], p.midY[s - 1], g, wsReal, wsEq, wsDist, wsWind);
      const [x1, y1] = this.toScreenKm(p, p.midX[s], p.midY[s], g, wsReal, wsEq, wsDist, wsWind);
      const taper = 1 - (s - 1) / Math.max(1, p.nSteps); // 1.0 at petiole -> ~0.1 at apex
      const st = p.w.steps[Math.min(p.nSteps - 1, s - 1)];
      ctx.strokeStyle = focused ? '#FCA5A5' : metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
      ctx.lineWidth = focused ? 0.5 + 0.75 * taper : 0.4 + 0.65 * taper;
      ctx.globalAlpha = focused ? Math.min(0.82, alpha * (0.4 + 0.42 * taper)) : Math.min(0.55, alpha * (0.24 + 0.3 * taper));
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    // 2. Secondary lateral veins branching gracefully off the midrib into flank lobes
    for (const v of p.veins) {
      if (v.step > maxIdx) continue;
      const [x0, y0] = this.toScreenKm(p, v.x0, v.y0, g, wsReal, wsEq, wsDist, wsWind);
      const [cx, cy] = this.toScreenKm(p, v.cx, v.cy, g, wsReal, wsEq, wsDist, wsWind);
      const [x1, y1] = this.toScreenKm(p, v.x1, v.y1, g, wsReal, wsEq, wsDist, wsWind);
      const st = p.w.steps[v.step];
      ctx.strokeStyle = focused ? '#EF4444' : metricColor(colorBy, st.frp_mw, st.dnbr, st.fwi);
      ctx.lineWidth = focused ? 0.6 : 0.45;
      ctx.globalAlpha = focused ? Math.min(0.55, alpha * 0.48) : Math.min(0.38, alpha * 0.2);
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
    wsDist: number,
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
      // Smoothly interpolate outer ring during timelapse / intro for silky 60fps expansion
      if (growing || this.intro < 1) {
        this.projectRingSmooth(p, fracStep, g, wsReal, wsEq, wsDist, wsWind, p.polyX, p.polyY);
      } else {
        this.projectRing(p, maxIdx, g, wsReal, wsEq, wsDist, wsWind, p.polyX, p.polyY);
      }
      p.hitX = g.cx * this.cam.z + this.cam.tx;
      p.hitY = g.cy * this.cam.z + this.cam.ty;

      if (p === focusFire) continue;

      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      const baseA = p.alpha * wIso * dimMul * baseScale;

      // Unified filled-leaf silhouette: subtle luminous translucent fill + crisp thin outline
      this.traceSmoothClosed(p.polyX, p.polyY);
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = col;
      // Ultra-light density-aware fill so 480+ overlapping leaves stay airy with delicate crimson gradation
      const fillDensity = clamp01(Math.pow(65 / Math.max(this.lastCount, 1), 0.75));
      ctx.globalAlpha = Math.min(0.018, p.alpha * wIso * dimMul * (0.003 + 0.004 * this.intensity) * fillDensity);
      ctx.fill();

      // Thin crisp luminous outline (constant width & brightness while growing and once finished)
      ctx.strokeStyle = col;
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = Math.min(0.85, baseA * 0.62);
      ctx.stroke();

      // Subtle mid-progression contour inside the leaf
      if (maxIdx >= 4) {
        const midIdx = Math.floor(maxIdx * 0.52);
        this.projectRing(p, midIdx, g, wsReal, wsEq, wsDist, wsWind, tmpX, tmpY);
        this.traceSmoothClosed(tmpX, tmpY);
        ctx.lineWidth = 0.65;
        ctx.globalAlpha = Math.min(0.35, baseA * 0.18);
        ctx.stroke();
      }

      if (showVenation) {
        this.drawFireVenation(p, maxIdx, g, wsReal, wsEq, wsDist, wsWind, colorBy, baseA, false);
      }
    }
    ctx.restore();
  }

  // ---------- View 2: Flare (Size vs. Fire Power — Interior-Filled Fire Silhouettes) ----------

  /** Maps (area_ha, peak_frp) -> (x, y) across an open, non-clumped gallery space. */
  private flareToXY(g: Geo, areaHa: number, frpMw: number): [number, number] {
    const { z, tx, ty } = this.cam;
    // Left -> Right: Burned Area (log scale 700 ha -> 1,200,000 ha) — spreads all 65 fires evenly!
    const fx = clamp01((Math.log10(Math.max(600, areaHa)) - 2.8) / 3.35);
    // Bottom -> Top: Fire Heat Power (log scale 2,000 -> 15,000 MW)
    const fy = clamp01((Math.log10(Math.max(1800, frpMw)) - 3.25) / 0.96);
    const x = lerp(g.px0 + 14, g.px1 - 14, fx) * z + tx;
    const y = lerp(g.py1 - 24, g.py0 + 26, fy) * z + ty;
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

      // Quiet baseline with human-scale burned area landmarks
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.moveTo(x0, yBot);
      ctx.lineTo(x1, yBot);
      ctx.stroke();

      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 0.8;
      for (const [ha, lbl] of [
        [2000, '2K HA · TOWN-SCALE'],
        [20000, '20K HA'],
        [150000, '150K HA'],
        [800000, '800K+ HA · MEGAFIRE'],
      ] as const) {
        const [gx] = this.flareToXY(g, ha, 4000);
        ctx.globalAlpha = a * 0.09;
        ctx.beginPath();
        ctx.moveTo(gx, yTop + 14);
        ctx.lineTo(gx, yBot);
        ctx.stroke();
        ctx.globalAlpha = a * 0.58;
        ctx.fillStyle = '#94A3B8';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(lbl, gx, yBot + 10);
      }

      for (const [mw, lbl] of [
        [3000, 'MODERATE HEAT (3 GW)'],
        [6500, 'INTENSE (6.5 GW)'],
        [12000, 'EXTREME FIRE-STORM (12 GW)'],
      ] as const) {
        const [, gy] = this.flareToXY(g, 10000, mw);
        ctx.globalAlpha = a * 0.09;
        ctx.beginPath();
        ctx.moveTo(x0, gy);
        ctx.lineTo(x1, gy);
        ctx.stroke();
        ctx.globalAlpha = a * 0.52;
        ctx.fillStyle = '#94A3B8';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, x0 + 4, gy - 4);
      }
      ctx.setLineDash([]);

      // Plain-English top whisper
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FDBA74';
      ctx.globalAlpha = a * 0.65;
      ctx.fillText('EACH SHAPE IS A REAL FIRE FOOTPRINT · HIGHER = MORE VIOLENT HEAT · FURTHER RIGHT = MORE LAND BURNED', x0, yTop - 6);
    }
    ctx.restore();
  }

  /** Computes px-per-km scale for miniature fire silhouettes in Flare & Wind views honoring Spread Scale. */
  private miniPxPerKm(p: Prepared, wsReal: number, wsEq: number, wsDist: number, baseSizePx: number): number {
    const { z } = this.cam;
    const sz = baseSizePx * Math.sqrt(z);
    // Equal area: canonical equal footprint area; Equal distance: fixed head-fire reach; Real km: true km proportion
    const realPxPerKm = (sz * 1.65) / this.reach90;
    return wsReal * realPxPerKm + wsEq * (sz * p.eqScale) + wsDist * (sz * 1.45 * p.distScale);
  }

  /** Traces a fire's actual smooth closed silhouette centered on its own geometric centroid (wind-aligned to match Spread). */
  private traceCenteredSilhouette(p: Prepared, stepIdx: number, cx: number, cy: number, pxPerKm: number): number {
    const rad = p.w.steps[stepIdx].radii_km;
    const centX = p.midX[Math.min(p.nSteps, stepIdx + 1)] * 0.52;
    const centY = p.midY[Math.min(p.nSteps, stepIdx + 1)] * 0.52;
    const cosR = Math.cos(p.windRot);
    const sinR = Math.sin(p.windRot);
    const xs = new Float32Array(N_ANGLES);
    const ys = new Float32Array(N_ANGLES);
    let maxR = 0;
    for (let a = 0; a < N_ANGLES; a++) {
      const kx = COS_A[a] * rad[a] - centX;
      const ky = SIN_A[a] * rad[a] - centY;
      const rx = kx * cosR - ky * sinR;
      const ry = kx * sinR + ky * cosR;
      const dx = rx * pxPerKm;
      const dy = ry * pxPerKm;
      xs[a] = cx + dx;
      ys[a] = cy + dy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) maxR = d;
    }
    this.traceSmoothClosed(xs, ys);
    return maxR;
  }

  private drawFrpLayer(
    h: number,
    wFrp: number,
    wsReal: number,
    wsEq: number,
    wsDist: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    ctx.save();

    // Draw largest silhouettes first so smaller fires sit cleanly ON TOP and are never buried
    const ordered = this.fires
      .filter((p) => p.grp === h && p.alpha >= 0.005)
      .sort((a, b) => b.w.area_ha - a.w.area_ha);

    for (const p of ordered) {
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;
      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));

      const [bx, by] = this.flareToXY(g, p.w.area_ha, p.w.peak_frp);
      const pxPerKm = this.miniPxPerKm(p, wsReal, wsEq, wsDist, 13);

      const maxR = this.traceCenteredSilhouette(p, maxIdx, bx, by, pxPerKm);
      p.hitX = bx;
      p.hitY = by;
      p.hitR = Math.max(10, maxR + 2);

      if (p === focusFire) continue;
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      const baseA = p.alpha * wFrp * dimMul;

      // Exact same unified style as Spread: subtle translucent luminous fill + crisp thin outline
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = col;
      ctx.globalAlpha = Math.min(0.09, baseA * (0.035 + 0.03 * this.intensity));
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = Math.min(0.65, baseA * baseScale * 0.72);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- View 3: Pulse (Life of a Fire — 0% to 100% Growth Curves, 100% Hoverable) ----------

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
      const yTop = (g.py0 + 16) * z + ty;
      const yBot = (g.py1 - 6) * z + ty;

      // Clean bottom baseline & subtle 50% / 100% guides
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.28)';
      ctx.lineWidth = 1;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.moveTo(x0, yBot);
      ctx.lineTo(x1, yBot);
      ctx.stroke();

      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = '#94A3B8';
      for (const [frac, lbl] of [
        [0.5, '50% OF FINAL SIZE'],
        [1.0, '100% · FULLY BURNED'],
      ] as const) {
        const gy = lerp(yBot, yTop, frac);
        ctx.globalAlpha = a * 0.14;
        ctx.beginPath();
        ctx.moveTo(x0, gy);
        ctx.lineTo(x1, gy);
        ctx.stroke();
        ctx.globalAlpha = a * 0.52;
        ctx.fillStyle = '#94A3B8';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, x0 + 4, gy - 4);
      }
      ctx.setLineDash([]);

      // Time axis labels along bottom
      const ticks = wsReal > 0.5 ? ['DAY 0', '15 DAYS', '30 DAYS', '60 DAYS+'] : ['IGNITION', 'EARLY LIFE', 'MID-LIFE', 'CONTAINMENT'];
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ticks.forEach((lbl, i) => {
        const gx = lerp(x0, x1, i / (ticks.length - 1));
        ctx.globalAlpha = a * 0.58;
        ctx.fillStyle = i === 0 ? '#FEF3C7' : '#94A3B8';
        ctx.fillText(lbl, gx, yBot + 10);
      });

      // Plain-English pattern callouts so any layperson immediately reads the curves
      ctx.globalAlpha = a * 0.58;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#FEF08A';
      ctx.fillText('↖ STEEP RISE = EXPLOSIVE 24–48h BURST', x0 + 16, yTop + 14);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#FDBA74';
      ctx.fillText('GRADUAL CLIMB = MULTI-WEEK CAMPAIGN ↘', x1 - 8, yBot - 14);

      // Glowing ignition dot at (0%, Day 0)
      ctx.globalAlpha = a * 0.9;
      ctx.fillStyle = '#FEF3C7';
      ctx.beginPath();
      ctx.arc(x0, yBot, 3, 0, Math.PI * 2);
      ctx.fill();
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
    _showWx: boolean,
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

      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yTop = (g.py0 + 16) * z + ty;
      const yBot = (g.py1 - 6) * z + ty;

      for (let i = 0; i <= maxIdx; i++) {
        const st = p.w.steps[i];
        const tNorm = wsReal > 0.5 ? clamp01(st.hour / (75 * 24)) : (i + 1) / p.nSteps;
        const sx = lerp(x0, x1, tNorm);
        const areaFrac = clamp01(st.area_ha / Math.max(1, p.w.area_ha));
        p.curveX[i] = sx;
        p.curveY[i] = lerp(yBot, yTop, areaFrac);
      }
      const pk = Math.min(maxIdx, p.peakStepIdx);
      p.hitX = p.curveX[pk];
      p.hitY = p.curveY[pk];
      p.hitR = 14;

      if (p === focusFire) continue;
      const baseA = p.alpha * wEnv * dimMul * Math.min(0.95, baseScale * 0.72);

      // Smooth quadratic curve from Ignition (x0, yBot) -> step points (NO opaque yellow wall!)
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.05;
      ctx.globalAlpha = Math.min(0.68, baseA * 0.55);
      ctx.beginPath();
      ctx.moveTo(x0, yBot);
      for (let i = 0; i <= maxIdx; i++) {
        if (i === 0) {
          ctx.lineTo(p.curveX[0], p.curveY[0]);
        } else {
          const mx = (p.curveX[i - 1] + p.curveX[i]) * 0.5;
          const my = (p.curveY[i - 1] + p.curveY[i]) * 0.5;
          ctx.quadraticCurveTo(p.curveX[i - 1], p.curveY[i - 1], mx, my);
        }
      }
      if (maxIdx >= 1) ctx.lineTo(p.curveX[maxIdx], p.curveY[maxIdx]);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- View 4: Wind (Visual Wind Tunnel — Real Fire Silhouettes + Wind Streamlines) ----------

  /** Maps (peak_wind_kmh, peak_vpd_kpa) -> (x, y) in a horizontal wind tunnel (wind blowing left -> right). */
  private atmoToXY(g: Geo, windKmh: number, vpdKpa: number): [number, number] {
    const { z, tx, ty } = this.cam;
    // Left -> Right: Peak Wind Speed (38 km/h -> 152 km/h)
    const fx = clamp01((windKmh - 36) / 116);
    // Bottom -> Top: Atmospheric Dryness (VPD 1.0 -> 8.2 kPa)
    const fy = clamp01((vpdKpa - 1.0) / 7.2);
    return [lerp(g.px0 + 18, g.px1 - 24, fx) * z + tx, lerp(g.py1 - 26, g.py0 + 28, fy) * z + ty];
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
      const x0 = g.px0 * z + tx;
      const x1 = g.px1 * z + tx;
      const yTop = g.py0 * z + ty;
      const yBot = g.py1 * z + ty;

      // Quiet baseline
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 1;
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.moveTo(x0, yBot);
      ctx.lineTo(x1, yBot);
      ctx.stroke();

      // Vertical wind-speed zones (left -> right)
      ctx.setLineDash([2, 8]);
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 0.8;
      for (const [kmh, lbl] of [
        [45, '45 KM/H · BREEZE'],
        [80, '80 KM/H · GALE'],
        [115, '115 KM/H · SEVERE'],
        [145, '145 KM/H · EXTREME'],
      ] as const) {
        const [gx] = this.atmoToXY(g, kmh, 3);
        ctx.globalAlpha = a * 0.12;
        ctx.beginPath();
        ctx.moveTo(gx, yTop + 14);
        ctx.lineTo(gx, yBot);
        ctx.stroke();
        ctx.globalAlpha = a * 0.6;
        ctx.fillStyle = kmh >= 115 ? '#FDA4AF' : '#93C5FD';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(lbl, gx, yBot + 10);
      }

      // Horizontal air dryness bands (bottom -> top)
      ctx.strokeStyle = '#94A3B8';
      for (const [vpd, lbl] of [
        [2.5, 'COOLER / HUMID AIR'],
        [5.0, 'HOT & DRY AIR'],
        [7.5, 'EXTREME DESERT DRYNESS'],
      ] as const) {
        const [, gy] = this.atmoToXY(g, 60, vpd);
        ctx.globalAlpha = a * 0.09;
        ctx.beginPath();
        ctx.moveTo(x0, gy);
        ctx.lineTo(x1, gy);
        ctx.stroke();
        ctx.globalAlpha = a * 0.48;
        ctx.fillStyle = '#94A3B8';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'bottom';
        ctx.fillText(lbl, x0 + 4, gy - 4);
      }
      ctx.setLineDash([]);

      // Plain-English top-left whisper
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#93C5FD';
      ctx.globalAlpha = a * 0.65;
      ctx.fillText('WIND TUNNEL → STRONGER WIND STRETCHES FIRES FURTHER RIGHT · HIGHER = DRIER AIR', x0, yTop - 6);
    }
    ctx.restore();
  }

  /** Traces a fire silhouette rotated horizontally pointing right (downwind -> +X) for the Wind Tunnel. */
  private traceWindAlignedRightSilhouette(p: Prepared, stepIdx: number, cx: number, cy: number, pxPerKm: number): number {
    const rad = p.w.steps[stepIdx].radii_km;
    const centX = p.midX[Math.min(p.nSteps, stepIdx + 1)] * 0.52;
    const centY = p.midY[Math.min(p.nSteps, stepIdx + 1)] * 0.52;
    const rot = p.windRot + Math.PI / 2;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);
    const xs = new Float32Array(N_ANGLES);
    const ys = new Float32Array(N_ANGLES);
    let maxR = 0;
    for (let a = 0; a < N_ANGLES; a++) {
      const kx = COS_A[a] * rad[a] - centX;
      const ky = SIN_A[a] * rad[a] - centY;
      const rx = kx * cosR - ky * sinR;
      const ry = kx * sinR + ky * cosR;
      const dx = rx * pxPerKm;
      const dy = ry * pxPerKm;
      xs[a] = cx + dx;
      ys[a] = cy + dy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) maxR = d;
    }
    this.traceSmoothClosed(xs, ys);
    return maxR;
  }

  private drawWeatherLayer(
    h: number,
    wWx: number,
    wsReal: number,
    wsEq: number,
    wsDist: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    baseScale: number,
    focusFire: Prepared | null,
  ): void {
    const { ctx } = this;
    const { z } = this.cam;
    ctx.save();

    // Draw largest silhouettes first so smaller high-wind fires sit cleanly on top
    const ordered = this.fires
      .filter((p) => p.grp === h && p.alpha >= 0.005)
      .sort((a, b) => b.w.area_ha - a.w.area_ha);

    for (const p of ordered) {
      const g = this.geoFor(p, swapE);
      const { fracStep } = this.stepFraction(p, progress);
      if (fracStep < 0) continue;
      const maxIdx = Math.min(p.nSteps - 1, Math.floor(fracStep));

      const [bx, by] = this.atmoToXY(g, p.w.peak_wind_kmh, p.w.peak_vpd_kpa);
      const pxPerKm = this.miniPxPerKm(p, wsReal, wsEq, wsDist, 12);
      const maxR = this.traceWindAlignedRightSilhouette(p, maxIdx, bx, by, pxPerKm);

      p.hitX = bx;
      p.hitY = by;
      p.hitR = Math.max(10, maxR + 2);

      if (p === focusFire) continue;
      const col = metricColor(colorBy, p.w.peak_frp, p.w.mean_dnbr, p.w.peak_fwi);
      const baseA = p.alpha * wWx * dimMul;

      // 1. Sleek icy-cyan wind streamline pushing into the fire from the left (length = wind speed!)
      const streamLen = (14 + clamp01((p.w.peak_wind_kmh - 35) / 115) * 44) * Math.sqrt(z);
      const sx0 = bx - maxR * 0.65 - streamLen;
      const sx1 = bx - maxR * 0.3;
      const sGrad = ctx.createLinearGradient(sx0, by, sx1, by);
      sGrad.addColorStop(0, 'rgba(56, 189, 248, 0)');
      sGrad.addColorStop(1, 'rgba(56, 189, 248, 0.75)');
      ctx.globalCompositeOperation = 'screen';
      ctx.strokeStyle = sGrad;
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = Math.min(0.65, baseA * 0.55);
      ctx.beginPath();
      ctx.moveTo(sx0, by);
      ctx.lineTo(sx1, by);
      ctx.stroke();

      // 2. Actual fire silhouette pointing straight right with the wind (honors Spread Scale!)
      this.traceWindAlignedRightSilhouette(p, maxIdx, bx, by, pxPerKm);
      ctx.fillStyle = col;
      ctx.globalAlpha = Math.min(0.09, baseA * (0.035 + 0.03 * this.intensity));
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = 0.9;
      ctx.globalAlpha = Math.min(0.65, baseA * baseScale * 0.72);
      ctx.stroke();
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

  /** Traces a fire's actual burned-area polygon in true geographic orientation on the Map view. */
  private traceMapArea(p: Prepared, stepIdx: number, sx: number, sy: number, g: Geo): number {
    const { z } = this.cam;
    const rad = p.w.steps[stepIdx].radii_km;
    // True geographic km -> px on equirectangular projection (with latitude cos scaling for longitude)
    const kmPerDegLat = 111.19;
    const cosLat = Math.max(0.25, Math.cos((p.mlat * Math.PI) / 180));
    const pxPerKmLat = (g.mk / kmPerDegLat) * z;
    // Gentle minimum visual scale at world zoom so real burn shapes stay legible, converging to 1:1 true km when zoomed in
    const minRadiusPx = 2.6 * Math.pow(z, 0.35);
    const trueMaxPx = p.maxR * pxPerKmLat;
    const boost = trueMaxPx < minRadiusPx ? minRadiusPx / Math.max(0.01, trueMaxPx) : 1;

    const xs = new Float32Array(N_ANGLES);
    const ys = new Float32Array(N_ANGLES);
    let maxR = 0;
    for (let a = 0; a < N_ANGLES; a++) {
      const rPxY = rad[a] * pxPerKmLat * boost;
      const rPxX = rPxY / cosLat;
      const dx = COS_A[a] * rPxX;
      const dy = SIN_A[a] * rPxY;
      xs[a] = sx + dx;
      ys[a] = sy + dy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) maxR = d;
    }
    this.traceSmoothClosed(xs, ys);
    return maxR;
  }

  private drawMapLayer(
    h: number,
    wMap: number,
    swapE: number,
    colorBy: ColorMetric,
    progress: number,
    dimMul: number,
    _baseScale: number,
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

      const sx = (g.cx + p.mlon * g.mk) * z + tx;
      const sy = (g.cy - p.mlat * g.mk) * z + ty;

      // Render the actual fire area polygon (no pin spot!) in bright, high-visibility flame colors
      const maxR = this.traceMapArea(p, maxIdx, sx, sy, g);
      p.hitX = sx;
      p.hitY = sy;
      p.hitR = Math.max(7, maxR + 3);

      if (p === focusFire) continue;
      const baseA = p.alpha * wMap * dimMul;

      // Brightened high-visibility fill & crisp edge so real burn scars pop clearly on dark landmasses
      const fillCol =
        colorBy === 'severity'
          ? '#FDE047'
          : colorBy === 'weather'
            ? '#7DD3FC'
            : '#FB7185';
      const strokeCol =
        colorBy === 'severity'
          ? '#FEF08A'
          : colorBy === 'weather'
            ? '#BAE6FD'
            : '#FCA5A5';

      ctx.fillStyle = fillCol;
      ctx.globalAlpha = Math.min(0.68, baseA * (0.32 + 0.22 * this.intensity));
      ctx.fill();

      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 0.85;
      ctx.globalAlpha = Math.min(0.92, baseA * (0.58 + 0.22 * this.intensity));
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---------- Focused (Hovered or Pinned) Wildfire Highlight ----------

  private drawFocusedFire(
    p: Prepared,
    w: number[],
    wsReal: number,
    wsEq: number,
    wsDist: number,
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
      this.projectRing(p, maxIdx, g, wsReal, wsEq, wsDist, wsWind, tmpX, tmpY);
      let maxScreenR = 24;
      for (let a = 0; a < N_ANGLES; a++) {
        const d = Math.hypot(tmpX[a] - ox, tmpY[a] - oy);
        if (d > maxScreenR) maxScreenR = d;
      }
      // Deep crimson-fire radial body fill (lighter, redder ember wash)
      this.traceSmoothClosed(tmpX, tmpY);
      const fillGrad = ctx.createRadialGradient(ox, oy, 2, ox, oy, maxScreenR);
      fillGrad.addColorStop(0, 'rgba(249, 115, 22, 0.22)');
      fillGrad.addColorStop(0.32, 'rgba(220, 38, 38, 0.16)');
      fillGrad.addColorStop(0.72, 'rgba(185, 28, 28, 0.10)');
      fillGrad.addColorStop(1, 'rgba(127, 29, 29, 0.03)');
      ctx.fillStyle = fillGrad;
      ctx.fill();

      // Delicate crimson striations + blazing scarlet fireline margin
      for (let sIdx = 0; sIdx <= maxIdx; sIdx++) {
        const isOuter = sIdx === maxIdx;
        this.projectRing(p, sIdx, g, wsReal, wsEq, wsDist, wsWind, tmpX, tmpY);
        this.traceSmoothClosed(tmpX, tmpY);
        const frac = sIdx / Math.max(1, maxIdx);
        ctx.strokeStyle = isOuter ? '#EF4444' : frac > 0.55 ? '#DC2626' : '#B91C1C';
        ctx.lineWidth = isOuter ? 1.2 : 0.55;
        ctx.shadowColor = isOuter ? 'rgba(220, 38, 38, 0.85)' : 'transparent';
        ctx.shadowBlur = isOuter ? 8 : 0;
        ctx.globalAlpha = isOuter ? 0.95 : 0.12 + 0.26 * frac;
        ctx.stroke();
      }
      ctx.shadowBlur = 0;

      // Highlighted petiole, midrib & lateral leaf veins inside the focused spread
      if (showVenation) {
        this.drawFireVenation(p, maxIdx, g, wsReal, wsEq, wsDist, wsWind, colorBy, 1, true);
      }

      // Clean ERA5 prevailing wind vector arrow (all numeric telemetry lives in the Hover Card)
      if (showWx) {
        const rot = wsWind * p.windRot;
        const ang = (p.w.prevailing_deg * Math.PI) / 180 + rot;
        const vecLen = Math.min(g.vw, g.vh) * 0.24 * z;
        const vx = ox + Math.sin(ang) * vecLen;
        const vy = oy - Math.cos(ang) * vecLen;
        ctx.strokeStyle = '#38BDF8';
        ctx.fillStyle = '#38BDF8';
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = 0.78;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(vx, vy);
        ctx.stroke();
        const head = 6;
        ctx.beginPath();
        ctx.moveTo(vx, vy);
        ctx.lineTo(vx - Math.sin(ang - 0.4) * head, vy + Math.cos(ang - 0.4) * head);
        ctx.lineTo(vx - Math.sin(ang + 0.4) * head, vy + Math.cos(ang + 0.4) * head);
        ctx.closePath();
        ctx.fill();
      }

      // Delicate ignition petiole pin
      ctx.globalAlpha = 0.9;
      ctx.fillStyle = '#FEF9C3';
      ctx.beginPath();
      ctx.arc(ox, oy, 2.3, 0, Math.PI * 2);
      ctx.fill();
    } else if (wFrp > 0.4) {
      const bx = p.hitX;
      const by = p.hitY;
      const pxPerKm = this.miniPxPerKm(p, wsReal, wsEq, wsDist, 13);

      // Exact same scale (no size jump!) & identical crimson ember fill + outline as Spread
      const maxR = this.traceCenteredSilhouette(p, maxIdx, bx, by, pxPerKm);
      const fillGrad = ctx.createRadialGradient(bx, by, 1, bx, by, Math.max(10, maxR));
      fillGrad.addColorStop(0, 'rgba(249, 115, 22, 0.22)');
      fillGrad.addColorStop(0.4, 'rgba(220, 38, 38, 0.16)');
      fillGrad.addColorStop(1, 'rgba(127, 29, 29, 0.04)');
      ctx.fillStyle = fillGrad;
      ctx.fill();

      ctx.strokeStyle = '#EF4444';
      ctx.shadowColor = 'rgba(220, 38, 38, 0.85)';
      ctx.shadowBlur = 8;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (wWx > 0.4) {
      const { z } = this.cam;
      const bx = p.hitX;
      const by = p.hitY;
      const pxPerKm = this.miniPxPerKm(p, wsReal, wsEq, wsDist, 12);
      const maxR = this.traceWindAlignedRightSilhouette(p, maxIdx, bx, by, pxPerKm);

      // Illuminated cyan wind streamline + arrow pushing the fire
      const streamLen = (18 + clamp01((p.w.peak_wind_kmh - 35) / 115) * 48) * Math.sqrt(z);
      const sx0 = bx - maxR * 0.65 - streamLen;
      const sx1 = bx - maxR * 0.25;
      ctx.strokeStyle = '#38BDF8';
      ctx.fillStyle = '#38BDF8';
      ctx.lineWidth = 1.4;
      ctx.globalAlpha = 0.92;
      ctx.beginPath();
      ctx.moveTo(sx0, by);
      ctx.lineTo(sx1, by);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx1 + 4, by);
      ctx.lineTo(sx1 - 3, by - 3.5);
      ctx.lineTo(sx1 - 3, by + 3.5);
      ctx.closePath();
      ctx.fill();

      // Exact same no-jump crimson fire silhouette highlight as Spread & Flare
      this.traceWindAlignedRightSilhouette(p, maxIdx, bx, by, pxPerKm);
      const fillGrad = ctx.createRadialGradient(bx, by, 1, bx, by, Math.max(10, maxR));
      fillGrad.addColorStop(0, 'rgba(249, 115, 22, 0.22)');
      fillGrad.addColorStop(0.4, 'rgba(220, 38, 38, 0.16)');
      fillGrad.addColorStop(1, 'rgba(127, 29, 29, 0.04)');
      ctx.fillStyle = fillGrad;
      ctx.fill();

      ctx.strokeStyle = '#EF4444';
      ctx.shadowColor = 'rgba(220, 38, 38, 0.85)';
      ctx.shadowBlur = 8;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.shadowBlur = 0;
    } else if (wEnv > 0.4) {
      const { z, tx, ty } = this.cam;
      ctx.strokeStyle = '#FFFFFF';
      ctx.shadowColor = 'rgba(255,255,255,0.8)';
      ctx.shadowBlur = 10;
      ctx.lineWidth = 2.4;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      if (wEnv > 0.4) {
        ctx.moveTo(g.px0 * z + tx, (g.py1 - 6) * z + ty);
        for (let i = 0; i <= maxIdx; i++) {
          if (i === 0) ctx.lineTo(p.curveX[0], p.curveY[0]);
          else {
            const mx = (p.curveX[i - 1] + p.curveX[i]) * 0.5;
            const my = (p.curveY[i - 1] + p.curveY[i]) * 0.5;
            ctx.quadraticCurveTo(p.curveX[i - 1], p.curveY[i - 1], mx, my);
          }
        }
        if (maxIdx >= 1) ctx.lineTo(p.curveX[maxIdx], p.curveY[maxIdx]);
      } else {
        for (let i = 0; i < p.nSteps; i++) {
          if (i === 0) ctx.moveTo(p.curveX[i], p.curveY[i]);
          else ctx.lineTo(p.curveX[i], p.curveY[i]);
        }
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      // Peak marker + inline name
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(p.hitX, p.hitY, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '10.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${p.w.name}`, p.hitX + 9, p.hitY);
    } else if (wMap > 0.4) {
      // Highlight the actual burned-area silhouette on the map (no circular pin spot)
      this.traceMapArea(p, maxIdx, p.hitX, p.hitY, g);
      ctx.fillStyle = 'rgba(252, 165, 165, 0.55)';
      ctx.fill();
      ctx.strokeStyle = '#FEF3C7';
      ctx.shadowColor = 'rgba(249, 115, 22, 0.85)';
      ctx.shadowBlur = 8;
      ctx.lineWidth = 1.3;
      ctx.globalAlpha = 1;
      ctx.stroke();
      ctx.shadowBlur = 0;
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
    let bestD2 = mode === 'isochrone' ? 14 * 14 : mode === 'map' || mode === 'frp' || mode === 'weather' ? Infinity : 20 * 20;
    const { z, tx, ty } = this.cam;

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
      } else if (mode === 'map' || mode === 'frp' || mode === 'weather') {
        const dx = ptr.x - p.hitX;
        const dy = ptr.y - p.hitY;
        const d2 = dx * dx + dy * dy;
        const lim = Math.max(14, p.hitR);
        if (d2 < lim * lim && d2 < bestD2) {
          bestD2 = d2;
          best = p;
        }
      } else {
        if (mode === 'envelope') {
          const g = this.geos[p.grp];
          const d0 = segDist2(ptr.x, ptr.y, g.px0 * z + tx, (g.py1 - 6) * z + ty, p.curveX[0], p.curveY[0]);
          if (d0 < bestD2) {
            bestD2 = d0;
            best = p;
          }
        }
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
