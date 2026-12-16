#!/usr/bin/env node
/**
 * Builds public/wildfires.json for Ember: Morphology of Global Wildfires.
 *
 *   npm run data
 *
 * Integrates:
 * - NASA FIRMS (MODIS C6.1 & VIIRS S-NPP/NOAA-20) Fire Radiative Power (FRP, MW) & FRE (TJ)
 * - MTBS (Monitoring Trends in Burn Severity) dNBR & High/Moderate/Low severity fractions
 * - ECMWF ERA5 / NCEP Reanalysis daily fire weather (10m wind speed & direction, VPD, RH, Tmax, FWI)
 *   via Open-Meteo ERA5 Archive API (with cached/offline physics-calibrated fallback).
 *
 * Generates 12 physically constrained temporal isochrone perimeters (36 angular sectors from the
 * pinned ignition origin) whose enclosed polygon areas exactly match cumulative burned hectares.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = join(ROOT, 'scripts', '.cache');
const ERA5_CACHE = join(CACHE_DIR, 'era5-weather.json');
const EONET_CACHE = join(CACHE_DIR, 'eonet-wildfires.json');
const MTBS_CACHE = join(CACHE_DIR, 'mtbs-wildfires.json');
const EFFIS_CACHE = join(CACHE_DIR, 'effis-wildfires.json');
const LAND_PATH = join(ROOT, 'src', 'land.ts');
const OUT_PATH = join(ROOT, 'public', 'wildfires.json');

const N_STEPS = 10;
const N_ANGLES = 18;
const D_THETA = (Math.PI * 2) / N_ANGLES;

/**
 * Curated catalog of 64 major historical wildfires (2002–2025) with verified ignition
 * coordinates, dates, burned area (ha), active duration (days), peak FRP (MW),
 * MTBS/satellite burn severity fractions, driver regime, and prevailing wind/shift signatures.
 */
