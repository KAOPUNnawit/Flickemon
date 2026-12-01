/**
 * Signing in on a computer with several Google accounts.
 * ──────────────────────────────────────────────────────
 * Flickémon is for a student's own computer, whose Chrome often holds more than
 * one Google account: a personal one beside a faculty one, or two faculty ones.
 * Sign-in used to be bound to the account Flick was signed in as, for shared
 * library PCs -- and on such a laptop it refused the account that held the
 * student's save, even from "Use a different Google account", and signed them
 * out again whenever Flick's account read differently.
 *
 * Now every sign-in opens Google's chooser and keeps whichever permitted
 * account the student picks. These run the real background/auth.js and service
 * worker against a fake chrome.identity, then the engine's half.
 */
import { createRequire } from 'node:module';
const ROOT = new URL('..', import.meta.url).pathname;
const require = createRequire(import.meta.url);

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

// ── The worker's world ──
const store = {}, session = {};
const area = (o) => ({
    async get(keys) { const out = {}; for (const k of [].concat(keys)) if (k in o) out[k] = o[k]; return out; },
    async set(v) { Object.assign(o, v); },
    async remove(keys) { for (const k of [].concat(keys)) delete o[k]; },
});
let listener = null;
const flows = [];            // every launchWebAuthFlow call: { interactive, params }
let google = () => ({ error: 'interaction_required' });   // decides each flow's answer
globalThis.chrome = {
    storage: { local: area(store), session: area(session) },
    runtime: { id: 'ext', lastError: null, onMessage: { addListener: fn => { listener = fn; } } },
    tabs: { onRemoved: { addListener() {} } },
    identity: {
        getRedirectURL: () => 'https://ext.chromiumapp.org/',
        launchWebAuthFlow(details, cb) {
            const params = new URL(details.url).searchParams;
            flows.push({ interactive: details.interactive, params, details });
            const answer = google({ interactive: details.interactive, params });
            if (answer.lastError) {
                chrome.runtime.lastError = { message: answer.lastError };
                cb(undefined);
                chrome.runtime.lastError = null;
                return;
            }
            const frag = new URLSearchParams({ state: params.get('state'), ...answer });
            cb('https://ext.chromiumapp.org/#' + frag.toString());
        },
    },
};
// signInWithIdp answers with whichever account Google "chose".
let googleAccount = 'alice@docchula.com';
globalThis.fetch = async (url) => {
    if (String(url).includes('accounts:signInWithIdp')) {
        return { ok: true, json: async () => ({ localId: 'uid-' + googleAccount.split('@')[0],
            email: googleAccount, idToken: 'id', refreshToken: 'r', expiresIn: '3600' }) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
};

const auth = await import(ROOT + 'background/auth.js');
await import(ROOT + 'background/service-worker.js');
const send = (msg) => new Promise(res => listener(msg, {}, res));
const reset = async () => { flows.length = 0; await auth.signOut(); for (const k of Object.keys(session)) delete session[k]; };

console.log('\n=== every sign-in opens the account chooser ===');
{
    await reset();
    googleAccount = 'alice@docchula.com';
    google = ({ interactive }) => (interactive ? { access_token: 'tok' } : { error: 'unexpected' });
    const res = await send({ type: 'AUTH_SIGN_IN' });
    check('signed in', res.ok === true && res.email === 'alice@docchula.com', JSON.stringify(res));
    check('through one window', flows.length === 1 && flows[0].interactive === true,
        JSON.stringify(flows.map(f => f.interactive)));
    check('showing Google\'s chooser', flows[0].params.get('prompt') === 'select_account',
        flows[0].params.get('prompt'));
    check('not aimed at any one account', !flows[0].params.has('login_hint'));
}

console.log('\n=== whichever permitted account is picked is the one signed in ===');
{
    await reset();
    googleAccount = 'bob@docchula.com';
    google = () => ({ access_token: 'tok' });
    const res = await send({ type: 'AUTH_SIGN_IN', requireEmail: 'alice@docchula.com' });
    check('bob is signed in, whatever account anything else names',
        res.ok === true && res.email === 'bob@docchula.com', JSON.stringify(res));
    const status = await send({ type: 'AUTH_STATUS' });
    check('and stays signed in', status.signedIn === true && status.email === 'bob@docchula.com',
        JSON.stringify(status));
    googleAccount = 'alice@docchula.com';
}

console.log('\n=== "Use a different Google account" asks for consent again ===');
{
    await reset();
    google = () => ({ access_token: 'tok' });
    await send({ type: 'AUTH_SIGN_IN', prompt: 'select_account consent' });
    check('one window, the chooser with consent', flows.length === 1 && flows[0].interactive
        && flows[0].params.get('prompt') === 'select_account consent');
}

console.log('\n=== an account outside the faculty is still refused, and nothing is kept ===');
{
    await reset();
    googleAccount = 'someone@gmail.com';
    google = () => ({ access_token: 'tok' });
    const res = await send({ type: 'AUTH_SIGN_IN' });
    check('refused', res.ok === false && /@docchula\.com/.test(res.error), JSON.stringify(res));
    check('and not signed in', (await send({ type: 'AUTH_STATUS' })).signedIn === false);
    googleAccount = 'alice@docchula.com';
}

console.log('\n=== closing the chooser signs nobody in ===');
{
    await reset();
    google = () => ({ lastError: 'The user did not approve access.' });
    const res = await send({ type: 'AUTH_SIGN_IN' });
    check('reported as a failure', res.ok === false && /did not approve/.test(res.error), JSON.stringify(res));
    check('and not signed in', (await send({ type: 'AUTH_STATUS' })).signedIn === false);
}

// ── The engine's half ──
console.log('\n=== the engine ===');
{
    globalThis.window = { addEventListener() {} };
    globalThis.document = { visibilityState: 'visible', addEventListener() {} };
    require(ROOT + 'content/flickemon-config.js');
    require(ROOT + 'content/flickemon-battle.js');
    require(ROOT + 'content/flickemon-engine.js');
    const e = globalThis.window.flickemonEngine;
    e.isLoaded = true;

    let sent = [];
    const answering = (account) => async (msg) => {
        sent.push(msg);
        if (msg.type === 'AUTH_SIGN_IN') return { ok: true, uid: 'u-' + account, email: account + '@docchula.com' };
        if (msg.type === 'CLOUD_PULL') return { signedIn: true, state: null };
        return { ok: true };
    };

    e.sendToWorker = answering('alice');
    const res = await e.signIn();
    const asked = sent.find(m => m.type === 'AUTH_SIGN_IN');
    check('signing in names no account for Google to insist on', asked && !('requireEmail' in asked),
        JSON.stringify(asked));
    check('and the save belongs to the account picked', res.uid === 'u-alice' && e.gameState.ownerUid === 'u-alice');

    // Two accounts on one computer: the second must not inherit the first's party.
    await e.chooseStarter(1);
    e.gameState.ownerUid = 'u-alice';
    e.sendToWorker = answering('bob');
    await e.switchAccount();
    check('switching to another account leaves the first one\'s party behind',
        e.gameState.ownerUid === 'u-bob' && !e.gameState.hasStarted, JSON.stringify({
            owner: e.gameState.ownerUid, started: e.gameState.hasStarted }));

    // Reloading or updating the extension leaves an open tab running its old
    // scripts with chrome.runtime's id gone, and every message failing. That
    // surfaced as a bare "Sign-in failed", with nothing to say why.
    const realId = globalThis.chrome.runtime.id;
    delete globalThis.chrome.runtime.id;
    let reached = false;
    e.sendToWorker = async () => { reached = true; return null; };
    let caught = null;
    try { await e.signIn(); } catch (err) { caught = err; }
    check('signing in on a cut-off page is refused with a reason',
        caught && caught.code === 'reload-page' && /Reload the page/.test(caught.message),
        caught && caught.message);
    check('before Google is even asked', reached === false);
    globalThis.chrome.runtime.id = realId;

    // The worker going quiet mid-sign-in, on a page still connected: it may
    // have finished and lost only the reply, so what it holds is asked for.
    e.gameState = e.createEmptyState();
    e.sendToWorker = async (msg) => {
        if (msg.type === 'AUTH_SIGN_IN') return null;
        if (msg.type === 'AUTH_STATUS') return { configured: true, signedIn: true, uid: 'u-alice', email: 'alice@docchula.com' };
        if (msg.type === 'CLOUD_PULL') return { signedIn: true, state: null };
        return { ok: true };
    };
    caught = null;
    let lost = null;
    try { lost = await e.signIn(); } catch (err) { caught = err; }
    check('a lost reply to a sign-in that did finish counts as signed in',
        !caught && lost && lost.uid === 'u-alice', caught ? caught.message : JSON.stringify(lost));

    e.sendToWorker = async (msg) => (msg.type === 'AUTH_STATUS' ? { configured: true, signedIn: false } : null);
    caught = null;
    try { await e.signIn(); } catch (err) { caught = err; }
    check('one that did not finish says the background service stopped, not just "failed"',
        caught && /background service/.test(caught.message) && caught.code !== 'reload-page',
        caught && caught.message);

    e.sendToWorker = async (msg) => (msg.type === 'AUTH_SIGN_IN'
        ? { ok: false, error: 'The user did not approve access.' } : null);
    caught = null;
    try { await e.signIn(); } catch (err) { caught = err; }
    check('a refusal keeps its own message', caught && caught.message === 'The user did not approve access.',
        caught && caught.message);

    const boot = require('fs').readFileSync(ROOT + 'content/content-script.js', 'utf8');
    check('opening a Flick page never signs anyone in or out by itself',
        !/trySilentSignIn|startFlickAccountGuard/.test(boot));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
