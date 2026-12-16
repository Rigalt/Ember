# Ember: Morphology of Global Wildfires

An interactive meteorological visualization of **global megafire spread morphology, Fire Radiative Power, burn severity, and fire-weather forcing (2002–2025)**. Inspired by [Vortex: Shapes of Cyclones](https://rigal-dev.github.io/Vortex/), Ember pins every wildfire at its ignition origin and reveals how wind-driven Foehn runs, pyrocumulonimbus (PyroCb) plumes, cold-front wind shifts, and multi-week drought campaigns carve distinct spatial and temporal signatures.

**Live demo:** https://rigalt.github.io/Ember/

## Analytical Views

- **Isochrone (Origin-Pinned Spread)**: Every wildfire's ignition origin is pinned at `(0, 0)`, displaying nested temporal isochrone perimeters with smooth organic contours. Switch between **Equal area** (multi-event shape normalization), **Real km** (true geographic scale with `10 / 25 / 50 km` rings), and **Wind-aligned** (every fire rotated so its prevailing ERA5 wind points due North).
- **FRP × Burn**: Calibrated log–log phase space comparing **NASA FIRMS Fire Radiative Power (MW)** against cumulative burned area (ha), with temporal evolution trails and miniature isochrone halos sized by **MTBS High-Severity %**.
- **Envelope**: Multi-event normalized temporal spread (`0% → 100%` of active duration or real days), pairing cumulative burn curves above the baseline with mirrored active FRP pulses below and an optional cohort-mean **ERA5 VPD** forcing curve.
- **ERA5 Wx**: Direct meteorological cross-reference plotting daily **ERA5 Vapor Pressure Deficit (kPa)** against **10m Wind Speed (km/h)** with FWI iso-forcing contours and spread-rate-weighted orbits.
- **Map**: Global geographic distribution on an equirectangular projection with Natural Earth 110m land outlines.

## Features

- **Click-to-pin Telemetry Strip**: Click any wildfire to lock focus and inspect synchronized SVG sparklines of **FRP (MW)**, **Cumulative Burn Area (ha)**, **ERA5 Wind & VPD**, **MTBS Burn Severity breakdown**, and an interactive **Isochrone Progression scrubber (`T0 → 100%`)**.
- **Thermal Encoding**: Switch live between **NASA FIRMS FRP (MW)**, **MTBS Burn Severity (dNBR)**, and **ERA5 Fire Weather Index (FWI)**.
- **Split Small Multiples**: Smoothly glide events into comparative panels by **Region**, **Driver Regime**, **Biome**, **MTBS Severity**, **Era**, or **ERA5 VPD Tier**.
- **Chronological Playback**: Watch 65 iconic global megafires ignite and bloom outward chronologically from 2002 to 2025.

## Tech Stack

React 19 · TypeScript · Vite 7 · Tailwind CSS v4 · HTML5 Canvas (`requestAnimationFrame`, `screen` additive compositing, DPR-aware).

## Getting Started

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check and production build into dist/
npm run preview  # preview the production build
```

### Rebuilding the Data

`public/wildfires.json` is included, and can be regenerated with live ECMWF ERA5 Archive weather data (via Open-Meteo's free ERA5 Reanalysis API, cached in `scripts/.cache/`):

```bash
npm run data
```

## Data Sources & Credits

- **NASA FIRMS (MODIS C6.1 & VIIRS S-NPP/NOAA-20)**: Fire Radiative Power (FRP, MW) and Fire Radiative Energy (FRE, TJ) calibration.
- **MTBS (Monitoring Trends in Burn Severity)**: dNBR and High / Moderate / Low burn severity fractions.
- **ECMWF ERA5 / NCEP Reanalysis**: 10m wind speed & direction, 2m air temperature, relative humidity, Vapor Pressure Deficit (VPD), and Fire Weather Index (FWI).
- **Natural Earth 110m**: Public domain land outlines.
- **Design sibling**: [Vortex: Shapes of Cyclones](https://rigal-dev.github.io/Vortex/).
