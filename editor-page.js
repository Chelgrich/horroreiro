const EDITOR_CENTER_PREVIEW_LIMIT = 12;
const EDITOR_CENTER_SUMMARY_EXCLUDED_ISSUE_KEYS = new Set();
const TOTP_ISSUER = 'Horroreiro';

export function createEditorTotpQr(totp, createQr) {
  const uri = new URL(totp.uri);
  const secret = uri.searchParams.get('secret');
  if (uri.protocol !== 'otpauth:' || uri.hostname !== 'totp' || secret !== totp.secret || !/^[A-Z2-7]+$/.test(secret)) {
    throw new Error('Invalid TOTP provisioning URI');
  }
  // Keep the credential and non-default TOTP settings while shortening the display label.
  uri.searchParams.delete('secret');
  uri.searchParams.set('issuer', TOTP_ISSUER);
  for (const [name, value] of [['algorithm', 'SHA1'], ['digits', '6'], ['period', '30']]) {
    if (uri.searchParams.get(name)?.toUpperCase() === value) uri.searchParams.delete(name);
  }
  const qr = createQr(0, 'M');
  qr.addData(`otpauth://totp/${TOTP_ISSUER}:Admin?secret=`);
  qr.addData(secret, 'Alphanumeric');
  qr.addData(`&${uri.searchParams}`);
  qr.make();
  return `data:image/svg+xml,${encodeURIComponent(qr.createSvgTag({ scalable: true }))}`;
}

export function bindEditorMfa({ mfa, captureAuthSession, canManageMfa, withAuthRequestTimeout, loadQrEncoder }) {
  const panel = document.getElementById('editorMfa');
  if (!panel) return () => {};
  const byId = id => document.getElementById(id);
  const start = byId('editorMfaStart');
  const setup = byId('editorMfaSetup');
  const qr = byId('editorMfaQr');
  const secret = byId('editorMfaSecret');
  const form = byId('editorMfaForm');
  const code = byId('editorMfaCode');
  const submit = form.querySelector('button');
  const status = byId('editorMfaStatus');
  let factorId;
  let scope;

  function reset() {
    factorId = undefined;
    scope = undefined;
    setup.hidden = form.hidden = qr.hidden = true;
    qr.removeAttribute('src');
    secret.textContent = code.value = status.textContent = '';
    start.disabled = submit.disabled = false;
  }

  const sync = () => {
    panel.hidden = !canManageMfa();
    if (panel.hidden || (scope && !scope.isCurrent())) reset();
  };

  async function getResult(request) {
    const result = await withAuthRequestTimeout(request, 'Не удалось связаться с сервисом входа.');
    if (result.error) throw result.error;
    return result.data;
  }

  start.addEventListener('click', async () => {
    if (!canManageMfa() || start.disabled) return;
    reset();
    const current = scope = captureAuthSession();
    start.disabled = true;
    try {
      const { totp = [] } = await getResult(mfa.listFactors());
      if (scope !== current || !current.isCurrent()) return;
      let factor = totp.find(item => item.status === 'verified');
      if (!factor) {
        factor = await getResult(mfa.enroll({
          factorType: 'totp',
          issuer: TOTP_ISSUER,
          friendlyName: `${TOTP_ISSUER} ${crypto.randomUUID().slice(0, 8)}`
        }));
        if (scope !== current || !current.isCurrent()) return;
        if (!factor.totp?.secret) throw new Error('Missing TOTP enrollment');
        secret.textContent = factor.totp.secret;
        let image = factor.totp.qr_code || '';
        try {
          const { default: createQr } = await loadQrEncoder();
          image = createEditorTotpQr(factor.totp, createQr);
        } catch {
          // Keep the QR supplied by Auth available if the local encoder fails to load.
        }
        if (scope !== current || !current.isCurrent()) return;
        if (/^data:image\/svg\+xml[;,]/.test(image)) {
          qr.src = image;
          qr.hidden = false;
        }
        setup.hidden = false;
      }
      if (!factor.id) throw new Error('Missing TOTP factor');
      factorId = factor.id;
      form.hidden = false;
      code.focus();
    } catch {
      if (scope === current && current.isCurrent()) {
        reset();
        status.textContent = 'Не удалось начать подтверждение. Попробуйте ещё раз.';
      }
    } finally {
      if (scope === current && !current.isCurrent()) reset();
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!factorId || !scope?.isCurrent() || submit.disabled || !/^[0-9]{6}$/.test(code.value)) return;
    const current = scope;
    submit.disabled = true;
    try {
      await getResult(mfa.challengeAndVerify({ factorId, code: code.value }));
      if (scope === current) {
        reset();
        status.textContent = 'Второй фактор подтверждён.';
      }
    } catch {
      if (scope !== current) return;
      if (!current.isCurrent()) return reset();
      code.value = '';
      status.textContent = 'Код не подтверждён. Введите новый код из приложения.';
      code.focus();
    } finally {
      if (scope === current) submit.disabled = false;
    }
  });

  window.addEventListener('pagehide', reset);
  return sync;
}

