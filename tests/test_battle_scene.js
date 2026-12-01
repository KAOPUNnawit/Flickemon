// The battle screen PVP and the CPU share.
//
// Played through a real DOM (linkedom) at pace 0, so a turn plays instantly.
// Every kind of event a battle produces is fed through it, and the screen has
// to end every turn showing exactly the state the turn ended in.
const ROOT = require('path').join(__dirname, '..') + '/';
const { parseHTML } = require('linkedom');

const { window: dom, document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = { addEventListener() {} };
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-battle-scene.js');
const cfg = global.window.FlickemonConfig;
const B = global.window.FlickemonBattle;
const Scene = global.window.FlickemonBattleScene;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const errors = [];
const realError = console.error;
console.error = (...a) => { errors.push(a.map(String).join(' ')); };

const audio = { calls: [], muted: false, bgmPlaying: false,
    sfx(n, o) { this.calls.push(['sfx', n, o && o.type]); },
    jingle(k) { this.calls.push(['jingle', k]); },
    playBgm() { this.bgmPlaying = true; this.calls.push(['bgm']); },
    stopBgm() { this.bgmPlaying = false; this.calls.push(['stop']); },
    setMuted(m) { this.muted = m; } };

function mountScene(mySide = 'p1', ui = {}) {
    const body = document.createElement('div');
    document.body.appendChild(body);
    const scene = new Scene({ ui, mySide, audio, pace: 0 });
    scene.mount(body, { tag: '3v3' });
    return { scene, body };
}

const species = cfg.POKEMON_REGISTRY.filter(s => !s.isCustom);
let seedState = 5;
const rand = () => (seedState = (seedState * 1103515245 + 12345) % 2147483648) / 2147483648;
const team = (n, lv) => Array.from({ length: n }, () => B.toCombatant(
    { level: lv || 10 + Math.floor(rand() * 90), megaStones: [] }, species[Math.floor(rand() * species.length)], cfg));
const viewOf = (s, mine = 'p1') => {
    const other = mine === 'p1' ? 'p2' : 'p1';
    return { myTeam: s[mine + 'Team'], foeTeam: s[other + 'Team'],
             myIndex: s[mine + 'Team'].indexOf(s[mine]), foeIndex: s[other + 'Team'].indexOf(s[other]) };
};

(async () => {
    console.log('\n=== every kind of event plays, and each turn ends on the real state ===');
    {
        const kinds = new Set();
        let turns = 0, mismatched = 0;
        for (let b = 0; b < 40; b++) {
            const s = { p1Team: team(3), p2Team: team(3) };
            s.p1 = s.p1Team[0]; s.p2 = s.p2Team[0];
            const mine = b % 2 ? 'p2' : 'p1';
            const { scene, body } = mountScene(mine);
            scene.show(viewOf(s, mine));
            for (let t = 0; t < 40; t++) {
                const pick = (side) => {
                    const c = s[side];
                    if (rand() < 0.08) {
                        const i = s[side + 'Team'].findIndex(x => x !== c && x.hp > 0);
                        if (i >= 0) return { type: 'switch', index: i };
                    }
                    const usable = c.moves.filter(m => m.ppLeft > 0);
                    return { type: 'move', moveId: (usable[Math.floor(rand() * usable.length)] || c.moves[0]).id };
                };
                const events = [];
                B.resolveTurn(s, pick('p1'), pick('p2'), `scene${b}:${t}`, events);
                events.forEach(e => kinds.add(e.kind));
                for (const side of ['p1', 'p2']) {
                    if (s[side].hp <= 0) {
                        const next = s[side + 'Team'].find(x => x.hp > 0);
                        if (next) s[side] = next;
                    }
                }
                await scene.play(events, viewOf(s, mine));
                turns++;
                const me = s[mine];
                const shown = body.querySelector('.bs-info.me .bs-hp-num').textContent;
                const name = body.querySelector('.bs-info.me .bs-name').textContent;
                if (shown !== `${Math.max(0, me.hp)}/${me.maxHp}` || name !== me.name) mismatched++;
                if (!s.p1Team.some(x => x.hp > 0) || !s.p2Team.some(x => x.hp > 0)) break;
            }
            scene.destroy();
            body.remove();
        }
        check('no animation step threw', errors.length === 0, errors.slice(0, 3).join(' | '));
        const want = ['move', 'hit', 'faint', 'withdraw', 'sendout', 'stage', 'status', 'effect', 'miss', 'heal'];
        check('the battles covered the event kinds that matter', want.every(k => kinds.has(k)),
            `missing ${want.filter(k => !kinds.has(k)).join(',')}`);
        check(`every one of ${turns} turns ends showing the real HP and name`, mismatched === 0, `${mismatched} off`);
    }

    console.log('\n=== the field ===');
    {
        const s = { p1Team: team(3, 50), p2Team: team(2, 50) };
        s.p1Team[2].hp = 0;
        const { scene, body } = mountScene('p1');
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 1 });
        check('my Pokémon is drawn from behind', /\/back\//.test(body.querySelector('.bs-mon.me img').getAttribute('src')),
            body.querySelector('.bs-mon.me img').getAttribute('src'));
        check('the foe from the front', !/\/back\//.test(body.querySelector('.bs-mon.foe img').getAttribute('src')));
        check('the foe shown is the active one', body.querySelector('.bs-info.foe .bs-name').textContent === s.p2Team[1].name);
        check('one ball per team member', body.querySelectorAll('.bs-info.me .bs-ball').length === 3);
        check('a fainted one is marked out', body.querySelectorAll('.bs-info.me .bs-ball.out').length === 1);
        check('only my own HP is given as numbers', body.querySelector('.bs-info.me .bs-hp-num')
            && !body.querySelector('.bs-info.foe .bs-hp-num'));
        s.p1Team[0].status = 'burn';
        s.p1Team[0].stages = { attack: 2, defense: -1, speed: 0 };
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 1 });
        check('a status shows on the plate', /BRN/.test(body.querySelector('.bs-info.me .bs-badge').textContent));
        check('stat changes show as multipliers', /ATK ×2/.test(body.querySelector('.bs-info.me .bs-boosts').textContent)
            && /DEF ×0\.67/.test(body.querySelector('.bs-info.me .bs-boosts').textContent),
            body.querySelector('.bs-info.me .bs-boosts').textContent);
        s.p2Team[1].legendary = true; s.p2Team[1].custom = true; s.p2Team[1].shiny = true; s.p2Team[1].megaKey = 'k';
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 1 });
        const marks = body.querySelector('.bs-info.foe .bs-marks').textContent;
        check('the foe\'s nameplate shows legendary, custom, shiny and an unused stone',
            marks.includes('★') && marks.includes(cfg.CUSTOM_MARK) && marks.includes('✦') && marks.includes('◇'), marks);
        s.p2Team[1].megaOn = true;
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 1 });
        check('the stone fills in once it has transformed', body.querySelector('.bs-info.foe .bs-marks').textContent.includes('◆'));
        check('stat chips are not the field: no class shared with .bs-stage',
            !body.querySelector('.bs-info .bs-stage'));
        scene.destroy();
        body.remove();
    }

    console.log('\n=== the command menu ===');
    {
        const s = { p1Team: team(3, 40), p2Team: team(3, 40) };
        s.p1Team[0].megaKey = 'x'; s.p1Team[0].megaName = 'Mega Test';
        const { scene, body } = mountScene('p1');
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 0 });
        const actions = [];
        let ran = 0;
        const opts = { canMega: true, onAction: a => actions.push(a), onRun: () => ran++ };
        scene.commands('main', opts);
        const labels = [...body.querySelectorAll('.bs-main .bs-cmd')].map(b => b.textContent.trim());
        check('FIGHT, POKÉMON and RUN', labels[0] === 'FIGHT' && /^POKÉMON \(2\)$/.test(labels[1]) && labels[2] === 'RUN',
            JSON.stringify(labels));
        check('the prompt asks what to do', /What will .* do\?/.test(body.querySelector('.bs-line').textContent));

        body.querySelector('[data-go="fight"]').click();
        check('FIGHT lists the four moves', body.querySelectorAll('.bs-move').length === s.p1Team[0].moves.length);
        check('each with its PP and what it does', /PP \d+\/\d+/.test(body.querySelector('.bs-move').textContent)
            && body.querySelector('.bs-move-hint'));
        body.querySelector('.bs-move').click();
        check('a move is sent as an action', actions.length === 1 && actions[0].type === 'move'
            && actions[0].moveId === s.p1Team[0].moves[0].id && !actions[0].mega, JSON.stringify(actions[0]));

        scene.commands('fight', opts);
        body.querySelector('[data-mega]').click();
        check('pressing MEGA arms it', body.querySelector('.bs-mega.armed') && /MEGA READY/.test(body.querySelector('.bs-mega').textContent));
        body.querySelector('.bs-move').click();
        check('and the next move carries it', actions[1].mega === true);

        scene.commands('main', opts);
        body.querySelector('[data-go="party"]').click();
        check('POKÉMON lists who can come in', body.querySelectorAll('[data-switch]').length === 2);
        body.querySelector('[data-switch]').click();
        check('and switching is an action', actions[2].type === 'switch' && actions[2].index === 1, JSON.stringify(actions[2]));

        s.p1Team[0].hp = 0;
        scene.show({ myTeam: s.p1Team, foeTeam: s.p2Team, myIndex: 0, foeIndex: 0 });
        scene.commands('forced', opts);
        check('after a faint there is no BACK', !body.querySelector('[data-go]') && /Who will you send out/.test(body.querySelector('.bs-line').textContent));
        body.querySelector('[data-switch-in]').click();
        check('the replacement is a switchIn', actions[3].type === 'switchIn' && actions[3].index === 1, JSON.stringify(actions[3]));

        s.p1Team[0].hp = 10;
        s.p1Team[0].moves.forEach(m => { m.ppLeft = 0; });
        scene.commands('fight', opts);
        check('with no PP left the only move is Struggle', body.querySelectorAll('.bs-move').length === 1
            && body.querySelector('[data-move="struggle"]'));

        scene.commands('main', opts);
        body.querySelector('[data-run]').click();
        check('RUN goes to whoever owns the battle', ran === 1);

        scene.commands('wait', { waitText: 'Waiting for Nok…' });
        check('waiting shows why and offers nothing to press', body.querySelector('.bs-line').textContent === 'Waiting for Nok…'
            && body.querySelector('.bs-panel').children.length === 0);
        scene.destroy();
        body.remove();
    }

    console.log('\n=== music ===');
    {
        const dock = { playing: true, paused: 0, played: 0, ended: 0, theme: false,
            pause() { this.paused++; this.playing = false; }, play() { this.played++; this.playing = true; },
            playBattleTheme() { return this.theme; }, endBattleTheme() { this.ended++; }, toggle() {} };
        const ui = { getMusic: () => dock, music: dock };
        audio.calls = [];
        let { scene, body } = mountScene('p1', ui);
        scene.startMusic();
        check('the built-in loop plays when no YouTube theme is set', audio.bgmPlaying && scene.music === 'synth');
        check('and the playlist that was playing is paused', dock.paused === 1);
        scene.stopMusic();
        check('stopping hands the playlist back', !audio.bgmPlaying && dock.played === 1);
        scene.destroy(); body.remove();

        dock.theme = true; dock.playing = false;
        ({ scene, body } = mountScene('p1', ui));
        scene.startMusic();
        check('a YouTube theme from the playlist file wins over the loop', scene.music === 'youtube' && !audio.bgmPlaying);
        scene.stopMusic();
        check('and is handed back the way it always was', dock.ended === 1);
        scene.destroy(); body.remove();

        ({ scene, body } = mountScene('p1', {}));
        scene.show({ myTeam: team(1), foeTeam: team(1), myIndex: 0, foeIndex: 0 });
        audio.calls = [];
        scene.startMusic();
        scene.result({ outcome: 'win', html: '<p>prize</p>', buttons: [{ label: 'AGAIN', onClick() {} }] });
        check('a win stops the loop and plays the victory jingle', !audio.bgmPlaying
            && audio.calls.some(c => c[0] === 'jingle' && c[1] === 'victory'));
        check('the result says so', /YOU WIN!/.test(body.textContent) && /prize/.test(body.textContent));
        scene.setResultBody('<p>stone</p>');
        check('the prize can arrive after the heading', /stone/.test(body.querySelector('.bs-result-body').textContent));
        scene.destroy(); body.remove();
    }

    console.log('\n=== what a win paid, shared by PVP and the CPU ===');
    {
        const mode = cfg.getPvpMode(cfg.DEFAULT_PVP_MODE);
        const type = Object.values(cfg.REWARDS)[0];
        check('waiting on the claim', /Claiming/.test(Scene.rewardHtml(null, mode)));
        check('a lockout says how long', /RECENT LOSS/.test(Scene.rewardHtml({ granted: false, reason: 'locked', msLeft: 60000 }, mode)));
        check('a boost names itself and how long it runs', new RegExp(mode.rewardLabel).test(
            Scene.rewardHtml({ granted: true, reward: { type } }, mode)));
        check('a stone names the holder', /Bulbasaur won/.test(Scene.rewardHtml({ granted: true, kind: 'stone',
            holder: 'Bulbasaur', stone: { stone: 'Venusaurite', name: 'Mega Venusaur' } }, mode)));
        check('names are escaped', !/<img/.test(Scene.rewardHtml({ granted: true, kind: 'stone',
            holder: '<img src=x>', stone: { stone: 's', name: 'n' } }, mode)));
        check('a loss explains the lockout', /NO BOOST FOR/.test(Scene.lossHtml(60000)));
    }

    console.error = realError;
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
