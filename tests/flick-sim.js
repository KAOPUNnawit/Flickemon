/**
 * Flick, a student's devices, and their tabs, on one simulated clock.
 * ───────────────────────────────────────────────────────────────────
 * test_flick_progress.js drives the engine with readings written by hand, and
 * test_played_here.js drives the content script with events written by hand.
 * Neither can show what happens when the two meet FlickPlayer: a resume seek
 * landing around canplay, a post every 20 seconds and on pause, a list that
 * only catches up on a 60-second poll or a websocket push, a second tab with
 * its own idea of where every lecture is. That meeting is where "studied on
 * another device" has kept coming from, so this puts all of it in one room.
 *
 * Each tab with the extension runs the REAL config, battle, progress, engine
 * and content scripts in a VM context of its own, as Chrome runs one content
 * script world per tab. Tabs on one device share one chrome.storage.local and
 * one device ID; nothing else. Flick itself is modelled from FlickPlayer's
 * source (src/app/home/course/course.page.{ts,html}, man.service.ts):
 *
 *   - viewVideo() calls src() and then assigns currentVideo, so the list's
 *     highlight moves on the next change-detection pass;
 *   - loadedmetadata seeks to the saved end_time, unless it is 99.5% done,
 *     using the copy of the record this tab last rendered;
 *   - timeupdate (throttled to one per 2s) and pause feed a pairwise stream
 *     that posts the position every 20s while playing and on a pause that is
 *     not a seek; `ended` posts too;
 *   - the server keeps the LAST position posted, not the furthest;
 *   - each tab re-polls every 60s and takes websocket pushes in between;
 *   - a lecture with an evaluation and no record is shown as watched.
 *
 * Not a test file itself (no test_ prefix): test_flick_sim.js uses it.
 */
'use strict';

const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { parseHTML } = require('linkedom');

const ROOT = path.join(__dirname, '..') + '/';
const SCRIPTS = [
    'content/flickemon-config.js',
    'content/flickemon-battle.js',
    'content/flickemon-flick-progress.js',
    'content/flickemon-engine.js',
    'content/content-script.js',
].map(file => new vm.Script(fs.readFileSync(ROOT + file, 'utf8'), { filename: file }));

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** Lets every promise the last timer started run to completion. */
async function settle() {
    for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
}

class Clock {
    constructor(start) {
        this.now = start;
        this.timers = [];
        this.seq = 0;
        this.errors = [];
    }

    add(fn, ms, every, owner) {
        const id = ++this.seq;
        const wait = Math.max(0, Number(ms) || 0);
        this.timers.push({ id, at: this.now + wait, fn, every: every ? Math.max(1, wait) : 0, owner });
        return id;
    }
    setTimeout(fn, ms, owner) { return this.add(fn, ms, false, owner); }
    setInterval(fn, ms, owner) { return this.add(fn, ms, true, owner); }
    clear(id) { this.timers = this.timers.filter(t => t.id !== id); }
    clearOwner(owner) { this.timers = this.timers.filter(t => t.owner !== owner); }

    /** Runs every timer due in the next `ms`, in order, settling after each. */
    async advance(ms) {
        const end = this.now + ms;
        for (;;) {
            let next = null;
            for (const t of this.timers) {
                if (t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
            }
            if (!next) break;
            this.now = next.at;
            if (next.every) next.at += next.every;
            else this.timers = this.timers.filter(t => t !== next);
            try {
                const out = next.fn();
                if (out && typeof out.catch === 'function') out.catch(err => this.errors.push(err));
            } catch (err) {
                this.errors.push(err);
            }
            await settle();
        }
        this.now = end;
        await settle();
    }
}

/** One device's chrome.storage.local, shared by every tab on it. */
class DeviceStorage {
    constructor(clock) {
        this.clock = clock;
        this.data = {};
        this.listeners = [];
    }

    api(owner) {
        const pick = keys => {
            if (keys === null || keys === undefined) return clone(this.data);
            const list = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
            const out = {};
            for (const k of list) if (Object.prototype.hasOwnProperty.call(this.data, k)) out[k] = clone(this.data[k]);
            return out;
        };
        const changed = changes => {
            // Chrome tells every context, the writer included, a moment later.
            for (const { fn } of this.listeners.slice()) {
                this.clock.setTimeout(() => fn(clone(changes), 'local'), 0, owner);
            }
        };
        return {
            local: {
                get: async keys => pick(keys),
                set: async items => {
                    const changes = {};
                    for (const [k, v] of Object.entries(items)) {
                        changes[k] = { oldValue: clone(this.data[k]), newValue: clone(v) };
                        this.data[k] = clone(v);
                    }
                    changed(changes);
                },
                remove: async keys => {
                    const changes = {};
                    for (const k of [].concat(keys)) {
                        if (!(k in this.data)) continue;
                        changes[k] = { oldValue: clone(this.data[k]) };
                        delete this.data[k];
                    }
                    changed(changes);
                },
            },
            onChanged: {
                addListener: fn => this.listeners.push({ fn, owner }),
                removeListener: fn => { this.listeners = this.listeners.filter(l => l.fn !== fn); },
            },
        };
    }

