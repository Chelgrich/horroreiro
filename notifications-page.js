const NOTIFICATIONS_HISTORY_LIMIT = 80;
const NOTIFICATIONS_PAGE_SIZE = 24;
const NOTIFICATION_DELIVERY_SELECT = 'event_id, read_at, created_at';
const NOTIFICATION_INDEX_SELECT = 'notification_events (type, created_at)';
const NOTIFICATION_INDEX_CACHE_NAME = 'horroreiro-notification-index';
const NOTIFICATION_INDEX_CACHE_KEY = '/notifications-index-v1';
const NOTIFICATION_INDEX_REVISION_KEY = '/notifications-index-v1/revision';
const NOTIFICATION_ITEMS_LOCK_NAME = 'horroreiro-notification-items';
const NOTIFICATION_ITEMS_CACHE_KEY = '/notifications-items-v1';
const NOTIFICATION_ACTOR_LOCK_NAME = 'horroreiro-notification-actors';
const NOTIFICATION_ACTOR_CACHE_KEY = '/notifications-actors-v1';
const NOTIFICATION_START_LOCK_NAME = 'horroreiro-notification-start';
const NOTIFICATION_START_CACHE_KEY = '/notifications-start-v1';
const NOTIFICATION_START_REUSE_MS = 60000;
const NOTIFICATION_PREFERENCES_LOCK_NAME = 'horroreiro-notification-preferences';
const NOTIFICATION_PREFERENCES_CACHE_KEY = '/notifications-preferences-v1';
const NOTIFICATION_PREFERENCES_REUSE_MS = 60000;
// The timer callbacks for the same minute can arrive a few seconds apart.
const NOTIFICATION_FEED_REUSE_MS = 5000;
const NOTIFICATION_READ_DWELL_MS = 1300;
const NOTIFICATION_READ_VISIBILITY_RATIO = 0.7;
const NOTIFICATION_CONTEXT_SNIPPET_LABELS = {
  review: 'Рецензия',
  comment: 'Комментарий'
};

const NOTIFICATIONS_PAGE_FILTERS = [
  { key: 'all', label: 'Все' },
  { key: 'social', label: 'Реакции' },
  { key: 'replies', label: 'Ответы' },
  { key: 'following', label: 'Отслеживаемые' },
  { key: 'new-movies', label: 'Новинки' }
];

const NOTIFICATIONS_DEFAULT_PREFERENCES = {
  notify_new_movies: true,
  notify_review_likes: true,
  notify_comment_likes: true,
  notify_comment_replies: true,
  notify_review_comments: true,
  notify_new_followers: true
};
const NOTIFICATION_PREFERENCE_KEYS = Object.keys(NOTIFICATIONS_DEFAULT_PREFERENCES);
const NOTIFICATION_PREFERENCE_SELECT = NOTIFICATION_PREFERENCE_KEYS.join(', ');

const NOTIFICATIONS_PREFERENCE_LABELS = {
  notify_new_movies: 'Новые фильмы',
  notify_review_likes: 'Лайки рецензий',
  notify_comment_likes: 'Лайки комментариев',
  notify_comment_replies: 'Ответы на комментарии',
  notify_review_comments: 'Ответы на рецензии',
  notify_new_followers: 'Новые отслеживания'
};

