import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import * as cache from '../catalog-return-cache.js';
import { createCatalogCardController } from '../catalog-cards.js';
import { createMovieUserStateController } from '../movie-user-state.js';

const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
function functionSource(name) {
  const start = source.lastIndexOf('\n', source.indexOf(`function ${name}(`)) + 1;
  const end = source.indexOf('\n}\n', start) + 2;
  assert.ok(start > 0 && end > start, `Missing function ${name}`);
  return source.slice(start, end);
}

for (const result of ['allowed', 'denied', 'superseded']) {
  let finishPermission;
  const permission = new Promise(resolve => { finishPermission = resolve; });
  let finishProfile;
  const profile = new Promise(resolve => { finishProfile = resolve; });
  let isCurrent = true;
  const events = [];
  const controls = new Set(['can-edit-catalog']);
  let actions = null;
  const poster = {};
  const card = {
    poster,
    querySelector: () => actions,
    insertAdjacentHTML(_position, html) {
      assert.match(html, /edit-movie-btn/);
      actions = { remove: () => { actions = null; } };
    }
  };
  const sandbox = vm.createContext({
    isAdmin: false, isCatalogPage: () => true, catalogStartupPosterPreference: null,
    container: {
      classList: {
        remove: value => controls.delete(value),
        toggle: (value, enabled) => enabled ? controls.add(value) : controls.delete(value)
      },
      querySelectorAll: () => [card]
    },
    catalogCardController: createCatalogCardController({ getIsAdmin: () => sandbox.isAdmin }),
    loadCurrentUserProfile: () => profile,
    supabaseClient: { rpc(name) { assert.equal(name, 'is_admin'); return permission; } },
    withAuthRequestTimeout: promise => promise,
    window: {}, shouldPreferRussianPosters: () => true,
    updateAuthUI() { events.push('profile'); },
    syncAccountHeader() { events.push('admin'); }
  });
  vm.runInContext(['loadCurrentSessionData', 'verifyCurrentUserAdmin', 'syncCatalogCardAdminActions']
    .map(functionSource).join('\n'), sandbox);
  const startup = sandbox.loadCurrentSessionData(() => isCurrent);
  assert.deepEqual(events, [], 'Wait for the profile preference before making the catalog ready');
  finishProfile(true);
  await startup;
  assert.deepEqual(events, ['profile'], 'Catalog readiness must not wait for editor verification');
  assert.equal(controls.has('can-edit-catalog'), false);
  assert.equal(actions, null);
  isCurrent = result !== 'superseded';
  finishPermission({ data: result !== 'denied' });
  await new Promise(setImmediate);
  assert.equal(sandbox.isAdmin, result === 'allowed');
  assert.equal(controls.has('can-edit-catalog'), result === 'allowed');
  assert.deepEqual(events, result === 'allowed' ? ['profile', 'admin'] : ['profile']);
  assert.equal(Boolean(actions), result === 'allowed');
  assert.equal(card.poster, poster, 'Permissions may change only the card actions');
}

for (const savedPreference of [true, false]) {
  const updatedPosters = [];
  const sandbox = vm.createContext({
    isAdmin: false, isCatalogPage: () => true, container: null,
    catalogStartupPosterPreference: savedPreference, currentUserProfile: null,
    MOVIE_POSTER_PREFERENCE_KEY: 'poster-preference',
    localStorage: { getItem: () => JSON.stringify({ userId: 'viewer', preferRussianPosters: savedPreference }) },
    shouldUseAuthenticatedUi: () => true,
    doesProfilePreferRussianPosters: () => !savedPreference,
    loadCurrentUserProfile: async () => { sandbox.currentUserProfile = {}; return false; },
    getRenderedCatalogMovieIds: () => ['visible'], getCatalogMovieById: id => ({ id }),
    loadCatalogPagePosters: (movies, options) => updatedPosters.push([movies[0].id, options.refresh]),
    window: {}, updateAuthUI() {}
  });
  vm.runInContext(['shouldPreferRussianPosters', 'readSavedMoviePosterPreference', 'loadCurrentSessionData']
    .map(functionSource).join('\n'), sandbox);
  assert.equal(sandbox.readSavedMoviePosterPreference('viewer'), savedPreference);
  assert.equal(sandbox.readSavedMoviePosterPreference('other'), null);
  assert.equal(sandbox.shouldPreferRussianPosters(), savedPreference);
  await sandbox.loadCurrentSessionData(() => true);
  assert.equal(sandbox.catalogStartupPosterPreference, null);
  assert.equal(sandbox.shouldPreferRussianPosters(), !savedPreference);
  assert.deepEqual(updatedPosters, [['visible', true]]);
}

const firstPage = Array.from({ length: 40 }, (_, index) => ({ id: index + 1 }));
const lastPage = [{ id: 41 }];
const sharedMovies = [{ id: 'public-movie', title: 'Cached movie', russian_poster_url: null }];
const cachedResponses = new Map();
globalThis.caches = {
  match: async key => cachedResponses.get(key)?.clone(),
  open: async () => ({ put: async (key, response) => { cachedResponses.set(key, response); } })
};
await cache.writeSharedCatalogIndex('shared', sharedMovies);
const cachedIndex = await cache.readSharedCatalogIndex();
assert.equal(cachedIndex.revision, 'shared');
assert.deepEqual(cachedIndex.movies, sharedMovies);
await cache.writeSharedCatalogIndex('legacy', [{ id: 'movie-without-selection' }]);
assert.equal((await cache.readSharedCatalogIndex()).revision, 'shared');
cachedResponses.set('/catalog-index-v2', new Response('broken'));
assert.equal(await cache.readSharedCatalogIndex(), null, 'A broken index must behave as a cache miss');
const ratingRows = [{ movie_id: 'public-movie', average_rating: 6, votes_count: 2, rating_sum: 12 }];
await cache.writeSharedCatalogSummary('ratings', 'rating-4', ratingRows);
await cache.writeSharedCatalogSummary('reviews', 'review-4', []);
const cachedRatings = await cache.readSharedCatalogSummary('ratings');
const cachedReviews = await cache.readSharedCatalogSummary('reviews');
await cache.writeSharedCatalogSummary('ratings', 'rating-4', ratingRows, { page: 2, movieIds: ['public-movie', 'unrated'] });
assert.deepEqual((await cache.readSharedCatalogSummary('ratings', 2)).movieIds, ['public-movie', 'unrated']);
assert.deepEqual(await cache.readSharedCatalogSummary('ratings'), cachedRatings, 'A visible page must not replace the complete summary');
assert.deepEqual(cachedRatings, { revision: 'rating-4', rows: ratingRows });
assert.deepEqual(cachedReviews, { revision: 'review-4', rows: [] });
await cache.writeSharedCatalogSummary('ratings', 'broken', [{ movie_id: 'public-movie' }]);
assert.equal(await cache.readSharedCatalogSummary('ratings'), null, 'Invalid aggregates must be fetched again');

