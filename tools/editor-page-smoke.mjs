import assert from 'node:assert/strict';
import { createAdminActionTools } from '../admin-actions.js';
import { setImmediate } from 'node:timers/promises';
import { bindEditorMfa, createEditorPageController, createEditorTotpQr } from '../editor-page.js';
import createQr from '../assets/vendor/qrcode-generator-2.0.4.js';

const { needsSecondPoster } = createAdminActionTools();
const onePoster = { poster_url: 'primary' };
assert.equal(needsSecondPoster(onePoster), true);
assert.equal(needsSecondPoster({ ...onePoster, second_poster_not_required: true }), false);
assert.equal(needsSecondPoster({ ...onePoster, second_poster_not_required: false }), true);
assert.equal(needsSecondPoster(onePoster, [{ image_url: 'primary' }]), true);
assert.equal(needsSecondPoster(onePoster, [{ image_url: 'other' }]), false);
assert.equal(needsSecondPoster({}), false);

globalThis.document = { title: '' };

const diagnostics = [];
const saves = [];
const edits = [];
const frames = [];
const paintTasks = [];
const syncMessages = [];
const syncResults = new Map([
  ['healthy', [{ provider: 'tmdb_recommendations', status: 'success' }, { provider: 'trakt_related', status: 'success' }]],
  ['partial', [{ provider: 'tmdb_recommendations', status: 'success' }, { provider: 'trakt_related', status: 'error', statusCode: 503 }]],
  ['failed', [{ provider: 'tmdb_recommendations', status: 'error' }, { provider: 'trakt_related', status: 'error' }]]
]);
globalThis.requestAnimationFrame = callback => frames.push(callback);
globalThis.window = { setTimeout: callback => paintTasks.push(callback) };
let user = { id: 'editor' };
let warmDom = false;
let movieRows = [];
let pageWrites = 0;
const slot = { outerHTML: '' };
const diagnosticsBlock = { open: false };
const diagnosticsToggle = { parentElement: diagnosticsBlock, addEventListener(_name, listener) { this.click = listener; } };
const editorPage = {
  contains: () => true,
  set innerHTML(html) {
    this.html = html;
    diagnosticsBlock.open = html.includes('data-editor-diagnostics open');
    pageWrites++;
  },
  querySelector(selector) {
    if (selector === '[data-editor-diagnostics]') return this.html?.includes('data-editor-diagnostics>') || diagnosticsBlock.open ? diagnosticsBlock : null;
    if (selector === '[data-editor-diagnostics] > summary') return this.querySelector('[data-editor-diagnostics]') ? diagnosticsToggle : null;
    if (selector === '[data-editor-diagnostics-content]') return null;
    assert.equal(selector, '[data-editor-diagnostics-loading]');
    return this.html.includes('data-editor-diagnostics-loading') ? slot : null;
  }
};
const controller = createEditorPageController({
  editorPage,
  getCurrentUser: () => user,
  getIsAdmin: () => Boolean(user),
  captureSession: () => {
    const viewer = user;
    return { isCurrent: () => user === viewer };
  },
  shouldUseAuthenticatedUi: () => Boolean(user),
  hasWarmStartedPageDom: () => warmDom,
  escapeHtml: String,
  fetchAdminCompletenessMovieRows: async () => movieRows,
  fetchAdminMoviePosterImageRows: async () => [],
  needsSecondPoster,
  fetchAdminAutoRelatedDiagnostics: () => new Promise((resolve, reject) => diagnostics.push({ resolve, reject })),
  saveAdminAutoRelatedOverride: request => new Promise((resolve, reject) => saves.push({ request, resolve, reject })),
  openMovieForEdit: id => new Promise(resolve => edits.push({ id, resolve })),
  syncAdminAutoRelatedMovie: async movieId => ({
    providers: movieId === 'retry' ? syncResults.get('partial').slice(1) : syncResults.get(movieId),
    retriedFailedProviders: movieId === 'retry'
  }),
  showAppMessage: (text, type) => syncMessages.push({ text, type }),
  groupRowsByMovieId: () => new Map()
});

