/**
 * ImageElement — a bitmap (PNG/JPEG/WebP/GIF) stored inline as a data URL.
 *
 * The source is untrusted (paste, drag & drop, browser extension, JSON):
 * only base64 `data:image/(png|jpeg|webp|gif)` URLs within the size cap are
 * accepted, so the element never fetches a remote resource. SVG goes through
 * MermaidElement, which sanitizes markup before rendering it.
 */
import { Element } from '../core/Element.js';
import { i18n } from '../ui/I18n.js';

/** ≈ 5 MB of binary data once base64 decoded (4/3 overhead + header). */
export const MAX_IMAGE_DATA_URL_LENGTH = 7_000_000;
export const MAX_IMAGE_NATURAL_DIMENSION = 16384;
export const IMAGE_MIME_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]*={0,2}$/;

/** True for an inline, size-capped raster data URL of an allowed type. */
export function isSafeImageDataUrl(value) {
    return typeof value === 'string' && value.length > 0 &&
        value.length <= MAX_IMAGE_DATA_URL_LENGTH && DATA_URL_PATTERN.test(value);
}

export class ImageElement extends Element {
    constructor(x = 0, y = 0, src = '') {
        super('image', x, y, 320, 240);
        this.src = '';
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this.name = '';
        this.label = 'image';
        this.fillColor = 'transparent';
        this.strokeWidth = 0;
        // Resizing an image keeps its aspect ratio (Shift is not needed).
        this.keepAspectRatio = true;
        this.img = null;
        this._loadFailed = false;
        if (src) this.setSource(src);
    }

    /** Replace the bitmap. Returns false (and clears the image) for an unsafe source. */
    setSource(src, { fitToImage = false } = {}) {
        if (!isSafeImageDataUrl(src)) {
            this.src = '';
            this.img = null;
            this._loadFailed = Boolean(src);
            return false;
        }
        this.src = src;
        this._loadedSrc = src;
        this._loadFailed = false;
        this._load({ fitToImage });
        return true;
    }

    _load({ fitToImage = false } = {}) {
        if (typeof Image === 'undefined' || !this.src) { this.img = null; return; }
        const image = new Image();
        image.decoding = 'async';
        this.img = image;
        image.onload = () => {
            if (this.img !== image) return;
            const w = Math.min(image.naturalWidth || image.width, MAX_IMAGE_NATURAL_DIMENSION);
            const h = Math.min(image.naturalHeight || image.height, MAX_IMAGE_NATURAL_DIMENSION);
            if (!this.naturalWidth || !this.naturalHeight) {
                this.naturalWidth = w;
                this.naturalHeight = h;
            }
            if (fitToImage && w > 0 && h > 0) {
                this.width = w;
                this.height = h;
            }
            globalThis.window?.__whiteboard?.renderer?.markDirty();
        };
        image.onerror = () => {
            if (this.img !== image) return;
            this.img = null;
            this._loadFailed = true;
            globalThis.window?.__whiteboard?.renderer?.markDirty();
        };
        image.src = this.src;
    }

    draw(ctx) {
        const { x, y, width: w, height: h, rotation } = this;
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, this.opacity ?? 1));
        if (rotation) {
            const cx = x + w / 2, cy = y + h / 2;
            ctx.translate(cx, cy);
            ctx.rotate(rotation);
            ctx.translate(-cx, -cy);
        }
        const image = this.img;
        if (image && image.complete && (image.naturalWidth || image.width) > 0) {
            ctx.imageSmoothingEnabled = true;
            if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
            if (this.saturation !== undefined && this.saturation < 1 && 'filter' in ctx) {
                ctx.filter = `saturate(${Math.round(this.saturation * 100)}%)`;
            }
            ctx.drawImage(image, x, y, w, h);
            ctx.filter = 'none';
        } else {
            ctx.fillStyle = 'rgba(255,255,255,0.05)';
            ctx.fillRect(x, y, w, h);
            ctx.strokeStyle = 'rgba(255,255,255,0.25)';
            ctx.setLineDash([6, 4]);
            ctx.lineWidth = 1;
            ctx.strokeRect(x, y, w, h);
            ctx.setLineDash([]);
            ctx.fillStyle = this._loadFailed ? '#f2a2a2' : '#bbb';
            ctx.font = '12px sans-serif';
            ctx.fillText(i18n.t(this._loadFailed ? '圖片無法顯示' : '圖片載入中…'), x + 10, y + 20, Math.max(10, w - 20));
        }
        if (this.strokeWidth > 0 && this.color && this.color !== 'transparent') {
            ctx.strokeStyle = this.color;
            ctx.lineWidth = this.strokeWidth;
            ctx.strokeRect(x, y, w, h);
        }
        ctx.restore();
    }

    serialize() {
        return {
            ...super.serialize(),
            src: this.src,
            naturalWidth: this.naturalWidth,
            naturalHeight: this.naturalHeight,
            name: this.name
        };
    }

    deserialize(data) {
        super.deserialize(data);
        this.keepAspectRatio = true;
        this.name = typeof data?.name === 'string' ? data.name.slice(0, 256) : '';
        for (const key of ['naturalWidth', 'naturalHeight']) {
            const value = Number(data?.[key]);
            this[key] = Number.isFinite(value) && value >= 0
                ? Math.min(value, MAX_IMAGE_NATURAL_DIMENSION) : 0;
        }
        const src = data?.src;
        // Collaboration re-applies element data often; keep an already decoded bitmap.
        if (src === this._loadedSrc && this.img) {
            this.src = src;
            return this;
        }
        this.setSource(src);
        return this;
    }

    static fromData(data) {
        return new ImageElement(data?.x, data?.y);
    }
}
