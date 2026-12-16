# 圣诞树留言墙

班级内部传着玩的小站：每人种一棵树，别人按昵称或编号找到你的树，往树上挂祝福。
**12 月 24 日 20:00 之前只显示"谁挂的 + 什么图标"，正文一个字都不下发**，到点自动解锁。

- 每位同学一棵树，名字显示为「XX的树」，附 6 位编号
- 每页 10 个挂件，超出自动分页，空位显示虚线「＋」
- 留言人昵称 + 10 种小图标，正文最多 200 字
- 到点前：图标和昵称可见，正文不下发（按 F12 也看不到）
- 到点后：挂件变金色描边，树下方出现「本页祝福」列表，正文全部展开

## 技术栈

| 部分 | 用什么 |
|---|---|
| 前端 | 单文件 `public/index.html`，纯原生 JS，走 Netlify CDN |
| 接口 | `netlify/functions/api.js`，把整个 Express 应用挂成一个函数 |
| 数据 | Neon 免费 PostgreSQL（新加坡节点） |
| 后端逻辑 | `app.js`，本地用 `server.js` 启动，线上被函数直接复用 |

## 文件说明

```
app.js                       Express 应用（所有业务逻辑都在这里）
server.js                    本地启动入口：npm start
netlify.toml                 发布目录 / 函数目录 / 路由转发规则
netlify/functions/api.js     Netlify 函数入口
public/index.html            整个前端页面
.env.example                 环境变量示例
```

## 本地预览（可选）

```bash
npm install
npm start
# 打开 http://localhost:8080
```

没配 `DATABASE_URL` 时会自动用内存模式，数据重启即清空，只适合看效果。
想提前看解锁后的样子：

```bash
UNLOCK_AT=2020-01-01T00:00:00+08:00 npm start
```

## 部署：Neon + Netlify

### 第一步：Neon 建库

1. 打开 <https://console.neon.tech>（**不要进 neon.tech / neon.com 官网首页，那个在国内会卡死**）
2. 用 GitHub 账号登录
3. Create project，名字随意，Region 选 **Singapore**
4. 建好后点 **Connect**，复制 `postgresql://...` 开头的连接串
5. 顺手把 **Settings → Compute → Max compute size** 改成 **0.25 CU**，免费额度才够用

### 第二步：Netlify 部署

1. 打开 <https://app.netlify.com>，用同一个 GitHub 账号登录
2. Add new site → Import an existing project → GitHub → 选你的仓库
3. 构建设置：
   - Build command：**留空**
   - Publish directory：`public`
   - Functions directory：`netlify/functions`（`netlify.toml` 已经写好，一般会自动读到）
4. 部署前打开 **Site configuration → Environment variables**，加一条：
   - Key：`DATABASE_URL`
   - Value：刚才复制的连接串（**整串照抄，含 `?sslmode=require`**）
5. Deploy

部署完成后会拿到一个 `https://xxxx.netlify.app` 的地址，这个就是发给同学的链接。

### 第三步：验证

打开站点，依次确认：

- [ ] 首页能种树，种完出现「XX的树」和 6 位编号
- [ ] 搜昵称、搜编号都能找到
- [ ] 进别人的树，能看到 10 个挂件、翻页正常
- [ ] 点挂件弹出「内容将在 12月24日 20:00 解锁」
- [ ] 挂一条留言，提示成功
- [ ] 12/24 20:00 之后刷新，正文全部出现

## 接口一览

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/config` | 解锁状态、解锁时间、图标列表 |
| POST | `/api/tree/create` | 种树，body `{creator_name}` |
| GET | `/api/trees/search?q=` | 按昵称模糊 / 编号精确找树 |
| GET | `/api/trees/recent` | 最近种的 8 棵树 |
| GET | `/api/tree/:key/messages?page=` | 某棵树的留言，每页 10 条 |
| POST | `/api/tree/:key/add` | 挂留言，body `{name,content,icon}` |

## 几个坑，提前说

- **Neon 免费额度**：每天 100 CU-hours/月，0.25 CU 跑满约 400 小时，够用。但**千万别加"定时保活"脚本**，一直跑会把额度烧光。
- **Netlify 免费额度**：每月 300 credits，**每部署一次扣 15**。代码定稿后别反复重新部署，改内容直接在网页操作就行。
- **额度用完会怎样**：Netlify 是硬上限，用完整个站点会显示 "Site not available"，不会偷偷扣钱。
- **12/24 当晚**是访问高峰，提前一天把链接发出去，别等到 19:55 才发。
- 解锁时间是写死的北京时间 `2026-12-24T20:00:00+08:00`，服务器时区无关，不会错 8 小时。
