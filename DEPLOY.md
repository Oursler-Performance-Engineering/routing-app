# Deploying Route Planner

Route Planner is a **fully static site** — plain HTML, CSS, and JavaScript
with no build step and no server-side code. It runs anywhere that can serve
files. Copy these into the webroot and you're done:

```
index.html
css/
js/          (includes js/config.js — see "Configuration" below)
ROADMAP.md   (optional)
```

There is nothing to compile or install. The sections below cover the common
targets and, more importantly for self-hosted setups, how to point the app at
your own backend services.

---

## Configuration

All external endpoints live in [`js/config.js`](js/config.js) via
`window.ROUTE_APP_CONFIG`. Anything you omit falls back to a public default.
You can change the initial map view, the tile server, the geocoder, and the
router without touching the app logic:

```js
window.ROUTE_APP_CONFIG = {
  map:      { center: [39.5, -98.35], zoom: 4 },
  tiles:    { url: 'https://.../{z}/{x}/{y}.png', attribution: '…', subdomains: 'abcd', maxZoom: 20 },
  geocoder: { baseUrl: 'https://nominatim.example.com', language: 'en' },
  router:   { baseUrl: 'https://osrm.example.com', profile: 'foot' },
};
```

`baseUrl` may be an absolute URL **or** a same-origin path like `/nominatim`
(handy with the reverse-proxy pattern below).

---

## Hosting targets

### GitHub Pages
Settings → Pages → **Deploy from a branch** → `main` / `root`. If a deployment
gets stuck, the classic build can be re-triggered via the API
(`POST /repos/{owner}/{repo}/pages/builds`), or switch Source to
**GitHub Actions** for cancellable runs.

### GitLab Pages (gitlab.com or self-managed)
A ready-to-use [`.gitlab-ci.yml`](.gitlab-ci.yml) is included. It copies the
static files into `public/` and publishes them from the default branch. Works
identically on self-managed GitLab instances. Push the repo and the `pages`
job deploys automatically.

### Cloudflare Pages
- **Git integration:** connect the repo; set Build command *empty* and Build
  output directory `/`.
- **Direct upload (no Git host):** `npx wrangler pages deploy ./`

### Any web server (self-hosted)

**Caddy** — automatic HTTPS, whole config is:
```
route.example.com {
    root * /var/www/route-planner
    file_server
}
```

**nginx**:
```nginx
server {
    listen 80;
    server_name route.example.com;
    root /var/www/route-planner;
    index index.html;
}
```

Also works out of the box on Forgejo / Gitea / Codeberg Pages.

---

## Self-hosting the backends

The public defaults (CARTO tiles, `nominatim.openstreetmap.org`,
`router.project-osrm.org`) are fine for light personal use but are
**rate-limited and not intended for production**. For a real or self-hosted
deployment, run your own and update `js/config.js`.

| Service   | Self-host with            | Then set in config |
|-----------|---------------------------|--------------------|
| Tiles     | tileserver-gl / a raster tile server | `tiles.url` |
| Geocoding | `mediagis/nominatim` (Docker) | `geocoder.baseUrl` |
| Routing   | `osrm/osrm-backend` (Docker) | `router.baseUrl` |

**OSRM note:** the travel profile (foot / bike / car) is fixed when you build
the map data (`osrm-extract` with the matching `.lua` profile), so
`router.profile` in the config must match the profile your `osrm-routed`
instance was compiled with.

### CORS
The app calls these services from the browser, so a self-hosted geocoder/router
**must send CORS headers** (`Access-Control-Allow-Origin`). `osrm-routed` sends
`*` by default; Nominatim typically needs the header added at its reverse proxy.

To avoid browser CORS entirely, serve the backends on the **same origin** as the
site via a reverse proxy and use relative `baseUrl`s. Example with nginx:

```nginx
server {
    listen 80;
    server_name route.example.com;

    root /var/www/route-planner;
    index index.html;

    location /nominatim/ { proxy_pass http://127.0.0.1:8080/; }  # Nominatim
    location /osrm/      { proxy_pass http://127.0.0.1:5000/; }  # osrm-routed
}
```

```js
// js/config.js
geocoder: { baseUrl: '/nominatim', language: 'en' },
router:   { baseUrl: '/osrm', profile: 'foot' },
```
