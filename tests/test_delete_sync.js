/**
 * An administrator's delete, as it reaches every tab and every computer.
 * ──────────────────────────────────────────────────────────────────────
 * test_save_slots.js holds the engine's rules one at a time, and test_rules.mjs
 * runs the server's. This puts the real engine and content script on several
 * computers and tabs (see flick-sim.js) against one model of the cloud save,
 * and asks the question an admin asks: once deleted, does the game stay gone?
 *
 * The ways it came back:
 *   - another Flick tab on the same computer still held the game in memory and
 *     wrote it back to this computer's storage, where the next tab opened found
 *     it;
 *   - a computer still holding a copy from before save slots -- with no run
 *     name -- was opened after the admin started again, adopted the new run
 *     because the slot no longer said "wiped", merged the deleted game into it
 *     and pushed it to every device;
 *   - another computer's save screen listed its own copy of the deleted game.
 */
const { World } = require('./flick-sim.js');

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const ADMIN = 'uid-admin';
const SAVE = 'flickemon_ext_save_v2';
const clone = v => JSON.parse(JSON.stringify(v));
const species = state => ((state && state.party) || []).map(p => p.speciesId).sort((x, y) => x - y).join(',');
const cloudSave = (w, slot = 1) => (w.cloud.docs.get(ADMIN + '/' + slot) || {}).state || null;
const errors = w => w.clock.errors.concat(w.errors).map(String);

/** The worker answers on the simulated clock, so a call finishes only as it runs. */
async function settled(w, promise, ms = 3000) {
    await w.advance(ms);
    return promise;
}

/** An administrator's computer with a game in slot 1. */
async function setup() {
    const w = new World();
    w.cloud.admins.add(ADMIN);
    const pc = w.device('pc', { account: ADMIN });
    const a = await pc.openTab();
    await settled(w, a.engine.signIn());
    await a.engine.chooseStarter(4);
    await w.minutes(1);
    return { w, pc, a };
}

