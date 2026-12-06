import { createPortableRuntime, createRequestFromNodeMessage } from '../server/runtime.js';
import { fetchMovieBySlugOrId } from '../functions/_seo-utils.js';
import { handleMovieSocialImageRequest } from '../server/movie-social-image.js';
import sharp from 'sharp';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { supabaseBrowserSdk } from '../client-assets.js';

const runtime = createPortableRuntime({
  env: {
    APP_BUILD_VERSION: 'portable-smoke',
    SUPABASE_ANON_KEY: '',
    SUPABASE_SERVICE_ROLE_KEY: '',
    SUPABASE_URL: ''
  }
});

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function fetchPortable(path, options = {}) {
  return runtime.handleRequest(new Request(`http://portable.test${path}`, options));
}

async function expectText(path, expectedFragment, label) {
  const response = await fetchPortable(path);
  const text = await response.text();

  assert(response.status === 200, `${label}: expected 200, got ${response.status}`);
  assert(text.includes(expectedFragment), `${label}: missing ${expectedFragment}`);

  return response;
}

async function withMutedConsoleError(callback) {
  const originalConsoleError = console.error;

  console.error = () => {};

  try {
    return await callback();
  } finally {
    console.error = originalConsoleError;
  }
}

const catalogResponse = await expectText('/', 'id="movies"', 'catalog route');
assert(catalogResponse.headers.get('vary') === 'User-Agent', 'catalog: expected separate browser and crawler responses');
const catalogHtml = await (await fetchPortable('/')).text();
for (const path of ['/?preview_check=smoke', '/index.html']) {
  const response = await fetchPortable(path, {
    headers: { 'User-Agent': 'TelegramBot (like TwitterBot)' }
  });
  const html = await response.text();
  assert(response.status === 200 && response.headers.get('vary') === 'User-Agent', `${path}: expected a crawler-specific response`);
  assert(html.includes('<link rel="canonical" href="https://horroreiro.ru/">')
    && !html.includes('<script') && !html.includes('<link rel="preload"'), `${path}: expected canonical catalog preview metadata without scripts or preloads`);
  for (const property of ['og:title', 'og:description', 'og:image']) {
    const meta = html.match(new RegExp(`<meta property="${property}" [^>]*>`))?.[0];
    assert(meta && catalogHtml.includes(meta), `${path}: ${property} differs from the catalog shell`);
  }
}
await expectText('/movie.html', 'id="moviePage"', 'movie shell route');
await expectText('/user.html', 'id="userPage"', 'user shell route');
await expectText('/following', 'id="followingPage"', 'following route');
await expectText('/notifications', 'id="notificationsPage"', 'notifications route');
await expectText('/editor', 'id="editorPage"', 'editor route');
await expectText('/directors', 'id="directorsAdminPage"', 'directors route');
await expectText('/name.html', 'id="directorPage"', 'person shell route');
await expectText('/production', 'id="companyAdminPage"', 'production route');
await expectText('/distributors', 'id="companyAdminPage"', 'distributors route');
await expectText('/russian-distributors', 'id="companyAdminPage"', 'russian distributors route');
await expectText('/company.html', 'id="companyPage"', 'company shell route');
await expectText('/', '<meta name="app-build-version" content="portable-smoke">', 'early stylesheet build hint');

const scriptPreloads = html => Array.from(html.matchAll(/<link rel="preload" as="script" href="([^"]+)">/g), match => match[1]);
const startupScripts = scriptPreloads(catalogHtml);
assert(startupScripts.length === 2 && startupScripts[0] === `/${supabaseBrowserSdk}` &&
    startupScripts[1] === '/app-assets/portable-smoke?file=app.js',
  'Hosted HTML must emit both preloads with the current app build');
