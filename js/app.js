/* ─── State ──────────────────────────────────────── */

const state = {
  waypoints: [],       // [{id, latlng, name, marker}]
  nextId: 1,
  routePolyline: null,
  routeCoords: null,   // decoded [lat,lng] from OSRM (for GPX)
  routeDistance: null, // meters
  routeDuration: null, // seconds
  routingController: null,
  searchTimer: null,
  dragFromIdx: null,
};

/* ─── Map setup ───────────────────────────────────── */

const map = L.map('map', {
  center: [39.5, -98.35],
  zoom: 4,
  zoomControl: true,
  attributionControl: true,
});

L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
  subdomains: 'abcd',
  maxZoom: 20,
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

/* ─── Waypoint CRUD ───────────────────────────────── */

function addWaypoint(latlng, name) {
  const id = state.nextId++;
  const number = state.waypoints.length + 1;
  const marker = createMarker(latlng, number);

  state.waypoints.push({ id, latlng, name: name || null, marker });

  if (!name) reverseGeocode(latlng, id);

  updateMarkerStyles();
  renderList();
  updateRoute();
  updateButtons();
}

function removeWaypoint(id) {
  const idx = state.waypoints.findIndex(w => w.id === id);
  if (idx === -1) return;
  map.removeLayer(state.waypoints[idx].marker);
  state.waypoints.splice(idx, 1);
  updateMarkerStyles();
  renderList();
  updateRoute();
  updateButtons();
}

function moveWaypoint(fromIdx, toIdx) {
  const [item] = state.waypoints.splice(fromIdx, 1);
  state.waypoints.splice(toIdx, 0, item);
  updateMarkerStyles();
  renderList();
  updateRoute();
}

function clearWaypoints() {
  state.waypoints.forEach(w => map.removeLayer(w.marker));
  state.waypoints = [];
  clearRoute();
  renderList();
  updateButtons();
  updateStats();
}

/* ─── Markers ─────────────────────────────────────── */

function createMarker(latlng, number) {
  const icon = makeIcon(number, '');
  const marker = L.marker(latlng, { icon, draggable: false });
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

function updateMarkerStyles() {
  const n = state.waypoints.length;
  state.waypoints.forEach((wp, i) => {
    let cls = '';
    if (n > 1) {
      if (i === 0) cls = 'start';
      else if (i === n - 1) cls = 'end';
    }
    wp.marker.setIcon(makeIcon(i + 1, cls));
  });
}

/* ─── Routing ─────────────────────────────────────── */

async function updateRoute() {
  if (state.waypoints.length < 2) {
    clearRoute();
    updateStats();
    return;
  }

  if (state.routingController) state.routingController.abort();
  state.routingController = new AbortController();
  const signal = state.routingController.signal;

  showRoutingIndicator(true);

  const coordStr = state.waypoints
    .map(w => `${w.latlng.lng},${w.latlng.lat}`)
    .join(';');

  try {
    const res = await fetch(
      `https://router.project-osrm.org/route/v1/foot/${coordStr}?overview=full&geometries=geojson`,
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
      drawFallbackRoute();
    }
  } catch (e) {
    if (!signal.aborted) drawFallbackRoute();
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

  // Keep route below markers
  state.routePolyline.bringToBack();
}

function drawFallbackRoute() {
  const latLngs = state.waypoints.map(w => [w.latlng.lat, w.latlng.lng]);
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

async function reverseGeocode(latlng, id) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${latlng.lat}&lon=${latlng.lng}&zoom=16`,
      { headers: { 'Accept-Language': 'en' } }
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

searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  searchClear.classList.toggle('visible', q.length > 0);
  clearTimeout(state.searchTimer);
  if (q.length < 2) { hideSearchResults(); return; }
  state.searchTimer = setTimeout(() => doSearch(q), 400);
});

searchInput.addEventListener('keydown', e => {
  if (e.key === 'Escape') { clearSearchInput(); map.getContainer().focus(); }
});

searchClear.addEventListener('click', clearSearchInput);

function clearSearchInput() {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  hideSearchResults();
}

async function doSearch(query) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=6&addressdetails=1`,
      { headers: { 'Accept-Language': 'en' } }
    );
    const results = await res.json();
    showSearchResults(results, query);
  } catch (_) { hideSearchResults(); }
}

function showSearchResults(results, query) {
  if (!results.length) {
    searchResults.innerHTML = `
      <div class="search-result" style="cursor:default; color:var(--text-2); font-size:13px; justify-content:center; padding:14px;">
        No results for "${query}"
      </div>`;
    searchResults.classList.add('visible');
    return;
  }
  searchResults.innerHTML = results.map((r, i) => {
    const name = r.address?.tourism || r.address?.amenity || r.address?.building
      || r.address?.road || r.address?.hamlet || r.address?.village
      || r.address?.town || r.address?.city
      || r.display_name.split(',')[0];
    const parts = r.display_name.split(',');
    const sub = parts.slice(1, 3).join(',').trim();
    return `
      <div class="search-result" data-idx="${i}">
        <div class="result-pin">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z"/><circle cx="12" cy="10" r="3"/>
          </svg>
        </div>
        <div class="result-text">
          <div class="result-name">${escHtml(name)}</div>
          ${sub ? `<div class="result-sub">${escHtml(sub)}</div>` : ''}
        </div>
      </div>`;
  }).join('');
  searchResults.classList.add('visible');

  searchResults.querySelectorAll('.search-result[data-idx]').forEach((el, i) => {
    el.addEventListener('click', () => {
      const r = results[i];
      const latlng = L.latLng(parseFloat(r.lat), parseFloat(r.lon));
      const name = r.address?.tourism || r.address?.amenity || r.address?.building
        || r.address?.road || r.address?.hamlet || r.address?.village
        || r.address?.town || r.address?.city
        || r.display_name.split(',')[0];
      addWaypoint(latlng, name);
      map.setView(latlng, Math.max(map.getZoom(), 13), { animate: true });
      clearSearchInput();
    });
  });
}

