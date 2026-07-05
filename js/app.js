/* ─── Config ─────────────────────────────────────── */
/* External endpoints and defaults live in js/config.js
   (window.ROUTE_APP_CONFIG) so self-hosted deployments can point at
   their own tile / geocoding / routing servers. Anything omitted there
   falls back to the public defaults below. */

const DEFAULT_CONFIG = {
  map:   { center: [39.5, -98.35], zoom: 4 },
  tiles: {
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20,
  },
  geocoder: { baseUrl: 'https://nominatim.openstreetmap.org', language: 'en' },
  router:   { baseUrl: 'https://router.project-osrm.org', profile: 'foot' },
};

const CFG = (() => {
  const u = window.ROUTE_APP_CONFIG || {};
  const cfg = {
    map:      { ...DEFAULT_CONFIG.map,      ...(u.map || {}) },
    tiles:    { ...DEFAULT_CONFIG.tiles,    ...(u.tiles || {}) },
    geocoder: { ...DEFAULT_CONFIG.geocoder, ...(u.geocoder || {}) },
    router:   { ...DEFAULT_CONFIG.router,   ...(u.router || {}) },
  };
  // Normalize base URLs so we can safely template `${baseUrl}/path`.
  cfg.geocoder.baseUrl = cfg.geocoder.baseUrl.replace(/\/+$/, '');
  cfg.router.baseUrl   = cfg.router.baseUrl.replace(/\/+$/, '');
  return cfg;
})();

/* ─── State ──────────────────────────────────────── */

const state = {
  waypoints: [],       // [{id, latlng, name, marker}]  — user-placed stops
  nextId: 1,
  routePolyline: null,
  routeCoords: null,   // decoded [lat,lng] from OSRM (for GPX)
  routeDistance: null, // meters
  routeDuration: null, // seconds
  routingController: null,
  searchTimer: null,
  searchToken: 0,      // guards against out-of-order search responses
  searchResults: [],   // current dropdown results
  searchSel: -1,       // highlighted result index (keyboard nav)
  dragFromIdx: null,

  // Route options
  useCurrentStart: false,   // use live GPS as the first point
  roundTrip: false,         // return to the start point at the end

  // Live location
  currentLocation: null,    // { latlng }
  currentMarker: null,
  geoWatchId: null,
  lastRoutedLatLng: null,   // throttle live re-routing
};

/* ─── Map setup ───────────────────────────────────── */

const map = L.map('map', {
  center: CFG.map.center,
  zoom: CFG.map.zoom,
  zoomControl: true,
  attributionControl: true,
});

L.tileLayer(CFG.tiles.url, {
  attribution: CFG.tiles.attribution,
  subdomains: CFG.tiles.subdomains,
  maxZoom: CFG.tiles.maxZoom,
}).addTo(map);

// Move zoom control to avoid panel on desktop
map.zoomControl.setPosition('bottomright');

/* ─── DOM refs ────────────────────────────────────── */

const searchInput    = document.getElementById('search-input');
const searchClear    = document.getElementById('search-clear');
const searchResults  = document.getElementById('search-results');
const panel          = document.getElementById('panel');
const panelHandle    = document.getElementById('panel-handle');
const panelHeader    = document.getElementById('panel-header');
const panelTitle     = document.getElementById('panel-title');
const panelStats     = document.getElementById('panel-stats');
const waypointList   = document.getElementById('waypoint-list');
const locateBtn      = document.getElementById('locate-btn');
const exportMapsBtn  = document.getElementById('export-maps-btn');
const exportGpxBtn   = document.getElementById('export-gpx-btn');
const optimizeBtn    = document.getElementById('optimize-btn');
const clearBtn       = document.getElementById('clear-btn');
const routingIndicator = document.getElementById('routing-indicator');
const toggleCurrentStart = document.getElementById('toggle-current-start');
const toggleRoundTrip    = document.getElementById('toggle-round-trip');

