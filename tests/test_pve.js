// Battling the CPU.
//
// The CPU's choices, its team, and a whole battle played through the real
// screen at pace 0: a win pays exactly what PVP pays, a loss and running away
// cost what a PVP loss costs.
const ROOT = require('path').join(__dirname, '..') + '/';
const { parseHTML } = require('linkedom');

const { document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = { addEventListener() {} };
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-battle-scene.js');
require(ROOT + 'content/flickemon-pve.js');
const cfg = global.window.FlickemonConfig;
const B = global.window.FlickemonBattle;
const Pve = global.window.FlickemonPve;
const AI = Pve.ai;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);
const flush = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };

const mon = (id, lv = 40) => B.toCombatant({ level: lv, megaStones: [] }, cfg.getSpeciesById(id), cfg);
const withMoves = (c, ids) => { c.moves = ids.map(id => ({ ...B.getMove(id), ppLeft: B.getMove(id).pp })); return c; };
let seedState = 3;
const rand = () => (seedState = (seedState * 1103515245 + 12345) % 2147483648) / 2147483648;

console.log('\n=== the CPU picks sensible moves ===');
{
    // Charizard against a Venusaur: Flamethrower is super effective.
    const me = withMoves(mon(6), ['flamethrower', 'tackle', 'growl', 'wing-attack']);
    const foe = mon(3);
    let fire = 0;
    for (let i = 0; i < 200; i++) {
        if (AI.cpuChooseAction(B, { p2: me, p1: foe }, 'p2', rand).moveId === 'flamethrower') fire++;
    }
    check('it goes for the super effective hit', fire > 180, `${fire}/200`);

    // A knock-out beats a bigger number that does not finish.
    const weak = mon(3); weak.hp = 5;
    const ko = withMoves(mon(6), ['quick-attack', 'growl']);
    check('it takes a sure knock-out', AI.cpuChooseAction(B, { p2: ko, p1: weak }, 'p2', rand).moveId === 'quick-attack');

    const hurt = withMoves(mon(6), ['tackle', 'roost']);
    hurt.hp = Math.floor(hurt.maxHp * 0.2);
    let heals = 0;
    for (let i = 0; i < 100; i++) {
        if (AI.cpuChooseAction(B, { p2: hurt, p1: mon(149, 40) }, 'p2', rand).moveId === 'roost') heals++;
    }
    check('it heals when it is low', heals > 80, `${heals}/100`);

    const status = withMoves(mon(6), ['will-o-wisp', 'tackle']);
    const burned = mon(9); burned.status = 'burn';
    check('it does not burn what is already burned',
        AI.cpuChooseAction(B, { p2: status, p1: burned }, 'p2', rand).moveId === 'tackle');

    const dry = withMoves(mon(6), ['flamethrower', 'tackle']);
    dry.moves[0].ppLeft = 0;
    check('it never picks a move with no PP', AI.cpuChooseAction(B, { p2: dry, p1: mon(3) }, 'p2', rand).moveId === 'tackle');
    dry.moves[1].ppLeft = 0;
    check('and struggles when there is none left', AI.cpuChooseAction(B, { p2: dry, p1: mon(3) }, 'p2', rand).moveId === 'struggle');
}

console.log('\n=== who it sends out ===');
{
    const foe = mon(6);     // Charizard
    const team = [mon(3), mon(9), mon(25)];
    team[0].hp = 0;
    check('the best answer to what is in front of it', AI.cpuChooseSwitchIn(B, team, foe) === 1);
    team.forEach(c => { c.hp = 0; });
    check('-1 with nobody left', AI.cpuChooseSwitchIn(B, team, foe) === -1);
}