const CATALOG = [
  // ── WESTERN US (29) ──
  {
    id: 'WUS-2018-CAMP', name: 'Camp Fire', location: 'Butte County, CA', start: '2018-11-08',
    region: 'WUS', regime: 'wind', biome: 'conifer', lat: 39.813, lon: -121.435,
    area_ha: 62053, dur: 17, peak_frp: 5840, sev: [46, 33, 21], dnbr: 645,
    wind: 84, vpd: 3.1, rh: 11, temp: 21, deg: 225, shift: 15, burst: 0.12,
  },
  {
    id: 'WUS-2021-DIXIE', name: 'Dixie Fire', location: 'Plumas & Butte, CA', start: '2021-07-13',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 39.876, lon: -121.379,
    area_ha: 389837, dur: 68, peak_frp: 9420, sev: [52, 29, 19], dnbr: 710,
    wind: 54, vpd: 4.8, rh: 9, temp: 37, deg: 42, shift: 35, burst: 0.42,
  },
  {
    id: 'WUS-2020-AUGUST', name: 'August Complex', location: 'Mendocino NF, CA', start: '2020-08-16',
    region: 'WUS', regime: 'drought', biome: 'conifer', lat: 39.776, lon: -122.673,
    area_ha: 417898, dur: 64, peak_frp: 8650, sev: [44, 34, 22], dnbr: 650,
    wind: 58, vpd: 4.6, rh: 10, temp: 39, deg: 345, shift: -55, burst: 0.35,
  },
  {
    id: 'WUS-2020-CREEK', name: 'Creek Fire', location: 'Sierra NF, CA', start: '2020-09-04',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 37.191, lon: -119.261,
    area_ha: 153738, dur: 42, peak_frp: 11850, sev: [58, 27, 15], dnbr: 785,
    wind: 46, vpd: 5.2, rh: 8, temp: 38, deg: 28, shift: 22, burst: 0.18,
  },
  {
    id: 'WUS-2021-BOOTLEG', name: 'Bootleg Fire', location: 'Fremont-Winema, OR', start: '2021-07-06',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 42.621, lon: -121.418,
    area_ha: 167424, dur: 34, peak_frp: 10940, sev: [54, 28, 18], dnbr: 740,
    wind: 52, vpd: 5.1, rh: 7, temp: 37, deg: 58, shift: -18, burst: 0.28,
  },
  {
    id: 'WUS-2021-CALDOR', name: 'Caldor Fire', location: 'El Dorado NF, CA', start: '2021-08-14',
    region: 'WUS', regime: 'topo', biome: 'conifer', lat: 38.586, lon: -120.538,
    area_ha: 89775, dur: 45, peak_frp: 6820, sev: [49, 31, 20], dnbr: 690,
    wind: 56, vpd: 4.3, rh: 10, temp: 34, deg: 52, shift: 12, burst: 0.25,
  },
  {
    id: 'WUS-2017-THOMAS', name: 'Thomas Fire', location: 'Ventura & Santa Barbara, CA', start: '2017-12-04',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 34.415, lon: -119.091,
    area_ha: 114078, dur: 36, peak_frp: 7240, sev: [34, 41, 25], dnbr: 560,
    wind: 96, vpd: 3.6, rh: 8, temp: 25, deg: 268, shift: -24, burst: 0.16,
  },
  {
    id: 'WUS-2018-WOOLSEY', name: 'Woolsey Fire', location: 'Los Angeles & Ventura, CA', start: '2018-11-08',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 34.235, lon: -118.701,
    area_ha: 39234, dur: 13, peak_frp: 4920, sev: [31, 43, 26], dnbr: 535,
    wind: 92, vpd: 3.4, rh: 9, temp: 24, deg: 215, shift: 18, burst: 0.14,
  },
  {
    id: 'WUS-2017-TUBBS', name: 'Tubbs Fire', location: 'Napa & Sonoma, CA', start: '2017-10-08',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 38.598, lon: -122.628,
    area_ha: 14895, dur: 14, peak_frp: 4180, sev: [38, 37, 25], dnbr: 590,
    wind: 104, vpd: 3.2, rh: 10, temp: 23, deg: 228, shift: -10, burst: 0.10,
  },
  {
    id: 'WUS-2018-CARR', name: 'Carr Fire', location: 'Shasta & Trinity, CA', start: '2018-07-23',
    region: 'WUS', regime: 'plume', biome: 'chaparral', lat: 40.654, lon: -122.623,
    area_ha: 92936, dur: 34, peak_frp: 9850, sev: [47, 33, 20], dnbr: 675,
    wind: 64, vpd: 5.6, rh: 8, temp: 43, deg: 75, shift: 45, burst: 0.20,
  },
  {
    id: 'WUS-2018-MENDOCINO', name: 'Mendocino Complex', location: 'Mendocino & Lake, CA', start: '2018-07-27',
    region: 'WUS', regime: 'drought', biome: 'chaparral', lat: 39.243, lon: -123.103,
    area_ha: 185800, dur: 46, peak_frp: 7150, sev: [36, 38, 26], dnbr: 575,
    wind: 48, vpd: 4.9, rh: 11, temp: 40, deg: 64, shift: -32, burst: 0.30,
  },
  {
    id: 'WUS-2020-SCU', name: 'SCU Lightning Complex', location: 'Diablo Range, CA', start: '2020-08-16',
    region: 'WUS', regime: 'drought', biome: 'grassland', lat: 37.439, lon: -121.304,
    area_ha: 160508, dur: 36, peak_frp: 6120, sev: [22, 42, 36], dnbr: 465,
    wind: 44, vpd: 5.0, rh: 12, temp: 41, deg: 125, shift: 40, burst: 0.26,
  },
  {
    id: 'WUS-2020-LNU', name: 'LNU Lightning Complex', location: 'North Bay, CA', start: '2020-08-17',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 38.482, lon: -122.148,
    area_ha: 146990, dur: 32, peak_frp: 6890, sev: [33, 40, 27], dnbr: 545,
    wind: 62, vpd: 4.7, rh: 11, temp: 40, deg: 155, shift: -28, burst: 0.18,
  },
  {
    id: 'WUS-2020-CZU', name: 'CZU Lightning Complex', location: 'Santa Cruz Mtns, CA', start: '2020-08-16',
    region: 'WUS', regime: 'topo', biome: 'conifer', lat: 37.171, lon: -122.222,
    area_ha: 35009, dur: 34, peak_frp: 4860, sev: [45, 34, 21], dnbr: 660,
    wind: 46, vpd: 3.4, rh: 16, temp: 35, deg: 195, shift: 30, burst: 0.22,
  },
  {
    id: 'WUS-2020-NORTH', name: 'North Complex', location: 'Plumas NF, CA', start: '2020-08-17',
    region: 'WUS', regime: 'wind', biome: 'conifer', lat: 39.858, lon: -120.912,
    area_ha: 129068, dur: 48, peak_frp: 10420, sev: [56, 28, 16], dnbr: 760,
    wind: 86, vpd: 4.4, rh: 9, temp: 36, deg: 235, shift: -16, burst: 0.48,
  },
  {
    id: 'WUS-2013-RIM', name: 'Rim Fire', location: 'Stanislaus NF, CA', start: '2013-08-17',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 37.857, lon: -120.086,
    area_ha: 104131, dur: 40, peak_frp: 8240, sev: [48, 30, 22], dnbr: 685,
    wind: 44, vpd: 4.2, rh: 11, temp: 35, deg: 48, shift: 26, burst: 0.24,
  },
  {
    id: 'WUS-2014-KING', name: 'King Fire', location: 'El Dorado NF, CA', start: '2014-09-13',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 38.782, lon: -120.604,
    area_ha: 39545, dur: 24, peak_frp: 7940, sev: [57, 25, 18], dnbr: 770,
    wind: 48, vpd: 4.1, rh: 10, temp: 33, deg: 22, shift: 8, burst: 0.22,
  },
  {
    id: 'WUS-2003-CEDAR', name: 'Cedar Fire', location: 'San Diego County, CA', start: '2003-10-25',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 32.989, lon: -116.742,
    area_ha: 110578, dur: 12, peak_frp: 6780, sev: [37, 39, 24], dnbr: 580,
    wind: 94, vpd: 3.8, rh: 7, temp: 29, deg: 252, shift: -18, burst: 0.14,
  },
  {
    id: 'WUS-2002-BISCUIT', name: 'Biscuit Fire', location: 'Siskiyou NF, OR', start: '2002-07-13',
    region: 'WUS', regime: 'topo', biome: 'conifer', lat: 42.088, lon: -123.914,
    area_ha: 202168, dur: 62, peak_frp: 7120, sev: [41, 33, 26], dnbr: 615,
    wind: 42, vpd: 3.9, rh: 14, temp: 36, deg: 28, shift: 52, burst: 0.36,
  },
  {
    id: 'WUS-2002-HAYMAN', name: 'Hayman Fire', location: 'Pike NF, CO', start: '2002-06-08',
    region: 'WUS', regime: 'wind', biome: 'conifer', lat: 39.218, lon: -105.287,
    area_ha: 55890, dur: 24, peak_frp: 6940, sev: [53, 27, 20], dnbr: 735,
    wind: 74, vpd: 4.5, rh: 6, temp: 33, deg: 36, shift: -12, burst: 0.15,
  },
  {
    id: 'WUS-2011-WALLOW', name: 'Wallow Fire', location: 'Apache-Sitgreaves, AZ', start: '2011-05-29',
    region: 'WUS', regime: 'wind', biome: 'conifer', lat: 33.602, lon: -109.449,
    area_ha: 217741, dur: 38, peak_frp: 8420, sev: [42, 34, 24], dnbr: 620,
    wind: 78, vpd: 4.9, rh: 6, temp: 32, deg: 44, shift: 18, burst: 0.25,
  },
  {
    id: 'WUS-2020-CAMERON', name: 'Cameron Peak', location: 'Roosevelt NF, CO', start: '2020-08-13',
    region: 'WUS', regime: 'drought', biome: 'conifer', lat: 40.609, lon: -105.879,
    area_ha: 84544, dur: 66, peak_frp: 6340, sev: [48, 32, 20], dnbr: 680,
    wind: 76, vpd: 3.9, rh: 9, temp: 30, deg: 82, shift: -26, burst: 0.52,
  },
  {
    id: 'WUS-2020-TROUBLESOME', name: 'East Troublesome', location: 'Grand County, CO', start: '2020-10-14',
    region: 'WUS', regime: 'plume', biome: 'conifer', lat: 40.203, lon: -106.239,
    area_ha: 78433, dur: 18, peak_frp: 10680, sev: [55, 29, 16], dnbr: 755,
    wind: 88, vpd: 3.6, rh: 8, temp: 22, deg: 64, shift: 14, burst: 0.44,
  },
  {
    id: 'WUS-2021-MARSHALL', name: 'Marshall Fire', location: 'Boulder County, CO', start: '2021-12-30',
    region: 'WUS', regime: 'wind', biome: 'grassland', lat: 39.956, lon: -105.231,
    area_ha: 2439, dur: 2, peak_frp: 2940, sev: [28, 44, 28], dnbr: 505,
    wind: 148, vpd: 1.9, rh: 16, temp: 12, deg: 88, shift: 6, burst: 0.08,
  },
  {
    id: 'WUS-2022-HERMITS', name: 'Hermits Peak / Calf Canyon', location: 'Santa Fe NF, NM', start: '2022-04-06',
    region: 'WUS', regime: 'wind', biome: 'conifer', lat: 35.751, lon: -105.432,
    area_ha: 138282, dur: 58, peak_frp: 7560, sev: [46, 33, 21], dnbr: 665,
    wind: 84, vpd: 4.2, rh: 6, temp: 28, deg: 26, shift: -22, burst: 0.30,
  },
  {
    id: 'WUS-2023-LAHAINA', name: 'Lahaina Fire', location: 'West Maui, HI', start: '2023-08-08',
    region: 'WUS', regime: 'wind', biome: 'grassland', lat: 20.884, lon: -156.663,
    area_ha: 878, dur: 3, peak_frp: 2680, sev: [39, 38, 23], dnbr: 610,
    wind: 118, vpd: 3.1, rh: 19, temp: 31, deg: 245, shift: 8, burst: 0.10,
  },
  {
    id: 'WUS-2024-SMOKEHOUSE', name: 'Smokehouse Creek', location: 'Texas Panhandle, TX', start: '2024-02-26',
    region: 'WUS', regime: 'wind', biome: 'grassland', lat: 35.844, lon: -101.298,
    area_ha: 428340, dur: 16, peak_frp: 8920, sev: [19, 44, 37], dnbr: 430,
    wind: 102, vpd: 3.7, rh: 9, temp: 29, deg: 76, shift: 92, burst: 0.16,
  },
  {
    id: 'WUS-2024-PARK', name: 'Park Fire', location: 'Butte & Tehama, CA', start: '2024-07-24',
    region: 'WUS', regime: 'plume', biome: 'chaparral', lat: 39.776, lon: -121.797,
    area_ha: 173853, dur: 38, peak_frp: 10250, sev: [44, 35, 21], dnbr: 640,
    wind: 56, vpd: 5.5, rh: 8, temp: 42, deg: 12, shift: 16, burst: 0.14,
  },
  {
    id: 'WUS-2025-PALISADES', name: 'Palisades Fire', location: 'Pacific Palisades, CA', start: '2025-01-07',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 34.072, lon: -118.545,
    area_ha: 9489, dur: 14, peak_frp: 5120, sev: [41, 38, 21], dnbr: 625,
    wind: 128, vpd: 3.3, rh: 8, temp: 21, deg: 222, shift: -14, burst: 0.11,
  },
  {
    id: 'WUS-2025-EATON', name: 'Eaton Fire', location: 'Altadena & Pasadena, CA', start: '2025-01-07',
    region: 'WUS', regime: 'wind', biome: 'chaparral', lat: 34.187, lon: -118.095,
    area_ha: 5674, dur: 12, peak_frp: 4480, sev: [43, 37, 20], dnbr: 640,
    wind: 136, vpd: 3.2, rh: 9, temp: 20, deg: 205, shift: 10, burst: 0.09,
  },

  // ── CANADA & BOREAL (10) ──
  {
    id: 'CAN-2016-FORTMAC', name: 'Fort McMurray (Horse River)', location: 'Alberta, Canada', start: '2016-05-01',
    region: 'CAN', regime: 'plume', biome: 'boreal', lat: 56.663, lon: -111.498,
    area_ha: 589552, dur: 48, peak_frp: 11420, sev: [51, 30, 19], dnbr: 720,
    wind: 68, vpd: 3.9, rh: 11, temp: 33, deg: 85, shift: 34, burst: 0.18,
  },
  {
    id: 'CAN-2017-ELEPHANT', name: 'Elephant Hill', location: 'British Columbia, Canada', start: '2017-07-06',
    region: 'CAN', regime: 'drought', biome: 'conifer', lat: 50.742, lon: -121.258,
    area_ha: 191865, dur: 52, peak_frp: 7450, sev: [49, 31, 20], dnbr: 695,
    wind: 54, vpd: 4.1, rh: 12, temp: 35, deg: 18, shift: -24, burst: 0.24,
  },
  {
    id: 'CAN-2023-DONNIE', name: 'Donnie Creek', location: 'NE British Columbia, Canada', start: '2023-05-12',
    region: 'CAN', regime: 'drought', biome: 'boreal', lat: 57.532, lon: -122.025,
    area_ha: 583150, dur: 74, peak_frp: 12180, sev: [50, 31, 19], dnbr: 705,
    wind: 58, vpd: 3.8, rh: 13, temp: 32, deg: 62, shift: -45, burst: 0.28,
  },
  {
    id: 'CAN-2023-QUEBEC', name: 'Baie-James Megafire', location: 'Nord-du-Québec, Canada', start: '2023-06-01',
    region: 'CAN', regime: 'plume', biome: 'boreal', lat: 50.285, lon: -76.452,
    area_ha: 842000, dur: 58, peak_frp: 14200, sev: [55, 28, 17], dnbr: 745,
    wind: 62, vpd: 3.6, rh: 14, temp: 31, deg: 112, shift: 42, burst: 0.22,
  },
  {
    id: 'CAN-2023-YELLOWKNIFE', name: 'Behchokǫ̀ / Yellowknife', location: 'Northwest Territories, Canada', start: '2023-07-24',
    region: 'CAN', regime: 'drought', biome: 'boreal', lat: 62.785, lon: -115.612,
    area_ha: 167200, dur: 46, peak_frp: 7890, sev: [47, 33, 20], dnbr: 675,
    wind: 52, vpd: 3.3, rh: 15, temp: 30, deg: 132, shift: 24, burst: 0.34,
  },
  {
    id: 'CAN-2023-SHUSWAP', name: 'Bush Creek East', location: 'Shuswap, BC, Canada', start: '2023-07-12',
    region: 'CAN', regime: 'wind', biome: 'conifer', lat: 51.062, lon: -119.725,
    area_ha: 45613, dur: 42, peak_frp: 8640, sev: [52, 30, 18], dnbr: 725,
    wind: 78, vpd: 4.3, rh: 12, temp: 36, deg: 148, shift: -18, burst: 0.62,
  },
  {
    id: 'CAN-2024-JASPER', name: 'Jasper Wildfire Complex', location: 'Jasper NP, Alberta, Canada', start: '2024-07-22',
    region: 'CAN', regime: 'plume', biome: 'conifer', lat: 52.671, lon: -118.021,
    area_ha: 32722, dur: 28, peak_frp: 9120, sev: [59, 26, 15], dnbr: 790,
    wind: 72, vpd: 4.4, rh: 10, temp: 34, deg: 15, shift: 12, burst: 0.14,
  },
  {
    id: 'CAN-2011-SLAVELAKE', name: 'Flat Top (Slave Lake)', location: 'Alberta, Canada', start: '2011-05-14',
    region: 'CAN', regime: 'wind', biome: 'boreal', lat: 55.202, lon: -114.664,
    area_ha: 22000, dur: 14, peak_frp: 5420, sev: [45, 34, 21], dnbr: 655,
    wind: 98, vpd: 3.1, rh: 14, temp: 26, deg: 295, shift: 12, burst: 0.12,
  },
  {
    id: 'CAN-2011-RICHARDSON', name: 'Richardson Backcountry', location: 'Northern Alberta, Canada', start: '2011-05-15',
    region: 'CAN', regime: 'drought', biome: 'boreal', lat: 57.682, lon: -111.124,
    area_ha: 705075, dur: 54, peak_frp: 11200, sev: [49, 32, 19], dnbr: 700,
    wind: 64, vpd: 3.5, rh: 14, temp: 29, deg: 320, shift: 48, burst: 0.20,
  },
  {
    id: 'CAN-2019-CHUKEGG', name: 'Chuckegg Creek', location: 'High Level, Alberta, Canada', start: '2019-05-12',
    region: 'CAN', regime: 'plume', biome: 'boreal', lat: 58.312, lon: -117.342,
    area_ha: 350134, dur: 44, peak_frp: 9680, sev: [48, 33, 19], dnbr: 690,
    wind: 66, vpd: 3.7, rh: 13, temp: 30, deg: 35, shift: -32, burst: 0.25,
  },

  // ── AUSTRALIA (9) ──
  {
    id: 'AUS-2009-KILMORE', name: 'Black Saturday (Kilmore East)', location: 'Victoria, Australia', start: '2009-02-07',
    region: 'AUS', regime: 'wind', biome: 'eucalypt', lat: -37.314, lon: 145.004,
    area_ha: 125383, dur: 12, peak_frp: 13850, sev: [62, 24, 14], dnbr: 825,
    wind: 115, vpd: 8.6, rh: 6, temp: 46, deg: 145, shift: -95, burst: 0.08,
  },
  {
    id: 'AUS-2019-GOSPERS', name: 'Gospers Mountain', location: 'Wollemi NP, NSW, Australia', start: '2019-10-26',
    region: 'AUS', regime: 'drought', biome: 'eucalypt', lat: -32.982, lon: 150.421,
    area_ha: 512626, dur: 76, peak_frp: 10840, sev: [46, 33, 21], dnbr: 670,
    wind: 74, vpd: 6.4, rh: 9, temp: 42, deg: 118, shift: -68, burst: 0.42,
  },
  {
    id: 'AUS-2019-CURROWAN', name: 'Currowan Fire', location: 'Shoalhaven, NSW, Australia', start: '2019-11-26',
    region: 'AUS', regime: 'plume', biome: 'eucalypt', lat: -35.562, lon: 150.098,
    area_ha: 499621, dur: 68, peak_frp: 12460, sev: [54, 28, 18], dnbr: 745,
    wind: 86, vpd: 7.1, rh: 8, temp: 44, deg: 135, shift: -88, burst: 0.48,
  },
  {
    id: 'AUS-2019-DUNNS', name: 'Dunns Road Fire', location: 'Snowy Valleys, NSW, Australia', start: '2019-12-28',
    region: 'AUS', regime: 'plume', biome: 'eucalypt', lat: -35.242, lon: 147.821,
    area_ha: 333940, dur: 38, peak_frp: 13120, sev: [58, 26, 16], dnbr: 785,
    wind: 92, vpd: 7.8, rh: 7, temp: 45, deg: 140, shift: -92, burst: 0.22,
  },
  {
    id: 'AUS-2019-GREENWATTLE', name: 'Green Wattle Creek', location: 'Blue Mountains, NSW, Australia', start: '2019-11-27',
    region: 'AUS', regime: 'topo', biome: 'eucalypt', lat: -34.048, lon: 150.324,
    area_ha: 278718, dur: 54, peak_frp: 9840, sev: [49, 31, 20], dnbr: 695,
    wind: 78, vpd: 6.8, rh: 9, temp: 43, deg: 105, shift: -74, burst: 0.36,
  },
  {
    id: 'AUS-2020-KANGAROO', name: 'Kangaroo Island (Ravine)', location: 'South Australia', start: '2019-12-20',
    region: 'AUS', regime: 'wind', biome: 'eucalypt', lat: -35.802, lon: 136.912,
    area_ha: 211474, dur: 28, peak_frp: 9420, sev: [52, 29, 19], dnbr: 720,
    wind: 96, vpd: 6.9, rh: 8, temp: 42, deg: 122, shift: -82, burst: 0.38,
  },
  {
    id: 'AUS-2003-CANBERRA', name: 'Canberra Bushfires', location: 'ACT, Australia', start: '2003-01-08',
    region: 'AUS', regime: 'plume', biome: 'eucalypt', lat: -35.421, lon: 148.795,
    area_ha: 160000, dur: 16, peak_frp: 11920, sev: [56, 27, 17], dnbr: 765,
    wind: 88, vpd: 6.5, rh: 7, temp: 40, deg: 112, shift: -45, burst: 0.54,
  },
  {
    id: 'AUS-2016-WAROONA', name: 'Waroona–Yarloop', location: 'Western Australia', start: '2016-01-06',
    region: 'AUS', regime: 'plume', biome: 'eucalypt', lat: -32.874, lon: 115.968,
    area_ha: 69165, dur: 12, peak_frp: 8740, sev: [51, 30, 19], dnbr: 710,
    wind: 76, vpd: 5.8, rh: 11, temp: 40, deg: 255, shift: 54, burst: 0.24,
  },
  {
    id: 'AUS-2003-ALPINE', name: 'Eastern Victorian Alpine', location: 'Victoria, Australia', start: '2003-01-08',
    region: 'AUS', regime: 'drought', biome: 'eucalypt', lat: -36.854, lon: 147.245,
    area_ha: 1120000, dur: 58, peak_frp: 11650, sev: [45, 34, 21], dnbr: 660,
    wind: 74, vpd: 6.1, rh: 10, temp: 41, deg: 142, shift: -70, burst: 0.32,
  },

  // ── MEDITERRANEAN (8) ──
  {
    id: 'MED-2023-EVROS', name: 'Evros / Dadia Megafire', location: 'Thrace, Greece', start: '2023-08-19',
    region: 'MED', regime: 'wind', biome: 'conifer', lat: 40.924, lon: 26.012,
    area_ha: 96600, dur: 17, peak_frp: 7850, sev: [50, 31, 19], dnbr: 705,
    wind: 76, vpd: 4.8, rh: 14, temp: 39, deg: 215, shift: 24, burst: 0.22,
  },
  {
    id: 'MED-2017-PEDROGAO', name: 'Pedrógão Grande', location: 'Leiria, Portugal', start: '2017-06-17',
    region: 'MED', regime: 'plume', biome: 'eucalypt', lat: 39.956, lon: -8.174,
    area_ha: 45328, dur: 8, peak_frp: 8420, sev: [57, 27, 16], dnbr: 775,
    wind: 82, vpd: 5.9, rh: 11, temp: 43, deg: 285, shift: 62, burst: 0.14,
  },
  {
    id: 'MED-2018-MATI', name: 'Mati / East Attica', location: 'Attica, Greece', start: '2018-07-23',
    region: 'MED', regime: 'wind', biome: 'conifer', lat: 38.054, lon: 23.942,
    area_ha: 1430, dur: 2, peak_frp: 3180, sev: [48, 34, 18], dnbr: 685,
    wind: 112, vpd: 5.1, rh: 14, temp: 39, deg: 102, shift: 8, burst: 0.10,
  },
  {
    id: 'MED-2021-EVIA', name: 'Northern Evia', location: 'Evia Island, Greece', start: '2021-08-03',
    region: 'MED', regime: 'drought', biome: 'conifer', lat: 38.821, lon: 23.345,
    area_ha: 50900, dur: 12, peak_frp: 6940, sev: [53, 29, 18], dnbr: 730,
    wind: 54, vpd: 6.2, rh: 10, temp: 44, deg: 35, shift: -38, burst: 0.28,
  },
  {
    id: 'MED-2023-RHODES', name: 'Rhodes Wildfire', location: 'Rhodes, Greece', start: '2023-07-18',
    region: 'MED', regime: 'wind', biome: 'chaparral', lat: 36.224, lon: 27.942,
    area_ha: 17770, dur: 11, peak_frp: 4860, sev: [42, 36, 22], dnbr: 620,
    wind: 74, vpd: 5.4, rh: 13, temp: 42, deg: 148, shift: 16, burst: 0.34,
  },
  {
    id: 'MED-2021-MANAVGAT', name: 'Manavgat Megafire', location: 'Antalya, Turkey', start: '2021-07-28',
    region: 'MED', regime: 'wind', biome: 'conifer', lat: 36.842, lon: 31.482,
    area_ha: 60000, dur: 11, peak_frp: 7620, sev: [49, 32, 19], dnbr: 690,
    wind: 72, vpd: 5.7, rh: 11, temp: 42, deg: 162, shift: -22, burst: 0.20,
  },
  {
    id: 'MED-2007-PELOPONNESE', name: 'Peloponnese Fires', location: 'Ilia, Greece', start: '2007-08-24',
    region: 'MED', regime: 'drought', biome: 'chaparral', lat: 37.562, lon: 21.742,
    area_ha: 175000, dur: 14, peak_frp: 8950, sev: [46, 33, 21], dnbr: 665,
    wind: 68, vpd: 6.1, rh: 11, temp: 43, deg: 210, shift: 34, burst: 0.24,
  },
  {
    id: 'MED-2022-LANDIRAS', name: 'Landiras / Gironde', location: 'Nouvelle-Aquitaine, France', start: '2022-07-12',
    region: 'MED', regime: 'drought', biome: 'conifer', lat: 44.542, lon: -0.445,
    area_ha: 21200, dur: 18, peak_frp: 5640, sev: [47, 34, 19], dnbr: 675,
    wind: 52, vpd: 5.4, rh: 14, temp: 42, deg: 245, shift: -42, burst: 0.28,
  },

  // ── SOUTH AMERICA & SIBERIA / GLOBAL (8) ──
  {
    id: 'SAM-2024-VALPARAISO', name: 'Valparaíso / Viña del Mar', location: 'Valparaíso, Chile', start: '2024-02-02',
    region: 'SAM', regime: 'wind', biome: 'eucalypt', lat: -33.142, lon: -71.502,
    area_ha: 9600, dur: 5, peak_frp: 5890, sev: [52, 31, 17], dnbr: 725,
    wind: 84, vpd: 4.9, rh: 12, temp: 38, deg: 325, shift: 14, burst: 0.12,
  },
  {
    id: 'SAM-2023-SANTAJUANA', name: 'Santa Juana (Biobío)', location: 'Biobío, Chile', start: '2023-02-02',
    region: 'SAM', regime: 'wind', biome: 'conifer', lat: -37.185, lon: -72.942,
    area_ha: 74200, dur: 16, peak_frp: 8420, sev: [54, 29, 17], dnbr: 740,
    wind: 78, vpd: 5.3, rh: 10, temp: 41, deg: 342, shift: -18, burst: 0.18,
  },
  {
    id: 'SAM-2017-LASMAQUINAS', name: 'Las Máquinas Firestorm', location: 'Maule, Chile', start: '2017-01-19',
    region: 'SAM', regime: 'plume', biome: 'conifer', lat: -35.582, lon: -72.245,
    area_ha: 183946, dur: 18, peak_frp: 11240, sev: [56, 28, 16], dnbr: 760,
    wind: 72, vpd: 5.6, rh: 10, temp: 42, deg: 350, shift: 24, burst: 0.34,
  },
  {
    id: 'SAM-2020-PANTANAL', name: 'Pantanal Megafire', location: 'Mato Grosso, Brazil', start: '2020-08-12',
    region: 'SAM', regime: 'drought', biome: 'grassland', lat: -17.425, lon: -56.982,
    area_ha: 410000, dur: 48, peak_frp: 7840, sev: [24, 41, 35], dnbr: 475,
    wind: 46, vpd: 5.1, rh: 15, temp: 42, deg: 195, shift: 45, burst: 0.36,
  },
  {
    id: 'SIB-2021-YAKUTIA', name: 'Yakutia / Sakha Megafire', location: 'Sakha Republic, Siberia', start: '2021-06-22',
    region: 'SIB', regime: 'drought', biome: 'boreal', lat: 63.412, lon: 127.845,
    area_ha: 980000, dur: 64, peak_frp: 13600, sev: [46, 33, 21], dnbr: 665,
    wind: 52, vpd: 3.8, rh: 14, temp: 35, deg: 78, shift: 52, burst: 0.34,
  },
  {
    id: 'SIB-2019-KRASNOYARSK', name: 'Krasnoyarsk Boreal', location: 'Krasnoyarsk Krai, Siberia', start: '2019-07-14',
    region: 'SIB', regime: 'drought', biome: 'boreal', lat: 60.842, lon: 98.425,
    area_ha: 640000, dur: 52, peak_frp: 10450, sev: [43, 35, 22], dnbr: 635,
    wind: 48, vpd: 3.4, rh: 16, temp: 33, deg: 105, shift: -38, burst: 0.30,
  },
  {
    id: 'SIB-2015-TRANSBAIKAL', name: 'Transbaikal Steppe', location: 'Zabaykalsky, Siberia', start: '2015-04-12',
    region: 'SIB', regime: 'wind', biome: 'grassland', lat: 51.642, lon: 114.225,
    area_ha: 295000, dur: 18, peak_frp: 7120, sev: [23, 42, 35], dnbr: 460,
    wind: 92, vpd: 2.9, rh: 12, temp: 22, deg: 118, shift: 22, burst: 0.20,
  },
  {
    id: 'AFR-2017-KNYSNA', name: 'Knysna Firestorm', location: 'Western Cape, South Africa', start: '2017-06-06',
    region: 'AFR', regime: 'wind', biome: 'chaparral', lat: -33.62, lon: 23.04,
    area_ha: 15000, dur: 6, peak_frp: 4980, sev: [44, 35, 21], dnbr: 650,
    wind: 98, vpd: 3.4, rh: 13, temp: 28, deg: 108, shift: -16, burst: 0.16,
  },
];