/* ─── Effective route ─────────────────────────────── */
/* The ordered list of stops actually used for routing / export.
   Prepends the live location (if enabled) and appends the start
   again for a round trip. */

function effectiveStops() {
  const stops = [];
  if (state.useCurrentStart && state.currentLocation) {
    stops.push({ latlng: state.currentLocation.latlng, name: 'Current location', kind: 'current' });
  }
  for (const wp of state.waypoints) {
    stops.push({ latlng: wp.latlng, name: wp.name, kind: 'wp', id: wp.id });
  }
  if (state.roundTrip && stops.length >= 1) {
    const s = stops[0];
    stops.push({ latlng: s.latlng, name: s.name, kind: 'return' });
  }
  return stops;
}

/* ─── Waypoint CRUD ───────────────────────────────── */

function addWaypoint(latlng, name) {
  const id = state.nextId++;
  const number = state.waypoints.length + 1;
  const marker = createMarker(latlng, number);

  state.waypoints.push({ id, latlng, name: name || null, marker });

  if (!name) reverseGeocode(latlng, id);

  refresh();
}

function removeWaypoint(id) {
  const idx = state.waypoints.findIndex(w => w.id === id);
  if (idx === -1) return;
  map.removeLayer(state.waypoints[idx].marker);
  state.waypoints.splice(idx, 1);
  refresh();
}

function moveWaypoint(fromIdx, toIdx) {
  const [item] = state.waypoints.splice(fromIdx, 1);
  state.waypoints.splice(toIdx, 0, item);
  refresh();
}

function clearWaypoints() {
  state.waypoints.forEach(w => map.removeLayer(w.marker));
  state.waypoints = [];
  clearRoute();
  renderList();
  updateButtons();
  updateStats();
}

/* Recompute everything after a change to waypoints or options. */
function refresh() {
  updateMarkerStyles();
  renderList();
  updateRoute();
  updateButtons();
}

/* ─── Markers ─────────────────────────────────────── */

function createMarker(latlng, number) {
  const marker = L.marker(latlng, { icon: makeIcon(number, ''), draggable: false });
  marker.addTo(map);
  return marker;
}

