import { strict as assert } from 'node:assert';
import { onRequestGet as requestDiagnostics } from '../functions/admin/auto-related/diagnostics.js';
import { onRequestPost as requestSync } from '../functions/admin/auto-related/[movieId].js';

import { readAutoRelatedConfig } from './auto-related/config.mjs';
import { fetchJsonWithRetry } from './auto-related/http-client.mjs';
import { extractImdbId, extractTmdbMovieId } from './auto-related/ids.mjs';
import {
  buildEvidenceRowsFromMatches,
  buildMovieMatchIndex,
  getMatchIndexSummary,
  matchRecommendationCandidates
} from './auto-related/matching.mjs';
import { getProviderRecommendations } from './auto-related/providers.mjs';
import { createWeakPairCheck, mergeEvidenceRowsForScoring, scoreRelatedMovies } from './auto-related/scoring.mjs';
import { SupabaseAutoRelatedAdapter } from './auto-related/supabase-adapter.mjs';
import {
  formatAutoRelatedBatchSummary,
  getAutoRelatedCoverageReport,
  syncAutoRelatedMoviesBatch,
  syncOneAutoRelatedMovie
} from './auto-related/sync-runner.mjs';
import { TmdbRecommendationProvider } from './auto-related/tmdb-provider.mjs';
import { TraktRelatedProvider } from './auto-related/trakt-provider.mjs';

function createJsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return headers[String(name || '').toLowerCase()] || '';
      }
    },
    async text() {
      return JSON.stringify(body);
    }
  };
}

async function checkTmdbProvider() {
  const requestedUrls = [];
  const requestedHeaders = [];
  const config = readAutoRelatedConfig({
    TMDB_READ_ACCESS_TOKEN: 'test-tmdb-token',
    AUTO_RELATED_TMDB_PAGES: '2'
  });

  const provider = new TmdbRecommendationProvider(config, {
    async fetchJson(url, options) {
      requestedUrls.push(url);
      requestedHeaders.push(options.headers);

      return {
        total_pages: 2,
        results: [
          {
            id: requestedUrls.length === 1 ? 100 : 200,
            overview: 'must not leak',
            title: 'must not leak'
          }
        ]
      };
    }
  });

  const candidates = await provider.getRecommendations({
    id: 'source',
    tmdb_url: 'https://www.themoviedb.org/movie/12345-test'
  });

  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0], {
    externalIds: { tmdb: 100 },
    provider: 'tmdb_recommendations',
    rank: 1
  });
  assert.deepEqual(candidates[1], {
    externalIds: { tmdb: 200 },
    provider: 'tmdb_recommendations',
    rank: 2
  });
  assert.equal(requestedHeaders[0].Authorization, 'Bearer test-tmdb-token');
  assert(requestedUrls[0].includes('/movie/12345/recommendations'));
  assert(!JSON.stringify(candidates).includes('must not leak'));
}

async function checkTraktProvider() {
  const requestedUrls = [];
  const requestedHeaders = [];
  const config = readAutoRelatedConfig({
    TRAKT_API_KEY: 'test-trakt-key'
  });

  const provider = new TraktRelatedProvider(config, {
    async fetchJson(url, options) {
      requestedUrls.push(url);
      requestedHeaders.push(options.headers);

      if (url.includes('/search/tmdb/')) {
        return [{ movie: { ids: { trakt: 777, tmdb: 12345, imdb: 'tt1234567' } } }];
      }

      return [
        { ids: { trakt: 888, tmdb: 54321, imdb: 'tt7654321' }, title: 'must not leak' },
        { ids: { trakt: 999 }, overview: 'must not leak' }
      ];
    }
  });

  const candidates = await provider.getRecommendations({
    tmdb_url: 'https://www.themoviedb.org/movie/12345-test'
  });

  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates[0], {
    externalIds: { tmdb: 54321, imdb: 'tt7654321', trakt: 888 },
    provider: 'trakt_related',
    rank: 1
  });
  assert.deepEqual(candidates[1], {
    externalIds: { trakt: 999 },
    provider: 'trakt_related',
    rank: 2
  });
  assert.equal(requestedHeaders[0]['trakt-api-key'], 'test-trakt-key');
  assert.equal(requestedHeaders[0]['trakt-api-version'], '2');
  assert(requestedUrls[0].includes('/search/tmdb/12345'));
  assert(requestedUrls[1].includes('/movies/777/related'));
  assert(!JSON.stringify(candidates).includes('must not leak'));
}

