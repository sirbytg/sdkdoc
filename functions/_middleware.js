/* 后台与 API 保护层：自建安全门（账号密码存 Pages 密钥，不写前端）。
   不再使用浏览器原生 Basic Auth 弹窗 —— 浏览器会缓存凭据，退出后仍会自动带上，
   导致“取消弹窗也能继续访问”。现在改为：
   - 受保护页面/API 只认 HttpOnly 的 g_admin 门禁 Cookie（值 = D1 里的 gate_gen）
   - 没有门禁：页面 302 跳 /login，API 返回 401 JSON
   - /login 与 /api/gate 公开，用于输入门禁账号密码换取 g_admin
   - 退出登录时递增 gate_gen 并清 Cookie，旧门禁立刻失效，必须重新验证 */
let ready = false;
let gateReady = false;

const PROTECTED_EXACT = [
  "/admin", "/admin.html",
  "/account", "/account.html"
];
const BLOCKED_EXACT = ["/register", "/register.html"];
const PUBLIC_PAGES = ["/login", "/login.html"];
const PUBLIC_API = ["/api/gate"];

function isProtectedPath(pathname) {
  if (BLOCKED_EXACT.includes(pathname)) return false;
  if (PUBLIC_PAGES.includes(pathname)) return false;
  if (PUBLIC_API.includes(pathname)) return false;
  return PROTECTED_EXACT.includes(pathname) || pathname === "/api" || pathname.startsWith("/api/");
}

function cookieGet(request, name) {
  const raw = request.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

function gateCookie(gen, maxAge) {
  return `g_admin=${encodeURIComponent(gen)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

async function gateGeneration(env) {
  const d = env.DB;
  if (!d) return "1";
  try {
    if (!gateReady) {
      await d.prepare(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)`).run();
      gateReady = true;
    }
    let row = await d.prepare(`SELECT value FROM settings WHERE key='gate_gen'`).first();
    if (!row) {
      await d.prepare(`INSERT OR IGNORE INTO settings(key,value) VALUES('gate_gen','1')`).run();
      row = await d.prepare(`SELECT value FROM settings WHERE key='gate_gen'`).first();
    }
    return String((row && row.value) || "1");
  } catch (e) {
    return "1";
  }
}

function needGateResponse(p, url) {
  if (p === "/api" || p.startsWith("/api/")) {
    return new Response(JSON.stringify({ error: "需要重新验证身份", gate: true }), {
      status: 401,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
    });
  }
  const next = url.pathname + (url.search || "");
  const target = "/login" + (next && next !== "/login" ? "?next=" + encodeURIComponent(next) : "");
  return new Response(null, {
    status: 302,
    headers: { location: target, "cache-control": "no-store" }
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const p = url.pathname;

  if (BLOCKED_EXACT.includes(p)) {
    return new Response("注册已关闭", {
      status: 403,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
    });
  }

  if (isProtectedPath(p)) {
    const expectedUser = env.BASIC_AUTH_USER || "";
    const expectedPass = env.BASIC_AUTH_PASS || "";
    if (!expectedUser || !expectedPass) {
      return new Response("后台保护未配置", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" }
      });
    }
    const gen = await gateGeneration(env);
    if (cookieGet(request, "g_admin") !== gen) return needGateResponse(p, url);
  }

  if (env.DB && request.method === "GET") {
    /* 访问统计：只记录公开 HTML 导航，跳过 API、静态资源和后台页面 */
    const ua0 = request.headers.get("user-agent") || "";
    const isBot = /bot|crawl|spider|scan|curl|wget|python|go-http|java\/|okhttp|headless|zgrab|masscan|nmap|nikto|nuclei|aiohttp|libwww/i.test(ua0);
    const probe = /\.(php|asp|aspx|jsp|cgi|env|ini|sql|bak|log|yml|yaml|git|svn|DS_Store)$/i.test(p) ||
      /\/\.(git|svn|env|aws|htaccess|ds_store)/i.test(p) ||
      /\/(vendor|wp-admin|wp-login|wp-content|phpmyadmin|adminer|backup|backups|cgi-bin)\//i.test(p);

    const isPage = !isBot && !probe && !p.startsWith("/api") &&
      !p.startsWith("/admin") && !p.startsWith("/login") && !p.startsWith("/register") &&
      !p.startsWith("/account") && !p.startsWith("/functions") &&
      !/\.(png|jpg|jpeg|svg|ico|css|js|json|xml|txt|webp|woff2?)$/.test(p) &&
      (request.headers.get("accept") || "").includes("text/html");

    if (isPage) {
      const ip = request.headers.get("CF-Connecting-IP") || request.headers.get("x-forwarded-for") || "";
      const cf = request.cf || {};
      const db = env.DB;
      context.waitUntil((async () => {
        try {
          if (!ready) {
            await db.prepare(`CREATE TABLE IF NOT EXISTS visits(
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              ts INTEGER NOT NULL, path TEXT, ip TEXT, country TEXT, city TEXT, ua TEXT, referer TEXT)`).run();
            await db.prepare(`CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts)`).run();
            ready = true;
          }
          await db.prepare(
            `INSERT INTO visits(ts,path,ip,country,city,ua,referer) VALUES(?1,?2,?3,?4,?5,?6,?7)`
          ).bind(
            Date.now(),
            p.slice(0, 120),
            ip,
            (cf.country || "").slice(0, 8),
            (cf.city || "").slice(0, 40),
            (request.headers.get("user-agent") || "").slice(0, 200),
            (request.headers.get("referer") || "").slice(0, 200)
          ).run();
        } catch (e) {}
      })());
    }
  }

  return next();
}
