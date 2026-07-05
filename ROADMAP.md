# Route Planner — Roadmap

## Shipped
- Click-to-add and search-to-add waypoints (OpenStreetMap / Nominatim)
- Road/trail-snapped routing (OSRM foot profile) with straight-line fallback
- Drag-to-reorder waypoints, live distance & walking-time stats
- **Start at my location** — use live GPS as the first point
- **Return to start** — close the route into a loop
- Route optimization (nearest-neighbour) that keeps the start and destination fixed
- Export: Open in Google Maps · Download GPX (AllTrails, Garmin, etc.)
- Responsive desktop sidebar / mobile bottom-sheet UI

## Planned

### In-app turn-by-turn navigation  ⭐ priority
Google Maps' multi-point routing is clunky to follow live. Build navigation
directly into the app so a planned route can be walked without leaving it.
- Follow the user's live GPS position along the snapped route
- Step-by-step directions (OSRM already returns `steps`; request `steps=true`)
- "Next turn" banner + distance-to-next-maneuver, off-route detection & reroute
- Keep-screen-awake (Wake Lock API) and large, glanceable mobile controls
- Voice prompts (Web Speech API) as a later enhancement

### Other
- **AllTrails export** — investigate a compatible import format (GPX is a start)
- **Session persistence** — optional localStorage save so a refresh keeps the route
- **Shareable links** — encode the route in the URL to share/reopen
- **Elevation profile** — surface climb/descent for hikes
- **Backend proxy (Option C)** — if usage grows, proxy geocoding/routing to add
  caching, rate-limit protection, and to move off the shared public servers
