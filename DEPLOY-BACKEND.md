# 在线后台恢复后的 Pages 配置

公网前台不鉴权；后台、登录页和 `/api/*` 先经过 HTTP Basic Auth，旧账号密码登录作为第二道校验。

## Cloudflare Pages 绑定与密钥

- D1 数据库绑定变量名：`DB`
- 环境变量/密钥：
  - `BASIC_AUTH_USER`：Basic Auth 用户名
  - `BASIC_AUTH_PASS`：Basic Auth 密码
  - `GITHUB_TOKEN`：在线修改内容后写回 `sirbytg/sdkdoc`；用 Fine-grained Token，只选本仓库、`Contents: Read and write`
  - `GITHUB_REPO`：可选，默认 `sirbytg/sdkdoc`

## 安全说明

- 公开注册已关闭；后台用户必须已存在于 D1，或由管理员在后台添加。
- 不要把 Basic Auth 账号、D1 连接信息、GitHub Token 写进前端静态文件或公开仓库。
- 访客 IP 和访问明细只在管理员通过 Basic Auth + 后台登录后可见。