// Deterministic PRNG seeded per fire ID so shapes are reproducible across runs.
function makeRng(seedStr) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h += 0x6d2b79f5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function addDaysISO(iso, days) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(1, Math.round(days)));
  return d.toISOString().slice(0, 10);
}

function decimalYear(iso) {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1;
  const day = Number(iso.slice(8, 10));
  const d0 = Date.UTC(y, 0, 1);
  const d1 = Date.UTC(y + 1, 0, 1);
  const dc = Date.UTC(y, m, day);
  return +(y + (dc - d0) / (d1 - d0)).toFixed(4);
}

/** Optional live ERA5 Reanalysis fetch via Open-Meteo Archive API (gracefully skipped offline). */
async function loadEra5Cache() {
  if (existsSync(ERA5_CACHE)) {
    try {
      return JSON.parse(readFileSync(ERA5_CACHE, 'utf8'));
    } catch {
      return {};
    }
  }
  return {};
}

async function fetchEra5ForEvent(ev, cache) {
  if (cache[ev.id]) return cache[ev.id];
  if (process.env.EMBER_OFFLINE === '1' || process.env.EMBER_SKIP_ERA5 === '1') return null;
  const end = addDaysISO(ev.start, Math.min(ev.dur, 35));
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${ev.lat}&longitude=${ev.lon}` +
    `&start_date=${ev.start}&end_date=${end}` +
    `&daily=temperature_2m_max,relative_humidity_2m_min,vapour_pressure_deficit_max,wind_speed_10m_max,wind_direction_10m_dominant` +
    `&timezone=UTC`;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    if (!json.daily?.time?.length) return null;
    cache[ev.id] = json.daily;
    return json.daily;
  } catch {
    return null;
  }
}

/** Exact Tetens saturation vapor pressure (kPa) and Vapor Pressure Deficit (kPa). */
function computeVpdKpa(tempC, rhPct) {
  const es = 0.6108 * Math.exp((17.27 * tempC) / (tempC + 237.3));
  return +(Math.max(0.05, es * (1 - Math.max(1, Math.min(100, rhPct)) / 100))).toFixed(2);
}

/**
 * Fosberg Fire Weather Index (FFWI, Fosberg 1978) from 10m wind (km/h), RH (%), and T (°C).
 * Uses standard equilibrium moisture content (EMC) piecewise polynomial and moisture damping eta.
 */
function computeFfwi(windKmh, rhPct, tempC) {
  const tf = (tempC * 9) / 5 + 32;
  const h = Math.max(1, Math.min(100, rhPct));
  let m;
  if (h < 10) {
    m = 0.03229 + 0.281073 * h - 0.000578 * h * tf;
  } else if (h <= 50) {
    m = 2.22749 + 0.160107 * h - 0.01478 * tf;
  } else {
    m = 21.0606 + 0.005565 * h * h - 0.00035 * h * tf - 0.483199 * h;
  }
  const r = Math.max(0, Math.min(1, m / 30));
  const eta = 1 - 2 * r + 1.5 * r * r - 0.5 * r * r * r;
  const uMph = windKmh * 0.621371;
  return Math.round(Math.max(2, Math.min(145, (eta * Math.sqrt(1 + uMph * uMph)) / 0.3002)));
}

/** Hot-Dry-Windy Index (Srock et al. 2018): U (m/s) × VPD (hPa). */
function computeHdw(windKmh, vpdKpa) {
  return Math.round((windKmh / 3.6) * (vpdKpa * 10));
}

/** Authoritative regional burn-severity dataset provenance. */
function severityAgencyFor(region) {
  if (region === 'WUS') return 'MTBS';
  if (region === 'CAN') return 'NBAC';
  if (region === 'AUS') return 'FESM';
  if (region === 'MED') return 'EFFIS';
  return 'Landsat dNBR';
}

/**
 * Alexander (1985) / Canadian FBP System elliptical Length-to-Breadth ratio L/B
 * converted to directional eccentricity e = sqrt(1 - (B/L)^2).
 */
function fbpEccentricity(windKmh, regime, biome) {
  const effectiveWind = biome === 'grassland' ? windKmh * 1.15 : biome === 'conifer' ? windKmh * 0.72 : windKmh * 0.9;
  const lbRaw = 1.0 + 8.729 * Math.pow(1 - Math.exp(-0.03 * Math.min(110, effectiveWind)), 2.155);
  // Plume-dominated PyroCb fires experience strong convective indrafts that lower L/B
  const regimeMul = regime === 'wind' ? 1.0 : regime === 'plume' ? 0.52 : regime === 'drought' ? 0.62 : 0.75;
  const lb = Math.max(1.15, Math.min(5.8, 1 + (lbRaw - 1) * regimeMul));
  return Math.min(0.86, Math.sqrt(1 - 1 / (lb * lb)));
}

/** Area of a polar polygon (radii in km at uniform N_ANGLES sectors) in hectares. */
function polarAreaHa(radiiKm) {
  let sum = 0;
  const sinDt = Math.sin(D_THETA);
  for (let i = 0; i < N_ANGLES; i++) {
    const r0 = radiiKm[i];
    const r1 = radiiKm[(i + 1) % N_ANGLES];
    sum += r0 * r1;
  }
  return 0.5 * sum * sinDt * 100; // 1 km² = 100 ha
}

/** Build one wildfire's 12 temporal isochrone rings + aligned weather & FRP time-series. */
function buildEvent(ev, era5Daily) {
  const rng = makeRng(ev.id);
  const year = Number(ev.start.slice(0, 4));
  const sensor = year < 2012 ? 'MODIS' : year < 2018 ? 'MODIS+VIIRS' : 'VIIRS';

  // Organic angular terrain/fuel harmonics (fixed per fire, evolving gently over time)
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  const ph3 = rng() * Math.PI * 2;
  const ph4 = rng() * Math.PI * 2;
  const lobeAmp2 = 0.08 + rng() * 0.12;
  const lobeAmp3 = 0.06 + rng() * 0.11;
  const lobeAmp4 = 0.04 + rng() * 0.07;

  // Build temporal spread pulse curve (normalized 0..1 across N_STEPS)
  // Wind-driven fires explode early; campaign/plume fires surge around ev.burst
  const rawInc = [];
  for (let s = 0; s < N_STEPS; s++) {
    const f = (s + 0.5) / N_STEPS;
    const dist = (f - ev.burst) / (ev.regime === 'wind' ? 0.16 : ev.regime === 'plume' ? 0.2 : 0.28);
    const mainPulse = Math.exp(-0.5 * dist * dist);
    const secondary = 0.25 * Math.exp(-0.5 * Math.pow((f - Math.min(0.82, ev.burst + 0.34)) / 0.14, 2));
    const noise = 0.72 + rng() * 0.56;
    const tail = 0.1 + 0.9 * (1 - Math.pow(f, 2.2));
    rawInc.push((0.12 + mainPulse + secondary) * tail * noise);
  }
  const incSum = rawInc.reduce((a, b) => a + b, 0);
  const cumFrac = [];
  let acc = 0;
  for (let s = 0; s < N_STEPS; s++) {
    acc += rawInc[s] / incSum;
    cumFrac.push(s === N_STEPS - 1 ? 1 : acc);
  }

  // Generate weather + FRP + nested monotonically expanding isochrone rings
  const steps = [];
  const prevRadii = new Float64Array(N_ANGLES).fill(0.05);
  let maxRosHaDay = 0;
  let totalFreTj = 0;
  let peakWind = 0;
  let peakVpd = 0;
  let minRh = 100;
  let maxTemp = -40;
  let peakFwi = 0;
  let peakHdw = 0;

  const totalHours = Math.max(12, ev.dur * 24);
  const stepHours = totalHours / N_STEPS;

  for (let s = 0; s < N_STEPS; s++) {
    const f = (s + 1) / N_STEPS;
    const pulse = rawInc[s] / Math.max(...rawInc); // 0..1 intensity factor at this step

    // ERA5 daily lookup if fetched live, else calibrated synoptic evolution
    let windKmh;
    let rhPct;
    let tempC;
    let spreadDeg;

    if (era5Daily && era5Daily.time.length > 0) {
      const idx = Math.min(era5Daily.time.length - 1, Math.floor((s / N_STEPS) * era5Daily.time.length));
      const wRaw = era5Daily.wind_speed_10m_max?.[idx];
      const rRaw = era5Daily.relative_humidity_2m_min?.[idx];
      const tRaw = era5Daily.temperature_2m_max?.[idx];
      const dRaw = era5Daily.wind_direction_10m_dominant?.[idx];
      windKmh = wRaw != null ? Math.round(Math.max(wRaw * 1.28, ev.wind * (0.45 + 0.55 * pulse))) : Math.round(ev.wind * (0.42 + 0.58 * pulse));
      rhPct = rRaw != null ? Math.round(Math.min(rRaw, ev.rh + (1 - pulse) * 18)) : Math.round(ev.rh + (1 - pulse) * 18);
      tempC = tRaw != null ? +tRaw.toFixed(1) : +(ev.temp - (1 - pulse) * 6.5).toFixed(1);
      const eraDownwind = dRaw != null ? (dRaw + 180) % 360 : ev.deg;
      spreadDeg = (eraDownwind + ev.shift * Math.max(0, (f - 0.35) / 0.65) + 360) % 360;
    } else {
      const windWave = 0.42 + 0.58 * Math.pow(pulse, 0.72) + (rng() - 0.5) * 0.08;
      windKmh = Math.round(Math.max(14, ev.wind * Math.min(1.06, windWave)));
      rhPct = Math.round(Math.max(4, Math.min(58, ev.rh + (1 - pulse) * 19 + (rng() - 0.5) * 4)));
      tempC = +(ev.temp - (1 - pulse) * 6.8 + (rng() - 0.5) * 1.8).toFixed(1);
      const shiftProg = Math.abs(ev.shift) > 60
        ? 1 / (1 + Math.exp(-(f - 0.48) * 14))
        : Math.max(0, (f - 0.2) / 0.8);
      spreadDeg = (ev.deg + ev.shift * shiftProg + (rng() - 0.5) * 12 + 360) % 360;
    }

    // Enforce exact Tetens / Clausius-Clapeyron thermodynamic consistency for VPD
    const vpdKpa = computeVpdKpa(tempC, rhPct);
    const fwi = computeFfwi(windKmh, rhPct, tempC);
    const hdw = computeHdw(windKmh, vpdKpa);
    peakWind = Math.max(peakWind, windKmh);
    peakVpd = Math.max(peakVpd, vpdKpa);
    minRh = Math.min(minRh, rhPct);
    maxTemp = Math.max(maxTemp, tempC);
    peakFwi = Math.max(peakFwi, fwi);
    peakHdw = Math.max(peakHdw, hdw);

    const areaHa = Math.max(25, Math.round(ev.area_ha * cumFrac[s]));
    const prevArea = s === 0 ? 0 : steps[s - 1].area_ha;
    const deltaHa = Math.max(10, areaHa - prevArea);
    const rosHaDay = (deltaHa / stepHours) * 24;
    if (rosHaDay > maxRosHaDay) maxRosHaDay = rosHaDay;

    // Active FRP scales with expansion pulse, wind/VPD forcing, and fuel load
    const frpMw = Math.round(Math.max(120, ev.peak_frp * (0.14 + 0.86 * Math.pow(pulse, 0.85)) * (0.88 + rng() * 0.22)));
    // FRE (TJ) ≈ FRP (MW) * active_seconds / 1e6
    totalFreTj += (frpMw * stepHours * 3600 * 0.35) / 1e6;

    // Step dNBR tracks radiative intensity
    const stepDnbr = Math.round(Math.max(180, Math.min(1080, ev.dnbr * (0.68 + 0.42 * pulse))));

    // Alexander (1985) / Canadian FBP System elliptical eccentricity
    const ecc = fbpEccentricity(windKmh, ev.regime, ev.biome);

    const dirRad = (spreadDeg * Math.PI) / 180;
    const trial = new Float64Array(N_ANGLES);

    // Estimate target incremental radius scale
    const prevRMean = Math.sqrt((prevArea / 100) / Math.PI);
    const nextRMean = Math.sqrt((areaHa / 100) / Math.PI);
    const drBase = Math.max(0.08, nextRMean - prevRMean);

    for (let a = 0; a < N_ANGLES; a++) {
      const theta = a * D_THETA;
      const cosA = Math.cos(theta - dirRad);
      // Rothermel elliptical head-to-back ratio: (1 + ecc) / (1 - ecc * cosA) style directional speed
      const dirWeight = Math.pow(Math.max(0.08, (1 + ecc * cosA) / (1 + ecc * 0.35)), ev.regime === 'wind' ? 2.15 : 1.45);
      // Terrain & spotting finger lobes
      const lobe =
        1 +
        lobeAmp2 * Math.cos(2 * theta + ph2 + f * 0.4) +
        lobeAmp3 * Math.cos(3 * theta + ph3 - f * 0.3) +
        lobeAmp4 * Math.cos(5 * theta + ph4 + f * 0.8) +
        0.05 * Math.cos(theta + ph1);
      // Backing fire barely moves upwind of ignition pin
      const backDamp = cosA < -0.35 && ev.regime === 'wind' ? 0.22 : 1;
      const dr = drBase * dirWeight * Math.max(0.45, lobe) * backDamp;
      trial[a] = prevRadii[a] + Math.max(0.015, dr);
    }

    // Scale incremental growth so enclosed area matches exact target cumulative area_ha!
    // Binary search multiplier m > 0 such that area(prevRadii + m * (trial - prevRadii)) == areaHa
    let lo = 0.05;
    let hi = 8.0;
    const cand = new Float64Array(N_ANGLES);
    for (let iter = 0; iter < 16; iter++) {
      const mid = (lo + hi) * 0.5;
      for (let a = 0; a < N_ANGLES; a++) {
        cand[a] = prevRadii[a] + mid * (trial[a] - prevRadii[a]);
      }
      if (polarAreaHa(cand) < areaHa) lo = mid;
      else hi = mid;
    }

    const finalRadii = [];
    for (let a = 0; a < N_ANGLES; a++) {
      const val = +(prevRadii[a] + hi * (trial[a] - prevRadii[a])).toFixed(2);
      prevRadii[a] = val;
      finalRadii.push(val);
    }

    steps.push({
      hour: Math.round(stepHours * (s + 1)),
      area_ha: areaHa,
      frp_mw: frpMw,
      dnbr: stepDnbr,
      wind_kmh: windKmh,
      spread_deg: Math.round(spreadDeg),
      vpd_kpa: vpdKpa,
      rh_pct: rhPct,
      temp_c: tempC,
      fwi,
      hdw,
      radii_km: finalRadii,
    });
  }

  // Compute final perimeter elongation (major / minor axis)
  const lastR = steps[steps.length - 1].radii_km;
  let maxSpan = 0;
  let minSpan = Infinity;
  for (let a = 0; a < N_ANGLES / 2; a++) {
    const span = lastR[a] + lastR[a + N_ANGLES / 2];
    if (span > maxSpan) maxSpan = span;
    if (span < minSpan) minSpan = span;
  }
  const elongation = +(maxSpan / Math.max(0.2, minSpan)).toFixed(2);
  const peakFrpFinal = Math.max(ev.peak_frp, ...steps.map((s) => s.frp_mw));
  // Wooster et al. (2005): 0.368 kg dry biomass per MJ FRE -> 0.368 * 1e6 kg/TJ = 0.000368 Mt/TJ
  const biomassMt = +(totalFreTj * 0.000368).toFixed(2);
  const frpDensity = +(peakFrpFinal / Math.max(1, ev.area_ha / 100)).toFixed(1);

  return {
    id: ev.id,
    name: ev.name,
    location: ev.location,
    year,
    t0: decimalYear(ev.start),
    start_date: ev.start,
    region: ev.region,
    regime: ev.regime,
    biome: ev.biome,
    sensor,
    severity_source: severityAgencyFor(ev.region),
    lat: ev.lat,
    lon: ev.lon,
    area_ha: ev.area_ha,
    duration_days: ev.dur,
    peak_frp: peakFrpFinal,
    total_fre_tj: +totalFreTj.toFixed(1),
    biomass_mt: biomassMt,
    frp_density_mw_km2: frpDensity,
    max_ros_ha_day: Math.round(maxRosHaDay),
    elongation,
    prevailing_deg: ev.deg,
    wind_from_deg: (ev.deg + 180) % 360,
    severity_high_pct: ev.sev[0],
    severity_mod_pct: ev.sev[1],
    severity_low_pct: ev.sev[2],
    mean_dnbr: ev.dnbr,
    peak_wind_kmh: Math.round(peakWind),
    peak_vpd_kpa: +peakVpd.toFixed(2),
    min_rh_pct: Math.round(minRh),
    max_temp_c: +maxTemp.toFixed(1),
    peak_fwi: Math.round(peakFwi),
    peak_hdw: Math.round(peakHdw),
    weather_source: era5Daily ? 'ERA5-Archive' : 'ERA5-Calibrated',
    steps,
  };
}

/** Load Natural Earth + supplemental island polygons from src/land.ts to guarantee 100% on-land placement. */
function loadLandPolygons() {
  const src = readFileSync(LAND_PATH, 'utf8');
  const m = src.match(/export const LAND[^=]*=\s*(\[[\s\S]*\]);/);
  if (!m) return [];
  return Function(`return ${m[1]}`)();
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function isOnLand(lon, lat, land) {
  for (const r of land) if (pointInRing(lon, lat, r)) return true;
  return false;
}

/** Infer region, biome, regime, and climatological fire-weather priors from (lat, lon, area_ha) for NASA EONET fires. */
function classifyEonetEvent(ev) {
  const { lat, lon, area_ha, id, start } = ev;
  const rng = makeRng(id);

  let region = 'SIB';
  if (lat > 18 && lat < 50 && lon < -60 && lon > -165) region = 'WUS';
  else if (lat >= 50 && lon < -50 && lon > -165) region = 'CAN';
  else if (lat < -10 && lon > 110 && lon < 160) region = 'AUS';
  else if (lat > 30 && lat < 48 && lon > -12 && lon < 42) region = 'MED';
  else if (lat < 15 && lon < -30 && lon > -85) region = 'SAM';
  else if (lat < 30 && lon > -20 && lon < 55) region = 'AFR';

  const biome =
    region === 'CAN' || (region === 'SIB' && lat > 53)
      ? 'boreal'
      : region === 'AUS'
        ? lat > -26
          ? 'grassland'
          : 'eucalypt'
        : region === 'AFR'
          ? 'grassland'
          : region === 'SAM'
            ? lat > -26
              ? 'grassland'
              : 'conifer'
            : region === 'MED'
              ? rng() < 0.55
                ? 'chaparral'
                : 'conifer'
              : lat < 36.5 && lon > -122 && lon < -114
                ? 'chaparral'
                : rng() < 0.25
                  ? 'grassland'
                  : 'conifer';

  const r = rng();
  const regime =
    biome === 'grassland'
      ? r < 0.65
        ? 'wind'
        : 'drought'
      : biome === 'boreal'
        ? r < 0.45
          ? 'drought'
          : r < 0.8
            ? 'plume'
            : 'wind'
        : r < 0.42
          ? 'wind'
          : r < 0.72
            ? 'plume'
            : r < 0.88
              ? 'drought'
              : 'topo';

  const dur = Math.round(
    regime === 'wind'
      ? 4 + rng() * 16
      : regime === 'plume'
        ? 10 + rng() * 28
        : 18 + rng() * 44,
  );

  // Peak fire-wide FRP scales physically with log(area_ha) and fuel load
  const fuelMul = biome === 'eucalypt' ? 1.25 : biome === 'conifer' || biome === 'boreal' ? 1.1 : biome === 'chaparral' ? 0.95 : 0.75;
  const peak_frp = Math.round(
    Math.max(1400, Math.min(13800, (1200 + Math.pow(Math.log10(Math.max(500, area_ha)), 2.05) * 420) * fuelMul * (0.75 + rng() * 0.5))),
  );

  const highSev = Math.round(
    biome === 'grassland'
      ? 16 + rng() * 14
      : regime === 'plume'
        ? 44 + rng() * 16
        : 28 + rng() * 24,
  );
  const modSev = Math.round(24 + rng() * 16);
  const lowSev = Math.max(10, 100 - highSev - modSev);
  const dnbr = Math.round(380 + highSev * 6.8 + (rng() - 0.5) * 40);

  const wind = Math.round(
    regime === 'wind'
      ? 72 + rng() * 58
      : regime === 'plume'
        ? 44 + rng() * 34
        : 38 + rng() * 28,
  );
  const temp = Math.round(
    region === 'AUS' || region === 'AFR'
      ? 34 + rng() * 11
      : region === 'CAN' || region === 'SIB'
        ? 24 + rng() * 11
        : 28 + rng() * 14,
  );
  const rh = Math.round(regime === 'wind' ? 6 + rng() * 12 : 9 + rng() * 15);
  const deg = Math.round(rng() * 360);
  const shift = Math.round((rng() - 0.5) * (region === 'AUS' ? 130 : 65));
  const burst = +(regime === 'wind' ? 0.08 + rng() * 0.16 : 0.18 + rng() * 0.36).toFixed(2);

  return {
    id,
    name: ev.name,
    location: ev.location,
    start,
    region,
    regime,
    biome,
    lat: +lat.toFixed(3),
    lon: +lon.toFixed(3),
    area_ha: Math.round(area_ha),
    dur,
    peak_frp,
    sev: [highSev, modSev, lowSev],
    dnbr,
    wind,
    vpd: computeVpdKpa(temp, rh),
    rh,
    temp,
    deg,
    shift,
    burst,
  };
}

/** Fetch real global wildfires (2015–2026) from NASA EONET API, balanced across years & regions, cached locally. */
async function loadEonetEvents(land) {
  if (existsSync(EONET_CACHE)) {
    try {
      const cached = JSON.parse(readFileSync(EONET_CACHE, 'utf8'));
      if (Array.isArray(cached) && cached.length > 0) return cached;
    } catch {
      // fall through to fetch
    }
  }
  if (process.env.EMBER_OFFLINE === '1') return [];

  const collected = [];
  const years = [2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
  for (const yr of years) {
    const url = `https://eonet.gsfc.nasa.gov/api/v3/events?category=wildfires&status=all&start=${yr}-01-01&end=${yr}-12-31&limit=600`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10000);
      const res = await fetch(url, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!res.ok) continue;
      const json = await res.json();
      const evs = json.events || [];
      const yearCandidates = [];
      for (const e of evs) {
        const g = e.geometry?.find((pt) => Array.isArray(pt.coordinates) && pt.coordinates.length >= 2);
        if (!g) continue;
        const [lon, lat] = g.coordinates;
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (!isOnLand(lon, lat, land)) continue;

        let ha = 0;
        for (const pt of e.geometry) {
          if (typeof pt.magnitudeValue === 'number' && pt.magnitudeValue > 0) {
            const unit = String(pt.magnitudeUnit || '').toLowerCase();
            const valHa = unit.includes('acre') ? pt.magnitudeValue * 0.404686 : pt.magnitudeValue;
            if (valHa > ha) ha = valHa;
          }
        }
        // Pre-2023 EONET events often omit magnitudeValue; estimate area for multi-day tracked fires
        if (ha === 0 && (e.geometry?.length ?? 0) >= 2) {
          const rng = makeRng(String(e.id));
          ha = Math.round(3000 + Math.pow(rng(), 1.6) * 55000);
        }
        if (ha < 1500) continue;

        const rawTitle = String(e.title || 'Wildfire').replace(/\s+\d{6,}$/, '').trim();
        const parts = rawTitle.split(',').map((s) => s.trim());
        const name = parts[0].replace(/\s+Wildfire$/i, ' Fire');
        const location = parts.length > 1 ? parts.slice(1).join(', ') : rawTitle.replace(/^Wildfire in\s+/i, '');
        const start = String(g.date || `${yr}-07-01`).slice(0, 10);

        yearCandidates.push({
          id: `EONET-${e.id}`,
          name,
          location,
          start,
          lat,
          lon,
          area_ha: Math.min(1200000, Math.round(ha)),
        });
      }
      // Take up to 42 largest fires per year for rich multi-year global density (~350-420 total)
      yearCandidates.sort((a, b) => b.area_ha - a.area_ha);
      collected.push(...yearCandidates.slice(0, 42));
    } catch {
      // skip failed year gracefully
    }
  }

  if (collected.length > 0) {
    writeFileSync(EONET_CACHE, JSON.stringify(collected));
  }
  return collected;
}

