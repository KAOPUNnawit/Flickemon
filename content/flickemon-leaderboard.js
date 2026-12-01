/**
 * Flickémon Leaderboard
 * ─────────────────────
 * One screen that answers three questions in the order a student asks them:
 * what is this, am I on it, and where do I stand.
 *
 * It used to be the GLOBAL tab of Friends, behind a JOIN THE BOARD button, with
 * the name it would publish set somewhere else (Friends → ADD). Students could
 * not tell what the board was, or that they were not on it, so it got its own
 * button in the header, its own screen, and a join form that asks for the name
 * in the same place.
 *
 * It is also offered once, right after the starter is chosen (see offer()),
 * because that is the one moment every new trainer passes through, and joining
 * then means the first day of studying already counts.
 *
 * Nothing here decides what is public. The row is built and published by the
 * engine (publishBoardRow) and firestore.rules decides who may read it; this
 * file only draws what came back, the same rule Friends follows.
 */

/** Names arrive from other students' accounts, so nothing is trusted raw. */
function besc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const bnum = (n) => Number(n || 0).toLocaleString();

/**
 * A refresh press inside this window redraws what is already on screen. The
 * board is one query of up to 25 documents, rows republish at most every half
 * hour, and every read comes out of the faculty's shared daily quota.
 */
const BOARD_REFRESH_MIN_MS = 20000;

class FlickemonLeaderboard {
    constructor(engine, ui) {
        this.engine = engine;
        this.ui = ui;
        this.config = window.FlickemonConfig;
        this.board = null;
        this.error = '';
        this.busy = false;
        this.lastReadAt = 0;
    }

    // ─────────────────────────── Entry ───────────────────────────

    async open() {
        const modal = this.mount('Leaderboard');
        const status = await this.engine.pvpMyCode();
        if (!status || !status.signedIn) {
            this.ui.renderSignInNeeded(modal.body, {
                title: 'SIGN IN FOR THE LEADERBOARD',
                sub: 'The leaderboard needs an account, so your score has a name on it.',
                onSignedIn: async () => { this.close(); await this.open(); },
            });
            return;
        }
        this.email = status.email || '';
        this.uid = status.uid || '';
        this.board = null;
        this.error = '';
        this.render();
        await this.load();
    }

    /**
     * The invitation shown right after the starter is chosen.
     *
     * Only for a signed-in student who is not on the board yet: someone who
     * chose "Continue without signing in" a moment ago has already said no to
     * an account, and asking again straight away would be nagging. Returns
     * whether anything was shown.
     */
    async offer(partnerName) {
        if (this.engine.isOnLeaderboard()) return false;
        const status = await this.engine.pvpMyCode().catch(() => null);
        if (!status || !status.signedIn) return false;
        this.email = status.email || '';
        this.uid = status.uid || '';

        const modal = this.mount('Leaderboard');
        modal.body.innerHTML = `
            <div class="board board-offer">
                <p class="board-trophy" aria-hidden="true">🏆</p>
                <p class="pvp-8bit">JOIN TODAY'S LEADERBOARD?</p>
                <p class="pvp-sub">${partnerName ? `${besc(partnerName)} is ready to go. ` : ''}Want
                    to see how your studying stacks up against other students?</p>
                ${this.renderHowItWorks()}
                ${this.renderJoinForm({ offer: true })}
                <p class="pvp-sub small">Join or leave any time from the 🏆 button at the top
                    of Flickémon.</p>
            </div>`;
        this.bindJoinForm(modal.body, {
            onJoined: () => this.renderJoined(),
            onSkip: () => this.close(),
        });
        return true;
    }

    /** One modal at a time; the overlay and the ✕ both close it. */
    mount(title) {
        this.close();
        const modal = this.ui.createModalOverlay(title);
        modal.overlay.classList.add('board-overlay');
        modal.overlay.addEventListener('click', (e) => {
            if (e.target === modal.overlay) this.close();
        });
        modal.overlay.querySelector('.flickemon-modal-close')
            ?.addEventListener('click', () => this.close());
        this.modal = modal;
        return modal;
    }

    close() {
        if (this.modal) this.ui.closeModal(this.modal.overlay);
        this.modal = null;
    }

    // ─────────────────────────── Loading ───────────────────────────

