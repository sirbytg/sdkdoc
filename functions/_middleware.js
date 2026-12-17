/* 后台与 API 保护层：HTTP Basic Auth（账号密码存 Pages 密钥，不写前端）。
   未配置 BASIC_AUTH_USER / BASIC_AUTH_PASS 时返回 503，避免裸奔。 */
let ready = false;

function isProtectedPath(pathname) {
  const exact = [
    "/admin", "/admin.html",
    "/login", "/login.html",
    "/account", "/account.html",
    "/register", "/register.html"
  ];
  return exact.includes(pathname) || pathname === "/api" || pathname.startsWith("/api/");
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const p = url.pathname;

  if (isProtectedPath(p)) {
    const expectedUser = env.BASIC_AUTH_USER || "";
    const expectedPass = env.BASIC_AUTH_PASS || "";
    if (!expectedUser || !expectedPass) {
      return new Response("Basic Auth is not configured", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8" }
      });
    }

    let authed = false;
    const header = request.headers.get("authorization") || "";
    const m = header.match(/^Basic\s+(.+)$/i);
    if (m) {
      try {
        const decoded = atob(m[1]);
        const idx = decoded.indexOf(":");
        const u = decoded.slice(0, idx);
        const pw = decoded.slice(idx + 1);
        authed = u === expectedUser && pw === expectedPass;
      } catch (e) {}
    }

    if (!authed) {
      return new Response("Unauthorized", {
        status: 401,
        headers: {
          "WWW-Authenticate": 'Basic realm="admin", charset="UTF-8"',
          "content-type": "text/plain; charset=utf-8"
        }
      });
    }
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