const ratingQueries = [];
const publicRatings = [{ movie_id: 'rated', votes_count: 2, average_rating: 7, rating_sum: 14 }];
const ratingScopeSandbox = vm.createContext({
  movieRatingStatsByMovieId: new Map([['old', { count: 1 }]]),
  catalogRatingStatsAvailable: true, catalogRatingSummaryRevision: 'old',
  SUPABASE_ID_QUERY_CHUNK_SIZE: 2,
  getAuthSessionController: () => ({ captureSession: () => ({ isCurrent: () => true }) }),
  createRatingStatsRequest: () => makeQuery => makeQuery(),
  getPublicCatalogClient: () => ({ from: table => ({ select: () => ({
    in(column, ids) { ratingQueries.push({ table, column, ids }); return { data: publicRatings }; },
    order() { ratingQueries.push({ table, full: true }); return { data: publicRatings }; }
  }) }) }),
  fetchAllSupabaseRowsResult: callback => callback(),
  catalogReturnCacheTools: { writeSharedCatalogSummary: () => {} },
  markCatalogDataChanged() {}
});
for (const name of ['fetchSupabaseIdBatches', 'fetchMovieRatingStats', 'applyCatalogPageRatingStats', 'applyMovieRatingStatsRows', 'upsertMovieRatingStatsRows', 'applyMovieRatingStatsSnapshotRows', 'hasConfirmedMovieRatingStats']) {
  vm.runInContext(functionSource(name), ratingScopeSandbox);
}
await ratingScopeSandbox.fetchMovieRatingStats('new', null, { movieIds: ['rated', 'unrated'], cachePage: 2 });
assert.deepEqual(ratingQueries, [{ table: 'movie_rating_stats', column: 'movie_id', ids: ['rated', 'unrated'] }]);
assert.equal(ratingScopeSandbox.catalogRatingStatsAvailable, false);
assert.equal(ratingScopeSandbox.movieRatingStatsByMovieId.get('unrated').count, 0);
assert.equal(ratingScopeSandbox.hasConfirmedMovieRatingStats('old'), false, 'A changed rating revision invalidates older page aggregates');
ratingScopeSandbox.applyMovieRatingStatsSnapshotRows([{ movie_id: 'unrated', count: 0 }]);
assert.equal(ratingScopeSandbox.hasConfirmedMovieRatingStats('unrated'), true, 'A restored zero-vote rating stays confirmed');
await ratingScopeSandbox.fetchMovieRatingStats(null, null, { movieIds: ['rated', 'unrated', 'additional'] });
assert.deepEqual(ratingQueries.slice(-2).map(query => Array.from(query.ids)), [['rated', 'unrated'], ['additional']]);
await ratingScopeSandbox.fetchMovieRatingStats('new');
assert.equal(ratingQueries.at(-1).full, true);
assert.equal(ratingScopeSandbox.catalogRatingStatsAvailable, true);
const neighborLinks = { id: 'public-movie', kinopoisk_url: null, imdb_url: 'https://imdb.com/title/tt123/',
  letterboxd_url: null, rottentomatoes_url: null };
const editedLinks = { ...neighborLinks, id: 'edited', imdb_url: null };
await cache.writeSharedCatalogLinks('shared', [neighborLinks, editedLinks]);
const cachedLinks = await cache.readSharedCatalogLinks();
assert.deepEqual(cachedLinks, { revision: 'shared', rows: [neighborLinks, editedLinks] });
await cache.writeSharedCatalogLinks('shared', [{ id: 'bad-entry' }]);
assert.equal(await cache.readSharedCatalogLinks(), null, 'An incomplete link projection must be fetched again');
delete globalThis.caches;

// Cold date-sorted data should settle while the rating request is still outstanding.
let completeStats;
let statsReads = 0;
let completeReviews;
let reviewReads = 0;
let holdSummaries = false;
const movieReads = [];
const targetedReads = [];
let changedRows = [];
let linkReads = 0;
let revisionTimeout;
let revisionTimeouts = 0;
const revisionReads = [];
const catalogPageArgs = [];
const revisionEvents = [];
let revisionResponse = { data: { movie_index: 'first', ratings: 'rating-1', reviews: 'review-1' } };
let firstPageResponse = null;
let firstPageReads = 0;
let firstPageTimeout;
let shouldTimeOutFirstPage = false;
const sharedWrites = [];
const coldFallbackRanges = [];
const initialLoadSandbox = vm.createContext({
  container: { querySelector: () => null }, moviesLoadedSuccessfully: false, shouldFadeCatalogAfterSkeleton: false,
  currentUser: null, currentCatalogPage: 1, catalogMovieIndexRevision: null, catalogMovieWindow: null,
  catalogWindowRequest: null, catalogFullIndexRequest: null, AbortController,
  setTimeout(callback, ms) {
    if (ms === 2400) return firstPageTimeout = callback;
    assert.equal(ms, 1200);
    assert.equal(revisionTimeout, undefined);
    return revisionTimeout = callback;
  },
  clearTimeout(callback) {
    if (callback === firstPageTimeout) {
      firstPageTimeout = undefined;
      return;
    }
    assert.equal(callback, revisionTimeout);
    revisionTimeout = undefined;
  },
  catalogRatingSummaryRevision: null, catalogRatingRevisionHint: null, catalogReviewSummaryRevision: null,
  catalogReviewRevisionHint: null, reviewedOnlyFilter: false,
  catalogLinksDeferredDuringRestore: true,
  requestAnimationFrame: callback => callback(), window: { setTimeout: callback => callback() },
  ym(counterId, method, params) {
    assert.equal(counterId, 108369182);
    assert.equal(method, 'params');
    assert.deepEqual(Object.keys(params), ['catalog_revision_check']);
    revisionEvents.push(Object.entries(params.catalog_revision_check));
  },
  loadCatalogPageMovieLinks: () => { linkReads += 1; },
  catalogReturnCacheTools: {
    readSharedCatalogIndex: async () => ({ ...cachedIndex, movies: sharedMovies }),
    readSharedCatalogLinks: async () => cachedLinks,
    writeSharedCatalogIndex: (revision, movies) => sharedWrites.push({ revision, movies }),
    writeSharedCatalogLinks: (revision, rows) => sharedWrites.push({ revision, rows }),
    readSharedCatalogSummary: async kind => {
      revisionEvents.push(kind);
      return kind === 'ratings' ? cachedRatings : cachedReviews;
    }
  },
  getPublicCatalogClient: () => initialLoadSandbox.supabaseClient,
  supabaseClient: { rpc(name, args, options) {
    if (name === 'get_catalog_page_snapshot') {
      assert.equal(args.p_page, 1);
      assert.equal(options.get, true);
      catalogPageArgs.push({ ...args });
      firstPageReads += 1;
      return { retry: () => ({ abortSignal: async signal => {
        if (shouldTimeOutFirstPage) {
          firstPageTimeout();
          return { error: signal.reason };
        }
        return { data: firstPageResponse };
      } }) };
    }
    assert.equal(name, 'get_catalog_revisions');
    assert.equal(options.get, true);
    const query = {
      retry(enabled) { assert.equal(enabled, false); return query; },
      abortSignal: signal => ({ single: async () => {
        revisionReads.push({ previous: args.p_movie_index, signal });
        assert.equal(signal.aborted, false);
        if (revisionTimeouts === 0) return revisionResponse;
        revisionTimeouts -= 1;
        revisionTimeout();
        return { error: signal.reason };
      } })
    };
    return query;
  } },
  allMovies: [{ id: 'edited', title: 'Before' }, { id: 'neighbor', title: 'Neighbor' }],
  getCatalogMovieById: id => initialLoadSandbox.allMovies.find(movie => movie.id === id),
  CATALOG_PAGE_SIZE: 40,
  MOVIE_CATALOG_LIST_SELECT: 'catalog-list',
  MOVIE_CATALOG_SELECT: 'with-links',
  createMovieListQuery(client, select, newestFirst) {
    assert.equal(client, initialLoadSandbox.getPublicCatalogClient());
    assert.equal(newestFirst, true);
    assert.equal(select, 'catalog-list');
    return { range(from, to) {
      coldFallbackRanges.push([from, to]);
      return { data: firstPage, error: null, count: 686 };
    } };
  },
  runMovieSelectWithOptionalColumns: async (query, select) => {
    if (select === 'catalog-list') return query(select);
    targetedReads.push(select);
    return { data: changedRows };
  },
  catalogMovieLinksById: new Map([['edited', 'old'], ['neighbor', 'keep']]),
  moviePosterImagesByMovieId: new Map(), moviePosterImagesLoadedByMovieId: new Set(),
  moviePosterImagesLoadPromisesByMovieId: new Map(), rebuildCatalogMovieMeta() {}, markCatalogDataChanged() {},
  needsCatalogMovieLinkLookup: () => false,
  hasConfirmedMovieRatingStats: () => true,
  applyCatalogPageRatingStats(rows, ids, revision) {
    assert.equal(String(rows[0].movie_id), ids[0]);
    initialLoadSandbox.catalogRatingSummaryRevision = revision;
  },
  fetchMovies: async ({ indexRevision = null }) => {
    movieReads.push(indexRevision);
    initialLoadSandbox.catalogMovieIndexRevision = indexRevision;
    initialLoadSandbox.catalogMovieWindow = null;
  },
  requestCatalogReviewSummary: () => ({ ready: (async () => {
    reviewReads += 1;
    if (holdSummaries) await new Promise(resolve => { completeReviews = resolve; });
    initialLoadSandbox.catalogReviewSummaryRevision = initialLoadSandbox.catalogReviewRevisionHint;
  })() }),
  fetchMovieRatingStats: async (revision = null) => {
    statsReads += 1;
    if (holdSummaries) await new Promise(resolve => { completeStats = resolve; });
    initialLoadSandbox.catalogRatingSummaryRevision = revision;
    return false;
  },
  refreshDynamicFilterOptions() {}, persistCatalogSessionSnapshot() {}
});
for (const name of ['applyCatalogMovieIndex', 'readCatalogRevisions', 'readCatalogPageRpc', 'readCatalogPage', 'readCatalogWindowData', 'applyCatalogMovieWindow', 'revalidateCatalogMovieIndex', 'orderMovieTaxonomy', 'readCatalogLoadData', 'reloadCatalogData', 'scheduleCatalogPageMovieLinks', 'persistSharedCatalogLinks']) {
  vm.runInContext(functionSource(name), initialLoadSandbox);
}
initialLoadSandbox.scheduleCatalogPageMovieLinks();
assert.equal(linkReads, 0, 'Restored movie links must wait for the current movie index');
const coldResult = await Promise.race([
  initialLoadSandbox.reloadCatalogData({ deferRatingStats: true, deferReviewSummary: true }),
  new Promise(resolve => setImmediate(() => resolve(null)))
]);
assert.ok(coldResult, 'A cold date-sorted catalog must load without waiting for aggregate ratings');
initialLoadSandbox.scheduleCatalogPageMovieLinks();
assert.equal(linkReads, 1, 'The current catalog can load its links after revalidation');
assert.deepEqual(movieReads, ['first']);
assert.equal(statsReads, 0, 'Aggregate network traffic must start after the first independent render');
assert.equal(reviewReads, 0, 'An ordinary catalog must not read the review summary');
holdSummaries = true;
let blockingFinished = false;
initialLoadSandbox.reviewedOnlyFilter = true;
const blockingLoad = initialLoadSandbox.reloadCatalogData().then(() => { blockingFinished = true; });
await new Promise(resolve => setImmediate(resolve));
assert.equal(blockingFinished, false, 'Rating-dependent and existing blocking callers must still wait');
assert.equal(statsReads, 1);
assert.equal(reviewReads, 1);
completeStats(false);
await new Promise(resolve => setImmediate(resolve));
assert.equal(blockingFinished, false, 'A review-dependent load must await the review IDs');
completeReviews();
await blockingLoad;
holdSummaries = false;
movieReads.length = 0;
const allowRevisionReuse = { allowRevisionReuse: true };
revisionReads.length = 0;
revisionTimeouts = 1;
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.deepEqual(revisionReads.map(({ previous, signal }) => [previous, signal.aborted]), [['first', true], ['first', false]]);
assert.deepEqual(revisionEvents.at(-1), [['saved_revision', 'retry_ok']]);
assert.deepEqual([movieReads.length, statsReads, reviewReads], [0, 1, 1]);
revisionResponse.data.ratings = 'rating-2';
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.deepEqual([movieReads.length, statsReads, reviewReads], [0, 2, 1]);
revisionResponse.data.reviews = 'review-2';
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.deepEqual([movieReads.length, statsReads, reviewReads], [0, 2, 2]);
revisionResponse.data.movie_index = 'second';
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.deepEqual([movieReads.length, statsReads, reviewReads], [1, 2, 2]);
await initialLoadSandbox.reloadCatalogData();
revisionResponse = { error: new Error('Revision unavailable') };
revisionReads.length = 0;
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.equal(revisionReads.length, 1, 'Only a timeout can trigger another revision read');
assert.deepEqual(revisionEvents.at(-1), [['saved_revision', 'error']]);
assert.deepEqual(movieReads, ['second', 'second', null], 'Changes, manual reload and failure read the index');
assert.deepEqual([statsReads, reviewReads], [4, 4], 'Explicit reload and failure read both summaries');

