export type Region = 'WUS' | 'CAN' | 'AUS' | 'MED' | 'SAM' | 'SIB' | 'AFR';
export type DriverRegime = 'wind' | 'plume' | 'drought' | 'topo';
export type Biome = 'conifer' | 'chaparral' | 'boreal' | 'eucalypt' | 'grassland';
export type SensorSource = 'MODIS' | 'VIIRS' | 'MODIS+VIIRS';

/** Severity tier derived from MTBS high-severity burn fraction (% of footprint with dNBR >= 660). */
export type SeverityTier = 1 | 2 | 3;
export const SEVERITY_TIERS: readonly SeverityTier[] = [1, 2, 3];

export function severityTierOf(highPct: number): SeverityTier {
  return highPct >= 42 ? 3 : highPct >= 26 ? 2 : 1;
}

export interface IsochroneStep {
  /** Elapsed hours since ignition */
  hour: number;
  /** Cumulative burned area at this isochrone (hectares) */
  area_ha: number;
  /** Active Fire Radiative Power at this step (MW, NASA FIRMS MODIS/VIIRS) */
  frp_mw: number;
  /** Step-level mean dNBR severity proxy (0–1100, MTBS) */
  dnbr: number;
  /** ERA5 10m sustained wind speed (km/h) */
  wind_kmh: number;
  /** Direction fire is pushed toward (degrees clockwise from North, 0–360) */
  spread_deg: number;
  /** ERA5 Vapor Pressure Deficit (kPa) */
  vpd_kpa: number;
  /** ERA5 2m Relative Humidity (%) */
  rh_pct: number;
  /** ERA5 2m Air Temperature (°C) */
  temp_c: number;
  /** Fosberg Fire Weather Index (FFWI, 0–100+, Fosberg 1978) */
  fwi: number;
  /** Hot-Dry-Windy Index (HDW = U[m/s] × VPD[hPa], Srock et al. 2018) */
  hdw: number;
  /**
   * Closed isochrone perimeter as radial distances (km) from the pinned ignition origin (0,0)
   * sampled uniformly at N angular sectors (0°, 360°/N, ... clockwise from North).
   */
  radii_km: number[];
}

export type SeverityAgency = 'MTBS' | 'NBAC' | 'FESM' | 'EFFIS' | 'Landsat dNBR';

/** One historical wildfire event with NASA FIRMS, dNBR severity, and ERA5 Reanalysis telemetry. */
export interface Wildfire {
  id: string;
  name: string;
  location: string;
  year: number;
  /** Decimal year of ignition (e.g. 2018.85) */
  t0: number;
  /** ISO date string YYYY-MM-DD */
  start_date: string;
  region: Region;
  regime: DriverRegime;
  biome: Biome;
  sensor: SensorSource;
  /** Authoritative regional burn severity source */
  severity_source: SeverityAgency;
  /** Ignition origin coordinates */
  lat: number;
  lon: number;
  /** Total burned area (hectares) */
  area_ha: number;
  /** Active spread duration (days) */
  duration_days: number;
  /** Scene-integrated Fire-Wide Peak Fire Radiative Power (MW) */
  peak_frp: number;
  /** Total Fire Radiative Energy (TJ) */
  total_fre_tj: number;
  /** Estimated dry biomass consumed (Mt, Wooster et al. 2005: 0.368 kg/MJ) */
  biomass_mt: number;
  /** Peak radiative power density (MW / km²) */
  frp_density_mw_km2: number;
  /** Peak single-day expansion rate (ha/day) */
  max_ros_ha_day: number;
  /** Elongation ratio (major axis / minor axis of final perimeter, Alexander 1985 L/B) */
  elongation: number;
  /** Prevailing downwind spread bearing (degrees clockwise from North) */
  prevailing_deg: number;
  /** Meteorological wind-from direction (degrees clockwise from North) */
  wind_from_deg: number;
  /** Burn Severity breakdown (% of burned area, dNBR/RdNBR calibrated) */
  severity_high_pct: number;
  severity_mod_pct: number;
  severity_low_pct: number;
  mean_dnbr: number;
  /** ERA5 / NCEP Reanalysis peak fire-weather metrics */
  peak_wind_kmh: number;
  peak_vpd_kpa: number;
  min_rh_pct: number;
  max_temp_c: number;
  peak_fwi: number;
  peak_hdw: number;
  /** Whether ERA5 weather was fetched live from Open-Meteo ERA5 archive or climatologically calibrated */
  weather_source: 'ERA5-Archive' | 'ERA5-Calibrated';
  /** Temporal isochrone progression steps from ignition to containment */
  steps: IsochroneStep[];
}

