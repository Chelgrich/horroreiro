import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMovieEditorController } from '../movie-editor.js';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const slugFunctions = app.slice(app.indexOf('function transliterateForSlug('), app.indexOf('function isLocalDevRouteHost('));
const registry = new Map([['film-2024', 'first'], ['film-2024-2', 'second']]);
const buildSlug = Function('supabaseClient', 'throwIfSupabaseError', slugFunctions + '\nreturn buildUniqueMovieSlug;')({
  from(table) {
    assert.equal(table, 'movie_slug_history');
    return this;
  },
  select(field) {
    assert.equal(field, 'movie_id');
    return this;
  },
  eq(field, slug) {
    assert.equal(field, 'slug');
    return { limit: () => ({ data: registry.has(slug) ? [{ movie_id: registry.get(slug) }] : [] }) };
  }
}, error => { if (error) throw error; });
assert.equal(await buildSlug('Film', 2024, 'film-2025', 'first'), 'film-2024');
assert.equal(await buildSlug('Film', 2024, 'other', 'second'), 'film-2024-2');
assert.equal(await buildSlug('Film', 2024), 'film-2024-3');
assert.equal(await buildSlug('Film', 2026), 'film-2026');

const calls = [];
const elements = { titleInput: { value: 'Atomic fixture' } };
let fail = true;
const formAdapters = {
  parseLineOrCommaSeparatedValues: value => String(value).split(/[\n,]/).map(value => value.trim()).filter(Boolean),
  parseMultilineValues: value => String(value).split('\n').map(value => value.trim()).filter(Boolean),
  normalizeOptionalUrl: value => value || null,
  normalizeLetterboxdShortUrl: value => value || null,
  parseRuntimeMinutesFormValue: value => value ? Number(value) : null,
  getTextArrayFormValue: values => values.join('\n'),
  normalizeSearchText: value => String(value).trim().toLowerCase(),
  normalizeAdditionalGenreNames: value => String(value).split('\n').map(value => value.trim()).filter(Boolean),
  getOptionalTextArrayPayload: values => values.length ? values : null,
  areStringArraysEqual: (a, b) => JSON.stringify(a || []) === JSON.stringify(b || []),
  normalizeTextArrayField: value => Array.isArray(value) ? value : [],
  normalizeRuntimeMinutesValue: value => value ? Number(value) : null,
  normalizeManualSimilarMovieIds: values => [...new Set(values)],
  normalizeMoviePosterImageRows: rows => rows,
  withPendingRequestTimeout: promise => promise,
  throwIfSupabaseError: error => { if (error) throw error; }
};
const controller = createMovieEditorController({
  ...formAdapters,
  getElements: () => elements,
  supabaseClient: {
    from() { throw new Error('Movie saves must use one transactional RPC'); },
    async rpc(name, args) {
      calls.push({ name, args });
      if (fail) return { error: { message: 'Lost response' } };
      return { data: { id: args.p_movie_id, slug: 'atomic-fixture', removed_poster_urls: [] } };
    }
  }
});
const postSaveEvents = [];
const postSaveAdapters = {
  afterCommit: async () => { postSaveEvents.push('commit'); },
  markLocalDataMutation: () => { postSaveEvents.push('mutation'); },
  resetFormToCreateMode: () => { postSaveEvents.push('reset'); },
  closeMovieModal: () => { postSaveEvents.push('close'); }
};
const options = {
  ensureActiveSessionForWrite: () => ({ id: 'admin-fixture' }),
  buildUniqueMovieSlug: async () => 'atomic-fixture',
  buildClassificationDraft: () => ({ formats: [], tagsPerceived: [] }),
  normalizeManualSimilarMovieIds: formAdapters.normalizeManualSimilarMovieIds,
  getManualSimilarMovieIds: () => [], getMovieDirectorItems: () => [],
  getDirectorDisplayName: item => String(item || ''),
  ensureManualSimilarDataLoaded: async () => {},
  postSaveOptions: postSaveAdapters
};
await assert.rejects(controller.submitMovieCreate({ ...options, ensureActiveSessionForWrite: undefined }), /ensureActiveSessionForWrite/);
assert.equal(calls.length, 0, 'Missing session validation must stop before the movie RPC');
await assert.rejects(controller.submitMovieCreate(options));
fail = false;
const result = await controller.submitMovieCreate(options);
assert.equal(calls.length, 2);
assert.equal(calls[0].name, 'horroreiro_save_movie');
assert.equal(calls[0].args.p_movie_id, calls[1].args.p_movie_id, 'Ambiguous create retry keeps its ID');
assert.equal(result.insertedMovie.id, calls[0].args.p_movie_id);
assert.deepEqual(calls[0].args.p_relations.genres, []);
assert.deepEqual(calls[0].args.p_relations.posters, []);
assert.equal(calls[0].args.p_fields.second_poster_not_required, false);
assert.deepEqual(postSaveEvents, ['mutation', 'commit', 'reset', 'close']);

