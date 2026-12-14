/* 画风 · 站点离线缓存
   策略：有缓存先直出（秒开），后台拉最新；内容确实变了就通知页面提示“点击刷新”
   断网或请求失败时回退到缓存。改版后把 VERSION 改一下即可清空旧缓存 */
var VERSION = "huafeng-2026-12-15-2";
var CACHE = VERSION;
var SHELL = ["./", "notes.html"];   // 装好后顺手预缓存，两个页面都能离线打开
var pending = null;                 // 最近一次发现的更新 { path, t }

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    // cache:"reload" 跳过浏览器 HTTP 缓存；单个失败不影响安装
    return Promise.all(SHELL.map(function (u) {
      return c.add(new Request(u, { cache: "reload" })).catch(function () {});
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

/* 两份响应内容是否不同（Cloudflare 的 HTML 不带 ETag，只能逐字节比） */
function differs(a, b) {
  return Promise.all([a.clone().arrayBuffer(), b.clone().arrayBuffer()]).then(function (x) {
    var p = new Uint8Array(x[0]), q = new Uint8Array(x[1]), i;
    if (p.length !== q.length) return true;
    for (i = 0; i < p.length; i++) if (p[i] !== q[i]) return true;
    return false;
  }).catch(function () { return false; });
}

function norm(p) { return (p === "/" || p === "/index.html") ? "/index.html" : p; }

function updated(path) {
  pending = { path: path, t: Date.now() };
  // 先通知一次；页面脚本可能还没注册监听，所以页面加载后会再来“报到”补领
  self.clients.matchAll({ includeUncontrolled: true, type: "window" }).then(function (cs) {
    cs.forEach(function (c) {
      if (norm(new URL(c.url).pathname) === path) c.postMessage({ type: "hf-updated" });
    });
  });
}

/* 页面报到：带上本次加载的起始时间，只补发“这次加载期间”发现的更新，点刷新后不再重复提示 */
self.addEventListener("message", function (e) {
  var d = e.data;
  if (d && d.type === "hf-hello" && pending && pending.path === norm(d.path) &&
      pending.t >= d.since && Date.now() - pending.t < 15000) {
    e.source.postMessage({ type: "hf-updated" });
  }
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  var path = norm(new URL(req.url).pathname);

  var lookup = caches.open(CACHE).then(function (c) {
    return c.match(req, { ignoreVary: true });
  });

  // 背景：拉最新和缓存比一下；不一致就写进缓存并提示页面
  // 导航请求不能直接带参数 fetch，这里另起一个同地址请求；cache:"reload" 绕过 HTTP 缓存
  var fresh = new Request(req.url, { cache: "reload", headers: req.headers });
  var bg = lookup.then(function (cached) {
    var served = cached ? cached.clone() : null;   // cached 的正文要交给页面，比对前先留一份
    return fetch(fresh).then(function (res) {
      if (!res || !res.ok || res.type !== "basic") return cached || res;
      if (!served) {
        return caches.open(CACHE).then(function (c) { return c.put(req, res.clone()); })
          .then(function () { return res; });
      }
      return differs(served, res).then(function (changed) {
        if (!changed) return res;
        return caches.open(CACHE).then(function (c) { return c.put(req, res.clone()); })
          .then(function () { updated(path); return res; });
      });
    }).catch(function () { return cached; });
  });

  e.waitUntil(bg.catch(function () {}));   // 后台比对没做完前不让浏览器杀掉 SW
  e.respondWith(lookup.then(function (cached) { return cached || bg; }));
});
