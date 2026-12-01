// ---- 3D globe intro and weather radar ----
// The globe opens first. Pick a continent, tap a country, then tap a city to see a
// radar-style map of its weather moving over it for the next 12 hours.
//   Map engine: MapLibre GL (free, open source)
//   Satellite imagery: NASA Blue Marble via NASA GIBS (public domain)
//   Map data and labels: OpenFreeMap / OpenStreetMap
//   Weather: Open-Meteo, like the rest of the app
// Uses loadWeather, geocode, wmo, wxIcon, unit and showError from the main script in index.html.
(() => {
const G = id => document.getElementById(id);
const view = G("globeView");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
// Blue Marble with sea-floor shading: oceans are true blue (lighter over shallow seas) instead of near-black
const NASA = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg";
// Satellite fades out as you zoom in (street map takes over), except under the radar,
// where the darker satellite view keeps the radar-screen look.
const NASA_FADE = ["interpolate", ["linear"], ["zoom"], 4, 1, 6.5, 0];
const NASA_RADAR = 0.85;

// The map library comes from the internet. If it didn't load, skip straight to the app.
if (!window.maplibregl) { view.hidden = true; return; }

// Zoom levels are tuned for an 800px screen; smaller screens zoom out a little
const zAdj = () => Math.log2(Math.min(innerWidth, innerHeight) / 800);
const WORLD = { label: "World", center: [-30, 22], zoom: 1.6 };
const CONTINENTS = [
  { label: "Africa",        center: [20, 3],     zoom: 2.6 },
  { label: "Asia",          center: [92, 34],    zoom: 2.3 },
  { label: "Europe",        center: [15, 52],    zoom: 3.2 },
  { label: "North America", center: [-100, 44],  zoom: 2.5 },
  { label: "South America", center: [-60, -18],  zoom: 2.7 },
  { label: "Oceania",       center: [140, -24],  zoom: 2.9 },
  { label: "Antarctica",    center: [0, -82],    zoom: 2.4 },
];

let map, spinning = !reduceMotion, ready = false;
let trail = [WORLD];   // breadcrumb: World › continent › country › city

// ---------- Opening and closing the globe ----------
function openGlobe() {
  view.hidden = false;
  document.body.classList.add("globe-open");
  if (!map) initMap(); else map.resize();
}
function closeGlobe() {
  view.hidden = true;
  document.body.classList.remove("globe-open");
  stopRadar();
}
G("gSkip").addEventListener("click", closeGlobe);

// "‹ Globe" on the forecast page: back to where you left off.
// If you came from a city's radar, it reopens the radar for the city you're viewing now.
let returnTo = null;
G("globeBtn").addEventListener("click", () => {
  openGlobe();
  const place = returnTo && (lastPlace || returnTo);
  returnTo = null;
  if (place && ready) openRadar(place, false);
});

// ＋ and − zoom buttons
const zoomBy = dir => {
  if (!map) return;
  spinning = false;
  map[dir > 0 ? "zoomIn" : "zoomOut"]({ duration: 450 }, { fromButton: true });
};
G("gZoomIn").addEventListener("click", () => zoomBy(1));
G("gZoomOut").addEventListener("click", () => zoomBy(-1));

// ---------- The map ----------
function initMap() {
  map = new maplibregl.Map({
    container: "globeMap",
    style: "https://tiles.openfreemap.org/styles/liberty",
    center: WORLD.center, zoom: WORLD.zoom + zAdj(),
    attributionControl: { compact: true },
    maxPitch: 60,
  });
  map.on("style.load", () => {
    map.setProjection({ type: "globe" });
    map.setSky({
      "sky-color": "#cfe3fa", "horizon-color": "#9cc4f0", "fog-color": "#d8e8fb",
      "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.9,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 1, 5, 1, 7, 0],
    });
    // NASA satellite imagery sits above the street map and below the labels.
    // It fades out between zoom 4 and 6.5, so the detailed street map takes over as you zoom in.
    const layers = map.getStyle().layers;
    const firstLabel = layers.find(l => l.type === "symbol").id;
    map.addSource("nasa", {
      type: "raster", tiles: [NASA], tileSize: 256, maxzoom: 8,
      attribution: '<a href="https://earthdata.nasa.gov/gibs" target="_blank">NASA Blue Marble</a>',
    });
    map.addLayer({ id: "nasa", type: "raster", source: "nasa", paint: {
      "raster-opacity": NASA_FADE,
      "raster-brightness-min": 0.1, "raster-saturation": 0.15,   // lifts the deep ocean from near-black to blue
    } }, firstLabel);

    // The radar picture: a canvas we redraw every frame, pinned to the map around the city
    map.addSource("radar", { type: "canvas", canvas: radarCanvas, animate: false,
      coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]] });
    map.addLayer({ id: "radar", type: "raster", source: "radar", layout: { visibility: "none" },
      paint: { "raster-opacity": 0.85, "raster-resampling": "linear", "raster-fade-duration": 0 } }, firstLabel);

    // Country, state and city names are tappable
    const placeLayers = layers.filter(l => l["source-layer"] === "place").map(l => l.id);
    placeLayers.forEach(id => {
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
    });
    map.on("click", e => {
      const { x, y } = e.point, pad = 12;
      const f = map.queryRenderedFeatures([[x - pad, y - pad], [x + pad, y + pad]], { layers: placeLayers })[0];
      if (f) pickPlace(f);
    });
    ready = true;
    // A link like ?radar=Paris opens straight onto that city's radar
    const want = new URLSearchParams(location.search).get("radar");
    if (want) { spinning = false; geocode(want).then(p => openRadar(p, false)).catch(err => flash(err.message)); }
    else spin();
  });

  // Gentle spin until the user touches the globe
  ["mousedown", "touchstart", "wheel", "dragstart"].forEach(ev => map.on(ev, () => { spinning = false; }));
  map.on("moveend", spin);
  map.on("zoomend", e => { if (e.originalEvent || e.fromButton) trimTrail(); updateHint(); });
  map.on("render", placeSweep);
}

