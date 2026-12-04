import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createAccountHeaderController } from '../account-header-controller.js';

function element() {
  const attrs = new Map();
  const classes = new Set();
  return {
    dataset: {}, style: {}, events: {}, hidden: false, disabled: false,
    classList: {
      remove: name => classes.delete(name), contains: name => classes.has(name),
      toggle(name, force = !classes.has(name)) {
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      }
    },
    setAttribute: (name, value) => attrs.set(name, value),
    getAttribute: name => attrs.get(name),
    removeAttribute: name => attrs.delete(name),
    addEventListener(type, handler) {
      assert(!this.events[type], 'Bind the menu event once');
      this.events[type] = handler;
    },
    prepend(child) { this.image = child; child.remove = () => { this.image = null; }; }
  };
}

const elements = new Map();
function get(id) {
  if (!elements.has(id)) elements.set(id, element());
  return elements.get(id);
}
globalThis.document = element();
document.getElementById = get;
document.createElement = element;
document.visibilityState = 'visible';
const timers = new Map();
let nextTimer = 0;
globalThis.setTimeout = (fn, delay) => {
  assert.equal(delay, 60000);
  const timer = ++nextTimer;
  timers.set(timer, () => {
    timers.delete(timer);
    return fn();
  });
  return nextTimer;
};
globalThis.clearTimeout = id => timers.delete(id);
const button = get('openAuthModalButton');
button.querySelector = () => get('svg');
const menu = get('authPopoverMenu');
const profile = get('profileSummaryButton');
const adminAction = get('databaseExportButton');
const adminLink = get('productionAdminSummaryButton');
adminAction.dataset.adminOnlyMenuItem = 'true';
adminLink.dataset.adminOnlyMenuItem = 'true';
let logins = 0;
let logouts = 0;
let exports = 0;
let picks = 0;
const refreshes = [];
let onRefresh = () => {};
let profileUrl = '/user/a';
get('letterboxdRatingsFileInput').click = () => { picks += 1; };
const controller = createAccountHeaderController({
  openLogin: () => { logins += 1; }, logout: () => { logouts += 1; },
  isSameCurrentPageUrl: href => href === '/user/a',
  restoreCurrentPageLink(link) { delete link.dataset.currentPageLink; },
  disableCurrentPageLink(link) { link.dataset.currentPageLink = 'true'; link.setAttribute('aria-current', 'page'); },
  links: { profileSummaryButton: () => profileUrl, productionAdminSummaryButton: () => '/production' },
  actions: { databaseExportButton: { run: () => { exports += 1; }, label: 'Export', busyLabel: 'Exporting' } },
  refreshUnread(options) {
    refreshes.push(options);
    return onRefresh(options);
  },
  getUnreadRefreshDelay: () => 60000,
  onImportPickerOpen() {}, onImportFileChange() {}, onImportPickerCancel() {}
});
const sync = state => controller.sync({ userId: null, isAdmin: false, showAddMovie: false, displayName: '', avatarUrl: '',
  unreadCount: 0, settingsOpen: false, ready: true, ...state });
get('authControls').classList.toggle('auth-controls-pending', true);
sync({ ready: false });
assert(get('authControls').classList.contains('auth-controls-pending'));
button.events.click();
assert.equal(logins, 1);
assert(profile.hidden);
assert.equal(timers.size, 0, 'Guests do not poll');
sync({ userId: 'a', isAdmin: true, displayName: '<Alice>', avatarUrl: 'https://fixture.test/a.jpg', unreadCount: 102 });
assert(!get('authControls').classList.contains('auth-controls-pending'));
assert.equal(get('displayNameText').textContent, '<Alice>');
assert.equal(button.image.getAttribute('src'), 'https://fixture.test/a.jpg');
assert.equal(get('notificationsMenuBadge').textContent, '99+');
assert.equal(timers.size, 1);
await timers.values().next().value();
assert.deepEqual(refreshes, [{ scheduled: true }]);
controller.syncBadge(103);
assert.equal(get('authNotificationBadge').title.endsWith('103'), true);
document.visibilityState = 'hidden';
document.events.visibilitychange();
assert.equal(timers.size, 0, 'Hidden tabs do not poll');
document.visibilityState = 'visible';
document.events.visibilitychange();
assert.equal(timers.size, 1);
assert.deepEqual(refreshes, [{ scheduled: true }, undefined]);
assert.equal(profile.getAttribute('aria-current'), 'page');
assert(!adminLink.hidden);
button.events.click();
assert(menu.classList.contains('is-open'));
profile.events.click({ ctrlKey: true });
assert(menu.classList.contains('is-open'));
document.events.click({ target: { closest: () => null } });
assert.equal(button.getAttribute('aria-expanded'), 'false');
adminAction.events.click();
assert.equal(exports, 1);
controller.setActionBusy('databaseExportButton', true);
adminAction.events.click();
assert.equal(exports, 1);
get('importLetterboxdRatingsButton').events.click();
assert.equal(picks, 1);