assert(startupScripts.every(path => catalogHtml.indexOf(path) < catalogHtml.indexOf('/boot-loader.js')), 'Preloads must precede boot');
const notificationsPreload = '<link rel="modulepreload" href="/app-assets/portable-smoke?file=notifications-page.js">';
for (const path of ['/notifications', '/notifications.html']) {
  const html = await (await fetchPortable(path)).text();
  const position = html.indexOf(notificationsPreload);
  assert(position !== -1 && position < html.indexOf('/boot-loader.js'), `${path}: the module preload must precede boot`);
}
assert(!catalogHtml.includes(notificationsPreload), 'The notifications module must stay page-specific');
const profileModuleFiles = ['user-page.js', 'profile-data-actions.js'];
const profileSharedScripts = ['shared-layout.js', 'app-page-runtime.js'];
const profileShell = await (await fetchPortable('/user.html')).text();
const localCatalog = await runtime.handleRequest(new Request('http://localhost/'));
assert(scriptPreloads(await localCatalog.text()).length === 0, 'Local shell must use the loader’s local asset URLs');
const localNotifications = await runtime.handleRequest(new Request('http://localhost/notifications'));
assert(!(await localNotifications.text()).includes(notificationsPreload), 'Local notifications keep the local module URL');
const localProfile = await runtime.handleRequest(new Request('http://localhost/user.html'));
const localProfileShell = await localProfile.text();
assert(scriptPreloads(localProfileShell).length === 0, 'Local profiles keep the loader’s local script URLs');
for (const file of profileSharedScripts) {
  const href = `/app-assets/portable-smoke?file=${file}`;
  assert(scriptPreloads(profileShell).filter(path => path === href).length === 1 &&
      profileShell.indexOf(href) < profileShell.indexOf('/boot-loader.js'),
    `${file} must preload once from the hosted profile shell before boot`);
}
for (const file of profileModuleFiles) {
  const preload = `<link rel="modulepreload" href="/app-assets/portable-smoke?file=${file}">`;
  assert(profileShell.includes(preload) && profileShell.indexOf(preload) < profileShell.indexOf('/boot-loader.js'),
    `${file} must preload from the hosted profile shell before boot`);
  assert(!catalogHtml.includes(preload), `${file} must stay page-specific`);
  assert(!localProfileShell.includes(preload), `Local profiles keep the local URL for ${file}`);
}

const envResponse = await fetchPortable('/env');
const envText = await envResponse.text();
assert(envResponse.status === 200, `/env: expected 200, got ${envResponse.status}`);
assert(envText.includes('window.__ENV__'), '/env: missing env payload');
assert(envText.includes('portable-smoke'), '/env: missing build version');

for (const [filename, expectedText] of [['app.js', 'initCatalogPage'], ['styles.css', '--color']]) {
  const assetPath = `/app-assets/portable-smoke?file=${filename}`;
  const assetResponse = await fetchPortable(assetPath);
  const assetText = await assetResponse.text();
  assert(assetResponse.status === 200, `${filename}: expected 200, got ${assetResponse.status}`);
  assert(assetResponse.headers.get('cache-control') === 'private, no-cache', `${filename}: expected browser revalidation`);
  assert(assetText.includes(expectedText), `${filename}: payload looks wrong`);
  const assetTag = assetResponse.headers.get('etag');
  assert(/^W\/"[a-f0-9]{64}"$/.test(assetTag), `${filename}: expected content-derived ETag`);
  for (const [method, validator] of [['GET', assetTag], ['HEAD', `"unmatched", ${assetTag.slice(2)}`], ['GET', '*']]) {
    const response = await fetchPortable(assetPath, { method, headers: { 'If-None-Match': validator } });
    assert(response.status === 304 && response.headers.get('etag') === assetTag && await response.text() === '',
      `${filename}: matching validators must return a bodyless 304`);
  }
  const oldBuildAsset = await fetchPortable(`/app-assets/previous-build?file=${filename}`, { headers: { 'If-None-Match': assetTag } });
  assert(oldBuildAsset.status === 200 && oldBuildAsset.headers.get('cache-control')?.includes('no-store') && await oldBuildAsset.text() === assetText,
    `${filename}: fallback under an old release URL must not become cacheable`);
}

const missingAssetResponse = await fetchPortable('/app-assets/portable-smoke?file=missing.js');
assert(missingAssetResponse.status === 404, `/app-assets missing: expected 404, got ${missingAssetResponse.status}`);
const sdkResponse = await expectText('/assets/vendor/supabase-2.119.0.js', 'createClient', 'self-hosted Supabase SDK');
assert(sdkResponse.headers.get('cache-control')?.includes('immutable'), 'Pinned SDK must be browser-cacheable');
assert((await fetchPortable('/supabase/rest/v1/movies')).status === 503, 'Unconfigured proxy must fail closed');

