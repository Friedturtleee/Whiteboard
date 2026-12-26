/**
 * CommandPalette — Ctrl+K: type to run a command, open another board or jump to an object on this one
 * (its name, text, Markdown, graph input and cells are searched).
 */
import { isImeKey } from '../core/InputMethod.js';
import { bindModal, isModalOpen } from './Modal.js';
import { i18n } from './I18n.js';
import { shortcutKey } from './ShortcutKey.js';

const MAX_RESULTS = 40;
const fold = value => String(value ?? '').normalize('NFKC').toLowerCase();

/** What an object contains, for searching. */
export function searchableText(element) {
    const parts = [element.customName, element.text, element.markdownText, element.inputText, element.name];
    if (element.type === 'matrix') parts.push((element.data || []).slice(0, 200).map(row => row.join(' ')).join('\n'));
    else if (Array.isArray(element.items)) parts.push(element.items.join(' '));
    return parts.filter(part => typeof part === 'string').join('\n');
}

/**
 * Every word of the query must occur in the label or the content. Better matches first: the label starts with
 * the query, a word of it does, it contains the query, only the content does. Equal ones keep their order;
 * `isExtra` ones never come before a command that begins with the query too.
 */
export function rankCommands(commands, query) {
    const wanted = fold(query).trim(), words = wanted.split(/\s+/).filter(Boolean);
    if (!words.length) return commands.filter(command => !command.searchOnly).slice(0, MAX_RESULTS);
    const scored = [];
    commands.forEach((command, order) => {
        const label = fold(command.label), content = fold(command.content);
        if (!words.every(word => label.includes(word) || content.includes(word))) return;
        const score = label.startsWith(wanted) && !command.isExtra ? 0 : label.split(/[\s/]+/).some(word => word.startsWith(words[0])) ? 1
            : words.every(word => label.includes(word)) ? 2 : 3;
        scored.push({ command, score, order });
    });
    return scored.sort((a, b) => a.score - b.score || a.order - b.order).slice(0, MAX_RESULTS).map(item => item.command);
}

/** The line of `content` that contains the first word searched for, shortened around it. */
export function excerpt(content, query, length = 60) {
    const word = fold(query).trim().split(/\s+/)[0];
    const line = word && String(content).split('\n').find(text => fold(text).includes(word));
    if (!line) return '';
    const start = Math.max(0, fold(line).indexOf(word) - Math.floor(length / 3));
    const text = line.slice(start, start + length).trim();
    return `${start ? '…' : ''}${text}${start + length < line.length ? '…' : ''}`;
}

