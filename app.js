'use strict';

const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

// 解锁时间：北京时间 2026-12-24 20:00
const UNLOCK_TIME = new Date(process.env.UNLOCK_AT || '2026-12-24T20:00:00+08:00');
// 每页挂 10 个图标
const PAGE_SIZE = 10;
// 可选小图标
const ICONS = ['🔴', '🟡', '⭐', '🔔', '🎁', '❄️', '🍬', '🧦', '🎈', '🍭'];

const isUnlocked = () => Date.now() >= UNLOCK_TIME.getTime();

app.use(cors());
app.use(express.json({ limit: '64kb' }));

/* =========================================================
   数据层：有数据库用 PostgreSQL，没有就用内存（本地预览）
   ========================================================= */

// Neon 的连接串默认带 channel_binding=require，Node 的 pg 驱动不认这个参数，
// 清理掉再交给 pg，避免直接连不上
function cleanDbUrl(raw) {
  if (!raw) return raw;
  return raw
    .replace(/([?&])channel_binding=[^&]*/g, '$1')
    .replace(/[?&]$/, '')
    .replace(/\?&/, '?')
    .replace(/&&/g, '&');
}

const USE_PG = !!(process.env.DATABASE_URL || process.env.DB_HOST);
let pool = null;

if (USE_PG) {
  const { Pool } = require('pg');
  pool = new Pool(
    process.env.DATABASE_URL
      ? {
          connectionString: cleanDbUrl(process.env.DATABASE_URL),
          ssl: { rejectUnauthorized: false },
          max: 3,
          idleTimeoutMillis: 10000,
          connectionTimeoutMillis: 15000,
        }
      : {
          host: process.env.DB_HOST,
          port: Number(process.env.DB_PORT || 5432),
          user: process.env.DB_USER,
          password: process.env.DB_PASSWORD,
          database: process.env.DB_NAME,
          ssl: process.env.DB_SSL === '1' ? { rejectUnauthorized: false } : undefined,
          max: 3,
          idleTimeoutMillis: 10000,
          connectionTimeoutMillis: 15000,
        }
  );
  pool.on('error', (err) => console.error('[POOL ERROR]', err.message));
}

async function initPg() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS trees (
          id SERIAL PRIMARY KEY,
          tree_key TEXT UNIQUE NOT NULL,
          creator_name TEXT NOT NULL,
          create_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS messages (
          id SERIAL PRIMARY KEY,
          tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          content TEXT NOT NULL,
          icon TEXT NOT NULL,
          create_time TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
      await pool.query(`CREATE INDEX IF NOT EXISTS idx_messages_tree ON messages(tree_id, id)`);
      console.log('数据库表已就绪');
      return;
    } catch (err) {
      console.error(`数据库初始化失败（第 ${attempt} 次）：${err.message}`);
      await new Promise((r) => setTimeout(r, 1200));
    }
  }
  console.error('数据库多次初始化失败，请检查 DATABASE_URL / DB_* 环境变量');
}

