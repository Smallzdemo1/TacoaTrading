(function () {
  'use strict';

  var cfg = window.TACOA_SUPABASE;
  var db = window.supabase.createClient(cfg.url, cfg.anonKey);

  var panel = document.getElementById('panel');
  var loginView = document.getElementById('login-view');
  var appView = document.getElementById('app-view');
  var toastEl = document.getElementById('toast');

  var products = [];
  var current = 'overview';
  var editing = null;
  var toastTimer = null;

  // ---------------------------------------------------------------- helpers

  var moneyFmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  function money(n) { return moneyFmt.format(Number(n) || 0); }
  function fmtDate(d) {
    return new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  }
  function pct(n) { return (Math.round(n * 10) / 10) + '%'; }
  // Quantities are square metres, shown with up to 2 decimals.
  function qtyFmt(n) { return (Math.round((Number(n) || 0) * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 }); }

  // Glass is stocked in sqm, aluminium profiles in metres, accessories in whole pieces.
  var UNITS = { glass: 'sqm', profile: 'm', accessory: 'pcs' };
  var KIND_LABELS = { glass: 'Glass', profile: 'Aluminium profile', accessory: 'Accessory' };
  var KIND_GROUPS = { glass: 'Glass', profile: 'Aluminium profiles', accessory: 'Accessories' };
  function unitOf(kind) { return UNITS[kind] || 'sqm'; }
  function qtyUnit(n, kind) {
    if (kind === 'accessory') return qtyFmt(n) + (Number(n) === 1 ? ' pc' : ' pcs');
    return qtyFmt(n) + ' ' + unitOf(kind);
  }
  function priceUnit(n, kind) { return money(n) + (kind === 'accessory' ? ' each' : ' / ' + unitOf(kind)); }
  // Colours are usually part of the name already; add it only when it isn't.
  function productName(p) {
    var c = String(p.colour || '').trim();
    return c && String(p.product_name).toLowerCase().indexOf(c.toLowerCase()) === -1 ? p.product_name + ' (' + c + ')' : p.product_name;
  }

  // Whole sheets (glass) and full lengths (profiles) have a fixed price per sheet / length (inventory.whole_price).
  // wholeSize: sqm per sheet or metres per length; 0 when the product isn't sold whole.
  function wholeSize(p) {
    if (!p) return 0;
    var k = p.kind || 'glass';
    if (k === 'glass') return Number(p.sheet_width_mm) * Number(p.sheet_height_mm) / 1e6;
    if (k === 'profile' && Number(p.length_mm) > 0) return Number(p.length_mm) / 1000;
    return 0;
  }
  function wholePriceOf(p) {
    if (Number(p.whole_price) > 0) return Number(p.whole_price);
    var s = wholeSize(p);
    return s && Number(p.selling_price) > 0 ? Math.ceil(Number(p.selling_price) * s - 1e-9) : 0;
  }
  function wholeWord(kind, n) { return (kind === 'profile' ? 'length' : 'sheet') + (n === 1 ? '' : 's'); }
  // A sale / quote line's amount, quantity text and price text, whether sold whole or by measure.
  function lineAmount(l) {
    return l.whole_qty ? Math.round(l.whole_qty * l.whole_price * 100) / 100 : Math.round(l.qty * l.price * 100) / 100;
  }
  function lineQtyText(qty, kind, wholeQty) { return wholeQty ? wholeQty + ' ' + wholeWord(kind, wholeQty) : qtyUnit(qty, kind); }
  function linePriceText(price, kind, wholeQty, wholePrice) {
    return wholeQty ? money(wholePrice) + ' / ' + wholeWord(kind, 1) : priceUnit(price, kind);
  }

  // Builds DOM nodes with text only (never innerHTML), so stored data cannot inject markup.
  function h(tag, props) {
    var node = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'class') node.className = v;
      else if (k.indexOf('on') === 0) node.addEventListener(k.slice(2), v);
      else if (k === 'value') node.value = v;
      else node.setAttribute(k, v === true ? '' : v);
    });
    Array.prototype.slice.call(arguments, 2).forEach(function add(kid) {
      if (Array.isArray(kid)) { kid.forEach(add); return; }
      if (kid === null || kid === undefined || kid === false) return;
      node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    });
    return node;
  }

  function field(label, input) { return h('label', { class: 'field' }, h('span', {}, label), input); }

  function table(headers, rows, numCols) {
    numCols = numCols || [];
    if (!rows.length) return h('p', { class: 'empty' }, 'Nothing here yet.');
    return h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, headers.map(function (t, i) {
        return h('th', { class: numCols.indexOf(i) > -1 ? 'num' : '' }, t);
      }))),
      h('tbody', {}, rows.map(function (cells) {
        var cls = cells.rowClass || '';
        return h('tr', { class: cls }, cells.map(function (c, i) {
          // data-label lets phones show each row as a card of "label: value" lines
          return h('td', { class: numCols.indexOf(i) > -1 ? 'num' : '', 'data-label': headers[i] || null }, c);
        }));
      }))
    ));
  }

  function card(title) {
    var kids = Array.prototype.slice.call(arguments, 1);
    return h('section', { class: 'card' }, title ? h('h3', {}, title) : null, kids);
  }

  function stat(label, value, sub, tone) {
    return h('div', { class: 'stat' },
      h('div', { class: 'label' }, label),
      h('div', { class: 'value ' + (tone || '') }, value),
      sub ? h('div', { class: 'sub' }, sub) : null);
  }

  function toast(message, kind) {
    toastEl.textContent = message;
    toastEl.className = 'toast' + (kind === 'error' ? ' error' : '');
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 4500);
  }

  function must(result) {
    if (result.error) throw result.error;
    return result.data;
  }

  function productSelect(showStock) {
    var sel = h('select', { required: true },
      h('option', { value: '' }, 'Select a product…'),
      Object.keys(KIND_GROUPS).map(function (k) {
        var list = products.filter(function (p) { return (p.kind || 'glass') === k && !p.archived_at; });
        if (!list.length) return null;
        return h('optgroup', { label: KIND_GROUPS[k] }, list.map(function (p) {
          return h('option', { value: p.id },
            productName(p) + (showStock ? ' (' + qtyUnit(p.stock_on_hand, p.kind) + ' in stock)' : ''));
        }));
      }));
    return sel;
  }

  function productById(id) {
    return products.filter(function (p) { return p.id === id; })[0];
  }

  // Shop-till style product tiles above the "add a line" row: tap a tile to choose it.
  // Search and type chips narrow the list; the dropdown below stays in step for anyone who prefers it.
  function productPicker(select, stockLeft, withPrice) {
    var filterKind = '';
    var search = h('input', { type: 'search', placeholder: 'Search products (e.g. grey 4)', 'aria-label': 'Search products' });
    var chips = h('div', { class: 'picker-chips' });
    var grid = h('div', { class: 'picker-grid', role: 'listbox', 'aria-label': 'Products' });

    function drawChips() {
      chips.replaceChildren.apply(chips, [['', 'All']].concat(Object.keys(KIND_GROUPS).map(function (k) { return [k, KIND_GROUPS[k]]; }))
        .map(function (c) {
          return h('button', { type: 'button', class: 'chip' + (filterKind === c[0] ? ' on' : ''), onclick: function () {
            filterKind = c[0]; drawChips(); draw();
          } }, c[1]);
        }));
    }

    function draw() {
      var words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      var list = products.filter(function (p) {
        if (p.archived_at) return false;
        if (filterKind && (p.kind || 'glass') !== filterKind) return false;
        var text = (productName(p) + ' ' + p.category).toLowerCase();
        return words.every(function (w) { return text.indexOf(w) > -1; });
      });
      grid.replaceChildren.apply(grid, list.length ? list.map(function (p) {
        var k = p.kind || 'glass';
        var left = stockLeft ? stockLeft(p) : Number(p.stock_on_hand);
        var out = stockLeft && !(left > 0);
        return h('button', { type: 'button', role: 'option', 'aria-selected': select.value === p.id ? 'true' : 'false',
          class: 'tile tile-' + k + (select.value === p.id ? ' on' : '') + (out ? ' out' : ''),
          onclick: function () {
            select.value = p.id;
            select.dispatchEvent(new Event('change'));
          } },
          h('span', { class: 'tile-name' }, productName(p)),
          h('span', { class: 'tile-meta' }, out ? 'Out of stock' : qtyUnit(Math.max(left, 0), k)),
          withPrice && wholeSize(p) && wholePriceOf(p) > 0
            ? h('span', { class: 'tile-meta' }, money(wholePriceOf(p)) + ' / ' + wholeWord(k, 1))
            : withPrice && Number(p.selling_price) > 0 ? h('span', { class: 'tile-meta' }, priceUnit(p.selling_price, k)) : null);
      }) : [h('p', { class: 'empty' }, 'No products match.')]);
    }

    search.addEventListener('input', draw);
    search.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      var first = grid.querySelector('.tile');
      if (first) first.click();
    });
    drawChips();
    draw();
    return {
      el: h('div', { class: 'picker' }, h('div', { class: 'picker-bar' }, search, chips), grid),
      sync: draw,
      focus: function () { search.focus(); }
    };
  }

  // The "add a line" row shared by Sales, Quotes and fabrication jobs.
  // Glass (sqm): whole sheets at the selling price or cut to size at the cut price.
  // Aluminium profiles (m): full lengths at the selling price or cut to length at the cut price.
  // Accessories: whole pieces at the selling price.
  // onAdd({ product_id, name, qty, price, detail, kind }); stockLeft(p) returns what is still sellable, or null for no check.
  // opts.noPrice: for job materials, which are costed rather than priced.
  function itemEntry(onAdd, stockLeft, opts) {
    var withPrice = !(opts && opts.noPrice);
    var product = productSelect(true);
    product.required = false; // part of the add-item row, not of the final submit
    var mode = h('select', {});
    var count = h('input', { type: 'number', min: '1', step: '1', value: '1' });
    var width = h('input', { type: 'number', min: '1', step: '1', placeholder: 'e.g. 890' });
    var height = h('input', { type: 'number', min: '1', step: '1', placeholder: 'e.g. 500' });
    var pieces = h('input', { type: 'number', min: '1', step: '1', value: '1' });
    var price = h('input', { type: 'number', min: '0', step: '0.01' });
    var info = h('p', { class: 'hint' }, '');
    var fMode = field('Sold as', mode);
    var fCount = field('Number of sheets', count);
    var fWidth = field('Piece width (mm)', width);
    var fHeight = field('Piece height (mm)', height);
    var fPieces = field('Number of pieces', pieces);
    var fPrice = field('Price per sqm ($)', price);

    function round2(n) { return Math.round(n * 100) / 100; }
    function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
    function setLabel(f, text) { f.firstChild.textContent = text; }
    function kind() { var p = productById(product.value); return p ? (p.kind || 'glass') : 'glass'; }
    // Whole sheets / full lengths are priced per sheet or length, not per sqm or metre.
    function isWhole() { return withPrice && (mode.value === 'sheet' || mode.value === 'full'); }

    function setModes() {
      var k = kind();
      var p = productById(product.value);
      var prev = mode.value;
      // Profiles without a set length (rubbers, seals) are only sold by the metre.
      var list = k === 'profile' ? (p && Number(p.length_mm) > 0 ? [['full', 'Full lengths'], ['cut', 'Cut to length']] : [['cut', 'By the metre']])
        : k === 'accessory' ? [['each', 'Pieces']]
        : [['sheet', 'Whole sheets'], ['cut', 'Cut to size']];
      mode.replaceChildren.apply(mode, list.map(function (o) { return h('option', { value: o[0] }, o[1]); }));
      if (list.some(function (o) { return o[0] === prev; })) mode.value = prev;
    }

    function layout() {
      var k = kind();
      var cut = mode.value === 'cut';
      fMode.style.display = k === 'accessory' ? 'none' : '';
      fCount.style.display = cut ? 'none' : '';
      setLabel(fCount, k === 'profile' ? 'Number of lengths' : k === 'accessory' ? 'Number of pieces' : 'Number of sheets');
      fWidth.style.display = cut ? '' : 'none';
      setLabel(fWidth, k === 'profile' ? 'Cut length (mm)' : 'Piece width (mm)');
      fHeight.style.display = cut && k === 'glass' ? '' : 'none';
      fPieces.style.display = cut ? '' : 'none';
      fPrice.style.display = withPrice ? '' : 'none';
      setLabel(fPrice, isWhole() ? 'Price per ' + wholeWord(k, 1) + ' ($)'
        : k === 'accessory' ? 'Price each ($)' : 'Price per ' + unitOf(k) + ' ($)');
    }

    // Works out the quantity in stock units and the wording for the current inputs; { error } when they are not usable.
    function calc() {
      var p = productById(product.value);
      if (!p) return { error: 'Choose a product.' };
      var k = p.kind || 'glass';
      var n, qty, detail = null;
      if (k === 'accessory') {
        n = parseInt(count.value, 10);
        if (!(n >= 1)) return { error: 'Enter the number of pieces.' };
        qty = n;
      } else if (k === 'profile') {
        var len = Number(p.length_mm) || 0;
        if (mode.value === 'cut') {
          var c = parseInt(width.value, 10);
          n = parseInt(pieces.value, 10);
          if (!(c >= 1 && n >= 1)) return { error: 'Enter the cut length and how many pieces.' };
          if (len && c > len) return { error: 'That piece is longer than a ' + len + ' mm length.' };
          qty = round2(n * c / 1000);
          detail = plural(n, 'cut piece', 'cut pieces') + ' of ' + c + ' mm';
        } else {
          if (!len) return { error: 'Set the full length of this profile under Inventory first.' };
          n = parseInt(count.value, 10);
          if (!(n >= 1)) return { error: 'Enter the number of lengths.' };
          qty = round2(n * len / 1000);
          detail = plural(n, 'full length', 'full lengths') + ' (' + len + ' mm)';
        }
      } else {
        var sw = Number(p.sheet_width_mm), sh = Number(p.sheet_height_mm);
        if (mode.value === 'cut') {
          var w = parseInt(width.value, 10), l = parseInt(height.value, 10);
          n = parseInt(pieces.value, 10);
          if (!(w >= 1 && l >= 1 && n >= 1)) return { error: 'Enter the piece size and how many pieces.' };
          if (Math.min(w, l) > Math.min(sw, sh) || Math.max(w, l) > Math.max(sw, sh)) {
            return { error: 'That piece is bigger than a ' + sw + ' x ' + sh + ' mm sheet.' };
          }
          qty = round2(n * w * l / 1e6);
          detail = plural(n, 'cut piece', 'cut pieces') + ' of ' + w + ' x ' + l + ' mm';
        } else {
          n = parseInt(count.value, 10);
          if (!(n >= 1)) return { error: 'Enter the number of sheets.' };
          qty = round2(n * sw * sh / 1e6);
          detail = plural(n, 'whole sheet', 'whole sheets') + ' (' + sw + ' x ' + sh + ' mm)';
        }
      }
      if (!(qty > 0)) return { error: 'That quantity is too small.' };
      return { p: p, kind: k, qty: qty, detail: detail, n: n, whole: isWhole() };
    }

    function defaultPrice() {
      var p = productById(product.value);
      var v = 0;
      if (p) {
        if (isWhole()) v = wholePriceOf(p);
        else {
          v = Number(mode.value === 'cut' ? p.cut_price : p.selling_price);
          if (!(v > 0) && mode.value === 'cut') v = Number(p.selling_price);
        }
      }
      price.value = v > 0 ? v : '';
    }

    function refresh() {
      layout();
      var c = calc();
      var pr = parseFloat(price.value);
      if (c.error) { info.textContent = ''; return; }
      info.textContent = '= ' + qtyUnit(c.qty, c.kind) +
        (withPrice
          ? (pr >= 0 ? ' \u00b7 ' + money(round2((c.whole ? c.n : c.qty) * pr)) : '')
          : ' \u00b7 cost about ' + money(round2(c.qty * Number(c.p.unit_cost))));
    }

    function add() {
      var c = calc();
      if (c.error) { toast(c.error, 'error'); return; }
      var pr = parseFloat(price.value);
      if (withPrice && !(pr >= 0)) {
        toast(c.whole ? 'Enter the price per ' + wholeWord(c.kind, 1) + '.' : c.kind === 'accessory' ? 'Enter the price each.' : 'Enter the price per ' + unitOf(c.kind) + '.', 'error');
        return;
      }
      var left = stockLeft ? stockLeft(c.p) : null;
      if (left !== null && c.qty > left + 1e-9) {
        toast('Only ' + qtyUnit(Math.max(left, 0), c.kind) + ' of ' + productName(c.p) + ' left to sell.', 'error');
        return;
      }
      onAdd({ product_id: c.p.id, name: productName(c.p), qty: c.qty, price: withPrice ? (c.whole ? round2(c.n * pr / c.qty) : pr) : null,
        detail: c.detail, kind: c.kind, unit_cost: Number(c.p.unit_cost),
        whole_qty: c.whole ? c.n : null, whole_price: c.whole ? round2(pr) : null });
      product.value = ''; count.value = '1'; width.value = ''; height.value = ''; pieces.value = '1'; price.value = '';
      setModes();
      refresh();
      picker.sync();
      picker.focus();
    }

    var picker = productPicker(product, stockLeft, withPrice);
    product.addEventListener('change', function () {
      setModes(); defaultPrice(); refresh(); picker.sync();
      var first = [fCount, fWidth].filter(function (f) { return f.style.display !== 'none'; })[0];
      if (first) { var inp = first.querySelector('input'); inp.focus(); inp.select(); }
    });
    mode.addEventListener('change', function () { defaultPrice(); refresh(); });
    [count, width, height, pieces, price].forEach(function (el) {
      el.addEventListener('input', refresh);
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    });

    var el = h('div', {},
      picker.el,
      h('div', { class: 'form-grid' },
        field('Product', product), fMode, fCount, fWidth, fHeight, fPieces, fPrice,
        h('div', {}, h('button', { type: 'button', class: 'btn btn-small', onclick: add }, withPrice ? 'Add item' : 'Add material'))),
      info);
    setModes();
    refresh();
    return el;
  }

  // Item name plus how it was sold, for tables.
  function itemLabel(name, detail) {
    return detail ? h('div', {}, name, h('div', { class: 'muted' }, detail)) : name;
  }

  function numberInput(opts) {
    return h('input', Object.assign({ type: 'number', required: true }, opts));
  }

  // Runs a form action: disables the button, reports errors, refreshes the current tab.
  function submitHandler(action, okMessage) {
    return function (e) {
      e.preventDefault();
      var form = e.currentTarget;
      var btn = form.querySelector('button[type=submit]');
      btn.disabled = true;
      Promise.resolve().then(function () { return action(form); }).then(function () {
        toast(okMessage, 'ok');
        return showTab(current);
      }).catch(function (err) {
        toast((err && err.message) || 'Something went wrong.', 'error');
        btn.disabled = false;
      });
    };
  }

  // Settings edited in the admin (terms & conditions, deposit %). Loaded by the tabs that print quotes.
  var settings = {};
  function loadSettings() {
    return db.from('settings').select('key, value').then(function (r) {
      must(r).forEach(function (s) { settings[s.key] = s.value; });
    });
  }
  function depositPct() {
    var n = parseInt(settings.deposit_percent, 10);
    return n >= 0 && n <= 100 ? n : 50;
  }
  // One term per line; {deposit} becomes the deposit percentage.
  function termsLines(key) {
    return String(settings[key] || '').replace(/\{deposit\}/g, String(depositPct()))
      .split(/\r?\n/).map(function (t) { return t.trim(); }).filter(Boolean);
  }

  // Collapsible editor for a terms text (and the deposit % on the fabrication terms).
  function termsCard(key, title, intro, withDeposit) {
    var text = h('textarea', { rows: '11', maxlength: 5000 });
    text.value = settings[key] || '';
    var dep = withDeposit ? numberInput({ min: '0', max: '100', step: '1', value: String(depositPct()) }) : null;
    var form = h('form', { onsubmit: submitHandler(function () {
      var jobs = [db.rpc('save_setting', { p_key: key, p_value: text.value }).then(must)];
      if (dep) jobs.push(db.rpc('save_setting', { p_key: 'deposit_percent', p_value: String(parseInt(dep.value, 10)) }).then(must));
      return Promise.all(jobs);
    }, 'Terms saved. New PDFs will use them.') },
      h('p', { class: 'hint', style: 'margin-top:0' }, intro),
      dep ? h('div', { class: 'form-grid' }, field('Deposit before work starts (%)', dep)) : null,
      field('Terms (one per line; they are numbered on the PDF)', text),
      withDeposit ? h('p', { class: 'hint' }, 'Write {deposit} where the deposit % should appear.') : null,
      h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Save terms')));
    return h('section', { class: 'card' },
      h('details', {}, h('summary', { class: 'terms-summary' }, title), form));
  }

  function loadProducts() {
    return db.from('inventory').select('*').order('product_name').then(function (r) {
      products = must(r);
    });
  }

  // ------------------------------------------------------------------- voids
  // Records are never deleted. A void reverses the stock and money effect and
  // keeps the reason in the voids table.
  var VOID_EMBED = 'voids(reason, voided_by, voided_at)';

  function canVoid(row) {
    return !row.voided_at;
  }

  // Opens a dialog that requires a reason, then calls the void (or cancel) function.
  // opts: { title, details: [text], effect, rpc, params, heading?, confirmLabel?, reasonLabel?, done? }
  function openVoidDialog(opts) {
    var reason = h('textarea', { required: true, minlength: 5, maxlength: 500, rows: 3,
      placeholder: opts.placeholder || 'e.g. Wrong quantity entered, should have been 12 sqm' });
    var error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    var confirmBtn = h('button', { type: 'submit', class: 'btn btn-danger' }, opts.confirmLabel || 'Void');
    var dlg = h('dialog', { class: 'void-dialog' });

    function close() { dlg.close(); }
    dlg.addEventListener('close', function () { dlg.remove(); });

    dlg.append(h('form', { onsubmit: function (e) {
      e.preventDefault();
      var text = reason.value.trim();
      if (text.length < 5) { error.textContent = 'Please explain why (at least 5 characters).'; error.hidden = false; return; }
      confirmBtn.disabled = true;
      error.hidden = true;
      db.rpc(opts.rpc, Object.assign({ p_reason: text }, opts.params, opts.moreParams ? opts.moreParams() : {})).then(must).then(function () {
        close();
        toast(opts.done || opts.title + ' voided. The reason has been saved.', 'ok');
        return showTab(current);
      }).catch(function (err) {
        error.textContent = (err && err.message) || 'Could not void this record.';
        error.hidden = false;
        confirmBtn.disabled = false;
      });
    } },
      h('h3', {}, opts.heading || 'Void ' + opts.title.toLowerCase()),
      h('ul', { class: 'void-details' }, opts.details.map(function (d) { return h('li', {}, d); })),
      h('p', { class: 'hint' }, opts.effect),
      opts.fields || null,
      field(opts.reasonLabel || 'Reason for voiding (kept for audit)', reason),
      error,
      h('div', { class: 'form-actions' },
        confirmBtn,
        h('button', { type: 'button', class: 'btn btn-small', onclick: close }, opts.closeLabel || 'Cancel'))));

    document.body.append(dlg);
    dlg.showModal();
    reason.focus();
  }

  // Last table cell: a Void button, or the void badge and reason once voided.
  function voidCell(row, onVoid) {
    if (row.voided_at) {
      var v = row.voids || {};
      return h('div', { class: 'void-note' }, h('span', { class: 'badge bad' }, 'Voided'),
        v.reason ? h('div', { class: 'muted' }, v.reason) : null,
        v.voided_by ? h('div', { class: 'muted' }, v.voided_by + ', ' + fmtDate(row.voided_at)) : null);
    }
    return canVoid(row) ? h('button', { type: 'button', class: 'btn btn-small', onclick: onVoid }, 'Void') : '';
  }

  function voidedRow(cells, row) {
    if (row.voided_at) cells.rowClass = 'voided';
    return cells;
  }

  // ----------------------------------------------------------- history lists
  // Sales, Purchases and Breakages & Loss share one filter bar and "Load more".
  var PAGE = 50;
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var histState = {};

  function hist(tab) {
    return histState[tab] || (histState[tab] = { from: '', to: '', month: '', year: '', status: '', limit: PAGE });
  }

  // Applies the tab's date range, active/voided filter and page size.
  function filteredHistory(query, s) {
    var r = dayRange(s.from, s.to);
    if (r.from) query = query.gte('created_at', r.from);
    if (r.to) query = query.lt('created_at', r.to);
    if (s.status === 'active') query = query.is('voided_at', null);
    if (s.status === 'voided') query = query.not('voided_at', 'is', null);
    return query.order('created_at', { ascending: false }).limit(s.limit);
  }

  // Strips characters that have meaning in PostgREST filter strings.
  function searchText(q) { return String(q || '').replace(/[,()*%\\:"']/g, ' ').trim(); }

  function productFilter() {
    return h('select', {}, h('option', { value: '' }, 'All products'),
      products.map(function (p) { return h('option', { value: p.id }, productName(p) + (p.archived_at ? ' (archived)' : '')); }));
  }

  // extra = [{ key, label, el }] for tab-specific filters (search, product, type...).
  // opts.voids === false hides the active/voided filter (for records that can't be voided).
  function historyFilters(tab, extra, opts) {
    var withVoids = !(opts && opts.voids === false);
    var s = hist(tab);
    var nowY = new Date().getFullYear();
    var from = h('input', { type: 'date', value: s.from });
    var to = h('input', { type: 'date', value: s.to });
    var month = h('select', {}, h('option', { value: '' }, 'Any month'),
      MONTHS.map(function (m, i) { return h('option', { value: String(i + 1) }, m); }));
    var year = h('select', {}, h('option', { value: '' }, 'Any year'),
      [0, 1, 2, 3, 4, 5].map(function (i) { return h('option', { value: String(nowY - i) }, String(nowY - i)); }));
    var status = h('select', {},
      h('option', { value: '' }, 'All'), h('option', { value: 'active' }, 'Active only'), h('option', { value: 'voided' }, 'Voided only'));
    month.value = s.month; year.value = s.year; status.value = s.status;
    extra = extra || [];
    extra.forEach(function (x) { x.el.value = s[x.key] || ''; });

    function apply(f, t, m, y) {
      s.from = f || ''; s.to = t || ''; s.month = m || ''; s.year = y || '';
      s.status = status.value;
      extra.forEach(function (x) { s[x.key] = x.el.value.trim(); });
      s.limit = PAGE;
      showTab(tab);
    }

    // Month + year = that month; year alone = that year; month alone = that month this year.
    function applyMonthYear() {
      var m = parseInt(month.value, 10), y = parseInt(year.value, 10);
      if (!m && !y) { apply('', '', '', ''); return; }
      if (!y) y = nowY;
      if (m) apply(isoDay(new Date(y, m - 1, 1)), isoDay(new Date(y, m, 0)), month.value, String(y));
      else apply(isoDay(new Date(y, 0, 1)), isoDay(new Date(y, 11, 31)), '', String(y));
    }
    month.addEventListener('change', applyMonthYear);
    year.addEventListener('change', applyMonthYear);

    var now = new Date();
    function preset(label, f, t) {
      return h('button', { type: 'button', class: 'btn btn-small', onclick: function () { apply(f, t); } }, label);
    }

    var hasFilter = !!(s.from || s.to || s.status || extra.some(function (x) { return s[x.key]; }));
    var form = h('form', { class: 'range history-filter', onsubmit: function (e) { e.preventDefault(); apply(from.value, to.value); } },
      field('From', from), field('To', to), field('Month', month), field('Year', year), withVoids ? field('Show', status) : null,
      extra.map(function (x) { return field(x.label, x.el); }),
      h('button', { type: 'submit', class: 'btn btn-primary' }, 'Apply'),
      h('div', { class: 'form-actions', style: 'margin:0' },
        preset('This month', isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), isoDay(now)),
        preset('Last month', isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)), isoDay(new Date(now.getFullYear(), now.getMonth(), 0))),
        preset('This year', isoDay(new Date(now.getFullYear(), 0, 1)), isoDay(now)),
        preset('All time', '', '')));
    // Folded away on phones unless a filter is in use; always open on larger screens.
    return h('details', { class: 'filter-box', open: hasFilter || !phoneScreen() },
      h('summary', {}, hasFilter ? 'Filters (on)' : 'Filters'), form);
  }

  function phoneScreen() { return window.matchMedia('(max-width: 640px)').matches; }

  function historyFooter(tab, shown, total) {
    var s = hist(tab);
    if (total === null || total === undefined) total = shown;
    if (!total) return null;
    return h('div', { class: 'form-actions' },
      h('span', { class: 'muted' }, 'Showing ' + shown + ' of ' + total),
      total > shown ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
        var y = window.scrollY;
        s.limit += PAGE;
        showTab(tab).then(function () { window.scrollTo(0, y); });
      } }, 'Load ' + Math.min(PAGE, total - shown) + ' more') : null);
  }

  function dayRange(fromStr, toStr) {
    // Inclusive dates from the pickers -> [from, to) timestamps in local time.
    var from = null;
    var to = null;
    if (fromStr) { var f = fromStr.split('-'); from = new Date(+f[0], +f[1] - 1, +f[2]); }
    if (toStr) { var t = toStr.split('-'); to = new Date(+t[0], +t[1] - 1, +t[2] + 1); }
    return { from: from ? from.toISOString() : null, to: to ? to.toISOString() : null };
  }

  function isoDay(d) {
    var m = String(d.getMonth() + 1).padStart(2, '0');
    var day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }

  // ---------------------------------------------------------------- overview

  function renderOverview() {
    var now = new Date();
    var monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
    return Promise.all([
      loadProducts(),
      db.rpc('accounting_report', { p_from: monthStart, p_to: null }),
      db.from('leads').select('id', { count: 'exact', head: true }).eq('status', 'new'),
      db.from('jobs').select('id', { count: 'exact', head: true }).in('status', ['accepted', 'in_production', 'ready'])
    ]).then(function (res) {
      var rep = must(res[1])[0];
      var newLeads = res[2].error ? 0 : res[2].count;
      var openJobs = res[3].error ? 0 : res[3].count;
      var stockValue = 0;
      var retailValue = 0;
      products.forEach(function (p) {
        stockValue += Number(p.stock_on_hand) * Number(p.unit_cost);
        retailValue += Number(p.stock_on_hand) * Number(p.selling_price);
      });
      var low = products.filter(function (p) { return !p.archived_at && Number(p.stock_on_hand) <= Number(p.reorder_level); });
      var net = Number(rep.net_profit);

      panel.replaceChildren(
        h('h2', {}, 'Overview'),
        h('div', { class: 'stats' },
          stat('Sales this month', money(rep.revenue_total), 'Counter sales'),
          stat('Fabrication received', money(rep.job_revenue_total), openJobs + (openJobs === 1 ? ' job' : ' jobs') + ' in progress'),
          stat('Net profit this month', money(net), null, net >= 0 ? 'pos' : 'neg'),
          stat('Stock value (at cost)', money(stockValue), 'Retail value ' + money(retailValue)),
          stat('Write-offs this month', money(rep.writeoffs_total), 'Breakages and losses', Number(rep.writeoffs_total) > 0 ? 'neg' : ''),
          stat('New enquiries', String(newLeads), 'Waiting for a reply')
        ),
        card('Low stock',
          table(['Product', 'In stock', 'Reorder level'],
            low.map(function (p) {
              return [productName(p), h('span', { class: 'badge ' + (Number(p.stock_on_hand) === 0 ? 'bad' : 'warn') }, qtyUnit(p.stock_on_hand, p.kind)), qtyUnit(p.reorder_level, p.kind)];
            }), [1, 2]))
      );
    });
  }

  // --------------------------------------------------------------- inventory

  var invKind = '';

  function renderInventory() {
    return loadProducts().then(function () {
      var e = editing;
      var kindSel = h('select', { required: true },
        Object.keys(KIND_LABELS).map(function (k) { return h('option', { value: k }, KIND_LABELS[k]); }));
      kindSel.value = e ? (e.kind || 'glass') : (invKind || 'glass');
      var name = h('input', { type: 'text', required: true, maxlength: 120, value: e ? e.product_name : '' });
      var category = h('input', { type: 'text', required: true, maxlength: 80, list: 'categories', value: e ? e.category : '' });
      var colour = h('input', { type: 'text', maxlength: 60, list: 'colours', placeholder: 'e.g. Bronze, White, Silver', value: e ? (e.colour || '') : '' });
      var cats = { Aluminium: true, Accessories: true };
      var colours = {};
      products.forEach(function (p) { cats[p.category] = true; if (p.colour) colours[p.colour] = true; });
      var datalist = h('datalist', { id: 'categories' }, Object.keys(cats).map(function (c) { return h('option', { value: c }); }));
      var colourList = h('datalist', { id: 'colours' }, Object.keys(colours).map(function (c) { return h('option', { value: c }); }));
      var cost = numberInput({ min: '0', step: '0.01', value: e ? e.unit_cost : '' });
      var price = numberInput({ min: '0', step: '0.01', value: e ? e.selling_price : '' });
      var whole = numberInput({ min: '0', step: '1', placeholder: 'e.g. 47', value: e && wholePriceOf(e) > 0 ? wholePriceOf(e) : '' });
      var cutPrice = numberInput({ min: '0', step: '0.01', value: e ? e.cut_price : '0' });
      var sheetW = numberInput({ min: '1', step: '1', value: e ? e.sheet_width_mm : '1830' });
      var sheetH = numberInput({ min: '1', step: '1', value: e ? e.sheet_height_mm : '2440' });
      var lengthMm = numberInput({ min: '1', step: '1', placeholder: 'e.g. 6000', value: e && e.length_mm ? e.length_mm : '' });
      var reorder = numberInput({ min: '0', step: '0.01', value: e ? e.reorder_level : '0' });
      var opening = e ? null : numberInput({ min: '0', step: '0.01', value: '0' });
      var perLength = h('p', { class: 'hint' }, '');

      var fColour = field('Colour / finish (optional)', colour);
      var fCost = field('', cost), fPrice = field('', price), fWhole = field('', whole), fCut = field('', cutPrice);
      var fSheetW = field('Sheet width (mm)', sheetW), fSheetH = field('Sheet height (mm)', sheetH);
      var fLength = field('Full length (mm)', lengthMm);
      var fReorder = field('', reorder), fOpening = opening ? field('', opening) : null;

      function show(f, on) { f.style.display = on ? '' : 'none'; f.querySelector('input,select').required = on && f !== fColour; }
      function setLabel(f, text) { f.firstChild.textContent = text; }

      // Glass and profiles with a full length are priced per sheet / length; the rest per sqm, metre or piece.
      function sizeNow() {
        var k = kindSel.value;
        if (k === 'glass') return (parseInt(sheetW.value, 10) || 0) * (parseInt(sheetH.value, 10) || 0) / 1e6;
        if (k === 'profile') return (parseInt(lengthMm.value, 10) || 0) / 1000;
        return 0;
      }

      function layout() {
        var k = kindSel.value, u = unitOf(k);
        var each = k === 'accessory';
        var size = sizeNow(), byWhole = size > 0;
        setLabel(fCost, each ? 'Cost each ($)' : 'Cost per ' + u + ' ($)');
        setLabel(fPrice, each ? 'Price each ($)' : 'Price per m ($)');
        setLabel(fWhole, k === 'profile' ? 'Full-length price ($, whole dollars)' : 'Whole-sheet price ($, whole dollars)');
        setLabel(fCut, k === 'profile' ? 'Cut-to-length price per m ($)' : 'Cut-to-size price per sqm ($)');
        setLabel(fReorder, 'Reorder level (' + u + ')');
        if (fOpening) setLabel(fOpening, 'Opening stock (' + u + ')');
        [reorder, opening].forEach(function (i) { if (i) i.step = each ? '1' : '0.01'; });
        show(fWhole, byWhole);
        show(fPrice, !byWhole);
        show(fCut, !each);
        show(fSheetW, k === 'glass');
        show(fSheetH, k === 'glass');
        show(fLength, k === 'profile');
        lengthMm.required = false; // blank = sold by the metre only (rubbers, seals)
        var len = parseInt(lengthMm.value, 10);
        var wp = parseFloat(whole.value);
        var per = byWhole && wp >= 0 ? ' Works out at ' + money(wp / size) + ' per ' + u + '.' : '';
        perLength.textContent = k === 'profile' && len > 0
          ? 'Per full length of ' + len + ' mm: cost ' + money((parseFloat(cost.value) || 0) * len / 1000) + '.' + per + ' Stock is counted in metres.'
          : k === 'profile' ? 'No full length set: sold by the metre only (e.g. rubbers and seals). Stock is counted in metres.'
          : k === 'accessory' ? 'Accessories are counted and sold in whole pieces.'
          : 'One sheet is ' + qtyFmt(size) + ' sqm.' + per;
      }
      kindSel.addEventListener('change', layout);
      [cost, price, whole, lengthMm, sheetW, sheetH].forEach(function (i) { i.addEventListener('input', layout); });

      var form = h('form', { onsubmit: submitHandler(function () {
        var k = kindSel.value;
        var size = sizeNow();
        var wp = size > 0 ? parseFloat(whole.value) : null;
        if (size > 0 && !(wp >= 0 && wp === Math.floor(wp))) throw new Error('Enter the ' + (k === 'profile' ? 'full-length' : 'whole-sheet') + ' price in whole dollars (e.g. 47).');
        var row = {
          kind: k,
          product_name: name.value.trim(),
          category: category.value.trim(),
          colour: colour.value.trim() || null,
          unit_cost: parseFloat(cost.value),
          selling_price: size > 0 ? Math.round(wp / size * 100) / 100 : parseFloat(price.value),
          whole_price: size > 0 ? wp : null,
          cut_price: k === 'accessory' ? 0 : parseFloat(cutPrice.value),
          length_mm: k === 'profile' && parseInt(lengthMm.value, 10) > 0 ? parseInt(lengthMm.value, 10) : null,
          reorder_level: parseFloat(reorder.value)
        };
        if (k === 'glass') {
          row.sheet_width_mm = parseInt(sheetW.value, 10);
          row.sheet_height_mm = parseInt(sheetH.value, 10);
        }
        if (e) {
          return db.from('inventory').update(Object.assign({ updated_at: new Date().toISOString() }, row)).eq('id', e.id).then(function (r) {
            must(r);
            editing = null;
          });
        }
        return db.from('inventory').insert([row]).select().single().then(function (r) {
          var created = must(r);
          var qty = parseFloat(opening.value) || 0;
          if (qty > 0) {
            return db.rpc('record_adjustment', {
              p_product_id: created.id, p_type: 'manual_adjustment', p_qty: qty, p_reason: 'Opening stock'
            }).then(must);
          }
        });
      }, e ? 'Product updated' : 'Product added') },
        h('div', { class: 'form-grid' },
          field('Type', kindSel), field('Product name', name), field('Category', category), datalist, fColour, colourList,
          fCost, fWhole, fPrice, fCut, fSheetW, fSheetH, fLength, fReorder, fOpening),
        perLength,
        h('div', { class: 'form-actions' },
          h('button', { type: 'submit', class: 'btn btn-primary' }, e ? 'Save changes' : 'Add product'),
          e ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () { editing = null; showTab('inventory'); } }, 'Cancel') : null),
        h('p', { class: 'hint' }, 'Stock quantities change only through Purchases, Sales, Fabrication jobs and Breakages & Loss, so the books always match the shelf.')
      );
      layout();

      var filter = h('select', { 'aria-label': 'Show product type', onchange: function (ev) { invKind = ev.target.value; showTab('inventory'); } },
        h('option', { value: '' }, 'All products'),
        Object.keys(KIND_GROUPS).map(function (k) { return h('option', { value: k }, KIND_GROUPS[k]); }),
        h('option', { value: 'archived' }, 'Archived products'));
      filter.value = invKind;

      function rowAction(label, cls, fn) { return h('button', { type: 'button', class: 'btn btn-small ' + (cls || ''), onclick: fn }, label); }

      function setArchived(p, on) {
        db.rpc('set_product_archived', { p_product_id: p.id, p_archived: on }).then(must).then(function () {
          if (editing && editing.id === p.id) editing = null;
          toast(productName(p) + (on ? ' archived. Find it under Show \u2192 Archived products.' : ' restored.'), 'ok');
          return showTab('inventory');
        }).catch(function (err) { toast((err && err.message) || 'Could not update the product.', 'error'); });
      }

      var shown = products.filter(function (p) {
        if (invKind === 'archived') return !!p.archived_at;
        return !p.archived_at && (!invKind || (p.kind || 'glass') === invKind);
      });
      var rows = shown.map(function (p) {
        var k = p.kind || 'glass';
        var margin = Number(p.selling_price) > 0 ? ((p.selling_price - p.unit_cost) / p.selling_price) * 100 : 0;
        var low = Number(p.stock_on_hand) <= Number(p.reorder_level);
        var kindText = k === 'profile' && !p.length_mm ? 'Sold by the metre' : KIND_LABELS[k];
        var info = [kindText, p.colour, k === 'profile' && p.length_mm ? p.length_mm + ' mm lengths' : null].filter(Boolean).join(' \u00b7 ');
        return [
          h('div', {}, p.product_name, h('div', { class: 'muted' }, info)), p.category,
          h('span', { class: 'badge ' + (Number(p.stock_on_hand) === 0 ? 'bad' : low ? 'warn' : '') }, qtyUnit(p.stock_on_hand, k)),
          priceUnit(p.unit_cost, k),
          wholeSize(p) && wholePriceOf(p) > 0
            ? h('div', {}, money(wholePriceOf(p)) + ' / ' + wholeWord(k, 1), h('div', { class: 'muted' }, priceUnit(p.selling_price, k)))
            : priceUnit(p.selling_price, k),
          k === 'accessory' ? '\u2014' : priceUnit(p.cut_price, k), pct(margin),
          money(p.stock_on_hand * p.unit_cost),
          h('div', { class: 'row-actions' },
            p.archived_at ? null : rowAction('Edit', '', function () { editing = p; showTab('inventory'); window.scrollTo(0, 0); }),
            p.archived_at
              ? rowAction('Restore', '', function () { setArchived(p, false); })
              : rowAction('Archive', '', function () {
                  if (window.confirm('Archive ' + productName(p) + '? It will be hidden from sales, quotes and purchases. Its history stays, and you can restore it any time.')) setArchived(p, true);
                }),
            rowAction('Delete', 'btn-danger-outline', function () {
              openVoidDialog({
                title: 'Product',
                heading: 'Delete ' + productName(p),
                confirmLabel: 'Delete product',
                reasonLabel: 'Reason for deleting (kept for audit)',
                placeholder: 'e.g. Added by mistake / duplicate of another product',
                done: 'Product deleted. The reason has been saved.',
                details: [p.category, KIND_LABELS[k] + ', ' + qtyUnit(p.stock_on_hand, k) + ' in stock'],
                effect: 'Only possible if it has never been bought, sold, quoted, used on a job or written off. Opening stock and count corrections are removed with it. If it has history, archive it instead.',
                rpc: 'delete_product',
                params: { p_product_id: p.id }
              });
            }))
        ];
      });

      panel.replaceChildren(
        h('h2', {}, 'Inventory'),
        card(e ? 'Edit product' : 'Add product', form),
        card('Products',
          h('div', { class: 'range' }, field('Show', filter)),
          table(['Product', 'Category', 'In stock', 'Cost', 'Price', 'Cut price', 'Margin', 'Stock value', ''], rows, [2, 3, 4, 5, 6, 7]),
          invKind === 'archived' ? h('p', { class: 'hint' }, 'Archived products are hidden from sales, quotes, jobs and purchases. Their past records are unchanged.') : null)
      );
    });
  }

  // ------------------------------------------------------------------- sales

  var cart = [];            // [{ product_id, name, qty, price }]
  var viewingReceipt = null;
  var saleDraft = { name: '', phone: '', email: '', delivery: '' };

  // A delivery fee shown as its own line on receipts, quotes and their PDFs.
  function deliveryLine(fee) {
    return Number(fee) > 0 ? [{ name: 'Delivery', qtyText: '1', priceText: money(fee), amount: Number(fee) }] : [];
  }
  function deliveryRow(fee) {
    return Number(fee) > 0 ? [['Delivery', '1', money(fee), money(fee)]] : [];
  }

  function receiptNo(n) { return 'TAC-' + String(n).padStart(6, '0'); }

  function fetchReceipt(id) {
    return db.from('receipts')
      .select('*, sales(qty_sold, unit_price, total_amount, detail, whole_qty, whole_price, inventory(product_name, kind, colour)), ' + VOID_EMBED)
      .eq('id', id).single().then(must);
  }

  function receiptPdfName(r) { return 'Receipt-' + receiptNo(r.receipt_no) + '.pdf'; }

  function firstName(full) { return String(full || '').trim().split(' ')[0]; }

  // A document spec drives the PDF and the WhatsApp message, so receipts and quotes share one code path.
  function receiptSpec(r) {
    var f = firstName(r.customer_name);
    return {
      title: r.voided_at ? 'RECEIPT (VOID)' : 'RECEIPT',
      number: receiptNo(r.receipt_no),
      dateLine: fmtDate(r.created_at),
      who: [r.customer_name || 'Walk-in customer', r.customer_phone, r.customer_email].filter(Boolean),
      lines: (r.sales || []).map(function (s) {
        var k = s.inventory ? s.inventory.kind : null;
        return { name: s.inventory ? productName(s.inventory) : 'Item', detail: s.detail, qty: s.qty_sold, price: s.unit_price, amount: s.total_amount, kind: k,
          qtyText: s.whole_qty ? lineQtyText(s.qty_sold, k, s.whole_qty) : null,
          priceText: s.whole_qty ? linePriceText(s.unit_price, k, s.whole_qty, s.whole_price) : null };
      }).concat(deliveryLine(r.delivery_fee)),
      total: r.total_amount,
      footer: ['Thank you for your business. Please keep this receipt as proof of purchase.'],
      fileName: receiptPdfName(r),
      phone: r.customer_phone,
      whatsappText: (f ? 'Hi ' + f + ', here' : 'Here') + ' is your receipt ' + receiptNo(r.receipt_no) +
        ' from Tacoa General Trading. Total: ' + money(r.total_amount) + '. Thank you!'
    };
  }

  // Logo for PDFs, loaded once as a data URL (jsPDF needs the image data, not a link).
  var pdfLogo = null;
  fetch('assets/icons/icon-512.png').then(function (r) { return r.ok ? r.blob() : null; }).then(function (blob) {
    if (!blob) return;
    var fr = new FileReader();
    fr.onload = function () { pdfLogo = fr.result; };
    fr.readAsDataURL(blob);
  }).catch(function () { /* PDFs still work without the logo */ });

  function buildPdf(d) {
    var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4' });
    var L = 15, R = 195, y = 20;
    var TX = L; // where the company name starts (moves right of the logo)
    if (pdfLogo) {
      doc.addImage(pdfLogo, 'PNG', L, y - 7, 17, 17);
      TX = L + 21;
    }

    doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(14, 77, 43);
    doc.text('Tacoa General Trading', TX, y);
    doc.setFontSize(20); doc.text(d.title, R, y, { align: 'right' });
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90, 90, 90);
    doc.text('913 Industrial Road, Kwekwe, Midlands, Zimbabwe', TX, y + 6);
    doc.text('+263 78 878 7922  |  info@tacoatrading.com', TX, y + 11);
    doc.text(d.number, R, y + 6, { align: 'right' });
    doc.text(d.dateLine, R, y + 11, { align: 'right' });

    y += 24;
    doc.setDrawColor(204, 229, 216); doc.line(L, y - 6, R, y - 6);
    doc.setTextColor(23, 42, 31); doc.setFontSize(10);
    doc.setFont('helvetica', 'bold'); doc.text('Customer', L, y);
    doc.setFont('helvetica', 'normal');
    var who = d.who;
    who.forEach(function (t, i) { doc.text(String(t), L, y + 5 + i * 5); });
    y += 5 + who.length * 5 + 6;

    function header() {
      doc.setFillColor(234, 245, 239); doc.rect(L, y - 5, R - L, 8, 'F');
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(14, 77, 43);
      doc.text('ITEM', L + 2, y);
      doc.text('QTY', 128, y, { align: 'right' });
      doc.text('PRICE', 160, y, { align: 'right' });
      doc.text('AMOUNT', R - 2, y, { align: 'right' });
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(23, 42, 31);
      y += 8;
    }
    header();

    d.lines.forEach(function (s) {
      var name = doc.splitTextToSize(s.name, 80);
      if (s.detail) name = name.concat(doc.splitTextToSize(s.detail, 80));
      var rowH = name.length * 5 + 3;
      if (y + rowH > 265) { doc.addPage(); y = 20; header(); }
      doc.text(name, L + 2, y);
      doc.text(s.qtyText || qtyUnit(s.qty, s.kind), 128, y, { align: 'right' });
      doc.text(s.priceText || priceUnit(s.price, s.kind), 160, y, { align: 'right' });
      doc.text(money(s.amount), R - 2, y, { align: 'right' });
      y += rowH;
      doc.setDrawColor(230, 238, 233); doc.line(L, y - 3, R, y - 3);
    });

    if (y + 22 > 280) { doc.addPage(); y = 20; }
    y += 4;
    doc.setDrawColor(14, 77, 43); doc.setLineWidth(0.5); doc.line(110, y - 5, R, y - 5);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(12);
    doc.text('Total', 128, y + 1, { align: 'right' });
    doc.text(money(d.total), R - 2, y + 1, { align: 'right' });

    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90, 90, 90);
    var foot = [];
    d.footer.forEach(function (t) { foot = foot.concat(doc.splitTextToSize(t, R - L)); });
    var fy = y + 16;
    if (fy + foot.length * 4.5 > 285) { doc.addPage(); fy = 20; }
    doc.text(foot, L, fy);

    if (d.terms && d.terms.length) {
      var ty = fy + foot.length * 4.5 + 8;
      if (ty + 14 > 285) { doc.addPage(); ty = 20; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(14, 77, 43);
      doc.text('Terms & Conditions', L, ty);
      ty += 6;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(70, 70, 70);
      d.terms.forEach(function (t, i) {
        var lines = doc.splitTextToSize((i + 1) + '. ' + t, R - L);
        if (ty + lines.length * 4 > 285) { doc.addPage(); ty = 20; }
        doc.text(lines, L, ty);
        ty += lines.length * 4 + 1.5;
      });
    }
    return doc;
  }

  // Zimbabwe numbers: 077... -> 26377..., +263... and 00263... are accepted as they are.
  function waNumber(phone) {
    var d = String(phone || '').replace(/\D/g, '');
    if (d.indexOf('00') === 0) return d.slice(2);
    if (d.charAt(0) === '0') return '263' + d.slice(1);
    return d;
  }

  function shareOnWhatsApp(d) {
    var doc = buildPdf(d);
    var name = d.fileName;
    var text = d.whatsappText;
    var file = new File([doc.output('blob')], name, { type: 'application/pdf' });

    // Phones: the share sheet attaches the PDF and WhatsApp is one of the choices.
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], text: text, title: name }).catch(function (e) {
        if (!e || e.name !== 'AbortError') toast('Could not open sharing. Use Download PDF instead.', 'error');
      });
      return;
    }
    // Computers: save the PDF and open the customer's WhatsApp chat to attach it.
    doc.save(name);
    window.open('https://wa.me/' + waNumber(d.phone) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
    toast('PDF saved. In the WhatsApp chat, attach it with the paperclip.');
  }

  function receiptCard(r) {
    var lines = r.sales || [];
    var emailIn = h('input', { type: 'email', maxlength: 254, placeholder: 'customer@example.com', value: r.customer_email || '' });
    var sendBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: function () {
      var to = emailIn.value.trim();
      if (!to || !emailIn.checkValidity()) { toast('Enter a valid email address.', 'error'); return; }
      sendBtn.disabled = true;
      var b64 = buildPdf(receiptSpec(r)).output('datauristring').split(',')[1];
      invokeFn('send-receipt', { receiptId: r.id, to: to, pdfBase64: b64 }).then(function () {
        toast('Receipt emailed to ' + to, 'ok');
        sendBtn.textContent = 'Email again';
      }).catch(function (err) {
        toast((err && err.message) || 'The email could not be sent.', 'error');
      }).then(function () { sendBtn.disabled = false; });
    } }, r.emailed_at ? 'Email again' : 'Email receipt');

    var rows = lines.map(function (s) {
      var k = s.inventory ? s.inventory.kind : null;
      return [itemLabel(s.inventory ? productName(s.inventory) : '\u2014', s.detail), lineQtyText(s.qty_sold, k, s.whole_qty),
        linePriceText(s.unit_price, k, s.whole_qty, s.whole_price), money(s.total_amount)];
    }).concat(deliveryRow(r.delivery_fee));
    var totalRow = ['Total', '', '', money(r.total_amount)];
    totalRow.rowClass = 'total';
    rows.push(totalRow);

    var closeBtn = h('button', { type: 'button', class: 'btn btn-small', onclick: function () { viewingReceipt = null; showTab('sales'); } }, 'Close');
    var meta = h('p', { class: 'muted' }, fmtDate(r.created_at) + ' \u00b7 ' +
      (r.customer_name || 'Walk-in customer') + (r.customer_phone ? ' \u00b7 ' + r.customer_phone : ''));
    var itemsTable = table(['Item', 'Qty', 'Price', 'Amount'], rows, [1, 2, 3]);

    if (r.voided_at) {
      var v = r.voids || {};
      return card('Receipt ' + receiptNo(r.receipt_no) + ' (voided)',
        h('p', { class: 'form-error' }, 'Voided ' + fmtDate(r.voided_at) + (v.voided_by ? ' by ' + v.voided_by : '') +
          '. Reason: ' + (v.reason || '\u2014') + '. The items went back into stock and the sale was reversed in the accounts.'),
        meta, itemsTable,
        h('div', { class: 'form-actions' },
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { buildPdf(receiptSpec(r)).save(receiptPdfName(r)); } }, 'Download voided PDF'),
          closeBtn));
    }

    var voidBtn = canVoid(r) ? h('button', { type: 'button', class: 'btn btn-small btn-danger-outline', onclick: function () {
      openVoidDialog({
        title: 'Receipt',
        details: [receiptNo(r.receipt_no) + ' \u00b7 ' + fmtDate(r.created_at), (r.customer_name || 'Walk-in customer'),
          lines.length + (lines.length === 1 ? ' item' : ' items') + ', total ' + money(r.total_amount)],
        effect: 'Puts every item on this receipt back into stock and takes ' + money(r.total_amount) +
          ' off sales' + (Number(r.delivery_fee) > 0 ? ' (including the ' + money(r.delivery_fee) + ' delivery fee)' : '') +
          '. The receipt is kept but marked VOID, and can no longer be emailed.',
        rpc: 'void_receipt',
        params: { p_receipt_id: r.id }
      });
    } }, 'Void receipt') : null;

    return card('Receipt ' + receiptNo(r.receipt_no),
      meta,
      itemsTable,
      h('div', { class: 'form-actions' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { buildPdf(receiptSpec(r)).save(receiptPdfName(r)); } }, 'Download PDF'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { shareOnWhatsApp(receiptSpec(r)); } }, 'Send on WhatsApp'),
        closeBtn,
        voidBtn),
      h('div', { class: 'form-grid', style: 'margin-top:14px' },
        field('Email to', emailIn), h('div', {}, sendBtn)),
      r.emailed_at ? h('p', { class: 'hint' }, 'Last emailed ' + fmtDate(r.emailed_at) + '.') : null,
      h('p', { class: 'hint' }, 'WhatsApp: on a phone this attaches the PDF through the share menu. On a computer the PDF is saved and the customer\u2019s chat opens so you can attach it.'));
  }

  function renderSales() {
    var hs = hist('sales');
    var receiptsQuery = db.from('receipts')
      .select('id, receipt_no, customer_name, total_amount, created_at, emailed_at, voided_at', { count: 'exact' });
    var q = searchText(hs.q);
    if (q) {
      var num = q.replace(/^tac-?/i, '');
      receiptsQuery = /^\d+$/.test(num)
        ? receiptsQuery.or('receipt_no.eq.' + parseInt(num, 10) + ',customer_phone.ilike.%' + q + '%')
        : receiptsQuery.or(['customer_name', 'customer_phone', 'customer_email'].map(function (c) { return c + '.ilike.%' + q + '%'; }).join(','));
    }
    return Promise.all([
      loadProducts(),
      filteredHistory(receiptsQuery, hs),
      viewingReceipt ? fetchReceipt(viewingReceipt) : Promise.resolve(null)
    ]).then(function (res) {
      var history = must(res[1]);
      var historyTotal = res[1].count;
      var open = res[2];

      var customer = h('input', { type: 'text', maxlength: 120, value: saleDraft.name });
      var phone = h('input', { type: 'tel', maxlength: 40, placeholder: '0777 123 456', value: saleDraft.phone });
      var email = h('input', { type: 'email', maxlength: 254, placeholder: 'optional', value: saleDraft.email });
      customer.addEventListener('input', function () { saleDraft.name = customer.value; });
      phone.addEventListener('input', function () { saleDraft.phone = phone.value; });
      email.addEventListener('input', function () { saleDraft.email = email.value; });

      var cartBox = h('div', {});
      var total = h('strong', {}, money(0));
      var delivery = h('input', { type: 'number', min: '0', step: '0.01', placeholder: '0.00', value: saleDraft.delivery || '' });
      delivery.addEventListener('input', function () { saleDraft.delivery = delivery.value; redrawCart(); });

      var entry = itemEntry(function (item) {
        cart.push(item);
        redrawCart();
      }, function (p) {
        var already = cart.filter(function (c) { return c.product_id === p.id; })
          .reduce(function (s, c) { return s + c.qty; }, 0);
        return Number(p.stock_on_hand) - already;
      });

      function redrawCart() {
        var sum = 0;
        var rows = cart.map(function (c, i) {
          var amount = lineAmount(c);
          sum += amount;
          return [itemLabel(c.name, c.detail), lineQtyText(c.qty, c.kind, c.whole_qty), linePriceText(c.price, c.kind, c.whole_qty, c.whole_price), money(amount),
            h('button', { type: 'button', class: 'btn btn-small', onclick: function () { cart.splice(i, 1); redrawCart(); } }, 'Remove')];
        });
        total.textContent = money(sum + (parseFloat(delivery.value) > 0 ? parseFloat(delivery.value) : 0));
        cartBox.replaceChildren(cart.length
          ? table(['Item', 'Qty', 'Price', 'Amount', ''], rows, [1, 2, 3])
          : h('p', { class: 'empty' }, 'No items added yet.'));
      }

      var form = h('form', { onsubmit: submitHandler(function () {
        if (!cart.length) throw new Error('Add at least one item to the sale.');
        var fee = parseFloat(delivery.value) || 0;
        if (fee < 0) throw new Error('The delivery fee cannot be negative.');
        var items = cart.map(function (c) { return { product_id: c.product_id, qty: c.qty, unit_price: c.price, detail: c.detail, whole_qty: c.whole_qty, whole_price: c.whole_price }; });
        return db.rpc('record_sale_receipt', {
          p_items: items, p_customer: customer.value, p_phone: phone.value, p_email: email.value, p_delivery_fee: fee
        }).then(must).then(function (id) {
          viewingReceipt = id;
          cart = [];
          saleDraft = { name: '', phone: '', email: '', delivery: '' };
        });
      }, 'Sale recorded. Receipt ready below.') },
        h('div', { class: 'form-grid' },
          field('Customer name (optional)', customer), field('Customer phone (for WhatsApp)', phone), field('Customer email', email)),
        h('h3', { style: 'margin-top:18px' }, 'Items'),
        entry,
        cartBox,
        h('div', { class: 'form-grid', style: 'margin-top:12px' }, field('Delivery fee ($, optional)', delivery)),
        h('div', { class: 'form-actions' },
          h('button', { type: 'submit', class: 'btn btn-primary' }, 'Complete sale & create receipt'),
          h('span', {}, 'Total: ', total))
      );
      redrawCart();

      var rows = history.map(function (r) {
        return voidedRow([receiptNo(r.receipt_no), fmtDate(r.created_at), r.customer_name || '\u2014', money(r.total_amount),
          r.voided_at ? h('span', { class: 'badge bad' }, 'Voided') : r.emailed_at ? h('span', { class: 'badge' }, 'Emailed') : '',
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            viewingReceipt = r.id; showTab('sales'); window.scrollTo(0, 0);
          } }, 'View')], r);
      });

      panel.replaceChildren(
        h('h2', {}, 'Sales'),
        open ? receiptCard(open) : '',
        card('New sale', form),
        card('Receipts',
          historyFilters('sales', [{ key: 'q', label: 'Search', el: h('input', { type: 'search', maxlength: 80, placeholder: 'Receipt no., name, phone, email' }) }]),
          table(['Receipt', 'Date', 'Customer', 'Total', '', ''], rows, [3]),
          historyFooter('sales', history.length, historyTotal))
      );
    });
  }

  // ------------------------------------------------------- supplier invoices
  // Scan a supplier invoice: the file goes to the private "invoices" bucket, the
  // scan-invoice edge function reads it with OpenAI and suggests where each line
  // goes, and nothing is recorded until the admin checks every line and confirms
  // (post_supplier_invoice). The draft survives switching tabs.

  var invoiceDraft = null;
  var invoiceLimit = 20;
  var INVOICE_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  var INVOICE_UNITS = { sheet: 'Whole sheets', sqm: 'Square metres', length: 'Full lengths', metre: 'Metres', piece: 'Pieces' };
  var MATCH_BADGES = {
    learned: ['Matched before', ''], high: ['Good match', ''], medium: ['Please check', 'warn'],
    low: ['Unsure, check', 'bad'], none: ['No match', 'bad']
  };
  var TAX_MODES = { spread: 'Add to the stock cost', expense: 'Record as an expense', ignore: 'Leave out (claimed back)' };

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }
  function plainDate(d) { return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { dateStyle: 'medium' }) : ''; }

  // Photos become a JPEG of at most 2000 px: a smaller upload, and iPhone HEIC photos become readable.
  function prepareInvoiceFile(file) {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name) || !/^image\//.test(file.type) || !window.createImageBitmap) {
      return Promise.resolve(file);
    }
    return createImageBitmap(file).then(function (img) {
      var scale = Math.min(1, 2000 / Math.max(img.width, img.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.85); });
    }).then(function (blob) {
      return blob ? new File([blob], file.name.replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
    }).catch(function () { return file; });
  }

  // "<uuid>/<safe-name>.<ext>", the shape post_supplier_invoice and scan-invoice accept.
  function invoicePath(file) {
    var parts = String(file.name).split('.');
    var ext = parts.length > 1 ? parts.pop().toLowerCase() : '';
    var base = parts.join('.').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'invoice';
    return crypto.randomUUID() + '/' + base + '.' + ext;
  }

  function scanInvoice(file, status) {
    return prepareInvoiceFile(file).then(function (f) {
      var ext = String(f.name).split('.').pop().toLowerCase();
      if (!INVOICE_TYPES[ext]) throw new Error('Choose a PDF or a photo (JPG, PNG or WebP).');
      if (f.size > 10 * 1048576) throw new Error('The file is larger than 10 MB.');
      var path = invoicePath(f);
      status.textContent = 'Uploading\u2026';
      return db.storage.from('invoices').upload(path, f, { contentType: INVOICE_TYPES[ext] }).then(function (r) {
        if (r.error) throw r.error;
        status.textContent = 'Reading the invoice\u2026 this can take up to a minute.';
        return invokeFn('scan-invoice', { path: path }).catch(function (err) {
          db.storage.from('invoices').remove([path]);
          throw err;
        });
      }).then(function (res) {
        invoiceDraft = makeInvoiceDraft(res, path, file.name);
        return checkInvoiceDuplicate(invoiceDraft);
      });
    });
  }

  function makeInvoiceDraft(res, path, fileName) {
    var inv = res.invoice || {};
    return {
      file_path: path,
      file_name: fileName,
      supplier: inv.supplier || '',
      invoice_no: inv.invoice_no || '',
      invoice_date: inv.invoice_date || '',
      currency: inv.currency || '',
      total: numOrNull(inv.total),
      tax: numOrNull(inv.tax) || 0,
      taxMode: 'spread',
      notes: inv.notes || '',
      duplicate: null,
      lines: (res.lines || []).map(function (l) {
        var amount = numOrNull(l.line_total);
        if (amount === null && numOrNull(l.quantity) !== null && numOrNull(l.unit_price) !== null) amount = round2(l.quantity * l.unit_price);
        var line = {
          description: l.description || '',
          target: ['stock', 'expense', 'skip'].indexOf(l.target) > -1 ? l.target : 'stock',
          product_id: l.product_id || '',
          qty: numOrNull(l.quantity),
          unit: l.unit,
          amount: amount,
          confidence: l.confidence,
          category: guessCategory(l.description),
          sheet_w: numOrNull(l.sheet_width_mm),
          sheet_h: numOrNull(l.sheet_height_mm),
          length_mm: numOrNull(l.length_mm)
        };
        fitInvoiceUnit(line);
        return line;
      })
    };
  }

  function checkInvoiceDuplicate(d) {
    d.duplicate = null;
    var no = d.invoice_no.trim();
    if (!no || !d.supplier.trim()) return Promise.resolve();
    return db.from('supplier_invoices').select('supplier, created_at')
      .ilike('invoice_no', no.replace(/[\\%_]/g, '\\$&')).is('voided_at', null)
      .then(function (r) {
        d.duplicate = (r.data || []).filter(function (s) { return s.supplier.toLowerCase() === d.supplier.trim().toLowerCase(); })[0] || null;
      });
  }

  function lineLength(line, p) { return Number(line.length_mm) > 0 ? Number(line.length_mm) : Number(p.length_mm) || 0; }

  // Keeps the "counted in" unit valid for the chosen product's type.
  function fitInvoiceUnit(line) {
    var p = line.target === 'stock' ? productById(line.product_id) : null;
    if (!p) return;
    var k = p.kind || 'glass';
    var ok = k === 'glass' ? ['sheet', 'sqm'] : k === 'profile' ? ['length', 'metre'] : ['piece'];
    if (ok.indexOf(line.unit) === -1) line.unit = k === 'glass' ? 'sheet' : k === 'profile' ? 'length' : 'piece';
    if (line.unit === 'length' && !lineLength(line, p)) line.unit = 'metre';
  }

  // The line's quantity in stock units (sqm, metres or pieces).
  function invoiceStock(line) {
    var p = productById(line.product_id);
    if (!p) return { error: 'Choose a product' };
    var k = p.kind || 'glass';
    var n = Number(line.qty);
    if (!(n > 0)) return { error: 'Enter the quantity' };
    if (k === 'accessory' && n !== Math.floor(n)) return { error: 'Accessories are counted in whole pieces' };
    var qty = n;
    if (line.unit === 'sheet') {
      var own = Number(line.sheet_w) > 0 && Number(line.sheet_h) > 0;
      qty = n * (own ? line.sheet_w * line.sheet_h : Number(p.sheet_width_mm) * Number(p.sheet_height_mm)) / 1e6;
    } else if (line.unit === 'length') {
      qty = n * lineLength(line, p) / 1000;
    }
    qty = round2(qty);
    if (!(qty > 0)) return { error: 'That quantity is too small' };
    return { p: p, kind: k, qty: qty };
  }

  // Turns the draft into post_supplier_invoice lines, spreading tax over the stock lines if chosen.
  function buildInvoicePosting(d) {
    if (!d.supplier.trim()) return { error: 'Enter the supplier.' };
    var out = [], stockIdx = [], stockSum = 0;
    for (var i = 0; i < d.lines.length; i++) {
      var l = d.lines[i];
      var name = l.description || 'line ' + (i + 1);
      if (l.target === 'skip') { out.push({ description: l.description, target: 'skip', amount: 0 }); continue; }
      var amt = numOrNull(l.amount);
      if (amt === null || amt < 0) return { error: 'Enter the amount for "' + name + '".' };
      if (l.target === 'expense') {
        if (!(amt > 0)) return { error: 'The amount for "' + name + '" must be more than zero, or choose Leave out.' };
        out.push({ description: l.description, target: 'expense', amount: round2(amt), category: l.category || 'other' });
      } else {
        var s = invoiceStock(l);
        if (s.error) return { error: s.error + ' for "' + name + '".' };
        stockIdx.push(out.length);
        stockSum += amt;
        out.push({ description: l.description, target: 'stock', product_id: s.p.id, qty: s.qty, amount: round2(amt) });
      }
    }
    var tax = round2(Number(d.tax) || 0);
    if (tax < 0) return { error: 'Tax cannot be negative.' };
    if (tax > 0 && d.taxMode !== 'ignore') {
      if (d.taxMode === 'spread' && stockSum > 0) {
        var left = tax;
        stockIdx.forEach(function (idx, j) {
          var share = j === stockIdx.length - 1 ? left : round2(tax * out[idx].amount / stockSum);
          out[idx].amount = round2(out[idx].amount + share);
          left = round2(left - share);
        });
      } else {
        out.push({ description: 'VAT / tax', target: 'expense', amount: tax, category: 'taxes' });
      }
    }
    if (!out.some(function (l) { return l.target !== 'skip'; })) return { error: 'Every line is set to Leave out, so there is nothing to record.' };
    var recorded = round2(out.reduce(function (sum, l) { return sum + l.amount; }, 0));
    return { lines: out, recorded: recorded };
  }

  function discardInvoiceDraft() {
    if (!invoiceDraft) return;
    db.storage.from('invoices').remove([invoiceDraft.file_path]);
    invoiceDraft = null;
  }

  function postInvoice(d, btn) {
    var post = buildInvoicePosting(d);
    if (post.error) { toast(post.error, 'error'); return; }
    var total = numOrNull(d.total);
    if (total !== null && Math.abs(total - post.recorded) > 0.05 &&
        !window.confirm('The lines add up to ' + money(post.recorded) + ' but the invoice total is ' + money(total) + '. Record anyway?')) return;
    if (d.currency && d.currency !== 'USD' &&
        !window.confirm('This invoice is in ' + d.currency + '. Everything is recorded in US dollars. Have you converted the amounts?')) return;
    btn.disabled = true;
    db.rpc('post_supplier_invoice', {
      p_supplier: d.supplier.trim(),
      p_invoice_no: d.invoice_no.trim() || null,
      p_invoice_date: d.invoice_date || null,
      p_invoice_total: total,
      p_file_path: d.file_path,
      p_file_name: d.file_name,
      p_lines: post.lines
    }).then(must).then(function () {
      invoiceDraft = null;
      var stock = post.lines.filter(function (l) { return l.target === 'stock'; }).length;
      var exp = post.lines.filter(function (l) { return l.target === 'expense'; }).length;
      toast('Invoice recorded: ' + stock + ' stock line' + (stock === 1 ? '' : 's') + ', ' + exp + ' expense' + (exp === 1 ? '' : 's') + '.', 'ok');
      return showTab('purchases');
    }).catch(function (err) {
      toast((err && err.message) || 'Could not record the invoice.', 'error');
      btn.disabled = false;
    });
  }

  function invoiceScanCard() {
    var input = h('input', { type: 'file', accept: 'application/pdf,image/*' });
    var status = h('p', { class: 'hint', role: 'status' }, '');
    var btn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Read invoice');
    var form = h('form', { onsubmit: function (e) {
      e.preventDefault();
      var file = input.files && input.files[0];
      if (!file) { toast('Choose the invoice photo or PDF first.', 'error'); return; }
      btn.disabled = true;
      input.disabled = true;
      scanInvoice(file, status).then(function () {
        if (current === 'purchases') return showTab('purchases');
        toast('Invoice read. Open Purchases to check it.', 'ok');
      }).catch(function (err) {
        status.textContent = '';
        toast((err && err.message) || 'The invoice could not be read.', 'error');
        btn.disabled = false;
        input.disabled = false;
      });
    } },
      h('p', { class: 'hint', style: 'margin-top:0' }, 'Take a photo of a supplier invoice or choose its PDF. It is read automatically and you check every line before anything is recorded.'),
      h('div', { class: 'form-grid' }, field('Invoice photo or PDF', input)),
      h('div', { class: 'form-actions' }, btn),
      status);
    return card('Scan a supplier invoice', form);
  }

  function invoiceTargetSelect(line) {
    var sel = h('select', { 'aria-label': 'Goes to' },
      h('option', { value: '' }, 'Choose a product\u2026'),
      Object.keys(KIND_GROUPS).map(function (k) {
        var list = products.filter(function (p) { return (p.kind || 'glass') === k && !p.archived_at; });
        if (!list.length) return null;
        return h('optgroup', { label: KIND_GROUPS[k] }, list.map(function (p) { return h('option', { value: p.id }, productName(p)); }));
      }),
      h('optgroup', { label: 'Not stock' },
        h('option', { value: 'expense' }, 'Expense (transport, labour\u2026)'),
        h('option', { value: 'skip' }, 'Leave out')),
      h('option', { value: 'new' }, '+ Add as a new product\u2026'));
    sel.value = line.target === 'stock' ? (line.product_id || '') : line.target;
    return sel;
  }

  // The scanned invoice: header, one editable row per line, totals and Confirm.
  function invoiceReview(d) {
    var box = h('section', { class: 'card' });

    function draw() {
      var supplier = h('input', { type: 'text', required: true, maxlength: 120, value: d.supplier });
      var number = h('input', { type: 'text', maxlength: 60, value: d.invoice_no });
      var date = h('input', { type: 'date', value: d.invoice_date });
      var total = h('input', { type: 'number', min: '0', step: '0.01', value: d.total === null ? '' : d.total });
      var tax = h('input', { type: 'number', min: '0', step: '0.01', value: d.tax || '' });
      var taxMode = h('select', {}, Object.keys(TAX_MODES).map(function (k) { return h('option', { value: k }, TAX_MODES[k]); }));
      taxMode.value = d.taxMode;
      var dupNote = h('p', { class: 'form-error', role: 'alert', hidden: !d.duplicate },
        d.duplicate ? 'This invoice number from ' + d.duplicate.supplier + ' was already entered on ' + fmtDate(d.duplicate.created_at) + '. It cannot be recorded twice.' : '');
      var summary = h('div', { class: 'job-summary' });

      function recheckDuplicate() {
        checkInvoiceDuplicate(d).then(function () {
          dupNote.hidden = !d.duplicate;
          dupNote.textContent = d.duplicate ? 'This invoice number from ' + d.duplicate.supplier + ' was already entered on ' + fmtDate(d.duplicate.created_at) + '. It cannot be recorded twice.' : '';
        });
      }
      supplier.addEventListener('input', function () { d.supplier = supplier.value; });
      supplier.addEventListener('change', recheckDuplicate);
      number.addEventListener('input', function () { d.invoice_no = number.value; });
      number.addEventListener('change', recheckDuplicate);
      date.addEventListener('change', function () { d.invoice_date = date.value; });
      total.addEventListener('input', function () { d.total = numOrNull(total.value); updateSummary(); });
      tax.addEventListener('input', function () { d.tax = numOrNull(tax.value) || 0; updateAll(); });
      taxMode.addEventListener('change', function () { d.taxMode = taxMode.value; updateAll(); });

      var results = [];
      // Share of the tax added to each $1 of stock when tax goes into the stock cost.
      function taxFactor() {
        if (d.taxMode !== 'spread' || !(Number(d.tax) > 0)) return 0;
        var sum = d.lines.reduce(function (s, l) { return s + (l.target === 'stock' ? Number(l.amount) || 0 : 0); }, 0);
        return sum > 0 ? Number(d.tax) / sum : 0;
      }
      function lineResult(i) {
        var l = d.lines[i];
        if (l.target === 'skip') return h('span', { class: 'muted' }, 'Not recorded');
        if (l.target === 'expense') return h('span', {}, 'Expense in Accounting');
        var s = invoiceStock(l);
        if (s.error) return h('span', { class: 'neg' }, s.error);
        var amt = numOrNull(l.amount);
        var f = taxFactor();
        return h('span', {}, '+ ' + qtyUnit(s.qty, s.kind) + ' to stock' +
          (amt !== null && amt >= 0 ? ' at ' + priceUnit(round2(amt * (1 + f) / s.qty), s.kind) + (f ? ' incl. tax' : '') : ''));
      }
      function updateLine(i) { results[i].replaceChildren(lineResult(i)); updateSummary(); }
      function updateAll() { results.forEach(function (r, i) { r.replaceChildren(lineResult(i)); }); updateSummary(); }

      function updateSummary() {
        var post = buildInvoicePosting(d);
        var t = numOrNull(d.total);
        var taxAmt = round2(Number(d.tax) || 0);
        var bits = [];
        if (post.error) {
          bits.push(h('div', { class: 'neg' }, post.error));
        } else {
          bits.push(h('div', {}, h('strong', {}, 'To record: ' + money(post.recorded)),
            taxAmt > 0 ? ' (tax ' + money(taxAmt) + ': ' + TAX_MODES[d.taxMode].toLowerCase() + ')' : ''));
          if (t !== null) {
            var diff = round2(t - post.recorded);
            bits.push(Math.abs(diff) > 0.05
              ? h('div', { class: 'neg' }, 'Invoice total is ' + money(t) + ', a difference of ' + money(diff) + '. Check the amounts, the tax and any lines left out.')
              : h('div', { class: 'pos' }, 'Matches the invoice total of ' + money(t) + '.'));
          }
        }
        summary.replaceChildren.apply(summary, bits);
      }

      var rows = d.lines.map(function (l, i) {
        var badge = MATCH_BADGES[l.confidence];
        var target = invoiceTargetSelect(l);
        target.addEventListener('change', function () {
          if (target.value === 'new') {
            target.value = l.target === 'stock' ? (l.product_id || '') : l.target;
            quickAddProduct(l, draw);
            return;
          }
          if (target.value === 'expense' || target.value === 'skip') { l.target = target.value; l.product_id = ''; }
          else { l.target = 'stock'; l.product_id = target.value; }
          l.confidence = null;
          fitInvoiceUnit(l);
          draw();
        });

        var p = l.target === 'stock' ? productById(l.product_id) : null;
        var k = p ? p.kind || 'glass' : null;
        var qty = h('input', { type: 'number', min: '0', step: k === 'accessory' ? '1' : 'any', value: l.qty === null ? '' : l.qty, 'aria-label': 'Quantity' });
        qty.addEventListener('input', function () { l.qty = numOrNull(qty.value); updateLine(i); });
        var unitSel = null;
        if (p) {
          var units = k === 'glass' ? ['sheet', 'sqm'] : k === 'profile' ? (lineLength(l, p) ? ['length', 'metre'] : ['metre']) : ['piece'];
          unitSel = h('select', { 'aria-label': 'Counted in' }, units.map(function (u) {
            var label = INVOICE_UNITS[u];
            if (u === 'sheet') {
              var own = l.sheet_w > 0 && l.sheet_h > 0;
              label += ' (' + (own ? l.sheet_w + ' x ' + l.sheet_h : p.sheet_width_mm + ' x ' + p.sheet_height_mm) + ' mm)';
            }
            if (u === 'length') label += ' (' + lineLength(l, p) + ' mm)';
            return h('option', { value: u }, label);
          }));
          unitSel.value = l.unit;
          unitSel.addEventListener('change', function () { l.unit = unitSel.value; updateLine(i); });
        } else if (l.target === 'expense') {
          unitSel = categorySelect(l.category || 'other');
          unitSel.addEventListener('change', function () { l.category = unitSel.value || 'other'; });
        }
        var amount = h('input', { type: 'number', min: '0', step: '0.01', value: l.amount === null ? '' : l.amount, 'aria-label': 'Amount' });
        amount.addEventListener('input', function () { l.amount = numOrNull(amount.value); updateAll(); });
        results[i] = h('div', {}, lineResult(i));

        return [
          h('div', {}, l.description || h('span', { class: 'muted' }, '(no description)'),
            badge ? h('div', {}, h('span', { class: 'badge ' + badge[1] }, badge[0])) : null),
          target,
          p ? qty : h('span', { class: 'muted' }, '\u2014'),
          unitSel || h('span', { class: 'muted' }, '\u2014'),
          l.target === 'skip' ? h('span', { class: 'muted' }, '\u2014') : amount,
          results[i]
        ];
      });

      var confirmBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { postInvoice(d, confirmBtn); } }, 'Confirm & record');

      box.replaceChildren.apply(box, [
        h('h3', {}, 'Check the scanned invoice'),
        h('p', { class: 'hint', style: 'margin-top:0' }, 'Nothing has been recorded yet. Check each line against the invoice ',
          h('a', { href: '#', onclick: function (e) {
            e.preventDefault();
            db.storage.from('invoices').createSignedUrl(d.file_path, 600).then(function (r) {
              if (r.error) toast(r.error.message, 'error'); else window.open(r.data.signedUrl, '_blank', 'noopener');
            });
          } }, '(open ' + d.file_name + ')'),
          ', fix anything that is wrong, then press Confirm & record. Amounts are before tax.'),
        dupNote,
        d.notes ? h('p', { class: 'hint' }, h('strong', {}, 'Note from the scan: '), d.notes) : null,
        d.currency && d.currency !== 'USD' ? h('p', { class: 'form-error' }, 'This invoice appears to be in ' + d.currency + '. Enter the amounts in US dollars.') : null,
        h('div', { class: 'form-grid' },
          field('Supplier', supplier), field('Invoice number', number), field('Invoice date', date),
          field('Invoice total incl. tax ($)', total), field('Tax / VAT ($)', tax), field('Tax', taxMode)),
        table(['Invoice line', 'Goes to', 'Qty', 'Counted in / category', 'Amount ($)', 'Result'], rows),
        summary,
        h('div', { class: 'form-actions' },
          confirmBtn,
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            if (!window.confirm('Discard this scan? Nothing has been recorded.')) return;
            discardInvoiceDraft();
            showTab('purchases');
          } }, 'Discard'))
      ].filter(Boolean));
      updateSummary();
    }

    draw();
    return box;
  }

  // Adds a product the invoice mentions but the inventory doesn't have yet. Cost comes from the invoice.
  function quickAddProduct(line, done) {
    var guess = line.unit === 'length' || line.unit === 'metre' ? 'profile' : line.unit === 'piece' ? 'accessory' : 'glass';
    var kindSel = h('select', { required: true }, Object.keys(KIND_LABELS).map(function (k) { return h('option', { value: k }, KIND_LABELS[k]); }));
    kindSel.value = guess;
    var name = h('input', { type: 'text', required: true, maxlength: 120, value: line.description.slice(0, 120) });
    var cats = { Aluminium: true, Accessories: true };
    products.forEach(function (p) { cats[p.category] = true; });
    var category = h('input', { type: 'text', required: true, maxlength: 80, list: 'quick-categories' });
    var colour = h('input', { type: 'text', maxlength: 60, placeholder: 'e.g. Bronze, White, Clear' });
    var price = h('input', { type: 'number', min: '0', step: '0.01', placeholder: 'Set later in Inventory' });
    var sheetW = h('input', { type: 'number', min: '1', step: '1', value: line.sheet_w || 1830 });
    var sheetH = h('input', { type: 'number', min: '1', step: '1', value: line.sheet_h || 2440 });
    var lengthMm = h('input', { type: 'number', min: '1', step: '1', value: line.length_mm || '', placeholder: 'e.g. 6000' });
    var fPrice = field('', price), fW = field('Sheet width (mm)', sheetW), fH = field('Sheet height (mm)', sheetH);
    var fLen = field('Full length (mm, blank if sold by the metre)', lengthMm);
    var error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    var saveBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add product');
    var dlg = h('dialog', { class: 'void-dialog plain-dialog' });

    function layout() {
      var k = kindSel.value;
      fPrice.firstChild.textContent = k === 'accessory' ? 'Selling price each ($)' : 'Selling price per ' + unitOf(k) + ' ($)';
      fW.style.display = fH.style.display = k === 'glass' ? '' : 'none';
      fLen.style.display = k === 'profile' ? '' : 'none';
    }
    kindSel.addEventListener('change', layout);
    dlg.addEventListener('close', function () { dlg.remove(); });

    dlg.append(h('form', { onsubmit: function (e) {
      e.preventDefault();
      var k = kindSel.value;
      var row = {
        kind: k,
        product_name: name.value.trim(),
        category: category.value.trim(),
        colour: colour.value.trim() || null,
        unit_cost: 0,
        selling_price: parseFloat(price.value) || 0,
        cut_price: 0,
        length_mm: k === 'profile' && parseInt(lengthMm.value, 10) > 0 ? parseInt(lengthMm.value, 10) : null,
        reorder_level: 0
      };
      if (k === 'glass') { row.sheet_width_mm = parseInt(sheetW.value, 10) || 1830; row.sheet_height_mm = parseInt(sheetH.value, 10) || 2440; }
      saveBtn.disabled = true;
      error.hidden = true;
      db.from('inventory').insert([row]).select().single().then(must).then(function (created) {
        return loadProducts().then(function () {
          line.target = 'stock';
          line.product_id = created.id;
          line.confidence = null;
          fitInvoiceUnit(line);
          dlg.close();
          toast(created.product_name + ' added to Inventory', 'ok');
          done();
        });
      }).catch(function (err) {
        error.textContent = (err && err.message) || 'Could not add the product.';
        error.hidden = false;
        saveBtn.disabled = false;
      });
    } },
      h('h3', {}, 'Add a new product'),
      h('p', { class: 'hint', style: 'margin-top:0' }, 'From the invoice line: ' + line.description + '. Stock and cost come from this invoice when you confirm it.'),
      h('div', { class: 'form-grid' },
        field('Type', kindSel), field('Product name', name), field('Category', category),
        h('datalist', { id: 'quick-categories' }, Object.keys(cats).map(function (c) { return h('option', { value: c }); })),
        field('Colour / finish (optional)', colour), fPrice, fW, fH, fLen),
      error,
      h('div', { class: 'form-actions' }, saveBtn,
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { dlg.close(); } }, 'Cancel'))));
    layout();
    document.body.append(dlg);
    dlg.showModal();
    name.focus();
  }

  function invoiceHistoryCard(res, urls) {
    if (res.error) {
      return card('Supplier invoices', h('p', { class: 'hint' }, 'Scanned invoices are not set up yet: re-run supabase/admin.sql and deploy the scan-invoice function.'));
    }
    var list = res.data || [];
    var total = res.count || list.length;
    return card('Supplier invoices',
      table(['Entered', 'Supplier', 'Invoice', 'Invoice total', 'Recorded', 'File', ''],
        list.map(function (i) {
          var label = (i.invoice_no ? 'No. ' + i.invoice_no : 'No number') + (i.invoice_date ? ', ' + plainDate(i.invoice_date) : '');
          return voidedRow([fmtDate(i.created_at), i.supplier, label,
            i.invoice_total === null ? '\u2014' : money(i.invoice_total), money(i.posted_amount),
            urls[i.file_path] ? h('a', { href: urls[i.file_path], target: '_blank', rel: 'noopener' }, 'Open') : '\u2014',
            voidCell(i, function () {
              openVoidDialog({
                title: 'Invoice',
                details: [i.supplier + ', ' + label, 'Recorded ' + money(i.posted_amount) + ' on ' + fmtDate(i.created_at)],
                effect: 'Voids every purchase and expense recorded from this invoice: the stock comes off again and the money is reversed in the ledger. ' +
                  'Not possible if some of that stock has already been sold. You can then scan the invoice again.',
                rpc: 'void_supplier_invoice',
                params: { p_invoice_id: i.id }
              });
            })], i);
        }), [3, 4]),
      total > list.length ? h('div', { class: 'form-actions' },
        h('span', { class: 'muted' }, 'Showing ' + list.length + ' of ' + total),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
          var y = window.scrollY;
          invoiceLimit += 20;
          showTab('purchases').then(function () { window.scrollTo(0, y); });
        } }, 'Load more')) : null,
      list.length ? h('p', { class: 'hint' }, 'File links work for one hour; reopen this tab for fresh links.') : null);
  }

  // --------------------------------------------------------------- purchases

  function renderPurchases() {
    var hs = hist('purchases');
    var purchasesQuery = db.from('purchases').select('*, inventory(product_name, kind, colour), ' + VOID_EMBED, { count: 'exact' });
    if (hs.product) purchasesQuery = purchasesQuery.eq('product_id', hs.product);
    if (searchText(hs.supplier)) purchasesQuery = purchasesQuery.ilike('supplier', '%' + searchText(hs.supplier) + '%');
    return Promise.all([
      loadProducts(),
      filteredHistory(purchasesQuery, hs),
      db.from('supplier_invoices').select('*, ' + VOID_EMBED, { count: 'exact' })
        .order('created_at', { ascending: false }).limit(invoiceLimit)
    ]).then(function (res) {
      var invoicesRes = res[2];
      var paths = (invoicesRes.data || []).map(function (i) { return i.file_path; }).filter(Boolean);
      var signing = paths.length
        ? db.storage.from('invoices').createSignedUrls(paths, 3600).then(function (r) { return r.error ? [] : r.data; })
        : Promise.resolve([]);
      return signing.then(function (signed) {
        var urls = {};
        signed.forEach(function (x) { if (x.signedUrl) urls[x.path] = x.signedUrl; });
        return res.concat([invoiceHistoryCard(invoicesRes, urls)]);
      });
    }).then(function (res) {
      var history = must(res[1]);
      var historyTotal = res[1].count;
      var invoicesCard = res[3];
      var product = productSelect(true);
      var qty = numberInput({ min: '0.01', step: '0.01', value: '1' });
      var cost = numberInput({ min: '0', step: '0.01' });
      var supplier = h('input', { type: 'text', maxlength: 120 });
      var receivedOn = h('input', { type: 'date', required: true, value: isoDay(new Date()), max: isoDay(new Date()) });
      var fQty = field('Quantity received (sqm)', qty);
      var fCost = field('Cost per sqm ($)', cost);
      var conv = h('p', { class: 'hint' }, '');

      // Profiles are received in full lengths at a cost per length; stock and cost are kept per metre.
      function lengthM() {
        var p = productById(product.value);
        return p && p.kind === 'profile' && Number(p.length_mm) > 0 ? Number(p.length_mm) / 1000 : 0;
      }
      function relabel() {
        var p = productById(product.value);
        var k = p ? p.kind || 'glass' : 'glass';
        var m = lengthM();
        fQty.firstChild.textContent = m ? 'Lengths received' : k === 'accessory' ? 'Pieces received' : 'Quantity received (' + unitOf(k) + ')';
        fCost.firstChild.textContent = m ? 'Cost per length ($)' : k === 'accessory' ? 'Cost each ($)' : 'Cost per ' + unitOf(k) + ' ($)';
        qty.step = m || k === 'accessory' ? '1' : '0.01';
        qty.min = m || k === 'accessory' ? '1' : '0.01';
        var n = parseFloat(qty.value), c = parseFloat(cost.value);
        conv.textContent = m && n > 0 ? '= ' + qtyFmt(n * m) + ' m' + (c >= 0 ? ' at ' + money(c / m) + ' / m' : '') : '';
      }
      product.addEventListener('change', function () {
        var p = productById(product.value);
        var m = lengthM();
        cost.value = p ? Math.round(Number(p.unit_cost) * (m || 1) * 100) / 100 : '';
        relabel();
      });
      qty.addEventListener('input', relabel);
      cost.addEventListener('input', relabel);

      var form = h('form', { onsubmit: submitHandler(function () {
        var m = lengthM();
        return db.rpc('record_purchase', {
          p_product_id: product.value,
          p_qty: m ? Math.round(parseFloat(qty.value) * m * 100) / 100 : parseFloat(qty.value),
          p_unit_cost: m ? parseFloat(cost.value) / m : parseFloat(cost.value),
          p_supplier: supplier.value,
          p_received_on: receivedOn.value || null
        }).then(must);
      }, 'Stock received') },
        h('div', { class: 'form-grid' },
          field('Product', product), fQty, fCost, field('Supplier (optional)', supplier), field('Date received', receivedOn)),
        conv,
        h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Receive stock')),
        h('p', { class: 'hint' }, 'The product cost is updated to the average of existing stock and this delivery.')
      );

      panel.replaceChildren(
        h('h2', {}, 'Purchases'),
        invoiceDraft ? invoiceReview(invoiceDraft) : invoiceScanCard(),
        card('Receive stock', form),
        invoicesCard,
        card('Purchase history',
          historyFilters('purchases', [
            { key: 'product', label: 'Product', el: productFilter() },
            { key: 'supplier', label: 'Supplier', el: h('input', { type: 'search', maxlength: 80, placeholder: 'Any supplier' }) }]),
          table(['Date', 'Product', 'Qty', 'Unit cost', 'Total', 'Supplier', ''],
          history.map(function (p) {
            var name = p.inventory ? productName(p.inventory) : '—';
            var k = p.inventory ? p.inventory.kind : null;
            return voidedRow([fmtDate(p.created_at), name, qtyUnit(p.qty_bought, k),
              priceUnit(p.unit_cost, k), money(p.total_cost), p.supplier || '—',
              h('div', { class: 'row-actions' }, p.voided_at ? null : h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
                var day = h('input', { type: 'date', required: true, value: isoDay(new Date(p.created_at)), max: isoDay(new Date()) });
                openVoidDialog({
                  heading: 'Change date received',
                  title: 'Purchase',
                  details: [qtyUnit(p.qty_bought, k) + ' of ' + name + ', ' + money(p.total_cost) + (p.supplier ? ' from ' + p.supplier : ''),
                    'Now dated ' + fmtDate(p.created_at)],
                  effect: 'Moves this purchase and its ledger entry to the day the stock was received. Stock, cost and amounts do not change. The change is logged in Accounting > Date changes.',
                  fields: field('Date received', day),
                  moreParams: function () { return { p_received_on: day.value }; },
                  rpc: 'set_purchase_date',
                  params: { p_purchase_id: p.id },
                  reasonLabel: 'Reason for the change (kept for audit)',
                  placeholder: 'e.g. Delivered on 22 October, entered late',
                  confirmLabel: 'Change date',
                  done: 'Date changed. The reason has been saved.'
                });
              } }, 'Change date'),
              voidCell(p, function () {
                openVoidDialog({
                  title: 'Purchase',
                  details: [fmtDate(p.created_at), qtyUnit(p.qty_bought, k) + ' of ' + name + ' @ ' + priceUnit(p.unit_cost, k),
                    'Total ' + money(p.total_cost) + (p.supplier ? ' from ' + p.supplier : '')],
                  effect: 'Removes ' + qtyUnit(p.qty_bought, k) + ' from stock, recalculates the average cost and reverses ' +
                    money(p.total_cost) + ' in the ledger. Not possible if some of this stock has already been sold.',
                  rpc: 'void_purchase',
                  params: { p_purchase_id: p.id }
                });
              }))], p);
          }), [2, 3, 4]),
          historyFooter('purchases', history.length, historyTotal)),
        h('p', { class: 'hint' }, 'Entered something by mistake? Use Void. Records are never deleted; the reason is kept for audit.')
      );
    });
  }

  // ------------------------------------------------------------- adjustments

  var ADJ_LABELS = {
    breakage: 'Breakage',
    loss: 'Loss / theft',
    'return': 'Customer return (back in stock)',
    manual_adjustment: 'Stock count correction (+/−)'
  };
  var ADJ_HINTS = {
    breakage: 'Removes stock and writes its cost off in the accounts.',
    loss: 'Removes stock and writes its cost off in the accounts.',
    'return': 'Adds stock back. Record any refund under Accounting as an expense.',
    manual_adjustment: 'Use a negative number to remove stock. No accounting entry is made.'
  };
  var ADJ_VOID_EFFECTS = {
    breakage: 'Puts the stock back and reverses the write-off in the accounts.',
    loss: 'Puts the stock back and reverses the write-off in the accounts.',
    'return': 'Takes the returned stock back out again.',
    manual_adjustment: 'Undoes this stock count correction.'
  };

  function renderAdjustments() {
    var hs = hist('adjustments');
    var adjQuery = db.from('stock_adjustments').select('*, inventory(product_name, kind, colour), ' + VOID_EMBED, { count: 'exact' });
    if (hs.product) adjQuery = adjQuery.eq('product_id', hs.product);
    if (hs.type) adjQuery = adjQuery.eq('adjustment_type', hs.type);
    return Promise.all([
      loadProducts(),
      filteredHistory(adjQuery, hs)
    ]).then(function (res) {
      var history = must(res[1]);
      var historyTotal = res[1].count;
      var product = productSelect(true);
      var type = h('select', { required: true }, Object.keys(ADJ_LABELS).map(function (k) { return h('option', { value: k }, ADJ_LABELS[k]); }));
      var qty = numberInput({ step: '0.01', value: '1' });
      var reason = h('input', { type: 'text', required: true, maxlength: 200, placeholder: 'What happened?' });
      var hint = h('p', { class: 'hint' }, ADJ_HINTS.breakage);
      type.addEventListener('change', function () { hint.textContent = ADJ_HINTS[type.value]; });
      var fQty = field('Quantity (sqm)', qty);
      product.addEventListener('change', function () {
        var p = productById(product.value);
        var k = p ? p.kind || 'glass' : 'glass';
        fQty.firstChild.textContent = 'Quantity (' + unitOf(k) + ')';
        qty.step = k === 'accessory' ? '1' : '0.01';
      });

      var form = h('form', { onsubmit: submitHandler(function () {
        return db.rpc('record_adjustment', {
          p_product_id: product.value, p_type: type.value, p_qty: parseFloat(qty.value), p_reason: reason.value
        }).then(must);
      }, 'Adjustment recorded') },
        h('div', { class: 'form-grid' },
          field('Product', product), field('Type', type), fQty, field('Reason', reason)),
        h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Record')),
        hint
      );

      panel.replaceChildren(
        h('h2', {}, 'Breakages & Loss'),
        card('Record a stock adjustment', form),
        card('Adjustment history',
          historyFilters('adjustments', [
            { key: 'product', label: 'Product', el: productFilter() },
            { key: 'type', label: 'Type', el: h('select', {}, h('option', { value: '' }, 'All types'),
              Object.keys(ADJ_LABELS).map(function (k) { return h('option', { value: k }, ADJ_LABELS[k]); })) }]),
          table(['Date', 'Product', 'Type', 'Qty', 'Reason', ''],
          history.map(function (a) {
            var name = a.inventory ? productName(a.inventory) : '—';
            var label = ADJ_LABELS[a.adjustment_type] || a.adjustment_type;
            var k = a.inventory ? a.inventory.kind : null;
            return voidedRow([fmtDate(a.created_at), name,
              h('span', { class: 'badge ' + (a.adjustment_type === 'breakage' || a.adjustment_type === 'loss' ? 'bad' : '') }, label),
              qtyUnit(a.qty, k), a.reason || '—',
              voidCell(a, function () {
                openVoidDialog({
                  title: 'Adjustment',
                  details: [fmtDate(a.created_at), label + ': ' + qtyUnit(a.qty, k) + ' of ' + name, a.reason || ''].filter(Boolean),
                  effect: ADJ_VOID_EFFECTS[a.adjustment_type] || 'Reverses this stock change.',
                  rpc: 'void_adjustment',
                  params: { p_adjustment_id: a.id }
                });
              })], a);
          }), [3]),
          historyFooter('adjustments', history.length, historyTotal)),
        h('p', { class: 'hint' }, 'Entered something by mistake? Use Void. Records are never deleted; the reason is kept for audit.')
      );
    });
  }

  // -------------------------------------------------------------- accounting

  // Same list as accounting_entries_category_check in admin.sql.
  var EXPENSE_CATEGORIES = {
    wages: 'Wages', rent: 'Rent', transport: 'Transport & delivery', fuel: 'Fuel', utilities: 'Electricity, water & phone',
    repairs: 'Repairs & maintenance', supplies: 'Tools & supplies', materials: 'Job materials (glass, aluminium)',
    marketing: 'Advertising', bank_fees: 'Bank charges', taxes: 'Taxes & levies', other: 'Other'
  };

  function categorySelect(value) {
    var sel = h('select', { 'aria-label': 'Category' }, h('option', { value: '' }, 'Choose a category\u2026'),
      Object.keys(EXPENSE_CATEGORIES).map(function (k) { return h('option', { value: k }, EXPENSE_CATEGORIES[k]); }));
    sel.value = value || '';
    return sel;
  }

  // A first guess for invoice charges; the admin can change it.
  function guessCategory(text) {
    var t = String(text || '').toLowerCase();
    if (/deliver|transport|freight|courier|haulage|carriage|toll/.test(t)) return 'transport';
    if (/fuel|diesel|petrol/.test(t)) return 'fuel';
    if (/glass|alumin|profile|silicon|lug|handle/.test(t)) return 'materials';
    if (/vat|tax|levy|duty/.test(t)) return 'taxes';
    if (/repair|service|maintenance/.test(t)) return 'repairs';
    if (/tool|blade|drill|bit|consumable/.test(t)) return 'supplies';
    if (/bank|charge|fee/.test(t)) return 'bank_fees';
    return 'other';
  }

  var range = null;

  function defaultRange() {
    var now = new Date();
    return { from: isoDay(new Date(now.getFullYear(), now.getMonth(), 1)), to: isoDay(now) };
  }

  function renderAccounting() {
    if (!range) range = defaultRange();
    var r = dayRange(range.from, range.to);

    var ledgerQuery = db.from('accounting_entries').select('*, ' + VOID_EMBED).order('created_at', { ascending: false }).limit(200);
    if (r.from) ledgerQuery = ledgerQuery.gte('created_at', r.from);
    if (r.to) ledgerQuery = ledgerQuery.lt('created_at', r.to);
    var voidsQuery = db.from('voids').select('*').order('voided_at', { ascending: false }).limit(100);
    if (r.from) voidsQuery = voidsQuery.gte('voided_at', r.from);
    if (r.to) voidsQuery = voidsQuery.lt('voided_at', r.to);
    var changesQuery = db.from('date_changes').select('*').order('changed_at', { ascending: false }).limit(100);
    if (r.from) changesQuery = changesQuery.gte('changed_at', r.from);
    if (r.to) changesQuery = changesQuery.lt('changed_at', r.to);

    return Promise.all([
      db.rpc('accounting_report', { p_from: r.from, p_to: r.to }),
      ledgerQuery,
      voidsQuery,
      loadProducts(),
      db.rpc('expense_breakdown', { p_from: r.from, p_to: r.to }),
      changesQuery
    ]).then(function (res) {
      var rep = must(res[0])[0];
      var ledger = must(res[1]);
      var voids = must(res[2]);
      var breakdown = must(res[4]);
      var changes = res[5].error ? [] : res[5].data;
      // What each changed purchase was, filled in once loaded.
      var changeWhat = {};
      var changeIds = changes.map(function (c) { return c.entity_id; });
      if (changeIds.length) {
        db.from('purchases').select('id, qty_bought, total_cost, supplier, inventory(product_name, kind, colour)').in('id', changeIds).then(function (pr) {
          (pr.data || []).forEach(function (p) {
            (changeWhat[p.id] || []).forEach(function (el) {
              el.textContent = 'Purchase: ' + qtyUnit(p.qty_bought, p.inventory && p.inventory.kind) + ' ' +
                (p.inventory ? productName(p.inventory) : '') + ' (' + money(p.total_cost) + (p.supplier ? ', ' + p.supplier : '') + ')';
            });
          });
        });
      }

      var from = h('input', { type: 'date', value: range.from || '' });
      var to = h('input', { type: 'date', value: range.to || '' });
      function apply(f, t) { range = { from: f, to: t }; showTab('accounting'); }
      var now = new Date();
      var presets = h('div', { class: 'form-actions', style: 'margin:0' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { var d = defaultRange(); apply(d.from, d.to); } }, 'This month'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
          apply(isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)), isoDay(new Date(now.getFullYear(), now.getMonth(), 0)));
        } }, 'Last month'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { apply(isoDay(new Date(now.getFullYear(), 0, 1)), isoDay(now)); } }, 'This year'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { apply('', ''); } }, 'All time'));

      var filter = h('form', { class: 'range', onsubmit: function (e) { e.preventDefault(); apply(from.value, to.value); } },
        field('From', from), field('To', to),
        h('button', { type: 'submit', class: 'btn btn-primary' }, 'Apply'), presets);

      function line(label, amount, opts) {
        var cells = [label, money(amount)];
        if (opts && opts.total) cells.rowClass = 'total';
        return cells;
      }
      var net = Number(rep.net_profit);
      var pnl = table(['Profit & loss', 'Amount'], [
        line('Counter sales revenue', rep.revenue_total),
        line('Less: cost of goods sold', -rep.cogs_total),
        line('Delivery fees charged', rep.delivery_total || 0),
        line('Fabrication payments received', rep.job_revenue_total),
        line('Less: fabrication materials used', -rep.job_materials_total),
        line('Less: breakages and losses', -rep.writeoffs_total),
        line('Gross profit', rep.gross_profit, { total: true }),
        line('Less: expenses', -rep.expenses_total),
        line('Plus: other income', rep.income_total),
        line('Net profit', net, { total: true })
      ], [1]);

      var kind = h('select', { required: true }, h('option', { value: 'expense' }, 'Expense'), h('option', { value: 'income' }, 'Other income'));
      var category = categorySelect('');
      category.required = true;
      var fCategory = field('Category', category);
      var amount = numberInput({ min: '0.01', step: '0.01' });
      var desc = h('input', { type: 'text', required: true, maxlength: 200, placeholder: 'e.g. Fuel for delivery to Gweru' });
      var paidOn = h('input', { type: 'date', required: true, value: isoDay(new Date()), max: isoDay(new Date()) });
      var receipt = h('input', { type: 'file', accept: 'application/pdf,image/*' });
      kind.addEventListener('change', function () {
        var exp = kind.value === 'expense';
        fCategory.style.display = exp ? '' : 'none';
        category.required = exp;
      });
      var entryForm = h('form', { onsubmit: submitHandler(function () {
        var file = receipt.files && receipt.files[0];
        var upload = file ? prepareInvoiceFile(file).then(function (f) {
          var ext = String(f.name).split('.').pop().toLowerCase();
          if (!INVOICE_TYPES[ext]) throw new Error('The receipt must be a PDF or a photo (JPG, PNG or WebP).');
          if (f.size > 10 * 1048576) throw new Error('The receipt file is larger than 10 MB.');
          var path = invoicePath(f);
          return db.storage.from('invoices').upload(path, f, { contentType: INVOICE_TYPES[ext] }).then(function (r) {
            if (r.error) throw r.error;
            return path;
          });
        }) : Promise.resolve(null);
        return upload.then(function (path) {
          return db.rpc('record_expense', {
            p_kind: kind.value, p_amount: parseFloat(amount.value), p_description: desc.value,
            p_category: kind.value === 'expense' ? category.value : null,
            p_paid_on: paidOn.value || null,
            p_receipt_path: path
          }).then(must).catch(function (err) {
            if (path) db.storage.from('invoices').remove([path]);
            throw err;
          });
        });
      }, 'Entry recorded') },
        h('div', { class: 'form-grid' }, field('Type', kind), fCategory, field('Amount ($)', amount), field('Date paid', paidOn),
          field('Description', desc), field('Receipt photo or PDF (optional)', receipt)),
        h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add entry')),
        h('p', { class: 'hint' }, 'Wages are easier to record from the Staff tab, which also keeps each person\u2019s pay history.')
      );

      var expTotal = breakdown.reduce(function (s, b) { return s + Number(b.amount); }, 0);
      var breakdownTable = table(['Expenses by category', 'Amount', 'Share'],
        breakdown.map(function (b) {
          return [EXPENSE_CATEGORIES[b.category] || 'Uncategorised', money(b.amount), expTotal > 0 ? pct(Number(b.amount) / expTotal * 100) : ''];
        }).concat(breakdown.length ? [Object.assign(['Total expenses', money(expTotal), ''], { rowClass: 'total' })] : []), [1, 2]);

      function ledgerVoid(l) {
        if (l.voided_at) return voidCell(l);
        if ((l.entry_type !== 'expense' && l.entry_type !== 'income') || l.reversal_of) return '';
        if (l.invoice_id) return h('span', { class: 'muted' }, 'Void the invoice in Purchases');
        return voidCell(l, function () {
          openVoidDialog({
            title: l.entry_type === 'income' ? 'Income' : 'Expense',
            details: [fmtDate(l.created_at), (l.description || '') + ': ' + money(Math.abs(l.amount))],
            effect: 'Adds an opposite entry today so this ' + (l.entry_type === 'income' ? 'income' : 'expense') +
              ' no longer counts. If it was a wage payment it is also marked voided in Staff.',
            rpc: 'void_expense',
            params: { p_entry_id: l.id },
            placeholder: 'e.g. Entered twice, or wrong amount (should have been $45)'
          });
        });
      }

      panel.replaceChildren(
        h('h2', {}, 'Accounting'),
        filter,
        card('', pnl, h('p', { class: 'hint' }, 'Stock bought in this period: ' + money(rep.purchases_total) + ' (cash spent; it becomes cost of goods sold when sold). ' +
          'Fabrication is counted when the customer pays and when materials leave stock for a job.')),
        card('', breakdownTable),
        card('Add expense or income', entryForm),
        card('Ledger (latest 200 in period)', table(['Date', 'Type', 'Category', 'Description', 'Amount', ''],
          ledger.map(function (l) {
            return voidedRow([fmtDate(l.created_at), l.entry_type.replace('_', ' '),
              l.category ? EXPENSE_CATEGORIES[l.category] || l.category : '\u2014',
              h('div', {}, l.description || '—', l.receipt_path ? h('div', {}, h('a', { href: '#', onclick: function (e) {
                e.preventDefault();
                db.storage.from('invoices').createSignedUrl(l.receipt_path, 600).then(function (r) {
                  if (r.error) toast(r.error.message, 'error'); else window.open(r.data.signedUrl, '_blank', 'noopener');
                });
              } }, 'Receipt')) : null),
              h('span', { class: Number(l.amount) < 0 ? 'neg' : 'pos' }, money(l.amount)), ledgerVoid(l)], l);
          }), [4])),
        card('Voids log (in period)', table(['Voided', 'What', 'Originally entered', 'Reason', 'By'],
          voids.map(function (v) {
            return [fmtDate(v.voided_at), voidSubject(v), v.snapshot && v.snapshot.created_at ? fmtDate(v.snapshot.created_at) : '\u2014',
              v.reason, v.voided_by];
          }))),
        card('Date changes (in period)', table(['Changed', 'What', 'From', 'To', 'Reason', 'By'],
          changes.map(function (c) {
            var what = h('span', {}, 'Purchase');
            (changeWhat[c.entity_id] = changeWhat[c.entity_id] || []).push(what);
            if (c.entity_type === 'purchase_void') what = h('div', {}, what, h('div', { class: 'muted' }, 'Date of its void'));
            return [fmtDate(c.changed_at), what, fmtDate(c.old_at), fmtDate(c.new_at), c.reason, c.changed_by];
          })))
      );
    });
  }

  // One-line description of a voided record, from the snapshot taken when it was voided.
  function voidSubject(v) {
    var s = v.snapshot || {};
    if (v.entity_type === 'purchase') {
      return 'Purchase: ' + qtyUnit(s.qty_bought, snapKind(s)) + ' ' + (s.product_name || '') + ' (' + money(s.total_cost) + ')';
    }
    if (v.entity_type === 'receipt') {
      return 'Receipt ' + receiptNo(s.receipt_no) + ' (' + money(s.total_amount) + (s.customer_name ? ', ' + s.customer_name : '') + ')';
    }
    if (v.entity_type === 'job_payment') {
      return 'Job payment: ' + jobNo(s.job_no) + ' (' + money(s.amount) + (s.customer_name ? ', ' + s.customer_name : '') + ')';
    }
    if (v.entity_type === 'product') {
      return 'Product deleted: ' + productName(s) + (s.category ? ' (' + s.category + ')' : '');
    }
    if (v.entity_type === 'supplier_invoice') {
      return 'Supplier invoice: ' + (s.supplier || '') + (s.invoice_no ? ' no. ' + s.invoice_no : '') + ' (' + money(s.posted_amount) + ')';
    }
    if (v.entity_type === 'expense') {
      return (s.entry_type === 'income' ? 'Income: ' : 'Expense: ') + (s.description || '') + ' (' + money(Math.abs(s.amount)) + ')';
    }
    return (ADJ_LABELS[s.adjustment_type] || 'Adjustment') + ': ' + qtyUnit(s.qty, snapKind(s)) + ' ' + (s.product_name || '');
  }

  function snapKind(s) { var p = productById(s.product_id); return p ? p.kind : null; }

  // ------------------------------------------------------------------- leads

  var replyingTo = null;

  var INQUIRY_LABELS = {
    'clear-float': 'clear float glass', reflective: 'reflective glass', mirror: 'mirror glass',
    frosted: 'frosted glass', tinted: 'tinted glass', laminated: 'laminated glass',
    patterned: 'patterned glass', bulk: 'bulk order', other: 'glass',
    aluminium: 'aluminium and accessories', 'windows-doors': 'custom windows and doors'
  };

  function sendReply(lead, subject, message) {
    return invokeFn('reply-lead', { leadId: lead.id, subject: subject, message: message });
  }

  // Calls an admin-only edge function and turns its JSON error into a thrown Error.
  function invokeFn(name, body) {
    return db.functions.invoke(name, { body: body }).then(function (res) {
      if (!res.error) return res.data;
      var ctx = res.error.context;
      if (ctx && typeof ctx.json === 'function') {
        return ctx.json().then(function (b) { throw new Error((b && b.error) || 'The request failed.'); },
          function () { throw new Error('The request failed.'); });
      }
      throw new Error(res.error.message || 'The request failed.');
    });
  }

  function replyCard(lead, replies) {
    var subject = h('input', { type: 'text', required: true, maxlength: 200,
      value: 'Re: Your Tacoa enquiry about ' + (INQUIRY_LABELS[lead.inquiry_type] || 'glass') });
    var message = h('textarea', { required: true, rows: '9', maxlength: 10000 });
    message.value = 'Hi ' + lead.first_name + ',\n\nThank you for contacting Tacoa General Trading.\n\n\n\nKind regards,\nTacoa General Trading\n+263 78 878 7922\ninfo@tacoatrading.com';

    var form = h('form', { onsubmit: submitHandler(function () {
      return sendReply(lead, subject.value.trim(), message.value.trim()).then(function () { replyingTo = null; });
    }, 'Reply sent') },
      h('div', { class: 'form-grid' }, field('To', h('input', { type: 'text', value: lead.email, readonly: true })), field('Subject', subject)),
      field('Message', message),
      h('div', { class: 'form-actions' },
        h('button', { type: 'submit', class: 'btn btn-primary' }, 'Send reply'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { replyingTo = null; showTab('leads'); } }, 'Cancel')),
      h('p', { class: 'hint' }, 'Sent from info@tacoatrading.com. Customer replies arrive in that mailbox, and a copy of this message is sent there too.')
    );

    return card('Reply to ' + lead.first_name + ' ' + lead.last_name,
      h('div', { class: 'muted' }, 'Their message:'),
      h('div', { class: 'msg-cell' }, lead.message),
      replies.length ? h('div', {},
        h('p', { class: 'muted' }, 'Already sent:'),
        replies.map(function (r) {
          return h('div', { class: 'msg-cell' }, h('strong', {}, fmtDate(r.created_at) + ' \u2014 ' + r.subject), '\n', r.body, '\n\n');
        })) : null,
      form);
  }

  function renderLeads() {
    function quoteBtn(l) {
      return h('div', {}, h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
        resetQuoteDraft();
        quoteDraft.name = (l.first_name + ' ' + l.last_name).trim();
        quoteDraft.phone = l.phone || '';
        quoteDraft.email = l.email || '';
        quoteDraft.leadId = l.id;
        quoteDraft.leadMessage = l.message || '';
        viewingQuote = null;
        showTab('quotes'); window.scrollTo(0, 0);
      } }, 'Create quote'),
      h('button', { type: 'button', class: 'btn btn-small', style: 'margin-top:4px', onclick: function () {
        jobDraft = newJobDraft();
        jobDraft.name = (l.first_name + ' ' + l.last_name).trim();
        jobDraft.phone = l.phone || '';
        jobDraft.email = l.email || '';
        jobDraft.site = l.location || '';
        jobDraft.leadId = l.id;
        jobDraft.leadMessage = l.message || '';
        viewingJob = null;
        showTab('jobs'); window.scrollTo(0, 0);
      } }, 'Create job'));
    }

    return Promise.all([
      db.from('leads').select('*').order('created_at', { ascending: false }).limit(200),
      db.from('lead_replies').select('lead_id, subject, body, created_at').order('created_at', { ascending: true })
    ]).then(function (res) {
      var leads = must(res[0]);
      var allReplies = res[1].error ? [] : res[1].data;
      var byLead = {};
      allReplies.forEach(function (r) { (byLead[r.lead_id] = byLead[r.lead_id] || []).push(r); });

      var rows = leads.map(function (l) {
        var sent = byLead[l.id] || [];
        var status = h('select', { 'aria-label': 'Status', onchange: function (e) {
          db.from('leads').update({ status: e.target.value }).eq('id', l.id).then(function (res) {
            if (res.error) toast(res.error.message, 'error'); else { toast('Status updated', 'ok'); refreshLeadBadge(); }
          });
        } }, ['new', 'contacted', 'won', 'lost'].map(function (s) {
          return h('option', { value: s, selected: s === l.status }, s);
        }));
        var phone = String(l.phone || '').replace(/[^\d+]/g, '');
        return [
          fmtDate(l.created_at),
          h('div', {}, h('strong', {}, l.first_name + ' ' + l.last_name), h('div', { class: 'muted' }, l.location || '')),
          h('div', {},
            phone ? h('a', { href: 'tel:' + phone }, l.phone) : l.phone,
            l.email ? h('div', {}, l.email) : null),
          l.inquiry_type,
          h('div', { class: 'msg-cell' }, l.message),
          status,
          l.email
            ? h('div', {},
                h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
                  replyingTo = l.id; showTab('leads'); window.scrollTo(0, 0);
                } }, 'Reply'),
                sent.length ? h('div', { class: 'muted' }, sent.length + ' sent') : null,
                quoteBtn(l))
            : h('div', {}, h('span', { class: 'muted' }, 'No email'), quoteBtn(l))
        ];
      });

      var target = replyingTo ? leads.filter(function (l) { return l.id === replyingTo; })[0] : null;
      panel.replaceChildren(
        h('h2', {}, 'Enquiries'),
        target ? replyCard(target, byLead[target.id] || []) : '',
        card('', table(['Received', 'Name', 'Contact', 'Type', 'Message', 'Status', 'Actions'], rows))
      );
    });
  }

  // ------------------------------------------------------------------ quotes
  // A quote never changes stock or the accounts. Accepting one records it as a normal sale/receipt.

  var quoteItems = [];      // [{ product_id, name, qty, price }]
  var viewingQuote = null;
  var quoteDraft = { name: '', phone: '', email: '', days: '14', notes: '', delivery: '', leadId: null, leadMessage: '' };

  function resetQuoteDraft() {
    quoteItems = [];
    quoteDraft = { name: '', phone: '', email: '', days: '14', notes: '', delivery: '', leadId: null, leadMessage: '' };
  }

  function quoteNo(n) { return 'QUO-' + String(n).padStart(6, '0'); }
  function validText(d) { return new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { dateStyle: 'long' }); }
  function isExpired(q) { return q.status === 'open' && q.valid_until < isoDay(new Date()); }

  function fetchQuote(id) {
    return db.from('quotes')
      .select('*, quote_items(description, detail, qty, unit_price, total_amount, whole_qty, whole_price, inventory(kind))')
      .eq('id', id).single().then(must);
  }

  function quoteSpec(q) {
    var f = firstName(q.customer_name);
    var footer = [];
    if (q.notes) footer.push('Notes: ' + q.notes);
    footer.push('Prices are subject to stock availability. To go ahead, reply to this quote or call us on +263 78 878 7922.');
    return {
      title: 'QUOTATION',
      number: quoteNo(q.quote_no),
      dateLine: 'Valid until ' + validText(q.valid_until),
      who: [q.customer_name || 'Customer', q.customer_phone, q.customer_email].filter(Boolean),
      lines: (q.quote_items || []).map(function (i) {
        var k = i.inventory ? i.inventory.kind : null;
        return { name: i.description, detail: i.detail, qty: i.qty, price: i.unit_price, amount: i.total_amount, kind: k,
          qtyText: i.whole_qty ? lineQtyText(i.qty, k, i.whole_qty) : null,
          priceText: i.whole_qty ? linePriceText(i.unit_price, k, i.whole_qty, i.whole_price) : null };
      }).concat(deliveryLine(q.delivery_fee)),
      total: q.total_amount,
      footer: footer,
      terms: termsLines('terms_quote'),
      fileName: 'Quote-' + quoteNo(q.quote_no) + '.pdf',
      phone: q.customer_phone,
      whatsappText: (f ? 'Hi ' + f + ', here' : 'Here') + ' is your quotation ' + quoteNo(q.quote_no) +
        ' from Tacoa General Trading. Total: ' + money(q.total_amount) + ', valid until ' + validText(q.valid_until) + '.'
    };
  }

  function quoteStatusBadge(q) {
    if (isExpired(q)) return h('span', { class: 'badge warn' }, 'Expired');
    return h('span', { class: 'badge ' + (q.status === 'declined' ? 'bad' : '') }, q.status);
  }

  function quoteCard(q) {
    var spec = quoteSpec(q);
    var isOpen = q.status === 'open';
    var rows = (q.quote_items || []).map(function (i) {
      var k = i.inventory ? i.inventory.kind : null;
      return [itemLabel(i.description, i.detail), lineQtyText(i.qty, k, i.whole_qty), linePriceText(i.unit_price, k, i.whole_qty, i.whole_price), money(i.total_amount)];
    }).concat(deliveryRow(q.delivery_fee));
    var totalRow = ['Total', '', '', money(q.total_amount)];
    totalRow.rowClass = 'total';
    rows.push(totalRow);

    var emailIn = h('input', { type: 'email', maxlength: 254, placeholder: 'customer@example.com', value: q.customer_email || '' });
    var sendBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: function () {
      var to = emailIn.value.trim();
      if (!to || !emailIn.checkValidity()) { toast('Enter a valid email address.', 'error'); return; }
      sendBtn.disabled = true;
      var b64 = buildPdf(spec).output('datauristring').split(',')[1];
      invokeFn('send-quote', { quoteId: q.id, to: to, pdfBase64: b64 }).then(function () {
        toast('Quote emailed to ' + to, 'ok');
        sendBtn.textContent = 'Email again';
      }).catch(function (err) {
        toast((err && err.message) || 'The email could not be sent.', 'error');
      }).then(function () { sendBtn.disabled = false; });
    } }, q.emailed_at ? 'Email again' : 'Email quote');

    var acceptBtn = h('button', { type: 'button', class: 'btn btn-primary', onclick: function () {
      if (!window.confirm('Record this quote as paid? Stock will be removed and the sale added to the accounts.')) return;
      acceptBtn.disabled = true;
      db.rpc('accept_quote', { p_quote_id: q.id }).then(must).then(function (receiptId) {
        viewingQuote = null;
        viewingReceipt = receiptId;
        toast('Sale recorded. Receipt ready.', 'ok');
        return showTab('sales').then(function () { window.scrollTo(0, 0); });
      }).catch(function (err) {
        toast((err && err.message) || 'Could not record the sale.', 'error');
        acceptBtn.disabled = false;
      });
    } }, 'Customer paid: record sale');

    var declineBtn = h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
      if (!window.confirm('Mark this quote as declined?')) return;
      db.rpc('decline_quote', { p_quote_id: q.id }).then(must).then(function () {
        toast('Quote marked declined', 'ok');
        return showTab('quotes');
      }).catch(function (err) { toast((err && err.message) || 'Could not update the quote.', 'error'); });
    } }, 'Mark declined');

    return card('Quote ' + quoteNo(q.quote_no),
      h('p', { class: 'muted' }, fmtDate(q.created_at) + ' \u00b7 ' + (q.customer_name || 'Customer') +
        (q.customer_phone ? ' \u00b7 ' + q.customer_phone : '') + ' \u00b7 valid until ' + validText(q.valid_until) + ' \u00b7 ',
        quoteStatusBadge(q)),
      table(['Item', 'Qty', 'Price', 'Amount'], rows, [1, 2, 3]),
      q.notes ? h('p', { class: 'msg-cell' }, 'Notes: ' + q.notes) : null,
      h('div', { class: 'form-actions' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { buildPdf(spec).save(spec.fileName); } }, 'Download PDF'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { shareOnWhatsApp(spec); } }, 'Send on WhatsApp'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { viewingQuote = null; showTab('quotes'); } }, 'Close')),
      isOpen ? h('div', { class: 'form-grid', style: 'margin-top:14px' }, field('Email to', emailIn), h('div', {}, sendBtn)) : null,
      q.emailed_at ? h('p', { class: 'hint' }, 'Last emailed ' + fmtDate(q.emailed_at) + '.') : null,
      isOpen ? h('div', { class: 'form-actions' }, acceptBtn, declineBtn) : null,
      isOpen ? h('p', { class: 'hint' }, 'Nothing is taken out of stock until you press "Customer paid: record sale".') : null,
      q.status === 'accepted' && q.receipt_id ? h('div', { class: 'form-actions' },
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
          viewingReceipt = q.receipt_id; showTab('sales'); window.scrollTo(0, 0);
        } }, 'View receipt')) : null);
  }

  function renderQuotes() {
    return Promise.all([
      loadProducts(),
      db.from('quotes').select('id, quote_no, customer_name, total_amount, valid_until, status, created_at, emailed_at')
        .order('created_at', { ascending: false }).limit(100),
      viewingQuote ? fetchQuote(viewingQuote) : Promise.resolve(null),
      loadSettings()
    ]).then(function (res) {
      var history = must(res[1]);
      var open = res[2];

      var customer = h('input', { type: 'text', maxlength: 120, value: quoteDraft.name });
      var phone = h('input', { type: 'tel', maxlength: 40, placeholder: '0777 123 456', value: quoteDraft.phone });
      var email = h('input', { type: 'email', maxlength: 254, placeholder: 'customer@example.com', value: quoteDraft.email });
      var days = h('input', { type: 'number', min: '1', max: '365', step: '1', required: true, value: quoteDraft.days });
      var notes = h('textarea', { rows: '3', maxlength: 1000, placeholder: 'Delivery, cutting, payment terms\u2026' });
      notes.value = quoteDraft.notes;
      customer.addEventListener('input', function () { quoteDraft.name = customer.value; });
      phone.addEventListener('input', function () { quoteDraft.phone = phone.value; });
      email.addEventListener('input', function () { quoteDraft.email = email.value; });
      days.addEventListener('input', function () { quoteDraft.days = days.value; });
      notes.addEventListener('input', function () { quoteDraft.notes = notes.value; });

      var itemsBox = h('div', {});
      var total = h('strong', {}, money(0));
      var delivery = h('input', { type: 'number', min: '0', step: '0.01', placeholder: '0.00', value: quoteDraft.delivery || '' });
      delivery.addEventListener('input', function () { quoteDraft.delivery = delivery.value; redraw(); });

      // Quotes don't check or reserve stock; that happens when the sale is recorded.
      var entry = itemEntry(function (item) {
        quoteItems.push(item);
        redraw();
      }, null);

      function redraw() {
        var sum = 0;
        var rows = quoteItems.map(function (c, i) {
          var amount = lineAmount(c);
          sum += amount;
          return [itemLabel(c.name, c.detail), lineQtyText(c.qty, c.kind, c.whole_qty), linePriceText(c.price, c.kind, c.whole_qty, c.whole_price), money(amount),
            h('button', { type: 'button', class: 'btn btn-small', onclick: function () { quoteItems.splice(i, 1); redraw(); } }, 'Remove')];
        });
        total.textContent = money(sum + (parseFloat(delivery.value) > 0 ? parseFloat(delivery.value) : 0));
        itemsBox.replaceChildren(quoteItems.length
          ? table(['Item', 'Qty', 'Price', 'Amount', ''], rows, [1, 2, 3])
          : h('p', { class: 'empty' }, 'No items added yet.'));
      }

      var form = h('form', { onsubmit: submitHandler(function () {
        if (!quoteItems.length) throw new Error('Add at least one item to the quote.');
        var fee = parseFloat(delivery.value) || 0;
        if (fee < 0) throw new Error('The delivery fee cannot be negative.');
        var items = quoteItems.map(function (c) { return { product_id: c.product_id, qty: c.qty, unit_price: c.price, detail: c.detail, whole_qty: c.whole_qty, whole_price: c.whole_price }; });
        return db.rpc('create_quote', {
          p_items: items, p_customer: customer.value, p_phone: phone.value, p_email: email.value,
          p_valid_days: parseInt(days.value, 10), p_notes: notes.value, p_lead_id: quoteDraft.leadId, p_delivery_fee: fee
        }).then(must).then(function (id) {
          viewingQuote = id;
          resetQuoteDraft();
        });
      }, 'Quote created. Ready to send below.') },
        quoteDraft.leadMessage ? h('div', {},
          h('p', { class: 'muted' }, 'Their enquiry:'),
          h('div', { class: 'msg-cell' }, quoteDraft.leadMessage)) : null,
        h('div', { class: 'form-grid' },
          field('Customer name', customer), field('Customer phone (for WhatsApp)', phone), field('Customer email', email),
          field('Valid for (days)', days)),
        h('h3', { style: 'margin-top:18px' }, 'Items'),
        entry,
        itemsBox,
        h('div', { class: 'form-grid', style: 'margin-top:12px' }, field('Delivery fee ($, optional)', delivery)),
        field('Notes (shown on the quote)', notes),
        h('div', { class: 'form-actions' },
          h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create quote'),
          h('span', {}, 'Total: ', total),
          quoteDraft.leadId || quoteItems.length || quoteDraft.name
            ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () { resetQuoteDraft(); showTab('quotes'); } }, 'Clear form')
            : null)
      );
      redraw();

      var rows = history.map(function (q) {
        return [quoteNo(q.quote_no), fmtDate(q.created_at), q.customer_name || '\u2014', money(q.total_amount),
          validText(q.valid_until), quoteStatusBadge(q),
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            viewingQuote = q.id; showTab('quotes'); window.scrollTo(0, 0);
          } }, 'View')];
      });

      panel.replaceChildren(
        h('h2', {}, 'Quotes'),
        open ? quoteCard(open) : '',
        card('New quote', form),
        card('Recent quotes', table(['Quote', 'Date', 'Customer', 'Total', 'Valid until', 'Status', ''], rows, [3])),
        termsCard('terms_quote', 'Terms & conditions on quotes',
          'Printed at the end of every quote PDF from this tab (download, WhatsApp and email).', false)
      );
    });
  }

  // ------------------------------------------------------------- fabrication
  // A job is quoted to the customer as priced lines (windows, doors, installation...).
  // Its materials list is internal: stock is only taken when production starts.

  var JOB_STATUS = {
    quote: 'Quote', accepted: 'Accepted', in_production: 'In production',
    ready: 'Ready', completed: 'Completed', cancelled: 'Cancelled'
  };
  var LINE_TYPES = { item: 'Window / door / item', installation: 'Installation', delivery: 'Delivery', other: 'Other (extras\u2026)' };
  var PAY_METHODS = ['Cash', 'EcoCash', 'Bank transfer', 'Card', 'Other'];

  var viewingJob = null;
  var jobDraft = newJobDraft();

  function newJobDraft() {
    return { id: null, no: null, title: '', name: '', phone: '', email: '', site: '', notes: '', days: '14', labour: '0',
      lines: [], materials: [], leadId: null, leadMessage: '' };
  }

  function jobNo(n) { return 'JOB-' + String(n).padStart(6, '0'); }
  function round2(n) { return Math.round(n * 100) / 100; }

  function jobBadge(j) {
    if (j.status === 'quote' && j.valid_until && j.valid_until < isoDay(new Date())) return h('span', { class: 'badge warn' }, 'Quote expired');
    var cls = j.status === 'cancelled' ? 'bad' : j.status === 'quote' ? 'warn' : '';
    return h('span', { class: 'badge ' + cls }, JOB_STATUS[j.status] || j.status);
  }

  function lineDetail(l) {
    var size = l.width_mm && l.height_mm ? l.width_mm + ' x ' + l.height_mm + ' mm' : l.width_mm ? l.width_mm + ' mm' : null;
    return [size, l.colour].filter(Boolean).join(' \u00b7 ');
  }

  function activePayments(j) { return (j.job_payments || []).filter(function (p) { return !p.voided_at; }); }
  function jobPaid(j) { return round2(activePayments(j).reduce(function (s, p) { return s + Number(p.amount); }, 0)); }
  function materialsCost(list) {
    return round2(list.reduce(function (s, m) { return s + round2(Number(m.qty) * Number(m.unit_cost)); }, 0));
  }

  function fetchJob(id) {
    return db.from('jobs')
      .select('*, job_lines(*), job_materials(*, inventory(product_name, kind, colour)), job_payments(*, ' + VOID_EMBED + ')')
      .eq('id', id).single().then(must).then(function (j) {
        (j.job_lines || []).sort(function (a, b) { return a.position - b.position; });
        (j.job_materials || []).sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
        (j.job_payments || []).sort(function (a, b) { return a.created_at < b.created_at ? -1 : 1; });
        return j;
      });
  }

  function jobWho(j) { return [j.customer_name || 'Customer', j.customer_phone, j.customer_email, j.site_address].filter(Boolean); }

  function jobSpec(j) {
    var f = firstName(j.customer_name);
    var isQuote = j.status === 'quote';
    var paid = jobPaid(j);
    var footer = ['Job: ' + j.title];
    if (j.notes) footer.push('Notes: ' + j.notes);
    if (isQuote) footer.push('To go ahead, reply to this quote or call us on +263 78 878 7922.');
    else footer.push('Paid to date: ' + money(paid) + '. Balance due: ' + money(Number(j.total_amount) - paid) + '.');
    return {
      title: isQuote ? 'QUOTATION' : 'ORDER',
      number: jobNo(j.job_no),
      dateLine: isQuote && j.valid_until ? 'Valid until ' + validText(j.valid_until) : fmtDate(j.created_at),
      who: jobWho(j),
      lines: (j.job_lines || []).map(function (l) {
        return { name: l.description, detail: lineDetail(l), qtyText: qtyFmt(l.qty), priceText: money(l.unit_price), amount: l.total_amount };
      }),
      total: j.total_amount,
      footer: footer,
      terms: termsLines('terms_fabrication'),
      fileName: (isQuote ? 'Quote-' : 'Order-') + jobNo(j.job_no) + '.pdf',
      phone: j.customer_phone,
      whatsappText: (f ? 'Hi ' + f + ', here' : 'Here') + ' is your ' + (isQuote ? 'quotation' : 'order') + ' ' + jobNo(j.job_no) +
        ' from Tacoa General Trading for ' + j.title + '. Total: ' + money(j.total_amount) +
        (isQuote && j.valid_until ? ', valid until ' + validText(j.valid_until) + '.' : '. Balance due: ' + money(Number(j.total_amount) - paid) + '.')
    };
  }

  function paymentSpec(j, pay) {
    var f = firstName(j.customer_name);
    var list = activePayments(j);
    var upTo = round2(list.filter(function (p) { return p.created_at <= pay.created_at; })
      .reduce(function (s, p) { return s + Number(p.amount); }, 0));
    var n = (j.job_payments || []).indexOf(pay) + 1;
    var number = jobNo(j.job_no) + '-P' + n;
    return {
      title: 'PAYMENT RECEIPT',
      number: number,
      dateLine: fmtDate(pay.created_at),
      who: jobWho(j),
      lines: [{ name: 'Payment towards ' + j.title, detail: [pay.method, pay.note].filter(Boolean).join(' \u00b7 '),
        qtyText: '1', priceText: money(pay.amount), amount: pay.amount }],
      total: pay.amount,
      footer: ['Job ' + jobNo(j.job_no) + ' total: ' + money(j.total_amount) + '. Paid to date: ' + money(upTo) +
        '. Balance: ' + money(Number(j.total_amount) - upTo) + '.', 'Thank you for your business.'],
      fileName: 'Payment-' + number + '.pdf',
      phone: j.customer_phone,
      whatsappText: (f ? 'Hi ' + f + ', here' : 'Here') + ' is your payment receipt ' + number + ' from Tacoa General Trading. Amount: ' +
        money(pay.amount) + '. Balance: ' + money(Number(j.total_amount) - upTo) + '. Thank you!'
    };
  }

  function draftFromJob(j) {
    var d = newJobDraft();
    d.id = j.id; d.no = j.job_no; d.title = j.title || ''; d.name = j.customer_name || ''; d.phone = j.customer_phone || '';
    d.email = j.customer_email || ''; d.site = j.site_address || ''; d.notes = j.notes || ''; d.labour = String(j.labour_cost || 0);
    d.days = j.valid_until ? String(Math.max(1, Math.round((new Date(j.valid_until + 'T00:00:00') - new Date(isoDay(new Date()) + 'T00:00:00')) / 864e5))) : '14';
    d.status = j.status;
    d.lines = (j.job_lines || []).map(function (l) {
      return { line_type: l.line_type, description: l.description, width_mm: l.width_mm, height_mm: l.height_mm,
        colour: l.colour, qty: Number(l.qty), unit_price: Number(l.unit_price) };
    });
    d.materials = (j.job_materials || []).map(function (m) {
      var p = productById(m.product_id);
      return { product_id: m.product_id, name: p ? productName(p) : (m.inventory ? productName(m.inventory) : 'Product'),
        kind: p ? p.kind : (m.inventory ? m.inventory.kind : null), qty: Number(m.qty), detail: m.detail,
        unit_cost: p ? Number(p.unit_cost) : Number(m.unit_cost) };
    });
    return d;
  }

  function jobStatusButton(j, label, status, confirmText, primary) {
    var btn = h('button', { type: 'button', class: 'btn ' + (primary ? 'btn-primary' : 'btn-small'), onclick: function () {
      if (confirmText && !window.confirm(confirmText)) return;
      btn.disabled = true;
      db.rpc('set_job_status', { p_job_id: j.id, p_status: status, p_reason: null }).then(must).then(function () {
        toast('Job marked ' + JOB_STATUS[status].toLowerCase(), 'ok');
        return showTab('jobs');
      }).catch(function (err) {
        toast((err && err.message) || 'Could not update the job.', 'error');
        btn.disabled = false;
      });
    } }, label);
    return btn;
  }

  function jobCard(j) {
    var spec = jobSpec(j);
    var paid = jobPaid(j);
    var balance = round2(Number(j.total_amount) - paid);
    var mats = j.job_materials || [];
    var matCost = materialsCost(mats);
    var profit = round2(Number(j.total_amount) - matCost - Number(j.labour_cost));
    var editable = j.status === 'quote' || j.status === 'accepted';
    var started = j.status === 'in_production' || j.status === 'ready';
    var closed = j.status === 'completed' || j.status === 'cancelled';

    var rows = (j.job_lines || []).map(function (l) {
      return [itemLabel(l.description, lineDetail(l)), qtyFmt(l.qty), money(l.unit_price), money(l.total_amount)];
    });
    var totalRow = ['Total', '', '', money(j.total_amount)]; totalRow.rowClass = 'total'; rows.push(totalRow);
    var paidRow = ['Paid', '', '', money(paid)]; paidRow.rowClass = 'summary'; rows.push(paidRow);
    var balRow = ['Balance due', '', '', h('strong', { class: balance > 0 ? 'neg' : 'pos' }, money(balance))]; balRow.rowClass = 'summary'; rows.push(balRow);

    var actions = [
      h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { buildPdf(spec).save(spec.fileName); } },
        j.status === 'quote' ? 'Download quote PDF' : 'Download order PDF'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { shareOnWhatsApp(spec); } }, 'Send on WhatsApp')
    ];
    if (editable) {
      actions.push(h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
        jobDraft = draftFromJob(j); showTab('jobs').then(function () {
          var el = document.getElementById('job-form'); if (el) el.scrollIntoView({ behavior: 'smooth' });
        });
      } }, 'Edit job'));
    }
    actions.push(h('button', { type: 'button', class: 'btn btn-small', onclick: function () { viewingJob = null; showTab('jobs'); } }, 'Close'));

    var steps = [];
    if (j.status === 'quote') steps.push(jobStatusButton(j, 'Customer accepted', 'accepted', null, true));
    if (j.status === 'accepted') {
      steps.push(jobStatusButton(j, 'Start production', 'in_production',
        'Start production? All ' + mats.length + ' listed materials will be taken out of stock now.', true));
    }
    if (j.status === 'in_production') steps.push(jobStatusButton(j, 'Mark ready', 'ready', null, true));
    if (j.status === 'ready') {
      steps.push(jobStatusButton(j, 'Mark completed (installed / collected)', 'completed',
        balance > 0 ? 'The customer still owes ' + money(balance) + '. Mark completed anyway?' : null, true));
    }
    if (!closed) {
      steps.push(h('button', { type: 'button', class: 'btn btn-small btn-danger-outline', onclick: function () {
        openVoidDialog({
          title: 'Job',
          heading: 'Cancel job ' + jobNo(j.job_no),
          confirmLabel: 'Cancel job',
          closeLabel: 'Keep job',
          reasonLabel: 'Reason for cancelling (kept on the job)',
          placeholder: 'e.g. Customer chose another supplier',
          done: 'Job cancelled. The reason has been saved.',
          details: [j.title, j.customer_name || 'Customer', 'Total ' + money(j.total_amount) + ', paid ' + money(paid)],
          effect: (started ? 'Materials already taken from stock stay used by this job; return any unused stock with a stock count correction. ' : '') +
            (paid > 0 ? 'Payments are not refunded automatically: void them, or record a refund as an expense.' : 'Nothing has been paid on this job.'),
          rpc: 'set_job_status',
          params: { p_job_id: j.id, p_status: 'cancelled' }
        });
      } }, 'Cancel job'));
    }

    // Materials
    var matRows = mats.map(function (m) {
      var k = m.inventory ? m.inventory.kind : null;
      return [m.inventory ? productName(m.inventory) : '\u2014', qtyUnit(m.qty, k), m.detail || '\u2014',
        money(round2(Number(m.qty) * Number(m.unit_cost))),
        m.issued_at ? h('span', { class: 'badge' }, 'Taken ' + fmtDate(m.issued_at)) : h('span', { class: 'badge warn' }, 'Not yet')];
    });
    var extra = started ? itemEntry(function (item) {
      db.rpc('add_job_material', { p_job_id: j.id, p_product_id: item.product_id, p_qty: item.qty, p_detail: item.detail })
        .then(must).then(function () {
          toast(qtyUnit(item.qty, item.kind) + ' of ' + item.name + ' taken from stock for this job', 'ok');
          return showTab('jobs');
        }).catch(function (err) { toast((err && err.message) || 'Could not add the material.', 'error'); });
    }, function (p) { return Number(p.stock_on_hand); }, { noPrice: true }) : null;

    // Payments
    var payRows = (j.job_payments || []).map(function (p) {
      var ps = p.voided_at ? null : paymentSpec(j, p);
      return voidedRow([fmtDate(p.created_at), money(p.amount), p.method || '\u2014', p.note || '\u2014', p.received_by || '\u2014',
        ps ? h('div', {},
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { buildPdf(ps).save(ps.fileName); } }, 'PDF'), ' ',
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { shareOnWhatsApp(ps); } }, 'WhatsApp')) : '',
        voidCell(p, function () {
          openVoidDialog({
            title: 'Payment',
            details: [jobNo(j.job_no) + ' \u00b7 ' + j.title, fmtDate(p.created_at) + ' \u00b7 ' + money(p.amount) + (p.method ? ' (' + p.method + ')' : '')],
            effect: 'Takes ' + money(p.amount) + ' off what the customer has paid and reverses it in the ledger.',
            rpc: 'void_job_payment',
            params: { p_payment_id: p.id }
          });
        })], p);
    });
    var payForm = null;
    if (j.status !== 'cancelled' && balance > 0) {
      // First payment defaults to the deposit from the terms; later ones to the balance.
      var deposit = round2(Number(j.total_amount) * depositPct() / 100);
      var firstPay = paid === 0 && deposit > 0 && deposit < balance;
      var amount = numberInput({ min: '0.01', step: '0.01', max: String(balance), value: String(firstPay ? deposit : balance) });
      var method = h('select', {}, PAY_METHODS.map(function (m) { return h('option', { value: m }, m); }));
      var note = h('input', { type: 'text', maxlength: 200, placeholder: j.status === 'quote' ? 'e.g. Deposit' : 'e.g. Balance on completion' });
      payForm = h('form', { onsubmit: submitHandler(function () {
        return db.rpc('record_job_payment', { p_job_id: j.id, p_amount: parseFloat(amount.value), p_method: method.value, p_note: note.value }).then(must);
      }, 'Payment recorded') },
        h('div', { class: 'form-grid' }, field('Amount ($)', amount), field('Method', method), field('Note', note),
          h('div', {}, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Record payment'))),
        firstPay ? h('p', { class: 'hint' }, 'Filled in with the ' + depositPct() + '% deposit (' + money(deposit) + '). Change it if the customer pays a different amount.') : null,
        j.status === 'quote' ? h('p', { class: 'hint' }, 'Recording a payment (e.g. a deposit) also marks the quote accepted.') : null);
    }

    return card(jobNo(j.job_no) + ' \u00b7 ' + j.title,
      h('p', { class: 'muted' }, [j.customer_name || 'Customer', j.customer_phone, j.site_address, 'created ' + fmtDate(j.created_at)]
        .filter(Boolean).join(' \u00b7 ') + ' \u00b7 ', jobBadge(j)),
      j.status === 'cancelled' ? h('p', { class: 'form-error' }, 'Cancelled ' + fmtDate(j.cancelled_at) + '. Reason: ' + (j.cancel_reason || '\u2014')) : null,
      table(['Item', 'Qty', 'Price each', 'Amount'], rows, [1, 2, 3]),
      j.notes ? h('p', { class: 'msg-cell' }, 'Notes: ' + j.notes) : null,
      h('div', { class: 'form-actions' }, actions),
      steps.length ? h('div', { class: 'form-actions' }, steps) : null,
      j.status === 'accepted' ? h('p', { class: 'hint' }, 'Nothing leaves stock until you press "Start production".') : null,

      h('h3', { style: 'margin-top:22px' }, 'Materials (internal)'),
      table(['Product', 'Qty', 'Detail', 'Cost', 'Stock'], matRows, [1, 3]),
      h('p', { class: 'hint' }, 'Materials ' + money(matCost) + ' + labour ' + money(j.labour_cost) + ' = cost ' + money(matCost + Number(j.labour_cost)) +
        '. Price ' + money(j.total_amount) + ', ' + (closed || started ? '' : 'estimated ') + 'profit ' + money(profit) +
        (Number(j.total_amount) > 0 ? ' (' + pct(profit / Number(j.total_amount) * 100) + ')' : '') + '.'),
      extra ? h('div', {}, h('p', { class: 'muted' }, 'Need more material? It is taken from stock straight away:'), extra) : null,

      h('h3', { style: 'margin-top:22px' }, 'Payments'),
      table(['Date', 'Amount', 'Method', 'Note', 'Received by', 'Receipt', ''], payRows, [1]),
      payForm);
  }

  function jobForm() {
    var d = jobDraft;
    function bind(el, key) { el.value = d[key]; el.addEventListener('input', function () { d[key] = el.value; }); return el; }
    var title = bind(h('input', { type: 'text', required: true, maxlength: 200, placeholder: 'e.g. Kitchen windows and sliding door' }), 'title');
    var customer = bind(h('input', { type: 'text', maxlength: 120 }), 'name');
    var phone = bind(h('input', { type: 'tel', maxlength: 40, placeholder: '0777 123 456' }), 'phone');
    var email = bind(h('input', { type: 'email', maxlength: 254, placeholder: 'optional' }), 'email');
    var site = bind(h('input', { type: 'text', maxlength: 200, placeholder: 'Where it will be installed' }), 'site');
    var days = bind(h('input', { type: 'number', min: '1', max: '365', step: '1', required: true }), 'days');
    var labour = bind(h('input', { type: 'number', min: '0', step: '0.01' }), 'labour');
    var notes = bind(h('textarea', { rows: '3', maxlength: 1000, placeholder: 'Finish, glass type, lead time, payment terms\u2026' }), 'notes');

    // Customer-facing lines
    var lType = h('select', {}, Object.keys(LINE_TYPES).map(function (k) { return h('option', { value: k }, LINE_TYPES[k]); }));
    var lDesc = h('input', { type: 'text', maxlength: 200, placeholder: 'e.g. Casement window, 2 opening sashes' });
    var lW = h('input', { type: 'number', min: '1', step: '1', placeholder: 'mm' });
    var lH = h('input', { type: 'number', min: '1', step: '1', placeholder: 'mm' });
    var colours = {};
    products.forEach(function (p) { if (p.colour) colours[p.colour] = true; });
    var lColour = h('input', { type: 'text', maxlength: 60, list: 'job-colours', placeholder: 'e.g. Bronze' });
    var colourList = h('datalist', { id: 'job-colours' }, Object.keys(colours).map(function (c) { return h('option', { value: c }); }));
    var lQty = h('input', { type: 'number', min: '1', step: '1', value: '1' });
    var lPrice = h('input', { type: 'number', min: '0', step: '0.01', placeholder: '0.00' });
    var fW = field('Width (mm)', lW), fH = field('Height (mm)', lH), fColour = field('Colour', lColour);
    function lineLayout() {
      var item = lType.value === 'item';
      [fW, fH, fColour].forEach(function (f) { f.style.display = item ? '' : 'none'; });
      if (lType.value === 'installation' && !lDesc.value) lDesc.value = 'Installation';
      if (lType.value === 'delivery' && !lDesc.value) lDesc.value = 'Delivery';
    }
    lType.addEventListener('change', lineLayout);
    function addLine() {
      var desc = lDesc.value.trim();
      var qty = parseFloat(lQty.value), price = parseFloat(lPrice.value);
      var item = lType.value === 'item';
      if (!desc) { toast('Describe the item.', 'error'); return; }
      if (!(qty > 0)) { toast('Enter a quantity.', 'error'); return; }
      if (!(price >= 0)) { toast('Enter the price each.', 'error'); return; }
      d.lines.push({ line_type: lType.value, description: desc, qty: qty, unit_price: price,
        width_mm: item && parseInt(lW.value, 10) > 0 ? parseInt(lW.value, 10) : null,
        height_mm: item && parseInt(lH.value, 10) > 0 ? parseInt(lH.value, 10) : null,
        colour: item ? lColour.value.trim() || null : null });
      lDesc.value = ''; lW.value = ''; lH.value = ''; lQty.value = '1'; lPrice.value = '';
      redraw(); lDesc.focus();
    }
    [lDesc, lW, lH, lColour, lQty, lPrice].forEach(function (el) {
      el.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); addLine(); } });
    });

    var linesBox = h('div', {});
    var matsBox = h('div', {});
    var summary = h('p', { class: 'job-summary' }, '');

    var matEntry = itemEntry(function (item) {
      d.materials.push({ product_id: item.product_id, name: item.name, kind: item.kind, qty: item.qty, detail: item.detail, unit_cost: item.unit_cost });
      redraw();
    }, null, { noPrice: true });

    function redraw() {
      var total = 0;
      var rows = d.lines.map(function (l, i) {
        var amount = round2(l.qty * l.unit_price);
        total += amount;
        return [itemLabel(l.description, lineDetail(l)), qtyFmt(l.qty), money(l.unit_price), money(amount),
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { d.lines.splice(i, 1); redraw(); } }, 'Remove')];
      });
      linesBox.replaceChildren(rows.length ? table(['Item', 'Qty', 'Price each', 'Amount', ''], rows, [1, 2, 3])
        : h('p', { class: 'empty' }, 'No items yet. Add each window, door, installation or extra the customer is paying for.'));

      var cost = 0;
      var mrows = d.materials.map(function (m, i) {
        var c = round2(m.qty * m.unit_cost);
        cost += c;
        return [itemLabel(m.name, m.detail), qtyUnit(m.qty, m.kind), money(c),
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { d.materials.splice(i, 1); redraw(); } }, 'Remove')];
      });
      matsBox.replaceChildren(mrows.length ? table(['Material', 'Qty', 'Est. cost', ''], mrows, [1, 2])
        : h('p', { class: 'empty' }, 'No materials yet. List the profiles, glass and accessories this job will use.'));

      total = round2(total); cost = round2(cost);
      var lab = parseFloat(labour.value) || 0;
      var profit = round2(total - cost - lab);
      summary.replaceChildren('Price ', h('strong', {}, money(total)), ' \u2212 materials ' + money(cost) + ' \u2212 labour ' + money(lab) + ' = estimated profit ',
        h('strong', { class: profit >= 0 ? 'pos' : 'neg' }, money(profit)), total > 0 ? ' (' + pct(profit / total * 100) + ')' : '');
    }
    labour.addEventListener('input', redraw);

    var form = h('form', { id: 'job-form', onsubmit: submitHandler(function () {
      if (!d.lines.length) throw new Error('Add at least one item the customer is paying for.');
      return db.rpc('save_job', {
        p_job_id: d.id, p_title: title.value, p_customer: customer.value, p_phone: phone.value, p_email: email.value,
        p_site: site.value, p_notes: notes.value, p_valid_days: parseInt(days.value, 10), p_labour_cost: parseFloat(labour.value) || 0,
        p_lines: d.lines, p_materials: d.materials.map(function (m) { return { product_id: m.product_id, qty: m.qty, detail: m.detail }; }),
        p_lead_id: d.leadId
      }).then(must).then(function (id) {
        viewingJob = id;
        jobDraft = newJobDraft();
        window.scrollTo(0, 0);
      });
    }, d.id ? 'Job saved' : 'Job created. Send the quote from the job below.') },
      d.leadMessage ? h('div', {}, h('p', { class: 'muted' }, 'Their enquiry:'), h('div', { class: 'msg-cell' }, d.leadMessage)) : null,
      h('div', { class: 'form-grid' },
        field('Job title', title), field('Customer name', customer), field('Customer phone (for WhatsApp)', phone),
        field('Customer email', email), field('Site / installation address', site),
        d.status && d.status !== 'quote' ? null : field('Quote valid for (days)', days)),

      h('h3', { style: 'margin-top:18px' }, 'What the customer pays for'),
      h('div', { class: 'form-grid' },
        field('Type', lType), field('Description', lDesc), fW, fH, fColour, colourList, field('Quantity', lQty), field('Price each ($)', lPrice),
        h('div', {}, h('button', { type: 'button', class: 'btn btn-small', onclick: addLine }, 'Add item'))),
      linesBox,

      h('h3', { style: 'margin-top:18px' }, 'Materials and labour (internal, not shown to the customer)'),
      matEntry,
      matsBox,
      h('div', { class: 'form-grid' }, field('Labour cost for this job ($)', labour)),
      summary,
      field('Notes (shown on the quote)', notes),
      h('div', { class: 'form-actions' },
        h('button', { type: 'submit', class: 'btn btn-primary' }, d.id ? 'Save changes' : 'Create job & quote'),
        d.id || d.leadId || d.lines.length || d.title
          ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () { jobDraft = newJobDraft(); showTab('jobs'); } }, d.id ? 'Cancel edit' : 'Clear form')
          : null),
      h('p', { class: 'hint' }, 'Stock is only taken when you start production. Until then you can edit the job freely.'));
    lineLayout();
    redraw();
    return form;
  }

  function renderJobs() {
    var hs = hist('jobs');
    var query = db.from('jobs')
      .select('id, job_no, title, customer_name, total_amount, status, valid_until, created_at, job_payments(amount, voided_at)', { count: 'exact' });
    if (hs.jobStatus === 'open') query = query.in('status', ['quote', 'accepted', 'in_production', 'ready']);
    else if (hs.jobStatus) query = query.eq('status', hs.jobStatus);
    var q = searchText(hs.q);
    if (q) {
      var num = q.replace(/^job-?/i, '');
      query = /^\d+$/.test(num)
        ? query.or('job_no.eq.' + parseInt(num, 10) + ',customer_phone.ilike.%' + q + '%')
        : query.or(['title', 'customer_name', 'customer_phone', 'site_address'].map(function (c) { return c + '.ilike.%' + q + '%'; }).join(','));
    }
    return Promise.all([
      loadProducts(),
      filteredHistory(query, hs),
      viewingJob ? fetchJob(viewingJob) : Promise.resolve(null),
      loadSettings()
    ]).then(function (res) {
      var list = must(res[1]);
      var total = res[1].count;
      var open = res[2];

      var statusSel = h('select', {}, h('option', { value: '' }, 'All'), h('option', { value: 'open' }, 'Open (not completed)'),
        Object.keys(JOB_STATUS).map(function (k) { return h('option', { value: k }, JOB_STATUS[k]); }));

      var rows = list.map(function (j) {
        var paid = jobPaid(j);
        var bal = round2(Number(j.total_amount) - paid);
        return [jobNo(j.job_no), fmtDate(j.created_at), j.title, j.customer_name || '\u2014', money(j.total_amount), money(paid),
          j.status === 'cancelled' ? '\u2014' : h('span', { class: bal > 0 ? 'neg' : '' }, money(bal)),
          jobBadge(j),
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            viewingJob = j.id; showTab('jobs'); window.scrollTo(0, 0);
          } }, 'View')];
      });

      panel.replaceChildren(
        h('h2', {}, 'Fabrication'),
        open ? jobCard(open) : '',
        card(jobDraft.id ? 'Edit ' + jobNo(jobDraft.no) : 'New job / quote', jobForm()),
        card('Jobs',
          historyFilters('jobs', [
            { key: 'jobStatus', label: 'Status', el: statusSel },
            { key: 'q', label: 'Search', el: h('input', { type: 'search', maxlength: 80, placeholder: 'Job no., title, customer, phone' }) }],
            { voids: false }),
          table(['Job', 'Date', 'Title', 'Customer', 'Total', 'Paid', 'Balance', 'Status', ''], rows, [4, 5, 6]),
          historyFooter('jobs', list.length, total)),
        termsCard('terms_fabrication', 'Terms & conditions on fabrication quotes and orders',
          'Printed at the end of every fabrication quote and order PDF. The deposit % also sets the first payment amount on a job.', true)
      );
    });
  }

  // ----------------------------------------------------------------- careers
  // Vacancies show on careers.html while open and not past their closing date.
  // Applications arrive through the submit-application function; their documents
  // are in the private "applications" bucket and open through short-lived links.

  var JOB_TYPES = ['Full-time', 'Part-time', 'Contract', 'Temporary', 'Internship', 'Apprenticeship'];
  var VACANCY_LISTS = [
    { key: 'responsibilities', label: 'Key responsibilities' },
    { key: 'qualifications', label: 'Required qualifications & experience' },
    { key: 'competencies', label: 'Key competencies' },
    { key: 'benefits', label: 'What we offer' }
  ];
  var APP_STATUSES = ['new', 'shortlisted', 'interviewed', 'hired', 'rejected'];
  var editingVacancy = null; // null = lists, 'new', or the vacancy row being edited
  var careersFilter = { vacancy: '', status: '' };

  // Strips bullets pasted from Word/WhatsApp ("", "•", "-", "*"...).
  function cleanAdvertLine(s) {
    return String(s).replace(/^[\s\u2022\u25CF\u25AA\u25E6\u2023\u2043\u00B7\uF0B7\uF0A7\uF0D8\uF076*\-–—>]+/, '').trim();
  }

  // "31 December 2026", "December 31, 2026", "31/12/2026" or "2026-12-31" -> "2026-12-31"
  function parseAdvertDate(s) {
    var t = String(s || '').trim(), m, y, mo, d;
    var names = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    if ((m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = t.match(/(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})/))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
    else if ((m = t.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{4})/i))) { d = +m[1]; mo = names.indexOf(m[2].slice(0, 3).toLowerCase()) + 1; y = +m[3]; }
    else if ((m = t.match(/([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i))) { mo = names.indexOf(m[1].slice(0, 3).toLowerCase()) + 1; d = +m[2]; y = +m[3]; }
    if (!y || !mo || !d) return '';
    var date = new Date(y, mo - 1, d);
    return date.getMonth() === mo - 1 && date.getDate() === d ? isoDay(date) : '';
  }

  // Turns a job advert pasted from Word or WhatsApp into vacancy fields.
  function parseAdvert(text) {
    var out = { about: [], responsibilities: [], qualifications: [], competencies: [], benefits: [], how_to_apply: [] };
    var HEADINGS = [
      [/^(about (the )?(role|job|position|opportunity)|job (summary|description|purpose)|overview)$/i, 'about'],
      [/^((key|main|your) )?(responsibilities|duties)( (and|&) [\w ]+)?$/i, 'responsibilities'],
      [/^((required|minimum|essential) )?(qualifications|requirements)( (and|&) [\w ]+)?$/i, 'qualifications'],
      [/^((key|core) )?(competencies|skills)( (and|&) [\w ]+)?$/i, 'competencies'],
      [/^(what we offer|benefits|we offer|remuneration( (and|&) benefits)?)$/i, 'benefits'],
      [/^how to apply$/i, 'how_to_apply']
    ];
    var section = 'about';
    String(text || '').split(/\r?\n/).forEach(function (raw) {
      var line = cleanAdvertLine(raw);
      if (!line) return;
      var heading = line.replace(/\s*:$/, '');
      for (var i = 0; i < HEADINGS.length; i++) {
        if (HEADINGS[i][0].test(heading)) { section = HEADINGS[i][1]; return; }
      }
      var meta = line.match(/^(job title|position|location|job type|employment type|company|(?:application )?deadline|closing date|e-?mail|whatsapp[^:]{0,20}|phone[^:]{0,20}|contact (?:number|details)|tel)\s*:\s*(.*)$/i);
      if (!meta) { out[section].push(line); return; }
      var key = meta[1].toLowerCase();
      var val = meta[2].trim();
      if (/^\[.*\]?$/.test(val)) val = ''; // placeholders like "[Insert Date]"
      if (key === 'job title' || key === 'position') { if (val) out.title = val; }
      else if (key === 'location') { if (val) out.location = val; }
      else if (/type/.test(key)) { if (val) out.job_type = val; }
      else if (/deadline|closing/.test(key)) { out.closing_date = parseAdvertDate(val); if (val && !out.closing_date) out.badDate = val; }
      else if (/mail/.test(key)) { var em = val.match(/[^\s@]+@[^\s@]+\.[^\s@]+/); if (em) out.apply_email = em[0]; }
      else if (key !== 'company' && val.replace(/\D/g, '').length >= 7) out.apply_phone = val;
    });
    // "Full-time" written as "Full Time" or "full time" still matches the list.
    if (out.job_type) {
      var norm = out.job_type.toLowerCase().replace(/[\s-]+/g, '');
      JOB_TYPES.forEach(function (t) { if (t.toLowerCase().replace(/-/g, '') === norm) out.job_type = t; });
    }
    ['about', 'how_to_apply'].concat(VACANCY_LISTS.map(function (l) { return l.key; })).forEach(function (k) { out[k] = out[k].join('\n'); });
    return out;
  }

  function vacancyLive(v) { return v.status === 'open' && (!v.closing_date || v.closing_date >= isoDay(new Date())); }
  function vacancyBadge(v) {
    var nowrap = 'white-space:nowrap';
    if (v.status === 'open' && !vacancyLive(v)) return h('span', { class: 'badge warn', style: nowrap }, 'Closing date passed');
    if (v.status === 'open') return h('span', { class: 'badge', style: nowrap }, 'Open \u00b7 on website');
    return h('span', { class: 'badge ' + (v.status === 'draft' ? 'warn' : 'bad'), style: nowrap }, v.status === 'draft' ? 'Draft' : 'Closed');
  }
  function vacancyUrl(v) { return new URL('careers.html?job=' + v.id, location.href).href; }
  function dayText(d) { return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { dateStyle: 'medium' }) : 'Open until filled'; }

  function vacancyForm(v) {
    var d = v || { title: '', location: 'Kwekwe, Zimbabwe', job_type: 'Full-time', about: '', responsibilities: '', qualifications: '',
      competencies: '', benefits: '', how_to_apply: '', apply_email: '', apply_phone: '', closing_date: '', status: 'open' };
    var inputs = {
      title: h('input', { type: 'text', required: true, minlength: 3, maxlength: 150, value: d.title, placeholder: 'e.g. Aluminium Fabricator & Installer (Windows & Doors)' }),
      location: h('input', { type: 'text', required: true, maxlength: 120, value: d.location }),
      job_type: h('select', {}, JOB_TYPES.concat(JOB_TYPES.indexOf(d.job_type) === -1 ? [d.job_type] : []).map(function (t) {
        return h('option', { value: t, selected: t === d.job_type }, t);
      })),
      closing_date: h('input', { type: 'date', value: d.closing_date || '' }),
      status: h('select', {},
        h('option', { value: 'open', selected: d.status === 'open' }, 'Open \u2014 show on website'),
        h('option', { value: 'draft', selected: d.status === 'draft' }, 'Draft \u2014 hidden'),
        h('option', { value: 'closed', selected: d.status === 'closed' }, 'Closed \u2014 hidden')),
      about: h('textarea', { rows: 4, maxlength: 5000, value: d.about, placeholder: 'A short description of the role and the ideal candidate.' }),
      how_to_apply: h('textarea', { rows: 3, maxlength: 2000, value: d.how_to_apply, placeholder: 'Optional, e.g. Interested candidates should submit their CV, copies of trade qualifications and photos of recent projects to:' }),
      apply_email: h('input', { type: 'email', maxlength: 200, value: d.apply_email || '', placeholder: 'info@tacoatrading.com' }),
      apply_phone: h('input', { type: 'text', maxlength: 40, value: d.apply_phone || '', placeholder: '+263 78 878 7922' })
    };
    VACANCY_LISTS.forEach(function (l) {
      inputs[l.key] = h('textarea', { rows: 6, maxlength: 5000, value: d[l.key], placeholder: 'One point per line' });
    });

    var paste = h('textarea', { rows: 8, placeholder: 'Paste the whole advert here (Job Title:, Location:, About the Role, Key Responsibilities, How to Apply...)' });
    var pasteBox = h('details', { class: 'filter-box', open: !v },
      h('summary', {}, 'Paste a full job advert to fill in the form'),
      paste,
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
        if (!paste.value.trim()) { toast('Paste the advert text first.', 'error'); return; }
        var p = parseAdvert(paste.value);
        ['title', 'location', 'job_type', 'closing_date', 'apply_email', 'apply_phone', 'about', 'how_to_apply'].concat(VACANCY_LISTS.map(function (l) { return l.key; }))
          .forEach(function (k) {
            if (!p[k]) return;
            if (k === 'job_type' && JOB_TYPES.indexOf(p[k]) === -1) inputs.job_type.append(h('option', { value: p[k] }, p[k]));
            inputs[k].value = p[k];
          });
        pasteBox.open = false;
        toast(p.badDate ? 'Form filled. The deadline "' + p.badDate + '" wasn\u2019t understood, so pick the closing date yourself.'
          : 'Form filled from the advert. Check each field, then save.', p.badDate ? 'error' : 'ok');
        inputs.title.focus();
      } }, 'Fill in the form')));

    var form = h('form', { onsubmit: submitHandler(function () {
      var row = {};
      Object.keys(inputs).forEach(function (k) { row[k] = inputs[k].value.trim(); });
      row.closing_date = row.closing_date || null;
      row.apply_email = row.apply_email || null;
      row.apply_phone = row.apply_phone || null;
      var q = v ? db.from('vacancies').update(row).eq('id', v.id) : db.from('vacancies').insert([row]);
      return q.then(must).then(function () { editingVacancy = null; window.scrollTo(0, 0); });
    }, v ? 'Vacancy saved' : 'Vacancy created') },
      h('div', { class: 'form-grid' },
        field('Job title', inputs.title), field('Location', inputs.location), field('Job type', inputs.job_type),
        field('Closing date (leave empty: open until filled)', inputs.closing_date), field('Status', inputs.status)),
      field('About the role', inputs.about),
      VACANCY_LISTS.map(function (l) { return field(l.label + ' (one per line)', inputs[l.key]); }),
      field('How to apply (optional)', inputs.how_to_apply),
      h('div', { class: 'form-grid' },
        field('Application email (empty: info@tacoatrading.com)', inputs.apply_email),
        field('WhatsApp / enquiries number (empty: +263 78 878 7922)', inputs.apply_phone)),
      h('p', { class: 'hint' }, 'Applicants can apply online with their CV and documents, or by email/WhatsApp. A line like "Certification: Journeyman Card" shows "Certification:" in bold. Bullets pasted from Word are removed automatically.'),
      h('div', { class: 'form-actions' },
        h('button', { type: 'submit', class: 'btn btn-primary' }, v ? 'Save changes' : 'Create vacancy'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { editingVacancy = null; showTab('careers'); } }, 'Cancel'),
        v && vacancyLive(v) ? h('a', { class: 'btn btn-small', href: vacancyUrl(v), target: '_blank', rel: 'noopener' }, 'View on website') : null));

    var kids = [h('h2', {}, v ? 'Edit vacancy' : 'New vacancy'), card('', pasteBox, form)];
    panel.replaceChildren.apply(panel, kids);
    return Promise.resolve();
  }

  function setVacancyStatus(v, status) {
    return db.from('vacancies').update({ status: status }).eq('id', v.id).then(must).then(function () {
      toast(status === 'open' ? 'Vacancy is now on the website' : 'Vacancy closed and hidden from the website', 'ok');
      return showTab('careers');
    }).catch(function (err) { toast(err.message, 'error'); });
  }

  function deleteApplication(a) {
    if (!window.confirm('Delete the application from ' + a.full_name + ' and all their documents? This cannot be undone.')) return;
    var paths = (a.files || []).map(function (f) { return f.path; });
    (paths.length ? db.storage.from('applications').remove(paths).then(must) : Promise.resolve())
      .then(function () { return db.from('job_applications').delete().eq('id', a.id).then(must); })
      .then(function () { toast('Application deleted', 'ok'); refreshLeadBadge(); return showTab('careers'); })
      .catch(function (err) { toast(err.message || 'Could not delete the application.', 'error'); });
  }

  function rejectionText(a) {
    return 'Dear ' + firstName(a.full_name) + ',\n\n' +
      'Thank you for your interest in the ' + a.vacancy_title + ' position at Tacoa General Trading and for the time you took to apply.\n\n' +
      'After careful consideration, we regret to let you know that we will not be taking your application further on this occasion.\n\n' +
      'You are welcome to apply for future vacancies on our careers page: ' + new URL('careers.html', location.href).href + '\n\n' +
      'We wish you every success in your job search.\n\n' +
      'Kind regards,\nTacoa General Trading\n+263 78 878 7922\ninfo@tacoatrading.com';
  }

  // Asked when an application is set to "rejected": send an editable rejection
  // email (which also marks it rejected), reject without one, or cancel.
  function openRejectDialog(a) {
    var subject = h('input', { type: 'text', required: true, maxlength: 200, value: 'Your application for ' + a.vacancy_title + ' at Tacoa General Trading' });
    var message = h('textarea', { required: true, rows: 12, maxlength: 10000 });
    message.value = rejectionText(a);
    var error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    var sendBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Send email & reject');
    var dlg = h('dialog', { class: 'void-dialog', style: 'width:min(620px,94vw)' });
    dlg.addEventListener('close', function () { dlg.remove(); });

    function done(text) { dlg.close(); toast(text, 'ok'); refreshLeadBadge(); return showTab('careers'); }
    function fail(err) { error.textContent = (err && err.message) || 'Something went wrong.'; error.hidden = false; }
    function busy(on) { Array.prototype.forEach.call(dlg.querySelectorAll('button'), function (b) { b.disabled = on; }); }
    function rejectOnly() {
      busy(true); error.hidden = true;
      db.from('job_applications').update({ status: 'rejected' }).eq('id', a.id).then(must)
        .then(function () { return done('Marked rejected. No email was sent.'); })
        .catch(function (err) { fail(err); busy(false); });
    }

    var head = [h('h3', { style: 'color:var(--primary-dark)' }, 'Reject ' + a.full_name + '?'),
      h('p', { class: 'muted', style: 'margin:0 0 8px' }, a.vacancy_title)];
    var cancel = h('button', { type: 'button', class: 'btn btn-small', onclick: function () { dlg.close(); } }, 'Cancel');

    if (!a.email) {
      dlg.append(h('div', {}, head,
        h('p', {}, 'This applicant gave no email address. You can send them the message on WhatsApp instead.'),
        field('Message', message),
        error,
        h('div', { class: 'form-actions' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: function () {
            window.open('https://wa.me/' + waNumber(a.phone) + '?text=' + encodeURIComponent(message.value.trim()), '_blank', 'noopener');
            rejectOnly();
          } }, 'Open WhatsApp & reject'),
          h('button', { type: 'button', class: 'btn btn-small', onclick: rejectOnly }, 'Reject without a message'),
          cancel)));
    } else {
      dlg.append(h('form', { onsubmit: function (e) {
        e.preventDefault();
        busy(true); error.hidden = true; sendBtn.textContent = 'Sending\u2026';
        invokeFn('reply-application', { applicationId: a.id, kind: 'rejection', subject: subject.value.trim(), message: message.value.trim() })
          .then(function () { return done('Rejection email sent to ' + a.email); })
          .catch(function (err) { fail(err); busy(false); sendBtn.textContent = 'Send email & reject'; });
      } }, head,
        field('To', h('input', { type: 'text', value: a.email, readonly: true })),
        field('Subject', subject),
        field('Message', message),
        h('p', { class: 'hint' }, 'Sent from info@tacoatrading.com, with a copy to that mailbox. Edit the wording if you like.'),
        error,
        h('div', { class: 'form-actions' },
          sendBtn,
          h('button', { type: 'button', class: 'btn btn-small', onclick: rejectOnly }, 'Reject without email'),
          cancel)));
    }
    document.body.append(dlg);
    dlg.showModal();
  }

  function renderCareers() {
    if (editingVacancy) return vacancyForm(editingVacancy === 'new' ? null : editingVacancy);
    var s = hist('careers');
    var appsQuery = db.from('job_applications').select('*, application_messages(kind, created_at)', { count: 'exact' });
    if (careersFilter.vacancy) appsQuery = appsQuery.eq('vacancy_id', careersFilter.vacancy);
    if (careersFilter.status) appsQuery = appsQuery.eq('status', careersFilter.status);

    return Promise.all([
      db.from('vacancies').select('*').order('created_at', { ascending: false }),
      db.from('job_applications').select('vacancy_id, status'),
      appsQuery.order('created_at', { ascending: false }).limit(s.limit)
    ]).then(function (res) {
      var vacancies = must(res[0]);
      var counts = {};
      must(res[1]).forEach(function (a) {
        var c = counts[a.vacancy_id] = counts[a.vacancy_id] || { total: 0, fresh: 0 };
        c.total++; if (a.status === 'new') c.fresh++;
      });
      var apps = must(res[2]);
      var total = res[2].count;
      var paths = [];
      apps.forEach(function (a) { (a.files || []).forEach(function (f) { paths.push(f.path); }); });
      var signing = paths.length
        ? db.storage.from('applications').createSignedUrls(paths, 3600).then(function (r) { return r.error ? [] : r.data; })
        : Promise.resolve([]);
      return signing.then(function (signed) {
        var urls = {};
        signed.forEach(function (x) { if (x.signedUrl) urls[x.path] = x.signedUrl; });
        drawCareers(vacancies, counts, apps, total, urls);
      });
    });
  }

  function drawCareers(vacancies, counts, apps, total, urls) {
    var vacancyRows = vacancies.map(function (v) {
      var c = counts[v.id] || { total: 0, fresh: 0 };
      var live = vacancyLive(v);
      return [
        h('div', {}, h('strong', {}, v.title), h('div', { class: 'muted' }, v.location + ' \u00b7 ' + v.job_type)),
        vacancyBadge(v),
        dayText(v.closing_date),
        c.total
          ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
              careersFilter.vacancy = v.id; careersFilter.status = ''; hist('careers').limit = PAGE; showTab('careers').then(function () {
                var target = document.getElementById('applications');
                if (target) target.scrollIntoView({ behavior: 'smooth' });
              });
            } }, c.total + (c.fresh ? ' (' + c.fresh + ' new)' : ''))
          : h('span', { class: 'muted' }, 'None yet'),
        h('div', { class: 'form-actions', style: 'margin:0' },
          h('button', { type: 'button', class: 'btn btn-small', onclick: function () { editingVacancy = v; showTab('careers'); window.scrollTo(0, 0); } }, 'Edit'),
          v.status === 'open'
            ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
                if (window.confirm('Close "' + v.title + '"? It will be hidden from the website and stop taking applications.')) setVacancyStatus(v, 'closed');
              } }, 'Close')
            : h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
                if (v.closing_date && v.closing_date < isoDay(new Date())) { toast('The closing date has passed. Edit the vacancy and set a new closing date first.', 'error'); return; }
                setVacancyStatus(v, 'open');
              } }, 'Publish'),
          live ? h('a', { class: 'btn btn-small', href: vacancyUrl(v), target: '_blank', rel: 'noopener' }, 'View') : null,
          live ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            var text = 'We are hiring: ' + v.title + ' (' + v.location + '). Details and how to apply: ' + vacancyUrl(v);
            window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
          } }, 'Share on WhatsApp') : null,
          !c.total ? h('button', { type: 'button', class: 'btn btn-small btn-danger-outline', onclick: function () {
            if (!window.confirm('Delete "' + v.title + '"? This cannot be undone.')) return;
            db.from('vacancies').delete().eq('id', v.id).then(must)
              .then(function () { toast('Vacancy deleted', 'ok'); return showTab('careers'); })
              .catch(function (err) { toast(err.message, 'error'); });
          } }, 'Delete') : null)
      ];
    });

    var vacancyFilter = h('select', { onchange: function (e) { careersFilter.vacancy = e.target.value; hist('careers').limit = PAGE; showTab('careers'); } },
      h('option', { value: '' }, 'All positions'),
      vacancies.map(function (v) { return h('option', { value: v.id, selected: v.id === careersFilter.vacancy }, v.title); }));
    var statusFilter = h('select', { onchange: function (e) { careersFilter.status = e.target.value; hist('careers').limit = PAGE; showTab('careers'); } },
      h('option', { value: '' }, 'Any status'),
      APP_STATUSES.map(function (st) { return h('option', { value: st, selected: st === careersFilter.status }, st); }));

    var appRows = apps.map(function (a) {
      var phone = String(a.phone || '').replace(/[^\d+]/g, '');
      var rejectionSent = (a.application_messages || []).filter(function (m) { return m.kind === 'rejection'; }).pop();
      var status = h('select', { 'aria-label': 'Status', onchange: function (e) {
        var to = e.target.value;
        // Rejecting asks whether to send the applicant a rejection email first.
        if (to === 'rejected') { e.target.value = a.status; openRejectDialog(a); return; }
        db.from('job_applications').update({ status: to }).eq('id', a.id).then(function (r) {
          if (r.error) { e.target.value = a.status; toast(r.error.message, 'error'); return; }
          a.status = to; toast('Status updated', 'ok'); refreshLeadBadge();
        });
      } }, APP_STATUSES.map(function (st) { return h('option', { value: st, selected: st === a.status }, st); }));
      return [
        fmtDate(a.created_at),
        h('div', {}, h('strong', {}, a.full_name),
          a.location ? h('div', { class: 'muted' }, a.location) : null,
          a.experience ? h('div', { class: 'muted' }, a.experience + ' experience') : null),
        h('div', {},
          phone ? h('a', { href: 'tel:' + phone }, a.phone) : a.phone,
          h('div', {}, h('a', { href: 'https://wa.me/' + waNumber(a.phone) + '?text=' + encodeURIComponent('Hi ' + firstName(a.full_name) + ', this is Tacoa General Trading about your application for ' + a.vacancy_title + '.'), target: '_blank', rel: 'noopener' }, 'WhatsApp')),
          a.email ? h('div', {}, h('a', { href: 'mailto:' + a.email + '?subject=' + encodeURIComponent('Your application: ' + a.vacancy_title) }, a.email)) : null),
        a.vacancy_title,
        a.message ? h('div', { class: 'msg-cell' }, a.message) : h('span', { class: 'muted' }, '\u2014'),
        h('div', {}, (a.files || []).map(function (f) {
          var label = (f.kind === 'cv' ? 'CV: ' : '') + f.name;
          return h('div', {}, urls[f.path]
            ? h('a', { href: urls[f.path], target: '_blank', rel: 'noopener' }, label)
            : h('span', { class: 'muted' }, label + ' (unavailable)'));
        })),
        h('div', {}, status,
          rejectionSent ? h('div', { class: 'muted', style: 'font-size:.8rem;margin-top:4px' }, 'Rejection email sent ' + fmtDate(rejectionSent.created_at)) : null),
        h('button', { type: 'button', class: 'btn btn-small btn-danger-outline', onclick: function () { deleteApplication(a); } }, 'Delete')
      ];
    });

    var filtered = careersFilter.vacancy || careersFilter.status;
    panel.replaceChildren(
      h('h2', {}, 'Careers'),
      card('Vacancies',
        h('div', { class: 'form-actions', style: 'margin:0 0 12px' },
          h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { editingVacancy = 'new'; showTab('careers'); } }, 'New vacancy'),
          h('a', { class: 'btn btn-small', href: 'careers.html', target: '_blank', rel: 'noopener' }, 'Open careers page')),
        table(['Position', 'Status', 'Closes', 'Applications', ''], vacancyRows)),
      h('section', { class: 'card', id: 'applications' },
        h('h3', {}, 'Applications'),
        h('div', { class: 'range' }, field('Position', vacancyFilter), field('Status', statusFilter),
          filtered ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
            careersFilter = { vacancy: '', status: '' }; hist('careers').limit = PAGE; showTab('careers');
          } }, 'Show all') : null),
        table(['Received', 'Applicant', 'Contact', 'Position', 'Message', 'Documents', 'Status', ''], appRows),
        historyFooter('careers', apps.length, total),
        apps.length ? h('p', { class: 'hint' }, 'Document links work for one hour; reopen this tab for fresh links. Each application is also emailed to you with its documents attached.') : null)
    );
  }

  // ------------------------------------------------------------------- staff
  // Staff list with their usual pay, a "Pay wages" sheet that records each payment
  // as a Wages expense (pay_wages), and the payment history. A wrong payment is
  // voided through void_expense on its ledger entry.

  var editingEmployee = null;
  var staffFilter = '';
  var staffPayLimit = 50;
  var PAY_FREQUENCIES = { monthly: 'a month', fortnightly: 'a fortnight', weekly: 'a week', daily: 'a day' };
  var PAY_METHODS = ['Cash', 'Bank transfer', 'EcoCash', 'InnBucks', 'Other'];

  function periodKey(s) { return String(s || '').trim().toLowerCase().replace(/\s+/g, ' '); }
  function thisMonthLabel() { var d = new Date(); return MONTHS[d.getMonth()] + ' ' + d.getFullYear(); }

  function renderStaff() {
    var payQuery = db.from('wage_payments').select('*, employees(full_name), ' + VOID_EMBED, { count: 'exact' })
      .order('created_at', { ascending: false }).limit(staffPayLimit);
    if (staffFilter) payQuery = payQuery.eq('employee_id', staffFilter);
    return Promise.all([
      db.from('employees').select('*').order('active', { ascending: false }).order('full_name'),
      payQuery,
      db.from('wage_payments').select('employee_id, period').is('voided_at', null).order('created_at', { ascending: false }).limit(1000)
    ]).then(function (res) {
      var staff = must(res[0]);
      var payments = must(res[1]);
      var paidKeys = {};
      must(res[2]).forEach(function (p) { paidKeys[p.employee_id + '|' + periodKey(p.period)] = true; });
      var active = staff.filter(function (e) { return e.active; });

      panel.replaceChildren.apply(panel, [
        h('h2', {}, 'Staff'),
        editingEmployee ? employeeForm(editingEmployee) : null,
        active.length ? payWagesCard(active, paidKeys) : null,
        staffListCard(staff),
        paymentsCard(staff, payments, res[1].count)
      ].filter(Boolean));
      if (editingEmployee) window.scrollTo(0, 0);
    });
  }

  function employeeForm(e) {
    var isNew = e === 'new';
    var row = isNew ? {} : e;
    var name = h('input', { type: 'text', required: true, minlength: 2, maxlength: 120, value: row.full_name || '' });
    var title = h('input', { type: 'text', maxlength: 80, value: row.job_title || '', placeholder: 'e.g. Glass cutter' });
    var phone = h('input', { type: 'tel', maxlength: 30, value: row.phone || '' });
    var pay = numberInput({ min: '0', step: '0.01', value: row.pay_amount !== undefined ? row.pay_amount : '' });
    var freq = h('select', {}, Object.keys(PAY_FREQUENCIES).map(function (k) { return h('option', { value: k }, k.charAt(0).toUpperCase() + k.slice(1)); }));
    freq.value = row.pay_frequency || 'monthly';
    var start = h('input', { type: 'date', value: row.start_date || '' });
    var notes = h('textarea', { rows: '2', maxlength: 500 });
    notes.value = row.notes || '';

    var form = h('form', { onsubmit: submitHandler(function () {
      var data = {
        full_name: name.value.trim(),
        job_title: title.value.trim() || null,
        phone: phone.value.trim() || null,
        pay_amount: parseFloat(pay.value) || 0,
        pay_frequency: freq.value,
        start_date: start.value || null,
        notes: notes.value.trim() || null
      };
      var q = isNew ? db.from('employees').insert([data]) : db.from('employees').update(data).eq('id', row.id);
      return q.then(must).then(function () { editingEmployee = null; });
    }, isNew ? 'Employee added' : 'Employee updated') },
      h('div', { class: 'form-grid' },
        field('Full name', name), field('Job title (optional)', title), field('Phone (optional)', phone),
        field('Usual pay ($)', pay), field('Paid', freq), field('Start date (optional)', start)),
      field('Notes (optional)', notes),
      h('div', { class: 'form-actions' },
        h('button', { type: 'submit', class: 'btn btn-primary' }, isNew ? 'Add employee' : 'Save changes'),
        h('button', { type: 'button', class: 'btn btn-small', onclick: function () { editingEmployee = null; showTab('staff'); } }, 'Cancel')),
      h('p', { class: 'hint' }, 'Usual pay is only a starting figure: you can change the amount each time you pay.'));
    return card(isNew ? 'Add employee' : 'Edit ' + row.full_name, form);
  }

  function payWagesCard(active, paidKeys) {
    var period = h('input', { type: 'text', required: true, maxlength: 60, value: thisMonthLabel() });
    var method = h('select', {}, PAY_METHODS.map(function (m) { return h('option', { value: m }, m); }));
    var totalEl = h('strong', {}, '');
    var lines = active.map(function (e) {
      var tick = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Pay ' + e.full_name, style: 'width:auto' });
      var amount = h('input', { type: 'number', min: '0', step: '0.01', value: Number(e.pay_amount) > 0 ? e.pay_amount : '', 'aria-label': 'Amount' });
      var note = h('input', { type: 'text', maxlength: 200, placeholder: 'e.g. includes overtime', 'aria-label': 'Note' });
      var paid = h('span', { class: 'badge warn', hidden: true }, 'Already paid for this period');
      return { e: e, tick: tick, amount: amount, note: note, paid: paid };
    });

    function refresh() {
      var key = periodKey(period.value);
      var total = 0, n = 0;
      lines.forEach(function (l) {
        l.paid.hidden = !paidKeys[l.e.id + '|' + key];
        l.amount.disabled = l.note.disabled = !l.tick.checked;
        if (l.tick.checked) { n++; total += parseFloat(l.amount.value) || 0; }
      });
      totalEl.textContent = 'Total: ' + money(round2(total)) + ' for ' + n + (n === 1 ? ' person' : ' people');
    }
    period.addEventListener('input', refresh);
    lines.forEach(function (l) { [l.tick, l.amount].forEach(function (i) { i.addEventListener('input', refresh); }); });

    var form = h('form', { onsubmit: submitHandler(function () {
      var picked = lines.filter(function (l) { return l.tick.checked; });
      if (!picked.length) throw new Error('Tick at least one person to pay.');
      var bad = picked.filter(function (l) { return !(parseFloat(l.amount.value) > 0); })[0];
      if (bad) throw new Error('Enter the amount for ' + bad.e.full_name + ', or untick them.');
      var again = picked.filter(function (l) { return !l.paid.hidden; }).map(function (l) { return l.e.full_name; });
      var total = round2(picked.reduce(function (s, l) { return s + parseFloat(l.amount.value); }, 0));
      var msg = 'Record ' + money(total) + ' wages for ' + period.value.trim() + ' (' + picked.length + (picked.length === 1 ? ' person' : ' people') + ')?' +
        (again.length ? '\n\nAlready paid for this period: ' + again.join(', ') + '. Only continue if this is an extra payment.' : '');
      if (!window.confirm(msg)) return Promise.reject(new Error('Cancelled. Nothing was recorded.'));
      return db.rpc('pay_wages', {
        p_period: period.value.trim(),
        p_method: method.value,
        p_items: picked.map(function (l) { return { employee_id: l.e.id, amount: parseFloat(l.amount.value), note: l.note.value.trim() }; })
      }).then(must);
    }, 'Wages recorded') },
      h('div', { class: 'form-grid' }, field('Pay period', period), field('Paid by', method)),
      table(['Pay', 'Employee', 'Usual pay', 'Amount ($)', 'Note'], lines.map(function (l) {
        return [l.tick,
          h('div', {}, h('strong', {}, l.e.full_name), l.e.job_title ? h('div', { class: 'muted' }, l.e.job_title) : null, l.paid),
          Number(l.e.pay_amount) > 0 ? money(l.e.pay_amount) + ' ' + PAY_FREQUENCIES[l.e.pay_frequency] : '\u2014',
          l.amount, l.note];
      })),
      h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn btn-primary' }, 'Record wages'), totalEl),
      h('p', { class: 'hint' }, 'Each payment is added to Accounting as a Wages expense. Untick anyone you are not paying now; change an amount for overtime, deductions or advances.'));
    refresh();
    return card('Pay wages', form);
  }

  function staffListCard(staff) {
    return card('Staff',
      h('div', { class: 'form-actions', style: 'margin:0 0 12px' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { editingEmployee = 'new'; showTab('staff'); } }, 'Add employee')),
      table(['Employee', 'Phone', 'Usual pay', 'Started', 'Status', ''], staff.map(function (e) {
        var row = [
          h('div', {}, h('strong', {}, e.full_name), e.job_title ? h('div', { class: 'muted' }, e.job_title) : null,
            e.notes ? h('div', { class: 'muted' }, e.notes) : null),
          e.phone ? h('a', { href: 'tel:' + e.phone.replace(/[^\d+]/g, '') }, e.phone) : '\u2014',
          Number(e.pay_amount) > 0 ? money(e.pay_amount) + ' ' + PAY_FREQUENCIES[e.pay_frequency] : '\u2014',
          e.start_date ? plainDate(e.start_date) : '\u2014',
          e.active ? h('span', { class: 'badge' }, 'Active') : h('span', { class: 'badge warn' }, 'Left'),
          h('div', { class: 'row-actions' },
            h('button', { type: 'button', class: 'btn btn-small', onclick: function () { editingEmployee = e; showTab('staff'); } }, 'Edit'),
            h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
              if (e.active && !window.confirm(e.full_name + ' has left? They will no longer appear under Pay wages. Their pay history is kept.')) return;
              db.from('employees').update({ active: !e.active }).eq('id', e.id).then(must)
                .then(function () { toast(e.active ? e.full_name + ' marked as left' : e.full_name + ' is active again', 'ok'); return showTab('staff'); })
                .catch(function (err) { toast(err.message, 'error'); });
            } }, e.active ? 'Mark as left' : 'Re-activate'))
        ];
        if (!e.active) row.rowClass = 'muted-row';
        return row;
      })),
      staff.length ? null : h('p', { class: 'hint' }, 'Add each employee once with their usual pay. Then use Pay wages every pay day.'));
  }

  function paymentsCard(staff, payments, total) {
    var who = h('select', { onchange: function (ev) { staffFilter = ev.target.value; staffPayLimit = 50; showTab('staff'); } },
      h('option', { value: '' }, 'Everyone'),
      staff.map(function (e) { return h('option', { value: e.id }, e.full_name + (e.active ? '' : ' (left)')); }));
    who.value = staffFilter;
    var activeSum = payments.filter(function (p) { return !p.voided_at; }).reduce(function (s, p) { return s + Number(p.amount); }, 0);
    total = total || payments.length;
    return card('Wage payments',
      h('div', { class: 'range' }, field('Employee', who)),
      table(['Paid on', 'Employee', 'Period', 'Amount', 'Method / note', ''], payments.map(function (p) {
        var name = p.employees ? p.employees.full_name : '\u2014';
        return voidedRow([fmtDate(p.created_at), name, p.period, money(p.amount),
          [p.method, p.note].filter(Boolean).join(' \u00b7 ') || '\u2014',
          voidCell(p, function () {
            openVoidDialog({
              title: 'Wage payment',
              details: [name + ', ' + p.period, money(p.amount) + ' paid ' + fmtDate(p.created_at)],
              effect: 'Reverses this ' + money(p.amount) + ' Wages expense in Accounting. Then record the correct payment under Pay wages.',
              rpc: 'void_expense',
              params: { p_entry_id: p.entry_id },
              placeholder: 'e.g. Wrong amount, should have been $250'
            });
          })], p);
      }), [3]),
      payments.length ? h('div', { class: 'form-actions' },
        h('span', { class: 'muted' }, 'Showing ' + payments.length + ' of ' + total + ' \u00b7 ' + money(activeSum) + ' paid (excluding voided)'),
        total > payments.length ? h('button', { type: 'button', class: 'btn btn-small', onclick: function () {
          var y = window.scrollY;
          staffPayLimit += 50;
          showTab('staff').then(function () { window.scrollTo(0, y); });
        } }, 'Load more') : null) : null);
  }

  // ------------------------------------------------------------------ theme
  // Light / dark. The choice is saved per device; until someone picks, it follows the device setting.

  var themeMeta = document.querySelector('meta[name="theme-color"]');
  function currentTheme() { return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light'; }
  function applyTheme(t, save) {
    document.documentElement.setAttribute('data-theme', t);
    if (themeMeta) themeMeta.setAttribute('content', t === 'dark' ? '#06110b' : '#0e4d2b');
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-toggle]'), function (b) {
      b.textContent = t === 'dark' ? '\u2600' : '\u263E';
      b.setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      b.title = t === 'dark' ? 'Light mode' : 'Dark mode';
    });
    if (save) { try { localStorage.setItem('tacoa-theme', t); } catch (e) { /* private mode */ } }
  }
  Array.prototype.forEach.call(document.querySelectorAll('[data-theme-toggle]'), function (b) {
    b.addEventListener('click', function () { applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', true); });
  });
  if (window.matchMedia) {
    var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
    var onDeviceChange = function (e) {
      var saved = null;
      try { saved = localStorage.getItem('tacoa-theme'); } catch (err) { /* ignore */ }
      if (!saved) applyTheme(e.matches ? 'dark' : 'light', false);
    };
    if (darkQuery.addEventListener) darkQuery.addEventListener('change', onDeviceChange);
  }
  applyTheme(currentTheme(), false);

  // ----------------------------------------------------------------- routing

  var TABS = {
    overview: renderOverview,
    inventory: renderInventory,
    sales: renderSales,
    quotes: renderQuotes,
    jobs: renderJobs,
    purchases: renderPurchases,
    adjustments: renderAdjustments,
    accounting: renderAccounting,
    staff: renderStaff,
    leads: renderLeads,
    careers: renderCareers
  };

  function showTab(name) {
    if (!TABS[name]) name = 'overview';
    current = name;
    if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('active', on);
      // keep the active tab visible in the swipeable tab row on phones
      if (on && phoneScreen() && b.scrollIntoView) b.scrollIntoView({ inline: 'center', block: 'nearest' });
    });
    return TABS[name]().then(function () { addHelp(name); }).catch(function (err) {
      panel.replaceChildren(h('p', { class: 'form-error' }, 'Could not load this section: ' + ((err && err.message) || 'unknown error')));
    });
  }

  // ------------------------------------------------------------------- help
  // "How to use this page" box under each tab heading, from js/admin-help.js.
  // It opens by itself the first time a tab is visited on a device, then stays as the user left it.

  var helpOpen = {};

  function helpSeen(name, mark) {
    try {
      var seen = JSON.parse(localStorage.getItem('tacoa-help-seen') || '{}');
      if (mark) { seen[name] = 1; localStorage.setItem('tacoa-help-seen', JSON.stringify(seen)); }
      return !!seen[name];
    } catch (e) { return true; }
  }

  // Plain text with **bold** parts.
  function rich(text) {
    return String(text).split('**').map(function (part, i) { return i % 2 ? h('strong', {}, part) : part; });
  }

  function addHelp(name) {
    var d = window.TACOA_HELP && window.TACOA_HELP[name];
    var heading = panel.querySelector('h2');
    if (!d || !heading || panel.querySelector('.help-box')) return;
    if (!(name in helpOpen)) helpOpen[name] = !helpSeen(name);
    helpSeen(name, true);
    var box = h('details', { class: 'help-box' },
      h('summary', {}, 'How to use ' + d.title),
      h('p', {}, d.intro),
      (d.tasks || []).map(function (t) {
        return h('div', { class: 'help-task' }, h('h4', {}, t.title), h('ol', {}, t.steps.map(function (s) { return h('li', {}, rich(s)); })));
      }),
      d.tips && d.tips.length ? h('div', { class: 'help-task' }, h('h4', {}, 'Good to know'),
        h('ul', {}, d.tips.map(function (s) { return h('li', {}, rich(s)); }))) : null,
      h('p', { class: 'hint' }, h('a', { href: 'admin-guide.html#' + name, target: '_blank', rel: 'noopener' }, 'Open the full training guide'),
        ' (printable, covers every tab).'));
    box.open = helpOpen[name];
    box.addEventListener('toggle', function () { helpOpen[name] = box.open; });
    heading.after(box);
  }

  document.getElementById('tabs').addEventListener('click', function (e) {
    var tab = e.target.getAttribute && e.target.getAttribute('data-tab');
    if (tab) { editing = null; editingVacancy = null; editingEmployee = null; showTab(tab); }
  });

  // ----------------------------------------------------------- app & alerts
  // Installable app (service worker scoped to /admin) and enquiry alerts:
  // web push when the app is closed, live updates while it is open.

  var installBtn = document.getElementById('install-app');
  var alertsBtn = document.getElementById('alerts-btn');
  var enquiriesTab = document.querySelector('#tabs button[data-tab="leads"]');
  var careersTab = document.querySelector('#tabs button[data-tab="careers"]');
  var swReg = null;
  var installPrompt = null;
  var leadChannel = null;

  var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  var pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('admin-sw.js', { scope: '/admin' }).then(function (reg) {
      swReg = reg;
      updateAlertsButton();
    }).catch(function () { /* app still works without it */ });
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'new-lead') refreshLeadBadge();
    });
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installPrompt = e;
    installBtn.hidden = false;
  });
  window.addEventListener('appinstalled', function () { installPrompt = null; installBtn.hidden = true; toast('Tacoa Admin installed', 'ok'); });
  // iPhone/iPad have no install prompt; explain the Share menu instead.
  if (isIOS && !isStandalone) installBtn.hidden = false;

  installBtn.addEventListener('click', function () {
    if (installPrompt) {
      installPrompt.prompt();
      installPrompt.userChoice.then(function () { installPrompt = null; installBtn.hidden = true; });
      return;
    }
    infoDialog('Install Tacoa Admin', [
      'In Safari, tap the Share button (square with an arrow).',
      'Choose "Add to Home Screen", then tap Add.',
      'Open Tacoa Admin from your home screen and sign in, then tap "Turn on alerts".'
    ]);
  });

  function infoDialog(title, lines) {
    var dlg = h('dialog', { class: 'void-dialog' },
      h('h3', { style: 'color:var(--heading)' }, title),
      h('ol', { class: 'void-details' }, lines.map(function (l) { return h('li', {}, l); })),
      h('div', { class: 'form-actions' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: function () { dlg.close(); } }, 'OK')));
    dlg.addEventListener('close', function () { dlg.remove(); });
    document.body.append(dlg);
    dlg.showModal();
  }

  function b64ToBytes(s) {
    var pad = '='.repeat((4 - s.length % 4) % 4);
    var raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function deviceName() {
    var ua = navigator.userAgent;
    var os = /android/i.test(ua) ? 'Android' : isIOS ? 'iPhone/iPad' : /windows/i.test(ua) ? 'Windows' : /mac/i.test(ua) ? 'Mac' : 'Device';
    var br = /edg\//i.test(ua) ? 'Edge' : /chrome|crios/i.test(ua) ? 'Chrome' : /firefox|fxios/i.test(ua) ? 'Firefox' : /safari/i.test(ua) ? 'Safari' : 'Browser';
    return os + ' \u00b7 ' + br + (isStandalone ? ' (app)' : '');
  }

  function currentSubscription() {
    return swReg && swReg.pushManager ? swReg.pushManager.getSubscription() : Promise.resolve(null);
  }

  function updateAlertsButton() {
    if (!pushSupported) {
      // iOS only supports alerts once the app is on the home screen.
      alertsBtn.hidden = !(isIOS && !isStandalone);
      alertsBtn.textContent = 'Turn on alerts';
      alertsBtn.dataset.state = 'ios-install';
      return;
    }
    alertsBtn.hidden = false;
    if (Notification.permission === 'denied') {
      alertsBtn.textContent = 'Alerts blocked';
      alertsBtn.dataset.state = 'denied';
      return;
    }
    currentSubscription().then(function (sub) {
      alertsBtn.textContent = sub ? '\uD83D\uDD14 Alerts on' : 'Turn on alerts';
      alertsBtn.dataset.state = sub ? 'on' : 'off';
    });
  }

  function enableAlerts() {
    if (!swReg) return Promise.reject(new Error('The app is still loading. Try again in a moment.'));
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Alerts were not allowed. You can allow them in the browser\u2019s site settings.');
      return swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) });
    }).then(function (sub) {
      var j = sub.toJSON();
      return db.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device: deviceName() }).then(must);
    });
  }

  function disableAlerts() {
    return currentSubscription().then(function (sub) {
      if (!sub) return;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () { return db.rpc('delete_push_subscription', { p_endpoint: endpoint }); });
    });
  }

  alertsBtn.addEventListener('click', function () {
    var state = alertsBtn.dataset.state;
    if (state === 'ios-install') {
      infoDialog('Alerts on iPhone and iPad', [
        'Apple only allows alerts from apps on the home screen.',
        'In Safari, tap Share, then "Add to Home Screen".',
        'Open Tacoa Admin from the home screen, sign in and tap "Turn on alerts".'
      ]);
      return;
    }
    if (state === 'denied') {
      infoDialog('Alerts are blocked', [
        'This browser was told not to show alerts for this site.',
        'Open the site settings (padlock icon next to the address, or the app\u2019s settings) and allow Notifications.',
        'Then come back and tap "Turn on alerts".'
      ]);
      return;
    }
    alertsBtn.disabled = true;
    var action = state === 'on'
      ? (window.confirm('Turn off enquiry alerts on this device?') ? disableAlerts().then(function () { toast('Alerts turned off on this device', 'ok'); }) : Promise.resolve())
      : enableAlerts().then(function () { toast('Alerts on. You\u2019ll be notified of new enquiries on this device.', 'ok'); });
    action.catch(function (err) { toast((err && err.message) || 'Could not change alerts.', 'error'); })
      .then(function () { alertsBtn.disabled = false; updateAlertsButton(); });
  });

  // Counts of enquiries and job applications still marked "new": shown on their tabs and the app icon.
  function refreshLeadBadge() {
    function count(table) {
      return db.from(table).select('id', { count: 'exact', head: true }).eq('status', 'new').then(function (r) { return r.error ? 0 : r.count || 0; });
    }
    function show(tab, n) {
      var old = tab.querySelector('.tab-count');
      if (old) old.remove();
      if (n > 0) tab.append(h('span', { class: 'tab-count' }, String(n)));
    }
    return Promise.all([count('leads'), count('job_applications')]).then(function (n) {
      show(enquiriesTab, n[0]);
      show(careersTab, n[1]);
      var all = n[0] + n[1];
      if (navigator.setAppBadge) (all > 0 ? navigator.setAppBadge(all) : navigator.clearAppBadge()).catch(function () {});
    });
  }

  function chime() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      var ac = new Ctx();
      [880, 1175].forEach(function (f, i) {
        var o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = f; o.connect(g); g.connect(ac.destination);
        var t = ac.currentTime + i * 0.18;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        o.start(t); o.stop(t + 0.32);
      });
    } catch (e) { /* sound is optional */ }
  }

  function listenForLeads() {
    if (leadChannel) return;
    leadChannel = db.channel('admin-leads')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'leads' }, function (payload) {
        var l = payload.new || {};
        toast('New enquiry from ' + [l.first_name, l.last_name].filter(Boolean).join(' ') + (l.inquiry_type ? ' (' + l.inquiry_type + ')' : ''), 'ok');
        chime();
        refreshLeadBadge();
        if (current === 'leads' && !replyingTo) showTab('leads');
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'job_applications' }, function (payload) {
        var a = payload.new || {};
        toast('New job application from ' + (a.full_name || 'an applicant') + (a.vacancy_title ? ' (' + a.vacancy_title + ')' : ''), 'ok');
        chime();
        refreshLeadBadge();
        if (current === 'careers' && !editingVacancy) showTab('careers');
      })
      .subscribe();
  }

  function stopListening() {
    if (leadChannel) { db.removeChannel(leadChannel); leadChannel = null; }
  }

  // -------------------------------------------------------------------- auth

  var loginError = document.getElementById('login-error');

  function showLogin(message) {
    appView.hidden = true;
    loginView.hidden = false;
    loginError.hidden = !message;
    loginError.textContent = message || '';
  }

  function enter() {
    return db.rpc('is_admin').then(function (res) {
      if (res.error || res.data !== true) {
        return db.auth.signOut().then(function () {
          showLogin('This account is not authorised for the admin area.');
        });
      }
      loginView.hidden = true;
      appView.hidden = false;
      updateAlertsButton();
      listenForLeads();
      refreshLeadBadge();
      return showTab(location.hash.slice(1) || 'overview');
    });
  }

  document.getElementById('login-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var btn = e.currentTarget.querySelector('button[type=submit]');
    btn.disabled = true;
    db.auth.signInWithPassword({
      email: document.getElementById('login-email').value.trim(),
      password: document.getElementById('login-password').value
    }).then(function (res) {
      document.getElementById('login-password').value = '';
      if (res.error) { showLogin('Invalid email or password.'); return; }
      return enter();
    }).catch(function () {
      showLogin('Could not sign in. Check your connection and try again.');
    }).then(function () { btn.disabled = false; });
  });

  // Signing out also turns off alerts on this device, so a shared or lost device stops showing enquiries.
  document.getElementById('logout').addEventListener('click', function () {
    stopListening();
    disableAlerts().catch(function () {}).then(function () {
      if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {});
      return db.auth.signOut();
    }).then(function () { products = []; showLogin(''); });
  });

  db.auth.getSession().then(function (res) {
    if (res.data && res.data.session) return enter();
    showLogin('');
  });
})();