function spin() {
  if (!spinning || !ready || view.hidden || map.getZoom() > 3) return;
  const c = map.getCenter();
  map.easeTo({ center: [c.lng + 8, c.lat], duration: 1000, easing: t => t });
}

function fly(stop) {
  spinning = false;
  map.flyTo({ center: stop.center, zoom: stop.zoom + (stop.fixedZoom ? 0 : zAdj()), duration: 2200, essential: true });
}

// A country, state or city label was tapped
function pickPlace(f) {
  const p = f.properties, cls = p.class;
  const name = p["name:en"] || p["name:latin"] || p.name;
  const [lon, lat] = f.geometry.coordinates;
  if (cls === "country" || cls === "continent") {
    setTrail(2, { label: name, center: [lon, lat], zoom: Math.max(4.4, map.getZoom() - zAdj() + 0.8) });
  } else if (cls === "state") {
    setTrail(3, { label: name, center: [lon, lat], zoom: Math.max(5.8, map.getZoom() - zAdj() + 0.8) });
  } else {
    openRadar({ name, short: name, lat, lon }, true);
  }
}

// ---------- Breadcrumb trail (World › Europe › France) ----------
function setTrail(level, stop) {
  trail = trail.slice(0, level).concat(stop);
  fly(stop);
  drawTrail();
}
// Zooming out by hand drops the levels you've left behind
function trimTrail() {
  const z = map.getZoom() - zAdj();
  while (trail.length > 1 && z < trail[trail.length - 1].zoom - 1.3 && !radar) trail.pop();
  drawTrail();
}
function drawTrail() {
  const nav = G("gCrumbs");
  nav.replaceChildren(...trail.flatMap((s, i) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = s.label;
    if (i === trail.length - 1) b.setAttribute("aria-current", "true");
    b.addEventListener("click", () => {
      if (s.city) return;
      if (radar) stopRadar();
      trail = trail.slice(0, i + 1); fly(s); drawTrail();
    });
    if (!i) return [b];
    const sep = document.createElement("span"); sep.textContent = "›"; sep.setAttribute("aria-hidden", "true");
    return [sep, b];
  }));
}