initialLoadSandbox.catalogMovieIndexRevision = 'saved';
initialLoadSandbox.catalogRatingSummaryRevision = 'rating-2';
initialLoadSandbox.catalogReviewSummaryRevision = 'review-2';
const neighbor = initialLoadSandbox.allMovies[1];
revisionResponse = { data: { movie_index: 'edited-revision', ratings: 'rating-2', reviews: 'review-2', movie_ids: ['edited'] } };
changedRows = [{ id: 'edited', title: 'After' }];
revisionTimeouts = 1;
const targetedResult = await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.deepEqual([...targetedResult.updatedMovieIds], ['edited']);
assert.equal(targetedResult.canSkipUnchangedCards, true);
assert.equal(movieReads.length, 3, 'An edit covered by the journal must not read the full catalog');
assert.deepEqual(targetedReads, ['with-links']);
assert.equal(initialLoadSandbox.allMovies[0].title, 'After');
assert.equal(initialLoadSandbox.allMovies[1], neighbor);
assert.deepEqual([...initialLoadSandbox.catalogMovieLinksById], [['neighbor', 'keep']]);
revisionResponse.data.movie_index = 'missing';
changedRows = [];
await initialLoadSandbox.reloadCatalogData(allowRevisionReuse);
assert.equal(movieReads.at(-1), 'missing', 'An incomplete delta must fall back to the full index');

revisionReads.length = 0;
revisionTimeouts = 2;
const eventsBeforeDoubleTimeout = revisionEvents.length;
assert.equal(await initialLoadSandbox.readCatalogRevisions(), null);
assert.deepEqual(revisionReads.map(({ signal }) => signal.aborted), [true, true], 'Stop after two timeouts');
assert.deepEqual(revisionEvents.slice(eventsBeforeDoubleTimeout), [[['no_saved_revision', 'double_timeout']]]);

const revisionReadsBeforePage = revisionReads.length;
const fullReadsBeforePage = movieReads.length;
firstPageResponse = { movie_index: 'combined', ratings: 'rating-3', reviews: 'review-3', page: 1, total: 686, movies: firstPage,
  rating_stats: [{ movie_id: firstPage[0].id }] };
