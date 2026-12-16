/* 画风 · 访问加速（网络优先 + 超时兜底）
   网络正常时永远拿最新版；网络慢或卡住时，不等了，直接用本机缓存秒开。
   - 首访必须联网，慢在跨境往返，这不是缓存能解决的。
   - 二次访问：1500ms 内拿到新页面就用新的；拿不到就返回缓存，后台继续更新。
   改版时把 VERSION 改一下，旧缓存会在激活时清掉。 */
var VERSION = "huafeng-speed-v9";
var CACHE = VERSION;
var TIMEOUT = 1500;
var PAGES = ["./", "./ai", "./notes", "./api", "./risk", "./road", "./legal", "/404.html"];
var ASSETS = ["/assets/base.css", "/assets/site.js", "/favicon.svg"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    var all = PAGES.concat(ASSETS);
    return Promise.all(all.map(function (u) {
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

/* 同一页面的不同写法归到一把钥匙，避免 / 和 /index.html 各存一份 */
function key(url) {
  var u = new URL(url);
  u.search = "";
  u.hash = "";
  if (u.pathname === "/index.html") u.pathname = "/";
  if (u.pathname === "/ai.html") u.pathname = "/ai";
  if (u.pathname === "/legal.html") u.pathname = "/legal";
  if (u.pathname === "/notes.html") u.pathname = "/notes";
  if (u.pathname === "/api.html") u.pathname = "/api";
  if (u.pathname === "/risk.html") u.pathname = "/risk";
  if (u.pathname === "/road.html") u.pathname = "/road";
  return u.href;
}

function save(url, res) {
  return res.clone().blob().then(function (b) {
    var h = new Headers(res.headers);
    return caches.open(CACHE).then(function (c) {
      return c.put(key(url), new Response(b, { status: 200, headers: h }));
    });
  }).catch(function () {});
}

function fetchFresh(url) {
  return fetch(url, { cache: "no-cache" }).then(function (res) {
    if (res && res.ok && res.type === "basic") save(url, res);
    return res;
  });
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  if (new URL(req.url).origin !== location.origin) return;
  if (req.headers.get("range")) return;

  var url = key(req.url);

  /* 页面本身（HTML）：永远先要网络的新版，改版立刻生效；
     只有彻底断网、连不上时才退回缓存，绝不拿旧页面冒充新版。 */
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.ok && res.type === "basic") save(url, res.clone());
        return res;
      }).catch(function () {
        return caches.open(CACHE).then(function (c) {
          return c.match(url, { ignoreVary: true });
        }).then(function (hit) {
          return hit || fetch(req);
        });
      })
    );
    return;
  }

  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(url, { ignoreVary: true }).then(function (hit) {
      /* 无论走不走缓存，网络请求都让它跑完，顺手存下新内容 */
      var net = fetchFresh(url).then(function (res) {
        if (res && res.redirected) {
          try { return Response.redirect(res.url, 302); } catch (err) {}
        }
        return res;
      }).catch(function () { return null; });

      if (!hit) return net.then(function (res) { return res || fetch(req); });

      /* 有缓存：给网络 TIMEOUT 毫秒，超时就先出缓存，后台那份继续更新 */
      var timeout = new Promise(function (resolve) {
        setTimeout(function () { resolve(hit); }, TIMEOUT);
      });
      return Promise.race([net.then(function (res) { return res || hit; }), timeout]);
    });
  }));
});
