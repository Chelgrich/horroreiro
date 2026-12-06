import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createCompanyPagesController } from '../company-pages.js';
import { createDirectorPageController } from '../director-page.js';
import { createNotificationsPageController } from '../notifications-page.js';
import { createProfileDataActions } from '../profile-data-actions.js';

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
function functionSource(name) {
  const start = source.lastIndexOf('\n', source.indexOf(`function ${name}(`)) + 1;
  const end = source.indexOf('\n}', start) + 2;
  assert.ok(start > 0 && end > start, `Missing function ${name}`);
  return source.slice(start, end);
}

const movieSelects = vm.createContext();
for (const name of ['MOVIE_CATALOG_LINK_COLUMNS', 'MOVIE_CATALOG_LIST_SELECT', 'MOVIE_CATALOG_SELECT']) {
  const declaration = source.match(new RegExp('const ' + name + ' = `[^`]*`;'))?.[0];
  assert.ok(declaration, `Missing ${name}`);
  vm.runInContext(declaration, movieSelects);
}
vm.runInContext(functionSource('getMovieSelectByPurpose'), movieSelects);
const catalogFields = movieSelects.getMovieSelectByPurpose();
for (const field of ['id', 'slug', 'title', 'original_title', 'director', 'search_aliases', 'year', 'release_year', 'release_month',
  'sort_order', 'runtime_minutes', 'formats', 'tags_perceived', 'poster_url', 'movie_genres', 'movie_countries']) {
  assert.match(catalogFields, new RegExp(`\\b${field}\\b`));
}
for (const field of ['kinopoisk_url', 'imdb_url', 'letterboxd_url', 'rottentomatoes_url', 'position']) {
  assert.doesNotMatch(catalogFields, new RegExp(`\\b${field}\\b`));
}

let visibleIds = ['one', 'two'];
let completeLinks;
const linkQueries = [];
const linkWrites = [];
const linkClient = { from: () => ({
  select() { return this; },
  in(_field, ids) {
    linkQueries.push([...ids]);
    return new Promise(resolve => { completeLinks = resolve; });
  }
}) };
const linkSandbox = vm.createContext({
  console: { warn() {} },
  catalogMovieIndexRevision: 'links-revision',
  catalogMovieLinksById: new Map(),
  getRenderedCatalogMovieIds: () => visibleIds,
  getCatalogMovieById: id => ({ id }),
  MOVIE_CATALOG_LINKS_SELECT: 'id,kinopoisk_url,imdb_url,letterboxd_url,rottentomatoes_url',
  getPublicCatalogClient: () => linkClient,
  catalogReturnCacheTools: { writeSharedCatalogLinks: (revision, rows) => linkWrites.push({ revision, rows }) },
  throwIfSupabaseError(error) { if (error) throw error; },
  container: { querySelectorAll: () => [] },
  getCatalogCardController: () => ({}),
  document: { createElement: () => ({}) },
  syncOpenExternalLinksLayouts() {}, persistCatalogSessionSnapshot() {}
});
for (const name of ['needsCatalogMovieLinkLookup', 'persistSharedCatalogLinks', 'loadCatalogPageMovieLinks']) {
  vm.runInContext(functionSource(name), linkSandbox);
}
const firstLinks = linkSandbox.loadCatalogPageMovieLinks();
await linkSandbox.loadCatalogPageMovieLinks();
assert.deepEqual(linkQueries, [['one', 'two']], 'Visible cards share one in-flight links batch');
const firstLink = { id: 'one', kinopoisk_url: null, imdb_url: 'https://example.test/one', letterboxd_url: null, rottentomatoes_url: null };
completeLinks({ data: [firstLink] });
await firstLinks;
assert.equal(linkWrites[0].revision, 'links-revision');
assert.equal(linkWrites[0].rows[0], firstLink);
assert.equal(linkWrites[0].rows.length, 1, 'Only returned public rows may enter shared storage');
await linkSandbox.loadCatalogPageMovieLinks();
assert.equal(linkQueries.length, 1, 'Cache both found links and unavailable rows');
visibleIds = ['three'];
const failedLinks = linkSandbox.loadCatalogPageMovieLinks();
completeLinks({ error: new Error('Offline') });
await failedLinks;
assert.equal(linkWrites.length, 1, 'A failed batch must not publish link data');
const retriedLinks = linkSandbox.loadCatalogPageMovieLinks({ retry: true });
completeLinks({ data: [{ id: 'three', imdb_url: 'https://example.test/three' }] });
await retriedLinks;
assert.equal(linkSandbox.catalogMovieLinksById.get('three').row.id, 'three');

const requests = [];
const sharedIndexWrites = [];
let liveIndexRevision = 'verified';
let failPage = null;
let pausePage = null;
const fixtures = {};
let authGeneration = 0;
let mutationStamp = '';
let sharedReviewSummary = null;
const makeRows = count => Array.from({ length: count }, (_, i) => ({
  id: String(i).padStart(5, '0'), movie_id: `movie-${i}`, user_id: 'user-a',
  title: 'Same title', rating: i < 1000 ? 1 : 10, created_at: '2026-01-01', updated_at: '2026-01-01'
}));

function query(table) {
  const filters = [];
  const orders = [];
  const embeddedOrders = [];
  let offset = 0;
  let limit = 1000;
  let isPaged = false;
  let select;
  let idCount;
  const builder = {
    select(value) { select = value; return this; },
    eq(key, value) { filters.push(row => row[key] === value); return this; },
    in(key, values) { idCount = values.length; filters.push(row => values.includes(row[key])); return this; },
    order(key, options = {}) {
      if (options.foreignTable) embeddedOrders.push([options.foreignTable, key]);
      else orders.push([key, options.ascending !== false]);
      return this;
    },
    range(from, to) { offset = from; limit = Math.min(1000, to - from + 1); isPaged = true; return this; },
    limit(size) { limit = size; return this; },
    retry(enabled) { assert.equal(enabled, false); return this; },
    async then(resolve, reject) {
      try {
        requests.push({ table, offset, limit, select, orders, embeddedOrders, idCount, isPaged });
        if (pausePage?.table === table && pausePage.offset === offset &&
            (pausePage.paged === undefined || pausePage.paged === isPaged)) await pausePage.wait;
        if (failPage?.table === table && failPage.offset === offset && failPage.remaining !== 0) {
          if (failPage.remaining > 0) failPage.remaining -= 1;
          return resolve({ data: null, error: { message: 'Page failed' }, status: failPage.status ?? 403 });
        }
        const rows = (fixtures[table] || []).filter(row => filters.every(filter => filter(row)));
        rows.sort((a, b) => {
          for (const [key, ascending] of orders) {
            const compared = String(a[key] ?? '').localeCompare(String(b[key] ?? ''));
            if (compared) return ascending ? compared : -compared;
          }
          return 0;
        });
        return resolve({ data: rows.slice(offset, offset + limit), error: null });
      } catch (error) { return reject(error); }
    }
  };
  return builder;
}

