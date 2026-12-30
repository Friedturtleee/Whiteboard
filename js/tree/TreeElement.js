/**
 * TreeElement — a tree built from a list of values: BST, AVL, red-black, or binary in level order.
 * Trees written as edges or parents are GraphElements now; the edge modes here only serve saved boards
 * (the editor converts such a tree when it is changed, see js/app/StructureEditor.js).
 */
import { i18n } from '../ui/I18n.js';
import { Element } from '../core/Element.js';
import { MAX_TREE_INPUT_LENGTH, MAX_TREE_NODES, TreeParser } from './TreeParser.js';
import { TreeLayout } from './TreeLayout.js';
import { TreeRenderer } from './TreeRenderer.js';

const MAX_DEPTH_WITH_SIDES = 24;
const resizeStateNodeRefs = new WeakMap();

function getResizeShapePart(node) {
    const children = node.children || [];
    let part = `${children.length}:`;
    for (let index = 0; index < children.length; index++) {
        if (children[index]) part += `${index},`;
    }
    return part;
}

export class TreeElement extends Element {
    constructor(x = 0, y = 0) {
        super('tree', x, y, 300, 200);
        this.treeType = 'tree';  // 'tree' | 'bst' | 'avl' | 'rb' | 'euler'
        this.root = null;
        this.nodeRadius = 18;
        this.inputText = '';
        this.inputMode = 'auto';
        this.label = 'Tree';
        this.hasWeights = false;
        // Vertex numbering starts at 0 (set in the editor, or a
        // 0 detected by the contest-format parser). Persisted in serialize().
        this.zeroBased = false;
        this._nodeValueOverrides = {};
        this._edgeWeightOverrides = {};
        this._nodePortIdsByNode = new Map();
        this._nextDynamicNodePortId = 0;
        this._draggingNode = null;
    }

    /**
     * Build tree from text input.
     * @param {string} text
     * @param {string} mode - 'auto' | 'rooted' | 'parent' | 'edge' | 'values' | 'level'
     * @returns {string|null} error message if validation fails, null on success
     */
    buildFromText(text, mode = 'auto', forceZeroBased = false) {
        const input = String(text ?? '');
        if (input.length > MAX_TREE_INPUT_LENGTH) {
            return '樹資料不得超過 1 MB。';
        }
        if (!['auto', 'rooted', 'parent', 'edge', 'values', 'level'].includes(mode)) {
            return '未知的樹輸入格式。';
        }
        let result;

        if (!input.trim()) {
            // Empty input clears the tree rather than silently keeping stale
            // nodes (and a stale inputText) from the previous build.
            const hadRoot = Boolean(this.root);
            this.root = null;
            this._nextDynamicNodePortId = 0;
            this._nodePortIdsByNode = new Map();
            this.inputText = input;
            this.inputMode = mode;
            this.zeroBased = Boolean(forceZeroBased) && mode === 'auto';
            this.hasWeights = false;
            this._nodeValueOverrides = {};
            this._edgeWeightOverrides = {};
            this._relOffsetX = undefined;
            this._relOffsetY = undefined;
            this._offsetX = undefined;
            this._offsetY = undefined;
            if (hadRoot) { this.width = 300; this.height = 200; }
            return null;
        }

        if (mode === 'auto') {
            result = TreeParser.autoDetectAndParse(input, this.treeType, forceZeroBased);
        } else if (mode === 'rooted') {
            const lines = input
                .replace(/\r/g, '')
                .split('\n')
                .map(line => line.trim())
                .filter(Boolean);
            result = TreeParser.parseRootedFormat(lines);
        } else if (mode === 'parent') {
            const lines = input.trim().split('\n').map(l => l.trim()).filter(l => l);
            result = TreeParser.parseParentFormat(lines);
        } else if (mode === 'edge') {
            const lines = input.trim().split('\n').map(l => l.trim()).filter(l => l);
            result = TreeParser.parseEdgeFormat(lines);
        } else if (mode === 'level') {
            result = TreeParser.buildLevelOrder(TreeParser.splitValues(input));
        } else {
            const values = TreeParser.splitValues(input);
            if (values.length > MAX_TREE_NODES) {
                return '節點數上限為 ' + MAX_TREE_NODES + '。';
            }
            if (this.treeType === 'avl') {
                result = TreeParser.buildAVL(values);
            } else if (this.treeType === 'rb' || this.treeType === 'red-black') {
                result = TreeParser.buildRBTree(values);
            } else {
                result = TreeParser.buildBST(values);
            }
        }

        if (result?.error) return result.error;
        if (!result?.root) return input.trim() ? '樹資料格式錯誤。' : null;

        this.root = result.root;
        this._nextDynamicNodePortId = 0;
        this._nodePortIdsByNode = this._captureNodePortIds(this.root);
        this.inputText = input;
        this.inputMode = mode;
        // Either the user ticked "0-based" in auto mode (kept even when the
        // input has no contest-format header, so the checkbox state survives
        // re-opening the dialog) or the parser detected vertex 0 itself.
        this.zeroBased = result.zeroBased === true || (Boolean(forceZeroBased) && mode === 'auto');
        this.hasWeights = result.hasWeights || false;
        this._nodeValueOverrides = {};
        this._edgeWeightOverrides = {};
        // Compute Euler tour timestamps for euler tree type
        if (this.treeType === 'euler') {
            TreeParser.computeEulerTour(this.root);
        }
        this._layoutTree();
        return null;
    }

