/**
 * Flickémon Move Editor
 * ─────────────────────
 * Where a trainer picks the four moves a Pokémon fights with, for PVP and for
 * battles against the CPU.
 *
 * The choice is stored on the party member (engine.setMoves) and applied when
 * a battle team is built (FlickemonBattle.movesetFor), so this file only draws
 * the choice and sends it. A Pokémon nobody has customised keeps the
 * recommended four, which still update as it levels.
 *
 * Opened from the Party tab and from the team strip in both battle lobbies.
 */

function mesc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g,
        c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

class FlickemonMoveEditor {
    constructor(engine, ui) {
        this.engine = engine;
        this.ui = ui;
        this.config = window.FlickemonConfig;
        this.B = window.FlickemonBattle;
        this.selectedSlot = -1;
        this.hint = '';
    }

    /** `onClose` runs after the editor closes, so a lobby can redraw its strip. */
    open(instanceId, { onClose } = {}) {
        this.close();
        this.instanceId = instanceId;
        this.onClose = onClose;
        this.selectedSlot = -1;
        this.hint = '';
        const modal = this.ui.createModalOverlay('Moves');
        modal.overlay.classList.add('moves-overlay');
        modal.overlay.addEventListener('click', (e) => {
            if (e.target === modal.overlay) this.close();
        });
        modal.overlay.querySelector('.flickemon-modal-close')
            ?.addEventListener('click', () => this.close());
        this.modal = modal;
        this.render();
    }

    close() {
        if (!this.modal) return;
        this.ui.closeModal(this.modal.overlay);
        this.modal = null;
        if (typeof this.onClose === 'function') this.onClose();
    }

    render() {
        if (!this.modal) return;
        const pokemon = this.engine.getParty().find(p => p.instanceId === this.instanceId);
        const set = this.engine.getMoveset(this.instanceId);
        if (!pokemon || !set) {
            this.modal.body.innerHTML = '<p class="pvp-sub">That Pokémon is no longer in your party.</p>';
            return;
        }
        const species = this.engine.getSpeciesForPokemon(pokemon);
        const name = pokemon.nickname || species.name;
        const inUse = new Set(set.moves.map(m => m.id));
        const size = this.B.MOVESET_SIZE;

        const stats = m => `${m.power ? `PWR ${m.power}` : 'STATUS'} · ACC ${m.accuracy} · PP ${m.pp}`;
        const slot = (m, i) => m ? `
            <div class="moves-slot accent-${m.type}${i === this.selectedSlot ? ' selected' : ''}"
                 data-slot="${i}" role="button" tabindex="0"
                 aria-pressed="${i === this.selectedSlot}"
                 title="Select to swap it for another move">
                <span class="moves-slot-name">${mesc(m.name)}</span>
                <span class="type-badge" data-type="${m.type}">${m.type}</span>
                <span class="moves-slot-stats">${stats(m)}</span>
                <span class="moves-slot-hint">${mesc(this.B.describeMove(m))}</span>
                ${set.moves.length > 1 ? `<button class="moves-slot-remove" data-id="${m.id}"
                    title="Remove ${mesc(m.name)}" aria-label="Remove ${mesc(m.name)}">✕</button>` : ''}
            </div>` : `
            <div class="moves-slot empty"><span>Empty slot</span><span class="moves-slot-hint">Add a move below</span></div>`;

        const row = m => {
            const on = inUse.has(m.id);
            const action = on ? 'IN USE' : set.moves.length < size ? '+ ADD'
                : this.selectedSlot >= 0 ? 'SWAP IN' : 'SWAP';
            return `
                <li>
                    <button class="moves-row accent-${m.type}${on ? ' on' : ''}" data-id="${m.id}"
                            aria-pressed="${on}"
                            title="${on ? 'Press to remove it from the four' : 'Press to fight with it'}">
                        <span class="type-badge" data-type="${m.type}">${m.type}</span>
                        <span class="moves-row-name">${mesc(m.name)}</span>
                        <span class="moves-row-stats">${stats(m)}</span>
                        <span class="moves-row-hint">${mesc(this.B.describeMove(m))}</span>
                        <span class="moves-row-action">${action}</span>
                    </button>
                </li>`;
        };

        this.modal.body.innerHTML = `
            <div class="moves">
                <div class="moves-head">
                    <img src="${this.config.getSpriteUrl(this.engine.spriteIdFor(pokemon), pokemon.shiny)}"
                         alt="" class="moves-sprite${pokemon.shiny ? ' is-shiny' : ''}"/>
                    <div>
                        <p class="moves-name">${mesc(name)} <span>Lv${pokemon.level}</span></p>
                        <div class="partner-types">${species.types.map(t =>
                            `<span class="type-badge" data-type="${t}">${t}</span>`).join('')}</div>
                    </div>
                </div>
                <p class="pvp-sub">Up to four moves, used in PVP and against the CPU. It can learn
                    moves of its own ${species.types.length > 1 ? 'types' : 'type'} and Normal moves,
                    and stronger ones as it levels up.</p>

                <div class="moves-section-head">
                    <p class="friends-heading">FIGHTS WITH</p>
                    <span class="moves-mode">${set.custom ? 'Your choice' : 'Recommended'}</span>
                </div>
                <div class="moves-slots">
                    ${Array.from({ length: size }, (_, i) => slot(set.moves[i], i)).join('')}
                </div>
                <p class="moves-hint" role="status">${mesc(this.hint)}</p>
                ${set.custom ? '<button class="pvp-btn ghost small moves-reset">USE RECOMMENDED MOVES</button>' : ''}

                <p class="friends-heading">CAN LEARN NOW</p>
                <ul class="moves-list">${set.learnable.map(row).join('')}</ul>

                ${set.locked.length ? `
                    <p class="friends-heading">LEARNS LATER</p>
                    <ul class="moves-list locked">${set.locked.map(m => `
                        <li class="moves-row locked accent-${m.type}">
                            <span class="type-badge" data-type="${m.type}">${m.type}</span>
                            <span class="moves-row-name">${mesc(m.name)}</span>
                            <span class="moves-row-stats">${stats(m)}</span>
                            <span class="moves-row-action">Lv${m.unlocksAt}</span>
                        </li>`).join('')}</ul>` : ''}
            </div>`;
        this.bind(set);
    }

