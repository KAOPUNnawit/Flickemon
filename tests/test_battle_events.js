// The turn as a sequence the battle screen can animate.
//
// resolveTurn can fill an `events` array alongside its log. These are the
// promises the screen relies on, checked over a few hundred seeded battles:
// asking for events never changes the battle, every log line is an event in
// the same order, and each snapshot shows the field as it was at that moment.
const ROOT = require('path').join(__dirname, '..') + '/';
global.window = {};
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-battle.js');
const cfg = global.window.FlickemonConfig;
const B = global.window.FlickemonBattle;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const species = cfg.POKEMON_REGISTRY.filter(s => !s.isCustom);
let seedState = 11;
const rand = () => (seedState = (seedState * 1103515245 + 12345) % 2147483648) / 2147483648;

function team() {
    return [0, 1, 2].map(() => B.toCombatant(
        { level: 5 + Math.floor(rand() * 95), megaStones: [] },
        species[Math.floor(rand() * species.length)], cfg));
}
function stateOf(p1Team, p2Team) {
    const s = JSON.parse(JSON.stringify({ p1Team, p2Team }));
    s.p1 = s.p1Team[0]; s.p2 = s.p2Team[0];
    return s;
}
function pick(s, side) {
    const c = s[side];
    if (rand() < 0.1) {
        const i = s[side + 'Team'].findIndex(x => x !== c && x.hp > 0);
        if (i >= 0) return { type: 'switch', index: i };
    }
    const usable = c.moves.filter(m => m.ppLeft > 0);
    return { type: 'move', moveId: (usable[Math.floor(rand() * usable.length)] || c.moves[0]).id };
}

let identical = true, textsMatch = true, hitsLower = true, faintsAtZero = true;
let movesTyped = true, sidesKnown = true;
let turns = 0, hits = 0, faints = 0;

for (let b = 0; b < 250; b++) {
    const t1 = team(), t2 = team();
    const plain = stateOf(t1, t2), rich = stateOf(t1, t2);
    for (let t = 0; t < 60; t++) {
        const a1 = pick(plain, 'p1'), a2 = pick(plain, 'p2');
        const events = [];
        const before = { p1: B.snapshot(rich.p1, rich.p1Team), p2: B.snapshot(rich.p2, rich.p2Team) };
        const logPlain = B.resolveTurn(plain, a1, a2, `b${b}:${t}`);
        const logRich = B.resolveTurn(rich, a1, a2, `b${b}:${t}`, events);
        turns++;

        if (JSON.stringify([logPlain, plain.p1Team, plain.p2Team])
            !== JSON.stringify([logRich, rich.p1Team, rich.p2Team])) identical = false;
        if (JSON.stringify(events.filter(e => e.text).map(e => e.text)) !== JSON.stringify(logRich)) {
            textsMatch = false;
        }

        let last = before;
        for (const e of events) {
            if (e.side && e.side !== 'p1' && e.side !== 'p2') sidesKnown = false;
            if (e.kind === 'move' && !e.moveType) movesTyped = false;
            if (e.kind === 'hit') {
                hits++;
                if (!(e[e.side].hp < last[e.side].hp)) hitsLower = false;
            }
            if (e.kind === 'faint') {
                faints++;
                if (e[e.side].hp !== 0) faintsAtZero = false;
            }
            // A switch puts someone else on the field; compare against them.
            last = { p1: e.p1, p2: e.p2 };
        }

        for (const s of [plain, rich]) {
            for (const side of ['p1', 'p2']) {
                if (s[side].hp <= 0) {
                    const next = s[side + 'Team'].find(x => x.hp > 0);
                    if (next) s[side] = next;
                }
            }
        }
        if (!plain.p1Team.some(x => x.hp > 0) || !plain.p2Team.some(x => x.hp > 0)) break;
    }
}

console.log(`\n=== ${turns} turns ===`);
check('asking for events never changes the battle', identical);
check('every log line is an event, in order', textsMatch);
check('a hit always shows the target lower than the frame before', hitsLower && hits > 1000, `${hits} hits`);
check('a faint always shows zero HP', faintsAtZero && faints > 100, `${faints} faints`);
check('every move says its type, for the animation', movesTyped);
check('every event names p1 or p2', sidesKnown);

console.log('\n=== snapshots are frames, not live views ===');
{
    const s = stateOf(team(), team());
    const events = [];
    B.resolveTurn(s, { type: 'move', moveId: s.p1.moves[0].id },
                     { type: 'move', moveId: s.p2.moves[0].id }, 'frames', events);
    const recorded = JSON.stringify(events);
    s.p1.hp = -999; s.p1.stages.attack = 6; s.p2.status = 'burn';
    check('changing the state afterwards changes no recorded frame', JSON.stringify(events) === recorded);
}

console.log('\n=== what a turn looks like ===');
{
    // Two fixed Pokémon and a seed that lands a hit, so the shape is visible.
    const char = cfg.getSpeciesById(6), blast = cfg.getSpeciesById(9);
    const s = stateOf([B.toCombatant({ level: 50, megaStones: [] }, char, cfg)],
                      [B.toCombatant({ level: 50, megaStones: [] }, blast, cfg)]);
    const flame = s.p1.moves.find(m => m.type === 'fire');
    const water = s.p2.moves.find(m => m.type === 'water');
    let events = [];
    for (let i = 0; i < 20 && !events.some(e => e.kind === 'hit' && e.side === 'p1'); i++) {
        const fresh = stateOf(s.p1Team, s.p2Team);
        events = [];
        B.resolveTurn(fresh, { type: 'move', moveId: flame.id }, { type: 'move', moveId: water.id }, `shape${i}`, events);
    }
    const kinds = events.map(e => e.kind);
    const used = events.find(e => e.kind === 'move' && e.side === 'p2');
    check('a move is announced with its type', used && used.moveType === 'water' && used.target === 'foe',
        JSON.stringify(used));
    const hitAt = kinds.indexOf('hit', events.indexOf(used));
    check('then lands as a silent hit on the other side', hitAt > 0 && events[hitAt].side === 'p1'
        && events[hitAt].text === '' && events[hitAt].eff === 2, JSON.stringify(events[hitAt]));
    check('and the super effective line follows it', events[hitAt + 1]
        && events[hitAt + 1].kind === 'effect', JSON.stringify(events[hitAt + 1]));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