const combinedReadsBeforePrefetch = firstPageReads;
const catalogLoadDataRequest = initialLoadSandbox.readCatalogWindowData(1);
assert.equal((await catalogLoadDataRequest).windowSnapshot.movies, firstPage);
assert.equal(initialLoadSandbox.catalogMovieWindow, null, 'Preloading must not replace the rendered catalog');
const combinedLoad = await initialLoadSandbox.reloadCatalogData({
  windowPage: 1, catalogLoadDataRequest, deferRatingStats: true, deferReviewSummary: true
});
assert.equal(firstPageReads, combinedReadsBeforePrefetch + 1, 'Rendering consumes the preloaded response without a second RPC');
assert.equal(revisionReads.length, revisionReadsBeforePage, 'The same SQL snapshot provides page rows and revisions');
assert.equal(movieReads.length, fullReadsBeforePage, 'An unfiltered page must not fetch the complete index');
assert.equal(initialLoadSandbox.allMovies, firstPage);
assert.equal(initialLoadSandbox.catalogMovieWindow.total, 686);
assert.equal(combinedLoad.revisions.ratings, 'rating-3');
const warmOptions = { windowPage: 1, allowRevisionReuse: true, deferRatingStats: true, deferReviewSummary: true };
firstPageResponse = { movie_index: 'combined', ratings: 'rating-3', reviews: 'review-4', unchanged: true };
await initialLoadSandbox.reloadCatalogData(warmOptions);
assert.deepEqual(catalogPageArgs.at(-1), { p_page: 1, p_movie_index: 'combined', p_ratings: 'rating-3' });
assert.equal(firstPageReads, combinedReadsBeforePrefetch + 2, 'An unchanged window needs one conditional request');
assert.equal(revisionReads.length, revisionReadsBeforePage, 'Warm returns also use the single page RPC');
assert.equal(initialLoadSandbox.catalogReviewRevisionHint, 'review-4');
assert.equal(initialLoadSandbox.allMovies, firstPage);
firstPageResponse = { movie_index: 'combined', ratings: 'rating-4', reviews: 'review-4', page: 1, total: 686,
  rating_stats: [{ movie_id: firstPage[0].id }] };
await initialLoadSandbox.reloadCatalogData(warmOptions);
assert.equal(initialLoadSandbox.catalogRatingSummaryRevision, 'rating-4');
assert.equal(initialLoadSandbox.allMovies, firstPage, 'Rating changes preserve the loaded movies and links');

firstPageResponse = { ...firstPageResponse, movies: firstPage };
const rpcReadsBeforeLoaderPrefetch = firstPageReads;
const loaderPrefetch = await initialLoadSandbox.readCatalogWindowData(1, { firstPageRequest: Promise.resolve(firstPageResponse) });
assert.equal(loaderPrefetch.windowSnapshot.movies, firstPage);
assert.equal(firstPageReads, rpcReadsBeforeLoaderPrefetch, 'A response from the script loader replaces the later RPC');
const failedLoaderPrefetch = await initialLoadSandbox.readCatalogWindowData(1, { firstPageRequest: Promise.resolve(null) });
assert.equal(failedLoaderPrefetch.windowSnapshot.total, 686);
assert.equal(firstPageReads, rpcReadsBeforeLoaderPrefetch, 'A failed early RPC goes straight to the bounded fallback');
assert.deepEqual(coldFallbackRanges.splice(0), [[0, 39]]);

shouldTimeOutFirstPage = true;
const coldFallbackRequest = initialLoadSandbox.readCatalogWindowData(1);
assert.equal((await coldFallbackRequest).windowSnapshot.total, 686);
assert.deepEqual(coldFallbackRanges, [[0, 39]], 'A timed-out initial RPC prefetches just the first 40 movies');
const coldTimeout = await initialLoadSandbox.reloadCatalogData({
  windowPage: 1, catalogLoadDataRequest: coldFallbackRequest, deferRatingStats: true, deferReviewSummary: true
});
assert.equal(revisionReads.length, revisionReadsBeforePage, 'The bounded fallback does not wait for revision retries');
assert.equal(coldTimeout.revisions, null);
assert.equal(movieReads.length, fullReadsBeforePage);
assert.equal(initialLoadSandbox.catalogMovieIndexRevision, null, 'An unversioned page must not claim a matching revision');
assert.equal(coldFallbackRanges.length, 1, 'Rendering consumes the prefetched fallback without rereading the range');
shouldTimeOutFirstPage = false;

const pendingWindows = new Map();
const mountedWindows = [];
const navigation = vm.createContext({
  catalogMovieWindow: { page: 1, total: 686 }, catalogFullIndexRequest: null, catalogWindowRequest: null,
  currentCatalogPage: 2, setCatalogBusyState() {}, isCatalogProfileActivityActive: () => false,
  getCurrentCatalogStateForPersistence: () => ({ page: navigation.currentCatalogPage }),
  readCatalogPage: page => new Promise(resolve => pendingWindows.set(page, resolve)),
  applyCatalogMovieWindow: snapshot => mountedWindows.push(snapshot.page),
  renderMovies() {}, persistCatalogSessionSnapshot() {}
});
vm.runInContext(['getDefaultCatalogState', 'normalizeCatalogPageNumber', 'getUnfilteredCatalogPage', 'loadAndRenderCatalogWindow']
  .map(functionSource).join('\n'), navigation);
assert.equal(navigation.getUnfilteredCatalogPage({ page: 2 }), 2);
assert.equal(navigation.getUnfilteredCatalogPage({ page: 2, searchQuery: 'film' }), null);
assert.equal(navigation.getUnfilteredCatalogPage({ viewMode: 'releases' }), null);
const pageTwoRequest = navigation.loadAndRenderCatalogWindow(2);
assert.equal(navigation.loadAndRenderCatalogWindow(2), pageTwoRequest, 'The same page shares a pending read');
navigation.currentCatalogPage = 3;
const pageThreeRequest = navigation.loadAndRenderCatalogWindow(3);
pendingWindows.get(3)({ page: 3 });
await pageThreeRequest;
pendingWindows.get(2)({ page: 2 });
await pageTwoRequest;
assert.deepEqual(mountedWindows, [3], 'A slow previous page cannot overwrite the latest navigation');

revisionResponse = { data: { movie_index: cachedIndex.revision, ratings: 'rating-4', reviews: 'review-4' } };
const sharedLoadOptions = {
  windowPage: null, useSharedCatalogData: true, deferRatingStats: true, deferReviewSummary: true
};
const readsBeforeShared = movieReads.length;
revisionReads.length = 0;
firstPageResponse = { movie_index: 'newer', movies: firstPage };
const sharedLoad = await initialLoadSandbox.reloadCatalogData(sharedLoadOptions);
assert.equal(revisionReads.length, 1);
assert.equal(movieReads.length, readsBeforeShared, 'A verified shared index skips both movie queries');
assert.equal(initialLoadSandbox.allMovies, sharedMovies);
assert.equal(initialLoadSandbox.catalogMovieLinksById.get('public-movie').row, cachedLinks.rows[0]);
assert.equal(sharedLoad.revisions.ratings, 'rating-4');
assert.equal(sharedLoad.sharedRatings, cachedRatings);
assert.deepEqual(revisionEvents.slice(-2, -1), ['ratings'], 'An unfiltered load does not read shared review IDs');
const withEarlierRevision = await initialLoadSandbox.reloadCatalogData({
  ...sharedLoadOptions, catalogRevisionsRequest: Promise.resolve(revisionResponse.data)
});
assert.equal(withEarlierRevision.sharedRatings, false);

sharedMovies.push({ id: 'edited', title: 'Cached edited movie' });
changedRows = [{ ...editedLinks, imdb_url: 'https://imdb.com/title/tt456/', title: 'Edited movie' }];
revisionResponse = { data: { movie_index: 'linked-edit', ratings: 'rating-4', reviews: 'review-4', movie_ids: ['edited'] } };
await initialLoadSandbox.reloadCatalogData(sharedLoadOptions);
assert.equal(movieReads.length, readsBeforeShared, 'A known shared edit needs only the changed movie');
assert.equal(initialLoadSandbox.catalogMovieLinksById.get('public-movie').row, cachedLinks.rows[0]);
assert.equal(initialLoadSandbox.catalogMovieLinksById.get('edited').row.imdb_url, changedRows[0].imdb_url);
assert.equal(Object.hasOwn(sharedWrites[0].movies[1], 'imdb_url'), false, 'The republished index must remain compact');
assert.equal(sharedWrites[1].revision, 'linked-edit');
assert.equal(sharedWrites[1].rows.length, 2);