function makeIcon(number, cls) {
  return L.divIcon({
    className: '',
    html: `<div class="wp-marker ${cls}">${number}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

/* Which visual role a given waypoint index plays. */
function waypointRole(idx) {
  const n = state.waypoints.length;
  if (n === 0) return '';
  const externalStart = !!(state.useCurrentStart && state.currentLocation);

  const isStart = !externalStart && idx === 0;
  if (isStart) return 'start';

  if (!state.roundTrip && idx === n - 1) return 'end';
  return '';
}

function updateMarkerStyles() {
  state.waypoints.forEach((wp, i) => wp.marker.setIcon(makeIcon(i + 1, waypointRole(i))));
}

/* ─── Live location marker ────────────────────────── */

function currentLocationIcon() {
  return L.divIcon({
    className: '',
    html: `<div class="current-dot"><div class="current-dot-pulse"></div><div class="current-dot-core"></div></div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

function setCurrentLocation(latlng) {
  state.currentLocation = { latlng };
  if (!state.currentMarker) {
    state.currentMarker = L.marker(latlng, {
      icon: currentLocationIcon(),
      zIndexOffset: 1000,
      interactive: false,
    }).addTo(map);
  } else {
    state.currentMarker.setLatLng(latlng);
  }
}

function removeCurrentLocationMarker() {
  if (state.currentMarker) {
    map.removeLayer(state.currentMarker);
    state.currentMarker = null;
  }
  state.currentLocation = null;
  state.lastRoutedLatLng = null;
}

/* ─── Route options: toggles ──────────────────────── */

toggleRoundTrip.addEventListener('change', () => {
  state.roundTrip = toggleRoundTrip.checked;
  refresh();
});

toggleCurrentStart.addEventListener('change', () => {
  if (toggleCurrentStart.checked) enableCurrentStart();
  else disableCurrentStart();
});

function enableCurrentStart() {
  if (!('geolocation' in navigator)) {
    alert('Location is not available on this device.');
    toggleCurrentStart.checked = false;
    return;
  }
  state.useCurrentStart = true;

  // One-shot acquire for a fast first fix, then watch for live updates.
  navigator.geolocation.getCurrentPosition(
    pos => {
      const latlng = L.latLng(pos.coords.latitude, pos.coords.longitude);
      setCurrentLocation(latlng);
      map.setView(latlng, Math.max(map.getZoom(), 14), { animate: true });
      refresh();
    },
    err => {
      alert('Could not get your location. Check browser permissions.');
      toggleCurrentStart.checked = false;
      state.useCurrentStart = false;
      refresh();
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 }
  );

  state.geoWatchId = navigator.geolocation.watchPosition(
    onLivePosition,
    () => { /* transient watch errors are ignored */ },
    { enableHighAccuracy: true, maximumAge: 3000 }
  );
}

function disableCurrentStart() {
  state.useCurrentStart = false;
  if (state.geoWatchId != null) {
    navigator.geolocation.clearWatch(state.geoWatchId);
    state.geoWatchId = null;
  }
  removeCurrentLocationMarker();
  refresh();
}

/* Live GPS update: move the marker immediately, but only re-route when
   we've moved a meaningful distance (keeps the routing server happy). */
function onLivePosition(pos) {
  const latlng = L.latLng(pos.coords.latitude, pos.coords.longitude);
  setCurrentLocation(latlng);
  renderList();

  const moved = state.lastRoutedLatLng
    ? state.lastRoutedLatLng.distanceTo(latlng)
    : Infinity;
  if (moved > 40) {
    state.lastRoutedLatLng = latlng;
    updateRoute();
  }
}

/* ─── Routing ─────────────────────────────────────── */

async function updateRoute() {
  const stops = effectiveStops();

  if (stops.length < 2) {
    clearRoute();
    updateStats();
    return;
  }

  if (state.routingController) state.routingController.abort();
  state.routingController = new AbortController();
  const signal = state.routingController.signal;

  showRoutingIndicator(true);

  const coordStr = stops.map(s => `${s.latlng.lng},${s.latlng.lat}`).join(';');

  try {
    const res = await fetch(
      `${CFG.router.baseUrl}/route/v1/${CFG.router.profile}/${coordStr}?overview=full&geometries=geojson`,
      { signal }
    );
    if (!res.ok) throw new Error('routing failed');
    const data = await res.json();

    if (signal.aborted) return;

    if (data.code === 'Ok' && data.routes?.[0]) {
      const route = data.routes[0];
      const latLngs = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
      drawRoute(latLngs, false);
      state.routeDistance = route.distance;
      state.routeDuration = route.duration;
      state.routeCoords   = latLngs;
    } else {
      drawFallbackRoute(stops);
    }
  } catch (e) {
    if (!signal.aborted) drawFallbackRoute(stops);
  } finally {
    if (!signal.aborted) {
      showRoutingIndicator(false);
      updateStats();
    }
  }
}

function drawRoute(latLngs, dashed) {
  clearRoute();
  state.routePolyline = L.polyline(latLngs, {
    color: '#0071e3',
    weight: dashed ? 3 : 5,
    opacity: dashed ? 0.5 : 0.75,
    dashArray: dashed ? '8 8' : null,
    lineCap: 'round',
    lineJoin: 'round',
  }).addTo(map);

  state.routePolyline.bringToBack();
}

function drawFallbackRoute(stops) {
  const latLngs = stops.map(s => [s.latlng.lat, s.latlng.lng]);
  drawRoute(latLngs, true);
  state.routeDistance = null;
  state.routeDuration = null;
  state.routeCoords   = latLngs;
}

function clearRoute() {
  if (state.routePolyline) {
    map.removeLayer(state.routePolyline);
    state.routePolyline = null;
  }
  state.routeDistance = null;
  state.routeDuration = null;
  state.routeCoords   = null;
}

/* ─── Geocoding ───────────────────────────────────── */
/* Note: we pass accept-language as a query param rather than a header —
   a custom header would trigger a CORS preflight that Nominatim rejects. */

async function reverseGeocode(latlng, id) {
  try {
    const res = await fetch(
      `${CFG.geocoder.baseUrl}/reverse?format=json&accept-language=${CFG.geocoder.language}&zoom=16&lat=${latlng.lat}&lon=${latlng.lng}`
    );
    const data = await res.json();
    const wp = state.waypoints.find(w => w.id === id);
    if (!wp) return;
    wp.name = extractName(data);
    renderList();
  } catch (_) { /* silently keep coords as name */ }
}

function extractName(data) {
  if (!data || data.error) return null;
  const a = data.address || {};
  return a.tourism || a.amenity || a.building || a.shop || a.leisure
    || a.road || a.hamlet || a.suburb || a.neighbourhood
    || a.village || a.town || a.city
    || data.display_name?.split(',')[0]
    || null;
}

/* ─── Search ──────────────────────────────────────── */

function placeName(r) {
  const a = r.address || {};
  return a.tourism || a.amenity || a.building || a.shop || a.leisure
    || a.road || a.hamlet || a.suburb || a.neighbourhood
    || a.village || a.town || a.city
    || r.display_name.split(',')[0];
}

function placeSub(r) {
  const parts = r.display_name.split(',').map(s => s.trim());
  // Drop the first part if it's already the title, then show up to 3 more.
  return parts.slice(1, 4).join(', ');
}

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  searchClear.classList.toggle('visible', q.length > 0);
  clearTimeout(state.searchTimer);
  if (q.length < 2) { hideSearchResults(); return; }
  showSearchLoading();
  state.searchTimer = setTimeout(() => doSearch(q), 350);
});

searchInput.addEventListener('keydown', e => {
  const n = state.searchResults.length;
  if (e.key === 'ArrowDown' && n) {
    e.preventDefault();
    state.searchSel = (state.searchSel + 1) % n;
    highlightResult();
  } else if (e.key === 'ArrowUp' && n) {
    e.preventDefault();
    state.searchSel = (state.searchSel - 1 + n) % n;
    highlightResult();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    clearTimeout(state.searchTimer);
    if (n) chooseResult(state.searchSel >= 0 ? state.searchSel : 0);
    else if (searchInput.value.trim().length >= 2) doSearch(searchInput.value.trim());
  } else if (e.key === 'Escape') {
    clearSearchInput();
    map.getContainer().focus();
  }
});

searchClear.addEventListener('click', clearSearchInput);

function clearSearchInput() {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  hideSearchResults();
}

async function doSearch(query) {
  const token = ++state.searchToken;

  // Bias results toward what the user is currently looking at.
  const b = map.getBounds();
  const viewbox = [b.getWest(), b.getNorth(), b.getEast(), b.getSouth()]
    .map(n => n.toFixed(5)).join(',');

  try {
    const res = await fetch(
      `${CFG.geocoder.baseUrl}/search?format=jsonv2&accept-language=${CFG.geocoder.language}&addressdetails=1&limit=8` +
      `&viewbox=${viewbox}&q=${encodeURIComponent(query)}`
    );
    const results = await res.json();
    if (token !== state.searchToken) return; // a newer query superseded this one
    showSearchResults(results, query);
  } catch (_) {
    if (token === state.searchToken) showSearchError();
  }
}

function showSearchLoading() {
  searchResults.innerHTML = `
    <div class="search-msg"><div class="spinner"></div><span>Searching…</span></div>`;
  searchResults.classList.add('visible');
}

function showSearchError() {
  searchResults.innerHTML = `<div class="search-msg">Search failed — check your connection.</div>`;
  searchResults.classList.add('visible');
}

function showSearchResults(results, query) {
  state.searchResults = results;
  state.searchSel = -1;

  if (!results.length) {
    searchResults.innerHTML = `<div class="search-msg">No results for “${escHtml(query)}”</div>`;
    searchResults.classList.add('visible');
    return;
  }

  searchResults.innerHTML = results.map((r, i) => {
    const sub = placeSub(r);
    return `
      <div class="search-result" data-idx="${i}">
        <div class="result-pin">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/>
          </svg>
        </div>
        <div class="result-text">
          <div class="result-name">${escHtml(placeName(r))}</div>
          ${sub ? `<div class="result-sub">${escHtml(sub)}</div>` : ''}
        </div>
      </div>`;
  }).join('');
  searchResults.classList.add('visible');

  searchResults.querySelectorAll('.search-result[data-idx]').forEach((el, i) => {
    el.addEventListener('click', () => chooseResult(i));
    el.addEventListener('mousemove', () => {
      if (state.searchSel !== i) { state.searchSel = i; highlightResult(); }
    });
  });
}

function highlightResult() {
  searchResults.querySelectorAll('.search-result').forEach((el, i) => {
    el.classList.toggle('selected', i === state.searchSel);
  });
  const sel = searchResults.querySelector('.search-result.selected');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
}

function chooseResult(i) {
  const r = state.searchResults[i];
  if (!r) return;
  const latlng = L.latLng(parseFloat(r.lat), parseFloat(r.lon));
  addWaypoint(latlng, placeName(r));
  map.setView(latlng, Math.max(map.getZoom(), 14), { animate: true });
  clearSearchInput();
}

function hideSearchResults() {
  searchResults.classList.remove('visible');
  searchResults.innerHTML = '';
  state.searchResults = [];
  state.searchSel = -1;
}

document.addEventListener('click', e => {
  if (!e.target.closest('#search-container')) hideSearchResults();
});

/* ─── Render list ─────────────────────────────────── */

const ICON_LOCATION = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/></svg>`;
const ICON_RETURN   = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 5 5v0a5 5 0 0 1-5 5H9"/></svg>`;

function connector() {
  const c = document.createElement('div');
  c.className = 'wp-connector';
  return c;
}

function staticRow(badgeHtml, badgeCls, title, sub, live) {
  const row = document.createElement('div');
  row.className = 'wp-item static';
  row.innerHTML = `
    <div class="wp-badge glyph ${badgeCls}">${badgeHtml}</div>
    <div class="wp-info">
      <div class="wp-name">${escHtml(title)}${live ? '<span class="live-dot"></span>' : ''}</div>
      ${sub ? `<div class="wp-coords">${escHtml(sub)}</div>` : ''}
    </div>`;
  return row;
}

function renderList() {
  const hasCurrent = state.useCurrentStart && state.currentLocation;

  if (!state.waypoints.length && !hasCurrent) {
    waypointList.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 12h4l3 8 4-16 3 8h4"/>
        </svg>
        <p>Tap the map or search to add waypoints to your route.</p>
      </div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  let firstRow = true;

  // Live start row
  if (hasCurrent) {
    const c = state.currentLocation.latlng;
    frag.appendChild(staticRow(
      ICON_LOCATION, 'start',
      'Current location',
      `${c.lat.toFixed(4)}°, ${c.lng.toFixed(4)}°`,
      true
    ));
    firstRow = false;
  }

  // Waypoint rows (draggable)
  state.waypoints.forEach((wp, idx) => {
    if (!firstRow) frag.appendChild(connector());
    firstRow = false;
    frag.appendChild(waypointRow(wp, idx));
  });

  // Return-to-start row
  if (state.roundTrip) {
    const startStop = effectiveStops()[0];
    if (startStop) {
      frag.appendChild(connector());
      frag.appendChild(staticRow(
        ICON_RETURN, 'end',
        'Return to start',
        startStop.name || 'Back to the beginning',
        false
      ));
    }
  }

  waypointList.innerHTML = '';
  waypointList.appendChild(frag);
}

function waypointRow(wp, idx) {
  const item = document.createElement('div');
  item.className = 'wp-item';
  item.dataset.id = String(wp.id);
  item.draggable = true;

  const displayName = wp.name || `${wp.latlng.lat.toFixed(5)}, ${wp.latlng.lng.toFixed(5)}`;
  const nameLoading = !wp.name;

  item.innerHTML = `
    <div class="drag-handle" title="Drag to reorder">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <line x1="9" y1="6"  x2="15" y2="6"/>
        <line x1="9" y1="12" x2="15" y2="12"/>
        <line x1="9" y1="18" x2="15" y2="18"/>
      </svg>
    </div>
    <div class="wp-badge ${waypointRole(idx)}">${idx + 1}</div>
    <div class="wp-info">
      <div class="wp-name ${nameLoading ? 'loading' : ''}">${escHtml(displayName)}</div>
      <div class="wp-coords">${wp.latlng.lat.toFixed(4)}°, ${wp.latlng.lng.toFixed(4)}°</div>
    </div>
    <button class="wp-remove" aria-label="Remove waypoint">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
        <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
      </svg>
    </button>`;

  item.addEventListener('click', e => {
    if (e.target.closest('.wp-remove') || e.target.closest('.drag-handle')) return;
    map.setView(wp.latlng, Math.max(map.getZoom(), 14), { animate: true });
    if (window.innerWidth < 768) togglePanel(false);
  });

  item.querySelector('.wp-remove').addEventListener('click', () => removeWaypoint(wp.id));

  // Drag & drop
  item.addEventListener('dragstart', e => {
    state.dragFromIdx = idx;
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => item.classList.add('dragging'), 0);
  });
  item.addEventListener('dragend', () => {
    item.classList.remove('dragging');
    document.querySelectorAll('.wp-item.drag-over').forEach(el => el.classList.remove('drag-over'));
    state.dragFromIdx = null;
  });
  item.addEventListener('dragover', e => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (state.dragFromIdx !== idx) item.classList.add('drag-over');
  });
  item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
  item.addEventListener('drop', e => {
    e.preventDefault();
    item.classList.remove('drag-over');
    if (state.dragFromIdx !== null && state.dragFromIdx !== idx)
      moveWaypoint(state.dragFromIdx, idx);
  });

  return item;
}