// Use fake secrets so a failed assertion never reads real deployment credentials.
const fixtureRoot = await mkdtemp(join(tmpdir(), 'horroreiro-static-'));
try {
  const privatePaths = [
    '/deploy/yandex/production.env.local', '/.env', '/AGENTS.md', '/package.json',
    '/server/private.js', '/functions/private.js', '/node_modules/test/private.json',
    '/unexpected.js', '/assets/unpublished.js'
  ];
  for (const path of privatePaths) {
    const file = join(fixtureRoot, path.slice(1));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'fake-private-content');
  }
  await writeFile(join(fixtureRoot, 'app.js'), 'public-app-fixture');
  await mkdir(join(fixtureRoot, 'private-icons'));
  await writeFile(join(fixtureRoot, 'private-icons', 'tmdb.svg'), 'fake-private-content');
  await symlink(join(fixtureRoot, 'private-icons'), join(fixtureRoot, 'icons'), 'junction');
  const fixtureRuntime = createPortableRuntime({ rootDir: fixtureRoot, env: { APP_BUILD_VERSION: 'asset-fixture', CF_PAGES_COMMIT_SHA: 'asset-fixture' } });
  for (const path of [...privatePaths, '/icons/tmdb.svg', '/%ZZ', '/server%2Fprivate.js']) {
    for (const method of ['GET', 'HEAD']) {
      const response = await fixtureRuntime.handleRequest(new Request(`http://portable.test${path}`, { method }));
      assert(response.status === 404, `private static ${method} ${path}: expected 404, got ${response.status}`);
    }
  }
  const publicFixture = await fixtureRuntime.handleRequest(new Request('http://portable.test/app.js'));
  assert(publicFixture.status === 200 && await publicFixture.text() === 'public-app-fixture', 'public app asset must remain accessible');
  const oldCode = await fixtureRuntime.handleRequest(new Request('http://portable.test/app-assets/asset-fixture?file=app.js'));
  const oldTag = oldCode.headers.get('etag');
  assert(oldTag, 'The first release must provide a validator');
  await writeFile(join(fixtureRoot, 'app.js'), 'updated-app-fixture');
  const updatedRuntime = createPortableRuntime({ rootDir: fixtureRoot, env: { APP_BUILD_VERSION: 'asset-fixture-next', CF_PAGES_COMMIT_SHA: 'asset-fixture-next' } });
  const newCode = await updatedRuntime.handleRequest(new Request('http://portable.test/app-assets/asset-fixture-next?file=app.js', {
    headers: { 'If-None-Match': oldTag }
  }));
  assert(newCode.status === 200 && newCode.headers.get('etag') !== oldTag && await newCode.text() === 'updated-app-fixture',
    'Changed bytes in a new release must receive a fresh response and validator');
} finally {
  assert(dirname(fixtureRoot) === resolve(tmpdir()) && basename(fixtureRoot).startsWith('horroreiro-static-'), 'unexpected fixture cleanup target');
  await rm(fixtureRoot, { recursive: true, force: true });
}
for (const path of ['/boot-loader.js', '/app-script-loader.js', '/styles.css', '/icons/tmdb.svg', '/assets/og/astral-20261006-a.jpg', '/og-preview.jpg']) {
  const response = await fetchPortable(path);
  assert(response.status === 200, `public static ${path}: expected 200, got ${response.status}`);
}
const wordmarkResponse = await fetchPortable('/icons/horroreiro-wordmark.svg');
assert(wordmarkResponse.status === 200 && wordmarkResponse.headers.get('content-type')?.startsWith('image/svg+xml'),
  'The local wordmark must be served as a public SVG');
const wordmark = await wordmarkResponse.text();
assert(wordmark.includes('<path ') && !/<text\b|font-family|@font-face/.test(wordmark),
  'The wordmark must use outlines with no runtime font dependency');

function nodeMessage(chunks, headers = {}) {
  return Object.assign(Readable.from(chunks), { method: 'POST', url: '/env', headers: { host: 'portable.test', ...headers } });
}
const smallBody = '{"movieId":"test"}';
const smallRequest = await createRequestFromNodeMessage(nodeMessage([Buffer.from(smallBody)]));
assert(await smallRequest.text() === smallBody, 'small HTTP bodies must be preserved');
const maxBody = await createRequestFromNodeMessage(nodeMessage([Buffer.alloc(64 * 1024)]));
assert((await maxBody.arrayBuffer()).byteLength === 64 * 1024, '64 KiB HTTP bodies must be accepted');
let bodyChunks = 0;
let bodyRejected = false;
try {
  await createRequestFromNodeMessage(nodeMessage((function* () {
    for (let i = 0; i < 128; i += 1) { bodyChunks += 1; yield Buffer.alloc(1024); }
  })()));
} catch (error) {
  bodyRejected = error.statusCode === 413;
}
assert(bodyRejected && bodyChunks < 70, 'oversized streamed HTTP bodies must stop early with 413');
let declaredBodyRead = false;
bodyRejected = false;
try {
  await createRequestFromNodeMessage(nodeMessage((function* () {
    declaredBodyRead = true;
    yield Buffer.from('unneeded');
  })(), { 'content-length': String(1024 * 1024) }));
} catch (error) {
  bodyRejected = error.statusCode === 413;
}
assert(bodyRejected && !declaredBodyRead, 'oversized declared HTTP bodies must be rejected before reading');

