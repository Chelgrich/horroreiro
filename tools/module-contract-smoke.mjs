import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { supabaseBrowserSdk } from '../client-assets.js';
import { createCatalogCardController } from '../catalog-cards.js';
import { createCatalogRenderController } from '../catalog-render.js';
import { doesMovieMatchCatalogFilters, filterCatalogMovies, getCatalogFilterStateSnapshot } from '../catalog-filters.js';
import { createMovieSearch, highlightMovieSearchText } from '../movie-search.js';
import { createMoviePageSimilarController } from '../movie-page-similar.js';
import { createAdminActionTools } from '../admin-actions.js';
import { createMovieUserStateController } from '../movie-user-state.js';
import { createMoviePageOrchestratorController } from '../movie-page-orchestrator.js';
import { createMoviePageShellController } from '../movie-page-shell.js';
import { createProfileSettingsActions } from '../profile-settings-actions.js';
import { createMovieEditorController } from '../movie-editor.js';

// Missing internal wiring must not look like successful persistence or empty data.
let successCount = 0;
let syncCount = 0;
const requestSet = new Set();
const failures = [];
const context = {
  getCurrentUser: () => ({ id: 'user' }),
  getCurrentUserRating: () => null,
  getRatingRequestSet: () => requestSet,
  getWatchlistRequestSet: () => requestSet,
  isMovieWatchedByCurrentUser: () => false,
  hasMovieWatchlistRecord: () => false,
  syncCatalogSnapshot: () => { syncCount += 1; },
  rerenderRatingChange: () => { successCount += 1; },
  rerenderWatchlistToggle: () => { successCount += 1; },
  showRatingFeedback: () => { successCount += 1; },
  showWatchlistFeedback: () => { successCount += 1; },
  onSaveRatingError: error => failures.push(error),
  onRemoveRatingError: error => failures.push(error),
  onWatchlistToggleError: error => failures.push(error)
};
const mutations = createMovieUserStateController(context);
await mutations.saveUserMovieRating('movie', 8);
await mutations.removeUserMovieRating('movie');
await mutations.toggleMovieWatchlist('movie');
assert.equal(successCount, 0, 'Missing write adapters must never report success');
assert.equal(syncCount, 0, 'Missing write adapters must not advance snapshots');
assert.equal(failures.length, 3);
assert(failures.every(error => error instanceof TypeError));
assert.equal(requestSet.size, 0, 'Failed mutations must release the retry guard');
await assert.rejects(mutations.runMovieMutationWithUiSync({ movieId: 'movie', requestSet }), TypeError);

assert.throws(() => createCatalogCardController({}).createMovieCardRenderContext(), TypeError);
assert.throws(() => createCatalogRenderController({}).sortMoviesWithinMonth(
  [{ id: 'one' }, { id: 'two' }], 'rating'
), TypeError, 'Missing ratings must not silently become zero during sorting');
for (const filterState of [
  { hasRatingRange: true, ratingFrom: 7, ratingTo: 10 },
  { hasYearRange: true, yearFrom: 2020, yearTo: 2030 },
  { reviewedOnly: true },
  { hasCurrentUser: true, hasWatchlistFilter: true, selectedWatchlist: 'in_watchlist' }
]) {
  assert.throws(() => doesMovieMatchCatalogFilters({ id: 'movie' }, filterState, {}, {}), TypeError);
}
assert.equal(doesMovieMatchCatalogFilters({ id: 'movie' }, { hasRatingRange: true, ratingFrom: 7, ratingTo: 10 }, {
  getMovieAverageRating: () => 8
}, {}), true, 'Valid rating filters retain their behavior');
assert.throws(() => createAdminActionTools({}).buildManualSimilarAuditReport(), TypeError);