async function checkRetryAfter() {
  const calls = [];
  const sleeps = [];

  const payload = await fetchJsonWithRetry('https://provider.test/resource', {
    async fetchImpl(url) {
      calls.push(url);

      if (calls.length === 1) {
        return createJsonResponse({ error: 'rate limited' }, {
          status: 429,
          headers: { 'retry-after': '2' }
        });
      }

      return createJsonResponse({ ok: true });
    },
    maxAttempts: 2,
    sleep: async delayMs => {
      sleeps.push(delayMs);
    },
    timeoutMs: 100
  });

  assert.deepEqual(payload, { ok: true });
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [2000]);
}

async function checkProviderAggregation() {
  const result = await getProviderRecommendations(
    { tmdb_id: 12345, trakt_id: 777 },
    [
      {
        name: 'ok_provider',
        async getRecommendations() {
          return [{ externalIds: { tmdb: 1 }, provider: 'ok_provider', rank: 1 }];
        }
      },
      {
        name: 'broken_provider',
        async getRecommendations() {
          throw Object.assign(new Error('temporary failure'), { status: 503 });
        }
      }
    ]
  );

  assert.equal(result.candidates.length, 1);
  assert.deepEqual(result.errors, [
    {
      provider: 'broken_provider',
      message: 'temporary failure',
      status: 503
    }
  ]);
}

function checkCandidateMatching() {
  const index = buildMovieMatchIndex(
    [
      {
        id: 'movie-a',
        imdb_url: 'https://www.imdb.com/title/tt1111111/',
        title: 'A',
        tmdb_url: 'https://www.themoviedb.org/movie/100-a'
      },
      {
        id: 'movie-b',
        imdb_url: 'https://www.imdb.com/title/tt2222222/',
        title: 'B',
        tmdb_url: 'https://www.themoviedb.org/movie/200-b'
      },
      {
        id: 'movie-c',
        imdb_url: 'https://www.imdb.com/title/tt3333333/',
        title: 'C',
        tmdb_url: 'https://www.themoviedb.org/movie/300-c'
      },
      {
        id: 'movie-d',
        imdb_url: 'https://www.imdb.com/title/tt3333333/',
        title: 'D',
        tmdb_url: 'https://www.themoviedb.org/movie/400-d'
      }
    ],
    [
      {
        movie_id: 'movie-b',
        tmdb_id: 818,
        trakt_id: 900
      }
    ]
  );

  assert.equal(index.byMovieId.get('movie-b').tmdb, 200, 'A corrected movie link takes precedence over the last synced TMDb ID');
  assert.equal(index.byTmdbId.has(818), false);

  assert.deepEqual(getMatchIndexSummary(index), {
    movies: 4,
    tmdbIds: 4,
    imdbIds: 2,
    traktIds: 1,
    ambiguousTmdbIds: 0,
    ambiguousImdbIds: 1,
    ambiguousTraktIds: 0
  });

  const result = matchRecommendationCandidates(
    [
      { externalIds: { tmdb: 200 }, provider: 'tmdb_recommendations', rank: 3 },
      { externalIds: { trakt: 900 }, provider: 'trakt_related', rank: 4 },
      { externalIds: { imdb: 'tt3333333' }, provider: 'trakt_related', rank: 5 },
      { externalIds: { tmdb: 100 }, provider: 'tmdb_recommendations', rank: 1 },
      { externalIds: { tmdb: 999999 }, provider: 'tmdb_recommendations', rank: 8 }
    ],
    index,
    { sourceMovieId: 'movie-a' }
  );

  assert.equal(result.matches.length, 2);
  assert.deepEqual(
    buildEvidenceRowsFromMatches('movie-a', result.matches),
    [
      {
        source_movie_id: 'movie-a',
        target_movie_id: 'movie-b',
        provider: 'tmdb_recommendations',
        provider_rank: 3
      },
      {
        source_movie_id: 'movie-a',
        target_movie_id: 'movie-b',
        provider: 'trakt_related',
        provider_rank: 4
      }
    ]
  );
  assert(result.unmatched.some(item => item.reason === 'ambiguous_external_id'));
  assert(result.unmatched.some(item => item.reason === 'self_match'));
  assert(result.unmatched.some(item => item.reason === 'not_in_catalog'));
}

