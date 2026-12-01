// The leaderboard screen, and the invitation right after the starter.
//
// Driven through a real DOM (linkedom): the questions are what a student sees
// and what reaches the worker when they press the buttons.
const ROOT = require('path').join(__dirname, '..') + '/';
const fs = require('fs');
const { parseHTML } = require('linkedom');

const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = window;
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-leaderboard.js');
const cfg = window.FlickemonConfig;
const Leaderboard = window.FlickemonLeaderboard;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);
const tick = () => new Promise(r => setTimeout(r, 0));

/** Just the parts of FlickemonUI the screen uses. */
function makeUi() {
    return {
        createModalOverlay(title) {
            const overlay = document.createElement('div');
            overlay.className = 'flickemon-modal-overlay';
            overlay.innerHTML = `<h2 class="flickemon-modal-title">${title}</h2>
                <button class="flickemon-modal-close">✕</button>
                <div class="flickemon-modal-content"></div>`;
            document.body.appendChild(overlay);
            return { overlay, body: overlay.querySelector('.flickemon-modal-content') };
        },
        closeModal(overlay) { overlay.remove(); },
        renderSignInNeeded(body, { title }) {
            body.innerHTML = `<p class="pvp-8bit">${title}</p><button class="signin-needed-btn"></button>`;
        },
    };
}

/** A signed-in student, a worker that records every call, and a board. */
function makeEngine({ signedIn = true, joined = false, username = '', board = [], taken = false } = {}) {
    const calls = [];
    const engine = {
        calls,
        state: { onLeaderboard: joined, username },
        async pvpMyCode() {
            return signedIn ? { signedIn: true, email: 'punnawit.wsr@docchula.com', uid: 'me-uid' } : { signedIn: false };
        },
        isOnLeaderboard() { return this.state.onLeaderboard; },
        getUsername() { return this.state.username; },
        async setUsername(raw) {
            calls.push(['setUsername', raw]);
            const check = cfg.validateUsername(raw);
            if (!check.ok) return { ok: false, reason: check.reason };
            if (taken) return { ok: false, reason: 'Somebody already has that name.' };
            this.state.username = check.name;
            return { ok: true, name: check.name };
        },
        async setOnLeaderboard(on, email) {
            calls.push(['setOnLeaderboard', on, email]);
            this.state.onLeaderboard = on;
            return { ok: true };
        },
        async publishBoardRow() { calls.push(['publishBoardRow']); return { ok: true }; },
        async friendBoardRead(day) { calls.push(['friendBoardRead', day]); return { ok: true, board }; },
        today() { return '2026-12-01'; },
        todayProgress() { return { exp: 1234, levels: 2 }; },
    };
    return engine;
}

const overlays = () => document.querySelectorAll('.flickemon-modal-overlay');
const text = () => (overlays()[0] ? overlays()[0].textContent.replace(/\s+/g, ' ') : '');
const $ = (sel) => document.querySelector(sel);
const reset = () => overlays().forEach(o => o.remove());

