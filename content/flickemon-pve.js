/**
 * Flickémon vs CPU
 * ────────────────
 * A PVP battle against a computer trainer: the same formats, the same line-up,
 * the same rules (FlickemonBattle.resolveTurn) and the same prize, played on
 * this device with nobody to wait for. Started from the battle lobby, which
 * it shares with PVP.
 *
 * The prize is the PVP prize on purpose, and so is the price of losing: a
 * loss starts the same lockout (engine.recordPvpLoss), and running away counts
 * as a loss. Without that, a defeat could be retried until it paid. Boosts
 * still never stack, so the CPU cannot pay faster than PVP can.
 *
 * The CPU is fair rather than clever. Its team mirrors the player's: each
 * Pokémon matches a line-up slot's level (within one) and evolution stage, and
 * is drawn from species of similar total base stats. It picks moves by what
 * they would do right now, with a little noise so it is not predictable.
 * Everything that decides is a pure function below, tested without a screen.
 */

const CPU_NAMES = ['Nok', 'Ploy', 'Tan', 'Fah', 'Mint', 'Ton', 'Bam', 'Pim', 'Kaew', 'Beam', 'Fern', 'Oat', 'Praew', 'Jan'];

/** The four stats a battle uses, summed. */
function cpuStatTotal(species) {
    const b = species.baseStats;
    return b.hp + b.attack + b.defense + b.speed;
}

/** Damage a move would do on an average roll, no crit, weighted by its accuracy. */
function cpuExpectedDamage(B, attacker, defender, move) {
    if (!move || !move.power) return 0;
    return B.computeDamage(attacker, defender, move, () => 0.5).damage * ((move.accuracy || 100) / 100);
}

/**
 * How much a move is worth to `me` this turn. Attacks are scored by the share
 * of the foe's HP they take, with a knock-out worth far more than anything
 * else; heals, boosts and status moves by whether they would do anything now.
 */
function cpuScoreMove(B, me, foe, move) {
    const ratio = me.hp / me.maxHp;
    if (move.power > 0) {
        const dmg = cpuExpectedDamage(B, me, foe, move);
        let score = dmg >= foe.hp ? 200 + (move.accuracy || 100) + (move.priority ? 30 : 0) : (dmg / foe.maxHp) * 100;
        if (move.recoilUser && ratio < 0.3) score *= 0.6;
        if (move.effect && move.effect !== 'flinch' && !foe.status) score += 8 * (move.chance || 0);
        return score;
    }
    if (move.heal) return ratio < 0.4 ? 90 : ratio < 0.6 ? 35 : 0;
    if (move.stages && move.stagesTarget === 'self') {
        const room = Object.keys(move.stages).every(k => ((me.stages || {})[k] || 0) < 2);
        return room && ratio > 0.65 ? 40 : 0;
    }
    if (move.stages) {
        const room = Object.keys(move.stages).every(k => ((foe.stages || {})[k] || 0) > -2);
        return room ? 18 : 0;
    }
    if (move.effect === 'confuse') return foe.confusedTurns > 0 ? 0 : 28 * ((move.accuracy || 100) / 100);
    if (move.effect) {
        if (foe.status || B.isImmuneToStatus(foe, move.effect)) return 0;
        const worth = { sleep: 60, paralyze: 42, toxic: 40, burn: 38, poison: 30 }[move.effect] || 25;
        return worth * ((move.accuracy || 100) / 100);
    }
    return 0;
}

/** The CPU's action for `side` in `state`: the best-scoring move, give or take some noise. */
function cpuChooseAction(B, state, side, rng = Math.random) {
    const me = state[side];
    const foe = state[side === 'p1' ? 'p2' : 'p1'];
    const usable = me.moves.filter(m => m.ppLeft > 0);
    if (!usable.length) return { type: 'move', moveId: 'struggle' };
    let best = usable[0], bestScore = -Infinity;
    for (const m of usable) {
        const score = cpuScoreMove(B, me, foe, m) * (0.85 + rng() * 0.3);
        if (score > bestScore) { best = m; bestScore = score; }
    }
    return { type: 'move', moveId: best.id };
}

/**
 * Who the CPU sends out after a faint: whoever hits the foe hardest for the
 * least it takes back. -1 when nobody is left.
 */
function cpuChooseSwitchIn(B, team, foe) {
    let bestIndex = -1, best = -Infinity;
    team.forEach((c, i) => {
        if (c.hp <= 0) return;
        const out = Math.max(0, ...c.moves.map(m => cpuExpectedDamage(B, c, foe, m))) / Math.max(1, foe.maxHp);
        const back = Math.max(0, ...foe.moves.map(m => cpuExpectedDamage(B, foe, c, m))) / Math.max(1, c.maxHp);
        const value = out - back * 0.7;
        if (value > best) { best = value; bestIndex = i; }
    });
    return bestIndex;
}

