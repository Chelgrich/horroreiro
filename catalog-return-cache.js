function getStorageValue(storage, key) {
  return storage?.getItem?.(key) ?? null;
}

function setStorageValue(storage, key, value) {
  storage?.setItem?.(key, value);
}

function removeStorageValue(storage, key) {
  storage?.removeItem?.(key);
}

function getStableStringHash(value) {
  const text = String(value || '');
  let hash = 2166136261;

  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(36);
}

function notifyError(onError, error) {
  if (typeof onError === 'function') {
    onError(error);
  }
}

const sharedCatalogCacheName = 'horroreiro-public-catalog';
const sharedIndexVersion = 2;
const sharedIndexKey = `/catalog-index-v${sharedIndexVersion}`;
const sharedLinksKey = '/catalog-links-v1';

async function readSharedCatalogEntry(key) {
  try {
    const response = await globalThis.caches?.match(key, { cacheName: sharedCatalogCacheName });
    return await response?.json();
  } catch {
    return null;
  }
}

async function writeSharedCatalogEntry(key, entry) {
  try {
    const cache = await globalThis.caches?.open(sharedCatalogCacheName);
    await cache?.put(key, new Response(JSON.stringify(entry)));
  } catch {
    // The catalog can load normally when browser storage is unavailable or full.
  }
}

export async function readSharedCatalogIndex() {
  const index = await readSharedCatalogEntry(sharedIndexKey);
  return index?.version === sharedIndexVersion && typeof index.revision === 'string' && index.revision &&
    Array.isArray(index.movies) && index.movies.every(movie => typeof movie?.id === 'string' && movie.id)
    ? index : null;
}

export function writeSharedCatalogIndex(revision, movies) {
  if (movies.some(movie => !movie || !Object.hasOwn(movie, 'russian_poster_url'))) return;
  return writeSharedCatalogEntry(sharedIndexKey, { version: sharedIndexVersion, revision, movies });
}

export async function readSharedCatalogLinks() {
  const links = await readSharedCatalogEntry(sharedLinksKey);
  return typeof links?.revision === 'string' && links.revision && Array.isArray(links.rows) &&
    links.rows.every(row => typeof row?.id === 'string' && row.id &&
      [row.kinopoisk_url, row.imdb_url, row.letterboxd_url, row.rottentomatoes_url]
        .every(value => value === null || typeof value === 'string'))
    ? links : null;
}

export function writeSharedCatalogLinks(revision, rows) {
  return writeSharedCatalogEntry(sharedLinksKey, { revision, rows });
}

function getSharedCatalogSummaryKey(kind, page) {
  return `/catalog-summary-v1/${kind}${page ? `/${page}` : ''}`;
}

export async function readSharedCatalogSummary(kind, page = null) {
  const summary = await readSharedCatalogEntry(getSharedCatalogSummaryKey(kind, page));
  return typeof summary?.revision === 'string' && summary.revision && Array.isArray(summary.rows) &&
    (!page || (Array.isArray(summary.movieIds) && summary.movieIds.every(id => typeof id === 'string' && id))) &&
    summary.rows.every(row => typeof row?.movie_id === 'string' && row.movie_id &&
      (kind !== 'ratings' || [row.average_rating, row.votes_count, row.rating_sum].every(Number.isFinite)))
    ? summary : null;
}

export function writeSharedCatalogSummary(kind, revision, rows, { page = null, movieIds } = {}) {
  return writeSharedCatalogEntry(getSharedCatalogSummaryKey(kind, page), { revision, rows, movieIds });
}

export function markCatalogFastReturnPending({
  storage = globalThis.sessionStorage,
  key,
  onError = null
} = {}) {
  try {
    setStorageValue(storage, key, '1');
    return true;
  } catch (error) {
    notifyError(onError, error);
    return false;
  }
}

export function consumeCatalogFastReturnPending({
  storage = globalThis.sessionStorage,
  key,
  onError = null
} = {}) {
  try {
    const hasPendingFastReturn = getStorageValue(storage, key) === '1';

    removeStorageValue(storage, key);

    return hasPendingFastReturn;
  } catch (error) {
    notifyError(onError, error);
    return false;
  }
}

export function canUseCatalogSnapshotForPosterPreference(snapshot, preferRussianPosters) {
  return Boolean(snapshot?.preferRussianPosters) === Boolean(preferRussianPosters);
}

export function getCatalogSessionSnapshotSignature(snapshot) {
  if (!snapshot) {
    return '';
  }

  const sortByMovieAndUser = (firstItem, secondItem) => {
    const movieCompare = String(firstItem?.movie_id || '').localeCompare(String(secondItem?.movie_id || ''));

    if (movieCompare !== 0) {
      return movieCompare;
    }

    return String(firstItem?.user_id || '').localeCompare(String(secondItem?.user_id || ''));
  };

  return JSON.stringify({
    version: snapshot.version,
    buildVersion: snapshot.buildVersion,
    dataMutationStamp: snapshot.dataMutationStamp || '',
    userId: snapshot.userId || null,
    ...(snapshot.movieWindow ? { movieWindow: snapshot.movieWindow } : {}),
    movies: snapshot.movies || [],
    movieRatings: [...(snapshot.movieRatings || [])].sort(sortByMovieAndUser),
    movieRatingStats: [...(snapshot.movieRatingStats || [])].sort((firstItem, secondItem) =>
      String(firstItem?.movie_id || '').localeCompare(String(secondItem?.movie_id || ''))
    ),
    ratingStatsAvailable: snapshot.ratingStatsAvailable === true,
    movieWatchlist: [...(snapshot.movieWatchlist || [])].sort(sortByMovieAndUser),
    reviewSummaryAvailable: snapshot.reviewSummaryAvailable === true,
    reviewedMovieIds: [...(snapshot.reviewedMovieIds || [])].sort()
  });
}