controller.resetMovieFormToCreateMode();
await controller.submitMovieCreate(options);
assert.notEqual(calls[2].args.p_movie_id, calls[0].args.p_movie_id, 'New form creates a new movie');

calls.length = 0;
const update = await controller.submitMovieUpdate({
  ...options,
  movieId: 'movie-fixture',
  existingMovie: { id: 'movie-fixture', title: 'Before', genres: [], countries: [] },
  posterImagesChanged: true
});
assert.equal(calls.length, 1);
assert.equal(calls[0].args.p_create, false);
assert.equal(calls[0].args.p_fields.title, 'Atomic fixture');
assert.deepEqual(calls[0].args.p_relations.posters, []);
assert.equal(update.updateSavePlan.hasAnyChanges, true);

elements.directorInput = { value: 'Fixture Director' };
for (const checked of [true, false]) {
  calls.length = 0;
  elements.secondPosterNotRequiredInput = { checked };
  await controller.submitMovieUpdate({
    ...options,
    movieId: 'movie-fixture',
    existingMovie: {
      id: 'movie-fixture', title: 'Atomic fixture', slug: 'atomic-fixture', poster_url: 'primary',
      director: 'Fixture Director', second_poster_not_required: !checked
    }
  });
  assert.deepEqual(calls[0].args.p_fields, { second_poster_not_required: checked });
  assert.deepEqual(calls[0].args.p_relations, {});
}
delete elements.directorInput;

calls.length = 0;
elements.countriesInput = { value: 'Japan\nCanada' };
elements.genresInput = { value: 'Thriller\nMystery' };
await controller.submitMovieUpdate({
  ...options,
  movieId: 'movie-fixture',
  existingMovie: {
    id: 'movie-fixture',
    title: 'Atomic fixture',
    movie_genres: [{ genres: { name: 'Mystery' } }, { genres: { name: 'Thriller' } }],
    movie_countries: [{ countries: { name: 'Canada' } }, { countries: { name: 'Japan' } }]
  }
});
assert.equal(calls.length, 1);
assert.deepEqual(calls[0].args.p_relations, { genres: ['Thriller', 'Mystery'], countries: ['Japan', 'Canada'] });
delete elements.countriesInput;
delete elements.genresInput;

// Refresh failures happen after commit; they must not be reported as a failed write.
const statuses = [];
const refresh = await controller.submitMovieCreate({
  ...options,
  setStatus: value => statuses.push(value),
  postSaveOptions: { ...postSaveAdapters, isCatalogPage: true, reloadCatalogData: async () => { throw new Error('offline'); } }
});
assert.ok(refresh.insertedMovie.id);
assert.ok(refresh.refreshError);
assert.ok(statuses.at(-1).includes('сохранён'));
console.log('Movie editor smoke passed: transactional writes, stable create retry, post-commit refresh failure.');

let rpcCount = 0;
let uploadCount = 0;
let resolveSave;
let timedOut = false;
const timedController = createMovieEditorController({
  ...formAdapters,
  getElements: () => elements,
  uploadPosterFile: async () => { uploadCount++; return 'https://fixture.invalid/upload'; },
  withPendingRequestTimeout: (promise, timeoutMs) => {
    if (timeoutMs === 15000 && !timedOut) {
      timedOut = true;
      return Promise.reject(new Error('Simulated timeout with request still running'));
    }
    return promise;
  },
  supabaseClient: {
    rpc(name, args) {
      rpcCount++;
      return new Promise(resolve => { resolveSave = () => resolve({ data: { id: args.p_movie_id } }); });
    }
  }
});
const file = { name: 'fixture.jpg' };
const timedOptions = { ...options, moviePosterImagesDraft: [{ type: 'pending', file }] };
await assert.rejects(timedController.submitMovieCreate(timedOptions), /Simulated timeout/);
resolveSave();
await timedController.submitMovieCreate(timedOptions);
assert.equal(rpcCount, 1, 'Retry must reuse the request still running after timeout');
assert.equal(uploadCount, 1, 'Retry must reuse the successfully uploaded File');
console.log('Movie editor timeout/upload retry smoke passed.');