    /**
     * Publishes our own row first, if it is due, then reads the board.
     *
     * A board that leaves out the person looking at it reads as broken. The
     * publish is usually skipped by its own floor and fingerprint, and then
     * costs nothing.
     */
    async load({ manual = false } = {}) {
        if (manual && Date.now() - this.lastReadAt < BOARD_REFRESH_MIN_MS) return;
        this.lastReadAt = Date.now();
        this.error = '';
        try {
            await this.engine.publishBoardRow().catch(() => {});
            const res = await this.engine.friendBoardRead(this.engine.today());
            if (res && res.ok) this.board = res.board || [];
            else this.error = (res && res.error) || 'Could not load the leaderboard.';
        } catch (e) {
            this.error = (e && e.message) || 'Could not load the leaderboard.';
        }
        if (this.modal) this.render();
    }

    // ─────────────────────────── Rendering ───────────────────────────

    render() {
        if (!this.modal) return;
        this.modal.body.innerHTML = `
            <div class="board">
                <div class="board-hero">
                    <p class="board-trophy" aria-hidden="true">🏆</p>
                    <div>
                        <p class="pvp-8bit">TODAY'S LEADERBOARD</p>
                        <p class="pvp-sub">Students ranked by the EXP their Pokémon earned
                            today. Everyone starts again from zero at midnight.</p>
                    </div>
                </div>
                ${this.engine.isOnLeaderboard() ? this.renderStanding() : `
                    ${this.renderHowItWorks()}
                    ${this.renderJoinForm({ offer: false })}`}
                ${this.renderRanking()}
                <p class="friends-foot">Ranked by EXP earned today, never by how long you
                    studied. Your row updates at most every 30 minutes while you study.</p>
            </div>`;
        this.bind();
    }

    renderHowItWorks() {
        return `
            <ol class="board-steps">
                <li><b>Join once</b> and pick the name others see.</li>
                <li><b>Study a lecture.</b> Your team earns EXP while it plays.</li>
                <li><b>Climb.</b> More EXP today, higher on the board.</li>
            </ol>`;
    }

    /**
     * The name field and the button, in one place.
     *
     * The name is optional. Left empty, the board shows the first three letters
     * of the student's address (leaderboardLabel), which is enough to find
     * yourself and not enough for anyone else to identify you.
     */
    renderJoinForm({ offer }) {
        const name = this.engine.getUsername();
        const fallback = this.config.leaderboardLabel('', this.email);
        return `
            <div class="board-join">
                <label class="board-name-label" for="board-name">Name on the leaderboard</label>
                <input id="board-name" class="board-name-input" maxlength="${this.config.USERNAME_MAX || 20}"
                       autocomplete="off" spellcheck="false"
                       value="${besc(name)}" placeholder="${besc(fallback)}"/>
                <p class="pvp-sub small">${name
                    ? 'This is your username. Change it here if you like.'
                    : `Optional. Leave it empty and you appear as <b>${besc(fallback)}</b>.
                       Letters, numbers, dots and underscores.`}</p>
                <p class="pvp-sub small board-shared">Other signed-in students see this name,
                    today's EXP, levels gained and your streak. Never your email or your
                    study hours.</p>
                <p class="pvp-error board-error" role="alert"></p>
                <div class="board-join-actions">
                    <button class="pvp-btn board-join-btn">JOIN THE LEADERBOARD</button>
                    ${offer ? '<button class="pvp-btn ghost board-skip-btn">NOT NOW</button>' : ''}
                </div>
            </div>`;
    }

    /** Where I stand, for a student who has joined. */
    renderStanding() {
        const label = this.engine.getUsername()
            || this.config.leaderboardLabel('', this.email);
        const rank = this.board ? this.board.findIndex(r => r.uid === this.uid) : -1;
        const today = this.engine.todayProgress();
        const where = !this.board ? 'Checking your place…'
            : rank >= 0 ? `You are <b>#${rank + 1}</b> today.`
            : `You are not in today's top ${this.board.length || 25} yet. Study a lecture to climb.`;
        return `
            <div class="board-standing">
                <p class="pvp-sub">On the leaderboard as <b>${besc(label)}</b> ·
                    ${bnum(today.exp)} EXP today</p>
                <p class="board-where">${where}</p>
                <button class="pvp-btn ghost small board-leave-btn">LEAVE THE LEADERBOARD</button>
            </div>`;
    }