/* ─── Stats & buttons ─────────────────────────────── */

function updateStats() {
  const n = state.waypoints.length;
  const stops = effectiveStops();

  if (stops.length === 0) {
    panelStats.textContent = 'Tap the map to add waypoints';
    return;
  }
  if (stops.length === 1) {
    panelStats.textContent = 'Add another point to create a route';
    return;
  }

  const parts = [`${n} ${n === 1 ? 'stop' : 'stops'}`];
  if (state.roundTrip) parts.push('loop');
  if (state.routeDistance != null) {
    parts.push(formatDist(state.routeDistance));
    if (state.routeDuration != null) parts.push(formatTime(state.routeDuration));
  }
  panelStats.textContent = parts.join(' · ');
}

/* How many stops can the optimizer actually reorder?
   Start and destination are always held fixed. */
function reorderableCount() {
  const externalStart = state.useCurrentStart && state.currentLocation;
  let count = state.waypoints.length;
  if (!externalStart) count -= 1;      // first waypoint is the fixed start
  if (!state.roundTrip) count -= 1;    // last waypoint is the fixed destination
  return count;
}

function updateButtons() {
  const stops = effectiveStops();
  exportMapsBtn.disabled = stops.length < 2;
  exportGpxBtn.disabled  = stops.length < 1;
  optimizeBtn.disabled   = reorderableCount() < 2;
  clearBtn.disabled      = state.waypoints.length < 1;
}

