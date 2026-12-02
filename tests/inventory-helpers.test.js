const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const helper = fs.readFileSync(path.join(root, 'inventory-helpers.js'), 'utf8');

function app(page) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const script = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
        .find((match) => match[2].includes('function handleIdentifierInput('))[2];
    const elements = {};
    for (const [id, value] of Object.entries({
        'new-name': '', 'new-desc': '', 'new-w': '24', 'new-d': '18', 'new-h': '18', 'new-color': '#38bdf8'
    })) {
        elements[id] = { value };
    }
    const context = {
        document: { getElementById: (id) => elements[id] || null },
        window: { addEventListener() {} },
        THREE: { Vector3: function() {} },
        console
    };
    vm.createContext(context);
    vm.runInContext(helper, context);
    vm.runInContext(script, context);
    context.selectColor = (color) => { elements['new-color'].value = color; };
    return { context, elements };
}

for (const page of ['index.html', 'lockergrid-2d.html']) {
    test(page + ': autofill uses available descriptions and does not retain previous IDs', () => {
        const { context: c, elements: e } = app(page);
        c.boxes = [
            { tagId: '101', partName: 'Valve', partDescription: '24 V', w: 10, d: 10, h: 10 },
            { tagId: '101', partName: 'Valve', partDescription: '', w: 10, d: 10, h: 10 },
            { tagId: '102', partName: 'Pump', partDescription: '', w: 12, d: 12, h: 12 }
        ];
        c.handleIdentifierInput('101');
        assert.equal(e['new-name'].value, 'Valve');
        assert.equal(e['new-desc'].value, '24 V');
        c.handleIdentifierInput('102');
        assert.equal(e['new-name'].value, 'Pump');
        assert.equal(e['new-desc'].value, '');
        c.handleIdentifierInput('unknown');
        assert.equal(e['new-name'].value, '');
        assert.equal(e['new-desc'].value, '');
        assert.equal(e['new-w'].value, '24');
    });

    test(page + ': conflicting IDs do not choose a part and manual edits survive', () => {
        const { context: c, elements: e } = app(page);
        c.boxes = [
            { tagId: '1', partName: 'Valve', partDescription: 'A', w: 10, d: 10, h: 10 },
            { tagId: '2', partName: 'Pump', partDescription: 'B', w: 10, d: 10, h: 10 },
            { tagId: '2', partName: 'Pump', partDescription: 'C', w: 10, d: 10, h: 10 }
        ];
        c.handleIdentifierInput('1');
        e['new-desc'].value = 'My note';
        c.markManualDescOverride();
        c.handleIdentifierInput('2');
        assert.equal(e['new-name'].value, '');
        assert.equal(e['new-desc'].value, 'My note');
    });
}

test('Excel summary groups identifier, name and description and creates safe vendor sheets', () => {
    const c = { console };
    c.XLSX = { utils: {
        aoa_to_sheet: (data) => ({ data }),
        encode_range: ({ e }) => 'A1:' + String.fromCharCode(65 + e.c) + (e.r + 1),
        book_append_sheet: (book, sheet, name) => { book.SheetNames.push(name); book.Sheets[name] = sheet; }
    } };
    vm.createContext(c);
    vm.runInContext(helper, c);
    const book = { SheetNames: [], Sheets: {} };
    const boxes = [
        { tagId: '1a', partName: 'Valve', partDescription: '24 V' },
        { tagId: '1A', partName: 'Valve', partDescription: '24 V' },
        { tagId: '1A', partName: 'Valve', partDescription: '120 V' },
        { tagId: '2b', partName: 'Pump', partDescription: '' },
        { tagId: 'x', partName: 'Other', partDescription: '' }
    ];
    c.addInventorySummarySheets(book, boxes, (tag) => tag[0] === '1' ? { digit: '1', name: 'A/B' } :
        tag[0] === '2' ? { digit: '2', name: 'Vendor' } : null);
    assert.deepEqual(book.SheetNames, ['Inventory Summary', 'Unassigned', '1 - A B', '2 - Vendor']);
    const rows = book.Sheets['1 - A B'].data;
    assert.deepEqual(Array.from(rows[0]), ['Identifier', 'Part Name', 'Part Description', 'Count']);
    assert.deepEqual(Array.from(rows[1]), ['1A', 'Valve', '120 V', 1]);
    assert.deepEqual(Array.from(rows[2]), ['1A', 'Valve', '24 V', 2]);
    assert.equal(book.Sheets['Inventory Summary'].data.length, 5);
    assert.equal(book.Sheets['1 - A B']['!autofilter'].ref, 'A1:D3');
});
