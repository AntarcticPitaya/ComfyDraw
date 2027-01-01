/* Offline artist lookup. Aliases are search keys, never prompt or favorite IDs. */
(function () {
  'use strict';
  var platforms = { x:'X', p:'Pixiv', f:'FANBOX', b:'Bluesky', i:'Instagram',
    s:'Skeb', t:'ArtStation', d:'DeviantArt', w:'微博', a:'别名' };
  var han = Object.create(null);
  var separators = /[\s_·・.‐‑–—-]+/g;
  function key(value) {
    var text = value.normalize('NFKC').toLowerCase();
    if (/[^\x00-\x7f]/.test(text)) {
      text = text.replace(/[\u30a1-\u30f6]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 96); })
        .replace(/[\u4e00-\u9fff]/g, function (c) { return han[c] || c; })
        .replace(/[à-ž]/g, function (c) { return c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); });
    }
    return text.replace(separators, '') || text;
  }

  // Only parse known profile paths. Never navigate to or fetch a pasted URL.
  var profiles = [
    ['uid', /^pixiv\.net\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?users\/(\d+)(?:\/(?:artworks|illustrations|manga|novels|requests|bookmarks(?:\/(?:artworks|novels))?))?$/i],
    ['x', /^(?:mobile\.)?(?:x|twitter)\.com\/@?([a-z0-9_]{1,15})(?:\/(?:media|with_replies|highlights|status\/\d+(?:\/(?:photo|video)\/\d+)?))?$/i],
    ['p', /^(?:pixiv\.net\/stacc\/|sketch\.pixiv\.net\/@)([\w-]+)$/i],
    ['f', /^([\w-]+)\.fanbox\.cc$/i],
    ['b', /^bsky\.app\/profile\/([\w.-]+)$/i],
    ['i', /^instagram\.com\/([\w.]+)$/i],
    ['s', /^skeb\.jp\/@([\w-]+)$/i],
    ['t', /^artstation\.com\/([\w-]+)$/i],
    ['d', /^deviantart\.com\/([\w-]+)$/i],
    ['w', /^weibo\.com\/(?:n\/)?([^/]+)$/i]
  ];
  function query(input) {
    var raw = input.normalize('NFKC').trim();
    if (!raw) return null;
    // A single copied NAI tag may have a weight and an artist prefix.
    raw = raw.replace(/^artist\s*:\s*/i, '').replace(/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)::\s*(.+?)\s*::$/, '$1')
      .replace(/^artist\s*:\s*/i, '').trim();
    var path = raw.replace(/^(?:https?:\/\/)?(?:www\.)?/i, '').split(/[?#]/)[0].replace(/\/+$/, '');
    var uid = raw.match(/^(?:pixiv\s*)?uid\s*[:#]?\s*(\d+)$/i) ||
      raw.match(/^(?:https?:\/\/)?(?:www\.)?pixiv\.net\/member\.php\?id=(\d+)(?:&.*)?$/i);
    if (uid) return { site:'uid', raw:uid[1] };
    try { path = decodeURIComponent(path); } catch (_) {}
    for (var pair of profiles) {
      var match = path.match(pair[1]);
      if (match) return { site:pair[0], raw:match[1].toLowerCase(), key:key(match[1]) };
    }
    if (/^(?:https?:\/\/|(?:[\w-]+\.)*(?:pixiv\.net|x\.com|twitter\.com)\/)/i.test(raw))
      return { site:'invalid', hint:'请复制作者主页链接，作品编号不能作为画师 UID。' };
    var literal = raw.toLowerCase();
    var handle = raw.startsWith('@');
    raw = raw.replace(/^@/, '').trim().toLowerCase();
    if (!raw) return { site:'invalid' };
    var terms = raw.split(/\s+/).map(key);
    return { raw:raw, literal:literal, key:key(raw), terms:terms, handle:handle, numeric:/^\d+$/.test(raw) };
  }

  // Prepare only on first visit. Limit work in each slice so scrolling and typing
  // remain responsive on mobile. Store one compact key per artist, not per alias.
  function load(records, complete) {
    var script = document.createElement('script');
    script.src = 'artist-alias-data.js';
    script.onerror = function () { complete(null); };
    script.onload = function () {
      script.onload = script.onerror = null;
      script.remove();
      var data = window.AL_ALIAS_DATA;
      if (!data || !data.rows || !data.meta) { complete(null); return; }
      han = data.han || han;
      var pos = 0;
      function step() {
        var end = performance.now() + 7;
        do {
          var r = records[pos++], row = data.rows[r.name];
          if (Array.isArray(row)) {
            r.aliases = row;
            if (!r.pixivUid && /^\d{1,16}$/.test(row[0])) r.pixivUid = row[0];
            var keys = [];
            for (var i = 1; i < row.length; i++) keys.push(key(row[i].slice(2)));
            r.aliasKeys = keys.join('\n');
          }
        } while (pos < records.length && (pos % 100 || performance.now() < end));
        if (pos < records.length) setTimeout(step, 0);
        else {
          window.AL_ALIAS_DATA = null;
          complete(data.meta);
        }
      }
      step();
    };
    document.head.appendChild(script);
  }

  // A profile link requires an exact account on that site. A free-text query
  // ranks whole names, then prefixes, then substrings, then distributed terms.
  function rank(r, q) {
    if (q.site === 'uid') return r.pixivUid === q.raw ? 0 : -1;
    if (!q.key) return -1;
    var aliases = r.aliasKeys || '';
    if (q.site) {
      if (!aliases.includes(q.key)) return -1;
      var account = q.site + ':' + q.raw;
      return r.aliases.some(function (v) { return v.toLowerCase() === account; }) ? 0 : -1;
    }
    // Distinct tags can differ only by punctuation (takamichi / taka-michi).
    if (r.name === q.literal || (q.numeric && r.pixivUid === q.raw)) return 0;
    if (!r.nameKey) r.nameKey = key(r.name);
    var canonical = r.nameKey;
    if (!q.handle && canonical === q.key) return 1;
    if (aliases.includes(q.key)) {
      var padded = '\n' + aliases + '\n';
      if (padded.includes('\n' + q.key + '\n')) {
        if (r.aliases.some(function (v) {
          return v[1] === ':' && (!q.handle || v[0] !== 'a') && v.slice(2).toLowerCase() === q.raw;
        })) return q.handle ? 0 : 1;
        return 2;
      }
      if (canonical === q.key) return 2;
      if (padded.includes('\n' + q.key)) return 3;
      if (!canonical.startsWith(q.key)) return 4;
    }
    if (canonical === q.key) return 2;
    if (canonical.startsWith(q.key)) return 3;
    if (canonical.includes(q.key) || (q.numeric && r.pixivUid.includes(q.raw))) return 4;
    if (q.terms.length > 1 && q.terms.every(function (t) {
      return canonical.includes(t) || aliases.includes(t) || r.pixivUid.includes(t);
    })) return 5;
    return -1;
  }

  // Only find display strings for the visible page. Preserve original scripts,
  // handle punctuation and repeated names on different sites.
  function explain(r, q) {
    if (!q || !r.aliasKeys || !q.key || q.site === 'uid') return '';
    if (r.name === q.literal || (!q.site && !q.handle && (r.nameKey === q.key || r.pixivUid === q.raw))) return '';
    var keys = r.aliasKeys.split('\n');
    var best = -1, result = '';
    for (var i = 0; i < keys.length; i++) {
      var item = r.aliases[i + 1], site = item[0], label = item.slice(2);
      if (q.site && (site !== q.site || label.toLowerCase() !== q.raw)) continue;
      var score = keys[i] === q.key ? 30 : keys[i].startsWith(q.key) ? 20 : keys[i].includes(q.key) ? 10 : 0;
      if (!score && q.terms && q.terms.length > 1 && q.terms.some(function (t) {
        return !r.nameKey.includes(t) && keys[i].includes(t);
      })) score = 1;
      if (!score) continue;
      if (!q.site && !q.handle && score < 30 && r.nameKey.includes(q.key)) continue;
      if (label.toLowerCase() === q.raw) score += 4;
      if (site !== 'a') score += site === 'x' ? 3 : site === 'p' ? 2 : 1;
      if (score > best) {
        best = score;
        result = (platforms[site] || '别名') + (site === 'a' ? ' · ' : ' · @') + label;
      }
    }
    return result;
  }

  function search(records, input, accept) {
    var q = query(input);
    if (!q) return { results:accept ? records.filter(accept) : records, query:null };
    var tiers = [[], [], [], [], [], []];
    for (var r of records) {
      if (accept && !accept(r)) continue;
      var score = rank(r, q);
      if (score >= 0) tiers[score].push(r);
    }
    return { results:[].concat.apply([], tiers), query:q };
  }
  function identities(r) {
    return (r.aliases || []).slice(1).map(function (value) {
      var site = value[0];
      return (platforms[site] || '别名') + (site === 'a' ? ' · ' : ' · @') + value.slice(2);
    });
  }
  window.ArtistSearch = { load:load, search:search, explain:explain, identities:identities };
})();
