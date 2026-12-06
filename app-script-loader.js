(function () {
  const envReadyPromise = window.__ENV_READY__ || Promise.resolve();
  const page = document.body?.dataset?.appPage || '';
  const needsCustomSelect = page === 'catalog';
  const supabaseSdk = 'assets/vendor/supabase-2.119.0.js';
  let isAppStarted = false;
  let catalogFirstPageRequest = null;
  let profileStartup = null;

  function canPrefetchCatalogFirstPage() {
    const { protocol, hostname, search, hash } = window.location;
    if (!needsCustomSelect || protocol === 'file:' || hostname === 'localhost' || hostname === '127.0.0.1' ||
        search || hash || window.__HORROREIRO_CATALOG_WARM_START__) return false;

    try {
      if (sessionStorage.getItem('horroreiro_catalog_session_snapshot') ||
          sessionStorage.getItem('horroreiro_catalog_dom_snapshot')) return false;
      const { page = 1, sortMode = 'default', viewMode = 'list', ...filters } =
        JSON.parse(localStorage.getItem('horroreiro_catalog_state') || '{}');
      return page === 1 && sortMode === 'default' && viewMode === 'list' && !Object.values(filters).some(Boolean);
    } catch {
      return false;
    }
  }

  function prefetchPublicRead(key, url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2400);
    return fetch(url, {
      credentials: 'omit',
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: controller.signal
    }).then(response => response.ok ? response.json() : null)
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }

  function prefetchCatalogFirstPage(env) {
    const key = env?.SUPABASE_ANON_KEY;
    return key && canPrefetchCatalogFirstPage()
      ? prefetchPublicRead(key, '/supabase/rest/v1/rpc/get_catalog_page_snapshot?p_page=1')
      : null;
  }

  function prefetchProfileStartup(env) {
    const { protocol, hostname, pathname } = window.location;
    const key = env?.SUPABASE_ANON_KEY;
    if (!key || protocol === 'file:' || hostname === 'localhost' || hostname === '127.0.0.1' ||
        window.__HORROREIRO_PAGE_WARM_START__) return null;

    const hint = document.querySelector('meta[name="app-profile-id"]');
    const handle = hint?.dataset?.profileHandle;
    const profileId = hint?.content;
    if (!/^[A-Za-z0-9_-]{3,80}$/.test(handle || '') || pathname.replace(/\/$/, '') !== `/user/${handle}` ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profileId || '')) return null;

    try {
      const projectRef = new URL(env.SUPABASE_URL).hostname.split('.')[0];
      if (localStorage.getItem(`sb-${projectRef}-auth-token`)) return null;
    } catch {
      return null;
    }

    const identityQuery = new URLSearchParams({ select: 'id,display_name,default_display_name,avatar_url',
      default_display_name: `eq.${handle}`, limit: '2' });
    return {
      handle,
      profileId,
      identity: prefetchPublicRead(key, `/supabase/rest/v1/profiles?${identityQuery}`)
        .then(rows => Array.isArray(rows) && rows.length === 1 ? rows[0] : null),
      activity: prefetchPublicRead(key, `/supabase/rest/v1/rpc/get_profile_activity_preview?p_user_id=${profileId}`)
    };
  }

  function getVersionedScriptUrl(src, buildVersion) {
    const isLocalFile = window.location.protocol === 'file:';
    const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    if (src === supabaseSdk) {
      return `${isLocalFile ? '' : '/'}${src}`;
    }

    if (isLocalFile || isLocalHost) {
      const assetPath = isLocalFile ? src : `/${src}`;

      return `${assetPath}?v=${encodeURIComponent(buildVersion)}`;
    }

    return `/app-assets/${encodeURIComponent(buildVersion)}?file=${encodeURIComponent(src)}`;
  }

  function preloadStartupScripts(buildVersion) {
    if (window.location.protocol === 'file:') return;

    const preloadedScripts = new Set(Array.from(document.head.querySelectorAll('link[rel="preload"][as="script"]'),
      link => link.getAttribute('href')));
    for (const src of [supabaseSdk, 'app.js']) {
      const href = getVersionedScriptUrl(src, buildVersion);
      if (preloadedScripts.has(href)) continue;

      const link = document.createElement('link');
      link.rel = 'preload';
      link.as = 'script';
      link.href = href;
      document.head.appendChild(link);
    }
  }

  function loadScript(src, buildVersion) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');

      script.src = getVersionedScriptUrl(src, buildVersion);
      script.onload = resolve;
      script.onerror = reject;
      document.body.appendChild(script);
    });
  }

  function mountSharedLayout() {
    window.SharedLayout.mountSharedHeader();
    window.SharedLayout.mountSharedAuthModal();
    window.SharedLayout.mountSharedDisplayNameModal();
    window.SharedLayout.mountSharedFooter();
  }

  function markAppScriptFailure(error) {
    console.error('Ошибка загрузки приложения:', error);

    if (isAppStarted) {
      return;
    }

    document.documentElement.classList.add('app-load-failed');
    document.documentElement.classList.remove('app-ready');
  }

  function markAppStarted() {
    isAppStarted = true;
    document.documentElement.classList.remove('app-load-failed');
    document.documentElement.classList.remove('app-catalog-warm-started');
    document.documentElement.classList.remove('app-movie-warm-started');
    document.documentElement.classList.remove('app-page-warm-started');
    document.documentElement.classList.remove('app-shared-ui-ready');
    document.documentElement.classList.add('app-ready');
  }

  function runAppRuntime() {
    return window.HorroreiroPageRuntime.run(window.HorroreiroApp, {
      onShellReady: markAppStarted,
      catalogFirstPageRequest,
      profileStartup
    });
  }

  function isAppStartupScriptUrl(filename) {
    const scriptUrl = String(filename || '');

    if (!scriptUrl) {
      return true;
    }

    if (scriptUrl.startsWith('chrome-extension:') || scriptUrl.startsWith('moz-extension:')) {
      return false;
    }

    return (
      scriptUrl.includes('/shared-layout.js') ||
      scriptUrl.includes('/custom-select.js') ||
      scriptUrl.includes('/app-page-runtime.js') ||
      scriptUrl.includes('/app.js') ||
      scriptUrl.includes(window.location.origin)
    );
  }

  window.addEventListener('error', event => {
    if (!isAppStartupScriptUrl(event.filename)) {
      return;
    }

    markAppScriptFailure(event.error || event.message);
  });

  window.addEventListener('unhandledrejection', event => {
    markAppScriptFailure(event.reason);
  });

  const configReady = window.__APP_CONFIG_READY__ || envReadyPromise;
  const prefetchStarted = (needsCustomSelect || page === 'user') && configReady.then(() => {
    const env = window.__APP_ENV__ || window.__ENV__;
    if (needsCustomSelect) catalogFirstPageRequest = prefetchCatalogFirstPage(env);
    else profileStartup = prefetchProfileStartup(env);
  });

  Promise.all([envReadyPromise, prefetchStarted])
    .then(() => {
      const env = window.__APP_ENV__ || window.__ENV__;
      const buildVersion = env?.APP_BUILD_VERSION || 'dev';
      preloadStartupScripts(buildVersion);

      const sharedLayoutPromise = loadScript('shared-layout.js', buildVersion);
      const pageRuntimePromise = loadScript('app-page-runtime.js', buildVersion);

      return sharedLayoutPromise
        .then(mountSharedLayout)
        .then(() => (needsCustomSelect ? loadScript('custom-select.js', buildVersion) : undefined))
        .then(() => pageRuntimePromise)
        .then(() => loadScript(supabaseSdk, buildVersion))
        .then(() => loadScript('app.js', buildVersion))
        .then(runAppRuntime);
    })
    .catch(markAppScriptFailure);
})();
