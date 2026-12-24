var identifierAutofillState = null;
var tapPlaceBoxId = null;
var tapPlacePointerId = null;
var dpadStepInches = 6;
var dpadAutoStack = false;
var dpadBoxIds = null;
var cloudBatchQueue = Promise.resolve();
var cloudBatchPending = 0;
var cloudBatchRevision = 0;
var cloudBatchFailed = false;

function queueCloudBatch(rows) {
    queueCloudInventoryWrite(function(client) {
        return client.from(INVENTORY_TABLE).upsert(rows);
    }, 'Cloud batch update error: ');
}

function queueCloudInventoryWrite(write, errorPrefix) {
    var client = supabaseClient;
    cloudBatchPending++;
    cloudBatchRevision++;
    cloudBatchQueue = cloudBatchQueue.then(function() {
        return write(client);
    }).then(function(res) {
        if (res.error) {
            cloudBatchFailed = true;
            showToast(errorPrefix + res.error.message, 'error');
        }
    }, function(err) {
        cloudBatchFailed = true;
        showToast(errorPrefix + err.message, 'error');
    }).then(function() {
        cloudBatchPending--;
        if (!cloudBatchPending) {
            if (!cloudBatchFailed) pullInventoryOnly();
            cloudBatchFailed = false;
        }
    });
}

function resetDpadControls() {
    dpadStepInches = 6;
    dpadAutoStack = false;
    if (typeof freeMoveAutoStack !== 'undefined') freeMoveAutoStack = false;
    document.getElementById('btn-step-size').textContent = 'Step: 6"';
    var stackButton = document.getElementById('btn-dpad-stack');
    stackButton.textContent = 'Auto-stack: Off';
    stackButton.setAttribute('aria-pressed', 'false');
    stackButton.disabled = !!dpadBoxIds;
    document.getElementById('btn-dpad-lift').disabled = !!dpadBoxIds;
    document.getElementById('dpad-status').textContent = 'Tap an arrow to move.';
}

function startDpadGroupMove() {
    var selected = boxes.filter(function(box) { return checkedBoxIds.indexOf(box.id) !== -1; });
    if (!selected.length) {
        showToast('Select boxes in the Locker Directory first.', 'warning');
        return;
    }
    if (tapPlaceBoxId) cancelTapPlace();
    if (isFreeMoveMode) stopFreeMoveState(false);
    if (isFloorPaintMode) setFloorPaintMode(false);
    if (isWallPaintMode) setWallPaintMode(false);
    dpadBoxIds = selected.map(function(box) { return box.id; });
    tappedBoxId = selected[0].id;
    selectedBoxId = selected[0].id;
    isFreeMoveMode = true;
    document.getElementById('box-action-sheet').classList.add('hidden');
    resetDpadControls();
    pushUndoState('Move ' + selected.length + ' selected boxes');
    updateFreeMoveBannerUI();
    document.getElementById('dpad-status').textContent = 'Selected boxes move and settle together.';
    showToast('Use the D-pad to move the selected boxes together.', 'info');
}

function toggleDpadStep() {
    dpadStepInches = dpadStepInches === 6 ? 1 : (dpadStepInches === 1 ? 3 : 6);
    document.getElementById('btn-step-size').textContent = 'Step: ' + dpadStepInches + '"';
}

function toggleDpadAutoStack() {
    dpadAutoStack = !dpadAutoStack;
    if (typeof freeMoveAutoStack !== 'undefined') freeMoveAutoStack = dpadAutoStack;
    var button = document.getElementById('btn-dpad-stack');
    button.textContent = 'Auto-stack: ' + (dpadAutoStack ? 'On' : 'Off');
    button.setAttribute('aria-pressed', String(dpadAutoStack));
    document.getElementById('dpad-status').textContent = dpadAutoStack
        ? 'Arrows can place the box on a supported stack.'
        : 'Arrows will not lift the box onto a stack.';
}

function saveDpadPosition(box, candidate) {
    if (!isValidPlacement(candidate, box.id) ||
        (candidate.y > 0 && tapPlacementSupportRatio(candidate, box.id) < 0.5)) {
        document.getElementById('dpad-status').textContent = 'Blocked: not enough room or support.';
        return;
    }
    if (box.x === candidate.x && box.y === candidate.y && box.z === candidate.z) {
        document.getElementById('dpad-status').textContent = 'Already at the limit or resting here.';
        return;
    }
    box.x = candidate.x;
    box.y = candidate.y;
    box.z = candidate.z;
    var settled = applyGravityToAllBoxes();
    if (settled.indexOf(box) === -1) settled.push(box);
    cloudUpsertManyBoxes(settled);
    updateFreeMoveBannerUI();
    if (typeof syncBoxesTo3D === 'function') syncBoxesTo3D();
    else drawIsoScene();
    renderInventoryList();
    updateStats();
    document.getElementById('dpad-status').textContent = 'Moved. Tap Undo to reverse the move.';
}

