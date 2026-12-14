/* ===========================================================
   画风 · 个人主页  交互
   =========================================================== */
(function () {
  "use strict";

  var root = document.documentElement;
  var KEY = "huafeng-theme";

  /* ---------- 深浅色 ---------- */
  function applyTheme(t) {
    root.setAttribute("data-theme", t);
    try { localStorage.setItem(KEY, t); } catch (e) {}
  }

  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  if (saved === "dark" || saved === "light") {
    applyTheme(saved);
  } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    applyTheme("dark");
  } else {
    applyTheme("light");
  }

  var btn = document.getElementById("themeBtn");
  if (btn) {
    btn.addEventListener("click", function () {
      applyTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark");
    });
  }

  /* ---------- 顶栏描边 ---------- */
  var top = document.querySelector(".top");
  function onScroll() {
    if (!top) return;
    if (window.scrollY > 8) top.classList.add("scrolled");
    else top.classList.remove("scrolled");
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  /* ---------- 滚动淡入 ---------- */
  var items = Array.prototype.slice.call(document.querySelectorAll(".reveal"));
  if (!("IntersectionObserver" in window)) {
    items.forEach(function (el) { el.classList.add("in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -40px 0px" });
    items.forEach(function (el) { io.observe(el); });
  }

  /* ---------- 导航高亮 ---------- */
  var navLinks = Array.prototype.slice.call(document.querySelectorAll(".links a"));
  var targets = navLinks.map(function (a) {
    var href = a.getAttribute("href") || "";
    if (href.charAt(0) !== "#") return null;   // 外链/跨页链接不参与高亮
    try { return document.querySelector(href); } catch (e) { return null; }
  });

  function highlight() {
    var y = window.scrollY + 100;
    var idx = -1;
    for (var i = 0; i < targets.length; i++) {
      if (targets[i] && targets[i].offsetTop <= y) idx = i;
    }
    navLinks.forEach(function (a, i) {
      a.classList.toggle("on", i === idx);
    });
  }
  window.addEventListener("scroll", highlight, { passive: true });
  highlight();

  /* ---------- 复制邮箱 ---------- */
  var copyBtn = document.getElementById("copyBtn");
  var toast = document.getElementById("toast");
  var mail = document.querySelector(".mail");
  var toastTimer = null;

  function showToast(msg) {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove("show"); }, 1800);
  }

  if (copyBtn && mail) {
    copyBtn.addEventListener("click", function () {
      var text = (mail.textContent || "").trim();
      var done = function () { showToast("邮箱已复制"); };
      var fail = function () {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); done(); }
        catch (e) { showToast("复制失败，手动选一下吧"); }
        document.body.removeChild(ta);
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fail);
      } else {
        fail();
      }
    });
  }

  /* ---------- 离线缓存：二次访问直出 ---------- */
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js").catch(function () {});
    });
  }
})();
