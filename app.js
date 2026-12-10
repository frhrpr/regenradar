'use strict';

// ---- Settings -------------------------------------------------------------
const HOME = { lat: 52.3405, lon: 4.9625, name: 'Diemen' };   // graph location by default
const HOME_VIEW = [[52.30, 4.78], [52.42, 5.08]];               // Amsterdam + Diemen (shown on open)
const RADAR_TYPE = 'RadarMapRainWebMercatorNl';
// Image extent used by Buienradar for this layer (Web Mercator, NW / SE corners)
const RADAR_BOUNDS = [[49.5, 0], [54.8, 10]];
const META_URL = `https://image-lite.buienradar.nl/3.0/metadata/${RADAR_TYPE}?history=3&forecast=24`;
const GRAPH_URL = (lat, lon) =>
  `https://graphdata.buienradar.nl/3.0/forecast/geo/RainHistoryForecast?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&language=nl`;
const REFRESH_MS = 5 * 60 * 1000;
const PLAY_STEP_MS = 450;
const RADAR_OPACITY = 0.8;

// ---- Helpers ---------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const fmtTime = new Intl.DateTimeFormat('nl-NL', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Amsterdam' });
const hhmm = (d) => fmtTime.format(d);
const utc = (s) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
const svgEl = (tag, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}

// ---- State -----------------------------------------------------------------
const state = {
  frames: [],        // [{t: Date, url, forecast}]
  nowIdx: 0,         // index of the latest observed (non-forecast) frame
  idx: 0,            // frame shown on the map
  selTime: null,     // time shown by the graph cursor
  followNow: true,   // after a refresh, jump to the newest observation
  graph: null,       // {points: [{t, mm, pct}], borders, description}
  point: loadPoint(),
  lastLoad: 0,
  playTimer: null,
};

function loadPoint() {
  try {
    const p = JSON.parse(localStorage.getItem('rr-point'));
    if (p && isFinite(p.lat) && isFinite(p.lon)) return p;
  } catch (_) { /* ignore */ }
  return { ...HOME };
}
function savePoint(p) {
  state.point = p;
  localStorage.setItem('rr-point', JSON.stringify(p));
}

// ---- Map -------------------------------------------------------------------
const map = L.map('map', { zoomControl: false, attributionControl: false, minZoom: 6, maxZoom: 14, zoomSnap: 0.5 });
const fitHome = () => map.fitBounds(HOME_VIEW, { animate: false });
fitHome();
map.createPane('radar').style.zIndex = 350;
// Buienradar's own basemap: 512px tiles, native zoom 5–11 (= map zoom 6–12 with zoomOffset -1)
L.tileLayer('https://tiles.buienradar.nl/tiles-eu-v3/{z}/{x}/{y}.png', {
  tileSize: 512, zoomOffset: -1, minNativeZoom: 5, maxNativeZoom: 11, maxZoom: 14, className: 'basemap',
}).addTo(map);

const marker = L.marker([state.point.lat, state.point.lon], {
  icon: L.divIcon({ className: '', html: '<div class="home-dot"></div>', iconSize: [14, 14], iconAnchor: [7, 7] }),
  keyboard: false, interactive: false, zIndexOffset: 1000,
}).addTo(map);

const overlays = new Map(); // url -> L.ImageOverlay

function syncOverlays() {
  const wanted = new Set(state.frames.map((f) => f.url));
  for (const [url, ov] of overlays) {
    if (!wanted.has(url)) { map.removeLayer(ov); overlays.delete(url); }
  }
  for (const f of state.frames) {
    if (!overlays.has(f.url)) {
      const ov = L.imageOverlay(f.url, RADAR_BOUNDS, { pane: 'radar', opacity: 0, interactive: false });
      ov.addTo(map);
      overlays.set(f.url, ov);
    }
  }
}

// long-press (mobile) / right-click (desktop) picks the graph location
map.on('contextmenu', (e) => setPoint({ lat: e.latlng.lat, lon: e.latlng.lng, name: 'Gekozen punt' }));

$('btn-home').onclick = () => {
  setPoint({ ...HOME });
  fitHome();
};
$('btn-gps').onclick = () => {
  if (!navigator.geolocation) return;
  $('btn-gps').textContent = '…';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $('btn-gps').textContent = '◎';
      const p = { lat: pos.coords.latitude, lon: pos.coords.longitude, name: 'Mijn locatie' };
      setPoint(p);
      map.setView([p.lat, p.lon], Math.max(map.getZoom(), 11));
    },
    () => { $('btn-gps').textContent = '◎'; alert('Locatie niet beschikbaar'); },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
  );
};

function setPoint(p) {
  savePoint(p);
  marker.setLatLng([p.lat, p.lon]);
  updatePlace();
  loadGraph();
}
function updatePlace() {
  const p = state.point;
  $('place').textContent = `● ${p.name} (${p.lat.toFixed(3)}, ${p.lon.toFixed(3)}) · lang indrukken op kaart = ander punt`;
}

