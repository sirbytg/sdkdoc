
/* 画风 · 站点公共脚本（2026-12-15 提取为外链文件）
   改这里，新页面自动同步；不再需要在每页内联一份。 */
(function () {
  "use strict";

  var root = document.documentElement;
  var KEY = "huafeng-theme-v2";
  var meta = document.querySelector('meta[name="theme-color"]');

  /* ---------- 深浅色（首屏主题已在 <head> 里先设好，这里只管同步和切换） ---------- */
  function applyTheme(t) {
    root.setAttribute("data-theme", t);
    if (meta) meta.setAttribute("content", t === "dark" ? "#000000" : "#f6f8fc");
    try { localStorage.setItem(KEY, t); } catch (e) {}
  }
  applyTheme(root.getAttribute("data-theme") === "dark" ? "dark" : "light");

  var btn = document.getElementById("themeBtn");
  if (btn) {
    btn.addEventListener("click", function () {
      applyTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark");
    });
  }

  /* ---------- 顶栏描边 + 导航高亮（合并成一次滚动，每帧只算一遍） ---------- */
  var top = document.querySelector(".top");
  var navLinks = [].slice.call(document.querySelectorAll(".links a"));
  var targets = navLinks.map(function (a) {
    var href = a.getAttribute("href") || "";
    if (href.charAt(0) !== "#") return null;   // 跨页链接不参与高亮
    try { return document.querySelector(href); } catch (e) { return null; }
  });
  var ticking = false;

  function paint() {
    ticking = false;
    var y = window.scrollY;
    if (top) top.classList.toggle("scrolled", y > 8);
    var idx = -1, i;
    for (i = 0; i < targets.length; i++) {
      if (targets[i] && targets[i].offsetTop <= y + 100) idx = i;
    }
    for (i = 0; i < navLinks.length; i++) navLinks[i].classList.toggle("on", i === idx);
  }
  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(paint);
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  paint();

  /* ---------- 滚动淡入 ---------- */
  var items = [].slice.call(document.querySelectorAll(".reveal"));
  var born = Date.now();
  if (!("IntersectionObserver" in window)) {
    items.forEach(function (el) { el.classList.add("in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          if (Date.now() - born < 1000) e.target.classList.add("pre");   // 刚加载就露出来的（如恢复滚动位置）不播淡入
          io.unobserve(e.target);
        }
      });
    }, { threshold: 0, rootMargin: "0px 0px -80px 0px" });   // 不按比例算，再高的区块也能触发
    items.forEach(function (el) { io.observe(el); });
    // 一加载就在视口里的（比如刷新后恢复了滚动位置）直接显示，不播淡入，免得先空白一下
    function sweep() {
      items = items.filter(function (el) {
        if (el.getBoundingClientRect().top < window.innerHeight) {
          el.classList.add("in", "pre");
          io.unobserve(el);
          return false;
        }
        return true;
      });
    }
    sweep();
    window.addEventListener("load", sweep);
  }

  /* ---------- 兜底：动画没触发也要显示，绝不留白 ---------- */
  setTimeout(function () {
    [].slice.call(document.querySelectorAll(".reveal:not(.in)")).forEach(function (el) {
      el.classList.add("in", "pre");
    });
  }, 2500);

  /* ---------- 提示条（可点击的才接收鼠标事件） ---------- */
  var toast = document.getElementById("toast");
  var toastTimer = null;
  var toastFn = null;

  function hideToast() {
    if (toast) toast.classList.remove("show", "act");
    toastFn = null;
  }
  function showToast(msg, fn) {
    if (!toast) return;
    toast.textContent = msg;
    toastFn = fn || null;
    toast.classList.add("show");
    toast.classList.toggle("act", !!toastFn);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, toastFn ? 8000 : 1800);
  }
  if (toast) {
    toast.addEventListener("click", function () {
      var fn = toastFn;
      hideToast();
      if (fn) fn();
    });
  }

  /* ---------- 离线缓存：有缓存先直出，后台比对，内容变了就提示刷新 ---------- */
  if ("serviceWorker" in navigator && window.isSecureContext) {   // https 或本地 localhost
    window.addEventListener("load", function () {
      // 向 SW 报到：本次加载期间如果后台发现这页有更新，让它补发一次提示
      var since = performance.timeOrigin || (Date.now() - performance.now());
      var hello = function () {
        if (navigator.serviceWorker.controller) {
          navigator.serviceWorker.controller.postMessage({ type: "hf-hello", path: location.pathname, since: since });
        }
      };
      navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(hello, function () {}).catch(function () {});
    });
    navigator.serviceWorker.addEventListener("message", function (e) {
      if (e.data && e.data.type === "hf-updated") {
        showToast("内容有更新，点这里刷新", function () { location.reload(); });
      }
    });
  }
})();
