// Choosing the four moves a Pokémon battles with.
//
// The choice lives on the party member, survives a reload and a sync, reaches
// the battle team, and never lets a Pokémon fight with a move it cannot learn.
const ROOT = require('path').join(__dirname, '..') + '/';
const { parseHTML } = require('linkedom');

const { window: dom, document } = parseHTML('<!doctype html><html><body></body></html>');
global.window = { addEventListener() {} };
global.document = document;
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-custom.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-engine.js');
require(ROOT + 'content/flickemon-moves.js');

const cfg = global.window.FlickemonConfig;
const B = global.window.FlickemonBattle;
const e = global.window.flickemonEngine;
const Editor = global.window.FlickemonMoveEditor;

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);
const flush = () => new Promise(r => setTimeout(r, 0));

/** A Charmander at 20 and a Charizard at 45 on a team, nothing chosen yet. */
function reset() {
    e.gameState = e.createEmptyState();
    e.gameState.party = [
        { instanceId: 'c', speciesId: 4, level: 20, totalExp: cfg.expForLevel(20), shiny: false, megaStones: [] },
        { instanceId: 'z', speciesId: 6, level: 45, totalExp: cfg.expForLevel(45), shiny: false, megaStones: [] },
    ];
    e.gameState.activeInstanceId = 'c';
    e.gameState.pvpTeamIds = ['c', 'z'];
    e.saveGameState = async () => {};
    e.emitState = () => {};
}
const member = (id) => e.gameState.party.find(p => p.instanceId === id);
const fighting = (id) => {
    const pk = member(id);
    return B.toCombatant(pk, cfg.getSpeciesById(pk.speciesId), cfg).moves.map(m => m.id);
};