// ---- Frames / timeline -----------------------------------------------------
function showFrame(i, { fromGraph = false } = {}) {
  if (!state.frames.length) return;
  i = Math.max(0, Math.min(state.frames.length - 1, i));
  const f = state.frames[i];
  for (const [url, ov] of overlays) ov.setOpacity(url === f.url ? RADAR_OPACITY : 0);
  state.idx = i;
  state.followNow = i === state.nowIdx;
  if (!fromGraph) state.selTime = f.t;

  $('slider').value = i;
  $('frame-time').textContent = hhmm(fromGraph && state.selTime ? state.selTime : f.t);
  const mins = Math.round((f.t - state.frames[state.nowIdx].t) / 60000);
  $('frame-kind').textContent =
    mins === 0 ? 'radar · laatste meting' :
    mins < 0 ? `radar · ${mins} min` :
    `verwachting · +${mins} min`;
  drawGraph();
}

function nearestFrame(t) {
  let best = 0, bestD = Infinity;
  state.frames.forEach((f, i) => {
    const d = Math.abs(f.t - t);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

$('slider').addEventListener('input', (e) => { stop(); showFrame(+e.target.value); });
$('btn-now').onclick = () => { stop(); showFrame(state.nowIdx); };
$('btn-play').onclick = () => (state.playTimer ? stop() : play());

function play() {
  if (!state.frames.length) return;
  $('btn-play').textContent = '❚❚';
  let hold = 0;
  if (state.idx >= state.frames.length - 1) showFrame(0);
  state.playTimer = setInterval(() => {
    if (state.idx >= state.frames.length - 1) {
      if (++hold < 3) return;           // pause briefly on the last frame
      hold = 0;
      showFrame(0);
    } else {
      showFrame(state.idx + 1);
    }
  }, PLAY_STEP_MS);
}
function stop() {
  clearInterval(state.playTimer);
  state.playTimer = null;
  $('btn-play').textContent = '▶';
}

// keyboard: ← → step, space play/pause
document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type !== 'range') return;
  if (e.key === 'ArrowLeft') { stop(); showFrame(state.idx - 1); e.preventDefault(); }
  else if (e.key === 'ArrowRight') { stop(); showFrame(state.idx + 1); e.preventDefault(); }
  else if (e.key === ' ') { state.playTimer ? stop() : play(); e.preventDefault(); }
});

async function loadFrames() {
  const meta = await getJSON(META_URL);
  const frames = (meta.times || []).map((x) => ({
    t: utc(x.timestamp), url: x.url, forecast: /\/forecast\//.test(x.url),
  }));
  if (!frames.length) throw new Error('geen radarbeelden');
  const prevTime = state.frames[state.idx]?.t;
  state.frames = frames;
  const lastObs = frames.map((f) => !f.forecast).lastIndexOf(true);
  state.nowIdx = lastObs >= 0 ? lastObs : 0;
  syncOverlays();
  $('slider').max = frames.length - 1;
  const keep = !state.followNow && prevTime ? frames.findIndex((f) => +f.t === +prevTime) : -1;
  showFrame(keep >= 0 ? keep : state.nowIdx);
}

// ---- Graph -------------------------------------------------------------------
async function loadGraph() {
  const p = state.point;
  try {
    const d = await getJSON(GRAPH_URL(p.lat, p.lon));
    state.graph = {
      points: (d.forecasts || []).map((x) => ({ t: utc(x.utcDateTime), mm: x.dataValue, pct: x.percentageValue })),
      borders: d.borders || [],
      description: d.description || '',
    };
  } catch (err) {
    console.error(err);
    state.graph = null;
    $('summary').textContent = 'Kon neerslaggrafiek niet laden.';
  }
  updateSummary();
  drawGraph();
}

function updateSummary() {
  const g = state.graph;
  if (!g) return;
  if (g.description) { $('summary').textContent = g.description; return; }
  const now = Date.now();
  const future = g.points.filter((p) => +p.t >= now - 5 * 60000);
  const firstWet = future.find((p) => p.mm > 0);
  const raining = future[0] && future[0].mm > 0;
  if (!firstWet) $('summary').textContent = 'Droog de komende uren.';
  else if (raining) {
    const dry = future.find((p) => p.mm === 0);
    $('summary').textContent = dry ? `Regen, droog rond ${hhmm(dry.t)}.` : 'Regen de komende uren.';
  } else $('summary').textContent = `Regen verwacht rond ${hhmm(firstWet.t)}.`;
}

const G = { padL: 48, padR: 8, padT: 26, padB: 20 };