const insidious = { id: 'one', title: 'Астрал', original_title: 'Insidious', director: 'Джеймс Ван', year: 2010 };
const sequel = { id: 'two', title: 'Астрал: Глава 2', original_title: 'Insidious: Chapter 2' };
const it = { id: 'three', title: 'Оно', original_title: 'It', search_aliases: ['Клоун Пеннивайз'] };
for (const query of ['fcnhfk', 'штышвшщгы', 'асртал', 'астал', 'астраал', 'астрол', 'Джеймс', 'астрал джеймс', 'Insidious ДЖЕЙМС']) {
  assert(createMovieSearch(query).match(insidious), `Expected a match for ${query}`);
}
assert.equal(createMovieSearch('ас').match(insidious), null);
assert.equal(createMovieSearch('In').match(insidious), null);
assert.equal(createMovieSearch('Ит').match(it), null);
assert.equal(createMovieSearch('It').match(it)?.rank, 0);
assert.equal(createMovieSearch('астрал 3').match(sequel), null);
assert.equal(createMovieSearch('пенниваиз').match(it)?.alias, 'Клоун Пеннивайз');
const shortPrefix = createMovieSearch('сант');
assert.equal(shortPrefix.match({ title: 'Колония', director: 'Сан Хо Ён' }), null);
assert.equal(shortPrefix.match({ title: 'Проклятие Сальмокджи', director: 'Ли Сан-мин' }), null);
assert(shortPrefix.match({ title: 'Сантафобия' }));
assert(shortPrefix.match({ director: 'Джейкоб Сантана' }));
assert(shortPrefix.match({ director: 'Сантьяго Альварадо' }));
assert(createMovieSearch('пилв').match({ title: 'Пила' }));
const corrected = createMovieSearch('fcnhfk');
assert(corrected.match(insidious).rank < corrected.match(sequel).rank);
const escapeText = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
assert.equal(highlightMovieSearchText('Астрал & <3', corrected.match(insidious).words, escapeText), '<mark>Астрал</mark> &amp; &lt;3');
assert.equal(highlightMovieSearchText('Чёрный лес', ['черн'], escapeText), '<mark>Чёрный</mark> лес');

const similar = createMoviePageSimilarController({
  createMovieSearch: query => createMovieSearch(query, { includeYear: true }),
  getManualSimilarMovieLabel: movie => movie.title,
  normalizeManualSimilarMovieIds: ids => ids
});
const movies = [sequel, it, insidious];
assert.deepEqual(similar.getMoviePageSimilarSearchSuggestions({ movies, query: 'ас' }), []);
assert.deepEqual(similar.getMoviePageSimilarSearchSuggestions({ movies, query: 'fcnhfk' }), [insidious, sequel]);
assert.deepEqual(similar.getMoviePageSimilarSearchSuggestions({ movies, query: 'fcnhfk 2010' }), [insidious]);
assert.deepEqual(similar.getMoviePageSimilarSearchSuggestions({ movies, query: 'fcnhfk', selectedMovieIds: ['one'] }), [sequel]);
assert.deepEqual(filterCatalogMovies(movies, getCatalogFilterStateSnapshot({ searchQuery: 'fcnhfk', selectedGenre: 'Horror' }), {
  matchSearch: corrected.match,
  getCatalogMovieMeta: movie => ({ genreNames: new Set(movie === sequel ? ['Horror'] : []) })
}), [sequel]);

const page = createMoviePageOrchestratorController({ location: { pathname: '/movie/fixture', search: '' } });
await assert.rejects(page.initMoviePage({}), TypeError, 'Missing session/data initialization cannot silently succeed');

const movie = { id: 'movie' };
const companyRows = [{ role: 'production' }];
const initialCompanyRows = createMoviePageShellController().getInitialMovieCompanyRows;
const companySnapshot = JSON.stringify({ id: movie.id, source: [null, null, null], rows: companyRows });
assert.equal(initialCompanyRows({ id: 'wrong' }, companySnapshot), null);
assert.equal(initialCompanyRows({ ...movie, production: ['Changed'] }, companySnapshot), null);
assert.equal(initialCompanyRows(movie, 'invalid JSON'), null);

