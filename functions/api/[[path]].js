/* 戒色网站 · 账号 / 内容 / 统计 API
   Cloudflare Pages Functions + D1
   绑定：D1 变量名 DB；可选变量 GITHUB_TOKEN、GITHUB_REPO（默认 sirbytg/sdkdoc）

   路由（全部以 /api 开头）：
   POST   /api/register            注册（首个账号自动成为管理员，其余为只读）
   POST   /api/login               登录
   POST   /api/logout              退出
   GET    /api/me                  当前账号
   POST   /api/me/password         改自己的密码
   GET    /api/admin/users         用户列表
   POST   /api/admin/users         添加用户
   DELETE /api/admin/users/:id     删除用户
   POST   /api/admin/users/:id/reset   重置密码（返回临时密码）
   GET    /api/admin/stats?days=7  访问统计
   GET    /api/admin/visits?limit=100  访客明细（含 IP）
   POST   /api/admin/content       新增/更新内容（{slug,title,text}；纯数字=某一季，字母=普通文章）
   DELETE /api/admin/content/:slug 删除内容
*/

const COOKIE = "sid";
const SESSION_DAYS = 30;
const PBKDF2_ITER = 100000; // Workers 运行时上限 100000

/* ---------- 工具 ---------- */
const enc = new TextEncoder();

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
const bad = (msg, status = 400) => json({ error: msg }, status);

