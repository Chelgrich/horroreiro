# Horroreiro Architecture Context

Last updated: 2026-11-19.

## Purpose

Horroreiro is a dark-mode horror movie catalog with user ratings, watchlists, reviews, comments, profile pages, notifications, manual similar movies, and person/director pages. Production is served from Yandex Cloud through API Gateway and a private Serverless Container, with Supabase as backend. The older Cloudflare Pages/Worker deployment should be kept temporarily as a rollback path after the migration.

## Read Order For New Work

1. `AGENTS.md`
2. `docs/CODEX_CONTEXT.md`
3. `docs/RECENT_CHANGES.md`
4. `docs/DATA_MODEL.md`
5. Exact source files for the requested feature.

## Local Workflow Traps

- PowerShell output can show UTF-8 Russian text from `app.js`/docs as mojibake even when the files are valid. Do not retype long Russian strings from garbled terminal output; use `node -e "fs.readFileSync(..., 'utf8')"` for exact text checks or move existing source blocks mechanically.
- If an `apply_patch` fails because copied PowerShell output contains mojibake, retry with small ASCII-anchored hunks or the real UTF-8 Russian text from the source instead of pasting garbled strings.
- When piping inline Node/JS diagnostics through PowerShell, keep regex/search literals ASCII-only where possible. Non-ASCII text inside here-strings can be mojibaked into `?` characters and even break regex syntax. For Russian UI assertions, prefer ASCII DOM selectors/classes or read exact UTF-8 text from files.
- Prefer `apply_patch` for edits. For long diagnostic snippets, keep shell commands small or split them into separate `multi_tool_use.parallel` calls instead of relying on large pasted multiline commands.
- Paths containing square brackets are globbed by PowerShell. Use `Get-Content -LiteralPath functions\app-assets\[version].js` and quote the path for Node checks, for example `node --check "functions/app-assets/[version].js"`.
- When interpolating a PowerShell variable immediately before a query string, wrap the variable name: use `"https://host/app-assets/${version}?file=app.js"`, not `"$version?file=app.js"`. Otherwise PowerShell treats `?file` as part of the variable name and sends a broken URL.
- The same PowerShell interpolation issue happens before colons and other punctuation in status strings. Use `"attempt ${i}: not yet"`, not `"attempt $i: not yet"`.
- PowerShell `ConvertFrom-Json` can pass a JSON array through the pipeline as one `System.Object[]`; a following `Sort-Object { [datetime]$_.created_at }` can then see all `created_at` values at once and fail. Normalize JSON arrays into a real list before sorting.
- Do not assume PowerShell 7 syntax in local shell commands. The desktop environment can reject null-conditional access such as `(Get-Command node)?.Source`; use explicit variable checks instead.
- Inline Node scripts piped through stdin run as CommonJS by default. If the script uses `require(...)` and needs `await`, wrap the code in an async IIFE instead of using top-level `await`, or Node 24 can throw `ERR_AMBIGUOUS_MODULE_SYNTAX`.
- Do not pass bare `*.js` path globs to `rg` in PowerShell. Use exact files or `rg "pattern" -g "*.js"` to avoid path syntax errors.
- When an `rg` pattern contains literal quotes or several `|` alternatives in PowerShell, prefer simple separate `rg` calls or a single-quoted pattern without backslash-escaped quotes. PowerShell does not treat `\"` as a string escape, so complex double-quoted regex commands can split into broken pipeline fragments.
- Do not chain PowerShell commands with `&&`; this shell can reject it as an invalid statement separator. Run `git add`, `git commit`, and similar steps as separate tool calls.
- When giving PowerShell commands for the user to run, avoid angle-bracket placeholders such as `<url>` or `<id>` because PowerShell treats `<` as redirection syntax. Prefer concrete known values or assign named variables with quoted values.
- Do not pipe arbitrary command output to `cat` in PowerShell as if it were Unix `cat`; `cat` is `Get-Content` and can reject pipeline objects. Use the command directly, `Out-String`, or `Select-Object`/`Set-Content` depending on the goal.
- When a browser-console command is needed for the user, prefer a compact single-line IIFE or clear snippet instructions; if clipboard/browser focus blocks access, switch to a textarea/manual-paste path instead of retrying the same command.
- In PowerShell, pass index ranges as expressions, for example `Select-Object -Index (204..304)`. Writing `-Index 204..304` is parsed as a plain string and fails.
- Local Happ/Xray can route all DNS through the `happ-xray` tunnel and poison `api.themoviedb.org` to `127.0.0.1` even when querying `1.1.1.1` or `8.8.8.8` directly. `tools/auto-related/http-client.mjs` has a targeted DNS-over-HTTPS fallback for TMDb provider requests; do not remove it as redundant unless local TMDb DNS is verified without Happ/Xray.

## Branches And Deploy

- Active working branch: `dev`.
- Production branch for `horroreiro.ru`: `main`.
- Normal release flow: changes are accumulated and pushed on `dev`; the user promotes them to `main`, then merges `main` back into `dev`. Production Yandex images must be built from the exact `main` commit after that promotion, not from an unmerged `dev` commit.
- Yandex production cutover completed on 2026-09-21. `horroreiro.ru` and `www.horroreiro.ru` should resolve to the Yandex production API Gateway; the production Serverless Container should stay private and callable only through the gateway service account.
- Portable hosting migration starts in `server/runtime.js`, not in host-specific config. The runtime reuses existing `functions/*` handlers behind a normal Node HTTP router and should stay free of Yandex/VPS/provider SDKs. Future Docker/Yandex/VPS adapters should wrap this runtime rather than duplicating route logic.
- `Dockerfile` is the first portable wrapper around `server/server.mjs`; keep container changes generic and provider-independent.
- The production container intentionally copies `tools/auto-related` because the protected admin auto-related endpoint imports the server-only provider/sync modules at runtime. `.dockerignore` should continue excluding other local `tools/*` scripts from the image.
- `tools/deployed-runtime-smoke.mjs` is the provider-neutral external smoke for deployed staging/production URLs. Use `npm run smoke:deployed -- --base-url <url> --expected-version <APP_BUILD_VERSION>` after a host is reachable.
- `tools/container-release-preflight.mjs` is the provider-neutral preflight for a container release candidate. Use it before building/pushing a Yandex Serverless Container image.
- `tools/deploy-production.ps1` is the one-command production release script. It promotes `dev` into `main`, builds and pushes the exact `main` Docker image, deploys a new Yandex production Serverless Container revision, retries deployed smoke checks, and merges `main` back into `dev`.
- The revision deploy call captures all CLI streams because `yc` returns environment secrets. Only generic status/exit-code output may escape; `tools/deploy-production-smoke.ps1` covers this with fake secrets, including native stderr, before image builds.
- Production deploy secrets can be stored locally in ignored `deploy/yandex/production.env.local`. For auto-related sync the release script reads `TMDB_READ_ACCESS_TOKEN` and `TRAKT_API_KEY` from deploy settings or carries them over from the previous Yandex revision. Commit only `deploy/yandex/production.env.local.example` with empty values.
- Read `docs/DEPLOYMENT_INVENTORY.md` before adding staging, DNS, object-storage, Docker hosting, or provider-specific deployment files. It is the provider-neutral checklist for env vars, routes, assets, DNS/TLS, observability, and parity checks.
- Read `docs/YANDEX_STAGING_PLAN.md` before creating Yandex API Gateway, Serverless Container, Object Storage, Cloud DNS, Certificate Manager, or Container Registry artifacts. The first Yandex staging should route through the single portable container; split `/app-assets/*` to Object Storage only after the current query-string asset contract is explicitly tested.
- Read `docs/YANDEX_CONTAINER_RELEASE.md` before building, tagging, pushing, or configuring the first Yandex Serverless Container revision.
- Read `docs/YANDEX_PRODUCTION_CUTOVER.md` before changing production DNS, creating production Yandex resources, or moving `horroreiro.ru` traffic away from Cloudflare.
- Core app assets use `/app-assets/<commit>?file=...`. Matching-build scripts and stylesheets are saved by the browser and revalidated with a content-derived ETag. A request for a different build keeps the existing `no-store` fallback so its response cannot populate the wrong cache key.
- If the user reports a production-only issue, verify:
  - `https://horroreiro.ru/env`
  - whether prod `APP_BUILD_VERSION` matches the intended commit;
  - whether assets load through `/app-assets/<commit>?file=...`;
  - whether `main` has the fix, not only `dev`.

