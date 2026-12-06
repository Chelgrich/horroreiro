import { supabaseBrowserSdk } from '../client-assets.js';

export function cloneNoStoreResponse(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

export function addAppBuildHint(html, env, requestUrl, assetPath) {
  const build = env.CF_PAGES_COMMIT_SHA || env.APP_BUILD_VERSION || '';
  if (!/^[a-zA-Z0-9._-]+$/.test(build)) return html;
  const { hostname } = new URL(requestUrl);
  const localDev = hostname === 'localhost' || hostname === '127.0.0.1';
  const scripts = ['app.js'];
  if (assetPath === '/user.html') scripts.push('shared-layout.js', 'app-page-runtime.js');
  const scriptPreloads = scripts.map(file =>
    `\n  <link rel="preload" as="script" href="/app-assets/${build}?file=${file}">`
  ).join('');
  const pageModules = {
    '/notifications.html': ['notifications-page.js'],
    '/user.html': ['user-page.js', 'profile-data-actions.js']
  }[assetPath];
  const modulePreloads = (pageModules || []).map(file =>
    `\n  <link rel="modulepreload" href="/app-assets/${build}?file=${file}">`
  ).join('');
  const preloads = localDev ? '' : `
  <link rel="preload" as="script" href="/${supabaseBrowserSdk}">${scriptPreloads}${modulePreloads}`;
  return html.replace('<head>', `<head>\n  <meta name="app-build-version" content="${build}">${preloads}`);
}

export async function fetchNoStoreAsset(env, request, pathname) {
  const response = await env.ASSETS.fetch(new URL(pathname, request.url).toString());

  if (response.ok && pathname.endsWith('.html')) {
    const headers = new Headers(response.headers);
    headers.delete('Content-Length');
    headers.delete('Content-Encoding');
    headers.delete('ETag');
    return cloneNoStoreResponse(new Response(addAppBuildHint(await response.text(), env, request.url, pathname), {
      status: response.status,
      headers
    }));
  }

  return cloneNoStoreResponse(response);
}