function updateHint() {
  const z = map.getZoom() - zAdj();
  G("gHint").textContent = radar ? ""
    : z < 2.2 ? "Spin the globe, or pick a continent below"
    : z < 3.8 ? "Tap a country name to zoom in"
    : "Tap a city name to see its weather radar";
}

G("gContinents").replaceChildren(...CONTINENTS.map(c => {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = c.label;
  b.addEventListener("click", () => { if (radar) stopRadar(); setTrail(1, c); });
  return b;
}));

G("gSearch").addEventListener("submit", async e => {
  e.preventDefault();
  try {
    const place = await geocode(G("gInput").value.trim());
    G("gInput").value = ""; G("gInput").blur();
    openRadar(place, false);
  } catch (err) { flash(err.message); }
});
function flash(msg) {
  G("gHint").textContent = msg;
  setTimeout(updateHint, 3500);
}

// ---------- Weather radar ----------
// Real Doppler radar only sees rain and snow. To show ALL weather, this builds a radar-style
// picture from the forecast for a 9×9 grid of points (about 200 km across) around the city.
const N = 9, SPAN = 0.9;             // grid size, and half-height in degrees of latitude (~100 km)
const PX = 160;                      // radar canvas resolution
const radarCanvas = document.createElement("canvas");
radarCanvas.width = radarCanvas.height = PX;
const rctx = radarCanvas.getContext("2d");
const frame = rctx.createImageData(PX, PX);

let radar = null;        // { place, data, cells, box } while the radar is open
let T = 0, playing = true, lastTick = 0, raf = 0, holdUntil = 0;

async function openRadar(place, fromLabel) {
  if (!map || !ready) return;
  spinning = false;
  const { lat, lon } = place;
  const sLat = SPAN, sLon = SPAN / Math.max(0.2, Math.cos(lat * Math.PI / 180));   // keeps the disc round
  const box = [[lon - sLon, lat + sLat], [lon + sLon, lat + sLat], [lon + sLon, lat - sLat], [lon - sLon, lat - sLat]];
  radar = { place, box, cells: null };
  const mine = radar;

  // Show the panel straight away, while the camera flies and the data loads
  G("radarPanel").hidden = false;
  G("gContinents").hidden = true;
  G("rpName").textContent = place.short || place.name;
  G("rpNow").textContent = "Loading radar…";
  G("rpTicks").replaceChildren();
  updateHint();
  trail = trail.filter(s => !s.city).concat({ label: place.short || place.name, center: [lon, lat], zoom: 7, city: true });
  drawTrail();

  const panelH = G("radarPanel").getBoundingClientRect().height;
  const wide = innerWidth > 760;
  map.fitBounds([[lon - sLon, lat - sLat], [lon + sLon, lat + sLat]], {
    padding: wide ? { top: 80, bottom: 30, left: 420, right: 80 } : { top: 70, bottom: panelH + 16, left: 16, right: 64 },
    duration: 3200, essential: true,
  });

  // Tapping a map label gives only a name. Look up the full "City, Region, Country" on the side,
  // so a slow lookup never holds up the radar.
  G("rpName").title = place.name;
  if (fromLabel) fullName(place).then(full => {
    if (radar !== mine) return;
    radar.place = full;
    G("rpName").textContent = full.short || full.name;
    G("rpName").title = full.name;
  });

  // Weather for the grid: two tries, each with a time limit, so it can never hang forever
  let data = null;
  for (let attempt = 0; attempt < 2 && !data && radar === mine; attempt++) {
    try { data = await fetchGrid(lat, lon, sLat, sLon); }
    catch (err) { console.error("Radar weather didn't load:", err); }
  }
  if (radar !== mine) return;          // user moved on while it loaded
  try {
    if (!data) throw new Error("no weather data");
    radar.data = data;
    radar.cells = data[0].hourly.time.map((_, h) => data.map(d => cellColor(d, h)));
    drawTicks();
    map.getSource("radar").setCoordinates(box);
    map.setLayoutProperty("radar", "visibility", "visible");
    map.setPaintProperty("nasa", "raster-opacity", NASA_RADAR);
    map.getSource("radar").play();
  } catch (err) {
    console.error("Radar failed:", err);
    radar.cells = null;
    G("rpNow").innerHTML = `Couldn't load the radar. <button class="rp-retry" type="button">Try again</button>`;
    G("rpNow").querySelector("button").addEventListener("click", () => openRadar(radar?.place || place, false));
    return;
  }
  G("radarSweep").hidden = false;
  T = 0; holdUntil = 0; setPlaying(!reduceMotion);
  cancelAnimationFrame(raf);
  lastTick = performance.now();
  raf = requestAnimationFrame(tick);
}