    forget(owner) { this.listeners = this.listeners.filter(l => l.owner !== owner); }
}

/**
 * navigator.locks for one device. Web Locks are per origin, so every Flick tab
 * in a browser shares one set; requests are granted in the order they arrive.
 */
class DeviceLocks {
    constructor() { this.queues = new Map(); }

    request(name, options, callback) {
        const cb = typeof options === 'function' ? options : callback;
        const prev = this.queues.get(name) || Promise.resolve();
        const run = prev.then(() => cb({ name, mode: 'exclusive' }));
        this.queues.set(name, run.catch(() => {}));
        return run;
    }
}

/** Flick's backend: play records, evaluations, and the push to every client. */
class FlickServer {
    constructor(clock, course) {
        this.clock = clock;
        this.course = course;
        this.records = {};
        this.evaluations = {};
        this.clients = new Set();
        this.posts = [];
    }

    post(lectureId, position, from) {
        const record = {
            video_id: lectureId,
            end_time: position,
            played_at: new Date(this.clock.now).toISOString(),
        };
        this.records[lectureId] = record;
        this.posts.push({ at: this.clock.now, lectureId, position, from });
        // A dropped websocket: pages only learn of it at their next poll.
        if (this.pushesDown) return;
        // PlayRecordUpdated, to every open Flick page the student has.
        for (const client of this.clients) {
            this.clock.setTimeout(() => client.pushed(clone(record)), 300, client);
        }
    }
}

/**
 * <video>, with video.js and FlickPlayer's own listeners already on it.
 *
 * A real element in the course page, as it is on Flick: the extension finds
 * the player by querying the DOM, reads its course from the page around it,
 * and marks it as followed with a data- attribute that lives in the DOM.
 * linkedom gives an element no media properties, so they are added here.
 */
function simVideo(document) {
    const v = document.createElement('video');
    v.className = 'vjs-tech';
    v.listeners = {};
    v.currentTime = 0;
    v.duration = NaN;
    v.paused = true;
    v.seeking = false;
    v.ended = false;
    v.readyState = 0;
    v.playbackRate = 1;
    v.ranges = [];
    v.played = {
        get length() { return v.ranges.length; },
        start: i => v.ranges[i][0],
        end: i => v.ranges[i][1],
    };
    // video.js streams through Media Source, so a loaded source is a blob URL.
    Object.defineProperty(v, 'currentSrc', {
        get() { return v.readyState > 0 || Number.isFinite(v.duration) ? 'blob:https://flick.docchula.com/sim' : ''; },
    });
    v.addEventListener = (type, fn) => { (v.listeners[type] = v.listeners[type] || []).push(fn); };
    v.removeEventListener = (type, fn) => {
        v.listeners[type] = (v.listeners[type] || []).filter(f => f !== fn);
    };
    v.fire = (type) => {
        for (const fn of (v.listeners[type] || []).slice()) fn({ type, target: v });
    };
    v.markPlayed = (from, to) => {
        if (!(to > from)) return;
        const r = v.ranges.find(([a, b]) => from <= b + 0.01 && to >= a - 0.01);
        if (r) { r[0] = Math.min(r[0], from); r[1] = Math.max(r[1], to); }
        else v.ranges.push([from, to]);
        v.ranges.sort((a, b) => a[0] - b[0]);
    };
    return v;
}

/**
 * The pages Ionic keeps in the DOM behind the course page, hidden, after a
 * forward navigation: the home page and the year list, in the order they were
 * opened. Modelled on home.page.html and list.page.html.
 */
const STACK_PAGES = {
    home: () => `<div class="ion-page ion-page-hidden" aria-hidden="true"><ion-header><ion-toolbar>`
        + `<ion-title>MDCU Recorded Lecture</ion-title></ion-toolbar></ion-header><ion-content>`
        + `<ion-card color="tertiary"><ion-card-content><ion-item button="true" detail="true"><ion-label>`
        + `<h2>Cardiovascular System</h2></ion-label></ion-item></ion-card-content></ion-card></ion-content></div>`,
    list: course => `<div class="ion-page ion-page-hidden" aria-hidden="true"><ion-header><ion-toolbar>`
        + `<ion-title><span>Year 2</span></ion-title></ion-toolbar></ion-header><ion-content><ion-list>`
        + `<ion-item button><ion-label>${course}</ion-label></ion-item>`
        + `<ion-item button><ion-label>Respiratory System</ion-label></ion-item></ion-list></ion-content></div>`,
};

let tabSeq = 0;

/**
 * One Flick course page in one browser tab: FlickPlayer, and the extension if
 * the device has it.
 */
class FlickTab {
    constructor(device, { extension = device.extension, renderFirst = true, deferSeek = false,
                          stack = [] } = {}) {
        this.id = 'tab' + (++tabSeq);
        this.device = device;
        this.world = device.world;
        this.clock = this.world.clock;
        this.server = this.world.server;
        this.course = this.world.course;
        this.extension = extension;
        // In a browser, Angular's change detection after the click usually
        // beats the media element's queued loadstart; either order is legal.
        this.renderFirst = renderFirst;
        // Whether video.js applies the resume seek at loadedmetadata or holds
        // it until canplay.
        this.deferSeek = deferSeek;
        this.closed = false;

        this.document = parseHTML('<!doctype html><html><head></head><body></body></html>').document;
        this.video = simVideo(this.document);
        this.observers = [];
        this.notices = [];
        this.visibility = 'visible';
        this.windowListeners = {};
        this.documentListeners = {};
        // Every copy of the extension running on this page; see bootCopy.
        this.copies = [];
        this.reloadNotices = 0;
        this.build(stack);

        // FlickPlayer's state.
        this.currentVideo = null;
        this.expectJump = false;
        this.pendingSeek = null;
        this.lastUpdated = 0;          // closure in course.page.ts: survives lecture changes
        this.previous = null;          // pairwise()
        this.throttledUntil = -Infinity;
        this.lectures = this.course.lectures.map(l => ({ ...l, history: { end_time: null, played_at: null } }));
        this.polled = clone(this.server.records);
        this.update = null;
        this.mergeVideoInfo();

        this.wirePlayer();
        this.server.clients.add(this);
        this.clock.setInterval(() => this.poll(), 60000, this);
        this.tickId = null;
    }

