/**
 * Who else is on the board: small avatars next to the board name and live cursors above the canvas.
 * Cursors are DOM nodes, so a moving cursor never makes the board redraw.
 */
import { MAX_WORLD_COORDINATE } from '../core/WhiteboardElementValidation.js';
import { i18n } from '../ui/I18n.js';

const SEND_INTERVAL_MS = 120;
const IDLE_MS = 20_000;
const MAX_AVATARS = 3;
const COLORS = ['#e8590c', '#2f9e44', '#1c7ed6', '#c2255c', '#7048e8', '#0c8599', '#b8860b', '#d6336c'];
const CURSOR_SVG = '<svg width="18" height="20" viewBox="0 0 18 20" aria-hidden="true">' +
    '<path d="M2 2 L15.5 9.5 L9.2 11.2 L6.2 17.5 Z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';

export function peerColor(id) {
    let hash = 0;
    for (const char of String(id)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    return COLORS[hash % COLORS.length];
}

export class Presence {
    /** send(value) delivers one presence message; canSend is false for read-only visitors. */
    constructor(app, { send, canSend, name = '' }) {
        this.app = app;
        this.send = send;
        this.canSend = canSend;
        this.name = name;
        this.peers = new Map();        // id -> { name, role, x, y, node, idleTimer }
        this.sendTimer = null;
        this.lastPoint = null;         // cursor in client coordinates, or null when outside the board
        this.sentGone = true;
        this.layer = document.createElement('div');
        this.layer.id = 'peer-cursors';
        this.layer.setAttribute('aria-hidden', 'true');
        document.body.append(this.layer);
        this._onMove = event => this._moved(event);
        this._onLeave = () => this._left();
        if (canSend) {
            app.canvas.addEventListener('pointermove', this._onMove, { passive: true });
            app.canvas.addEventListener('pointerleave', this._onLeave);
            window.addEventListener('blur', this._onLeave);
        }
        app.renderer.onFrame = () => this._place(false);
    }

    destroy() {
        clearTimeout(this.sendTimer);
        this.app.canvas.removeEventListener('pointermove', this._onMove);
        this.app.canvas.removeEventListener('pointerleave', this._onLeave);
        window.removeEventListener('blur', this._onLeave);
        this.app.renderer.onFrame = null;
        this.clear();
        this.layer.remove();
    }

    /** Connection lost: nobody's position is known any more. */
    clear() {
        for (const peer of this.peers.values()) clearTimeout(peer.idleTimer);
        this.peers.clear();
        this.layer.replaceChildren();
        this._renderAvatars();
    }

    connected() {
        if (this.canSend && this.name) this.send({ name: this.name });
    }

    rename(name) {
        this.name = name;
        if (this.canSend) this.send({ name });
    }

    receive(message) {
        if (Array.isArray(message?.peers)) {
            this._setPeers(message.peers);
            return;
        }
        const peer = this.peers.get(message?.id);
        if (!peer) return;
        if (Number.isFinite(message.x) && Number.isFinite(message.y)) {
            const appeared = peer.x === undefined;
            peer.x = message.x;
            peer.y = message.y;
            this._showCursor(peer, appeared);
        } else this._hideCursor(peer);
    }

    _setPeers(list) {
        const present = new Set();
        const before = this.peers.size;
        for (const { id, name, role } of list) {
            if (typeof id !== 'string') continue;
            present.add(id);
            const peer = this.peers.get(id) || { id };
            peer.name = typeof name === 'string' ? name.slice(0, 40) : '';
            peer.role = role;
            this.peers.set(id, peer);
            if (peer.node) peer.node.lastChild.textContent = this._label(peer);
        }
        for (const [id, peer] of this.peers) {
            if (present.has(id)) continue;
            this._hideCursor(peer);
            this.peers.delete(id);
        }
        this._renderAvatars();
        // Whoever just arrived should see where we are without waiting for a movement.
        if (this.peers.size > before && this.lastPoint) this._schedule();
    }

    _label(peer) {
        return peer.name || i18n.t(peer.role === 'viewer' ? '訪客' : '協作者');
    }

    // ── Own cursor ───────────────────────────────────────────────────────

    _moved(event) {
        // A finger has no cursor: show it only while it touches the board.
        this.lastPoint = { x: event.clientX, y: event.clientY };
        this._schedule();
    }

    _left() {
        this.lastPoint = null;
        this._schedule();
    }

    _schedule() {
        if (!this.canSend || this.sendTimer || !this.peers.size) return;     // alone: send nothing
        this.sendTimer = setTimeout(() => {
            this.sendTimer = null;
            if (!this.peers.size) return;
            const position = this._boardPosition();
            if (position) this.send(position);
            else if (!this.sentGone) this.send({ gone: true });
            this.sentGone = !position;
        }, SEND_INTERVAL_MS);
    }

    /** Where the cursor is on the board; null when it is elsewhere or beyond the last position an object can have. */
    _boardPosition() {
        if (!this.lastPoint) return null;
        const rect = this.app.canvas.getBoundingClientRect();
        const { x, y } = this.app.camera.screenToWorld(this.lastPoint.x - rect.left, this.lastPoint.y - rect.top);
        if (Math.max(Math.abs(x), Math.abs(y)) > MAX_WORLD_COORDINATE) return null;
        return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
    }

    // ── Cursors of the others ────────────────────────────────────────────

    _showCursor(peer, appeared) {
        if (!peer.node) {
            const node = document.createElement('div');
            node.className = 'peer-cursor';
            node.style.setProperty('--peer', peerColor(peer.id));
            node.innerHTML = CURSOR_SVG;
            const label = document.createElement('span');
            label.className = 'whiteboard-user-content';
            label.textContent = this._label(peer);
            node.append(label);
            this.layer.append(node);
            peer.node = node;
            appeared = true;
        }
        peer.node.classList.remove('is-idle');
        clearTimeout(peer.idleTimer);
        peer.idleTimer = setTimeout(() => peer.node?.classList.add('is-idle'), IDLE_MS);
        this._placeOne(peer, !appeared);
    }

    _hideCursor(peer) {
        clearTimeout(peer.idleTimer);
        peer.node?.remove();
        peer.node = null;
        peer.x = peer.y = undefined;
    }

    /** Glide between received positions, but follow our own panning and zooming without lag. */
    _place(glide) {
        for (const peer of this.peers.values()) if (peer.node) this._placeOne(peer, glide);
    }

    _placeOne(peer, glide) {
        const { x, y } = this.app.camera.worldToScreen(peer.x, peer.y);
        const transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        if (peer.transform === transform && glide === false) return;
        peer.transform = transform;
        peer.node.classList.toggle('is-gliding', glide);
        peer.node.style.transform = transform;
    }

    // ── Avatars ──────────────────────────────────────────────────────────

    _renderAvatars() {
        const anchor = document.getElementById('btn-cloud-boards');
        let bar = document.getElementById('peer-avatars');
        if (!this.peers.size || !anchor) {
            bar?.remove();
            return;
        }
        if (!bar) {
            bar = document.createElement('div');
            bar.id = 'peer-avatars';
            anchor.after(bar);
        }
        const peers = [...this.peers.values()];
        const shown = peers.length > MAX_AVATARS + 1 ? peers.slice(0, MAX_AVATARS) : peers;
        const nodes = shown.map(peer => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'peer-avatar';
            button.style.setProperty('--peer', peerColor(peer.id));
            const label = this._label(peer);
            button.textContent = [...label][0].toUpperCase();
            button.dataset.tooltip = label;
            button.setAttribute('aria-label', label);
            button.addEventListener('click', () => this._goTo(peer));
            return button;
        });
        if (shown.length < peers.length) {
            const more = document.createElement('span');
            more.className = 'peer-avatar';
            more.textContent = `+${peers.length - shown.length}`;
            more.dataset.tooltip = peers.slice(shown.length).map(peer => this._label(peer)).join('、');
            nodes.push(more);
        }
        bar.replaceChildren(...nodes);
    }

    /** Centre the view on someone's cursor. */
    _goTo(peer) {
        if (peer.x === undefined) {
            this.app._toast('對方的游標目前不在白板上。', 2500);
            return;
        }
        const { camera, canvas } = this.app;
        this.app._animateCamera({
            zoom: camera.zoom,
            x: peer.x - canvas.clientWidth / 2 / camera.zoom,
            y: peer.y - canvas.clientHeight / 2 / camera.zoom
        });
    }
}