## Runtime Bootstrap

Injected domain callbacks in controller/action contexts are required operations. Do not add no-op writes, fake empty reads, zero-rating getters or identity HTML escaping as defaults to hide missing app wiring. Keep genuine platform/configuration defaults and optional diagnostic hooks separate. Movie user-state mutations require their request Set, write adapter, snapshot sync and rerender; only feedback/error hooks and optional scroll behavior may be absent. Startup requires both SharedLayout and HorroreiroPageRuntime; a legacy initializer must not conceal a missing runtime.

Page HTML is static shell plus shared scripts:

- `boot-loader.js`
  - starts the stylesheet bundle as soon as the HTML's `app-build-version` hint is available. `/env` loads in parallel. The same-build stylesheet cache can reveal the page immediately and avoid downloading the bundle again. If `/env` selects a different build, startup waits for that build's CSS and ignores responses from the superseded stylesheet request;
  - selects one configuration per document in `window.__APP_ENV__` for runtime and warm-start validation. `__APP_CONFIG_READY__` resolves when that configuration is selected, while `__ENV_READY__` also waits for CSS. A hosted `/env` timeout or network failure uses the document build hint or saved build marker with fallback credentials. A late response cannot change the selection in that document;
  - starts the public identity and activity preview reads on a cold hosted guest profile using the ID above the boot script. The page runtime reuses those same requests. If the tab has a candidate profile snapshot, wait for the warm-start decision before reading;
  - loads versioned `styles.css`;
  - loads page-specific CSS such as `catalog-page.css`, `movie-page.css`, shared `secondary-pages.css`, and secondary page-only CSS before app startup when the current shell needs it;
  - caches successfully loaded same-build page stylesheet bundles in `sessionStorage` and injects that cached CSS on later same-tab warm returns so restored catalog/movie DOM can become visible before live CSS requests finish;
  - retries failed stylesheet links once with a cache-busting query and, when a complete same-build stylesheet cache is already applied, does not block app startup on a transient live stylesheet failure;
  - marks `app-styles-ready` or `app-load-failed`.
- `catalog-warm-start.js`
  - is loaded only by `index.html`, before Supabase and the main app loader;
  - restores a saved catalog DOM snapshot during same-tab returns when the snapshot matches version, build, user, and local data mutation stamp;
  - restores the catalog section header, result count, quick presets, active chips, pagination, and movie grid as one stable warm view;
  - keeps the restored catalog hidden until styles are ready, so users do not see partial static HTML, native controls, or lone toolbar elements.
- `movie-warm-start.js`
  - is loaded only by `movie.html`, before Supabase and the main app loader;
  - picks the first detail poster from public image URLs in server HTML using a locally saved preference for the matching viewer. It waits for the restored profile when the preference is unknown and reveals the selected image after decoding;
  - restores a saved movie detail DOM snapshot before the full app starts when the snapshot matches the current route, build, age limit, and per-movie dependency stamp;
  - saved movie DOM snapshots replace dynamic user/social/similar areas with loading states. At the saved viewport width, the social placeholders preserve the measured review and comment heights. The social module restores the matching session data with the initial interactive view.
- `page-warm-start.js`
  - is loaded by secondary HTML shells (`user.html`, `following.html`, `notifications.html`, `editor.html`, `name.html`, `directors.html`, `companies.html`, `company.html`) before Supabase and the main app loader;
  - restores sanitized secondary page DOM snapshots keyed by page route, build, user id, global data mutation stamp, and local dependency stamps;
  - is the default warm-return mechanism for future non-catalog/non-movie pages unless a page has a stronger custom warm-start reason.
- `app-script-loader.js`
  - waits for `window.__ENV_READY__`;
  - reuses the parser-discovered script preloads emitted by `addAppBuildHint` with the HTML build hint. Missing or superseded app and SDK URLs are preloaded by the loader. The hosted notification and profile shells also preload their versioned page modules for the later imports. Hosted profiles preload the shared layout and runtime scripts from HTML while CSS is loading and mount the interface after styles are ready;
  - starts the anonymous first-page RPC on a hosted default catalog without a same-tab snapshot as soon as configuration is ready, in parallel with CSS. The runtime receives that same request after styles are ready;
  - loads `shared-layout.js`;
  - mounts shared header, auth modal, display-name modal, footer;
  - loads `custom-select.js` upfront only for the catalog page;
  - loads `app-page-runtime.js`;
  - loads the pinned, self-hosted Supabase browser SDK (`assets/vendor/supabase-2.119.0.js`) before `app.js`; HTML shells must not add a blocking third-party SDK script;
  - loads `app.js`;
  - starts the page runtime and then marks `app-ready`.
- `app-page-runtime.js`
  - dispatches by `document.body.dataset.appPage`;
  - calls `initSharedApp()` first;
  - marks `html.app-shared-ui-ready` after shared app/UI setup succeeds;
  - then calls the page initializer;
  - lets page modules defer `app-ready` through `onShellReady` when a page needs to restore a warm view before the static shell is revealed. The catalog and movie detail pages use this so fast returns do not expose an intermediate empty shell.

Startup shell visibility rule:

- Shared startup records a confirmed build marker on a first visit without reloading. A confirmed different build marker still triggers the cache reset and one reload after the new marker is saved. A hosted fallback cannot write the marker or reset caches.
- HTML shells hide `.page` and `#sharedFooterMount` with `display: none` until their readiness boundary. Some form-control rules intentionally set descendant `select` elements back to `visibility: visible`.
- All page shells reveal styled skeletons or validated warm content at `app-styles-ready`, before the full runtime starts. They reserve shared-header space and show startup failures inline. Movie SEO fallback injection leaves the interactive page's initial skeleton intact.
- While `app-page-warm-started` is hydrating, secondary page controllers must not replace the restored DOM with their initial loading state. `app.js` exposes `hasWarmStartedPageDom` to those controllers as a one-init-cycle flag; after page init completes, loading states work normally again. Each secondary shell supplies a structured `.secondary-page-skeleton` sibling before its content mount. Its visibility follows the mount's direct `.page-content-skeleton` loading marker. Snapshots omit the decorative sibling and `page-warm-start.js` reattaches it from the fresh shell.
- Warm-start redisplay rules should match the final page scrollbar policy (`overflow-y: scroll`) so a restored shell does not shift when `app-ready` lands.
- Catalog boot failures show an inline message and hide the pending skeletons. A validated same-viewer DOM snapshot stays visible even when the data snapshot needs a reload. The list refresh updates matching cards in place, keeping the link panel mounted and reconciling external links by provider. A changed poster replaces its mounted preview after decoding.
- The boot loader may set `app-styles-ready` from a same-build cached stylesheet bundle before `/env` and live CSS complete. On HTTP(S), each fresh stylesheet response supplies both the ordered inline styles and the warm-start cache. Versioned asset routes and cache headers still control network freshness. Files opened directly on disk use native stylesheet links. Startup stylesheet source files must use absolute or root-relative URLs (or data URLs) and avoid imports. If live CSS fails while a complete cached bundle is already applied, continue startup using that bundle.
- Warm-start scripts must bind the shared early scroll-intent tracker before revealing/restoring a page. After a restored page is visible, full hydration must not force an old saved scroll position over a user who already started scrolling; preserve the live position instead.
- Future app pages with their own HTML shell must either use the shared `page-warm-start.js` contract or explicitly document why they need a page-specific warm-start script. Do not introduce a new shell that exposes static HTML or waits for full data reload when a valid same-tab DOM snapshot can be restored.

Production asset URL strategy:

- `client-assets.js` owns the explicit JS/CSS/HTML inventory. The portable runtime, versioned asset route, size report and smoke inventories import it. Register new client files there, then run `node tools/sync-client-headers.mjs` to refresh the generated `_headers` section; normal smoke rejects drift and undeclared lazy-loader references. Keep private/server files outside this inventory. Page startup size profiles still describe which published files actually load on each page.

