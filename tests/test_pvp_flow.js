// Two real PVP clients, one battle document.
//
// The host and the guest run the shipping FlickemonPvp against an in-memory
// copy of the document background/pvp.js keeps in Firestore, each on its own
// screen (linkedom, pace 0). Reads are driven by hand rather than by timers,
// so the order of who reads what, when, is part of each test.
//
// The case that matters most: the guest usually never sees both actions,
// because the host resolves and publishes the moment its own lands. The guest
// must replay that turn from `played` and end on exactly the host's screen.
const ROOT = require('path').join(__dirname, '..') + '/';
const { parseHTML } = require('linkedom');

const { document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = { addEventListener() {} };
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-battle-scene.js');
require(ROOT + 'content/flickemon-pve.js');
require(ROOT + 'content/flickemon-pvp.js');
const cfg = global.window.FlickemonConfig;
const B = global.window.FlickemonBattle;
const Pvp = global.window.FlickemonPvp;

// The screen at pace 0 and without sound.
const RealScene = global.window.FlickemonBattleScene;
global.window.FlickemonBattleScene = function (opts) { return new RealScene({ ...opts, pace: 0, audio: null }); };
Object.assign(global.window.FlickemonBattleScene, { rewardHtml: RealScene.rewardHtml, lossHtml: RealScene.lossHtml });

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };

/** The battle document, as background/pvp.js keeps it. */
const docs = new Map();
const clone = (v) => JSON.parse(JSON.stringify(v));

function makeClient(uid, name, partyIds, { level = 40, stones = [] } = {}) {
    const party = partyIds.map((id, i) => ({ instanceId: `${uid}-${i}`, speciesId: id, level, megaStones: stones[i] || [] }));
    const calls = [];
    const engine = {
        calls,
        async pvpMyCode() { return { signedIn: true, code: uid === 'h' ? '111111' : '222222', email: `${name}@x.test`, uid }; },
        getPvpTeam: () => party.map(p => p.instanceId),
        getParty: () => party,
        buildPvpTeam: (n = 6) => party.slice(0, n).map(p => B.toCombatant(p, cfg.getSpeciesById(p.speciesId), cfg)),
        canFieldPvpMode(id) { const m = cfg.getPvpMode(id); return { ok: party.length >= m.size, have: party.length, need: m.size, mode: m }; },
        getRewardLock: () => 0,
        getActiveReward: () => null,
        async grantPvpReward(ms) { calls.push(['reward', ms]); return { granted: true, reward: { type: Object.values(cfg.REWARDS)[0] } }; },
        async recordPvpLoss() { calls.push(['loss']); },
        async pvpOpen({ displayName, team, mode, rulesVersion }) {
            docs.set('111111', { host: uid, hostName: displayName, guest: '', guestName: '',
                state: { phase: 'waiting', turn: 0, mode, rulesVersion, hostTeam: team, guestTeam: null, hostIndex: 0, guestIndex: 0, log: [] } });
            return { code: '111111' };
        },
        async pvpRead(code) {
            const d = docs.get(code);
            return d ? { battle: { ...clone(d), code, me: uid } } : { battle: null };
        },
        async pvpJoin(code, { displayName, team }) {
            const d = docs.get(code);
            d.guest = uid; d.guestName = displayName;
            d.state = { ...d.state, phase: 'battling', turn: 1, guestTeam: team, hostIndex: 0, guestIndex: 0,
                        hostAction: null, guestAction: null, log: [`${d.hostName} vs ${displayName}!`] };
            return { code };
        },
        async pvpAction(code, action) {
            const d = docs.get(code);
            const key = d.host === uid ? 'hostAction' : 'guestAction';
            d.state = { ...d.state, [key]: { ...action, turn: d.state.turn } };
            return { ok: true };
        },
        async pvpCommit(code, state) { docs.get(code).state = clone(state); return { ok: true }; },
        async pvpClose(code) { docs.delete(code); return { ok: true }; },
    };
    const ui = {
        createModalOverlay(title) {
            const overlay = document.createElement('div');
            overlay.innerHTML = `<h2>${title}</h2><button class="flickemon-modal-close"></button><div class="body"></div>`;
            document.body.appendChild(overlay);
            return { overlay, body: overlay.querySelector('.body') };
        },
        closeModal(o) { o.remove(); },
        renderSignInNeeded() {},
        moveEditor: () => null,
        showMegaOverlay() {},
        getMusic: () => null,
    };
    const pvp = new Pvp(engine, ui);
    // Reads happen when the test says so, not on a timer.
    pvp.nextPollDelay = () => null;
    return { pvp, engine, calls, party };
}