const sandbox = vm.createContext({
  getAuthSessionController: () => ({ captureSession: () => {
    const version = authGeneration;
    return { isCurrent: () => version === authGeneration };
  } }),
  console: { error() {}, warn() {} },
  setTimeout: callback => setImmediate(callback),
  supabaseClient: { from: query },
  getPublicCatalogClient: () => ({ from: query }),
  currentUser: { id: 'user-a' },
  watchedFilter: { value: '' }, watchlistFilter: { value: '' },
  allMovies: [], allMovieRatings: [], allMovieWatchlist: [], catalogMovieLinksById: new Map(),
  catalogReviewedMovieIds: new Set(), catalogProfileActivityRatingsByMovieId: new Map(),
  CATALOG_PROFILE_ACTIVITY_KEYS: new Set(['ratings', 'watchlist', 'reviews']),
  moviesLoadedSuccessfully: false, container: null,
  catalogRatingStatsAvailable: false, catalogRatingSummaryRevision: null,
  MOVIE_CATALOG_SELECT: 'id,title', MOVIE_LETTERBOXD_IMPORT_MATCH_SELECT: 'id,title',
  letterboxdImportMatchMovies: null, letterboxdImportMatchMoviesPromise: null,
  throwIfSupabaseError(error) { if (error) throw error; },
  getDataMutationStamp: () => mutationStamp,
  isMissingOptionalMovieColumnError: () => false,
  getMovieSelectByPurpose: () => 'id,title',
  catalogReturnCacheTools: {
    writeSharedCatalogIndex: async (revision, movies) => sharedIndexWrites.push({ revision, movies }),
    readSharedCatalogSummary: async () => sharedReviewSummary,
    writeSharedCatalogSummary: async () => {}
  },
  readCatalogRevisions: async () => ({ movie_index: liveIndexRevision }),
  ensurePreferredPosterImagesForMovies: async () => {},
  rebuildCatalogMovieMeta() {}, markCatalogDataChanged() {}, rebuildCurrentUserWatchlistIndex() {},
  rebuildMovieRatingIndexes() {},
  shouldUseAuthenticatedUi: () => Boolean(sandbox.currentUser),
  setKnownMovieRatingRows: rows => { sandbox.allMovieRatings = rows; },
  applyMovieRatingStatsRows: rows => { sandbox.stats = rows; },
  upsertMovieRatingStatsRows: rows => { sandbox.movieStats = rows; },
  normalizeManualSimilarMovieIds: ids => [...new Set(ids)],
  getMovieSelectRowsCacheBucket: () => sandbox.movieCache,
  cacheMovieSelectRows: (select, rows) => rows.forEach(row => sandbox.movieCache.set(row.id, row)),
  movieCache: new Map()
});

vm.runInContext(source.match(/const SUPABASE_ID_QUERY_CHUNK_SIZE = \d+;/)[0], sandbox);

const names = ['fetchAllSupabaseRows', 'runMovieSelectWithOptionalColumns', 'applyCatalogMovieIndex', 'fetchMovies', 'createMovieListQuery', 'orderMovieTaxonomy',
  'createCatalogUserCollections', 'getMissingCatalogUserFilterCollections', 'loadCatalogUserCollection',
  'getMovieUserRatingKey', 'upsertKnownMovieRatingRows',
  'createRatingStatsRequest', 'fetchMovieRatingStats', 'fetchMovieRatingStatsForMovie', 'fetchCurrentUserRatings',
  'fetchMovieWatchlist', 'fetchCatalogReviewSummary', 'getUniqueMovieIdsFromRows',
  'fetchCatalogProfileActivityMovieIds', 'fetchMoviesByIdsWithSelect', 'fetchSupabaseIdBatches', 'fetchLetterboxdImportMatchMovies'];
// The adapter preserves Supabase's {data,error} contract for existing consumers.
if (source.includes('function fetchAllSupabaseRowsResult(')) names.push('fetchAllSupabaseRowsResult');
vm.runInContext(names.map(functionSource).join('\n'), sandbox);

for (const count of [0, 1000, 2000, 2501]) {
  fixtures.movie_ratings = makeRows(count);
  const start = requests.length;
  await sandbox.fetchCurrentUserRatings();
  assert.equal(sandbox.allMovieRatings.length, count, `Current-user ratings: ${count}`);
  assert.equal(requests.length - start, Math.floor(count / 1000) + 1);
}
assert.equal(new Set(sandbox.allMovieRatings.map(row => row.id)).size, 2501);

fixtures.movies = makeRows(2501);
assert.equal(await sandbox.fetchMovies(), true);
assert.equal(sandbox.allMovies.length, 2501, 'Full catalog must be complete');
assert.deepEqual(requests.at(-1).embeddedOrders, [
  ['movie_genres', 'position'], ['movie_countries', 'position'], ['movie_countries', 'country_id']
]);
await sandbox.fetchMovies({ indexRevision: 'verified' });
assert.equal(sharedIndexWrites.length, 1);
assert.equal(sharedIndexWrites[0].revision, 'verified');
assert.equal(sharedIndexWrites[0].movies.length, 2501);
liveIndexRevision = 'changed';
await sandbox.fetchMovies({ indexRevision: 'verified' });
assert.equal(sharedIndexWrites.length, 1, 'A full read spanning different revisions must not enter the shared cache');
assert.equal((await sandbox.fetchLetterboxdImportMatchMovies()).length, 2501, 'Import match index must be complete');
fixtures.movie_rating_stats = makeRows(2501);
await sandbox.fetchMovieRatingStats('confirmed');
assert.equal(sandbox.stats.length, 2501, 'Catalog aggregates must be complete');
assert.equal(sandbox.catalogRatingStatsAvailable, true);
const confirmedStats = sandbox.stats;
let ratingRequestStart = requests.length;
failPage = { table: 'movie_rating_stats', offset: 1000, status: 503 };
await sandbox.fetchMovieRatingStats('changed');
assert.deepEqual(requests.slice(ratingRequestStart).map(({ table, offset }) => [table, offset]),
  [['movie_rating_stats', 0], ['movie_rating_stats', 1000], ['movie_rating_stats', 1000]]);