// fetch() with a time limit: gives up after `ms` instead of waiting forever
async function fetchJSON(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

function stopRadar() {
  if (!radar) return;
  radar = null;
  cancelAnimationFrame(raf);
  G("radarPanel").hidden = true;
  G("radarSweep").hidden = true;
  G("gContinents").hidden = false;
  if (map && ready) {
    map.setLayoutProperty("radar", "visibility", "none");
    map.setPaintProperty("nasa", "raster-opacity", NASA_FADE);
    map.getSource("radar").pause();
  }
  trail = trail.filter(s => !s.city);
  drawTrail();
  updateHint();
}

G("rpBack").addEventListener("click", () => {
  stopRadar();
  fly(trail.length > 1 ? trail[trail.length - 1] : { ...WORLD });
});
G("rpOpen").addEventListener("click", () => {
  const place = radar?.place;
  returnTo = place;
  closeGlobe();
  if (place) loadWeather(place).catch(err => showError(err.message));
  location.hash = "";
  window.scrollTo(0, 0);
});

async function fullName(p) {
  try {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(p.name)}&count=10`;
    const d = await fetchJSON(url, 8000);
    const k = Math.cos(p.lat * Math.PI / 180);
    let best = null, bestD = 0.6 ** 2;    // must be within ~60 km of the label
    for (const r of d.results || []) {
      const dist = (r.latitude - p.lat) ** 2 + ((r.longitude - p.lon) * k) ** 2;
      if (dist < bestD) { best = r; bestD = dist; }
    }
    if (best) return { name: [best.name, best.admin1, best.country].filter(Boolean).join(", "), short: best.name, lat: p.lat, lon: p.lon };
  } catch {}
  return p;
}

// One request returns the next 13 hours (now + 12) for all 81 grid points.
// Points go row by row, north to south, west to east.
async function fetchGrid(lat, lon, sLat, sLon) {
  const lats = [], lons = [];
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    lats.push((lat + sLat - (2 * sLat * r) / (N - 1)).toFixed(3));
    lons.push((((lon - sLon + (2 * sLon * c) / (N - 1)) + 540) % 360 - 180).toFixed(3));
  }
  const params = new URLSearchParams({
    latitude: lats.join(","), longitude: lons.join(","),
    hourly: "weather_code,cloud_cover,precipitation,is_day,temperature_2m",
    daily: "sunrise,sunset", timezone: "auto", forecast_hours: 13, forecast_days: 2,
    temperature_unit: unit,
  });
  const data = await fetchJSON(`https://api.open-meteo.com/v1/forecast?${params}`, 15000);
  const list = Array.isArray(data) ? data : [data];
  if (list.length !== N * N || !list.every(d => d.hourly?.time?.length)) throw new Error("incomplete weather data");
  return list;
}

// Radar colours: [red, green, blue, opacity]
const COL = {
  sun:   [255, 204, 64, 0.38],    // sunshine: soft gold
  dusk:  [255, 118, 96, 0.55],    // sunrise or sunset: orange-pink
  night: [40, 70, 190, 0.45],     // clear night: deep blue
  cloud: [178, 186, 198, 0.62],   // clouds: grey
  fog:   [196, 170, 240, 0.6],    // fog: lavender
  snow:  [225, 242, 255, 0.82],   // snow: icy white-blue
  sleet: [130, 200, 255, 0.78],   // sleet / freezing rain
  storm: [226, 58, 255, 0.9],     // thunderstorm: magenta
};
const RAIN = [   // classic radar ramp by millimetres per hour
  [0.3, [46, 204, 64, 0.72]], [1, [140, 220, 40, 0.78]], [2.5, [255, 222, 40, 0.82]],
  [5, [255, 140, 30, 0.86]], [Infinity, [236, 40, 40, 0.9]],
];
const mix = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);

