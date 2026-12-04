import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { onRequest } from '../functions/supabase/[[path]].js';
import { createPortableRuntime, writeResponseToNodeMessage } from '../server/runtime.js';
import * as letterboxdTools from '../letterboxd-import.js';

const env = { SUPABASE_URL: 'https://fixture.supabase.co', SUPABASE_ANON_KEY: 'public-fixture', SUPABASE_SERVICE_ROLE_KEY: 'must-not-be-forwarded' };
for (const name of ['index', 'movie', 'user', 'following', 'notifications', 'editor', 'name', 'directors', 'company', 'companies']) {
  const html = await readFile(new URL(`../${name}.html`, import.meta.url), 'utf8');
  assert.ok(!html.includes('cdn.jsdelivr.net'), 'Startup must not depend on the SDK CDN');
}
const routes = JSON.parse(await readFile(new URL('../_routes.json', import.meta.url), 'utf8'));
assert.ok(routes.include.includes('/supabase/*'), 'Cloudflare rollback must invoke the same transport handler');
const sdk = await readFile(new URL('../assets/vendor/supabase-2.119.0.js', import.meta.url));
assert.equal(createHash('sha256').update(sdk).digest('hex'), '71e670ca67ad5df7fe3d919f119f30267b44df80df27ac3ac63254a0ba2319df', 'Vendored SDK must match the pinned upstream distribution');
const sdkSandbox = vm.createContext({ console, URL, Headers, Request, Response, fetch, AbortController, AbortSignal, setTimeout, clearTimeout });
vm.runInContext(sdk.toString('utf8'), sdkSandbox);
assert.equal(typeof sdkSandbox.supabase.createClient, 'function', 'The local SDK must expose the same browser API');
const originalFetch = globalThis.fetch;
const forwarded = [];
globalThis.fetch = async (url, options) => {
  forwarded.push({ url: String(url), ...options });
  return new Response('[{"id":"fixture"}]', { status: 206, headers: {
    'Content-Type': 'application/json', 'Content-Range': '0-0/3', 'Set-Cookie': 'private=1', 'Access-Control-Allow-Origin': '*'
  } });
};
const request = (path, options) => new Request(`https://site.test/supabase${path}`, options);
try {
  const response = await onRequest({ env, request: request('/rest/v1/movies?select=id&limit=1', { headers: {
    apikey: env.SUPABASE_ANON_KEY, Authorization: 'Bearer user-fixture', Cookie: 'site-cookie=private', Range: '0-0', 'Accept-Profile': 'public'
  } }) });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get('Content-Range'), '0-0/3');
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  assert.equal(response.headers.get('Server-Timing'), null);
  assert.equal(forwarded[0].url, `${env.SUPABASE_URL}/rest/v1/movies?select=id&limit=1`);
  assert.equal(forwarded[0].headers.get('Authorization'), 'Bearer user-fixture');
  assert.equal(forwarded[0].headers.get('apikey'), env.SUPABASE_ANON_KEY);
  assert.equal(forwarded[0].headers.get('Cookie'), null);
  assert.equal(forwarded[0].headers.get('Range'), '0-0');
  assert.equal(forwarded[0].redirect, 'error', 'Never send credentials through upstream redirects');
  assert.ok(!JSON.stringify(forwarded).includes(env.SUPABASE_SERVICE_ROLE_KEY));

  const probeOptions = { headers: { apikey: env.SUPABASE_ANON_KEY, 'X-Horroreiro-Perf': '1' } };
  const posterProbe = await onRequest({ env, request: request('/rest/v1/movie_poster_images', probeOptions) });
  assert.match(posterProbe.headers.get('Server-Timing'), /^supabase_headers;dur=\d+$/);
  for (const path of [
    '/rest/v1/profiles?select=prefer_russian_posters&id=eq.fixture',
    '/rest/v1/rpc/get_profile_activity_preview?p_user_id=fixture',
    '/rest/v1/rpc/get_profile_activity_summary?p_user_id=fixture'
  ]) {
    const profileRead = await onRequest({ env, request: request(path, { headers: { apikey: env.SUPABASE_ANON_KEY } }) });
    assert.equal(profileRead.headers.get('Server-Timing'), null);
    const profileProbe = await onRequest({ env, request: request(path, probeOptions) });
    assert.match(profileProbe.headers.get('Server-Timing'), /^supabase_headers;dur=\d+$/);
    assert.equal(forwarded.at(-1).headers.get('X-Horroreiro-Perf'), null);
  }
  const startedAt = performance.now();
  const probe = await onRequest({ env, request: request('/rest/v1/movie_rating_stats', probeOptions) });
  assert.match(probe.headers.get('Server-Timing'), /^supabase_headers;dur=\d+$/);
  assert.equal(forwarded.at(-1).headers.get('X-Horroreiro-Perf'), null);
  let nodeHeaders;
  let nodeBody;
  await writeResponseToNodeMessage({
    writeHead: (_status, _statusText, headers) => { nodeHeaders = headers; },
    end: body => { nodeBody = body; }
  }, probe, { startedAt });
  assert.match(nodeHeaders['server-timing'], /^supabase_headers;dur=\d+, proxy_body;dur=\d+, proxy_total;dur=\d+, worker_age;dur=\d+$/);
  assert.equal(nodeBody.toString(), '[{"id":"fixture"}]');
  const other = await onRequest({ env, request: request('/rest/v1/movie_reviews', probeOptions) });
  assert.equal(other.headers.get('Server-Timing'), null);

  const catalogPath = '/rest/v1/rpc/get_catalog_page_snapshot?p_page=1';
  const publicOptions = { headers: { apikey: env.SUPABASE_ANON_KEY } };
  const fullPage = { movie_index: 'old', ratings: 'r1', reviews: 'v1', page: 1, total: 1, movies: [{ id: 'one' }], rating_stats: [] };
  let upstreamPage = fullPage;
  const catalogRequests = [];
  const generalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    catalogRequests.push({ url, auth: options.headers.get('authorization') });
    return Response.json(upstreamPage);
  };
  const catalog = async (path = catalogPath, options = publicOptions) => (await onRequest({ env, request: request(path, options) })).json();
  assert.deepEqual(await catalog(), fullPage);
  assert.equal(catalogRequests.at(-1).url.searchParams.get('p_movie_index'), null);
  upstreamPage = { movie_index: 'old', ratings: 'r1', reviews: 'v2', unchanged: true };
  assert.deepEqual(await catalog(), { ...fullPage, reviews: 'v2' });
  assert.equal(catalogRequests.at(-1).url.searchParams.get('p_movie_index'), 'old');
  assert.equal(catalogRequests.at(-1).url.searchParams.get('p_ratings'), 'r1');
  assert.deepEqual(await catalog(catalogPath + '&p_movie_index=old&p_ratings=r1'), upstreamPage);
  assert.deepEqual(await catalog(catalogPath, { headers: { ...publicOptions.headers, authorization: 'Bearer user' } }), upstreamPage);
  assert.equal(catalogRequests.at(-1).url.searchParams.get('p_movie_index'), null);
  upstreamPage = { ...fullPage, movie_index: 'new', movies: [{ id: 'one', title: 'Edited' }] };
  assert.deepEqual(await catalog(), upstreamPage);
  upstreamPage = { movie_index: 'new', ratings: 'r2', reviews: 'v2', page: 1, total: 1, rating_stats: [{ movie_id: 'one' }] };
  assert.equal((await catalog()).movies[0].title, 'Edited');
  assert.equal(catalogRequests.at(-1).url.searchParams.get('p_movie_index'), 'new');
  assert.equal(catalogRequests.length, 6);
  globalThis.fetch = generalFetch;

  const body = JSON.stringify({ movie_id: 'movie', rating: 8 });
  await onRequest({ env, request: request('/rest/v1/movie_ratings?on_conflict=movie_id%2Cuser_id', {
    method: 'POST', body, headers: { apikey: env.SUPABASE_ANON_KEY, Origin: 'https://site.test', 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates' }
  }) });
  assert.equal(new TextDecoder().decode(forwarded.at(-1).body), body);
  assert.equal(forwarded.at(-1).headers.get('Prefer'), 'resolution=merge-duplicates');
  const runtime = createPortableRuntime({ env });
  assert.equal((await runtime.handleRequest(request('/auth/v1/token?grant_type=refresh_token', {
    method: 'POST', body: '{"refresh_token":"fixture"}', headers: { apikey: env.SUPABASE_ANON_KEY }
  }))).status, 206, 'Portable route must reach the same bounded proxy');
  const count = forwarded.length;
  for (const path of ['/admin/users', '//evil.test/rest/v1/movies', '/storage/v1/object/private/file', '/rest/v2/movies']) {
    assert.equal((await onRequest({ env, request: request(path) })).status, 404);
  }
  assert.equal((await onRequest({ env, request: request('/rest/v1/movies', { headers: { Origin: 'https://evil.test', apikey: env.SUPABASE_ANON_KEY } }) })).status, 403);
  assert.equal((await onRequest({ env, request: request('/rest/v1/movies', { headers: { apikey: 'wrong-key' } }) })).status, 403);
  assert.equal((await onRequest({ env, request: request('/rest/v1/movies', { method: 'POST', body: 'x'.repeat(65537), headers: { apikey: env.SUPABASE_ANON_KEY } }) })).status, 413);
  assert.equal(forwarded.length, count, 'Rejected requests must never reach the upstream');
  globalThis.fetch = async () => { throw new TypeError('private upstream detail'); };
  const unavailable = await onRequest({ env, request: request('/rest/v1/movies', { headers: { apikey: env.SUPABASE_ANON_KEY } }) });
  assert.equal(unavailable.status, 502);
  assert.ok(!(await unavailable.text()).includes('private upstream detail'));
} finally {
  globalThis.fetch = originalFetch;
}

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const start = source.indexOf('function fetchSupabaseThroughSite(');
const end = source.indexOf('\n}', start) + 2;
assert.ok(start >= 0 && end > start);
const calls = [];
const sandbox = vm.createContext({ URL, Request, SUPABASE_URL: env.SUPABASE_URL,
  window: { location: { protocol: 'https:', origin: 'https://site.test' } },
  fetch: (...args) => { calls.push(args); return Promise.resolve(new Response('{}')); }
});
vm.runInContext(source.slice(start, end), sandbox);
const options = { method: 'POST', body: 'payload', headers: { Authorization: 'Bearer fixture' } };
await sandbox.fetchSupabaseThroughSite(`${env.SUPABASE_URL}/auth/v1/token?grant_type=password`, options);
assert.equal(String(calls.at(-1)[0]), 'https://site.test/supabase/auth/v1/token?grant_type=password');
assert.equal(calls.at(-1)[1], options, 'Preserve SDK methods, headers, signals and body');
for (const url of ['https://other.test/rest/v1/movies', `${env.SUPABASE_URL}/storage/v1/object/public/posters/a.jpg`]) {
  await sandbox.fetchSupabaseThroughSite(url, options);
  assert.equal(calls.at(-1)[0], url, 'Only the configured project REST/Auth traffic is rewritten');
}
sandbox.window.location.protocol = 'file:';
await sandbox.fetchSupabaseThroughSite(`${env.SUPABASE_URL}/rest/v1/movies`, options);
assert.equal(calls.at(-1)[0], `${env.SUPABASE_URL}/rest/v1/movies`, 'File preview retains direct requests');
sandbox.window.location.protocol = 'http:';
sandbox.window.location.hostname = 'localhost';
await sandbox.fetchSupabaseThroughSite(`${env.SUPABASE_URL}/rest/v1/movies`, options);
assert.equal(calls.at(-1)[0], `${env.SUPABASE_URL}/rest/v1/movies`, 'Local preview must work without server secrets/env');