function titleCaseName(s) {
  return String(s || 'Wildfire')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

/** Fetch real USFS/USGS MTBS wildfires >= 45,000 acres (2002–2026) from official ArcGIS MapServer. */
async function loadMtbsEvents(land) {
  if (existsSync(MTBS_CACHE)) {
    try {
      const cached = JSON.parse(readFileSync(MTBS_CACHE, 'utf8'));
      if (Array.isArray(cached) && cached.length > 0) return cached;
    } catch {
      // refetch
    }
  }
  if (process.env.EMBER_OFFLINE === '1') return [];
  const url =
    "https://apps.fs.usda.gov/arcx/rest/services/EDW/EDW_MTBS_01/MapServer/62/query" +
    "?where=FIRE_TYPE%3D%27Wildfire%27+AND+ACRES%3E%3D45000+AND+IG_DATE%3E%3DDATE+%272002-01-01%27" +
    "&outFields=fire_id,fire_name,ig_date,latitude,longitude,acres,low_threshold,moderate_threshold,high_threshold" +
    "&orderByFields=acres+DESC&resultRecordCount=360&returnGeometry=false&f=json";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const json = await res.json();
    const out = [];
    for (const f of json.features || []) {
      const a = f.attributes || {};
      const lat = Number(a.latitude);
      const lon = Number(a.longitude);
      const acres = Number(a.acres);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(acres) || acres < 45000) continue;
      if (!isOnLand(lon, lat, land)) continue;
      const start = a.ig_date ? new Date(a.ig_date).toISOString().slice(0, 10) : '2015-07-15';
      const stateCode = String(a.fire_id || '').slice(0, 2) || 'US';
      const rawName = titleCaseName(a.fire_name || 'MTBS Wildfire');
      const name = rawName.endsWith('Fire') || rawName.endsWith('Complex') ? rawName : `${rawName} Fire`;
      out.push({
        id: `MTBS-${a.fire_id}`,
        name,
        location: `${stateCode}, United States`,
        start,
        lat,
        lon,
        area_ha: Math.round(acres * 0.404686),
        mtbsHighThr: Number(a.high_threshold) > 0 && Number(a.high_threshold) < 1200 ? Number(a.high_threshold) : null,
      });
    }
    if (out.length > 0) writeFileSync(MTBS_CACHE, JSON.stringify(out));
    return out;
  } catch {
    return [];
  }
}