- `functions/_seo-utils.js` shares public SEO reads across movie HTML, social images, and public director, company and profile HTML in a bounded per-process cache (100 entries, 60 seconds). Concurrent reads of the same query share one promise; projects and anon keys are isolated. Missing rows and errors are not retained. Changes can take up to one minute to appear here; client detail/user-state queries remain live. This cache does not change the HTML/asset response contract.
- The Supabase proxy keeps up to 32 anonymous catalog page snapshots per process. Every read checks its movie and rating versions with Supabase before reuse. The proxy restores the full response for new browsers, and returning browsers with their own snapshot receive only changed data or confirmation.
- Portable social image rendering accepts only this project's public Storage poster URLs, rejects redirects, bounds downloads to 8 MiB/five seconds, and limits decoding to 8 million pixels. Rejected inputs use `/og-preview.jpg`; details are in `docs/SERVER_RUNTIME.md`.

- Core JS/CSS and lazy feature modules use `/app-assets/<APP_BUILD_VERSION>?file=<asset>`.
- The first document opened after a release initializes the new runtime directly. It records the confirmed build in local storage and leaves each versioned cache to validate its own entries. App settings, scroll state and authentication data survive the release transition.
- `functions/app-assets/[version].js` uses the shared versioned inventory. Current-build JS and CSS use `private, no-cache` and a weak SHA-256 ETag so the browser can revalidate across gateway compression. Responses under a mismatched build URL use `no-store`.
- `_headers` sets core app assets to `public, max-age=0, must-revalidate`.
- Do not reintroduce long-lived immutable caching on `app.js`, `styles.css`, `catalog-page.css`, `movie-page.css`, `secondary-pages.css`, secondary page-only CSS, `shared-layout.js`, `app-page-runtime.js`, `custom-select.js`, warm-start scripts, lazy feature modules, or `assets/directors-admin-app.js`.
- The vendored Supabase SDK is the exception: its filename contains the upstream version, its bytes are checksum-verified, and it is immutable. Never overwrite it with a different version under the same filename.
- Deployed browser Supabase REST/Auth calls use `global.fetch` in `createClient` to reach `/supabase/rest/v1/*` and `/supabase/auth/v1/*` on the site. The fixed upstream retains the original publishable key and user bearer token; no service role is added. The original client URL stays unchanged, preserving session storage keys and generated Storage URLs. File/localhost previews retain direct API requests. Storage and Realtime remain direct; do not claim this proxy removes every external resource dependency.

## Pages

HTML shells:

- `index.html`: catalog, `data-app-page="catalog"`.
- `movie.html`: movie detail, `data-app-page="movie"`.
- `user.html`: profile page, `data-app-page="user"`.
- `following.html`: followed profiles/settings, `data-app-page="following"`.
- `notifications.html`: notification settings/feed, `data-app-page="notifications"`.
- `editor.html`: admin editor center, `data-app-page="editor"`.
- `name.html`: person/director detail, `data-app-page="director"`.
- `directors.html`: admin people/directors list, `data-app-page="directors"`.
- `companies.html`: admin company list for one company role, `data-app-page="company-admin"`.
- `company.html`: public company detail, `data-app-page="company"`.

Cloudflare Functions route extensionless/detail paths to these shells:

- `/`, `/index.html`
- `/movie/*`, `/movie.html`
- `/user/*`, `/user.html`
- `/following`, `/following.html`
- `/notifications`, `/notifications.html`
- `/editor`, `/editor.html`
- `/directors`, `/directors.html`
- `/name/*`, `/name.html`
- `/production`, `/production.html`
- `/distributors`, `/distributors.html`
- `/russian-distributors`, `/russian-distributors.html`
- `/company/*`, `/company.html`
- `/og/movie/*`
- `/preview-test/*`
- `/robots.txt`
- `/sitemap.xml`

All HTML-like app shell responses should be no-store.

## Portable Server Runtime

`server/runtime.js` is the provider-independent HTTP runtime for migration work:

- maps the same public routes as the Cloudflare Pages Functions setup;
- provides a Cloudflare-compatible context to existing `functions/*` handlers;
- implements `env.ASSETS.fetch` through local file reads;
- serves only the explicit client inventory from `client-assets.js` plus media/license paths listed in the runtime; private files and symlink/junction aliases return 404;
- bounds non-GET/HEAD bodies to 64 KiB before routing; the Node adapter returns 413 and closes oversized requests. Storage uploads bypass this adapter;
- is started locally by `server/server.mjs`, wrapped by `Dockerfile`, and checked by `tools/portable-runtime-smoke.mjs` plus optional `tools/docker-runtime-smoke.mjs`.
- can be checked from the outside after deployment with `tools/deployed-runtime-smoke.mjs`.
- release candidates can be statically preflighted with `tools/container-release-preflight.mjs`.

Read `docs/SERVER_RUNTIME.md` before changing portable routing, Docker migration, or host adapters. Read `docs/DEPLOYMENT_INVENTORY.md` before planning or implementing a target-host deployment. Read `docs/YANDEX_STAGING_PLAN.md` and `docs/YANDEX_CONTAINER_RELEASE.md` before any Yandex-specific staging or cutover work.

## Client Ownership

Complete catalog/profile/import reads reuse `fetchAllSupabaseRows` and its `{data,error}` adapter `fetchAllSupabaseRowsResult`, also injected into `user-page.js`. Callers supply a unique parent-row ordering key. Unbounded ID GET filters in movie, poster, profile, follow and social reads use at most 100 UUIDs per request to fit the gateway. Likes also paginate inside each ID batch. Notification enrichment gets at most 80 IDs of each kind from its source page, and catalog link hydration reads at most one 40-card page. Results enter state/caches only after all pages/batches succeed. Personal collection loaders retain their captured user ID throughout paging and check it before updating state.

`app.js` is still the main application file. It owns:

- Supabase client setup;
- auth state and current role/profile state assignment;
- session-memory public profile and movie-by-id row caches for repeated profile, notification, and rail lookups;
- catalog state, filters, presets, and DOM/render bridges for URL state and pagination;
- movie modal add/edit bridge and Supabase writes;
- movie detail Supabase payload fetchers, cache/state bridges, and callbacks into lazy detail modules;
- ratings/watchlist data, request state, Supabase write callbacks, and catalog/detail rerender bridges;
- notifications unread badge and shared notification availability;
- shared user profile state, settings UI bridges, follow UI controls, and reusable profile movie rails;
- local page dependency stamps in `localStorage`, used to invalidate cached secondary page data for a changed movie without bumping the global catalog mutation stamp;
- shared movie poster display preference state and UI refresh bridges, including the profile-level "Русские постеры" mode that treats the second uploaded poster as primary when available;
- company helpers and movie-company sync bridges for production, distribution, and Russian distribution pages;
- bridging legacy app data into the `/directors` Preact island.
- sanitized secondary page DOM snapshot persistence for `/user/*`, `/following`, `/notifications`, `/editor`, `/name/*`, `/directors`, `/production`, `/distributors`, `/russian-distributors`, and `/company/*`, including `pagehide` persistence for browser Back/Forward returns.

`shared-layout.js` owns reusable DOM shells:

- header/account menu;
- auth modal;
- display/profile settings modal;
- movie add/edit modal structure;
- footer.

`styles.css` owns the global design system and shared page styles. Text and native form controls share `--font-body`, with Calibri followed by the system fallback. Shared header and footer wordmarks use responsive views of `icons/horroreiro-wordmark.svg`, built from Unbounded 600 outlines. The app does not request webfonts.

`catalog-page.css` owns catalog-only layout/control styles loaded by `boot-loader.js` only for `data-app-page="catalog"`: catalog toolbar/search/sort controls, quick presets, active filter chips, filter modal/range controls, catalog result header, pagination, month/list shell, catalog page-level CSS variables, and catalog SEO text. Shared movie card styling stays in `styles.css` because profile rails, person pages, similar movies, and catalog surfaces reuse card primitives.

`movie-page.css` owns movie detail-only styles and is loaded by `boot-loader.js` only for `data-app-page="movie"`.

`user-page.css` owns profile page-only layout styles loaded by `boot-loader.js` only for `data-app-page="user"`: profile hero, display-name/settings button, follow button, profile stats/rank medals, taste cards, profile sections, profile settings modal, profile avatar primitives, and the admin password panel. Shared back links and shared movie rail/card primitives stay in `styles.css` because secondary pages, notifications, and movie detail rails reuse them.