const movieStartup = await readFile(new URL('../movie-warm-start.js', import.meta.url), 'utf8');
function firstPosterPreference(userId, hint) {
  const localStorage = { horroreiro_movie_poster_preference: JSON.stringify(hint) };
  if (userId) localStorage['sb-fixture-auth-token'] = JSON.stringify({ user: { id: userId } });
  localStorage.getItem = key => localStorage[key] ?? null;
  const context = vm.createContext({ localStorage, POSTER_PREFERENCE_KEY: 'horroreiro_movie_poster_preference' });
  for (const name of ['parseJson', 'readPosterPreference']) {
    const start = movieStartup.indexOf(`  function ${name}(`);
    vm.runInContext(movieStartup.slice(start, movieStartup.indexOf('\n  }', start) + 4), context);
  }
  return context.readPosterPreference();
}
const savedPosterPreference = { userId: 'viewer', preferRussianPosters: true };
assert.equal(firstPosterPreference('viewer', savedPosterPreference), true);
assert.equal(firstPosterPreference('viewer', { ...savedPosterPreference, preferRussianPosters: false }), false);
assert.equal(firstPosterPreference('other-viewer', savedPosterPreference), null);
assert.equal(firstPosterPreference(null, savedPosterPreference), false);
let currentMovie;
const moviePageEvents = [];
const moviePageBindings = {
  fetchPayloadByRouteParams: async () => movie,
  getAreDirectorsAvailable: () => false,
  getAreCompaniesAvailable: () => true,
  getInitialCompanyRows: value => initialCompanyRows(value, companySnapshot),
  ensureCompanyItemsLoaded() { throw Error('Unexpected separate company request'); },
  getCurrentMovieId: () => currentMovie?.id,
  getCurrentMovie: () => currentMovie,
  setCurrentMovie: value => { currentMovie = value; },
  resetComposerState() {},
  createSessionCacheEntry: () => null,
  getActiveSessionCacheSignature: () => '',
  renderMoviePage: value => moviePageEvents.push(['render', value.movie_companies]),
  loadDeferredSections: async () => {},
  onCompanyLoadError: error => moviePageEvents.push(['error', error])
};
await page.loadMoviePageByRouteParams({ slug: 'fixture' }, moviePageBindings);
assert.deepEqual(moviePageEvents, [['render', companyRows]], 'Server company links are ready at first render');

const refreshResponse = Promise.withResolvers();
const refreshedMovie = { id: movie.id, production: ['Changed'] };
moviePageEvents.length = 0;
const refresh = page.loadMoviePageByRouteParams({ slug: 'fixture' }, {
  ...moviePageBindings,
  fetchPayloadByRouteParams: async () => refreshedMovie,
  ensureCompanyItemsLoaded: async value => { value.movie_companies = await refreshResponse.promise; }
});
await Promise.resolve();
assert.deepEqual(moviePageEvents, [], 'A stale company snapshot must not produce an incomplete render');
refreshResponse.resolve([]);
await refresh;
assert.deepEqual(moviePageEvents, [['render', []]]);

const heldDiscussion = Promise.withResolvers();
const socialEvents = [];
const socialLoad = page.loadDeferredMoviePageSections(movie, {
  getCurrentMovieId: () => movie.id,
  loadSimilarMovies: async () => {},
  fetchDiscussion: () => { socialEvents.push('fetch discussion'); return heldDiscussion.promise; },
  renderReviewsSection: () => socialEvents.push('render reviews'),
  renderCommentsSection: () => socialEvents.push('render comments'),
  syncCatalogSnapshot() {},
  persistSessionCache() {}
});
await Promise.resolve();
assert.deepEqual(socialEvents, ['fetch discussion'], 'One discussion read starts before the sections render');
heldDiscussion.resolve();
await socialLoad;
assert.deepEqual(socialEvents, ['fetch discussion', 'render reviews', 'render comments']);