async function offerTests() {
    console.log('\n=== right after the starter ===');

    reset();
    let e = makeEngine();
    let b = new Leaderboard(e, makeUi());
    const shown = await b.offer('Bulbasaur');
    check('a signed-in new trainer is asked', shown === true && overlays().length === 1);
    check('the question is plain', /JOIN TODAY'S LEADERBOARD\?/.test(text()), text());
    check('it says what the board is', /Join once/.test(text()) && /Study a lecture/.test(text())
        && /More EXP today, higher on the board/.test(text()), text());
    check('and exactly what others see', /this name, today's EXP, levels gained and your streak/.test(text())
        && /Never your email or your study hours/.test(text()), text());
    check('the name is asked in the same place', Boolean($('.board-name-input')));
    check('with the fallback name shown', $('.board-name-input').getAttribute('placeholder') === 'pun…',
        $('.board-name-input').getAttribute('placeholder'));
    check('and a way to say no', Boolean($('.board-skip-btn')));

    $('.board-skip-btn').click();
    await tick();
    check('NOT NOW closes it', overlays().length === 0);
    check('and publishes nothing', e.calls.length === 0, JSON.stringify(e.calls));

    reset();
    e = makeEngine();
    b = new Leaderboard(e, makeUi());
    await b.offer('Bulbasaur');
    $('.board-join-btn').click();
    await tick(); await tick();
    check('joining with no name joins under the address fragment',
        JSON.stringify(e.calls) === JSON.stringify([['setOnLeaderboard', true, 'punnawit.wsr@docchula.com']]),
        JSON.stringify(e.calls));
    check('and says so', /YOU'RE ON THE BOARD/.test(text()) && /pun…/.test(text()), text());
    $('.board-done-btn').click();
    check('START STUDYING closes it', overlays().length === 0);

    reset();
    e = makeEngine();
    b = new Leaderboard(e, makeUi());
    await b.offer('Bulbasaur');
    $('.board-name-input').value = 'Nan_Studies';
    $('.board-join-btn').click();
    await tick(); await tick();
    check('a typed name is claimed before joining',
        e.calls[0][0] === 'setUsername' && e.calls[1][0] === 'setOnLeaderboard', JSON.stringify(e.calls));
    check('and the board shows it', /nan_studies/.test(text()), text());

    reset();
    e = makeEngine({ taken: true });
    b = new Leaderboard(e, makeUi());
    await b.offer('Bulbasaur');
    $('.board-name-input').value = 'nan_studies';
    $('.board-join-btn').click();
    await tick(); await tick();
    check('a taken name stops the join', e.calls.length === 1 && e.calls[0][0] === 'setUsername',
        JSON.stringify(e.calls));
    check('says why', /Somebody already has that name/.test($('.board-error').textContent)
        && $('.board-error').classList.contains('visible'));
    check('and the button works again', $('.board-join-btn').disabled === false);

    reset();
    e = makeEngine();
    b = new Leaderboard(e, makeUi());
    await b.offer();
    $('.board-name-input').value = 'x';
    $('.board-join-btn').click();
    await tick(); await tick();
    check('a name that breaks the rules is explained, not sent anywhere else',
        /At least 3 characters/.test($('.board-error').textContent)
        && !e.calls.some(c => c[0] === 'setOnLeaderboard'), JSON.stringify(e.calls));

    reset();
    e = makeEngine({ signedIn: false });
    b = new Leaderboard(e, makeUi());
    check('someone who skipped signing in is not asked', (await b.offer('Bulbasaur')) === false
        && overlays().length === 0);

    reset();
    e = makeEngine({ joined: true });
    b = new Leaderboard(e, makeUi());
    check('someone already on the board is not asked', (await b.offer('Bulbasaur')) === false
        && overlays().length === 0);
}

async function screenTests() {
    console.log('\n=== the leaderboard screen ===');

    const board = [
        { uid: 'a', label: 'ace', todayExp: 5000, levels: 3, streak: 4 },
        { uid: 'me-uid', label: 'nan_studies', todayExp: 1234, levels: 2, streak: 1 },
        { uid: 'c', label: '<img src=x onerror=alert(1)>', todayExp: 10 },
    ];

    reset();
    let e = makeEngine({ board });
    let b = new Leaderboard(e, makeUi());
    await b.open();
    check('it is called the leaderboard', /Leaderboard/.test($('.flickemon-modal-title').textContent));
    check('it explains itself first', /TODAY'S LEADERBOARD/.test(text())
        && /ranked by the EXP their Pokémon earned today/.test(text())
        && /starts again from zero at midnight/.test(text()), text());
    check('someone not on it is shown how to join, on the same screen',
        Boolean($('.board-join-btn')) && Boolean($('.board-name-input')));
    check('the board is read once on opening',
        e.calls.filter(c => c[0] === 'friendBoardRead').length === 1, JSON.stringify(e.calls));
    check('the ranking is listed', document.querySelectorAll('.board-rank li').length === 3);
    check('names from other accounts are escaped', !$('.board-rank img')
        && /&lt;img/.test($('.board-rank').innerHTML));

    $('.board-refresh-btn').click();
    await tick();
    check('a refresh straight away costs no read',
        e.calls.filter(c => c[0] === 'friendBoardRead').length === 1);

    $('.board-join-btn').click();
    await tick(); await tick(); await tick();
    check('joining from the screen re-reads the board',
        e.calls.filter(c => c[0] === 'friendBoardRead').length === 2, JSON.stringify(e.calls));
    check('and shows where I stand', /You are #2 today/.test(text()), text());
    check('my row is marked', $('.board-rank li.me') && /\(you\)/.test($('.board-rank li.me').textContent));

    $('.board-leave-btn').click();
    await tick(); await tick();
    check('leaving is one press', e.calls.some(c => c[0] === 'setOnLeaderboard' && c[1] === false));

    reset();
    e = makeEngine({ joined: true, username: 'nan_studies', board: board.slice(0, 1) });
    b = new Leaderboard(e, makeUi());
    await b.open();
    check('outside the top, it says how to get in', /not in today's top 1 yet/.test(text())
        && /Study a lecture to climb/.test(text()), text());
    check('no join form for someone already on it', !$('.board-join-btn'));

    reset();
    e = makeEngine({ signedIn: false });
    b = new Leaderboard(e, makeUi());
    await b.open();
    check('signed out, it offers sign-in instead', /SIGN IN FOR THE LEADERBOARD/.test(text())
        && !e.calls.some(c => c[0] === 'friendBoardRead'));
}

function wiringTests() {
    console.log('\n=== where it is reached from ===');
    const ui = fs.readFileSync(ROOT + 'content/flickemon-ui.js', 'utf8');
    const friends = fs.readFileSync(ROOT + 'content/flickemon-friends.js', 'utf8');
    const manifest = JSON.parse(fs.readFileSync(ROOT + 'manifest.json', 'utf8'));
    const scripts = manifest.content_scripts[0].js;

    check('the header has its own leaderboard button', /class="board-header-btn"/.test(ui));
    check('the starter offers it as soon as it is chosen',
        /chooseStarter\(selected\.id\);[\s\S]{0,400}?offer\(selected\.name\)/.test(ui));
    check('Friends no longer has a board tab of its own', !/friendBoardRead|renderGlobal/.test(friends));
    check('the script ships', scripts.includes('content/flickemon-leaderboard.js'));
    check('after the config it reads', scripts.indexOf('content/flickemon-leaderboard.js')
        > scripts.indexOf('content/flickemon-config.js'));
    check('and is built', /flickemon-leaderboard\.js/.test(fs.readFileSync(ROOT + 'build.sh', 'utf8')));
}

(async () => {
    await offerTests();
    await screenTests();
    wiringTests();
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
