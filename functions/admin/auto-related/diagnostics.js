import { authorizeAdmin, adminAuthorizationMessage } from '../../_admin-authorization.js';
import { readAutoRelatedConfig } from '../../../tools/auto-related/config.mjs';
import { createSupabaseAutoRelatedAdapter } from '../../../tools/auto-related/supabase-adapter.mjs';

const JSON_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'Content-Type': 'application/json; charset=UTF-8'
};

const CAN_RUN_PROVIDER_SYNC = typeof process !== 'undefined' && Boolean(process.versions?.node);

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

function getMissingSupabaseServerVariableLabels({
  anonKey,
  serviceRoleKey,
  supabaseUrl
}) {
  const missingLabels = [];

  if (!supabaseUrl) {
    missingLabels.push('SUPABASE_URL');
  }

  if (!anonKey) {
    missingLabels.push('SUPABASE_ANON_KEY');
  }

  if (!serviceRoleKey) {
    missingLabels.push('SUPABASE_SERVICE_ROLE_KEY или SUPABASE_SERVICE_KEY');
  }

  return missingLabels;
}

function getBearerToken(request) {
  const authorization = request.headers.get('Authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);

  return match ? match[1].trim() : '';
}

function getMovieLabel(movie) {
  const title = String(movie?.title || movie?.original_title || 'Без названия').trim();
  const year = movie?.year ? ` (${movie.year})` : '';

  return `${title}${year}`;
}

function getMoviePath(movie) {
  const slug = String(movie?.slug || '').trim();

  return slug ? `/movie/${slug}` : `/movie.html?id=${encodeURIComponent(movie?.id || '')}`;
}

function getSyncStateTimestamp(syncState = {}) {
  const timestamps = [
    syncState.recommendations_last_success_at,
    syncState.recommendations_last_synced_at,
    syncState.tmdb_last_success_at,
    syncState.trakt_last_success_at
  ]
    .map(value => {
      const timestamp = Date.parse(value || '');
      return Number.isFinite(timestamp) ? timestamp : null;
    })
    .filter(value => value !== null);

  return timestamps.length ? Math.max(...timestamps) : 0;
}

function getNumberOrNull(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
}

function buildProviderSummary(syncState = {}, provider) {
  const normalizedProvider = String(provider || '').trim().toLowerCase();
  const prefix = normalizedProvider === 'trakt' ? 'trakt' : 'tmdb';
  const successAt = syncState?.[`${prefix}_last_success_at`] || null;
  const error = syncState?.[`${prefix}_last_error`] || '';
  const statusCode = getNumberOrNull(syncState?.[`${prefix}_last_status_code`]);
  const externalCount = getNumberOrNull(syncState?.[`${prefix}_external_count`]);
  const matchedCount = getNumberOrNull(syncState?.[`${prefix}_matched_count`]);

  return {
    error,
    externalCount,
    hasRun: Boolean(successAt || error || statusCode !== null || externalCount !== null || matchedCount !== null),
    matchedCount,
    provider: prefix,
    statusCode,
    successAt
  };
}

function getPairKey(sourceMovieId, targetMovieId) {
  return `${sourceMovieId}->${targetMovieId}`;
}

function formatEvidenceSummary(evidenceRows = [], sourceMovieId, targetMovieId) {
  const directRows = [];
  const reverseRows = [];

  evidenceRows.forEach(row => {
    const rowSourceId = String(row?.source_movie_id || '');
    const rowTargetId = String(row?.target_movie_id || '');

    if (rowSourceId === sourceMovieId && rowTargetId === targetMovieId) {
      directRows.push(row);
    } else if (rowSourceId === targetMovieId && rowTargetId === sourceMovieId) {
      reverseRows.push(row);
    }
  });

  const formatRows = rows => rows
    .slice()
    .sort((firstRow, secondRow) => (
      String(firstRow?.provider || '').localeCompare(String(secondRow?.provider || '')) ||
      Number(firstRow?.provider_rank || 0) - Number(secondRow?.provider_rank || 0)
    ))
    .map(row => ({
      provider: String(row?.provider || ''),
      rank: Number(row?.provider_rank || 0) || null
    }));

  return {
    direct: formatRows(directRows),
    reverse: formatRows(reverseRows)
  };
}

function buildMovieSummary(movie, relatedCount, syncState) {
  const timestamp = getSyncStateTimestamp(syncState);
  const lastSuccessTimestamp = Date.parse(syncState?.recommendations_last_success_at || '');
  const lastSyncedTimestamp = Date.parse(syncState?.recommendations_last_synced_at || '');

  return {
    id: movie.id,
    lastSuccessAt: Number.isFinite(lastSuccessTimestamp) ? new Date(lastSuccessTimestamp).toISOString() : null,
    lastSyncedAt: Number.isFinite(lastSyncedTimestamp) ? new Date(lastSyncedTimestamp).toISOString() : null,
    label: getMovieLabel(movie),
    path: getMoviePath(movie),
    providers: [
      buildProviderSummary(syncState, 'tmdb'),
      buildProviderSummary(syncState, 'trakt')
    ],
    relatedCount,
    syncError: syncState?.recommendations_last_error || '',
    synced: Boolean(timestamp),
    syncedAt: timestamp ? new Date(timestamp).toISOString() : null
  };
}

function buildDiagnosticsPayload({
  evidenceRowsForReview,
  movieRows,
  overrideRows,
  summary,
  syncStateRows,
  weakPairs
}) {
  const moviesById = new Map(movieRows.map(movie => [String(movie.id), movie]));
  const syncStateByMovieId = new Map(syncStateRows.map(row => [String(row.movie_id), row]));
  const overrideByDirectedPair = new Map(
    (overrideRows || [])
      .filter(row => row?.movie_id && row?.related_movie_id && row?.action)
      .map(row => [getPairKey(String(row.movie_id), String(row.related_movie_id)), row])
  );

  const lowCoverageMovies = movieRows
    .map(movie => buildMovieSummary(movie, movie.related_count, syncStateByMovieId.get(String(movie.id))))
    .filter(item => item.relatedCount < 4 || item.syncError)
    .sort((firstItem, secondItem) => (
      Number(Boolean(secondItem.syncError)) - Number(Boolean(firstItem.syncError)) ||
      firstItem.relatedCount - secondItem.relatedCount ||
      String(firstItem.label).localeCompare(String(secondItem.label), 'ru')
    ))
    .slice(0, 24);

  const diagnosticPairs = weakPairs
    .map(row => {
      const sourceMovieId = String(row.movie_id);
      const targetMovieId = String(row.related_movie_id);
      const sourceMovie = moviesById.get(sourceMovieId);
      const targetMovie = moviesById.get(targetMovieId);
      const override = overrideByDirectedPair.get(getPairKey(sourceMovieId, targetMovieId));

      return {
        confidence: row.confidence || '',
        evidence: formatEvidenceSummary(evidenceRowsForReview, sourceMovieId, targetMovieId),
        overrideAction: override?.action || '',
        position: Number(row.position || 0),
        score: Number(row.score || 0),
        source: {
          id: sourceMovieId,
          label: getMovieLabel(sourceMovie),
          path: getMoviePath(sourceMovie)
        },
        target: {
          id: targetMovieId,
          label: getMovieLabel(targetMovie),
          path: getMoviePath(targetMovie)
        }
      };
    });
  const hiddenPairs = (overrideRows || [])
    .filter(row => row?.action === 'hide')
    .filter(row => moviesById.has(String(row.movie_id)) && moviesById.has(String(row.related_movie_id)))
    .slice()
    .sort((firstRow, secondRow) => (
      getMovieLabel(moviesById.get(String(firstRow.movie_id))).localeCompare(
        getMovieLabel(moviesById.get(String(secondRow.movie_id))),
        'ru'
      ) ||
      getMovieLabel(moviesById.get(String(firstRow.related_movie_id))).localeCompare(
        getMovieLabel(moviesById.get(String(secondRow.related_movie_id))),
        'ru'
      )
    ))
    .slice(0, 24)
    .map(row => {
      const sourceMovieId = String(row.movie_id);
      const targetMovieId = String(row.related_movie_id);
      const sourceMovie = moviesById.get(sourceMovieId);
      const targetMovie = moviesById.get(targetMovieId);

      return {
        confidence: 'hidden',
        evidence: formatEvidenceSummary(evidenceRowsForReview, sourceMovieId, targetMovieId),
        overrideAction: 'hide',
        position: null,
        score: null,
        source: {
          id: sourceMovieId,
          label: getMovieLabel(sourceMovie),
          path: getMoviePath(sourceMovie)
        },
        target: {
          id: targetMovieId,
          label: getMovieLabel(targetMovie),
          path: getMoviePath(targetMovie)
        }
      };
    });

  return {
    capabilities: {
      canRunProviderSync: CAN_RUN_PROVIDER_SYNC
    },
    diagnosticPairs,
    hiddenPairs,
    lowCoverageMovies,
    summary: {
      ...summary,
      averageRelatedCount: summary.movies ? summary.relatedRows / summary.movies : 0,
      moviesNeverSynced: Math.max(0, summary.movies - summary.moviesSynced)
    },
    updatedAt: new Date().toISOString()
  };
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const supabaseUrl = getSupabaseBaseUrl(env);
  const anonKey = env.SUPABASE_ANON_KEY || '';
  const serviceRoleKey = getServiceRoleKey(env);
  const accessToken = getBearerToken(request);

  const missingSupabaseServerVariables = getMissingSupabaseServerVariableLabels({
    anonKey,
    serviceRoleKey,
    supabaseUrl
  });

  if (missingSupabaseServerVariables.length) {
    return jsonResponse(500, {
      message: `Не настроены серверные переменные Supabase для диагностики автопохожих: ${missingSupabaseServerVariables.join(', ')}.`,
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
  try {
    const config = readAutoRelatedConfig(env);
    const adapter = createSupabaseAutoRelatedAdapter(config);
    const diagnostics = await adapter.request('rpc/get_auto_related_diagnostics');
    return jsonResponse(200, {
      ok: true,
      result: buildDiagnosticsPayload(diagnostics)
    });
  } catch (error) {
    console.error('Admin auto-related diagnostics failed:', error);

    return jsonResponse(500, {
      message: error.message || 'Auto-related diagnostics failed.',
      ok: false
    });
  }
}