/* ─── Export ──────────────────────────────────────── */

exportMapsBtn.addEventListener('click', () => {
  const stops = effectiveStops();
  if (stops.length < 2) return;
  const fmt = ll => `${ll.lat},${ll.lng}`;
  const origin = fmt(stops[0].latlng);
  const dest   = fmt(stops[stops.length - 1].latlng);
  const mid    = stops.slice(1, -1).map(s => fmt(s.latlng)).join('|');
  let url = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=walking`;
  if (mid) url += `&waypoints=${encodeURIComponent(mid)}`;
  window.open(url, '_blank', 'noopener');
});

exportGpxBtn.addEventListener('click', () => {
  const stops = effectiveStops();
  if (!stops.length) return;

  const now = new Date().toISOString();
  const wpts = stops.map((s, i) =>
    `  <wpt lat="${s.latlng.lat}" lon="${s.latlng.lng}">\n    <name>${escXml(s.name || `Point ${i + 1}`)}</name>\n  </wpt>`
  ).join('\n');

  const trackCoords = state.routeCoords || stops.map(s => [s.latlng.lat, s.latlng.lng]);
  const trkpts = trackCoords.map(([lat, lng]) => `      <trkpt lat="${lat}" lon="${lng}"/>`).join('\n');

  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Route Planner" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Route</name><time>${now}</time></metadata>
  <trk>
    <name>Route</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
${wpts}
</gpx>`;

  downloadBlob(gpx, 'route.gpx', 'application/gpx+xml');
});