console.log('\n=== its team mirrors yours ===');
{
    const mine = [mon(6, 52), mon(25, 18), mon(1, 5), mon(149, 70), mon(143, 44), mon(130, 33)];
    let levelsOk = true, stagesOk = true, noLegends = true, distinct = true, close = 0, total = 0;
    for (let i = 0; i < 60; i++) {
        const theirs = AI.buildCpuTeam(B, cfg, mine, rand);
        if (theirs.length !== mine.length) levelsOk = false;
        if (new Set(theirs.map(c => c.speciesId)).size !== theirs.length) distinct = false;
        theirs.forEach((c, k) => {
            const sp = cfg.getSpeciesById(c.speciesId), my = cfg.getSpeciesById(mine[k].speciesId);
            if (Math.abs(c.level - mine[k].level) > 1) levelsOk = false;
            if (sp.evolutionStage !== my.evolutionStage) stagesOk = false;
            if (sp.isLegendary || sp.isCustom) noLegends = false;
            const t = (s) => s.baseStats.hp + s.baseStats.attack + s.baseStats.defense + s.baseStats.speed;
            total++;
            if (Math.abs(t(sp) - t(my)) <= t(my) * 0.15) close++;
        });
    }
    check('one Pokémon per slot, each within a level of yours', levelsOk);
    check('at the same evolution stage', stagesOk);
    check('never a legendary or a custom Pokémon', noLegends);
    check('no repeats in a team', distinct);
    check('stat totals close to yours almost always', close / total > 0.9, `${close}/${total}`);
}

console.log('\n=== CPU against CPU, to the end ===');
{
    let finished = 0, longest = 0;
    for (let b = 0; b < 60; b++) {
        const size = [1, 3, 6][b % 3];
        const a = AI.buildCpuTeam(B, cfg, Array.from({ length: size }, () => mon(6, 30 + (b % 50))), rand);
        const c = AI.buildCpuTeam(B, cfg, a, rand);
        const s = { p1Team: a, p2Team: c, p1: a[0], p2: c[0] };
        const limit = cfg.pvpTurnLimit(size);
        let t = 1;
        for (; t <= limit; t++) {
            B.resolveTurn(s, AI.cpuChooseAction(B, s, 'p1', rand), AI.cpuChooseAction(B, s, 'p2', rand), `cc${b}:${t}`);
            for (const side of ['p1', 'p2']) {
                if (s[side].hp <= 0) {
                    const i = AI.cpuChooseSwitchIn(B, s[side + 'Team'], s[side === 'p1' ? 'p2' : 'p1']);
                    if (i >= 0) s[side] = s[side + 'Team'][i];
                }
            }
            if (!a.some(x => x.hp > 0) || !c.some(x => x.hp > 0)) break;
        }
        if (t <= limit) finished++;
        longest = Math.max(longest, t);
    }
    check('almost every battle ends by knock-out, inside the turn limit', finished >= 57, `${finished}/60, longest ${longest}`);
}

console.log('\n=== a battle on the screen ===');

function harness({ team }) {
    const calls = [];
    const engine = {
        buildPvpTeam: (n) => JSON.parse(JSON.stringify(team.slice(0, n))),
        async grantPvpReward(ms) { calls.push(['reward', ms]); return { granted: true, reward: { type: Object.values(cfg.REWARDS)[0] } }; },
        async recordPvpLoss() { calls.push(['loss']); },
        getRewardLock: () => cfg.PVP_LOSS_LOCKOUT_MS,
        getParty: () => [],
    };
    const ui = { showMegaOverlay() {} };
    const body = document.createElement('div');
    document.body.appendChild(body);
    let exited = 0, closed = 0;
    const mode = cfg.getPvpMode(cfg.PVP_MODES.find(m => m.size === team.length).id);
    const pve = new Pve({ engine, ui, modal: { body }, mode, onExit: () => exited++, onClose: () => closed++ });
    // The screen at pace 0, so a battle plays instantly.
    const RealScene = global.window.FlickemonBattleScene;
    global.window.FlickemonBattleScene = function (opts) { return new RealScene({ ...opts, pace: 0, audio: null }); };
    global.window.FlickemonBattleScene.rewardHtml = RealScene.rewardHtml;
    global.window.FlickemonBattleScene.lossHtml = RealScene.lossHtml;
    return { pve, body, calls, mode, counts: () => ({ exited, closed }), restore: () => { global.window.FlickemonBattleScene = RealScene; } };
}

