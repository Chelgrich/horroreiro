(function () {
  if (window.__ENV_READY__) {
    return;
  }

  let resolveAppConfig;
  window.__APP_CONFIG_READY__ = new Promise(resolve => { resolveAppConfig = resolve; });
  window.__ENV_READY__ = new Promise(resolve => {
    const isLocalFile = window.location.protocol === 'file:';
    const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    const shouldUseLocalDevEnv = isLocalFile || isLocalHost;
    let hasStartedStylesheetLoad = false;
    let areStylesReady = false;
    let stylesheetBuildVersion = '';
    const startupStylesheets = [];
    let isEnvReadyResolved = false;
    let envFallbackTimer = null;
    let appStartupFallbackTimer = null;
    let stylesheetFallbackTimer = null;

    const localDevEnv = {
      SUPABASE_URL: 'https://uogzcozbnosfguyfbvhe.supabase.co',
      SUPABASE_ANON_KEY: 'sb_publishable_trS_-TlQwFqcM59nELIdsw_ygVI6B0j',
      APP_BUILD_VERSION: 'dev-local-27'
    };
    const APP_VERSION_STORAGE_KEY = 'horroreiro_app_build_version';
    const STYLESHEET_CACHE_KEY = 'horroreiro_stylesheet_cache_v1';
    const STYLESHEET_CACHE_MAX_ENTRIES = 6;
    const STYLESHEET_CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
    const STYLESHEET_FALLBACK_TIMEOUT_MS = 30000;
    const APP_STARTUP_FALLBACK_TIMEOUT_MS = 60000;

    function getVersionedAssetUrl(src, buildVersion) {
      if (shouldUseLocalDevEnv) {
        return window.location.protocol === 'file:' ? src : `/${src}`;
      }

      return `/app-assets/${encodeURIComponent(buildVersion)}?file=${encodeURIComponent(src)}`;
    }

    function getCurrentAppPage() {
      const bodyPage = document.body?.dataset?.appPage || '';

      if (bodyPage) {
        return bodyPage;
      }

      const pathname = window.location.pathname || '/';
      const normalizedPathname = pathname.replace(/\/+$/, '') || '/';
      const filename = normalizedPathname.split('/').pop() || '';

      if (normalizedPathname === '/' || filename === 'index.html') {
        return 'catalog';
      }

      if (normalizedPathname.startsWith('/movie/') || filename === 'movie.html') {
        return 'movie';
      }

      if (normalizedPathname.startsWith('/name/') || filename === 'name.html') {
        return 'director';
      }

      if (normalizedPathname.startsWith('/company/') || filename === 'company.html') {
        return 'company';
      }

      if (normalizedPathname.startsWith('/user/') || filename === 'user.html') {
        return 'user';
      }

      if (normalizedPathname === '/following' || filename === 'following.html') {
        return 'following';
      }

      if (normalizedPathname === '/notifications' || filename === 'notifications.html') {
        return 'notifications';
      }

      if (normalizedPathname === '/editor' || filename === 'editor.html') {
        return 'editor';
      }

      if (normalizedPathname === '/directors' || filename === 'directors.html') {
        return 'directors';
      }

      if (
        normalizedPathname === '/production' ||
        normalizedPathname === '/distributors' ||
        normalizedPathname === '/russian-distributors' ||
        filename === 'companies.html' ||
        filename === 'production.html' ||
        filename === 'distributors.html' ||
        filename === 'russian-distributors.html'
      ) {
        return 'company-admin';
      }

      return '';
    }

    function getPageStylesheetAssets() {
      const page = getCurrentAppPage();
      const assets = ['styles.css'];
      const secondaryPageStylesheets = {
        following: ['secondary-pages.css', 'following-page.css'],
        notifications: ['secondary-pages.css', 'notifications-page.css'],
        editor: ['secondary-pages.css', 'editor-page.css'],
        director: ['secondary-pages.css', 'director-page.css', 'director-form.css'],
        directors: ['secondary-pages.css', 'directors-admin-page.css', 'director-form.css'],
        company: ['secondary-pages.css', 'company-page.css'],
        'company-admin': ['secondary-pages.css', 'company-page.css']
      };

      if (page === 'catalog') {
        assets.push('catalog-page.css');
      }

      if (page === 'movie') {
        assets.push('movie-page.css');
      }

      if (page === 'user') {
        assets.push('user-page.css');
      }

      if (secondaryPageStylesheets[page]) {
        assets.push(...secondaryPageStylesheets[page]);
      }

      return assets;
    }

    function parseJson(value) {
      try {
        return value ? JSON.parse(value) : null;
      } catch (error) {
        return null;
      }
    }

    function getStorageValue(storage, key) {
      try {
        return storage?.getItem?.(key) ?? '';
      } catch (error) {
        return '';
      }
    }

    function getStylesheetCacheId(buildVersion, assets) {
      return `${String(buildVersion || '')}::${assets.join('|')}`;
    }

    function readStylesheetCacheStore() {
      const store = parseJson(getStorageValue(sessionStorage, STYLESHEET_CACHE_KEY));

      return (
        store &&
        store.version === 1 &&
        store.entries &&
        typeof store.entries === 'object' &&
        !Array.isArray(store.entries)
      )
        ? store
        : { version: 1, entries: {} };
    }

    function writeStylesheetCacheStore(store) {
      try {
        const entries = Object.entries(store.entries || {})
          .sort((first, second) => Number(second[1]?.savedAt || 0) - Number(first[1]?.savedAt || 0))
          .slice(0, STYLESHEET_CACHE_MAX_ENTRIES);

        sessionStorage.setItem(
          STYLESHEET_CACHE_KEY,
          JSON.stringify({
            version: 1,
            entries: Object.fromEntries(entries)
          })
        );
      } catch (error) {
        try {
          sessionStorage.removeItem(STYLESHEET_CACHE_KEY);
        } catch (removeError) {
          // Stylesheet cache is only a warm-start acceleration path.
        }
      }
    }

    function hasCompleteStylesheetCacheEntry(entry, buildVersion, assets) {
      const savedAt = Number(entry?.savedAt || 0);
      const age = Date.now() - savedAt;

      return Boolean(
        entry &&
        String(entry.buildVersion || '') === String(buildVersion || '') &&
        Array.isArray(entry.assets) &&
        entry.assets.join('|') === assets.join('|') &&
        entry.cssTextByAsset &&
        typeof entry.cssTextByAsset === 'object' &&
        !Array.isArray(entry.cssTextByAsset) &&
        Number.isFinite(age) &&
        age >= 0 &&
        age <= STYLESHEET_CACHE_MAX_AGE_MS &&
        assets.every(assetName => typeof entry.cssTextByAsset[assetName] === 'string' && entry.cssTextByAsset[assetName])
      );
    }

    function removeStartupStylesheets() {
      startupStylesheets.splice(0).forEach(element => element.remove());
    }

    function appendStylesheetTexts(assets, cssTextByAsset, cached = false) {
      assets.forEach(assetName => {
        const style = document.createElement('style');
        if (cached) style.dataset.horroreiroStyleCache = 'true';
        style.dataset.asset = assetName;
        style.textContent = cssTextByAsset[assetName];
        document.head.appendChild(style);
        startupStylesheets.push(style);
      });
    }

    function applyCachedStylesheets(buildVersion) {
      if (!buildVersion) {
        return false;
      }

      const assets = getPageStylesheetAssets();
      const store = readStylesheetCacheStore();
      const cacheId = getStylesheetCacheId(buildVersion, assets);
      const entry = store.entries[cacheId];

      if (!hasCompleteStylesheetCacheEntry(entry, buildVersion, assets)) {
        return false;
      }

      appendStylesheetTexts(assets, entry.cssTextByAsset, true);
      document.documentElement.classList.add('app-styles-ready');
      return true;
    }

    function cacheLoadedStylesheets(buildVersion, assets, cssTextByAsset) {
      const store = readStylesheetCacheStore();
      store.entries[getStylesheetCacheId(buildVersion, assets)] = {
        buildVersion, assets, savedAt: Date.now(), cssTextByAsset
      };
      writeStylesheetCacheStore(store);
    }

    const storedBuildVersion = getStorageValue(localStorage, APP_VERSION_STORAGE_KEY);
    const documentBuildVersion = shouldUseLocalDevEnv ? '' : document.querySelector('meta[name="app-build-version"]')?.content;
    let hasAppliedCachedStylesheets = (!documentBuildVersion || documentBuildVersion === storedBuildVersion) &&
      applyCachedStylesheets(storedBuildVersion);
    if (hasAppliedCachedStylesheets) stylesheetBuildVersion = storedBuildVersion;

    function finishEnvReady() {
      if (isEnvReadyResolved || !areStylesReady || !window.__APP_ENV__) {
        return;
      }

      isEnvReadyResolved = true;
      appStartupFallbackTimer = window.setTimeout(() => {
        if (!document.documentElement.classList.contains('app-ready')) {
          document.documentElement.classList.add('app-load-failed');
        }
      }, APP_STARTUP_FALLBACK_TIMEOUT_MS);
      resolve();
    }

    function markStylesReady() {
      areStylesReady = true;
      window.clearTimeout(stylesheetFallbackTimer);
      document.documentElement.classList.remove('app-load-failed');
      document.documentElement.classList.add('app-styles-ready');
      finishEnvReady();
    }

    function markStylesheetFailure() {
      if (isEnvReadyResolved) {
        return;
      }

      if (hasAppliedCachedStylesheets) {
        markStylesReady();
        return;
      }

      document.documentElement.classList.add('app-load-failed');
    }

    function getRetryStylesheetUrl(href) {
      try {
        const url = new URL(href, window.location.href);

        url.searchParams.set('_retry', Date.now().toString(36));
        return url.href;
      } catch (error) {
        const separator = String(href || '').includes('?') ? '&' : '?';

        return `${href}${separator}_retry=${Date.now().toString(36)}`;
      }
    }

    async function fetchStylesheetText(href) {
      const response = await fetch(href);
      if (!response.ok || !/^text\/css(?:\s*;|$)/i.test(response.headers.get('content-type') || '')) {
        throw new Error(`Invalid stylesheet response: ${response.status}`);
      }
      const cssText = await response.text();
      if (!cssText.trim()) throw new Error('Empty stylesheet response.');
      return cssText;
    }

    async function loadHostedStylesheets(buildVersion, assets) {
      try {
        const entries = await Promise.all(assets.map(async asset => {
          const href = getVersionedAssetUrl(asset, buildVersion);
          const cssText = await fetchStylesheetText(href).catch(error => {
            if (stylesheetBuildVersion !== buildVersion) throw error;
            return fetchStylesheetText(getRetryStylesheetUrl(href));
          });
          return [asset, cssText];
        }));
        const cssTextByAsset = Object.fromEntries(entries);
        if (stylesheetBuildVersion !== buildVersion) return;
        removeStartupStylesheets();
        appendStylesheetTexts(assets, cssTextByAsset);
        markStylesReady();
        cacheLoadedStylesheets(buildVersion, assets, cssTextByAsset);
      } catch (error) {
        if (stylesheetBuildVersion === buildVersion) markStylesheetFailure();
      }
    }

    function startStylesheetLoad(buildVersion) {
      if (stylesheetBuildVersion === buildVersion && hasStartedStylesheetLoad) return;

      if (stylesheetBuildVersion !== buildVersion) {
        window.clearTimeout(stylesheetFallbackTimer);
        stylesheetBuildVersion = buildVersion;
        areStylesReady = false;
        hasAppliedCachedStylesheets = false;
        removeStartupStylesheets();
        document.documentElement.classList.remove('app-styles-ready');
      }

      hasStartedStylesheetLoad = true;
      const stylesheetAssets = getPageStylesheetAssets();
      stylesheetFallbackTimer = window.setTimeout(markStylesheetFailure, STYLESHEET_FALLBACK_TIMEOUT_MS);
      if (!isLocalFile) {
        void loadHostedStylesheets(buildVersion, stylesheetAssets);
        return;
      }

      let pendingStylesheets = stylesheetAssets.length;
      const failedStylesheetAssets = new Set();
      const settledStylesheets = new WeakSet();

      const settleStylesheet = (stylesheet, { failed = false } = {}) => {
        if (settledStylesheets.has(stylesheet)) {
          return;
        }

        settledStylesheets.add(stylesheet);

        if (failed) {
          failedStylesheetAssets.add(stylesheet?.dataset?.asset || stylesheet?.href || 'stylesheet');
        }

        pendingStylesheets -= 1;

        if (pendingStylesheets > 0) {
          return;
        }

        if (failedStylesheetAssets.size === 0) {
          removeStartupStylesheets();
          markStylesReady();
          return;
        }

        if (hasAppliedCachedStylesheets) {
          markStylesReady();
          return;
        }

        markStylesheetFailure();
      };

      const handleStylesheetLoad = event => {
        settleStylesheet(event?.currentTarget || event?.target);
      };

      const handleStylesheetError = event => {
        const stylesheet = event?.currentTarget || event?.target;
        const retryCount = Number(stylesheet?.dataset?.retryCount || 0);

        if (stylesheet && retryCount < 1) {
          stylesheet.dataset.retryCount = '1';
          stylesheet.href = getRetryStylesheetUrl(stylesheet.href);
          return;
        }

        settleStylesheet(stylesheet, { failed: true });
      };

      stylesheetAssets.forEach(assetName => {
        const stylesheet = document.createElement('link');

        stylesheet.rel = 'stylesheet';
        stylesheet.dataset.asset = assetName;
        stylesheet.href = getVersionedAssetUrl(assetName, buildVersion);
        stylesheet.onload = handleStylesheetLoad;
        stylesheet.onerror = handleStylesheetError;
        document.head.appendChild(stylesheet);
      });
    }

    function prepareProfileStartup(env) {
      const { pathname, search } = window.location;
      const hint = document.querySelector('meta[name="app-profile-id"]');
      const handle = hint?.dataset?.profileHandle;
      const profileId = hint?.content;
      const key = env.SUPABASE_ANON_KEY;
      if (!key || shouldUseLocalDevEnv || !/^[A-Za-z0-9_-]{3,80}$/.test(handle || '') ||
          pathname.replace(/\/$/, '') !== `/user/${handle}` ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(profileId || '')) return;

      try {
        const projectRef = new URL(env.SUPABASE_URL).hostname.split('.')[0];
        if (localStorage.getItem(`sb-${projectRef}-auth-token`)) return;
      } catch {
        return;
      }

      function read(url) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 2400);
        return fetch(url, {
          credentials: 'omit',
          headers: { apikey: key, Authorization: `Bearer ${key}` },
          signal: controller.signal
        }).then(response => response.ok ? response.json() : null)
          .catch(() => null)
          .finally(() => window.clearTimeout(timer));
      }

      let startup;
      function startProfileStartup() {
        if (window.__HORROREIRO_PAGE_WARM_START__) return null;
        if (startup) return startup;
        const identityQuery = new URLSearchParams({ select: 'id,display_name,default_display_name,avatar_url',
          default_display_name: `eq.${handle}`, limit: '2' });
        startup = {
          handle,
          profileId,
          identity: read(`/supabase/rest/v1/profiles?${identityQuery}`)
            .then(rows => Array.isArray(rows) && rows.length === 1 ? rows[0] : null),
          activity: read(`/supabase/rest/v1/rpc/get_profile_activity_preview?p_user_id=${profileId}`)
        };
        return startup;
      }

      window.__HORROREIRO_START_PROFILE__ = startProfileStartup;
      // Let the warm-start script decide whether a saved view can be restored.
      const snapshots = parseJson(getStorageValue(sessionStorage, 'horroreiro_page_dom_snapshots_v1'));
      if (!snapshots?.[`user:${pathname}${search}`]) startProfileStartup();
    }

    function applyEnvAndLoadStyles(env) {
      if (window.__APP_ENV__) return;
      window.clearTimeout(envFallbackTimer);
      window.__APP_ENV__ = env;
      if (getCurrentAppPage() === 'user') prepareProfileStartup(env);
      resolveAppConfig(env);
      const buildVersion = env.APP_BUILD_VERSION || 'dev';
      if (!areStylesReady || stylesheetBuildVersion !== buildVersion) startStylesheetLoad(buildVersion);
      finishEnvReady();
    }

    function applyFallbackEnvAndLoadStyles() {
      applyEnvAndLoadStyles({
        ...localDevEnv,
        APP_BUILD_VERSION: documentBuildVersion || storedBuildVersion || localDevEnv.APP_BUILD_VERSION,
        isFallback: true
      });
    }

    if (shouldUseLocalDevEnv) {
      applyEnvAndLoadStyles(localDevEnv);
      return;
    }

    if (documentBuildVersion) {
      if (hasAppliedCachedStylesheets) markStylesReady();
      else startStylesheetLoad(documentBuildVersion);
    }

    const envScript = document.createElement('script');
    envScript.src = '/env';
    envScript.onload = () => {
      if (window.__ENV__) {
        applyEnvAndLoadStyles(window.__ENV__);
      } else {
        applyFallbackEnvAndLoadStyles();
      }
    };
    envScript.onerror = applyFallbackEnvAndLoadStyles;
    envFallbackTimer = window.setTimeout(applyFallbackEnvAndLoadStyles, 2500);

    document.head.appendChild(envScript);
  });
})();