    // ── FlickPlayer ────────────────────────────────────────────────────────

    records() {
        const records = clone(this.polled) || {};
        const u = this.update;
        if (u && (!records[u.video_id] || records[u.video_id].played_at < u.played_at)) records[u.video_id] = u;
        return records;
    }

    mergeVideoInfo() {
        const history = this.records();
        const keys = Object.values(history).map(h => h.video_id)
            .sort((a, b) => ('' + history[b].played_at).localeCompare(history[a].played_at));
        this.lastPlayedVideoKey = keys.length ? keys[0] : null;
        for (const lecture of this.lectures) {
            lecture.history = history[lecture.id]
                ?? ((lecture.id in this.server.evaluations && lecture.duration)
                    ? { end_time: lecture.duration, played_at: null }
                    : { end_time: null, played_at: null });
        }
    }

    poll() {
        if (this.closed) return;
        this.polled = clone(this.server.records);
        this.mergeVideoInfo();
        this.render();
    }

    pushed(record) {
        if (this.closed) return;
        this.update = record;
        this.mergeVideoInfo();
        this.render();
    }

    /**
     * The page as ion-router-outlet lays it out: the pages the student came
     * through first, hidden, then the course page with the player in its first
     * column and the lecture list in its second. Built once, so the player and
     * anything the extension put on the page survive a re-render.
     */
    build(stack) {
        const doc = this.document;
        doc.body.innerHTML = '<ion-app><ion-router-outlet></ion-router-outlet></ion-app>';
        this.outlet = doc.querySelector('ion-router-outlet');
        this.page = doc.createElement('div');
        this.page.className = 'ion-page';
        const player = this.world.videojs === 10
            ? '<video-player><flick-video-skin></flick-video-skin></video-player>'
            : '<div class="video-js"></div>';
        this.page.innerHTML = '<ion-header><ion-toolbar><ion-back-button></ion-back-button>'
            + '<ion-title></ion-title></ion-toolbar></ion-header><ion-content><ion-grid><ion-row>'
            + `<ion-col size="12" size-lg>${player}</ion-col>`
            + '<ion-col size="12" size-lg><ion-searchbar></ion-searchbar><ion-list></ion-list></ion-col>'
            + '</ion-row></ion-grid></ion-content>';
        // video.js 10 has no media until a lecture is opened; see mountMedia.
        if (this.world.videojs !== 10) this.page.querySelector('.video-js').appendChild(this.video);
        this.titleEl = this.page.querySelector('ion-title');
        this.listEl = this.page.querySelector('ion-list');
        this.outlet.appendChild(this.page);
        this.setStack(stack);
    }

    /** Which pages sit hidden in front of the course page: 'home', 'list'. */
    setStack(kinds = []) {
        this.stack = kinds.slice();
        for (const old of Array.from(this.outlet.querySelectorAll('.ion-page-hidden'))) old.remove();
        const holder = this.document.createElement('div');
        holder.innerHTML = this.stack.map(kind => STACK_PAGES[kind](this.course.name)).join('');
        for (const node of Array.from(holder.children)) this.outlet.insertBefore(node, this.page);
        for (const cb of this.observers) cb([]);
    }