// A valid bulk import must fit the bounded transport and survive a later failed batch.
const movies = Array.from({ length: 670 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  title: `Fixture ${index}`, letterboxd_url: `https://letterboxd.com/film/fixture-${index}/`
}));
const csv = ['Name,Letterboxd URI,Rating', ...movies.map(movie => `${movie.title},${movie.letterboxd_url},4`)].join('\n');
const saved = new Map();
const batchSizes = [];
let failBatch = 0;
let batchIndex = 0;
let uiSyncs = 0;
const importer = vm.createContext({
  Map, Set,
  ensureActiveSessionForWrite: () => ({ id: '10000000-0000-4000-8000-000000000000' }),
  loadLetterboxdImportTools: async () => letterboxdTools,
  fetchLetterboxdImportMatchMovies: async () => movies,
  fetchCurrentUserRatingsForMovieIds: async () => [...saved.values()],
  currentUserRatingsByMovieId: new Map(), reportLetterboxdRatingsImportProgress() {},
  throwIfSupabaseError: error => { if (error) throw error; },
  applyLetterboxdRatingsImportLocally: rows => rows.forEach(row => importer.currentUserRatingsByMovieId.set(row.movie_id, row.rating)),
  syncUiAfterLetterboxdRatingsImport: () => { uiSyncs += 1; },
  supabaseClient: { from: () => ({ upsert(rows, options) {
    assert.equal(options.ignoreDuplicates, true, 'Retries must never overwrite site ratings');
    return { select: async () => {
      const bytes = Buffer.byteLength(JSON.stringify(rows));
      batchSizes.push(bytes);
      if (bytes > 65536 || ++batchIndex === failBatch) return { error: new Error('Network fixture') };
      const added = rows.filter(row => !saved.has(row.movie_id));
      added.forEach(row => saved.set(row.movie_id, row));
      return { data: added };
    } };
  } }) }
});
vm.runInContext(source.match(/const LETTERBOXD_IMPORT_WRITE_BATCH_SIZE = \d+;/)[0], importer);
const importStart = source.lastIndexOf('\n', source.indexOf('function importLetterboxdRatingsFromCsvText(')) + 1;
vm.runInContext(source.slice(importStart, source.indexOf('\n}', importStart) + 2), importer);
let result = await importer.importLetterboxdRatingsFromCsvText(csv);
assert.equal(result.insertedCount, 670);
assert.ok(batchSizes.length > 1 && batchSizes.every(bytes => bytes <= 65536));
saved.clear();
importer.currentUserRatingsByMovieId.clear();
batchIndex = 0;
failBatch = 2;
const beforeUiSync = uiSyncs;
await assert.rejects(importer.importLetterboxdRatingsFromCsvText(csv));
assert.equal(saved.size, 200);
assert.equal(importer.currentUserRatingsByMovieId.size, 200, 'Confirmed earlier batches must update local state');
assert.equal(uiSyncs, beforeUiSync + 1, 'Partial success must reach the UI even when a later batch fails');
failBatch = 0;
result = await importer.importLetterboxdRatingsFromCsvText(csv);
assert.equal(result.insertedCount, 470, 'Retry skips the already committed batch');
assert.equal(saved.size, 670);
console.log('Supabase transport smoke passed: scoped routing, unchanged user privileges, no cookies/cache, body limit and cold client transport.');
