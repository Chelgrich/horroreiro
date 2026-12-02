import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { bindEditorMfa, createEditorPageController } from '../editor-page.js';

globalThis.document = { title: '' };

const diagnostics = [];
let user = { id: 'editor' };
let pageWrites = 0;
const slot = { outerHTML: '' };
const editorPage = {
  set innerHTML(html) { this.html = html; pageWrites++; },
  querySelector(selector) {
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
  hasWarmStartedPageDom: () => false,
  escapeHtml: String,
  fetchAdminCompletenessMovieRows: async () => [],
  fetchAdminMoviePosterImageRows: async () => [],
  fetchAdminAutoRelatedDiagnostics: () => new Promise((resolve, reject) => diagnostics.push({ resolve, reject })),
  groupRowsByMovieId: () => new Map()
});

const firstLoad = controller.loadEditorPage();
await setImmediate();
assert.match(editorPage.html, /editor-page-summary-grid/, 'Pending diagnostics must not block the summary');
assert.match(editorPage.html, /data-editor-diagnostics-loading/);
assert(editorPage.html.indexOf('editor-page-issue-grid') < editorPage.html.indexOf('data-editor-diagnostics-loading'));
await firstLoad;

const refresh = controller.loadEditorPage();
await refresh;
const writesWithSummary = pageWrites;
diagnostics[0].resolve({});
await setImmediate();
assert.equal(slot.outerHTML, '', 'An older refresh must not replace current diagnostics');

diagnostics[1].reject(new Error('diagnostics unavailable'));
await setImmediate();
assert.match(slot.outerHTML, /diagnostics unavailable/);
assert.equal(pageWrites, writesWithSummary, 'Diagnostics must update their own block');

await controller.loadEditorPage();
diagnostics[2].resolve({});
await setImmediate();
assert.match(slot.outerHTML, /editor-page-auto-related-summary-grid/);

await controller.loadEditorPage();
user = null;
await controller.loadEditorPage();
diagnostics[3].reject(new Error('signed out'));
await setImmediate();
assert.match(editorPage.html, /data-editor-action="login"/);
assert.match(slot.outerHTML, /editor-page-auto-related-summary-grid/, 'Late diagnostics must be ignored after sign-out');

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
const sync = bindEditorMfa({
  mfa: {
    listFactors: async () => ({ data: { totp: [] } }),
    enroll: async () => ({ data: { id: 'factor', totp: { secret: 'fixture-secret' } } }),
    challengeAndVerify: async args => { calls.push(args); return { data: {} }; }
  },
  captureAuthSession: () => ({ isCurrent: () => allowed }),
  canManageMfa: () => allowed,
  withAuthRequestTimeout: promise => promise
});
sync();
assert.equal(element('editorMfa').hidden, false);
await element('editorMfaStart').events.click();
assert.equal(element('editorMfaSecret').textContent, 'fixture-secret');
element('editorMfaCode').value = '123456';
await element('editorMfaForm').events.submit({ preventDefault() {} });
assert.deepEqual(calls, [{ factorId: 'factor', code: '123456' }]);
assert.equal(element('editorMfaSecret').textContent, '');
await element('editorMfaStart').events.click();
allowed = false;
sync();
assert.equal(element('editorMfa').hidden, true);
assert.equal(element('editorMfaSecret').textContent, '');

console.log('Editor page smoke passed.');
