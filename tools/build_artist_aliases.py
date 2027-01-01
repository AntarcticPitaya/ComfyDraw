"""Build both offline artist indexes. Usage: python tools/build_artist_aliases.py ARTISTS.parquet ARTISTS-KR.csv

Requires Windows and pyarrow only for rebuilding. Input sources and licenses: ARTIST-DATA-NOTICE.txt.
The clients keep the canonical tag as identity, even if multiple artists share a pen name.
"""
from __future__ import annotations

import argparse
import csv
import ctypes
from collections import Counter
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import unquote

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

ROOT = Path(__file__).resolve().parents[1]
CLIENTS = [ROOT / 'project/www', ROOT / 'InkDesk/tools']
# Only profile paths; no post URLs, platform-internal IDs or redirect parameters.
PROFILES = [
    ('x', r'(?:twitter|x)\.com/([a-z0-9_]{1,15})'),
    ('p', r'(?:pixiv\.net/stacc/|sketch\.pixiv\.net/@)([a-z0-9_-]+)'),
    ('f', r'([a-z0-9-]+)\.fanbox\.cc'),
    ('b', r'bsky\.app/profile/([a-z0-9-]+(?:\.[a-z0-9-]+)+)'),
    ('i', r'instagram\.com/([a-z0-9_.]+)'),
    ('s', r'skeb\.jp/@([a-z0-9_-]+)'),
    ('t', r'artstation\.com/([a-z0-9_-]+)'),
    ('d', r'deviantart\.com/([a-z0-9_-]+)'),
    ('w', r'weibo\.com/(?:n/)?([\w\u4e00-\u9fff-]+)'),
]
PROFILES = [(code, re.compile(pattern, re.I)) for code, pattern in PROFILES]
RESERVED = set('www home explore search intent login signup about settings i hashtag notifications '
               'messages share status users accounts help gallery artwork artworks discover'.split())
BOGUS = set('unknown anonymous none null n/a deleted http https pixiv twitter artist instagram 佚名 不明 匿名 未知'.split())
BAD_NAME = re.compile(r'[\x00-\x1f\x7f@:/\\<>]|(?:^|\s)www\.|'
                      r'\.(?:com|net|org|info|works|moe|jp|cn|kr|co|io|cc|me|tv|xyz|art)(?![a-z0-9])', re.I)
JOB = re.compile('작가|일러스트|만화가|창작자|아티스트|디자이너|서클|성우|원화가|애니메이터|팬아트|필명|그림쟁이|태그|동인|캐릭터|픽시브')


def key(value):
    return unicodedata.normalize('NFKC', value).casefold().replace('_', ' ').strip()


def clean(value):
    value = value.strip().lstrip('@＠')
    normalized = key(value)
    if (not 1 <= len(value) <= 56 or normalized in BOGUS or normalized.isdecimal()
            or BAD_NAME.search(normalized) or not any(c.isalpha() for c in value)
            or any(unicodedata.category(c) in ('Cf', 'Cc', 'Cs') for c in value)):
        return ''
    return value


def catalog(path):
    js = (path / 'artist-data.js').read_text(encoding='utf-8')
    payload, _ = json.JSONDecoder().raw_decode(js.split('payload:', 1)[1])
    return [line.split('|', 1)[0] for line in payload.splitlines()]


def profiles(urls):
    ids, handles = set(), {}
    for url in urls:
        path = re.sub(r'^https?://(?:www\.)?', '', url, flags=re.I).rstrip('/')
        uid = re.fullmatch(r'pixiv\.net/(?:[a-z]{2}/)?users/([1-9][0-9]{0,15})', path, re.I)
        if uid:
            ids.add(uid[1])
            continue
        for code, pattern in PROFILES:
            match = pattern.fullmatch(unquote(path))
            if not match:
                continue
            handle = match[1]
            if handle.lower() in RESERVED or (code == 'p' and handle.startswith('user_')):
                break
            if code == 'b' or clean(handle):
                handles.setdefault((code, key(handle)), handle)
            break
    # Ambiguous mappings must not silently select one account.
    return next(iter(ids)) if len(ids) == 1 else '', handles


