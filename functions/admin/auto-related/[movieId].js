import { authorizeAdmin, adminAuthorizationMessage } from '../../_admin-authorization.js';
import { readAutoRelatedConfig } from '../../../tools/auto-related/config.mjs';

const JSON_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Content-Type': 'application/json; charset=UTF-8'
};

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: JSON_HEADERS
  });
}

function getSupabaseBaseUrl(env) {
  return String(env.SUPABASE_URL || '').replace(/\/$/, '');
}

function getServiceRoleKey(env) {
  return env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY || '';
}

function getBearerToken(request) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  return match ? match[1].trim() : '';
}

async function loadAutoRelatedSyncRunner() {
  // Keep the Node-only provider sync stack out of Cloudflare Pages' static bundle.
  // Yandex/portable Node runtime resolves the file URL at request time.
  if (typeof process === 'undefined' || !process.versions?.node) {
    throw new Error('Admin auto-related sync requires the portable Node runtime.');
  }

  const syncRunnerModuleUrl = new URL('../../../tools/auto-related/sync-runner.mjs', import.meta.url).href;
  const importModule = new Function('specifier', 'return import(specifier);');

  return importModule(syncRunnerModuleUrl);
}

export async function onRequestPost(context) {
  const { env, params, request } = context;
  const supabaseUrl = getSupabaseBaseUrl(env);
  const anonKey = env.SUPABASE_ANON_KEY || '';
  const serviceRoleKey = getServiceRoleKey(env);
  const movieId = String(params.movieId || '').trim();
  const accessToken = getBearerToken(request);

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(500, {
      message: 'Supabase server variables are not configured for admin auto-related sync.',
      ok: false
    });
  }

  if (!movieId) {
    return jsonResponse(400, {
      message: 'movieId is required.',
      ok: false
    });
  }

  if (!accessToken) {
    return jsonResponse(401, {
      message: 'Active admin session is required.',
      ok: false
    });
  }

  const authorization = await authorizeAdmin(supabaseUrl, anonKey, accessToken);
  if (authorization.status) {
    return jsonResponse(authorization.status, { ok: false, message: adminAuthorizationMessage(authorization.status) });
  }
  const config = readAutoRelatedConfig({ ...env, AUTO_RELATED_MOVIES: 'true' });
  if (!config.tmdbReadAccessToken && !config.traktApiKey) {
    return jsonResponse(503, {
      message: 'Не настроены провайдеры автопохожих TMDb и Trakt.',
      ok: false
    });
  }
  try {
    const {
      formatAutoRelatedSyncSummary,
      syncOneAutoRelatedMovie
    } = await loadAutoRelatedSyncRunner();
    const result = await syncOneAutoRelatedMovie({
      config,
      force: true,
      movieId,
      retryFailedProviders: new URL(request.url).searchParams.get('retryFailed') === '1',
      write: true
    });

    return jsonResponse(200, {
      ok: true,
      result: formatAutoRelatedSyncSummary(result)
    });
  } catch (error) {
    console.error('Admin auto-related sync failed:', error);

    return jsonResponse(500, {
      message: error.message || 'Auto-related sync failed.',
      ok: false
    });
  }
}