    bind(set) {
        const body = this.modal.body;
        const ids = set.moves.map(m => m.id);

        body.querySelectorAll('.moves-slot[data-slot]').forEach(el => {
            const pick = () => {
                const i = Number(el.dataset.slot);
                this.selectedSlot = this.selectedSlot === i ? -1 : i;
                this.hint = this.selectedSlot >= 0
                    ? `Now pick the move to put in place of ${set.moves[i].name}.` : '';
                this.render();
            };
            el.addEventListener('click', (e) => {
                if (e.target.closest('.moves-slot-remove')) return;
                pick();
            });
            el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
            });
        });

        body.querySelectorAll('.moves-slot-remove').forEach(btn => {
            btn.addEventListener('click', () => this.save(ids.filter(id => id !== btn.dataset.id)));
        });

        body.querySelectorAll('.moves-row[data-id]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.id;
                if (ids.includes(id)) {
                    if (ids.length === 1) {
                        this.hint = 'A Pokémon needs at least one move.';
                        return this.render();
                    }
                    return this.save(ids.filter(x => x !== id));
                }
                if (ids.length < this.B.MOVESET_SIZE) return this.save([...ids, id]);
                if (this.selectedSlot < 0) {
                    this.hint = 'All four slots are full. Tap one of the four above, then the move to swap in.';
                    return this.render();
                }
                const next = ids.slice();
                next[this.selectedSlot] = id;
                return this.save(next);
            });
        });

        body.querySelector('.moves-reset')?.addEventListener('click', () => this.save([]));
    }

    async save(ids) {
        this.selectedSlot = -1;
        this.hint = '';
        try {
            await this.engine.setMoves(this.instanceId, ids);
        } catch (e) {
            this.hint = (e && e.message) || 'Could not change the moves.';
        }
        this.render();
    }
}

window.FlickemonMoveEditor = FlickemonMoveEditor;
