/**
 * Flickémon Chiptune
 * ──────────────────
 * The battle's own music and sound effects, synthesised with Web Audio: two
 * pulse channels, a triangle bass and a noise channel, the palette of an 8-bit
 * handheld. Nothing is downloaded and nothing is sampled. Every note here was
 * written for this extension, so there is no recording to license and no
 * network request that can stall a battle.
 *
 * A YouTube battle theme set in flickemon-playlist.js still wins over the loop
 * (see FlickemonBattleScene.startMusic); the effects and jingles play either way.
 *
 * One AudioContext for the page, created on first use. Browsers only let audio
 * start after the page has been clicked, and every battle is reached by a
 * click, so the context is always allowed to run by the time it is needed.
 */

const CHIP_STORAGE_KEY = 'flickemon_battle_sound_v1';

/** 'C#5' -> Hz. Rests are null. */
function noteHz(name) {
    if (!name) return null;
    const m = /^([A-G])(#|b)?(\d)$/.exec(name);
    if (!m) return null;
    const semis = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]]
        + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    const midi = (Number(m[3]) + 1) * 12 + semis;
    return 440 * Math.pow(2, (midi - 69) / 12);
}

/** A melody written as "note:steps" pairs, a step being a sixteenth note. */
function phrase(text) {
    const out = [];
    let at = 0;
    for (const token of text.trim().split(/\s+/)) {
        const [note, len] = token.split(':');
        const steps = Number(len) || 1;
        if (note !== '-') out.push([at, note, steps]);
        at += steps;
    }
    return { notes: out, steps: at };
}

// ─────────────────────────── The battle loop ───────────────────────────
//
// A minor, 150 bpm. Two bars of intro, then A and B sections of four bars
// each, looping A-B for as long as the battle lasts.

const CHORDS = {
    Am: ['A', 'C', 'E'], F: ['F', 'A', 'C'], G: ['G', 'B', 'D'], E: ['E', 'G#', 'B'], Dm: ['D', 'F', 'A'],
};

const SONG = {
    bpm: 150,
    intro: {
        chords: ['E', 'E'],
        lead: phrase('B4:4 C5:4 D5:4 D#5:4 E5:12 -:4'),
    },
    loop: {
        chords: ['Am', 'F', 'G', 'E', 'F', 'G', 'Am', 'E'],
        lead: phrase(`
            E5:2 A5:2 B5:2 C6:4 B5:2 A5:2 E5:2
            F5:2 A5:2 C6:4 A5:2 F5:2 E5:4
            G5:2 B5:2 D6:4 C6:2 B5:2 G5:4
            G#5:4 B5:4 E6:6 D6:2
            A5:6 G5:2 F5:4 E5:4
            D5:4 G5:4 B5:4 D6:4
            C6:6 B5:2 A5:4 E5:4
            E5:2 F5:2 G#5:2 A5:2 B5:4 G#5:4`),
    },
};

const VICTORY = { bpm: 168, lead: phrase('G4:1 C5:1 E5:1 G5:3 E5:1 G5:1 C6:8'), bass: 'C3', chord: ['E5', 'G5'] };
const DEFEAT = { bpm: 96, lead: phrase('A4:3 G4:3 F4:3 E4:8'), bass: 'A2', chord: null };

// What each type's attack sounds like. A table rather than a branch per type,
// so a new type is one line: a noise sweep (filtered hiss), a tone sweep, or
// a run of blips.
const TYPE_SOUND = {
    normal:   { noise: 'lowpass', from: 1800, to: 300, dur: 0.18 },
    fire:     { noise: 'lowpass', from: 2400, to: 200, dur: 0.45 },
    water:    { blips: [520, 660, 440, 780, 600], wave: 'sine', gap: 0.05 },
    electric: { tone: 'sawtooth', from: 220, to: 1400, dur: 0.3, wobble: 38 },
    grass:    { noise: 'bandpass', from: 3000, to: 1200, dur: 0.3 },
    ice:      { blips: [1568, 1976, 2349, 1760], wave: 'triangle', gap: 0.05 },
    fighting: { noise: 'lowpass', from: 900, to: 120, dur: 0.14 },
    poison:   { blips: [300, 240, 330, 200], wave: 'square', gap: 0.07 },
    ground:   { noise: 'lowpass', from: 400, to: 60, dur: 0.5 },
    flying:   { noise: 'bandpass', from: 600, to: 2800, dur: 0.35 },
    psychic:  { tone: 'sine', from: 400, to: 1200, dur: 0.5, wobble: 9 },
    bug:      { tone: 'square', from: 900, to: 700, dur: 0.25, wobble: 60 },
    rock:     { noise: 'lowpass', from: 700, to: 90, dur: 0.3 },
    ghost:    { tone: 'triangle', from: 500, to: 160, dur: 0.55, wobble: 6 },
    dragon:   { tone: 'sawtooth', from: 160, to: 90, dur: 0.45, wobble: 14 },
    dark:     { tone: 'square', from: 300, to: 110, dur: 0.3 },
    steel:    { blips: [1320, 1320, 990], wave: 'square', gap: 0.06 },
    fairy:    { blips: [1047, 1319, 1568, 2093], wave: 'sine', gap: 0.06 },
    typeless: { noise: 'lowpass', from: 1800, to: 300, dur: 0.18 },
};