`movie-editor.css` owns shared movie add/edit modal-only styles: movie form grids, manual similar picker/chips, poster upload file input UI, and poster draft ordering controls. It is lazy-loaded by `app.js` before the movie editor modal opens, alongside `movie-editor.js`; do not move those rare admin/editor styles back into startup `styles.css`.

`secondary-pages.css` owns shared non-catalog/non-movie secondary page shell styles: content shells, loading/empty states, login buttons, and shared title scale rules.

Secondary page-only CSS is loaded by `boot-loader.js` only for the matching shell:

- `following-page.css`: `/following` profile grid, follow cards, and responsive layout.
- `notifications-page.css`: `/notifications` notification settings, feed cards, filters, digest rails, and responsive layout.
- `editor-page.css`: `/editor` admin completeness dashboard and auto-related diagnostics.
- `director-page.css`: `/name/*` public person/director page.
- `directors-admin-page.css`: `/directors` admin people list.
- `director-form.css`: shared person edit modal styles used by `/name/*` and `/directors`.
- `company-page.css`: `/production`, `/distributors`, `/russian-distributors` admin company list pages and `/company/*` public company detail pages.

`custom-select.js` owns custom select behavior used by catalog and movie modal selects. It is loaded upfront only for catalog pages; movie detail pages lazy-load it on demand before opening the movie add/edit modal.

`following-page.js` is lazy-loaded only for `/following` and owns followed profile rendering, follow notification toggles, unfollow actions, and that page's auth gate. `app.js` provides shared auth, profile, Supabase, and notification availability context to it.

`notifications-page.js` is lazy-loaded only for `/notifications` and owns notification settings/feed rendering, filters, read/dwell handling, clear-all, mark-all-read, and notification digest movie rails. Short-lived same-viewer snapshots and browser locks share settings, startup data, the index, overlapping card reads and public author rows missing from the tab's profile cache. Cards render before author reads finish and update only their reserved name and avatar slots. Confirmed settings changes use the same browser channel as unread badges. Each tab applies its filter and retains its own scroll position. `app.js` connects the header refresh tick to the mounted feed and keeps the shared unread count and availability state. The header controller renders the badges.

`user-page.js` is lazy-loaded only for `/user/*` and owns route parsing, public page data composition, rankings/taste stats, rendering, the displayed profile identity, follow request guards, tooltip state/events, own-profile title/settings visibility, and identity/avatar patches. Its shared load path rejects obsolete viewer/route/load completions before writing page caches or DOM. The page-data cache is keyed by profile handle, viewer id, poster preference, build version, global mutation stamp, and per-movie dependency stamps. Public identity indexes belong to `profile-data-actions.js`; followed-profile membership and writes belong to `profile-follow-actions.js`. `app.js` keeps auth's current role/profile, the settings patch/rerender bridge, shared rails, local dependency stamps, the activity-ranks fetch bridge, and admin password operations. Shared settings notify the loaded page controller of identity/avatar changes; the controller updates only the displayed own profile. Do not put page-local tooltip/request/display state back into `app.js` or restore its implicit global route helper dependency.

Profile ranking note:

- Public profile medallions load separately from activity cards and update their own DOM nodes. The profile data cache remains usable while medals load or their request fails. The local-only aggregate fallback is for development because RLS may hide peers' activity rows from the browser.
- The profile preview RPC returns up to ten activity rows per section and the compact movie data for those cards in one response. A separate SQL summary supplies exact totals, average rating, and favorite tags. It fills the statistic values and remaining-item links without rebuilding rails. Cached rails retain their per-movie dependencies, and cached taste summaries refresh after local catalog edits.
- The profile HTML includes a public ID and handle from its existing anonymous SEO lookup. On a cold guest load the script loader uses that hint to start the fresh public identity and activity reads while styles and interface code load. The profile controller consumes those reads only for the matching route and profile ID. The live identity decides which activity result can be rendered or stored.

`profile-utils.js` is loaded during shared app init and owns pure profile display helpers: display-name normalization/validation, public profile display name and handle, current-user public handle/display-name derivation, safe avatar URL parsing, user-page avatar HTML, and the `prefer_russian_posters` boolean check. It owns no profile caches. `app.js` keeps auth state and poster-preference dependent rerender bridges; settings UI belongs to its on-demand controller.

`profile-data-actions.js` is imported when profile Supabase reads are needed. Hosted profile HTML preloads that same versioned module alongside `user-page.js`. It owns optional-column fallback for `profiles`, current-user profile reads, and the shared public profile ID/handle caches with cached handle/batch lookups. Confirmed settings changes patch this owner synchronously after the auth profile load; older pending public reads preserve those patches while filling missing fields. `app.js` keeps current role/profile state assignment (guarded against viewer changes), UI reactions to missing optional columns, and page-specific rerender bridges.

`profile-settings-controller.js` is loaded only when an authenticated viewer opens profile settings. It owns settings DOM/events, form validation/focus, messages/busy flags, nickname/poster/password submission, avatar selection/crop/output and object URL cleanup. Account transitions close its UI, clear password fields, release old busy state and invalidate pending UI work. `app.js` supplies live user/profile reads and one captured-user patch operation for auth identity, public cache and dependent rerenders; shared body scroll locking queries the controller's open state. Do not restore app-level settings fields, submit handlers or crop state. The optional poster-column availability flag stays with the shared profile-read capability bridge.

`profile-settings-actions.js` owns Supabase/Auth/Storage writes for display-name availability/saving, poster preferences, password verification/update, avatar upload/delete, and `profiles.avatar_url`. Write methods require the captured user ID to match the active viewer; nickname saving repeats that check between availability, Auth and profile operations. The UI controller delegates these writes and never uses the Supabase client directly. Ambiguous avatar profile-write failures retain uploaded files; old avatar removal follows confirmed replacement/clear only.

`profile-follow-actions.js` is lazy-loaded by the following and user pages for reads and mutations. Once the viewer is restored, `/following` starts an ordered list read that embeds public profile fields and per-follow preferences; the viewer profile can finish separately. `user-page.js` checks one relationship for the viewed profile and renders the result independently of the activity data. Other pages load neither. `profile-follow-actions.js` owns current-viewer follow statuses and `setProfileFollowing`. Account transitions reset the statuses, reads cannot undo a confirmed write, and failed checks preserve known status. Page modules keep auth gates, pending state, and feedback.

`letterboxd-import.js` is lazy-loaded only when importing Letterboxd ratings.

`catalog-cards.js` is lazy-loaded on catalog, company and person/director pages. The shared movie card loader waits for the search module needed by the render context and text highlighting. The card controller owns catalog movie card DOM/HTML rendering: rating summary, current-user rating controls, poster/watchlist/watched overlay HTML, highlighted title/meta fields, profile-rating badges, and admin card action buttons. `app.js` keeps catalog data/state, skeleton/empty-state rendering, external-link precomputed metadata, poster image transform helpers, event handlers, and card rerender/DOM replacement bridges.

`catalog-render.js` is lazy-loaded only on catalog pages and owns list/month DOM fragment creation, year titles, month section controls, month-local release/rating sorting, and catalog DOM render signatures. `app.js` keeps the high-level `renderMovies()` bridge: active chips, quick presets, pagination, empty state, priority-poster budgeting, structured data, DOM replacement, and snapshot persistence.

On a cold start without an effective rating range, `initCatalogPage()` starts the aggregate rating read after the first catalog render. Rating filters and month rating sorting require a confirmed aggregate snapshot. A failed refresh keeps confirmed values and their revision. If both attempts fail without confirmed data, rating summaries show unavailable, month sorting stays disabled, and a rating-filtered catalog shows an error state. The aggregate read has a single retry budget for transient transport failures across all its pages. Detail cards follow the same retry policy and keep their last confirmed aggregate, including a verified zero-vote result.

The catalog reads the review ID summary only with the review filter active, including direct preset URLs. The filter waits for the complete ID set before updating results or counts. Same-tab snapshots and the cross-tab cache can supply the last confirmed set after checking its revision. An ordinary catalog snapshot does not wait for review data.

The full catalog index excludes external links. After each render, the catalog requests missing links for the visible IDs and updates only those card sections. A new tab can reuse the public link rows from Cache Storage after the existing movie-index revision check. When revision history identifies the edited movies, the tab fetches only those rows and publishes the updated compact index and links. Missing history uses the regular catalog reload.