assert.equal(sandbox.stats, confirmedStats, 'A failed refresh must retain the whole confirmed collection');
assert.equal(sandbox.catalogRatingSummaryRevision, 'confirmed');
ratingRequestStart = requests.length;
failPage = { table: 'movie_rating_stats', offset: 0, status: 429 };
await sandbox.fetchMovieRatingStats('changed');
assert.equal(requests.length - ratingRequestStart, 1, 'Rate limits must not trigger retries');
ratingRequestStart = requests.length;
failPage = { table: 'movie_rating_stats', offset: 0, status: 503, remaining: 1 };
await sandbox.fetchMovieRatingStats('changed');
assert.equal(requests.slice(ratingRequestStart).filter(({ offset }) => offset === 0).length, 2);
assert.equal(sandbox.catalogRatingSummaryRevision, 'changed');
const savedRatings = { revision: 'changed', rows: [{ movie_id: 'cached', average_rating: 8, votes_count: 1, rating_sum: 8 }] };
const savedReviews = { revision: 'review-1', rows: [] };
sharedReviewSummary = savedReviews;
const loadReviewSummary = (revision = null) => sandbox.fetchCatalogReviewSummary(revision, sandbox.getAuthSessionController().captureSession().isCurrent);
const requestCountBeforeCacheHit = requests.length;
await sandbox.fetchMovieRatingStats('changed', savedRatings);
await loadReviewSummary('review-1');
assert.equal(requests.length, requestCountBeforeCacheHit, 'A second tab must skip both matching summary reads');
assert.equal(sandbox.stats, savedRatings.rows);
assert.equal(sandbox.catalogReviewedMovieIds.size, 0, 'An empty public review summary is a valid cache hit');
fixtures.movie_rating_stats = [{ movie_id: 'cached', average_rating: 9, votes_count: 2, rating_sum: 18 }, ...fixtures.movie_rating_stats];
fixtures.movie_reviews = [{ id: 'new-review', movie_id: 'cached' }];
await sandbox.fetchMovieRatingStats('new-rating', savedRatings);
await loadReviewSummary('new-review');
assert.equal(sandbox.stats.find(row => row.movie_id === 'cached').average_rating, 9);
assert.equal(sandbox.catalogReviewedMovieIds.has('cached'), true);
await sandbox.fetchMovieRatingStatsForMovie('movie-8');
const confirmedMovie = sandbox.movieStats;
assert.equal(confirmedMovie.length, 1);
ratingRequestStart = requests.length;
failPage = { table: 'movie_rating_stats', offset: 0, status: 503 };
await sandbox.fetchMovieRatingStatsForMovie('movie-8');
assert.deepEqual(requests.slice(ratingRequestStart).map(({ table }) => table), ['movie_rating_stats', 'movie_rating_stats']);
assert.equal(sandbox.movieStats, confirmedMovie);
failPage = null;
fixtures.movie_ratings = makeRows(2501);
fixtures.movie_watchlist = makeRows(2501).map((row, i) => ({ ...row, movie_id: `watch-${i}` }));
fixtures.movie_reviews = makeRows(2501);
await sandbox.fetchMovieWatchlist();
assert.equal(sandbox.allMovieWatchlist.length, 2501);
await loadReviewSummary();
assert.equal(sandbox.catalogReviewedMovieIds.size, 2501);
for (const activity of ['ratings', 'watchlist', 'reviews']) {
  assert.equal((await sandbox.fetchCatalogProfileActivityMovieIds('user-a', activity)).length, 2501, activity);
}

const previous = sandbox.allMovieRatings;
failPage = { table: 'movie_ratings', offset: 1000 };
await sandbox.fetchCurrentUserRatings();
assert.equal(sandbox.allMovieRatings, previous, 'A failed later page must preserve the last complete collection');
failPage = null;
for (const [table, load, stateKey] of [
  ['movie_watchlist', 'fetchMovieWatchlist', 'allMovieWatchlist'],
  ['movie_reviews', 'fetchCatalogReviewSummary', 'catalogReviewedMovieIds']
]) {
  const before = sandbox[stateKey];
  failPage = { table, offset: 1000 };
  if (table === 'movie_reviews') await loadReviewSummary();
  else await sandbox[load]();
  assert.equal(sandbox[stateKey], before, `${table}: failed second page must retain complete state`);
}
failPage = null;
let release;
pausePage = { table: 'movie_ratings', offset: 1000, wait: new Promise(resolve => { release = resolve; }) };
const delayed = sandbox.fetchCurrentUserRatings();
await new Promise(resolve => setImmediate(resolve));
sandbox.currentUser = { id: 'user-b' };
const nextUserRatings = [];
sandbox.allMovieRatings = nextUserRatings;
release();
await delayed;
assert.equal(sandbox.allMovieRatings, nextUserRatings, 'An old session must not publish its paged data');
pausePage = null;
sandbox.currentUser = { id: 'user-a' };

pausePage = { table: 'movie_watchlist', offset: 1000, wait: new Promise(resolve => { release = resolve; }) };
const delayedWatchlist = sandbox.fetchMovieWatchlist();
await new Promise(resolve => setImmediate(resolve));
sandbox.currentUser = { id: 'user-b' };
const nextUserWatchlist = [];
sandbox.allMovieWatchlist = nextUserWatchlist;
release();
await delayedWatchlist;
assert.equal(sandbox.allMovieWatchlist, nextUserWatchlist);
pausePage = null;
sandbox.currentUser = { id: 'user-a' };

for (const [table, loader, stateKey] of [
  ['movie_ratings', 'fetchCurrentUserRatings', 'allMovieRatings'],
  ['movie_watchlist', 'fetchMovieWatchlist', 'allMovieWatchlist'],
  ['movie_rating_stats', 'fetchMovieRatingStats', 'stats']
]) {
  const previousRows = fixtures[table];
  fixtures[table] = makeRows(2501);
  pausePage = { table, offset: 1000, wait: new Promise(resolve => { release = resolve; }) };
  const oldCollection = sandbox[loader]();
  await new Promise(resolve => setImmediate(resolve));
  authGeneration += 1; sandbox.currentUser = { id: 'user-b' };
  authGeneration += 1; sandbox.currentUser = { id: 'user-a' };
  const currentRows = [];
  sandbox[stateKey] = currentRows;
  release(); await oldCollection;
  assert.equal(sandbox[stateKey], currentRows, `${loader} must reject A -> logout/change -> A completions`);
  pausePage = null;
  fixtures[table] = previousRows;
}