class FlickemonChiptune {
    constructor() {
        this.ctx = null;
        this.muted = false;
        this.bgmTimer = null;
        try { this.muted = localStorage.getItem(CHIP_STORAGE_KEY) === 'muted'; } catch { /* private window */ }
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', () => {
                if (!this.ctx) return;
                // A hidden tab throttles timers to once a second, which would
                // stutter the sequencer; pause the clock with the tab instead.
                if (document.visibilityState === 'hidden') this.ctx.suspend().catch(() => {});
                else this.ctx.resume().catch(() => {});
            });
        }
    }

    static shared() {
        if (!FlickemonChiptune.instance) FlickemonChiptune.instance = new FlickemonChiptune();
        return FlickemonChiptune.instance;
    }

    /** The context and the mixer, built on first use. Null where Web Audio is missing. */
    ensure() {
        if (this.ctx) {
            if (this.ctx.state === 'suspended' && document.visibilityState !== 'hidden') this.ctx.resume().catch(() => {});
            return this.ctx;
        }
        const Ctx = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
        if (!Ctx) return null;
        const ctx = new Ctx();
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.3;
        this.master.connect(ctx.destination);
        this.bgmBus = ctx.createGain();
        this.bgmBus.gain.value = 0.55;
        this.bgmBus.connect(this.master);
        this.sfxBus = ctx.createGain();
        this.sfxBus.gain.value = 0.9;
        this.sfxBus.connect(this.master);
        this.pulse25 = this.pulseWave(0.25);
        this.pulse50 = this.pulseWave(0.5);
        const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
        const data = noise.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        this.noiseBuffer = noise;
        return ctx;
    }

    /** A pulse wave of the given duty cycle, from its Fourier series. */
    pulseWave(duty) {
        const n = 32;
        const real = new Float32Array(n), imag = new Float32Array(n);
        for (let k = 1; k < n; k++) {
            real[k] = Math.sin(2 * Math.PI * k * duty) / (k * Math.PI);
            imag[k] = (1 - Math.cos(2 * Math.PI * k * duty)) / (k * Math.PI);
        }
        return this.ctx.createPeriodicWave(real, imag);
    }

    setMuted(muted) {
        this.muted = Boolean(muted);
        try { localStorage.setItem(CHIP_STORAGE_KEY, this.muted ? 'muted' : 'on'); } catch { /* not kept */ }
        if (this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.3, this.ctx.currentTime, 0.02);
    }

    // ─────────────────────────── Voices ───────────────────────────

    /** One note on an oscillator, with a short attack and release so it never clicks. */
    tone(bus, { wave = 'square', hz, at, dur, gain = 0.2, toHz = null, wobble = 0 }) {
        const ctx = this.ctx;
        const osc = ctx.createOscillator();
        if (wave === 'pulse25') osc.setPeriodicWave(this.pulse25);
        else if (wave === 'pulse50') osc.setPeriodicWave(this.pulse50);
        else osc.type = wave;
        osc.frequency.setValueAtTime(hz, at);
        if (toHz) osc.frequency.exponentialRampToValueAtTime(Math.max(20, toHz), at + dur);
        if (wobble) {
            const lfo = ctx.createOscillator();
            const depth = ctx.createGain();
            lfo.frequency.value = wobble;
            depth.gain.value = hz * 0.06;
            lfo.connect(depth).connect(osc.frequency);
            lfo.start(at); lfo.stop(at + dur + 0.05);
        }
        const env = ctx.createGain();
        env.gain.setValueAtTime(0.0001, at);
        env.gain.linearRampToValueAtTime(gain, at + 0.008);
        env.gain.setValueAtTime(gain, Math.max(at + 0.008, at + dur - 0.03));
        env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        osc.connect(env).connect(bus);
        osc.start(at);
        osc.stop(at + dur + 0.02);
    }

    /** Filtered noise: drums, hits, whooshes. */
    noise(bus, { at, dur, gain = 0.2, filter = 'lowpass', from = 2000, to = null }) {
        const ctx = this.ctx;
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuffer;
        const f = ctx.createBiquadFilter();
        f.type = filter;
        f.frequency.setValueAtTime(from, at);
        if (to) f.frequency.exponentialRampToValueAtTime(Math.max(20, to), at + dur);
        const env = ctx.createGain();
        env.gain.setValueAtTime(gain, at);
        env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        src.connect(f).connect(env).connect(bus);
        src.start(at, Math.random() * 0.5);
        src.stop(at + dur + 0.02);
    }

    // ─────────────────────────── Music ───────────────────────────

    /** Starts the battle loop. Calling it again while it plays does nothing. */
    playBgm() {
        if (this.bgmTimer || !this.ensure()) return;
        const step = 60 / SONG.bpm / 4;
        const sections = [SONG.intro, SONG.loop];
        let section = 0, bar = 0, stepInBar = 0;
        let next = this.ctx.currentTime + 0.1;
        this.bgmBus.gain.cancelScheduledValues(this.ctx.currentTime);
        this.bgmBus.gain.setValueAtTime(0.55, this.ctx.currentTime);

        const schedule = () => {
            while (next < this.ctx.currentTime + 0.15) {
                const sec = sections[section];
                const chord = CHORDS[sec.chords[bar]];
                const barStep = bar * 16 + stepInBar;
                this.playStep(sec, chord, barStep, stepInBar, next, step);
                next += step;
                if (++stepInBar === 16) {
                    stepInBar = 0;
                    if (++bar === sec.chords.length) { bar = 0; section = 1; }
                }
            }
        };
        schedule();
        this.bgmTimer = setInterval(schedule, 30);
    }

    playStep(sec, chord, barStep, stepInBar, at, step) {
        const bus = this.bgmBus;
        // Lead: whatever starts on this step.
        for (const [start, note, len] of sec.lead.notes) {
            if (start === barStep) this.tone(bus, { wave: 'pulse25', hz: noteHz(note), at, dur: len * step * 0.92, gain: 0.16 });
        }
        // Bass: octave-jumping eighths on the root.
        if (stepInBar % 2 === 0) {
            const octave = stepInBar % 4 === 0 ? 2 : 3;
            this.tone(bus, { wave: 'triangle', hz: noteHz(chord[0] + octave), at, dur: step * 1.6, gain: 0.32 });
        }
        // Harmony: a quiet arpeggio through the chord on the off-beats.
        if (stepInBar % 2 === 1) {
            const tone = chord[[0, 1, 2, 1][(stepInBar >> 1) % 4]];
            this.tone(bus, { wave: 'pulse50', hz: noteHz(tone + 4), at, dur: step * 0.8, gain: 0.05 });
        }
        // Drums: kick on 1 and 3, snare on 2 and 4, hats between.
        if (stepInBar === 0 || stepInBar === 8 || stepInBar === 11) {
            this.tone(bus, { wave: 'sine', hz: 150, toHz: 45, at, dur: 0.12, gain: 0.5 });
        }
        if (stepInBar === 4 || stepInBar === 12) {
            this.noise(bus, { at, dur: 0.12, gain: 0.22, filter: 'highpass', from: 1500 });
        } else if (stepInBar % 2 === 0) {
            this.noise(bus, { at, dur: 0.03, gain: 0.06, filter: 'highpass', from: 7000 });
        }
    }

    /** Fades the loop out rather than cutting it mid-note. */
    stopBgm() {
        if (!this.bgmTimer) return;
        clearInterval(this.bgmTimer);
        this.bgmTimer = null;
        if (!this.ctx) return;
        const now = this.ctx.currentTime;
        this.bgmBus.gain.cancelScheduledValues(now);
        this.bgmBus.gain.setValueAtTime(this.bgmBus.gain.value, now);
        this.bgmBus.gain.linearRampToValueAtTime(0.0001, now + 0.4);
    }

    get bgmPlaying() { return Boolean(this.bgmTimer); }

    /** 'victory' or 'defeat': a few seconds, played once. */
    jingle(kind) {
        if (!this.ensure()) return;
        const song = kind === 'victory' ? VICTORY : DEFEAT;
        const step = 60 / song.bpm / 4;
        const at = this.ctx.currentTime + 0.05;
        for (const [start, note, len] of song.lead.notes) {
            this.tone(this.sfxBus, { wave: 'pulse25', hz: noteHz(note), at: at + start * step, dur: len * step * 0.95, gain: 0.18 });
        }
        const end = song.lead.steps * step;
        const last = song.lead.notes[song.lead.notes.length - 1];
        const tail = at + last[0] * step;
        this.tone(this.sfxBus, { wave: 'triangle', hz: noteHz(song.bass), at: tail, dur: end - last[0] * step, gain: 0.3 });
        for (const n of song.chord || []) {
            this.tone(this.sfxBus, { wave: 'pulse50', hz: noteHz(n), at: tail, dur: end - last[0] * step, gain: 0.06 });
        }
    }

    // ─────────────────────────── Effects ───────────────────────────

    sfx(name, opts = {}) {
        if (!this.ensure()) return;
        const bus = this.sfxBus;
        const at = this.ctx.currentTime + 0.01;
        switch (name) {
            case 'select':
                this.tone(bus, { wave: 'pulse50', hz: 1320, at, dur: 0.05, gain: 0.12 });
                break;
            case 'hit':
                this.noise(bus, { at, dur: 0.16, gain: 0.35, from: 2500, to: 300 });
                this.tone(bus, { wave: 'square', hz: 180, toHz: 60, at, dur: 0.14, gain: 0.18 });
                break;
            case 'hit-super':
                this.noise(bus, { at, dur: 0.2, gain: 0.45, from: 4000, to: 300 });
                this.tone(bus, { wave: 'square', hz: 240, toHz: 50, at, dur: 0.18, gain: 0.22 });
                this.noise(bus, { at: at + 0.12, dur: 0.16, gain: 0.35, from: 3000, to: 200 });
                break;
            case 'hit-weak':
                this.noise(bus, { at, dur: 0.12, gain: 0.18, from: 800, to: 200 });
                break;
            case 'crit':
                this.tone(bus, { wave: 'pulse25', hz: 1760, at, dur: 0.08, gain: 0.14 });
                this.tone(bus, { wave: 'pulse25', hz: 2637, at: at + 0.07, dur: 0.1, gain: 0.12 });
                break;
            case 'miss':
                this.noise(bus, { at, dur: 0.3, gain: 0.15, filter: 'bandpass', from: 500, to: 3000 });
                break;
            case 'faint':
                this.tone(bus, { wave: 'pulse50', hz: 700, toHz: 70, at, dur: 0.7, gain: 0.16 });
                break;
            case 'heal':
                ['C5', 'E5', 'G5', 'C6'].forEach((n, i) =>
                    this.tone(bus, { wave: 'triangle', hz: noteHz(n), at: at + i * 0.07, dur: 0.12, gain: 0.22 }));
                break;
            case 'stat-up':
                this.tone(bus, { wave: 'pulse25', hz: 300, toHz: 1200, at, dur: 0.22, gain: 0.12 });
                this.tone(bus, { wave: 'pulse25', hz: 400, toHz: 1600, at: at + 0.18, dur: 0.22, gain: 0.12 });
                break;
            case 'stat-down':
                this.tone(bus, { wave: 'pulse25', hz: 1200, toHz: 300, at, dur: 0.22, gain: 0.12 });
                this.tone(bus, { wave: 'pulse25', hz: 900, toHz: 220, at: at + 0.18, dur: 0.22, gain: 0.12 });
                break;
            case 'status':
                this.tone(bus, { wave: 'square', hz: 330, at, dur: 0.4, gain: 0.1, wobble: 12 });
                break;
            case 'sendout':
                this.noise(bus, { at, dur: 0.08, gain: 0.25, filter: 'highpass', from: 2000 });
                [1568, 2093, 2637].forEach((hz, i) =>
                    this.tone(bus, { wave: 'pulse50', hz, at: at + 0.06 + i * 0.05, dur: 0.06, gain: 0.08 }));
                break;
            case 'mega':
                this.tone(bus, { wave: 'sawtooth', hz: 200, toHz: 1600, at, dur: 1.1, gain: 0.08, wobble: 16 });
                ['C6', 'E6', 'G6', 'C7'].forEach((n, i) =>
                    this.tone(bus, { wave: 'sine', hz: noteHz(n), at: at + 0.6 + i * 0.08, dur: 0.3, gain: 0.1 }));
                break;
            case 'attack': {
                const s = TYPE_SOUND[opts.type] || TYPE_SOUND.normal;
                if (s.noise) this.noise(bus, { at, dur: s.dur, gain: 0.28, filter: s.noise, from: s.from, to: s.to });
                else if (s.tone) this.tone(bus, { wave: s.tone, hz: s.from, toHz: s.to, at, dur: s.dur, gain: 0.12, wobble: s.wobble });
                else if (s.blips) {
                    s.blips.forEach((hz, i) =>
                        this.tone(bus, { wave: s.wave, hz, at: at + i * s.gap, dur: s.gap * 1.2, gain: 0.12 }));
                }
                break;
            }
            default:
                break;
        }
    }
}

window.FlickemonChiptune = FlickemonChiptune;
window.FlickemonChiptune.TYPE_SOUND = TYPE_SOUND;
window.FlickemonChiptune.noteHz = noteHz;
window.FlickemonChiptune.phrase = phrase;
window.FlickemonChiptune.SONG = SONG;
