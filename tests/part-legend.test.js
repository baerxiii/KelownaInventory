const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'part-legend.js'), 'utf8');

function createLegend(boxes, tagPartMemory = {}) {
    function element() {
        return {
            children: [],
            textContent: '',
            append(...items) { this.children.push(...items); },
            appendChild(item) { this.children.push(item); },
            replaceChildren() { this.children = []; }
        };
    }
    const list = element();
    const search = { value: '' };
    const context = {
        boxes,
        tagPartMemory,
        document: {
            getElementById: (id) => id === 'part-legend-list' ? list : search,
            createElement: element
        }
    };
    vm.createContext(context);
    vm.runInContext(source, context);
    return { list, search, render: context.renderPartLegend };
}

test('legend sorts, groups duplicates, and retains different names for one identifier', () => {
    const legend = createLegend([
        { tagId: '10', partName: 'Valve' },
        { tagId: '2', partName: 'Pump' },
        { tagId: '2', partName: 'Pump' },
        { tagId: '2', partName: 'Motor' }
    ]);
    legend.render();
    assert.deepEqual(legend.list.children.map((row) => row.children.map((cell) => cell.textContent)), [
        ['#2', 'Motor', '1 box'],
        ['#2', 'Pump', '2 boxes'],
        ['#10', 'Valve', '1 box']
    ]);
    legend.search.value = 'PUMP';
    legend.render();
    assert.deepEqual(legend.list.children.map((row) => row.children[1].textContent), ['Pump']);
    legend.search.value = '10';
    legend.render();
    assert.deepEqual(legend.list.children.map((row) => row.children[1].textContent), ['Valve']);
    legend.search.value = 'missing';
    legend.render();
    assert.equal(legend.list.children[0].textContent, 'No parts match your search.');
});

test('legend handles an empty locker and treats inventory text as text', () => {
    const legend = createLegend([]);
    legend.render();
    assert.equal(legend.list.children[0].textContent, 'No boxes in the locker yet.');
    const withMarkup = createLegend([{ tagId: '<tag>', partName: '<script>part</script>' }]);
    withMarkup.render();
    assert.equal(withMarkup.list.children[0].children[1].textContent, '<script>part</script>');
});

test('legend keeps remembered identifiers for parts no longer in the locker', () => {
    const legend = createLegend([{ tagId: '2', partName: 'Pump' }], {
        '2': { partName: 'Pump' },
        '305': { partName: 'Gasket' }
    });
    legend.render();
    assert.deepEqual(legend.list.children.map((row) => row.children.map((cell) => cell.textContent)), [
        ['#2', 'Pump', '1 box'],
        ['#305', 'Gasket', 'Not in stock']
    ]);
});