const partialReturn = [];
await page.loadMoviePageByRouteParams({ slug: 'fixture' }, {
  ...moviePageBindings,
  createSessionCacheEntry: () => ({ signature: 'same' }),
  getActiveSessionCacheSignature: () => 'same',
  setActiveSessionCacheSignature() {},
  hasRenderedMoviePage: () => false,
  renderMoviePage: (_, options) => partialReturn.push(options.socialLoading),
  loadDeferredSections: async () => { partialReturn.push('reload social'); }
}, { skipRenderIfCacheFresh: true });
assert.deepEqual(partialReturn, [true, 'reload social'], 'An incomplete warm restore must finish loading social data');

let avatarWrites = 0;
const settings = createProfileSettingsActions({
  supabaseClient: { storage: { from: () => { avatarWrites += 1; throw Error('unexpected write'); } } }
});
// Call the real write with no session adapter: it must fail before touching Storage.
await assert.rejects(settings.uploadAvatarBlob({ type: 'image/jpeg' }), TypeError);
assert.equal(avatarWrites, 0);
const missingSubmit = await createMovieEditorController({}).submitMovieFormEvent({
  setSubmittingState() {}, setStatus() {}
});
assert(missingSubmit.error instanceof TypeError, 'A missing movie create adapter must not report a successful form submission');

const loader = await readFile(new URL('../app-script-loader.js', import.meta.url), 'utf8');
const startup = vm.createContext({ window: {}, markAppStarted() {} });
for (const name of ['mountSharedLayout', 'runAppRuntime']) {
  const start = loader.indexOf(`  function ${name}(`);
  const end = loader.indexOf('\n  function ', start + 1);
  vm.runInContext(loader.slice(start, end), startup);
}
assert.throws(() => startup.mountSharedLayout(), /mountSharedHeader/);
startup.window.HorroreiroApp = { init() { throw Error('Legacy init must not replace a missing runtime'); } };
assert.throws(() => startup.runAppRuntime(), /run/);

