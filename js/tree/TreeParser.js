/**
 * TreeParser — parses text input into a tree structure.
 *
 * Contest format (default):
 *   First line: n (number of nodes)
 *   Next n-1 lines: u v [edge_weight] (undirected edges; IDs 1..n or 0..n-1)
 *
 * Format R (explicit rooted input):
 *   First line: n (number of nodes)
 *   Next n-1 lines: parent child [edge_weight]
 *   The optional weight belongs to the parent-child edge.
 *
 * Format A (parent array):
 *   Each line n is the parent of node n (1-indexed).
 *   Parent = 0, -1, or self-reference means root.
 *
 * Format B (edge list):
 *   u v [w]
 *   Each line is an edge. Optional 3rd value = edge weight (auto-detected).
 *
 * Format C (value list → auto-build BST/AVL/RBTree):
 *   val1 val2 val3 ...
 */
export const MAX_TREE_NODES = 2000;
export const MAX_TREE_INPUT_LENGTH = 1000000;
const MAX_TREE_EDGE_ROWS = MAX_TREE_NODES * 2;
const NON_NEGATIVE_INTEGER_TOKEN = /^\d+$/;
const SIGNED_INTEGER_TOKEN = /^-?\d+$/;

function hasOnlyFiniteNumericValues(values) {
    return Array.isArray(values) && values.every(value =>
        (typeof value === 'number' || typeof value === 'string') &&
        String(value).trim() !== '' && Number.isFinite(Number(value))
    );
}

