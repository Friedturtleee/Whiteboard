/**
 * Prefix sums and differences of a matrix, as a new matrix beside it.
 * Installed onto App.prototype (see installAppModules in ./index.js).
 */
import { MatrixElement, MAX_MATRIX_ROWS, MAX_MATRIX_COLS, MAX_MATRIX_CELLS } from '../elements/MatrixElement.js';
import { MAX_DATA_STRUCTURE_INPUT_LENGTH } from './constants.js';

const DECIMAL = /^([+-]?\d*)\.?(\d*)(?:e([+-]?\d\d?))?$/i;
const MAX_EXACT_LENGTH = 100;            // 10,000 results as long as one huge cell would freeze the page
const isFiniteText = text => Number.isFinite(Number(text));

/**
 * Numbers to calculate with, and how to write a result. Decimals are counted in units of the last place, as
 * BigInt: 0.1 + 0.2 is 0.3 and a large integer keeps every digit. Only forms like 1e300 stay floating point.
 */
function numbersOf(cells) {
    const parts = cells.map(row => row.map(text => {
        const match = text.length <= MAX_EXACT_LENGTH && DECIMAL.exec(text);
        if (!match) return null;
        const [, whole, fraction, exponent = 0] = match;
        return { digits: whole + fraction, places: fraction.length - exponent };
    }));
    if (parts.flat().includes(null)) return { numbers: cells.map(row => row.map(Number)), zero: 0, write: String };
    const places = parts.flat().reduce((most, part) => Math.max(most, part.places), 0);
    return {
        numbers: parts.map(row => row.map(part => BigInt(part.digits + '0'.repeat(places - part.places)))),
        zero: BigInt(0),
        write: value => {
            const digits = String(value).replace('-', '').padStart(places + 1, '0'), point = digits.length - places;
            const text = places ? `${digits.slice(0, point)}.${digits.slice(point)}`.replace(/\.?0+$/, '') : digits;
            return value < 0 ? `-${text}` : text;
        }
    };
}

/** Starts with a row and a column of zeros; a single row or column only gets one zero in front. */
function prefixSums(numbers, zero) {
    const top = numbers.length > 1 ? 1 : 0, left = numbers[0].length > 1 || !top ? 1 : 0;
    const sums = [], at = (r, c) => sums[r]?.[c] ?? zero;
    for (let r = 0; r < numbers.length + top; r++) {
        sums.push([]);
        for (let c = 0; c < numbers[0].length + left; c++) {
            sums[r].push(r < top || c < left ? zero
                : numbers[r - top][c - left] + at(r - 1, c) + at(r, c - 1) - at(r - 1, c - 1));
        }
    }
    return sums;
}

function differences(numbers, zero) {
    const at = (r, c) => numbers[r]?.[c] ?? zero;
    return numbers.map((row, r) => row.map((value, c) => value - at(r - 1, c) - at(r, c - 1) + at(r - 1, c - 1)));
}

export class MatrixSumsModule {
    _duplicateAndTransformMatrix(el, transformType) {
        if (!el?.data.length || el.locked) return;
        const cells = el.data.map(row => row.map(value => String(value ?? '').trim() || '0'));
        if (!cells.flat().every(isFiniteText)) {
            this._toast('前綴和與差分僅支援有限數值；空白格視為 0。');
            return;
        }
        const { numbers, zero, write } = numbersOf(cells);
        const result = (transformType === 'prefix' ? prefixSums : differences)(numbers, zero).map(row => row.map(write));
        if (!result.flat().every(isFiniteText)) {
            this._toast('數值超出範圍，未建立矩陣。');
            return;
        }
        const rows = result.length, cols = result[0].length;
        // Use the editor's format so negative and decimal one-cell rows remain intact.
        const inputText = el.getTextFromData(result);
        if (rows > MAX_MATRIX_ROWS || cols > MAX_MATRIX_COLS || rows * cols > MAX_MATRIX_CELLS ||
            inputText.length > MAX_DATA_STRUCTURE_INPUT_LENGTH) {
            this._toast('結果超出矩陣尺寸上限。');
            return;
        }

        const data = JSON.parse(JSON.stringify(el.serialize()));
        delete data.id;
        Object.assign(data, { x: data.x + 50, y: data.y + 50, data: result, inputText, rows, cols });
        data.highlights = {};       // the marks belong to the original values
        if (transformType === 'prefix' && data.indexBase === 1) data.indexBase = 0;      // the zeros in front are number 0
        const newEl = MatrixElement.fromData(data);
        newEl.deserialize(data);
        newEl._updateSize();
        this.elements.push(newEl);
        this.history.pushAdd(this, newEl);
        this.selectionManager.clear();
        this.selectionManager.select(newEl);
        this.layerManager._reindex();
        this._refreshUI();
    }
}