const firstLoad = controller.loadEditorPage();
await setImmediate();
assert.match(editorPage.html, /editor-page-summary-grid/, 'Pending diagnostics must not block the summary');
assert.match(editorPage.html, /data-editor-diagnostics-loading/);
assert(editorPage.html.indexOf('editor-page-issue-grid') < editorPage.html.indexOf('data-editor-diagnostics-loading'));
await firstLoad;
assert.equal(diagnostics.length, 0, 'The diagnostics request waits until after the first summary frame');
frames.shift()();
assert.equal(diagnostics.length, 0, 'The frame callback must let the browser paint first');
paintTasks.shift()();
assert.equal(diagnostics.length, 1);

const refresh = controller.loadEditorPage();
await refresh;
diagnosticsToggle.click({ currentTarget: diagnosticsToggle });
diagnosticsBlock.open = true;
assert.equal(diagnostics.length, 2, 'Opening starts the request immediately');
frames.shift()();
paintTasks.shift()();
assert.equal(diagnostics.length, 2, 'An already opened block shares the background request');
const writesWithSummary = pageWrites;
diagnostics[0].resolve({});
await setImmediate();
assert.equal(slot.outerHTML, '', 'An older refresh must not replace current diagnostics');

diagnostics[1].reject(new Error('diagnostics unavailable'));
await setImmediate();
assert.match(slot.outerHTML, /diagnostics unavailable/);
assert.equal(pageWrites, writesWithSummary, 'Diagnostics must update their own block');

await controller.loadEditorPage();
assert.match(editorPage.html, /data-editor-diagnostics open/);
frames.shift()();
paintTasks.shift()();
diagnostics[2].resolve({});
await setImmediate();
assert.match(slot.outerHTML, /editor-page-auto-related-summary-grid/);

await controller.loadEditorPage();
frames.shift()();
paintTasks.shift()();
user = null;
await controller.loadEditorPage();
diagnostics[3].reject(new Error('signed out'));
await setImmediate();
assert.match(editorPage.html, /data-editor-action="login"/);
assert.match(slot.outerHTML, /editor-page-auto-related-summary-grid/, 'Late diagnostics must be ignored after sign-out');

user = { id: 'editor' };
await controller.loadEditorPage();
user = null;
frames.shift()();
paintTasks.shift()();
assert.equal(diagnostics.length, 4, 'Sign-out cancels diagnostics that were waiting to start');

user = { id: 'editor' };
warmDom = true;
diagnosticsBlock.open = false;
let finishMovies;
movieRows = new Promise(resolve => { finishMovies = resolve; });
const warmLoad = controller.loadEditorPage();
diagnosticsToggle.click({ currentTarget: diagnosticsToggle });
diagnosticsBlock.open = true;
assert.equal(diagnostics.length, 5, 'Opening a restored block starts diagnostics while the summary refreshes');
const pair = { source: { id: 'healthy' }, target: { id: 'partial' } };
const reverse = { source: pair.target, target: pair.source };
const review = { summary: { movies: 3 }, diagnosticPairs: [pair, reverse] };
diagnostics[4].resolve(review);
finishMovies([]);
await warmLoad;
await setImmediate();
assert.match(editorPage.html, /data-editor-diagnostics open/);
assert.match(slot.outerHTML, /0\/3/);

async function clickSync(dataset) {
  assert(controller.handleEditorPageClick({ target: { closest: () => ({ dataset }) }, preventDefault() {} }));
  await setImmediate();
  return syncMessages.pop();
}

