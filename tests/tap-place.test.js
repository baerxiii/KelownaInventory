const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const helper = fs.readFileSync(path.join(root, 'inventory-helpers.js'), 'utf8');

function createApp(page) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const script = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
        .find((match) => match[2].includes('function handleIdentifierInput('))[2];
    const element = () => ({ classList: { add() {}, remove() {}, toggle() {} }, style: {}, setAttribute() {} });
    const elements = {
        'canvas-container': { clientWidth: 800, clientHeight: 600 },
        'tap-place-banner': element(),
        'tap-place-label': element(),
        'box-action-sheet': element(),
        'free-move-banner': element(),
        'free-move-label': element(),
        'dpad-status': element(),
        'btn-step-size': element(),
        'btn-dpad-stack': element(),
        'btn-dpad-lift': element(),
        'btn-undo': element(),
        'hover-tooltip': element()
    };
    const context = {
        document: { getElementById: (id) => elements[id] || null },
        window: { addEventListener() {} },
        THREE: {
            Vector3: function() {},
            Plane: function() {}
        },
        console
    };
    vm.createContext(context);
    vm.runInContext(helper, context);
    vm.runInContext(script, context);
    context.boxes = [
        { id: 'moving', tagId: '1', x: 0, y: 0, z: 0, w: 20, d: 20, h: 20 },
        { id: 'target', tagId: '2', x: 50, y: 0, z: 50, w: 30, d: 30, h: 20 }
    ];
    context.tappedBoxId = 'moving';
    context.selectedBoxId = 'moving';
    context.undoStack = [];
    context.showToast = (message) => { context.lastToast = message; };
    context.saved = [];
    context.cloudUpsertManyBoxes = (boxes) => context.saved.push(boxes.map((box) => box.id));
    context.syncBoxesTo3D = page === 'index.html' ? () => {} : undefined;
    context.drawIsoScene = () => {};
    context.renderInventoryList = () => {};
    context.updateStats = () => {};
    context.refreshInspectorUI = () => {};
    context.recordActivity = () => {};
    const rect = { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
    context.controls = { enabled: true };
    context.canvas = { getBoundingClientRect: () => rect, style: {} };
    context.renderer = { domElement: context.canvas };
    context.mouse = {};
    context.boxMeshes = { moving: { userData: { boxId: 'moving' } }, target: { userData: { boxId: 'target' } } };
    context.raycaster = {
        setFromCamera() {},
        intersectObjects: () => context.hitTarget ? [ { object: context.boxMeshes.target } ] : [],
        ray: { intersectPlane: (_, point) => { point.x = 40; point.z = 40; return point; } }
    };
    return context;
}

function pointer(c, page, x, y, endX = x, endY = y) {
    const down = { clientX: x, clientY: y, pointerId: 1 };
    const up = { clientX: endX, clientY: endY, pointerId: 1 };
    if (page === 'index.html') {
        c.onPointerDown(down);
        c.onPointerUp(up);
    } else {
        c.onCanvasPointerDown(down);
        c.onCanvasPointerUp(up);
    }
}

