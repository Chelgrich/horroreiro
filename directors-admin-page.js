export function createDirectorsAdminPageController({
  directorsAdminPage, supabaseClient, loadFrameworkModule, fetchAllSupabaseRows, fetchAdminPersonRows,
  getCurrentUser, getIsAdmin, shouldUseAuthenticatedUi, captureSession, hasWarmStartedPageDom,
  restoreSession, trackEmailConfirmedLoginIfNeeded, bindSharedAuthStateListener, restoreWindowScrollPositionOnNextFrames,
  openAuthModal, openDirectorModal, openDirectorModalById, normalizeDirectorRow, isDirectorsUnavailableError,
  setDirectorsAvailable, buildDirectorPageUrl, getDirectorDisplayName, getDirectorSecondaryName, getDirectorLifeLabel,
  getDirectorPlaceholderSvgHtml
}) {
  let currentDirectorsAdminRows = [];
  let directorsAdminFrameworkAppPromise = null;
  let directorsAdminFrameworkApp = null;

  async function fetchAdminMovieDirectorRows() {
    return fetchAllSupabaseRows(() => (
      supabaseClient
        .from('movie_people')
        .select('movie_id, person_id, role, position')
        .eq('role', 'director')
        .order('person_id', { ascending: true })
        .order('position', { ascending: true })
    ));
  }

  function getDirectorsAdminFrameworkActions() {
    return {
      login: openAuthModal,
      refresh: () => {
        void loadDirectorsAdminPage();
      },
      create: openDirectorModal,
      edit: directorId => {
        void openDirectorModalById(directorId);
      }
    };
  }

  function getDirectorsAdminFrameworkUtils() {
    return {
      buildDirectorPageUrl,
      getDirectorDisplayName,
      getDirectorSecondaryName,
      getDirectorLifeLabel,
      getDirectorPlaceholderSvgHtml
    };
  }

  async function ensureDirectorsAdminFrameworkApp() {
    if (directorsAdminFrameworkApp || !directorsAdminPage) {
      return directorsAdminFrameworkApp;
    }

    if (!directorsAdminFrameworkAppPromise) {
      directorsAdminFrameworkAppPromise = loadFrameworkModule()
        .then(module => {
          directorsAdminFrameworkApp = module.mountDirectorsAdminApp(directorsAdminPage, {
            status: 'loading',
            actions: getDirectorsAdminFrameworkActions(),
            utils: getDirectorsAdminFrameworkUtils()
          });

          return directorsAdminFrameworkApp;
        })
        .catch(error => {
          directorsAdminFrameworkAppPromise = null;
          throw error;
        });
    }

    return directorsAdminFrameworkAppPromise;
  }

  function renderDirectorsAdminFrameworkState(state = {}) {
    if (!directorsAdminPage || !directorsAdminFrameworkApp) {
      return false;
    }

    document.title = 'Режиссёры — Хоррорейро';
    directorsAdminFrameworkApp.update({
      ...state,
      actions: getDirectorsAdminFrameworkActions(),
      utils: getDirectorsAdminFrameworkUtils()
    });

    return true;
  }

  function renderDirectorsAdminPageLoading() {
    if (!directorsAdminPage) {
      return;
    }

    if (!renderDirectorsAdminFrameworkState({ status: 'loading' })) {
      directorsAdminPage.innerHTML = '<div class="directors-admin-page-loading-state page-content-skeleton" role="status" aria-label="Загрузка режиссёров..."></div>';
    }
  }

  function renderDirectorsAdminPageAuthGate() {
    if (!directorsAdminPage) {
      return;
    }

    if (!renderDirectorsAdminFrameworkState({ status: 'auth' })) {
      document.title = 'Режиссёры — Хоррорейро';
      directorsAdminPage.innerHTML = `
        <div class="directors-admin-page-empty-state directors-admin-page-empty-state-large">
          <p>Войди под администратором, чтобы открыть список режиссёров.</p>
          <button type="button" class="secondary-button directors-admin-page-login-button" data-directors-admin-action="login">
            Войти
          </button>
        </div>
      `;
    }
  }

  function renderDirectorsAdminPageForbidden() {
    if (!directorsAdminPage) {
      return;
    }

    if (!renderDirectorsAdminFrameworkState({ status: 'forbidden' })) {
      document.title = 'Режиссёры — Хоррорейро';
      directorsAdminPage.innerHTML = `
        <div class="directors-admin-page-empty-state directors-admin-page-empty-state-large">
          <p>Список режиссёров доступен только администратору.</p>
        </div>
      `;
    }
  }

  function renderDirectorsAdminPageUnavailable() {
    if (!directorsAdminPage) {
      return;
    }

    if (!renderDirectorsAdminFrameworkState({ status: 'unavailable' })) {
      document.title = 'Режиссёры — Хоррорейро';
      directorsAdminPage.innerHTML = `
        <div class="directors-admin-page-empty-state directors-admin-page-empty-state-large">
          <p>Таблицы персон пока недоступны: серверный контур персон не подключён.</p>
        </div>
      `;
    }
  }

  function renderDirectorsAdminPageError() {
    if (!directorsAdminPage) {
      return;
    }

    if (!renderDirectorsAdminFrameworkState({ status: 'error' })) {
      directorsAdminPage.innerHTML = `
        <div class="directors-admin-page-empty-state directors-admin-page-empty-state-large">
          <p>Не удалось загрузить режиссёров. Попробуй обновить страницу.</p>
          <button type="button" class="secondary-button directors-admin-page-login-button" data-directors-admin-action="refresh">
            Повторить
          </button>
        </div>
      `;
    }
  }

  function renderDirectorsAdminPage({ directors = [], movieDirectorRows = [] } = {}) {
    if (!directorsAdminPage) {
      return;
    }

    const sourceDirectors = Array.isArray(directors) ? directors : [];
    currentDirectorsAdminRows = sourceDirectors;

    if (!renderDirectorsAdminFrameworkState({
      status: 'ready',
      directors: sourceDirectors,
      movieDirectorRows: Array.isArray(movieDirectorRows) ? movieDirectorRows : []
    })) {
      renderDirectorsAdminPageError();
    }
  }

  async function loadDirectorsAdminPage({ preserveScroll = false } = {}) {
    if (!directorsAdminPage) {
      return;
    }

    const scrollYBeforeLoad = preserveScroll
      ? window.scrollY || window.pageYOffset || 0
      : null;

    try {
      await ensureDirectorsAdminFrameworkApp();
    } catch (error) {
      console.error('Ошибка загрузки framework-интерфейса режиссёров:', error);
      renderDirectorsAdminPageError();
      return;
    }

    if (!shouldUseAuthenticatedUi() || !getCurrentUser()?.id) {
      renderDirectorsAdminPageAuthGate();
      return;
    }

    if (!getIsAdmin()) {
      renderDirectorsAdminPageForbidden();
      return;
    }

    if (!preserveScroll) {
      renderDirectorsAdminPageLoading();
    }

    const { isCurrent } = captureSession();
    try {
      const [directors, movieDirectorRows] = await Promise.all([
        fetchAdminPersonRows(),
        fetchAdminMovieDirectorRows()
      ]);

      if (!isCurrent()) return;
      setDirectorsAvailable(true);
      renderDirectorsAdminPage({
        directors: directors.map(normalizeDirectorRow).filter(Boolean),
        movieDirectorRows
      });

      restoreWindowScrollPositionOnNextFrames(scrollYBeforeLoad);
    } catch (error) {
      if (!isCurrent()) return;
      if (isDirectorsUnavailableError(error)) {
        setDirectorsAvailable(false);
        renderDirectorsAdminPageUnavailable();
        return;
      }

      console.error('Ошибка загрузки списка режиссёров:', error);
      renderDirectorsAdminPageError();
    }
  }

  async function initDirectorsAdminPage() {
    if (!hasWarmStartedPageDom()) renderDirectorsAdminPageLoading();
    await restoreSession();
    trackEmailConfirmedLoginIfNeeded();
    await loadDirectorsAdminPage();
    bindSharedAuthStateListener({ onAfterAuthSync: loadDirectorsAdminPage });
  }

  function getDirectorByIdFromAdminRows(directorId) {
    const normalizedDirectorId = String(directorId || '').trim();

    return currentDirectorsAdminRows.find(director => String(director.id) === normalizedDirectorId) || null;
  }

  return { initDirectorsAdminPage, loadDirectorsAdminPage, getDirectorByIdFromAdminRows };
}