    render() {
        if (this.closed) return;
        let viewed = 0, duration = 0;
        for (const l of this.lectures) {
            if (!l.duration) continue;
            duration += l.duration;
            if (l.history.end_time) viewed += l.history.end_time;
        }
        const one = x => Number(x.toFixed(1)).toLocaleString('en-US', { maximumFractionDigits: 1 });
        const header = duration > 0
            ? `<small>${one((duration - viewed) / 3600)} hours left (${one((viewed / duration) * 100)}%)</small>` : '';

        const rows = this.lectures.map(l => {
            const open = this.currentVideo && this.currentVideo.id === l.id;
            const color = open ? 'secondary' : (this.lastPlayedVideoKey === l.id && !this.currentVideo ? 'tertiary' : '');
            const colorAttrs = color ? ` color="${color}" class="ion-color ion-color-${color}"` : '';
            const end = l.history.end_time;
            const inMin = l.duration ? Math.round(l.duration / 60) : 0;
            let info = '';
            if (inMin) info += `<span class="time-info">- ${inMin} min </span>`;
            if (end && end > 3) {
                info += '<span class="time-info">';
                if (!l.duration) info += `<span> - ${Math.round(end / 60)} min played </span>`;
                if (l.duration && end / l.duration < 0.95) {
                    info += `<span> - ${Math.round((l.duration - end) / 60)} min left </span>`;
                }
                info += '</span>';
            }
            // Angular sets the bar's value as a property of Ionic's element, not
            // an attribute, and a content script's isolated world cannot see
            // the page's properties -- so on Flick the extension reads the
            // rounded "min left" text instead. World({ exactBar: true }) gives
            // it the attribute, which no real page has.
            const bar = end && l.duration && end > 3 && end / l.duration < 0.95
                ? (this.world.exactBar ? `<ion-progress-bar value="${end / l.duration}"></ion-progress-bar>`
                    : '<ion-progress-bar></ion-progress-bar>') : '';
            const check = end && l.duration && end / l.duration >= 0.95
                ? '<ion-icon class="check-icon" name="checkmark-outline" slot="end"></ion-icon>' : '';
            const resume = this.lastPlayedVideoKey === l.id
                ? '<ion-icon name="pause-circle-outline" slot="end"></ion-icon>' : '';
            return `<ion-item button${colorAttrs}><ion-label class="ion-text-wrap">`
                + `<span class="date">01 Oct 2026</span><span class="date-divider"> | </span>`
                + `${l.title}<small>${l.lecturer}${info}</small>${bar}</ion-label>${check}${resume}</ion-item>`;
        }).join('');

        this.titleEl.innerHTML = `${this.course.name}${header}`;
        this.listEl.innerHTML = rows;
        for (const cb of this.observers) cb([]);
    }

    /**
     * Which video.js tech plays the lecture. A YouTube lecture plays in an
     * <iframe>: video.js disposes the HTML5 tech, which takes its <video> out
     * of the DOM, and comes back with a NEW <video> for the next HTML5 source.
     * FlickPlayer's listeners are on the player, so they hear either tech; the
     * extension can only ever hear a <video>.
     */
    useTech(kind) {
        if ((this.techKind || 'html5') === kind) return;
        this.stopTicking();
        const holder = this.page.querySelector('.video-js');
        if (kind === 'youtube') {
            if (this.video.parentNode) this.video.parentNode.removeChild(this.video);
            const yt = simVideo(this.document);            // never in the DOM
            this.wirePlayer(yt);
            this.video = yt;
            const frame = this.document.createElement('div');
            frame.className = 'vjs-tech';
            frame.innerHTML = '<iframe src="https://www.youtube.com/embed/sim"></iframe>';
            holder.insertBefore(frame, holder.firstChild);
        } else {
            for (const frame of Array.from(holder.querySelectorAll('div.vjs-tech'))) frame.remove();
            const v = simVideo(this.document);
            this.wirePlayer(v);
            this.video = v;
            holder.insertBefore(v, holder.firstChild);
        }
        this.techKind = kind;
        for (const cb of this.observers) cb([]);
    }

    /**
     * video.js 10, as FlickPlayer has used it since 2026-11-15: every lecture
     * gets a NEW media element, appended to <flick-video-skin> (attachMedia in
     * course.page.ts), and the old one loses FlickPlayer's listeners, is paused
     * and is removed (detachMedia). A file plays in a plain <video>; DASH, HLS
     * and YouTube play in custom elements that keep the real <video> -- or a
     * YouTube <iframe> -- in an open shadow root, where a query on the document
     * does not reach.
     */
    mountMedia(lecture) {
        const old = this.video;
        const v = simVideo(this.document);
        this.wirePlayer(v);
        this.video = v;
        if (!old.paused) { old.paused = true; old.fire('pause'); }
        if (this.mediaEl && this.mediaEl.parentNode) this.mediaEl.parentNode.removeChild(this.mediaEl);

        const kind = lecture.youtube ? 'youtube' : (lecture.source || 'dash');
        if (kind === 'mp4') {
            this.mediaEl = v;
        } else {
            this.mediaEl = this.document.createElement(`${kind}-video`);
            const root = this.mediaEl.attachShadow({ mode: 'open' });
            if (kind === 'youtube') root.innerHTML = '<iframe src="https://www.youtube.com/embed/sim"></iframe>';
            else root.appendChild(v);
        }
        this.page.querySelector('flick-video-skin').appendChild(this.mediaEl);
        for (const cb of this.observers) cb([]);
        return v;
    }

    /**
     * video.js redraws its control bar on play and pause -- the button's label
     * changes -- and the extension's MutationObserver sees that at once, before
     * the pause's own post has reached the server, let alone the page.
     */
    redrawControls() {
        for (const cb of this.observers) cb([]);
    }