for (const page of ['index.html', 'lockergrid-2d.html']) {
    test(page + ': rapid batch saves run in order before refreshing', async () => {
        const c = createApp(page);
        const calls = [];
        const complete = [];
        let refreshes = 0;
        c.supabaseClient = { from: () => ({ upsert: (rows) => {
            calls.push(rows[0].x);
            return new Promise((resolve) => complete.push(resolve));
        } }) };
        c.pullInventoryOnly = () => { refreshes++; };
        c.queueCloudBatch([{ x: 6 }]);
        c.queueCloudBatch([{ x: 12 }]);
        await new Promise(setImmediate);
        assert.deepEqual(calls, [6]);
        complete[0]({ error: null });
        await new Promise(setImmediate);
        assert.deepEqual(calls, [6, 12]);
        assert.equal(refreshes, 0);
        complete[1]({ error: null });
        await c.cloudBatchQueue;
        assert.equal(refreshes, 1);
        assert.equal(c.cloudBatchPending, 0);
    });

    test(page + ': stale inventory responses do not replace newer local changes', async () => {
        const c = createApp(page);
        let respond;
        c.supabaseClient = { from: () => ({ select: () => new Promise((resolve) => { respond = resolve; }) }) };
        c.pullInventoryOnly();
        c.cloudBatchRevision++;
        respond({ data: [], error: null });
        await new Promise(setImmediate);
        assert.equal(c.boxes.length, 2);
    });

    test(page + ': failed batch saves report the error without refreshing', async () => {
        const c = createApp(page);
        let refreshes = 0;
        c.supabaseClient = { from: () => ({ upsert: () => Promise.resolve({ error: { message: 'offline' } }) }) };
        c.pullInventoryOnly = () => { refreshes++; };
        c.queueCloudBatch([{ x: 6 }]);
        await c.cloudBatchQueue;
        assert.match(c.lastToast, /offline/);
        assert.equal(refreshes, 0);
        assert.equal(c.cloudBatchPending, 0);
    });

    test(page + ': edits and deletions follow pending movement saves', async () => {
        const c = createApp(page);
        const calls = [];
        let completeMove;
        c.isSupabaseConnected = true;
        c.saveRollingLocalBackup = () => {};
        c.pullInventoryOnly = () => {};
        c.supabaseClient = { from: () => ({
            upsert: (rows) => {
                calls.push(Array.isArray(rows) ? 'move' : 'edit');
                return Array.isArray(rows)
                    ? new Promise((resolve) => { completeMove = resolve; })
                    : Promise.resolve({ error: null });
            },
            delete: () => ({ eq: () => {
                calls.push('delete');
                return Promise.resolve({ error: null });
            } })
        }) };
        c.queueCloudBatch([{ x: 6 }]);
        c.cloudUpsertBox(c.boxes[0]);
        c.cloudDeleteBox('moving');
        await new Promise(setImmediate);
        assert.deepEqual(calls, ['move']);
        completeMove({ error: null });
        await c.cloudBatchQueue;
        assert.deepEqual(calls, ['move', 'edit', 'delete']);
    });

    test(page + ': tap another box to stack, save and record undo', () => {
        const c = createApp(page);
        c.startTapPlace();
        c.hitTarget = true;
        if (page === 'lockergrid-2d.html') c.hitTestBoxAt = () => c.boxes[1];
        pointer(c, page, 400, 300);
        assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [55, 20, 55]);
        assert.deepEqual([c.undoStack[0].boxes[0].x, c.undoStack[0].boxes[0].y], [0, 0]);
        assert.equal(c.saved.length, 1);
        assert.equal(c.tapPlaceBoxId, null);
        c.undoLastAction();
        assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [0, 0, 0]);
    });

    test(page + ': reject blocked and unsupported stacks without saving', () => {
        const c = createApp(page);
        c.boxes[1].h = 110;
        c.startTapPlace();
        c.hitTarget = true;
        if (page === 'lockergrid-2d.html') c.hitTestBoxAt = () => c.boxes[1];
        pointer(c, page, 400, 300);
        assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [0, 0, 0]);
        assert.equal(c.saved.length, 0);
        assert.equal(c.undoStack.length, 0);
        assert.equal(c.tapPlaceBoxId, 'moving');
        c.boxes[1].h = 20;
        c.boxes[1].w = 5;
        c.boxes[1].d = 5;
        pointer(c, page, 400, 300);
        assert.equal(c.saved.length, 0);
        assert.match(c.lastToast, /not enough room or support/);
        c.cancelTapPlace();
        assert.equal(c.tapPlaceBoxId, null);
    });

    test(page + ': a navigation drag does not place the box', () => {
        const c = createApp(page);
        c.startTapPlace();
        pointer(c, page, 400, 300, 450, 350);
        assert.equal(c.saved.length, 0);
        assert.equal(c.tapPlaceBoxId, 'moving');
    });

    test(page + ': D-pad moves one box with adjustable steps and undo', () => {
        const c = createApp(page);
        c.startFreeMoveForTappedBox();
        c.nudgeDpadBox(1, 0);
        assert.equal(c.boxes[0].x, 6);
        c.toggleDpadStep();
        c.nudgeDpadBox(1, 0);
        assert.equal(c.boxes[0].x, 7);
        assert.equal(c.saved.length, 2);
        c.undoLastAction();
        assert.equal(c.boxes[0].x, 0);
        assert.equal(c.isFreeMoveMode, false);
    });

    test(page + ': D-pad blocks collisions by default and stacks only when enabled', () => {
        const c = createApp(page);
        c.boxes[0].w = 10;
        c.boxes[1].x = 10;
        c.boxes[1].z = 0;
        c.startFreeMoveForTappedBox();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual([c.boxes[0].x, c.boxes[0].y], [0, 0]);
        assert.match(c.document.getElementById('dpad-status').textContent, /Blocked/);
        c.toggleDpadAutoStack();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual([c.boxes[0].x, c.boxes[0].y], [6, 20]);
    });

    test(page + ': selected boxes move together and undo restores the entire pile', () => {
        const c = createApp(page);
        c.boxes = [
            { id: 'base', tagId: '1', x: 0, y: 0, z: 0, w: 20, d: 20, h: 20 },
            { id: 'middle', tagId: '2', x: 0, y: 20, z: 0, w: 20, d: 20, h: 20 },
            { id: 'top', tagId: '3', x: 0, y: 40, z: 0, w: 20, d: 20, h: 20 }
        ];
        c.checkedBoxIds = ['base', 'middle'];
        c.startDpadGroupMove();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[6, 0], [6, 20], [0, 40]]);
        assert.deepEqual(Array.from(c.saved[0]), ['base', 'middle']);
        c.undoLastAction();
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[0, 0], [0, 20], [0, 40]]);
    });

    test(page + ': starting a group move exits paint mode', () => {
        const c = createApp(page);
        c.checkedBoxIds = ['moving'];
        c.isFloorPaintMode = true;
        c.isWallPaintMode = true;
        c.setFloorPaintMode = (active) => { c.isFloorPaintMode = active; };
        c.setWallPaintMode = (active) => { c.isWallPaintMode = active; };
        c.startDpadGroupMove();
        assert.equal(c.isFloorPaintMode, false);
        assert.equal(c.isWallPaintMode, false);
        assert.equal(c.isFreeMoveMode, true);
    });

    test(page + ': a partial stack lowers together and blocks unsupported arrangements', () => {
        const c = createApp(page);
        c.boxes = [
            { id: 'base', tagId: '1', x: 0, y: 0, z: 0, w: 4, d: 4, h: 10 },
            { id: 'middle', tagId: '2', x: 0, y: 10, z: 0, w: 4, d: 4, h: 10 },
            { id: 'top', tagId: '3', x: 0, y: 20, z: 0, w: 4, d: 4, h: 10 }
        ];
        c.checkedBoxIds = ['middle', 'top'];
        c.startDpadGroupMove();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[0, 0], [6, 0], [6, 10]]);
        c.undoLastAction();
        c.checkedBoxIds = ['base', 'top'];
        c.startDpadGroupMove();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[0, 0], [0, 10], [0, 20]]);
        assert.match(c.document.getElementById('dpad-status').textContent, /support/);
    });

    test(page + ': group movement stops at the wall or another box without partial changes', () => {
        const c = createApp(page);
        c.boxes = [
            { id: 'a', tagId: '1', x: 0, y: 0, z: 0, w: 10, d: 10, h: 10 },
            { id: 'b', tagId: '2', x: 110, y: 0, z: 0, w: 10, d: 10, h: 10 }
        ];
        c.checkedBoxIds = ['a', 'b'];
        c.startDpadGroupMove();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual(c.boxes.map(box => box.x), [0, 110]);
        assert.equal(c.saved.length, 0);
        assert.match(c.document.getElementById('dpad-status').textContent, /Blocked/);
    });

    test(page + ': moving selected boxes saves unselected boxes that settle', () => {
        const c = createApp(page);
        c.boxes = [
            { id: 'base', tagId: '1', x: 0, y: 0, z: 0, w: 4, d: 4, h: 10 },
            { id: 'top', tagId: '2', x: 0, y: 10, z: 0, w: 4, d: 4, h: 10 }
        ];
        c.checkedBoxIds = ['base'];
        c.startDpadGroupMove();
        c.nudgeDpadBox(1, 0);
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[6, 0], [0, 0]]);
        assert.deepEqual(Array.from(c.saved[0]), ['base', 'top']);
        c.undoLastAction();
        assert.deepEqual(c.boxes.map(box => [box.x, box.y]), [[0, 0], [0, 10]]);
    });

    test(page + ': a group move cannot drag one selected box independently', () => {
        const c = createApp(page);
        c.checkedBoxIds = ['moving', 'target'];
        c.startDpadGroupMove();
        if (page === 'index.html') {
            c.getRaycastBoxHit = () => { throw new Error('group move must not start a drag'); };
            c.onPointerDown({ clientX: 100, clientY: 100, pointerId: 1 });
        } else {
            c.hitTestBoxAt = () => { throw new Error('group move must not start a drag'); };
            c.onCanvasPointerDown({ clientX: 100, clientY: 100, pointerId: 1 });
        }
        assert.equal(c.isDraggingBox, false);
    });
}

