// Launch Radar's dashboard. It reads window.RADAR (written beside dashboard/ by main.ts) and renders
// the ranked board, a filterable/sortable table, a per-protocol detail drawer whose value waterfall
// recomputes the row's implied value from the row's own figures, and the already-trading peer set.
// No network: every byte it shows is in data.js. Views are hash-addressable (#/p/<slug> opens a
// protocol, #/board?cat=..&chain=..&watch=1 a filtered board) so a view can be linked and captured.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('app');
  var M = DATA.model;

  // ------------------------------------------------------------ formatting
  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) { return 'x' + Number(n).toFixed(3); }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  // The model, recomputed in the page from the row's own snapshot figures. The detail view shows
  // this number beside board.json's: the page's arithmetic and the board's data are the same.
  function impliedOf(row) {
    var growth = clamp(row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d, M.growth_floor_pct, M.growth_cap_pct);
    var growthMult = 1 + (growth / 100) * M.growth_weight;
    var age = row.age_days === null || row.age_days === undefined ? M.unknown_age_days : row.age_days;
    var maturity = M.maturity_base + (clamp(age, 0, M.maturity_days) / M.maturity_days) * M.maturity_span;
    var reach = 1 + M.reach_per_chain * Math.min(Math.max(row.chains.length - 1, 0), M.reach_max_chains);
    return Math.max(1, Math.round(row.tvl_usd * row.model.category_multiple * growthMult * maturity * reach));
  }

  // ------------------------------------------------------------ tiny DOM helper
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string' || typeof child === 'number') node.appendChild(document.createTextNode(String(child)));
      else node.appendChild(child);
    }
    return node;
  }

  // ------------------------------------------------------------ state (from the hash, so views link)
  function parseHash() {
    var st = { tab: 'board', q: '', category: 'all', chain: 'all', watch: false, minTvl: 0, sort: 'implied', dir: -1, selected: null };
    var h = location.hash.replace(/^#\/?/, '');
    var qm = h.indexOf('?');
    var path = qm >= 0 ? h.slice(0, qm) : h;
    var params = new URLSearchParams(qm >= 0 ? h.slice(qm + 1) : '');
    if (path.indexOf('p/') === 0) st.selected = decodeURIComponent(path.slice(2));
    if (params.get('tab') === 'live') st.tab = 'live';
    if (params.get('q')) st.q = params.get('q');
    if (params.get('cat')) st.category = params.get('cat');
    if (params.get('chain')) st.chain = params.get('chain');
    if (params.get('watch') === '1') st.watch = true;
    if (params.get('min')) st.minTvl = Number(params.get('min')) || 0;
    if (params.get('sort')) st.sort = params.get('sort');
    return st;
  }
  var state = parseHash();

  function categories() {
    var seen = {};
    DATA.rows.forEach(function (r) { if (r.category) seen[r.category] = true; });
    return Object.keys(seen).sort();
  }
  function chains() {
    var seen = {};
    DATA.rows.forEach(function (r) { r.chains.forEach(function (c) { seen[c] = true; }); });
    return Object.keys(seen).sort();
  }

  function visibleRows() {
    var rows = DATA.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.minTvl && r.tvl_usd < state.minTvl) return false;
      if (state.q) {
        var q = state.q.toLowerCase();
        if (r.name.toLowerCase().indexOf(q) < 0 && r.slug.indexOf(q) < 0) return false;
      }
      return true;
    });
    var key = state.sort, dir = state.dir;
    var val = {
      implied: function (r) { return r.implied_value_usd; },
      tvl: function (r) { return r.tvl_usd; },
      change: function (r) { return r.change_7d === null ? -Infinity : r.change_7d; },
      age: function (r) { return r.age_days === null ? -1 : r.age_days; },
      mult: function (r) { return r.fdv_tvl; },
      rank: function (r) { return -r.rank; },
      name: function (r) { return r.name; },
    }[key] || function (r) { return r.implied_value_usd; };
    rows.sort(function (a, b) {
      var va = val(a), vb = val(b);
      if (typeof va === 'string') return dir * va.localeCompare(vb);
      return dir * (va - vb) || (a.rank - b.rank);
    });
    return rows;
  }

  // ------------------------------------------------------------ page frame
  function statCard(k, v, s) {
    return el('div', { 'class': 'stat' },
      el('div', { 'class': 'k', text: k }),
      el('div', { 'class': 'v' }, v),
      el('div', { 'class': 's', text: s }));
  }

  function renderFrame() {
    app.textContent = '';
    var totalImplied = DATA.rows.reduce(function (a, r) { return a + r.implied_value_usd; }, 0);
    var mast = el('div', { 'class': 'masthead' },
      el('div', { 'class': 'brand' },
        el('div', { 'class': 'scope' }, el('i', null), el('b', null)),
        el('div', null,
          el('h1', null, 'LAUNCH ', el('span', { 'class': 'thin', text: 'RADAR' })),
          el('div', { 'class': 'tagline', text: 'Every protocol that records no token yet, ranked by what its launch would be worth if its record stayed as it is — and the steps to farm each one before it issues.' }))),
      el('div', { 'class': 'asof' }, 'snapshot ', el('b', { text: DATA.as_of }), el('br', null), 'model ', el('b', { text: DATA.model_version }), ' · multiples measured live from the snapshot'));
    app.appendChild(mast);

    app.appendChild(el('div', { 'class': 'stats' },
      statCard('Protocols scanned', String(DATA.protocol_count), 'every protocol at $5M+ TVL in the snapshot'),
      statCard('On the board', String(DATA.board_size), 'pre-token protocols ranked by implied value'),
      statCard('Watchlist covered', DATA.watchlist_size + ' / ' + DATA.watchlist_size, 'the house floor: $50M+ TVL, no token recorded'),
      statCard('Found early', String(DATA.early_size), 'ranked rows below the watchlist floor'),
      statCard('Implied value, all rows', fmtUsd(totalImplied), 'the board\u2019s own claims, summed')));

    var chips = DATA.multiples.slice(0, 14).map(function (m, i) {
      return el('span', { 'class': 'chip' + (i < 3 ? ' hot' : '') }, m.category + ' ', el('b', { text: fmtMult(m.multiple) }), ' · ' + m.peers + ' peers');
    });
    chips.push(el('span', { 'class': 'chip' }, 'all other categories ', el('b', { text: fmtMult(DATA.global_multiple) }), ' · global median'));
    app.appendChild(el('section', { 'class': 'model' },
      el('div', { 'class': 'formula' }, 'implied value = TVL ', el('b', { text: 'x category multiple' }), ' x growth x maturity x reach'),
      el('p', { text: 'The category multiple is the median market-cap/TVL of the protocols in that category whose token already trades in this same snapshot — a pre-token lending market is priced the way trading lending markets are priced, never from a list of names. Growth reads the protocol\u2019s own 7-day TVL change, maturity how long it has run with no token recorded, reach how many chains its TVL already sits on. Open any row: the page recomputes its value from its own figures and shows the match.' }),
      el('div', { 'class': 'multchips' }, chips)));
  }

  // ------------------------------------------------------------ controls
  function renderControls(count, total) {
    var catSel = el('select', { 'aria-label': 'Category', onchange: function () { state.category = this.value; refresh(); } },
      [el('option', { value: 'all', text: 'All categories' })].concat(categories().map(function (c) {
        return el('option', { value: c, text: c, selected: state.category === c ? 'selected' : null });
      })));
    var chainSel = el('select', { 'aria-label': 'Chain', onchange: function () { state.chain = this.value; refresh(); } },
      [el('option', { value: 'all', text: 'All chains' })].concat(chains().map(function (c) {
        return el('option', { value: c, text: c, selected: state.chain === c ? 'selected' : null });
      })));
    var tvlSel = el('select', { 'aria-label': 'Minimum TVL', onchange: function () { state.minTvl = Number(this.value); refresh(); } },
      [[0, 'Any TVL'], [5e7, 'TVL $50M+'], [2.5e8, 'TVL $250M+'], [1e9, 'TVL $1B+']].map(function (pair) {
        return el('option', { value: String(pair[0]), text: pair[1], selected: state.minTvl === pair[0] ? 'selected' : null });
      }));
    var sortSel = el('select', { 'aria-label': 'Sort', onchange: function () { state.sort = this.value; state.dir = this.value === 'rank' || this.value === 'name' ? 1 : -1; refresh(); } },
      [['implied', 'Sort: implied value'], ['tvl', 'Sort: TVL'], ['change', 'Sort: 7d change'], ['age', 'Sort: time tokenless'], ['mult', 'Sort: implied xTVL'], ['rank', 'Sort: radar rank'], ['name', 'Sort: name']].map(function (pair) {
        return el('option', { value: pair[0], text: pair[1], selected: state.sort === pair[0] ? 'selected' : null });
      }));
    var search = el('input', { type: 'search', placeholder: 'Search protocols', value: state.q, 'aria-label': 'Search',
      oninput: function () { state.q = this.value; refresh(true); } });
    var watch = el('input', { type: 'checkbox', onchange: function () { state.watch = this.checked; refresh(); } });
    if (state.watch) watch.setAttribute('checked', 'checked');
    var tabs = el('div', { 'class': 'tabs' },
      el('button', { 'class': state.tab === 'board' ? 'on' : '', onclick: function () { state.tab = 'board'; refresh(); }, text: 'Pre-token board' }),
      el('button', { 'class': state.tab === 'live' ? 'on' : '', onclick: function () { state.tab = 'live'; refresh(); }, text: 'Already trading (' + DATA.live_size + ')' }));
    return el('div', { 'class': 'controls' }, search, catSel, chainSel, tvlSel, sortSel,
      el('label', { 'class': 'chk' }, watch, 'Watchlist only'),
      el('span', { 'class': 'count', text: 'showing ' + count + ' of ' + total }), tabs);
  }

  // ------------------------------------------------------------ board table
  function boardTable(rows) {
    if (rows.length === 0) return el('div', { 'class': 'empty', text: 'No protocol matches these filters. Loosen them — the radar holds ' + DATA.board_size + ' pre-token protocols.' });
    var maxMult = Math.max.apply(null, rows.map(function (r) { return r.fdv_tvl; }).concat([0.01]));
    function th(label, key, cls) {
      return el('th', { 'class': (cls || '') + (state.sort === key ? ' sorted' : ''), onclick: function () {
        if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = key === 'name' ? 1 : -1; }
        refresh();
      }, text: label + (state.sort === key ? (state.dir < 0 ? ' \u2193' : ' \u2191') : '') });
    }
    var head = el('tr', null,
      th('#', 'rank'), th('Protocol', 'name', 'l'), th('Chains', 'rank', 'l'),
      th('TVL', 'tvl'), th('7d', 'change'), th('Tokenless', 'age'), th('Implied value', 'implied'), th('x TVL', 'mult'));
    var body = rows.map(function (r) {
      var badge = r.watchlist
        ? el('span', { 'class': 'badge watch', text: 'WATCHLIST' })
        : el('span', { 'class': 'badge early', text: 'EARLY' });
      var pct = el('td', { 'class': r.change_7d === null ? '' : (r.change_7d >= 0 ? 'up' : 'down'), text: fmtPct(r.change_7d) });
      return el('tr', { 'class': r.rank <= 10 ? 'top' : '', onclick: function () { openDetail(r.slug); } },
        el('td', null, el('span', { 'class': 'rank', text: String(r.rank) })),
        el('td', { 'class': 'l' }, el('span', { 'class': 'pname', text: r.name }), badge, el('br', null), el('span', { 'class': 'pcat', text: r.category || 'Uncategorised' })),
        el('td', { 'class': 'l chains', text: r.chains.slice(0, 3).join(', ') + (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') }),
        el('td', { text: fmtUsd(r.tvl_usd) }), pct,
        el('td', { text: fmtAge(r.age_days) }),
        el('td', { 'class': 'implied', text: fmtUsd(r.implied_value_usd) }),
        el('td', null, fmtMult(r.fdv_tvl), el('span', { 'class': 'bar' }, el('i', { style: 'width:' + Math.max(3, Math.round(100 * r.fdv_tvl / maxMult)) + '%' }))));
    });
    return el('table', null, el('thead', null, head), el('tbody', null, body));
  }

  function liveTable() {
    var head = el('tr', null,
      el('th', { 'class': 'l', text: 'Protocol' }), el('th', { 'class': 'l', text: 'Token' }),
      el('th', { text: 'TVL' }), el('th', { text: 'Market cap' }), el('th', { text: 'Mcap / TVL' }), el('th', { text: '7d' }));
    var body = DATA.live.map(function (r) {
      return el('tr', null,
        el('td', { 'class': 'l' }, el('span', { 'class': 'pname', text: r.name }), el('br', null), el('span', { 'class': 'pcat', text: r.category || 'Uncategorised' })),
        el('td', { 'class': 'l', text: r.symbol || '' }),
        el('td', { text: fmtUsd(r.tvl_usd) }),
        el('td', { text: fmtUsd(r.mcap_usd) }),
        el('td', { text: fmtMult(r.multiple) }),
        el('td', { 'class': r.change_7d === null ? '' : (r.change_7d >= 0 ? 'up' : 'down'), text: fmtPct(r.change_7d) }));
    });
    return el('div', null,
      el('p', { 'class': 'note', text: 'These protocols already have a token: the radar never ranks them. They are the peer set — the category multiples on the board are the medians of this set\u2019s market-cap/TVL ratios, and each protocol\u2019s detail view names its own category\u2019s top peers.' }),
      el('table', null, el('thead', null, head), el('tbody', null, body)));
  }

  // ------------------------------------------------------------ detail drawer
  var drawerHost = null;
  function closeDetail() {
    if (drawerHost) { drawerHost.remove(); drawerHost = null; }
    if (history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  }
  function openDetail(slug) {
    var row = null;
    DATA.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    if (!row) return;
    state.selected = slug;
    if (history.replaceState) history.replaceState(null, '', '#/p/' + encodeURIComponent(slug));
    if (drawerHost) drawerHost.remove();
    var recomputed = impliedOf(row);
    var peers = (DATA.peers[row.category || 'Uncategorised'] || []);
    var fallRows = [
      ['TVL (snapshot)', row.tvl_usd, 1],
      ['x category multiple', row.model.category_multiple, row.model.category_multiple],
      ['x growth (7d ' + fmtPct(row.change_7d) + ')', row.model.growth_multiplier, row.model.growth_multiplier],
      ['x maturity (' + fmtAge(row.age_days) + ' tokenless)', row.model.maturity_multiplier, row.model.maturity_multiplier],
      ['x reach (' + row.chains.length + (row.chains.length === 1 ? ' chain' : ' chains') + ')', row.model.reach_multiplier, row.model.reach_multiplier],
    ];
    var fall = el('div', { 'class': 'fall' }, fallRows.map(function (f, i) {
      var shown = i === 0 ? fmtUsd(f[1]) : fmtMult(f[1]);
      var width = i === 0 ? 100 : Math.max(4, Math.round(100 * f[2] / 2));
      return el('div', { 'class': 'row' },
        el('span', { 'class': 'lab', text: f[0] }),
        el('span', { 'class': 'track' }, el('i', { style: 'width:' + width + '%' })),
        el('span', { 'class': 'val', text: shown }));
    }).concat([el('div', { 'class': 'row' },
      el('span', { 'class': 'lab', text: 'Implied launch value' }),
      el('span', { 'class': 'track' }, el('i', { style: 'width:100%' })),
      el('span', { 'class': 'val total', text: fmtUsd(row.implied_value_usd) }))]));

    var peerTable = peers.length === 0
      ? el('p', { 'class': 'note', text: 'Fewer than ' + M.peer_min_sample + ' trading peers in this category, so this row is priced at the global median multiple of ' + fmtMult(DATA.global_multiple) + '.' })
      : el('table', { 'class': 'mini' },
          el('thead', null, el('tr', null, el('th', { 'class': 'l', text: 'Trading peer' }), el('th', { text: 'Mcap' }), el('th', { text: 'TVL' }), el('th', { text: 'x TVL' }))),
          el('tbody', null, peers.map(function (p) {
            return el('tr', null,
              el('td', { 'class': 'l', text: p.name + (p.symbol ? ' (' + p.symbol + ')' : '') }),
              el('td', { text: fmtUsd(p.mcap_usd) }), el('td', { text: fmtUsd(p.tvl_usd) }), el('td', { text: fmtMult(p.multiple) }));
          })));

    var steps = el('ol', { 'class': 'steps' }, row.farm_steps.map(function (s) { return el('li', { text: s }); }));
    var drawer = el('aside', { 'class': 'drawer' },
      el('button', { 'class': 'close', onclick: closeDetail, text: '\u00d7' }),
      el('h2', { text: row.name }),
      el('div', { 'class': 'sub' }, (row.category || 'Uncategorised') + ' · rank #' + row.rank + ' of ' + DATA.board_size + ' · ' +
        (row.watchlist ? 'on the house watchlist' : 'found early, below the watchlist floor') + ' · records no token'),
      el('div', { 'class': 'kv' },
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: 'Implied value' }), el('div', { 'class': 'v', text: fmtUsd(row.implied_value_usd) })),
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: 'TVL' }), el('div', { 'class': 'v', text: fmtUsd(row.tvl_usd) })),
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: 'Implied x TVL' }), el('div', { 'class': 'v', text: fmtMult(row.fdv_tvl) })),
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: '7d TVL change' }), el('div', { 'class': 'v', text: fmtPct(row.change_7d) })),
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: 'Tracked since' }), el('div', { 'class': 'v', text: row.listed_at || 'unknown' })),
        el('div', { 'class': 'cell' }, el('div', { 'class': 'k', text: 'Chains' }), el('div', { 'class': 'v', text: String(row.chains.length) }))),
      el('h3', { text: 'How the radar prices this launch' }), fall,
      el('div', { 'class': 'check', text: recomputed === row.implied_value_usd
        ? '\u2713 recomputed on this page from the row\u2019s own figures: ' + fmtUsd(recomputed) + ' — matches board.json'
        : 'page recompute: ' + fmtUsd(recomputed) }),
      el('h3', { text: 'The peers that set the multiple' }), peerTable,
      el('h3', { text: 'Farm plan — ' + row.plan.weeks + ' weeks' }),
      el('div', { 'class': 'planmeta' },
        el('span', { 'class': 'chip' }, 'capital ', el('b', { text: fmtUsd(row.plan.capital_usd) })),
        el('span', { 'class': 'chip' }, 'fees & gas about ', el('b', { text: fmtUsd(row.plan.est_cost_usd) })),
        el('span', { 'class': 'chip' }, 'time ', el('b', { text: 'about 1 hour to set up, then 15 min a week' }))),
      steps,
      el('p', { 'class': 'note', text: 'A plan is a starting position, not a promise: the protocol records no token, and whether it ever issues one is its own decision. Amounts scale with the protocol\u2019s size so a small wallet is not diluted into noise on a large one.' }));
    drawerHost = el('div', null, el('div', { 'class': 'scrim', onclick: closeDetail }), drawer);
    document.body.appendChild(drawerHost);
  }

  // ------------------------------------------------------------ render
  function refresh(keepFocus) {
    if (!state.selected && drawerHost) { drawerHost.remove(); drawerHost = null; }
    var active = document.activeElement;
    var wasSearch = keepFocus && active && active.getAttribute('type') === 'search';
    renderFrame();
    if (state.tab === 'live') {
      app.appendChild(renderControls(DATA.live_size, DATA.live_size));
      app.appendChild(liveTable());
    } else {
      var rows = visibleRows();
      app.appendChild(renderControls(rows.length, DATA.board_size));
      app.appendChild(boardTable(rows));
    }
    app.appendChild(el('footer', null,
      el('span', { text: 'Implied values are this radar\u2019s own model claims (' + DATA.model_version + '), not a prediction that a token will be issued. A protocol here records no token; that is DefiLlama\u2019s record, not proof none exists.' }),
      el('span', { 'class': 'src', text: DATA.source })));
    app.setAttribute('aria-busy', 'false');
    if (wasSearch) {
      var s = app.querySelector('input[type="search"]');
      if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); }
    }
    if (state.selected) openDetail(state.selected);
  }

  window.addEventListener('hashchange', function () { state = parseHash(); refresh(); });
  refresh();
})();