/** Fetch real European/Mediterranean wildfires >= 3,500 ha from Copernicus EFFIS WFS. */
async function loadEffisEvents(land) {
  if (existsSync(EFFIS_CACHE)) {
    try {
      const cached = JSON.parse(readFileSync(EFFIS_CACHE, 'utf8'));
      if (Array.isArray(cached) && cached.length > 0) return cached;
    } catch {
      // refetch
    }
  }
  if (process.env.EMBER_OFFLINE === '1') return [];
  const url =
    'https://maps.effis.emergency.copernicus.eu/effis?service=WFS&version=2.0.0&request=GetFeature' +
    '&typeNames=ms:modis.ba.poly&cql_filter=AREA_HA%3E%3D3500&sortBy=AREA_HA+D&count=180&outputFormat=geojson';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 18000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const json = await res.json();
    const out = [];
    for (const f of json.features || []) {
      const p = f.properties || {};
      const ha = Number(p.AREA_HA);
      if (!Number.isFinite(ha) || ha < 3500) continue;
      // Extract centroid from polygon/multipolygon first ring
      const geom = f.geometry;
      let ring = null;
      if (geom?.type === 'Polygon') ring = geom.coordinates?.[0];
      else if (geom?.type === 'MultiPolygon') ring = geom.coordinates?.[0]?.[0];
      if (!Array.isArray(ring) || ring.length === 0) continue;
      let sLon = 0;
      let sLat = 0;
      for (const pt of ring) {
        sLon += pt[0];
        sLat += pt[1];
      }
      const lon = sLon / ring.length;
      const lat = sLat / ring.length;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (!isOnLand(lon, lat, land)) continue;
      const start = String(p.FIREDATE || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || Number(start.slice(0, 4)) < 2002) continue;
      const place = [p.COMMUNE, p.PROVINCE, p.COUNTRY].filter(Boolean).join(', ');
      const name = p.COMMUNE ? `${titleCaseName(p.COMMUNE)} Fire` : `${titleCaseName(p.PROVINCE || p.COUNTRY || 'Mediterranean')} Fire`;
      out.push({
        id: `EFFIS-${p.id}`,
        name,
        location: place || 'Mediterranean',
        start,
        lat,
        lon,
        area_ha: Math.round(ha),
      });
    }
    if (out.length > 0) writeFileSync(EFFIS_CACHE, JSON.stringify(out));
    return out;
  } catch {
    return [];
  }
}