const sitemapResponse = await withMutedConsoleError(() => fetchPortable('/sitemap.xml'));
assert(sitemapResponse.status === 503 && sitemapResponse.headers.get('cache-control') === 'no-store',
  'An unavailable database must not publish a partial sitemap');

// A crawler's concurrent GET/HEAD requests should share one public movie read.
const originalFetch = globalThis.fetch;
const seoRuntime = createPortableRuntime({ env: { SUPABASE_URL: 'https://seo.test', SUPABASE_ANON_KEY: 'seo-key' } });
const seoRequest = (path, options) => seoRuntime.handleRequest(new Request(`http://portable.test${path}`, options));
const relatedMovie = { id: 'film', slug: 'seo-film', title: 'A <Film>', year: 2026 };
const seoUserId = '00000000-0000-0000-0000-000000000001';
const movieOffsets = [];
let personReads = 0;
try {
  globalThis.fetch = async (url, options) => {
    assert(!options.headers.apikey.includes('service'), 'Public SEO uses the anon key');
    const params = url.searchParams;
    if (url.pathname.endsWith('/people')) {
      if (params.get('slug') === 'not.is.null') return Response.json([{ slug: 'seo-person' }]);
      personReads += 1;
      return Response.json([
        { slug: 'seo-person', name_ru: 'A $& <Person>', movie_people: [{ movies: relatedMovie }] }
      ]);
    }
    if (url.pathname.endsWith('/companies')) {
      return Response.json(params.get('slug') === 'eq.absent' ? [] : [
        { slug: 'seo-company', name: 'A Company', movie_companies: [{ movies: relatedMovie }] }
      ]);
    }
    if (url.pathname.endsWith('/profiles')) {
      assert(params.get('select') === 'id,display_name,default_display_name', 'The profile SEO read includes the public ID');
      return Response.json(params.get('default_display_name') === 'eq.absent' ? [] : [
        { id: seoUserId, display_name: 'Public Profile', default_display_name: 'seo-user' }
      ]);
    }
    assert(url.pathname.endsWith('/movies'), 'Unexpected SEO endpoint');
    const offset = Number(params.get('offset'));
    movieOffsets.push(offset);
    return Response.json(offset ? [relatedMovie] : Array.from({ length: 500 }, (_, index) => ({ slug: `film-${index}` })));
  };
  for (const [path, name, type] of [
    ['/name/seo-person', 'A $&amp; &lt;Person&gt;', 'Person'],
    ['/company/seo-company', 'A Company', 'Organization'],
    ['/user/seo-user', 'Public Profile', 'ProfilePage']
  ]) {
    const response = await seoRequest(`${path}?utm_source=ignored`);
    const html = await response.text();
    assert(response.status === 200 && html.includes(`<link rel="canonical" href="https://horroreiro.ru${path}">`) &&
      html.includes('name="robots" content="index, follow"') && html.includes(`<h1>${name}</h1>`) &&
      html.includes(`"@type":"${type}"`), `${path}: public SEO must reach the initial HTML`);
    if (type !== 'ProfilePage') assert(html.includes('<a href="/movie/seo-film">A &lt;Film&gt; (2026)</a>'), 'Filmography fallback must link to movies');
    const profileHint = html.indexOf(`<meta name="app-profile-id" content="${seoUserId}" data-profile-handle="seo-user">`);
    assert((profileHint !== -1) === (type === 'ProfilePage'),
      'The ID and handle hint must appear only on profile pages');
    if (type === 'ProfilePage') assert(profileHint < html.indexOf('/boot-loader.js'),
      'The profile hint must be available before boot starts');
    const build = html.match(/<meta name="app-build-version" content="([^"]+)">/)?.[1];
    for (const file of profileSharedScripts) {
      assert(scriptPreloads(html).includes(`/app-assets/${build}?file=${file}`) === (type === 'ProfilePage'),
        `Only profiles must preload ${file} at the HTML build version`);
    }
    for (const file of profileModuleFiles) {
      assert(html.includes(`<link rel="modulepreload" href="/app-assets/${build}?file=${file}">`) === (type === 'ProfilePage'),
        `Only the profile route must preload ${file} at its HTML build version`);
    }
    if (type === 'Person' || type === 'Organization') {
      assert(html.includes('class="secondary-page-skeleton ') && !html.includes('data-skeleton-field='),
        `${path}: the server skeleton must omit unavailable details`);
    }
  }
  const personHead = await seoRequest('/name/seo-person', { method: 'HEAD' });
  assert(personHead.ok && personReads === 1 && await personHead.text() === '', 'Repeat requests must reuse public SEO data');
  for (const path of ['/company/absent', '/user/absent']) {
    const response = await seoRequest(path);
    const html = await response.text();
    assert(response.status === 404 && html.includes('name="robots" content="noindex,'), `${path} must return a non-indexable 404`);
    assert(!html.includes('app-profile-id'), 'A missing profile must not publish an activity hint');
  }
  const [firstSitemap, secondSitemap] = await Promise.all([seoRequest('/sitemap.xml'), seoRequest('/sitemap.xml')]);
  const sitemap = await firstSitemap.text();
  assert(firstSitemap.ok && sitemap === await secondSitemap.text() && movieOffsets.join(',') === '0,500',
    'Sitemap requests must share the same paged lookup');
  assert((sitemap.match(/<loc>/g) || []).length === 504 && !sitemap.includes('<lastmod>'),
    'Sitemap must include every movie and the public filmography routes');
} finally {
  globalThis.fetch = originalFetch;
}