async function checkSupabaseAdapter() {
  const requests = [];
  const config = readAutoRelatedConfig({
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
    SUPABASE_URL: 'https://example.supabase.co'
  });

  const adapter = new SupabaseAutoRelatedAdapter(config, {
    async fetchImpl(url, options) {
      requests.push({
        body: options.body || '',
        headers: options.headers || {},
        method: options.method || 'GET',
        url: url.toString()
      });

      const parsedUrl = new URL(url);

      if (parsedUrl.pathname.endsWith('/movies')) {
        const range = options.headers.Range;
        return createJsonResponse(range === '0-1'
          ? [{ id: 'movie-a' }, { id: 'movie-b' }]
          : []);
      }

      if (parsedUrl.pathname.endsWith('/movie_recommendation_sync_state')) {
        return createJsonResponse([{ movie_id: 'movie-a', tmdb_id: 100 }]);
      }

      if (parsedUrl.pathname.endsWith('/movie_recommendation_evidence')) {
        return createJsonResponse([
          {
            provider: 'tmdb_recommendations',
            provider_rank: 3,
            source_movie_id: 'movie-a',
            target_movie_id: 'movie-b'
          }
        ]);
      }

      if (parsedUrl.pathname.endsWith('/movie_related')) {
        return createJsonResponse([
          {
            confidence: 'normal',
            movie_id: 'movie-a',
            related_movie_id: 'movie-b'
          }
        ]);
      }

      if (parsedUrl.pathname.endsWith('/movie_recommendation_overrides')) {
        return createJsonResponse([{ action: 'hide', movie_id: 'movie-a', related_movie_id: 'movie-b' }]);
      }

      if (parsedUrl.pathname.endsWith('/rpc/replace_movie_recommendation_provider_evidence')) {
        return createJsonResponse([{ source_movie_id: 'movie-a', target_movie_id: 'movie-b' }]);
      }

      if (parsedUrl.pathname.endsWith('/rpc/replace_movie_related_rows')) {
        return createJsonResponse([{ movie_id: 'movie-a', related_movie_id: 'movie-b' }]);
      }

      return createJsonResponse([{ movie_id: 'movie-a' }]);
    }
  });

  adapter.pageSize = 2;

  const movies = await adapter.fetchMovieMatchRows();
  const syncStates = await adapter.fetchRecommendationSyncStates();
  const evidence = await adapter.fetchRecommendationEvidenceForMovie('movie-a');
  const allEvidence = await adapter.fetchAllRecommendationEvidenceRows();
  const related = await adapter.fetchAllRelatedRows();
  const overrides = await adapter.fetchRecommendationOverridesForMovie('movie-a');
  const allOverrides = await adapter.fetchAllRecommendationOverrides();
  await adapter.upsertRecommendationSyncState({
    movie_id: 'movie-a',
    tmdb_id: 100,
    trakt_matched_count: 2
  });
  await adapter.upsertRecommendationOverride({
    action: 'hide',
    created_by: 'admin-user',
    movie_id: 'movie-a',
    related_movie_id: 'movie-b'
  });
  await adapter.deleteRecommendationOverride('movie-a', 'movie-b');
  await adapter.replaceProviderEvidence('movie-a', 'tmdb_recommendations', [
    {
      provider_rank: 1,
      target_movie_id: 'movie-b'
    }
  ]);
  await adapter.replaceRelatedRows('movie-a', [
    {
      confidence: 'normal',
      position: 0,
      related_movie_id: 'movie-b',
      score: 0.05
    }
  ]);

  assert.equal(movies.length, 2);
  assert.equal(syncStates.length, 1);
  assert.equal(evidence.length, 1);
  assert.equal(allEvidence.length, 1);
  assert.equal(related.length, 1);
  assert.equal(overrides.length, 1);
  assert.equal(allOverrides.length, 1);
  assert(requests.every(request => request.headers.Authorization === 'Bearer service-role-key'));
  assert(requests.some(request => request.url.includes('select=id%2Cslug%2Ctitle')));
  assert(requests.some(request => request.url.includes('on_conflict=movie_id')));
  assert(requests.some(request =>
    request.url.includes('/rpc/replace_movie_recommendation_provider_evidence') &&
    JSON.parse(request.body).p_provider === 'tmdb_recommendations'
  ));
  assert(requests.some(request =>
    request.url.includes('/rpc/replace_movie_related_rows') &&
    JSON.parse(request.body).p_rows[0].confidence === 'normal'
  ));
  assert(requests.some(request =>
    request.url.includes('/movie_recommendation_overrides') &&
    request.url.includes('on_conflict=movie_id%2Crelated_movie_id') &&
    JSON.parse(request.body).action === 'hide'
  ));
  assert(requests.some(request =>
    request.url.includes('/movie_recommendation_overrides') &&
    request.method === 'DELETE'
  ));
}