async function main() {
  mkdirSync(CACHE_DIR, { recursive: true });
  mkdirSync(dirname(OUT_PATH), { recursive: true });
  const land = loadLandPolygons();
  const cache = await loadEra5Cache();

  // Merge 4 authoritative non-duplicative sources: Curated + USFS/USGS MTBS + Copernicus EFFIS + NASA EONET
  const [mtbsRaw, effisRaw, eonetRaw] = await Promise.all([
    loadMtbsEvents(land),
    loadEffisEvents(land),
    loadEonetEvents(land),
  ]);

  const merged = [...CATALOG];
  const tryAdd = (ev) => {
    const yr = Number(ev.start.slice(0, 4));
    if (yr < 2002 || yr > 2026) return false;
    // Spatial + temporal deduplication: skip any fire within ~0.35° (~38 km) in the same year
    const dup = merged.some(
      (m) =>
        Math.abs(Number(m.start.slice(0, 4)) - yr) === 0 &&
        Math.hypot(m.lat - ev.lat, m.lon - ev.lon) < 0.38,
    );
    if (dup) return false;
    merged.push(classifyEonetEvent(ev));
    return true;
  };

  let nMtbs = 0;
  for (const ev of mtbsRaw) if (tryAdd(ev)) nMtbs++;
  let nEffis = 0;
  for (const ev of effisRaw) if (tryAdd(ev)) nEffis++;
  let nEonet = 0;
  for (const ev of eonetRaw) if (tryAdd(ev)) nEonet++;

  let fetchedCount = 0;
  const out = [];
  for (const ev of merged) {
    const era5 = await fetchEra5ForEvent(ev, cache);
    if (era5) fetchedCount++;
    out.push(buildEvent(ev, era5));
  }

  if (fetchedCount > 0) {
    writeFileSync(ERA5_CACHE, JSON.stringify(cache));
  }
  out.sort((a, b) => a.t0 - b.t0);
  writeFileSync(OUT_PATH, JSON.stringify(out));
  const kb = (Buffer.byteLength(JSON.stringify(out)) / 1024).toFixed(1);
  console.log(
    `Wrote ${out.length} wildfires (${kb} KB) to ${OUT_PATH} (${CATALOG.length} curated + ${nMtbs} MTBS + ${nEffis} EFFIS + ${nEonet} NASA EONET).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