function nudgeDpadBox(dx, dz) {
    if (!isFreeMoveMode) return;
    if (dpadBoxIds) {
        moveDpadGroup(dx * dpadStepInches, dz * dpadStepInches);
        return;
    }
    var box = boxes.find(function(item) { return item.id === tappedBoxId; });
    if (!box) return;
    var x = Math.max(0, Math.min(LOCKER_SIZE - box.w, box.x + dx * dpadStepInches));
    var z = Math.max(0, Math.min(LOCKER_SIZE - box.d, box.z + dz * dpadStepInches));
    if (x === box.x && z === box.z) {
        document.getElementById('dpad-status').textContent = 'At the locker edge.';
        return;
    }
    var candidate = { x: x, y: box.y, z: z, w: box.w, d: box.d, h: box.h };
    if (!dpadAutoStack && !isValidPlacement(candidate, box.id)) {
        document.getElementById('dpad-status').textContent = 'Blocked by another box. Turn on Auto-stack to stack.';
        return;
    }
    candidate.y = computeRestingElevation(x, z, box.w, box.d, box.h, box.id,
        dpadAutoStack ? LOCKER_SIZE : box.y);
    saveDpadPosition(box, candidate);
}

function stackDpadBox() {
    if (!isFreeMoveMode || dpadBoxIds) return;
    var box = boxes.find(function(item) { return item.id === tappedBoxId; });
    if (!box) return;
    var y = computeRestingElevation(box.x, box.z, box.w, box.d, box.h, box.id, LOCKER_SIZE);
    if (y <= box.y) {
        document.getElementById('dpad-status').textContent = 'No supported stack above this position.';
        return;
    }
    saveDpadPosition(box, { x: box.x, y: y, z: box.z, w: box.w, d: box.d, h: box.h });
}

function dropDpadBox() {
    if (!isFreeMoveMode) return;
    if (dpadBoxIds) {
        moveDpadGroup(0, 0);
        return;
    }
    var box = boxes.find(function(item) { return item.id === tappedBoxId; });
    if (!box) return;
    var y = computeRestingElevation(box.x, box.z, box.w, box.d, box.h, box.id, Math.max(0, box.y - 1));
    saveDpadPosition(box, { x: box.x, y: y, z: box.z, w: box.w, d: box.d, h: box.h });
}

function moveDpadGroup(dx, dz) {
    var originals = boxes;
    var selected = originals.filter(function(box) { return dpadBoxIds.indexOf(box.id) !== -1; });
    var status = document.getElementById('dpad-status');
    if (selected.length !== dpadBoxIds.length) {
        status.textContent = 'Selection changed. Choose the boxes again.';
        return;
    }
    var others = originals.filter(function(box) { return dpadBoxIds.indexOf(box.id) === -1; });
    var candidates = selected.map(function(box) {
        return Object.assign({}, box, { x: box.x + dx, z: box.z + dz });
    });
    var blocked = candidates.some(function(box) {
        return box.x < 0 || box.z < 0 || box.x + box.w > LOCKER_SIZE || box.z + box.d > LOCKER_SIZE ||
            others.some(function(other) { return check3DOverlap(box, other); });
    });
    if (blocked) {
        status.textContent = 'Blocked by a box or locker edge.';
        return;
    }
    var drop = Infinity;
    candidates.forEach(function(box) {
        drop = Math.min(drop, box.y);
        others.forEach(function(other) {
            if (checkHorizontalOverlap(box, other) && other.y + other.h <= box.y) {
                drop = Math.min(drop, box.y - other.y - other.h);
            }
        });
    });
    candidates.forEach(function(box) { box.y -= drop; });
    if (!dx && !dz && drop === 0) {
        status.textContent = 'Selected boxes are already resting.';
        return;
    }
    var simulated = originals.map(function(box) {
        var moved = candidates.find(function(candidate) { return candidate.id === box.id; });
        return Object.assign({}, moved || box);
    });
    var valid = false;
    try {
        boxes = simulated;
        applyGravityToAllBoxes();
        valid = candidates.every(function(candidate) {
            var actual = boxes.find(function(box) { return box.id === candidate.id; });
            return actual && actual.x === candidate.x && actual.y === candidate.y && actual.z === candidate.z &&
                isValidPlacement(actual, actual.id) &&
                (actual.y === 0 || tapPlacementSupportRatio(actual, actual.id) >= 0.5);
        });
    } finally {
        boxes = originals;
    }
    if (!valid) {
        status.textContent = 'Cannot move together: a box would collide or lack support.';
        return;
    }
    var changed = [];
    originals.forEach(function(box) {
        var next = simulated.find(function(item) { return item.id === box.id; });
        if (box.x !== next.x || box.y !== next.y || box.z !== next.z) {
            box.x = next.x;
            box.y = next.y;
            box.z = next.z;
            changed.push(box);
        }
    });
    if (!changed.length) {
        status.textContent = 'Selected boxes are already resting.';
        return;
    }
    cloudUpsertManyBoxes(changed);
    updateFreeMoveBannerUI();
    if (typeof syncBoxesTo3D === 'function') syncBoxesTo3D();
    else drawIsoScene();
    renderInventoryList();
    updateStats();
    status.textContent = 'Moved together. Tap Undo to reverse the move.';
}