export function createEditorPageController(context = {}) {
  const {
    editorPage = null,
    getCurrentUser,
    getIsAdmin,
    hasAdminRole,
    syncEditorMfa,
    captureSession,
    hasWarmStartedPageDom,
    shouldUseAuthenticatedUi,
    restoreSession,
    trackEmailConfirmedLoginIfNeeded,
    bindSharedAuthStateListener,
    openAuthModal,
    escapeHtml,
    fetchAdminAutoRelatedDiagnostics,
    saveAdminAutoRelatedOverride,
    syncAdminAutoRelatedMovie,
    showAppMessage,
    fetchAdminCompletenessMovieRows,
    fetchAdminMovieCompleteness,
    openMovieForEdit,
    dependencyStampsKey,
    readDependencyStamps,
    fetchAdminMoviePosterImageRows,
    groupRowsByMovieId,
    isEmptyTextArrayLikeField,
    needsSecondPoster,
    compareManualSimilarAuditMovies,
    getManualSimilarMovieLabel,
    buildMoviePageUrl,
    buildMovieCanonicalPath,
    runCompletenessAudit,
    exportDatabase
  } = context;
  let currentEditorPageData = null;
  let editorLoadVersion = 0;
  let pendingSummary = null;
  let openingMovie = false;
  const movieRequests = new Map();
  const syncingAutoRelatedMovieIds = new Set();
  const savingPairs = new Set();
  let diagnosticsVersion = 0;
  let isSyncingAutoRelatedBatch = false;

  function getEditorCenterIssueConfigs() {
    return [
      {
        key: 'production',
        title: 'Без производства',
        label: 'Производство',
        description: 'Пустое поле "Производство" в модалке фильма.'
      },
      {
        key: 'distribution',
        title: 'Без дистрибуции',
        label: 'Дистрибуция',
        description: 'Пустое поле "Дистрибуция" в модалке фильма.'
      },
      {
        key: 'russianDistribution',
        title: 'Без дистрибуции в РФ',
        label: 'Дистрибуция в РФ',
        description: 'Пустое поле "Дистрибуция в России" в модалке фильма.'
      },
      {
        key: 'poster',
        title: 'Один постер',
        label: 'Постеры',
        description: 'Фильмы, для которых нужен второй постер.'
      },
      {
        key: 'kinopoisk',
        title: 'Без Кинопоиска',
        label: 'Кинопоиск',
        description: 'Пустое поле "Кинопоиск".'
      },
      {
        key: 'trailer',
        title: 'Без трейлера',
        label: 'Трейлер',
        description: 'Пустое поле "Трейлер".'
      }
    ];
  }

  function getEditorMovieIssueKeys(movie, {
    posterRowsByMovieId
  } = {}) {
    const issueKeys = [];
    const movieId = String(movie?.id || '').trim();
    const moviePosterRows = posterRowsByMovieId?.get(movieId) || [];

    if (isEmptyTextArrayLikeField(movie?.production)) {
      issueKeys.push('production');
    }

    if (isEmptyTextArrayLikeField(movie?.distribution)) {
      issueKeys.push('distribution');
    }

    if (isEmptyTextArrayLikeField(movie?.russian_distribution)) {
      issueKeys.push('russianDistribution');
    }

    if (needsSecondPoster(movie, moviePosterRows)) {
      issueKeys.push('poster');
    }

    if (!String(movie?.kinopoisk_url || '').trim()) {
      issueKeys.push('kinopoisk');
    }

    if (!String(movie?.trailer_url || '').trim()) {
      issueKeys.push('trailer');
    }

    return issueKeys;
  }

  function buildEditorCenterData({
    movies = [],
    posterRows = []
  } = {}) {
    const sortedMovies = [...movies].sort(compareManualSimilarAuditMovies);
    const posterRowsByMovieId = groupRowsByMovieId(posterRows);
    const issueConfigs = getEditorCenterIssueConfigs();
    const issueMap = new Map(issueConfigs.map(config => [
      config.key,
      {
        ...config,
        movies: []
      }
    ]));
    const movieIssueEntries = [];

    sortedMovies.forEach(movie => {
      const issueKeys = getEditorMovieIssueKeys(movie, {
        posterRowsByMovieId
      });

      issueKeys.forEach(issueKey => {
        issueMap.get(issueKey)?.movies.push(movie);
      });

      if (issueKeys.length > 0) {
        movieIssueEntries.push({
          movie,
          issueKeys
        });
      }
    });

    return {
      movies, posterRows,
      moviesCount: sortedMovies.length,
      updatedAt: new Date(),
      issues: issueConfigs.map(config => issueMap.get(config.key)),
      movieIssueEntries: movieIssueEntries.sort((firstEntry, secondEntry) => (
        secondEntry.issueKeys.length - firstEntry.issueKeys.length ||
        compareManualSimilarAuditMovies(firstEntry.movie, secondEntry.movie)
      ))
    };
  }

  async function fetchEditorCenterData() {
    const [movies, posterRows] = await Promise.all([
      fetchAdminCompletenessMovieRows(),
      fetchAdminMoviePosterImageRows()
    ]);

    return buildEditorCenterData({ movies, posterRows });
  }

  function renderEditorPageLoading() {
    if (!editorPage) {
      return;
    }

    editorPage.innerHTML = '<div class="editor-page-loading-state page-content-skeleton" role="status" aria-label="Загрузка центра редактора..."></div>';
  }

  function renderEditorPageAuthGate() {
    if (!editorPage) {
      return;
    }

    document.title = 'Центр редактора — Хоррорейро';
    editorPage.innerHTML = `
      <div class="editor-page-empty-state editor-page-empty-state-large">
        <p>Войди под администратором, чтобы открыть центр редактора.</p>
        <button type="button" class="secondary-button editor-page-login-button" data-editor-action="login">
          Войти
        </button>
      </div>
    `;
  }

  function renderEditorPageForbidden() {
    if (!editorPage) {
      return;
    }

    document.title = 'Центр редактора — Хоррорейро';
    editorPage.innerHTML = `
      <div class="editor-page-empty-state editor-page-empty-state-large">
        <p>${hasAdminRole() ? 'Подтвердите вход в разделе двухфакторной защиты.' : 'Центр редактора доступен только администратору.'}</p>
      </div>
    `;
  }

  function renderEditorPageError() {
    if (!editorPage) {
      return;
    }

    editorPage.innerHTML = `
      <div class="editor-page-empty-state editor-page-empty-state-large">
        <p>Не удалось загрузить центр редактора. Попробуй обновить страницу.</p>
        <button type="button" class="secondary-button editor-page-login-button" data-editor-action="refresh">
          Повторить
        </button>
      </div>
    `;
  }

  function formatEditorPageUpdatedAt(date) {
    return date.toLocaleTimeString('ru-RU', {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function getEditorIssueLabelByKey(issueKey) {
    const issueConfig = getEditorCenterIssueConfigs().find(config => config.key === issueKey);

    return issueConfig?.label || issueKey;
  }

  function getEditorMovieIssuesSummary(issueKeys = []) {
    return issueKeys
      .map(getEditorIssueLabelByKey)
      .filter(Boolean)
      .join(', ');
  }

  function getEditorSummaryIssueKeys(issueKeys = []) {
    return issueKeys.filter(issueKey => !EDITOR_CENTER_SUMMARY_EXCLUDED_ISSUE_KEYS.has(issueKey));
  }

  function renderMovieEditButton(id, label) {
    if (!id) return '';
    return `
      <button type="button" class="editor-page-edit-movie" data-editor-action="edit-movie"
        data-movie-id="${escapeHtml(String(id))}" title="Редактировать фильм"
        aria-label="Редактировать фильм ${escapeHtml(label || '')}"><span aria-hidden="true">✎</span></button>
    `;
  }

  function renderEditorMovieLink(movie, metaText = '') {
    const movieLabel = getManualSimilarMovieLabel(movie);
    const movieUrl = buildMoviePageUrl(movie);
    const path = buildMovieCanonicalPath(movie);

    return `
      <div class="editor-page-movie-row" data-review-key="${escapeHtml(String(movie.id))}">
        <a class="editor-page-movie-link" href="${escapeHtml(movieUrl)}">
          <span class="editor-page-movie-title">${escapeHtml(movieLabel)}</span>
          <span class="editor-page-movie-meta">${escapeHtml(metaText || path)}</span>
        </a>
        ${renderMovieEditButton(movie.id, movieLabel)}
      </div>
    `;
  }

  function renderEditorIssuePreviewList(movies = []) {
    if (!movies.length) {
      return '<p class="editor-page-issue-empty">Готово.</p>';
    }

    const visibleMovies = movies.slice(0, EDITOR_CENTER_PREVIEW_LIMIT);
    const hiddenCount = Math.max(0, movies.length - visibleMovies.length);

    return `
      <div class="editor-page-movie-list">
        ${visibleMovies.map(movie => renderEditorMovieLink(movie)).join('')}
        ${hiddenCount > 0 ? `<p class="editor-page-more-note">И ещё ${hiddenCount}</p>` : ''}
      </div>
    `;
  }

  function renderEditorIssueCard(issue) {
    return `
      <article class="editor-page-issue-card${issue.movies.length === 0 ? ' is-complete' : ''}">
        <div class="editor-page-issue-card-header">
          <h2>${escapeHtml(issue.title)}</h2>
          <span>${escapeHtml(String(issue.movies.length))}</span>
        </div>
        <p>${escapeHtml(issue.description)}</p>
        ${renderEditorIssuePreviewList(issue.movies)}
      </article>
    `;
  }

  function renderEditorPriorityList(entries = []) {
    const priorityEntries = entries
      .map(entry => ({
        ...entry,
        summaryIssueKeys: getEditorSummaryIssueKeys(entry.issueKeys)
      }))
      .filter(entry => entry.summaryIssueKeys.length > 1)
      .sort((firstEntry, secondEntry) => (
        secondEntry.summaryIssueKeys.length - firstEntry.summaryIssueKeys.length ||
        compareManualSimilarAuditMovies(firstEntry.movie, secondEntry.movie)
      ))
      .slice(0, EDITOR_CENTER_PREVIEW_LIMIT);

    if (!priorityEntries.length) {
      return '<p class="editor-page-empty-state">Карточек с несколькими хвостами нет.</p>';
    }

    return `
      <div class="editor-page-movie-list editor-page-priority-list">
        ${priorityEntries.map(entry => (
          renderEditorMovieLink(entry.movie, getEditorMovieIssuesSummary(entry.summaryIssueKeys))
        )).join('')}
      </div>
    `;
  }

  function formatEditorAutoRelatedInteger(value) {
    const number = Number(value || 0);

    return String(Number.isFinite(number) ? number : 0);
  }

  function formatEditorAutoRelatedAverage(value) {
    const number = Number(value || 0);

    return Number.isFinite(number) ? number.toFixed(1) : '0.0';
  }

  function formatEditorAutoRelatedDateTime(value) {
    const date = new Date(value || '');

    if (Number.isNaN(date.getTime())) {
      return '';
    }

    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      month: 'short'
    });
  }

  function formatEditorAutoRelatedScore(value) {
    const number = Number(value || 0);

    return Number.isFinite(number) ? number.toFixed(4) : '0.0000';
  }

  function getEditorAutoRelatedProviderLabel(provider) {
    const normalizedProvider = String(provider || '').trim().toLowerCase();

    if (normalizedProvider === 'tmdb' || normalizedProvider.startsWith('tmdb_')) {
      return 'TMDb';
    }

    if (normalizedProvider === 'trakt' || normalizedProvider.startsWith('trakt_')) {
      return 'Trakt';
    }

    return provider || 'Источник';
  }

  function formatEditorAutoRelatedProviderCounts(provider = {}) {
    const hasMatchedCount = provider.matchedCount !== null && provider.matchedCount !== undefined && provider.matchedCount !== '';
    const hasExternalCount = provider.externalCount !== null && provider.externalCount !== undefined && provider.externalCount !== '';
    const matchedCount = Number(provider.matchedCount);
    const externalCount = Number(provider.externalCount);
    const hasValidMatchedCount = hasMatchedCount && Number.isFinite(matchedCount);
    const hasValidExternalCount = hasExternalCount && Number.isFinite(externalCount);

    if (hasValidMatchedCount && hasValidExternalCount) {
      return `${matchedCount}/${externalCount}`;
    }

    if (hasValidMatchedCount) {
      return String(matchedCount);
    }

    if (hasValidExternalCount) {
      return `0/${externalCount}`;
    }

    return provider.hasRun ? '0/0' : 'нет запуска';
  }

  function getEditorAutoRelatedProviderClass(provider = {}) {
    if (provider.error) {
      return 'is-error';
    }

    if (!provider.hasRun) {
      return 'is-muted';
    }

    return 'is-ok';
  }

  function renderEditorAutoRelatedProviderPills(providers = []) {
    const normalizedProviders = Array.isArray(providers) ? providers : [];

    if (!normalizedProviders.length) {
      return '';
    }

    return `
      <div class="editor-page-auto-related-provider-row" aria-label="Статус провайдеров">
        ${normalizedProviders.map(provider => {
          const providerLabel = getEditorAutoRelatedProviderLabel(provider.provider);
          const countsLabel = formatEditorAutoRelatedProviderCounts(provider);
          const statusParts = [
            provider.successAt ? `успех ${formatEditorAutoRelatedDateTime(provider.successAt)}` : '',
            provider.statusCode ? `HTTP ${provider.statusCode}` : '',
            provider.error || ''
          ].filter(Boolean);
          const title = statusParts.length ? statusParts.join(' · ') : 'Провайдер ещё не запускался';

          return `
            <span class="editor-page-auto-related-provider-pill ${escapeHtml(getEditorAutoRelatedProviderClass(provider))}" title="${escapeHtml(title)}">
              <span>${escapeHtml(providerLabel)}</span>
              <strong>${escapeHtml(countsLabel)}</strong>
            </span>
          `;
        }).join('')}
      </div>
    `;
  }

  function renderEditorAutoRelatedEvidenceRows(rows = [], directionLabel = '') {
    if (!rows.length) {
      return '';
    }

    return rows
      .map(row => {
        const providerLabel = getEditorAutoRelatedProviderLabel(row.provider);
        const rankLabel = row.rank ? ` #${row.rank}` : '';
        const prefix = directionLabel ? `${directionLabel} ` : '';

        return `${prefix}${providerLabel}${rankLabel}`;
      })
      .join(', ');
  }

  function renderEditorAutoRelatedEvidenceSummary(evidence = {}) {
    const parts = [
      renderEditorAutoRelatedEvidenceRows(evidence.direct, ''),
      renderEditorAutoRelatedEvidenceRows(evidence.reverse, 'обратно')
    ].filter(Boolean);

    return parts.length ? parts.join(' · ') : 'нет evidence';
  }

  function isAutoRelatedMovieSyncing(movieId) {
    return syncingAutoRelatedMovieIds.has(String(movieId || '').trim());
  }

  function renderEditorAutoRelatedSyncButton(movieId, label = 'Синхронизировать', { canSync = true } = {}) {
    const normalizedMovieId = String(movieId || '').trim();

    if (!normalizedMovieId) {
      return '';
    }

    const isSyncing = isAutoRelatedMovieSyncing(normalizedMovieId);
    const isDisabled = !canSync || isSyncing;

    return `
      <button
        type="button"
        class="secondary-button editor-page-auto-related-sync-button"
        data-editor-action="auto-related-sync"
        data-movie-id="${escapeHtml(normalizedMovieId)}"
        ${!canSync ? 'title="Синхронизация доступна только в Node/Yandex runtime."' : ''}
        ${isDisabled ? 'disabled' : ''}
      >
        ${escapeHtml(label)}
      </button>
    `;
  }

  function renderEditorAutoRelatedPairSyncButton(pair = {}, { canSync = true } = {}) {
    const sourceMovieId = String(pair.source?.id || '').trim();
    const targetMovieId = String(pair.target?.id || '').trim();

    if (!sourceMovieId && !targetMovieId) {
      return '';
    }

    const isSyncing = [sourceMovieId, targetMovieId].some(isAutoRelatedMovieSyncing);
    const isDisabled = !canSync || isSyncing;

    return `
      <button
        type="button"
        class="secondary-button editor-page-auto-related-sync-button"
        data-editor-action="auto-related-sync-pair"
        data-source-movie-id="${escapeHtml(sourceMovieId)}"
        data-target-movie-id="${escapeHtml(targetMovieId)}"
        ${!canSync ? 'title="Синхронизация доступна только в Node/Yandex runtime."' : ''}
        ${isDisabled ? 'disabled' : ''}
      >
        Синхр. пару
      </button>
    `;
  }

  function renderEditorAutoRelatedOverrideButton(pair = {}) {
    const sourceMovieId = String(pair.source?.id || '').trim();
    const targetMovieId = String(pair.target?.id || '').trim();
    const overrideAction = String(pair.overrideAction || '').trim();
    const pending = savingPairs.has(sourceMovieId + ':' + targetMovieId);

    if (!sourceMovieId || !targetMovieId) {
      return '';
    }

    if (overrideAction === 'hide') {
      return `
        <button
          type="button"
          class="secondary-button editor-page-auto-related-override-button"
          data-editor-action="auto-related-override-remove"
          ${pending ? 'disabled' : ''}
          data-source-movie-id="${escapeHtml(sourceMovieId)}"
          data-target-movie-id="${escapeHtml(targetMovieId)}"
          title="Убрать directed-исключение для этой пары."
        >
          Убрать исключение
        </button>
      `;
    }

    return `
      <button
        type="button"
        class="secondary-button editor-page-auto-related-override-button is-danger"
        data-editor-action="auto-related-override-hide"
        ${pending ? 'disabled' : ''}
        data-source-movie-id="${escapeHtml(sourceMovieId)}"
        data-target-movie-id="${escapeHtml(targetMovieId)}"
        title="Исключить эту directed-пару из автопохожих."
      >
        Исключить
      </button>
    `;
  }

  function renderEditorAutoRelatedLowCoverageItem(item = {}, { canSync = true } = {}) {
    const hasFailedProvider = item.providers?.some(provider => provider.error);
    const hasWorkingProvider = item.providers?.some(provider => provider.successAt && !provider.error);
    const syncLabel = hasFailedProvider && hasWorkingProvider ? 'Повторить сбойную синхронизацию' : 'Синхронизировать';
    const metaParts = [
      `${formatEditorAutoRelatedInteger(item.relatedCount)} похожих`,
      item.lastSuccessAt
        ? `успех ${formatEditorAutoRelatedDateTime(item.lastSuccessAt)}`
        : item.lastSyncedAt
          ? `синхр. ${formatEditorAutoRelatedDateTime(item.lastSyncedAt)}`
          : 'ещё не синхронизирован'
    ];

    return `
      <article class="editor-page-auto-related-item" data-review-key="${escapeHtml(item.id)}">
        <a class="editor-page-auto-related-item-link" href="${escapeHtml(item.path || '')}">
        <span class="editor-page-auto-related-title">${escapeHtml(item.label || '')}</span>
        <span class="editor-page-auto-related-meta">${escapeHtml(metaParts.join(' · '))}</span>
        ${renderEditorAutoRelatedProviderPills(item.providers)}
        ${item.syncError ? `<span class="editor-page-auto-related-error">${escapeHtml(item.syncError)}</span>` : ''}
        </a>
        ${renderMovieEditButton(item.id, item.label)}
        ${renderEditorAutoRelatedSyncButton(item.id, syncLabel, { canSync })}
      </article>
    `;
  }

  function renderEditorAutoRelatedPairDiagnostic(pair = {}, { canSync = true } = {}) {
    const metaItems = [
      pair.confidence || 'confidence?',
      Number.isFinite(Number(pair.score)) ? `score ${formatEditorAutoRelatedScore(pair.score)}` : '',
      Number.isFinite(Number(pair.position)) ? `#${formatEditorAutoRelatedInteger(pair.position)}` : '',
      pair.overrideAction ? `override: ${pair.overrideAction}` : ''
    ].filter(Boolean);

    return `
      <article class="editor-page-auto-related-pair" data-review-key="${escapeHtml(pair.source?.id + ':' + pair.target?.id)}">
        <div class="editor-page-auto-related-pair-links">
          <a href="${escapeHtml(pair.source?.path || '')}">${escapeHtml(pair.source?.label || '')}</a>
          ${renderMovieEditButton(pair.source?.id, pair.source?.label)}
          <span>→</span>
          <a href="${escapeHtml(pair.target?.path || '')}">${escapeHtml(pair.target?.label || '')}</a>
          ${renderMovieEditButton(pair.target?.id, pair.target?.label)}
        </div>
        <div class="editor-page-auto-related-pair-meta">
          ${metaItems.map(item => `<span>${escapeHtml(item)}</span>`).join('')}
        </div>
        <p>${escapeHtml(renderEditorAutoRelatedEvidenceSummary(pair.evidence))}</p>
        <div class="editor-page-auto-related-actions">
          ${renderEditorAutoRelatedOverrideButton(pair)}
          ${renderEditorAutoRelatedPairSyncButton(pair, { canSync })}
          ${renderEditorAutoRelatedSyncButton(pair.source?.id, 'Синхр. источник', { canSync })}
          ${renderEditorAutoRelatedSyncButton(pair.target?.id, 'Синхр. цель', { canSync })}
        </div>
      </article>
    `;
  }

  function renderEditorAutoRelatedPanel(title, subtitle, contentHtml) {
    return `
      <article class="editor-page-auto-related-panel">
        <div class="editor-page-auto-related-panel-header">
          <h3>${escapeHtml(title)}</h3>
          <span>${escapeHtml(subtitle)}</span>
        </div>
        ${contentHtml}
      </article>
    `;
  }

  function getEditorAutoRelatedWeakPairMovieIds(diagnosticPairs = []) {
    return [
      ...new Set((Array.isArray(diagnosticPairs) ? diagnosticPairs : [])
        .flatMap(pair => [
          String(pair?.source?.id || '').trim(),
          String(pair?.target?.id || '').trim()
        ])
        .filter(Boolean))
    ];
  }

  function renderEditorAutoRelatedDiagnostics(diagnostics) {
    if (diagnostics === undefined) {
      return `
        <div data-editor-diagnostics-loading role="status" aria-label="Загрузка диагностики автопохожих">
          <div class="editor-page-auto-related-summary-grid" aria-hidden="true">
            ${Array.from({ length: 6 }, () => `
              <div class="editor-page-auto-related-stat">
                <span class="skeleton-line" style="--skeleton-width:3rem"></span>
                <span class="skeleton-line" style="--skeleton-width:8rem"></span>
              </div>
            `).join('')}
          </div>
        </div>
      `;
    }

    if (!diagnostics) {
      return '';
    }

    if (diagnostics.error) {
      return `
        <div class="editor-page-auto-related-error-state">
          <div class="editor-page-section-header"><span>Диагностика недоступна</span></div>
          <p class="editor-page-empty-state">${escapeHtml(diagnostics.error)}</p>
        </div>
      `;
    }

    const summary = diagnostics.summary || {};
    const distribution = summary.relatedDistribution || {};
    const confidenceCounts = summary.relatedConfidenceCounts || {};
    const confidenceText = Object.entries(confidenceCounts)
      .map(([key, value]) => `${key}: ${value}`)
      .join(' · ') || 'нет данных';
    const lowCoverageMovies = diagnostics.lowCoverageMovies || [];
    const diagnosticPairs = diagnostics.diagnosticPairs || [];
    const hiddenPairs = diagnostics.hiddenPairs || [];
    const weakPairMovieIds = getEditorAutoRelatedWeakPairMovieIds(diagnosticPairs);
    const canRunProviderSync = Boolean(diagnostics.capabilities?.canRunProviderSync);
    const canBatchSyncLowCoverage = canRunProviderSync && lowCoverageMovies.some(item => item.id);
    const canBatchSyncWeakPairs = canRunProviderSync && weakPairMovieIds.length > 0;

    return `
      <div data-editor-diagnostics-content>
        <div class="editor-page-section-header">
          <span>серверная диагностика materialized-связей</span>
          <div class="editor-page-auto-related-header-actions">
            <button
              type="button"
              class="secondary-button editor-page-auto-related-batch-button"
              data-editor-action="auto-related-sync-low-coverage"
              ${!canBatchSyncLowCoverage || isSyncingAutoRelatedBatch ? 'disabled' : ''}
              ${!canRunProviderSync ? 'title="Синхронизация доступна только в Node/Yandex runtime."' : ''}
            >
              Синхр. на проверку
            </button>
            <button
              type="button"
              class="secondary-button editor-page-auto-related-batch-button"
              data-editor-action="auto-related-sync-weak-pairs"
              ${!canBatchSyncWeakPairs || isSyncingAutoRelatedBatch ? 'disabled' : ''}
              ${!canRunProviderSync ? 'title="Синхронизация доступна только в Node/Yandex runtime."' : ''}
            >
              Синхр. слабые пары
            </button>
          </div>
        </div>
        <div class="editor-page-auto-related-summary-grid" aria-label="Диагностика автопохожих">
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedInteger(summary.moviesSyncedSuccessfully))}/${escapeHtml(formatEditorAutoRelatedInteger(summary.movies))}</span>
            <p>Синхронизировано успешно</p>
          </article>
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedInteger(distribution.zero))}</span>
            <p>Без автопохожих</p>
          </article>
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedInteger(distribution.oneToThree))}</span>
            <p>1-3 автопохожих</p>
          </article>
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedAverage(summary.averageRelatedCount))}</span>
            <p>Среднее на фильм</p>
          </article>
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedInteger(summary.bothProvidersDirectedPairs))}</span>
            <p>Пары от TMDb + Trakt</p>
          </article>
          <article class="editor-page-auto-related-stat">
            <span>${escapeHtml(formatEditorAutoRelatedInteger(summary.failedSyncStates))}</span>
            <p>Ошибок синхронизации</p>
          </article>
        </div>
        <p class="editor-page-auto-related-note">
          Evidence: ${escapeHtml(formatEditorAutoRelatedInteger(summary.evidenceRows))} · materialized: ${escapeHtml(formatEditorAutoRelatedInteger(summary.relatedRows))} · confidence: ${escapeHtml(confidenceText)}
        </p>
        <div class="editor-page-auto-related-columns">
          ${renderEditorAutoRelatedPanel(
            'На проверку',
            'меньше 4 похожих или ошибка sync',
            lowCoverageMovies.length
              ? `<div class="editor-page-auto-related-list">${lowCoverageMovies.map(item => renderEditorAutoRelatedLowCoverageItem(item, { canSync: canRunProviderSync })).join('')}</div>`
              : '<p class="editor-page-issue-empty">Готово.</p>'
          )}
          ${renderEditorAutoRelatedPanel(
            'Слабые пары',
            'первые 24 по confidence/score',
            diagnosticPairs.length
              ? `<div class="editor-page-auto-related-list">${diagnosticPairs.map(pair => renderEditorAutoRelatedPairDiagnostic(pair, { canSync: canRunProviderSync })).join('')}</div>`
              : '<p class="editor-page-issue-empty">Пары не найдены.</p>'
          )}
          ${renderEditorAutoRelatedPanel(
            'Исключённые пары',
            'первые 24 directed-исключения',
            hiddenPairs.length
              ? `<div class="editor-page-auto-related-list">${hiddenPairs.map(pair => renderEditorAutoRelatedPairDiagnostic(pair, { canSync: canRunProviderSync })).join('')}</div>`
              : '<p class="editor-page-issue-empty">Исключений нет.</p>'
          )}
        </div>
      </div>
    `;
  }

  // Keep the existing list and unchanged cards mounted, including focus and scroll anchors.
  function patchReviewList(list, nextList) {
    const cards = new Map(Array.from(list.children, card => [card.dataset.reviewKey, card]));
    const incoming = Array.from(nextList.children);
    const keys = new Set(incoming.map(card => card.dataset.reviewKey));
    for (const [key, card] of cards) {
      if (!keys.has(key)) card.remove();
    }
    incoming.forEach((next, index) => {
      const current = cards.get(next.dataset.reviewKey);
      if (current && !current.isEqualNode(next)) current.replaceWith(next);
      const card = current?.parentElement === list ? current : next;
      if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
    });
  }

  function patchDiagnostics(data) {
    const root = editorPage.querySelector('[data-editor-diagnostics-content]');
    if (!root || !data || data.error) return;
    const template = document.createElement('template');
    template.innerHTML = renderEditorAutoRelatedDiagnostics(data);
    const incoming = template.content.firstElementChild;
    const columns = '.editor-page-auto-related-columns';
    const list = '.editor-page-auto-related-list';
    Array.from(incoming.children).forEach((next, index) => {
      const current = root.children[index];
      if (current.isEqualNode(next)) return;
      if (!next.matches(columns)) {
        current.replaceWith(next);
        return;
      }
      Array.from(next.children).forEach((panel, i) => {
        const content = current.children[i].lastElementChild;
        const updated = panel.lastElementChild;
        if (content.matches(list) && updated.matches(list)) patchReviewList(content, updated);
        else if (!content.isEqualNode(updated)) content.replaceWith(updated);
      });
    });
  }

  async function refreshDiagnostics() {
    const page = currentEditorPageData;
    if (!page || !getIsAdmin()) return;
    const version = ++diagnosticsVersion;
    const session = captureSession();
    const isCurrent = () => version === diagnosticsVersion && page === currentEditorPageData &&
      session.isCurrent() && shouldUseAuthenticatedUi() && getIsAdmin();
    try {
      const result = await fetchAdminAutoRelatedDiagnostics();
      if (!isCurrent()) return;
      if (!result || result.error) throw new Error(result?.error || 'Нет данных');
      patchDiagnostics(result);
      page.autoRelatedDiagnostics = result;
    } catch (error) {
      if (isCurrent()) showAppMessage('Не удалось обновить диагностику автопохожих. Обновите сводку.', 'error', true);
    }
  }

  function updateSyncButtons() {
    const root = editorPage.querySelector('[data-editor-diagnostics-content]');
    if (!root || !currentEditorPageData?.autoRelatedDiagnostics?.capabilities?.canRunProviderSync) return;
    for (const button of root.querySelectorAll('[data-editor-action^="auto-related-sync"]')) {
      const { movieId, sourceMovieId, targetMovieId, editorAction } = button.dataset;
      const ids = [movieId, sourceMovieId, targetMovieId].filter(Boolean);
      const busy = ids.length ? ids.some(isAutoRelatedMovieSyncing) : isSyncingAutoRelatedBatch;
      if (!ids.length) {
        const field = editorAction === 'auto-related-sync-weak-pairs' ? 'diagnosticPairs' : 'lowCoverageMovies';
        button.disabled = busy || !currentEditorPageData.autoRelatedDiagnostics[field]?.length;
      } else {
        button.disabled = busy;
      }
    }
  }

  function renderCompleteness(data) {
    const summaryIssues = data.issues.filter(issue => !EDITOR_CENTER_SUMMARY_EXCLUDED_ISSUE_KEYS.has(issue.key));
    const totalIssueCount = summaryIssues.reduce((sum, issue) => sum + issue.movies.length, 0);
    const multiIssueCount = data.movieIssueEntries.filter(entry => getEditorSummaryIssueKeys(entry.issueKeys).length > 1).length;

    return `
      <section class="editor-page-summary-grid" aria-label="Сводка">
        <article class="editor-page-stat-card">
          <span>${escapeHtml(String(data.moviesCount))}</span>
          <p>Фильмов в базе</p>
        </article>
        <article class="editor-page-stat-card">
          <span>${escapeHtml(String(totalIssueCount))}</span>
          <p>Всего хвостов</p>
        </article>
        <article class="editor-page-stat-card">
          <span>${escapeHtml(String(multiIssueCount))}</span>
          <p>Карточек с 2+ хвостами</p>
        </article>
      </section>

      <section class="editor-page-block">
        <div class="editor-page-section-header">
          <h2>Приоритет на проверку</h2>
          <span>2+ незакрытых контура</span>
        </div>
        ${renderEditorPriorityList(data.movieIssueEntries)}
      </section>

      <section class="editor-page-block">
        <div class="editor-page-section-header">
          <h2>Контуры заполненности</h2>
          <span>первые ${escapeHtml(String(EDITOR_CENTER_PREVIEW_LIMIT))} карточек в каждом</span>
        </div>
        <div class="editor-page-issue-grid">
          ${data.issues.map(renderEditorIssueCard).join('')}
        </div>
      </section>

    `;
  }

  function patchCompleteness(data) {
    const template = document.createElement('template');
    template.innerHTML = renderCompleteness(data);
    const summary = editorPage.querySelector('.editor-page-summary-grid');
    const [stats, priority, issues] = template.content.children;
    const current = summary.nextElementSibling;
    const grid = editorPage.querySelector('.editor-page-issue-grid');
    editorPage.querySelector('.editor-page-kicker').textContent = `Сводка обновлена в ${formatEditorPageUpdatedAt(data.updatedAt)}`;
    if (!summary.isEqualNode(stats)) summary.replaceWith(stats);

    function patchMovies(panel, next) {
      const list = panel.lastElementChild;
      const updated = next.lastElementChild;
      if (list.isEqualNode(updated)) return;
      if (list.matches('.editor-page-movie-list') && updated.matches('.editor-page-movie-list')) {
        patchReviewList(list, updated);
      } else {
        list.replaceWith(updated);
      }
    }
    patchMovies(current, priority);
    Array.from(issues.querySelector('.editor-page-issue-grid').children).forEach((next, index) => {
      const panel = grid.children[index];
      if (panel.isEqualNode(next)) return;
      panel.className = next.className;
      panel.querySelector('h2 + span').textContent = next.querySelector('h2 + span').textContent;
      patchMovies(panel, next);
    });
  }

  async function refreshSavedMovie(id) {
    if (!getIsAdmin() || !shouldUseAuthenticatedUi()) return;
    const movieId = String(id);
    const version = editorLoadVersion;
    const session = captureSession();
    const token = {};
    movieRequests.set(movieId, token);
    const isCurrent = () => movieRequests.get(movieId) === token && version === editorLoadVersion &&
      session.isCurrent() && shouldUseAuthenticatedUi() && getIsAdmin();
    try {
      if (pendingSummary) await pendingSummary;
      const page = currentEditorPageData;
      if (!page || !isCurrent()) return;
      const { movie, posters } = await fetchAdminMovieCompleteness(movieId);
      if (!isCurrent() || page !== currentEditorPageData) return;
      const next = buildEditorCenterData({
        movies: [...page.movies.filter(row => String(row.id) !== movieId), movie],
        posterRows: [...page.posterRows.filter(row => String(row.movie_id) !== movieId), ...posters]
      });
      patchCompleteness(next);
      Object.assign(page, next);
    } catch (error) {
      if (isCurrent()) showAppMessage('Не удалось обновить карточку фильма. Обновите сводку.', 'error', true);
    } finally {
      if (movieRequests.get(movieId) === token) movieRequests.delete(movieId);
    }
  }

  function watchMovieSaves() {
    // A frozen back/forward-cache page can miss storage events while a movie is edited.
    function parse(raw) {
      try { return JSON.parse(raw) || {}; } catch { return {}; }
    }
    let previous = parse(readDependencyStamps());
    function check(raw, restored = false) {
      const stamps = parse(raw);
      for (const [key, stamp] of Object.entries(stamps)) {
        if (!key.startsWith('movie:') || previous[key] === stamp) continue;
        const id = key.slice(6);
        if (String(stamp).includes(':movie-save:' + id + ':') ||
            (restored && String(stamp).includes(':movie-update:' + id + ':'))) {
          void refreshSavedMovie(id);
        }
      }
      previous = stamps;
    }
    window.addEventListener('storage', event => {
      if (event.key === dependencyStampsKey) check(event.newValue);
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted) check(readDependencyStamps(), true);
    });
  }

  function renderEditorPage(data, { diagnosticsOpen = editorPage?.querySelector('[data-editor-diagnostics]')?.open } = {}) {
    if (!editorPage) {
      return;
    }

    document.title = 'Центр редактора — Хоррорейро';
    currentEditorPageData = data;
    editorPage.innerHTML = `
      <section class="editor-page-toolbar" aria-label="Действия редактора">
        <div>
          <p class="editor-page-kicker">Сводка обновлена в ${escapeHtml(formatEditorPageUpdatedAt(data.updatedAt))}</p>
          <p class="editor-page-toolbar-note">Быстрый контроль заполненности карточек перед крупными обновлениями.</p>
        </div>
        <div class="editor-page-toolbar-actions">
          <button type="button" class="secondary-button" data-editor-action="refresh">Обновить</button>
          <button type="button" class="secondary-button" data-editor-action="completeness-audit">Скачать аудит</button>
          <button type="button" class="secondary-button" data-editor-action="database-export">Экспорт базы</button>
        </div>
      </section>

      ${renderCompleteness(data)}

      <details class="editor-page-block editor-page-auto-related-block" data-editor-diagnostics${diagnosticsOpen ? ' open' : ''}>
        <summary><h2>Автопохожие</h2></summary>
        ${renderEditorAutoRelatedDiagnostics(data.autoRelatedDiagnostics)}
      </details>
    `;
  }

  async function loadEditorPage() {
    if (!editorPage) {
      return;
    }

    syncEditorMfa?.();
    const loadVersion = ++editorLoadVersion;
    ++diagnosticsVersion;
    if (!shouldUseAuthenticatedUi() || !getCurrentUser()?.id) {
      currentEditorPageData = null;
      renderEditorPageAuthGate();
      return;
    }

    if (!getIsAdmin()) {
      currentEditorPageData = null;
      renderEditorPageForbidden();
      return;
    }

    const diagnosticsOpen = editorPage.querySelector('[data-editor-diagnostics]')?.open;
    if (!hasWarmStartedPageDom()) {
      renderEditorPageLoading();
    }

    const session = captureSession();
    const isCurrent = () => loadVersion === editorLoadVersion && session.isCurrent() &&
      shouldUseAuthenticatedUi() && getIsAdmin();

    const summary = fetchEditorCenterData();
    pendingSummary = summary;
    let diagnosticsStarted = false;
    async function loadDiagnostics() {
      if (diagnosticsStarted || !isCurrent()) return;
      diagnosticsStarted = true;
      const [data, result] = await Promise.all([
        summary,
        fetchAdminAutoRelatedDiagnostics().catch(error => ({
          error: error?.message || 'Не удалось загрузить диагностику автопохожих.'
        }))
      ]);
      if (!isCurrent()) return;
      data.autoRelatedDiagnostics = result;
      const placeholder = editorPage.querySelector('[data-editor-diagnostics-loading]');
      if (placeholder) placeholder.outerHTML = renderEditorAutoRelatedDiagnostics(result);
    }

    const startDiagnostics = () => void loadDiagnostics().catch(error => {
      console.error('Ошибка отображения диагностики автопохожих:', error);
    });
    const loadOnOpen = event => {
      if (!event.currentTarget.parentElement.open) startDiagnostics();
    };
    const diagnosticsToggle = '[data-editor-diagnostics] > summary';
    editorPage.querySelector(diagnosticsToggle)?.addEventListener('click', loadOnOpen);

    try {
      const data = await summary;
      if (!isCurrent()) return;
      const currentDiagnosticsOpen = editorPage.querySelector('[data-editor-diagnostics]')?.open;
      renderEditorPage(data, { diagnosticsOpen: currentDiagnosticsOpen ?? diagnosticsOpen });
      editorPage.querySelector(diagnosticsToggle)?.addEventListener('click', loadOnOpen);
      requestAnimationFrame(() => window.setTimeout(startDiagnostics, 0));
    } catch (error) {
      if (!isCurrent()) return;
      console.error('Ошибка загрузки центра редактора:', error);
      renderEditorPageError();
    } finally {
      if (pendingSummary === summary) pendingSummary = null;
    }
  }

  async function initEditorPage() {
    if (!hasWarmStartedPageDom()) {
      renderEditorPageLoading();
    }
    watchMovieSaves();
    await restoreSession();
    trackEmailConfirmedLoginIfNeeded();
    await loadEditorPage();

    bindSharedAuthStateListener({
      onAfterAuthSync: loadEditorPage
    });
  }

  async function editMovie(button) {
    if (openingMovie || !getIsAdmin() || !shouldUseAuthenticatedUi()) return;
    openingMovie = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    try {
      await openMovieForEdit(button.dataset.movieId);
    } catch (error) {
      console.error('Ошибка открытия фильма:', error);
      showAppMessage('Не удалось открыть фильм для редактирования. Попробуйте ещё раз.', 'error', true);
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      openingMovie = false;
    }
  }

  function handleEditorPageClick(event) {
    const actionButton = event.target?.closest?.('[data-editor-action]');

    if (!actionButton || !editorPage?.contains(actionButton)) {
      return false;
    }

    const action = String(actionButton.dataset.editorAction || '').trim();

    event.preventDefault();

    if (action === 'edit-movie') {
      void editMovie(actionButton);
      return true;
    }

    if (action === 'login') {
      openAuthModal();
      return true;
    }

    if (action === 'refresh') {
      void loadEditorPage();
      return true;
    }

    if (action === 'completeness-audit') {
      void runCompletenessAudit();
      return true;
    }

    if (action === 'database-export') {
      void exportDatabase();
      return true;
    }

    if (action === 'auto-related-sync') {
      void syncEditorAutoRelatedMovie(actionButton.dataset.movieId);
      return true;
    }

    if (action === 'auto-related-sync-pair') {
      void syncEditorAutoRelatedMovieIds([
        actionButton.dataset.sourceMovieId,
        actionButton.dataset.targetMovieId
      ], 'Синхронизация пары завершена');
      return true;
    }

    if (action === 'auto-related-sync-visible' || action === 'auto-related-sync-low-coverage') {
      void syncVisibleEditorAutoRelatedLowCoverageMovies();
      return true;
    }

    if (action === 'auto-related-sync-weak-pairs') {
      void syncVisibleEditorAutoRelatedWeakPairMovies();
      return true;
    }

    if (action === 'auto-related-override-hide' || action === 'auto-related-override-remove') {
      void saveEditorAutoRelatedOverride({
        button: actionButton,
        action: action === 'auto-related-override-hide' ? 'hide' : 'remove',
        movieId: actionButton.dataset.sourceMovieId,
        relatedMovieId: actionButton.dataset.targetMovieId
      });
      return true;
    }

    return false;
  }

  async function syncEditorAutoRelatedMovie(movieId, { notify = true, refresh = true } = {}) {
    const normalizedMovieId = String(movieId || '').trim();

    if (!normalizedMovieId || isAutoRelatedMovieSyncing(normalizedMovieId)) {
      return null;
    }

    syncingAutoRelatedMovieIds.add(normalizedMovieId);
    updateSyncButtons();

    try {
      const result = await syncAdminAutoRelatedMovie(normalizedMovieId);
      const providers = result?.providers || [];
      const failedProviders = providers.filter(provider => provider.status !== 'success');
      const hasSuccess = result?.retriedFailedProviders || providers.some(provider => provider.status === 'success');
      const outcome = hasSuccess ? (failedProviders.length ? 'partial' : 'success') : 'error';

      if (notify) {
        const failures = failedProviders.map(provider => {
          const label = getEditorAutoRelatedProviderLabel(provider.provider);
          return provider.statusCode ? `${label} (HTTP ${provider.statusCode})` : label;
        }).join(', ');

        if (outcome === 'success') {
          showAppMessage(result?.retriedFailedProviders
            ? 'Сбойный провайдер синхронизирован. Автопохожие обновлены.'
            : 'Автопохожие синхронизированы.', 'success', true);
        } else if (outcome === 'partial') {
          showAppMessage(`Автопохожие синхронизированы частично. Ошибка: ${failures}. Рекомендации сохранены.`, 'info', true);
        } else {
          const details = failures ? ` Ошибка: ${failures}.` : '';
          showAppMessage(`Не удалось синхронизировать автопохожие.${details}`, 'error', true);
        }
      }

      return outcome;
    } catch (error) {
      console.error('Ошибка синхронизации автопохожих:', error);
      if (notify) {
        showAppMessage(`Не удалось синхронизировать автопохожие: ${error.message || 'смотри консоль F12.'}`, 'error', true);
      }

      return null;
    } finally {
      syncingAutoRelatedMovieIds.delete(normalizedMovieId);
      updateSyncButtons();
      if (refresh) void refreshDiagnostics();
    }
  }

  async function syncEditorAutoRelatedMovieIds(movieIds, completeMessage = 'Синхронизация завершена') {
    if (isSyncingAutoRelatedBatch) {
      return;
    }

    const normalizedMovieIds = [
      ...new Set((Array.isArray(movieIds) ? movieIds : [])
        .map(movieId => String(movieId || '').trim())
        .filter(Boolean))
    ];

    if (!normalizedMovieIds.length) {
      return;
    }

    isSyncingAutoRelatedBatch = true;
    updateSyncButtons();

    let successCount = 0;
    let partialCount = 0;

    try {
      for (const movieId of normalizedMovieIds) {
        const outcome = await syncEditorAutoRelatedMovie(movieId, {
          notify: false,
          refresh: false
        });

        if (outcome === 'success') {
          successCount += 1;
        } else if (outcome === 'partial') {
          partialCount += 1;
        }
      }

      const errorCount = normalizedMovieIds.length - successCount - partialCount;
      const type = errorCount === normalizedMovieIds.length ? 'error' : errorCount || partialCount ? 'info' : 'success';
      showAppMessage(`${completeMessage}. Полностью — ${successCount} из ${normalizedMovieIds.length}, частично — ${partialCount}, ошибки — ${errorCount}.`, type, true);
    } finally {
      isSyncingAutoRelatedBatch = false;
      updateSyncButtons();
      void refreshDiagnostics();
    }
  }

  async function syncVisibleEditorAutoRelatedLowCoverageMovies() {
    const movieIds = (currentEditorPageData?.autoRelatedDiagnostics?.lowCoverageMovies || [])
      .map(item => item?.id);

    await syncEditorAutoRelatedMovieIds(movieIds, 'Синхронизация контура проверки завершена');
  }

  async function syncVisibleEditorAutoRelatedWeakPairMovies() {
    const movieIds = getEditorAutoRelatedWeakPairMovieIds(
      currentEditorPageData?.autoRelatedDiagnostics?.diagnosticPairs || []
    );

    await syncEditorAutoRelatedMovieIds(movieIds, 'Синхронизация слабых пар завершена');
  }

  async function saveEditorAutoRelatedOverride({
    button,
    action,
    movieId,
    relatedMovieId
  } = {}) {
    const key = movieId + ':' + relatedMovieId;
    if (!currentEditorPageData || savingPairs.has(key)) return;
    const page = currentEditorPageData;
    const session = captureSession();
    savingPairs.add(key);
    button.disabled = true;
    try {
      await saveAdminAutoRelatedOverride({
        action,
        movieId,
        relatedMovieId
      });
    } catch (error) {
      if (page !== currentEditorPageData || !session.isCurrent() || !getIsAdmin()) return;
      console.error('Ошибка обновления override автопохожих:', error);
      showAppMessage(`Не удалось обновить правило автопохожих: ${error.message || 'смотри консоль F12.'}`, 'error', true);
      return;
    } finally {
      savingPairs.delete(key);
      button.disabled = false;
      const root = editorPage.querySelector('[data-editor-diagnostics-content]');
      for (const card of root?.querySelectorAll('[data-review-key]') || []) {
        if (card.dataset.reviewKey === key) card.querySelector('.editor-page-auto-related-override-button')?.removeAttribute('disabled');
      }
    }

    if (page !== currentEditorPageData || !session.isCurrent() || !getIsAdmin()) return;
    const data = page.autoRelatedDiagnostics;
    const field = action === 'hide' ? 'diagnosticPairs' : 'hiddenPairs';
    if (data?.[field]) {
      data[field] = data[field].filter(pair => String(pair.source.id) !== movieId || String(pair.target.id) !== relatedMovieId);
      patchDiagnostics(data);
    }
    showAppMessage(action === 'hide'
      ? 'Пара исключена из автопохожих.'
      : 'Исключение автопохожих снято.', 'success', true);
    void refreshDiagnostics();
  }

  return {
    initEditorPage,
    refreshSavedMovie,
    loadEditorPage,
    syncEditorMfa,
    handleEditorPageClick
  };
}