const rankFixtureId = '00000000-0000-0000-0000-000000000001';
const ranksRuntime = createPortableRuntime({ env: {
  SUPABASE_URL: 'https://database.test', SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key'
} });
let rankReads = 0;
try {
  globalThis.fetch = async (url, options) => {
    rankReads += 1;
    assert(url.pathname === '/rest/v1/rpc/get_profile_activity_ranks', 'Profile medals must use the SQL RPC');
    assert(url.searchParams.get('p_user_id') === rankFixtureId, 'Ranks must be computed for the requested profile');
    assert(options.headers.apikey === 'fake-service-key', 'The RPC must use server credentials');
    return Response.json({ ok: true, counts: { ratings: 5 }, ranks: { ratings: { place: 1, percent: 99 } } });
  };
  const ranksResponse = await ranksRuntime.handleRequest(new Request(`http://portable.test/profile-activity-ranks/${rankFixtureId}`));
  assert(ranksResponse.status === 200 && (await ranksResponse.json()).ranks.ratings.place === 1, 'Public route returns the rank aggregate');
  const invalidRanks = await ranksRuntime.handleRequest(new Request('http://portable.test/profile-activity-ranks/invalid'));
  assert(invalidRanks.status === 400 && rankReads === 1, 'Only one SQL request is sent and invalid IDs stop before SQL');
} finally {
  globalThis.fetch = originalFetch;
}
const originalNow = Date.now;
let now = 1000000;
let movieReads = 0;
let documentReads = 0;
let movieTitle = 'Cached movie';
let movieExists = true;
let failNextRead = false;
const cacheEnv = { SUPABASE_URL: 'https://seo-cache.test', SUPABASE_ANON_KEY: 'public-test-key' };