revisionResponse.data.movie_ids = null;
revisionResponse.data.movie_index = 'newer';
await initialLoadSandbox.reloadCatalogData(sharedLoadOptions);
assert.equal(movieReads.at(-1), 'newer', 'A mismatched shared index follows the normal startup path');
revisionResponse = { error: new Error('Revision unavailable') };
await initialLoadSandbox.reloadCatalogData(sharedLoadOptions);
assert.equal(movieReads.length, readsBeforeShared + 2, 'An unverified shared index is not used');

const linkCacheSandbox = vm.createContext({
  allMovies: [{ id: 'linked' }, { id: 'empty' }, { id: 'failed' }, { id: 'pending' }],
  moviesLoadedSuccessfully: true, CATALOG_SESSION_SNAPSHOT_VERSION: 1, APP_BUILD_VERSION: 'test',
  catalogMovieIndexRevision: 'first', catalogMovieWindow: null, catalogRatingSummaryRevision: null, catalogRatingRevisionHint: null, catalogReviewSummaryRevision: null,
  catalogRatingStatsAvailable: true,
  catalogMovieLinksById: new Map([
    ['linked', { row: { id: 'linked', imdb_url: '/original' } }],
    ['empty', { row: { id: 'empty' } }], ['failed', { failed: true }], ['pending', {}]
  ]),
  currentUser: null, allMovieWatchlist: [], catalogReviewedMovieIds: new Set(), catalogReviewSummaryAvailable: false,
  hasPendingInitialCatalogSnapshotData: () => false, getDataMutationStamp: () => '',
  catalogUserCollections: { ratings: { complete: false }, watchlist: { complete: false } },
  shouldPreferRussianPosters: () => false, canUseCatalogSnapshotForPosterPreference: () => true,
  getCurrentUserMovieRatingSnapshotRows: () => [], getMovieRatingStatsSnapshotRows: () => [],
  rebuildCatalogMovieMeta() {}, applyMovieRatingStatsSnapshotRows() {}, rebuildMovieRatingIndexes() {},
  rebuildCurrentUserWatchlistIndex() {}, markCatalogDataChanged() {}
});
for (const name of ['createCatalogSessionSnapshotPayload', 'hydrateCatalogFromSessionSnapshot', 'createCatalogUserCollections']) {
  vm.runInContext(functionSource(name), linkCacheSandbox);
}
const linksSnapshot = JSON.parse(JSON.stringify(linkCacheSandbox.createCatalogSessionSnapshotPayload()));
assert.deepEqual(linksSnapshot.movieLinks, [{ id: 'linked', imdb_url: '/original' }, { id: 'empty' }]);
assert.equal(linksSnapshot.ratingStatsAvailable, true, 'A complete snapshot can confirm a catalog with zero ratings');
linkCacheSandbox.hydrateCatalogFromSessionSnapshot(linksSnapshot);
assert.deepEqual([...linkCacheSandbox.catalogMovieLinksById.keys()], ['linked', 'empty']);
assert.equal(linkCacheSandbox.catalogMovieLinksById.get('linked').row.imdb_url, '/original');
assert.equal(linkCacheSandbox.catalogMovieLinksById.get('empty').row.id, 'empty');

const reviewUpdates = [];
const reviewSandbox = vm.createContext({
  getMissingCatalogUserFilterCollections: () => [],
  catalogReviewSummaryRequest: null, catalogReviewSummaryAvailable: false,
  catalogReviewRevisionHint: 'current', catalogReviewSummaryRevision: null, reviewedOnlyFilter: false,
  getAuthSessionController: () => ({ captureSession: () => ({ isCurrent: () => true }) }),
  fetchCatalogReviewSummary: (revision, isCurrent) => new Promise(resolve => {
    completeReviews = () => {
      if (isCurrent()) {
        reviewSandbox.catalogReviewSummaryRevision = revision;
        reviewSandbox.catalogReviewSummaryAvailable = true;
      }
      resolve();
    };
  }),
  areInitialCatalogRatingStatsPending: () => false,
  refreshDynamicFilterOptions: () => reviewUpdates.push('filters'),
  preserveWindowScrollPosition: render => render(),
  renderMovies: () => reviewUpdates.push('render'),
  refreshCatalogDomSnapshotDataSignature: () => reviewUpdates.push('signature'),
  persistCatalogSessionSnapshot: () => reviewUpdates.push('snapshot')
});
for (const name of ['isCatalogFilterDataPending', 'isCatalogReviewSummaryPending', 'requestCatalogReviewSummary', 'prepareCatalogReviewFilter']) {
  vm.runInContext(functionSource(name), reviewSandbox);
}
reviewSandbox.prepareCatalogReviewFilter();
assert.equal(reviewSandbox.catalogReviewSummaryRequest, null);
assert.equal(reviewSandbox.isCatalogFilterDataPending(), false);
reviewSandbox.reviewedOnlyFilter = true;
reviewSandbox.prepareCatalogReviewFilter();
const activeReviewRead = reviewSandbox.catalogReviewSummaryRequest;
reviewSandbox.prepareCatalogReviewFilter();
assert.equal(reviewSandbox.catalogReviewSummaryRequest, activeReviewRead, 'The active filter shares one complete read');
assert.equal(reviewSandbox.isCatalogFilterDataPending(), true);
completeReviews();
await activeReviewRead.ready;
assert.equal(reviewSandbox.isCatalogFilterDataPending(), false);
assert.deepEqual(reviewUpdates, ['filters', 'render', 'snapshot']);
reviewUpdates.length = 0;
assert.equal(reviewSandbox.requestCatalogReviewSummary(), null, 'A verified complete set is reused');
reviewSandbox.catalogReviewRevisionHint = 'new';
reviewSandbox.prepareCatalogReviewFilter();
const unfilteredReviews = reviewSandbox.catalogReviewSummaryRequest;
reviewSandbox.reviewedOnlyFilter = false;
completeReviews();
await unfilteredReviews.ready;
assert.deepEqual(reviewUpdates, ['signature', 'snapshot'], 'An unchecked review filter must keep its rendered cards');

let ratingsPending = true;
let ratingsConfirmed = true;
const ratingValue = {};
const ratingMeta = {};
const ratingCard = {
  dataset: { movieId: 'movie' },
  querySelector: selector => selector === '.movie-rating-value' ? ratingValue : ratingMeta
};
const { updateMovieCardRating } = createCatalogCardController({
  areRatingStatsPending: () => ratingsPending,
  hasConfirmedMovieRatingStats: () => ratingsConfirmed,
  getMovieAverageRating: () => 7.4, getMovieVotesCount: () => 3, getVotesLabel: () => 'votes'
});
updateMovieCardRating(ratingCard);
assert.equal(ratingValue.textContent, '—', 'Missing aggregates are pending, not zero');
ratingsPending = false;
updateMovieCardRating(ratingCard);
assert.equal(ratingValue.textContent, '7.4');
assert.equal(ratingMeta.textContent, '(3 votes)');
ratingsConfirmed = false;
updateMovieCardRating(ratingCard);
assert.equal(ratingValue.textContent, '—', 'Failed aggregates must not become zero ratings');
assert.equal(ratingMeta.textContent, '(недоступно)');