function checkRelatedScoring() {
  const mergedEvidence = mergeEvidenceRowsForScoring(
    [
      {
        provider: 'tmdb_recommendations',
        provider_rank: 20,
        source_movie_id: 'source-movie',
        target_movie_id: 'old-target'
      },
      {
        provider: 'trakt_related',
        provider_rank: 2,
        source_movie_id: 'reverse-target',
        target_movie_id: 'source-movie'
      }
    ],
    [
      {
        provider: 'tmdb_recommendations',
        provider_rank: 1,
        source_movie_id: 'source-movie',
        target_movie_id: 'direct-target'
      },
      {
        provider: 'trakt_related',
        provider_rank: 4,
        source_movie_id: 'source-movie',
        target_movie_id: 'direct-target'
      }
    ],
    ['tmdb_recommendations', 'trakt_related']
  );
  const scored = scoreRelatedMovies({
    config: readAutoRelatedConfig({
      AUTO_RELATED_MAX_RELATED: '8',
      AUTO_RELATED_MIN_RELATED: '4'
    }),
    evidenceRows: mergedEvidence,
    sourceMovieId: 'source-movie'
  });

  assert.equal(mergedEvidence.some(row => row.target_movie_id === 'old-target'), false);
  assert.equal(scored[0].related_movie_id, 'direct-target');
  assert.equal(scored[0].confidence, 'strong');
  assert(!scored.some(row => row.related_movie_id === 'reverse-target'));

  const signal = (id, rank, provider = 'tmdb_recommendations') => ({
    source_movie_id: 'source', target_movie_id: id, provider, provider_rank: rank
  });
  const evidenceRows = [signal('keep', 13), signal('drop', 14), signal('combined', 20),
    signal('combined', 21, 'trakt_related')];
  const profile = (id, names = ['Триллер'], formats = []) => ({
    id, formats, tags_perceived: ['Нападение животных', 'Хоррор-выживание'],
    movie_genres: ['Ужасы', ...names].map(name => ({ genres: { name } }))
  });
  const weakPairCheck = createWeakPairCheck([
    profile('source'), profile('keep'), profile('drop'), profile('unrelated', []),
    profile('comedy', ['Комедия', 'Триллер']), profile('anthology', ['Триллер'], ['Антология']),
    { ...profile('one'), tags_perceived: ['Слэшер', 'Слэшер', 'Нападение животных'] },
    profile('found', [], ['Найденная плёнка']), profile('found2', [], ['Найденная плёнка'])
  ], [{ movie_id: 'source', related_movie_id: 'reviewed' }]);
  assert(weakPairCheck('found', 'found2'));
  for (const id of ['one', 'comedy', 'unrelated', 'anthology', 'unknown']) {
    assert.equal(weakPairCheck('source', id), false);
  }
  assert(weakPairCheck('source', 'reviewed'));
  assert(!weakPairCheck('reviewed', 'source'));
  assert.deepEqual(scoreRelatedMovies({ sourceMovieId: 'source', weakPairCheck,
    evidenceRows: [signal('one', 11), signal('reviewed', 14), signal('comedy', 12)] }), []);
  assert.deepEqual(scoreRelatedMovies({ sourceMovieId: 'source', weakPairCheck,
    evidenceRows: [signal('reviewed', 12)], overrides: [
      { movie_id: 'source', related_movie_id: 'reviewed', action: 'hide' },
      { movie_id: 'source', related_movie_id: 'one', action: 'include' }
    ] }).map(row => row.related_movie_id), ['one']);
  for (const minRelated of [1, 4]) {
    const result = scoreRelatedMovies({ sourceMovieId: 'source', evidenceRows, weakPairCheck, config: { minRelated } });
    assert.deepEqual(result.map(row => row.related_movie_id), ['combined', 'keep']);
    assert.deepEqual(result.map(row => row.position), [0, 1]);
  }
  const boundary = scoreRelatedMovies({
    sourceMovieId: 'source', config: { tmdbWeight: 0.9 }, evidenceRows: [signal('exact', 10)]
  });
  assert.equal(boundary[0].score, 0.03);

  const overridden = scoreRelatedMovies({
    config: readAutoRelatedConfig({
      AUTO_RELATED_MAX_RELATED: '8',
      AUTO_RELATED_MIN_RELATED: '4'
    }),
    evidenceRows: mergedEvidence,
    overrides: [
      {
        action: 'hide',
        movie_id: 'source-movie',
        related_movie_id: 'direct-target'
      },
      {
        action: 'include',
        movie_id: 'source-movie',
        related_movie_id: 'manual-target'
      }
    ],
    sourceMovieId: 'source-movie'
  });

  assert.equal(overridden[0].related_movie_id, 'manual-target');
  assert.equal(overridden[0].confidence, 'manual');
  assert.equal(overridden.some(row => row.related_movie_id === 'direct-target'), false);

  const clearedEvidence = mergeEvidenceRowsForScoring(
    [
      {
        provider: 'tmdb_recommendations',
        provider_rank: 1,
        source_movie_id: 'source-movie',
        target_movie_id: 'stale-target'
      }
    ],
    [],
    ['tmdb_recommendations'],
    { sourceMovieId: 'source-movie' }
  );

  assert.equal(clearedEvidence.length, 0);
}

