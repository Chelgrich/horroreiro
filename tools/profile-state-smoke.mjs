import assert from 'node:assert/strict';
import { createProfileDataActions } from '../profile-data-actions.js';
import { createProfileFollowActions } from '../profile-follow-actions.js';
import { createFollowingPageController } from '../following-page.js';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const queries = [];
let result = { data: [], error: null };
const client = { from(table) {
  const query = { table };
  queries.push(query);
  const chain = {
    select: columns => { query.columns = columns; return chain; },
    eq: (key, value) => { query[key] = value; return chain; },
    in: (key, value) => { query[key] = value; return chain; },
    order: () => chain,
    limit: count => { query.limit = count; return chain; },
    single: () => chain,
    maybeSingle: () => chain,
    insert: row => { query.insert = row; return chain; },
    delete: () => { query.delete = true; return chain; },
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject)
  };
  return chain;
} };
const throwIfSupabaseError = error => { if (error) throw error; };
const appSource = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const idBatchSize = appSource.match(/const SUPABASE_ID_QUERY_CHUNK_SIZE = \d+;/)[0];
const idBatches = appSource.match(/async function fetchSupabaseIdBatches\([\s\S]+?\n}/)[0];
const fetchSupabaseIdBatches = vm.runInThisContext(`(() => { ${idBatchSize} ${idBatches} return fetchSupabaseIdBatches; })()`);
const data = createProfileDataActions({ supabaseClient: client, throwIfSupabaseError,
  fetchSupabaseIdBatches, withAuthProfileRequestTimeout: promise => promise });
result = { data: [{ id: 'one', display_name: 'First', default_display_name: 'first' }], error: null };
assert.equal((await data.fetchPublicProfilesByIds(['one', 'one']))[0].display_name, 'First');
result = { data: null, error: Error('Must use the shared cache') };
assert.equal((await data.fetchPublicProfileByHandle('first')).id, 'one');
data.cachePublicProfileRows([{ id: 'one', display_name: 'Updated' }]);
assert.equal((await data.fetchPublicProfilesByIds(['one']))[0].display_name, 'Updated');
assert.equal(queries.length, 1, 'Handle/id reads and settings patches share a module-owned cache');
assert.equal(await data.fetchPublicProfileByHandle('../bad'), null);
const downloaded = { id: 'early', default_display_name: 'early-profile', avatar_url: 'https://example.test/early.jpg' };
assert.deepEqual(await data.fetchPublicProfileByHandle('early-profile', Promise.resolve(downloaded)), downloaded);
assert.equal(queries.length, 1, 'A verified startup identity is reused by the public profile cache');
await assert.rejects(data.fetchPublicProfilesByIds(['two']), /shared cache/);
result = { data: [{ id: 'two', display_name: 'Second' }], error: null };
assert.deepEqual((await data.fetchPublicProfilesByIds(['two', 'one'])).map(row => row.id), ['two', 'one']);
const publicRead = deferred();
result = publicRead.promise;
const pendingPublicProfile = data.fetchPublicProfilesByIds(['race']);
await Promise.resolve();
data.cachePublicProfileRows([{ id: 'race', display_name: 'Just saved' }]);
publicRead.resolve({ data: [{ id: 'race', display_name: 'Old', default_display_name: 'second', avatar_url: 'https://example.test/avatar.jpg' }], error: null });
const updated = (await pendingPublicProfile)[0];
assert.equal(updated.display_name, 'Just saved', 'An older read must retain a confirmed identity patch');
assert.equal(updated.default_display_name, 'second', 'Reads still fill missing fields');
assert.equal((await data.fetchPublicProfileByHandle('second')).display_name, 'Just saved');
result = { data: null, error: Error('offline') };
await assert.rejects(data.fetchPublicProfileByHandle('missing'), /offline/);
result = { data: { id: 'three', default_display_name: 'missing' }, error: null };
assert.equal((await data.fetchPublicProfileByHandle('missing')).id, 'three', 'Failed reads must allow retry');

