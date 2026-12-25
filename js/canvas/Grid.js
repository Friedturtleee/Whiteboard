/**
 * Grid — draws an infinite grid that adapts density to zoom level.
 *
 * Every fifth line is a line of the next coarser grid. While zooming in, the lines between them fade in and the
 * ones that are there grow stronger, so that no line ever appears, vanishes or changes its weight at once.
 */
const MIN_SPACING_PX = 20;
const STEP = 5;
const LINE_ALPHA = 0.06;

export class Grid {
    constructor() {
        this.baseSpacing = 40;         // base grid spacing in world units
        this.lineColor = '200, 200, 200';
    }

    draw(ctx, camera, canvasWidth, canvasHeight) {
        let spacing = this.baseSpacing;
        const { zoom } = camera;
        if (!Number.isFinite(spacing) || spacing <= 0 || !Number.isFinite(zoom) || zoom <= 0) return;
        while (spacing * zoom < MIN_SPACING_PX) spacing *= STEP;
        while (spacing * zoom >= MIN_SPACING_PX * STEP) spacing /= STEP;

        // Visible world bounds
        const topLeft = camera.screenToWorld(0, 0);
        const bottomRight = camera.screenToWorld(canvasWidth, canvasHeight);

        const firstX = Math.floor(topLeft.x / spacing), lastX = Math.ceil(bottomRight.x / spacing);
        const firstY = Math.floor(topLeft.y / spacing), lastY = Math.ceil(bottomRight.y / spacing);
        if (![firstX, lastX, firstY, lastY].every(Number.isFinite) ||
            (lastX - firstX + lastY - firstY) > 4000) return;

        ctx.lineWidth = 1 / zoom;  // constant screen-space width

        // 0 when the finest lines are just `MIN_SPACING_PX` apart, 1 from twice that distance on.
        const strength = Math.min(1, Math.log2(spacing * zoom / MIN_SPACING_PX));
        const levelOf = index => index % STEP ? 0 : index % (STEP * STEP) ? 1 : 2;
        const alphas = [LINE_ALPHA * strength, LINE_ALPHA * (1 + strength), LINE_ALPHA * 2];
        // One path for all lines of a strength: usually two strokes per frame.
        for (let level = 0; level < alphas.length; level++) {
            const last = alphas[level + 1] === alphas[level] ? level + 1 : level;
            if (alphas[level] > 0) {
                ctx.beginPath();
                for (let i = firstX; i <= lastX; i++) {
                    if (levelOf(i) < level || levelOf(i) > last) continue;
                    ctx.moveTo(i * spacing, topLeft.y); ctx.lineTo(i * spacing, bottomRight.y);
                }
                for (let j = firstY; j <= lastY; j++) {
                    if (levelOf(j) < level || levelOf(j) > last) continue;
                    ctx.moveTo(topLeft.x, j * spacing); ctx.lineTo(bottomRight.x, j * spacing);
                }
                ctx.strokeStyle = `rgba(${this.lineColor}, ${alphas[level]})`;
                ctx.stroke();
            }
            level = last;
        }
    }
}