    /**
     * The listeners FlickPlayer puts on the player when the page is built. They
     * hear only the media that is current: video.js 10 aborts them before it
     * pauses and removes an element it is replacing.
     */
    wirePlayer(v = this.video) {
        const on = (type, fn) => v.addEventListener(type, e => { if (v === this.video) fn(e); });
        on('loadedmetadata', () => {
            const cv = this.currentVideo;
            if (!cv) return;
            if (!cv.duration) cv.duration = v.duration;
            if (cv.history.end_time && this.expectJump
                && (!cv.duration || (cv.history.end_time / cv.duration) < 0.995)) {
                if (this.deferSeek) this.pendingSeek = cv.history.end_time;
                else this.nativeSeek(cv.history.end_time);
            }
            this.expectJump = false;
        });
        on('canplay', () => {
            // video.js applying a seek it was holding: its own listener, so it
            // runs before anything added to the element later.
            if (this.pendingSeek !== null) {
                const at = this.pendingSeek;
                this.pendingSeek = null;
                this.nativeSeek(at);
            }
        });
        on('ended', () => this.updatePlayRecord());
        on('timeupdate', () => {
            if (this.clock.now < this.throttledUntil) return;
            this.throttledUntil = this.clock.now + 2000;
            this.emit();
        });
        on('pause', () => this.emit());
    }

    emit() {
        const v = this.video;
        const current = { currentTime: v.currentTime, isPaused: v.paused, isSeeking: v.seeking };
        const previous = this.previous;
        this.previous = current;
        if (!previous || !this.currentVideo) return;
        if (current.currentTime !== previous.currentTime) {
            if (this.clock.now - this.lastUpdated > 20000) {
                this.lastUpdated = this.clock.now;
                this.updatePlayRecord();
            } else if (current.isPaused && !current.isSeeking) {
                this.updatePlayRecord();
            }
        }
    }

    updatePlayRecord() {
        if (!this.currentVideo) return;
        const id = this.currentVideo.id;
        const at = this.video.currentTime;
        // The request takes a moment to land.
        this.clock.setTimeout(() => this.server.post(id, at, this.id), 120, this);
    }

    /** The element's own seek: seeking, then timeupdate and seeked. */
    nativeSeek(to) {
        const v = this.video;
        const target = Math.max(0, Math.min(Number.isFinite(v.duration) ? v.duration : to, to));
        v.seeking = true;
        v.ended = false;
        v.currentTime = target;
        v.fire('seeking');
        v.fire('timeupdate');
        this.clock.setTimeout(() => {
            if (this.closed) return;
            v.seeking = false;
            v.fire('timeupdate');
            v.fire('seeked');
        }, 60, this);
    }

    // ── What the student does ──────────────────────────────────────────────

    /** Clicks a lecture in the list (viewVideo). */
    open(lectureId) {
        const lecture = this.lectures.find(l => l.id === lectureId);
        const v10 = this.world.videojs === 10;
        if (!v10) this.useTech(lecture.youtube ? 'youtube' : 'html5');
        let v = this.video;
        const hadSource = !v10 && (v.readyState > 0 || Number.isFinite(v.duration));
        this.stopTicking();
        const sourceChange = () => {
            if (v10) v = this.mountMedia(lecture);
            if (hadSource) {
                v.readyState = 0; v.duration = NaN; v.currentTime = 0;
                v.paused = true; v.ended = false; v.seeking = false; v.ranges = [];
                v.fire('emptied');
            }
            v.fire('loadstart');
        };
        // src() first, then currentVideo, then change detection.
        if (this.renderFirst) {
            this.currentVideo = lecture;
            this.expectJump = true;
            this.render();
            sourceChange();
        } else {
            sourceChange();
            this.currentVideo = lecture;
            this.expectJump = true;
            this.clock.setTimeout(() => this.render(), 30, this);
        }
        this.clock.setTimeout(() => {
            if (this.closed || this.currentVideo !== lecture) return;
            v.duration = lecture.realDuration;
            v.readyState = 1;
            v.fire('loadedmetadata');
        }, 150, this);
        this.clock.setTimeout(() => {
            if (this.closed || this.currentVideo !== lecture) return;
            v.readyState = 4;
            v.fire('loadeddata');
            v.fire('canplay');
            v.fire('canplaythrough');
        }, 260, this);
    }

    play() {
        const v = this.video;
        if (!this.currentVideo || !v.paused) return;
        v.paused = false;
        v.ended = false;
        v.fire('play');
        v.fire('playing');
        this.redrawControls();
        this.startTicking();
    }

    pause() {
        const v = this.video;
        if (v.paused) return;
        v.paused = true;
        this.stopTicking();
        v.fire('pause');
        this.redrawControls();
    }

    /** Arrow keys, or a click on the bar: the element seeks, play carries on. */
    seek(to) { if (this.currentVideo) this.nativeSeek(to); }
    skip(by) { this.seek(this.video.currentTime + by); }

    /** Dragging the scrubber: video.js pauses for the drag, then resumes. */
    drag(to) {
        const v = this.video;
        // The bar is only there once something is loaded.
        if (!this.currentVideo || v.readyState < 1) return;
        const wasPlaying = !v.paused;
        if (wasPlaying) { v.paused = true; this.stopTicking(); v.fire('pause'); }
        this.nativeSeek(to);
        if (wasPlaying) this.clock.setTimeout(() => { if (!this.closed) this.play(); }, 200, this);
    }

    rate(r) {
        this.video.playbackRate = r;
        this.video.fire('ratechange');
    }

    startTicking() {
        if (this.tickId) return;
        this.tickId = this.clock.setInterval(() => {
            const v = this.video;
            if (this.closed || v.paused || v.seeking || v.readyState < 3) return;
            const from = v.currentTime;
            const to = Math.min(v.duration, from + 0.25 * v.playbackRate);
            v.currentTime = to;
            v.markPlayed(from, to);
            v.fire('timeupdate');
            if (to >= v.duration) {
                v.paused = true;
                this.stopTicking();
                v.fire('pause');
                v.ended = true;
                v.fire('ended');
            }
        }, 250, this);
    }

