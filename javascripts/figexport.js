// SPDX-License-Identifier: MIT
// "PNG" and "SVG" buttons of a figure card. PNG: the figure is redrawn at three times its screen
// size and saved with its title on a white ground, ready to paste in a report. SVG: the drawing
// calls of a redraw are recorded and written as vectors (heat maps stay images inside the file).
// The page's own export code still names and downloads the file; only what it hands over changes.
(function () {
  var SCALE = 3;          // drawn pixels per CSS pixel (about 290 dpi at 16 cm wide for a 600 px chart)
  var REDRAW_MS = 350;    // the pages redraw on 'resize' after a delay of up to 150 ms
  var busy = false;

  function titleOf(card) {
    var h = card.querySelector('h2, h3, h4');
    if (!h) return '';
    var c = h.cloneNode(true);
    c.querySelectorAll('.tt, .sp, button, select, label, input').forEach(function (e) { e.remove(); });
    return c.textContent.replace(/\s+/g, ' ').trim();
  }

  function wrap(c, title, width) {
    var rows = [], row = '';
    title.split(' ').filter(Boolean).forEach(function (w) {
      if (row && c.measureText(row + ' ' + w).width > width) { rows.push(row); row = w; } else row = row ? row + ' ' + w : w;
    });
    if (row) rows.push(row);
    return rows;
  }

  function frame(cv, title, k) {
    var pad = Math.round(16 * k), line = Math.round(22 * k), font = '600 ' + 15 * k + 'px "Space Grotesk", Inter, sans-serif';
    var out = document.createElement('canvas'), c = out.getContext('2d');
    c.font = font;
    var rows = wrap(c, title, cv.width);
    out.width = cv.width + 2 * pad;
    out.height = cv.height + 2 * pad + rows.length * line;
    c.fillStyle = '#fff';
    c.fillRect(0, 0, out.width, out.height);
    c.fillStyle = '#232220';
    c.font = font;                     // resizing a canvas resets its context
    c.textBaseline = 'top';
    rows.forEach(function (t, i) { c.fillText(t, pad, pad + i * line); });
    c.drawImage(cv, pad, pad + rows.length * line);
    return out;
  }

  // ---- recorder: canvas drawing calls -> SVG elements, in canvas pixels -----------------------
  function recorder() {
    var P = CanvasRenderingContext2D.prototype, undo = [], recs = new Map(), states = new WeakMap(), n = 0;
    var nativeURL = HTMLCanvasElement.prototype.toDataURL, nativeDraw = P.drawImage, nativePut = P.putImageData;
    // helper canvases use the native calls: the patched ones would record themselves for ever
    var f = function (v) { return Math.round(v * 100) / 100; };
    var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); };
    function rec(cv) { var r = recs.get(cv); if (!r) recs.set(cv, r = { body: [], defs: [] }); return r; }
    function st(c) { var s = states.get(c); if (!s) states.set(c, s = { d: '', clip: null, stack: [] }); return s; }
    function pt(c, x, y) { var m = c.getTransform(); return f(m.a * x + m.c * y + m.e) + ' ' + f(m.b * x + m.d * y + m.f); }
    function patch(obj, name, fn) {
      var old = obj[name];
      obj[name] = function () { var a = arguments, r = old.apply(this, a); fn.call(this, a, r); return r; };
      undo.push(function () { obj[name] = old; });
    }
    function scale(c) { var m = c.getTransform(); return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)); }
    function paint(c, attr, style) {
      if (typeof style === 'string') {
        var m = style.match(/^rgba\(([^,]+),([^,]+),([^,]+),([^)]+)\)/);
        return m ? attr + '="rgb(' + m[1] + ',' + m[2] + ',' + m[3] + ')" ' + attr + '-opacity="' + f(+m[4]) + '"' : attr + '="' + style + '"';
      }
      var id = 'p' + (++n), g = style && style._svg;
      if (!g) return attr + '="#888"';
      rec(c.canvas).defs.push(g(id, c));
      return attr + '="url(#' + id + ')"';
    }
    function add(c, el) {
      var s = st(c), a = c.globalAlpha < 1 ? ' opacity="' + f(c.globalAlpha) + '"' : '';
      rec(c.canvas).body.push(s.clip || a ? '<g' + (s.clip ? ' clip-path="url(#' + s.clip + ')"' : '') + a + '>' + el + '</g>' : el);
    }
    function fill(c, d, rule) { if (d) add(c, '<path d="' + d + '" ' + paint(c, 'fill', c.fillStyle) + (rule === 'evenodd' ? ' fill-rule="evenodd"' : '') + '/>'); }
    function stroke(c, d) {
      if (!d) return;
      var k = scale(c), dash = c.getLineDash();
      add(c, '<path d="' + d + '" fill="none" ' + paint(c, 'stroke', c.strokeStyle) + ' stroke-width="' + f(c.lineWidth * k) + '"' +
        (c.lineJoin !== 'miter' ? ' stroke-linejoin="' + c.lineJoin + '"' : '') + (c.lineCap !== 'butt' ? ' stroke-linecap="' + c.lineCap + '"' : '') +
        (dash.length ? ' stroke-dasharray="' + dash.map(function (v) { return f(v * k); }).join(' ') + '"' : '') + '/>');
    }
    function rect(c, x, y, w, h) { return 'M' + pt(c, x, y) + 'L' + pt(c, x + w, y) + 'L' + pt(c, x + w, y + h) + 'L' + pt(c, x, y + h) + 'Z'; }
    function arc(c, x, y, rx, ry, rot, a0, a1, ccw) {
      // Bezier pieces of at most 45 degrees (radius error below 1e-5), so any transform applies.
      var T = 2 * Math.PI, da = a1 - a0;
      if (!ccw) da = da >= T ? T : ((da % T) + T) % T; else da = -da >= T ? -T : -(((-da % T) + T) % T);
      var m = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 4))), h = da / m, k = 4 / 3 * Math.tan(h / 4), s = st(c);
      var co = Math.cos(rot), si = Math.sin(rot), P2 = function (u, v) { return pt(c, x + rx * u * co - ry * v * si, y + rx * u * si + ry * v * co); };
      s.d += (s.d ? 'L' : 'M') + P2(Math.cos(a0), Math.sin(a0));
      for (var i = 0; i < m; i++) {
        var p = a0 + i * h, q = p + h;
        s.d += 'C' + P2(Math.cos(p) - k * Math.sin(p), Math.sin(p) + k * Math.cos(p)) + ' ' + P2(Math.cos(q) + k * Math.sin(q), Math.sin(q) - k * Math.cos(q)) + ' ' + P2(Math.cos(q), Math.sin(q));
      }
    }
    function text(c, a, outline) {
      var font = c.font.match(/^(.*?)([\d.]+)px (.*)$/), size = font ? +font[2] : 12, m = c.getTransform();
      var head = font ? font[1] : '', weight = (head.match(/\b(bold|[1-9]00)\b/) || [])[1];
      var x = a[1], y = a[2] + size * ({ top: 0.8, hanging: 0.8, middle: 0.35, bottom: -0.22, ideographic: -0.22 }[c.textBaseline] || 0);
      var anchor = { center: 'middle', right: 'end', end: 'end' }[c.textAlign];
      var squeeze = a[3] !== undefined && c.measureText(a[0]).width > a[3];
      add(c, '<text transform="matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map(f).join(' ') + ')" x="' + f(x) + '" y="' + f(y) + '" font-size="' + size + '" font-family="' +
        esc((font ? font[3] : 'sans-serif').replace(/"/g, "'")) + '"' + (weight ? ' font-weight="' + weight + '"' : '') + (/italic/.test(head) ? ' font-style="italic"' : '') +
        (anchor ? ' text-anchor="' + anchor + '"' : '') + (squeeze ? ' textLength="' + f(a[3]) + '" lengthAdjust="spacingAndGlyphs"' : '') + ' xml:space="preserve" ' +
        (outline ? 'fill="none" ' + paint(c, 'stroke', c.strokeStyle) + ' stroke-width="' + c.lineWidth + '"' : paint(c, 'fill', c.fillStyle)) + '>' + esc(a[0]) + '</text>');
    }
    function image(c, a) {
      var src = a[0], sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height, v = a.length;
      var s = v === 9 ? [a[1], a[2], a[3], a[4]] : [0, 0, sw, sh];
      var d = v === 9 ? [a[5], a[6], a[7], a[8]] : [a[1], a[2], v === 5 ? a[3] : sw, v === 5 ? a[4] : sh];
      var inner = recs.get(src), content;
      if (inner && inner.body.length) content = (inner.defs.length ? '<defs>' + inner.defs.join('') + '</defs>' : '') + inner.body.join('');
      else {
        var t = document.createElement('canvas'); t.width = sw; t.height = sh;
        nativeDraw.call(t.getContext('2d'), src, 0, 0);
        content = '<image width="' + sw + '" height="' + sh + '" style="image-rendering:pixelated" href="' + nativeURL.call(t) + '"/>';
      }
      var m = c.getTransform(), smooth = c.imageSmoothingEnabled;
      add(c, '<g transform="matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map(f).join(' ') + ')"><svg x="' + f(d[0]) + '" y="' + f(d[1]) + '" width="' + f(d[2]) + '" height="' + f(d[3]) +
        '" viewBox="' + s.map(f).join(' ') + '" preserveAspectRatio="none">' + (smooth ? content.replace('style="image-rendering:pixelated" ', '') : content) + '</svg></g>');
    }

    patch(P, 'save', function () { var s = st(this); s.stack.push(s.clip); });
    patch(P, 'restore', function () { var s = st(this); if (s.stack.length) s.clip = s.stack.pop(); });
    patch(P, 'beginPath', function () { st(this).d = ''; });
    patch(P, 'closePath', function () { st(this).d += 'Z'; });
    patch(P, 'moveTo', function (a) { st(this).d += 'M' + pt(this, a[0], a[1]); });
    patch(P, 'lineTo', function (a) { var s = st(this); s.d += (s.d ? 'L' : 'M') + pt(this, a[0], a[1]); });
    patch(P, 'bezierCurveTo', function (a) { st(this).d += 'C' + pt(this, a[0], a[1]) + ' ' + pt(this, a[2], a[3]) + ' ' + pt(this, a[4], a[5]); });
    patch(P, 'quadraticCurveTo', function (a) { st(this).d += 'Q' + pt(this, a[0], a[1]) + ' ' + pt(this, a[2], a[3]); });
    patch(P, 'arcTo', function (a) { var s = st(this); s.d += (s.d ? 'L' : 'M') + pt(this, a[0], a[1]) + 'L' + pt(this, a[2], a[3]); });   // corner kept sharp
    patch(P, 'rect', function (a) { st(this).d += rect(this, a[0], a[1], a[2], a[3]); });
    if (P.roundRect) patch(P, 'roundRect', function (a) { st(this).d += rect(this, a[0], a[1], a[2], a[3]); });
    patch(P, 'arc', function (a) { arc(this, a[0], a[1], a[2], a[2], 0, a[3], a[4], a[5]); });
    patch(P, 'ellipse', function (a) { arc(this, a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]); });
    patch(P, 'fill', function (a) { fill(this, st(this).d, typeof a[0] === 'string' ? a[0] : a[1]); });
    patch(P, 'stroke', function () { stroke(this, st(this).d); });
    patch(P, 'clip', function () {
      var s = st(this), id = 'c' + (++n);
      rec(this.canvas).defs.push('<clipPath id="' + id + '"' + (s.clip ? ' clip-path="url(#' + s.clip + ')"' : '') + '><path d="' + s.d + '"/></clipPath>');
      s.clip = id;
    });
    patch(P, 'fillRect', function (a) { fill(this, rect(this, a[0], a[1], a[2], a[3])); });
    patch(P, 'strokeRect', function (a) { stroke(this, rect(this, a[0], a[1], a[2], a[3])); });
    patch(P, 'clearRect', function (a) {
      var m = this.getTransform(), cv = this.canvas;
      if (a[0] <= 0 && a[1] <= 0 && a[2] * m.a >= cv.width - 1 && a[3] * m.d >= cv.height - 1) { recs.delete(cv); states.delete(this); }
      else add(this, '<path d="' + rect(this, a[0], a[1], a[2], a[3]) + '" fill="#fff"/>');
    });
    patch(P, 'fillText', function (a) { text(this, a, false); });
    patch(P, 'strokeText', function (a) { text(this, a, true); });
    patch(P, 'drawImage', function (a) { image(this, a); });
    patch(P, 'putImageData', function (a) {
      var t = document.createElement('canvas'); t.width = a[0].width; t.height = a[0].height;
      nativePut.call(t.getContext('2d'), a[0], 0, 0);
      add(this, '<image x="' + a[1] + '" y="' + a[2] + '" width="' + t.width + '" height="' + t.height + '" href="' + nativeURL.call(t) + '"/>');
    });
    ['createLinearGradient', 'createRadialGradient'].forEach(function (name) {
      patch(P, name, function (a, g) {
        var stops = [], add0 = g.addColorStop, m = this.getTransform(), linear = name === 'createLinearGradient', v = [].slice.call(a);
        g.addColorStop = function (o, col) { stops.push('<stop offset="' + o + '" stop-color="' + col + '"/>'); add0.call(g, o, col); };
        g._svg = function (id) {
          var t = ' gradientUnits="userSpaceOnUse" gradientTransform="matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].map(f).join(' ') + ')"';
          return linear ? '<linearGradient id="' + id + '" x1="' + v[0] + '" y1="' + v[1] + '" x2="' + v[2] + '" y2="' + v[3] + '"' + t + '>' + stops.join('') + '</linearGradient>'
            : '<radialGradient id="' + id + '" fx="' + v[0] + '" fy="' + v[1] + '" cx="' + v[3] + '" cy="' + v[4] + '" r="' + v[5] + '"' + t + '>' + stops.join('') + '</radialGradient>';
        };
      });
    });
    patch(P, 'createPattern', function (a, p) {
      var src = a[0], url = src.toDataURL ? nativeURL.call(src) : src.src, w = src.width, h = src.height;
      if (p) p._svg = function (id) { return '<pattern id="' + id + '" patternUnits="userSpaceOnUse" width="' + w + '" height="' + h + '"><image width="' + w + '" height="' + h + '" href="' + url + '"/></pattern>'; };
    });
    // setting a canvas size wipes it: forget what was recorded
    ['width', 'height'].forEach(function (k) {
      var proto = HTMLCanvasElement.prototype, d = Object.getOwnPropertyDescriptor(proto, k);
      Object.defineProperty(proto, k, { configurable: true, enumerable: true, get: d.get, set: function (v) { recs.delete(this); var c = this.getContext('2d'); if (c) states.delete(c); d.set.call(this, v); } });
      undo.push(function () { Object.defineProperty(proto, k, d); });
    });

    return {
      stop: function () { while (undo.length) undo.pop()(); },
      svg: function (cv, title, k) {                    // k: canvas pixels per CSS pixel
        var r = recs.get(cv);
        if (!r || !r.body.length) return null;
        var pad = 16 * k, line = 22 * k;
        var c = document.createElement('canvas').getContext('2d');
        c.font = '600 ' + 15 * k + 'px "Space Grotesk", Inter, sans-serif';
        var rows = wrap(c, title, cv.width), W = f(cv.width + 2 * pad), H = f(cv.height + 2 * pad + rows.length * line);
        return '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="' + f(W / k) + '" height="' + f(H / k) + '" viewBox="0 0 ' + W + ' ' + H + '">' +
          '<rect width="100%" height="100%" fill="#fff"/>' +
          rows.map(function (t, i) { return '<text x="' + f(pad) + '" y="' + f(pad + i * line + 13 * k) + '" font-family="\'Space Grotesk\', Inter, sans-serif" font-weight="600" font-size="' + 15 * k + '" fill="#232220">' + esc(t) + '</text>'; }).join('') +
          '<svg x="' + f(pad) + '" y="' + f(pad + rows.length * line) + '" width="' + cv.width + '" height="' + cv.height + '" overflow="hidden">' +
          (r.defs.length ? '<defs>' + r.defs.join('') + '</defs>' : '') + r.body.join('') + '</svg></svg>';
      }
    };
  }

  function setRatio(v) {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: function () { return v; } });
    window.dispatchEvent(new Event('resize'));
  }

  function save(b, card, vector) {
    busy = true;
    var own = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio'), ratio = window.devicePixelRatio || 1;
    var tape = vector ? recorder() : null, drawn = 1;
    // a ratio other than the current one, so that every page really redraws (some skip an unchanged size)
    drawn = ratio === SCALE ? SCALE + 1 : Math.max(SCALE, ratio);
    setRatio(drawn);
    setTimeout(function () {
      var proto = HTMLCanvasElement.prototype, toBlob = proto.toBlob, toDataURL = proto.toDataURL, click = HTMLAnchorElement.prototype.click;
      try {
        if (!b.isConnected && b.dataset.png) {       // some pages rebuild their cards on redraw
          var again = document.querySelector('[data-png="' + b.dataset.png + '"]');
          if (again) { b = again; card = b.closest('.card'); }
        }
        var cv = card.querySelector('canvas'), title = titleOf(card);
        var k = cv && cv.clientWidth ? cv.width / cv.clientWidth : ratio;   // what the page really drew
        if (vector) {
          proto.toBlob = function (done) {
            var s = tape.svg(this, title, drawn);
            if (s) done(new Blob([s], { type: 'image/svg+xml' }));
            else window.alert('This figure is empty: load data or an example first.');
          };
          proto.toDataURL = function () { return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(tape.svg(this, title, drawn) || ''); };
          HTMLAnchorElement.prototype.click = function () { if (this.download) this.download = this.download.replace(/\.png$/i, '.svg'); click.call(this); };
        } else {
          proto.toBlob = function (done, type, q) { toBlob.call(frame(this, title, k), done, type, q); };
          proto.toDataURL = function (type, q) { return toDataURL.call(frame(this, title, k), type, q); };
        }
        b.setAttribute('data-framing', '');
        b.click();
      } finally {
        b.removeAttribute('data-framing');
        proto.toBlob = toBlob;
        proto.toDataURL = toDataURL;
        HTMLAnchorElement.prototype.click = click;
        if (tape) tape.stop();
        if (own) Object.defineProperty(window, 'devicePixelRatio', own); else delete window.devicePixelRatio;
        window.dispatchEvent(new Event('resize'));
        busy = false;
      }
    }, REDRAW_MS);
  }

  function isPng(b) { return b && b.textContent.trim() === 'PNG' && b.closest('.card') && b.closest('.card').querySelector('canvas'); }

  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button');
    if (!b || b.hasAttribute('data-framing')) return;
    var vector = b.hasAttribute('data-figsvg'), png = vector ? b.previousElementSibling : b;
    if (!isPng(png)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (!busy) save(png, png.closest('.card'), vector);
  }, true);

  // an "SVG" button after every "PNG" one, also on cards the page builds later
  function addButtons() {
    document.querySelectorAll('.card button').forEach(function (b) {
      if (!isPng(b) || (b.nextElementSibling && b.nextElementSibling.hasAttribute('data-figsvg'))) return;
      var s = document.createElement('button');
      s.type = 'button';
      s.className = b.className;
      s.textContent = 'SVG';
      s.setAttribute('data-figsvg', '');
      b.after(s);
    });
  }
  addButtons();
  new MutationObserver(addButtons).observe(document.body, { childList: true, subtree: true });
})();