/**
 * The CPU's team, one Pokémon per slot of the player's: the slot's level give
 * or take one, the same evolution stage, and a species whose stat total is
 * close to the player's. No legendaries, no custom Pokémon, no repeats.
 */
function buildCpuTeam(B, config, playerTeam, rng = Math.random) {
    const pool = config.POKEMON_REGISTRY.filter(s => !s.isLegendary && !s.isCustom && s.baseStats);
    const used = new Set();
    return playerTeam.map((mine) => {
        const mySpecies = config.getSpeciesById(mine.speciesId);
        const stage = (mySpecies && mySpecies.evolutionStage) || 1;
        const target = mySpecies && mySpecies.baseStats ? cpuStatTotal(mySpecies) : 300;
        let candidates = [];
        for (const tolerance of [0.08, 0.15, 0.3, Infinity]) {
            candidates = pool.filter(s => s.evolutionStage === stage && !used.has(s.id)
                && Math.abs(cpuStatTotal(s) - target) <= target * tolerance);
            if (candidates.length >= 4) break;
        }
        if (!candidates.length) candidates = pool.filter(s => !used.has(s.id));
        const species = candidates[Math.floor(rng() * candidates.length)];
        used.add(species.id);
        const level = Math.max(1, Math.min(config.MAX_LEVEL, mine.level + Math.floor(rng() * 3) - 1));
        return B.toCombatant({ level, shiny: false, megaStones: [] }, species, config);
    });
}

// ─────────────────────────── The battle ───────────────────────────

class FlickemonPve {
    /**
     * `modal` is the lobby's modal, which the battle takes over. `onExit`
     * goes back to the lobby; `onClose` closes the whole thing.
     */
    constructor({ engine, ui, modal, mode, onExit, onClose }) {
        this.engine = engine;
        this.ui = ui;
        this.config = window.FlickemonConfig;
        this.B = window.FlickemonBattle;
        this.modal = modal;
        this.mode = mode;
        this.onExit = onExit;
        this.onClose = onClose;
        this.over = false;
        this.busy = false;
    }

    view() {
        const s = this.state;
        return {
            myTeam: s.p1Team, foeTeam: s.p2Team,
            myIndex: Math.max(0, s.p1Team.indexOf(s.p1)),
            foeIndex: Math.max(0, s.p2Team.indexOf(s.p2)),
        };
    }

    async start() {
        const mine = JSON.parse(JSON.stringify(this.engine.buildPvpTeam(this.mode.size)));
        const theirs = buildCpuTeam(this.B, this.config, mine);
        this.state = { p1Team: mine, p2Team: theirs, p1: mine[0], p2: theirs[0] };
        this.turn = 1;
        this.seed = `cpu:${Date.now()}:${Math.random().toString(36).slice(2)}`;
        this.name = CPU_NAMES[Math.floor(Math.random() * CPU_NAMES.length)];

        this.scene = new window.FlickemonBattleScene({ ui: this.ui, mySide: 'p1' });
        this.scene.mount(this.modal.body, { tag: `${this.mode.label} · CPU` });
        this.scene.show(this.view());
        this.scene.startMusic();
        await this.scene.intro({
            foeIntro: `CPU trainer ${this.name} wants to battle!`,
            foeSends: `${this.name} sent out ${this.state.p2.name}!`,
            mySends: `Go, ${this.state.p1.name}!`,
        });
        if (!this.scene) return;
        this.ask();
    }

    canMega() {
        const me = this.state.p1;
        return Boolean(me && me.megaKey && me.megaOn !== true && me.hp > 0
            && !this.state.p1Team.some(c => c.megaOn === true));
    }

    ask(menu = 'main') {
        if (!this.scene || this.over) return;
        this.scene.commands(menu, {
            canMega: this.canMega(),
            runLabel: 'RUN',
            onAction: (action) => this.act(action),
            onRun: () => this.confirmRun(),
        });
    }

    /** One turn: the player's action, the CPU's answer, both played out. */
    async act(action) {
        if (this.busy || this.over) return;
        this.busy = true;
        this.scene.commands('wait', { waitText: '' });
        const cpu = cpuChooseAction(this.B, this.state, 'p2');
        const events = [];
        this.B.resolveTurn(this.state, action, cpu, `${this.seed}:${this.turn}`, events);
        this.turn++;
        await this.scene.play(events, this.view());
        await this.afterTurn();
        this.busy = false;
    }