function startTapPlace() {
    var box = boxes.find(function(item) { return item.id === tappedBoxId; });
    if (!box) return;
    stopFreeMoveState(false);
    tapPlaceBoxId = box.id;
    document.getElementById('box-action-sheet').classList.add('hidden');
    document.getElementById('tap-place-label').textContent = 'Placing #' + (box.tagId || '00') + ': tap the floor or another box. Drag to navigate.';
    document.getElementById('tap-place-banner').classList.remove('hidden');
    showToast('Tap the floor or a box to place #' + box.tagId + '.', 'info');
}

function cancelTapPlace() {
    tapPlaceBoxId = null;
    tapPlacePointerId = null;
    document.getElementById('tap-place-banner').classList.add('hidden');
}

function tapPlacementSupportRatio(candidate, ignoreBoxId) {
    var supportedArea = 0;
    boxes.forEach(function(other) {
        if (other.id === ignoreBoxId || Math.abs(other.y + other.h - candidate.y) > 1) return;
        var overlapX = Math.max(0, Math.min(candidate.x + candidate.w, other.x + other.w) - Math.max(candidate.x, other.x));
        var overlapZ = Math.max(0, Math.min(candidate.z + candidate.d, other.z + other.d) - Math.max(candidate.z, other.z));
        supportedArea += overlapX * overlapZ;
    });
    return supportedArea / (candidate.w * candidate.d);
}

function commitTapPlacement(x, z, target) {
    var box = boxes.find(function(item) { return item.id === tapPlaceBoxId; });
    if (!box) {
        cancelTapPlace();
        showToast('This box is no longer available.', 'warning');
        return;
    }
    if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || x > LOCKER_SIZE || z < 0 || z > LOCKER_SIZE) {
        showToast('Tap a spot inside the locker.', 'warning');
        return;
    }
    var candidate = {
        x: Math.max(0, Math.min(LOCKER_SIZE - box.w, Math.round(x - box.w / 2))),
        z: Math.max(0, Math.min(LOCKER_SIZE - box.d, Math.round(z - box.d / 2))),
        y: target ? target.y + target.h : 0,
        w: box.w, d: box.d, h: box.h
    };
    if (!isValidPlacement(candidate, box.id) || (target && tapPlacementSupportRatio(candidate, box.id) < 0.5)) {
        showToast('Cannot place the box there: not enough room or support.', 'warning');
        return;
    }
    if (box.x !== candidate.x || box.y !== candidate.y || box.z !== candidate.z) {
        pushUndoState('Place Box #' + (box.tagId || '00'));
        box.x = candidate.x;
        box.y = candidate.y;
        box.z = candidate.z;
        var settled = applyGravityToAllBoxes();
        if (settled.indexOf(box) === -1) settled.push(box);
        cloudUpsertManyBoxes(settled);
        if (typeof syncBoxesTo3D === 'function') syncBoxesTo3D();
        else drawIsoScene();
        renderInventoryList();
        updateStats();
    }
    cancelTapPlace();
    showToast('Box #' + box.tagId + ' placed. Use Undo to reverse.', 'success');
}