async function checkSingleMovieSyncRunner() {
  const calls = [];
  const adapter = {
    async fetchMovieMatchRows() {
      return [
        {
          id: 'source-movie',
          imdb_url: 'https://www.imdb.com/title/tt1111111/',
          slug: 'source-slug',
          title: 'Source',
          tmdb_url: 'https://www.themoviedb.org/movie/100-source',
          year: 2026
        },
        {
          id: 'target-movie',
          imdb_url: 'https://www.imdb.com/title/tt2222222/',
          slug: 'target-slug',
          title: 'Target',
          tmdb_url: 'https://www.themoviedb.org/movie/200-target',
          year: 2026
        }
      ];
    },
    async fetchRecommendationSyncStates() {
      return [];
    },
    async fetchRecommendationEvidenceForMovie(movieId) {
      if (movieId === 'target-movie') {
        return [
          {
            provider: 'tmdb_recommendations',
            provider_rank: 1,
            source_movie_id: 'source-movie',
            target_movie_id: 'target-movie'
          },
          {
            provider: 'trakt_related',
            provider_rank: 1,
            source_movie_id: 'source-movie',
            target_movie_id: 'target-movie'
          }
        ];
      }

      return [
        {
          provider: 'tmdb_recommendations',
          provider_rank: 3,
          source_movie_id: 'reverse-source',
          target_movie_id: 'source-movie'
        }
      ];
    },
    async replaceProviderEvidence(sourceMovieId, provider, evidenceRows) {
      calls.push({
        evidenceRows,
        provider,
        sourceMovieId,
        type: 'replace'
      });
    },
    async upsertRecommendationSyncState(row) {
      calls.push({
        row,
        type: 'sync-state'
      });
    },
    async replaceRelatedRows(sourceMovieId, relatedRows) {
      calls.push({
        relatedRows,
        sourceMovieId,
        type: 'related'
      });
      return relatedRows;
    }
  };
  const providers = [
    {
      name: 'tmdb_recommendations',
      async getRecommendations() {
        return [
          { externalIds: { tmdb: 200 }, provider: 'tmdb_recommendations', rank: 1 },
          { externalIds: { tmdb: 999999 }, provider: 'tmdb_recommendations', rank: 2 }
        ];
      }
    },
    {
      name: 'trakt_related',
      async resolveTraktId() {
        return 777;
      },
      async getRecommendations(movie) {
        assert.equal(movie.trakt_id, 777);
        return [
          { externalIds: { imdb: 'tt2222222', trakt: 888 }, provider: 'trakt_related', rank: 1 }
        ];
      }
    }
  ];

  const dryRunResult = await syncOneAutoRelatedMovie({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'false' }),
    now: new Date('2026-10-01T00:00:00Z'),
    providers,
    slug: 'source-slug'
  });

  assert.equal(dryRunResult.dryRun, true);
  assert.equal(dryRunResult.evidenceRows.length, 2);
  assert(dryRunResult.relatedRows.length >= 1);
  assert.equal(dryRunResult.relatedWritten, false);
  assert.equal(dryRunResult.syncStateWritten, false);
  assert.equal(calls.length, 0);

  await assert.rejects(
    () => syncOneAutoRelatedMovie({
      adapter,
      config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'false' }),
      providers,
      slug: 'source-slug',
      write: true
    }),
    /AUTO_RELATED_MOVIES=true/
  );

  const writeResult = await syncOneAutoRelatedMovie({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'true' }),
    now: new Date('2026-10-01T00:00:00Z'),
    providers,
    slug: 'source-slug',
    write: true
  });

  assert.equal(writeResult.dryRun, false);
  assert.equal(writeResult.syncStatePatch.trakt_id, 777);
  assert.equal(calls.filter(call => call.type === 'replace').length, 2);
  assert.equal(calls.filter(call => call.type === 'related').length, 2);
  assert.equal(calls.find(call => call.provider === 'tmdb_recommendations').evidenceRows.length, 1);
  assert.equal(calls.find(call => call.provider === 'trakt_related').evidenceRows.length, 1);
  assert.equal(calls.find(call => call.type === 'related').relatedRows[0].related_movie_id, 'target-movie');
  assert.equal(calls.filter(call => call.type === 'related')[1].sourceMovieId, 'target-movie');
  assert.equal(calls.filter(call => call.type === 'related')[1].relatedRows[0].related_movie_id, 'source-movie');
  assert.equal(calls.find(call => call.type === 'sync-state').row.movie_id, 'source-movie');
  assert.equal(writeResult.touchedMaterializedRows.length, 1);

  calls.length = 0;
  const partialResult = await syncOneAutoRelatedMovie({
    adapter: {
      ...adapter,
      async fetchRecommendationEvidenceForMovie(movieId) {
        if (movieId !== 'source-movie') return adapter.fetchRecommendationEvidenceForMovie(movieId);
        return [{
          provider: 'trakt_related', provider_rank: 1,
          source_movie_id: movieId, target_movie_id: 'previous-trakt-target'
        }];
      }
    },
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'true' }),
    providers: [providers[0], {
      name: 'trakt_related',
      async getRecommendations() {
        throw Object.assign(new Error('Provider unavailable'), { status: 503 });
      }
    }],
    slug: 'source-slug',
    write: true
  });

  assert.deepEqual(partialResult.providers.map(provider => provider.status), ['success', 'error']);
  assert.equal(partialResult.providers[1].statusCode, 503);
  const replacementCalls = calls.filter(call => call.type === 'replace');
  assert.equal(replacementCalls.length, 1);
  assert.equal(replacementCalls[0].provider, 'tmdb_recommendations');
  assert.equal(replacementCalls[0].evidenceRows[0].target_movie_id, 'target-movie');
  assert.deepEqual(new Set(partialResult.savedRelatedRows.map(row => row.related_movie_id)),
    new Set(['target-movie', 'previous-trakt-target']));

  calls.length = 0;
  const providerCalls = [];
  let retryFails = false;
  const retryOptions = {
    adapter: {
      ...adapter,
      async fetchRecommendationSyncStates() {
        return [partialResult.syncStatePatch];
      },
      async fetchRecommendationEvidenceForMovie(movieId) {
        if (movieId !== 'source-movie') return adapter.fetchRecommendationEvidenceForMovie(movieId);
        return partialResult.evidenceRows;
      }
    },
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'true' }),
    providers: providers.map(provider => ({
      ...provider,
      async getRecommendations() {
        providerCalls.push(provider.name);
        if (retryFails) throw new Error('Provider still unavailable');
        return [];
      }
    })),
    retryFailedProviders: true,
    slug: 'source-slug',
    write: true
  };
  const retryResult = await syncOneAutoRelatedMovie(retryOptions);

  assert.deepEqual(providerCalls, ['trakt_related']);
  assert.equal(retryResult.retriedFailedProviders, true);
  assert.equal(retryResult.syncStatePatch.recommendations_last_error, null);
  assert.equal(retryResult.syncStatePatch.tmdb_last_success_at, undefined);
  assert.equal(retryResult.savedRelatedRows[0].related_movie_id, 'target-movie');
  assert.deepEqual(calls.filter(call => call.type === 'replace').map(call => call.provider), ['trakt_related']);

  calls.length = 0;
  providerCalls.length = 0;
  retryFails = true;
  const failedRetry = await syncOneAutoRelatedMovie(retryOptions);
  assert.deepEqual(providerCalls, ['trakt_related']);
  assert.equal(failedRetry.syncStatePatch.recommendations_last_success_at,
    partialResult.syncStatePatch.recommendations_last_success_at);
  assert.equal(failedRetry.syncStatePatch.recommendations_last_error, 'trakt_related: Provider still unavailable');
  assert.equal(failedRetry.relatedWritten, false);
  assert.deepEqual(calls.map(call => call.type), ['sync-state']);
}

