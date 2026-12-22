import { tidyTreeX, treeLevelOffsets } from '../graph/GraphAutoLayout.js';

export class TreeLayout {
    static layout(root, options = {}) {
        if (!root || root.value === null) return;
        const nodeRadius = Math.max(1, options.nodeRadius || 18);
        // Leave a visible gap between same-level nodes. Keeping each child
        // subtree in a disjoint horizontal span also prevents its edges from
        // running through a neighboring node.
        const minimumSpacing = nodeRadius * 2 + 12;
        let weightSpacing = 0;
        if (options.hasWeights) {
            const pending = [root], seen = new Set();
            while (pending.length) {
                const node = pending.pop();
                if (!node || seen.has(node)) continue;
                seen.add(node);
                const weight = node.meta?.edgeWeight;
                if (weight != null && String(weight).trim()) {
                    const labelWidth = Math.min(320, String(weight).length * 6.7);
                    // Sibling edge midpoints are only half as far apart as
                    // their child nodes. Reserve room for the full labels.
                    weightSpacing = Math.max(weightSpacing, 2 * (labelWidth + 10));
                }
                for (const child of node.children || []) pending.push(child);
            }
        }
        const spacingX = Math.max(options.nodeSpacingX || 40, minimumSpacing, weightSpacing);
        const spacingY = Math.max(options.levelSpacingY || 60, minimumSpacing);
        const startX = options.startX || 0;
        const startY = options.startY || 0;

        // Collect the tree top-down. Placeholder children (null or value
        // null) are skipped, and a node reachable twice is placed once.
        const nodes = [root];
        const indexOf = new Map([[root, 0]]);
        const children = [];
        const depth = [0];
        for (let head = 0; head < nodes.length; head++) {
            const node = nodes[head];
            const kids = [];
            const onlyChild = options.showSides && (node.children || []).filter(Boolean).length === 1;
            for (const child of node.children || []) {
                if (!child && onlyChild) {
                    // An invisible sibling keeps an only child visibly on its own side.
                    kids.push(nodes.length);
                    depth.push(depth[head] + 1);
                    nodes.push({ children: [] });
                    continue;
                }
                if (!child || child.value === null || indexOf.has(child)) continue;
                indexOf.set(child, nodes.length);
                kids.push(nodes.length);
                depth.push(depth[head] + 1);
                nodes.push(child);
            }
            children.push(kids);
        }
        const order = nodes.map((_, index) => index);

        // Reingold–Tilford: subtrees are packed as tightly as their
        // contours allow (not one column per leaf) and each parent is
        // centered over its children; unary chains stay vertical.
        const xs = tidyTreeX(children, order, depth, spacingX);
        const levelY = options.fanClearance === false
            ? null
            : treeLevelOffsets(children, order, xs, depth, spacingY, nodeRadius + 12);
        let minX = Infinity;
        for (let index = 0; index < nodes.length; index++) minX = Math.min(minX, xs[index]);
        for (let index = 0; index < nodes.length; index++) {
            nodes[index].x = startX + xs[index] - minX;
            nodes[index].y = startY + (levelY ? levelY[depth[index]] : depth[index] * spacingY);
        }
    }

    static getBounds(root) {
        if (!root || root.value === null) return { x: 0, y: 0, w: 0, h: 0 };
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        const visited = new Set();
        const stack = [root];
        while (stack.length) {
            const node = stack.pop();
            if (!node || node.value === null || visited.has(node)) continue;
            visited.add(node);
            if (node.x < minX) minX = node.x;
            if (node.x > maxX) maxX = node.x;
            if (node.y < minY) minY = node.y;
            if (node.y > maxY) maxY = node.y;
            if (node.children) {
                for (let index = node.children.length - 1; index >= 0; index--) {
                    stack.push(node.children[index]);
                }
            }
        }
        if (minX === Infinity) return { x: 0, y: 0, w: 0, h: 0 };
        return {
            x: minX,
            y: minY,
            w: maxX - minX,
            h: maxY - minY
        };
    }
}