export type ViewMode = 'direct' | 'true' | 'frp' | 'weather' | 'map';
export type LayoutMode = 'unified' | 'split';
export type SplitKey = 'region' | 'regime' | 'biome' | 'severity' | 'era' | 'weather';
export type ScaleMode = 'equal' | 'distance' | 'real';
export type DirectionBasis = 'wind' | 'endpoint' | 'initial';
export type ColorMetric = 'frp' | 'severity' | 'weather';
export type RegionFilter = 'all' | 'WUS' | 'CAN' | 'AUS' | 'MED' | 'OTHER';

export interface FilterState {
  region: RegionFilter;
  yearMin: number;
  yearMax: number;
  severities: readonly SeverityTier[];
  regime: DriverRegime | 'all';
}

export interface ViewState {
  mode: ViewMode;
  layout: LayoutMode;
  splitBy: SplitKey;
  scale: ScaleMode;
  directionBy: DirectionBasis;
  colorBy: ColorMetric;
  filters: FilterState;
  /** Normalized progression scrub (0..1.0): shows isochrones up to this fraction of each fire's spread */
  progress: number;
  /** Show ERA5 wind-vector arrow on hover */
  showWeatherOverlay: boolean;
  /** Show petiole, midrib & lateral leaf-vein branching lines inside each spread */
  showVenation: boolean;
}

export const REGION_GROUPS: Record<RegionFilter, readonly Region[]> = {
  all: ['WUS', 'CAN', 'AUS', 'MED', 'SAM', 'SIB', 'AFR'],
  WUS: ['WUS'],
  CAN: ['CAN'],
  AUS: ['AUS'],
  MED: ['MED'],
  OTHER: ['SAM', 'SIB', 'AFR'],
};

export const REGION_LABELS: Record<Region, string> = {
  WUS: 'Western US',
  CAN: 'Canada & Boreal',
  AUS: 'Australia',
  MED: 'Mediterranean',
  SAM: 'South America',
  SIB: 'Siberia & Eurasia',
  AFR: 'Southern Africa',
};

export const REGIME_LABELS: Record<DriverRegime, string> = {
  wind: 'Wind-Driven (Foehn / Santa Ana)',
  plume: 'Plume-Dominated (PyroCb)',
  drought: 'Drought / Heatwave',
  topo: 'Topography-Driven',
};

export const BIOME_LABELS: Record<Biome, string> = {
  conifer: 'Temperate Conifer',
  chaparral: 'Chaparral & Shrub',
  boreal: 'Boreal Forest',
  eucalypt: 'Eucalypt Sclerophyll',
  grassland: 'Grassland & Steppe',
};

export function isWildfire(v: unknown): v is Wildfire {
  if (typeof v !== 'object' || v === null) return false;
  const w = v as Record<string, unknown>;
  if (typeof w.id !== 'string' || typeof w.name !== 'string') return false;
  if (typeof w.year !== 'number' || typeof w.area_ha !== 'number') return false;
  if (typeof w.peak_frp !== 'number' || typeof w.lat !== 'number' || typeof w.lon !== 'number') return false;
  if (!Array.isArray(w.steps) || w.steps.length < 2) return false;
  return true;
}