const screen = (c) => {
    const body = c.pvp.modal.body;
    const text = (sel) => (body.querySelector(sel) || {}).textContent || '';
    return {
        me: `${text('.bs-info.me .bs-name')} ${text('.bs-info.me .bs-hp-num')}`,
        meBar: (body.querySelector('.bs-info.me .bs-hp-fill') || { style: {} }).style.width,
        foeBar: (body.querySelector('.bs-info.foe .bs-hp-fill') || { style: {} }).style.width,
        foe: text('.bs-info.foe .bs-name'),
        line: text('.bs-line'),
    };
};

/** The first move this client can use, pressed through its menu. */
function pressMove(c, { mega = false } = {}) {
    const body = c.pvp.modal.body;
    body.querySelector('[data-go="fight"]').click();
    if (mega) body.querySelector('[data-mega]').click();
    const btn = [...body.querySelectorAll('.bs-move')].find(b => !b.disabled
        && ((B.getMove(b.dataset.move) || {}).power > 0 || b.dataset.move === 'struggle'))
        || body.querySelector('.bs-move:not([disabled])');
    btn.click();
}

async function setUp({ hostIds, guestIds, modeId, hostStones = [] }) {
    docs.clear();
    const host = makeClient('h', 'hana', hostIds, { stones: hostStones });
    const guest = makeClient('g', 'gus', guestIds);
    await host.pvp.open();
    host.pvp.modeId = modeId;
    host.pvp.renderLobby();
    host.pvp.modal.body.querySelector('.pvp-host-btn').click();
    await flush();
    await guest.pvp.open();
    await guest.pvp.confirmJoin('111111');
    guest.pvp.modal.body.querySelector('.pvp-confirm-btn').click();
    await flush();
    await host.pvp.tick(); await flush();
    await guest.pvp.tick(); await flush();
    return { host, guest };
}