// Browser rAF callbacks receive a timestamp, never a DOM root.
const frames = [];
let layouts = 0;
const layoutRoot = { querySelectorAll: () => { layouts += 1; return []; } };
const layoutSandbox = vm.createContext({
  container: layoutRoot,
  syncCatalogCardAdminActions() {}, bindRestoredCatalogPosterLoadStates() {}, bindCatalogEmptyStateEvents() {},
  requestAnimationFrame: callback => frames.push(callback)
});
for (const name of ['syncOpenExternalLinksLayouts', 'bindRestoredCatalogDomState']) {
  vm.runInContext(functionSource(name), layoutSandbox);
}
layoutSandbox.bindRestoredCatalogDomState();
for (const callback of frames.splice(0)) callback(1234.5);
assert.equal(layouts, 1, 'Warm catalog layout must use its DOM root rather than the rAF timestamp');
const linkWrites = [];
const makeLink = (className, href) => ({
  className,
  getAttribute: () => href,
  setAttribute: (_name, value) => linkWrites.push([className, value])
});
const linksHolder = (children, pending = false) => ({
  querySelector: selector => selector === '.movie-external-links'
    ? { children }
    : pending ? {} : null
});
const linksCard = { querySelector: () => linksHolder([makeLink('is-imdb', '/old'), makeLink('is-rt', '/same')]) };
const { updateMovieCardLinks } = createCatalogCardController({
  replaceChildrenKeepingMounted: () => assert.fail('Matching providers must stay mounted')
});
updateMovieCardLinks(linksCard, linksHolder([], true));
updateMovieCardLinks(linksCard, linksHolder([makeLink('is-imdb', '/old'), makeLink('is-rt', '/same')]));
assert.deepEqual(linkWrites, [], 'A pending read and identical results must leave restored links alone');
updateMovieCardLinks(linksCard, linksHolder([makeLink('is-imdb', '/new'), makeLink('is-rt', '/same')]));
assert.deepEqual(linkWrites, [['is-imdb', '/new']], 'Only the edited provider URL must change');

const oldCard = { getBoundingClientRect: () => ({ top: 10 }), querySelector: () => null,
  classList: { contains: name => name === 'has-open-external-links' },
  replaceWith() { assert.fail('A card updated in place must remain mounted'); } };
const newCard = { classList: { contains: () => false, add() {} },
  querySelector: () => ({ setAttribute() {}, classList: { add() {} } }) };
Object.assign(layoutSandbox, {
  getCatalogMovieById: () => ({ id: 'movie' }), createMovieCard: () => newCard,
  getCatalogCardController: () => ({ updateMountedMovieCard: (first, second) => {
    assert.equal(first, oldCard);
    assert.equal(second, newCard);
    return true;
  } }),
  persistCatalogDomSnapshot() {}
});
layoutRoot.querySelector = () => oldCard;
vm.runInContext(functionSource('rerenderMovieCard'), layoutSandbox);
layoutSandbox.rerenderMovieCard('movie', { preserveCardTop: false });
for (const callback of frames.splice(0)) callback(2345.6);
assert.equal(layouts, 2, 'An expanded card rerender must also discard the rAF timestamp');

let catalogMarkup = '<article>already mounted</article>';
let replacedMarkupCount = 0;
const warmDomSandbox = vm.createContext({
  getMissingCatalogUserFilterCollections: () => [],
  container: {
    get innerHTML() { return catalogMarkup; },
    classList: { remove() {} }
  },
  document: { createElement: () => ({ set innerHTML(value) { this.content = value; } }) },
  replaceCatalogCards(value) { catalogMarkup = value; replacedMarkupCount += 1; },
  viewMode: { value: 'list' }, currentUser: null, lastCatalogDomRenderSignature: '',
  readCatalogDomSnapshot: () => ({
    containerHtml: '<article>already mounted</article>',
    dataSignatureHash: 'data', renderStateSignature: 'controls', moviesResultCountText: '1'
  }),
  canUseCatalogSnapshotForPosterPreference: () => true,
  getCatalogDataSignatureHash: () => 'data', getCatalogRenderStateSignature: () => 'controls',
  getCatalogDerivedState: () => ({ pageMovies: [] }), getCatalogDomRenderSignature: () => 'rendered',
  renderActiveFilterChips() {}, syncQuickPresetButtons() {}, showMoviesResultCount() {},
  updateCatalogStructuredData() {}, renderCatalogPagination() {}, setCatalogBusyState() {},
  recordCatalogDomSnapshotRender() {}, bindRestoredCatalogDomState() {}, loadCatalogPagePosters() {}
});
vm.runInContext(functionSource('hydrateCatalogDomFromSessionSnapshot'), warmDomSandbox);
assert.equal(warmDomSandbox.hydrateCatalogDomFromSessionSnapshot({}), true);
assert.equal(replacedMarkupCount, 0, 'Runtime must keep the matching poster nodes mounted by warm startup');
catalogMarkup = '';
assert.equal(warmDomSandbox.hydrateCatalogDomFromSessionSnapshot({}), true);
assert.equal(replacedMarkupCount, 1, 'Runtime must still restore a snapshot when its markup is missing');

