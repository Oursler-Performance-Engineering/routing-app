/* ────────────────────────────────────────────────────────────────
   Route Planner — deployment configuration
   ────────────────────────────────────────────────────────────────
   Every external service the app talks to is defined here so you can
   point a deployment at your own infrastructure without touching the
   app logic. Anything you omit falls back to a sensible public default
   (see DEFAULT_CONFIG in js/app.js).

   The public defaults below are fine for personal / light use, but the
   Nominatim and OSRM demo servers are rate-limited and NOT intended for
   production or self-hosted deployments. For those, run your own (see
   DEPLOY.md → "Self-hosting the backends") and change the baseUrls here.

   Tip: baseUrl may be an absolute URL *or* a same-origin path such as
   "/nominatim". Serving the backends behind the same origin via a
   reverse proxy avoids browser CORS configuration entirely.
   ──────────────────────────────────────────────────────────────── */

window.ROUTE_APP_CONFIG = {

  // Initial map view: [latitude, longitude] and zoom level.
  map: {
    center: [39.5, -98.35],
    zoom: 4,
  },

  // Raster map tiles (any XYZ / Leaflet-compatible tile URL template).
  // Self-host with e.g. tileserver-gl (vector) or a raster tile server.
  tiles: {
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
    subdomains: 'abcd',
    maxZoom: 20,
  },

  // Geocoding: search + reverse-geocoding. Nominatim-compatible API.
  // Self-host with the mediagis/nominatim Docker image.
  //   e.g. baseUrl: 'https://nominatim.example.com'
  //   or   baseUrl: '/nominatim'   (same-origin reverse proxy)
  geocoder: {
    baseUrl: 'https://nominatim.openstreetmap.org',
    language: 'en',
  },

  // Routing / route-snapping. OSRM-compatible API.
  // Self-host with the osrm/osrm-backend Docker image. Note: with OSRM the
  // travel profile is fixed when the map data is built, so `profile` here
  // must match the profile your osrm-routed instance was compiled with.
  router: {
    baseUrl: 'https://router.project-osrm.org',
    profile: 'foot',
  },

};