const advanceLoader = () => new Promise(resolve => setImmediate(resolve));
const layoutMethods = ['mountSharedHeader', 'mountSharedAuthModal', 'mountSharedDisplayNameModal', 'mountSharedFooter'];
const appScriptUrl = '/app-assets/confirmed-build?file=app.js';
const sdkScriptUrl = `/${supabaseBrowserSdk}`;
for (const [htmlPreloads, expectedNewPreloads, legacyBoot = false] of [
  [[], [sdkScriptUrl, appScriptUrl]],
  [[sdkScriptUrl, appScriptUrl], []],
  [[sdkScriptUrl, '/app-assets/other-build?file=app.js'], [appScriptUrl], true]
]) {
  const preloads = [];
  const scripts = [];
  const startupEvents = [];
  let runtimeOptions;
  let releaseEnv;
  const envReady = new Promise(resolve => { releaseEnv = resolve; });
  const configReady = Promise.withResolvers();
  const config = { APP_BUILD_VERSION: 'confirmed-build', SUPABASE_ANON_KEY: 'public-fixture-key' };
  vm.runInNewContext(loader, {
    window: {
      __ENV_READY__: envReady,
      __APP_CONFIG_READY__: legacyBoot ? undefined : configReady.promise,
      __APP_ENV__: config,
      location: new URL('https://fixture.test/'),
      addEventListener() {},
      SharedLayout: Object.fromEntries(layoutMethods.map(name => [name, () => {}])),
      HorroreiroPageRuntime: { run(_app, options) { runtimeOptions = options; } }
    },
    localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null },
    AbortController, setTimeout, clearTimeout,
    fetch(url, { credentials, headers }) {
      assert.equal(url, '/supabase/rest/v1/rpc/get_catalog_page_snapshot?p_page=1');
      assert.equal(credentials, 'omit');
      assert.equal(headers.apikey, 'public-fixture-key');
      startupEvents.push('catalog-data');
      return Promise.resolve({ ok: true, json: async () => ({ page: 1 }) });
    },
    document: {
      createElement: tag => ({ tag }),
      head: {
        querySelectorAll: () => htmlPreloads.map(href => ({ getAttribute: () => href })),
        appendChild: link => preloads.push(link)
      },
      body: { dataset: { appPage: 'catalog' }, appendChild(script) {
        scripts.push(script);
        startupEvents.push('script');
      } }
    }
  });
  await advanceLoader();
  assert.deepEqual(startupEvents, [], 'Both startup paths wait for configuration');
  configReady.resolve(config);
  await advanceLoader();
  assert.deepEqual(startupEvents, legacyBoot ? [] : ['catalog-data'], 'The public request starts while styles are pending');
  assert.equal(scripts.length, 0, 'Interface execution still waits for styles');
  releaseEnv();
  await advanceLoader();
  assert.equal(startupEvents[0], 'catalog-data', 'The public page request starts before interface scripts');
  assert.deepEqual(preloads.map(link => [link.rel, link.as, link.href]),
    expectedNewPreloads.map(href => ['preload', 'script', href]));
  scripts.find(script => script.src.endsWith('file=shared-layout.js')).onload();
  await advanceLoader();
  scripts.find(script => script.src.endsWith('file=custom-select.js')).onload();
  scripts.find(script => script.src.endsWith('file=app-page-runtime.js')).onload();
  await advanceLoader();
  assert.equal(scripts.at(-1).src, sdkScriptUrl, 'Only the SDK executes while it is pending');
  assert(!scripts.some(script => script.src === appScriptUrl));
  scripts.at(-1).onload();
  await advanceLoader();
  assert.equal(scripts.at(-1).src, appScriptUrl, 'App executes using its preload URL after the SDK');
  scripts.at(-1).onload();
  await advanceLoader();
  assert.equal((await runtimeOptions.catalogFirstPageRequest).page, 1);
  assert.equal(startupEvents.filter(event => event === 'catalog-data').length, 1);
}

const eligibility = vm.createContext({ needsCustomSelect: true, window: { location: new URL('https://fixture.test/') },
  localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null } });
const eligibilityStart = loader.indexOf('  function canPrefetchCatalogFirstPage(');
const eligibilityEnd = loader.indexOf('\n  function ', eligibilityStart + 1);
vm.runInContext(loader.slice(eligibilityStart, eligibilityEnd), eligibility);
assert.equal(eligibility.canPrefetchCatalogFirstPage(), true);
eligibility.window.location = new URL('https://fixture.test/?page=2');
assert.equal(eligibility.canPrefetchCatalogFirstPage(), false);
eligibility.window.location = new URL('https://fixture.test/');
eligibility.localStorage.getItem = () => '{"withReviews":true}';
assert.equal(eligibility.canPrefetchCatalogFirstPage(), false);
eligibility.localStorage.getItem = () => null;
eligibility.sessionStorage.getItem = () => '{"version":9}';
assert.equal(eligibility.canPrefetchCatalogFirstPage(), false);

const profilePreloads = [];
const profileId = '00000000-0000-0000-0000-000000000001';
const profileConfig = { SUPABASE_URL: 'https://public.supabase.co', SUPABASE_ANON_KEY: 'public-fixture-key' };
const profileRecord = { id: profileId, default_display_name: 'profile001' };
const profileLoader = vm.createContext({
  window: { location: new URL('https://fixture.test/user/profile001'), setTimeout, clearTimeout },
  document: { querySelector: () => ({ content: profileId, dataset: { profileHandle: 'profile001' } }) },
  localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null },
  shouldUseLocalDevEnv: false, URL, URLSearchParams, AbortController,
  parseJson: JSON.parse, getStorageValue: (storage, key) => storage.getItem(key),
  async fetch(url, { credentials, headers }) {
    assert.equal(credentials, 'omit');
    assert.equal(headers.apikey, 'public-fixture-key');
    profilePreloads.push(url);
    return { ok: true, json: async () => url.includes('/profiles?') ? [profileRecord] : { movies: [] } };
  }
});
const bootSource = await readFile(new URL('../boot-loader.js', import.meta.url), 'utf8');
const profileBootStart = bootSource.indexOf('    function prepareProfileStartup(');
vm.runInContext(bootSource.slice(profileBootStart, bootSource.indexOf('\n    function applyEnvAndLoadStyles(', profileBootStart)),
  profileLoader);