export function createNotificationsPageController(context = {}) {
  const {
    notificationsPage = null,
    supabaseClient = null,
    getCurrentUser,
    hasWarmStartedPageDom,
    readWarmStartState,
    shouldUseAuthenticatedUi,
    restoreSession,
    bindSharedAuthStateListener,
    openAuthModal,
    showAppMessage,
    escapeHtml,
    buildFollowingPageUrl,
    buildUserPageUrl,
    buildMoviePageUrl,
    getUserPageAvatarLetter,
    getPublicProfileDisplayName,
    getPublicProfileAvatarUrl,
    getPublicProfileHandle,
    fetchPublicProfilesByIds,
    getManualSimilarMovieLabel,
    getMovieContentWarningCoverText,
    getMovieReviewAnchorId,
    getMovieCommentAnchorId,
    formatShortDateTime,
    getUserPageMovieCardHtml,
    bindUserPageRailControls,
    runConfirmedAction,
    isNotificationsUnavailableError,
    setNotificationsUnavailable,
    refreshNotificationsUnreadCount,
    commitNotificationsUnreadChange,
    broadcastNotificationPreferences,
    withNotificationBrowserLock
  } = context;

  let notificationsPageItems = [];
  let notificationsPageIndex = [];
  let visibleLimit = NOTIFICATIONS_PAGE_SIZE;
  let nextPageObserver = null;
  let didFailNextPage = false;
  let notificationsPageFilter = 'all';
  let isNotificationsPageMarkingAllRead = false;
  let isNotificationsPageClearingAll = false;
  let notificationsPagePreferences = null;
  let notificationPreferencesVersion = 0;
  let preferencesRequest = null;
  let didFailPreferences = false;
  const notificationPreferenceWrites = new Map();
  const notificationReadDwellTimers = new Map();
  let notificationReadObserver = null;
  let areNotificationReadTrackingEventsBound = false;
  let viewer = null;
  let didSyncViewer = false;
  let pageRequest = null;
  let hasLoadedFeed = false;
  let feedVersion = 0;
  const pendingReads = new Set();
  const pendingActorIds = new Set();
  try {
    localStorage.removeItem('horroreiro_notification_index_v1');
    localStorage.removeItem('horroreiro_notification_index_v1_revision');
  } catch {
    // Older snapshots can only be present in browsers that allow storage.
  }

  function syncViewer() {
    const userId = shouldUseAuthenticatedUi() ? getCurrentUser()?.id : null;
    const preserveWarmDom = !didSyncViewer && hasWarmStartedPageDom();
    didSyncViewer = true;
    if ((viewer?.id ?? null) === (userId ?? null)) return;
    if (viewer) void invalidateSharedNotificationIndex();
    viewer = userId ? { id: userId } : null;
    pageRequest = null;
    hasLoadedFeed = false;
    notificationsPageItems = [];
    notificationsPageIndex = [];
    visibleLimit = NOTIFICATIONS_PAGE_SIZE;
    didFailNextPage = false;
    nextPageObserver?.disconnect();
    notificationsPagePreferences = null;
    notificationPreferencesVersion = 0;
    preferencesRequest = null;
    didFailPreferences = false;
    notificationsPageFilter = 'all';
    isNotificationsPageMarkingAllRead = false;
    isNotificationsPageClearingAll = false;
    pendingReads.clear();
    pendingActorIds.clear();
    notificationPreferenceWrites.clear();
    clearNotificationReadDwellTimers();
    notificationReadObserver?.disconnect();
    if (viewer && preserveWarmDom && restoreWarmStartState()) return;
    if (viewer) renderNotificationsPageLoading();
    else renderNotificationsPageAuthGate();
  }

  function getWarmStartState() {
    if (!hasLoadedFeed || !viewer || !shouldUseAuthenticatedUi() || viewer.id !== getCurrentUser()?.id) return null;
    let anchor = null;
    for (const card of notificationsPage.querySelectorAll('[data-notification-event-id]')) {
      const rect = card.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
      anchor = { id: card.dataset.notificationEventId, top: rect.top };
      break;
    }
    return {
      filter: notificationsPageFilter,
      visibleLimit: Math.min(visibleLimit, NOTIFICATIONS_HISTORY_LIMIT),
      index: notificationsPageIndex,
      items: notificationsPageItems,
      anchor
    };
  }

  function restoreWarmStartState() {
    const state = readWarmStartState();
    if (!state || !Array.isArray(state.index) || !Array.isArray(state.items) ||
        state.index.length > NOTIFICATIONS_HISTORY_LIMIT || state.items.length > NOTIFICATIONS_HISTORY_LIMIT ||
        !Number.isInteger(state.visibleLimit) || state.visibleLimit < NOTIFICATIONS_PAGE_SIZE ||
        state.visibleLimit > NOTIFICATIONS_HISTORY_LIMIT ||
        !NOTIFICATIONS_PAGE_FILTERS.some(filter => filter.key === state.filter) ||
        !notificationsPage.querySelector('.notifications-page-list')) return false;
    notificationsPageFilter = state.filter;
    visibleLimit = state.visibleLimit;
    updateNotificationWindow(state.index, state.items);
    hasLoadedFeed = true;
    bindUserPageRailControls(notificationsPage);
    bindNotificationsPageReadTracking();
    syncNextNotificationPage();
    return true;
  }

  function getNotificationEventTimestampMs(item) {
    const timestamp = new Date(item?.createdAt || item?.deliveryCreatedAt || 0).getTime();

    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  function getNotificationCategory(type) {
    if (type === 'new_movies_digest') {
      return 'new-movies';
    }

    if (type === 'followed_rating' || type === 'followed_watchlist' || type === 'followed_review') {
      return 'following';
    }

    if (type === 'comment_reply' || type === 'review_comment') {
      return 'replies';
    }

    return 'social';
  }

  function getNotificationMovieIdsFromPayload(payload) {
    const movieIds = Array.isArray(payload?.movie_ids) ? payload.movie_ids : [];

    return [...new Set(
      movieIds
        .map(movieId => String(movieId || '').trim())
        .filter(Boolean)
    )];
  }

  function normalizeNotificationRow(row) {
    const event = Array.isArray(row?.notification_events)
      ? row.notification_events[0]
      : row?.notification_events;

    const id = event?.id || row?.event_id;
    if (!event || !id) {
      return null;
    }

    return {
      id: String(id),
      type: String(event.type || '').trim(),
      actorId: String(event.actor_id || '').trim(),
      movieId: String(event.movie_id || '').trim(),
      entityId: String(event.entity_id || '').trim(),
      payload: event.payload && typeof event.payload === 'object' ? event.payload : {},
      createdAt: event.created_at,
      deliveryCreatedAt: row?.created_at,
      readAt: row?.read_at || null
    };
  }

  async function openSharedNotificationCache() {
    try {
      return await globalThis.caches?.open(NOTIFICATION_INDEX_CACHE_NAME);
    } catch {
      return null;
    }
  }

  async function readSharedNotificationEntry(cache, key) {
    try {
      const response = await cache?.match(key);
      return await response?.json() ?? null;
    } catch {
      return null;
    }
  }

  async function invalidateSharedNotificationIndex() {
    try {
      const cache = await openSharedNotificationCache();
      if (!cache) return;
      const revision = crypto.randomUUID();
      await cache.put(NOTIFICATION_INDEX_REVISION_KEY, new Response(JSON.stringify(revision)));
      await Promise.all([
        cache.delete(NOTIFICATION_INDEX_CACHE_KEY),
        cache.delete(NOTIFICATION_ITEMS_CACHE_KEY),
        cache.delete(NOTIFICATION_START_CACHE_KEY)
      ]);
    } catch {
      // The local feed still applies the mutation directly.
    }
  }

  async function fetchNotificationIndex(actor, scheduled) {
    const acceptAfter = Date.now() - (scheduled ? NOTIFICATION_FEED_REUSE_MS : 0);
    const rows = await withNotificationBrowserLock(NOTIFICATION_INDEX_CACHE_NAME, actor.id, async coordinated => {
      if (viewer !== actor) return null;
      const cache = coordinated ? await openSharedNotificationCache() : null;
      const [snapshot, revision] = await Promise.all([
        readSharedNotificationEntry(cache, NOTIFICATION_INDEX_CACHE_KEY),
        readSharedNotificationEntry(cache, NOTIFICATION_INDEX_REVISION_KEY)
      ]);
      if (viewer !== actor) return null;
      if (snapshot?.userId === actor.id && snapshot.revision === revision && Array.isArray(snapshot.rows) &&
          snapshot.rows.length <= NOTIFICATIONS_HISTORY_LIMIT &&
          Number.isFinite(snapshot.fetchedAt) && snapshot.fetchedAt >= acceptAfter && snapshot.fetchedAt <= Date.now()) {
        return snapshot.rows;
      }

      const { data, error } = await supabaseClient
        .from('notification_deliveries')
        .select(`${NOTIFICATION_DELIVERY_SELECT}, ${NOTIFICATION_INDEX_SELECT}`)
        .eq('recipient_id', actor.id)
        .order('created_at', { ascending: false })
        .order('event_id', { ascending: true })
        .limit(NOTIFICATIONS_HISTORY_LIMIT);
      if (error) throw error;
      if (viewer !== actor) return null;
      if (cache) {
        if (await readSharedNotificationEntry(cache, NOTIFICATION_INDEX_REVISION_KEY) !== revision) return null;
        if (viewer !== actor) return null;
        try {
          await cache.put(NOTIFICATION_INDEX_CACHE_KEY, new Response(JSON.stringify({
            userId: actor.id, revision, fetchedAt: Date.now(), rows: data || []
          })));
        } catch {
          // The response can still be used by the requesting tab.
        }
      }
      return data || [];
    });
    return rows?.map(normalizeNotificationRow).filter(Boolean);
  }

  function readNotificationItems({ rows, movies, reviews, comments }) {
    const moviesById = new Map(movies.map(movie => [String(movie.id), movie]));
    const reviewsById = new Map(reviews.map(review => [String(review.id), review]));
    const commentsById = new Map(comments.map(comment => [String(comment.id), comment]));
    return rows.map(normalizeNotificationRow).filter(Boolean).map(item => ({
      ...item,
      movie: moviesById.get(item.movieId),
      reviewSnippet: reviewsById.get(item.entityId),
      commentSnippet: commentsById.get(item.entityId),
      digestMovies: getNotificationMovieIdsFromPayload(item.payload).map(id => moviesById.get(id)).filter(Boolean)
    }));
  }

  function fetchSharedNotificationRows(actor, ids, { lockName, cacheKey, readRows, revisionKey }) {
    const acceptAfter = Date.now() - NOTIFICATION_FEED_REUSE_MS;
    return withNotificationBrowserLock(lockName, actor.id, async coordinated => {
      if (viewer !== actor) return null;
      const cache = coordinated ? await openSharedNotificationCache() : null;
      const [snapshot, revision] = await Promise.all([
        readSharedNotificationEntry(cache, cacheKey),
        revisionKey ? readSharedNotificationEntry(cache, revisionKey) : null
      ]);
      if (viewer !== actor) return null;

      const byId = new Map();
      if (snapshot?.userId === actor.id && snapshot.revision === revision &&
          Array.isArray(snapshot.entries) && snapshot.entries.length <= NOTIFICATIONS_HISTORY_LIMIT) {
        const now = Date.now();
        for (const entry of snapshot.entries) {
          if (typeof entry?.id === 'string' && (entry.item === null || entry.item?.id === entry.id) &&
              Number.isFinite(entry.fetchedAt) && entry.fetchedAt >= acceptAfter && entry.fetchedAt <= now) {
            byId.set(entry.id, entry);
          }
        }
      }

      const needed = ids.filter(id => !byId.has(id));
      if (needed.length) {
        const rows = await readRows(needed);
        if (viewer !== actor) return null;
        const items = new Map((rows || []).map(item => [item.id, item]));
        const fetchedAt = Date.now();
        for (const id of needed) byId.set(id, { id, fetchedAt, item: items.get(id) || null });

        if (cache) {
          if (revisionKey && await readSharedNotificationEntry(cache, revisionKey) !== revision) return null;
          if (viewer !== actor) return null;
          try {
            await cache.put(cacheKey, new Response(JSON.stringify({
              userId: actor.id, revision, entries: [...byId.values()].slice(-NOTIFICATIONS_HISTORY_LIMIT)
            })));
          } catch {
            // The requesting tab can still use the RPC response.
          }
        }
      }
      return ids.map(id => byId.get(id)?.item).filter(Boolean);
    });
  }

  function fetchNotificationItems(actor, eventIds) {
    return fetchSharedNotificationRows(actor, eventIds, {
      lockName: NOTIFICATION_ITEMS_LOCK_NAME,
      cacheKey: NOTIFICATION_ITEMS_CACHE_KEY,
      revisionKey: NOTIFICATION_INDEX_REVISION_KEY,
      async readRows(ids) {
        const { data, error } = await supabaseClient.rpc('get_notification_items', { p_event_ids: ids }, { get: true });
        if (error) throw error;
        return readNotificationItems(data);
      }
    });
  }

  async function fetchNotificationsStart(actor, reuse) {
    const readStart = async coordinated => {
      if (viewer !== actor) return null;
      const cache = coordinated ? await openSharedNotificationCache() : null;
      const [snapshot, revision] = await Promise.all([
        readSharedNotificationEntry(cache, NOTIFICATION_START_CACHE_KEY),
        readSharedNotificationEntry(cache, NOTIFICATION_INDEX_REVISION_KEY)
      ]);
      if (viewer !== actor) return null;
      const age = Date.now() - snapshot?.fetchedAt;
      if (snapshot?.userId === actor.id && snapshot.revision === revision && Number.isFinite(snapshot.fetchedAt) &&
          age >= 0 && age < NOTIFICATION_START_REUSE_MS &&
          ['index', 'rows', 'movies', 'reviews', 'comments'].every(key => Array.isArray(snapshot.data?.[key])) &&
          snapshot.data.index.length <= NOTIFICATIONS_HISTORY_LIMIT && snapshot.data.rows.length <= NOTIFICATIONS_PAGE_SIZE) {
        return { data: snapshot.data, revalidate: age >= NOTIFICATION_FEED_REUSE_MS };
      }

      const { data, error } = await supabaseClient.rpc('get_notifications_start', {}, { get: true });
      if (error) throw error;
      if (viewer !== actor) return null;
      if (cache) {
        if (await readSharedNotificationEntry(cache, NOTIFICATION_INDEX_REVISION_KEY) !== revision) {
          return { data, revalidate: true };
        }
        if (viewer !== actor) return null;
        try {
          await cache.put(NOTIFICATION_START_CACHE_KEY, new Response(JSON.stringify({
            userId: actor.id, revision, fetchedAt: Date.now(), data
          })));
        } catch {
          // The requesting tab can still use the RPC response.
        }
      }
      return { data, revalidate: false };
    };
    const start = reuse
      ? await withNotificationBrowserLock(NOTIFICATION_START_LOCK_NAME, actor.id, readStart)
      : await readStart(false);
    if (!start) return null;
    return {
      index: sortNotificationItems(start.data.index.map(normalizeNotificationRow).filter(Boolean)),
      rows: readNotificationItems(start.data),
      revalidate: start.revalidate
    };
  }

  function normalizeNotificationPreferences(data) {
    return Object.fromEntries(NOTIFICATION_PREFERENCE_KEYS.map(key => [key, Boolean(data[key])]));
  }

  function isNotificationPreferencesSnapshot(snapshot, userId) {
    return Boolean(userId && snapshot?.userId === userId && Number.isFinite(snapshot.checkedAt) &&
      Number.isFinite(snapshot.version) && snapshot.version >= snapshot.checkedAt &&
      NOTIFICATION_PREFERENCE_KEYS.every(key => typeof snapshot.values?.[key] === 'boolean'));
  }

  function applyNotificationPreferences(snapshot) {
    if (!isNotificationPreferencesSnapshot(snapshot, viewer?.id) || snapshot.version < notificationPreferencesVersion) return;
    notificationsPagePreferences = snapshot.values;
    notificationPreferencesVersion = snapshot.version;
    didFailPreferences = false;
    syncNotificationPreferenceControls();
  }

  async function saveNotificationPreferencesSnapshot(cache, actor, values, previous) {
    const checkedAt = Date.now();
    const version = Math.max(checkedAt, notificationPreferencesVersion + 1,
      isNotificationPreferencesSnapshot(previous, actor.id) ? previous.version + 1 : 0);
    const snapshot = { userId: actor.id, values, checkedAt, version };
    try {
      await cache?.put(NOTIFICATION_PREFERENCES_CACHE_KEY, new Response(JSON.stringify(snapshot)));
    } catch {
      // Other open tabs can still receive the confirmed change through the channel.
    }
    return snapshot;
  }

  async function fetchCurrentNotificationPreferences(actor) {
    const { data, error } = await supabaseClient
      .from('notification_preferences')
      .select(NOTIFICATION_PREFERENCE_SELECT)
      .eq('user_id', actor.id)
      .maybeSingle();
    if (viewer !== actor) return null;

    if (error) {
      if (isNotificationsUnavailableError(error)) {
        setNotificationsUnavailable(true);
        return { values: NOTIFICATIONS_DEFAULT_PREFERENCES, confirmed: false };
      }

      throw error;
    }

    if (data) {
      return { values: normalizeNotificationPreferences(data), confirmed: true };
    }

    const insertPayload = {
      user_id: actor.id,
      ...NOTIFICATIONS_DEFAULT_PREFERENCES
    };
    const { error: insertError } = await supabaseClient
      .from('notification_preferences')
      .insert(insertPayload);
    if (viewer !== actor) return null;

    if (insertError && insertError.code !== '23505') {
      if (isNotificationsUnavailableError(insertError)) {
        setNotificationsUnavailable(true);
        return { values: NOTIFICATIONS_DEFAULT_PREFERENCES, confirmed: false };
      }

      throw insertError;
    }

    if (insertError?.code === '23505') {
      const { data: existing, error: existingError } = await supabaseClient
        .from('notification_preferences')
        .select(NOTIFICATION_PREFERENCE_SELECT)
        .eq('user_id', actor.id)
        .single();
      if (existingError) throw existingError;
      return { values: normalizeNotificationPreferences(existing), confirmed: true };
    }
    return { values: NOTIFICATIONS_DEFAULT_PREFERENCES, confirmed: true };
  }

  function fetchNotificationActors(currentViewer, actorIds) {
    return fetchPublicProfilesByIds(actorIds, {
      readMissingProfiles: (ids, readRows) => fetchSharedNotificationRows(currentViewer, ids, {
        lockName: NOTIFICATION_ACTOR_LOCK_NAME,
        cacheKey: NOTIFICATION_ACTOR_CACHE_KEY,
        readRows
      })
    });
  }

  async function loadVisibleNotificationActors() {
    const currentViewer = viewer;
    if (!currentViewer) return;
    const actorIds = new Set();
    for (const { actor, actorId } of getVisibleNotificationItems()) {
      if (actorId && actor === undefined && !pendingActorIds.has(actorId)) actorIds.add(actorId);
    }
    if (!actorIds.size) return;
    for (const id of actorIds) pendingActorIds.add(id);

    try {
      const profiles = await fetchNotificationActors(currentViewer, [...actorIds]);
      if (viewer !== currentViewer) return;
      const profilesById = new Map(profiles.map(profile => [String(profile.id), profile]));
      for (const item of notificationsPageItems) {
        if (!actorIds.has(item.actorId)) continue;
        item.actor = profilesById.get(item.actorId) ?? null;
        if (!item.actor) continue;
        const node = getNotificationElementByEventId(item.id);
        const name = node?.querySelector('[data-notification-actor-name]');
        const avatar = node?.querySelector('[data-notification-actor-avatar]');
        if (name) name.innerHTML = getNotificationActorLinkHtml(item.actor);
        if (avatar) avatar.innerHTML = getNotificationAvatarHtml(item);
      }
    } catch (error) {
      if (viewer === currentViewer) console.warn('Ошибка загрузки авторов уведомлений:', error);
    } finally {
      if (viewer === currentViewer) {
        for (const id of actorIds) pendingActorIds.delete(id);
      }
    }
  }

  function sortNotificationItems(items) {
    return items.sort((first, second) => getNotificationEventTimestampMs(second) - getNotificationEventTimestampMs(first) ||
      first.id.localeCompare(second.id));
  }

  function getNotificationActorLinkHtml(actor) {
    if (!actor) {
      return '<span class="notifications-page-actor">Пользователь</span>';
    }

    const displayName = getPublicProfileDisplayName(actor);
    const handle = getPublicProfileHandle(actor);

    return `
      <a class="notifications-page-actor" href="${escapeHtml(buildUserPageUrl(handle))}" title="${escapeHtml(displayName)}">
        ${escapeHtml(displayName)}
      </a>
    `;
  }

  function getNotificationMovieDisplayTitle(movie, fallbackTitle = 'фильм') {
    if (!movie) {
      return fallbackTitle;
    }

    const title = String(movie.title || getManualSimilarMovieLabel(movie) || fallbackTitle).trim();
    const year = Number(movie.year || 0);

    return Number.isFinite(year) && year > 0 ? `${title} (${year})` : title;
  }

  function getNotificationMovieLinkHtml(movie, fallbackTitle = 'фильм') {
    if (!movie) {
      return `<span class="notifications-page-movie">${escapeHtml(fallbackTitle)}</span>`;
    }

    return `<a class="notifications-page-movie" href="${escapeHtml(buildMoviePageUrl(movie))}">${escapeHtml(getNotificationMovieDisplayTitle(movie, fallbackTitle))}</a>`;
  }

  function getNotificationProfileAvatarHtml(profile, className = 'notifications-page-avatar', size = 'small') {
    const displayName = getPublicProfileDisplayName(profile);
    const avatarUrl = getPublicProfileAvatarUrl(profile);
    const modifierClass = size ? ` ${className}-${size}` : '';

    if (avatarUrl) {
      return `
        <img
          class="${className}${modifierClass}"
          src="${escapeHtml(avatarUrl)}"
          alt="Аватар пользователя ${escapeHtml(displayName)}"
          loading="lazy"
          decoding="async"
        >
      `;
    }

    return `
      <span class="${className}${modifierClass}" aria-hidden="true">
        ${escapeHtml(getUserPageAvatarLetter(displayName))}
      </span>
    `;
  }

  function getNotificationAvatarHtml(item) {
    if (item.type === 'new_movies_digest') {
      return '<span class="notifications-page-avatar notifications-page-avatar-system" aria-hidden="true">+</span>';
    }

    const avatarHtml = getNotificationProfileAvatarHtml(item.actor);
    const actorHandle = item.actor ? getPublicProfileHandle(item.actor) : '';
    if (!actorHandle) return avatarHtml;
    return `
      <a href="${escapeHtml(buildUserPageUrl(actorHandle))}" class="notifications-page-avatar-link"
        aria-label="Профиль ${escapeHtml(getPublicProfileDisplayName(item.actor))}">
        ${avatarHtml}
      </a>
    `;
  }

  function getNotificationBadgeLabelHtml(item) {
    if (item.type === 'followed_rating') {
      const rating = Number(item.payload?.rating || 0);

      return rating
        ? `Оценка <strong>${escapeHtml(rating)}</strong><span>★</span>`
        : 'Оценка';
    }

    if (item.type === 'followed_watchlist') {
      return 'Смотреть позже';
    }

    if (item.type === 'followed_review') {
      return 'Рецензия';
    }

    if (item.type === 'new_movies_digest') {
      return 'Новинки';
    }

    if (item.type === 'review_liked' || item.type === 'comment_liked') {
      return 'Реакция';
    }

    if (item.type === 'comment_reply' || item.type === 'review_comment') {
      return 'Ответ';
    }

    if (item.type === 'profile_followed') {
      return 'Новое отслеживание';
    }

    return '';
  }

  function getNotificationBadgeHtml(item) {
    const labelHtml = getNotificationBadgeLabelHtml(item);

    if (!labelHtml) {
      return '';
    }

    return `
      <span class="notifications-page-type-badge${item.type === 'followed_rating' ? ' is-rating' : ''}">
        ${labelHtml}
      </span>
    `;
  }

  function getNotificationContextKind(item) {
    if (item.type === 'review_liked' || item.type === 'followed_review') {
      return 'review';
    }

    if (item.type === 'comment_liked' || item.type === 'comment_reply' || item.type === 'review_comment') {
      return 'comment';
    }

    return '';
  }

  function getNotificationContextSource(item) {
    const contextKind = getNotificationContextKind(item);

    if (contextKind === 'review') {
      return item.reviewSnippet || null;
    }

    if (contextKind === 'comment') {
      return item.commentSnippet || null;
    }

    return null;
  }

  function getNotificationContextText(source, contextKind) {
    if (!source) {
      return '';
    }

    const label = NOTIFICATION_CONTEXT_SNIPPET_LABELS[contextKind] || 'Текст';

    if (source.is_deleted) {
      return `${label} удалён.`;
    }

    if (source.contains_spoilers || source.contains_profanity) {
      return getMovieContentWarningCoverText(source, label);
    }

    return (contextKind === 'review' ? source.review_text : source.comment_text) || '';
  }

  function getNotificationContextAnchorId(source, contextKind) {
    if (!source?.id) {
      return '';
    }

    return contextKind === 'review'
      ? getMovieReviewAnchorId(source.id)
      : getMovieCommentAnchorId(source.id);
  }

  function getNotificationContextHtml(item) {
    const contextKind = getNotificationContextKind(item);
    const source = getNotificationContextSource(item);
    const contextText = getNotificationContextText(source, contextKind);
    const anchorId = getNotificationContextAnchorId(source, contextKind);

    if (!contextKind || !source || !contextText) {
      return '';
    }

    const label = NOTIFICATION_CONTEXT_SNIPPET_LABELS[contextKind] || 'Текст';
    const contextInnerHtml = `
      <span class="notifications-page-context-label">${escapeHtml(label)}</span>
      <span class="notifications-page-context-text">${escapeHtml(contextText)}</span>
    `;

    if (!item.movie || !anchorId) {
      return `<div class="notifications-page-context">${contextInnerHtml}</div>`;
    }

    return `
      <a class="notifications-page-context" href="${escapeHtml(`${buildMoviePageUrl(item.movie)}#${anchorId}`)}">
        ${contextInnerHtml}
      </a>
    `;
  }

  function getNotificationMovieCardHtml(movie) {
    if (!movie) {
      return '';
    }

    return getUserPageMovieCardHtml({ movie });
  }

  function getNotificationDigestMoviesHtml(item) {
    const digestMovies = item.digestMovies || [];
    const digestCount = Math.max(getNotificationMovieIdsFromPayload(item.payload).length, digestMovies.length);

    return `
      <div class="notifications-page-digest-summary">
        Добавлены новые фильмы${digestCount ? ` (${digestCount})` : ''}
      </div>
      ${
        digestMovies.length
          ? `
            <div class="notifications-page-movie-rail-shell user-page-movie-rail-shell" data-user-page-rail-shell="true">
              <button
                class="user-page-rail-button user-page-rail-button-prev notifications-page-movie-rail-button"
                type="button"
                data-user-page-rail-prev="true"
                aria-label="Прокрутить новинки назад"
                hidden
              >
                <span class="user-page-rail-button-icon" aria-hidden="true"></span>
              </button>
              <div class="notifications-page-movie-rail user-page-movie-rail" data-user-page-rail="true" tabindex="0">
                ${digestMovies.map(getNotificationMovieCardHtml).join('')}
              </div>
              <button
                class="user-page-rail-button user-page-rail-button-next notifications-page-movie-rail-button"
                type="button"
                data-user-page-rail-next="true"
                aria-label="Прокрутить новинки вперёд"
                hidden
              >
                <span class="user-page-rail-button-icon" aria-hidden="true"></span>
              </button>
            </div>
          `
          : ''
      }
    `;
  }

  function getNotificationBodyHtml(item) {
    const movieHtml = getNotificationMovieLinkHtml(item.movie);
    let mainHtml = '';

    if (item.type === 'review_liked') {
      mainHtml = `оценил(а) вашу рецензию к фильму ${movieHtml}.`;
    }
    else if (item.type === 'comment_liked') {
      mainHtml = `оценил(а) ваш комментарий к фильму ${movieHtml}.`;
    }
    else if (item.type === 'comment_reply') {
      mainHtml = `ответил(а) на ваш комментарий к фильму ${movieHtml}.`;
    }
    else if (item.type === 'review_comment') {
      mainHtml = `оставил(а) комментарий к вашей рецензии к фильму ${movieHtml}.`;
    }
    else if (item.type === 'followed_rating') {
      mainHtml = `оценил(а) фильм ${movieHtml}.`;
    }
    else if (item.type === 'followed_watchlist') {
      mainHtml = `добавил(а) фильм ${movieHtml} в «Смотреть позже».`;
    }
    else if (item.type === 'followed_review') {
      mainHtml = `написал(а) рецензию к фильму ${movieHtml}.`;
    }
    else if (item.type === 'profile_followed') {
      mainHtml = 'начал(а) отслеживать ваш профиль.';
    }
    else if (item.type === 'new_movies_digest') {
      return getNotificationDigestMoviesHtml(item);
    }
    return `
      <div class="notifications-page-item-main-text">
        ${mainHtml ? `<div class="notifications-page-actor-name" data-notification-actor-name>${getNotificationActorLinkHtml(item.actor)}</div>` : ''}
        ${mainHtml || 'Новое уведомление.'}
      </div>
      ${getNotificationContextHtml(item)}
    `;
  }

  function getNotificationsPageFilterCounts(items = []) {
    const counts = new Map(NOTIFICATIONS_PAGE_FILTERS.map(filter => [filter.key, 0]));

    for (const item of items) {
      const category = getNotificationCategory(item.type);

      counts.set('all', (counts.get('all') || 0) + 1);
      counts.set(category, (counts.get(category) || 0) + 1);
    }

    return counts;
  }

  function renderNotificationsPreferenceToggles(preferences) {
    return Object.entries(NOTIFICATIONS_PREFERENCE_LABELS)
      .map(([key, label]) => {
        const isChecked = notificationPreferenceWrites.get(key) ?? Boolean(preferences?.[key]);
        const isBusy = !preferences || notificationPreferenceWrites.has(key);

        return `
          <label class="notifications-page-preference">
            <input
              type="checkbox"
              data-notification-preference-key="${escapeHtml(key)}"
              ${isChecked ? 'checked' : ''}
              ${isBusy ? 'disabled' : ''}
            >
            <span>${escapeHtml(label)}</span>
          </label>
        `;
      })
      .join('');
  }

  function renderNotificationsPagePreferences(preferences) {
    return `
      <section class="notifications-page-settings" aria-busy="${!preferences && !didFailPreferences}">
        <div class="notifications-page-settings-header">
          <h2>Настройки уведомлений</h2>
          <a href="${escapeHtml(buildFollowingPageUrl())}" class="notifications-page-settings-action">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4 7h10"></path>
              <path d="M18 7h2"></path>
              <path d="M16 5v4"></path>
              <path d="M4 17h2"></path>
              <path d="M10 17h10"></path>
              <path d="M8 15v4"></path>
            </svg>
            <span>Отслеживаемые профили</span>
          </a>
        </div>
        <div class="notifications-page-preferences">
          ${renderNotificationsPreferenceToggles(preferences)}
        </div>
        <button type="button" class="secondary-button" data-notification-preferences-retry ${didFailPreferences ? '' : 'hidden'}>
          Повторить загрузку настроек
        </button>
      </section>
    `;
  }

  function renderNotificationsPageFilters(items = []) {
    const counts = getNotificationsPageFilterCounts(items);

    return `
      <div class="notifications-page-toolbar">
        <div class="notifications-page-filter-list" role="tablist" aria-label="Фильтр уведомлений">
          ${NOTIFICATIONS_PAGE_FILTERS.map(filter => {
            const count = counts.get(filter.key) || 0;
            const isActive = notificationsPageFilter === filter.key;

            return `
              <button
                type="button"
                class="notifications-page-filter${isActive ? ' is-active' : ''}"
                data-notification-filter="${escapeHtml(filter.key)}"
                aria-pressed="${isActive ? 'true' : 'false'}"
              >
                ${escapeHtml(filter.label)}
                <span>${escapeHtml(count)}</span>
              </button>
            `;
          }).join('')}
        </div>
        <div class="notifications-page-toolbar-actions">
          <button
            type="button"
            class="secondary-button notifications-page-clear-all-button"
            data-notifications-clear-all="true"
            aria-label="Очистить все уведомления"
            title="Очистить всё"
            ${isNotificationsPageClearingAll || isNotificationsPageMarkingAllRead || !items.length ? 'disabled' : ''}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M18 6 6 18"></path>
              <path d="m6 6 12 12"></path>
            </svg>
            <span>Очистить всё</span>
          </button>
          <button
            type="button"
            class="secondary-button notifications-page-read-all-button"
            data-notifications-mark-all-read="true"
            ${isNotificationsPageMarkingAllRead || isNotificationsPageClearingAll || !items.some(item => !item.readAt) ? 'disabled' : ''}
          >
            Отметить все прочитанными
          </button>
        </div>
      </div>
    `;
  }

  function renderNotificationsPageItem(item) {
    const timestampMs = getNotificationEventTimestampMs(item);
    const dateLabel = formatShortDateTime(timestampMs);
    const readClass = item.readAt ? ' is-read' : ' is-unread';

    return `
      <article
        class="notifications-page-item${readClass}"
        data-notification-event-id="${escapeHtml(item.id)}"
      >
        <div class="notifications-page-avatar-shell">
          <div data-notification-actor-avatar>${getNotificationAvatarHtml(item)}</div>
          ${item.readAt ? '' : '<span class="notifications-page-unread-dot" aria-hidden="true"></span>'}
        </div>
        <div class="notifications-page-item-body">
          <div class="notifications-page-item-topline">
            ${getNotificationBadgeHtml(item)}
            ${dateLabel ? `<time datetime="${new Date(timestampMs).toISOString()}">${escapeHtml(dateLabel)}</time>` : ''}
          </div>
          <div class="notifications-page-item-text">
            ${getNotificationBodyHtml(item)}
          </div>
        </div>
      </article>
    `;
  }

  function getFilteredNotificationIndex(index = notificationsPageIndex) {
    return notificationsPageFilter === 'all'
      ? index
      : index.filter(item => getNotificationCategory(item.type) === notificationsPageFilter);
  }

  function getVisibleNotificationItems() {
    const byId = new Map(notificationsPageItems.map(item => [item.id, item]));
    return getFilteredNotificationIndex().slice(0, visibleLimit).map(entry => byId.get(entry.id)).filter(Boolean);
  }

  function renderEmptyFeed() {
    if (getFilteredNotificationIndex().length) {
      const text = didFailNextPage ? 'Не удалось загрузить уведомления.' : 'Загружаем уведомления…';
      return `<div class="notifications-page-empty-state" role="status">${text}</div>`;
    }
    const text = notificationsPageIndex.length ? 'В этом разделе пока нет уведомлений.' : 'Уведомлений пока нет.';
    return `<div class="notifications-page-empty-state">${text}</div>`;
  }

  function renderNotificationsPageList() {
    const visible = getVisibleNotificationItems();
    return `
      <div class="notifications-page-list">
        ${visible.length ? visible.map(renderNotificationsPageItem).join('') : renderEmptyFeed()}
      </div>
      <button class="secondary-button notifications-page-next" type="button" data-notification-next-page hidden>
        Загрузить ещё
      </button>
    `;
  }

  function syncNextNotificationPage() {
    nextPageObserver?.disconnect();
    const button = notificationsPage.querySelector('[data-notification-next-page]');
    if (!button) return;
    const hasMore = getVisibleNotificationItems().length < getFilteredNotificationIndex().length;
    const isLoading = pageRequest && !pageRequest.background;
    button.hidden = !hasMore;
    button.disabled = Boolean(isLoading || isNotificationsPageMarkingAllRead || isNotificationsPageClearingAll);
    button.textContent = didFailNextPage ? 'Повторить загрузку' : isLoading ? 'Загружаем…' : 'Загрузить ещё';
    if (!hasMore || button.disabled || didFailNextPage || typeof IntersectionObserver === 'undefined') return;
    nextPageObserver ??= new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting && entry.target.isConnected && !entry.target.disabled)) {
        loadNextNotificationPage();
      }
    }, { rootMargin: '120px' });
    nextPageObserver.observe(button);
  }

  function syncFeedDom(previousItems) {
    const list = notificationsPage.querySelector('.notifications-page-list');
    const visibleItems = getVisibleNotificationItems();
    const visibleIds = new Set(visibleItems.map(item => item.id));
    const previousNodes = Array.from(list.children).filter(node => node.dataset.notificationEventId);
    const anchor = window.scrollY > 0 && previousNodes.find(node => {
      const rect = node.getBoundingClientRect();
      return visibleIds.has(node.dataset.notificationEventId) && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;
    const nodesById = new Map();
    for (const node of previousNodes) {
      const id = node.dataset.notificationEventId;
      if (visibleIds.has(id)) nodesById.set(id, node);
      else {
        clearNotificationReadDwell(id);
        notificationReadObserver?.unobserve(node);
        node.remove();
      }
    }

    if (!visibleItems.length) {
      const html = renderEmptyFeed();
      if (list.innerHTML !== html) list.innerHTML = html;
    } else {
      list.querySelector('.notifications-page-empty-state')?.remove();
      const previousById = new Map(previousItems.map(item => [item.id, item]));
      let cursor = list.firstElementChild;
      for (const item of visibleItems) {
        const node = nodesById.get(item.id);
        if (node) {
          if (node !== cursor) list.insertBefore(node, cursor);
          cursor = node.nextElementSibling;
          if (Boolean(previousById.get(item.id)?.readAt) !== Boolean(item.readAt)) {
            syncNotificationReadState(node, item.readAt);
          }
        } else {
          if (cursor) cursor.insertAdjacentHTML('beforebegin', renderNotificationsPageItem(item));
          else list.insertAdjacentHTML('beforeend', renderNotificationsPageItem(item));
          const inserted = cursor ? cursor.previousElementSibling : list.lastElementChild;
          bindUserPageRailControls(inserted);
          if (!item.readAt) notificationReadObserver?.observe(inserted);
        }
      }
    }

    if (anchor) {
      const delta = anchor.getBoundingClientRect().top - anchorTop;
      if (delta) window.scrollBy({ top: delta, behavior: 'instant' });
    }
    const counts = getNotificationsPageFilterCounts(notificationsPageIndex);
    for (const button of notificationsPage.querySelectorAll('[data-notification-filter]')) {
      const key = button.dataset.notificationFilter;
      const isActive = key === notificationsPageFilter;
      button.querySelector('span').textContent = String(counts.get(key) || 0);
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-pressed', String(isActive));
    }
    syncNotificationsPageReadAllButtonState();
    syncNextNotificationPage();
    void loadVisibleNotificationActors();
  }

  function renderNotificationsPageLoading() {
    if (!notificationsPage) {
      return;
    }

    notificationsPage.innerHTML = '<div class="notifications-page-loading-state page-content-skeleton" role="status" aria-label="Загрузка уведомлений..."></div>';
  }

  function renderNotificationsPageAuthGate() {
    if (!notificationsPage) {
      return;
    }

    document.title = 'Уведомления — Хоррорейро';
    notificationsPage.innerHTML = `
      <div class="notifications-page-empty-state notifications-page-empty-state-large">
        <p>Войди, чтобы видеть уведомления о реакциях, ответах и отслеживаемых профилях.</p>
        <button type="button" class="secondary-button notifications-page-login-button" data-notifications-login="true">
          Войти
        </button>
      </div>
    `;
  }

  function renderNotificationsPageUnavailable() {
    if (!notificationsPage) {
      return;
    }

    document.title = 'Уведомления — Хоррорейро';
    notificationsPage.innerHTML = `
      <div class="notifications-page-empty-state notifications-page-empty-state-large">
        Контур уведомлений ещё не подключён. Обнови страницу позже или проверь серверную настройку.
      </div>
    `;
  }

  function renderNotificationsPageError() {
    if (!notificationsPage) {
      return;
    }

    notificationsPage.innerHTML = `
      <div class="notifications-page-empty-state notifications-page-empty-state-large">
        Не удалось загрузить уведомления. Попробуй обновить страницу.
      </div>
    `;
  }

  function renderNotificationsPage() {
    if (!notificationsPage) {
      return;
    }

    clearNotificationReadDwellTimers();

    document.title = 'Уведомления — Хоррорейро';
    notificationsPage.innerHTML = `
      ${renderNotificationsPagePreferences(notificationsPagePreferences)}
      <section class="notifications-page-feed">
        <div class="notifications-page-section-header">
          <h2>Лента уведомлений</h2>
        </div>
        ${renderNotificationsPageFilters(notificationsPageIndex)}
        ${renderNotificationsPageList()}
      </section>
    `;
    bindUserPageRailControls(notificationsPage);
    bindNotificationsPageReadTracking();
    syncNextNotificationPage();
    void loadVisibleNotificationActors();
  }

  function syncNotificationPreferenceControls() {
    const panel = notificationsPage?.querySelector('.notifications-page-settings');
    if (!panel) return;
    panel.setAttribute('aria-busy', String(!notificationsPagePreferences && !didFailPreferences));
    panel.querySelector('[data-notification-preferences-retry]').hidden = !didFailPreferences;
    for (const input of panel.querySelectorAll('[data-notification-preference-key]')) {
      const key = input.dataset.notificationPreferenceKey;
      if (notificationsPagePreferences) {
        input.checked = notificationPreferenceWrites.get(key) ?? Boolean(notificationsPagePreferences[key]);
        input.toggleAttribute('checked', input.checked);
      }
      input.disabled = !notificationsPagePreferences || notificationPreferenceWrites.has(key);
    }
  }

  function loadNotificationPreferences() {
    if (!viewer || notificationsPagePreferences || preferencesRequest) return;
    const actor = viewer;
    didFailPreferences = false;
    syncNotificationPreferenceControls();
    preferencesRequest = withNotificationBrowserLock(NOTIFICATION_PREFERENCES_LOCK_NAME, actor.id, async coordinated => {
      if (viewer !== actor) return null;
      const cache = coordinated ? await openSharedNotificationCache() : null;
      const snapshot = await readSharedNotificationEntry(cache, NOTIFICATION_PREFERENCES_CACHE_KEY);
      if (viewer !== actor) return null;
      const age = Date.now() - snapshot?.checkedAt;
      if (isNotificationPreferencesSnapshot(snapshot, actor.id) && age >= 0 && age < NOTIFICATION_PREFERENCES_REUSE_MS) {
        return snapshot;
      }

      const result = await fetchCurrentNotificationPreferences(actor);
      if (!result || viewer !== actor) return null;
      return saveNotificationPreferencesSnapshot(result.confirmed ? cache : null, actor, result.values, snapshot);
    }).then(snapshot => {
      if (viewer === actor) applyNotificationPreferences(snapshot);
    }).catch(error => {
      if (viewer !== actor) return;
      didFailPreferences = true;
      console.warn('Ошибка загрузки настроек уведомлений:', error);
    }).finally(() => {
      if (viewer !== actor) return;
      preferencesRequest = null;
      syncNotificationPreferenceControls();
    });
  }

  function clearNotificationReadDwellTimers() {
    notificationReadDwellTimers.forEach(timerId => window.clearTimeout(timerId));
    notificationReadDwellTimers.clear();
  }

  function getNotificationItemByEventId(eventId) {
    const normalizedEventId = String(eventId || '').trim();

    return notificationsPageItems.find(item => item.id === normalizedEventId) || null;
  }

  function getNotificationElementByEventId(eventId) {
    const normalizedEventId = String(eventId || '').trim();

    if (!notificationsPage || !normalizedEventId) {
      return null;
    }

    return notificationsPage.querySelector(`[data-notification-event-id="${CSS.escape(normalizedEventId)}"]`);
  }

  function syncNotificationsPageReadAllButtonState() {
    const readAllButton = notificationsPage?.querySelector('[data-notifications-mark-all-read="true"]');
    const clearAllButton = notificationsPage?.querySelector('[data-notifications-clear-all="true"]');

    if (readAllButton) {
      readAllButton.disabled =
        isNotificationsPageMarkingAllRead ||
        isNotificationsPageClearingAll ||
        !notificationsPageIndex.some(item => !item.readAt);
    }

    if (clearAllButton) {
      clearAllButton.disabled =
        isNotificationsPageClearingAll ||
        isNotificationsPageMarkingAllRead ||
        notificationsPageIndex.length === 0;
    }
  }

  function syncNotificationReadState(node, readAt) {
    node.classList.toggle('is-read', Boolean(readAt));
    node.classList.toggle('is-unread', !readAt);
    if (readAt) {
      clearNotificationReadDwell(node.dataset.notificationEventId);
      notificationReadObserver?.unobserve(node);
      node.querySelector('.notifications-page-unread-dot')?.remove();
    } else {
      node.querySelector('.notifications-page-avatar-shell')?.insertAdjacentHTML(
        'beforeend', '<span class="notifications-page-unread-dot" aria-hidden="true"></span>');
      notificationReadObserver?.observe(node);
    }
  }

  function clearNotificationReadDwell(eventId) {
    const normalizedEventId = String(eventId || '').trim();
    const timerId = notificationReadDwellTimers.get(normalizedEventId);

    if (!timerId) {
      return;
    }

    window.clearTimeout(timerId);
    notificationReadDwellTimers.delete(normalizedEventId);
  }

  function startNotificationReadDwell(eventId) {
    const normalizedEventId = String(eventId || '').trim();
    const item = getNotificationItemByEventId(normalizedEventId);

    if (!normalizedEventId || !item || item.readAt || notificationReadDwellTimers.has(normalizedEventId)) {
      return;
    }

    const timerId = window.setTimeout(() => {
      notificationReadDwellTimers.delete(normalizedEventId);
      void markNotificationRead(normalizedEventId, { rerender: false }).catch(error => {
        console.warn('Ошибка отметки уведомления прочитанным:', error);
      });
    }, NOTIFICATION_READ_DWELL_MS);

    notificationReadDwellTimers.set(normalizedEventId, timerId);
  }

  function isNotificationVisibilityReadTrackingEnabled() {
    return Boolean(window.matchMedia?.('(hover: none), (pointer: coarse)').matches);
  }

  function observeNotificationsPageVisibleItems() {
    if (notificationReadObserver) {
      notificationReadObserver.disconnect();
      notificationReadObserver = null;
    }

    if (
      !notificationsPage ||
      !isNotificationVisibilityReadTrackingEnabled() ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return;
    }

    notificationReadObserver = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        const eventId = entry.target?.dataset?.notificationEventId || '';

        if (
          entry.isIntersecting &&
          entry.intersectionRatio >= NOTIFICATION_READ_VISIBILITY_RATIO &&
          document.visibilityState !== 'hidden'
        ) {
          startNotificationReadDwell(eventId);
        } else {
          clearNotificationReadDwell(eventId);
        }
      });
    }, {
      threshold: [0, NOTIFICATION_READ_VISIBILITY_RATIO, 1]
    });

    notificationsPage
      .querySelectorAll('.notifications-page-item.is-unread[data-notification-event-id]')
      .forEach(item => notificationReadObserver.observe(item));
  }

  function handleNotificationReadPointerOver(event) {
    if (event.pointerType === 'touch') {
      return;
    }

    const notificationElement = event.target?.closest?.('.notifications-page-item[data-notification-event-id]');

    if (!notificationElement || !notificationsPage?.contains(notificationElement)) {
      return;
    }

    startNotificationReadDwell(notificationElement.dataset.notificationEventId);
  }

  function handleNotificationReadPointerOut(event) {
    if (event.pointerType === 'touch') {
      return;
    }

    const notificationElement = event.target?.closest?.('.notifications-page-item[data-notification-event-id]');

    if (!notificationElement || notificationElement.contains(event.relatedTarget)) {
      return;
    }

    clearNotificationReadDwell(notificationElement.dataset.notificationEventId);
  }

  function handleNotificationReadFocusIn(event) {
    const notificationElement = event.target?.closest?.('.notifications-page-item[data-notification-event-id]');

    if (!notificationElement || !notificationsPage?.contains(notificationElement)) {
      return;
    }

    startNotificationReadDwell(notificationElement.dataset.notificationEventId);
  }

  function handleNotificationReadFocusOut(event) {
    const notificationElement = event.target?.closest?.('.notifications-page-item[data-notification-event-id]');

    if (!notificationElement || notificationElement.contains(event.relatedTarget)) {
      return;
    }

    clearNotificationReadDwell(notificationElement.dataset.notificationEventId);
  }

  function bindNotificationsPageReadTracking() {
    if (!areNotificationReadTrackingEventsBound) {
      document.addEventListener('pointerover', handleNotificationReadPointerOver);
      document.addEventListener('pointerout', handleNotificationReadPointerOut);
      document.addEventListener('focusin', handleNotificationReadFocusIn);
      document.addEventListener('focusout', handleNotificationReadFocusOut);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          clearNotificationReadDwellTimers();
          return;
        }

        observeNotificationsPageVisibleItems();
      });
      areNotificationReadTrackingEventsBound = true;
    }

    observeNotificationsPageVisibleItems();
  }

  async function markNotificationRead(eventId, { rerender = true } = {}) {
    const normalizedEventId = String(eventId || '').trim();
    const actor = viewer;

    if (!normalizedEventId || !actor || pendingReads.has(normalizedEventId)) {
      return;
    }

    clearNotificationReadDwell(normalizedEventId);

    const item = getNotificationItemByEventId(normalizedEventId);

    if (!item || item.readAt) {
      return;
    }

    pendingReads.add(normalizedEventId);
    try {
      const readAt = new Date().toISOString();
      const { data, error } = await commitNotificationsUnreadChange(actor.id, () => supabaseClient
        .from('notification_deliveries')
        .update({ read_at: readAt })
        .eq('recipient_id', actor.id)
        .eq('event_id', normalizedEventId)
        .is('read_at', null)
        .select('event_id'));
      if (viewer !== actor) return;
      if (error) {
        if (isNotificationsUnavailableError(error)) setNotificationsUnavailable(true);
        throw error;
      }
      if (data?.length) await invalidateSharedNotificationIndex();
      if (viewer !== actor) return;
      feedVersion += 1;
      const currentItem = getNotificationItemByEventId(normalizedEventId);
      if (!currentItem || currentItem.readAt) return;
      currentItem.readAt = readAt;
      const indexItem = notificationsPageIndex.find(entry => entry.id === normalizedEventId);
      if (indexItem) indexItem.readAt = readAt;
      if (rerender) renderNotificationsPage();
      else {
        const node = getNotificationElementByEventId(normalizedEventId);
        if (node) syncNotificationReadState(node, readAt);
        syncNotificationsPageReadAllButtonState();
      }
    } finally {
      if (viewer === actor) pendingReads.delete(normalizedEventId);
    }
  }

  async function markAllNotificationsRead() {
    const actor = viewer;
    if (
      !shouldUseAuthenticatedUi() ||
      !getCurrentUser()?.id ||
      isNotificationsPageMarkingAllRead ||
      isNotificationsPageClearingAll
    ) {
      return;
    }

    const unreadItems = notificationsPageIndex.filter(item => !item.readAt);

    if (!unreadItems.length) {
      return;
    }

    isNotificationsPageMarkingAllRead = true;
    renderNotificationsPage();

    try {
      const readAt = new Date().toISOString();
      const { error } = await commitNotificationsUnreadChange(actor.id, () => supabaseClient
        .from('notification_deliveries')
        .update({ read_at: readAt })
        .eq('recipient_id', actor.id)
        .is('read_at', null), { all: true });
      if (viewer !== actor) return;

      if (error) {
        if (isNotificationsUnavailableError(error)) {
          setNotificationsUnavailable(true);
        }

        throw error;
      }

      await invalidateSharedNotificationIndex();
      if (viewer !== actor) return;
      feedVersion += 1;
      updateNotificationWindow(notificationsPageIndex.map(item => ({
        ...item,
        readAt: item.readAt || readAt
      })));
    } catch (error) {
      if (viewer !== actor) return;
      console.error('Ошибка отметки уведомлений прочитанными:', error);
      showAppMessage('Не удалось отметить уведомления прочитанными.', 'error', true);
    } finally {
      if (viewer === actor) {
        isNotificationsPageMarkingAllRead = false;
        renderNotificationsPage();
      }
    }
  }

  async function clearAllNotifications() {
    const actor = viewer;
    if (
      !shouldUseAuthenticatedUi() ||
      !getCurrentUser()?.id ||
      isNotificationsPageClearingAll ||
      isNotificationsPageMarkingAllRead ||
      !notificationsPageIndex.length
    ) {
      return;
    }

    await runConfirmedAction('Очистить все уведомления? Это действие нельзя отменить.', async () => {
      if (viewer !== actor) return;
      isNotificationsPageClearingAll = true;
      renderNotificationsPage();

      try {
        const { error } = await commitNotificationsUnreadChange(actor.id, () => supabaseClient
          .from('notification_deliveries')
          .delete()
          .eq('recipient_id', actor.id), { all: true });
        if (viewer !== actor) return;

        if (error) {
          if (isNotificationsUnavailableError(error)) {
            setNotificationsUnavailable(true);
          }

          throw error;
        }

        clearNotificationReadDwellTimers();
        await invalidateSharedNotificationIndex();
        if (viewer !== actor) return;
        feedVersion += 1;
        updateNotificationWindow([]);
        visibleLimit = NOTIFICATIONS_PAGE_SIZE;
      } catch (error) {
        if (viewer !== actor) return;
        console.error('Ошибка очистки уведомлений:', error);
        showAppMessage('Не удалось очистить уведомления.', 'error', true);
      } finally {
        if (viewer === actor) {
          isNotificationsPageClearingAll = false;
          renderNotificationsPage();
        }
      }
    });
  }

  function handleNotificationsPageClick(event) {
    const loginButton = event.target?.closest?.('[data-notifications-login="true"]');

    if (loginButton) {
      event.preventDefault();
      openAuthModal();
      return true;
    }

    if (event.target?.closest?.('[data-notification-preferences-retry]')) {
      loadNotificationPreferences();
      return true;
    }

    if (event.target?.closest?.('[data-notification-next-page]')) {
      loadNextNotificationPage();
      return true;
    }

    const filterButton = event.target?.closest?.('[data-notification-filter]');

    if (filterButton) {
      event.preventDefault();
      notificationsPageFilter = String(filterButton.dataset.notificationFilter || 'all');
      visibleLimit = NOTIFICATIONS_PAGE_SIZE;
      didFailNextPage = false;
      syncFeedDom(notificationsPageItems);
      void loadVisibleNotificationWindow();
      return true;
    }

    const markAllReadButton = event.target?.closest?.('[data-notifications-mark-all-read="true"]');

    if (markAllReadButton) {
      event.preventDefault();
      void markAllNotificationsRead();
      return true;
    }

    const clearAllButton = event.target?.closest?.('[data-notifications-clear-all="true"]');

    if (clearAllButton) {
      event.preventDefault();
      void clearAllNotifications();
      return true;
    }

    const notificationItem = event.target?.closest?.('[data-notification-event-id]');

    if (notificationItem) {
      const destinationLink = event.target?.closest?.('a[href]');
      const notificationEventId = notificationItem.dataset.notificationEventId;

      if (!destinationLink) {
        return false;
      }

      const shouldOpenNormally = Boolean(
        (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          destinationLink.target === '_blank'
        )
      );

      if (!shouldOpenNormally) {
        event.preventDefault();
        const actor = viewer;
        void markNotificationRead(notificationEventId, { rerender: false })
          .catch(error => {
            console.warn('Ошибка отметки уведомления прочитанным:', error);
          })
          .finally(() => {
            if (viewer === actor) window.location.href = destinationLink.href;
          });
        return true;
      }

      void markNotificationRead(notificationEventId, { rerender: false }).catch(error => {
        console.warn('Ошибка отметки уведомления прочитанным:', error);
      });
      return true;
    }

    return false;
  }

  async function updateNotificationPreference(key, value) {
    const actor = viewer;
    const normalizedKey = String(key || '').trim();

    if (!Object.prototype.hasOwnProperty.call(NOTIFICATIONS_DEFAULT_PREFERENCES, normalizedKey)) {
      return;
    }

    if (!actor || !notificationsPagePreferences || notificationPreferenceWrites.has(normalizedKey)) {
      return;
    }

    const checked = Boolean(value);
    notificationPreferenceWrites.set(normalizedKey, checked);
    syncNotificationPreferenceControls();

    try {
      await withNotificationBrowserLock(NOTIFICATION_PREFERENCES_LOCK_NAME, actor.id, async coordinated => {
        if (viewer !== actor) return;
        const cache = coordinated ? await openSharedNotificationCache() : null;
        const previous = await readSharedNotificationEntry(cache, NOTIFICATION_PREFERENCES_CACHE_KEY);
        if (viewer !== actor) return;
        const { data, error } = await supabaseClient.from('notification_preferences')
          .upsert({ user_id: actor.id, [normalizedKey]: checked }, { onConflict: 'user_id' })
          .select(NOTIFICATION_PREFERENCE_SELECT)
          .single();
        if (viewer !== actor) return;

        if (error) {
          if (isNotificationsUnavailableError(error)) setNotificationsUnavailable(true);
          throw error;
        }
        const snapshot = await saveNotificationPreferencesSnapshot(cache, actor, normalizeNotificationPreferences(data), previous);
        if (viewer !== actor) return;
        applyNotificationPreferences(snapshot);
        broadcastNotificationPreferences(snapshot);
      });
    } catch (error) {
      if (viewer !== actor) return;
      console.error('Ошибка обновления настройки уведомлений:', error);
      showAppMessage('Не удалось обновить настройку уведомлений.', 'error', true);
    } finally {
      if (viewer === actor) {
        notificationPreferenceWrites.delete(normalizedKey);
        syncNotificationPreferenceControls();
      }
    }
  }

  function handleNotificationsPagePreferenceChange(event) {
    const input = event.target?.closest?.('[data-notification-preference-key]');

    if (!input) {
      return false;
    }

    void updateNotificationPreference(input.dataset.notificationPreferenceKey, input.checked);
    return true;
  }

  function getMissingVisibleIds(index = notificationsPageIndex, rows = notificationsPageItems, limit = visibleLimit) {
    const available = new Set(rows.map(item => item.id));
    return getFilteredNotificationIndex(index).slice(0, limit)
      .filter(entry => !available.has(entry.id)).map(entry => entry.id);
  }

  function updateNotificationWindow(index, rows = notificationsPageItems) {
    const byId = new Map(rows.map(item => [item.id, item]));
    notificationsPageIndex = index;
    notificationsPageItems = index.flatMap(entry => {
      const item = byId.get(entry.id);
      if (!item) return [];
      entry.readAt ||= item.readAt;
      return [entry.readAt === item.readAt ? item : { ...item, readAt: entry.readAt }];
    });
  }

  function loadNextNotificationPage() {
    if (!viewer || pageRequest && !pageRequest.background ||
        isNotificationsPageMarkingAllRead || isNotificationsPageClearingAll) return;
    if (!getMissingVisibleIds().length) visibleLimit += NOTIFICATIONS_PAGE_SIZE;
    void loadVisibleNotificationWindow();
  }

  async function loadVisibleNotificationWindow() {
    const actor = viewer;
    while (pageRequest && !pageRequest.background) {
      await pageRequest.ready;
      if (viewer !== actor) return;
    }
    const ids = getMissingVisibleIds();
    if (!ids.length) return;
    didFailNextPage = false;
    return runFeedRequest(async (actor, isCurrent) => {
      const rows = await fetchNotificationItems(actor, ids);
      if (!rows || !isCurrent()) return;
      const previous = notificationsPageItems;
      const missing = new Set(ids);
      for (const item of rows) missing.delete(item.id);
      updateNotificationWindow(notificationsPageIndex.filter(entry => !missing.has(entry.id)), [...previous, ...rows]);
      syncFeedDom(previous);
    }, { onError: () => {
      didFailNextPage = true;
      syncFeedDom(notificationsPageItems);
    } });
  }

  async function loadNotificationsPage({ waitForProfile } = {}) {
    if (!notificationsPage) {
      return;
    }

    syncViewer();
    if (!viewer) {
      renderNotificationsPageAuthGate();
      return;
    }

    loadNotificationPreferences();
    const startingViewer = viewer;
    let revalidate = false;
    await runFeedRequest(async (actor, isCurrent) => {
      const start = await fetchNotificationsStart(actor, !hasLoadedFeed);
      if (!start || !isCurrent()) return;
      const { index, rows } = start;
      const needed = getMissingVisibleIds(index, rows);
      const visibleIds = new Set(getFilteredNotificationIndex(index).slice(0, visibleLimit).map(entry => entry.id));
      const extraRows = needed.length ? await fetchNotificationItems(actor, needed) : [];
      if (!extraRows || !isCurrent()) return;
      const items = [...rows.filter(row => visibleIds.has(row.id)), ...extraRows];
      if (waitForProfile && items.some(item => item.digestMovies.length)) await waitForProfile();
      if (!isCurrent()) return;
      didFailNextPage = false;
      updateNotificationWindow(index, items);
      renderNotificationsPage();
      hasLoadedFeed = true;
      revalidate = start.revalidate;
      void refreshNotificationsUnreadCount();
    });
    if (revalidate && viewer === startingViewer) void refreshNotificationsPage();
  }

  function runFeedRequest(load, { background = false, onError } = {}) {
    if (pageRequest && (background || !pageRequest.background)) return pageRequest.ready;
    const actor = viewer;
    const version = feedVersion;
    const request = { background };
    const isCurrent = () => pageRequest === request && viewer === actor && version === feedVersion;
    pageRequest = request;
    if (hasLoadedFeed) syncNextNotificationPage();
    request.ready = load(actor, isCurrent).catch(error => {
      if (!isCurrent()) return;
      const unavailable = isNotificationsUnavailableError(error);
      if (unavailable) setNotificationsUnavailable(true);
      console.warn('Ошибка загрузки уведомлений:', error);
      onError?.();
      if (!hasLoadedFeed) {
        if (unavailable) renderNotificationsPageUnavailable();
        else renderNotificationsPageError();
      }
    }).finally(() => {
      if (pageRequest === request) {
        pageRequest = null;
        if (hasLoadedFeed) syncNextNotificationPage();
      }
    });
    return request.ready;
  }

  function refreshNotificationsPage({ waitForProfile, scheduled = false } = {}) {
    if (!viewer || pageRequest || isNotificationsPageMarkingAllRead || isNotificationsPageClearingAll) return;
    if (!hasLoadedFeed) return loadNotificationsPage();
    return runFeedRequest(async (actor, isCurrent) => {
      const rows = await fetchNotificationIndex(actor, scheduled);
      if (!rows || !isCurrent()) return;
      const index = sortNotificationItems(rows);
      const currentFilter = notificationsPageFilter;
      const currentLimit = visibleLimit;
      const lastVisible = getVisibleNotificationItems().at(-1)?.id;
      const keptLimit = Math.max(currentLimit, getFilteredNotificationIndex(index).findIndex(item => item.id === lastVisible) + 1);
      const newIds = getMissingVisibleIds(index, notificationsPageItems, keptLimit);
      if (!newIds.length && index.length === notificationsPageIndex.length && index.every((entry, position) => {
        const saved = notificationsPageIndex[position];
        return entry.id === saved.id && entry.readAt === saved.readAt;
      })) return;
      let items = [];
      if (newIds.length) {
        const rows = await fetchNotificationItems(actor, newIds);
        if (!rows || !isCurrent()) return;
        items = rows;
        if (waitForProfile && items.some(item => item.digestMovies.length)) await waitForProfile();
        if (!isCurrent()) return;
      }
      if (notificationsPageFilter === currentFilter && visibleLimit === currentLimit) visibleLimit = keptLimit;
      const previous = notificationsPageItems;
      updateNotificationWindow(index, [...previous, ...items]);
      syncFeedDom(previous);
    }, { background: true });
  }

  async function initNotificationsPage() {
    if (!hasWarmStartedPageDom()) {
      renderNotificationsPageLoading();
    }

    bindSharedAuthStateListener({
      onAfterAuthSync: async () => {
        await loadNotificationsPage();
      }
    });

    let firstFeed;
    const sessionReady = restoreSession({
      onViewerRestored: () => { firstFeed = startRestoredFeed(() => sessionReady); }
    });
    await sessionReady;
    await (firstFeed ?? loadNotificationsPage());
  }

  async function startRestoredFeed(waitForProfile) {
    syncViewer();
    if (!hasLoadedFeed) return loadNotificationsPage({ waitForProfile });
    loadNotificationPreferences();
    void loadVisibleNotificationActors();
    void refreshNotificationsPage({ waitForProfile });
  }

  return {
    initNotificationsPage,
    applyNotificationPreferences,
    loadNotificationsPage,
    refreshNotificationsPage,
    getWarmStartState,
    syncViewer,
    handleNotificationsPageClick,
    handleNotificationsPagePreferenceChange,
    observeNotificationsPageVisibleItems,
    renderNotificationsPageLoading
  };
}