const beforeReview = pageWrites;
assert.match(slot.outerHTML, /data-editor-action="edit-movie"\s+data-movie-id="healthy"/);
assert.match(slot.outerHTML, /data-editor-action="edit-movie"\s+data-movie-id="partial"/);
const pencil = {
  dataset: { editorAction: 'edit-movie', movieId: 'partial' },
  setAttribute() {}, removeAttribute() {}
};
const editEvent = { target: { closest: () => pencil }, preventDefault() {} };
assert(controller.handleEditorPageClick(editEvent));
controller.handleEditorPageClick(editEvent);
assert.equal(pencil.disabled, true);
assert.deepEqual(edits.map(edit => edit.id), ['partial']);
edits[0].resolve();
await setImmediate();
assert.equal(pencil.disabled, false);
assert.equal(controller.handleEditorPageClick({ target: { closest: () => null } }), false);
assert.equal(pageWrites, beforeReview);
const partialSync = await clickSync({ editorAction: 'auto-related-sync', movieId: 'partial' });
assert.equal(partialSync.type, 'info');
assert.match(partialSync.text, /частично/i);
assert.match(partialSync.text, /Trakt \(HTTP 503\)/);
assert.match(partialSync.text, /Рекомендации сохранены/);
assert.equal((await clickSync({ editorAction: 'auto-related-sync', movieId: 'healthy' })).type, 'success');
assert.equal((await clickSync({ editorAction: 'auto-related-sync', movieId: 'failed' })).type, 'error');
const failedRetry = await clickSync({ editorAction: 'auto-related-sync', movieId: 'retry' });
assert.equal(failedRetry.type, 'info');
assert.match(failedRetry.text, /Trakt \(HTTP 503\)/);

const beforeBatch = diagnostics.length;
const pairSync = await clickSync({ editorAction: 'auto-related-sync-pair', sourceMovieId: 'healthy', targetMovieId: 'partial' });
assert.equal(pairSync.type, 'info');
assert.match(pairSync.text, /1 из 2.*частично — 1.*ошибки — 0/i);

assert.equal(diagnostics.length, beforeBatch + 1);
const hideButton = { dataset: { editorAction: 'auto-related-override-hide', sourceMovieId: 'healthy', targetMovieId: 'partial' } };
const clickOverride = button => controller.handleEditorPageClick({ target: { closest: () => button }, preventDefault() {} });
clickOverride(hideButton);
clickOverride(hideButton);
assert.equal(saves.length, 1);
assert.equal(hideButton.disabled, true);
assert.equal(review.diagnosticPairs.length, 2);
saves[0].resolve();
await setImmediate();
assert.deepEqual(review.diagnosticPairs, [reverse]);
const hidden = { hiddenPairs: [pair] };
diagnostics.at(-1).resolve(hidden);
await setImmediate();
diagnostics.at(-2).resolve({ hiddenPairs: [] });
await setImmediate();
const undoButton = { dataset: { ...hideButton.dataset, editorAction: 'auto-related-override-remove' } };
clickOverride(undoButton);
assert.equal(saves[1].request.action, 'remove');
const logError = console.error;
try {
  console.error = () => {};
  saves[1].reject(new Error('save failed'));
  await setImmediate();
} finally {
  console.error = logError;
}
assert.equal(undoButton.disabled, false);
assert.equal(syncMessages.pop().type, 'error');
assert.deepEqual(hidden.hiddenPairs, [pair]);
clickOverride(undoButton);
saves[2].resolve();
await setImmediate();
assert.deepEqual(hidden.hiddenPairs, []);
assert.equal(pageWrites, beforeReview, 'Review actions must leave the page mounted');
assert.equal(diagnosticsBlock.open, true);

