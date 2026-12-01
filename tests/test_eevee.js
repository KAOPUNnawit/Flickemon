// Every Eevee form, and the rarer legendary.
//
// Eevee used to become Vaporeon every time: the evolution table lists all
// eight forms, but the lookup took the first. Now each Eevee evolves into the
// form its trainer picked, or one picked from its instanceId until they do.
const ROOT = require('path').join(__dirname, '..') + '/';
const { parseHTML } = require('linkedom');

const { document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = { addEventListener() {} };
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-custom.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-engine.js');
require(ROOT + 'content/flickemon-ui.js');
const cfg = global.window.FlickemonConfig;
const e = global.window.flickemonEngine;
const FlickemonUI = global.window.FlickemonUI;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const FORMS = [134, 135, 136, 196, 197, 470, 471, 700];

function reset(party, activeId) {
    e.gameState = e.createEmptyState();
    e.gameState.party = party;
    e.gameState.activeInstanceId = activeId || (party[0] && party[0].instanceId);
    e.gameState.teamIds = party.map(p => p.instanceId);
    e.saveGameState = async () => {};
    e.emitState = () => {};
    e.evolutionListeners = [];
}
const eevee = (id, level = 15, extra = {}) =>
    ({ instanceId: id, speciesId: 133, level, totalExp: cfg.expForLevel(level), shiny: false, megaStones: [], ...extra });

(async () => {
    console.log('\n=== every form is reachable ===');
    {
        check('Eevee offers all eight forms', JSON.stringify(cfg.evolutionChoices(133).map(x => x.toId)) === JSON.stringify(FORMS));
        check('each at Lv.16', cfg.evolutionChoices(133).every(x => x.level === 16));

        const counts = {};
        for (let i = 0; i < 4000; i++) {
            const to = cfg.evolutionFor(eevee(`pk_${i}_${(i * 7919).toString(36)}`)).toId;
            counts[to] = (counts[to] || 0) + 1;
        }
        check('left to chance, Eevees spread across all eight', FORMS.every(f => counts[f] > 0), JSON.stringify(counts));
        check('none of them crowds out the rest', FORMS.every(f => counts[f] / 4000 > 0.08 && counts[f] / 4000 < 0.17),
            JSON.stringify(counts));
        check('and one Eevee always gets the same one', cfg.evolutionFor(eevee('abc')).toId === cfg.evolutionFor(eevee('abc')).toId);

        check('a chosen form is the one it becomes', cfg.evolutionFor(eevee('abc', 15, { evolveInto: 197 })).toId === 197);
        check('a form that is not Eevee\'s is ignored', FORMS.includes(cfg.evolutionFor(eevee('abc', 15, { evolveInto: 6 })).toId));

        check('not due before Lv.16', cfg.evolutionDue(eevee('abc', 15)) === null);
        check('due at Lv.16', cfg.evolutionDue(eevee('abc', 16)) !== null);

        // Other branching lines keep the single path they always had.
        check('Gloom still has no choice', cfg.evolutionChoices(44).length === 0);
        check('and still becomes Vileplume', cfg.evolutionFor({ instanceId: 'x', speciesId: 44, level: 30 }).toId === 45);
        check('a plain line is unchanged', cfg.evolutionDue({ instanceId: 'x', speciesId: 4, level: 16 }).toId === 5);
    }

    console.log('\n=== the engine evolves each Eevee into its own form ===');
    {
        reset([eevee('a', 15, { evolveInto: 197 }), eevee('b', 15)], 'a');
        const seen = [];
        e.onEvolution(ev => seen.push(ev));
        e.addExpToActive(cfg.expForLevel(17) - cfg.expForLevel(15));
        const a = e.gameState.party.find(p => p.instanceId === 'a');
        const b = e.gameState.party.find(p => p.instanceId === 'b');
        check('the partner becomes the form it was told to', a.speciesId === 197, String(a.speciesId));
        check('and the evolution scene says so', seen.some(ev => ev.to && ev.to.id === 197 && ev.from.id === 133));
        if (b.level >= 16) {
            check('a team member becomes its own form', b.speciesId === cfg.evolutionFor(eevee('b')).toId, String(b.speciesId));
        } else {
            e.shareExpWithTeam(cfg.expForLevel(40), 'a');
            check('a team member becomes its own form', b.speciesId === cfg.evolutionFor(eevee('b')).toId, String(b.speciesId));
        }
        check('which is not always Vaporeon', new Set(Array.from({ length: 30 }, (_, i) => cfg.evolutionFor(eevee(`t${i}`)).toId)).size > 3);
    }

    console.log('\n=== choosing ===');
    {
        reset([eevee('a'), { instanceId: 'c', speciesId: 4, level: 10, totalExp: 1000, megaStones: [] }]);
        const now = 5000;
        const to = await e.setEvolveInto('a', 470, now);
        check('a choice is saved on that Eevee', e.gameState.party[0].evolveInto === 470 && to.toId === 470);
        const refuse = async (fn) => { try { await fn(); return false; } catch { return true; } };
        check('a form that is not Eevee\'s is refused', await refuse(() => e.setEvolveInto('a', 6)));
        check('so is a Pokémon with no choice to make', await refuse(() => e.setEvolveInto('c', 5)));
        check('and one not in the party', await refuse(() => e.setEvolveInto('zz', 134)));

        const loaded = e.normalizeState(JSON.parse(JSON.stringify(e.gameState)));
        check('a reload keeps the choice', loaded.party[0].evolveInto === 470 && loaded.party[0].evolveIntoAt === now);
        const junk = e.normalizeState({ ...e.gameState, party: [{ ...eevee('j'), evolveInto: 'umbreon', evolveIntoAt: -1 }] });
        check('a junk choice is dropped', !('evolveInto' in junk.party[0]) && junk.party[0].evolveIntoAt === 0);

        const remote = JSON.parse(JSON.stringify(e.gameState));
        remote.party[0].evolveInto = 700; remote.party[0].evolveIntoAt = now + 1;
        e.mergeCloudState(remote);
        check('a later choice from another device wins', e.gameState.party[0].evolveInto === 700);
        const stale = JSON.parse(JSON.stringify(e.gameState));
        stale.party[0].evolveInto = 134; stale.party[0].evolveIntoAt = now - 1;
        e.mergeCloudState(stale);
        check('an older one does not', e.gameState.party[0].evolveInto === 700);
    }

    console.log('\n=== the picker ===');
    {
        reset([eevee('a')]);
        const ui = Object.create(FlickemonUI.prototype);
        ui.engine = e;
        ui.config = cfg;
        let done = 0;
        ui.openEvolutionChoice('a', () => done++);
        const btns = [...document.querySelectorAll('.evo-choice-btn')];
        check('it shows all eight forms', btns.length === 8
            && FORMS.every(f => btns.some(b => Number(b.dataset.to) === f)));
        const marked = btns.filter(b => b.classList.contains('on'));
        check('with the one it would become marked', marked.length === 1
            && Number(marked[0].dataset.to) === cfg.evolutionFor(e.gameState.party[0]).toId);
        check('and says that is chance until a choice is made', /picked at random/.test(document.body.textContent));
        btns.find(b => b.dataset.to === '196').click();
        await new Promise(r => setTimeout(r, 0));
        check('picking one saves it', e.gameState.party[0].evolveInto === 196);
        check('and closes the picker', !document.querySelector('.evo-choice') && done === 1);

        ui.openEvolutionChoice('a');
        check('reopened, it shows the choice as the trainer\'s', /your choice/.test(document.body.textContent)
            && document.querySelector('.evo-choice-btn.on').dataset.to === '196');
        document.querySelectorAll('.flickemon-modal-overlay').forEach(o => o.remove());

        reset([{ instanceId: 'c', speciesId: 4, level: 10, totalExp: 1000, megaStones: [] }]);
        ui.openEvolutionChoice('c');
        check('a Pokémon with no choice gets no picker', !document.querySelector('.evo-choice'));
    }

    console.log('\n=== legendaries are rare again ===');
    {
        const roll = (level, { radar = false, shopTier = 0, r }) => {
            reset([{ instanceId: 'p', speciesId: 6, level, totalExp: cfg.expForLevel(level), megaStones: [] }]);
            if (radar) e.gameState.activeReward = { type: cfg.REWARDS.LEGENDARY, expiresAt: Date.now() + 60000, durationMs: 60000 };
            e.gameState.shopBoosts = { [cfg.REWARDS.LEGENDARY]: shopTier };
            const real = Math.random;
            Math.random = () => r;
            try { return e.rollWildPokemon().isLegendary === true; } finally { Math.random = real; }
        };
        const hours = (chance) => 1 / (chance * cfg.ENCOUNTERS_PER_HOUR);
        check('an hour of lectures meets as many wild Pokémon as the battle length says',
            cfg.ENCOUNTERS_PER_HOUR === 60 / cfg.BALANCE_REFERENCE.battleMinutes);
        const base = cfg.LEGENDARY_CHANCE;
        check('one legendary per 100 hours of lectures', Math.abs(hours(base) - 100) < 1e-9, `${hours(base)}h`);
        check('one shiny per 50 hours', Math.abs(hours(cfg.SHINY_CHANCE) - 50) < 1e-9, `${hours(cfg.SHINY_CHANCE)}h`);
        check('a roll under the legendary chance is a legendary', roll(50, { r: base * 0.99 }));
        check('and one over it is not', !roll(50, { r: base * 1.01 }));
        check('never below the level it unlocks at', !roll(cfg.LEGENDARY_MIN_LEVEL - 1, { r: 0 }));
        const radar = base * cfg.REWARD_LEGENDARY_MULTIPLIER;
        check('a Legendary Radar makes it one per 25 hours', Math.abs(hours(radar) - 25) < 1e-9
            && roll(50, { radar: true, r: radar * 0.99 }) && !roll(50, { radar: true, r: radar * 1.01 }));
        const all = Math.min(cfg.MAX_LEGENDARY_CHANCE,
            base * cfg.REWARD_LEGENDARY_MULTIPLIER * cfg.shopBoostMultiplier(cfg.REWARDS.LEGENDARY, cfg.SHOP_MAX_BOOST_TIER));
        check('every boost at once is still one per 5 hours', Math.abs(hours(all) - 5) < 1e-9
            && roll(50, { radar: true, shopTier: cfg.SHOP_MAX_BOOST_TIER, r: all * 0.99 })
            && !roll(50, { radar: true, shopTier: cfg.SHOP_MAX_BOOST_TIER, r: all * 1.01 }), `${hours(all)}h`);
        check('the radar describes itself with the real number',
            cfg.REWARD_INFO[cfg.REWARDS.LEGENDARY].detail.includes(`${cfg.REWARD_LEGENDARY_MULTIPLIER}x`));
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
