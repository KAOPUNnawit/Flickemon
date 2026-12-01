/**
 * Deleting a save, end to end: the extension's own background worker against
 * the real rules.
 * ────────────────────────────────────────────────────────────────────────────
 * test_rules.mjs runs firestore.rules against requests the Firebase SDK makes.
 * The extension makes none of those: background/firestore.js speaks Firestore's
 * REST API by hand -- a commit with update transforms for every push, a masked
 * read for every poll, a commit that replaces the whole document for a delete.
 * This sends THOSE requests, through the worker's own message handlers, to the
 * Firestore emulator with the real rules loaded, as an administrator, as their
 * second computer and as a student.
 *
 * It is also what test_delete_sync.js's model of the cloud has to agree with:
 * a delete leaves an empty save under a new run, the old run can no longer be
 * written, the new one can -- and the "wiped" mark is gone after the next push,
 * which is why the engine cannot lean on it.
 *
 * Talks only to the emulator on 127.0.0.1. Run with ./tests/rules.sh; skips
 * without it, like test_rules.mjs.
 */
import fs from 'node:fs';
import net from 'node:net';

const ROOT = new URL('..', import.meta.url).pathname;
const HOST = '127.0.0.1';
const PORT = Number((process.env.FIRESTORE_EMULATOR_HOST || '').split(':')[1] || 8080);

const reachable = () => new Promise(res => {
    const s = net.connect({ host: HOST, port: PORT });
    const done = ok => { s.destroy(); res(ok); };
    s.setTimeout(1500);
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
    s.on('timeout', () => done(false));
});

if (!await reachable()) {
    console.log('\n  SKIP  the Firestore emulator is not running on ' + HOST + ':' + PORT);
    console.log('        This runs the extension\'s own requests against firestore.rules.');
    console.log('        Run it with:  ./tests/rules.sh');
    console.log('SKIPPED');
    process.exit(0);
}

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

// ── The worker's world: chrome.storage, and the network pointed at the emulator ──

const store = {};
let listener = null;
globalThis.chrome = {
    storage: {
        local: {
            get: async keys => Object.fromEntries([].concat(keys || []).filter(k => k in store)
                .map(k => [k, JSON.parse(JSON.stringify(store[k]))])),
            set: async items => { for (const [k, v] of Object.entries(items)) store[k] = JSON.parse(JSON.stringify(v)); },
            remove: async keys => { for (const k of [].concat(keys)) delete store[k]; },
        },
    },
    runtime: { id: 'e2e-test', onMessage: { addListener: fn => { listener = fn; } } },
};
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => realFetch(String(url).replace('https://firestore.googleapis.com/',
                                                                `http://${HOST}:${PORT}/`), init);

const { FIREBASE_CONFIG } = await import(ROOT + 'background/firebase-config.js');
const { signOut } = await import(ROOT + 'background/auth.js');
await import(ROOT + 'background/service-worker.js');
const PROJECT = FIREBASE_CONFIG.projectId;

/** One message to the worker, answered as the content script would see it. */
const send = msg => new Promise(resolve => {
    const kept = listener(msg, {}, resolve);
    if (kept !== true) resolve(undefined);
});

/**
 * Signs the worker in as `uid`. The emulator accepts an unsigned token; the
 * claims are the ones the rules read.
 */
const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
async function as(uid, email = uid + '@docchula.com') {
    await signOut();                                   // drops auth.js's memo too
    const now = Math.floor(Date.now() / 1000);
    const idToken = b64({ alg: 'none', kid: 'fakekid', typ: 'JWT' }) + '.' + b64({
        iss: 'https://securetoken.google.com/' + PROJECT, aud: PROJECT, auth_time: now, iat: now,
        exp: now + 3600, sub: uid, user_id: uid, email, email_verified: true,
        firebase: { sign_in_provider: 'google.com', identities: {} },
    }) + '.';
    store.flickemon_auth_v1 = { idToken, uid, email, refreshToken: 'unused', expiresAt: Date.now() + 3600e3 };
}

