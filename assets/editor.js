/*
 * JEDI galaxy map – editor. Runs only on your own computer: nothing here can
 * change the live site. Edit, then "Export galaxy-data.js" and upload that file.
 */
(function () {
  'use strict';
  var esc = Galaxy.esc, DRAFT_KEY = 'gx-editor-draft-v1', SHEET_KEY = 'gx-editor-sheet-url';
  var data = window.GALAXY_DATA;
  var body = document.getElementById('body'), statusEl = document.getElementById('status');
  var mapEl = document.getElementById('map');
  var state = { tab: 'planet', mode: 'select', planet: null, territory: null, shape: null, label: null, route: null, editingShape: null };
  var dirty = false, saveTimer = 0;

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'; }
  function uid(prefix) { return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
  function splitList(s) { return String(s || '').split(/[;\n]/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function today() { return new Date().toISOString().slice(0, 10); }

  /* ---------------- draft autosave ---------------- */
  try {
    var draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null');
    if (draft && draft.data && JSON.stringify(draft.data) !== JSON.stringify(data) &&
        confirm('You have unsaved editor changes from ' + new Date(draft.savedAt).toLocaleString() +
                '.\n\nOK = restore them\nCancel = discard them and start from galaxy-data.js')) {
      data = draft.data;
      dirty = true;
    } else localStorage.removeItem(DRAFT_KEY);
  } catch (e) { /* ignore broken draft */ }

  function changed(full) {
    dirty = true;
    data.updated = today();
    if (full) { gx.refresh(); applyLayerModes(); } else gx.planetLayer.redraw();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ savedAt: Date.now(), data: data })); } catch (e) { }
    }, 400);
    showStatus();
  }
  function showStatus() {
    statusEl.textContent = dirty ? 'Unsaved changes (draft kept in this browser) – export when done' : 'No changes since load';
    statusEl.classList.toggle('dirty', dirty);
  }
  window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------------- map ---------------- */
  var gx = Galaxy.create(mapEl, data, {
    editor: true,
    onPlanetSelect: function (p) { state.planet = p; switchTab('planet'); },
    onTerritoryClick: function (t, sh) {
      if (state.mode === 'select' && !state.editingZone && !state.editingShape) { state.territory = t; state.shape = sh; switchTab('territories'); }
    },
    onLabelClick: function (l) { state.label = l; switchTab('labels'); },
    onLabelMoved: function (l, x, y) { l.x = x; l.y = y; state.label = l; changed(false); if (state.tab === 'labels') render(); },
    onMapClick: function (e) {
      if (state.mode === 'addPlanet') { addPlanetAt(e.latlng); return false; }
      if (state.mode === 'addLabel') { addLabelAt(e.latlng); return false; }
      if (state.mode === 'move' || state.mode === 'moveTerr') return false;
    }
  });
  var map = gx.map;
  mapEl.classList.add('ed-map');

  /* drag planets in Move mode */
  map.on('mousedown', function (e) {
    if (state.mode !== 'move') return;
    var p = gx.planetLayer.hitTest(e.containerPoint);
    if (!p) return;
    gx.dragging = p; map.dragging.disable();
    gx.selected = p; state.planet = p;
  });
  map.on('mousemove', function (e) {
    if (!gx.dragging) return;
    var p = gx.dragging;
    p.x = +e.latlng.lng.toFixed(3); p.y = +e.latlng.lat.toFixed(3);
    p.grid = Galaxy.gridOf(p.x, p.y);
    gx.planetLayer.redraw();
  });
  map.on('mouseup', function () {
    if (!gx.dragging) return;
    gx.dragging = null; map.dragging.enable();
    changed(true); switchTab('planet');
  });

  function terrCoords(layer) {
    return layer.getLatLngs()[0].map(function (c) { return [+c.lat.toFixed(3), +c.lng.toFixed(3)]; });
  }
  /* "Move territories": every territory shape can be dragged as a whole. */
  function applyLayerModes() {
    var on = state.mode === 'moveTerr';
    Object.keys(gx.territoryLayers).forEach(function (id) {
      var layer = gx.territoryLayers[id];
      if (!layer.pm) return;
      if (on) {
        layer.pm.enableLayerDrag();
        layer.off('pm:dragend').on('pm:dragend', function () {
          layer.gxShape.coords = terrCoords(layer);
          state.territory = layer.gxTerritory; state.shape = layer.gxShape;
          changed(true);
          if (state.tab === 'territories') render();
        });
      } else if (layer.pm.layerDragEnabled && layer.pm.layerDragEnabled()) layer.pm.disableLayerDrag();
    });
    // the glow is redrawn after each drop; hide it while shapes are being dragged
    if (on) map.removeLayer(gx.layers.glow); else if (!state.editingZone) map.addLayer(gx.layers.glow);
  }
  function setMode(m) {
    if (state.editingShape) stopShapeEdit(true);
    if (state.editingZone) stopZoneEdit(true);
    state.mode = m;
    [].forEach.call(document.querySelectorAll('.ed-modes button'), function (b) { b.classList.toggle('on', b.dataset.mode === m); });
    mapEl.className = mapEl.className.replace(/\bmode-\S+/g, '') + ' mode-' + m;
    applyLayerModes();
  }
  document.querySelector('.ed-modes').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (b) setMode(b.dataset.mode);
  });

  function addPlanetAt(latlng) {
    var name = (prompt('New planet name:') || '').trim();
    if (!name) return;
    if (gx.planetByName[name.toLowerCase()]) { alert('A planet called "' + name + '" already exists.'); return; }
    var x = +latlng.lng.toFixed(3), y = +latlng.lat.toFixed(3);
    var p = { name: name, grid: Galaxy.gridOf(x, y), tier: 3, faction: '', government: '', population: '', atmosphere: '', climate: '', gravity: '',
      terrain: [], settlements: [], pointsOfInterest: [], region: '', links: [], timeline: [], notes: '', x: x, y: y };
    data.planets.push(p);
    changed(true);
    setMode('select');
    gx.selectPlanet(gx.planetByName[name.toLowerCase()]);
  }
  function addLabelAt(latlng) {
    var text = (prompt('Label text (e.g. Gordian Reach):') || '').trim();
    if (!text) return;
    var l = { id: uid('l'), text: text, x: +latlng.lng.toFixed(3), y: +latlng.lat.toFixed(3), size: 0.5, rotate: 0, minZoom: -1, maxZoom: 3 };
    data.labels.push(l);
    state.label = l; changed(true); setMode('select'); switchTab('labels');
  }

  /* ---------------- tabs ---------------- */
  function switchTab(t) {
    state.tab = t;
    [].forEach.call(document.querySelectorAll('.ed-tabs button'), function (b) { b.classList.toggle('on', b.dataset.tab === t); });
    render();
  }
  document.querySelector('.ed-tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (b) switchTab(b.dataset.tab);
  });
  function render() {
    // drop the previous tab's form binding on the sidebar itself (the planet form binds there)
    if (body._gxBind) { body.removeEventListener('input', body._gxBind); body._gxBind = null; }
    ({ planet: renderPlanet, territories: renderTerritories, zones: renderZones, labels: renderLabels, routes: renderRoutes, io: renderIO })[state.tab]();
  }

  /* small form helpers: inputs carry data-k="field" and are bound to an object */
  function field(label, k, val, type, extra) {
    return '<label class="f"><span>' + esc(label) + '</span>' +
      (type === 'textarea' ? '<textarea data-k="' + k + '"' + (extra || '') + '>' + esc(val) + '</textarea>'
        : '<input type="' + (type || 'text') + '" data-k="' + k + '" value="' + esc(val) + '"' + (extra || '') + '>') + '</label>';
  }
  function select(label, k, val, options) {
    return '<label class="f"><span>' + esc(label) + '</span><select data-k="' + k + '">' + options.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(val) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select></label>';
  }
  function factionOptions(none) {
    return [['', none || '— Unaligned —']].concat(data.territories.map(function (t) {
      return [t.id, t.name + (t.kind === 'contested' ? ' (contested)' : '')];
    }), [['__new', '+ New faction…']]);
  }
  var PALETTE = ['#e0a33a', '#3ab0e0', '#e05a9a', '#8fd14f', '#a77be8', '#e8734a', '#4ad1c0', '#d14f4f', '#c9c95a', '#6d8ee8'];
  function createFaction(name) {
    name = (name == null ? prompt('New faction name:') || '' : name).trim();
    if (!name) return null;
    return createTerritory(name, 'faction');
  }
  function createTerritory(name, kind) {
    var existing = data.territories.filter(function (f) { return f.name.toLowerCase() === name.toLowerCase(); })[0];
    if (existing) return existing;
    var id = slug(name); while (gx.factionById[id]) id += '-2';
    var nf = { id: id, name: name, kind: kind, color: PALETTE[data.territories.length % PALETTE.length], capital: '', government: '',
      description: '', link: '', shapes: [] };
    if (kind === 'contested') nf.between = ['', ''];
    data.territories.push(nf); gx.factionById[id] = nf;
    return nf;
  }
  /* Binds a form to an object. Only one binding per element: a previous one is removed,
     otherwise an old form (e.g. the last planet opened) keeps receiving another tab's input. */
  function bind(root, obj, onChange) {
    if (root._gxBind) root.removeEventListener('input', root._gxBind);
    root.addEventListener('input', root._gxBind = function (e) {
      var k = e.target.dataset && e.target.dataset.k; if (!k) return;
      var v = e.target.value;
      if (e.target.type === 'number' || e.target.type === 'range') v = v === '' ? null : +v;
      if (e.target.type === 'checkbox') v = e.target.checked;
      if (v === '__new') {
        var nf = createFaction();
        if (!nf) { e.target.value = obj[k] || ''; return; }
        v = nf.id;
        obj[k] = v; onChange(k, v); render(); return;
      }
      if (/^(terrain|settlements|pointsOfInterest)$/.test(k)) v = splitList(v);
      obj[k] = v;
      onChange(k, v);
    });
  }

  /* ---------------- Planet tab ---------------- */
  function renderPlanet() {
    var p = state.planet;
    if (!p || data.planets.indexOf(p) < 0) {
      body.innerHTML = '<h3>Planet</h3><p class="hint">Click a planet on the map, or search for one with the box at the top of the map.</p>' +
        '<p class="hint"><b>Move planets</b>: drag dots to exact positions. <b>Add planet</b>: click an empty spot.</p>' +
        '<p class="hint">Planets appear by tier as you zoom in: tier 1 from far out, tier 2 at mid zoom, tier 3 only close up.</p>';
      return;
    }
    var h = '<h3>Planet</h3>' +
      field('Name', 'name', p.name) +
      '<div class="row">' + field('Grid square', 'grid', p.grid) +
      select('Tier (when it appears)', 'tier', p.tier, [[1, '1 – major, far zoom'], [2, '2 – mid zoom'], [3, '3 – close zoom']]) + '</div>' +
      select('Faction', 'faction', p.faction, factionOptions()) +
      field('Region', 'region', p.region) +
      field('Government type', 'government', p.government) +
      field('Population', 'population', p.population) +
      '<div class="row">' + field('Atmosphere', 'atmosphere', p.atmosphere) + field('Climate', 'climate', p.climate) + '</div>' +
      field('Gravity', 'gravity', p.gravity) +
      field('Primary terrain (separate with ;)', 'terrain', (p.terrain || []).join('; ')) +
      field('Major settlements (separate with ;)', 'settlements', (p.settlements || []).join('; ')) +
      field('Points of interest (one per line)', 'pointsOfInterest', (p.pointsOfInterest || []).join('\n'), 'textarea') +
      '<h3>Recent timeline</h3><p class="hint">Newest first. Shown in the planet panel on the live map.</p><div id="tl"></div>' +
      '<div class="btns"><button class="b" id="tlAdd">+ Add timeline entry</button></div>' +
      '<h3>Links</h3><p class="hint">One per line: <code>Label | https://…</code></p>' +
      '<textarea id="links">' + esc((p.links || []).map(function (l) { return (l.label ? l.label + ' | ' : '') + l.url; }).join('\n')) + '</textarea>' +
      '<h3>Editor notes</h3><p class="hint">Never shown on the live map.</p>' + field('', 'notes', p.notes, 'textarea') +
      '<div class="btns" style="margin-top:16px"><button class="b" id="zoomTo">Zoom to planet</button><button class="b danger" id="del">Delete planet</button></div>';
    body.innerHTML = h;
    var nameInput = body.querySelector('[data-k=name]');
    bind(body, p, function (k, v) {
      if (k === 'name') {
        var n = String(v).trim(), other = gx.planetByName[n.toLowerCase()];
        nameInput.style.borderColor = (!n || (other && other !== p)) ? '#c0392b' : '';
        if (!n || (other && other !== p)) return;
        p.name = n; changed(true); return;
      }
      if (k === 'tier') p.tier = +v;
      if (k === 'grid') {
        var g = String(v).trim().toUpperCase().replace(/^([A-X])\s*-?\s*(\d+)$/, '$1-$2');
        var c = Galaxy.cellPos(g, p.name);
        if (c && g !== Galaxy.gridOf(p.x, p.y)) { p.grid = g; p.x = c.x; p.y = c.y; changed(true); }
        return;
      }
      changed(k === 'faction' || k === 'tier');
    });
    renderTimeline(p);
    body.querySelector('#tlAdd').onclick = function () {
      p.timeline = p.timeline || [];
      p.timeline.unshift({ date: '', text: '', link: '' });
      changed(false); renderTimeline(p);
      body.querySelector('#tl input').focus();
    };
    body.querySelector('#links').addEventListener('input', function (e) {
      p.links = e.target.value.split('\n').map(function (line) {
        var parts = line.split('|'), url = parts.pop().trim(), label = parts.join('|').trim();
        return url ? { label: label, url: url } : null;
      }).filter(Boolean);
      changed(false);
    });
    body.querySelector('#zoomTo').onclick = function () { gx.selectPlanet(p, true); };
    body.querySelector('#del').onclick = function () {
      if (!confirm('Delete ' + p.name + ' from the map? (You can still discard all changes by reloading galaxy-data.js.)')) return;
      data.planets.splice(data.planets.indexOf(p), 1);
      state.planet = null; gx.selected = null; changed(true); render();
    };
  }
  function renderTimeline(p) {
    var box = body.querySelector('#tl'), tl = p.timeline || [];
    box.innerHTML = tl.length ? tl.map(function (e, i) {
      return '<div class="tl" data-i="' + i + '"><div class="row">' +
        '<input type="text" data-t="date" placeholder="Date, e.g. 466.03 ABY" value="' + esc(e.date) + '">' +
        '<input type="url" data-t="link" placeholder="Link (optional)" value="' + esc(e.link) + '"></div>' +
        '<textarea data-t="text" placeholder="What happened">' + esc(e.text) + '</textarea>' +
        '<div class="tl-tools"><button class="b" data-a="up" title="Move up">↑</button><button class="b" data-a="down" title="Move down">↓</button>' +
        '<button class="b danger" data-a="del">Remove</button></div></div>';
    }).join('') : '<p class="empty">No entries yet.</p>';
    box.oninput = function (ev) {
      var t = ev.target.dataset.t, i = +ev.target.closest('.tl').dataset.i;
      if (t) { tl[i][t] = ev.target.value; changed(false); }
    };
    box.onclick = function (ev) {
      var a = ev.target.dataset.a; if (!a) return;
      var i = +ev.target.closest('.tl').dataset.i;
      if (a === 'del') tl.splice(i, 1);
      if (a === 'up' && i > 0) tl.splice(i - 1, 0, tl.splice(i, 1)[0]);
      if (a === 'down' && i < tl.length - 1) tl.splice(i + 1, 0, tl.splice(i, 1)[0]);
      changed(false); renderTimeline(p);
    };
  }

  /* ---------------- Territories tab: factions and contested areas, each with its shapes ---------------- */
  function stopShapeEdit(save) {
    var ed = state.editingShape; if (!ed) return;
    var layer = gx.territoryLayers[ed.sh.id];
    if (layer && layer.pm) {
      if (save) ed.sh.coords = terrCoords(layer);
      layer.pm.disable();
    }
    state.editingShape = null;
    changed(true);
  }
  function kindLabel(t) { return t.kind === 'contested' ? 'Contested' : 'Faction'; }
  function renderTerritories() {
    var h = '<h3>Territories</h3><p class="hint">Each entry is a <b>faction</b> or a <b>contested area</b>, and owns one or more shapes on the map. ' +
      'Select one, then use <b>+ Draw shape</b> to give it space. To move whole shapes, choose <b>Move territories</b> above the map.</p>' +
      '<div class="btns"><button class="primary" id="newF">+ New faction</button><button class="primary" id="newC">+ New contested area</button></div>' +
      appearanceCard() + '<div class="list" id="tlist">' +
      data.territories.map(function (t, i) {
        var n = (t.shapes || []).length;
        return '<div class="item' + (state.territory === t ? ' sel' : '') + '" data-i="' + i + '">' + gx.swatch(t).replace('gx-swatch', 'gx-swatch sw') +
          esc(t.name) + '<small>' + kindLabel(t) + ' · ' + n + ' shape' + (n === 1 ? '' : 's') + '</small></div>';
      }).join('') + '</div>';
    var t = state.territory;
    if (t && data.territories.indexOf(t) >= 0) {
      var contested = t.kind === 'contested', ed = state.editingShape;
      var others = [['', '— none —']].concat(data.territories.filter(function (o) { return o !== t && o.kind !== 'contested'; }).map(function (o) { return [o.id, o.name]; }));
      var b = t.between || ['', ''];
      h += '<div class="card" id="tcard"><div id="tmain">' + field('Name', 'name', t.name) +
        '<div class="row">' + select('Type', 'kind', t.kind || 'faction', [['faction', 'Faction'], ['contested', 'Contested area']]) +
        '<label class="f" style="flex:0 0 auto"><span>Colour</span><input type="color" data-k="color" value="' + esc(gx.safeColor(t.color)) + '"></label></div>' +
        (contested ? '<div class="row">' + select('Between', 'b0', b[0] || '', others) + select('and', 'b1', b[1] || '', others) + '</div>' +
          '<p class="hint" style="margin-top:-4px">The stripes use these two factions\' colours.</p>' : '') +
        '<label style="display:flex;gap:6px;align-items:center;margin:0 0 10px"><input type="checkbox" data-k="showLabel"' +
          ((t.showLabel != null ? t.showLabel : !contested) ? ' checked' : '') + '> Show the name on the map when zoomed out</label>' +
        (contested ? '' : '<div class="row">' + field('Capital', 'capital', t.capital || '') + field('Government', 'government', t.government || '') + '</div>') +
        field('Description (shown when clicked)', 'description', t.description || '', 'textarea') +
        field('Link (optional)', 'link', t.link || '', 'url') +
        '<div class="row">' + field('Fill opacity (blank = default)', 'fillOpacity', t.fillOpacity == null ? '' : t.fillOpacity, 'number', ' step="0.02" min="0" max="1"') +
        field('Glow strength (blank = default)', 'glowOpacity', t.glowOpacity == null ? '' : t.glowOpacity, 'number', ' step="0.05" min="0" max="1"') + '</div></div>' +
        '<h3>Shapes</h3><div id="shapes">' + ((t.shapes || []).length ? t.shapes.map(function (sh, i) {
          var editing = ed && ed.sh === sh;
          return '<div class="tl' + (state.shape === sh ? ' sel' : '') + '" data-s="' + i + '" style="' + (state.shape === sh ? 'border-color:var(--gx-accent)' : '') + '">' +
            '<div class="row" style="align-items:center"><b style="flex:0 0 auto">Shape ' + (i + 1) + '</b>' +
            (contested ? '<span style="color:var(--gx-ink-dim);font-size:12px">Contested</span>'
              : '<select data-sa="style">' + [['controlled', 'Controlled'], ['influence', 'Sphere of influence']].map(function (o) {
                  return '<option value="' + o[0] + '"' + ((sh.style || 'controlled') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
                }).join('') + '</select>') + '</div>' +
            '<div class="tl-tools" style="margin-top:6px">' + (editing
              ? '<button class="primary" data-sa="done">Finish editing</button><button class="b" data-sa="cancel">Cancel</button>'
              : '<button class="b" data-sa="edit">Edit points</button><button class="b" data-sa="zoom">Zoom to</button><button class="b danger" data-sa="del">Delete</button>') +
            '</div>' + (editing ? '<p class="hint">Drag the white points to reshape. Drag a midpoint to add a point; right-click a point to remove it.</p>' : '') + '</div>';
        }).join('') : '<p class="empty">No shapes yet – this territory is not on the map.</p>') + '</div>' +
        '<div class="btns"><button class="primary" id="drawS">+ Draw shape for ' + esc(t.name) + '</button></div>' +
        '<div class="btns" style="margin-top:14px"><button class="b" id="zoomT">Zoom to territory</button><button class="b danger" id="delT">Delete territory</button></div></div>';
    }
    body.innerHTML = h;
    bindAppearance();
    var q = function (sel) { return body.querySelector(sel); };
    q('#tlist').onclick = function (e) {
      var it = e.target.closest('.item'); if (!it) return;
      if (state.editingShape) stopShapeEdit(true);
      state.territory = data.territories[+it.dataset.i]; state.shape = null; renderTerritories();
    };
    function newT(kind) {
      var name = (prompt(kind === 'contested' ? 'Name of the contested area (e.g. Thanium frontline):' : 'New faction name:') || '').trim();
      if (!name) return;
      var nt = createTerritory(name, kind);
      state.territory = nt; state.shape = null; changed(true); renderTerritories();
    }
    q('#newF').onclick = function () { newT('faction'); };
    q('#newC').onclick = function () { newT('contested'); };
    if (!t || data.territories.indexOf(t) < 0) return;

    bind(q('#tmain'), t, function (k, v) {
      if (state.editingShape) stopShapeEdit(true);
      if (k === 'b0' || k === 'b1') { t.between = [t.b0 != null ? t.b0 : (t.between || [])[0] || '', t.b1 != null ? t.b1 : (t.between || [])[1] || '']; delete t.b0; delete t.b1; }
      if (k === 'kind' && v === 'contested' && !t.between) t.between = ['', ''];
      changed(true);
      if (k === 'name') { var sel = q('#tlist .item.sel'); if (sel) sel.childNodes[1].textContent = v; q('#drawS').textContent = '+ Draw shape for ' + v; }
      else if (k !== 'description' && k !== 'link' && k !== 'capital' && k !== 'government') renderTerritories();
    });
    q('#shapes').addEventListener('change', function (e) {
      if (e.target.dataset.sa !== 'style') return;
      var sh = t.shapes[+e.target.closest('[data-s]').dataset.s];
      sh.style = e.target.value; state.shape = sh; changed(true);
    });
    q('#shapes').onclick = function (e) {
      var a = e.target.dataset.sa; if (!a || a === 'style') return;
      var sh = t.shapes[+e.target.closest('[data-s]').dataset.s], layer = gx.territoryLayers[sh.id];
      state.shape = sh;
      if (a === 'edit') {
        if (state.editingShape) stopShapeEdit(true);
        setMode('select');
        layer = gx.territoryLayers[sh.id]; if (!layer) return;
        state.editingShape = { t: t, sh: sh };
        layer.pm.enable({ allowSelfIntersection: false, snappable: false });
      }
      if (a === 'done') stopShapeEdit(true);
      if (a === 'cancel') stopShapeEdit(false);
      if (a === 'zoom' && layer) map.flyToBounds(layer.getBounds(), { padding: [40, 40] });
      if (a === 'del') {
        if (!confirm('Delete shape ' + (t.shapes.indexOf(sh) + 1) + ' of ' + t.name + '?')) return;
        t.shapes.splice(t.shapes.indexOf(sh), 1); state.shape = null; changed(true);
      }
      renderTerritories();
    };
    q('#drawS').onclick = function () {
      if (state.editingShape) stopShapeEdit(true);
      setMode('select');
      state.drawing = 'territory';
      map.pm.enableDraw('Polygon', { snappable: false, allowSelfIntersection: false, templineStyle: { color: '#7fb2ff' }, hintlineStyle: { color: '#7fb2ff', dashArray: '5 5' } });
      q('#drawS').textContent = 'Click points on the map; click the first point to finish…';
    };
    q('#zoomT').onclick = function () { gx.openFaction(t); };
    q('#delT').onclick = function () {
      var worlds = data.planets.filter(function (p) { return p.faction === t.id; }).length;
      if (!confirm('Delete ' + t.name + ' and its ' + (t.shapes || []).length + ' shape(s)?' + (worlds ? '\n' + worlds + ' worlds will become unaligned.' : ''))) return;
      if (state.editingShape) stopShapeEdit(false);
      data.planets.forEach(function (p) { if (p.faction === t.id) p.faction = ''; });
      data.territories.forEach(function (o) { if (o.between) o.between = o.between.map(function (id) { return id === t.id ? '' : id; }); });
      data.territories.splice(data.territories.indexOf(t), 1);
      state.territory = null; state.shape = null; changed(true); renderTerritories();
    };
  }
  map.on('pm:create', function (e) {
    if (state.drawing === 'zone') { createZoneFromLayer(e); return; }
    state.drawing = null;
    var coords = e.layer.getLatLngs()[0].map(function (c) { return [+c.lat.toFixed(3), +c.lng.toFixed(3)]; });
    map.removeLayer(e.layer);
    var t = state.territory && data.territories.indexOf(state.territory) >= 0 ? state.territory : createTerritory(prompt('This shape belongs to which new faction?') || 'New faction', 'faction');
    var sh = { id: uid('s'), coords: coords, style: 'controlled' };
    t.shapes = t.shapes || []; t.shapes.push(sh);
    state.territory = t; state.shape = sh; changed(true); switchTab('territories');
  });

  function slider(label, k, val, min, max, step) {
    return '<label class="f"><span>' + esc(label) + ': <b data-out="' + k + '">' + val + '</b></span>' +
      '<input type="range" data-k="' + k + '" min="' + min + '" max="' + max + '" step="' + step + '" value="' + esc(val) + '" style="width:100%"></label>';
  }
  function appearanceCard() {
    var s = L.extend({}, gx.TERR_DEFAULTS, (data.settings && data.settings.territory) || {});
    return '<details class="card" id="look"' + (state.lookOpen ? ' open' : '') + '><summary style="cursor:pointer"><b>Appearance of all territories</b></summary><div style="margin-top:10px">' +
      slider('Fill opacity', 'fillOpacity', s.fillOpacity, 0, 0.6, 0.01) +
      slider('Border opacity', 'borderOpacity', s.borderOpacity, 0, 1, 0.05) +
      slider('Glow width (px)', 'glowWidth', s.glowWidth, 0, 40, 1) +
      slider('Glow strength', 'glowOpacity', s.glowOpacity, 0, 1, 0.05) +
      slider('Glow softness (px)', 'glowBlur', s.glowBlur, 0, 20, 1) +
      '<div class="btns"><button class="b" id="lookReset">Reset to defaults</button></div></div></details>';
  }
  function bindAppearance() {
    var card = body.querySelector('#look'); if (!card) return;
    data.settings = data.settings || {};
    data.settings.territory = L.extend({}, gx.TERR_DEFAULTS, data.settings.territory || {});
    card.addEventListener('toggle', function () { state.lookOpen = card.open; });
    bind(card, data.settings.territory, function (k, v) {
      var o = card.querySelector('[data-out=' + k + ']'); if (o) o.textContent = v;
      changed(true);
    });
    card.querySelector('#lookReset').onclick = function () { data.settings.territory = L.extend({}, gx.TERR_DEFAULTS); changed(true); render(); };
  }

  /* ---------------- Regions (background zones) tab ---------------- */
  function zoneLayerData(layer, z) {
    if (z.shape === 'circle') {
      var c = layer.getLatLng(); z.center = [+c.lat.toFixed(3), +c.lng.toFixed(3)]; z.radius = +layer.getRadius().toFixed(3);
    } else z.coords = terrCoords(layer);
  }
  function hideForZoneEdit(on) {
    [gx.layers.territories, gx.layers.glow].forEach(function (l) { if (on) map.removeLayer(l); else map.addLayer(l); });
  }
  function stopZoneEdit(save) {
    var ed = state.editingZone; if (!ed) return;
    var layer = gx.zoneLayers[ed.z.id];
    if (layer && layer.pm) {
      if (save) zoneLayerData(layer, ed.z);
      if (ed.how === 'move') layer.pm.disableLayerDrag(); else layer.pm.disable();
    }
    state.editingZone = null; hideForZoneEdit(false);
    changed(true);
  }
  function createZoneFromLayer(e) {
    state.drawing = null;
    var z = { id: uid('z'), name: 'New region', color: '#8fb4ff', fillOpacity: 0.08, borderOpacity: 0.3, dashed: false, soft: 0 };
    if (e.shape === 'Circle') { z.shape = 'circle'; var c = e.layer.getLatLng(); z.center = [+c.lat.toFixed(3), +c.lng.toFixed(3)]; z.radius = +e.layer.getRadius().toFixed(3); }
    else { z.shape = 'polygon'; z.coords = terrCoords(e.layer); }
    map.removeLayer(e.layer);
    data.zones.push(z); state.zone = z; changed(true); switchTab('zones');
  }
  function renderZones() {
    data.zones = data.zones || [];
    var h = '<h3>Galaxy regions</h3><p class="hint">See-through background shapes for areas of space (Deep Core, Mid Rim…). They sit beneath everything else ' +
      'and cannot be clicked on the live map. The list is in drawing order: the top of the list is drawn first, underneath the others. ' +
      'Put the name on the map with the Labels tab.</p>' +
      '<div class="btns"><button class="primary" id="zc">+ Circle</button><button class="primary" id="zp">+ Freeform shape</button></div><div class="list">' +
      data.zones.map(function (z, i) {
        return '<div class="item' + (state.zone === z ? ' sel' : '') + '" data-i="' + i + '"><span class="sw" style="background:' + esc(gx.safeColor(z.color)) + '"></span>' +
          esc(z.name || '(unnamed)') + '<small>' + (z.shape === 'circle' ? 'circle' : 'shape') + '</small></div>';
      }).join('') + (data.zones.length ? '' : '<p class="empty">No regions yet.</p>') + '</div>';
    var z = state.zone, ed = state.editingZone;
    if (z && data.zones.indexOf(z) >= 0) {
      h += '<div class="card" id="zcard">' + field('Name (editor only)', 'name', z.name || '') +
        '<label class="f"><span>Colour</span><input type="color" data-k="color" value="' + esc(gx.safeColor(z.color)) + '"></label>' +
        slider('Fill opacity', 'fillOpacity', z.fillOpacity == null ? 0.08 : z.fillOpacity, 0, 0.6, 0.01) +
        slider('Border opacity', 'borderOpacity', z.borderOpacity == null ? 0.3 : z.borderOpacity, 0, 1, 0.05) +
        slider('Soft edge (px)', 'soft', z.soft || 0, 0, 40, 1) +
        '<label style="display:flex;gap:6px;align-items:center;margin:0 0 10px"><input type="checkbox" data-k="dashed"' + (z.dashed ? ' checked' : '') + '> Dashed border</label>' +
        '<div class="btns">' + (ed && ed.z === z
          ? '<button class="primary" id="zDone">Finish</button><button class="b" id="zCancel">Cancel</button>'
          : '<button class="b" id="zEdit">Edit shape</button><button class="b" id="zMove">Move</button>' +
            '<button class="b" id="zUp" title="Draw earlier (further underneath)">↑</button><button class="b" id="zDown" title="Draw later (on top)">↓</button>' +
            '<button class="b danger" id="zDel">Delete</button>') + '</div>' +
        (ed && ed.z === z ? '<p class="hint">' + (ed.how === 'move' ? 'Drag the shape to move it.' :
          (z.shape === 'circle' ? 'Drag the point on the edge to resize; drag the centre point to move.' : 'Drag the points to reshape; right-click a point to remove it.')) +
          ' Territories are hidden while you do this.</p>' : '') + '</div>';
    }
    body.innerHTML = h;
    var q = function (s) { return body.querySelector(s); };
    function draw(kind) {
      if (state.editingZone) stopZoneEdit(true);
      setMode('select'); state.drawing = 'zone';
      map.pm.enableDraw(kind, { snappable: false, templineStyle: { color: '#8fb4ff' }, hintlineStyle: { color: '#8fb4ff', dashArray: '5 5' } });
      q(kind === 'Circle' ? '#zc' : '#zp').textContent = kind === 'Circle' ? 'Click the centre, then click the edge…' : 'Click points; click the first point to finish…';
    }
    q('#zc').onclick = function () { draw('Circle'); };
    q('#zp').onclick = function () { draw('Polygon'); };
    q('.list').onclick = function (e) {
      var it = e.target.closest('.item'); if (!it) return;
      if (state.editingZone) stopZoneEdit(true);
      state.zone = data.zones[+it.dataset.i]; renderZones();
    };
    var card = q('#zcard'); if (!card) return;
    bind(card, z, function (k, v) {
      var o = card.querySelector('[data-out=' + k + ']'); if (o) o.textContent = v;
      if (state.editingZone) return;          // applied when the edit finishes
      changed(true);
      if (k === 'name') q('.item.sel').firstChild.nextSibling.textContent = v;
    });
    function startEdit(how) {
      var layer = gx.zoneLayers[z.id]; if (!layer) return;
      state.editingZone = { z: z, how: how }; hideForZoneEdit(true);
      if (how === 'move') layer.pm.enableLayerDrag(); else layer.pm.enable({ snappable: false, allowSelfIntersection: false });
      renderZones();
    }
    if (q('#zEdit')) q('#zEdit').onclick = function () { startEdit('shape'); };
    if (q('#zMove')) q('#zMove').onclick = function () { startEdit('move'); };
    if (q('#zDone')) q('#zDone').onclick = function () { stopZoneEdit(true); renderZones(); };
    if (q('#zCancel')) q('#zCancel').onclick = function () { stopZoneEdit(false); renderZones(); };
    function shift(d) {
      var i = data.zones.indexOf(z), j = i + d; if (j < 0 || j >= data.zones.length) return;
      data.zones.splice(j, 0, data.zones.splice(i, 1)[0]); changed(true); renderZones();
    }
    if (q('#zUp')) q('#zUp').onclick = function () { shift(-1); };
    if (q('#zDown')) q('#zDown').onclick = function () { shift(1); };
    if (q('#zDel')) q('#zDel').onclick = function () {
      if (!confirm('Delete this region shape?')) return;
      data.zones.splice(data.zones.indexOf(z), 1); state.zone = null; changed(true); renderZones();
    };
  }

  /* ---------------- Labels tab ---------------- */
  function renderLabels() {
    var h = '<h3>Region labels</h3><p class="hint">Free text painted on the map, e.g. <i>Gordian Reach</i>. Use <b>Add label</b> above the map, ' +
      'then drag labels to place them. Size is in grid squares; labels outside their zoom range are faded in the editor and hidden on the live map.</p><div class="list">' +
      data.labels.map(function (l, i) {
        return '<div class="item' + (state.label === l ? ' sel' : '') + '" data-i="' + i + '">' + esc(l.text) + '<small>' + esc(Galaxy.gridOf(l.x, l.y)) + '</small></div>';
      }).join('') + '</div>';
    var l = state.label;
    if (l && data.labels.indexOf(l) >= 0) {
      h += '<div class="card" id="lcard">' + field('Text', 'text', l.text) +
        '<div class="row">' + field('Size', 'size', l.size, 'number', ' step="0.05" min="0.1"') + field('Rotation°', 'rotate', l.rotate || 0, 'number', ' step="1"') + '</div>' +
        '<div class="row">' + field('Show from zoom', 'minZoom', l.minZoom, 'number', ' step="0.25"') + field('Hide after zoom', 'maxZoom', l.maxZoom, 'number', ' step="0.25"') + '</div>' +
        '<label class="f"><span>Colour (optional)</span><input type="color" data-k="color" value="' + esc(l.color || '#c8d8ee') + '"></label>' +
        '<p class="hint">Current map zoom: <b id="zNow"></b></p>' +
        '<div class="btns"><button class="b danger" id="delL">Delete label</button></div></div>';
    }
    body.innerHTML = h;
    body.querySelector('.list').onclick = function (e) {
      var it = e.target.closest('.item'); if (!it) return;
      state.label = data.labels[+it.dataset.i]; renderLabels();
      map.panTo(L.latLng(state.label.y, state.label.x));
    };
    var card = body.querySelector('#lcard');
    if (!card) return;
    var zNow = body.querySelector('#zNow'); zNow.textContent = map.getZoom();
    bind(card, l, function () { changed(true); });
    body.querySelector('#delL').onclick = function () {
      data.labels.splice(data.labels.indexOf(l), 1); state.label = null; changed(true); renderLabels();
    };
  }
  map.on('zoomend', function () { var z = document.getElementById('zNow'); if (z) z.textContent = map.getZoom(); });

  /* ---------------- Routes tab ---------------- */
  function renderRoutes() {
    var h = '<h3>Trade routes</h3><p class="hint">A route is drawn through its planets in order. Type one planet name per line.</p><div class="list">' +
      data.routes.map(function (r, i) {
        return '<div class="item' + (state.route === r ? ' sel' : '') + '" data-i="' + i + '"><span class="sw" style="background:' + esc(gx.safeColor(r.color)) + '"></span>' + esc(r.name) +
          '<small>' + (r.planets || []).length + ' stops</small></div>';
      }).join('') + '</div><div class="btns"><button class="b" id="addR">+ New route</button></div>';
    var r = state.route;
    if (r && data.routes.indexOf(r) >= 0) {
      h += '<div class="card" id="rcard">' + field('Name', 'name', r.name) +
        '<label class="f"><span>Colour</span><input type="color" data-k="color" value="' + esc(gx.safeColor(r.color)) + '"></label>' +
        '<label class="f"><span>Planets, in order</span><textarea id="rp" style="min-height:180px">' + esc((r.planets || []).join('\n')) + '</textarea></label>' +
        '<div class="warn" id="rwarn"></div>' +
        '<div class="btns"><button class="b danger" id="delR">Delete route</button></div></div>';
    }
    body.innerHTML = h;
    body.querySelector('.list').onclick = function (e) {
      var it = e.target.closest('.item'); if (!it) return;
      state.route = data.routes[+it.dataset.i]; renderRoutes();
    };
    body.querySelector('#addR').onclick = function () {
      var name = (prompt('Route name:') || '').trim(); if (!name) return;
      var nr = { id: uid('r'), name: name, color: '#e8e8e8', planets: [] };
      data.routes.push(nr); state.route = nr; changed(true); renderRoutes();
    };
    var card = body.querySelector('#rcard');
    if (!card) return;
    function check() {
      var miss = (r.planets || []).filter(function (n) { return !gx.planetByName[n.toLowerCase()]; });
      body.querySelector('#rwarn').textContent = miss.length ? 'Not found (skipped): ' + miss.join(', ') : '';
    }
    check();
    bind(card, r, function () { changed(true); });
    body.querySelector('#rp').addEventListener('input', function (e) {
      r.planets = e.target.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      changed(true); check();
    });
    body.querySelector('#delR').onclick = function () {
      data.routes.splice(data.routes.indexOf(r), 1); state.route = null; changed(true); renderRoutes();
    };
  }

  /* ---------------- Import / Export ---------------- */
  var COLUMNS = [ // [field, header written on export, other accepted header spellings]
    ['name', 'Name', ['planet']],
    ['grid', 'Coordinates', ['grid', 'gridsquare', 'gridcoordinates']],
    ['tier', 'Tier', []],
    ['faction', 'Faction', ['affiliation', 'allegiance']],
    ['government', 'Government Type', ['government']],
    ['population', 'Population', []],
    ['atmosphere', 'Atmosphere', []],
    ['climate', 'Climate', []],
    ['gravity', 'Gravity', []],
    ['terrain', 'Primary Terrain', ['terrain']],
    ['settlements', 'Major Settlements', ['settlements', 'majorcities']],
    ['pointsOfInterest', 'Points of Interest', ['poi']],
    ['region', 'Region', []],
    ['timeline', 'Timeline', ['recenttimeline']],
    ['links', 'Links', []],
    ['x', 'X', []],
    ['y', 'Y', []],
    ['notes', 'Notes / Flags', ['notes']]
  ];
  function norm(h) { return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, ''); }
  function headerMap(headers) {
    var m = {};
    headers.forEach(function (h, i) {
      var n = norm(h);
      COLUMNS.forEach(function (c) { if (n === norm(c[1]) || n === norm(c[0]) || c[2].indexOf(n) >= 0) m[c[0]] = i; });
    });
    return m;
  }
  function parseTimeline(s) {
    return String(s || '').split(/\r?\n/).map(function (line) {
      if (!line.trim()) return null;
      var p = line.split('|').map(function (x) { return x.trim(); });
      return { date: p[0] || '', text: p[1] || '', link: p[2] || '' };
    }).filter(Boolean);
  }
  function parseLinks(s) {
    return String(s || '').split(/\r?\n/).map(function (line) {
      var p = line.split('|'), url = p.pop().trim(); return url ? { label: p.join('|').trim(), url: url } : null;
    }).filter(Boolean);
  }
  function findFaction(v) {
    var n = norm(v).replace(/^the/, ''); if (!n) return '';
    if (/^(unaligned|independent|none)$/.test(n)) return '';
    for (var i = 0; i < data.territories.length; i++) {
      var f = data.territories[i];
      if (norm(f.id) === n || norm(f.name).replace(/^the/, '') === n) return f.id;
    }
    return null;
  }

  /* rows: array of arrays, first row headers. Returns a text report. */
  function mergeRows(rows, opts) {
    var hi = rows.findIndex(function (r) { return r.some(function (c) { return norm(c) === 'name'; }); });
    if (hi < 0) return 'No header row with a "Name" column was found.';
    var hm = headerMap(rows[hi]);
    var cols = Object.keys(hm);
    var log = ['Columns used: ' + cols.map(function (k) { return COLUMNS.filter(function (c) { return c[0] === k; })[0][1]; }).join(', ')];
    var seen = {}, added = 0, updated = 0, unknownFactions = {};
    rows.slice(hi + 1).forEach(function (r) {
      var name = String(r[hm.name] == null ? '' : r[hm.name]).trim(); if (!name) return;
      seen[name.toLowerCase()] = 1;
      var p = gx.planetByName[name.toLowerCase()], isNew = !p;
      if (isNew) {
        p = { name: name, grid: '', tier: 3, faction: '', government: '', population: '', atmosphere: '', climate: '', gravity: '',
          terrain: [], settlements: [], pointsOfInterest: [], region: '', links: [], timeline: [], notes: '' };
        data.planets.push(p); gx.planetByName[name.toLowerCase()] = p; added++;
      } else updated++;
      var oldGrid = p.grid;
      cols.forEach(function (k) {
        if (k === 'name') return;
        var raw = r[hm[k]], v = raw == null ? '' : String(raw).trim();
        if (v === '' && opts.keepBlank && !isNew) return;
        switch (k) {
          case 'terrain': case 'settlements': p[k] = splitList(v); break;
          case 'pointsOfInterest': p[k] = splitList(v); break;
          case 'timeline': p.timeline = parseTimeline(v); break;
          case 'links': p.links = parseLinks(v); break;
          case 'tier': p.tier = Math.min(3, Math.max(1, parseInt(v, 10) || 3)); break;
          case 'x': case 'y': if (v !== '' && isFinite(+v)) p[k] = +v; break;
          case 'grid': p.grid = v.toUpperCase().replace(/^([A-X])\s*-?\s*(\d+)$/, '$1-$2'); break;
          case 'faction':
            var fid = findFaction(v);
            if (fid === null) { var nf = createFaction(v); unknownFactions[nf.name] = 1; p.faction = nf.id; } else p.faction = fid;
            break;
          default: p[k] = v;
        }
      });
      // moved to a new grid square without exact x/y: place it inside the new square
      if ((isNew || p.grid !== oldGrid) && !(hm.x != null && r[hm.x] !== '' && r[hm.x] != null)) {
        var c = Galaxy.cellPos(p.grid, p.name); if (c) { p.x = c.x; p.y = c.y; } else { delete p.x; delete p.y; }
      }
    });
    var missing = data.planets.filter(function (p) { return !seen[p.name.toLowerCase()]; });
    if (opts.removeMissing && missing.length) {
      data.planets = data.planets.filter(function (p) { return seen[p.name.toLowerCase()]; });
      log.push('Removed ' + missing.length + ' planets not in the sheet: ' + missing.map(function (p) { return p.name; }).join(', '));
    } else if (missing.length) {
      log.push(missing.length + ' map planets are not in the sheet (kept): ' + missing.slice(0, 40).map(function (p) { return p.name; }).join(', ') + (missing.length > 40 ? '…' : ''));
    }
    log.unshift('Updated ' + updated + ' planets, added ' + added + '.');
    var uf = Object.keys(unknownFactions);
    if (uf.length) log.push('New factions created from the sheet (set their colours on the Territories tab): ' + uf.join(', '));
    var noPos = data.planets.filter(function (p) { return !Galaxy.cellPos(p.grid, p.name) && !(isFinite(p.x) && isFinite(p.y)); });
    if (noPos.length) log.push('No valid grid square, not drawn: ' + noPos.map(function (p) { return p.name; }).join(', '));
    state.planet = null; gx.selected = null;
    changed(true);
    return log.join('\n\n');
  }
  function sheetRows(wb) {
    var name = wb.SheetNames.filter(function (n) { return /planet/i.test(n); })[0];
    var tryOrder = name ? [name].concat(wb.SheetNames) : wb.SheetNames;
    for (var i = 0; i < tryOrder.length; i++) {
      var rows = XLSX.utils.sheet_to_json(wb.Sheets[tryOrder[i]], { header: 1, defval: '', raw: false });
      if (rows.some(function (r) { return r.some(function (c) { return norm(c) === 'name'; }); })) return rows;
    }
    return [];
  }
  function sheetCsvUrl(u) {
    var m = /docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/.exec(u);
    if (!m) return null;
    if (/\/pub/.test(u)) return u.replace(/output=[a-z]+/, 'output=csv') + (/output=/.test(u) ? '' : (u.indexOf('?') < 0 ? '?' : '&') + 'output=csv');
    var gid = (/[#&?]gid=(\d+)/.exec(u) || [])[1];
    return 'https://docs.google.com/spreadsheets/d/' + m[1] + '/gviz/tq?tqx=out:csv' + (gid ? '&gid=' + gid : '');
  }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function cleanData() {
    var d = clone(data);
    d.planets.sort(function (a, b) { return a.name.localeCompare(b.name); });
    return d;
  }
  function exportJs() {
    download('galaxy-data.js', '/* JEDI galaxy map data. Edit with editor.html, or carefully by hand: everything after the = is plain JSON. */\nwindow.GALAXY_DATA = ' +
      JSON.stringify(cleanData(), null, 1) + ';\n', 'text/javascript');
    dirty = false; showStatus();
  }
  function exportXlsx() {
    var rows = [COLUMNS.map(function (c) { return c[1]; })];
    cleanData().planets.forEach(function (p) {
      rows.push(COLUMNS.map(function (c) {
        var v = p[c[0]];
        switch (c[0]) {
          case 'terrain': case 'settlements': case 'pointsOfInterest': return (v || []).join('; ');
          case 'timeline': return (v || []).map(function (e) { return [e.date, e.text, e.link].filter(function (x, i) { return i < 2 || x; }).join(' | '); }).join('\n');
          case 'links': return (v || []).map(function (l) { return (l.label ? l.label + ' | ' : '') + l.url; }).join('\n');
          case 'faction': var f = gx.factionById[v]; return f ? f.name : '';
          default: return v == null ? '' : v;
        }
      }));
    });
    var ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = COLUMNS.map(function (c) { return { wch: ({ name: 22, grid: 11, tier: 5, x: 7, y: 7, timeline: 50, pointsOfInterest: 40 })[c[0]] || 24 }; });
    var wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Planets');
    XLSX.writeFile(wb, 'planets.xlsx');
  }
  function loadDataText(text) {
    // accepts plain JSON or the galaxy-data.js wrapper (window.GALAXY_DATA = {...};)
    var a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b < a) throw new Error('No data found in this file.');
    var d = JSON.parse(text.slice(a, b + 1));
    if (!d.planets) throw new Error('This file has no planets list.');
    data = d; gx.setData(d);
    state = { tab: 'io', mode: 'select', planet: null };
    changed(true);
  }

  function renderIO() {
    var url = localStorage.getItem(SHEET_KEY) || '';
    body.innerHTML =
      '<h3>Publish to the website</h3>' +
      '<p class="hint">Download <b>galaxy-data.js</b> and upload it over <code>data/galaxy-data.js</code> in the map folder on the web host. The live map changes only when you do this.</p>' +
      '<div class="btns"><button class="primary" id="xJs">Download galaxy-data.js</button></div>' +
      '<h3>Mass planet edits</h3>' +
      '<p class="hint">Download every planet as a spreadsheet, edit it in Excel or Google Sheets, then import it here. Planets are matched by <b>Name</b>. ' +
      'Columns are optional — only the columns present are changed. Timeline cells: one entry per line, <code>date | text | link</code>.</p>' +
      '<div class="btns"><button class="b" id="xXlsx">Download planets.xlsx</button></div>' +
      '<div class="card"><label class="f"><span>Import Excel (.xlsx) or CSV</span><input type="file" id="fx" accept=".xlsx,.xls,.csv"></label>' +
      '<label class="f"><span>…or a Google Sheet link (sheet shared as “Anyone with the link can view”)</span><input type="url" id="gs" placeholder="https://docs.google.com/spreadsheets/d/…" value="' + esc(url) + '"></label>' +
      '<div class="btns"><button class="b" id="gsGo">Import from Google Sheet</button></div>' +
      '<label style="display:flex;gap:6px;align-items:center;margin:6px 0"><input type="checkbox" id="keepBlank" checked> Blank cells keep the current value</label>' +
      '<label style="display:flex;gap:6px;align-items:center;margin:6px 0"><input type="checkbox" id="rmMissing"> Remove planets that are not in the sheet</label></div>' +
      '<div class="log" id="log" hidden></div>' +
      '<h3>Other</h3>' +
      '<div class="card"><label class="f"><span>Open a different galaxy-data.js / .json</span><input type="file" id="fo" accept=".js,.json"></label>' +
      '<div class="btns"><button class="b" id="xJson">Download as .json</button><button class="b danger" id="reset">Discard all changes</button></div></div>';
    var log = body.querySelector('#log');
    function report(t) { log.hidden = false; log.textContent = t; }
    function mopts() { return { keepBlank: body.querySelector('#keepBlank').checked, removeMissing: body.querySelector('#rmMissing').checked }; }
    body.querySelector('#xJs').onclick = exportJs;
    body.querySelector('#xXlsx').onclick = exportXlsx;
    body.querySelector('#xJson').onclick = function () { download('galaxy-data.json', JSON.stringify(cleanData(), null, 1), 'application/json'); };
    body.querySelector('#fx').onchange = function (e) {
      var file = e.target.files[0]; if (!file) return;
      var o = mopts();
      file.arrayBuffer().then(function (buf) {
        report(mergeRows(sheetRows(XLSX.read(buf, { type: 'array' })), o));
      }).catch(function (err) { report('Could not read that file: ' + err.message); });
      e.target.value = '';
    };
    body.querySelector('#gsGo').onclick = function () {
      var u = body.querySelector('#gs').value.trim(), csv = sheetCsvUrl(u);
      if (!csv) { report('That does not look like a Google Sheets link.'); return; }
      localStorage.setItem(SHEET_KEY, u);
      var o = mopts();
      report('Fetching…');
      fetch(csv).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then(function (text) {
          if (/^\s*</.test(text)) throw new Error('Google returned a web page instead of data – check the sheet is shared as “Anyone with the link can view”.');
          report(mergeRows(sheetRows(XLSX.read(text, { type: 'string', raw: true })), o));
        })
        .catch(function (err) { report('Could not import the sheet: ' + err.message); });
    };
    body.querySelector('#fo').onchange = function (e) {
      var file = e.target.files[0]; if (!file) return;
      file.text().then(function (t) { loadDataText(t); report('Loaded ' + file.name + ' (' + data.planets.length + ' planets).'); })
        .catch(function (err) { report('Could not open that file: ' + err.message); });
      e.target.value = '';
    };
    body.querySelector('#reset').onclick = function () {
      if (!confirm('Discard every change since galaxy-data.js was loaded?')) return;
      localStorage.removeItem(DRAFT_KEY); dirty = false; location.reload();
    };
  }
  document.getElementById('quickExport').onclick = exportJs;

  setMode('select');
  showStatus();
  render();
})();