profileLoader.prepareProfileStartup(profileConfig);
assert.equal(profilePreloads.length, 2, 'The cold profile reads start in boot');
const earlyProfile = profileLoader.window.__HORROREIRO_START_PROFILE__();
assert.equal(earlyProfile.profileId, profileId);
assert.equal(profileLoader.window.__HORROREIRO_START_PROFILE__(), earlyProfile, 'The page loader reuses both promises');
assert.equal(await earlyProfile.identity, profileRecord);
assert.deepEqual(await earlyProfile.activity, { movies: [] });
profileLoader.sessionStorage.getItem = () => '{"user:/user/profile001":{}}';
profileLoader.prepareProfileStartup(profileConfig);
assert.equal(profilePreloads.length, 2, 'A saved view waits for the warm-start decision');
profileLoader.window.__HORROREIRO_PAGE_WARM_START__ = {};
assert.equal(profileLoader.window.__HORROREIRO_START_PROFILE__(), null);
assert.equal(profilePreloads.length, 2, 'Warm returns skip the guest reads');
delete profileLoader.window.__HORROREIRO_PAGE_WARM_START__;
const deferredProfile = profileLoader.window.__HORROREIRO_START_PROFILE__();
assert.equal(profilePreloads.length, 4, 'An unusable snapshot lets the app start the deferred reads once');
assert.equal(profileLoader.window.__HORROREIRO_START_PROFILE__(), deferredProfile);
await Promise.all([deferredProfile.identity, deferredProfile.activity]);
delete profileLoader.window.__HORROREIRO_START_PROFILE__;
profileLoader.sessionStorage.getItem = () => null;
profileLoader.localStorage.getItem = key => key === 'sb-public-auth-token' ? 'viewer-session' : null;
profileLoader.prepareProfileStartup(profileConfig);
assert.equal(profileLoader.window.__HORROREIRO_START_PROFILE__, undefined);
profileLoader.localStorage.getItem = () => null;
profileLoader.window.location = new URL('https://fixture.test/user/different');
profileLoader.prepareProfileStartup(profileConfig);
assert.equal(profileLoader.window.__HORROREIRO_START_PROFILE__, undefined);
assert.equal(profilePreloads.length, 4, 'Signed-in visitors and mismatched routes skip the guest reads');

const appSource = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const cardsStartup = vm.createContext({
  catalogCardControllerPromise: null,
  catalogCardController: null,
  getLazyFeatureModuleUrl: file => file,
  importModule: async () => ({ createCatalogCardController }),
  async loadMovieSearchTools() {
    await new Promise(setImmediate);
    cardsStartup.movieSearch = createMovieSearch;
  },
  getCatalogCardControllerContext: () => ({ getCatalogSearch: query => cardsStartup.movieSearch(query) })
});
const loadCardsStart = appSource.indexOf('function loadCatalogCardController(');
vm.runInContext(appSource.slice(loadCardsStart, appSource.indexOf('\n}', loadCardsStart) + 2)
  .replace('import(', 'importModule('), cardsStartup);
const filmographyCards = await cardsStartup.loadCatalogCardController();
assert.equal(filmographyCards.createMovieCardRenderContext('').match(insidious), null,
  'A direct filmography load has the card search dependency');