(async () => {
    console.log('\n=== what can be learned ===');
    {
        const charizard = cfg.getSpeciesById(6);
        const { learnable, locked } = B.learnableMoves(charizard, 45);
        check('its own types and Normal', learnable.every(m => ['fire', 'flying', 'normal'].includes(m.type)));
        check('both of its types are offered', learnable.some(m => m.type === 'fire') && learnable.some(m => m.type === 'flying'));
        check('nothing above the level rule', learnable.every(m => (m.power || 0) <= Math.max(40, 45 * 2.2)));
        check('stronger moves wait for the level they unlock at', locked.length > 0
            && locked.every(m => m.unlocksAt > 45), JSON.stringify(locked.map(m => [m.id, m.unlocksAt])));
        check('each move once', new Set(learnable.map(m => m.id)).size === learnable.length);
        check('the unlock level is the same rule getMovesetFor uses',
            B.moveUnlockLevel(B.getMove('fire-blast')) === Math.ceil(110 / 2.2)
            && B.moveUnlockLevel(B.getMove('sleep-powder')) === 25);
    }

    console.log('\n=== choosing ===');
    reset();
    {
        const before = fighting('z');
        const set = e.getMoveset('z');
        check('a Pokémon nobody customised fights with the recommended four',
            JSON.stringify(set.moves.map(m => m.id)) === JSON.stringify(B.getMovesetFor(cfg.getSpeciesById(6), 45).map(m => m.id))
            && set.custom === false && JSON.stringify(before) === JSON.stringify(set.moves.map(m => m.id)));

        await e.setMoves('z', ['ember', 'quick-attack', 'swords-dance']);
        check('the chosen moves are what it battles with, in order',
            JSON.stringify(fighting('z')) === JSON.stringify(['ember', 'quick-attack', 'swords-dance']), JSON.stringify(fighting('z')));
        check('and are called its own choice', e.getMoveset('z').custom === true);
        check('the PVP team carries them', JSON.stringify(e.buildPvpTeam(6).find(c => c.speciesId === 6).moves.map(m => m.id))
            === JSON.stringify(['ember', 'quick-attack', 'swords-dance']));
        check('each with full PP', e.buildPvpTeam(6).find(c => c.speciesId === 6).moves.every(m => m.ppLeft === m.pp));

        await e.setMoves('z', ['hydro-pump', 'ember', 'not-a-move', 'ember']);
        check('moves it cannot learn are dropped, and repeats', JSON.stringify(member('z').moves) === JSON.stringify(['ember']),
            JSON.stringify(member('z').moves));

        await e.setMoves('z', ['ember', 'gust', 'tackle', 'growl', 'quick-attack']);
        check('never more than four', member('z').moves.length === 4);

        await e.setMoves('z', []);
        check('an empty choice goes back to the recommended four', !('moves' in member('z'))
            && e.getMoveset('z').custom === false);

        let threw = false;
        try { await e.setMoves('nobody', ['ember']); } catch { threw = true; }
        check('a Pokémon not in the party is refused', threw);
    }

    console.log('\n=== evolving and levelling ===');
    reset();
    {
        // Charmander is pure fire; the choice includes a Normal and a Fire move.
        await e.setMoves('c', ['ember', 'tackle']);
        member('c').speciesId = 5;     // Charmeleon: still fire
        check('an evolution that keeps the types keeps the moves',
            JSON.stringify(fighting('c')) === JSON.stringify(['ember', 'tackle']));

        // A stored move the species cannot use any more is skipped, not fought with.
        member('c').moves = ['water-gun', 'tackle'];
        check('a stored move it can no longer use is skipped', JSON.stringify(fighting('c')) === JSON.stringify(['tackle']));
        member('c').moves = ['water-gun'];
        check('and with nothing usable left it falls back to the recommended four', fighting('c').length === 4
            && !fighting('c').includes('water-gun'));
    }

    console.log('\n=== saving and syncing ===');
    reset();
    {
        await e.setMoves('z', ['ember', 'gust'], 1000);
        const saved = JSON.parse(JSON.stringify(e.gameState));
        const loaded = e.normalizeState(saved);
        check('a reload keeps the choice', JSON.stringify(loaded.party.find(p => p.instanceId === 'z').moves)
            === JSON.stringify(['ember', 'gust']));

        const junk = e.normalizeState({ ...saved, party: [{ ...saved.party[1], moves: [1, 'ember', 'ember', null, 'a', 'b', 'c', 'd'] }] });
        check('junk in a stored choice is cleaned, at most four kept',
            JSON.stringify(junk.party[0].moves) === JSON.stringify(['ember', 'a', 'b', 'c']), JSON.stringify(junk.party[0].moves));

        // Another device changed its mind later.
        const remote = JSON.parse(JSON.stringify(e.gameState));
        remote.party.find(p => p.instanceId === 'z').moves = ['wing-attack'];
        remote.party.find(p => p.instanceId === 'z').movesAt = 2000;
        e.mergeCloudState(remote);
        check('a later choice from another device wins', JSON.stringify(member('z').moves) === JSON.stringify(['wing-attack']),
            JSON.stringify(member('z').moves));

        const stale = JSON.parse(JSON.stringify(e.gameState));
        stale.party.find(p => p.instanceId === 'z').moves = ['tackle'];
        stale.party.find(p => p.instanceId === 'z').movesAt = 1500;
        e.mergeCloudState(stale);
        check('an older one does not', JSON.stringify(member('z').moves) === JSON.stringify(['wing-attack']));
    }

    console.log('\n=== the editor ===');
    reset();
    {
        const ui = {
            createModalOverlay(title) {
                const overlay = document.createElement('div');
                overlay.innerHTML = `<h2>${title}</h2><button class="flickemon-modal-close"></button><div class="body"></div>`;
                document.body.appendChild(overlay);
                return { overlay, body: overlay.querySelector('.body') };
            },
            closeModal(overlay) { overlay.remove(); },
        };
        let closed = 0;
        const ed = new Editor(e, ui);
        ed.open('z', { onClose: () => closed++ });
        const $ = (s) => document.querySelector(s);
        const $$ = (s) => [...document.querySelectorAll(s)];
        const text = () => document.body.textContent.replace(/\s+/g, ' ');

        check('it shows the four it fights with', $$('.moves-slot[data-slot]').length === 4);
        check('labelled as recommended', /Recommended/.test(text()));
        check('it lists what it can learn now', $$('.moves-list:not(.locked) .moves-row').length
            === B.learnableMoves(cfg.getSpeciesById(6), 45).learnable.length);
        check('and what it learns later, with the level', /LEARNS LATER/.test(text()) && /Lv50/.test(text()), text().slice(-300));
        check('it says what each move does', /power/.test($('.moves-slot-hint').textContent));

        // Full: adding needs a slot picked first, and says so.
        const spare = $$('.moves-row[data-id]').find(b => !b.classList.contains('on'));
        spare.click();
        await flush();
        check('with four already, it asks which one to swap out', /Tap one of the four/.test($('.moves-hint').textContent));

        $$('.moves-slot[data-slot]')[1].click();
        await flush();
        check('a picked slot is marked', $$('.moves-slot[data-slot]')[1].classList.contains('selected'));
        const swapIn = $$('.moves-row[data-id]').find(b => !b.classList.contains('on'));
        const swapId = swapIn.dataset.id;
        swapIn.click();
        await flush(); await flush();
        check('then the move swaps into that slot', member('z').moves && member('z').moves[1] === swapId,
            JSON.stringify(member('z').moves));
        check('and the screen calls it your choice', /Your choice/.test(text()));

        $$('.moves-slot-remove')[0].click();
        await flush(); await flush();
        check('a move can be taken out', member('z').moves.length === 3);

        $('.moves-reset').click();
        await flush(); await flush();
        check('USE RECOMMENDED MOVES goes back', !('moves' in member('z')) && /Recommended/.test(text()));

        // Down to one: the last move cannot be removed.
        await e.setMoves('z', ['ember']);
        ed.render();
        check('the last move has no remove button', $$('.moves-slot-remove').length === 0);
        $$('.moves-row.on')[0].click();
        await flush();
        check('and pressing it in the list explains why it stays', /at least one move/.test($('.moves-hint').textContent)
            && member('z').moves.length === 1);

        $('.flickemon-modal-close').click();
        check('closing tells whoever opened it', closed === 1);
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})();
