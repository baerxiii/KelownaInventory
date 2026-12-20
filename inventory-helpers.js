var identifierAutofillState = null;
var tapPlaceBoxId = null;
var tapPlacePointerId = null;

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
