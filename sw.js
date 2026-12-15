/* 画风 · 站点缓存（缓存优先 + 后台更新）
   策略：打开页面时先把手机里存的那份直接给出去（秒开，断网也能看），
        同时后台向服务器问一句有没有更新；内容变了就换进缓存，并通知页面
        （页面刚打开就发现更新会自动刷新，已经在看了就只弹提示，点了才刷新）。
   修改页面内容不用动 VERSION，后台比对会自动同步；
   只有这份文件的缓存结构变了才需要升 VERSION（会连带清掉旧缓存）。 */
var VERSION = "huafeng-2026-12-15-11";
var CACHE = VERSION;
var SHELL = ["./", "./notes"];
var noted = {};            // 页面路径 → 后台发现更新的时间，供晚到的页面补领提示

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

/* ---------- 小工具 ---------- */
function norm(path) {                 // "/"、"/index.html"、"./notes.html" 归成同一种写法
  path = String(path || "").split("?")[0].split("#")[0];
  if (/\.html$/.test(path)) path = path.slice(0, -5);
  if (path === "/index") path = "/";
  return path === "/" ? "" : path;
}
function alt(url) {                   // 带不带 .html 两种地址共用一份缓存
  if (!/\.html$/.test(url.pathname)) return null;
  var u = new URL(url.href);
  u.pathname = norm(url.pathname) || "/";
  u.search = "";
  return u.href;
}
function lookup(req) {
  return caches.match(req, { ignoreVary: true, ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    var other = alt(new URL(req.url));
    return other ? caches.match(other, { ignoreVary: true }) : undefined;
  });
}
function cleanKey(req) {              // 存的时候去掉 ?v=2 这类尾巴，免得同一页存出一堆
  var u = new URL(req.url); u.search = ""; u.hash = "";
  return new Request(u.href, { method: "GET" });
}
function save(req, res) {             // 以请求地址和跳转后的规范地址各存一份
  var copy = res.clone();
  var finalUrl = res.url && res.url !== req.url ? res.url : null;
  return caches.open(CACHE).then(function (c) {
    var p = c.put(cleanKey(req), copy);
    if (finalUrl) p = p.then(function () { return c.put(new Request(finalUrl, { method: "GET" }), res.clone()); });
    return p.catch(function () {});
  });
}
function isPage(req, res) {
  return req.destination === "document" || /text\/html/i.test(res.headers.get("content-type") || "");
}
function tell(path) {
  var at = Date.now();
  noted[norm(path)] = at;
  return self.clients.matchAll({ type: "window" }).then(function (list) {
    list.forEach(function (cl) { cl.postMessage({ type: "hf-updated", path: path, at: at }); });
  }).catch(function () {});
}
function networkFirst(req) {
  return fetch(req).then(function (res) {
    if (res && res.ok && res.type === "basic") save(req, res);
    if (res && res.redirected) {
      // 跟着 308 拿回来的响应不能直接交给页面导航，交回一个跳转让浏览器自己走一步
      try { return Response.redirect(res.url, 302); } catch (err) {}
    }
    return res;
  }).catch(function () {
    return caches.match("./", { ignoreVary: true }).then(function (m) {
      return m || new Response("现在是离线状态，这一页还没有存到手机里。", {
        status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    });
  });
}
function refresh(req) {               // 后台问更新：没变就不动，变了才换缓存并通知页面
  return fetch(req, { cache: "no-cache" }).then(function (res) {
    if (!res || res.status !== 200 || res.type !== "basic") return;   // 304 = 没变
    return lookup(req).then(function (old) {
      return Promise.all([res.clone().text(), old ? old.text() : ""]);
    }).then(function (t) {
      if (t[0] === t[1]) return;
      return save(req, res).then(function () {
        return tell(new URL(res.url || req.url).pathname);
      });
    });
  }).catch(function () {});
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  var url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname === "/sw.js") return;
  e.respondWith(lookup(req).then(function (hit) {
    if (hit) {
      var other = alt(new URL(req.url));
      if (other) { try { return Response.redirect(other, 308); } catch (err) {} }   // 带 .html 的旧写法：照服务器的规矩转到规范地址
      if (isPage(req, hit)) e.waitUntil(refresh(req));   // 先给缓存的，后台再问一句
      return hit;
    }
    return networkFirst(req);
  }));
});

/* ---------- 页面报到：加载期间如果后台已经发现这页有更新，补发一次提示 ---------- */
self.addEventListener("message", function (e) {
  var d = e.data || {};
  if (d.type !== "hf-hello" || !e.source) return;
  var path = new URL(d.path, self.location.origin).pathname;
  var at = noted[norm(path)];
  if (at && d.since && at > d.since) e.source.postMessage({ type: "hf-updated", path: path, at: at });
});
