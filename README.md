# Regenradar (Amsterdam/Diemen)

Ad-free rain radar: Buienradar's radar map (10 min ago → +2 h forecast, 5-min steps)
plus the "rain at my location" graph. Static site, no build step, no backend.

## Data sources (all public, CORS-open, no key)
- Radar frames: `https://image-lite.buienradar.nl/3.0/metadata/RadarMapRainWebMercatorNl?history=3&forecast=24`
  → list of PNGs, Web Mercator, bounds `[[49.5,0],[54.8,10]]` (lat/lon SW-NE).
- Graph: `https://graphdata.buienradar.nl/3.0/forecast/geo/RainHistoryForecast?lat=..&lon=..&language=nl`
- Basemap: `https://tiles.buienradar.nl/tiles-eu-v3/{z}/{x}/{y}.png` (512 px tiles, z5–11)

These are Buienradar's undocumented website endpoints: they can change without notice.
Buienradar's data terms allow free non-commercial use with attribution (kept in the footer).

## Settings
Top of `app.js`: `HOME` (graph location), `HOME_VIEW` (map area on open), `RADAR_OPACITY`.

## Use
- Slider / ▶ / ←→ keys / space: move through time. Drag across the graph to scrub.
- Long-press (phone) or right-click (desktop) on the map: show the graph for that spot.
- ⌂ back to Diemen, ◎ use GPS.

## Hosting (GitHub Pages)
A PWA needs HTTPS, so open it from a host, not from a local file.
1. New public repo on github.com, upload all files (keep the folders).
2. Settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. After ~1 min: `https://<username>.github.io/<repo>/`.