def directory(path, names):
    data = pq.read_table(path, columns=['name', 'is_deleted', 'other_names', 'urls'])
    tags = pc.replace_substring(data['name'], pattern='_', replacement=' ')
    selected = pc.and_(pc.is_in(tags, value_set=pa.array(names)), pc.invert(data['is_deleted']))
    result = {}
    for item in data.filter(selected).to_pylist():
        name = item['name'].replace('_', ' ')
        if name in result:
            raise ValueError('Ambiguous normalized tag: ' + name)
        result[name] = item
    return result


def local_names(path, names):
    """Only use a repeated artist heading or a name explicitly introduced as a pen name."""
    result = {}
    with path.open(encoding='utf-8-sig', newline='') as stream:
        for row in csv.reader(stream):
            if len(row) != 4 or row[1] != '1' or row[0] not in names:
                continue
            heading, _, body = row[3].partition(']')
            text, _, keywords = body.partition('<키워드>')
            names_in_text = [heading.split('>')[-1].strip()]
            for m in re.finditer(r'(?:^|\s)([\w・.-]+?)(?:\(([^()]{1,32})\))?이?라는 (?:필명|활동명|이름)', text):
                names_in_text.extend(m.groups())
            words = {v.strip() for v in keywords.strip().rstrip('.').split(',')}
            result[row[0]] = [v for v in names_in_text if v and v in words and not JOB.search(v)
                              and re.search('[가-힣ぁ-ヿ一-鿿]', v)]
    return result


def han_map():
    """Fold individual Han characters for comparison only. Never rewrite original names."""
    source = ''.join(map(chr, range(0x4E00, 0xA000)))
    out = ctypes.create_unicode_buffer(len(source))
    convert = ctypes.WinDLL('kernel32', use_last_error=True).LCMapStringEx
    count = convert('zh-CN', 0x02000000, source, len(source), out, len(out), None, None, 0)
    if count != len(source):
        raise ctypes.WinError(ctypes.get_last_error())
    return {a: b for a, b in zip(source, out) if a != b}


def build(parquet, korean):
    names = catalog(CLIENTS[0])
    if catalog(CLIENTS[1]) != names or len(set(names)) != len(names):
        raise ValueError('Expected identical client catalogs and unique artist names')
    artists = directory(parquet, names)
    translations = local_names(korean, set(names))
    rows = {}
    for name in names:
        item = artists.get(name, {})
        uid, handles = profiles(item.get('urls') or [])
        seen = {key(name), *(v for _, v in handles)}
        fields = [uid] + [code + ':' + v for (code, _), v in handles.items()]
        for value in (item.get('other_names') or []) + translations.get(name, []):
            alias = clean(value)
            if alias and key(alias) not in seen:
                fields.append('a:' + alias)
                seen.add(key(alias))
        if uid or len(fields) > 1:
            rows[name] = fields
    # A shared UID is not a reliable way to distinguish multiple canonical tags.
    uid_counts = Counter(fields[0] for fields in rows.values() if fields[0])
    for name, fields in list(rows.items()):
        if uid_counts[fields[0]] > 1:
            fields[0] = ''
            if len(fields) == 1:
                del rows[name]
    counts = Counter(v[0] for fields in rows.values() for v in fields[1:])
    meta = dict(snapshot='2024-12', translations='2026-12-25', records=len(rows),
                withNames=sum(len(v) > 1 for v in rows.values()),
                withUID=sum(bool(v[0]) for v in rows.values()), counts=dict(sorted(counts.items())))
    print(meta)
    if not counts['a'] or not counts['x'] or not meta['withUID'] or not any(translations.values()):
        raise ValueError('Empty input or unexpected schema')
    data = json.dumps(dict(meta=meta, han=han_map(), rows=rows), ensure_ascii=False, separators=(',', ':'))
    js = 'window.AL_ALIAS_DATA=' + data.replace('\u2028', '\\u2028').replace('\u2029', '\\u2029') + ';\n'
    for client in CLIENTS:
        (client / 'artist-alias-data.js').write_bytes(js.encode('utf-8'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('parquet', type=Path)
    parser.add_argument('korean', type=Path)
    args = parser.parse_args()
    build(args.parquet, args.korean)