function cellColor(d, h) {
  const code = d.hourly.weather_code[h], mm = d.hourly.precipitation[h] || 0;
  if (code >= 95) return COL.storm;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return COL.snow;
  if ([56, 57, 66, 67].includes(code)) return COL.sleet;
  if ((code >= 51 && code <= 65) || (code >= 80 && code <= 82))
    return RAIN.find(([max]) => Math.max(mm, code >= 63 ? 1.2 : 0.2) < max)[1];
  if (code === 45 || code === 48) return COL.fog;
  // Dry: sunshine, sunset glow or night sky, greyed out by however much cloud there is
  const t = Date.parse(d.hourly.time[h]);
  const nearSun = [...d.daily.sunrise, ...d.daily.sunset].some(s => Math.abs(Date.parse(s) - t) <= 50 * 60000);
  const base = nearSun ? COL.dusk : d.hourly.is_day[h] ? COL.sun : COL.night;
  return mix(base, COL.cloud, Math.min(1, (d.hourly.cloud_cover[h] || 0) / 100) ** 1.2);
}

// Smooth random texture that makes the colours look like drifting radar echoes
const NZ = 64, noise = new Float32Array(NZ * NZ);
(() => {
  const layer = (cells, amp) => {
    const g = Array.from({ length: cells * cells }, Math.random);
    for (let y = 0; y < NZ; y++) for (let x = 0; x < NZ; x++) {
      const fx = x / NZ * cells, fy = y / NZ * cells, ix = fx | 0, iy = fy | 0;
      const sx = fx - ix, sy = fy - iy, s = v => v * v * (3 - 2 * v);
      const at = (a, b) => g[(b % cells) * cells + (a % cells)];
      const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * s(sx);
      const bot = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * s(sx);
      noise[y * NZ + x] += (top + (bot - top) * s(sy)) * amp;
    }
  };
  layer(4, 0.6); layer(8, 0.3); layer(16, 0.1);
})();
const noiseAt = (x, y) => noise[((y | 0) & (NZ - 1)) * NZ + ((x | 0) & (NZ - 1))];

function drawRadar() {
  const cells = radar.cells, hMax = cells.length - 1;
  const h0 = Math.min(Math.floor(T), hMax - 1), f = Math.min(1, T - h0);
  const A = cells[h0], B = cells[h0 + 1];
  const grid = A.map((a, i) => mix(a, B[i], f));
  const px = frame.data, half = PX / 2, drift = T * 9;
  for (let y = 0; y < PX; y++) {
    const v = y / (PX - 1) * (N - 1), r0 = Math.min(N - 2, v | 0), fy = v - r0;
    for (let x = 0; x < PX; x++) {
      const o = (y * PX + x) * 4;
      const dist = Math.hypot(x - half + 0.5, y - half + 0.5) / half;
      if (dist > 1) { px[o + 3] = 0; continue; }
      const u = x / (PX - 1) * (N - 1), c0 = Math.min(N - 2, u | 0), fx = u - c0;
      const p00 = grid[r0 * N + c0], p01 = grid[r0 * N + c0 + 1], p10 = grid[(r0 + 1) * N + c0], p11 = grid[(r0 + 1) * N + c0 + 1];
      const w00 = (1 - fx) * (1 - fy), w01 = fx * (1 - fy), w10 = (1 - fx) * fy, w11 = fx * fy;
      const ch = k => p00[k] * w00 + p01[k] * w01 + p10[k] * w10 + p11[k] * w11;
      // Weather colour with a drifting echo texture, laid over a dark radar screen
      const a = Math.min(0.9, ch(3) * (0.3 + 1.0 * noiseAt(x * 0.55 - drift, y * 0.55 - drift * 0.35)));
      const base = 0.3, outA = a + base * (1 - a);
      px[o]     = (ch(0) * a + 6 * base * (1 - a)) / outA;
      px[o + 1] = (ch(1) * a + 16 * base * (1 - a)) / outA;
      px[o + 2] = (ch(2) * a + 24 * base * (1 - a)) / outA;
      px[o + 3] = outA * 255 * Math.min(1, (1 - dist) / 0.05);   // soft round edge
    }
  }
  rctx.putImageData(frame, 0, 0);
}

