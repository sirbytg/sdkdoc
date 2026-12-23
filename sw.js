/* 戒色网站 · 访问加速（网络优先 + 超时兜底）
   网络正常时永远拿最新版；网络慢或卡住时，不等了，直接用本机缓存秒开。
   - 首访必须联网，慢在跨境往返，这不是缓存能解决的。
   - 二次访问：1500ms 内拿到新页面就用新的；拿不到就返回缓存，后台继续更新。
   改版时把 VERSION 改一下，旧缓存会在激活时清掉。 */
var VERSION = "jiese-v50-nointrohead";
var CACHE = VERSION;
var TIMEOUT = 1500;
var NAV_TIMEOUT = 1200;
var PAGES = ["/404.html"];
var ASSETS = ["/favicon.svg", "/assets/qr.png"];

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
  }).then(function () { return self.clients.claim(); })
    .then(function () {
      /* 新版本装上后，把还开着旧页面的标签页自动刷一次，避免用户一直看到改版前的内容 */
      return self.clients.matchAll({ type: "window", includeUncontrolled: true });
    }).then(function (list) {
      (list || []).forEach(function (c) {
        if (!c.url || c.url.indexOf("?") !== -1 || !c.navigate) return;
        try { var pr = c.navigate(c.url); if (pr && pr.catch) pr.catch(function () {}); } catch (err) {}
      });
    }));
});

/* 同一页面的不同写法归到一把钥匙，避免 / 和 /index.html 各存一份 */
function key(url) {
  var u = new URL(url);
  u.search = "";
  u.hash = "";
  if (u.pathname === "/index.html") u.pathname = "/";
  if (u.pathname === "/ai.html") u.pathname = "/ai";
  if (u.pathname === "/notes.html") u.pathname = "/notes";
  if (u.pathname === "/api.html") u.pathname = "/api";
  if (u.pathname === "/risk.html") u.pathname = "/risk";
  if (u.pathname === "/road.html") u.pathname = "/road";
  if (u.pathname === "/s11.html") u.pathname = "/s11";
  if (/^\/s\d+\.html$/.test(u.pathname)) u.pathname = u.pathname.slice(0, -5);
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

function isProtectedPath(pathname) {
  return ["/admin", "/admin.html", "/login", "/login.html", "/account", "/account.html", "/register", "/register.html"].indexOf(pathname) > -1 ||
    pathname === "/api" || pathname.indexOf("/api/") === 0;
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
  var reqUrl = new URL(req.url);
  if (reqUrl.origin !== location.origin) return;
  if (req.headers.get("range")) return;
  /* 后台、登录、账号和 API 不走 Service Worker 缓存，保证 Basic Auth 质询和 401 能直达浏览器 */
  if (isProtectedPath(reqUrl.pathname)) return;
  /* 资料下载（PDF 等大文件）不接管，交给浏览器原生预览/下载 */
  if (reqUrl.pathname.indexOf("/files/") === 0) return;

  var url = key(req.url);

  /* 带查询串的访问（比如二维码里的 ?v=2）一律不走缓存，直接拿线上最新版 */
  if (new URL(req.url).search) return;

  /* 页面本身（HTML）：有缓存时最多等 NAV_TIMEOUT；
     等不到就先出缓存页（后台继续拿新版），避免点链接像卡死。
     没有缓存只能等网络，等不到就重试一次。 */
  if (req.mode === "navigate") {
    e.respondWith(caches.open(CACHE).then(function (c) {
      return c.match(url, { ignoreVary: true }).then(function (hit) {
        var net = fetch(req).then(function (res) {
          if (res && res.ok && res.type === "basic") save(url, res.clone());
          return res;
        });
        /* 没有缓存：只能等网络 */
        if (!hit) return net.catch(function () { return fetch(req); });
        /* 有缓存：给网络 NAV_TIMEOUT 毫秒，超时先出缓存页，后台继续拿新版 */
        var wait = new Promise(function (resolve) {
          setTimeout(function () { resolve(hit); }, NAV_TIMEOUT);
        });
        return Promise.race([net, wait]).catch(function () { return hit; });
      });
    }));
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