/** How a list in level order writes a missing child. */
const isGap = token => /^(null|none|nil|#|-)$/i.test(token);

const WHOLE_NUMBER = /^[+-]?\d+$/;
/** Whole numbers above 2^53 may look equal as doubles, so those are compared exactly. */
function isLess(a, b) {
    const x = Number(a), y = Number(b);
    if (x !== y || Number.isSafeInteger(x) || !WHOLE_NUMBER.test(a) || !WHOLE_NUMBER.test(b)) return x < y;
    return BigInt(a) < BigInt(b);
}

export class TreeParser {
    /**
     * Auto-detect input format and parse accordingly.
     * @param {string} text
     * @param {string} treeType - 'tree' | 'bst' | 'avl' | 'rb' | 'euler'
     * @returns {{ root, nodes, error, hasWeights, format }}
     */
    static autoDetectAndParse(text, treeType = 'tree', forceZeroBased = false) {
        if (typeof text !== 'string') {
            return { root: null, nodes: new Map(), error: '樹資料格式無效。' };
        }
        if (text.length > MAX_TREE_INPUT_LENGTH) {
            return { root: null, nodes: new Map(), error: '樹資料不得超過 1 MB。' };
        }
        const lines = text.replace(/,/g, ' ').trim().split('\n').map(l => l.trim()).filter(l => l);
        if (lines.length === 0) return { root: null, nodes: new Map(), error: '請輸入樹資料。' };

        const tokenCounts = lines.map(l => l.split(/\s+/).length);

        // Competitive-programming tree input is N followed by N-1 undirected
        // edges. Root the visual tree at the first ID (0 or 1), regardless of
        // edge direction.
        // The explicit rooted parser remains available for older saved input.
        if (tokenCounts[0] === 1 && NON_NEGATIVE_INTEGER_TOKEN.test(lines[0]) &&
            (lines.length === 1 || tokenCounts.slice(1).some(count => count >= 2))) {
            const contest = TreeParser.parseContestFormat(lines, forceZeroBased);
            // A lone number is ambiguous: "5" is not a valid N-node contest
            // header (it needs N-1 edges), and "0" is not a positive N. The
            // user most likely wants a single value, so point at that mode.
            if (contest.error && lines.length === 1) {
                contest.error += '\n若要建立單一數值節點或 BST，請切換為「數值列表」模式。';
            }
            return contest;
        }

        // Single line with multiple values → value list for auto-build
        if (lines.length === 1 && tokenCounts[0] > 1) {
            const values = lines[0].split(/[\s,]+/).filter(v => v);
            return TreeParser._buildByType(values, treeType);
        }

        // All lines have exactly 1 token → parent array format
        if (tokenCounts.every(c => c === 1)) {
            const allInts = lines.every(l => SIGNED_INTEGER_TOKEN.test(l));
            if (allInts) {
                // Auto mode only accepts a *plausible* parent array: exactly
                // one root marker (-1, 0 or a self-parent), every other entry
                // a valid 1..n index, and no cycles (all enforced by
                // parseParentFormat). Anything else is never silently
                // reinterpreted; the error says how to build a value tree.
                const parentResult = TreeParser.parseParentFormat(lines);
                if (parentResult.error && parentResult.implausible) {
                    parentResult.error += '\n自動模式會把每行一個整數視為父節點陣列；' +
                        '若這是要建樹的數值（如 BST），請切換為「數值列表」模式。';
                } else if (!parentResult.error) {
                    parentResult.ambiguousParentArray = true;
                }
                return parentResult;
            }
            // Multi-line value list
            const values = lines.map(l => l.trim());
            return TreeParser._buildByType(values, treeType);
        }

        // Lines have 2+ tokens → edge list format
        if (tokenCounts.every(c => c >= 2)) {
            return TreeParser.parseEdgeFormat(lines);
        }

        // Mixed token counts → try edge format
        return TreeParser.parseEdgeFormat(lines);
    }

    /**
     * Parse the common Codeforces/AtCoder tree format: N, then N-1 lines
     * containing an undirected edge u v [weight]. Node IDs are either 1..N or
     * 0..N-1; if zero appears, it is the visual root.
     */
    static parseContestFormat(lines, forceZeroBased = false) {
        const invalid = error => ({
            root: null, nodes: new Map(), error, hasWeights: false, format: 'contest'
        });
        if (!Array.isArray(lines) || lines.length === 0) {
            return invalid('請輸入節點數與邊資料。');
        }

        const header = String(lines[0]).trim();
        const n = Number(header);
        if (!NON_NEGATIVE_INTEGER_TOKEN.test(header) || !Number.isSafeInteger(n) || n <= 0) {
            return invalid('第一行需為正整數節點數 N。');
        }
        if (n > MAX_TREE_NODES) {
            return invalid('節點數上限為 ' + MAX_TREE_NODES + '。');
        }
        if (lines.length !== n) {
            return invalid('N=' + n + ' 時，需提供 ' + (n - 1) + ' 條邊。');
        }

        // AtCoder inputs sometimes number vertices from 0. Since vertex 0
        // cannot occur in a valid 1-based tree, use it as an unambiguous base
        // marker and otherwise keep the conventional 1-based root.
        let startId = forceZeroBased ? 0 : 1;
        for (let lineIndex = 1; lineIndex < lines.length; lineIndex++) {
            const parts = String(lines[lineIndex]).trim().split(/\s+/);
            if ((NON_NEGATIVE_INTEGER_TOKEN.test(parts[0]) && Number(parts[0]) === 0) ||
                (NON_NEGATIVE_INTEGER_TOKEN.test(parts[1]) && Number(parts[1]) === 0)) {
                startId = 0;
                break;
            }
        }
        const nodes = new Map();
        const adjacency = new Map();
        const seenEdges = new Set();
        let hasWeights = false;
        for (let id = startId; id < startId + n; id++) {
            const key = String(id);
            nodes.set(key, { value: key, children: [], parent: null, x: 0, y: 0, meta: {} });
            adjacency.set(key, []);
        }

        for (let i = 1; i < lines.length; i++) {
            const parts = String(lines[i]).trim().split(/\s+/);
            if (parts.length < 2 || parts.length > 3) {
                return invalid('第 ' + (i + 1) + ' 行格式錯誤，應為 u v [w]。');
            }
            if (!NON_NEGATIVE_INTEGER_TOKEN.test(parts[0]) ||
                !NON_NEGATIVE_INTEGER_TOKEN.test(parts[1])) {
                return invalid('第 ' + (i + 1) + ' 行節點編號須為非負整數。');
            }
            const uNumber = Number(parts[0]);
            const vNumber = Number(parts[1]);
            if (!Number.isSafeInteger(uNumber) || !Number.isSafeInteger(vNumber) ||
                uNumber < startId || uNumber >= startId + n ||
                vNumber < startId || vNumber >= startId + n) {
                return invalid('第 ' + (i + 1) + ' 行節點編號須介於 ' + startId +
                    ' 至 ' + (startId + n - 1) + '。');
            }
            if (uNumber === vNumber) {
                return invalid('第 ' + (i + 1) + ' 行不可連接自身。');
            }
            const u = String(uNumber);
            const v = String(vNumber);
            const lowId = uNumber < vNumber ? u : v;
            const highId = uNumber < vNumber ? v : u;
            const edgeKey = lowId + ',' + highId;
            if (seenEdges.has(edgeKey)) {
                return invalid('樹的邊不可重複。');
            }

            let weight = null;
            if (parts.length === 3) {
                if (parts[2].trim() === '' || !Number.isFinite(Number(parts[2]))) {
                    return invalid('第 ' + (i + 1) + ' 行權重須為有限數值。');
                }
                weight = parts[2];
                hasWeights = true;
            }

            seenEdges.add(edgeKey);
            adjacency.get(u).push({ to: v, weight });
            adjacency.get(v).push({ to: u, weight });
        }

        const rootId = String(startId);
        const root = nodes.get(rootId);
        const visited = new Set([rootId]);
        const parent = new Map([[rootId, null]]);
        const queue = [rootId];
        for (let index = 0; index < queue.length; index++) {
            const current = queue[index];
            const currentNode = nodes.get(current);
            for (const { to, weight } of adjacency.get(current)) {
                if (to === parent.get(current)) continue;
                if (visited.has(to)) return invalid('邊資料含循環，無法構成樹。');
                visited.add(to);
                parent.set(to, current);
                const child = nodes.get(to);
                child.parent = currentNode;
                if (weight !== null) child.meta.edgeWeight = weight;
                currentNode.children.push(child);
                queue.push(to);
            }
        }

        if (visited.size !== n) {
            return invalid('有 ' + (n - visited.size) + ' 個節點無法從節點 ' + rootId + ' 到達。');
        }
        return { root, nodes, error: null, hasWeights, format: 'contest', zeroBased: startId === 0 };
    }

    /**
     * Parse rooted format: first line = n, then n-1 lines of "parent child [edge_weight]".
     * The optional weight is stored on the child as metadata for its incoming edge.
     * @param {string[]} lines - pre-split, trimmed, non-empty lines
     */
    static parseRootedFormat(lines) {
        const invalid = (error) => ({
            root: null, nodes: new Map(), error, hasWeights: false, format: 'rooted'
        });
        if (!Array.isArray(lines) || lines.length === 0) {
            return invalid('請輸入節點數與邊資料。');
        }

        const header = String(lines[0]).trim();
        const n = Number(header);
        if (!NON_NEGATIVE_INTEGER_TOKEN.test(header) || !Number.isSafeInteger(n) || n <= 0) {
            return invalid('第一行需為正整數節點數 N。');
        }
        if (n > MAX_TREE_NODES) {
            return invalid('節點數上限為 ' + MAX_TREE_NODES + '。');
        }
        if (lines.length !== n) {
            return invalid('N=' + n + ' 時，需提供 ' + (n - 1) + ' 條邊。');
        }

        const nodes = new Map();
        let hasWeights = false;

        const getNode = (id) => {
            const key = String(id);
            if (!nodes.has(key)) {
                nodes.set(key, { value: key, children: [], parent: null, x: 0, y: 0, meta: {} });
            }
            return nodes.get(key);
        };

        // Create all n nodes (1-based)
        for (let i = 1; i <= n; i++) getNode(i);

        // Parse n-1 directed edges: parent → child [edge_weight].
        for (let i = 1; i < lines.length; i++) {
            const parts = lines[i].split(/\s+/);
            if (parts.length < 2 || parts.length > 3) {
                return invalid('第 ' + (i + 1) + ' 行格式錯誤，應為 父節點 子節點 [w]。');
            }
            const parentKey = parts[0];
            const childKey = parts[1];
            const weight = parts.length >= 3 ? parts[2] : null;
            if (!NON_NEGATIVE_INTEGER_TOKEN.test(parentKey) ||
                !NON_NEGATIVE_INTEGER_TOKEN.test(childKey)) {
                return invalid('第 ' + (i + 1) + ' 行節點編號須為正整數。');
            }
            const parentId = Number(parentKey);
            const childId = Number(childKey);
            if (!Number.isSafeInteger(parentId) || !Number.isSafeInteger(childId) ||
                parentId < 1 || parentId > n || childId < 1 || childId > n) {
                return invalid('第 ' + (i + 1) + ' 行節點編號須介於 1 至 ' + n + '。');
            }
            if (weight !== null && !Number.isFinite(Number(weight))) {
                return invalid('第 ' + (i + 1) + ' 行權重須為有限數值。');
            }
            if (parentId === childId) {
                return invalid('第 ' + (i + 1) + ' 行不可將節點設為自身的父節點。');
            }

            const parentNode = getNode(parentId);
            const childNode = getNode(childId);
            if (childNode.parent) {
                return invalid('節點 ' + childId + ' 有多個父節點或重複邊。');
            }

            if (weight !== null) {
                childNode.meta.edgeWeight = weight;
                hasWeights = true;
            }

            childNode.parent = parentNode;
            parentNode.children.push(childNode);
        }

        const roots = [...nodes.values()].filter(node => !node.parent);
        if (roots.length !== 1) {
            return invalid('樹須有且僅有一個根節點；目前為 ' + roots.length + ' 個。');
        }
        const root = roots[0];
        const visited = new Set();
        const pending = [root];
        while (pending.length) {
            const node = pending.pop();
            if (visited.has(node)) {
                return invalid('邊資料含循環或重複連結，無法構成樹。');
            }
            visited.add(node);
            for (const child of node.children) pending.push(child);
        }
        if (visited.size !== n) {
            return invalid('有 ' + (n - visited.size) + ' 個節點無法從根節點到達。');
        }

        return { root, nodes, error: null, hasWeights, format: 'rooted' };
    }

    /** Dispatch to the appropriate auto-build method. */
    static _buildByType(values, treeType) {
        if (treeType === 'bst') return TreeParser.buildBST(values);
        if (treeType === 'avl') return TreeParser.buildAVL(values);
        if (treeType === 'rb' || treeType === 'red-black') return TreeParser.buildRBTree(values);
        // For generic tree / euler, default to BST
        return TreeParser.buildBST(values);
    }

    /**
     * Parse parent-array format.
     * Line n (1-indexed) = parent of node n.
     * Parent = 0, -1, or self-reference → root.
     * Auto-detects whether the first "0" line is present.
     * @param {string[]} lines - pre-split, trimmed, non-empty lines
     */
    static parseParentFormat(lines) {
        const n = lines.length;
        // `implausible` marks errors that mean "this is not shaped like a parent
        // array at all" (non-integers, out-of-range index, wrong root count).
        // Connectivity/cycle errors of an otherwise well-formed array are not
        // flagged, so auto mode only suggests value-list mode for the former.
        const invalid = (error, implausible = false) => ({
            root: null, nodes: new Map(), error, format: 'parent', hasWeights: false, implausible
        });
        if (n === 0) return invalid('請輸入父節點資料。');
        if (n > MAX_TREE_NODES) {
            return invalid('節點數上限為 ' + MAX_TREE_NODES + '。');
        }
        const parents = lines.map(line => {
            const token = String(line).trim();
            if (!SIGNED_INTEGER_TOKEN.test(token)) return NaN;
            const value = Number(token);
            return Number.isSafeInteger(value) ? value : NaN;
        });
        if (parents.some(parent => !Number.isSafeInteger(parent))) {
            return invalid('父節點編號須為安全整數。', true);
        }
        let rootCount = 0;
        for (let i = 0; i < n; i++) {
            const nodeId = i + 1;
            const parentId = parents[i];
            const isRoot = parentId === 0 || parentId === -1 || parentId === nodeId;
            if (isRoot) rootCount++;
            else if (parentId < 1 || parentId > n) {
                return invalid('節點 ' + nodeId + ' 的父節點編號超出範圍。', true);
            }
        }
        if (rootCount !== 1) {
            return invalid('父節點陣列須有且僅有一個根節點；目前為 ' + rootCount + ' 個。', true);
        }
        const nodes = new Map();
        const errors = [];

        const getNode = (id) => {
            const key = String(id);
            if (!nodes.has(key)) {
                nodes.set(key, { value: key, children: [], parent: null, x: 0, y: 0, meta: {} });
            }
            return nodes.get(key);
        };

        // Nodes are 1..n; line i → parent of node i
        let rootId = -1;
        for (let i = 0; i < n; i++) {
            const nodeId = i + 1;
            const parentId = parents[i];
            getNode(nodeId);

            if (parentId === 0 || parentId === -1 || parentId === nodeId) {
                // Root node
                if (rootId === -1) rootId = nodeId;
            }
        }

        // If no explicit root, node 1 is root by default
        if (rootId === -1) rootId = 1;

        // Build parent-child relationships
        for (let i = 0; i < n; i++) {
            const nodeId = i + 1;
            const parentId = parents[i];
            if (nodeId === rootId) continue;

            const node = getNode(nodeId);
            const parentNode = getNode(parentId);
            node.parent = parentNode;
            parentNode.children.push(node);
        }

        const root = nodes.get(String(rootId));

        // Validate connectivity
        if (root) {
            const visited = new Set();
            const pending = [root];
            while (pending.length) {
                const node = pending.pop();
                if (!node || visited.has(node.value)) continue;
                visited.add(node.value);
                for (let index = node.children.length - 1; index >= 0; index--) {
                    pending.push(node.children[index]);
                }
            }
            if (visited.size < nodes.size) {
                errors.push(`有 ${nodes.size - visited.size} 個節點無法從根節點到達。`);
            }
        }

        if (errors.length) return invalid(errors.join('\n'));
        return { root, nodes, error: null, format: 'parent', hasWeights: false };
    }

    /**
     * Parse edge-list format.  Each line: u v [w]
     * Auto-detects edge weights.
     * @param {string[]} lines - pre-split, trimmed, non-empty lines
     */
    static parseEdgeFormat(lines) {
        const invalid = error => ({
            root: null, nodes: new Map(), error, hasWeights: false, format: 'edge'
        });
        const nodes = new Map();
        const edges = [];
        const seenEdges = new Map();
        let hasWeights = false;
        if (!Array.isArray(lines) || lines.length === 0) {
            return invalid('請輸入至少一條有效邊。');
        }
        if (lines.length > MAX_TREE_EDGE_ROWS) {
            return invalid('樹邊資料上限為 ' + MAX_TREE_EDGE_ROWS + ' 行。');
        }

        const getNode = (val) => {
            const key = String(val);
            if (!nodes.has(key)) {
                if (nodes.size >= MAX_TREE_NODES) return null;
                nodes.set(key, { value: key, children: [], parent: null, x: 0, y: 0, meta: {} });
            }
            return nodes.get(key);
        };

        for (let i = 0; i < lines.length; i++) {
            const line = String(lines[i]).trim();
            if (!line) continue;
            const parts = line.split(/\s+/);
            if (parts.length < 2 || parts.length > 3) {
                return invalid('第 ' + (i + 1) + ' 行格式錯誤，應為 u v [w]。');
            }
            const u = parts[0], v = parts[1];
            let w = null;
            if (parts.length === 3 && Number.isFinite(Number(parts[2]))) {
                w = parts[2];
                hasWeights = true;
            } else if (parts.length === 3) {
                return invalid('第 ' + (i + 1) + ' 行權重須為有限數值。');
            }
            if (u === v) return invalid('第 ' + (i + 1) + ' 行不可連接自身。');
            const lowId = u <= v ? u : v;
            const highId = u <= v ? v : u;
            const edgeKey = `${lowId.length}:${lowId}${highId.length}:${highId}`;
            if (seenEdges.has(edgeKey)) {
                const previousWeight = seenEdges.get(edgeKey);
                const sameWeight = previousWeight === null
                    ? w === null
                    : w !== null && Number(previousWeight) === Number(w);
                if (!sameWeight) {
                    return invalid('重複邊權重不一致；請保留一筆資料。');
                }
                continue;
            }
            const newNodeCount = Number(!nodes.has(u)) + Number(!nodes.has(v));
            if (nodes.size + newNodeCount > MAX_TREE_NODES) {
                return invalid('節點數上限為 ' + MAX_TREE_NODES + '。');
            }
            seenEdges.set(edgeKey, w);
            if (!getNode(u) || !getNode(v)) {
                return invalid('節點數上限為 ' + MAX_TREE_NODES + '。');
            }
            edges.push({ u, v, w });
        }

        if (edges.length === 0) {
            return invalid('請輸入至少一條有效邊。');
        }

        // Build adjacency list
        const adj = new Map();
        for (const [key] of nodes) adj.set(key, []);
        for (const { u, v, w } of edges) {
            adj.get(u).push({ to: v, weight: w });
            adj.get(v).push({ to: u, weight: w });
        }

        // BFS from first node to build tree
        const rootVal = edges[0].u;
        const root = nodes.get(rootVal);
        const visited = new Set([rootVal]);
        const queue = [rootVal];

        let queueIndex = 0;
        while (queueIndex < queue.length) {
            const cur = queue[queueIndex++];
            const curNode = nodes.get(cur);
            for (const { to, weight } of adj.get(cur)) {
                if (visited.has(to)) continue;
                visited.add(to);
                const childNode = nodes.get(to);
                childNode.parent = curNode;
                if (weight !== null) childNode.meta.edgeWeight = weight;
                curNode.children.push(childNode);
                queue.push(to);
            }
        }

        const disconnected = nodes.size - visited.size;
        if (disconnected > 0) {
            return invalid('有 ' + disconnected + ' 個節點無法連通。');
        }
        if (edges.length !== nodes.size - 1) {
            return invalid('邊列表含循環，無法構成樹。');
        }
        return { root, nodes, error: null, hasWeights, format: 'edge' };
    }

    /**
     * Compute Euler-tour timestamps (tin / tout) for an already-built tree.
     * @param {Object} root
     * @returns {number[]} euler tour order
     */
    static computeEulerTour(root) {
        if (!root) return [];
        let timer = 1;
        const tour = [];
        const visited = new Set([root]);
        const stack = [{ node: root, nextChildIndex: 0, entered: false }];
        while (stack.length) {
            const frame = stack[stack.length - 1];
            const node = frame.node;
            if (!frame.entered) {
                node.meta ||= {};
                node.meta.tin = timer++;
                tour.push(node.value);
                frame.entered = true;
            }

            const children = node.children || [];
            let child = null;
            while (frame.nextChildIndex < children.length) {
                const candidate = children[frame.nextChildIndex++];
                if (candidate && !visited.has(candidate)) {
                    child = candidate;
                    break;
                }
            }
            if (child) {
                visited.add(child);
                stack.push({ node: child, nextChildIndex: 0, entered: false });
                continue;
            }

            node.meta.tout = timer++;
            stack.pop();
        }
        return tour;
    }

    /**
     * Build a BST from a list of values.
     */
    static buildBST(values) {
        if (!Array.isArray(values)) return { error: '樹值資料格式無效。' };
        if (values.length === 0) return null;
        if (values.length > MAX_TREE_NODES) {
            return { error: '節點數上限為 ' + MAX_TREE_NODES + '。' };
        }
        if (!hasOnlyFiniteNumericValues(values)) {
            return { error: '樹值必須為有限數值。' };
        }

        const createNode = (val) => ({ value: val, children: [], parent: null, x: 0, y: 0, meta: {} });
        const root = createNode(values[0]);

        const insert = (root, val) => {
            const node = createNode(val);
            let cur = root;
            while (true) {
                const idx = isLess(val, cur.value) ? 0 : 1;
                // Ensure children array has slots
                if (!cur.children[0]) cur.children[0] = null;
                if (!cur.children[1]) cur.children[1] = null;

                if (!cur.children[idx]) {
                    cur.children[idx] = node;
                    node.parent = cur;
                    return;
                }
                cur = cur.children[idx];
            }
        };

        for (let i = 1; i < values.length; i++) {
            insert(root, values[i]);
        }

        return { root, nodes: null };
    }

    /**
     * Build a binary tree from a level-order list, as LeetCode writes it: "3 9 20 null null 15 7".
     * null, # and - are missing children. Values may be any text.
     */
    static buildLevelOrder(tokens) {
        if (tokens.length > MAX_TREE_NODES * 2) return { error: '節點數上限為 ' + MAX_TREE_NODES + '。' };
        if (!tokens.length || isGap(tokens[0])) return { error: '第一個值是根節點，不可為空。' };
        const createNode = value => ({ value, children: [], parent: null, x: 0, y: 0, meta: {} });
        const root = createNode(tokens[0]);
        const queue = [root];
        let next = 1;
        for (let head = 0; next < tokens.length; head++) {
            const node = queue[head];
            if (!node) return { error: '空節點不能再有子節點。' };
            for (let side = 0; side < 2 && next < tokens.length; side++) {
                const token = tokens[next++];
                if (isGap(token)) continue;
                if (!node.children.length) node.children.push(null, null);
                const child = createNode(token);
                child.parent = node;
                node.children[side] = child;
                queue.push(child);
            }
        }
        if (queue.length > MAX_TREE_NODES) return { error: '節點數上限為 ' + MAX_TREE_NODES + '。' };
        return { root, nodes: null };
    }

    /**
     * The list alone, without what a problem writes around it: "root = [3,9,20]", or "5" above five values.
     * In level order a first line can also be the root, with its (at most two) children in the second.
     * What stays below a size becomes one line, so that its own first line is never taken for one.
     */
    static listText(text, mode = 'values') {
        const list = String(text).replace(/^\s*[\w ]+=\s*(?=\[)/, '');
        const [, size, rest] = /^\s*(\d+)[ \t]*\r?\n([^]*)$/.exec(list) || [];
        if (size === undefined) return list;
        const values = TreeParser.splitValues(rest);
        const counts = [values.length];
        if (mode === 'level') {
            if (TreeParser.splitValues(rest.trim().split('\n', 1)[0]).length <= 2) return list;
            counts.push(values.filter(token => !isGap(token)).length);
        }
        return counts.includes(Number(size)) ? rest.trim().replace(/\s*\n\s*/g, ' ') : list;
    }

    /** Split "5, 2 [8 1]" into its values. */
    static splitValues(text) {
        return String(text).split(/[\s,;\[\]]+/).filter(Boolean);
    }

    /**
     * Build an AVL tree from a list of values.
     */
    static buildAVL(values) {
        if (!Array.isArray(values)) return { error: '樹值資料格式無效。' };
        if (values.length === 0) return null;
        if (values.length > MAX_TREE_NODES) {
            return { error: '節點數上限為 ' + MAX_TREE_NODES + '。' };
        }
        if (!hasOnlyFiniteNumericValues(values)) {
            return { error: '樹值必須為有限數值。' };
        }

        const createNode = (val) => ({
            value: val, children: [null, null], parent: null,
            x: 0, y: 0, meta: { height: 1, bf: 0 }
        });

        const height = (n) => n ? n.meta.height : 0;
        const updateHeight = (n) => {
            n.meta.height = 1 + Math.max(height(n.children[0]), height(n.children[1]));
            n.meta.bf = height(n.children[0]) - height(n.children[1]);
        };

        const rotateRight = (y) => {
            const x = y.children[0];
            y.children[0] = x.children[1];
            if (x.children[1]) x.children[1].parent = y;
            x.children[1] = y;
            x.parent = y.parent;
            y.parent = x;
            updateHeight(y);
            updateHeight(x);
            return x;
        };

        const rotateLeft = (x) => {
            const y = x.children[1];
            x.children[1] = y.children[0];
            if (y.children[0]) y.children[0].parent = x;
            y.children[0] = x;
            y.parent = x.parent;
            x.parent = y;
            updateHeight(x);
            updateHeight(y);
            return y;
        };

        const insert = (node, val) => {
            if (!node) return createNode(val);
            if (isLess(val, node.value)) {
                node.children[0] = insert(node.children[0], val);
                node.children[0].parent = node;
            } else {
                node.children[1] = insert(node.children[1], val);
                node.children[1].parent = node;
            }
            updateHeight(node);
            const bf = node.meta.bf;
            if (bf > 1) {
                const left = node.children[0];
                if (height(left.children[0]) >= height(left.children[1])) return rotateRight(node);
                node.children[0] = rotateLeft(left);
                return rotateRight(node);
            }
            if (bf < -1) {
                const right = node.children[1];
                if (height(right.children[1]) >= height(right.children[0])) return rotateLeft(node);
                node.children[1] = rotateRight(right);
                return rotateLeft(node);
            }
            return node;
        };

        let root = null;
        for (const v of values) {
            root = insert(root, v);
            root.parent = null;
        }

        return { root, nodes: null };
    }

    /**
     * Build a Red-Black tree from a list of values.
     */
    static buildRBTree(values) {
        if (!Array.isArray(values)) return { error: '樹值資料格式無效。' };
        if (values.length === 0) return null;
        if (values.length > MAX_TREE_NODES) {
            return { error: '節點數上限為 ' + MAX_TREE_NODES + '。' };
        }
        if (!hasOnlyFiniteNumericValues(values)) {
            return { error: '樹值必須為有限數值。' };
        }

        const RED = 'red', BLACK = 'black';
        const NIL = { value: null, children: [null, null], parent: null, meta: { color: BLACK } };

        const createNode = (val) => ({
            value: val, children: [NIL, NIL], parent: null,
            x: 0, y: 0, meta: { color: RED }
        });

        let root = NIL;

        const rotateLeft = (x) => {
            const y = x.children[1];
            x.children[1] = y.children[0];
            if (y.children[0] !== NIL) y.children[0].parent = x;
            y.parent = x.parent;
            if (x.parent === null) root = y;
            else if (x === x.parent.children[0]) x.parent.children[0] = y;
            else x.parent.children[1] = y;
            y.children[0] = x;
            x.parent = y;
        };

        const rotateRight = (y) => {
            const x = y.children[0];
            y.children[0] = x.children[1];
            if (x.children[1] !== NIL) x.children[1].parent = y;
            x.parent = y.parent;
            if (y.parent === null) root = x;
            else if (y === y.parent.children[0]) y.parent.children[0] = x;
            else y.parent.children[1] = x;
            x.children[1] = y;
            y.parent = x;
        };

        const fixInsert = (z) => {
            while (z.parent && z.parent.meta.color === RED) {
                if (z.parent === z.parent.parent?.children[0]) {
                    const y = z.parent.parent.children[1];
                    if (y && y.meta.color === RED) {
                        z.parent.meta.color = BLACK;
                        y.meta.color = BLACK;
                        z.parent.parent.meta.color = RED;
                        z = z.parent.parent;
                    } else {
                        if (z === z.parent.children[1]) {
                            z = z.parent;
                            rotateLeft(z);
                        }
                        z.parent.meta.color = BLACK;
                        if (z.parent.parent) {
                            z.parent.parent.meta.color = RED;
                            rotateRight(z.parent.parent);
                        }
                    }
                } else {
                    const y = z.parent.parent?.children[0];
                    if (y && y.meta.color === RED) {
                        z.parent.meta.color = BLACK;
                        y.meta.color = BLACK;
                        z.parent.parent.meta.color = RED;
                        z = z.parent.parent;
                    } else {
                        if (z === z.parent.children[0]) {
                            z = z.parent;
                            rotateRight(z);
                        }
                        z.parent.meta.color = BLACK;
                        if (z.parent.parent) {
                            z.parent.parent.meta.color = RED;
                            rotateLeft(z.parent.parent);
                        }
                    }
                }
            }
            root.meta.color = BLACK;
        };

        const insert = (val) => {
            const z = createNode(val);
            let y = null, x = root;
            while (x !== NIL && x !== null) {
                y = x;
                x = isLess(val, x.value) ? x.children[0] : x.children[1];
            }
            z.parent = y;
            if (!y) root = z;
            else if (isLess(val, y.value)) y.children[0] = z;
            else y.children[1] = z;
            z.children[0] = NIL;
            z.children[1] = NIL;
            z.meta.color = RED;
            fixInsert(z);
        };

        for (const v of values) insert(v);

        // Clean up NIL nodes for rendering — replace NIL references with null
        const cleanNil = (node) => {
            if (!node || node === NIL) return null;
            node.children[0] = cleanNil(node.children[0]);
            node.children[1] = cleanNil(node.children[1]);
            return node;
        };
        cleanNil(root);

        return { root: root === NIL ? null : root, nodes: null };
    }
}