test('2D top and elevation taps place on the floor, preserving depth in elevation', () => {
    const c = createApp('lockergrid-2d.html');
    c.hitTestBoxAt = () => null;
    c.viewMode = 'top';
    c.startTapPlace();
    const top = c.toScreen(100, 100, 0);
    pointer(c, 'lockergrid-2d.html', top.x, top.y);
    assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [90, 0, 90]);
    c.viewMode = 'front';
    c.startTapPlace();
    const front = c.toScreen(30, 0, 40);
    pointer(c, 'lockergrid-2d.html', front.x, front.y);
    assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [20, 0, 90]);
});

test('3D floor taps use the ray intersection', () => {
    const c = createApp('index.html');
    c.startTapPlace();
    pointer(c, 'index.html', 400, 300);
    assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [90, 0, 90]);
});

test('3D selecting a lower box leaves the pile unchanged and selects the pressed box', () => {
    const c = createApp('index.html');
    c.boxes[1].x = 0;
    c.boxes[1].z = 0;
    c.boxes[1].y = 20;
    c.performance = { now: () => 0 };
    c.dragPlane = { setFromNormalAndCoplanarPoint() {} };
    c.dragOffset = { set() {} };
    c.getRaycastBoxHit = () => ({ object: { userData: { boxId: 'moving' } }, point: { x: 0, z: 0 } });
    c.openBoxActionSheet = (id) => { c.selectedFromTap = id; };
    c.applyGravityToAllBoxes = () => { throw new Error('selection must not settle or move boxes'); };
    const event = { clientX: 100, clientY: 100, pointerId: 1 };
    c.onPointerDown(event);
    c.onPointerMove({ clientX: 105, clientY: 102, pointerId: 1 });
    c.onPointerUp({ clientX: 105, clientY: 102, pointerId: 1 });
    assert.equal(c.selectedFromTap, 'moving');
    assert.deepEqual([c.boxes[0].x, c.boxes[0].y, c.boxes[0].z], [0, 0, 0]);
    assert.deepEqual([c.boxes[1].x, c.boxes[1].y, c.boxes[1].z], [0, 20, 0]);
    assert.equal(c.undoStack.length, 0);
    assert.equal(c.saved.length, 0);
});
