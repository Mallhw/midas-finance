// Hover layer for the server-rendered SVG charts. All tooltip content is
// built with textContent — never innerHTML.
(function () {
  'use strict';
  var VBW = 720; // svg viewBox width; must match src/views/charts.js

  function fmtUSD(cents) {
    return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  }
  function fmtDate(d) {
    return new Date(d + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // rows: [{ key: cssColorOrNull, label, value, strong }]
  function fillTooltip(tip, title, rows) {
    tip.textContent = '';
    var t = document.createElement('div');
    t.className = 'tip-title';
    t.textContent = title;
    tip.appendChild(t);
    rows.forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'tip-row';
      if (r.key) {
        var k = document.createElement('span');
        k.className = 'tip-key';
        k.style.background = r.key;
        row.appendChild(k);
      }
      var v = document.createElement('span');
      v.className = 'tip-value';
      v.textContent = r.value;
      var l = document.createElement('span');
      l.className = 'tip-label';
      l.textContent = r.label;
      row.appendChild(v);
      row.appendChild(l);
      tip.appendChild(row);
    });
  }

  function placeTooltip(chart, tip, svg, vx, vy) {
    var rect = svg.getBoundingClientRect();
    var scale = rect.width / VBW;
    var px = vx * scale, py = vy * scale;
    tip.hidden = false;
    var w = tip.offsetWidth;
    var left = px + 14 + w > rect.width ? px - w - 14 : px + 14;
    tip.style.left = Math.max(0, left) + 'px';
    tip.style.top = Math.max(0, py - tip.offsetHeight - 10) + 'px';
  }

  function toViewX(svg, clientX) {
    var rect = svg.getBoundingClientRect();
    return ((clientX - rect.left) / rect.width) * VBW;
  }

  function initLine(chart) {
    var points = JSON.parse(chart.dataset.points);
    var svg = chart.querySelector('svg');
    var cross = svg.querySelector('.crosshair');
    var dot = svg.querySelector('.crosshair-dot');
    var hit = svg.querySelector('.hit');
    var tip = chart.querySelector('.tooltip');
    var seriesColor = getComputedStyle(chart).getPropertyValue('--chart-pos').trim();

    function show(clientX) {
      var vx = toViewX(svg, clientX);
      var nearest = points[0];
      points.forEach(function (p) { if (Math.abs(p.x - vx) < Math.abs(nearest.x - vx)) nearest = p; });
      cross.setAttribute('x1', nearest.x);
      cross.setAttribute('x2', nearest.x);
      cross.hidden = false;
      dot.setAttribute('cx', nearest.x);
      dot.setAttribute('cy', nearest.y);
      dot.hidden = false;
      fillTooltip(tip, fmtDate(nearest.d), [{ key: seriesColor, label: chart.dataset.label || 'net worth', value: fmtUSD(nearest.v) }]);
      placeTooltip(chart, tip, svg, nearest.x, nearest.y);
    }
    function hide() { cross.hidden = true; dot.hidden = true; tip.hidden = true; }
    hit.addEventListener('pointermove', function (e) { show(e.clientX); });
    hit.addEventListener('pointerleave', hide);
  }

  function initFlow(chart) {
    var months = JSON.parse(chart.dataset.months);
    var svg = chart.querySelector('svg');
    var tip = chart.querySelector('.tooltip');
    var style = getComputedStyle(chart);
    var cIn = style.getPropertyValue('--chart-pos').trim();
    var cOut = style.getPropertyValue('--chart-neg').trim();
    var names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function show(i) {
      var m = months[i];
      chart.querySelectorAll('.flow-month').forEach(function (g) {
        g.classList.toggle('lifted', g.dataset.i === String(i));
      });
      var title = names[Number(m.m.slice(5, 7)) - 1] + ' ' + m.m.slice(0, 4) + (m.p ? ' (partial)' : '');
      fillTooltip(tip, title, [
        { key: cIn, label: 'in', value: fmtUSD(m.i) },
        { key: cOut, label: 'out', value: fmtUSD(-m.o) },
        { key: null, label: 'net', value: fmtUSD(m.i - m.o) },
      ]);
      placeTooltip(chart, tip, svg, m.cx, 14);
    }
    function hide() {
      tip.hidden = true;
      chart.querySelectorAll('.flow-month.lifted').forEach(function (g) { g.classList.remove('lifted'); });
    }
    chart.querySelectorAll('rect.hit').forEach(function (r) {
      var i = Number(r.dataset.i);
      r.addEventListener('pointermove', function () { show(i); });
      r.addEventListener('pointerleave', hide);
      r.addEventListener('focus', function () { show(i); });
      r.addEventListener('blur', hide);
    });
  }

  function initSankey(chart) {
    var svg = chart.querySelector('svg');
    var tip = chart.querySelector('.tooltip');
    var style = getComputedStyle(chart);
    var colors = { in: style.getPropertyValue('--chart-pos').trim(),
                   out: style.getPropertyValue('--chart-neg').trim(),
                   saved: style.getPropertyValue('--chart-pos').trim() };
    var words = { in: 'in', out: 'out', saved: 'kept' };

    // click-to-inspect: reveal the matching per-category transaction panel
    var card = chart.closest('.chart-card');
    var panels = card ? card.querySelectorAll('.cat-txns') : [];
    var hint = card ? card.querySelector('.cat-hint') : null;
    function select(dir, label) {
      var key = dir + ':' + label;
      var found = false;
      panels.forEach(function (d) {
        var match = d.dataset.cat === key;
        d.hidden = !match;
        if (match) found = true;
      });
      if (hint) hint.hidden = found;
      chart.querySelectorAll('.sankey-flow').forEach(function (f) {
        f.classList.toggle('selected', f.dataset.dir === dir && f.dataset.label === label);
      });
    }

    chart.querySelectorAll('.sankey-flow').forEach(function (p) {
      if (p.dataset.dir !== 'saved' && !p.dataset.skip) {
        p.addEventListener('click', function () { select(p.dataset.dir, p.dataset.label); });
        p.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(p.dataset.dir, p.dataset.label); }
        });
      }
      function show(e) {
        var dir = p.dataset.dir;
        var cents = Number(p.dataset.cents) * (dir === 'out' ? -1 : 1);
        var word = words[dir] + (p.dataset.pct ? ' · ' + p.dataset.pct + ' of flow' : '');
        fillTooltip(tip, p.dataset.label, [{ key: getComputedStyle(p).fill, label: word, value: fmtUSD(cents) }]);
        var rect = svg.getBoundingClientRect();
        var scale = rect.width / VBW;
        var vx = (e.clientX - rect.left) / scale;
        var vy = (e.clientY - rect.top) / scale;
        placeTooltip(chart, tip, svg, vx, Math.max(vy, 40));
      }
      function hide() { tip.hidden = true; }
      p.addEventListener('pointermove', show);
      p.addEventListener('pointerleave', hide);
      p.addEventListener('focus', function () {
        var r = p.getBoundingClientRect(), s = svg.getBoundingClientRect();
        show({ clientX: r.left + r.width / 2, clientY: Math.max(r.top, s.top) + 20 });
      });
      p.addEventListener('blur', hide);
    });
  }

  function initPie(chart) {
    var svg = chart.querySelector('svg');
    var tip = chart.querySelector('.tooltip');
    var VB = 240; // pie viewBox width
    chart.querySelectorAll('.pie-slice').forEach(function (p) {
      function show(e) {
        fillTooltip(tip, p.dataset.label, [{
          key: getComputedStyle(p).fill,
          label: Math.round(Number(p.dataset.frac) * 100) + '% of spending',
          value: fmtUSD(-Number(p.dataset.cents)),
        }]);
        var rect = svg.getBoundingClientRect();
        var scale = rect.width / VB;
        var vx = (e.clientX - rect.left) / scale;
        var vy = (e.clientY - rect.top) / scale;
        tip.hidden = false;
        var px = vx * scale, py = vy * scale;
        tip.style.left = Math.max(0, px - tip.offsetWidth / 2) + 'px';
        tip.style.top = Math.max(0, py - tip.offsetHeight - 12) + 'px';
      }
      function hide() { tip.hidden = true; }
      p.addEventListener('pointermove', show);
      p.addEventListener('pointerleave', hide);
      p.addEventListener('focus', function () {
        var r = p.getBoundingClientRect();
        show({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
      });
      p.addEventListener('blur', hide);
    });
  }

  function initDaily(chart) {
    var days = JSON.parse(chart.dataset.days);
    var svg = chart.querySelector('svg');
    var tip = chart.querySelector('.tooltip');
    function show(i) {
      var d = days[i];
      var rows = d.top.length
        ? d.top.map(function (t) { return { key: null, label: t.n, value: fmtUSD(-t.c) }; })
        : [{ key: null, label: 'no spending', value: '$0.00' }];
      fillTooltip(tip, d.l + ' · ' + fmtUSD(d.c) + ' spent', rows);
      placeTooltip(chart, tip, svg, d.cx, 40);
    }
    function hide() { tip.hidden = true; }
    chart.querySelectorAll('rect.hit').forEach(function (r) {
      var i = Number(r.dataset.i);
      r.addEventListener('pointermove', function () { show(i); });
      r.addEventListener('pointerleave', hide);
      r.addEventListener('focus', function () { show(i); });
      r.addEventListener('blur', hide);
    });
  }

  function init() {
    document.querySelectorAll('.chart[data-chart="daily"]').forEach(initDaily);
    document.querySelectorAll('.chart[data-chart="line"]').forEach(initLine);
    document.querySelectorAll('.chart[data-chart="flow"]').forEach(initFlow);
    document.querySelectorAll('.chart[data-chart="sankey"]').forEach(initSankey);
    document.querySelectorAll('.chart[data-chart="pie"]').forEach(initPie);
  }
  document.addEventListener('DOMContentLoaded', init);
  document.body.addEventListener('htmx:afterSwap', init);
})();