const detailRequests = [];
const documentMovie = { id: 'public-id', slug: 'public-slug', title: 'From HTML' };
const detailScope = vm.createContext({
  APP_BUILD_VERSION: 'fixture-build',
  document: {
    querySelector: () => ({ content: 'fixture-build' }),
    getElementById: () => ({ textContent: JSON.stringify({ movie: documentMovie }) })
  },
  currentUser: null,
  shouldUseAuthenticatedUi: () => Boolean(detailScope.currentUser),
  isMoviePagePayloadRpcAvailable: true,
  normalizeMoviePagePayload: JSON.parse,
  applyMoviePagePayload: ({ movie, current_user_rating }, options) => ({ movie, current_user_rating, ...options }),
  getAuthSessionController: () => ({ captureSession: () => ({ isCurrent: () => true }) }),
  supabaseClient: {
    from(table) {
      detailRequests.push(table);
      return this;
    },
    select(fields) {
      assert(!fields.includes('title'), 'Viewer reads must not request public movie fields');
      return this;
    },
    eq(field, value) {
      detailRequests.push([field, value]);
      return this;
    },
    maybeSingle: async () => ({ data: { movie_ratings: [{ rating: 7 }] } }),
    rpc: async name => {
      detailRequests.push(name);
      return { data: { movie: { ...documentMovie, title: 'Live refresh' } } };
    }
  }
});
for (const name of ['readDocumentMoviePagePayload', 'fetchMoviePagePayloadByRouteParams']) {
  const start = appSource.indexOf(`async function ${name}(`);
  vm.runInContext(appSource.slice(start, appSource.indexOf('\n}', start) + 2), detailScope);
}
const detailRoute = { slug: documentMovie.slug };
assert.equal((await detailScope.fetchMoviePagePayloadByRouteParams(detailRoute, { initialDocument: true })).movie.title, 'From HTML');
assert.deepEqual(detailRequests, []);
assert.equal((await detailScope.fetchMoviePagePayloadByRouteParams({ slug: 'other' }, { initialDocument: true })).movie.title, 'Live refresh');
assert.equal((await detailScope.fetchMoviePagePayloadByRouteParams(detailRoute)).movie.title, 'Live refresh');
assert.deepEqual(detailRequests.splice(0), ['get_movie_page_payload', 'get_movie_page_payload']);
detailScope.currentUser = { id: 'viewer' };
const initialDetail = await detailScope.fetchMoviePagePayloadByRouteParams(detailRoute, { initialDocument: true });
assert.equal(initialDetail.current_user_rating.rating, 7);
assert.deepEqual(detailRequests, ['movies', ['id', 'public-id'], ['movie_ratings.user_id', 'viewer'], ['movie_watchlist.user_id', 'viewer']]);

