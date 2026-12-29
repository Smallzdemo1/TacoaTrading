/* "From" prices on the products page, read from the admin's selling prices
   (public_prices() in supabase/admin.sql). Each card lists its product ids in
   data-products; a card with several ids shows the cheapest. If prices can't be
   loaded, the cards simply keep their "Request Quote" button. */
(function () {
  'use strict';

  var cfg = window.TACOA_SUPABASE;
  var cards = document.querySelectorAll('[data-products]');
  if (!cfg || !cfg.url || !cards.length || !window.fetch) return;

  function money(n) { return '$' + (Math.round(n * 100) / 100).toFixed(2); }

  fetch(cfg.url + '/rest/v1/rpc/public_prices', {
    method: 'POST',
    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
    body: '{}'
  }).then(function (r) { return r.ok ? r.json() : []; }).then(function (rows) {
    var byId = {};
    (rows || []).forEach(function (p) { byId[p.id] = p; });

    Array.prototype.forEach.call(cards, function (card) {
      var sheet = null, cut = null;
      card.getAttribute('data-products').split(/\s+/).forEach(function (id) {
        var p = byId[id];
        if (!p || p.kind !== 'glass') return;
        // the fixed whole-sheet price when set, otherwise per sqm x sheet area
        var perSheet = Number(p.whole_price) > 0 ? Number(p.whole_price)
          : Number(p.selling_price) * Number(p.sheet_width_mm) * Number(p.sheet_height_mm) / 1e6;
        if (perSheet > 0 && (sheet === null || perSheet < sheet)) sheet = perSheet;
        if (Number(p.cut_price) > 0 && (cut === null || Number(p.cut_price) < cut)) cut = Number(p.cut_price);
      });
      var el = card.querySelector('.pdc-price');
      if (!el || sheet === null) return;
      el.textContent = '';
      var strong = document.createElement('strong');
      strong.textContent = 'From ' + money(sheet) + ' per sheet';
      el.appendChild(strong);
      if (cut !== null) el.appendChild(document.createTextNode(' \u00b7 cut to size from ' + money(cut) + ' / sqm'));
      el.hidden = false;
    });
  }).catch(function () { /* prices are optional */ });
})();