try {
  Date.now = () => now;
  globalThis.fetch = async url => {
    const params = new URL(url).searchParams;
    const forDocument = params.get('select').includes('movie_rating_stats');
    if (forDocument) documentReads++;
    else movieReads++;
    if (failNextRead) {
      failNextRead = false;
      return new Response('Unavailable', { status: 503 });
    }
    assert(params.get('select').includes('movie_companies'), 'company links must be part of the public movie read');
    assert(params.get('movie_poster_images.limit') === (forDocument ? null : '1'),
      'the browser document needs the full gallery, and previews need only its first image');
    return Response.json(movieExists ? [{
      id: 'movie-cache-id', slug: 'cached-movie', title: movieTitle, synopsis: 'A <public> synopsis',
      poster_url: 'https://poster.test/early.webp', trailer_url: 'https://youtu.be/abcde12345_',
      movie_poster_images: [{ image_url: 'https://poster.test/russian.webp' }],
      ...(forDocument ? { movie_rating_stats: [], movie_people: [], movie_genres: [], movie_countries: [] } : {}),
      movie_companies: [{ role: 'production', position: 0, companies: { id: 'company-id', name: 'Company "$&" <Other>', slug: 'company' } }]
    }] : []);
  };

  const cachedRuntime = createPortableRuntime({ env: cacheEnv });
  const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => (
    cachedRuntime.handleRequest(new Request('http://portable.test/movie/cached-movie', {
      method: i % 2 ? 'HEAD' : 'GET',
      headers: { 'User-Agent': 'TelegramBot (like TwitterBot)' }
    }))
  )));
  assert(responses.every(response => response.status === 200), 'cached movie GET/HEAD must succeed');
  assert(movieReads === 1, `20 concurrent movie GET/HEAD requests made ${movieReads} Supabase reads instead of 1`);
  const browserMovieResponse = await cachedRuntime.handleRequest(new Request('http://portable.test/movie/cached-movie'));
  const browserMovieHtml = await browserMovieResponse.text();
  const documentPayload = html => JSON.parse(html.match(/<script id="moviePagePayload" type="application\/json">([^]*?)<\/script>/)[1]);
  const seed = documentPayload(browserMovieHtml);
  assert(seed.movie.movie_companies[0].companies.name === 'Company "$&" <Other>' &&
    seed.poster_images[0].image_url === 'https://poster.test/russian.webp',
    'company links and the full gallery must reach the browser bootstrap');
  assert(browserMovieResponse.headers.get('cache-control') === 'no-store', 'Editors must see fresh public movie data');
  assert(browserMovieHtml.includes('#moviePage:has(> .movie-page-server-fallback[data-server-rendered]) > .movie-page-stack-skeleton'), 'server movie intro must take the place of the startup skeleton');
  assert(/class="movie-page-title-main"[^>]*>[\s\S]*?class="movie-page-synopsis-text">A &lt;public&gt; synopsis/.test(browserMovieHtml), 'description must be escaped and in the shared intro');
  assert(/<img class="movie-page-poster"[^>]*data-original-poster-src="https:\/\/poster.test\/early.webp"/.test(browserMovieHtml), 'server poster must carry its original URL for reuse');
  assert(browserMovieHtml.includes('data-server-poster-alternate="https://poster.test/russian.webp"') &&
    !/<img class="movie-page-poster"[^>]*\ssrc=/.test(browserMovieHtml),
    'when both posters exist, browser HTML must allow selection before starting the first image request');
  assert(/class="secondary-button movie-page-rate-trigger movie-page-trailer-button" disabled/.test(browserMovieHtml), 'server trailer slot must be reserved and disabled');
  const telegramMovieResponse = await cachedRuntime.handleRequest(new Request('http://portable.test/movie/cached-movie', {
    headers: { 'User-Agent': 'TelegramBot (like TwitterBot)' }
  }));
  for (const response of [browserMovieResponse, telegramMovieResponse]) {
    assert(response.headers.get('vary')?.toLowerCase().split(/\s*,\s*/).includes('user-agent'), 'Different movie HTML representations must vary by User-Agent');
  }
  const telegramHtml = await telegramMovieResponse.text();
  assert(telegramHtml.includes('property="og:title"') && telegramHtml.includes('property="og:image"'), 'Telegram must receive metadata in the initial HTML');
  assert(!telegramHtml.includes('<script'), 'Telegram preview HTML must work without JavaScript');
  assert(telegramHtml.includes('/og/movie/cached-movie.jpg?v=2') &&
    telegramHtml.includes('property="og:description" content="A &lt;public&gt; synopsis') &&
    !telegramHtml.includes('og:image:width') && !browserMovieHtml.includes('og:image:height'),
  'The preview must lead with the synopsis and avoid fixed dimensions for the poster');
  assert(browserMovieHtml.includes('"@type":"BreadcrumbList"'), 'Movie HTML must expose catalog breadcrumbs');
  assert((await responses[0].text()).includes(movieTitle), 'cached movie must preserve SEO content');

  movieTitle = 'Updated movie';
  const edited = await cachedRuntime.handleRequest(new Request('http://portable.test/movie/cached-movie'));
  assert(documentPayload(await edited.text()).movie.title === movieTitle && documentReads === 2,
    'The next interactive document must include the edit immediately, even while the preview is cached');
  movieTitle = 'Literal </script> marker';
  const escaped = await cachedRuntime.handleRequest(new Request('http://portable.test/movie/cached-movie'));
  assert(documentPayload(await escaped.text()).movie.title === movieTitle, 'Movie text must not terminate the JSON script');
  await fetchMovieBySlugOrId(cacheEnv, { slug: 'cached-movie' });
  assert(movieReads === 1, 'warm SEO read must reuse cached data');
  now += 60001;
  const refreshedMovie = await fetchMovieBySlugOrId(cacheEnv, { slug: 'cached-movie' });
  assert(movieReads === 2 && refreshedMovie.title === movieTitle, 'SEO movie must refresh after one minute');

  await fetchMovieBySlugOrId({ ...cacheEnv, SUPABASE_ANON_KEY: 'other-key' }, { slug: 'cached-movie' });
  await fetchMovieBySlugOrId({ ...cacheEnv, SUPABASE_URL: 'https://other-project.test' }, { slug: 'cached-movie' });
  assert(movieReads === 4, 'SEO cache must isolate projects and API keys');

  movieExists = false;
  assert(await fetchMovieBySlugOrId(cacheEnv, { slug: 'new-movie' }) === null, 'missing movie must remain missing');
  movieExists = true;
  const addedMovie = await fetchMovieBySlugOrId(cacheEnv, { slug: 'new-movie' });
  assert(addedMovie?.title === movieTitle && movieReads === 6, 'a newly added movie must not be hidden by a cached miss');

  failNextRead = true;
  let readFailed = false;
  try {
    await fetchMovieBySlugOrId(cacheEnv, { slug: 'retry-movie' });
  } catch {
    readFailed = true;
  }
  assert(readFailed, 'Supabase failures must still propagate');
  await fetchMovieBySlugOrId(cacheEnv, { slug: 'retry-movie' });
  assert(movieReads === 8, 'a failed read must not poison the cache');

  await fetchMovieBySlugOrId(cacheEnv, { slug: 'oldest-movie' });
  for (let i = 0; i < 100; i += 1) {
    await fetchMovieBySlugOrId(cacheEnv, { slug: `bounded-movie-${i}` });
  }
  const readsBeforeEvictionCheck = movieReads;
  await fetchMovieBySlugOrId(cacheEnv, { slug: 'oldest-movie' });
  assert(movieReads === readsBeforeEvictionCheck + 1, 'SEO cache must evict old entries at its size limit');

  let finalSlug = 'renamed-movie';
  globalThis.fetch = async url => new URL(url).pathname.endsWith('/movie_slug_history')
    ? Response.json(new URL(url).searchParams.get('slug') === 'eq.old-movie' ? [{ movies: { slug: finalSlug } }] : [])
    : Response.json([]);
  for (const [path, destination, method] of [
    ['/movie/old-movie?utm_source=share', '/movie/renamed-movie?utm_source=share', 'GET'],
    ['/movie/old-movie', '/movie/renamed-movie', 'HEAD'],
    ['/movie.html?slug=old-movie&utm_source=share', '/movie/renamed-movie?utm_source=share', 'GET'],
    ['/og/movie/old-movie.jpg?v=2', '/og/movie/renamed-movie.jpg?v=2', 'GET']
  ]) {
    const response = await cachedRuntime.handleRequest(new Request(`http://portable.test${path}`, { method }));
    assert(response.status === 301 && response.headers.get('location') === `http://portable.test${destination}`, `${method} ${path} must redirect to the current URL`);
  }
  finalSlug = 'renamed-again';
  const renamedAgain = await cachedRuntime.handleRequest(new Request('http://portable.test/movie/old-movie'));
  assert(renamedAgain.headers.get('location') === 'http://portable.test/movie/renamed-again', 'Historic URLs must skip intermediate slugs');
  assert((await cachedRuntime.handleRequest(new Request('http://portable.test/movie/unknown-movie'))).status === 404,
    'Only historical slugs should redirect');

  globalThis.fetch = async url => new URL(url).searchParams.get('select').includes('movie_companies')
    ? Response.json({ code: 'PGRST200' }, { status: 400 })
    : Response.json([{ id: 'legacy-id', slug: 'legacy-movie', title: 'Legacy movie' }]);
  const legacyHtml = await (await cachedRuntime.handleRequest(new Request('http://portable.test/movie/legacy-movie'))).text();
  assert(legacyHtml.includes('data-server-rendered="true"') && !legacyHtml.includes('name="movie-company-links"'),
    'A project without the optional company relation must still render the early movie intro');

  const poster = await sharp({ create: { width: 32, height: 48, channels: 3, background: '#402020' } }).webp().toBuffer();
  globalThis.fetch = async url => String(url).includes('/rest/v1/')
    ? Response.json([{ slug: 'preview-smoke', title: 'Preview smoke', poster_url: `${cacheEnv.SUPABASE_URL}/storage/v1/object/public/posters/preview.webp` }])
    : new Response(poster, { headers: { 'Content-Type': 'image/webp' } });
  const previewResponse = await cachedRuntime.handleRequest(new Request('http://portable.test/og/movie/preview-smoke.jpg'));
  const previewBuffer = Buffer.from(await previewResponse.arrayBuffer());
  const previewMetadata = await sharp(previewBuffer).metadata();
  assert(previewResponse.status === 200 && previewResponse.headers.get('content-type') === 'image/jpeg', 'social preview must return JPEG');
  assert(previewMetadata.width === 32 && previewMetadata.height === 48 && !previewMetadata.isProgressive,
    'social preview must preserve proportion and avoid upscaling');
} finally {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
}