async function checkBatchSyncRunner() {
  const calls = [];
  const adapter = {
    fetchMovieMatchRowsCalls: 0,
    async fetchMovieMatchRows() {
      this.fetchMovieMatchRowsCalls += 1;
      return [
        {
          id: 'movie-a',
          imdb_url: 'https://www.imdb.com/title/tt1111111/',
          slug: 'movie-a',
          title: 'Movie A',
          tmdb_url: 'https://www.themoviedb.org/movie/100-movie-a',
          year: 2025
        },
        {
          id: 'movie-b',
          imdb_url: 'https://www.imdb.com/title/tt2222222/',
          slug: 'movie-b',
          title: 'Movie B',
          tmdb_url: 'https://www.themoviedb.org/movie/200-movie-b',
          year: 2025
        },
        {
          id: 'movie-c',
          imdb_url: 'https://www.imdb.com/title/tt3333333/',
          slug: 'movie-c',
          title: 'Movie C',
          tmdb_url: 'https://www.themoviedb.org/movie/300-movie-c',
          year: 2026
        }
      ];
    },
    async fetchRecommendationSyncStates() {
      return [
        {
          movie_id: 'movie-b',
          recommendations_last_synced_at: '2026-01-01T00:00:00Z'
        },
        {
          movie_id: 'movie-c',
          recommendations_last_synced_at: '2026-10-01T00:00:00Z'
        }
      ];
    },
    async fetchRecommendationEvidenceForMovie() {
      return [];
    },
    async replaceProviderEvidence(sourceMovieId, provider, evidenceRows) {
      calls.push({
        evidenceRows,
        provider,
        sourceMovieId,
        type: 'replace'
      });
    },
    async upsertRecommendationSyncState(row) {
      calls.push({
        row,
        type: 'sync-state'
      });
    },
    async replaceRelatedRows(sourceMovieId, relatedRows) {
      calls.push({
        relatedRows,
        sourceMovieId,
        type: 'related'
      });
      return relatedRows;
    }
  };
  const providers = [
    {
      name: 'tmdb_recommendations',
      async getRecommendations(movie) {
        const targetTmdbId = Number(movie.tmdb_id) === 100 ? 200 : 100;
        return [
          { externalIds: { tmdb: targetTmdbId }, provider: 'tmdb_recommendations', rank: 1 }
        ];
      }
    }
  ];

  const dryRunResult = await syncAutoRelatedMoviesBatch({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'false' }),
    delayMs: 0,
    limit: 2,
    providers
  });

  assert.equal(dryRunResult.dryRun, true);
  assert.equal(dryRunResult.processed, 2);
  assert.equal(dryRunResult.results[0].result.sourceMovie.id, 'movie-a');
  assert.equal(dryRunResult.results[1].result.sourceMovie.id, 'movie-b');
  assert.equal(adapter.fetchMovieMatchRowsCalls, 1);
  assert.equal(calls.length, 0);

  const unsyncedOnlyResult = await syncAutoRelatedMoviesBatch({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'false' }),
    delayMs: 0,
    limit: 3,
    providers,
    unsyncedOnly: true
  });

  assert.equal(unsyncedOnlyResult.dryRun, true);
  assert.equal(unsyncedOnlyResult.processed, 1);
  assert.equal(unsyncedOnlyResult.unsyncedOnly, true);
  assert.equal(unsyncedOnlyResult.results[0].result.sourceMovie.id, 'movie-a');
  assert.equal(adapter.fetchMovieMatchRowsCalls, 2);
  assert.equal(calls.length, 0);

  const periodicRefreshResult = await syncAutoRelatedMoviesBatch({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'false' }),
    delayMs: 0,
    limit: 2,
    periodicRefresh: true,
    providers
  });

  assert.equal(periodicRefreshResult.dryRun, true);
  assert.equal(periodicRefreshResult.periodicRefresh, true);
  assert.equal(periodicRefreshResult.processed, 2);
  assert.equal(periodicRefreshResult.results[0].result.sourceMovie.id, 'movie-a');
  assert.equal(adapter.fetchMovieMatchRowsCalls, 3);
  assert.equal(calls.length, 0);

  const writeResult = await syncAutoRelatedMoviesBatch({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MOVIES: 'true' }),
    delayMs: 0,
    limit: 2,
    providers,
    write: true
  });
  const summary = formatAutoRelatedBatchSummary(writeResult);

  assert.equal(writeResult.dryRun, false);
  assert.equal(summary.periodicRefresh, false);
  assert.equal(summary.unsyncedOnly, false);
  assert.equal(summary.succeeded, 2);
  assert.equal(summary.failed, 0);
  assert.equal(calls.filter(call => call.type === 'related').length, 4);
  assert.equal(calls.filter(call => call.type === 'sync-state').length, 2);
}