// Animation: about 1.3 seconds per forecast hour, a short pause at the end, then it loops
function tick(now) {
  if (!radar) return;
  const dt = Math.min(0.1, (now - lastTick) / 1000);
  lastTick = now;
  if (playing && now > holdUntil) {
    if (holdUntil) { T = 0; holdUntil = 0; }          // pause at the end is over: start again
    else { T += dt / 1.3; if (T >= 12) { T = 12; holdUntil = now + 1800; } }
  }
  if (radar.cells) { drawRadar(); showHour(); }
  raf = requestAnimationFrame(tick);
}

function setPlaying(on) {
  playing = on;
  G("rpPlay").textContent = on ? "❚❚" : "▶";
  G("rpPlay").setAttribute("aria-label", on ? "Pause" : "Play");
}
G("rpPlay").addEventListener("click", () => {
  if (!playing && T >= 12) T = 0;
  setPlaying(!playing);
});
G("rpSlider").addEventListener("input", e => { T = +e.target.value; holdUntil = 0; setPlaying(false); });

const hourLabel = (d, h) => h === 0 ? "Now" : new Date(d.hourly.time[h]).toLocaleTimeString(undefined, { hour: "numeric" });

let shownHour = -1;
function showHour() {
  G("rpSlider").value = T;
  const h = Math.round(T);
  if (h === shownHour) return;
  shownHour = h;
  const d = radar.data[(N * N - 1) / 2];   // the middle point is the city itself
  const code = d.hourly.weather_code[h];
  G("rpClock").textContent = hourLabel(d, h);
  G("rpNow").innerHTML = `${wxIcon(code, d.hourly.is_day[h])}<span>${Math.round(d.hourly.temperature_2m[h])}° · ${wmo(code)[0]}</span>`;
  G("rpTicks").querySelectorAll("span").forEach((s, i) => s.classList.toggle("on", i * 3 === h));
}
function drawTicks() {
  shownHour = -1;
  const d = radar.data[(N * N - 1) / 2];
  G("rpTicks").innerHTML = [0, 3, 6, 9, 12].map(h => `<span>${hourLabel(d, h)}</span>`).join("");
}

// The sweeping radar beam is a page element kept lined up with the radar disc on the map
function placeSweep() {
  if (!radar) return;
  const [[w], [e]] = radar.box, lat = radar.place.lat;
  const mid = map.project([(w + e) / 2, lat]);
  const left = map.project([w, lat]), right = map.project([e, lat]);
  const size = Math.abs(right.x - left.x);
  Object.assign(G("radarSweep").style, {
    width: `${size}px`, height: `${size}px`, left: `${mid.x - size / 2}px`, top: `${mid.y - size / 2}px`,
  });
}

// ---------- Start ----------
drawTrail();
// The globe opens first, except when the address asks for My Cities or a sky preview
// (index.html already hid it for My Cities links and sky previews)
if (!view.hidden) openGlobe();
})();