`catalog-pagination.js` is lazy-loaded only on catalog pages and owns catalog pagination math, page item slot/ellipsis calculation, pagination controls HTML, and result-count text. `app.js` keeps current page state, DOM containers, events, and render scheduling.

`catalog-url-state.js` is lazy-loaded only on catalog pages and owns catalog URL param parsing/building, value aliases, boolean parsing, and search params serialization. `app.js` keeps catalog DOM controls, history replace/push, and the current filter/page/profile activity state bridge.

`catalog-presets.js` is lazy-loaded only on catalog pages and owns quick preset active-state detection, route-preset validation, auth gating, preset filter patches, and quick preset button state sync. `app.js` keeps real filter control mutation, custom-select refresh, render scheduling, and the mobile preset scroll hint.

`catalog-filters.js` is lazy-loaded only on catalog pages and owns catalog filter state shaping, movie filter matching, numeric range matching, dynamic filter option counts, and filter-modal chip scoping. `app.js` keeps reading filter controls, building user-facing chip labels, refreshing select/range UI, sorting, pagination slicing, and rendering.

`movie-search.js` is loaded by the catalog and movie detail similar-film tools. It caches normalized title/director/alias words by film row and match results by query. Catalog filters, counts and card highlights share the active query's matcher. Typo matching requires both the search term and the candidate word to have at least four characters. The catalog list uses the selected release order for search results.

`catalog-return-cache.js` is lazy-loaded on catalog pages and movie detail pages. It owns catalog session/DOM snapshots and their signatures. `app.js` composes and hydrates the snapshots, restores scroll, and applies data updates. A valid same-user snapshot reveals the catalog before background refresh. One Supabase call gates the movie index, public rating aggregates and reviewed movie IDs independently. If the database can identify every affected movie since the saved revision, read those rows with their links, replace them in the index, and invalidate their poster galleries. Recalculate filtering and ordering while retaining unchanged visible list cards when the rest of the render state matches. Missing history or rows requires a full index read and a new batch of visible links. Explicit reload or a failed version check refreshes all three datasets. Viewer data keeps its own refresh logic.

On a new tab, the browser checks the shared public rating and review summaries after reading them from Cache Storage. The existing catalog revision response confirms each entry independently. A revision is captured before a complete paginated read, so checking it after the browser has fetched that entry confirms the read stayed within the same revision. The two queries use the public Supabase role. Cache misses keep the existing loading order for rating and review filters.

Ordinary catalog startup and page navigation load at most 40 movies and an exact total. `get_catalog_page` returns the ordered range, total and revisions from the same SQL snapshot. The bounded fallback reads those rows with PostgREST's exact count. A catalog window is identified separately from the complete index. Search, filters, non-default sorting, grouped releases and existing editor pickers that need every row load the index on demand. Only a verified complete index is published in the cross-tab index cache. Catalog rendering can use the saved poster preference after the SDK restores the matching viewer. The live profile updates the account header, and confirmed editor access updates the mounted card actions. The same-tab path revalidates the saved window by revision and reloads the visible range after a change.

The personal data layer reads ratings and watchlist rows in ID batches for the current catalog page. Confirmed rows and confirmed absences are reusable during navigation in the same tab. Watched filters require the complete rating collection, and watchlist filters need both full collections since a rated film is excluded from the visible watchlist. Filter counts and pagination wait for the required reads. Session snapshots retain the collection completeness flags for same-viewer restoration. Background revalidation refreshes the applicable scope.

Catalog fast-return startup:

- Catalog rows include the selected Russian poster URL or `null`, so the viewer preference picks an image as soon as the cards render. Incomplete rows can still load gallery rows for the visible page. When the live preference differs from the saved one, the catalog replaces mounted images after decoding. Warm DOM retains its posters during revalidation and pending slots are excluded from snapshot capture. Detail pages load full galleries separately.

- `catalog-warm-start.js` can restore the saved catalog DOM before the full app starts. `index.html` reveals a styled shell with those cards or static skeletons, and reserves shared-header space until shared UI mounts. Cold desktop startup shows two rows and keeps the footer below the viewport. Mobile startup shows one row.
- Catalog warm-start should rely on snapshot validity, not only on the explicit fast-return flag or `PerformanceNavigationTiming.type === "back_forward"`. The browser Back/Forward path is not perfectly consistent across cache-restore and reload scenarios, while a valid same-tab snapshot is the stable signal.
- Catalog DOM snapshots include `.movies-section-header`, including the view-toggle button. Do not restore the movie grid without the section header, or the hydrated app can append the toggle later and create a visible shift inside `.movies-section`.
- DOM snapshot capture requires the data hash and controls to match `catalogDomSnapshotRenderState`, recorded at completed full/empty renders or DOM hydration. Internal data-version invalidation alone does not invalidate this semantic provenance. Pending changed renders finish on non-bfcache departure before capture, preserving the expanded external-links card. DOM payloads include `dataMutationStamp` for the early bootstrap.
- Movie-state mutation callers pass `mutationScope` to `syncCatalogSessionSnapshotMovieState`, which validates the current unexpired data snapshot before advancing the global stamp and patching it. Do not mark the mutation separately before reading the snapshot, or the reader will discard it before patching.
- Catalog-return links from movie detail pages can use `history.back()` when the current movie page was actually opened from the catalog, preserving the browser's previous catalog document when possible. A persisted `pageshow` starts a fresh revision check for that document. Direct-open movie pages keep the normal catalog link behavior.
- Both early and full catalog scroll restoration prefer the explicitly saved finite nonnegative scroll offset; a saved movie anchor is only a fallback without a valid offset. This keeps early warm rendering and native history restoration aligned instead of briefly snapping the card to the top. Missing saved position must not be coerced to zero.
- `initCatalogPage({ onShellReady })` enables catalog controls and signals shell readiness after a snapshot restore or the first real render. The counter and top pagination keep their space while hidden so the first row keeps its position during this handoff.

Movie detail warm-start startup:

- `app.js` writes a sanitized `horroreiro_movie_page_dom_snapshot` after a real detail render/session-cache persist, and also indexes recent snapshots in `horroreiro_movie_page_dom_snapshots` by route key. The snapshot stores only the detail DOM plus build, route keys, age, and the current per-movie dependency stamp.
- Movie detail pages persist the current DOM snapshot on `pagehide`, so quick browser Back/Forward navigation does not depend on deferred social/similar sections finishing first. Snapshots keep the gallery index and omit transient loading or switching states. Interactive markup carries the current poster through hydration.
- The sanitized snapshot removes watchlist/watched controls and replaces the summary rating panel, review/comment sections, and similar section with loading states. This allows already-opened movie pages to return with stable static content while the full app reloads current user/social data.
- Movie snapshot sanitization masks rating text and any existing rating button in their live wrappers. This preserves the summary's layout for guests and signed-in viewers. The detail and social sections inherit the same system font used across the site.
- `movie-warm-start.js` restores the saved DOM before the full app starts; `movie.html` reveals the restored page after styles are ready and reserves shared-header space until shared UI mounts.
- `initMoviePage({ onShellReady })` must signal shell-ready after choosing warm DOM or rendering a skeleton/not-found state, not immediately when app JS starts.

`editor-page.js` is lazy-loaded only for `/editor` and owns editor-center completeness summary rendering, auto-related diagnostics rendering, single/visible-list auto-related sync controls, directed auto-related hide/remove override controls, auth/forbidden/loading states, and page toolbar click handling. Movie pencils use the shared movie modal via the full editor read in `app.js`. It watches local movie dependency stamps across tabs and back/forward-cache restores, then patches completeness lists from a single movie and its poster rows. It loads `admin-actions.js` for completeness reads, reports and protected auto-related requests. The same tools load on demand for the account header actions and movie saves. `app.js` supplies shared auth, admin state and feedback. Cloudflare dev can show diagnostics but cannot run the Node-only provider sync stack; the diagnostics payload exposes that capability so sync controls can be disabled outside the Node/Yandex runtime.