// A saved movie in a different tab or a restored history entry needs only a scoped read.
const events = {};
window.addEventListener = (name, handler) => { events[name] = handler; };
let stamps = '{}';
const requested = [];
const savedController = createEditorPageController({
  editorPage, getCurrentUser: () => user, getIsAdmin: () => Boolean(user),
  shouldUseAuthenticatedUi: () => Boolean(user), hasWarmStartedPageDom: () => true,
  captureSession: () => ({ isCurrent: () => Boolean(user) }), escapeHtml: String,
  restoreSession: async () => {}, trackEmailConfirmedLoginIfNeeded() {}, bindSharedAuthStateListener() {},
  dependencyStampsKey: 'stamps', readDependencyStamps: () => stamps,
  fetchAdminCompletenessMovieRows: async () => [], fetchAdminMoviePosterImageRows: async () => [],
  groupRowsByMovieId: () => new Map(),
  fetchAdminMovieCompleteness: id => new Promise(resolve => requested.push({ id, resolve })),
  showAppMessage: () => assert.fail('Outdated responses must be ignored')
});
await savedController.initEditorPage();
const initialWrites = pageWrites;
stamps = JSON.stringify({ 'movie:42': 'a:movie-save:42:x', 'profile-taste': 'a:movie-save:42:x' });
events.storage({ key: 'other', newValue: stamps });
assert.equal(requested.length, 0);
events.storage({ key: 'stamps', newValue: stamps });
events.pageshow({ persisted: true });
assert.deepEqual(requested.map(item => item.id), ['42']);
stamps = JSON.stringify({ 'movie:42': 'b:movie-update:42:y', 'movie:43': 'b:movie-save:43:z' });
events.pageshow({ persisted: true });
assert.deepEqual(requested.map(item => item.id), ['42', '42', '43']);
requested[0].resolve(null);
await setImmediate();
user = null;
requested[1].resolve(null);
requested[2].resolve(null);
await setImmediate();
assert.equal(pageWrites, initialWrites);
user = { id: 'editor' };

const elements = new Map();
function element(id) {
  if (!elements.has(id)) elements.set(id, { hidden: true, events: {}, focus() {},
    addEventListener(name, callback) { this.events[name] = callback; },
    removeAttribute(name) { delete this[name]; }, querySelector: () => element('submit') });
  return elements.get(id);
}
globalThis.document = { getElementById: element };
globalThis.window = element('window');
let allowed = true;
const calls = [];
const testSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const testUri = `otpauth://totp/Horroreiro:editor@example.invalid?secret=${testSecret}&issuer=Horroreiro&algorithm=SHA1&digits=6&period=30`;
const qrParts = [];
createEditorTotpQr({ uri: testUri.replace('period=30', 'period=45'), secret: testSecret }, () => ({
  addData: part => qrParts.push(part), make() {}, createSvgTag: () => '<svg/>'
}));
assert.equal(qrParts.join(''), `otpauth://totp/Horroreiro:Admin?secret=${testSecret}&issuer=Horroreiro&period=45`);
const sync = bindEditorMfa({
  mfa: {
    listFactors: async () => ({ data: { totp: [] } }),
    enroll: async ({ issuer, friendlyName }) => {
      assert.equal(issuer, 'Horroreiro', 'The QR payload must use an ASCII issuer');
      assert.match(friendlyName, /^Horroreiro [0-9a-f]{8}$/);
      return { data: { id: 'factor', totp: { secret: testSecret, uri: testUri, qr_code: 'data:image/svg+xml;utf-8,fixture' } } };
    },
    challengeAndVerify: async args => { calls.push(args); return { data: {} }; }
  },
  captureAuthSession: () => ({ isCurrent: () => allowed }),
  canManageMfa: () => allowed,
  loadQrEncoder: async () => ({ default: createQr }),
  withAuthRequestTimeout: promise => promise
});
sync();
assert.equal(element('editorMfa').hidden, false);
await element('editorMfaStart').events.click();
assert.equal(element('editorMfaSecret').textContent, testSecret);
assert.equal(element('editorMfaQr').hidden, false);
assert.match(element('editorMfaQr').src, /^data:image\/svg\+xml,%3Csvg/);
element('editorMfaCode').value = '123456';
await element('editorMfaForm').events.submit({ preventDefault() {} });
assert.deepEqual(calls, [{ factorId: 'factor', code: '123456' }]);
assert.equal(element('editorMfaSecret').textContent, '');
assert.equal(element('editorMfaQr').src, undefined);
await element('editorMfaStart').events.click();
allowed = false;
sync();
assert.equal(element('editorMfa').hidden, true);
assert.equal(element('editorMfaSecret').textContent, '');

console.log('Editor page smoke passed.');