// The actual lazy entry and write bridge must work directly from a cold catalog.
let writeError = null;
let ratingRenders = 0;
const messages = [];
const ratingSandbox = vm.createContext({
  window: {}, console: { error() {} },
  getAuthSessionController: () => ({ captureSession: () => ({ isCurrent: () => true }) }),
  ensureCatalogCardUserState: async () => true,
  movieUserStateController: null, movieUserStateControllerPromise: null,
  loadUserStateModule: async () => ({ createMovieUserStateController }),
  currentUser: { id: 'fixture-user' }, allMovieRatings: [], initialCatalogRatingLoad: null, directorPageController: null,
  ratingRequestInFlight: new Set(), watchlistRequestInFlight: new Set(),
  supabaseClient: { from: () => ({ upsert: async () => ({ error: writeError }) }) },
  syncCatalogSessionSnapshotMovieState() {}, isMovieWatchedByCurrentUser: () => false,
  hasMovieWatchlistRecord: () => false,
  getCurrentUserRating: () => ratingSandbox.allMovieRatings[0]?.rating ?? null,
  addMovieToWatchlist() {}, removeMovieFromWatchlist() {}, deleteCurrentUserMovieRating() {},
  rebuildMovieRatingIndexes() {}, updateLocalMovieRatingStats() {},
  MOVIE_MUTATION_RERENDER_PRESETS: { watchlistToggle() {}, ratingChange: () => { ratingRenders += 1; } },
  showMovieRatingFeedback() {}, showMovieWatchlistFeedback() {},
  showAppMessage: (...args) => messages.push(args)
});
for (const name of ['getMovieUserStateControllerContext', 'ensureMovieUserStateControllerLoaded', 'getMovieUserStateControllerForRating', 'waitForInitialCatalogRatingState', 'upsertCurrentUserMovieRating', 'saveUserMovieRating']) {
  vm.runInContext(functionSource(name).replace("import(getLazyFeatureModuleUrl('movie-user-state.js'))", 'loadUserStateModule()'), ratingSandbox);
}
await ratingSandbox.saveUserMovieRating('movie', 8);
assert.equal(ratingSandbox.allMovieRatings[0].rating, 8, 'Rating must save before any detail-page module is loaded');
assert.equal(ratingRenders, 1);
writeError = new TypeError('Failed to fetch');
await ratingSandbox.saveUserMovieRating('movie', 7);
assert.equal(ratingSandbox.allMovieRatings[0].rating, 8, 'Failed writes must retain the previous rating');
assert.equal(ratingRenders, 1, 'A failed write must not report success');
assert.equal(messages.length, 1, 'A failed rating must show feedback rather than silently do nothing');
assert.equal(messages[0][1], 'error');
assert.equal(ratingSandbox.ratingRequestInFlight.size, 0, 'Failed writes must allow a retry');
let finishUserState;
let isCurrent = true;
ratingSandbox.initialCatalogRatingLoad = {
  isCurrent: () => isCurrent,
  ready: new Promise(resolve => { finishUserState = resolve; })
};
writeError = null;
const earlyWrite = ratingSandbox.saveUserMovieRating('movie', 9);
await new Promise(resolve => setImmediate(resolve));
assert.equal(ratingSandbox.allMovieRatings[0].rating, 8, 'An early write must wait for rating state');
isCurrent = false;
finishUserState();
await earlyWrite;
assert.equal(ratingSandbox.allMovieRatings[0].rating, 8, 'An early write must not cross a session change');
const storage = () => {
  const values = new Map();
  return { get length() { return values.size; }, key: index => [...values.keys()][index],
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
};

const snapshotStorage = storage();
let snapshotTime = 1000;
const snapshotOptions = { storage: snapshotStorage, key: 'snapshot', maxAgeMs: 100, now: () => snapshotTime };
const initialSnapshot = { movieIndexRevision: 'before', movieLinks: [{ id: 'movie' }], containerHtml: '<article>1</article>' };
assert.equal(cache.writeCatalogSnapshot(initialSnapshot, snapshotOptions), true);
const firstSnapshotValue = snapshotStorage.getItem('snapshot');
snapshotTime = 1050;
assert.equal(cache.writeCatalogSnapshot({ ...initialSnapshot, savedAt: snapshotTime }, snapshotOptions), false);
assert.equal(snapshotStorage.getItem('snapshot'), firstSnapshotValue);
snapshotTime = 1101;
assert.equal(cache.writeCatalogSnapshot(initialSnapshot, snapshotOptions), true);
assert.equal(cache.readCatalogSnapshot(snapshotOptions).savedAt, snapshotTime);
const withLinks = { ...initialSnapshot, movieLinks: [{ id: 'movie', imdb_url: 'https://www.imdb.com/title/tt123/' }] };
assert.equal(cache.writeCatalogSnapshot(withLinks, snapshotOptions), true);
assert.equal(cache.writeCatalogSnapshot({ ...withLinks, movieIndexRevision: 'after' }, snapshotOptions), true);
assert.equal(cache.writeCatalogSnapshot({ ...withLinks, movieIndexRevision: 'after', containerHtml: '<article>2</article>' }, snapshotOptions), true);

const sessionStorage = storage();
let stamp = 'before';
let rating = 9;
const sandbox = vm.createContext({
  console, sessionStorage, catalogReturnCacheTools: cache,
  CATALOG_SESSION_SNAPSHOT_KEY: 'data', CATALOG_SESSION_SNAPSHOT_VERSION: 9,
  CATALOG_SESSION_SNAPSHOT_MAX_AGE_MS: 1800000, APP_BUILD_VERSION: 'build',
  catalogSessionSnapshotDataHashCache: new WeakMap(),
  isDataMutationStampFresh: value => value === stamp,
  getDataMutationStamp: () => stamp,
  markLocalDataMutation: () => { stamp = 'after'; },
  currentUser: { id: 'user' }, movieRatingStatsByMovieId: new Map(),
  getCurrentUserRating: () => rating, currentUserWatchlistMovieIds: new Set(['movie']),
  getMoviePageSocialSnapshot: () => ({ movieReviews: [], movieComments: [] }),
  isCatalogPage: () => true, moviesLoadedSuccessfully: true,
  viewMode: { value: 'list' }, shouldPreferRussianPosters: () => false,
  sortMode: { value: 'default' }, currentCatalogPage: 1,
  catalogProfileActivityHandle: '', catalogProfileActivityKey: '', catalogProfileActivityUserId: '',
  catalogProfileActivityDisplayName: '', catalogProfileActivityRatingsByMovieId: new Map(),
  profileMovieIds: new Set(),
  getCatalogFilterStateSnapshot: () => ({ profileActivityMovieIds: sandbox.profileMovieIds }),
  container: { innerHTML: '<article>old cards</article>', querySelector: () => null },
  moviesSectionTitle: null, moviesResultCount: null, quickPresetsBar: null,
  activeFiltersBar: null, catalogPaginationTop: null, catalogPaginationBottom: null,
  lastCatalogDomRenderSignature: 'rendered',
  catalogDomSnapshotRenderState: null,
  getCatalogDerivedState: () => ({}), getCatalogDomRenderSignature: () => 'rendered',
  getCatalogRenderStateSignature: () => 'filters',
  createCatalogSessionSnapshotPayload: () => JSON.parse(sessionStorage.getItem('data'))
});
for (const name of ['readCatalogSessionSnapshot', 'writeCatalogSessionSnapshot', 'getCatalogDataSignatureHash', 'getCatalogRenderStateSignature', 'syncCatalogSessionSnapshotMovieState', 'recordCatalogDomSnapshotRender', 'createCatalogDomSnapshotPayload']) {
  vm.runInContext(functionSource(name), sandbox);
}
function seed() {
  sessionStorage.setItem('data', JSON.stringify({
    version: 9, buildVersion: 'build', dataMutationStamp: stamp, savedAt: Date.now(),
    userId: 'user', movies: [{ id: 'movie' }], movieRatings: [], movieWatchlist: [], ratingStatsAvailable: true
  }));
}
seed();
const controller = createMovieUserStateController({
  markLocalDataMutation: sandbox.markLocalDataMutation,
  syncCatalogSnapshot: sandbox.syncCatalogSessionSnapshotMovieState
});
const snapshotMutation = { movieId: 'movie', requestSet: new Set(), rerender() {}, mutation: async () => {} };
await controller.runMovieMutationWithUiSync(snapshotMutation);
let snapshot = sandbox.readCatalogSessionSnapshot();
assert.ok(snapshot, 'A successful rating/watchlist mutation must retain the validated catalog data');
assert.equal(stamp, 'after');
assert.equal(snapshot.dataMutationStamp, 'after');
assert.equal(snapshot.movieRatings[0].rating, 9);
assert.equal(snapshot.movieWatchlist[0].movie_id, 'movie');

// Never resurrect an already invalid snapshot while advancing the local stamp.
stamp = 'unrelated-change';
await controller.runMovieMutationWithUiSync(snapshotMutation);
assert.equal(sandbox.readCatalogSessionSnapshot(), null);
seed();
const expired = JSON.parse(sessionStorage.getItem('data'));
expired.savedAt -= 1800001;
sessionStorage.setItem('data', JSON.stringify(expired));
await controller.runMovieMutationWithUiSync(snapshotMutation);
assert.equal(sandbox.readCatalogSessionSnapshot(), null, 'A mutation cannot extend the life of an expired catalog');
seed();
const beforeFailure = sessionStorage.getItem('data');
await assert.rejects(controller.runMovieMutationWithUiSync({ ...snapshotMutation, mutation: async () => { throw Error('failed'); } }));
assert.equal(sessionStorage.getItem('data'), beforeFailure);

snapshot = sandbox.readCatalogSessionSnapshot();
sandbox.recordCatalogDomSnapshotRender(snapshot);
const dom = sandbox.createCatalogDomSnapshotPayload(snapshot);
assert.equal(dom.dataMutationStamp, stamp, 'New DOM snapshots must pass the early warm-start mutation check');
assert.equal(dom.containerHtml, '<article>old cards</article>');
sandbox.lastCatalogDomRenderSignature = '';
assert.ok(sandbox.createCatalogDomSnapshotPayload(snapshot), 'An identical background refresh must retain the existing DOM, including expanded cards');
const renderedState = sandbox.catalogDomSnapshotRenderState;
sandbox.catalogDomSnapshotRenderState = { ...renderedState, dataSignatureHash: 'previous-data' };
assert.equal(sandbox.createCatalogDomSnapshotPayload(snapshot), null, 'Background data changes cannot certify old DOM as current');
sandbox.catalogDomSnapshotRenderState = { ...renderedState, renderStateSignature: 'previous-filters' };
assert.equal(sandbox.createCatalogDomSnapshotPayload(snapshot), null, 'A pending filter render cannot save the previous cards');
sandbox.catalogDomSnapshotRenderState = renderedState;
for (const key of ['catalogProfileActivityHandle', 'catalogProfileActivityKey', 'catalogProfileActivityDisplayName']) {
  sandbox[key] = 'other';
  assert.equal(sandbox.createCatalogDomSnapshotPayload(snapshot), null, `Pending ${key} changes cannot certify old cards`);
  sandbox[key] = '';
}
sandbox.profileMovieIds.add('movie');
assert.equal(sandbox.createCatalogDomSnapshotPayload(snapshot), null, 'Matched profile movie IDs must be serialized');
sandbox.profileMovieIds.clear();
sandbox.catalogProfileActivityRatingsByMovieId.set('movie', 8);
assert.equal(sandbox.createCatalogDomSnapshotPayload(snapshot), null, 'Displayed profile ratings must be part of render provenance');
sandbox.catalogProfileActivityRatingsByMovieId.clear();
assert.equal(sandbox.createCatalogDomSnapshotPayload({ ...snapshot, dataSignatureHash: '', movies: [{ id: 'different' }] }), null, 'An idle callback must not attach an old data hash to newly rendered DOM');

// A deferred user refresh may invalidate the render signature even if no visible
// cards changed. The real departure handler must finish the render before saving.
const departure = source.match(/window.addEventListener\('pagehide', event => \{([\s\S]*?)\n  \}\);/);
assert.ok(departure, 'Missing catalog departure handler');
sandbox.saveCatalogScrollPosition = () => {};
sandbox.saveCatalogAnchorMovieId = () => {};
sandbox.lastCatalogDomRenderSignature = '';
sandbox.catalogDomSnapshotRenderState = null;
let savedDom;
let renders = 0;
let expanded = true;
const toggle = { getAttribute: () => expanded ? 'true' : 'false' };
const expandedCard = { dataset: { movieId: 'movie' }, querySelector: () => toggle };
sandbox.container.querySelector = selector => selector.startsWith('.movie-card-skeleton') ? null : expandedCard;
sandbox.toggleCatalogExternalLinksPanel = () => { expanded = true; };
sandbox.renderMovies = () => {
  renders += 1;
  expanded = false;
  sandbox.container.innerHTML = '<article>current cards</article>';
  sandbox.lastCatalogDomRenderSignature = 'rendered';
  sandbox.recordCatalogDomSnapshotRender();
};
sandbox.persistCatalogSessionSnapshot = options => {
  assert.equal(options.persistDomSnapshotImmediately, true);
  savedDom = sandbox.createCatalogDomSnapshotPayload();
};
vm.runInContext(`(event => {${departure[1]} })({persisted: false})`, sandbox);
assert.equal(savedDom.containerHtml, '<article>current cards</article>');
assert.equal(renders, 1);
assert.equal(expanded, true, 'Finishing a pending render must preserve the expanded external links');
vm.runInContext(`(event => {${departure[1]} })({persisted: false})`, sandbox);
assert.equal(renders, 1, 'An already current DOM must be serialized without replacing cards');
vm.runInContext(`(event => {${departure[1]} })({persisted: true})`, sandbox);
assert.equal(renders, 1, 'Native back/forward cache must keep the live document intact');

// Run the actual early bootstrap, rather than repeating its validation in the test.
const warmSource = await readFile(new URL('../catalog-warm-start.js', import.meta.url), 'utf8');
function warmStart(payload, currentStamp, { scrollPosition = null, hasAnchor = false } = {}) {
  const localStorage = storage();
  localStorage.setItem('horroreiro_data_mutation_stamp', currentStamp);
  localStorage.setItem('sb-project-auth-token', JSON.stringify({ user: { id: 'user' } }));
  const saved = storage();
  saved.setItem('horroreiro_catalog_dom_snapshot', JSON.stringify(payload));
  if (scrollPosition !== null) saved.setItem('horroreiro_catalog_scroll_position', scrollPosition);
  if (hasAnchor) saved.setItem('horroreiro_catalog_anchor_movie_id', 'movie');
  const classes = new Set();
  const movies = { innerHTML: '', removeAttribute() {} };
  const frames = [];
  const scrolls = [];
  let anchorScrolls = 0;
  vm.runInNewContext(warmSource, {
    localStorage, sessionStorage: saved, requestAnimationFrame: callback => frames.push(callback),
    window: { __ENV__: { APP_BUILD_VERSION: 'build' }, addEventListener() {}, scrollTo: (x, y) => scrolls.push(y) },
    document: { body: { dataset: { appPage: 'catalog' } },
      documentElement: { classList: { add: value => classes.add(value) } },
      getElementById: id => id === 'movies' ? movies : null, querySelector: () => null,
      querySelectorAll: () => [{ dataset: { movieId: 'movie' }, scrollIntoView: () => { anchorScrolls += 1; } }] }
  });
  while (frames.length) frames.shift()();
  return { started: classes.has('app-catalog-warm-started'), scrolls, anchorScrolls };
}
assert.equal(warmStart(dom, stamp).started, true);
assert.equal(warmStart(dom, 'newer').started, false);
const exactWarmScroll = warmStart(dom, stamp, { scrollPosition: '386', hasAnchor: true });
assert.deepEqual(exactWarmScroll.scrolls, [386, 386], 'Early warm restore must preserve the saved offset rather than realign a card');
assert.equal(exactWarmScroll.anchorScrolls, 0);
assert.deepEqual(warmStart(dom, stamp, { scrollPosition: '0', hasAnchor: true }).scrolls, [0, 0], 'An explicitly saved zero is valid');
assert.equal(warmStart(dom, stamp, { hasAnchor: true }).anchorScrolls, 2, 'Anchor remains a fallback without a saved offset');
for (const scrollPosition of ['', '   ', 'bad', '-1', 'Infinity']) {
  assert.equal(warmStart(dom, stamp, { scrollPosition, hasAnchor: true }).anchorScrolls, 2, `Invalid offset ${JSON.stringify(scrollPosition)} must use the anchor`);
}
assert.deepEqual(warmStart(dom, stamp).scrolls, [], 'Absent position must not force scroll to zero');

const restoreStorage = storage();
const appScrolls = [];
const appAnchors = [];
const restoreSandbox = vm.createContext({
  console, sessionStorage: restoreStorage,
  CATALOG_SCROLL_POSITION_KEY: 'scroll', CATALOG_ANCHOR_MOVIE_ID_KEY: 'anchor',
  requestAnimationFrame: callback => callback(), shouldSkipWindowScrollRestore: () => false,
  scrollWindowToPosition: y => appScrolls.push(y), scheduleCatalogAnchorRestore: id => appAnchors.push(id)
});
vm.runInContext(functionSource('restoreCatalogScrollPosition'), restoreSandbox);
restoreStorage.setItem('scroll', '386');
restoreStorage.setItem('anchor', 'movie');
restoreSandbox.restoreCatalogScrollPosition();
assert.deepEqual(appScrolls, [386], 'Full app must agree with early warm restoration');
assert.deepEqual(appAnchors, []);
assert.equal(restoreStorage.getItem('anchor'), null);
restoreStorage.setItem('anchor', 'movie');
restoreSandbox.restoreCatalogScrollPosition();
assert.deepEqual(appAnchors, ['movie']);
restoreStorage.setItem('scroll', '   ');
restoreStorage.setItem('anchor', 'movie');
restoreSandbox.restoreCatalogScrollPosition();
assert.deepEqual(appScrolls, [386]);
assert.deepEqual(appAnchors, ['movie', 'movie']);
console.log('Catalog return smoke passed.');