sandbox.catalogUserCollections = sandbox.createCatalogUserCollections();
sandbox.allMovieRatings = [];
sandbox.allMovieWatchlist = [];
const loadVisible = ids => Promise.all(['ratings', 'watchlist'].map(kind => sandbox.loadCatalogUserCollection(kind, ids)));
const beforeVisible = requests.length;
const pageIds = ['movie-0', 'watch-0', 'unrated'];
await Promise.all([loadVisible(pageIds), loadVisible(pageIds)]);
assert.deepEqual(requests.slice(beforeVisible).map(({ table, idCount, select }) => [table, idCount, select]), [
  ['movie_ratings', 3, 'movie_id,rating'], ['movie_watchlist', 3, 'movie_id']
], 'Both personal reads must be bounded and concurrent callers share pending IDs');
assert.equal(sandbox.allMovieRatings.length, 1);
assert.equal(sandbox.allMovieWatchlist.length, 1);
await loadVisible(['unrated']);
assert.equal(requests.length, beforeVisible + 2, 'Confirmed absence is a cache hit');
await loadVisible(['movie-1', 'watch-1']);
assert.equal(sandbox.allMovieRatings.length, 2, 'Paging must merge personal state rather than drop the previous page');

sandbox.watchedFilter.value = 'unwatched';
assert.deepEqual(Array.from(sandbox.getMissingCatalogUserFilterCollections()), ['ratings']);
await sandbox.loadCatalogUserCollection('ratings');
assert.equal(sandbox.allMovieRatings.length, 2501);
assert.equal(sandbox.getMissingCatalogUserFilterCollections().length, 0);
assert.equal(sandbox.catalogUserCollections.watchlist.complete, false, 'Watched filters only need the full ratings');
sandbox.watchlistFilter.value = 'not_in_watchlist';
assert.deepEqual(Array.from(sandbox.getMissingCatalogUserFilterCollections()), ['watchlist']);
failPage = { table: 'movie_watchlist', offset: 1000 };
assert.equal(await sandbox.loadCatalogUserCollection('watchlist'), false);
assert.deepEqual(Array.from(sandbox.getMissingCatalogUserFilterCollections()), ['watchlist']);
assert.equal(sandbox.allMovieWatchlist.length, 2, 'A failed full read leaves the partial rows available');
failPage = null;
await sandbox.loadCatalogUserCollection('watchlist');
assert.equal(sandbox.getMissingCatalogUserFilterCollections().length, 0);
assert.equal(sandbox.allMovieWatchlist.length, 2501);

sandbox.catalogUserCollections = sandbox.createCatalogUserCollections();
pausePage = { table: 'movie_ratings', offset: 0, paged: false, wait: new Promise(resolve => { release = resolve; }) };
const partialDuringEdit = sandbox.loadCatalogUserCollection('ratings', ['movie-0']);
await new Promise(resolve => setImmediate(resolve));
mutationStamp = 'new edit';
release();
assert.equal(await partialDuringEdit, false, 'An old page response must not overwrite a new local edit');
assert.equal(sandbox.catalogUserCollections.ratings.loaded.size, 0);
pausePage = null;

const movies = await sandbox.fetchMoviesByIdsWithSelect(fixtures.movies.map(row => row.id));
assert.equal(movies.length, 2501, 'Large movie lookups must be split into bounded ID queries');
assert(requests.filter(request => request.table === 'movies' && request.idCount).every(request => request.idCount <= 100),
  'Movie-ID requests must leave room for the projection and HTTP headers through the production gateway');

// A partial batch must not become a seemingly complete movie cache.
sandbox.movieCache.clear();
const originalFrom = sandbox.supabaseClient.from;
let movieBatches = 0;
sandbox.supabaseClient.from = table => {
  const builder = originalFrom(table);
  if (table === 'movies' && ++movieBatches === 2) builder.then = async resolve => resolve({ data: null, error: { message: 'Batch failed' } });
  return builder;
};
await assert.rejects(sandbox.fetchMoviesByIdsWithSelect(fixtures.movies.map(row => row.id)));
assert.equal(sandbox.movieCache.size, 0);
sandbox.supabaseClient.from = originalFrom;

// A missing optional movie column retries the complete lookup with a reduced select.
vm.runInContext(functionSource('getMovieSelectWithoutOptionalColumn'), sandbox);
sandbox.isMissingOptionalMovieColumnError = error => error?.code === '42703';
sandbox.getMissingOptionalMovieColumn = () => 'runtime_minutes';
sandbox.markMissingOptionalMovieColumn = () => {};
const selects = [];
let optionalBatches = 0;
sandbox.supabaseClient.from = table => {
  const builder = originalFrom(table);
  const originalSelect = builder.select;
  const originalThen = builder.then.bind(builder);
  let selected;
  builder.select = function(value) { selected = value; selects.push(value); return originalSelect.call(this, value); };
  builder.then = (resolve, reject) => selected.includes('runtime_minutes') && ++optionalBatches === 2
    ? Promise.resolve(resolve({ data: null, error: { code: '42703', message: 'Missing runtime_minutes' } }))
    : originalThen(resolve, reject);
  return builder;
};
assert.equal((await sandbox.fetchMoviesByIdsWithSelect(fixtures.movies.map(row => row.id), 'id,\n runtime_minutes,\n title')).length, 2501);
assert.equal(selects.filter(select => select.includes('runtime_minutes')).length, 2);
assert.equal(selects.filter(select => !select.includes('runtime_minutes')).length, 26);
sandbox.supabaseClient.from = originalFrom;

let profileSource = await readFile(new URL('../user-page.js', import.meta.url), 'utf8');
// Expose the real private loader inside this isolated VM, without changing its production API.
profileSource = profileSource.replace('export function createUserPageController', 'function createUserPageController')
  .replace('    initUserPage,', '    fetchPublicUserPageData,\n    initUserPage,');