    _depth() {
        let depth = 0;
        for (let row = [this.root]; row.length; depth++) row = row.flatMap(node => (node.children || []).filter(Boolean));
        return depth;
    }

    _layoutTree() {
        if (!this.root) return;
        TreeLayout.layout(this.root, {
            nodeRadius: this.nodeRadius,
            hasWeights: this.hasWeights,
            // An only child of a search tree is a left or a right one. A long chain stays a straight line.
            showSides: this.inputMode === 'level' || (this.inputMode === 'values' && this._depth() <= MAX_DEPTH_WITH_SIDES),
            nodeSpacingX: this.nodeRadius * 2.5,
            levelSpacingY: this.nodeRadius * 3.5,
            startX: 0,
            startY: 0
        });

        // Update element bounds
        const bounds = TreeLayout.getBounds(this.root);
        const pad = this.nodeRadius + 10;
        this.width = bounds.w + pad * 2;
        this.height = bounds.h + pad * 2;
        // Store relative offsets (independent of position) so they survive drag
        this._relOffsetX = pad - bounds.x;
        this._relOffsetY = pad - bounds.y;
        this._offsetX = this.x + this._relOffsetX;
        this._offsetY = this.y + this._relOffsetY;
    }

    /** Compute current offsets based on element position */
    _getCurrentOffsets() {
        if (this._relOffsetX !== undefined) {
            return {
                offsetX: this.x + this._relOffsetX,
                offsetY: this.y + this._relOffsetY
            };
        }
        return {
            offsetX: this._offsetX || this.x,
            offsetY: this._offsetY || this.y
        };
    }