(async () => {
    {
        const h = harness({ team: [mon(6, 60)] });
        await h.pve.start();
        check('it opens on a challenge from a named CPU trainer', /\d|\w/.test(h.pve.name)
            && h.body.querySelector('.bs-tag').textContent.includes('CPU'));
        check('the CPU fields a team the size of the format', h.pve.state.p2Team.length === 1);
        check('then asks what to do', /What will Charizard do\?/.test(h.body.querySelector('.bs-line').textContent));

        h.restore();
    }
    {
        // A sure win: the CPU's Pokémon cannot hit back before it faints.
        const h = harness({ team: [mon(6, 100)] });
        await h.pve.start();
        h.pve.state.p2.hp = 1;
        h.pve.state.p2.moves.forEach(m => { m.priority = 0; });
        h.pve.state.p1.speed = 9999;
        // A fire move that cannot miss: nothing is immune to fire, and the
        // CPU's Pokémon has one HP left.
        h.pve.state.p1.moves = [{ ...B.getMove('flamethrower'), ppLeft: 15 }];
        h.pve.ask();
        h.body.querySelector('[data-go="fight"]').click();
        h.body.querySelector('[data-move="flamethrower"]').click();
        for (let i = 0; i < 20 && !h.body.querySelector('.bs-result'); i++) await flush(5);
        check('a knock-out wins the battle', /YOU WIN!/.test(h.body.textContent));
        check('and pays the PVP reward, for the format\'s length', JSON.stringify(h.calls) === JSON.stringify([['reward', h.mode.rewardMs]]),
            JSON.stringify(h.calls));
        await flush(5);
        check('and shows what it paid', /pvp-reward won/.test(h.body.innerHTML));
        h.body.querySelector('[data-result="0"]').click();
        check('BATTLE AGAIN goes back to the lobby', h.counts().exited === 1);
        h.restore();
    }
    {
        const h = harness({ team: [mon(6, 50), mon(9, 50), mon(3, 50)] });
        await h.pve.start();
        // Lose the active one to see the forced replacement.
        h.pve.state.p1.hp = 0;
        const asked = h.pve.afterTurn();
        await flush(5);
        check('a faint asks who to send out next', /Who will you send out/.test(h.body.querySelector('.bs-line').textContent)
            && h.body.querySelectorAll('[data-switch-in]').length === 2);
        h.body.querySelector('[data-switch-in]').click();
        await asked;
        check('and they come in', h.pve.state.p1 === h.pve.state.p1Team[1] && /What will Blastoise do\?/.test(h.body.querySelector('.bs-line').textContent),
            h.body.querySelector('.bs-line').textContent);

        // Everyone down: a loss, and the PVP lockout.
        h.pve.state.p1Team.forEach(c => { c.hp = 0; });
        await h.pve.afterTurn();
        await flush(5);
        check('losing everyone loses the battle', /YOU LOSE/.test(h.body.textContent));
        check('and starts the same lockout a PVP loss does', h.calls.some(c => c[0] === 'loss') && !h.calls.some(c => c[0] === 'reward'));
        check('the screen says what the loss cost', /NO BOOST FOR/.test(h.body.textContent));
        h.body.querySelector('[data-result="1"]').click();
        check('CLOSE closes the whole battle screen', h.counts().closed === 1);
        h.restore();
    }
    {
        const h = harness({ team: [mon(6, 50)] });
        await h.pve.start();
        h.body.querySelector('[data-run]').click();
        check('RUN asks first, and says it counts as a loss', /counts as a loss/.test(h.body.querySelector('.bs-line').textContent));
        h.body.querySelector('[data-keep]').click();
        check('KEEP FIGHTING goes back to the battle', h.body.querySelector('[data-go="fight"]') && !h.calls.length);
        h.body.querySelector('[data-run]').click();
        h.body.querySelector('[data-confirm-run]').click();
        for (let i = 0; i < 10 && !h.body.querySelector('.bs-result'); i++) await flush(5);
        check('running away is a loss', /YOU LOSE/.test(h.body.textContent) && h.calls.some(c => c[0] === 'loss'));
        h.restore();
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