`director-page.js` is lazy-loaded only for `/name/*` and owns public person/director page route parsing, person-page data fetching, legacy director fallback matching, page rendering, photo transforms, and the director movie grid. The public read overlaps session restoration through the stateless client. Cards mount after the viewer's poster selection is ready, then film-scoped ratings and viewer state update the affected cards. `directors-admin-page.js` loads only on `/directors` and owns the management list state, reads and Preact mounting. `app.js` keeps shared people helpers, movie-card helpers, the director add/edit modal, and the lazy admin bridge.

`company-pages.js` is lazy-loaded only for `/production`, `/distributors`, `/russian-distributors`, and `/company/*`. It owns admin company list rendering, the public company filmography read and rendering, and the admin-only company edit modal. `app.js` keeps shared Supabase table helpers, movie-company sync from movie save, route URL builders, shared auth/admin state, and movie-card callbacks passed into the controller.

`admin-actions.js` is lazy-loaded only for rare admin actions:

- manual similar audit;
- completeness TXT audit;
- full database JSON export;
- notification test-suite error classification.

Keep downloadable/report-heavy builders in `admin-actions.js`.

`person-placeholders.js` is lazy-loaded only for person/director pages and owns the large SVG placeholder silhouettes.

`movie-editor.js` is lazy-loaded by the shared movie add/edit modal and owns form draft reading, form fill/reset UI state, form submitting/status UI state, poster-file feedback UI state, validation, submit event guard/error wrapping, create/update submit orchestration, insert payload building, one transactional `horroreiro_save_movie` RPC for movie fields and related rows, stable create IDs for retries, update changed-field/relation diffing, manual-similar draft add/remove/select/render helpers, poster draft entry creation/move/remove/drop helpers, poster draft list HTML rendering, poster draft list click/drag/drop event helpers, poster upload/save result preparation, create/update save-plan decisions, and post-save page/cache synchronization orchestration. `movie-editor.css` is loaded with it before the modal opens. The database RPC owns relation writes and the existing director trigger; client fallback delete/insert sequences were removed. Storage uploads precede SQL and old objects are retained for reference-aware cleanup. `app.js` keeps the modal DOM bridge, native submit prevention/editor-controller/CSS loading, poster/manual-similar editor state assignment, post-commit relation/gallery cache refresh, inline manual-similar RPC writes, and concrete page/cache/render callbacks passed into the editor controller. Existing movie updates should prefer targeted one-movie cache refresh via `refreshCatalogMovieAfterUpdate`; keep global `markLocalDataMutation` as fallback or for create/delete and collection-size changes.

`movie-detail-cache.js` is lazy-loaded only for movie detail pages and owns detail session-cache keys, signatures, entry creation, read/write, expiry, removal, and patching cached references to an updated movie in similar lists. `app.js` keeps the actual restoration of shared rating/watchlist/review/comment/similar state.

`movie-page-shell.js` is lazy-loaded only for movie detail pages and owns detail view-model/header/skeleton HTML helpers. The server movie route reuses its public intro and trailer button renderers to paint the poster, title and synopsis before client data arrives. The movie shell updates the same film layout in place during the interactive handoff, keeping the painted poster mounted while replacing controls and loading sections.

`movie-page-interactions.js` is lazy-loaded only for movie detail pages and owns trailer modal rendering/open-close behavior, poster gallery switching/load animation, and detail header event binding for watchlist, mobile rating, and trailer controls. `app.js` keeps payload loading, shared state restoration, user-state mutation bridges, and detail-module callbacks.

`movie-page-orchestrator.js` is lazy-loaded only for movie detail pages and owns movie detail init/auth-sync orchestration, route-param parsing, restore/skeleton/warm-cache startup flow, the movie detail page-load decision tree, cache-signature render skipping, and deferred loading of similar movies, reviews, and comments. `app.js` keeps Supabase payload fetchers, current movie state storage, cache read/write callbacks, and render/status callbacks passed into the orchestrator. The existing server movie read embeds public company links in movie HTML. The shell validates that they match the movie and company fields before first interactive render, with a client read for static or stale HTML.

`movie-page-similar.js` is lazy-loaded only for movie detail pages and owns manual-similar search/order helpers, similar section/editor/card HTML rendering, editor DOM event binding, deferred similar loading, and optimistic save/status/rollback orchestration. `app.js` keeps manual similar state storage, the section wrapper, and Supabase/data callbacks.

Planned automatic related movies are documented in `docs/AUTO_RELATED_MOVIES_PLAN.md`. The setup SQL files are `movie-auto-related-setup.sql`, `movie-auto-related-rpc-setup.sql`, and `movie-auto-related-materialization-rpc-setup.sql`; the current public related-movie source remains `movie_manual_similar` until a public switch is explicitly implemented. The target design is a server-only, feature-flagged pipeline that stores local evidence/materialized related rows from TMDb Recommendations and Trakt Related Movies, preserves current manual related movies, keeps external API secrets out of frontend JS, handles provider 429/failures without deleting old cached evidence, and never calls TMDb/Trakt while opening a movie detail page.

`tools/auto-related/*` is the server/CLI-only implementation scaffold for that future pipeline. It owns env-driven sync config, external id normalization, retry/`429`-aware JSON fetches, provider factories, `TmdbRecommendationProvider`, `TraktRelatedProvider`, strict local movie matching, Supabase REST/RPC adapter helpers, evidence row preparation, RRF scoring/materialization with a metadata check for newly admitted fallback pairs, touched reverse materialization refreshes, coverage reporting, and the one-movie/batch sync runners used by `npm run auto-related:sync`. The provider HTTP client includes a targeted DNS-over-HTTPS fallback for local TMDb requests when Windows/Happ DNS resolves `api.themoviedb.org` to loopback. The CLI auto-loads ignored local secrets from `deploy/yandex/production.env.local`, is dry-run by default, supports `--limit` batch runs over least recently synced movies with `--delay-ms`, can restrict batch runs to never-synced movies with `--unsynced-only`, can append `--report`, and writes only with `--write` plus `AUTO_RELATED_MOVIES=true` or a deliberate `--force`. Use `--unsynced-only` for one-time backfill cron jobs so a completed pass becomes a no-op instead of refreshing old movies. Use `npm run auto-related:refresh` for periodic maintenance: it defaults to a dry-run over 30 least recently synced movies, paces calls with a 1000ms delay, and appends a coverage report; real maintenance writes still require `--write --force`. `functions/admin/auto-related/diagnostics.js` reuses the server-only adapter to build safe admin diagnostics for `/editor`; keep raw sync/evidence reads behind that endpoint instead of querying them from browser code. Keep these modules out of browser asset allowlists and do not import them from frontend code. Use `npm run smoke:auto-related` to test the pipeline scaffold with mocked external APIs and Supabase.

`functions/admin/auto-related/[movieId].js` exposes the protected server endpoint `POST /admin/auto-related/:movieId`. It verifies the caller's Supabase access token, checks `profiles.role = admin` with the service role key, then runs one forced write sync through the server-only auto-related runner. `app.js` calls it as a best-effort background action after successful admin movie create/update; the save flow must not depend on provider availability. The endpoint must lazy-load `tools/auto-related/sync-runner.mjs` instead of statically importing it, because the provider HTTP client imports Node-only `node:https`; a static import breaks Cloudflare Pages preview builds even though Yandex/portable Node can run it. `functions/admin/auto-related/diagnostics.js` exposes `GET /admin/auto-related/diagnostics` for admin-only aggregate diagnostics and `/editor` review lists. `functions/admin/auto-related/overrides.js` exposes `POST /admin/auto-related/overrides` for admin-only directed hide/include/remove override writes and rematerializes only the source movie from stored evidence plus overrides, without calling TMDb/Trakt. Public related movies still come from `movie_manual_similar`.

`movie-user-state.js` is lazy-loaded on first rating/watchlist action and owns rating/watchlist mutation orchestration: duplicate-request guards, rating validation, watchlist add/remove branching, local mutation stamps, catalog snapshot sync, rerender callbacks, feedback callbacks, and optional scroll preservation. `app.js` keeps shared rating/watchlist arrays, request sets used by render busy states, Supabase write callbacks, local index/stat updates, and catalog/detail rerender bridges.

`movie-social.js` is lazy-loaded only for movie detail pages and owns the detail social block:

- reviews and review likes;
- comments, comment replies, comment likes;
- review/comment composer state;
- review rail controls, social anchors, and local social section rerenders.