button.events.click();
profileUrl = '/user/b';
sync({ userId: 'b', displayName: 'Bob' });
assert(!menu.classList.contains('is-open'), 'Switching directly from admin to user closes the old menu');
assert(adminLink.hidden && adminAction.hidden);
assert.equal(adminLink.getAttribute('href'), undefined);
assert.equal(profile.getAttribute('href'), '/user/b');
assert.equal(profile.getAttribute('aria-current'), undefined);
assert.equal(button.image, null);
assert.equal(get('svg').style.display, '');
assert(get('notificationsMenuBadge').hidden);
get('logoutMenuButton').events.click();
assert.equal(logouts, 1);
sync();
assert(profile.hidden && get('authNotificationBadge').hidden);
assert.equal(get('displayNameText').textContent, '');
assert.equal(timers.size, 0, 'Logout stops polling');

// Exercise the real unread request and identity transition with interleaved responses.
const source = (await readFile(new URL('../app.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const bindings = [
  'setCurrentSessionUser', 'resetNotificationsUnreadCount', 'refreshNotificationsUnreadCount',
  'applyNotificationsUnreadChange', 'commitNotificationsUnreadChange', 'validNotificationsUnreadSnapshot',
  'readNotificationsUnreadSnapshot', 'applyNotificationsUnreadSnapshot', 'publishNotificationsUnreadSnapshot',
  'withNotificationBrowserLock'
]
  .map(name => source.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`))[0]).join('\n');
const pending = [];
const badges = [];
const broadcasts = [];
const stored = new Map();
let now = Date.now();
let lockQueue = Promise.resolve();
const locks = { request(_name, run) {
  const operation = lockQueue.then(run);
  lockQueue = operation.catch(() => {});
  return operation;
} };
function tab({ coordinated = false, onBadge = () => {} } = {}) {
  const ctx = vm.createContext({
    isCatalogPage: () => false,
    currentUser: null, currentUserRole: null, currentUserProfile: null, profileFollowActions: null, profileSettingsController: null,
    notificationsPageController: null, editorPageController: null,
    notificationsUnreadCount: 0, notificationsUnreadUserId: '', notificationsUnreadRefreshPromise: null,
    notificationsUnreadFetchedAt: 0, notificationsUnreadRequestedAt: 0, notificationsUnreadUpdatedAt: 0,
    areNotificationsUnavailable: false, NOTIFICATIONS_UNREAD_REFRESH_INTERVAL_MS: 60000,
    NOTIFICATIONS_UNREAD_SNAPSHOT_KEY: 'test-unread',
    Date: { now: () => now },
    navigator: coordinated ? { locks } : {},
    localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
    AbortController, setTimeout: () => 0, clearTimeout() {},
    notificationsUnreadChannel: { postMessage: change => broadcasts.push(change) },
    updateAdminStatus() {}, rebuildMovieRatingIndexes() {}, rebuildCurrentUserWatchlistIndex() {},
    syncAccountHeader: () => onBadge(ctx.notificationsUnreadCount),
    shouldUseAuthenticatedUi: () => Boolean(ctx.currentUser),
    accountHeaderController: { syncBadge: onBadge, rescheduleUnreadRefresh() {} },
    isNotificationsUnavailableError: () => true,
    supabaseClient: {
      from: () => ({ select: () => ({ eq: (_column, id) => ({
        is: () => ({ retry: () => ({ abortSignal: () => new Promise(resolve => pending.push({ id, resolve })) }) })
      }) }) })
    }
  });
  vm.runInContext(bindings, ctx);
  return ctx;
}
const drain = () => new Promise(resolve => setImmediate(resolve));
const ctx = tab({ onBadge: count => { badges.push(count); controller.syncBadge(count); } });
ctx.setCurrentSessionUser({ id: 'a' });
const old = ctx.refreshNotificationsUnreadCount();
await drain();
ctx.setCurrentSessionUser({ id: 'b' });
ctx.setCurrentSessionUser({ id: 'a' });
const current = ctx.refreshNotificationsUnreadCount();
await drain();
pending[0].resolve({ error: { message: 'stale missing table' } });
assert.equal(await old, 0);
assert.equal(ctx.areNotificationsUnavailable, false);
const deduplicated = ctx.refreshNotificationsUnreadCount();
assert.equal(pending.length, 2, 'Old completion cannot clear the new in-flight request');
pending[1].resolve({ count: 7, error: null });
assert.equal(await current, 7);
assert.equal(await deduplicated, 7);
const late = ctx.refreshNotificationsUnreadCount({ force: true });
await drain();
ctx.setCurrentSessionUser({ id: 'b' });
assert.equal(badges.at(-1), 0, 'Old count clears before loading the next viewer');
pending[2].resolve({ count: 12, error: null });
assert.equal(await late, 0);
assert.equal(badges.at(-1), 0, 'Old successful request cannot publish into the next viewer');
sync({ userId: 'b' });
assert(get('authNotificationBadge').hidden);
onRefresh = ctx.refreshNotificationsUnreadCount;
const tick = timers.values().next().value();
await drain();
assert.equal(pending[3].id, 'b');
pending[3].resolve({ count: 4, error: null });
await tick;
assert(!get('authNotificationBadge').hidden, 'A background count refresh reveals the badge without a page reload');
assert.equal(get('notificationsMenuBadge').textContent, '4');

ctx.applyNotificationsUnreadChange({ userId: 'a', all: true, confirmedAt: now });
ctx.applyNotificationsUnreadChange({ userId: 'b', all: 'true', confirmedAt: now });
ctx.applyNotificationsUnreadChange({ userId: 'b', all: false, confirmedAt: ctx.notificationsUnreadRequestedAt - 1 });
assert.equal(get('notificationsMenuBadge').textContent, '4', 'Ignore another viewer, invalid data and changes older than the last count read');
ctx.applyNotificationsUnreadChange({ userId: 'b', all: false, confirmedAt: ++now });
assert.equal(get('notificationsMenuBadge').textContent, '3');
assert.equal(broadcasts.length, 0, 'Receiving a message never sends it back');
const staleCount = ctx.refreshNotificationsUnreadCount({ force: true });
await drain();
await ctx.commitNotificationsUnreadChange('b', async () => ({ error: null }), { all: true });
assert(get('authNotificationBadge').hidden);
assert(get('notificationsMenuBadge').hidden);
assert.equal(broadcasts[0].userId, 'b');
assert.equal(broadcasts[0].all, true);
pending[4].resolve({ count: 3, error: null });
await staleCount;
assert.equal(await ctx.refreshNotificationsUnreadCount(), 0);
assert.equal(pending.length, 5, 'The stale response and the visibility check add no count read');
assert(get('authNotificationBadge').hidden);

const firstTab = tab({ coordinated: true });
const secondTab = tab({ coordinated: true });
firstTab.setCurrentSessionUser({ id: 'shared-viewer' });
secondTab.setCurrentSessionUser({ id: 'shared-viewer' });
const readsBefore = pending.length;
const firstRead = firstTab.refreshNotificationsUnreadCount();
const secondRead = secondTab.refreshNotificationsUnreadCount();
await drain();
assert.equal(pending.length, readsBefore + 1, 'Parallel startup holds a single count request');
pending.at(-1).resolve({ count: 8, error: null });
assert.deepEqual(await Promise.all([firstRead, secondRead]), [8, 8]);
assert.equal(pending.length, readsBefore + 1, 'The waiting tab uses the response from storage');
const beforeReadMark = broadcasts.at(-1);
await secondTab.commitNotificationsUnreadChange('shared-viewer', async () => ({ data: ['event'], error: null }));
firstTab.applyNotificationsUnreadSnapshot(broadcasts.at(-1));
firstTab.applyNotificationsUnreadSnapshot(beforeReadMark);
assert.equal(firstTab.notificationsUnreadCount, 7, 'A stale broadcast cannot undo the read action');
assert.equal(await secondTab.refreshNotificationsUnreadCount(), 7);
assert.equal(pending.length, readsBefore + 1, 'The read action and visibility check add no count request');
now += 60000;
const nextRead = secondTab.refreshNotificationsUnreadCount();
await drain();
assert.equal(pending.length, readsBefore + 2, 'The remaining tab checks the count at its shared deadline');
let didWrite = false;
const queuedWrite = secondTab.commitNotificationsUnreadChange('shared-viewer', async () => {
  didWrite = true;
  return { data: ['another-event'], error: null };
});
await drain();
assert.equal(didWrite, false, 'A read-state write is ordered after the in-flight count read');
pending.at(-1).resolve({ count: 9, error: null });
assert.equal(await nextRead, 9);
await queuedWrite;
assert.equal(secondTab.notificationsUnreadCount, 8);
assert.equal(pending.length, readsBefore + 2);
console.log('Account header smoke passed.');
