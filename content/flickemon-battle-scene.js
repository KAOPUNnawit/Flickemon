/**
 * Flickémon Battle Scene
 * ──────────────────────
 * The battle screen, shared by PVP and battles against the CPU: the field,
 * the nameplates, a text box that tells the turn one line at a time, the
 * command menu, and the animations, music and sound that go with them.
 *
 * It knows nothing about who the opponent is or how a turn reaches it. A
 * caller resolves the turn (FlickemonBattle.resolveTurn with an events array)
 * and hands the events here to be played; this file only turns them into
 * motion. That is what lets PVP, where the turn arrives from another
 * computer, and the CPU, where it is computed on the spot, look identical.
 *
 * Built once per battle and updated in place, rather than re-rendered from a
 * template on every change: an animation needs the element it started on to
 * still exist when it finishes.
 */

function sesc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const sceneWait = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * How each type's attack looks. Colours come from the --type-<name> tokens,
 * so the effects follow the theme; this only says what shape the particles
 * take, whether they fly from the attacker or burst on the target, and how
 * many there are.
 */
const SCENE_FX = {
    normal:   { shape: 'star',   travel: false, count: 3 },
    fire:     { shape: 'orb',    travel: true,  count: 7 },
    water:    { shape: 'bubble', travel: true,  count: 8 },
    electric: { shape: 'bolt',   travel: false, count: 3 },
    grass:    { shape: 'leaf',   travel: true,  count: 6 },
    ice:      { shape: 'shard',  travel: true,  count: 6 },
    fighting: { shape: 'star',   travel: false, count: 4 },
    poison:   { shape: 'bubble', travel: false, count: 7 },
    ground:   { shape: 'rock',   travel: false, count: 6 },
    flying:   { shape: 'ring',   travel: true,  count: 4 },
    psychic:  { shape: 'ring',   travel: false, count: 4 },
    bug:      { shape: 'orb',    travel: true,  count: 6 },
    rock:     { shape: 'rock',   travel: false, count: 5 },
    ghost:    { shape: 'orb',    travel: true,  count: 4 },
    dragon:   { shape: 'orb',    travel: true,  count: 6 },
    dark:     { shape: 'slash',  travel: false, count: 3 },
    steel:    { shape: 'slash',  travel: false, count: 3 },
    fairy:    { shape: 'star',   travel: true,  count: 6 },
    typeless: { shape: 'star',   travel: false, count: 3 },
};

const STAGE_SHORT = { attack: 'ATK', defense: 'DEF', speed: 'SPD' };