`movie-social.js` owns review/comment rows and its table-availability flags. Its combined read uses `get_movie_discussion` for both sections and deduplicated public authors, with a section-specific refresh after a mutation and separate reads on older schemas. `app.js` reads/writes scoped social cache data through `getSnapshot(movieId)` / `restoreSnapshot(movieId, snapshot)`; before lazy loading finishes, it retains only the pending restored cache entry and hands it to the controller once. Auth, current movie and author ratings are read live from their owners; there is no mirrored context or `syncContextState` step. Review mutations notify `onMovieReviewsChanged(movieId, hasReviews)`, and `app.js` updates its catalog reviewed-ID index and validated catalog snapshot. Notifications own their separate comment-snippet availability flag and do not load the movie social module.

## Active Optimization Backlog

Next performance priorities, in order:

1. Measure repeated public catalog reads across visitors and evaluate a shared server cache with freshness checks after edits.
2. Keep the authentication redirect handler available on startup and load form-only code when the user opens a form.

Completed performance priorities:

1. Completed. Use one SQL snapshot for the first 40 catalog rows and all catalog revisions, then validate the remainder against the same index version.
2. Completed. `catalog-return-cache.js` stores the compact public index in one origin-scoped Cache Storage entry. A new tab validates the revision before reuse. Viewer ratings and lists stay scoped to their session.
3. Completed. Preload `app.js` and the Supabase SDK from the release hint in the document so they download alongside configuration and CSS. The loader preserves script execution order.
4. Completed. Start editor recommendation diagnostics after the summary is visible or when the block opens. Fetch the counts and review inputs from one server-only SQL snapshot.
5. Completed. Reuse fresh public movie, gallery and rating data from the server HTML on the first interactive render. A signed-in viewer reads only their own rating and watchlist state.
6. Completed. Revalidate current-build CSS with ETags and return a bodyless `304` on matching requests.
7. Completed. Share public rating and review summaries across catalog tabs using the existing revision check. Keep personal ratings and lists session-scoped.
8. Completed. Fall straight back to the first 40 movies when the combined RPC times out on a cold open.
9. Completed. Load the follow list once on `/following` and one relationship on another viewer's profile.
10. Completed. Use the same viewer's saved poster preference during catalog startup and reconcile it after the profile loads.
11. Completed. Load ordinary catalog pages in 40-row windows with an exact total and read the complete index on demand.
12. Completed. Include the selected Russian poster URL in catalog rows and reuse it during preference changes.
13. Completed. Start first-page data before interface scripts and plan other catalog reads independently of rendering modules.
14. Completed. Read public rating aggregates for the visible catalog cards. Preserve a separate complete summary for rating ranges and monthly rating sorting.
15. Completed. Read all reviewed movie IDs only when the catalog's review filter needs them.

Earlier optimization work:

1. Movie detail orchestration: completed; keep route/load/init/similar/social/interactions/shell/user-state orchestration in lazy modules. `app.js` should remain a data/state bridge here, with only small maintenance cleanup expected.
2. Movie editor: completed for the current optimization stage. Keep editor-specific draft/form/submit/poster/manual-similar/save logic in `movie-editor.js`; `app.js` should keep only the shared modal shell bridge, state assignment, Supabase callbacks, and page/cache/render callbacks.
3. Supabase payload/select audit: completed for the current optimization stage. Notifications split lightweight movie links from digest movie cards; profile rails use compact activity row selects; person/director pages use explicit `PEOPLE_*_SELECT` profiles; poster gallery display reads use a compact `MOVIE_POSTER_IMAGE_DISPLAY_SELECT`; catalog payload no longer includes import-only `letterboxd_short_url`, and Letterboxd import uses `MOVIE_LETTERBOXD_IMPORT_MATCH_SELECT`.
4. Catalog module split: completed for the current optimization stage. Catalog movie card DOM/HTML rendering lives in lazy `catalog-cards.js`; list/month DOM fragment rendering and month-local sorting live in lazy `catalog-render.js`; pagination math/HTML/result-count text lives in lazy `catalog-pagination.js`; URL param parsing/building lives in lazy `catalog-url-state.js`; quick preset mechanics live in lazy `catalog-presets.js`; filter matching/count mechanics live in lazy `catalog-filters.js`; fast-return/session/DOM snapshot storage mechanics live in lazy `catalog-return-cache.js`. Keep `app.js` as catalog state/data/event bridge.
5. Shared profile/auth helpers: pure profile display/avatar helpers live in `profile-utils.js`; profile reads, optional-column fallback and public identity caches belong to lazy `profile-data-actions.js`; profile settings Supabase/Auth/Storage writes live in lazy `profile-settings-actions.js`; follow membership and follow/notification actions belong to lazy `profile-follow-actions.js`. `app.js` remains the auth current-role/profile and shared settings UI bridge, not the owner of public identity or follow collections.
6. CSS: in progress. First passes split catalog-only shell/control styles and catalog page-level CSS variables into `catalog-page.css`, lazy-split movie add/edit modal-only styles into `movie-editor.css`, and split profile page-only layout/stat/section/settings/avatar styles into `user-page.css`. Shared movie card, back-link, and rail primitives stay in `styles.css`; continue tightening remaining global card/form/shared values.

## Framework Island

The only current framework island is `/directors`:

- source: `src/directors-admin-app.jsx`;
- build: `npm run build:directors`;
- output committed to: `assets/directors-admin-app.js`;
- config: `vite.config.mjs`;
- mounted by `app.js` through `mountDirectorsAdminApp(...)`;
- data/auth/actions still come from legacy `app.js`.

After editing `src/directors-admin-app.jsx`, run `npm run build:directors` and commit the generated asset.

## Auth And Admin

- `account-header-controller.js` owns account menu and header DOM, click bindings, avatar/name rendering, notification badges, menu links and admin/import button states. The app publishes a view of the current identity and routes, keeps the data and domain actions, and delegates shared Escape handling to the menu close operation. A viewer change immediately resets the header and invalidates pending unread count reads. Initial pending controls are revealed after the first full auth UI sync.

- `auth-ui-controller.js` owns the login/register/recovery forms, their DOM/events and local modes/messages/busy state, redirect consumption/cleanup and confirmation tracking. It loads on the first request to open a form or during startup for an auth callback. Capture the initial URL before creating the SDK client because the SDK may clear an implicit auth hash first. `app.js` retains current identity/role/profile, the shared pending recovery storage key and Escape/body-lock coordination. Session restore checks the pending recovery marker even when no form is loaded. Form operation versions fence stale completions/timers; recovery additionally uses `captureAuthSession()` to reject replacement sessions, while unchanged-session sign-in reannouncements and token renewal stay valid.

