/* 画风 · 站点缓存（网络优先）
   策略：联网时永远先向服务器要最新页面，成功就顺手缓存一份；
        断网或请求失败时才用缓存兜底。改完代码刷新就能看到，不用再手动清缓存。
   改版时把 VERSION 改一下，旧缓存会在新版本激活时删掉。 */
var VERSION = "huafeng-2026-12-15-11";
var CACHE = VERSION;
var SHELL = ["./", "./notes"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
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

function save(req, res) {
  try {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) { return c.put(req, copy); }).catch(function () {});
  } catch (err) {}
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;

  e.respondWith(fetch(req, { cache: "no-cache" }).then(function (res) {
    if (res && res.ok && res.type === "basic") {
      save(req, res);
      if (res.redirected) {
        // 跟着 308 拿回来的响应不能直接交给页面导航，交回一个跳转让浏览器自己走一步
        try { return Response.redirect(res.url, 302); } catch (err) {}
      }
    }
    return res;
  }).catch(function () {
    return caches.match(req, { ignoreVary: true }).then(function (m) {
      return m || caches.match("./", { ignoreVary: true });
    });
  }));
});