const pgStore = {
  kind: 'postgres',
  async ready() {
    await initPg();
  },
  async createTree(creatorName) {
    for (let i = 0; i < 10; i++) {
      const key = crypto.randomBytes(3).toString('hex');
      try {
        const r = await pool.query(
          `INSERT INTO trees(tree_key, creator_name) VALUES ($1, $2)
           RETURNING id, tree_key AS key, creator_name AS "creatorName", create_time AS "createTime"`,
          [key, creatorName]
        );
        return r.rows[0];
      } catch (err) {
        if (err.code === '23505') continue; // 编号撞了，换一个
        throw err;
      }
    }
    throw new Error('生成树编号失败');
  },
  async findTree(key) {
    const r = await pool.query(
      `SELECT id, tree_key AS key, creator_name AS "creatorName", create_time AS "createTime"
         FROM trees WHERE tree_key = $1`,
      [key]
    );
    return r.rows[0] || null;
  },
  async searchTrees(q) {
    const r = await pool.query(
      `SELECT t.id, t.tree_key AS key, t.creator_name AS "creatorName",
              (SELECT COUNT(*)::int FROM messages m WHERE m.tree_id = t.id) AS "messageCount"
         FROM trees t
        WHERE t.tree_key = $1 OR t.creator_name ILIKE $2
        ORDER BY t.id DESC
        LIMIT 30`,
      [q.toLowerCase(), `%${q}%`]
    );
    return r.rows;
  },
  async recentTrees(limit) {
    const r = await pool.query(
      `SELECT t.id, t.tree_key AS key, t.creator_name AS "creatorName",
              (SELECT COUNT(*)::int FROM messages m WHERE m.tree_id = t.id) AS "messageCount"
         FROM trees t ORDER BY t.id DESC LIMIT $1`,
      [limit]
    );
    return r.rows;
  },
  async countMessages(treeId) {
    const r = await pool.query(`SELECT COUNT(*)::int AS total FROM messages WHERE tree_id = $1`, [treeId]);
    return r.rows[0].total;
  },
  async listMessages(treeId, limit, offset) {
    const r = await pool.query(
      `SELECT id, name, icon, content, create_time AS "createTime"
         FROM messages WHERE tree_id = $1 ORDER BY id ASC LIMIT $2 OFFSET $3`,
      [treeId, limit, offset]
    );
    return r.rows;
  },
  async addMessage(treeId, { name, content, icon }) {
    const r = await pool.query(
      `INSERT INTO messages(tree_id, name, content, icon) VALUES ($1,$2,$3,$4)
       RETURNING id, name, icon, content, create_time AS "createTime"`,
      [treeId, name, content, icon]
    );
    return r.rows[0];
  },
};

function makeMemStore() {
  let treeSeq = 0;
  let msgSeq = 0;
  const trees = [];
  const messages = [];

  const countOf = (treeId) => messages.filter((m) => m.treeId === treeId).length;
  const pub = (t) => ({ id: t.id, key: t.key, creatorName: t.creatorName, messageCount: countOf(t.id) });

  return {
    kind: 'memory',
    async ready() {
      console.log('未配置数据库，使用内存模式（重启后数据清空，仅用于本地预览）');
    },
    async createTree(creatorName) {
      const tree = {
        id: ++treeSeq,
        key: crypto.randomBytes(3).toString('hex'),
        creatorName,
        createTime: new Date().toISOString(),
      };
      trees.push(tree);
      return tree;
    },
    async findTree(key) {
      const t = trees.find((x) => x.key === key);
      return t ? { ...t } : null;
    },
    async searchTrees(q) {
      const needle = q.toLowerCase();
      return trees
        .filter((t) => t.key === needle || t.creatorName.toLowerCase().includes(needle))
        .sort((a, b) => b.id - a.id)
        .slice(0, 30)
        .map(pub);
    },
    async recentTrees(limit) {
      return trees.slice().sort((a, b) => b.id - a.id).slice(0, limit).map(pub);
    },
    async countMessages(treeId) {
      return countOf(treeId);
    },
    async listMessages(treeId, limit, offset) {
      return messages
        .filter((m) => m.treeId === treeId)
        .slice(offset, offset + limit)
        .map(({ treeId: _t, ...rest }) => rest);
    },
    async addMessage(treeId, { name, content, icon }) {
      const msg = {
        id: ++msgSeq,
        treeId,
        name,
        content,
        icon,
        createTime: new Date().toISOString(),
      };
      messages.push(msg);
      const { treeId: _t, ...rest } = msg;
      return rest;
    },
  };
}

const store = USE_PG ? pgStore : makeMemStore();

// 只在第一次请求时建表，失败也不让进程崩；后续请求继续尝试
const ready = Promise.resolve()
  .then(() => store.ready())
  .catch((err) => {
    console.error('[READY ERROR]', err && err.message);
  });

/* =========================================================
   接口
   ========================================================= */

const wrap = (fn) => (req, res) => {
  Promise.resolve(fn(req, res)).catch((err) => {
    console.error('[API ERROR]', req.method, req.originalUrl, err.message);
    if (!res.headersSent) res.status(500).json({ ok: false, msg: '服务开小差了，请稍后再试' });
  });
};

const treeNameOf = (creatorName) => `${creatorName}的树`;

function cleanText(v, max) {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, max);
}

