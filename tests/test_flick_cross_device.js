/**
 * "Studied on another device", when the other device is another computer.
 * ───────────────────────────────────────────────────────────────────────
 * A student with Flickémon on two computers -- a laptop and a desktop, or two
 * Chrome profiles -- signed in to one account. The laptop pays its own
 * watching live; the desktop sees the same progress on Flick's page the moment
 * it is posted, and hears about the laptop's watching only from the laptop's
 * next push. Paid on sight, everything watched on one computer was paid again
 * on the other as "studied on another device".
 *
 * Runs the real engine and content script on both computers (see flick-sim.js)
 * against a shared model of the cloud save, with a phone that has no extension
 * for the studying that SHOULD be paid.
 */
const { World } = require('./flick-sim.js');

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const paid = device => Number(device.totalPaid().toFixed(2));
const errors = w => w.clock.errors.concat(w.errors).map(String);

/** The worker answers on the simulated clock, so a sign-in finishes only as it runs. */
async function signIn(w, tab) {
    const done = tab.engine.signIn();
    await w.advance(3000);
    return done;
}

/**
 * A laptop and a desktop, both signed in as one student, a game started on the
 * laptop, and -- unless asked otherwise -- the desktop already open on the
 * course. `asBefore` takes the desktop's hold away, as it was.
 */
async function setup({ desktopOpen = true, phone = false, asBefore = false } = {}) {
    const w = new World();
    const laptop = w.device('laptop', { account: 'uid-alice' });
    const desktop = w.device('desktop', { account: 'uid-alice' });
    const a = await laptop.openTab();
    await w.advance(1000);
    await signIn(w, a);
    await a.engine.chooseStarter(1);
    await w.minutes(2);
    let b = null;
    if (desktopOpen) {
        b = await desktop.openTab();
        await signIn(w, b);
        await w.minutes(3);
        if (asBefore) {
            b.engine.config.FLICK_STABLE_MS = 0;
            b.engine.config.FLICK_PUSH_GRACE_MS = -Infinity;
        }
    }
    const handset = phone ? await w.device('phone', { extension: false }).openTab() : null;
    return { w, laptop, desktop, a, b, phone: handset };
}

(async () => {

console.log('\n=== the desktop does not pay what the laptop watched ===');
{
    const { w, laptop, desktop, a, b } = await setup();
    check('the model shares one run between the two computers',
        b.engine.gameState.hasStarted && b.engine.gameState.saveGeneration === a.engine.gameState.saveGeneration);
    const writes = w.cloud.writes;
    a.open(101); await w.advance(1000); a.play(); await w.minutes(25); a.pause(); await w.minutes(10);
    check('twenty-five minutes on the laptop, with the desktop open on the course: nothing paid there',
        paid(desktop) === 0 && paid(laptop) === 0, JSON.stringify(desktop.paid));
    check('for a handful of writes', w.cloud.writes - writes <= 10, String(w.cloud.writes - writes));
    check('without an error', errors(w).length === 0, errors(w).join(' | '));
}
{
    const { w, desktop, a } = await setup({ asBefore: true });
    a.open(101); await w.advance(1000); a.play(); await w.minutes(25); a.pause(); await w.minutes(10);
    check('paid on sight, as before, the same twenty-five minutes ARE paid -- the model reaches the bug',
        paid(desktop) > 15, String(paid(desktop)));
}
{
    // Into a background tab, still playing, then paused much later.
    const { w, laptop, desktop, a } = await setup();
    a.open(102); await w.advance(1000); a.play(); await w.minutes(5);
    a.hide(); await w.minutes(15); a.pause(); await w.minutes(10);
    check('nor when the laptop plays on in a background tab', paid(desktop) === 0 && paid(laptop) === 0,
        JSON.stringify(desktop.paid));
}

console.log('\n=== moving from one computer to the other ===');
{
    const { w, laptop, desktop, a } = await setup({ desktopOpen: false });
    a.open(101); await w.advance(1000); a.play(); await w.minutes(20); a.pause();
    await w.advance(20000);
    const b = await desktop.openTab(); await signIn(w, b); await w.minutes(10);
    check('paused on the laptop, opened on the desktop twenty seconds later: nothing paid',
        paid(desktop) === 0 && paid(laptop) === 0, JSON.stringify(desktop.paid));
}
{
    const { w, laptop, desktop, a } = await setup({ desktopOpen: false });
    a.open(101); await w.advance(1000); a.play(); await w.minutes(20);
    a.close(); await w.minutes(1);
    const b = await desktop.openTab(); await signIn(w, b); await w.minutes(10);
    check('the laptop\'s tab closed mid-lecture, the desktop opened a minute later: nothing paid',
        paid(desktop) === 0 && paid(laptop) === 0, JSON.stringify(desktop.paid));
}
{
    // What is left: a computer that stops without a word -- a lid shut, a
    // crash -- never sends the push it owed, and up to one push interval of
    // its watching is paid on the other computer. Pausing, closing the tab or
    // switching away first all push.
    const { w, desktop, a } = await setup();
    a.open(101); await w.advance(1000); a.play(); await w.minutes(20);
    a.close({ abrupt: true });
    await w.minutes(15);
    check('a laptop shut mid-lecture leaves at most its last five minutes to be paid elsewhere',
        paid(desktop) <= 5.5, String(paid(desktop)));
}

console.log('\n=== a phone, which has no Flickémon, is still paid ===');
{
    const { w, laptop, desktop, a, phone } = await setup({ phone: true });
    a.close(); await w.minutes(1);
    phone.open(102); await w.advance(1000); phone.play(); await w.minutes(20); phone.pause();
    const stopped = w.clock.now;
    await w.minutes(10);
    check('twenty minutes on the phone, with the desktop open, are paid there',
        paid(desktop) >= 19 && paid(desktop) <= 20.5, String(paid(desktop)));
    check('once', desktop.paid.length === 1, JSON.stringify(desktop.paid));
    const at = desktop.paid.length ? (desktop.paid[0].at - stopped) / 1000 : -1;
    check('a minute or two after the phone stops, not while it plays', at >= 60 && at <= 300, String(at));
    await laptop.openTab(); await w.minutes(10);
    check('and the laptop, opened afterwards, pays nothing more', paid(laptop) === 0, JSON.stringify(laptop.paid));
}
{
    const { w, laptop, a, phone } = await setup({ desktopOpen: false, phone: true });
    a.close(); await w.minutes(1);
    phone.open(103); await w.advance(1000); phone.play(); await w.minutes(15); phone.pause();
    await w.minutes(5);
    const opened = w.clock.now;
    const back = await laptop.openTab(); await w.minutes(10);
    check('the phone\'s quarter hour is paid when the laptop is opened again',
        paid(laptop) >= 14 && paid(laptop) <= 15.5, String(paid(laptop)));
    const at = laptop.paid.length ? (laptop.paid[0].at - opened) / 1000 : -1;
    check('once the page has seen it stand still and asked the cloud, not on the first look',
        at >= 85 && at <= 240, String(at));
    check('and the student is told', back.notices.some(n => n.credited > 0), JSON.stringify(back.notices));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

})().catch(err => { console.error(err); console.log(`\n${pass} passed, ${fail + 1} failed`); process.exit(1); });
