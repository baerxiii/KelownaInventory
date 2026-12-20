const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'lockergrid-2d.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
const appScript = scripts.find((match) => match[2].includes('function drawIsoScene()'));
assert.ok(appScript, '2D application script must exist');

function createScene() {
    const container = { clientWidth: 800, clientHeight: 600 };
    const ctx = new Proxy({
        createRadialGradient: () => ({ addColorStop() {} }),
        measureText: () => ({ width: 20 })
    }, {
        get(target, property) {
            return property in target ? target[property] : () => {};
        }
    });
    const scene = {
        window: { addEventListener() {} },
        document: { getElementById: (id) => id === 'canvas-container' ? container : null },
        console
    };
    vm.createContext(scene);
    vm.runInContext(appScript[2], scene);
    scene.ctx = ctx;
    scene.canvas = {};
    scene.boxes = [{ id: 'box', tagId: '1', partName: 'Test', x: 10, y: 5, z: 20, w: 17, d: 13, h: 11, color: '#307090' }];
    return scene;
}

function facePoints(scene, corners) {
    return corners.map(([x, z, y]) => {
        const point = scene.toScreen(x, z, y);
        return [point.x, point.y];
    });
}

test('isometric boxes draw the two camera-facing sides and top at every rotation', () => {
    const scene = createScene();
    const box = scene.boxes[0];
    const x0 = box.x, x1 = box.x + box.w;
    const z0 = box.z, z1 = box.z + box.d;
    const y0 = box.y, y1 = box.y + box.h;
    for (let quarter = 0; quarter < 4; quarter++) {
        scene.isoQuarter = quarter;
        const faces = [];
        scene.drawQuad = (points, fill) => {
            if ([scene.shadeHex(box.color, -18), scene.shadeHex(box.color, -6), scene.shadeHex(box.color, 16)].includes(fill)) {
                faces.push(Array.from(points, (point) => [point.x, point.y]));
            }
        };
        scene.drawIsoScene();

        const nearZ = quarter === 0 || quarter === 3 ? z1 : z0;
        const nearX = quarter === 0 || quarter === 1 ? x1 : x0;
        assert.deepEqual(faces, [
            facePoints(scene, [[x0, nearZ, y0], [x1, nearZ, y0], [x1, nearZ, y1], [x0, nearZ, y1]]),
            facePoints(scene, [[nearX, z0, y0], [nearX, z1, y0], [nearX, z1, y1], [nearX, z0, y1]]),
            facePoints(scene, [[x0, z0, y1], [x1, z0, y1], [x1, z1, y1], [x0, z1, y1]])
        ], `incorrect visible faces for rotation ${quarter}`);
    }
});

test('placement hit testing ignores the empty corners of an isometric bounding box', () => {
    const scene = createScene();
    scene.canvas.getBoundingClientRect = () => ({ left: 0, top: 0 });
    scene.drawIsoScene();
    const hitbox = scene.renderedBoxHitboxes[0];
    assert.equal(scene.hitTestBoxAt(hitbox.minX + 0.1, hitbox.minY + 0.1, null, true), null);
    const topCenter = scene.toScreen(18.5, 26.5, 16);
    assert.equal(scene.hitTestBoxAt(topCenter.x, topCenter.y, null, true).id, 'box');
});