function cookieGet(req, name) {
  const raw = req.headers.get("cookie") || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/* 退出登录：递增门禁代数，使已发出的 g_admin 门禁 Cookie 立刻失效，必须重新验证 */
async function bumpGateGeneration(d) {
  await d.prepare(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)`).run();
  await d.prepare(`INSERT OR IGNORE INTO settings(key,value) VALUES('gate_gen','1')`).run();
  await d.prepare(`UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key='gate_gen'`).run();
  const row = await d.prepare(`SELECT value FROM settings WHERE key='gate_gen'`).first();
  return String((row && row.value) || "1");
}

/* 读取当前门禁代数（与 _middleware.js 保持一致） */
async function readGateGeneration(d) {
  await d.prepare(`CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)`).run();
  await d.prepare(`INSERT OR IGNORE INTO settings(key,value) VALUES('gate_gen','1')`).run();
  const row = await d.prepare(`SELECT value FROM settings WHERE key='gate_gen'`).first();
  return String((row && row.value) || "1");
}

function gateCookie(gen, maxAge) {
  return `g_admin=${encodeURIComponent(gen)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

/* 定长时间比较，避免按字符提前返回 */
function safeEqual(a, b) {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

function clientIP(req) {
  return req.headers.get("CF-Connecting-IP") || req.headers.get("x-forwarded-for") || "";
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function randHex(n = 24) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(salt), iterations: PBKDF2_ITER, hash: "SHA-256" },
    key,
    256
  );
  return hex(bits);
}

function b64(str) {
  const bytes = enc.encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/* ---------- 建表（首次访问自动完成，不需要手动跑 SQL） ---------- */
let schemaReady = false;
async function db(env) {
  const d = env.DB;
  if (!d) throw new Error("没有绑定 D1 数据库（变量名应为 DB）");
  if (!schemaReady) {
    await d.batch([
      d.prepare(`CREATE TABLE IF NOT EXISTS users(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        pass_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'viewer',
        created_at INTEGER NOT NULL,
        last_login INTEGER,
        last_ip TEXT)`),
      d.prepare(`CREATE TABLE IF NOT EXISTS sessions(
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT, ua TEXT)`),
      d.prepare(`CREATE TABLE IF NOT EXISTS visits(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        path TEXT, ip TEXT, country TEXT, city TEXT, ua TEXT, referer TEXT)`),
      d.prepare(`CREATE TABLE IF NOT EXISTS audit(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL, user_id INTEGER, action TEXT, detail TEXT, ip TEXT)`),
      d.prepare(`CREATE INDEX IF NOT EXISTS idx_visits_ts ON visits(ts)`),
      d.prepare(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`),
    ]);
    schemaReady = true;
  }
  return d;
}

async function currentUser(req, d) {
  const t = cookieGet(req, COOKIE);
  if (!t) return null;
  const row = await d
    .prepare(`SELECT u.id, u.username, u.role, u.created_at, u.last_login, s.token, s.expires_at
              FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?1`)
    .bind(t)
    .first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await d.prepare(`DELETE FROM sessions WHERE token = ?1`).bind(t).run();
    return null;
  }
  return row;
}

async function audit(d, user, action, detail, ip) {
  try {
    await d.prepare(`INSERT INTO audit(ts,user_id,action,detail,ip) VALUES(?1,?2,?3,?4,?5)`)
      .bind(Date.now(), user ? user.id : null, action, String(detail || "").slice(0, 500), ip || "").run();
  } catch (e) {}
}

/* ---------- 内容：通过 GitHub API 写文件 ---------- */
async function ghFile(env, path) {
  const repo = env.GITHUB_REPO || "sirbytg/sdkdoc";
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=main`, {
    headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "jiese-admin" },
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("读取仓库失败：" + r.status);
  const j = await r.json();
  return { text: new TextDecoder().decode(Uint8Array.from(atob(j.content.replace(/\s/g, "")), (c) => c.charCodeAt(0))), sha: j.sha };
}

async function ghPut(env, path, text, message, sha) {
  const repo = env.GITHUB_REPO || "sirbytg/sdkdoc";
  const body = { message, content: b64(text), branch: "main" };
  if (sha) body.sha = sha;
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "jiese-admin",
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let m = "";
    try { m = (await r.json()).message; } catch (e) {}
    throw new Error(`写入 ${path} 失败：${r.status} ${m}`);
  }
  return r.json();
}

const DIG = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
function cn(n) {
  if (n <= 10) return "第" + (n === 10 ? "十" : DIG[n]) + "季";
  if (n < 20) return "第十" + DIG[n % 10] + "季";
  if (n < 100) return "第" + DIG[Math.floor(n / 10)] + "十" + (n % 10 ? DIG[n % 10] : "") + "季";
  const h = Math.floor(n / 100), r = n % 100;
  if (r === 0) return "第" + DIG[h] + "百季";
  if (r < 10) return "第" + DIG[h] + "百零" + DIG[r] + "季";
  if (r < 20) return "第" + DIG[h] + "百一十" + (r % 10 ? DIG[r % 10] : "") + "季";
  return "第" + DIG[h] + "百" + DIG[Math.floor(r / 10)] + "十" + (r % 10 ? DIG[r % 10] : "") + "季";
}

function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* 纯文本 -> 正文 HTML：空行分段，## 小标题，- 列表 */
function renderBody(text) {
  const out = [];
  let p = [];
  let list = [];
  const flushP = () => { if (p.length) { out.push(["p", p.join("")]); p = []; } };
  const flushL = () => {
    if (list.length >= 2) out.push(["ul", list.slice()]);
    else list.forEach((x) => out.push(["p", x]));
    list = [];
  };
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) { flushL(); flushP(); continue; }
    if (/^##\s+/.test(line)) { flushL(); flushP(); out.push(["h3", line.replace(/^##\s+/, "").trim()]); continue; }
    if (/^-\s+/.test(line)) { flushP(); list.push(line.replace(/^-\s+/, "").trim()); continue; }
    flushL(); p.push(line.trim());
  }
  flushL(); flushP();
  return out.map((it) => {
    if (it[0] === "h3") return "    <h3>" + esc(it[1]) + "</h3>";
    if (it[0] === "p") return "    <p>" + esc(it[1]) + "</p>";
    return '    <ul class="facts">\n' + it[1].map((li) => "      <li>" + esc(li) + "</li>").join("\n") + "\n    </ul>";
  }).join("\n\n");
}

function buildPage(slug, title, text, shell) {
  const isSeason = /^\d+$/.test(slug);
  const eyebrow = isSeason ? `《戒为良药》· ${cn(parseInt(slug, 10))}` : "戒色网站 · 文章";
  const pageTitle = isSeason ? `第${slug}季：${esc(title)} · 戒色网站` : `${esc(title)} · 戒色网站`;
  const desc = isSeason
    ? `《戒为良药》第${slug}季全文：${esc(title)}。作者飞翔。`
    : `${esc(title)}。戒色网站。`;
  const head = shell.split("<main>")[0]
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${pageTitle}</title>`)
    .replace(/<meta name="description" content="[\s\S]*?">/, `<meta name="description" content="${desc}">`);
  const tail = shell.split("</main>")[1] || "";
  const n = parseInt(slug, 10);
  const prev = (isSeason && n > 1) ? `      <a class="btn line" href="/s${n - 1}">上一季</a>\n` : "";
  const next = isSeason ? `      <a class="btn line" href="/s${n + 1}">下一季</a>\n` : "";
  const meta = isSeason ? `    <div class="meta">\n      <span>作者 <b>飞翔</b></span>\n    </div>\n` : "";
  const art = `<article class="card">
    <p class="eyebrow">${eyebrow}</p>
    <h1>${esc(title)}</h1>
${meta}    <div class="rule"></div>

${renderBody(text)}

    <div class="ends">
      <a class="btn" href="/">回到目录</a>
${prev}${next}    </div>
    <p class="tip">本文著作权归原作者「飞翔」及原发布方所有，本站仅作非商业性分享，并已注明出处。如权利人认为不合适，可要求下架，本站将在核实后 48 小时内删除。</p>
  </article>`;
  return head + "<main>\n  " + art + "\n</main>" + tail;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
function fileOf(slug) {
  return /^\d+$/.test(slug) ? `s${slug}.html` : `${slug}.html`;
}
function hrefOf(slug) {
  return /^\d+$/.test(slug) ? `/s${slug}` : `/${slug}`;
}

async function syncIndex(env, slug, title) {
  const isSeason = /^\d+$/.test(slug);
  const idx = await ghFile(env, "index.html");
  if (!idx) return;
  let html = idx.text;
  const href = hrefOf(slug);
  const label = isSeason ? `第${slug}季：${title}` : title;
  const linkRe = new RegExp(`<a class="in" href="${href.replace(/\//g, "\\/")}">[^<]*</a>`);
  const item = `<li><a class="in" href="${href}">${esc(label)}</a></li>`;

  if (linkRe.test(html)) {
    html = html.replace(linkRe, `<a class="in" href="${href}">${esc(label)}</a>`);
  } else if (isSeason) {
    const mark = html.lastIndexOf("</ul>");
    if (mark > -1) html = html.slice(0, mark) + "  " + item + "\n      " + html.slice(mark);
  } else {
    /* 普通文章统一收进「更多文章」分组 */
    const gx = html.indexOf('id="gx"');
    if (gx > -1) {
      const ulEnd = html.indexOf("</ul>", gx);
      if (ulEnd > -1) html = html.slice(0, ulEnd) + "  " + item + "\n      " + html.slice(ulEnd);
    } else {
      const gridEnd = html.lastIndexOf("</section>");
      const block = `\n    <section class="block" id="gx">\n      <h2>更多文章</h2>\n      <ul class="list">\n        ${item}\n      </ul>\n    </section>`;
      if (gridEnd > -1) html = html.slice(0, gridEnd + 10) + block + html.slice(gridEnd + 10);
    }
  }
  if (html !== idx.text) await ghPut(env, "index.html", html, `同步目录：${label}`, idx.sha);
}

async function saveContent(env, slug, title, text) {
  if (!env.GITHUB_TOKEN) throw new Error("后台还没有配置 GITHUB_TOKEN，无法写入内容");
  /* 标题里自带「第N季：」时去掉，避免目录里出现两遍 */
  if (/^\d+$/.test(slug)) title = title.replace(new RegExp("^第\\s*" + slug + "\\s*季\\s*[：:]\\s*"), "").trim();
  const tpl = await ghFile(env, "s1.html");
  if (!tpl) throw new Error("找不到页面模板 s1.html");
  const file = fileOf(slug);
  const existing = await ghFile(env, file);
  const page = buildPage(slug, title, text, existing ? existing.text : tpl.text);
  await ghPut(env, file, page, `发布 ${title}`, existing ? existing.sha : null);
  await syncIndex(env, slug, title);
  return hrefOf(slug);
}

async function deleteContent(env, slug) {
  if (!env.GITHUB_TOKEN) throw new Error("后台还没有配置 GITHUB_TOKEN，无法删除内容");
  const file = fileOf(slug);
  const f = await ghFile(env, file);
  if (!f) throw new Error("这个页面不存在");
  const repo = env.GITHUB_REPO || "sirbytg/sdkdoc";
  const r = await fetch(`https://api.github.com/repos/${repo}/contents/${file}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "jiese-admin",
    },
    body: JSON.stringify({ message: `删除 ${slug}`, sha: f.sha, branch: "main" }),
  });
  if (!r.ok) throw new Error("删除失败：" + r.status);

  const idx = await ghFile(env, "index.html");
  if (idx) {
    const href = hrefOf(slug).replace(/\//g, "\\/");
    const re = new RegExp(`\\s*<li[^>]*>\\s*<a class="in" href="${href}">[^<]*</a>\\s*</li>`, "g");
    let html = idx.text.replace(re, "");
    /* 「更多文章」分组删空后整块去掉，免得首页留个空标题 */
    const gx = html.indexOf('id="gx"');
    if (gx > -1) {
      const secStart = html.lastIndexOf("<section", gx);
      const secEnd = html.indexOf("</section>", gx);
      if (secStart > -1 && secEnd > -1) {
        const block = html.slice(secStart, secEnd + 10);
        if (block.indexOf("<li") === -1) {
          html = html.replace(new RegExp("\\n[ \\t]*" + block.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*"), "\n    ");
        }
      }
    }
    if (html !== idx.text) await ghPut(env, "index.html", html, `目录移除：${slug}`, idx.sha);
  }
  return true;
}


/* ---------- 主路由 ---------- */
export async function onRequest(context) {
  const { request, env, params } = context;
  const url = new URL(request.url);
  const seg = (Array.isArray(params.path) ? params.path : String(params.path || "").split("/")).filter(Boolean);
  const path = "/" + seg.join("/");
  const method = request.method;

  let d;
  try {
    d = await db(env);
  } catch (e) {
    return bad(e.message, 500);
  }

  const ip = clientIP(request);
  const body = async () => {
    try { return await request.json(); } catch (e) { return {}; }
  };

  /* ---- 安全门（第一道验证）：输入门禁账号密码，换取 g_admin Cookie ---- */
  if (path === "/gate" && method === "GET") {
    const gen = await readGateGeneration(d);
    const passed = cookieGet(request, "g_admin") === gen;
    return json({ passed });
  }

  if (path === "/gate" && method === "POST") {
    const expectedUser = env.BASIC_AUTH_USER || "";
    const expectedPass = env.BASIC_AUTH_PASS || "";
    if (!expectedUser || !expectedPass) return bad("后台保护未配置", 503);

    const fails = await d.prepare(`SELECT COUNT(*) AS c FROM visits WHERE path='gate-fail' AND ip=?1 AND ts>?2`)
      .bind(ip, Date.now() - 600000).first();
    if (fails && fails.c >= 10) return bad("尝试次数太多，请 10 分钟后再试", 429);

    const { username, password } = await body();
    const ok = safeEqual(String(username || "").trim(), expectedUser) && safeEqual(String(password || ""), expectedPass);
    if (!ok) {
      await d.prepare(`INSERT INTO visits(ts,path,ip) VALUES(?1,'gate-fail',?2)`).bind(Date.now(), ip).run();
      return bad("门禁账号或密码不对", 401);
    }
    const gen = await readGateGeneration(d);
    return json({ ok: true }, 200, { "set-cookie": gateCookie(gen, 30 * 86400) });
  }

  /* ---- 注册已关闭：管理员由 D1 初始化或后台用户管理创建 ---- */
  if (path === "/register" && method === "POST") {
    return bad("注册已关闭；管理员由 D1 初始化或后台添加", 403);
  }

  /* ---- 登录 ---- */
  if (path === "/login" && method === "POST") {
    const { username, password } = await body();
    const u = String(username || "").trim();
    const p = String(password || "");
    const fails = await d.prepare(`SELECT COUNT(*) AS c FROM visits WHERE path='login-fail' AND ip=?1 AND ts>?2`)
      .bind(ip, Date.now() - 600000).first();
    if (fails && fails.c >= 10) return bad("尝试次数太多，请 10 分钟后再试", 429);
    const row = await d.prepare(`SELECT * FROM users WHERE username = ?1`).bind(u).first();
    if (!row) {
      await d.prepare(`INSERT INTO visits(ts,path,ip) VALUES(?1,'login-fail',?2)`).bind(Date.now(), ip).run();
      return bad("用户名或密码不对", 401);
    }
    const hash = await hashPassword(p, row.salt);
    if (hash !== row.pass_hash) {
      await d.prepare(`INSERT INTO visits(ts,path,ip) VALUES(?1,'login-fail',?2)`).bind(Date.now(), ip).run();
      return bad("用户名或密码不对", 401);
    }
    const token = randHex(24);
    const now = Date.now();
    const exp = now + SESSION_DAYS * 86400000;
    await d.batch([
      d.prepare(`INSERT INTO sessions(token,user_id,created_at,expires_at,ip,ua) VALUES(?1,?2,?3,?4,?5,?6)`)
        .bind(token, row.id, now, exp, ip, (request.headers.get("user-agent") || "").slice(0, 200)),
      d.prepare(`UPDATE users SET last_login=?1, last_ip=?2 WHERE id=?3`).bind(now, ip, row.id),
      d.prepare(`DELETE FROM sessions WHERE expires_at < ?1`).bind(now),
    ]);
    await audit(d, row, "login", row.username, ip);
    return json({ ok: true, username: row.username, role: row.role }, 200, { "set-cookie": setCookie(token, SESSION_DAYS * 86400) });
  }

  /* ---- 退出 ---- */
  if (path === "/logout" && method === "POST") {
    const t = cookieGet(request, COOKIE);
    if (t) await d.prepare(`DELETE FROM sessions WHERE token=?1`).bind(t).run();
    await bumpGateGeneration(d);
    const headers = new Headers({
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "clear-site-data": '"cache", "storage"'
    });
    headers.append("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`);
    headers.append("Set-Cookie", "g_admin=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    headers.append("Set-Cookie", "g_chal=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  /* ---- 我是谁 ---- */
  if (path === "/me" && method === "GET") {
    const u = await currentUser(request, d);
    if (!u) return json({ user: null }, 200);
    return json({ user: { id: u.id, username: u.username, role: u.role, last_login: u.last_login } });
  }

  /* ---- 改密码 ---- */
  if (path === "/me/password" && method === "POST") {
    const u = await currentUser(request, d);
    if (!u) return bad("请先登录", 401);
    const { old, next } = await body();
    const row = await d.prepare(`SELECT * FROM users WHERE id=?1`).bind(u.id).first();
    if ((await hashPassword(String(old || ""), row.salt)) !== row.pass_hash) return bad("原密码不对");
    if (String(next || "").length < 6) return bad("新密码至少 6 位");
    const salt = randHex(16);
    await d.prepare(`UPDATE users SET pass_hash=?1, salt=?2 WHERE id=?3`)
      .bind(await hashPassword(String(next), salt), salt, u.id).run();
    await d.prepare(`DELETE FROM sessions WHERE user_id=?1`).bind(u.id).run();
    await audit(d, u, "password-change", u.username, ip);
    return json({ ok: true });
  }

  /* ---- 以下需要管理员 ---- */
  if (path.startsWith("/admin/")) {
    const u = await currentUser(request, d);
    if (!u) return bad("请先登录", 401);
    if (u.role !== "admin") return bad("没有权限", 403);

    if (path === "/admin/users" && method === "GET") {
      const rs = await d.prepare(`SELECT id,username,role,created_at,last_login,last_ip FROM users ORDER BY id`).all();
      return json({ users: rs.results || [] });
    }

    if (path === "/admin/users" && method === "POST") {
      const { username, password, role } = await body();
      const un = String(username || "").trim();
      const pw = String(password || "");
      if (!/^[a-zA-Z0-9_\u4e00-\u9fa5]{2,20}$/.test(un)) return bad("用户名 2-20 位");
      if (pw.length < 6) return bad("密码至少 6 位");
      const salt = randHex(16);
      try {
        await d.prepare(`INSERT INTO users(username,pass_hash,salt,role,created_at) VALUES(?1,?2,?3,?4,?5)`)
          .bind(un, await hashPassword(pw, salt), salt, role === "admin" ? "admin" : "viewer", Date.now()).run();
      } catch (e) {
        return bad("用户名已存在");
      }
      await audit(d, u, "user-add", un, ip);
      return json({ ok: true });
    }

    if (seg[1] === "users" && seg[2] && method === "DELETE") {
      const id = parseInt(seg[2], 10);
      if (id === u.id) return bad("不能删除自己");
      const target = await d.prepare(`SELECT username FROM users WHERE id=?1`).bind(id).first();
      await d.batch([
        d.prepare(`DELETE FROM sessions WHERE user_id=?1`).bind(id),
        d.prepare(`DELETE FROM users WHERE id=?1`).bind(id),
      ]);
      await audit(d, u, "user-del", (target && target.username) || id, ip);
      return json({ ok: true });
    }

    if (seg[1] === "users" && seg[2] && seg[3] === "reset" && method === "POST") {
      const id = parseInt(seg[2], 10);
      const temp = Math.random().toString(36).slice(2, 10);
      const salt = randHex(16);
      await d.prepare(`UPDATE users SET pass_hash=?1, salt=?2 WHERE id=?3`)
        .bind(await hashPassword(temp, salt), salt, id).run();
      await d.prepare(`DELETE FROM sessions WHERE user_id=?1`).bind(id).run();
      await audit(d, u, "user-reset", id, ip);
      return json({ ok: true, password: temp });
    }

    if (path === "/admin/stats" && method === "GET") {
      const days = Math.min(90, Math.max(1, parseInt(url.searchParams.get("days") || "7", 10)));
      const since = Date.now() - days * 86400000;
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const [pv, uv, todayPv, todayUv, top, byDay, byCountry] = await Promise.all([
        d.prepare(`SELECT COUNT(*) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'`).bind(since).first(),
        d.prepare(`SELECT COUNT(DISTINCT ip) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'`).bind(since).first(),
        d.prepare(`SELECT COUNT(*) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'`).bind(today.getTime()).first(),
        d.prepare(`SELECT COUNT(DISTINCT ip) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'`).bind(today.getTime()).first(),
        d.prepare(`SELECT path, COUNT(*) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'
                   GROUP BY path ORDER BY c DESC LIMIT 10`).bind(since).all(),
        d.prepare(`SELECT strftime('%m-%d', ts/1000, 'unixepoch', '+8 hours') d, COUNT(*) c
                   FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'
                   GROUP BY d ORDER BY d`).bind(since).all(),
        d.prepare(`SELECT country, COUNT(*) c FROM visits WHERE ts>?1 AND path NOT LIKE 'login-fail'
                   GROUP BY country ORDER BY c DESC LIMIT 8`).bind(since).all(),
      ]);
      return json({
        days,
        pv: pv ? pv.c : 0,
        uv: uv ? uv.c : 0,
        todayPv: todayPv ? todayPv.c : 0,
        todayUv: todayUv ? todayUv.c : 0,
        top: top.results || [],
        byDay: byDay.results || [],
        byCountry: byCountry.results || [],
      });
    }

    if (path === "/admin/visits" && method === "GET") {
      const limit = Math.min(300, Math.max(10, parseInt(url.searchParams.get("limit") || "100", 10)));
      const rs = await d.prepare(`SELECT ts,path,ip,country,city,ua,referer FROM visits
                                  WHERE path NOT LIKE 'login-fail' ORDER BY ts DESC LIMIT ?1`).bind(limit).all();
      return json({ visits: rs.results || [] });
    }

    if (path === "/admin/content" && method === "POST") {
      const b = await body();
      let slug = String(b.slug || b.n || "").trim().toLowerCase();
      const title = String(b.title || "").trim();
      const text = String(b.text || "");
      if (!title) return bad("标题不能为空");
      if (!text.trim()) return bad("正文不能为空");
      if (!slug) slug = "p" + Date.now().toString(36);
      if (!/^\d{1,4}$/.test(slug) && !SLUG_RE.test(slug)) {
        return bad("地址只能用字母、数字、短横线，比如 141 或 my-note");
      }
      try {
        const url = await saveContent(env, slug, title, text);
        await audit(d, u, "content-save", `${slug} ${title}`, ip);
        return json({ ok: true, url });
      } catch (e) {
        return bad(e.message, 500);
      }
    }

    if (seg[1] === "content" && seg[2] && method === "DELETE") {
      const slug = decodeURIComponent(seg[2]).toLowerCase();
      if (!/^\d{1,4}$/.test(slug) && !SLUG_RE.test(slug)) return bad("地址不合法");
      try {
        await deleteContent(env, slug);
        await audit(d, u, "content-delete", slug, ip);
        return json({ ok: true });
      } catch (e) {
        return bad(e.message, 500);
      }
    }
  }

  return bad("接口不存在", 404);
}
