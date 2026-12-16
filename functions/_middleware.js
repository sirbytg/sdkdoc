/* 页面访问记录：只统计 HTML 导航，跳过 /api、静态资源、后台页面 */
let ready = false;

export async function onRequest(context) {
  const { request, env, next } = context;

  if (env.DB && request.method === "GET") {
    const url = new URL(request.url);
    const p = url.pathname;
    const isPage = !p.startsWith("/api") &&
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