function drawGraph() {
  const box = $('graph');
  box.innerHTML = '';
  const W = box.clientWidth, H = box.clientHeight;
  if (!W || !H) return;
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}` });
  box.appendChild(svg);
  const g = state.graph;
  if (!g || g.points.length < 2) {
    svg.appendChild(Object.assign(svgEl('text', { x: W / 2, y: H / 2, class: 'empty' }), { textContent: g ? 'Geen data' : 'Laden…' }));
    return;
  }
  const pts = g.points;
  const t0 = +pts[0].t, t1 = +pts[pts.length - 1].t;
  const x = (t) => G.padL + ((+t - t0) / (t1 - t0)) * (W - G.padL - G.padR);
  const y = (pct) => H - G.padB - (Math.min(100, Math.max(0, pct)) / 100) * (H - G.padB - G.padT);
  box._scale = { x, t0, t1, W };

  // grid + labels (Licht / Matig / Zwaar)
  for (const b of g.borders) {
    const yy = y(b.percentageValue);
    svg.appendChild(svgEl('line', { x1: G.padL, x2: W - G.padR, y1: yy, y2: yy, class: 'grid' }));
    svg.appendChild(Object.assign(svgEl('text', { x: 0, y: yy + 4, class: 'glabel' }), { textContent: b.title }));
  }
  svg.appendChild(svgEl('line', { x1: G.padL, x2: W - G.padR, y1: y(0), y2: y(0), class: 'grid' }));

  // smooth area (Catmull-Rom -> cubic Bézier, clamped to the baseline)
  const P = pts.map((p) => [x(p.t), y(p.pct)]);
  const base = y(0);
  let d = `M${P[0][0]},${base} L${P[0][0]},${P[0][1]}`;
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, Math.min(base, p1[1] + (p2[1] - p0[1]) / 6)];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, Math.min(base, p2[1] - (p3[1] - p1[1]) / 6)];
    d += ` C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${p2[0]},${p2[1]}`;
  }
  d += ` L${P[P.length - 1][0]},${base} Z`;
  svg.appendChild(svgEl('path', { d, class: 'area' }));

  // x-axis labels on round half hours / hours
  const step = (W < 520 ? 60 : 30) * 60000;
  for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
    const xx = x(t);
    if (xx < G.padL + 14 || xx > W - 18) continue;
    svg.appendChild(Object.assign(svgEl('text', { x: xx, y: H - 4, class: 'xlabel' }), { textContent: hhmm(new Date(t)) }));
  }

  // "now" marker
  const now = Date.now();
  if (now > t0 && now < t1) {
    svg.appendChild(svgEl('line', { x1: x(now), x2: x(now), y1: G.padT - 4, y2: base, class: 'nowline' }));
  }

  // cursor at the selected time
  const sel = state.selTime ? +state.selTime : null;
  if (sel && sel >= t0 && sel <= t1) {
    const xx = x(sel);
    const near = pts.reduce((a, b) => (Math.abs(b.t - sel) < Math.abs(a.t - sel) ? b : a));
    svg.appendChild(svgEl('line', { x1: xx, x2: xx, y1: G.padT - 2, y2: base, class: 'cursor' }));
    const label = `${hhmm(new Date(sel))}  ${near.mm.toFixed(1).replace('.', ',')} mm/u`;
    const tw = label.length * 6.6 + 14;
    const tx = Math.max(G.padL + tw / 2, Math.min(W - tw / 2, xx));
    svg.appendChild(svgEl('rect', { x: tx - tw / 2, y: 0, width: tw, height: 20, rx: 5, class: 'tip' }));
    svg.appendChild(Object.assign(svgEl('text', { x: tx, y: 14, class: 'tiptext' }), { textContent: label }));
  }
}

// scrub the graph: moves the cursor and the map frame
(function graphScrub() {
  const box = $('graph');
  let active = false;
  const pick = (e) => {
    const s = box._scale;
    if (!s) return;
    const r = box.getBoundingClientRect();
    const px = e.clientX - r.left;
    const frac = (px - G.padL) / (s.W - G.padL - G.padR);
    const t = s.t0 + Math.max(0, Math.min(1, frac)) * (s.t1 - s.t0);
    const snapped = Math.round(t / 300000) * 300000;
    state.selTime = new Date(Math.max(s.t0, Math.min(s.t1, snapped)));
    stop();
    showFrame(nearestFrame(state.selTime), { fromGraph: true });
  };
  box.addEventListener('pointerdown', (e) => { active = true; box.setPointerCapture(e.pointerId); pick(e); });
  box.addEventListener('pointermove', (e) => { if (active || e.pointerType === 'mouse') pick(e); });
  box.addEventListener('pointerup', () => { active = false; });
  box.addEventListener('pointercancel', () => { active = false; });
})();

// ---- Refresh loop ------------------------------------------------------------
async function refresh() {
  state.lastLoad = Date.now();
  await Promise.allSettled([
    loadFrames().catch((err) => { console.error(err); $('frame-kind').textContent = 'radar niet beschikbaar'; }),
    loadGraph(),
  ]);
}
setInterval(() => { if (!document.hidden && Date.now() - state.lastLoad > REFRESH_MS) refresh(); }, 30000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - state.lastLoad > 60000) refresh();
});
let resizeT;
window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(drawGraph, 100); });

updatePlace();
drawGraph();
refresh();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(console.error));
}