vm.runInContext(profileSource, sandbox);
let posterMovieIds;
const watchlist = makeRows(8).map(row => ({ ...row, movie_id: `saved-${row.id}` }));
const previewMovies = [...makeRows(9), ...watchlist].map(({ movie_id }) => ({ id: movie_id, title: movie_id }));
const profileController = sandbox.createUserPageController({
  throwIfSupabaseError: error => { if (error) throw error; },
  ensurePreferredPosterImagesForMovies: async movies => { posterMovieIds = movies.map(movie => movie.id); },
  getManualSimilarMovieLabel: movie => movie.title,
  supabaseClient: { async rpc(name, args, options) {
    assert.equal(name, 'get_profile_activity_preview');
    assert.equal(args.p_user_id, 'user-a');
    assert.equal(options.get, true);
    return { data: {
      ratings: makeRows(10), reviews: makeRows(10), watchlist, movies: previewMovies
    } };
  } }
});
const profile = await profileController.fetchPublicUserPageData({ id: 'user-a' });
assert.deepEqual([profile.ratingItems.length, profile.watchlistItems.length, profile.reviewItems.length], [9, 8, 9]);
assert.deepEqual(posterMovieIds, previewMovies.map(movie => movie.id), 'Only visible films are used for poster lookup');
assert.equal(profile.dependencyMovieIds.length, 18, 'Activity for an unavailable movie keeps its cache dependency');
const pagedRequests = requests.filter(request => request.isPaged);
assert.ok(pagedRequests.every(request => request.orders.some(([key]) => key === (request.table === 'movie_rating_stats' ? 'movie_id' : 'id'))), 'Paged reads need deterministic ordering');
assert.ok(requests.every(request => request.idCount === undefined || request.idCount <= 100));

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;
const originalCss = globalThis.CSS;
const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
const notificationCache = new Map();
Object.defineProperty(globalThis, 'caches', {
  configurable: true,
  value: { async open(name) {
    assert.equal(name, 'horroreiro-notification-index');
    return {
      match: async key => notificationCache.get(key)?.clone(),
      async put(key, response) {
        await new Promise(resolve => setImmediate(resolve));
        notificationCache.set(key, response);
      },
      delete: async key => notificationCache.delete(key)
    };
  } }
});
globalThis.document = { addEventListener() {} };
globalThis.window = { matchMedia: () => ({ matches: false }) };
globalThis.CSS = { escape: String };
try {
  const notificationReads = [];
  const readResults = new Map();
  for (const table of ['get_notifications_start', 'notification_preferences']) {
    let resolve;
    const data = new Promise(ready => { resolve = ready; });
    readResults.set(table, { data, resolve });
  }
  const readyProfile = Promise.withResolvers();
  const readyAuthor = Promise.withResolvers();
  const settings = { setAttribute() {}, querySelector: () => ({}), querySelectorAll: () => [] };
  const authorSlots = new Map([
    ['[data-notification-actor-name]', { innerHTML: '' }],
    ['[data-notification-actor-avatar]', { innerHTML: '' }]
  ]);
  const firstCard = { querySelector: selector => authorSlots.get(selector) };
  const page = {
    innerHTML: '',
    querySelector(selector) {
      if (selector === '[data-notification-event-id="00"]') return firstCard;
      return selector === '.notifications-page-settings' && this.innerHTML.includes('notifications-page-settings') ? settings : null;
    }
  };
  let viewer = null;
  const notifications = createNotificationsPageController({
    notificationsPage: page,
    supabaseClient: {
      rpc(name, _args, options) {
        assert.equal(options.get, true);
        notificationReads.push(name);
        return readResults.get(name).data;
      },
      from(table) {
        notificationReads.push(table);
        const query = { select: () => query, eq: () => query, maybeSingle: () => readResults.get(table).data };
        return query;
      }
    },
    getCurrentUser: () => viewer, shouldUseAuthenticatedUi: () => Boolean(viewer),
    hasWarmStartedPageDom: () => false, bindSharedAuthStateListener() {},
    withNotificationBrowserLock: (_resource, _viewer, task) => task(false),
    async restoreSession({ onViewerRestored }) {
      viewer = { id: 'viewer' };
      onViewerRestored(viewer);
      await readyProfile.promise;
    },
    escapeHtml: String, buildFollowingPageUrl: () => '/following',
    fetchPublicProfilesByIds(ids) {
      assert.deepEqual(ids, ['author']);
      notificationReads.push('profiles');
      return readyAuthor.promise;
    },
    formatShortDateTime: () => '', getUserPageAvatarLetter: () => '?',
    getPublicProfileDisplayName: profile => profile?.display_name || 'Viewer',
    getPublicProfileAvatarUrl: profile => profile?.avatar_url || '',
    getPublicProfileHandle: profile => profile.id, buildUserPageUrl: handle => `/user/${handle}`,
    buildMoviePageUrl: () => '/movie/film', getMovieReviewAnchorId: id => `review-${id}`,
    getMovieContentWarningCoverText: () => 'Protected excerpt',
    isNotificationsUnavailableError(error) { throw error; },
    bindUserPageRailControls() {}, refreshNotificationsUnreadCount() {}
  });
  const initialization = notifications.initNotificationsPage();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(notificationReads, ['notification_preferences', 'get_notifications_start']);
  const index = Array.from({ length: 80 }, (_, i) => ({
    event_id: String(i).padStart(2, '0'),
    created_at: new Date(880000 - i * 1000).toISOString(),
    notification_events: { type: i < 24 ? 'review_liked' : 'comment_reply' }
  }));
  const rows = index.slice(0, 24).map((row, i) => ({
    ...row, notification_events: { ...row.notification_events, movie_id: 'film', actor_id: 'author', entity_id: i ? 'review' : 'spoiler' }
  }));
  readResults.get('get_notifications_start').resolve({ data: {
    index, rows, movies: [{ id: 'film', title: 'Film from the page' }],
    reviews: [{ id: 'review', review_text: 'Excerpt from the page' },
      { id: 'spoiler', contains_spoilers: true, review_text: null }],
    comments: []
  }, error: null });
  await new Promise(resolve => setImmediate(resolve));
  assert.match(page.innerHTML, /notifications-page-list/, 'Feed renders while viewer profile, preferences and authors are pending');
  assert.match(page.innerHTML, /data-notification-actor-name><span[^>]*>Пользователь/);
  assert.equal((page.innerHTML.match(/data-notification-event-id=/g) || []).length, 24);
  assert.match(page.innerHTML, /Film from the page/);
  assert.match(page.innerHTML, /\/movie\/film#review-review[^]*Excerpt from the page/);
  assert.match(page.innerHTML, /Protected excerpt/);
  assert.deepEqual(notificationReads, ['notification_preferences', 'get_notifications_start', 'profiles']);
  assert.match(page.innerHTML, /data-notification-filter="replies"[^>]*>\s*Ответы\s*<span>56<\/span>/);
  assert.match(page.innerHTML, /aria-busy="true"/, 'Preferences stay pending until confirmed');
  const feedHtml = page.innerHTML;
  readResults.get('notification_preferences').resolve({ data: {}, error: null });
  readyProfile.resolve();
  await initialization;
  assert.equal(page.innerHTML, feedHtml, 'Completing preferences must preserve the rendered feed');
  readyAuthor.resolve([{ id: 'author', display_name: 'Actual author', avatar_url: 'https://example.test/author.png' }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(authorSlots.get('[data-notification-actor-name]').innerHTML, /\/user\/author[^]*Actual author/);
  assert.match(authorSlots.get('[data-notification-actor-avatar]').innerHTML, /https:\/\/example\.test\/author\.png/);
  assert.equal(page.innerHTML, feedHtml, 'Resolving authors must preserve the feed DOM');

  const warmReads = [];
  const warmPreferencesTabs = [];
  const preferenceWrites = [];
  const preferenceSnapshots = [];
  let savedPreferences = { notify_new_movies: false, notify_new_followers: true };
  let rejectPreferenceWrite = false;
  let indexLock = Promise.resolve();
  let preferencesLock = Promise.resolve();
  function warmNotificationTab(filter) {
    const inputs = ['notify_new_movies', 'notify_new_followers'].map(key => ({
      dataset: { notificationPreferenceKey: key }, toggleAttribute() {}
    }));
    const warmSettings = { setAttribute() {}, querySelector: () => ({}), querySelectorAll: () => inputs };
    const warmPage = {
      innerHTML: '<existing-notification-cards>',
      querySelector(selector) {
        return selector === '.notifications-page-settings' ? warmSettings
          : selector === '.notifications-page-list' ? {} : null;
      },
      querySelectorAll: () => []
    };
    const controller = createNotificationsPageController({
      notificationsPage: warmPage,
      getCurrentUser: () => viewer, shouldUseAuthenticatedUi: () => true,
      hasWarmStartedPageDom: () => true,
      readWarmStartState: () => ({ filter, visibleLimit: 48, index: [], items: [] }),
      async restoreSession({ onViewerRestored }) { onViewerRestored(viewer); },
      bindSharedAuthStateListener() {}, bindUserPageRailControls() {},
      broadcastNotificationPreferences(snapshot) {
        preferenceSnapshots.push(snapshot);
        for (const tab of warmPreferencesTabs) if (tab !== controller) tab.applyNotificationPreferences(snapshot);
      },
      isNotificationsUnavailableError: () => false,
      showAppMessage() {},
      withNotificationBrowserLock(resource, userId, task) {
        assert.equal(userId, viewer.id);
        if (resource === 'horroreiro-notification-preferences') {
          const request = preferencesLock.then(() => task(true));
          preferencesLock = request.catch(() => {});
          return request;
        }
        assert.equal(resource, 'horroreiro-notification-index');
        const request = indexLock.then(() => task(true));
        indexLock = request.catch(() => {});
        return request;
      },
      supabaseClient: {
        rpc: () => assert.fail('A warm notification view must reuse its hydrated cards'),
        from(table) {
          const query = { select: () => query, eq: () => query, order: () => query,
            limit: async () => { warmReads.push(table); return { data: [] }; },
            maybeSingle: async () => { warmReads.push(table); return { data: savedPreferences }; },
            upsert({ user_id, ...values }) {
              assert.equal(user_id, viewer.id);
              preferenceWrites.push(values);
              return { select: () => ({ single: async () => {
                if (rejectPreferenceWrite) return { error: new Error('test write failure') };
                savedPreferences = { ...savedPreferences, ...values };
                return { data: savedPreferences };
              } }) };
            } };
          return query;
        }
      }
    });
    warmPreferencesTabs.push(controller);
    return { controller, warmPage, inputs };
  }
  const replies = warmNotificationTab('replies');
  const following = warmNotificationTab('following');
  await Promise.all([replies.controller.initNotificationsPage(), following.controller.initNotificationsPage()]);
  await Promise.all([indexLock, preferencesLock]);
  assert.deepEqual(warmReads.slice().sort(), ['notification_deliveries', 'notification_preferences']);
  assert.equal(replies.warmPage.innerHTML, '<existing-notification-cards>');
  assert.equal(replies.controller.getWarmStartState().filter, 'replies');
  assert.equal(following.controller.getWarmStartState().filter, 'following');
  assert.equal(replies.controller.getWarmStartState().visibleLimit, 48);

  const indexKey = '/notifications-index-v1';
  const snapshot = await notificationCache.get(indexKey).clone().json();
  snapshot.fetchedAt -= 2000;
  notificationCache.set(indexKey, new Response(JSON.stringify(snapshot)));
  await following.controller.refreshNotificationsPage({ scheduled: true });
  assert.equal(warmReads.length, 2, 'A delayed poll reuses the same cycle response');
  await replies.controller.refreshNotificationsPage();
  assert.equal(warmReads.length, 3, 'A return to the feed bypasses a response from before the return');
  notificationCache.set(`${indexKey}/revision`, new Response(JSON.stringify('read action')));
  await Promise.all([replies.controller.refreshNotificationsPage({ scheduled: true }),
    following.controller.refreshNotificationsPage({ scheduled: true })]);
  assert.equal(warmReads.length, 4, 'Both tabs share one new read after an invalidation');
  const replacement = await notificationCache.get(indexKey).clone().json();
  notificationCache.set(indexKey, new Response(JSON.stringify({ ...replacement, userId: 'another-viewer' })));
  await replies.controller.refreshNotificationsPage({ scheduled: true });
  assert.equal(warmReads.length, 5, 'The same browser never reuses a different viewer’s index');

  function togglePreference(tab, position, checked) {
    tab.inputs[position].checked = checked;
    tab.controller.handleNotificationsPagePreferenceChange({ target: { closest: () => tab.inputs[position] } });
  }
  for (const tab of [replies, following]) {
    assert.deepEqual(tab.inputs.map(input => input.checked), [false, true]);
    assert(tab.inputs.every(input => !input.disabled));
  }
  togglePreference(replies, 0, true);
  togglePreference(following, 1, false);
  assert(replies.inputs[0].disabled && following.inputs[1].disabled);
  await preferencesLock;
  for (const tab of [replies, following]) {
    tab.controller.applyNotificationPreferences(preferenceSnapshots[0]);
    tab.controller.applyNotificationPreferences({ ...preferenceSnapshots[0], userId: 'another-viewer', version: Date.now() + 99 });
    assert.deepEqual(tab.inputs.map(input => input.checked), [true, false]);
    assert(tab.inputs.every(input => !input.disabled));
  }
  assert.deepEqual(preferenceWrites, [{ notify_new_movies: true }, { notify_new_followers: false }]);
  rejectPreferenceWrite = true;
  const originalError = console.error;
  try {
    console.error = () => {};
    togglePreference(replies, 0, false);
    await preferencesLock;
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(replies.inputs.map(input => input.checked), [true, false]);
  assert.equal(preferenceSnapshots.length, 2, 'A rejected save is never sent to other tabs');
  assert.equal(warmReads.filter(read => read === 'notification_preferences').length, 1);

  const itemsSource = (await readFile(new URL('../notifications-page.js', import.meta.url), 'utf8'))
    .replace('export function createNotificationsPageController', 'function createNotificationsPageController')
    .replace('    initNotificationsPage,',
      '    readItemsForTest: ids => fetchNotificationItems(viewer, ids),\n    readStartForTest: () => fetchNotificationsStart(viewer, true),\n    readAuthorsForTest: ids => fetchNotificationActors(viewer, ids),\n    initNotificationsPage,');
  const itemsSandbox = vm.createContext({ caches: globalThis.caches, Response });
  vm.runInContext(itemsSource, itemsSandbox);
  const itemReads = [];
  const startReads = [];
  let itemsLock = Promise.resolve();
  function notificationItemTab(userId, profileData) {
    const controller = itemsSandbox.createNotificationsPageController({
      getCurrentUser: () => ({ id: userId }), shouldUseAuthenticatedUi: () => true,
      hasWarmStartedPageDom: () => false,
      withNotificationBrowserLock(resource, viewerId, task) {
        assert(['horroreiro-notification-items', 'horroreiro-notification-actors', 'horroreiro-notification-start'].includes(resource));
        assert.equal(viewerId, userId);
        const request = itemsLock.then(() => task(true));
        itemsLock = request.catch(() => {});
        return request;
      },
      fetchPublicProfilesByIds: profileData?.fetchPublicProfilesByIds,
      supabaseClient: { async rpc(name, { p_event_ids: ids }, options) {
        assert.equal(options.get, true);
        if (name === 'get_notifications_start') {
          startReads.push(userId);
          return { data: { index, rows, movies: [], reviews: [], comments: [] }, error: null };
        }
        assert.equal(name, 'get_notification_items');
        itemReads.push([userId, ...ids]);
        const itemRows = Array.from(ids, id => ({ event_id: id, notification_events: {
          type: 'comment_reply', movie_id: 'film', entity_id: 'comment'
        } }));
        return { data: { rows: itemRows, movies: [{ id: 'film' }], reviews: [],
          comments: [{ id: 'comment', comment_text: 'Visible excerpt' }] }, error: null };
      } }
    });
    controller.syncViewer();
    return controller;
  }
  const firstItemTab = notificationItemTab('viewer');
  const secondItemTab = notificationItemTab('viewer');
  const firstItems = await Promise.all([
    firstItemTab.readItemsForTest(['a']), secondItemTab.readItemsForTest(['a'])
  ]);
  assert.deepEqual(itemReads, [['viewer', 'a']]);
  assert(firstItems.every(items => items[0].commentSnippet.comment_text === 'Visible excerpt'));
  const overlapping = await Promise.all([
    firstItemTab.readItemsForTest(['a', 'b']), secondItemTab.readItemsForTest(['b', 'c'])
  ]);
  assert.deepEqual(itemReads, [['viewer', 'a'], ['viewer', 'b'], ['viewer', 'c']]);
  assert.deepEqual(overlapping.map(items => Array.from(items, item => item.id)), [['a', 'b'], ['b', 'c']]);
  notificationCache.set(`${indexKey}/revision`, new Response(JSON.stringify('clear action')));
  await notificationItemTab('viewer').readItemsForTest(['a']);
  await notificationItemTab('another-viewer').readItemsForTest(['a']);
  assert.deepEqual(itemReads.slice(3), [['viewer', 'a'], ['another-viewer', 'a']]);

  const authorReads = [];
  function notificationProfileData() {
    return createProfileDataActions({
      fetchSupabaseIdBatches: (ids, readBatch) => readBatch(ids),
      throwIfSupabaseError(error) { throw error; },
      supabaseClient: { from: table => ({ select: columns => ({
        async in(key, ids) {
          assert.equal(table, 'profiles');
          assert.equal(columns, 'id, display_name, default_display_name, avatar_url');
          assert.equal(key, 'id');
          authorReads.push(...ids);
          return { data: ids.map(id => ({
            id, display_name: 'Author', default_display_name: 'author', avatar_url: 'https://example.test/author.png'
          })) };
        }
      }) }) }
    });
  }
  const firstProfileData = notificationProfileData();
  const secondProfileData = notificationProfileData();
  const firstAuthorTab = notificationItemTab('viewer', firstProfileData);
  const secondAuthorTab = notificationItemTab('viewer', secondProfileData);
  const authorIds = ['public-author'];
  const hydrated = await Promise.all([firstAuthorTab.readAuthorsForTest(authorIds),
    secondAuthorTab.readAuthorsForTest(authorIds)]);
  assert.deepEqual(authorReads, ['public-author']);
  assert(hydrated.every(([actor]) => actor.display_name === 'Author' &&
    actor.avatar_url === 'https://example.test/author.png'));
  secondProfileData.cachePublicProfileRows([{ id: 'public-author', display_name: 'Current author' }]);
  const [updated] = await secondAuthorTab.readAuthorsForTest(authorIds);
  assert.equal(updated.display_name, 'Current author', 'A shared response never replaces the tab’s profile cache');
  await notificationItemTab('another-viewer', notificationProfileData()).readAuthorsForTest(authorIds);
  assert.deepEqual(authorReads, ['public-author', 'public-author']);

  const starts = await Promise.all([
    firstItemTab.readStartForTest(), secondItemTab.readStartForTest()
  ]);
  assert.deepEqual(startReads, ['viewer']);
  assert(starts.every(start => start.index.length === 80 && start.rows.length === 24 && !start.revalidate));
  const startKey = '/notifications-start-v1';
  const olderStart = await notificationCache.get(startKey).clone().json();
  olderStart.fetchedAt -= 10000;
  notificationCache.set(startKey, new Response(JSON.stringify(olderStart)));
  assert((await secondItemTab.readStartForTest()).revalidate, 'Older startup data requests an index recheck');
  assert.equal(startReads.length, 1);
  notificationCache.set(`${indexKey}/revision`, new Response(JSON.stringify('read after startup')));
  assert(!(await secondItemTab.readStartForTest()).revalidate);
  assert.deepEqual(startReads, ['viewer', 'viewer'], 'The revision invalidates the first-page response');
  await notificationItemTab('another-viewer').readStartForTest();
  assert.deepEqual(startReads, ['viewer', 'viewer', 'another-viewer']);
} finally {
  globalThis.document = originalDocument;
  globalThis.window = originalWindow;
  globalThis.CSS = originalCss;
  if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
  else delete globalThis.caches;
}

const companyReads = [];
const film = { id: 'film', russian_poster_url: 'russian-poster' };
const companyPage = { querySelectorAll: () => [] };
let companyPageData;
const companyController = createCompanyPagesController({
  companyPage,
  supabaseClient: { from: table => ({
    select(columns) { companyReads.push([table, columns]); return this; },
    eq(field, value) { assert.deepEqual([field, value], ['slug', 'company']); return this; },
    order() { return this; },
    async maybeSingle() {
      return { data: { id: 'company', name: 'Company', movie_companies: [
        { movie_id: film.id, role: 'production', movies: film },
        { movie_id: film.id, role: 'distribution', movies: film }
      ] }, error: null };
    }
  }) },
  companyPublicSelect: 'id,name',
  movieCatalogSelect: 'id,russian_poster_url',
  runMovieSelectWithOptionalColumns: (read, fields) => read(fields),
  orderMovieTaxonomy: query => query,
  getAreCompaniesAvailable: () => true,
  isCompaniesUnavailableError: () => false,
  normalizeCompanyRow: row => row,
  getCompanyDisplayName: row => row.name,
  escapeHtml: String,
  hasWarmStartedPageDom: () => true,
  getIsAdmin: () => false,
  ensurePreferredPosterImagesForMovies: async movies => assert.deepEqual(movies, [film]),
  cacheCatalogMovies: movies => assert.deepEqual(movies, [film]),
  setCurrentCompanyPageData: data => { companyPageData = data; },
  bindMoviePosterLoadStates() {},
  bindPosterFallbackImages() {},
  persistCurrentSecondaryPageDomSnapshot() {}
});
try {
  globalThis.window = { location: new URL('https://example.test/company/company') };
  await companyController.loadCompanyPage();
} finally {
  globalThis.window = originalWindow;
}
assert.equal(companyReads.length, 1);
assert.deepEqual(companyReads[0], ['companies', 'id,name, movie_companies(movie_id, role, movies(id,russian_poster_url))']);
assert.deepEqual(companyPageData.relationRows, [
  { movie_id: 'film', role: 'production' }, { movie_id: 'film', role: 'distribution' }
]);
assert.deepEqual([...companyPageData.moviesById.values()], [film]);

let directorData;
let resolveRatings;
let resolveDirectorSession;
let directorSessionReady = false;
const pendingDirectorSession = new Promise(resolve => { resolveDirectorSession = resolve; });
const pendingRatings = new Promise(resolve => { resolveRatings = resolve; });
const directorRatingReads = [];
const directorRatingWrites = [];
const directorFilmographyReads = [];
const preparedPosters = [];
const filmographyCard = { dataset: { movieId: film.id } };
const directorPage = {
  querySelector: () => null,
  querySelectorAll: selector => selector.includes('.movie-card') ? [filmographyCard] : []
};
const directorController = createDirectorPageController({
  directorPage,
  supabaseClient: { rpc: async (name, args) => {
    directorFilmographyReads.push([name, args]);
    return { data: { director: { name: 'Director' }, movies: [film] } };
  } },
  getAreDirectorsAvailable: () => true,
  hasWarmStartedPageDom: () => true,
  getIsAdmin: () => false,
  shouldUseAuthenticatedUi: () => false,
  restoreSession: () => pendingDirectorSession,
  loadPersonPlaceholderTools: async () => {},
  trackEmailConfirmedLoginIfNeeded() {},
  captureSession: () => ({ isCurrent: () => true }),
  normalizeDirectorRow: row => row,
  normalizeDirectorAliasValues: () => [],
  getDirectorDisplayName: row => row.name,
  getDirectorSecondaryName: () => '',
  getDirectorLifeLabel: () => '',
  isDirectorDeceased: () => false,
  getDirectorPlaceholderSvgHtml: () => '',
  getSortedMoviesCopy: rows => rows,
  ensurePreferredPosterImagesForMovies: async movies => {
    assert(directorSessionReady, 'Filmography poster selection must wait for the viewer preference');
    preparedPosters.push(...movies);
  },
  cacheCatalogMovies() {},
  setCurrentDirectorPageData: data => { directorData = data; },
  escapeHtml: String,
  createMovieCardRenderContext: () => ({}),
  getMoviePreferredPosterUrl: () => 'poster',
  createMovieCard: movie => ({ outerHTML: `<article class="movie-card"><img src="${preparedPosters.includes(movie) ? movie.russian_poster_url : 'primary'}"></article>` }),
  bindPosterFallbackImages() {},
  fetchMovieRatings: () => pendingRatings,
  fetchFilmographyRatingStats: ids => { directorRatingReads.push(ids); return pendingRatings; },
  updateMovieCardRating: card => directorRatingWrites.push(card),
  persistCurrentSecondaryPageDomSnapshot() {}
});
try {
  globalThis.window = { location: new URL('https://example.test/name/director') };
  globalThis.document = {};
  const load = directorController.loadDirectorPage();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(directorFilmographyReads, [['get_person_page_payload', { page_slug: 'director' }]],
    'The public filmography request starts while the viewer session is pending');
  assert.equal(preparedPosters.length, 0);
  assert.equal(directorPage.innerHTML, undefined);
  directorSessionReady = true;
  resolveDirectorSession();
  await new Promise(resolve => setImmediate(resolve));
  assert(directorPage.innerHTML?.includes('class="movie-card"'), 'Filmography renders before the rating response');
  assert(directorPage.innerHTML.includes('src="russian-poster"'));
  assert.deepEqual(directorRatingReads, [[film.id]]);
  assert.deepEqual(directorData.movies, [film]);
  assert.equal(directorRatingWrites.length, 0);
  resolveRatings();
  await load;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(directorRatingWrites, [filmographyCard], 'The rating updates the mounted card');
} finally {
  globalThis.document = originalDocument;
  globalThis.window = originalWindow;
}

console.log('Collection reads smoke passed: catalog and import paging, company filmography, bounded profile previews, notifications startup, failure and session isolation.');
