/**
 * "看範例" on an empty board: a few objects that show what the board can do, in the language of the
 * interface. One undo step removes them again.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MarkdownElement } from '../elements/MarkdownElement.js';
import { MatrixElement } from '../elements/MatrixElement.js';
import { GraphElement } from '../graph/GraphElement.js';
import { i18n } from '../ui/I18n.js';

const NOTE = {
    zh: `## 最短路筆記

選取右邊的圖，按「**逐步示範演算法**」，就能一步步看 Dijkstra 怎麼跑。

- [x] 雙擊物件：編輯資料
- [x] 右鍵選單：複製成輸入資料
- [ ] \`Ctrl+K\`：搜尋指令與白板內容

複雜度 $O((V+E)\\log V)$

\`\`\`cpp
while (!pq.empty()) {
    auto [d, u] = pq.top(); pq.pop();
    if (d != dist[u]) continue;
    for (auto [v, w] : adj[u])
        if (d + w < dist[v])
            pq.push({dist[v] = d + w, v});
}
\`\`\``,
    en: `## Shortest paths

Select the graph on the right and press "**Step through an algorithm**" to watch Dijkstra run.

- [x] Double-click an object to edit its data
- [x] Right-click: copy as program input
- [ ] \`Ctrl+K\`: search commands and this board

Complexity $O((V+E)\\log V)$

\`\`\`cpp
while (!pq.empty()) {
    auto [d, u] = pq.top(); pq.pop();
    if (d != dist[u]) continue;
    for (auto [v, w] : adj[u])
        if (d + w < dist[v])
            pq.push({dist[v] = d + w, v});
}
\`\`\``
};
const ROADS = '6 8\n1 2 4\n1 3 2\n3 2 1\n2 4 5\n3 5 8\n4 5 2\n4 6 6\n5 6 3';
const TREE = '7\n1 2\n1 3\n2 4\n2 5\n3 6\n3 7';
const MAZE = 'S . . #\n# # . .\n. . . #\n. # . E';
const PATH = [['1', '3'], ['3', '2'], ['2', '4'], ['4', '5'], ['5', '6']];
const MARK = '#69c46d';

export class ExampleBoardModule {
    _addExample() {
        if (this.cloudBoards?.isReadOnly || this.elements.length) return;
        const note = new MarkdownElement(-520, -230, NOTE[i18n.locale === 'zh-TW' ? 'zh' : 'en']);
        const roads = new GraphElement(-20, -240), tree = new GraphElement(20, 40), maze = new MatrixElement(330, 60);
        roads.buildFromText(ROADS);
        tree.buildFromText(TREE);
        maze.setFromText(MAZE);
        for (const edge of roads.edges) {
            if (PATH.some(([u, v]) => (edge.u === u && edge.v === v) || (edge.u === v && edge.v === u))) edge.mark = MARK;
        }
        for (const id of ['1', '6']) roads.nodes.get(id).mark = MARK;
        const added = [note, roads, tree, maze];
        // Drawings differ in size: line their corners up instead of trusting the centres they were laid out around.
        const isNarrow = this.canvas.clientWidth < 700;
        if (isNarrow) {
            let y = -400;
            for (const item of [roads, tree, maze, note]) { Object.assign(item, { x: -200, y }); y += item.height + 30; }
        } else [[-20, -240], [-10, 60], [330, 70]].forEach(([x, y], index) => Object.assign(added[index + 1], { x, y }));
        this.elements.push(...added);
        this.layerManager._reindex();
        this.history.pushAdd(this, added);
        this._refreshUI();
        this._fitView(isNarrow ? [roads, tree] : added);
    }
}