let viewer = { id: 'alice' };
const follows = createProfileFollowActions({ supabaseClient: client, throwIfSupabaseError,
  fetchSupabaseIdBatches, getCurrentUser: () => viewer, isNotificationsUnavailableError: () => false });
const uncachedIds = Array.from({ length: 205 }, (_, index) => `uncached-${index}`);
result = { data: [], error: null };
await data.fetchPublicProfilesByIds(uncachedIds);
assert.deepEqual(queries.slice(-3).map(query => query.id.length), [100, 100, 5]);
await follows.fetchFollowNotificationPreferences({ followerId: 'alice', profileIds: uncachedIds });
assert.deepEqual(queries.slice(-3).map(query => query.following_id.length), [100, 100, 5]);
const pending = deferred();
result = pending.promise;
const oldRead = follows.fetchProfileFollowing({ followerId: 'alice', followingId: 'old' });
await Promise.resolve();
viewer = { id: 'bob' };
assert.equal(follows.getCurrentUserProfileFollowStatus('old'), null);
pending.resolve({ data: [{ following_id: 'old' }], error: null });
await oldRead;
assert.equal(follows.getCurrentUserProfileFollowStatus('old'), null, 'Old viewer reads cannot replace current membership');
result = { data: [{ following_id: 'friend' }], error: null };
assert.equal((await follows.fetchProfileFollowRows({ followerId: 'bob' })).length, 1);
assert.equal(queries.at(-1).columns, 'following_id, created_at');
const joinedFollow = { following_id: 'friend', profile: { id: 'friend' }, preference: { notify_ratings: false } };
result = { data: [joinedFollow], error: null };
const beforeJoinedRead = queries.length;
assert.deepEqual(await follows.fetchFollowingPageRows({ followerId: 'bob' }), [joinedFollow]);
assert.equal(queries.length, beforeJoinedRead + 1);
assert.equal(queries.at(-1).follower_id, 'bob');
assert.match(queries.at(-1).columns, /profile:profiles!user_profile_follows_following_id_fkey\(/);
assert.match(queries.at(-1).columns, /preference:user_follow_notification_preferences\(/);
assert.deepEqual(await follows.fetchFollowingPageRows({ followerId: 'alice' }), []);
assert.equal(queries.length, beforeJoinedRead + 1, 'A stale viewer must not request the joined follow list');
result = { data: null, error: { code: '42703' } };
assert.equal(await follows.fetchFollowingPageRows({ followerId: 'bob' }), null, 'Older schemas can use the separate reads');
result = { data: [{ following_id: 'friend' }], error: null };
assert.equal(follows.getCurrentUserProfileFollowStatus('friend'), null);
await follows.fetchProfileFollowing({ followerId: 'bob', followingId: 'friend' });
assert.deepEqual(queries.at(-1), { table: 'user_profile_follows', columns: 'following_id', follower_id: 'bob', following_id: 'friend', limit: 1 });
assert.equal(follows.getCurrentUserProfileFollowStatus('friend'), true);
result = { data: null, error: Error('offline') };
await assert.rejects(follows.fetchProfileFollowing({ followerId: 'bob', followingId: 'friend' }), /offline/);
assert.equal(follows.getCurrentUserProfileFollowStatus('friend'), true, 'An unsuccessful read preserves known membership');
result = { data: [], error: null };
await follows.fetchProfileFollowing({ followerId: 'bob', followingId: 'missing' });
assert.equal(follows.getCurrentUserProfileFollowStatus('missing'), false);
const late = deferred();
result = late.promise;
const staleRead = follows.fetchProfileFollowing({ followerId: 'bob', followingId: 'friend' });
await Promise.resolve();
result = { data: null, error: null };
assert.equal(await follows.setProfileFollowing({ followerId: 'bob', followingId: 'friend', isFollowing: false }), true);
late.resolve({ data: [{ following_id: 'friend' }], error: null });
await staleRead;
assert.equal(follows.getCurrentUserProfileFollowStatus('friend'), false, 'A pending read cannot undo a confirmed unfollow');
const beforeStaleWrite = queries.length;
assert.equal(await follows.setProfileFollowing({ followerId: 'alice', followingId: 'other', isFollowing: true }), false);
assert.equal(queries.length, beforeStaleWrite, 'A stale actor must not start a write');
const writing = deferred();
result = writing.promise;
const oldWrite = follows.setProfileFollowing({ followerId: 'bob', followingId: 'other', isFollowing: true });
await Promise.resolve();
viewer = { id: 'carol' };
writing.resolve({ data: null, error: null });
assert.equal(await oldWrite, false);
assert.equal(follows.getCurrentUserProfileFollowStatus('other'), null);
result = { data: null, error: Error('offline') };
await assert.rejects(follows.setProfileFollowing({ followerId: 'carol', followingId: 'other', isFollowing: true }), /offline/);
assert.equal(follows.getCurrentUserProfileFollowStatus('other'), null);
result = { data: null, error: null };
assert.equal(await follows.setProfileFollowing({ followerId: 'carol', followingId: 'other', isFollowing: true }), true);
assert(follows.getCurrentUserProfileFollowStatus('other'));
viewer = null;
follows.resetCurrentUserFollows();
viewer = { id: 'carol' };
assert.equal(follows.getCurrentUserProfileFollowStatus('other'), null, 'Logout clears even a return to the same viewer');
// The page must not render a departed viewer's private follow/preferences result.
const previousDocument = globalThis.document;
globalThis.document = { title: '' };
try {
  const events = {};
  const page = { innerHTML: '', addEventListener: (type, handler) => { events[type] = handler; } };
  const pageRead = deferred();
  const sessionProfile = deferred();
  let pageReads = 0;
  let rows = pageRead.promise;
  let authHandler;
  const messages = [];
  const pageWrites = [];
  let actionsWait = null;
  const pageActions = {
    fetchFollowingPageRows: () => { pageReads += 1; return rows; },
    fetchProfileFollowRows: async () => [{ following_id: 'friend' }],
    fetchFollowNotificationPreferences: async () => ({ preferencesByProfileId: new Map(), arePreferencesAvailable: false }),
    setProfileFollowing: options => { pageWrites.push(options); return true; },
    updateFollowNotificationPreference: options => { pageWrites.push(options); return { ok: true }; }
  };
  viewer = { id: 'alice' };
  const controller = createFollowingPageController({ followingPage: page, getCurrentUser: () => viewer,
    shouldUseAuthenticatedUi: () => Boolean(viewer), hasWarmStartedPageDom: () => false,
    captureSession() { const user = viewer; return { isCurrent: () => viewer === user }; },
    restoreSession({ onViewerRestored }) { onViewerRestored(viewer); return sessionProfile.promise; },
    trackEmailConfirmedLoginIfNeeded() {},
    bindSharedAuthStateListener: handlers => { authHandler = handlers.onAfterAuthSync; },
    loadProfileFollowActions: () => actionsWait || pageActions,
    fetchPublicProfilesByIds: async ids => ids.map(id => ({ id, display_name: id })),
    escapeHtml: String, buildUserPageUrl: String, getUserPageAvatarLetter: () => 'A',
    getPublicProfileDisplayName: profile => profile.display_name, getPublicProfileAvatarUrl: () => '',
    getPublicProfileHandle: profile => profile.id, showAppMessage: message => { messages.push(message); },
    setNotificationsUnavailable() {}, openAuthModal() {}
  });
  const initializing = controller.initFollowingPage();
  await new Promise(setImmediate);
  assert.equal(pageReads, 1, 'The list is requested while the viewer profile is still pending');
  assert.equal(typeof authHandler, 'function', 'Auth changes must be observed during the first read');
  viewer = null;
  await authHandler();
  const gate = page.innerHTML;
  pageRead.resolve([{ following_id: 'alice-private-follow', profile: { id: 'alice-private-follow' } }]);
  sessionProfile.resolve();
  await initializing;
  assert.equal(page.innerHTML, gate, 'An old read must not replace the anonymous gate');
  assert.equal(pageReads, 1, 'Finishing profile setup must not request the list again');
  viewer = { id: 'bob' };
  rows = [];
  await controller.loadFollowingPage();
  const waiting = deferred();
  actionsWait = waiting.promise;
  events.click({ preventDefault() {}, target: { closest: selector => selector.includes('unfollow')
    ? { dataset: { followingPageUnfollowProfileId: 'friend' } } : null } });
  viewer = { id: 'carol' };
  waiting.resolve(pageActions);
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  assert.equal(pageWrites.length, 0, 'A lazy action must not switch its captured actor');
  assert.equal(messages.length, 0, 'A departed viewer must not publish success feedback');
  actionsWait = null;
  rows = null;
  await authHandler();
  assert(page.innerHTML.includes('following-page-warning-state'), 'Older schemas retain their unavailable-settings state');
  rows = [{ ...joinedFollow, profile: { id: 'friend', display_name: 'Friend' } }];
  await authHandler();
  assert(page.innerHTML.includes('data-following-page-unfollow-profile-id="friend"'));
  assert.match(page.innerHTML, /data-follow-notification-key="notify_ratings"\s*>/);
  assert.match(page.innerHTML, /data-follow-notification-key="notify_watchlist"\s+checked/);
  events.click({ preventDefault() {}, target: { closest: selector => selector.includes('unfollow')
    ? { dataset: { followingPageUnfollowProfileId: 'friend' } } : null } });
  await new Promise(setImmediate);
  assert.deepEqual(pageWrites.pop(), { followerId: 'carol', followingId: 'friend', isFollowing: false });
  assert.equal(messages.length, 1, 'Successful current-viewer unfollows retain feedback');
  const preferenceWait = deferred();
  pageActions.updateFollowNotificationPreference = options => { pageWrites.push(options); return preferenceWait.promise; };
  events.change({ target: { closest: () => ({ dataset: { followingId: 'friend', followNotificationKey: 'notify_reviews' }, checked: false }) } });
  await Promise.resolve();
  viewer = null;
  await authHandler();
  const loggedOutPage = page.innerHTML;
  preferenceWait.resolve({ ok: false, error: Error('Old request failed') });
  await new Promise(setImmediate);
  assert.equal(page.innerHTML, loggedOutPage);
  assert.equal(messages.length, 1, 'A departed viewer preference error must stay silent');
} finally {
  globalThis.document = previousDocument;
}
const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
const roleStart = app.indexOf('async function loadCurrentUserProfile(');
const roleRead = deferred();
const cachedRoles = [];
const roleContext = vm.createContext({ currentUser: { id: 'alice' }, currentUserRole: 'user', currentUserProfile: { display_name: 'Bob' },
  getAuthSessionController: () => ({ captureSession: () => ({ isCurrent: () => true }) }),
  loadProfileDataActions: async () => ({ fetchCurrentUserProfile: () => roleRead.promise,
    cachePublicProfileRows: profiles => cachedRoles.push(...profiles) }), updateAdminStatus() {}, console });
vm.runInContext(app.slice(roleStart, app.indexOf('\n}', roleStart) + 2), roleContext);
const loadingRole = roleContext.loadCurrentUserProfile();
await Promise.resolve();
roleContext.currentUser = { id: 'bob' };
roleRead.resolve({ role: 'admin', display_name: 'Alice' });
await loadingRole;
assert.equal(roleContext.currentUserRole, 'user');
assert.equal(roleContext.currentUserProfile.display_name, 'Bob');
assert.equal(cachedRoles.length, 0, 'The role bridge must not cache an old profile under a replacement viewer ID');
console.log('Profile state smoke passed.');