    stopTicking() {
        if (this.tickId) this.clock.clear(this.tickId);
        this.tickId = null;
    }

    /**
     * Closes the tab. Chrome fires pagehide first, which is the extension's
     * last chance to push; `abrupt` is a laptop lid shut or a crash, where
     * nothing fires and the tab simply stops.
     */
    close({ abrupt = false } = {}) {
        if (!abrupt) this.fireWindow('pagehide');
        this.closed = true;
        this.stopTicking();
        this.clock.clearOwner(this);
        this.server.clients.delete(this);
        this.device.storage.forget(this);
        this.device.tabs = this.device.tabs.filter(t => t !== this);
    }

    /** The tab goes to the background, or comes back. */
    hide() { this.visibility = 'hidden'; this.fireDocument('visibilitychange'); }
    show() { this.visibility = 'visible'; this.fireDocument('visibilitychange'); }

    fireWindow(type) { for (const fn of (this.windowListeners[type] || []).slice()) fn({ type }); }
    fireDocument(type) { for (const fn of (this.documentListeners[type] || []).slice()) fn({ type }); }

    /**
     * Flickémon is updated or reloaded under this tab. Its scripts keep
     * running, but chrome.runtime has lost its id and every extension call
     * fails from now on, as in Chrome.
     */
    orphan() {
        for (const copy of this.copies) {
            copy.sandbox.chrome.runtime.id = undefined;
            const gone = async () => { throw new Error('Extension context invalidated.'); };
            copy.sandbox.chrome.storage.local = { get: gone, set: gone, remove: gone };
            copy.sandbox.chrome.runtime.sendMessage = gone;
        }
    }

    // ── The extension ──────────────────────────────────────────────────────

    /**
     * Runs the extension in this tab. `id` and `storage` are a copy's own: a
     * second installed copy of Flickémon has a different extension id and a
     * chrome.storage of its own, and shares only the page. See bootCopy.
     */
    async boot({ id = 'sim-extension', storage = this.device.storage } = {}) {
        const tab = this;
        const clock = this.clock;
        const doc = this.document;

        class SimDate extends Date {
            constructor(...a) { if (a.length) super(...a); else super(clock.now); }
            static now() { return clock.now; }
        }

        const document = {
            readyState: 'complete',
            get visibilityState() { return tab.visibility; },
            get body() { return doc.body; },
            get documentElement() { return doc.documentElement; },
            querySelector: sel => doc.querySelector(sel),
            querySelectorAll: sel => doc.querySelectorAll(sel),
            getElementById: id => doc.getElementById(id),
            createElement: tag => doc.createElement(tag),
            addEventListener: (type, fn) => (tab.documentListeners[type] = tab.documentListeners[type] || []).push(fn),
            removeEventListener() {},
        };

        const quiet = { log() {}, info() {}, debug() {}, warn() {}, error: (...a) => tab.world.errors.push(a.join(' ')) };
        const worker = this.device.worker;
        const runtime = { id };
        // Only a device that has a background worker answers; otherwise every
        // message fails, which sendToWorker reads as no answer.
        if (worker) runtime.sendMessage = msg => worker.handle(msg);
        const sandbox = {
            console: quiet,
            Date: SimDate,
            document,
            chrome: { storage: storage.api(this), runtime },
            setTimeout: (fn, ms) => clock.setTimeout(fn, ms, tab),
            clearTimeout: id => clock.clear(id),
            setInterval: (fn, ms) => clock.setInterval(fn, ms, tab),
            clearInterval: id => clock.clear(id),
            requestAnimationFrame: fn => clock.setTimeout(fn, 16, tab),
            MutationObserver: class { constructor(cb) { tab.observers.push(cb); } observe() {} disconnect() {} },
            TextEncoder,
            structuredClone,
            FlickemonUI: class {
                constructor() { this.music = null; }
                renderWidget() { return doc.createElement('div'); }
                syncToolbarLogo() {}
                showFlickCredit(result) { tab.notices.push({ ...result, copy: id }); }
                showReloadNotice() { tab.reloadNotices++; }
            },
            navigator: { userAgent: 'sim', locks: this.device.locks },
            location: { href: 'https://flick.docchula.com/course/sim', hostname: 'flick.docchula.com',
                        reload() {} },
        };
        sandbox.window = sandbox;
        sandbox.self = sandbox;
        sandbox.addEventListener = (type, fn) => (tab.windowListeners[type] = tab.windowListeners[type] || []).push(fn);
        sandbox.removeEventListener = () => {};
        const context = vm.createContext(sandbox);
        for (const script of SCRIPTS) script.runInContext(context);

        const engine = sandbox.flickemonEngine;
        this.copies.push({ id, sandbox, engine, context });
        if (!this.engine) {
            this.engine = engine;
            this.context = context;
        }
        const credit = engine.creditFlickProgress.bind(engine);
        engine.creditFlickProgress = async (reading, ...rest) => {
            const before = tab.world.trace ? clone({
                seen: engine.gameState.flickSeen, here: engine.gameState.flickPlayedHere,
                checkedAt: engine.gameState.flickCheckedAt, local: engine.gameState.flickLocalMinutes,
            }) : null;
            const r = await credit(reading, ...rest);
            if (r && r.rawMinutes > 0) {
                tab.device.paid.push({
                    tab: tab.id, copy: id, at: clock.now, raw: r.rawMinutes,
                    ...(before ? { reading: reading.lectures.map(l => [l.title, l.playedSec, l.from]), before,
                                   records: clone(tab.world.server.records),
                                   video: { at: tab.video.currentTime, lecture: tab.currentVideo && tab.currentVideo.title } } : {}),
                });
            }
            if (tab.world.trace && r) tab.world.trace.push([clock.now, tab.id, r.reason, r.rawMinutes || 0]);
            return r;
        };
        if (tab.world.trace) {
            // What the reading actually works from: after the other tabs'
            // accounting has been folded in.
            const settleReading = engine.settleFlickReading.bind(engine);
            engine.settleFlickReading = async (reading, now) => {
                tab.world.trace.push({ at: clock.now, tab: tab.id, merged: clone({
                    seen: engine.gameState.flickSeen, here: engine.gameState.flickPlayedHere }),
                    stored: clone(Object.values(tab.device.storage.data).find(v => v && v.flickSeen)) &&
                        clone(Object.fromEntries(Object.entries(tab.device.storage.data)
                            .filter(([, v]) => v && v.flickSeen).map(([k, v]) => [k, { seen: v.flickSeen, here: v.flickPlayedHere }]))) });
                return settleReading(reading, now);
            };
            const record = engine.recordPlayedHere.bind(engine);
            engine.recordPlayedHere = async (report, ...rest) => {
                tab.world.trace.push({ at: clock.now, tab: tab.id, report: clone(report) });
                return record(report, ...rest);
            };
        }
        // initExtension awaits the engine's init.
        await settle();
        await clock.advance(0);
        return engine;
    }