const fallbackImage = 'safe-fallback-image';
const previewEnv = {
  ...cacheEnv,
  ASSETS: { fetch: async () => new Response(fallbackImage, { headers: { 'Content-Type': 'image/jpeg' } }) }
};
let previewCase = 0;
async function expectPreviewFallback(posterUrl, fetchPoster, label) {
  const slug = `unsafe-preview-${++previewCase}`;
  let posterReads = 0;
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.origin === cacheEnv.SUPABASE_URL && parsed.pathname === '/rest/v1/movies') {
      return Response.json([{ slug, title: label, poster_url: posterUrl }]);
    }
    posterReads += 1;
    return fetchPoster(url, options);
  };
  const response = await withMutedConsoleError(() => handleMovieSocialImageRequest({
    env: previewEnv, params: { slug }, request: new Request(`http://portable.test/og/movie/${slug}.jpg`)
  }));
  assert(response.status === 200 && await response.text() === fallbackImage, `${label}: safe fallback missing`);
  return posterReads;
}

try {
  const posterUrl = `${cacheEnv.SUPABASE_URL}/storage/v1/object/public/posters/bounded.webp`;
  let chunksRead = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024 * 1024);
  await expectPreviewFallback(posterUrl, () => new Response(new ReadableStream({
    pull(controller) {
      if (chunksRead++ < 64) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancelled = true; }
  })), 'oversized streamed poster');
  assert(cancelled && chunksRead <= 12, `oversized poster: consumed ${chunksRead} MiB chunks without early cancellation`);

  cancelled = false;
  await expectPreviewFallback(posterUrl, () => new Response(new ReadableStream({
    cancel() { cancelled = true; }
  }), { headers: { 'Content-Length': String(16 * 1024 * 1024) } }), 'oversized declared poster');
  assert(cancelled, 'oversized Content-Length must cancel the poster body');

  for (const url of [
    'http://169.254.169.254/latest/meta-data/', 'http://127.0.0.1/private',
    'https://untrusted.test/poster.jpg', `${cacheEnv.SUPABASE_URL}/rest/v1/profiles`,
    `${cacheEnv.SUPABASE_URL}/storage/v1/object/public/avatars/test.jpg`
  ]) {
    const reads = await expectPreviewFallback(url, () => { throw new Error('Forbidden poster fetch'); }, 'untrusted poster URL');
    assert(reads === 0, 'untrusted poster URL must be rejected before fetch');
  }
  let redirectsRejected = false;
  await expectPreviewFallback(posterUrl, (url, options) => {
    redirectsRejected = options.redirect === 'error';
    return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/' } });
  }, 'redirecting poster');
  assert(redirectsRejected, 'poster redirects must not be followed');

  const started = performance.now();
  let deadline;
  try {
    await Promise.race([
      expectPreviewFallback(posterUrl, (url, options) => new Response(new ReadableStream({
        start(controller) {
          options.signal?.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
        }
      })), 'stalled poster body'),
      new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Poster body deadline missing')), 8000); })
    ]);
  } finally {
    clearTimeout(deadline);
  }
  assert(performance.now() - started < 8000, 'poster deadline must cover body consumption');

  const largePixels = await sharp({ create: { width: 3000, height: 3000, channels: 3, background: '#402020' } }).png().toBuffer();
  await expectPreviewFallback(posterUrl, () => new Response(largePixels), 'excessive poster pixel count');
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Portable runtime smoke passed (20 concurrent movie GET/HEAD requests: 1 Supabase read).');