    /** Ends the battle, or sends out replacements for whoever fainted, then asks again. */
    async afterTurn() {
        if (!this.scene) return;
        const s = this.state;
        const mineUp = s.p1Team.some(c => c.hp > 0);
        const theirsUp = s.p2Team.some(c => c.hp > 0);
        // As in PVP, where the player is the host: a side with nobody left
        // loses, and if both go down together the host's side is the one beaten.
        if (!mineUp) return this.finish('lose');
        if (!theirsUp) return this.finish('win');
        if (this.turn > this.config.pvpTurnLimit(this.mode.size)) {
            const winner = this.config.pvpStallWinner(s.p1Team, s.p2Team);
            await this.scene.say(`Time! The battle ran to ${this.config.pvpTurnLimit(this.mode.size)} turns.`);
            return this.finish(winner === 'host' ? 'win' : winner === 'guest' ? 'lose' : 'draw', { stalled: true });
        }

        if (s.p2.hp <= 0) {
            const index = cpuChooseSwitchIn(this.B, s.p2Team, s.p1);
            s.p2 = s.p2Team[index];
            await this.scene.playEvent(this.sendOutEvent('p2', `${this.name} sent out ${s.p2.name}!`));
        }
        if (s.p1.hp <= 0) {
            const index = await new Promise(resolve => this.scene.commands('forced', {
                onAction: (a) => resolve(a.index),
            }));
            if (!this.scene) return;
            s.p1 = s.p1Team[index] && s.p1Team[index].hp > 0 ? s.p1Team[index] : s.p1Team.find(c => c.hp > 0);
            this.scene.commands('wait', { waitText: '' });
            await this.scene.playEvent(this.sendOutEvent('p1', `Go, ${s.p1.name}!`));
        }
        this.scene.show(this.view());
        this.ask();
    }

    sendOutEvent(side, text) {
        const s = this.state;
        return {
            kind: 'sendout', side, text,
            p1: this.B.snapshot(s.p1, s.p1Team), p2: this.B.snapshot(s.p2, s.p2Team),
        };
    }

    /** RUN asks once: running away is a loss, and says so before it happens. */
    confirmRun() {
        if (this.over) return;
        this.scene.prompt('Run away? It counts as a loss, the same as losing the battle.');
        this.scene.panel.innerHTML = `
            <div class="bs-main">
                <button class="bs-cmd run" data-confirm-run="1">RUN AWAY</button>
                <button class="bs-cmd fight" data-keep="1" style="grid-column: span 2">KEEP FIGHTING</button>
            </div>`;
        this.scene.panel.querySelector('[data-confirm-run]').addEventListener('click', () => this.finish('lose', { ran: true }));
        this.scene.panel.querySelector('[data-keep]').addEventListener('click', () => this.ask());
    }

    /**
     * The result, and the same reward or lockout a PVP battle gives. Runs
     * once, however it was reached.
     */
    async finish(outcome, { ran = false, stalled = false } = {}) {
        if (this.over || !this.scene) return;
        this.over = true;
        const buttons = [
            { label: 'BATTLE AGAIN', onClick: () => this.exit() },
            { label: 'CLOSE', onClick: () => this.close() },
        ];
        if (ran) await this.scene.say('You ran away!');
        const scene = this.scene;
        if (outcome === 'win') {
            scene.result({ outcome, html: scene.constructor.rewardHtml(null, this.mode), buttons });
            try {
                const res = await this.engine.grantPvpReward(this.mode.rewardMs);
                if (this.scene) scene.setResultBody(scene.constructor.rewardHtml(res, this.mode));
                if (res && res.granted && res.kind === 'stone' && res.scene) {
                    const member = this.engine.getParty().find(p => p.instanceId === res.instanceId);
                    this.ui.showMegaOverlay(res.stone, member);
                }
            } catch {
                if (this.scene) scene.setResultBody('<p class="pvp-sub">Could not claim the reward.</p>');
            }
        } else if (outcome === 'lose') {
            scene.result({ outcome, html: '', buttons });
            try { await this.engine.recordPvpLoss(); } catch { /* still shown as lost */ }
            if (this.scene) scene.setResultBody(scene.constructor.lossHtml(this.engine.getRewardLock()));
        } else {
            scene.result({
                outcome, buttons,
                html: `<p class="pvp-sub">${stalled ? 'Time ran out with both teams equally worn down. ' : ''}No
                    boost, and no lockout.</p>`,
            });
        }
    }

    /** Back to the lobby. */
    exit() {
        this.destroy();
        if (typeof this.onExit === 'function') this.onExit();
    }

    close() {
        this.destroy();
        if (typeof this.onClose === 'function') this.onClose();
    }

    destroy() {
        if (this.scene) this.scene.destroy();
        this.scene = null;
        this.over = true;
    }
}

window.FlickemonPve = FlickemonPve;
window.FlickemonPve.ai = { cpuChooseAction, cpuChooseSwitchIn, cpuScoreMove, cpuExpectedDamage, buildCpuTeam, CPU_NAMES };