export function getCatalogDataSignatureHash(snapshot, {
  forceRefresh = false,
  cache = null
} = {}) {
  if (!snapshot) {
    return '';
  }

  if (!forceRefresh && typeof snapshot.dataSignatureHash === 'string' && snapshot.dataSignatureHash) {
    return snapshot.dataSignatureHash;
  }

  if (!forceRefresh && cache?.get) {
    const cachedHash = cache.get(snapshot);

    if (cachedHash) {
      return cachedHash;
    }
  }

  const signature = getCatalogSessionSnapshotSignature(snapshot);
  const nextHash = `${signature.length}:${getStableStringHash(signature)}`;

  cache?.set?.(snapshot, nextHash);

  if (typeof snapshot === 'object') {
    snapshot.dataSignatureHash = nextHash;
  }

  return nextHash;
}

export function readCatalogSnapshot({
  storage = globalThis.sessionStorage,
  key,
  allowStale = false,
  maxAgeMs = 0,
  isValid = null,
  now = Date.now,
  onError = null
} = {}) {
  try {
    const rawSnapshot = getStorageValue(storage, key);

    if (!rawSnapshot) {
      return null;
    }

    const snapshot = JSON.parse(rawSnapshot);
    const snapshotAge = Number(now()) - Number(snapshot?.savedAt || 0);
    const isExpired = !allowStale && Number.isFinite(maxAgeMs) && maxAgeMs > 0 && snapshotAge > maxAgeMs;
    const isSnapshotValid = typeof isValid === 'function' ? isValid(snapshot) : true;

    if (isExpired || !isSnapshotValid) {
      removeStorageValue(storage, key);
      return null;
    }

    return snapshot;
  } catch (error) {
    notifyError(onError, error);
    removeStorageValue(storage, key);
    return null;
  }
}

export function writeCatalogSnapshot(snapshot, {
  storage = globalThis.sessionStorage,
  key,
  maxAgeMs,
  now = Date.now,
  removeWhenEmpty = false,
  removeOnError = false,
  decorateSnapshot = null,
  onError = null
} = {}) {
  try {
    if (!snapshot) {
      if (removeWhenEmpty) {
        removeStorageValue(storage, key);
      }

      return false;
    }

    const nextSnapshot = typeof decorateSnapshot === 'function'
      ? decorateSnapshot(snapshot)
      : snapshot;

    const { savedAt: _savedAt, ...content } = nextSnapshot;
    const savedAt = now();
    const nextValue = JSON.stringify({ savedAt, ...content });
    const previousValue = getStorageValue(storage, key);
    // Keep the timestamp first so comparing payloads doesn't require parsing the stored snapshot.
    const previousTimestamp = previousValue?.match(/^\{"savedAt":(0|[1-9]\d*)(?=[,}])/);
    const age = savedAt - Number(previousTimestamp?.[1]);

    if (age >= 0 && age <= maxAgeMs &&
        previousValue.slice(previousTimestamp[0].length) === nextValue.slice(`{"savedAt":${savedAt}`.length)) {
      return false;
    }

    setStorageValue(storage, key, nextValue);
    return true;
  } catch (error) {
    notifyError(onError, error);

    if (removeOnError) {
      removeStorageValue(storage, key);
    }

    return false;
  }
}

export function createCatalogDomSnapshotPayload({
  version,
  buildVersion,
  dataMutationStamp = '',
  userId = null,
  preferRussianPosters = false,
  renderStateSignature = '',
  dataSignatureHash = '',
  moviesSectionHeaderHtml = '',
  moviesResultCountText = '',
  quickPresetsHtml = '',
  quickPresetsScrollLeft = 0,
  activeFiltersHtml = '',
  activeFiltersVisible = false,
  paginationTopHtml = '',
  paginationTopHidden = true,
  paginationBottomHtml = '',
  paginationBottomHidden = true,
  containerHtml = '',
  savedAt = Date.now()
} = {}) {
  return {
    version,
    buildVersion,
    dataMutationStamp,
    savedAt,
    userId,
    preferRussianPosters: Boolean(preferRussianPosters),
    viewMode: 'list',
    renderStateSignature,
    dataSignatureHash,
    moviesSectionHeaderHtml,
    moviesResultCountText,
    quickPresetsHtml,
    quickPresetsScrollLeft: Number(quickPresetsScrollLeft) || 0,
    activeFiltersHtml,
    activeFiltersVisible: Boolean(activeFiltersVisible),
    paginationTopHtml,
    paginationTopHidden: Boolean(paginationTopHidden),
    paginationBottomHtml,
    paginationBottomHidden: Boolean(paginationBottomHidden),
    containerHtml
  };
}
