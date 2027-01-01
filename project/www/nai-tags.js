/* NAI prompt parsing and ordering. Keeps unknown user-authored tags intact. */
(function (root) {
  'use strict';
  if (root.NaiTags) return;

  var BASE = {
    '人数': 10, 'NAI V5': 5, '质量': 8, '画风': 12, '画面呈现': 18, '背景': 30, '构图': 40, '光影': 50
  };
  var CHARACTER = {
    '角色': 5, '脸': 10, '头发': 15, '身材': 20, '男性': 20, '细节': 22,
    '服装': 30, '内衣': 31, '丝袜鞋': 32, '表情': 35, '手部': 40,
    '姿势': 45, '动作微调': 46, '束缚': 50, 'NSFW姿势': 55, 'NSFW状态': 56
  };
  var INTERACTION = /^(?:hug(?:ging)?(?: from behind)?|holding hands|hand holding|handshake|pinky promise|high five|fist bump|cheek kiss|nose to nose|forehead to forehead|eye contact|looking (?:up|down) at another|arm around (?:the )?(?:shoulder|waist)|shoulder to shoulder|walking with arm around|piggyback|princess carry|kabedon|headpat|cheek pinching|chin grab|wrist grab|pinning(?: down)?|pinned down|held down|embrace|french kiss|tongue kiss|kiss|making out|whispering in ear|linking arms|head on shoulder|hand on shoulder|tugging sleeve|carrying another|facing each other)(?:$|,)/i;
  var INDEPENDENT = /\b(?:own|self|solo)\b/i;
  var SCENE = /^(?:on |in |at |under |inside |outside |indoors?$|outdoors?$|bedroom$|bathroom$|kitchen$|classroom$|office$|library$|hallway$|window$|street$|beach$|forest$|garden$|shrine$|city$|rooftop$|balcony$|ruins$|sky$|rain$|snow$|sunset$|night$|day$|fog|neon lights$|bokeh$)/i;
  var COMPOSITION = /^(?:full body|cowboy shot|thigh focus|foot focus|close-up|full shot|face focus|knee up shot|thigh up shot|medium shot|face close-up|front view|from (?:above|below|side|behind)|straight-on|low angle|high angle|wide shot|three-quarter view|pov|dutch angle|fisheye|eye level|bird's eye view|worm's eye view|wide angle|telephoto|over the shoulder|tilted frame|on the left|on the right|in the middle|foreground|background|beside|behind|in front of|on top|below|off-center|symmetry|diagonal composition|rule of thirds|centered|negative space|height difference|size difference|cropped|out of frame)(?:$|,)/i;
  var ARTIST = /^(?:artist:|artist name:|by |style of )/i;
  var QUALITY = /^(?:masterpiece|best quality|amazing quality|very aesthetic|ultra detailed|absurdres|highres|lowres|professional(?: illustration)?|award winning|\d+k(?:,|$)|(?:low|medium|high|ultra) complexity)(?:$|,)/i;
  var LIGHT = /^(?:lighting|light|shadow|sunlight|moonlight|backlighting|rim light|ambient light|soft lighting|dramatic lighting|cinematic lighting|colorful lighting|god rays|volumetric lighting|high contrast|low contrast|soft shadow|hard edge shadow|glow|bloom|overexposed|underexposed|dappled light|lens flare)(?:$|,)/i;
  var HAIR = /\b(?:hair|ponytail|twintails|braid|bun|bangs|ahoge|hime cut)\b/i;
  var CLOTHING = /\b(?:dress|shirt|blouse|top|skirt|pants|jeans|shorts|jacket|coat|uniform|swimsuit|bikini|underwear|bra|panties|stockings|socks|shoes|boots|gloves|hat|ribbon|necktie|clothes|outfit|kimono|armor|apron|sleeves|collar)\b/i;
  var EXPRESSION = /\b(?:smile|grin|frown|laugh|cry|tears|blush|angry|sad|happy|embarrassed|surprised|expression|half-lidded|open mouth|closed mouth|pout|seductive|eyes|gaze|looking at viewer|looking away|looking to the side|looking up|looking down|not looking at viewer)\b/i;
  var BODY = /\b(?:body|figure|skin|breasts?|chest|waist|hips|thighs?|legs?|arms?|hands?|fingers?|feet|muscular|slender|tall|short|curvy|petite|abs|body type|proportions?)\b/i;
  var COUNT = /^(?:(\d+)\s*(?:girls?|boys?|women|men|females?|males?|people|persons?|characters?|others?)|(?:multiple|several)\s+(?:girls?|boys?|characters?|people)|solo|single character focus|no humans|1other|futanari)(?:$|,)/i;
  var artistNames = null, catalogIndex = null, indexedSize = -1;

  function tidy(s) { return String(s == null ? '' : s).replace(/[\u00a0\u3000]/g, ' ').trim(); }
  function unwrap(s) {
    var x = tidy(s), m;
    m = x.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*::([\s\S]*)::\s*$/);
    if (m) x = m[2].trim();
    // Parenthesized/tag braces and the familiar (tag:1.2) weighting.
    var pairs = { '(': ')', '[': ']', '{': '}' };
    for (var n = 0; n < 4; n++) { x = x.trim(); if (pairs[x[0]] && x[x.length - 1] === pairs[x[0]]) x = x.slice(1, -1); else break; }
    x = x.replace(/:\s*[+-]?\d+(?:\.\d+)?\s*$/, '').trim();
    return x.replace(/\s+/g, ' ');
  }
  function key(s) { return unwrap(s).replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLocaleLowerCase(); }

  function split(text) {
    var src = tidy(text), out = [], start = 0, depth = 0, weighted = false;
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (ch === ':' && src[i + 1] === ':') { weighted = !weighted; i++; continue; }
      if (!weighted) {
        if (ch === '(' || ch === '[' || ch === '{') depth++;
        else if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) depth--;
        else if (depth === 0 && (ch === ',' || ch === '，' || ch === '、' || ch === ';' || ch === '；' || ch === '\n' || ch === '\r')) {
          var item = src.slice(start, i).trim(); if (item) out.push(item);
          start = i + 1;
        }
      }
    }
    var last = src.slice(start).trim(); if (last) out.push(last);
    return out;
  }

  function lookup(raw) {
    var catalog = root.PROMPT_TAGS || [];
    if (!catalogIndex || indexedSize !== catalog.length) {
      catalogIndex = new Map();
      catalog.forEach(function (tag) {
        var value = key(tag.en);
        if (!catalogIndex.has(value)) catalogIndex.set(value, tag);
      });
      indexedSize = catalog.length;
    }
    return catalogIndex.get(key(raw));
  }
  function isArtistName(k) {
    var data = root.AL_DATA;
    if (!data || typeof data.payload !== 'string') return false;
    if (!artistNames) {
      artistNames = Object.create(null);
      data.payload.split('\n').forEach(function (row) { var name = row.split('|')[0]; if (name) artistNames[key(name)] = true; });
    }
    return !!artistNames[k];
  }
  function classify(tag) {
    var raw = typeof tag === 'string' ? unwrap(tag) : (tag && typeof tag === 'object' ? tidy(tag.en || tag.zh || '') : '');
    var c = typeof tag === 'object' && tag ? tag.c || '' : '', s = typeof tag === 'object' && tag ? tag.s || '' : '';
    var catalog = typeof tag === 'object' && tag && tag.c ? tag : lookup(raw);
    if (catalog) { c = catalog.c || c; s = catalog.s || s; }
    var k = key(raw), scope = 'unknown', rank = 70, category = c || '其他';
    if (c === '负面词') return { scope: 'negative', rank: 90, category: '负面词' };
    if (c === '构图' && s === '视线') { scope = 'character'; rank = 35; category = '表情'; }
    else if (c === '构图' && s === '体型对比' && /^(?:taller|shorter)$/i.test(raw)) { scope = 'character'; rank = 20; category = '身材'; }
    else if (c === '构图' && s === '体型对比' && /^(?:older|younger)$/i.test(raw)) { scope = 'character'; rank = 5; category = '角色'; }
    else if (c === '人数' && s === '特殊' && /^futanari$/i.test(raw)) { scope = 'character'; rank = 5; category = '角色'; }
    else if (c === '姿势' && s === '互动' && /^(?:selfie|looking at phone|reading|smoking|drinking)$/i.test(raw)) { scope = 'character'; rank = 45; category = '姿势'; }
    else if (c === '姿势' && /^(?:蹲跪|全身)$/.test(s) && /(?:hugging own legs|self hug)$/i.test(raw)) { scope = 'character'; rank = 45; category = '姿势'; }
    else if (c === '男性' && s === '动作') { scope = 'interaction'; rank = 60; category = '互动关系'; }
    else if (c === '动作微调' && s === '互动微调') { scope = 'interaction'; rank = 60; category = '互动关系'; }
    else if (c === '姿势' && s === '互动') { scope = 'interaction'; rank = 60; category = '互动关系'; }
    else if (c === 'NSFW姿势' && s === '互动') { scope = 'interaction'; rank = 60; category = '互动关系'; }
    else if (c === '男性' && s === '服装') { scope = 'character'; rank = 30; category = '服装'; }
    else if (BASE[c] != null) { scope = 'base'; rank = BASE[c]; }
    else if (c === '细节' && s === '遮罩') { scope = 'base'; rank = 18; category = '画面呈现'; }
    else if (CHARACTER[c] != null) { scope = 'character'; rank = CHARACTER[c]; }
    else if (/^(?:source|target|mutual|char\d+|character\d+)#/i.test(k)) { scope = 'interaction'; rank = 60; category = '角色关联'; }
    else if (INTERACTION.test(k) && !INDEPENDENT.test(k)) { scope = 'interaction'; rank = 60; category = '互动关系'; }
    else if (ARTIST.test(k) || isArtistName(k)) { scope = 'base'; rank = 12; category = '画师'; }
    else if (QUALITY.test(k)) { scope = 'base'; rank = 8; category = '质量'; }
    else if (COMPOSITION.test(k)) { scope = 'base'; rank = 40; category = '构图'; }
    else if (SCENE.test(k)) { scope = 'base'; rank = 30; category = '场景'; }
    else if (LIGHT.test(k)) { scope = 'base'; rank = 50; category = '光影'; }
    else if (HAIR.test(k)) { scope = 'character'; rank = 15; category = '头发'; }
    else if (CLOTHING.test(k)) { scope = 'character'; rank = 30; category = '服装'; }
    else if (EXPRESSION.test(k)) { scope = 'character'; rank = 35; category = '表情'; }
    else if (BODY.test(k)) { scope = 'character'; rank = 20; category = '身体'; }
    else if (COUNT.test(k)) { scope = 'base'; rank = 10; category = '人数'; }
    return { scope: scope, rank: rank, category: category };
  }
  function matchesScope(tag, scope) {
    var classified = classify(tag).scope;
    return classified === scope || (scope === 'character' && classified === 'interaction');
  }
  function weightedParts(item) {
    var m = item.match(/^\s*([+-]?\d+(?:\.\d+)?)\s*::([\s\S]*)::\s*$/);
    return m ? { weight: m[1], values: split(m[2]) } : null;
  }
  function values(item) {
    var group = weightedParts(item);
    return group ? group.values : [item];
  }
  function keys(text) {
    return split(text).flatMap(values).map(key).filter(Boolean);
  }
  function sort(text) {
    var order = { base:0, character:1, interaction:2, unknown:3, negative:4 };
    return split(text).map(function (v, i) {
      var q = classify(v);
      return { v:v, i:i, group:order[q.scope], rank:q.rank };
    })
      .sort(function (a, b) { return a.group - b.group || a.rank - b.rank || a.i - b.i; })
      .map(function (x) { return x.v; }).join(', ');
  }
  function toggle(text, tag, force) {
    var items = split(text), targets = split(tag).filter(Boolean);
    if (!targets.length) return sort(text);
    targets.forEach(function (target) {
      var parts = values(target);
      var existing = new Set(items.flatMap(values).map(key));
      var missing = parts.filter(function (part) { return !existing.has(key(part)); });
      if (force === true || (force !== false && missing.length)) {
        if (missing.length === parts.length) items.push(target);
        else if (missing.length) items.push(weightedParts(target)
          ? weightedParts(target).weight + '::' + missing.join(', ') + '::'
          : missing.join(', '));
        return;
      }
      var removed = new Set(parts.map(key));
      items = items.flatMap(function (item) {
        var all = values(item);
        var kept = all.filter(function (part) { return !removed.has(key(part)); });
        if (kept.length === all.length) return [item];
        if (!kept.length) return [];
        return [weightedParts(item).weight + '::' + kept.join(', ') + '::'];
      });
    });
    return sort(items.join(', '));
  }
  function count(text) {
    var groups = { girls:0, boys:0, others:0 }, generic = 0, semantic = 0, noHumans = false;
    split(text).flatMap(values).forEach(function (part) {
      var x = key(part), m = x.match(/^(\d+\+?)\s*(girls?|boys?|women|men|females?|males?|people|persons?|characters?|others?)(?:\b|$)/);
      if (m) {
        var n = Number(m[1].replace('+', '')) || 0;
        if (/^(?:girls?|women|females?)$/.test(m[2])) groups.girls = Math.max(groups.girls, n);
        else if (/^(?:boys?|men|males?)$/.test(m[2])) groups.boys = Math.max(groups.boys, n);
        else if (/^others?$/.test(m[2])) groups.others = Math.max(groups.others, n);
        else generic = Math.max(generic, n);
      }
      else if (/^(?:solo|single character focus|futanari)$/.test(x)) semantic = Math.max(semantic, 1);
      else if (x === 'no humans') noHumans = true;
      else if (/^(?:multiple|several)\s+(?:girls?|boys?|characters?|people)$/.test(x)) semantic = Math.max(semantic, 2);
      else if (/^(?:couple|hetero|yuri|yaoi|twins|2p)$/.test(x)) semantic = Math.max(semantic, 2);
      else if (/^(?:threesome|trio)$/.test(x)) semantic = Math.max(semantic, 3);
      else if (/^(?:foursome|orgy|group|crowd)$/.test(x)) semantic = Math.max(semantic, 4);
    });
    return noHumans ? 0 : Math.max(groups.girls + groups.boys + groups.others, generic, semantic);
  }
  root.NaiTags = { classify, matchesScope, split, key, keys, toggle, sort, count };
})(typeof window !== 'undefined' ? window : globalThis);