const treeToPublic = (t) => ({
  key: t.key,
  creatorName: t.creatorName,
  name: treeNameOf(t.creatorName),
  createTime: t.createTime || null,
  ...(typeof t.messageCount === 'number' ? { messageCount: t.messageCount } : {}),
});

// 基础配置
app.get(
  '/api/config',
  wrap(async (req, res) => {
    res.json({
      ok: true,
      unlocked: isUnlocked(),
      unlockAt: UNLOCK_TIME.toISOString(),
      pageSize: PAGE_SIZE,
      icons: ICONS,
      storage: store.kind,
    });
  })
);

// 种一棵树
app.post(
  '/api/tree/create',
  wrap(async (req, res) => {
    const creatorName = cleanText(req.body && req.body.creator_name, 20);
    if (!creatorName) return res.status(400).json({ ok: false, msg: '请先填写你的昵称' });

    const tree = await store.createTree(creatorName);
    res.json({ ok: true, tree: treeToPublic(tree) });
  })
);

// 找树：昵称模糊匹配，或编号精确匹配
app.get(
  '/api/trees/search',
  wrap(async (req, res) => {
    const q = cleanText(req.query.q, 40);
    if (!q) return res.json({ ok: true, list: [] });
    const rows = await store.searchTrees(q);
    res.json({ ok: true, list: rows.map(treeToPublic) });
  })
);

// 最近种的树
app.get(
  '/api/trees/recent',
  wrap(async (req, res) => {
    const rows = await store.recentTrees(8);
    res.json({ ok: true, list: rows.map(treeToPublic) });
  })
);

// 某棵树的留言（每页 10 条，未解锁不下发正文）
app.get(
  '/api/tree/:key/messages',
  wrap(async (req, res) => {
    const key = String(req.params.key || '').toLowerCase();
    const tree = await store.findTree(key);
    if (!tree) return res.status(404).json({ ok: false, msg: '这棵圣诞树不存在，检查一下编号' });

    const total = await store.countMessages(tree.id);
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    let page = Number.parseInt(req.query.page, 10);
    if (!Number.isFinite(page) || page < 1) page = 1;
    if (page > totalPages) page = totalPages;

    const rows = await store.listMessages(tree.id, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const unlocked = isUnlocked();

    const list = rows.map((row) => ({
      id: row.id,
      name: row.name,
      icon: row.icon,
      content: unlocked ? row.content : null, // 未解锁：正文一个字都不下发
      createTime: row.createTime,
    }));

    res.json({
      ok: true,
      unlocked,
      unlockAt: UNLOCK_TIME.toISOString(),
      tree: treeToPublic(tree),
      page,
      pageSize: PAGE_SIZE,
      totalPages,
      total,
      list,
    });
  })
);

// 在别人的树上挂留言
app.post(
  '/api/tree/:key/add',
  wrap(async (req, res) => {
    const key = String(req.params.key || '').toLowerCase();
    const name = cleanText(req.body && req.body.name, 20);
    const raw = req.body && typeof req.body.content === 'string' ? req.body.content.trim() : '';
    const icon = String((req.body && req.body.icon) || ICONS[0]);

    if (!name) return res.status(400).json({ ok: false, msg: '请填写你的昵称' });
    if (!raw) return res.status(400).json({ ok: false, msg: '留言不能为空' });
    if (raw.length > 200) return res.status(400).json({ ok: false, msg: '留言最多 200 字' });

    const tree = await store.findTree(key);
    if (!tree) return res.status(404).json({ ok: false, msg: '这棵圣诞树不存在' });

    const selectedIcon = ICONS.includes(icon) ? icon : ICONS[0];
    const msg = await store.addMessage(tree.id, { name, content: raw, icon: selectedIcon });
    const total = await store.countMessages(tree.id);

    res.json({
      ok: true,
      message: { id: msg.id, name: msg.name, icon: msg.icon, createTime: msg.createTime },
      total,
      totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    });
  })
);

// 本地跑时由 Express 发静态页；Netlify 线上这个分支不会被走到（由 CDN 直接发）
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const notFound = (req, res) => res.status(404).json({ ok: false, msg: '接口不存在' });

app.use(notFound);

module.exports = { app, ready, notFound };