    draw(ctx, camera) {
        this.applyStyle(ctx);
        ctx.save();
        if (this.rotation) {
            const cx = this.x + this.width / 2, cy = this.y + this.height / 2;
            ctx.translate(cx, cy);
            ctx.rotate(this.rotation);
            ctx.translate(-cx, -cy);
        }

        if (!this.root) {
            // Draw placeholder
            ctx.strokeStyle = this.getEffectiveColor(this.color);
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 4]);
            ctx.strokeRect(this.x, this.y, this.width, this.height);
            ctx.setLineDash([]);
            ctx.fillStyle = '#666';
            ctx.font = '13px sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(i18n.t('雙擊編輯樹資料'), this.x + this.width / 2, this.y + this.height / 2);
            ctx.restore();
            return;
        }

        TreeRenderer.draw(ctx, this.root, {
            nodeRadius: this.nodeRadius,
            color: this.getEffectiveColor(this.color),
            treeType: this.treeType,
            offsetX: this._getCurrentOffsets().offsetX,
            offsetY: this._getCurrentOffsets().offsetY,
            opacity: this.opacity,
            saturation: this.saturation,
            hasWeights: this.hasWeights,
            editingNode: this._editingNodeReference
        });
        ctx.restore();
    }

    containsPoint(wx, wy, camera) {
        // A hit inside the selection bounds is already definitive. This
        // avoids walking a large tree on every pointer move over its body.
        if (super.containsPoint(wx, wy, camera)) return true;

        const point = this.toLocalPoint(wx, wy);
        // First check node hit
        if (this.root) {
            const { offsetX, offsetY } = this._getCurrentOffsets();
            const hitNode = TreeRenderer.hitTestNode(this.root, point.x, point.y, {
                nodeRadius: this.nodeRadius,
                offsetX, offsetY
            });
            if (hitNode) return true;

            // Check edge hit with wide tolerance
            const hitEdge = TreeRenderer.hitTestEdge(this.root, point.x, point.y, {
                nodeRadius: this.nodeRadius,
                offsetX, offsetY,
                tolerance: 12
            });
            if (hitEdge) return true;
        }
        return false;
    }

    /**
     * Drag a specific tree node.
     */
    hitTestNode(wx, wy) {
        if (!this.root) return null;
        const point = this.toLocalPoint(wx, wy);
        const { offsetX, offsetY } = this._getCurrentOffsets();
        return TreeRenderer.hitTestNode(this.root, point.x, point.y, {
            nodeRadius: this.nodeRadius,
            offsetX, offsetY
        });
    }

    hitTestEdgeNode(wx, wy, tolerance = 12) {
        if (!this.root) return null;
        const point = this.toLocalPoint(wx, wy);
        const { offsetX, offsetY } = this._getCurrentOffsets();
        return TreeRenderer.hitTestEdgeNode(this.root, point.x, point.y, {
            nodeRadius: this.nodeRadius,
            offsetX,
            offsetY,
            tolerance
        });
    }

    /**
     * Connection ports = the actual tree nodes in world coordinates.
     */
    getConnectionPorts() {
        if (!this.root) return super.getConnectionPorts();
        const ports = [];
        const { offsetX, offsetY } = this._getCurrentOffsets();
        const visited = new Set();
        const pending = [this.root];
        while (pending.length) {
            const node = pending.pop();
            if (!node || node.value === null || visited.has(node)) continue;
            visited.add(node);
            const point = this.toWorldPoint(offsetX + node.x, offsetY + node.y);
            const id = this._getNodePortId(node);
            ports.push({ id, x: point.x, y: point.y });
            for (let index = (node.children?.length || 0) - 1; index >= 0; index--) {
                pending.push(node.children[index]);
            }
        }
        return ports;
    }

    findNearestConnectionPort(wx, wy, maxDistance = Infinity) {
        if (!this.root) {
            return super.findNearestConnectionPort(wx, wy, maxDistance);
        }
        const maxDistanceSquared = maxDistance * maxDistance;
        let nearest = null;
        let nearestDistanceSquared = maxDistanceSquared;
        const { offsetX, offsetY } = this._getCurrentOffsets();
        const rotation = this.rotation || 0;
        const cos = rotation ? Math.cos(rotation) : 1;
        const sin = rotation ? Math.sin(rotation) : 0;
        const centerX = this.x + this.width / 2;
        const centerY = this.y + this.height / 2;
        const visited = new Set();
        const pending = [this.root];
        while (pending.length) {
            const node = pending.pop();
            if (!node || node.value === null || visited.has(node)) continue;
            visited.add(node);
            const localX = offsetX + node.x;
            const localY = offsetY + node.y;
            const dxFromCenter = localX - centerX;
            const dyFromCenter = localY - centerY;
            const x = rotation
                ? centerX + dxFromCenter * cos - dyFromCenter * sin
                : localX;
            const y = rotation
                ? centerY + dxFromCenter * sin + dyFromCenter * cos
                : localY;
            const id = this._getNodePortId(node);

            const dx = wx - x;
            const dy = wy - y;
            const distanceSquared = dx * dx + dy * dy;
            if (distanceSquared < nearestDistanceSquared) {
                nearestDistanceSquared = distanceSquared;
                nearest = { id, x, y };
            }
            for (let index = (node.children?.length || 0) - 1; index >= 0; index--) {
                pending.push(node.children[index]);
            }
        }
        return nearest
            ? { ...nearest, distance: Math.sqrt(nearestDistanceSquared) }
            : null;
    }

    _captureNodePortIds(root) {
        const idsByNode = new Map();
        const usedPortIds = new Set();
        const pending = root ? [{ node: root, path: 'r' }] : [];
        const visited = new Set();
        while (pending.length) {
            const { node, path: savedPath } = pending.pop();
            if (!node || node.value === null || visited.has(node)) continue;
            visited.add(node);
            const legacyId = `node_${node.value}`;
            const duplicate = usedPortIds.has(legacyId);
            let path = savedPath;
            if (duplicate && !path) path = this._getPathFromParentChain(node, root);
            const id = duplicate
                ? `tree@${path ?? `dynamic-${this._nextDynamicNodePortId++}`}`
                : legacyId;
            usedPortIds.add(id);
            idsByNode.set(node, id);
            const children = node.children || [];
            for (let index = (node.children?.length || 0) - 1; index >= 0; index--) {
                const child = children[index];
                if (!child) continue;
                let childPath = null;
                if (usedPortIds.has(`node_${child.value}`)) {
                    if (!path) path = this._getPathFromParentChain(node, root);
                    if (path) childPath = `${path}.${index}`;
                }
                pending.push({ node: child, path: childPath });
            }
        }
        return idsByNode;
    }

    _getPathFromParentChain(targetNode, root = this.root) {
        if (!targetNode || !root) return null;
        if (targetNode === root) return 'r';
        const reversedIndices = [];
        const seen = new Set();
        let node = targetNode;
        while (node && node !== root && !seen.has(node)) {
            seen.add(node);
            const parent = node.parent;
            const index = parent?.children?.indexOf(node) ?? -1;
            if (index < 0) return null;
            reversedIndices.push(index);
            node = parent;
        }
        if (node !== root) return null;
        reversedIndices.reverse();
        return `r${reversedIndices.map(index => `.${index}`).join('')}`;
    }

    _getNodePortId(node) {
        let id = this._nodePortIdsByNode.get(node);
        if (id) return id;

        // Nodes added after the input was parsed have no stable path. Give
        // them an object-backed ID so a later rename or traversal keeps it.
        id = `tree@dynamic-${this._nextDynamicNodePortId++}`;
        this._nodePortIdsByNode.set(node, id);
        return id;
    }

    /**
     * Snapshot state before resize drag begins.
     */
    onResizeStart() {
        this._origNodeRadius = this.nodeRadius;
        this._origResizeW = this.width;
        this._origResizeH = this.height;
    }

    captureResizeState() {
        const nodePositions = [];
        const nodeRefs = [];
        const treeShape = [];
        const pending = this.root ? [this.root] : [];
        const visited = new Set();
        while (pending.length) {
            const node = pending.pop();
            if (!node || visited.has(node)) continue;
            visited.add(node);
            nodePositions.push({ x: node.x, y: node.y });
            nodeRefs.push(node);
            const children = node.children || [];
            treeShape.push(getResizeShapePart(node));
            for (let index = 0; index < children.length; index++) {
                if (children[index]) pending.push(children[index]);
            }
        }
        const state = {
            nodeRadius: this.nodeRadius,
            nodePositions,
            treeShape: treeShape.join('|'),
            relOffsetX: this._relOffsetX,
            relOffsetY: this._relOffsetY,
            offsetX: this._offsetX,
            offsetY: this._offsetY
        };
        resizeStateNodeRefs.set(state, { root: this.root, nodes: nodeRefs });
        return state;
    }

    restoreResizeState(state) {
        if (!state) return;
        this.nodeRadius = state.nodeRadius;
        const nodeRefs = resizeStateNodeRefs.get(state);
        if (nodeRefs?.root === this.root &&
            nodeRefs.nodes.length === (state.nodePositions || []).length) {
            for (let index = 0; index < nodeRefs.nodes.length; index++) {
                const { x, y } = state.nodePositions[index];
                nodeRefs.nodes[index].x = x;
                nodeRefs.nodes[index].y = y;
            }
            this._relOffsetX = state.relOffsetX;
            this._relOffsetY = state.relOffsetY;
            this._offsetX = state.offsetX;
            this._offsetY = state.offsetY;
            return;
        }

        if (typeof state.treeShape === 'string') {
            const currentNodes = [];
            const currentShape = [];
            const pending = this.root ? [this.root] : [];
            const visited = new Set();
            while (pending.length) {
                const node = pending.pop();
                if (!node || visited.has(node)) continue;
                visited.add(node);
                currentNodes.push(node);
                currentShape.push(getResizeShapePart(node));
                const children = node.children || [];
                for (let index = 0; index < children.length; index++) {
                    if (children[index]) pending.push(children[index]);
                }
            }
            if (currentNodes.length === (state.nodePositions || []).length &&
                currentShape.join('|') === state.treeShape) {
                for (let index = 0; index < currentNodes.length; index++) {
                    const { x, y } = state.nodePositions[index];
                    currentNodes[index].x = x;
                    currentNodes[index].y = y;
                }
                this._relOffsetX = state.relOffsetX;
                this._relOffsetY = state.relOffsetY;
                this._offsetX = state.offsetX;
                this._offsetY = state.offsetY;
                return;
            }
            if (!(state.nodePositions || []).some(position => position.path)) {
                this._relOffsetX = state.relOffsetX;
                this._relOffsetY = state.relOffsetY;
                this._offsetX = state.offsetX;
                this._offsetY = state.offsetY;
                return;
            }
        }

        const nodeByPath = new Map();
        const pending = this.root ? [{ node: this.root, path: 'r' }] : [];
        const visited = new Set();
        while (pending.length) {
            const { node, path } = pending.pop();
            if (!node || visited.has(node)) continue;
            visited.add(node);
            nodeByPath.set(path, node);
            const children = node.children || [];
            for (let index = children.length - 1; index >= 0; index--) {
                if (children[index]) {
                    pending.push({ node: children[index], path: `${path}.${index}` });
                }
            }
        }
        for (const { node, path, x, y } of state.nodePositions || []) {
            const currentNode = path ? nodeByPath.get(path) : node;
            if (!currentNode) continue;
            currentNode.x = x;
            currentNode.y = y;
        }
        this._relOffsetX = state.relOffsetX;
        this._relOffsetY = state.relOffsetY;
        this._offsetX = state.offsetX;
        this._offsetY = state.offsetY;
    }

    /**
     * Called when element is resized via handle. Rescales tree node radius.
     */
    onResize(newW, newH) {
        if (!this.root) return;
        const origW = this._origResizeW || this.width;
        const origH = this._origResizeH || this.height;
        const origR = this._origNodeRadius ?? this.nodeRadius;
        const safeOrigR = Number.isFinite(origR) ? origR : 18;
        const scaleW = Number.isFinite(newW) && Number.isFinite(origW) && origW > 0
            ? newW / origW
            : 1;
        const scaleH = Number.isFinite(newH) && Number.isFinite(origH) && origH > 0
            ? newH / origH
            : 1;
        const scale = Math.min(scaleW, scaleH);
        const scaledRadius = safeOrigR * (Number.isFinite(scale) ? scale : 1);
        this.nodeRadius = Math.max(8, Math.min(40, Math.round(scaledRadius)));
        this._layoutTree();
    }

    setNodeValue(targetNode, value) {
        if (!this.root || !targetNode) return false;
        const path = this.getNodePath(targetNode);
        if (path === null) return false;
        targetNode.value = value;
        this._nodeValueOverrides[path] = value;
        return true;
    }

    getNodePath(targetNode) {
        if (!this.root || !targetNode) return null;
        const parentPath = this._getPathFromParentChain(targetNode);
        if (parentPath !== null) return parentPath;
        const pending = [{ node: this.root, path: 'r' }];
        const visited = new Set();
        while (pending.length) {
            const { node, path } = pending.pop();
            if (!node || visited.has(node)) continue;
            visited.add(node);
            if (node === targetNode) return path;
            (node.children || []).forEach((child, index) => {
                if (child) pending.push({ node: child, path: `${path}.${index}` });
            });
        }
        return null;
    }

    getNodeAtPath(path) {
        if (!this.root || typeof path !== 'string' || !/^r(?:\.\d+)*$/.test(path)) return null;
        let node = this.root;
        for (const part of path.split('.').slice(1)) {
            node = node?.children?.[Number(part)];
            if (!node) return null;
        }
        return node;
    }

    setEdgeWeight(targetNode, value) {
        if (!this.root || !targetNode) return false;
        const path = this.getNodePath(targetNode);
        if (path === null || path === 'r') return false;
        const weight = String(value ?? '').trim();
        if (weight && !Number.isFinite(Number(weight))) return false;
        targetNode.meta ||= {};
        if (weight) {
            targetNode.meta.edgeWeight = weight;
            this._edgeWeightOverrides[path] = weight;
        } else {
            delete targetNode.meta.edgeWeight;
            this._edgeWeightOverrides[path] = null;
        }
        this.hasWeights = true;
        if (!this.isEditingEdge) this._layoutTree();
        return true;
    }

    _restoreNodeValueOverrides(overrides) {
        const entries = Object.entries(overrides || {});
        if (entries.length > MAX_TREE_NODES || (entries.length && !this.root)) {
            throw new TypeError('Saved tree node overrides are invalid.');
        }
        for (const [path, value] of entries) {
            if (!/^r(?:\.\d+)*$/.test(path) ||
                !(typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) ||
                (typeof value === 'string' && value.length > MAX_TREE_INPUT_LENGTH)) {
                throw new TypeError('Saved tree node overrides are invalid.');
            }
            let node = this.root;
            for (const part of path.split('.').slice(1)) {
                node = node?.children?.[Number(part)];
                if (!node) throw new TypeError('Saved tree node override path is invalid.');
            }
            node.value = value;
        }
        this._nodeValueOverrides = Object.fromEntries(entries);
    }

    _restoreEdgeWeightOverrides(overrides) {
        const entries = Object.entries(overrides || {});
        if (entries.length > MAX_TREE_NODES || (entries.length && !this.root)) {
            throw new TypeError('Saved tree edge-weight overrides are invalid.');
        }
        for (const [path, value] of entries) {
            const validValue = value === null ||
                typeof value === 'string' && value.length <= MAX_TREE_INPUT_LENGTH &&
                    (value === '' || Number.isFinite(Number(value))) ||
                typeof value === 'number' && Number.isFinite(value);
            if (!/^r(?:\.\d+)+$/.test(path) || !validValue) {
                throw new TypeError('Saved tree edge-weight overrides are invalid.');
            }
            let node = this.root;
            for (const part of path.split('.').slice(1)) {
                node = node?.children?.[Number(part)];
                if (!node) throw new TypeError('Saved tree edge-weight override path is invalid.');
            }
            node.meta ||= {};
            if (value === null || value === '') delete node.meta.edgeWeight;
            else node.meta.edgeWeight = String(value);
        }
        this._edgeWeightOverrides = Object.fromEntries(entries);
        if (entries.length) {
            this.hasWeights = true;
            this._layoutTree();
        }
    }

    serialize() {
        return {
            ...super.serialize(),
            treeType: this.treeType,
            nodeRadius: this.nodeRadius,
            inputText: this.inputText,
            inputMode: this.inputMode,
            hasWeights: this.hasWeights,
            zeroBased: this.zeroBased,
            nodeValueOverrides: { ...this._nodeValueOverrides },
            edgeWeightOverrides: { ...this._edgeWeightOverrides },
            _relOffsetX: this._relOffsetX,
            _relOffsetY: this._relOffsetY
        };
    }

    deserialize(data) {
        super.deserialize(data);
        // Reused elements (especially those updated by remote sync) must not
        // keep nodes or offsets from an older snapshot when the source is empty.
        this.root = null;
        this.zeroBased = false;
        this._nodePortIdsByNode = new Map();
        this._nextDynamicNodePortId = 0;
        this._offsetX = undefined;
        this._offsetY = undefined;
        const nodeValueOverrides = data.nodeValueOverrides || {};
        const edgeWeightOverrides = data.edgeWeightOverrides || {};
        if (!nodeValueOverrides || typeof nodeValueOverrides !== 'object' || Array.isArray(nodeValueOverrides)) {
            throw new TypeError('Saved tree node overrides are invalid.');
        }
        if (!edgeWeightOverrides || typeof edgeWeightOverrides !== 'object' || Array.isArray(edgeWeightOverrides)) {
            throw new TypeError('Saved tree edge-weight overrides are invalid.');
        }
        this.treeType = data.treeType || 'tree';
        this.nodeRadius = Number.isFinite(data.nodeRadius)
            ? Math.max(8, Math.min(40, data.nodeRadius))
            : 18;
        this.inputText = data.inputText || '';
        this.inputMode = data.inputMode || 'auto';
        if (!['auto', 'rooted', 'parent', 'edge', 'values', 'level'].includes(this.inputMode)) {
            throw new TypeError('Saved tree input mode is invalid.');
        }
        if (data.zeroBased !== undefined && typeof data.zeroBased !== 'boolean') {
            throw new TypeError('Saved tree numbering is invalid.');
        }
        this.hasWeights = data.hasWeights || false;
        // Absent in files saved before the flag was persisted (treated as false).
        const savedZeroBased = data.zeroBased === true;
        this.zeroBased = savedZeroBased;
        this._relOffsetX = data._relOffsetX;
        this._relOffsetY = data._relOffsetY;
        // Rebuild tree from saved text
        if (this.inputText) {
            let error;
            if (data.inputMode === undefined && !savedZeroBased) {
                // Before the mode selector was saved, the editor wrote rooted
                // parent/child rows. Prefer that interpretation when valid so
                // undirected auto-detection cannot silently change the root.
                error = this.buildFromText(this.inputText, 'rooted');
                if (error) error = this.buildFromText(this.inputText, 'auto', savedZeroBased);
            } else {
                error = this.buildFromText(this.inputText, this.inputMode, savedZeroBased);
            }
            if (error) throw new TypeError('Saved tree data is invalid: ' + error);
            this.zeroBased = savedZeroBased || this.zeroBased;
            // Restore relative offsets
            if (data._relOffsetX !== undefined) {
                this._relOffsetX = data._relOffsetX;
                this._relOffsetY = data._relOffsetY;
            }
        }
        this.hasWeights = Boolean(data.hasWeights) || this.hasWeights;
        this._restoreNodeValueOverrides(nodeValueOverrides);
        this._restoreEdgeWeightOverrides(edgeWeightOverrides);
        return this;
    }

    static fromData(data) {
        const el = new TreeElement(data.x, data.y);
        return el;
    }
}