export class CommandPalette {
    constructor(app) {
        this.app = app;
        this.release = null;
        document.addEventListener('keydown', event => {
            if (shortcutKey(event) !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
            if (!this.release && isModalOpen()) return;
            if (!this.release && event.target.closest?.('.markdown-panel textarea')) return;      // inserts a link there
            event.preventDefault();
            event.stopPropagation();
            if (this.release) this.close(); else this.open();
        }, true);
        document.getElementById('btn-search')?.addEventListener('click', () => setTimeout(() => this.open()));
    }

    _commands() {
        const { app } = this;
        const press = id => () => document.getElementById(id)?.click();
        const tool = id => () => app.toolbar.setTool(id);
        const centre = () => app.camera.screenToWorld(app.canvas.clientWidth / 2, app.canvas.clientHeight / 2);
        const command = (icon, label, run, key = '') => ({ icon, label: i18n.t(label), run, key });
        const readOnly = app.cloudBoards?.isReadOnly;
        // The selected graph or matrix, or the only one there is: "dijkstra" and Enter plays it.
        const playable = app.elements.filter(element => ['graph', 'matrix'].includes(element.type) && !element.hidden && !element.locked);
        const graph = app._markableGraph?.() || app._markableMatrix?.() || (playable.length === 1 ? playable[0] : null);
        const near = graph?._activeCellKey;
        const algorithms = graph ? app.algorithmPlayer.algorithmsFor(graph).map(({ id, zh, en }) => ({
            icon: 'play_circle', label: i18n.locale === 'zh-TW' ? zh : en, content: `${zh}\n${en}`, detail: i18n.t('逐步示範演算法'),
            // "tree" and Enter still makes a tree instead of playing "Tree diameter".
            searchOnly: true, isExtra: true, run: () => app.algorithmPlayer.open(graph, { near, algorithm: id })
        })) : [];
        const data = app._inputTarget?.();
        const edit = readOnly ? [] : [
            ...(graph ? [command('play_circle', '逐步示範演算法', () => app.algorithmPlayer.open(graph, { near }))] : []),
            command('hub', '圖 / 樹', () => { const { x, y } = centre(); app._createGraph(x, y); }, '4'),
            command('grid_on', '矩陣', () => { const { x, y } = centre(); app._createDataStructure('matrix', x - 60, y - 60); }, '1'),
            command('draw', '畫筆', tool('pen'), 'P'), command('ink_eraser', '橡皮擦', tool('eraser'), 'E'),
            command('title', '文字', tool('text'), 'T'), command('markdown', 'Markdown', tool('markdown'), 'M'),
            command('rectangle', '矩形', tool('rectangle'), 'R'), command('circle', '圓形', tool('circle'), 'C'),
            command('timeline', '線段', tool('line'), 'L'), command('arrow_right_alt', '箭頭', tool('arrow'), 'A'),
            command('content_paste_go', '貼上或匯入資料…', () => app.importer?.openDialog())
        ];
        // Hidden where cloud boards cannot work (see CloudBoards.js).
        const cloudButton = document.getElementById('btn-cloud-boards');
        const boards = app.cloudBoards?.isCloudBoard ? [] : app.localBoards.list()
            .filter(board => board.id !== app.localBoards.currentId)
            .map(board => ({ icon: 'draft', label: app._boardTitle(board), detail: i18n.t('我的白板'), isContent: true, run: () => app._switchLocalBoard(board.id) }));
        const objects = [...app.elements].reverse().filter(element => !element.hidden).map(element => ({
            icon: 'my_location', label: app.layerPanel.nameOf(element), content: searchableText(element), isContent: true,
            // Hundreds of strokes named "筆跡 57" would bury everything else.
            searchOnly: true, run: () => this._goTo(element)
        })).filter((item, index, all) => item.content || all.length < 200);
        return [...edit,
            ...(data ? [command('input', '複製成輸入資料', () => app._copyAsInput(data))] : []),
            command('fit_screen', '顯示全部', () => app._fitView(), 'Shift+1'),
            ...(app.cloudBoards?.isCloudBoard ? [] : [command('add', '新增白板', () => app._addLocalBoard())]), ...boards,
            command('cloud_upload', '備份與還原…', () => app._openBackupDialog()),
            command('download', '匯出 JSON', press('btn-export-json'), 'Ctrl+S'), command('image', '匯出 PNG', press('btn-export-png')),
            ...(cloudButton?.hidden ? [] : [command('cloud', '雲端白板', press('btn-cloud-boards'))]),
            command('settings', '設定', press('btn-settings')),
            command('help', '快捷鍵', press('btn-shortcuts'), '?'),
            ...(readOnly ? [] : algorithms), ...objects];
    }

    _goTo(element) {
        const { app } = this;
        if (!app.elements.includes(element)) return;
        if (!element.locked && !app.cloudBoards?.isReadOnly) {
            app.toolbar.setTool('select');
            app.selectionManager.select(element);
        }
        app._updatePanels();
        app._fitView([element], { reveal: true });
    }

    open() {
        const { app } = this;
        if (this.release) return;
        app._finishTextEditing();
        app._finishInlineEditing?.();
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay command-overlay';
        overlay.innerHTML = '<div class="command-palette"><input type="text" role="combobox" aria-expanded="true" aria-controls="command-results" ' +
            'autocomplete="off" spellcheck="false"><div id="command-results" role="listbox"></div></div>';
        const dialog = overlay.firstChild, input = dialog.firstChild, list = dialog.lastChild;
        const placeholder = i18n.t('搜尋指令、白板或白板上的內容');
        input.placeholder = placeholder;
        input.setAttribute('aria-label', placeholder);
        dialog.setAttribute('aria-label', placeholder);
        list.dataset.noI18n = '';
        const commands = this._commands();
        let results = [], active = 0;
        const mark = index => {
            active = results.length ? (index + results.length) % results.length : 0;
            [...list.children].forEach((row, at) => row.setAttribute('aria-selected', String(at === active)));
            const row = list.children[active];
            row?.scrollIntoView({ block: 'nearest' });
            if (row?.id) input.setAttribute('aria-activedescendant', row.id);
        };
        const run = command => { this.close(); command?.run(); };
        const render = () => {
            results = rankCommands(commands, input.value);
            list.replaceChildren(...results.map((command, index) => {
                const row = document.createElement('div');
                row.className = 'command-item';
                row.id = `command-${index}`;
                row.setAttribute('role', 'option');
                row.innerHTML = '<span class="material-symbols-outlined" aria-hidden="true"></span><span class="command-label"></span><small></small><kbd hidden></kbd>';
                const [icon, label, detail, key] = row.children;
                icon.textContent = command.icon;
                label.textContent = command.label;
                const found = command.content && excerpt(command.content, input.value);
                detail.textContent = command.detail || (found && found !== command.label ? found : '');
                key.textContent = command.key || '';
                key.hidden = !command.key;
                row.addEventListener('pointermove', () => { if (active !== index) mark(index); });
                row.addEventListener('click', () => run(command));
                return row;
            }));
            if (!results.length) {
                const empty = document.createElement('p');
                empty.className = 'command-empty';
                empty.textContent = i18n.t('找不到符合的項目');
                list.append(empty);
            }
            mark(0);
        };
        input.addEventListener('input', render);
        input.addEventListener('keydown', event => {
            if (isImeKey(event)) return;
            if (event.key === 'ArrowDown') mark(active + 1);
            else if (event.key === 'ArrowUp') mark(active - 1);
            else if (event.key === 'Enter') run(results[active]);
            else return;
            event.preventDefault();
            event.stopPropagation();
        });
        overlay.addEventListener('pointerdown', event => { if (event.target === overlay) { event.preventDefault(); this.close(); } });
        document.body.append(overlay);
        render();
        const release = bindModal(dialog, { onCancel: () => this.close(), initialFocus: input });
        this.release = () => { release(); overlay.remove(); };
    }

    close() {
        const { release } = this;
        this.release = null;
        release?.();
    }
}