function prepareIdentifierAutofill(tag) {
    if (identifierAutofillState && identifierAutofillState.tag !== tag) {
        var state = identifierAutofillState;
        ['new-name', 'new-desc', 'new-w', 'new-d', 'new-h', 'new-color'].forEach(function(id) {
            var input = document.getElementById(id);
            var isManual = id === 'new-name' ? manualPartNameOverride :
                id === 'new-desc' ? manualDescOverride : manualDimOverride;
            if (!isManual && input && state.after[id] !== undefined && input.value === state.after[id]) {
                if (id === 'new-color') selectColor(state.before[id]);
                else input.value = state.before[id];
            }
        });
        identifierAutofillState = null;
    }

    var matches = boxes.filter(function(box) {
        return normalizeTagKey(box.tagId) === tag && box.partName;
    });
    if (!matches.length) return { match: null, conflict: false };
    var names = new Set(matches.map(function(box) { return String(box.partName).trim().toUpperCase(); }));
    var descriptions = new Set(matches.map(function(box) { return String(box.partDescription || '').trim(); }).filter(Boolean));
    if (names.size > 1 || descriptions.size > 1) return { match: null, conflict: true };
    var box = matches[matches.length - 1];
    return {
        conflict: false,
        match: {
            partName: box.partName,
            desc: descriptions.size ? descriptions.values().next().value : '',
            w: box.w, d: box.d, h: box.h, color: box.color
        }
    };
}

function captureIdentifierFields() {
    var values = {};
    ['new-name', 'new-desc', 'new-w', 'new-d', 'new-h', 'new-color'].forEach(function(id) {
        values[id] = document.getElementById(id).value;
    });
    return values;
}

function addInventorySummarySheets(workbook, inventory, vendorForTag) {
    var groups = new Map();
    inventory.forEach(function(box) {
        var tag = String(box.tagId || '').trim().toUpperCase();
        var part = String(box.partName || '').trim();
        var description = String(box.partDescription || '').trim();
        var vendor = vendorForTag(tag);
        var digit = vendor ? String(vendor.digit) : '';
        var vendorName = vendor ? vendor.name : 'Unassigned';
        var key = JSON.stringify([digit, tag, part, description]);
        var row = groups.get(key);
        if (row) row.Count++;
        else groups.set(key, { Identifier: tag, 'Part Name': part, 'Part Description': description, Count: 1, Vendor: vendorName, digit: digit });
    });
    var rows = Array.from(groups.values()).sort(function(a, b) {
        return a.Identifier.localeCompare(b.Identifier, undefined, { numeric: true, sensitivity: 'base' }) ||
            a['Part Name'].localeCompare(b['Part Name']) ||
            a['Part Description'].localeCompare(b['Part Description']);
    });
    function sheet(data, includeVendor) {
        var headers = ['Identifier', 'Part Name', 'Part Description', 'Count'];
        if (includeVendor) headers.push('Vendor');
        var values = data.map(function(row) { return headers.map(function(header) { return row[header]; }); });
        var ws = XLSX.utils.aoa_to_sheet([headers].concat(values));
        ws['!cols'] = [{ wch: 16 }, { wch: 35 }, { wch: 60 }, { wch: 10 }].concat(includeVendor ? [{ wch: 25 }] : []);
        ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: values.length, c: headers.length - 1 } }) };
        return ws;
    }
    XLSX.utils.book_append_sheet(workbook, sheet(rows, true), 'Inventory Summary');
    var vendorGroups = new Map();
    rows.forEach(function(row) {
        if (!vendorGroups.has(row.digit)) vendorGroups.set(row.digit, { name: row.Vendor, rows: [] });
        vendorGroups.get(row.digit).rows.push(row);
    });
    Array.from(vendorGroups.keys()).sort().forEach(function(digit) {
        var group = vendorGroups.get(digit);
        var prefix = digit ? digit + ' - ' : '';
        var name = (prefix + group.name).replace(/[\\/*?:[\]\x00-\x1f]/g, ' ').trim().slice(0, 31).replace(/^'+|'+$/g, '').trim() || 'Unassigned';
        var base = name;
        var counter = 2;
        while (workbook.SheetNames.some(function(existing) { return existing.toLowerCase() === name.toLowerCase(); })) {
            var suffix = ' (' + counter++ + ')';
            name = base.slice(0, 31 - suffix.length) + suffix;
        }
        XLSX.utils.book_append_sheet(workbook, sheet(group.rows, false), name);
    });
}