(async () => {
    console.log('\n=== the battle opens on both screens ===');
    const { host, guest } = await setUp({ hostIds: [6, 9, 3], guestIds: [25, 143, 149], modeId: cfg.PVP_MODES.find(m => m.size === 3).id });
    check('the host sees its own Pokémon from behind and the guest\'s in front',
        /^Charizard/.test(screen(host).me) && screen(host).foe === 'Pikachu', JSON.stringify(screen(host)));
    check('the guest sees the mirror of it', /^Pikachu/.test(screen(guest).me) && screen(guest).foe === 'Charizard');
    check('both are asked for a move', /What will/.test(screen(host).line) && /What will/.test(screen(guest).line));

    console.log('\n=== a turn the guest resolves itself ===');
    pressMove(host);
    await flush();
    check('the host waits for the guest', /Waiting for gus/.test(screen(host).line), screen(host).line);
    pressMove(guest);
    await flush(20);
    // The guest read both actions straight after sending its own.
    const d1 = docs.get('111111').state;
    check('the guest resolved it without writing the result', d1.turn === 1 && d1.hostAction && d1.guestAction);
    await host.pvp.tick(); await flush(20);
    const d2 = docs.get('111111').state;
    check('the host resolves it and publishes the next turn', d2.turn === 2 && !d2.hostAction && d2.played && d2.played.turn === 1);
    check('both screens agree on every bar',
        screen(host).meBar === screen(guest).foeBar && screen(host).foeBar === screen(guest).meBar,
        JSON.stringify([screen(host), screen(guest)]));

    console.log('\n=== a turn the guest never saw: replayed from the document ===');
    let replays = 0, agree = 0, turns = 0;
    const origReplay = guest.pvp.replayFor.bind(guest.pvp);
    guest.pvp.replayFor = (prev, battle) => { const r = origReplay(prev, battle); if (r) replays++; return r; };
    for (let t = 0; t < 120; t++) {
        const st = docs.get('111111').state;
        if (st.phase === 'over') break;
        if (st.phase === 'switching') {
            // Whoever owes a Pokémon sends one; the host resolves.
            for (const c of [guest, host]) {
                await c.pvp.tick(); await flush(10);
                const pick = c.pvp.modal.body.querySelector('[data-switch-in]');
                if (pick) { pick.click(); await flush(10); }
            }
            await host.pvp.tick(); await flush(20);
            await guest.pvp.tick(); await flush(20);
            continue;
        }
        // The guest moves first and the host second: the host resolves and
        // publishes before the guest ever reads both actions.
        await guest.pvp.tick(); await flush(10);
        if (guest.pvp.modal.body.querySelector('[data-go="fight"]')) { pressMove(guest); await flush(10); }
        await host.pvp.tick(); await flush(10);
        if (host.pvp.modal.body.querySelector('[data-go="fight"]')) { pressMove(host); await flush(20); }
        await guest.pvp.tick(); await flush(20);
        turns++;
        if (screen(host).meBar === screen(guest).foeBar && screen(host).foeBar === screen(guest).meBar) agree++;
    }
    const end = docs.get('111111').state;
    check('the guest replayed the turns it missed', replays > 3, `${replays} replays in ${turns} turns`);
    check('and after every one its screen matched the host\'s', agree === turns, `${agree}/${turns}`);
    check('the battle reached a result', end.phase === 'over', end.phase);

    console.log('\n=== the result ===');
    await host.pvp.tick(); await guest.pvp.tick(); await flush(20);
    const winner = end.winner === 'host' ? host : guest;
    const loser = end.winner === 'host' ? guest : host;
    if (end.winner) {
        check('the winner is paid the PVP reward, once', JSON.stringify(winner.calls) === JSON.stringify([['reward', cfg.getPvpMode(end.mode).rewardMs]]),
            JSON.stringify(winner.calls));
        check('the loser carries the lockout, once', JSON.stringify(loser.calls) === JSON.stringify([['loss']]), JSON.stringify(loser.calls));
        check('each screen says which', /YOU WIN!/.test(winner.pvp.modal.body.textContent) && /YOU LOSE/.test(loser.pvp.modal.body.textContent));
    } else {
        check('a draw pays nobody and locks nobody out', host.calls.length === 0 && guest.calls.length === 0);
    }

    console.log('\n=== back to the lobby, and a second battle pays again ===');
    winner.pvp.modal.body.querySelector('[data-result="0"]').click();
    await flush();
    check('BACK TO LOBBY shows the lobby again', winner.pvp.modal.body.querySelector('.pvp-lobby'));
    check('and the battle is put away', winner.pvp.scene === null && winner.pvp.code === null);

    {
        // A short 1v1, to check a second win in the same session still pays.
        const { host: h2, guest: g2 } = await setUp({ hostIds: [6], guestIds: [25], modeId: cfg.PVP_MODES.find(m => m.size === 1).id });
        h2.pvp.resultShown = false;
        for (let t = 0; t < 60 && docs.get('111111').state.phase !== 'over'; t++) {
            await h2.pvp.tick(); await flush(10);
            if (h2.pvp.modal.body.querySelector('[data-go="fight"]')) { pressMove(h2); await flush(10); }
            await g2.pvp.tick(); await flush(10);
            if (g2.pvp.modal.body.querySelector('[data-go="fight"]')) { pressMove(g2); await flush(20); }
        }
        await h2.pvp.tick(); await g2.pvp.tick(); await flush(20);
        const st = docs.get('111111').state;
        const w = st.winner === 'host' ? h2 : g2;
        check('a fresh battle pays its winner too', !st.winner || w.calls.some(c => c[0] === 'reward'), JSON.stringify(w.calls));
        // Run the same client through another battle without reopening it.
        w.pvp.modal.body.querySelector('[data-result="0"]').click();
        check('the result flag is reset for the next battle', w.pvp.resultShown === false);
    }

    console.log('\n=== Mega Evolution through the menu ===');
    {
        // The host's Charizard holds a stone, so its combatant enters armed.
        const forms = cfg.megaFormsFor(6);
        const { host: h3, guest: g3 } = await setUp({ hostIds: [6], guestIds: [25], hostStones: [[forms[0].key]],
                                                     modeId: cfg.PVP_MODES.find(m => m.size === 1).id });
        h3.pvp.modal.body.querySelector('[data-go="fight"]').click();
        check('MEGA EVOLVE is offered to the trainer who can use it', !!h3.pvp.modal.body.querySelector('[data-mega]'));
        check('and not to the one who cannot', (g3.pvp.modal.body.querySelector('[data-go="fight"]').click(), !g3.pvp.modal.body.querySelector('[data-mega]')));
        h3.pvp.modal.body.querySelector('[data-mega]').click();
        const mv = [...h3.pvp.modal.body.querySelectorAll('.bs-move')].find(b => !b.disabled);
        mv.click(); await flush(10);
        check('the move is sent armed', docs.get('111111').state.hostAction.mega === true);
        g3.pvp.modal.body.querySelector('.bs-move:not([disabled])').click(); await flush(20);
        await h3.pvp.tick(); await flush(20);
        await g3.pvp.tick(); await flush(20);
        const after = docs.get('111111').state;
        check('it transformed in the published state', after.hostTeam[0].megaOn === true, JSON.stringify(after.hostTeam[0].name));
        check('and both screens show the new form', screen(h3).me.startsWith(forms[0].name) && screen(g3).foe === forms[0].name,
            JSON.stringify([screen(h3).me, screen(g3).foe]));
    }

    console.log('\n=== one trainer leaving ===');
    {
        const { host: h4, guest: g4 } = await setUp({ hostIds: [6], guestIds: [25], modeId: cfg.PVP_MODES.find(m => m.size === 1).id });
        h4.pvp.modal.body.querySelector('[data-run]').click();
        check('RUN asks first', /Leave the battle\?/.test(screen(h4).line));
        h4.pvp.modal.body.querySelector('[data-leave]').click();
        await flush();
        check('leaving closes the host\'s document', !docs.has('111111'));
        await g4.pvp.tick(); await flush();
        check('and the guest is told', /The other trainer left/.test(g4.pvp.modal.body.textContent));
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