- User session comes from Supabase Auth.
- `editor-page.js` owns the administrator's TOTP setup and code challenge in `/editor`. The center remains reachable for admin-role accounts pending MFA. Effective admin controls and server endpoints check `public.is_admin()` as the viewer. `auth-session-controller.js` refreshes permissions and the active page after `MFA_CHALLENGE_VERIFIED`.
- The TOTP setup builds a compact QR in the browser with the pinned QR encoder. It loads the encoder only during enrollment and uses the existing Supabase key and TOTP settings.
- `auth-session-controller.js` owns the SDK subscription and auth request generations. It loads during shared init beside profile utilities. `app.js` keeps current user/role/profile data, synchronous identity/index reset and the guarded role/follow/UI load bridge; form and redirect/recovery UI helpers stay outside the coordinator. Restore subscribes before its initial SDK read and ignores the duplicate `INITIAL_SESSION` event. Session readiness excludes page callbacks because director-page refresh calls restore again. A handler bound late receives a queued missed current-generation refresh. Read-only `captureSession().isCurrent()` fences role and shared rating/watchlist publication, including return to the same user ID.
- Accepted sign-in/out events synchronously replace identity and invalidate old work; API reads and recovery cleanup run outside the SDK event callback. Same-user sign-in/refocus and token refresh do not refetch collections. Recovery events clear normal identity before opening the designated recovery UI or deferring foreign-session cleanup. Keep this subscription and generation state out of `app.js`; [Supabase event documentation](https://supabase.com/docs/reference/javascript/auth-onauthstatechange) defines the SDK event contract.
- Password recovery emails use an explicit `auth_action=password-recovery` redirect marker in addition to Supabase's own auth params. This keeps recovery links self-identifying across browsers/devices instead of relying only on localStorage set by the browser that requested the email. Before showing/saving the new-password form, the app verifies that a real Supabase recovery session exists and tries one `refreshSession()` fallback.
- Role is loaded into `currentUserRole`; `isAdmin = currentUserRole === 'admin'`.
- Admin-only UI must be hidden both structurally and visually.
- Account menu admin-only items use `data-admin-only-menu-item="true"` and `hidden`.
- Visible signed-in headers schedule the next unread check from the most recent shared check. A per-viewer browser lock serializes the count read and read-state writes, and a fresh shared count lets other tabs skip that read. The lock lasts for the operation so another visible tab can continue after the first closes. Confirmed counts and read actions update the other headers through the existing browser channel.
- CSS must include `.auth-popover-item[hidden] { display: none; }` because `.auth-popover-item` normally has `display: flex`.
- Production admin-only pages should still enforce checks in JS, not just hidden links.

Server-only admin operation:

- `functions/admin/users/[userId]/password.js` sets a user's password through Supabase Auth Admin API and requires server-side service role.
- `functions/profile-activity-ranks/[userId].js` calls the read-only `get_profile_activity_ranks` RPC with the server's service role key. PostgreSQL calculates the public counts and ranks for one target user. The endpoint does not transfer individual activity rows.

## Catalog

Catalog features:

- filters persisted in URL params;
- quick presets;
- pagination, 40 cards per page;
- cold startup in the default list view renders the first public page while reading the remaining index. Filter and pagination state and session snapshots only use a complete index. Split reads recheck the movie revision before combining ranges;
- after a split read or its full-index fallback, identical first-page cards stay mounted while the complete index refreshes the pagination, counts and snapshot;
- the full index holds search and filter metadata. Each movie's card HTML is built on its first render and cached with that metadata;
- month grouping toggle;
- profile activity slices through `profile=<handle>&activity=ratings|watchlist|reviews`;
- range filters for year, rating, runtime;
- catalog state caching to avoid unnecessary re-render on return from detail page;
- local card updates after rating/watchlist mutations where possible.

Important risk:

- Do not invalidate/re-render the whole catalog unless data actually changed.
- Watchlist state must only change by explicit watchlist action, not by rating removal.

## Movie Detail

Movie detail features:

- detail skeleton while first load is incomplete;
- progressive detail loading: primary movie data renders before lower social/similar sections finish;
- poster gallery with ordering/deletion;
- profile-level Russian poster display mode reorders gallery display only, not the stored movie poster order;
- trailer modal;
- aggregator links;
- ratings/watchlist;
- manual similar movies;
- reviews rail, loaded through `movie-social.js`;
- comments tree with spoiler/profanity flags, loaded through `movie-social.js`;
- admin edit/delete actions.

Important risk:

- Reviews/comments have admin moderation paths. Admin edits should not accidentally rewrite original timestamps if only moderation flags change.
- Comment replies to reviews are rendered in the comments feed with a reference snippet, not nested under the review.

## Movie Data Enrichment

Use `docs/MOVIE_DATA_ENRICHMENT_GUIDE.md` before verifying, enriching, or overwriting these movie card fields:

- year;
- additional genres;
- countries;
- production;
- distribution;
- Russian distribution.

Core principle: prefer fewer confirmed values over broad aggregator-derived values. TMDb, IMDb, Letterboxd, Rotten Tomatoes, and similar aggregators may be used for identification and leads, but disputed production, country, genre, release-year, and distributor decisions require stronger confirmation.

## People / Directors

Terminology:

- Data model is generic people, not directors-only.
- Current role supported in UI is director.
- Public person URLs use `/name/<slug>`.
- Admin list page remains `/directors`.

Behavior:

- Movie director text field contains Russian display names.
- On movie save, director names should synchronize to people rows by `name_ru` and maintain `movie_people` rows with role `director`.
- If a director is removed from a movie and no other movies reference that person, cleanup can delete the orphan person row.
- Person placeholder image depends on `gender` (`М` / `Ж`), but gender is not displayed publicly.
- Movie `tmdb_url` is used for matching/future enrichment and is shown only on movie detail pages, not in catalog cards.

## Companies

Terminology:

- Company data is generic and role-based. The same company can appear under production, distribution, and Russian distribution.
- Admin list pages use role routes:
  - `/production`
  - `/distributors`
  - `/russian-distributors`
- Shared company detail URLs use `/company/<slug>`.

Behavior:

- Movie fields `production`, `distribution`, and `russian_distribution` stay as editable multiline arrays in the movie modal.
- On movie save, those arrays synchronize into `companies` and `movie_companies` by normalized company name.
- Movie detail pages render production, distribution, and Russian distribution with `movie_companies` in the first interactive render. Links preserve the movie array name. A differing canonical name is provided in the link title. Companies without an array value use the canonical name as the label.
- If a company value is removed from a movie and no other movie references that company, cleanup can delete the orphan company row.
- Company detail pages render only non-empty role sections; do not show empty section headings.
- Company detail pages are public read-only. Company role list pages and company edit actions are admin-only; the account menu exposes the three role pages only to admins.

## Notifications And Following

Notifications include:

- daily/new movie summary;
- review likes;
- comment likes;
- replies to comments;
- comments on reviews;
- followed user activity: rating, watchlist, review;
- new follower notifications.

Notifications page:

- the feed and its settings start independent reads as soon as session restoration accepts the viewer. Settings update their own controls, and digest poster selection waits for the profile preference when needed;
- unread indicator appears in header/account menu;
- the feed hydrates 24 cards at a time. Each page response includes its films, digest posters and discussion excerpts. Its 80-event index supplies complete filter counts and the IDs to load on scroll. The header refresh tick checks the index, loads new cards within the displayed window, and patches surviving DOM in place. Viewer changes and confirmed writes invalidate outstanding work;
- the secondary page snapshot stores the notifications filter, hydrated items and viewport anchor together with its HTML. Restore scroll after styles are ready and adopt the mounted cards after session restoration. Revalidate the delivery index without resetting the window;
- read state is not set by random click; current behavior includes dwell/interaction logic.

Following:

- Positioning is "Отслеживания", not "friends".
- Followed profile settings control which activity types generate notifications.

## SEO And Static Fallbacks

- `movie.html` contains SEO fallback markers.
- `functions/_seo-utils.js` renders movie metadata and fallback content and builds the sitemap. `functions/_public-page-seo.js` renders metadata for public director, company and profile routes using anon-key lookups. It adds a no-JS fallback outside the app shell so warm startup keeps its existing DOM contract.
- Movie detail, legacy `movie.html`, and social image routes check the slug registry when the main lookup misses. A former slug resolves by movie ID to the current slug and returns a same-host 301. The sitemap and canonical metadata use the current slug from `movies`.
- Social preview crawlers for the catalog and movie detail pages receive minimal no-JS HTML with the same main Open Graph values as the browser. The catalog uses `/og-preview.jpg`. The first-party `/og/movie/<slug>.jpg?v=2` route serves a baseline JPEG resized to at most 1200 px on its long edge. It preserves the source proportions and omits fixed dimensions in Open Graph metadata.
- `/preview-test/*` is a temporary diagnostics-only portable route for social unfurl debugging with static OG images, used to separate crawler/network behavior from dynamic image generation.
- While the Telegram/VK unfurl issue is being diagnosed, portable runtime logs structured `social_preview_diagnostic` events for `/preview-test/*`, `/assets/og/*`, and `/og/movie/*`. Remove or reduce this logging after the crawler path is understood.
- `sitemap.xml` lists the catalog, movies and public directors/companies linked to movies. The route serves cached, complete XML, or `503` when the data source fails. There must not be a static `sitemap.xml` shadowing it.
- `robots.txt` is served explicitly by `server/runtime.js` for Yandex/portable production because the Docker image must not rely only on static TXT copy behavior.
- Logo is text; normal pages have their own `h1`.

## Checks

Typical checks:

```powershell
node --check app.js
node --check shared-layout.js
node tools\smoke-check.mjs
npm run size:compare
git diff --check
```

For `/directors` island changes:

```powershell
npm run build:directors
node --check assets/directors-admin-app.js
```

`tools/smoke-check.mjs` also checks that key source edits are accompanied by `docs/RECENT_CHANGES.md` updates while the working tree is dirty.