optimizeBtn.addEventListener('click', () => {
  if (reorderableCount() < 2) return;
  const optimized = optimizeWaypoints();
  state.waypoints.forEach(w => map.removeLayer(w.marker));
  state.waypoints = optimized.map((wp, i) => ({ ...wp, marker: createMarker(wp.latlng, i + 1) }));
  refresh();
});

clearBtn.addEventListener('click', () => {
  if (confirm('Clear all waypoints?')) clearWaypoints();
});

/* ─── Route optimization (nearest neighbour) ──────── */
/* Reorders only the interior stops. The start (live location or the
   first waypoint) and the destination (the start again for a loop, or
   the last waypoint otherwise) are always preserved. */

function optimizeWaypoints() {
  const wps = [...state.waypoints];
  const result = [];
  let seed;

  const externalStart = state.useCurrentStart && state.currentLocation;
  if (externalStart) {
    seed = state.currentLocation.latlng;      // start is the live location
  } else {
    result.push(wps.shift());                 // first waypoint stays first
    seed = result[0].latlng;
  }

  // Hold the destination fixed unless we're looping back to the start.
  let fixedEnd = null;
  if (!state.roundTrip && wps.length >= 1) fixedEnd = wps.pop();

  let cur = seed;
  while (wps.length) {
    let best = 0, bestDist = Infinity;
    wps.forEach((wp, i) => {
      const d = cur.distanceTo(wp.latlng);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    const [next] = wps.splice(best, 1);
    result.push(next);
    cur = next.latlng;
  }

  if (fixedEnd) result.push(fixedEnd);
  return result;
}

/* ─── Locate me (pan only) ────────────────────────── */

locateBtn.addEventListener('click', () => {
  locateBtn.classList.add('active');
  map.locate({ setView: true, maxZoom: 14 });
});
map.on('locationfound', () => locateBtn.classList.remove('active'));
map.on('locationerror', () => {
  locateBtn.classList.remove('active');
  alert('Location unavailable. Check browser permissions.');
});

/* ─── Map click ───────────────────────────────────── */

map.on('click', e => {
  addWaypoint(e.latlng, null);
  if (window.innerWidth < 768 && !panel.classList.contains('open'))
    togglePanel(true);
});

/* ─── Mobile panel toggle ─────────────────────────── */

function togglePanel(open) {
  panel.classList.toggle('open', open ?? !panel.classList.contains('open'));
}

panelHandle.addEventListener('click', () => togglePanel());
panelHeader.addEventListener('click', e => {
  if (e.target.closest('button')) return;
  if (window.innerWidth < 768) togglePanel();
});

/* ─── Helpers ─────────────────────────────────────── */

function showRoutingIndicator(show) {
  routingIndicator.classList.toggle('visible', show);
}

function formatDist(m) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function formatTime(s) {
  if (s < 60) return '< 1 min walk';
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m walk` : `${m} min walk`;
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escXml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ─── Init ────────────────────────────────────────── */

updateButtons();
renderList();