/** Loads the real rules for the extension's own project id -- in the emulator only. */
const rules = fs.readFileSync(ROOT + 'firestore.rules', 'utf8');
const admin = { 'Content-Type': 'application/json', Authorization: 'Bearer owner' };
const base = `http://${HOST}:${PORT}`;
let res = await realFetch(`${base}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: 'PUT', headers: admin, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }),
});
if (!res.ok) throw new Error('Could not load the rules into the emulator: ' + res.status);
await realFetch(`${base}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE', headers: admin });
// admins/ is written from the console only; the emulator's owner token stands in.
res = await realFetch(`${base}/v1/projects/${PROJECT}/databases/(default)/documents/admins?documentId=uid_admin`, {
    method: 'POST', headers: admin, body: JSON.stringify({ fields: { granted: { booleanValue: true } } }),
});
if (!res.ok) throw new Error('Could not make the administrator: ' + res.status);

const game = (speciesId, money = 0) => ({
    schemaVersion: 2, hasStarted: true, activeInstanceId: 'p' + speciesId,
    party: [{ instanceId: 'p' + speciesId, speciesId, level: 30, totalExp: 30000 }],
    pokedex: [{ speciesId, seen: true, caught: true }], totalMinutesWatched: 600,
    shopWallet: money ? { devA: { earned: money, spent: 0 } } : {},
});

console.log('\n=== an administrator deletes their own save ===');
{
    await as('uid_admin');
    let r = await send({ type: 'CLOUD_PUSH', state: game(4, 120), slot: 1, generation: 'run-1' });
    check('the game is pushed as the extension pushes it', r && r.ok === true, JSON.stringify(r));
    r = await send({ type: 'AUTH_IS_ADMIN' });
    check('the server says this account is an administrator', r && r.isAdmin === true, JSON.stringify(r));

    r = await send({ type: 'CLOUD_WIPE_SLOT', slot: 1 });
    check('the delete is allowed -- wallet and all', r && r.ok === true && typeof r.generation === 'string',
        JSON.stringify(r));
    const wiped = r.generation;

    r = await send({ type: 'CLOUD_PULL', slot: 1 });
    check('what is left is an empty save under a new run, marked wiped',
        r && r.state === null && r.generation === wiped && r.wiped === true, JSON.stringify(r));

    // The admin's other computer, still holding the deleted game.
    r = await send({ type: 'CLOUD_PUSH', state: game(4, 120), slot: 1, generation: 'run-1' });
    check('a push of the deleted run is refused', r && r.ok === false && r.reason === 'rejected', JSON.stringify(r));
    r = await send({ type: 'CLOUD_PUSH', state: game(4, 120), slot: 1, generation: null });
    check('and so is one with no run at all, as a build from before slots sends',
        r && r.ok === false && r.reason === 'rejected', JSON.stringify(r));
    r = await send({ type: 'CLOUD_FLUSH_PENDING' });
    check('neither is parked to be retried', r && r.flushed === false, JSON.stringify(r));

    r = await send({ type: 'CLOUD_PULL', slot: 1 });
    check('the cloud still holds nothing', r && r.state === null, JSON.stringify(r));

    // Starting again in the new run.
    r = await send({ type: 'CLOUD_PUSH', state: game(1), slot: 1, generation: wiped });
    check('a new game in the new run is accepted', r && r.ok === true, JSON.stringify(r));
    r = await send({ type: 'CLOUD_PULL', slot: 1 });
    check('and once it is pushed, the slot no longer says it was wiped -- so nothing may rely on that',
        r && r.wiped === false && r.generation === wiped && r.state && r.state.party[0].speciesId === 1,
        JSON.stringify(r && { wiped: r.wiped, generation: r.generation }));
}

console.log('\n=== another slot, and the save screen ===');
{
    await as('uid_admin');
    let r = await send({ type: 'CLOUD_PUSH', state: game(150), slot: 3, generation: 'run-3' });
    check('slot 3 is pushed', r && r.ok === true, JSON.stringify(r));
    r = await send({ type: 'CLOUD_WIPE_SLOT', slot: 3 });
    check('and deleted', r && r.ok === true, JSON.stringify(r));
    const listed = await send({ type: 'CLOUD_SLOTS' });
    const three = listed && listed.slots && listed.slots.find(s => s.slot === 3);
    check('the save screen reads it as empty, under the new run',
        three && three.hasStarted === false && three.wiped === true && three.generation === r.generation,
        JSON.stringify(three));
    // Read by name: a listing of saves/{uid}/slots is refused by the rules,
    // which check a slot's number, and the whole screen used to fall back to
    // this device's own copies.
    const one = listed && listed.slots && listed.slots.find(s => s.slot === 1);
    const five = listed && listed.slots && listed.slots.find(s => s.slot === 5);
    check('with slot 1\'s game, and a slot never used as nothing at all',
        one && one.hasStarted === true && five && five.exists === false, JSON.stringify({ one, five }));
}

console.log('\n=== a student cannot delete ===');
{
    await as('uid_student');
    let r = await send({ type: 'CLOUD_PUSH', state: game(7), slot: 1, generation: 'mine' });
    check('a student pushes their own game', r && r.ok === true, JSON.stringify(r));
    r = await send({ type: 'CLOUD_WIPE_SLOT', slot: 1 });
    check('their delete is refused by the server', r && r.ok === false && r.reason === 'forbidden', JSON.stringify(r));
    r = await send({ type: 'CLOUD_PUSH', state: game(9), slot: 1, generation: 'a-new-run' });
    check('nor can they start over by writing a new run', r && r.ok === false && r.reason === 'rejected',
        JSON.stringify(r));
    r = await send({ type: 'CLOUD_PULL', slot: 1 });
    check('their game is untouched', r && r.state && r.state.party[0].speciesId === 7, JSON.stringify(r && r.generation));
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