async function checkCoverageReport() {
  const adapter = {
    async fetchMovieMatchRows() {
      return [
        {
          id: 'movie-a',
          imdb_url: 'https://www.imdb.com/title/tt1111111/',
          slug: 'movie-a',
          title: 'Movie A',
          tmdb_url: 'https://www.themoviedb.org/movie/100-movie-a',
          year: 2025
        },
        {
          id: 'movie-b',
          imdb_url: 'https://www.imdb.com/title/tt2222222/',
          slug: 'movie-b',
          title: 'Movie B',
          tmdb_url: 'https://www.themoviedb.org/movie/200-movie-b',
          year: 2025
        },
        {
          id: 'movie-c',
          imdb_url: 'https://www.imdb.com/title/tt3333333/',
          slug: 'movie-c',
          title: 'Movie C',
          tmdb_url: 'https://www.themoviedb.org/movie/300-movie-c',
          year: 2026
        }
      ];
    },
    async fetchRecommendationSyncStates() {
      return [
        {
          movie_id: 'movie-a',
          recommendations_last_success_at: '2026-10-01T00:00:00Z',
          recommendations_last_synced_at: '2026-10-01T00:00:00Z'
        },
        {
          movie_id: 'movie-b',
          recommendations_last_error: 'provider failed',
          recommendations_last_synced_at: '2026-10-01T00:00:00Z'
        }
      ];
    },
    async fetchAllRecommendationEvidenceRows() {
      return [
        {
          provider: 'tmdb_recommendations',
          provider_rank: 1,
          source_movie_id: 'movie-a',
          target_movie_id: 'movie-b'
        },
        {
          provider: 'trakt_related',
          provider_rank: 2,
          source_movie_id: 'movie-a',
          target_movie_id: 'movie-c'
        }
      ];
    },
    async fetchAllRelatedRows() {
      return [
        { confidence: 'normal', movie_id: 'movie-a', related_movie_id: 'movie-b' },
        { confidence: 'strong', movie_id: 'movie-a', related_movie_id: 'movie-c' },
        { confidence: 'fallback', movie_id: 'movie-b', related_movie_id: 'movie-a' }
      ];
    }
  };

  const report = await getAutoRelatedCoverageReport({
    adapter,
    config: readAutoRelatedConfig({ AUTO_RELATED_MAX_RELATED: '2' }),
    providers: []
  });

  assert.equal(report.movies, 3);
  assert.equal(report.moviesSynced, 2);
  assert.equal(report.moviesSyncedSuccessfully, 1);
  assert.equal(report.moviesNeverSynced, 1);
  assert.equal(report.failedSyncStates, 1);
  assert.deepEqual(report.relatedDistribution, {
    fourPlus: 0,
    maxed: 1,
    oneToThree: 2,
    zero: 1
  });
  assert.equal(report.evidenceRowsByProvider.tmdb_recommendations, 1);
  assert.equal(report.evidenceRowsByProvider.trakt_related, 1);
  assert.equal(report.relatedConfidenceCounts.normal, 1);
}

