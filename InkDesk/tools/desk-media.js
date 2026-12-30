/* Local image storage for the standalone desktop WebView.
   Metadata stays in the existing app stores; IndexedDB stores only image bytes. */
(function (root) {
  'use strict';
  if (root.DeskMedia) return;

  var DB_NAME = 'huihua-studio-media-v1';
  var DB_VERSION = 1;
  var STORE = 'images';
  var dbPromise = null;
  var urls = new Map();

  function key(kind, id) { return String(kind || 'misc') + ':' + String(id || ''); }
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!root.indexedDB) { reject(new Error('此 WebView 不支持 IndexedDB')); return; }
      var request = root.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = function () {
        var db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
      };
      request.onsuccess = function () {
        request.result.onversionchange = function () { request.result.close(); dbPromise = null; };
        resolve(request.result);
      };
      request.onerror = function () { reject(request.error || new Error('打开本机图片库失败')); };
      request.onblocked = function () { reject(new Error('本机图片库正在被其他窗口占用')); };
    }).catch(function (e) { dbPromise = null; throw e; });
    return dbPromise;
  }
  function requestResult(request) {
    return new Promise(function (resolve, reject) {
      request.onsuccess = function () { resolve(request.result); };
      request.onerror = function () { reject(request.error || new Error('本机图片存取失败')); };
    });
  }
  function isLocalImageUrl(url) {
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
    if (url.origin === root.location.origin) return true;
    // ComfyUI's output endpoint may be on another port or LAN host.
    if (url.pathname !== '/view') return false;
    var host = url.hostname;
    if (host === 'localhost' || host === '[::1]' || /^\[(?:f[cd][\da-f]{2}|fe[89ab][\da-f]):/.test(host)) return true;
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
    return /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host);
  }
  function validateImage(blob) {
    if (!blob.size || !/^image\/(?:png|jpeg|webp|gif|avif|bmp)(?:;|$)/i.test(blob.type || '')) throw new Error('返回的数据不是有效图片');
    return blob;
  }
  async function sourceBlob(source) {
    if (source instanceof Blob) return validateImage(source);
    if (typeof source !== 'string' || !source) throw new Error('图片数据为空');
    var response;
    if (/^data:image\//i.test(source)) {
      response = await fetch(source);
    } else {
      var url = new URL(source, root.location && root.location.href || 'http://127.0.0.1/');
      if (!isLocalImageUrl(url)) throw new Error('桌面图片缓存只接受本机或局域网绘图服务返回的图片');
      response = await fetch(url.href, { credentials: 'omit', cache: 'no-store', redirect:'error', signal:AbortSignal.timeout(20000) });
    }
    if (!response.ok) throw new Error('读取图片失败 (' + response.status + ')');
    return validateImage(await response.blob());
  }
  async function put(kind, id, source) {
    if (!id) throw new Error('图片编号为空');
    var blob = await sourceBlob(source);
    var db = await openDb();
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ key: key(kind, id), kind: String(kind || 'misc'), id: String(id), blob: blob, mime: blob.type || 'image/png', updatedAt: Date.now() });
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error || new Error('保存图片失败')); };
      tx.onabort = function () { reject(tx.error || new Error('保存图片失败')); };
    });
    var cacheKey = key(kind, id);
    var old = urls.get(cacheKey);
    if (old) URL.revokeObjectURL(old);
    urls.delete(cacheKey);
    return true;
  }
  async function getRecord(kind, id) {
    var db = await openDb();
    var tx = db.transaction(STORE, 'readonly');
    return await requestResult(tx.objectStore(STORE).get(key(kind, id)));
  }
  async function getUrl(kind, id) {
    var cacheKey = key(kind, id);
    if (urls.has(cacheKey)) return urls.get(cacheKey);
    var row = await getRecord(kind, id);
    if (!row || !row.blob) return '';
    if (urls.has(cacheKey)) return urls.get(cacheKey);
    var url = URL.createObjectURL(row.blob);
    urls.set(cacheKey, url);
    return url;
  }
  async function getDataUrl(kind, id) {
    var row = await getRecord(kind, id);
    if (!row || !row.blob) return '';
    return await new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('读取图片失败')); };
      reader.readAsDataURL(row.blob);
    });
  }
  async function remove(kind, id) {
    var cacheKey = key(kind, id);
    var old = urls.get(cacheKey);
    if (old) { URL.revokeObjectURL(old); urls.delete(cacheKey); }
    var db = await openDb();
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(cacheKey);
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error || new Error('删除图片失败')); };
      tx.onabort = function () { reject(tx.error || new Error('删除图片失败')); };
    });
    return true;
  }
  async function clear(kind) { return prune(kind, []); }
  async function prune(kind, keepIds) {
    var keep = new Set((keepIds || []).map(function (id) { return key(kind, id); }));
    var prefix = kind ? kind + ':' : '';
    var db = await openDb();
    var doomed = [];
    await new Promise(function (resolve, reject) {
      var tx = db.transaction(STORE, 'readwrite');
      var store = tx.objectStore(STORE);
      // Read just the keys in this collection; fetching all blobs stalls large libraries.
      var keys = store.getAllKeys(prefix ? IDBKeyRange.bound(prefix, prefix + '\uffff') : undefined);
      keys.onsuccess = function () {
        doomed = keys.result.filter(function (k) { return !keep.has(k); });
        doomed.forEach(function (k) { store.delete(k); });
      };
      tx.oncomplete = resolve;
      tx.onerror = function () { reject(tx.error || new Error('整理图片失败')); };
      tx.onabort = function () { reject(tx.error || new Error('整理图片失败')); };
    });
    doomed.forEach(function (k) {
      var old = urls.get(k);
      if (old) URL.revokeObjectURL(old);
      urls.delete(k);
    });
    return doomed.length;
  }
  async function list(kind) {
    var db = await openDb();
    var all = await requestResult(db.transaction(STORE, 'readonly').objectStore(STORE).getAll());
    return all.filter(function (row) { return !kind || row.kind === kind; }).map(function (row) {
      return { id: row.id, kind: row.kind, mime: row.mime, updatedAt: row.updatedAt, bytes: row.blob && row.blob.size || 0 };
    });
  }
  root.DeskMedia = Object.freeze({
    put: put,
    getUrl: getUrl,
    peekUrl: function (kind, id) { return urls.get(key(kind, id)) || ''; },
    getDataUrl: getDataUrl,
    remove: remove,
    clear: clear,
    prune: prune,
    list: list,
    ready: openDb,
  });
})(window);