(async () => {

console.log('\n=== deleted in one tab, gone from every tab on the computer ===');
{
    const { w, pc, a } = await setup();
    const b = await pc.openTab();
    await w.minutes(1);
    check('the model has two tabs holding the game', species(b.engine.gameState) === '4');

    await settled(w, a.engine.adminDeleteSlot(1));
    await w.advance(5000);
    check('the tab that deleted it lets it go', !a.engine.gameState.hasStarted);
    check('the other tab lets go within seconds, not at its next pull',
        !b.engine.gameState.hasStarted, species(b.engine.gameState));
    await w.minutes(2);
    check('nothing writes the game back to this computer', !(pc.storage.data[SAVE] || {}).hasStarted);
    // Looked at as the tab loads, before its own first pull could put it right.
    const c = await pc.openTab();
    check('a tab opened afterwards does not show it, even for a moment', !c.engine.gameState.hasStarted);
    check('and the cloud stays empty', !(cloudSave(w) && cloudSave(w).hasStarted));
    check('without an error', errors(w).length === 0, errors(w).join(' | '));
}
{
    // The other tab as it was: nothing told it, and it wrote what it held.
    const { w, pc, a } = await setup();
    const b = await pc.openTab();
    await w.minutes(1);
    b.engine.runConflict = () => false;
    await settled(w, a.engine.adminDeleteSlot(1));
    await w.minutes(2);
    const c = await pc.openTab();
    check('as before, the other tab wrote the deleted game back, and the next tab opened with it -- the model reaches the bug',
        c.engine.gameState.hasStarted && species(c.engine.gameState) === '4', species(c.engine.gameState));
}

console.log('\n=== deleted on one computer, gone from the others ===');
{
    const { w, a } = await setup();
    const laptop = w.device('laptop', { account: ADMIN });
    const l = await laptop.openTab();
    await w.minutes(2);
    check('the model has the laptop holding the game', species(l.engine.gameState) === '4');
    await settled(w, a.engine.adminDeleteSlot(1));

    const listing = await settled(w, l.engine.listSaveSlots());
    check('the laptop\'s save screen shows the slot empty, at once',
        listing.slots[0].hasStarted === false, JSON.stringify(listing.slots[0]));
    check('and the laptop has let the game go', !l.engine.gameState.hasStarted);
    await w.minutes(6);
    check('the cloud never gets it back', !(cloudSave(w) && cloudSave(w).hasStarted));
}
{
    const { w, a } = await setup();
    const laptop = w.device('laptop', { account: ADMIN });
    const l = await laptop.openTab();
    await w.minutes(2);
    await settled(w, a.engine.adminDeleteSlot(1));
    // Left alone, the laptop finds out at its next pull.
    await w.minutes(6);
    check('a laptop left alone lets it go at its next pull', !l.engine.gameState.hasStarted);
    check('and nothing it pushed brought it back', !(cloudSave(w) && cloudSave(w).hasStarted));
}

console.log('\n=== a copy from before save slots does not bring it back ===');
{
    // The game as a build from before save slots kept it on another computer:
    // the same game, with no run name. Opened after the admin has started
    // again, by which time the slot no longer says it was wiped.
    const resurrect = async (adopt) => {
        const { w, a } = await setup();
        const legacy = clone(a.engine.gameState);
        delete legacy.saveGeneration; delete legacy.saveGenerationConfirmed; delete legacy.saveGenerationAt;
        await settled(w, a.engine.adminDeleteSlot(1));
        await a.engine.chooseStarter(1);
        await w.minutes(2);
        const old = w.device('old-profile', { account: ADMIN });
        old.storage.data[SAVE] = legacy;
        const t = await old.openTab();
        if (adopt) t.engine.adoptGeneration = adopt;
        await w.minutes(8);
        return { cloud: species(cloudSave(w)), there: species(t.engine.gameState), w };
    };
    const now = await resurrect(null);
    check('the old copy is let go, and the computer joins the new game',
        now.there === '1', now.there);
    check('the cloud holds only the new game', now.cloud === '1', now.cloud);
    check('without an error', errors(now.w).length === 0, errors(now.w).join(' | '));

    // adoptGeneration as it was: a copy with no run name joined whatever run
    // the cloud had unless the slot still said "wiped".
    const before = await resurrect(function (res) {
        const local = this.gameState.saveGeneration;
        const cloud = res.generation || null;
        if (cloud) {
            const deleted = local ? local !== cloud
                : (res.wiped && Boolean(this.gameState.ownerUid) && this.gameState.hasStarted);
            const written = deleted ? this.letGoOfDeletedRun() : null;
            this.gameState.saveGeneration = cloud;
            return written;
        }
        if (!local) this.gameState.saveGeneration = this.newGeneration();
        return null;
    });
    check('as before, the deleted game was merged into the new one and pushed -- the model reaches the bug',
        before.cloud === '1,4', before.cloud);
}

console.log('\n=== deleting a slot another tab is playing ===');
{
    const { w, pc, a } = await setup();
    const b = await pc.openTab();
    await w.advance(2000);
    await settled(w, b.engine.switchSlot(2));
    await b.engine.chooseStarter(7);
    await w.minutes(1);
    check('the model has a second tab playing slot 2', b.engine.activeSlot === 2 && species(b.engine.gameState) === '7');

    await settled(w, a.engine.adminDeleteSlot(2));
    await w.advance(5000);
    check('that tab lets slot 2 go', !b.engine.gameState.hasStarted, species(b.engine.gameState));
    check('this computer keeps it empty', !(pc.storage.data[SAVE + ':slot2'] || {}).hasStarted);
    check('the slot being played here is untouched', species(a.engine.gameState) === '4');
    await w.minutes(6);
    check('and the cloud keeps slot 2 empty', !(cloudSave(w, 2) && cloudSave(w, 2).hasStarted));
}

console.log('\n=== only an administrator ===');
{
    const w = new World();
    const pc = w.device('pc', { account: 'uid-student' });
    const a = await pc.openTab();
    await settled(w, a.engine.signIn());
    await a.engine.chooseStarter(4);
    await w.minutes(1);
    const refused = await settled(w, a.engine.adminDeleteSlot(1).then(() => null, err => err.message));
    check('a student\'s delete is refused by the server, and says so',
        refused && /not an administrator/.test(refused), String(refused));
    check('and the game is untouched, here and in the cloud',
        species(a.engine.gameState) === '4' && species(w.cloud.docs.get('uid-student/1').state) === '4');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

})().catch(err => { console.error(err); console.log(`\n${pass} passed, ${fail + 1} failed`); process.exit(1); });