assert.equal(extractTmdbMovieId('https://www.themoviedb.org/movie/4692608-aaron-winsal'), 4692608);
assert.equal(extractImdbId('https://www.imdb.com/title/tt1234567/?ref_=fn'), 'tt1234567');

await checkTmdbProvider();
await checkTraktProvider();
await checkRetryAfter();
await checkProviderAggregation();
checkCandidateMatching();
await checkSupabaseAdapter();
checkRelatedScoring();
await checkSingleMovieSyncRunner();
await checkBatchSyncRunner();
await checkCoverageReport();

const originalFetch = globalThis.fetch;
const diagnosticReads = [];
const serverEnv = { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_ANON_KEY: 'anon-fixture', SUPABASE_SERVICE_ROLE_KEY: 'server-fixture' };
try {
  globalThis.fetch = async (url, opts) => {
    const path = new URL(url).pathname;
    diagnosticReads.push(path);
    if (path === '/auth/v1/user') return Response.json({ id: 'editor' });
    if (path === '/rest/v1/rpc/is_admin') return Response.json(true);
    assert.equal(path, '/rest/v1/rpc/get_auto_related_diagnostics');
    assert.equal(opts.headers.Authorization, 'Bearer server-fixture');
    return Response.json({
      movieRows: [{ id: 'a', title: 'A', related_count: 0 }, { id: 'b', title: 'B', related_count: 0 }],
      syncStateRows: [],
      overrideRows: [{ movie_id: 'a', related_movie_id: 'b', action: 'hide' }],
      weakPairs: [],
      evidenceRowsForReview: [{ source_movie_id: 'b', target_movie_id: 'a', provider: 'trakt_related', provider_rank: 2 }],
      summary: { movies: 2, relatedRows: 0, moviesSynced: 0 }
    });
  };
  const response = await requestDiagnostics({
    env: serverEnv,
    request: new Request('https://site.invalid/admin/auto-related/diagnostics', { headers: { Authorization: 'Bearer viewer-fixture' } })
  });
  assert.equal(response.status, 200);
  const { result } = await response.json();
  assert.equal(result.summary.moviesNeverSynced, 2);
  assert.deepEqual(result.hiddenPairs[0].evidence, { direct: [], reverse: [{ provider: 'trakt_related', rank: 2 }] });
  assert.deepEqual(diagnosticReads, ['/auth/v1/user', '/rest/v1/rpc/is_admin', '/rest/v1/rpc/get_auto_related_diagnostics']);

  diagnosticReads.length = 0;
  const unavailable = await requestSync({
    env: serverEnv,
    params: { movieId: 'a' },
    request: new Request('https://site.invalid/admin/auto-related/a', {
      method: 'POST', headers: { Authorization: 'Bearer viewer-fixture' }
    })
  });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).ok, false);
  assert.deepEqual(diagnosticReads, ['/auth/v1/user', '/rest/v1/rpc/is_admin']);
} finally {
  globalThis.fetch = originalFetch;
}

console.log('Auto-related provider smoke passed.');
