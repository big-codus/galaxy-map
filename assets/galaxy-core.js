/*
 * JEDI galaxy map – shared map engine (used by index.html and editor.html).
 * Needs Leaflet 1.9.x loaded first. Exposes window.Galaxy.
 *
 * Coordinates: one unit = one grid square. x runs 0..24 (columns A..X),
 * y runs 0..21 (rows 1..21, downwards). A planet in square L-9 has
 * 11 <= x < 12 and 8 <= y < 9.
 */
(function () {
  'use strict';

  var S = 40;                                   // screen px per grid square at zoom 0
  var COLS = 'ABCDEFGHIJKLMNOPQRSTUVWX';
  var TIER_ZOOM = { 1: 0.25, 2: 1.25, 3: 2.25 }; // zoom at which each planet tier appears
  var FACTION_LABEL_MAX_ZOOM = 1.75;            // faction names fade out past this zoom
  /* Shape styles. A faction's shapes are 'controlled' or 'influence'; every shape of a
     contested area is drawn as contested. */
  var STYLES = {
    controlled: 'Controlled',
    influence: 'Sphere of influence',
    contested: 'Contested'
  };

  /* Older data had separate "factions" and "territories" lists; fold them into one
     list of territories, each owning its shapes. Safe to run on new data. */
  function migrate(d) {
    if (!Array.isArray(d.factions)) return d;
    var T = [], byId = {};
    d.factions.forEach(function (f) {
      var t = { id: f.id, name: f.name, kind: 'faction', color: f.color, capital: f.capital || '', government: f.government || '',
        description: f.description || '', link: f.link || '', shapes: [] };
      if (f.labelX != null) { t.labelX = f.labelX; t.labelY = f.labelY; }
      T.push(t); byId[f.id] = t;
    });
    (d.territories || []).forEach(function (o) {
      if (o.shapes) { T.push(o); return; }
      if (!o.coords || o.coords.length < 3 || o.style === 'insurgency') return;
      if (o.style === 'contested') {
        T.push({ id: o.id, name: o.name || 'Contested area', kind: 'contested', color: (byId[o.faction] || {}).color || '#cccccc',
          between: [o.faction || '', o.faction2 || ''], description: '', shapes: [{ id: o.id + '-1', coords: o.coords, style: 'controlled' }] });
      } else if (byId[o.faction]) {
        var sh = { id: o.id, coords: o.coords, style: o.style === 'influence' ? 'influence' : 'controlled' };
        if (o.fillOpacity != null) byId[o.faction].fillOpacity = o.fillOpacity;
        if (o.glowOpacity != null) byId[o.faction].glowOpacity = o.glowOpacity;
        byId[o.faction].shapes.push(sh);
      }
    });
    d.territories = T;
    delete d.factions;
    return d;
  }

  /* Font for everything written on the map (planet, faction, region and grid labels).
     Falls back to a normal font if assets/fonts/Aurebesh-English.ttf is missing. */
  var MAP_FONT = '"Aurebesh English", "Segoe UI", system-ui, sans-serif';
  /* Planet names use Oxanium (assets/fonts, SIL Open Font License). */
  var PLANET_FONT = 'Oxanium, "Segoe UI", system-ui, sans-serif';

  var CRS = L.extend({}, L.CRS.Simple, { transformation: new L.Transformation(S, 0, S, 0) });

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function safeColor(c) { return /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#9aa3ad'; }
  function safeUrl(u) {
    try { var x = new URL(u, location.href); return /^https?:$/.test(x.protocol) ? x.href : null; }
    catch (e) { return null; }
  }
  function ll(x, y) { return L.latLng(y, x); }
  function gridOf(x, y) {
    var c = COLS[Math.floor(x)], r = Math.floor(y) + 1;
    return c && r >= 1 ? c + '-' + r : '';
  }
  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967295;
  }
  /* A stable spot inside a grid square, for planets that have a square but no exact x/y. */
  function cellPos(grid, name) {
    var m = /^([A-X])\s*-?\s*(\d{1,2})$/i.exec(String(grid || '').trim());
    if (!m) return null;
    var cx = COLS.indexOf(m[1].toUpperCase()), cy = parseInt(m[2], 10) - 1;
    return {
      x: +(cx + 0.2 + 0.6 * hash(name + 'x')).toFixed(3),
      y: +(cy + 0.2 + 0.6 * hash(name + 'y')).toFixed(3)
    };
  }
  function polyArea(coords) {           // coords: [[y,x],...] in grid units
    var a = 0;
    for (var i = 0, j = coords.length - 1; i < coords.length; j = i++)
      a += (coords[j][1] + coords[i][1]) * (coords[j][0] - coords[i][0]);
    return Math.abs(a / 2);
  }
  function polyCentroid(coords) {
    var a = 0, cx = 0, cy = 0;
    for (var i = 0, j = coords.length - 1; i < coords.length; j = i++) {
      var xi = coords[i][1], yi = coords[i][0], xj = coords[j][1], yj = coords[j][0];
      var f = xj * yi - xi * yj;
      a += f; cx += (xi + xj) * f; cy += (yi + yj) * f;
    }
    if (Math.abs(a) < 1e-9) return { x: coords[0][1], y: coords[0][0] };
    return { x: cx / (3 * a), y: cy / (3 * a) };
  }

  /* ------------------------------------------------------------------ */
  /* Planet layer: every planet dot + label drawn on one canvas.          */
  /* ------------------------------------------------------------------ */
  var PlanetLayer = L.Layer.extend({
    initialize: function (gx) { this.gx = gx; this._hits = []; this._raf = 0; },
    onAdd: function (map) {
      this._c = L.DomUtil.create('canvas', 'gx-planet-canvas');
      map.getPane('gxPlanets').appendChild(this._c);
      map.on('move resize zoomend viewreset', this.redraw, this);
      map.on('zoomstart', this._hide, this);
      this.redraw();
    },
    onRemove: function (map) {
      map.off('move resize zoomend viewreset', this.redraw, this);
      map.off('zoomstart', this._hide, this);
      L.DomUtil.remove(this._c);
    },
    _hide: function () { this._c.style.opacity = 0; },
    redraw: function () {
      var self = this;
      if (this._raf) return;
      this._raf = L.Util.requestAnimFrame(function () { self._raf = 0; self._draw(); });
    },
    visible: function (p, z) {
      var gx = this.gx;
      if (p === gx.selected || p === gx.hover || p === gx.located) return true;
      return z >= (TIER_ZOOM[p.tier] != null ? TIER_ZOOM[p.tier] : TIER_ZOOM[3]);
    },
    _draw: function () {
      var map = this._map; if (!map) return;
      var gx = this.gx, c = this._c, size = map.getSize(), dpr = window.devicePixelRatio || 1;
      c.width = size.x * dpr; c.height = size.y * dpr;
      c.style.width = size.x + 'px'; c.style.height = size.y + 'px';
      L.DomUtil.setPosition(c, map.containerPointToLayerPoint([0, 0]));
      c.style.opacity = 1;
      var ctx = c.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      var z = map.getZoom(), grow = Math.max(0, Math.min(2, (z - 1) * 0.6));
      var list = [];
      gx.data.planets.forEach(function (p) {
        if (!(isFinite(p.x) && isFinite(p.y)) || !this.visible(p, z)) return;
        var pt = map.latLngToContainerPoint(ll(p.x, p.y));
        if (pt.x < -80 || pt.y < -30 || pt.x > size.x + 20 || pt.y > size.y + 30) return;
        list.push({ p: p, x: pt.x, y: pt.y });
      }, this);
      // most important first so they win label collisions
      list.sort(function (a, b) {
        var pa = (a.p === gx.selected || a.p === gx.hover) ? 0 : a.p.tier;
        var pb = (b.p === gx.selected || b.p === gx.hover) ? 0 : b.p.tier;
        return pa - pb || a.p.name.localeCompare(b.p.name);
      });
      this._hits = list;
      var boxes = [];
      // dots
      for (var i = list.length - 1; i >= 0; i--) {
        var it = list[i], f = gx.factionById[it.p.faction];
        var r = ({ 1: 4.5, 2: 3.4, 3: 2.6 }[it.p.tier] || 2.6) + grow;
        ctx.beginPath(); ctx.arc(it.x, it.y, r, 0, Math.PI * 2);
        ctx.fillStyle = f ? safeColor(f.color) : '#e8ebef';
        ctx.fill();
        ctx.lineWidth = 1.2; ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.stroke();
        boxes.push([it.x - r, it.y - r, it.x + r, it.y + r]);
        if (it.p === gx.selected || it.p === gx.located) {
          ctx.beginPath(); ctx.arc(it.x, it.y, r + 5, 0, Math.PI * 2);
          ctx.lineWidth = 2; ctx.strokeStyle = '#7fb2ff'; ctx.stroke();
        }
      }
      // labels
      ctx.textBaseline = 'middle';
      list.forEach(function (it) {
        var t = it.p.tier, forced = it.p === gx.selected || it.p === gx.hover || it.p === gx.located;
        var fs = forced ? 13 : ({ 1: 13, 2: 12, 3: 11 }[t] || 11);
        ctx.font = (t === 1 || forced ? '700 ' : '600 ') + fs + 'px ' + PLANET_FONT;
        var w = ctx.measureText(it.p.name).width, x0 = it.x + 7 + grow, y0 = it.y;
        var box = [x0 - 1, y0 - fs / 2 - 1, x0 + w + 1, y0 + fs / 2 + 1];
        if (!forced) {
          for (var k = 0; k < boxes.length; k++) {
            var b = boxes[k];
            if (box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]) return;
          }
        }
        boxes.push(box);
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(20,22,26,.85)'; ctx.lineJoin = 'round';
        ctx.strokeText(it.p.name, x0, y0);
        ctx.fillStyle = forced ? '#ffffff' : ({ 1: '#f4f6f9', 2: '#dfe4ea', 3: '#c3cad3' }[t] || '#c3cad3');
        ctx.fillText(it.p.name, x0, y0);
      });
    },
    hitTest: function (pt) {
      var best = null, bd = 11 * 11;
      this._hits.forEach(function (it) {
        var d = (it.x - pt.x) * (it.x - pt.x) + (it.y - pt.y) * (it.y - pt.y);
        if (d < bd) { bd = d; best = it.p; }
      });
      return best;
    }
  });

  /* ------------------------------------------------------------------ */
  /* Galaxy.create(container, data, options)                              */
  /* ------------------------------------------------------------------ */
  function create(root, data, opts) {
    opts = opts || {};
    var cols = (data.settings && data.settings.cols) || 24, rows = (data.settings && data.settings.rows) || 21;
    root.classList.add('gx-root');
    if (data.settings && data.settings.background) root.style.setProperty('--gx-bg', data.settings.background);
    root.innerHTML =
      '<div class="gx-map"></div>' +
      '<div class="gx-ui gx-search"><input type="search" placeholder="Search planets…" aria-label="Search planets" autocomplete="off">' +
      '<div class="gx-card gx-suggest" role="listbox"></div></div>' +
      '<div class="gx-ui gx-card gx-layers"><h4>Layers</h4></div>' +
      '<div class="gx-ui gx-card gx-legend"></div>' +
      '<aside class="gx-ui gx-card gx-panel" aria-live="polite"><div class="gx-panel-inner"></div></aside>';
    var $ = function (s) { return root.querySelector(s); };

    var map = L.map($('.gx-map'), {
      crs: CRS, minZoom: -1.5, maxZoom: 4, zoomSnap: 0.25, zoomDelta: 0.5, wheelPxPerZoomLevel: 100,
      maxBounds: [[-4, -4], [rows + 4, cols + 4]], maxBoundsViscosity: 0.7, attributionControl: true
    });
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>');
    [['gxZones', 200], ['gxGrid', 250], ['gxGlow', 290], ['gxTerritories', 300], ['gxRoutes', 380], ['gxPlanets', 450], ['gxLabels', 470]].forEach(function (p) {
      map.createPane(p[0]).style.zIndex = p[1];
    });
    map.getPane('gxLabels').style.pointerEvents = 'none';
    map.fitBounds([[0, 0], [rows, cols]], { padding: [20, 20] });

    var gx = {
      map: map, data: data, root: root, options: opts,
      factionById: {}, selected: null, hover: null, located: null,
      layers: {}, labelMarkers: {}, territoryLayers: {}, zoneLayers: {},
      STYLES: STYLES, TIER_ZOOM: TIER_ZOOM, cellPos: cellPos, gridOf: gridOf, esc: esc, safeColor: safeColor
    };

    var gridR = L.svg({ pane: 'gxGrid', padding: 0.5 });
    var terrR = L.svg({ pane: 'gxTerritories', padding: 0.5 });
    var routeR = L.svg({ pane: 'gxRoutes', padding: 0.5 });
    var glowR = L.svg({ pane: 'gxGlow', padding: 0.5 });
    var zoneR = L.svg({ pane: 'gxZones', padding: 0.5 });
    function svgDefs(r) {
      map.addLayer(r);
      var d = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
      r._container.insertBefore(d, r._container.firstChild);
      return d;
    }
    var defs = svgDefs(terrR), glowDefs = svgDefs(glowR), zoneDefs = svgDefs(zoneR);

    gx.layers.zones = L.layerGroup().addTo(map);
    gx.layers.grid = L.layerGroup().addTo(map);
    gx.layers.glow = L.layerGroup().addTo(map);
    gx.layers.territories = L.featureGroup().addTo(map);
    gx.layers.factionLabels = L.layerGroup().addTo(map);
    gx.layers.regionLabels = L.layerGroup().addTo(map);
    gx.layers.routes = L.layerGroup().addTo(map);
    gx.planetLayer = new PlanetLayer(gx).addTo(map);

    /* ---------- grid ---------- */
    function renderGrid() {
      var g = gx.layers.grid; g.clearLayers();
      var st = { renderer: gridR, color: '#ffffff', opacity: 0.09, weight: 1, interactive: false };
      for (var x = 0; x <= cols; x++) g.addLayer(L.polyline([ll(x, 0), ll(x, rows)], st));
      for (var y = 0; y <= rows; y++) g.addLayer(L.polyline([ll(0, y), ll(cols, y)], st));
      function axis(text, x, y) {
        g.addLayer(L.marker(ll(x, y), {
          pane: 'gxGrid', interactive: false, keyboard: false,
          icon: L.divIcon({ className: 'gx-axis', html: text, iconSize: [30, 20], iconAnchor: [15, 10] })
        }));
      }
      for (var c = 0; c < cols; c++) { axis(COLS[c], c + 0.5, -0.35); axis(COLS[c], c + 0.5, rows + 0.35); }
      for (var r = 0; r < rows; r++) { axis(String(r + 1), -0.4, r + 0.5); axis(String(r + 1), cols + 0.4, r + 0.5); }
    }

    /* ---------- territory fills ---------- */
    function stripe(id, c1, c2, angle, bar) {
      return '<pattern id="' + id + '" patternUnits="userSpaceOnUse" width="12" height="12" patternTransform="rotate(' + angle + ')">' +
        (c2 ? '<rect width="12" height="12" fill="' + c2 + '"/>' : '') +
        '<rect width="' + bar + '" height="12" fill="' + c1 + '"/></pattern>';
    }
    function buildDefs() {
      var html = '';
      data.territories.forEach(function (t) {
        if (t.kind !== 'contested') return;
        var b = t.between || [], f1 = gx.factionById[b[0]], f2 = gx.factionById[b[1]];
        var c1 = f1 ? safeColor(f1.color) : safeColor(t.color), c2 = f2 ? safeColor(f2.color) : (f1 ? safeColor(t.color) : '#555b63');
        html += stripe('gxc-' + t.id, c1, c2, -45, 6);
      });
      defs.innerHTML = html;
    }
    /* Look of all territories; adjustable in the editor (data.settings.territory). */
    var TERR_DEFAULTS = { fillOpacity: 0.12, borderOpacity: 0.85, glowWidth: 10, glowOpacity: 0.45, glowBlur: 5 };
    function terrSettings() {
      data.settings = data.settings || {};
      var s = data.settings.territory = L.extend({}, TERR_DEFAULTS, data.settings.territory || {});
      return s;
    }
    gx.TERR_DEFAULTS = TERR_DEFAULTS;
    function num(v, d) { return v === '' || v == null || !isFinite(+v) ? d : +v; }
    function terrStyle(t, sh) {
      var c = safeColor(t.color), s = terrSettings();
      var fo = num(t.fillOpacity, s.fillOpacity), bo = s.borderOpacity;
      if (t.kind === 'contested')
        return { color: c, weight: 2, opacity: bo, dashArray: '10 7', fillOpacity: Math.min(1, fo * 2.2), pattern: 'gxc-' + t.id };
      if (sh && sh.style === 'influence')
        return { color: c, weight: 2, opacity: bo, dashArray: '2 7', lineCap: 'round', fillColor: c, fillOpacity: fo * 0.35 };
      return { color: c, weight: 1.5, opacity: bo, fillColor: c, fillOpacity: fo };
    }
    gx.terrStyle = terrStyle;
    gx.applyPattern = function (layer, t, sh) {
      var st = terrStyle(t, sh);
      if (st.pattern && layer._path) layer._path.setAttribute('fill', 'url(#' + st.pattern + ')');
    };
    function shapeOrder(t, sh) { return t.kind === 'contested' ? 2 : (sh.style === 'influence' ? 1 : 0); }
    function nameList(ids) {
      return (ids || []).map(function (id) { var f = gx.factionById[id]; return f ? f.name : ''; }).filter(Boolean);
    }
    function renderTerritories() {
      var g = gx.layers.territories; g.clearLayers(); gx.territoryLayers = {};
      var glow = gx.layers.glow; glow.clearLayers();
      var s = terrSettings();
      glowDefs.innerHTML = '<filter id="gx-glow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="' + num(s.glowBlur, 5) + '"/></filter>';
      var list = [];
      data.territories.forEach(function (t) {
        (t.shapes || []).forEach(function (sh) { if (sh.coords && sh.coords.length > 2) list.push({ t: t, sh: sh }); });
      });
      list.sort(function (a, b) { return shapeOrder(a.t, a.sh) - shapeOrder(b.t, b.sh); });
      list.forEach(function (it) {
        var t = it.t, sh = it.sh, st = terrStyle(t, sh);
        var lls = sh.coords.map(function (c) { return L.latLng(c[0], c[1]); });
        var gOp = num(t.glowOpacity, s.glowOpacity);
        if (gOp > 0 && s.glowWidth > 0) {
          var gl = L.polygon(lls, { renderer: glowR, interactive: false, fill: false, color: st.color, weight: +s.glowWidth, opacity: gOp, lineJoin: 'round' });
          gl.on('add', function () { if (gl._path) gl._path.setAttribute('filter', 'url(#gx-glow)'); });
          glow.addLayer(gl);
        }
        var layer = L.polygon(lls, L.extend({ renderer: terrR, interactive: true, smoothFactor: 0.5 }, st));
        layer.gxTerritory = t; layer.gxShape = sh;
        layer.on('add', function () { gx.applyPattern(layer, t, sh); });
        if (opts.onTerritoryClick) layer.on('click', function (e) {
          if (!gx.planetLayer.hitTest(e.containerPoint)) opts.onTerritoryClick(t, sh, e);
        });
        var sub = t.kind === 'contested'
          ? 'Contested' + (nameList(t.between).length ? ': ' + nameList(t.between).join(' vs ') : '')
          : (sh.style === 'influence' ? 'Sphere of influence' : 'Controlled territory');
        layer.bindTooltip(esc(t.name) + '<br><small>' + esc(sub) + '</small>', { sticky: true, className: 'gx-route-tip' });
        g.addLayer(layer);
        gx.territoryLayers[sh.id] = layer;
      });
    }

    /* ---------- background zones (galaxy regions etc.), bottom layer ---------- */
    function renderZones() {
      var g = gx.layers.zones; g.clearLayers(); gx.zoneLayers = {};
      var fdefs = '';
      data.zones.forEach(function (z) {
        var c = safeColor(z.color), bo = num(z.borderOpacity, 0.3), soft = num(z.soft, 0);
        var st = { renderer: zoneR, color: c, weight: 1.5, opacity: bo, stroke: bo > 0, dashArray: z.dashed ? '6 6' : null,
          fillColor: c, fillOpacity: num(z.fillOpacity, 0.08), interactive: !!opts.editor, className: 'gx-zone' };
        var layer;
        if (z.shape === 'circle' && z.center) layer = L.circle(L.latLng(z.center[0], z.center[1]), L.extend({ radius: +z.radius || 1 }, st));
        else if (z.coords && z.coords.length > 2) layer = L.polygon(z.coords.map(function (q) { return L.latLng(q[0], q[1]); }), st);
        else return;
        if (soft > 0) {
          fdefs += '<filter id="gxz-' + esc(z.id) + '" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="' + soft + '"/></filter>';
          layer.on('add', function () { if (layer._path) layer._path.setAttribute('filter', 'url(#gxz-' + z.id + ')'); });
        }
        layer.gxZone = z;
        g.addLayer(layer); gx.zoneLayers[z.id] = layer;
      });
      zoneDefs.innerHTML = fdefs;
      g.eachLayer(function (l) { if (l.gxZone && num(l.gxZone.soft, 0) > 0 && l._path) l._path.setAttribute('filter', 'url(#gxz-' + l.gxZone.id + ')'); });
    }

    /* ---------- faction + region labels ---------- */
    function textMarker(x, y, cls, html, extra) {
      return L.marker(ll(x, y), L.extend({
        pane: 'gxLabels', interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'gx-text-label ' + cls, html: html, iconSize: [0, 0] })
      }, extra || {}));
    }
    function showsLabel(t) { return t.showLabel != null ? !!t.showLabel : t.kind !== 'contested'; }
    function renderFactionLabels() {
      var g = gx.layers.factionLabels; g.clearLayers();
      data.territories.forEach(function (t) {
        if (!showsLabel(t)) return;
        var best = null, ba = 0;
        (t.shapes || []).forEach(function (sh) {
          if (!sh.coords || sh.coords.length < 3 || (t.kind !== 'contested' && sh.style === 'influence')) return;
          var a = polyArea(sh.coords); if (a > ba) { ba = a; best = sh; }
        });
        if (!best) return;
        var c = (t.labelX != null && t.labelY != null) ? { x: t.labelX, y: t.labelY } : polyCentroid(best.coords);
        var m = textMarker(c.x, c.y, 'gx-faction-label', '<span style="color:' + safeColor(t.color) + '">' + esc(t.name) + '</span>');
        m.gxBase = 10 + Math.min(8, Math.sqrt(ba) * 1.6);
        g.addLayer(m);
      });
      updateLabelZoom();
    }
    function renderRegionLabels() {
      var g = gx.layers.regionLabels; g.clearLayers(); gx.labelMarkers = {};
      data.labels.forEach(function (lab) {
        var m = textMarker(lab.x, lab.y, 'gx-region-label',
          '<span style="--rot:' + (+lab.rotate || 0) + 'deg' + (lab.color ? ';color:' + safeColor(lab.color) : '') + '">' + esc(lab.text) + '</span>',
          opts.editor ? { interactive: true, draggable: true, pane: 'markerPane' } : null);
        m.gxLabel = lab;
        if (opts.editor && opts.onLabelMoved) m.on('dragend', function () {
          var p = m.getLatLng(); opts.onLabelMoved(lab, +p.lng.toFixed(3), +p.lat.toFixed(3));
        });
        if (opts.editor && opts.onLabelClick) m.on('click', function () { opts.onLabelClick(lab); });
        g.addLayer(m); gx.labelMarkers[lab.id] = m;
      });
      updateLabelZoom();
    }
    function updateLabelZoom() {
      var z = map.getZoom();
      gx.layers.factionLabels.eachLayer(function (m) {
        var el = m.getElement(); if (!el) return;
        el.style.fontSize = Math.max(10, Math.min(26, m.gxBase + 2.5 * z)) + 'px';
        el.classList.toggle('gx-hidden', z > FACTION_LABEL_MAX_ZOOM);
      });
      gx.layers.regionLabels.eachLayer(function (m) {
        var el = m.getElement(), lab = m.gxLabel; if (!el) return;
        el.style.fontSize = Math.max(9, (+lab.size || 0.5) * S * Math.pow(2, z * 0.6)) + 'px';
        var lo = lab.minZoom != null ? +lab.minZoom : -9, hi = lab.maxZoom != null ? +lab.maxZoom : 9;
        el.classList.toggle('gx-hidden', !opts.editor && (z < lo || z > hi));
        if (opts.editor) el.style.opacity = (z < lo || z > hi) ? 0.25 : '';
      });
    }
    map.on('zoomend', updateLabelZoom);

    /* ---------- trade routes ---------- */
    function renderRoutes() {
      var g = gx.layers.routes; g.clearLayers();
      var byName = gx.planetByName;
      data.routes.forEach(function (r) {
        var pts = (r.planets || []).map(function (n) { return byName[String(n).toLowerCase()]; })
          .filter(Boolean).map(function (p) { return ll(p.x, p.y); });
        if (pts.length < 2) return;
        var line = L.polyline(pts, { renderer: routeR, color: safeColor(r.color || '#e8e8e8'), weight: 1.8, opacity: 0.6, dashArray: '6 5', interactive: true });
        line.bindTooltip(esc(r.name), { sticky: true, className: 'gx-route-tip' });
        g.addLayer(line);
        // wide invisible line so the route is easy to hover
        g.addLayer(L.polyline(pts, { renderer: routeR, color: '#000', opacity: 0, weight: 10 }).bindTooltip(esc(r.name), { sticky: true, className: 'gx-route-tip' }));
      });
    }

    /* ---------- info panel ---------- */
    var panel = $('.gx-panel'), panelInner = $('.gx-panel-inner');
    function facts(rows) {
      var h = '';
      rows.forEach(function (r) {
        var v = Array.isArray(r[1]) ? r[1].join(', ') : r[1];
        if (v) h += '<dt>' + esc(r[0]) + '</dt><dd>' + esc(v) + '</dd>';
      });
      return h ? '<dl class="gx-facts">' + h + '</dl>' : '<p class="gx-empty">No records on file.</p>';
    }
    function factionBadge(f) {
      return f ? '<span class="gx-badge"><i style="background:' + safeColor(f.color) + '"></i>' + esc(f.name) + '</span>' : '<span class="gx-badge">Unaligned</span>';
    }
    function planetHtml(p) {
      var f = gx.factionById[p.faction];
      var h = '<button class="gx-close" aria-label="Close">×</button><h2>' + esc(p.name) + '</h2>' +
        '<div class="gx-sub">' + factionBadge(f) + '<span>Grid ' + esc(p.grid || gridOf(p.x, p.y)) + '</span>' +
        (p.region ? '<span>' + esc(p.region) + '</span>' : '') + '</div>';
      h += '<h3>Planetary data</h3>' + facts([
        ['Government', p.government], ['Population', p.population], ['Atmosphere', p.atmosphere], ['Climate', p.climate],
        ['Gravity', p.gravity], ['Primary terrain', p.terrain], ['Major settlements', p.settlements]
      ]);
      if (p.pointsOfInterest && p.pointsOfInterest.length)
        h += '<h3>Points of interest</h3><ul>' + p.pointsOfInterest.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>';
      h += '<h3>Recent timeline</h3>';
      if (p.timeline && p.timeline.length) {
        h += '<ol class="gx-timeline">' + p.timeline.map(function (e) {
          var u = e.link && safeUrl(e.link);
          return '<li><b>' + esc(e.date) + '</b>' + esc(e.text) + (u ? ' <a href="' + esc(u) + '" target="_blank" rel="noopener">Read more</a>' : '') + '</li>';
        }).join('') + '</ol>';
      } else h += '<p class="gx-empty">No recent events recorded.</p>';
      var links = (p.links || []).filter(function (l) { return safeUrl(l.url); });
      if (links.length) h += '<h3>Links</h3><ul>' + links.map(function (l) {
        return '<li><a href="' + esc(safeUrl(l.url)) + '" target="_blank" rel="noopener">' + esc(l.label || l.url) + '</a></li>';
      }).join('') + '</ul>';
      return h;
    }
    function factionHtml(f) {
      var members = data.planets.filter(function (p) { return p.faction === f.id; })
        .sort(function (a, b) { return a.tier - b.tier || a.name.localeCompare(b.name); });
      var between = nameList(f.between);
      var h = '<button class="gx-close" aria-label="Close">×</button><h2 style="color:' + safeColor(f.color) + '">' + esc(f.name) + '</h2>' +
        '<div class="gx-sub">' + (f.kind === 'contested' ? 'Contested territory' + (between.length ? ' · ' + esc(between.join(' vs ')) : '') : 'Faction') + '</div>' +
        (f.description ? '<p>' + esc(f.description) + '</p>' : '') +
        (f.kind === 'contested' ? '' : facts([['Government', f.government], ['Capital', f.capital]]));
      var u = f.link && safeUrl(f.link);
      if (u) h += '<p><a href="' + esc(u) + '" target="_blank" rel="noopener">More information</a></p>';
      if (members.length) h += '<h3>' + (f.kind === 'contested' ? 'Worlds' : 'Member worlds') + '</h3><ul>' + members.map(function (p) {
        return '<li><a href="#" data-planet="' + esc(p.name) + '">' + esc(p.name) + '</a></li>';
      }).join('') + '</ul>';
      return h;
    }
    function openPanel(html) { panelInner.innerHTML = html; panel.classList.add('open'); panel.scrollTop = 0; }
    gx.closePanel = function () {
      panel.classList.remove('open'); gx.selected = null; gx.located = null; gx.planetLayer.redraw();
    };
    panel.addEventListener('click', function (e) {
      if (e.target.closest('.gx-close')) { gx.closePanel(); return; }
      var a = e.target.closest('[data-planet]');
      if (a) { e.preventDefault(); gx.selectPlanet(gx.planetByName[a.getAttribute('data-planet').toLowerCase()], true); }
    });
    L.DomEvent.disableClickPropagation(panel); L.DomEvent.disableScrollPropagation(panel);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') gx.closePanel(); });

    gx.selectPlanet = function (p, fly) {
      if (!p) return;
      gx.selected = p; gx.located = p;
      if (opts.onPlanetSelect) opts.onPlanetSelect(p); else openPanel(planetHtml(p));
      if (fly) {
        var need = Math.max(map.getZoom(), (TIER_ZOOM[p.tier] || 2) + 0.5);
        map.flyTo(ll(p.x, p.y), Math.min(need, 3), { duration: 0.8 });
      }
      gx.planetLayer.redraw();
    };
    gx.openFaction = function (f) {
      openPanel(factionHtml(f));
      var b = null;
      (f.shapes || []).forEach(function (sh) {
        if (sh.coords && sh.coords.length > 2) {
          var lb = L.latLngBounds(sh.coords.map(function (c) { return L.latLng(c[0], c[1]); }));
          b = b ? b.extend(lb) : lb;
        }
      });
      if (b) map.flyToBounds(b, { padding: [60, 60], maxZoom: 2, duration: 0.8 });
    };

    /* ---------- map interaction: planet hover / click ---------- */
    map.on('mousemove', function (e) {
      if (gx.dragging) return;
      var p = gx.planetLayer.hitTest(e.containerPoint);
      if (p !== gx.hover) { gx.hover = p; gx.planetLayer.redraw(); }
      map.getContainer().style.cursor = p ? 'pointer' : '';
    });
    map.on('mouseout', function () { if (gx.hover) { gx.hover = null; gx.planetLayer.redraw(); } });
    map.on('click', function (e) {
      if (opts.onMapClick && opts.onMapClick(e) === false) return;
      var p = gx.planetLayer.hitTest(e.containerPoint);
      if (p) gx.selectPlanet(p, false);
      else if (!opts.editor) gx.closePanel();
    });
    gx.layers.territories.on('click', function (e) {
      if (opts.editor || gx.planetLayer.hitTest(e.containerPoint)) return;
      var t = e.propagatedFrom && e.propagatedFrom.gxTerritory;
      if (t) { L.DomEvent.stop(e); openPanel(factionHtml(t)); }
    });

    /* ---------- search ---------- */
    var input = $('.gx-search input'), sug = $('.gx-suggest'), results = [], active = 0;
    function showSuggest() {
      var q = input.value.trim().toLowerCase();
      if (!q) { sug.classList.remove('open'); return; }
      var starts = [], inc = [];
      data.planets.forEach(function (p) {
        var n = p.name.toLowerCase();
        if (n.indexOf(q) === 0) starts.push(p); else if (n.indexOf(q) > 0) inc.push(p);
      });
      results = starts.concat(inc).slice(0, 12); active = 0;
      sug.innerHTML = results.length ? results.map(function (p, i) {
        var f = gx.factionById[p.faction];
        return '<button type="button" data-i="' + i + '" class="' + (i === 0 ? 'active' : '') + '"><span>' + esc(p.name) + '</span><small>' +
          esc((f ? f.name + ' · ' : '') + (p.grid || '')) + '</small></button>';
      }).join('') : '<div style="padding:8px 12px;color:var(--gx-ink-dim)">No planet found</div>';
      sug.classList.add('open');
    }
    function pick(i) {
      var p = results[i]; if (!p) return;
      input.value = p.name; sug.classList.remove('open'); input.blur();
      gx.selectPlanet(p, true);
    }
    input.addEventListener('input', showSuggest);
    input.addEventListener('focus', showSuggest);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); if (!results.length) return;
        active = (active + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
        [].forEach.call(sug.querySelectorAll('button'), function (b, i) { b.classList.toggle('active', i === active); });
      } else if (e.key === 'Enter') { e.preventDefault(); pick(active); }
      else if (e.key === 'Escape') { sug.classList.remove('open'); input.blur(); }
    });
    sug.addEventListener('mousedown', function (e) {
      var b = e.target.closest('button'); if (b) { e.preventDefault(); pick(+b.getAttribute('data-i')); }
    });
    input.addEventListener('blur', function () { setTimeout(function () { sug.classList.remove('open'); }, 150); });
    [$('.gx-search'), $('.gx-layers'), $('.gx-legend')].forEach(function (el) {
      L.DomEvent.disableClickPropagation(el); L.DomEvent.disableScrollPropagation(el);
    });

    /* ---------- layer toggles ---------- */
    var toggles = [
      ['zones', 'Galaxy regions'], ['territories', 'Territories'], ['factionLabels', 'Faction names'], ['regionLabels', 'Region names'],
      ['routes', 'Trade routes'], ['grid', 'Grid']
    ];
    var layersBox = $('.gx-layers');
    toggles.forEach(function (t) {
      var lab = document.createElement('label');
      lab.innerHTML = '<input type="checkbox" checked> ' + esc(t[1]);
      lab.firstChild.addEventListener('change', function (e) {
        var ls = t[0] === 'territories' ? [gx.layers.territories, gx.layers.glow] : [gx.layers[t[0]]];
        ls.forEach(function (l) { if (e.target.checked) map.addLayer(l); else map.removeLayer(l); });
        if (t[0] === 'factionLabels' || t[0] === 'regionLabels') updateLabelZoom();
      });
      layersBox.appendChild(lab);
    });

    /* ---------- legend ---------- */
    function styleSample(style) {
      var fill = style === 'contested' ? 'url(#gxlg-contested)' : (style === 'influence' ? 'none' : 'rgba(200,210,220,.3)');
      return '<svg width="26" height="16"><defs>' +
        '<pattern id="gxlg-contested" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(-45)"><rect width="6" height="6" fill="#5d636b"/><rect width="3" height="6" fill="#c8d2dc"/></pattern>' +
        '</defs><rect x="1" y="1" width="24" height="14" rx="2" fill="' + fill + '" stroke="#c8d2dc" stroke-width="1.5"' +
        (style === 'contested' ? ' stroke-dasharray="5 3"' : style === 'influence' ? ' stroke-dasharray="1 3" stroke-linecap="round"' : '') + '/></svg>';
    }
    function swatch(t) {
      var c = safeColor(t.color);
      if (t.kind === 'contested') {
        var b = t.between || [], f1 = gx.factionById[b[0]], f2 = gx.factionById[b[1]];
        var c1 = f1 ? safeColor(f1.color) : c, c2 = f2 ? safeColor(f2.color) : '#555b63';
        return '<span class="gx-swatch" style="border-style:dashed;border-color:' + c + ';background:repeating-linear-gradient(-45deg,' + c1 + ' 0 3px,' + c2 + ' 3px 6px)"></span>';
      }
      return '<span class="gx-swatch" style="background:' + c + '55;border-color:' + c + '"></span>';
    }
    gx.swatch = swatch;
    function renderLegend() {
      var used = {};
      data.planets.forEach(function (p) { if (p.faction) used[p.faction] = 1; });
      var h = '<button class="gx-legend-toggle" type="button">Key ▾</button><h4 class="gx-legend-head">Territories</h4><div class="gx-legend-body">';
      data.territories.forEach(function (t) {
        if (!(t.shapes && t.shapes.length) && !used[t.id]) return;
        h += '<button type="button" class="gx-legend-row" data-f="' + esc(t.id) + '">' + swatch(t) + esc(t.name) + '</button>';
      });
      h += '<div class="gx-legend-styles">' + Object.keys(STYLES).map(function (s) {
        return '<div>' + styleSample(s) + esc(STYLES[s]) + '</div>';
      }).join('') + '</div>';
      if (data.updated) h += '<div class="gx-updated">Updated ' + esc(data.updated) + '</div>';
      $('.gx-legend').innerHTML = h + '</div>';
    }
    $('.gx-legend').addEventListener('click', function (e) {
      if (e.target.closest('.gx-legend-toggle')) { $('.gx-legend').classList.toggle('open'); return; }
      var b = e.target.closest('[data-f]');
      if (b && gx.factionById[b.getAttribute('data-f')]) gx.openFaction(gx.factionById[b.getAttribute('data-f')]);
    });

    /* ---------- rebuild everything from gx.data ---------- */
    gx.refresh = function () {
      gx.factionById = {}; gx.planetByName = {};
      data.territories.forEach(function (t) { gx.factionById[t.id] = t; if (!Array.isArray(t.shapes)) t.shapes = []; });
      data.planets.forEach(function (p) {
        if (!(isFinite(p.x) && isFinite(p.y))) { var c = cellPos(p.grid, p.name); if (c) { p.x = c.x; p.y = c.y; } }
        p.tier = +p.tier || 3;
        gx.planetByName[p.name.toLowerCase()] = p;
      });
      buildDefs(); renderZones(); renderTerritories(); renderFactionLabels(); renderRegionLabels(); renderRoutes(); renderLegend();
      gx.planetLayer.redraw();
    };
    gx.setData = function (d) {
      data = gx.data = migrate(d);
      ['territories', 'labels', 'routes', 'planets', 'zones'].forEach(function (k) { if (!Array.isArray(d[k])) d[k] = []; });
      gx.selected = gx.hover = gx.located = null;
      gx.refresh();
    };
    gx.planetHtml = planetHtml;

    renderGrid();
    gx.setData(data);
    if (document.fonts && document.fonts.load) {
      Promise.all(['600 12px Oxanium', '700 13px Oxanium'].map(function (f) { return document.fonts.load(f); }))
        .then(function () { gx.planetLayer.redraw(); }, function () {});
    }
    return gx;
  }

  window.Galaxy = { create: create, migrate: migrate, CRS: CRS, COLS: COLS, cellPos: cellPos, gridOf: gridOf, esc: esc, STYLES: STYLES };
})();