    /**
     * A second installed copy of Flickémon on this page -- the beta loaded
     * unpacked beside the Web Store build. Its own id and its own storage;
     * the page, and anything either copy writes into it, are shared.
     */
    bootCopy({ id = 'sim-extension-2' } = {}) {
        return this.boot({ id, storage: this.device.copyStorage || (this.device.copyStorage = new DeviceStorage(this.clock)) });
    }
}

/**
 * Firestore, as background/firestore.js and firestore.rules make it behave for
 * one student's saves: a push replaces the document and is stamped with the
 * server's time; a run's generation can be set but never changed, except by an
 * administrator's wipe, which leaves an empty save under a new one; a pull with
 * `since` answers "unchanged" when nothing was written after it.
 */
class FakeCloud {
    constructor(clock) {
        this.clock = clock;
        this.docs = new Map();
        this.lastStamp = 0;
        this.seq = 0;
        this.writes = 0;
        this.refused = 0;
        this.admins = new Set();
    }

    stamp() {
        const t = Math.max(this.clock.now, this.lastStamp + 1);
        this.lastStamp = t;
        return new Date(t).toISOString();
    }

    key(uid, slot) { return uid + '/' + (slot || 1); }

    pull(uid, slot, since) {
        const doc = this.docs.get(this.key(uid, slot));
        if (!doc) return { signedIn: true, state: null };
        if (since && doc.serverAt && !(Date.parse(doc.serverAt) > Date.parse(since))) {
            return { signedIn: true, unchanged: true, serverAt: doc.serverAt, state: null };
        }
        return {
            signedIn: true, state: doc.state ? clone(doc.state) : null, serverAt: doc.serverAt,
            generation: doc.generation || null, wiped: Boolean(doc.wipedAt), saveName: '', saveNameAt: 0,
        };
    }

    push(uid, slot, state, generation) {
        const k = this.key(uid, slot);
        const doc = this.docs.get(k);
        // generationKept() in firestore.rules.
        if (doc && doc.generation && doc.generation !== generation) {
            this.refused++;
            return { ok: false, reason: 'rejected', error: 'Cloud write failed (403)' };
        }
        const serverAt = this.stamp();
        this.docs.set(k, { state: clone(state), generation: generation || null, serverAt });
        this.writes++;
        return { ok: true, syncedAt: this.clock.now, serverAt };
    }

    wipe(uid, slot) {
        if (!this.admins.has(uid)) return { signedIn: true, ok: false, reason: 'forbidden' };
        const generation = 'wiped-' + (++this.seq);
        const serverAt = this.stamp();
        this.docs.set(this.key(uid, slot), { state: null, generation, wipedAt: serverAt, serverAt });
        this.writes++;
        return { signedIn: true, ok: true, slot: slot || 1, generation, serverAt };
    }

    slots(uid) {
        const out = [];
        for (let n = 1; n <= 6; n++) {
            const doc = this.docs.get(this.key(uid, n));
            out.push({
                slot: n, exists: Boolean(doc),
                hasStarted: Boolean(doc && doc.state && doc.state.hasStarted),
                generation: (doc && doc.generation) || null, wiped: Boolean(doc && doc.wipedAt),
                caughtCount: 0, totalMinutesWatched: (doc && doc.state && doc.state.totalMinutesWatched) || 0,
            });
        }
        return { signedIn: true, slots: out };
    }
}

/**
 * A device's background service worker, answering the engine's messages from
 * the shared FakeCloud. Every answer takes a moment, as a network call does;
 * `offline` makes the network fail and `down` makes the worker not answer.
 */
class SimWorker {
    constructor(device) {
        this.device = device;
        this.auth = null;
        this.latency = 80;
        this.offline = false;
        this.down = false;
        this.log = [];
    }

