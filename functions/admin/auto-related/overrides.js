import { authorizeAdmin, adminAuthorizationMessage } from '../../_admin-authorization.js';
import { readAutoRelatedConfig } from '../../../tools/auto-related/config.mjs';
import { createWeakPairCheck, scoreRelatedMovies } from '../../../tools/auto-related/scoring.mjs';
import { createSupabaseAutoRelatedAdapter } from '../../../tools/auto-related/supabase-adapter.mjs';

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

async function readRequestBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

async function materializeMovie(adapter, config, movieId) {
  const [evidenceRows, overrides, activeWeakPairs] = await Promise.all([
    adapter.fetchRecommendationEvidenceForMovie(movieId),
    adapter.fetchRecommendationOverridesForMovie(movieId),
    adapter.fetchActiveWeakPairs(movieId)
  ]);
  const ids = new Set([movieId]);
  for (const row of evidenceRows) {
    if (row.source_movie_id === movieId) ids.add(row.target_movie_id);
  }
  const movies = await adapter.fetchMovieMatchRows([...ids]);
  const relatedRows = scoreRelatedMovies({
    weakPairCheck: createWeakPairCheck(movies, activeWeakPairs),
    config,
    evidenceRows,
    overrides,
    sourceMovieId: movieId
  });
  const savedRelatedRows = await adapter.replaceRelatedRows(movieId, relatedRows);

  return {
    relatedRows,
    savedRelatedRows
  };
}

export async function onRequestPost(context) {
  const { env, request } = context;
  const supabaseUrl = getSupabaseBaseUrl(env);
  const anonKey = env.SUPABASE_ANON_KEY || '';
  const serviceRoleKey = getServiceRoleKey(env);
  const accessToken = getBearerToken(request);

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return jsonResponse(500, {
      message: 'Supabase server variables are not configured for admin auto-related overrides.',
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
  const body = await readRequestBody(request);
  const movieId = String(body?.movieId || '').trim();
  const relatedMovieId = String(body?.relatedMovieId || '').trim();
  const action = String(body?.action || '').trim();

  if (!movieId || !relatedMovieId) {
    return jsonResponse(400, {
      message: 'movieId and relatedMovieId are required.',
      ok: false
    });
  }

  if (movieId === relatedMovieId) {
    return jsonResponse(400, {
      message: 'A movie cannot override itself.',
      ok: false
    });
  }

  if (!['hide', 'include', 'remove'].includes(action)) {
    return jsonResponse(400, {
      message: 'action must be hide, include, or remove.',
      ok: false
    });
  }

  try {
    const config = readAutoRelatedConfig(env);
    const adapter = createSupabaseAutoRelatedAdapter(config);

    if (action === 'remove') {
      await adapter.deleteRecommendationOverride(movieId, relatedMovieId);
    } else {
      await adapter.upsertRecommendationOverride({
        action,
        created_by: authorization.userId,
        movie_id: movieId,
        related_movie_id: relatedMovieId
      });
    }

    const materialized = await materializeMovie(adapter, config, movieId);

    return jsonResponse(200, {
      ok: true,
      result: {
        action,
        movieId,
        relatedMovieId,
        relatedRows: materialized.relatedRows.length,
        savedRelatedRows: materialized.savedRelatedRows.length
      }
    });
  } catch (error) {
    console.error('Admin auto-related override failed:', error);

    return jsonResponse(500, {
      message: error.message || 'Auto-related override failed.',
      ok: false
    });
  }
}