class FlickemonBattleScene {
    /**
     * `mySide` is 'p1' or 'p2': which side of resolveTurn's events is the
     * player looking at this screen. The CPU and the PVP host are p2 and p1.
     */
    constructor({ ui, mySide = 'p1', audio = null, pace = 1 }) {
        this.ui = ui;
        this.config = window.FlickemonConfig;
        this.B = window.FlickemonBattle;
        this.mySide = mySide;
        this.audio = audio || (window.FlickemonChiptune ? window.FlickemonChiptune.shared() : null);
        this.music = null;          // 'synth' | 'youtube' | null
        this.skip = null;           // resolves the line currently waiting on a click
        this.pace = pace;           // 1 is normal speed; 0 plays a turn instantly (tests)
        this.reduced = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    // ─────────────────────────── Building ───────────────────────────

    mount(body, { tag = '' } = {}) {
        this.body = body;
        body.innerHTML = `
            <div class="bs">
                <div class="bs-stage">
                    <div class="bs-sky"></div>
                    <div class="bs-ground"></div>
                    <div class="bs-pad foe"></div>
                    <div class="bs-pad me"></div>
                    <div class="bs-mon foe"><img class="bs-sprite" alt=""/></div>
                    <div class="bs-mon me"><img class="bs-sprite" alt=""/></div>
                    <div class="bs-info foe">${this.plateHtml(false)}</div>
                    <div class="bs-info me">${this.plateHtml(true)}</div>
                    <div class="bs-fx" aria-hidden="true"></div>
                    <div class="bs-flash" aria-hidden="true"></div>
                    ${tag ? `<span class="bs-tag">${sesc(tag)}</span>` : ''}
                    <button class="bs-sound" title="Sound on or off" aria-label="Sound on or off">♪</button>
                </div>
                <div class="bs-text" role="status" aria-live="polite">
                    <p class="bs-line"></p><span class="bs-more" aria-hidden="true">▼</span>
                </div>
                <div class="bs-panel"></div>
            </div>`;
        this.root = body.querySelector('.bs');
        this.stage = body.querySelector('.bs-stage');
        this.fx = body.querySelector('.bs-fx');
        this.line = body.querySelector('.bs-line');
        this.textBox = body.querySelector('.bs-text');
        this.panel = body.querySelector('.bs-panel');
        this.el = {
            me: { mon: body.querySelector('.bs-mon.me'), info: body.querySelector('.bs-info.me') },
            foe: { mon: body.querySelector('.bs-mon.foe'), info: body.querySelector('.bs-info.foe') },
        };
        this.textBox.addEventListener('click', () => this.skip && this.skip());
        body.querySelector('.bs-sound').addEventListener('click', () => this.toggleSound());
        this.paintSoundButton();
    }

    plateHtml(mine) {
        return `
            <div class="bs-boosts"></div>
            <div class="bs-plate">
                <div class="bs-plate-top">
                    <span class="bs-name"></span>
                    <span class="bs-marks"></span>
                    <span class="bs-level"></span>
                    <span class="bs-badge"></span>
                </div>
                <div class="bs-hp-row">
                    <span class="bs-hp-tag">HP</span>
                    <div class="bs-hp"><div class="bs-hp-fill"></div></div>
                </div>
                <div class="bs-plate-foot">
                    ${mine ? '<span class="bs-hp-num"></span>' : ''}
                    <span class="bs-balls"></span>
                </div>
            </div>`;
    }

    // ─────────────────────────── Drawing ───────────────────────────

    who(side) { return side === this.mySide ? 'me' : 'foe'; }

    /** Draws a whole view at once: no animation. */
    show(view) {
        this.view = view;
        const me = view.myTeam[view.myIndex] || view.myTeam[0];
        const foe = view.foeTeam[view.foeIndex] || view.foeTeam[0];
        this.drawMon('me', me);
        this.drawMon('foe', foe);
        this.drawBalls('me', view.myTeam, view.myIndex);
        this.drawBalls('foe', view.foeTeam, view.foeIndex);
    }

    /** One side's sprite and nameplate, from a combatant or an event snapshot. */
    drawMon(who, c, { hp = true } = {}) {
        if (!c) return;
        const { mon, info } = this.el[who];
        const img = mon.querySelector('.bs-sprite');
        const id = c.spriteId ?? c.speciesId;
        const key = `${id}:${c.shiny ? 1 : 0}`;
        if (img.dataset.key !== key) {
            img.dataset.key = key;
            const front = this.config.getSpriteUrl(id, c.shiny);
            img.src = who === 'me' ? this.config.getBackSpriteUrl(id, c.shiny) : front;
            // A missing back sprite falls back to the front one, once.
            img.onerror = () => { img.onerror = null; img.src = front; };
            img.alt = c.name || '';
        }
        mon.classList.toggle('is-shiny', c.shiny === true);
        mon.classList.toggle('is-mega', c.megaOn === true);
        info.querySelector('.bs-name').textContent = c.name || '';
        info.querySelector('.bs-marks').innerHTML = this.marksHtml(c);
        info.querySelector('.bs-level').textContent = c.level ? `Lv${c.level}` : '';
        const status = c.status;
        info.querySelector('.bs-badge').innerHTML = status
            ? `<span class="bs-status ${status}">${this.B.STATUS_LABEL[status] || ''}</span>` : '';
        info.querySelector('.bs-boosts').innerHTML = this.stagesHtml(c);
        if (hp) this.setHp(who, c.hp, c.maxHp, false);
    }

    /**
     * What makes this Pokémon special, on its nameplate, where the opponent
     * can see it: legendary, someone's own custom Pokémon, shiny, and a Mega
     * Stone — hollow while it could still transform, filled once it has.
     */
    marksHtml(c) {
        const boost = this.config.MEGA_STAT_BOOST || {};
        return [
            c.legendary ? '<span class="bs-mark legendary" title="Legendary">★</span>' : '',
            c.custom ? `<span class="bs-mark custom" title="${sesc(this.config.CUSTOM_LABEL)}">${this.config.CUSTOM_MARK}</span>` : '',
            c.shiny ? '<span class="bs-mark shiny" title="Shiny">✦</span>' : '',
            c.megaOn ? `<span class="bs-mark mega" title="Mega — ATK ×${boost.attack}, DEF ×${boost.defense}, SPD ×${boost.speed}">◆</span>`
                : c.megaKey ? '<span class="bs-mark mega armed" title="Holds a Mega Stone and can still Mega Evolve">◇</span>' : '',
        ].join('');
    }

    stagesHtml(c) {
        const stages = c.stages || {};
        const chips = Object.entries(STAGE_SHORT).map(([stat, label]) => {
            const n = Math.max(-6, Math.min(6, Number(stages[stat]) || 0));
            if (!n) return '';
            const mult = n >= 0 ? (2 + n) / 2 : 2 / (2 - n);
            const shown = Number.isInteger(mult) ? mult : mult.toFixed(2).replace(/0+$/, '');
            return `<span class="bs-boost ${n > 0 ? 'up' : 'down'}" title="${label} ${n > 0 ? '+' : ''}${n}">${label} ×${shown}</span>`;
        }).join('');
        const confused = c.confused || c.confusedTurns > 0;
        return chips + (confused ? '<span class="bs-boost confused" title="Confused">CNF</span>' : '');
    }

    drawBalls(who, team, index) {
        const el = this.el[who].info.querySelector('.bs-balls');
        if (!team || team.length < 2) { el.innerHTML = ''; return; }
        el.innerHTML = team.map((c, i) => `<span class="bs-ball ${c.hp <= 0 ? 'out' : i === index ? 'active' : ''}"
            title="${sesc(c.name)}${c.hp <= 0 ? ' — fainted' : ''}"></span>`).join('');
    }

    /** The HP bar, sliding to its new width when `animate`; resolves when it gets there. */
    setHp(who, hp, maxHp, animate = true) {
        const info = this.el[who].info;
        const fill = info.querySelector('.bs-hp-fill');
        const num = info.querySelector('.bs-hp-num');
        const pct = Math.max(0, Math.min(100, (hp / Math.max(1, maxHp)) * 100));
        const from = Number(fill.dataset.hp ?? hp);
        fill.dataset.hp = String(hp);
        fill.classList.toggle('warn', pct <= 50 && pct > 20);
        fill.classList.toggle('low', pct <= 20);
        const ms = animate && !this.reduced ? Math.min(1100, 350 + Math.abs(from - hp) / Math.max(1, maxHp) * 900) * this.pace : 0;
        fill.style.transition = ms ? `width ${ms}ms linear` : 'none';
        fill.style.width = `${pct}%`;
        if (!num) return sceneWait(ms);
        if (!ms) { num.textContent = `${Math.max(0, hp)}/${maxHp}`; return Promise.resolve(); }
        // The number counts with the bar, as it does on a handheld.
        const start = Date.now();
        return new Promise(resolve => {
            const step = () => {
                const t = Math.min(1, (Date.now() - start) / ms);
                num.textContent = `${Math.max(0, Math.round(from + (hp - from) * t))}/${maxHp}`;
                if (t < 1) setTimeout(step, 30); else resolve();
            };
            step();
        });
    }

    // ─────────────────────────── Text ───────────────────────────

    /**
     * Writes a line into the text box a few letters at a time, then holds it.
     * A click finishes the line at once, and a second click moves on.
     */
    say(text, { hold = 700 } = {}) {
        if (!this.line) return Promise.resolve();
        this.textBox.classList.remove('waiting');
        return new Promise(resolve => {
            let i = 0;
            let timer = null;
            const done = () => {
                clearTimeout(timer);
                this.skip = null;
                this.textBox.classList.remove('waiting');
                resolve();
            };
            const finish = () => {
                clearTimeout(timer);
                this.line.textContent = text;
                this.textBox.classList.add('waiting');
                this.skip = done;
                timer = setTimeout(done, hold * this.pace);
            };
            if (this.reduced || !text || !this.pace) { this.line.textContent = text; finish(); return; }
            this.skip = finish;
            const type = () => {
                i = Math.min(text.length, i + 2);
                this.line.textContent = text.slice(0, i);
                if (i < text.length) timer = setTimeout(type, 24 * this.pace);
                else finish();
            };
            type();
        });
    }

    /** A prompt that stays: no timer, no arrow. */
    prompt(text) {
        if (!this.line) return;
        this.skip = null;
        this.textBox.classList.remove('waiting');
        this.line.textContent = text;
    }

    // ─────────────────────────── Motion ───────────────────────────

    anim(el, frames, opts) {
        if (!el || typeof el.animate !== 'function' || this.reduced || !this.pace) return Promise.resolve();
        try {
            return el.animate(frames, { fill: 'none', ...opts }).finished.catch(() => {});
        } catch {
            return Promise.resolve();
        }
    }

    /** Centre of an element, in the stage's coordinates. */
    centre(el) {
        const s = this.stage.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        return { x: r.left - s.left + r.width / 2, y: r.top - s.top + r.height / 2, w: r.width, h: r.height };
    }

    flash(kind = 'white') {
        const el = this.root.querySelector('.bs-flash');
        el.className = `bs-flash ${kind}`;
        return this.anim(el, [{ opacity: 0 }, { opacity: 0.85 }, { opacity: 0 }], { duration: 260 });
    }

    shake(el, strength = 6, duration = 360) {
        return this.anim(el, [
            { transform: 'translateX(0)' }, { transform: `translateX(-${strength}px)` },
            { transform: `translateX(${strength}px)` }, { transform: `translateX(-${strength / 2}px)` },
            { transform: 'translateX(0)' },
        ], { duration });
    }

    /** The attacker's half of a move: a lunge for an attack, a glow for anything else. */
    async attack(who, move) {
        const mon = this.el[who].mon;
        const dir = who === 'me' ? 1 : -1;
        const sound = () => this.audio && this.audio.sfx('attack', { type: move.moveType });
        if (move.target === 'self') {
            sound();
            await Promise.all([
                this.anim(mon, [{ filter: 'brightness(1)' }, { filter: 'brightness(1.8)' }, { filter: 'brightness(1)' }], { duration: 500 }),
                this.particles(move.moveType, who, who, { rise: true }),
            ]);
            return;
        }
        if (move.power > 0) {
            await this.anim(mon, [
                { transform: 'translate(0, 0)' },
                { transform: `translate(${-8 * dir}px, ${4 * dir}px)`, offset: 0.3 },
                { transform: `translate(${26 * dir}px, ${-14 * dir}px)`, offset: 0.6 },
                { transform: 'translate(0, 0)' },
            ], { duration: 360, easing: 'ease-out' });
        }
        sound();
        await this.particles(move.moveType, who, who === 'me' ? 'foe' : 'me');
    }

    /**
     * The move's particles: flying from the attacker to the target, bursting
     * on the target, or rising around the user for a boost.
     */
    particles(type, fromWho, toWho, { rise = false } = {}) {
        const fx = SCENE_FX[type] || SCENE_FX.normal;
        if (this.reduced || !this.pace || !this.fx) return Promise.resolve();
        const from = this.centre(this.el[fromWho].mon.querySelector('.bs-sprite'));
        const to = this.centre(this.el[toWho].mon.querySelector('.bs-sprite'));
        const runs = [];
        for (let i = 0; i < fx.count; i++) {
            const p = document.createElement('span');
            p.className = `bs-p ${fx.shape}`;
            p.style.setProperty('--c', `var(--type-${type === 'typeless' ? 'normal' : type})`);
            this.fx.appendChild(p);
            const jx = (Math.random() - 0.5) * Math.max(30, to.w * 0.7);
            const jy = (Math.random() - 0.5) * Math.max(30, to.h * 0.7);
            const spin = Math.round((Math.random() - 0.5) * 540);
            let frames;
            let duration = 520;
            if (rise) {
                const x = to.x + jx, y0 = to.y + to.h * 0.35, y1 = to.y - to.h * 0.55;
                frames = [
                    { transform: `translate(${x}px, ${y0}px) scale(0.6)`, opacity: 0 },
                    { transform: `translate(${x}px, ${(y0 + y1) / 2}px) scale(1)`, opacity: 1, offset: 0.4 },
                    { transform: `translate(${x}px, ${y1}px) scale(0.8)`, opacity: 0 },
                ];
                duration = 700;
            } else if (fx.travel) {
                const midX = (from.x + to.x) / 2 + jx * 0.4;
                const midY = Math.min(from.y, to.y) - 30 + jy * 0.3;
                frames = [
                    { transform: `translate(${from.x}px, ${from.y}px) scale(0.5) rotate(0deg)`, opacity: 0 },
                    { transform: `translate(${midX}px, ${midY}px) scale(1) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.45 },
                    { transform: `translate(${to.x + jx * 0.5}px, ${to.y + jy * 0.5}px) scale(1.2) rotate(${spin}deg)`, opacity: 1, offset: 0.85 },
                    { transform: `translate(${to.x + jx}px, ${to.y + jy}px) scale(1.6) rotate(${spin}deg)`, opacity: 0 },
                ];
                duration = 620;
            } else {
                frames = [
                    { transform: `translate(${to.x}px, ${to.y}px) scale(0.2) rotate(0deg)`, opacity: 0 },
                    { transform: `translate(${to.x + jx * 0.6}px, ${to.y + jy * 0.6}px) scale(1.2) rotate(${spin / 2}deg)`, opacity: 1, offset: 0.35 },
                    { transform: `translate(${to.x + jx}px, ${to.y + jy}px) scale(0.6) rotate(${spin}deg)`, opacity: 0 },
                ];
                duration = 480;
            }
            const delay = i * (fx.travel ? 55 : 70);
            runs.push(this.anim(p, frames, { duration, delay, easing: 'ease-out' }).then(() => p.remove()));
        }
        return Promise.all(runs);
    }

    /** The target's half: it blinks and shakes, the screen shakes on a big one, and the bar drops. */
    async hit(who, snap, eff) {
        const mon = this.el[who].mon;
        if (this.audio) this.audio.sfx(eff >= 2 ? 'hit-super' : eff > 0 && eff < 1 ? 'hit-weak' : 'hit');
        const blink = this.anim(mon, [
            { opacity: 1 }, { opacity: 0.1 }, { opacity: 1 }, { opacity: 0.1 }, { opacity: 1 },
        ], { duration: 420 });
        const shakes = [this.shake(mon, 7)];
        if (eff >= 2) shakes.push(this.shake(this.stage, 5, 300));
        await Promise.all([blink, ...shakes]);
        await this.setHp(who, snap.hp, snap.maxHp);
    }

    async faint(who) {
        const mon = this.el[who].mon;
        if (this.audio) this.audio.sfx('faint');
        await this.anim(mon, [
            { transform: 'translateY(0)', opacity: 1, clipPath: 'inset(0 0 0 0)' },
            { transform: 'translateY(60%)', opacity: 0, clipPath: 'inset(0 0 60% 0)' },
        ], { duration: 650, easing: 'ease-in' });
        mon.classList.add('gone');
    }

    async sendOut(who, snap) {
        const mon = this.el[who].mon;
        this.drawMon(who, snap);
        mon.classList.remove('gone');
        if (this.audio) this.audio.sfx('sendout');
        const burst = document.createElement('span');
        burst.className = 'bs-burst';
        mon.appendChild(burst);
        await Promise.all([
            this.anim(mon, [
                { transform: 'scale(0.1)', opacity: 0, filter: 'brightness(4)' },
                { transform: 'scale(1.1)', opacity: 1, filter: 'brightness(2)', offset: 0.6 },
                { transform: 'scale(1)', opacity: 1, filter: 'brightness(1)' },
            ], { duration: 520, easing: 'ease-out' }),
            this.anim(burst, [{ transform: 'scale(0.2)', opacity: 1 }, { transform: 'scale(1.8)', opacity: 0 }], { duration: 520 }),
        ]);
        burst.remove();
    }

    async withdraw(who) {
        const mon = this.el[who].mon;
        await this.anim(mon, [
            { transform: 'scale(1)', opacity: 1, filter: 'brightness(1)' },
            { transform: 'scale(0.1)', opacity: 0, filter: 'brightness(3)' },
        ], { duration: 380, easing: 'ease-in' });
        mon.classList.add('gone');
    }

    async boost(who, delta) {
        const mon = this.el[who].mon;
        if (this.audio) this.audio.sfx(delta > 0 ? 'stat-up' : 'stat-down');
        const arrows = document.createElement('span');
        arrows.className = `bs-arrows ${delta > 0 ? 'up' : 'down'}`;
        mon.appendChild(arrows);
        await this.anim(arrows, delta > 0
            ? [{ transform: 'translateY(30%)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'translateY(-40%)', opacity: 0 }]
            : [{ transform: 'translateY(-40%)', opacity: 0 }, { opacity: 1, offset: 0.3 }, { transform: 'translateY(30%)', opacity: 0 }],
        { duration: 750 });
        arrows.remove();
    }

    async tint(who, kind) {
        const mon = this.el[who].mon;
        mon.dataset.tint = kind;
        await this.anim(mon, [{ filter: 'none' }, { filter: 'var(--bs-tint)' }, { filter: 'none' },
                              { filter: 'var(--bs-tint)' }, { filter: 'none' }], { duration: 700 });
        delete mon.dataset.tint;
    }

    // ─────────────────────────── Playing a turn ───────────────────────────

    /**
     * Plays one turn's events, then draws the final view so the screen ends
     * exactly where the state did, whatever an animation skipped.
     */
    async play(events, finalView) {
        for (const e of events || []) {
            if (!this.body) return;
            try {
                await this.playEvent(e);
            } catch (err) {
                // A broken animation must never stop a battle: skip to the
                // next step, and the final view below puts the screen right.
                console.error('[Flickémon] Battle animation failed:', err);
            }
        }
        if (finalView && this.body) this.show(finalView);
    }

    async playEvent(e) {
        const who = e.side ? this.who(e.side) : null;
        const snap = who ? e[e.side] : null;
        const other = (side) => (side === 'p1' ? 'p2' : 'p1');
        // Keep the nameplates honest on every step, without animating HP:
        // only a hit or a heal moves the bar, and it does so itself.
        const syncPlates = () => {
            for (const side of ['p1', 'p2']) {
                const w = this.who(side);
                const s = e[side];
                if (!s) continue;
                const info = this.el[w].info;
                info.querySelector('.bs-badge').innerHTML = s.status
                    ? `<span class="bs-status ${s.status}">${this.B.STATUS_LABEL[s.status] || ''}</span>` : '';
                info.querySelector('.bs-boosts').innerHTML = this.stagesHtml(s);
                info.querySelector('.bs-name').textContent = s.name;
                info.querySelector('.bs-marks').innerHTML = this.marksHtml(s);
            }
        };

        switch (e.kind) {
            case 'move': {
                const said = this.say(e.text, { hold: 250 });
                await sceneWait(this.reduced ? 0 : 220 * this.pace);
                await this.attack(who, e);
                await said;
                break;
            }
            case 'hit':
                if (e.text) await this.say(e.text, { hold: 300 });
                await this.hit(who, snap, e.eff);
                break;
            case 'crit':
                if (this.audio) this.audio.sfx('crit');
                await Promise.all([this.flash('white'), this.say(e.text)]);
                break;
            case 'miss':
                if (this.audio) this.audio.sfx('miss');
                await Promise.all([
                    this.anim(this.el[this.who(other(e.side))].mon, [
                        { transform: 'translateX(0)' }, { transform: 'translateX(18px)' }, { transform: 'translateX(0)' },
                    ], { duration: 360 }),
                    this.say(e.text),
                ]);
                break;
            case 'heal':
                if (this.audio) this.audio.sfx('heal');
                await Promise.all([this.particles('grass', who, who, { rise: true }), this.say(e.text, { hold: 300 })]);
                await this.setHp(who, snap.hp, snap.maxHp);
                break;
            case 'stage':
                syncPlates();
                await Promise.all([this.boost(who, e.delta), this.say(e.text)]);
                break;
            case 'status':
                syncPlates();
                if (this.audio) this.audio.sfx('status');
                await Promise.all([this.tint(who, e.status), this.say(e.text)]);
                break;
            case 'immobile':
                await Promise.all([this.tint(who, e.status), this.shake(this.el[who].mon, 4), this.say(e.text)]);
                break;
            case 'residual':
                await Promise.all([this.tint(who, e.status), this.say(e.text, { hold: 300 })]);
                await this.setHp(who, snap.hp, snap.maxHp);
                break;
            case 'faint':
                await this.faint(who);
                this.markFainted(who, snap);
                await this.say(e.text);
                break;
            case 'withdraw':
                await Promise.all([this.say(e.text, { hold: 250 }), this.withdraw(who)]);
                break;
            case 'sendout':
                await Promise.all([this.say(e.text, { hold: 300 }), this.sendOut(who, snap)]);
                break;
            case 'mega':
                if (this.audio) this.audio.sfx('mega');
                await this.anim(this.el[who].mon, [
                    { filter: 'brightness(1) hue-rotate(0deg)' },
                    { filter: 'brightness(3) hue-rotate(180deg)', offset: 0.5 },
                    { filter: 'brightness(1) hue-rotate(360deg)' },
                ], { duration: 1100 });
                this.drawMon(who, snap, { hp: false });
                await this.say(e.text);
                break;
            case 'flinch':
                await Promise.all([this.shake(this.el[who].mon, 3), this.say(e.text)]);
                break;
            default:
                syncPlates();
                if (e.text) await this.say(e.text);
        }
    }

    markFainted(who, snap) {
        const ball = this.el[who].info.querySelectorAll('.bs-ball')[snap.index];
        if (ball) { ball.classList.remove('active'); ball.classList.add('out'); }
    }

    /**
     * The opening: both sides arrive, and the text box says who is fighting.
     * `foeIntro` is the first line, such as "Nok wants to battle!".
     */
    async intro({ foeIntro, foeSends, mySends }) {
        const view = this.view;
        const me = view.myTeam[view.myIndex], foe = view.foeTeam[view.foeIndex];
        this.el.me.mon.classList.add('gone');
        this.el.foe.mon.classList.add('gone');
        // A curtain that lifts, the cue that a battle has started.
        const curtain = this.root.querySelector('.bs-flash');
        curtain.className = 'bs-flash black';
        await this.anim(curtain, [{ opacity: 1 }, { opacity: 1, offset: 0.4 }, { opacity: 0 }], { duration: 700 });
        await this.say(foeIntro);
        await Promise.all([this.say(foeSends, { hold: 350 }), this.sendOut('foe', foe)]);
        await Promise.all([this.say(mySends, { hold: 350 }), this.sendOut('me', me)]);
    }

    // ─────────────────────────── Commands ───────────────────────────

    /**
     * The command menu. One of:
     *   'main'    FIGHT / POKÉMON / RUN
     *   'fight'   the four moves, Mega Evolution when it is on offer, BACK
     *   'party'   who to switch to (costs the turn), BACK
     *   'forced'  who to send out after a faint, no way back
     *   'wait'    nothing to press, with a reason
     * `opts.onAction` receives the same action shapes resolveTurn takes.
     */
    commands(menu, opts) {
        this.menu = menu;
        this.opts = opts;
        const view = this.view;
        const me = view.myTeam[view.myIndex];
        const bench = view.myTeam.map((c, i) => ({ c, i })).filter(({ c, i }) => i !== view.myIndex && c.hp > 0);
        const runLabel = opts.runLabel || 'RUN';

        if (menu === 'wait') {
            this.prompt(opts.waitText || 'Waiting…');
            this.panel.innerHTML = '';
            return;
        }
        if (menu === 'forced') {
            this.prompt(`${me.hp <= 0 ? `${me.name} fainted! ` : ''}Who will you send out?`);
            this.panel.innerHTML = this.benchHtml(bench, 'switch-in');
        } else if (menu === 'party') {
            this.prompt('Switch to who? Switching uses your turn.');
            this.panel.innerHTML = `${this.benchHtml(bench, 'switch')}
                <button class="bs-cmd back" data-go="main">BACK</button>`;
        } else if (menu === 'fight') {
            this.prompt(opts.megaArmed ? `${me.name} will Mega Evolve. Pick a move.` : `What will ${me.name} do?`);
            const outOfPP = me.moves.every(m => m.ppLeft <= 0);
            const moves = outOfPP
                ? `<button class="bs-move struggle" data-move="struggle">
                        <span class="bs-move-name">Struggle</span>
                        <span class="bs-move-meta">No PP left · hurts you too</span></button>`
                : me.moves.map(m => `
                    <button class="bs-move accent-${m.type}" data-move="${m.id}" ${m.ppLeft <= 0 ? 'disabled' : ''}
                            title="${sesc(this.B.describeMove(m))}">
                        <span class="bs-move-name">${sesc(m.name)}</span>
                        <span class="bs-move-meta"><span class="type-badge" data-type="${m.type}">${m.type}</span>
                            PP ${m.ppLeft}/${m.pp}</span>
                        <span class="bs-move-hint">${sesc(this.B.describeMove(m))}</span>
                    </button>`).join('');
            this.panel.innerHTML = `
                ${opts.canMega ? `<button class="bs-mega ${opts.megaArmed ? 'armed' : ''}" data-mega="1"
                    title="Becomes ${sesc(me.megaName || 'its Mega form')} for the rest of the battle">
                    ${this.config.MEGA_STONE_SVG || '◆'}
                    <span>${opts.megaArmed ? 'MEGA READY' : 'MEGA EVOLVE'}</span></button>` : ''}
                <div class="bs-moves">${moves}</div>
                <button class="bs-cmd back" data-go="main">BACK</button>`;
        } else {
            this.prompt(`What will ${me.name} do?`);
            this.panel.innerHTML = `
                <div class="bs-main">
                    <button class="bs-cmd fight" data-go="fight">FIGHT</button>
                    <button class="bs-cmd party" data-go="party" ${bench.length ? '' : 'disabled'}>POKÉMON${bench.length ? ` (${bench.length})` : ''}</button>
                    <button class="bs-cmd run" data-run="1">${sesc(runLabel)}</button>
                </div>`;
        }
        this.bindCommands();
    }

    benchHtml(bench, type) {
        if (!bench.length) return '<p class="pvp-sub">Nobody left to send out.</p>';
        return `<div class="bs-bench">${bench.map(({ c, i }) => {
            const pct = Math.round((c.hp / c.maxHp) * 100);
            return `<button class="bs-bench-mon${c.shiny ? ' is-shiny' : ''}${c.megaOn ? ' is-mega' : ''}" data-${type}="${i}"
                    title="${sesc(c.name)} Lv${c.level}${c.shiny ? ' ✦ shiny' : ''}">
                <img src="${this.config.getSpriteUrl(c.spriteId ?? c.speciesId, c.shiny)}" alt=""/>
                <span class="bs-bench-name">${sesc(c.name)}</span>
                <span class="bs-bench-hp"><span style="width:${pct}%" class="${pct <= 20 ? 'low' : pct <= 50 ? 'warn' : ''}"></span></span>
                <span class="bs-bench-num">${c.hp}/${c.maxHp}</span>
            </button>`;
        }).join('')}</div>`;
    }

    bindCommands() {
        const opts = this.opts;
        const click = (sel, fn) => this.panel.querySelectorAll(sel).forEach(b => b.addEventListener('click', () => {
            if (b.disabled) return;
            if (this.audio) this.audio.sfx('select');
            fn(b);
        }));
        click('[data-go]', b => this.commands(b.dataset.go, { ...opts }));
        click('[data-run]', () => opts.onRun && opts.onRun());
        click('[data-mega]', () => this.commands('fight', { ...opts, megaArmed: !opts.megaArmed }));
        click('[data-move]', b => {
            const action = { type: 'move', moveId: b.dataset.move };
            if (opts.megaArmed && opts.canMega) action.mega = true;
            opts.onAction(action);
        });
        click('[data-switch]', b => opts.onAction({ type: 'switch', index: Number(b.dataset.switch) }));
        click('[data-switch-in]', b => opts.onAction({ type: 'switchIn', index: Number(b.dataset.switchIn) }));
    }

    /** The end of the battle: a heading, whatever the caller wants under it, and its buttons. */
    result({ outcome, html, buttons }) {
        this.stopMusic();
        if (this.audio && outcome !== 'draw') this.audio.jingle(outcome === 'win' ? 'victory' : 'defeat');
        this.prompt(outcome === 'win' ? 'You won the battle!' : outcome === 'lose' ? 'You lost the battle…' : 'The battle is a draw.');
        this.panel.innerHTML = `
            <div class="bs-result ${outcome}">
                <p class="pvp-8bit">${outcome === 'win' ? 'YOU WIN!' : outcome === 'lose' ? 'YOU LOSE…' : 'DRAW'}</p>
                <div class="bs-result-body">${html || ''}</div>
                <div class="bs-result-actions">${(buttons || []).map((b, i) =>
                    `<button class="pvp-btn ${i ? 'ghost' : ''}" data-result="${i}">${sesc(b.label)}</button>`).join('')}</div>
            </div>`;
        this.panel.querySelectorAll('[data-result]').forEach(btn => btn.addEventListener('click', () => {
            const b = buttons[Number(btn.dataset.result)];
            if (b && b.onClick) b.onClick();
        }));
    }

    /** Replaces just the result's body, for a reward that arrives after the heading. */
    setResultBody(html) {
        const el = this.panel.querySelector('.bs-result-body');
        if (el) el.innerHTML = html;
    }

    // ─────────────────────────── Music ───────────────────────────

    /**
     * The battle's music. A YouTube theme named in flickemon-playlist.js takes
     * over the page's player as it always did; otherwise the built-in loop
     * plays, and whatever the player was playing is paused and picked up again
     * afterwards.
     */
    startMusic() {
        if (this.music) return;
        const music = this.ui && typeof this.ui.getMusic === 'function' ? this.ui.getMusic() : null;
        if (music && typeof music.playBattleTheme === 'function' && music.playBattleTheme()) {
            this.music = 'youtube';
            return;
        }
        this.resumeDock = Boolean(music && music.playing);
        if (this.resumeDock) music.pause();
        if (this.audio) this.audio.playBgm();
        this.music = 'synth';
    }

    stopMusic() {
        const music = this.ui && this.ui.music;
        if (this.music === 'youtube' && music && typeof music.endBattleTheme === 'function') music.endBattleTheme();
        if (this.music === 'synth') {
            if (this.audio) this.audio.stopBgm();
            if (this.resumeDock && music) music.play();
        }
        this.music = null;
        this.resumeDock = false;
    }

    toggleSound() {
        const music = this.ui && this.ui.music;
        if (this.music === 'youtube' && music) music.toggle();
        else if (this.audio) this.audio.setMuted(!this.audio.muted);
        this.paintSoundButton();
    }

    paintSoundButton() {
        const btn = this.body && this.body.querySelector('.bs-sound');
        if (!btn) return;
        const music = this.ui && this.ui.music;
        const on = this.music === 'youtube' ? Boolean(music && music.playing) : !(this.audio && this.audio.muted);
        btn.classList.toggle('off', !on);
        btn.title = on ? 'Turn sound off' : 'Turn sound on';
        btn.setAttribute('aria-label', btn.title);
    }

    destroy() {
        this.stopMusic();
        this.skip = null;
        this.body = null;
    }
}

/**
 * What a win paid, or why it did not. Shared by PVP and the CPU, which grant
 * the same rewards through engine.grantPvpReward.
 */
FlickemonBattleScene.rewardHtml = function (res, mode) {
    const config = window.FlickemonConfig;
    if (!res) return '<p class="pvp-sub">Claiming your reward…</p>';
    if (!res.granted && res.reason === 'locked') {
        return `<div class="pvp-reward held">
            <p class="pvp-8bit small">⛔ NO BOOST — RECENT LOSS</p>
            <p class="pvp-sub pvp-lock-timer">A defeat costs you
            ${Math.round(config.PVP_LOSS_LOCKOUT_MS / 60000)} minutes of prizes, and
            <span class="pvp-lock-left">${config.formatCountdown(res.msLeft || 0)}</span>
            of that is left. Win again after that and the draw pays as normal.</p>
        </div>`;
    }
    if (res.granted && res.kind === 'stone') {
        return `<div class="pvp-reward won is-stone">
            <p class="pvp-8bit small">◆ ${sesc(res.stone.stone)}</p>
            <p class="pvp-sub">${sesc(res.holder)} won ${sesc(res.stone.stone)}.
            ${res.dormant
                ? `It cannot be used until ${sesc(res.holder)} reaches its final form —
                   the stone keeps waiting until then.`
                : `Turn it on in Game Hub → Party to become
                   <b>${sesc(res.stone.name)}</b> and deal 1.3x damage.`}</p>
        </div>`;
    }
    const info = config.REWARD_INFO[res.reward && res.reward.type];
    if (!info) return '';
    if (!res.granted) {
        return `<div class="pvp-reward held">
            <p class="pvp-8bit small">${info.icon} ${info.label} STILL RUNNING</p>
            <p class="pvp-sub pvp-boost-timer"><span class="pvp-boost-left">${config.formatCountdown(res.reward.msLeft || 0)}</span>
            left. One boost at a time — go and spend it on a lecture, and the next
            win can grant another.</p>
        </div>`;
    }
    return `<div class="pvp-reward won">
        <p class="pvp-8bit small">${info.icon} ${info.label}</p>
        <p class="pvp-sub">${info.detail} Runs for ${mode.rewardLabel}.</p>
    </div>`;
};

/** What a defeat cost, so the lockout is never a silent surprise later. */
FlickemonBattleScene.lossHtml = function (lockMs) {
    const config = window.FlickemonConfig;
    const mins = Math.round(config.PVP_LOSS_LOCKOUT_MS / 60000);
    return `<div class="pvp-reward held">
        <p class="pvp-8bit small pvp-lock-timer">⛔ NO BOOST FOR
           <span class="pvp-lock-left">${config.formatCountdown(lockMs || config.PVP_LOSS_LOCKOUT_MS)}</span></p>
        <p class="pvp-sub">Nothing pays out for ${mins} min, even if you win again —
        otherwise a loss could be retried until it paid. Your line-up is saved;
        go and study, then come back.</p>
    </div>`;
};

window.FlickemonBattleScene = FlickemonBattleScene;
window.FlickemonBattleScene.FX = SCENE_FX;