    signIn(uid, email = uid + '@docchula.com') { this.auth = { uid, email }; }
    signOut() { this.auth = null; }

    handle(msg) {
        const clock = this.device.world.clock;
        return new Promise((resolve, reject) => clock.setTimeout(() => {
            try { resolve(this.answer(msg)); } catch (err) { reject(err); }
        }, this.latency, this.device));
    }

    answer(msg) {
        if (this.down) throw new Error('Could not establish connection. Receiving end does not exist.');
        const cloud = this.device.world.cloud;
        const auth = this.auth;
        this.log.push(msg.type);
        switch (msg.type) {
            case 'AUTH_STATUS':
                return { configured: true, signedIn: Boolean(auth), email: auth ? auth.email : null,
                         uid: auth ? auth.uid : null, pending: false };
            case 'AUTH_SIGN_IN':
                // Google's chooser, answered at once with this device's account.
                if (!auth) return { ok: false, error: 'The user did not approve access.' };
                return { ok: true, uid: auth.uid, email: auth.email };
            case 'AUTH_IS_ADMIN':
                return { signedIn: Boolean(auth), isAdmin: Boolean(auth && cloud.admins.has(auth.uid)) };
            case 'CLOUD_PULL':
                if (!auth) return { signedIn: false, state: null };
                if (this.offline) return { ok: false, error: 'Failed to fetch' };
                return cloud.pull(auth.uid, msg.slot, msg.since);
            case 'CLOUD_PUSH':
                if (!auth) return { ok: false, reason: 'signed-out' };
                if (this.offline) return { ok: false, reason: 'offline', error: 'Failed to fetch' };
                return cloud.push(auth.uid, msg.slot, msg.state, msg.generation);
            case 'CLOUD_WIPE_SLOT':
                if (!auth) return { signedIn: false, ok: false };
                return cloud.wipe(auth.uid, msg.slot);
            case 'CLOUD_SLOTS':
                if (!auth) return { signedIn: false, slots: [] };
                return cloud.slots(auth.uid);
            case 'CLOUD_FLUSH_PENDING':
                return { ok: true, flushed: false };
            default:
                return { ok: true };
        }
    }
}

class Device {
    /**
     * `account` signs this device's copy of Flickémon in to that uid, with a
     * background worker answering from the world's FakeCloud. Without one the
     * device plays locally, as every device here did before the cloud.
     */
    constructor(world, name, { extension = true, account = null } = {}) {
        this.world = world;
        this.name = name;
        this.extension = extension;
        this.storage = new DeviceStorage(world.clock);
        this.locks = new DeviceLocks();
        this.tabs = [];
        this.paid = [];
        this.worker = null;
        if (account) {
            this.worker = new SimWorker(this);
            this.worker.signIn(account);
            // A device signed in before has its save marked as that account's,
            // as signIn() leaves it.
            this.storage.data.flickemon_ext_save_v2 = { ownerUid: account };
        }
    }

    async openTab(opts = {}) {
        const tab = new FlickTab(this, opts);
        this.tabs.push(tab);
        tab.render();
        if (tab.extension) await tab.boot();
        return tab;
    }

    /** Total "studied on another device", in raw minutes, across every tab. */
    totalPaid() { return this.paid.reduce((a, p) => a + p.raw, 0); }
}

class World {
    constructor({ start = Date.UTC(2026, 9, 5, 1, 0, 0), course, exactBar = false, videojs = 8 } = {}) {
        this.exactBar = exactBar;
        // Which video.js FlickPlayer runs: 8 until 2026-11-15, 10 since.
        this.videojs = videojs;
        this.clock = new Clock(start);
        this.errors = [];
        this.course = course || World.defaultCourse();
        this.server = new FlickServer(this.clock, this.course);
        this.cloud = new FakeCloud(this.clock);
        this.devices = [];
    }

    static defaultCourse() {
        return {
            name: 'Cardiovascular System',
            lectures: [
                // `duration` is what Flick stores; `realDuration` is the media's.
                { id: 101, title: 'Cardiac Cycle', lecturer: 'Dr. A', duration: 3020, realDuration: 3020.4 },
                { id: 102, title: 'Heart Sounds', lecturer: 'Dr. B', duration: 2700, realDuration: 2699.8 },
                { id: 103, title: 'ECG Basics', lecturer: 'Dr. C', duration: 5410, realDuration: 5410.2 },
                { id: 104, title: 'Valves', lecturer: 'Dr. D', duration: 751, realDuration: 751.3 },
            ],
        };
    }

    device(name, opts) {
        const d = new Device(this, name, opts);
        this.devices.push(d);
        return d;
    }

    advance(ms) { return this.clock.advance(ms); }
    minutes(n) { return this.clock.advance(n * 60000); }
}

module.exports = { World, Device, FlickTab, Clock, FakeCloud, SimWorker, settle };