function hideSearchResults() {
  searchResults.classList.remove('visible');
  searchResults.innerHTML = '';
}

document.addEventListener('click', e => {
  if (!e.target.closest('#search-container')) hideSearchResults();
});

/* ─── Render list ─────────────────────────────────── */

function renderList() {
  if (!state.waypoints.length) {
    waypointList.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 12h4l3 8 4-16 3 8h4"/>
        </svg>
        <p>Tap the map or search to add waypoints to your route.</p>
      </div>`;
    return;
  }

  const n = state.waypoints.length;
  const frag = document.createDocumentFragment();

  state.waypoints.forEach((wp, idx) => {
    // Connector line before each item (except first)
    if (idx > 0) {
      const conn = document.createElement('div');
      conn.className = 'wp-connector';
      frag.appendChild(conn);
    }

    const item = document.createElement('div');
    item.className = 'wp-item';
    item.dataset.id = String(wp.id);
    item.draggable = true;

    let badgeCls = '';
    if (n > 1) {
      if (idx === 0) badgeCls = 'start';
      else if (idx === n - 1) badgeCls = 'end';
    }

    const displayName = wp.name
      || `${wp.latlng.lat.toFixed(5)}, ${wp.latlng.lng.toFixed(5)}`;
    const nameLoading = !wp.name;

    item.innerHTML = `
      <div class="drag-handle" title="Drag to reorder">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <line x1="9" y1="6"  x2="15" y2="6"/>
          <line x1="9" y1="12" x2="15" y2="12"/>
          <line x1="9" y1="18" x2="15" y2="18"/>
        </svg>
      </div>
      <div class="wp-badge ${badgeCls}">${idx + 1}</div>
      <div class="wp-info">
        <div class="wp-name ${nameLoading ? 'loading' : ''}">${escHtml(displayName)}</div>
        <div class="wp-coords">${wp.latlng.lat.toFixed(4)}°, ${wp.latlng.lng.toFixed(4)}°</div>
      </div>
      <button class="wp-remove" aria-label="Remove waypoint">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
          <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
        </svg>
      </button>`;

    // Click to pan to point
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

    frag.appendChild(item);
  });

  waypointList.innerHTML = '';
  waypointList.appendChild(frag);
}

/* ─── Stats & buttons ─────────────────────────────── */

function updateStats() {
  const n = state.waypoints.length;
  if (n === 0) {
    panelStats.textContent = 'Tap the map to add waypoints';
    return;
  }
  if (n === 1) {
    panelStats.textContent = '1 waypoint — add more to create a route';
    return;
  }

  let parts = [`${n} waypoints`];
  if (state.routeDistance != null) {
    parts.push(formatDist(state.routeDistance));
    if (state.routeDuration != null) parts.push(formatTime(state.routeDuration));
  }
  panelStats.textContent = parts.join(' · ');
}

function updateButtons() {
  const has = state.waypoints.length >= 2;
  exportMapsBtn.disabled = !has;
  exportGpxBtn.disabled  = state.waypoints.length < 1;
  optimizeBtn.disabled   = state.waypoints.length < 3;
  clearBtn.disabled      = state.waypoints.length < 1;
}

/* ─── Export ──────────────────────────────────────── */

exportMapsBtn.addEventListener('click', () => {
  if (state.waypoints.length < 2) return;
  const wps = state.waypoints;
  const fmt = ll => `${ll.lat},${ll.lng}`;
  const origin = fmt(wps[0].latlng);
  const dest   = fmt(wps[wps.length - 1].latlng);
  const stops  = wps.slice(1, -1).map(w => fmt(w.latlng)).join('|');
  let url = `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}&travelmode=walking`;
  if (stops) url += `&waypoints=${encodeURIComponent(stops)}`;
  window.open(url, '_blank', 'noopener');
});

exportGpxBtn.addEventListener('click', () => {
  if (!state.waypoints.length) return;

  const now = new Date().toISOString();
  const wpts = state.waypoints.map((wp, i) =>
    `  <wpt lat="${wp.latlng.lat}" lon="${wp.latlng.lng}">\n    <name>${escXml(wp.name || `Point ${i + 1}`)}</name>\n  </wpt>`
  ).join('\n');

  const trackCoords = state.routeCoords || state.waypoints.map(w => [w.latlng.lat, w.latlng.lng]);
  const trkpts = trackCoords.map(([lat, lng]) =>
    `      <trkpt lat="${lat}" lon="${lng}"/>`
  ).join('\n');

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
  if (state.waypoints.length < 3) return;
  const optimized = nearestNeighbor(state.waypoints);
  // Remove and re-add markers in new order
  state.waypoints.forEach(w => map.removeLayer(w.marker));
  state.waypoints = optimized.map((wp, i) => {
    const marker = createMarker(wp.latlng, i + 1);
    return { ...wp, marker };
  });
  updateMarkerStyles();
  renderList();
  updateRoute();
});

clearBtn.addEventListener('click', () => {
  if (confirm('Clear all waypoints?')) clearWaypoints();
});

/* ─── Route optimization (nearest neighbour TSP) ──── */

function nearestNeighbor(waypoints) {
  const pool = [...waypoints];
  const route = [pool.shift()];
  while (pool.length) {
    const last = route[route.length - 1];
    let best = 0, bestDist = Infinity;
    pool.forEach((wp, i) => {
      const d = last.latlng.distanceTo(wp.latlng);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    route.push(pool.splice(best, 1)[0]);
  }
  return route;
}

/* ─── Locate me ───────────────────────────────────── */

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
