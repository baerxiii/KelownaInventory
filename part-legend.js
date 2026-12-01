function renderPartLegend() {
    var list = document.getElementById('part-legend-list');
    var query = document.getElementById('part-legend-search').value.trim().toLowerCase();
    var entries = new Map();

    boxes.forEach(function(box) {
        var tag = String(box.tagId || '00').trim();
        var name = String(box.partName || 'Unnamed part').trim();
        var key = JSON.stringify([tag.toLowerCase(), name.toLowerCase()]);
        var entry = entries.get(key);
        if (entry) {
            entry.count++;
        } else {
            entries.set(key, { tag: tag, name: name, count: 1 });
        }
    });

    var filtered = Array.from(entries.values()).filter(function(entry) {
        return entry.tag.toLowerCase().indexOf(query) !== -1 || entry.name.toLowerCase().indexOf(query) !== -1;
    }).sort(function(a, b) {
        return a.tag.localeCompare(b.tag, undefined, { numeric: true, sensitivity: 'base' }) ||
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });

    list.replaceChildren();
    if (!filtered.length) {
        var empty = document.createElement('p');
        empty.className = 'text-center py-8 text-xs text-slate-400';
        empty.textContent = entries.size ? 'No parts match your search.' : 'No boxes in the locker yet.';
        list.appendChild(empty);
        return;
    }

    filtered.forEach(function(entry) {
        var row = document.createElement('div');
        row.className = 'flex items-center gap-3 p-2 rounded-lg bg-slate-950 border border-slate-800 text-xs';
        var tag = document.createElement('span');
        tag.className = 'font-mono font-bold text-amber-300 shrink-0';
        tag.textContent = '#' + entry.tag;
        var name = document.createElement('span');
        name.className = 'text-white flex-1 break-words min-w-0';
        name.textContent = entry.name;
        var count = document.createElement('span');
        count.className = 'text-slate-400 shrink-0';
        count.textContent = entry.count + (entry.count === 1 ? ' box' : ' boxes');
        row.append(tag, name, count);
        list.appendChild(row);
    });
}