const versionKey = 'horroreiro_app_build_version';
function bootWithStoredVersion(savedBuildVersion, {
  denyRead = false, denyWrite = false, isFallback = false, initialPath = '/?page=2#anchor'
} = {}) {
  const storage = { horroreiro_fixture: 'existing preference', 'sb-fixture-auth-token': 'synthetic-session' };
  if (savedBuildVersion) storage[versionKey] = savedBuildVersion;
  Object.defineProperties(storage, {
    getItem: { value(key) { if (denyRead) throw Error('Storage blocked'); return this[key] ?? null; } },
    setItem: { value(key, value) { if (denyWrite) throw Error('Storage blocked'); this[key] = value; } },
    removeItem: { value(key) { delete this[key]; } }
  });
  const replacements = [];
  const initializedUrls = [];
  let authUiLoads = 0;
  const location = new URL('https://fixture.test/?page=2#anchor');
  location.replace = target => replacements.push(target);
  const session = new Map([['horroreiro_stylesheet_cache_v1', 'current styles'], ['horroreiro_catalog_dom_snapshot', 'old snapshot']]);
  const ctx = vm.createContext({
    appEnv: { isFallback }, APP_BUILD_VERSION: 'next-build', APP_VERSION_STORAGE_KEY: versionKey, localStorage: storage,
    sessionStorage: session, console: { warn() {} }, window: { location }, URL, URLSearchParams,
    initialAuthUrl: new URL(initialPath, location).href,
    loadProfileUtils() {}, loadAuthSessionController() {}, loadAccountHeaderController() {},
    loadAuthUiController() {
      authUiLoads += 1;
      return Promise.resolve({ initializeRedirect: url => initializedUrls.push(url) });
    },
    bindWindowScrollIntentTracker() {}, bindCustomSelectGlobalEvents() {}, initCustomSelects() {},
    initCurrentPageLinkGuard() {}, bindSharedUiEvents() {}, bindSecondaryPageSnapshotEvents() {}
  });
  for (const name of ['rememberAppBuildVersion', 'initSharedApp', 'needsAuthRedirectUi']) {
    const start = appSource.lastIndexOf('\n', appSource.indexOf(`function ${name}(`)) + 1;
    vm.runInContext(appSource.slice(start, appSource.indexOf('\n}', start) + 2), ctx);
  }
  return { init: ctx.initSharedApp, storage, replacements, initializedUrls, session, get authUiLoads() { return authUiLoads; } };
}
const firstVisit = bootWithStoredVersion(null);
assert.equal(await firstVisit.init(), true, 'A missing saved build initializes without navigating again');
assert.equal(firstVisit.storage[versionKey], 'next-build');
assert.equal(firstVisit.storage.horroreiro_fixture, 'existing preference');
assert.deepEqual(firstVisit.replacements, []);
assert.deepEqual(firstVisit.initializedUrls, []);
assert.equal(firstVisit.authUiLoads, 0, 'Ordinary startup must not fetch auth UI');
const upgrade = bootWithStoredVersion('previous-build');
assert.equal(await upgrade.init(), true, 'A new build must continue startup in the current document');
assert.deepEqual(upgrade.replacements, []);
assert.deepEqual(upgrade.initializedUrls, []);
for (const initialPath of ['/?auth_action=password-recovery', '/?code=test', '/?token_hash=test&type=signup',
  '/#access_token=test&refresh_token=test&type=recovery', '/#error_code=otp_expired']) {
  const callback = bootWithStoredVersion(null, { initialPath });
  assert.equal(await callback.init(), true);
  assert.equal(callback.authUiLoads, 1);
  assert.deepEqual(callback.initializedUrls, [new URL(initialPath, 'https://fixture.test').href],
    'Use the captured callback URL even after the SDK changes the location');
}
assert.equal(upgrade.storage[versionKey], 'next-build');
assert.equal(upgrade.storage.horroreiro_fixture, 'existing preference');
assert.equal(upgrade.session.get('horroreiro_stylesheet_cache_v1'), 'current styles');
assert.equal(upgrade.session.get('horroreiro_catalog_dom_snapshot'), 'old snapshot');
assert.equal(upgrade.storage['sb-fixture-auth-token'], 'synthetic-session');
for (const savedBuild of [null, 'previous-build']) {
  const fallback = bootWithStoredVersion(savedBuild, { isFallback: true });
  assert.equal(await fallback.init(), true, 'A fallback environment cannot trigger an upgrade reset');
  assert.equal(fallback.storage[versionKey], savedBuild ?? undefined);
  assert.equal(fallback.storage.horroreiro_fixture, 'existing preference');
  assert.deepEqual(fallback.replacements, []);
}
for (const options of [{ denyRead: true }, { denyWrite: true }]) {
  const blocked = bootWithStoredVersion('previous-build', options);
  assert.equal(await blocked.init(), true, 'Storage failure cannot block startup or repeat navigation');
  assert.deepEqual(blocked.replacements, []);
}
console.log('Module contract smoke passed.');
