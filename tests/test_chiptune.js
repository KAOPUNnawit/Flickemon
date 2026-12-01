// The battle's synthesised music and effects.
//
// No audio is heard here. What is checked is the score (every bar adds up,
// every type has a sound), that a page without Web Audio is left silent
// rather than broken, and that the loop really starts, stops and mutes.
const ROOT = require('path').join(__dirname, '..') + '/';

let pass = 0, fail = 0;
const check = (n, c, d = '') => c
    ? (console.log('  PASS  ' + n), pass++)
    : (console.log('  FAIL  ' + n + (d ? ' -> ' + d : '')), fail++);

const store = {};
global.localStorage = { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
global.document = { visibilityState: 'visible', addEventListener() {} };
global.window = {};
require(ROOT + 'content/flickemon-config.js');
require(ROOT + 'content/flickemon-battle.js');
require(ROOT + 'content/flickemon-chiptune.js');
const Chip = global.window.FlickemonChiptune;
const B = global.window.FlickemonBattle;

console.log('\n=== the score ===');
check('A4 is 440 Hz', Math.abs(Chip.noteHz('A4') - 440) < 1e-9);
check('C5 is 523.25 Hz', Math.abs(Chip.noteHz('C5') - 523.2511) < 0.01);
check('sharps and flats', Math.abs(Chip.noteHz('G#5') - Chip.noteHz('Ab5')) < 1e-9);
check('the intro is two full bars', Chip.SONG.intro.lead.steps === Chip.SONG.intro.chords.length * 16,
    Chip.SONG.intro.lead.steps);
check('the loop is eight full bars', Chip.SONG.loop.lead.steps === Chip.SONG.loop.chords.length * 16,
    Chip.SONG.loop.lead.steps);
check('every note is a real note', [...Chip.SONG.intro.lead.notes, ...Chip.SONG.loop.lead.notes]
    .every(([, n]) => Chip.noteHz(n) > 0));
const types = [...new Set(B.MOVES.map(m => m.type)), 'typeless'];
check('every move type has an attack sound', types.every(t => Chip.TYPE_SOUND[t]),
    types.filter(t => !Chip.TYPE_SOUND[t]).join(','));

console.log('\n=== no Web Audio ===');
{
    const chip = new Chip();
    let threw = false;
    try { chip.playBgm(); chip.sfx('hit'); chip.jingle('victory'); chip.stopBgm(); } catch { threw = true; }
    check('a page without it stays silent and does not throw', !threw && !chip.bgmPlaying);
}

console.log('\n=== with Web Audio ===');
{
    const started = [];
    const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
                           setTargetAtTime(v) { this.value = v; }, cancelScheduledValues() {} });
    const node = () => ({ connect(n) { return n || this; }, gain: param(), frequency: param(), type: '' });
    class FakeCtx {
        constructor() { this.currentTime = 0; this.state = 'running'; this.sampleRate = 8000; this.destination = node(); }
        createGain() { return node(); }
        createBiquadFilter() { return node(); }
        createOscillator() { const o = node(); o.start = (t) => started.push(['osc', t]); o.stop = () => {}; o.setPeriodicWave = () => {}; return o; }
        createBufferSource() { const s = node(); s.start = (t) => started.push(['noise', t]); s.stop = () => {}; return s; }
        createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
        createPeriodicWave() { return {}; }
        resume() { return Promise.resolve(); }
        suspend() { return Promise.resolve(); }
    }
    global.window.AudioContext = FakeCtx;
    const chip = new Chip();
    chip.playBgm();
    check('the loop starts', chip.bgmPlaying && started.length > 0, started.length);
    const first = started.length;
    chip.playBgm();
    check('starting it twice does not double it', started.length === first);
    chip.ctx.currentTime = 2;
    // The scheduler runs on a timer; run it by hand rather than waiting.
    clearInterval(chip.bgmTimer);
    chip.stopBgm();
    check('and stops', !chip.bgmPlaying);

    chip.setMuted(true);
    check('muting silences the mix', chip.master.gain.value === 0);
    check('and is remembered on this device', new Chip().muted === true);
    chip.setMuted(false);
    check('unmuting brings it back', chip.master.gain.value > 0 && new Chip().muted === false);

    const before = started.length;
    for (const name of ['select', 'hit', 'hit-super', 'hit-weak', 'crit', 'miss', 'faint', 'heal',
                        'stat-up', 'stat-down', 'status', 'sendout', 'mega']) chip.sfx(name);
    for (const t of types) chip.sfx('attack', { type: t });
    chip.jingle('victory'); chip.jingle('defeat');
    check('every effect and jingle makes a sound', started.length - before > types.length + 13, started.length - before);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