    renderRanking() {
        if (this.error) return `<p class="friends-error">${besc(this.error)}</p>`;
        if (!this.board) return '<p class="pvp-sub">Loading…</p>';
        if (this.board.length === 0) {
            return `<p class="pvp-sub board-empty">Nobody has scored today yet.
                ${this.engine.isOnLeaderboard() ? 'Study a lecture and the top spot is yours.' : ''}</p>`;
        }
        return `
            <div class="board-list-head">
                <p class="friends-heading">TOP ${this.board.length} TODAY</p>
                <button class="pvp-btn ghost small board-refresh-btn" title="Load the latest">↻</button>
            </div>
            <ol class="friends-rank board-rank">
                ${this.board.map((r, i) => `
                    <li class="friends-row ${r.uid === this.uid ? 'me' : ''} ${i < 3 ? `podium p${i + 1}` : ''}">
                        <span class="friends-rank-n">${i + 1}</span>
                        <span class="friends-name">${besc(r.label || '—')}${r.uid === this.uid ? ' <b>(you)</b>' : ''}</span>
                        <span class="friends-exp">${bnum(r.todayExp)} EXP</span>
                        ${r.levels ? `<span class="friends-lv" title="Levels gained today">▲${r.levels}</span>` : ''}
                        ${r.streak ? `<span class="friends-streak" title="${r.streak} day streak">🔥${r.streak}</span>` : ''}
                    </li>`).join('')}
            </ol>`;
    }

    /** The offer, once joined: a confirmation and a way out. */
    renderJoined() {
        if (!this.modal) return;
        const label = this.engine.getUsername()
            || this.config.leaderboardLabel('', this.email);
        this.modal.body.innerHTML = `
            <div class="board board-offer">
                <p class="board-trophy" aria-hidden="true">🏆</p>
                <p class="pvp-8bit">YOU'RE ON THE BOARD</p>
                <p class="pvp-sub">You appear as <b>${besc(label)}</b>. Study a lecture and
                    your EXP starts counting. Press 🏆 at the top of Flickémon to see where
                    you stand.</p>
                <button class="pvp-btn board-done-btn">START STUDYING</button>
            </div>`;
        this.modal.body.querySelector('.board-done-btn')
            .addEventListener('click', () => this.close());
    }

    // ─────────────────────────── Wiring ───────────────────────────

    bind() {
        const body = this.modal.body;
        this.bindJoinForm(body, { onJoined: () => this.load() });
        body.querySelector('.board-leave-btn')?.addEventListener('click', async () => {
            await this.guard(() => this.engine.setOnLeaderboard(false, this.email));
            this.board = null;
            this.render();
            this.load();
        });
        body.querySelector('.board-refresh-btn')
            ?.addEventListener('click', () => this.load({ manual: true }));
    }

    bindJoinForm(root, { onJoined, onSkip }) {
        const btn = root.querySelector('.board-join-btn');
        if (!btn) return;
        const input = root.querySelector('.board-name-input');
        const errEl = root.querySelector('.board-error');
        const say = (message) => {
            errEl.textContent = message || '';
            errEl.classList.toggle('visible', Boolean(message));
        };

        btn.addEventListener('click', async () => {
            say('');
            btn.disabled = true;
            btn.textContent = 'JOINING…';
            const res = await this.join(input ? input.value : '');
            if (res.ok) return onJoined && onJoined();
            say(res.reason);
            btn.disabled = false;
            btn.textContent = 'JOIN THE LEADERBOARD';
        });
        input?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') btn.click();
        });
        root.querySelector('.board-skip-btn')
            ?.addEventListener('click', () => onSkip && onSkip());
    }

    /**
     * Claims the name first, then joins.
     *
     * In that order because the name is the part that can fail for a reason
     * the student can fix (taken, too short), and a row published under the
     * address fragment a second before the name is refused would be the wrong
     * name on the board.
     */
    async join(rawName) {
        const raw = String(rawName || '').trim();
        if (raw && this.config.normaliseUsername(raw) !== this.engine.getUsername()) {
            const named = await this.guard(() => this.engine.setUsername(raw));
            if (!named || !named.ok) {
                return { ok: false, reason: (named && named.reason) || 'Could not save that name.' };
            }
        }
        const res = await this.guard(() => this.engine.setOnLeaderboard(true, this.email));
        if (!res || !res.ok) {
            return { ok: false, reason: (res && res.error) || 'Could not join. Try again.' };
        }
        return { ok: true };
    }

    /** One write at a time, and never a rejection escaping into the page. */
    async guard(fn) {
        if (this.busy) return null;
        this.busy = true;
        try {
            return await fn();
        } catch (e) {
            return { ok: false, error: (e && e.message) || 'That did not work.' };
        } finally {
            this.busy = false;
        }
    }
}

window.FlickemonLeaderboard = FlickemonLeaderboard;
