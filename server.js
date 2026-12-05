const express = require('express');
const multer = require('multer');
const path = require('path');

const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || 'asal2026';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

// --- Database: Turso (permanent) with local SQLite fallback for dev ---
// On Render, set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN env vars.
// Without them the app falls back to a local asal.db file (dev only —
// Render's disk is ephemeral, so local data is lost on redeploy).
const TURSO_URL = process.env.TURSO_DATABASE_URL || '';
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN || '';
const USE_TURSO = Boolean(TURSO_URL && TURSO_TOKEN);

let db;
if (USE_TURSO) {
  const { createClient } = require('@libsql/client');
  db = createClient({ url: TURSO_URL, authToken: TURSO_TOKEN });
  console.log('Using Turso database (permanent storage)');
} else {
  const { DatabaseSync } = require('node:sqlite');
  const localDb = new DatabaseSync(path.join(__dirname, 'asal.db'));
  localDb.exec('PRAGMA journal_mode = WAL;');
  // Wrap sync node:sqlite in the async @libsql/client shape:
  //   execute(string | {sql, args}) -> { rows, rowsAffected, lastInsertRowid }
  //   batch([...]) -> array of execute results
  db = {
    async execute(sqlOrObj) {
      const sql = typeof sqlOrObj === 'string' ? sqlOrObj : sqlOrObj.sql;
      const args = typeof sqlOrObj === 'string' ? [] : (sqlOrObj.args || []);
      if (/^\s*(SELECT|PRAGMA|WITH|EXPLAIN|VALUES)\b/i.test(sql)) {
        return { rows: localDb.prepare(sql).all(...args), rowsAffected: 0, lastInsertRowid: 0 };
      }
      const info = localDb.prepare(sql).run(...args);
      return { rows: [], rowsAffected: info.changes, lastInsertRowid: Number(info.lastInsertRowid) };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await this.execute(s));
      return out;
    },
  };
  console.log('Using local SQLite (dev only — data will NOT persist on Render redeploys)');
}

// Async wrapper for Express 4 route handlers (forwards rejections to the error middleware)
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// libsql may return BigInts for integer columns; normalize for JSON responses
const num = (v) => (typeof v === 'bigint' ? Number(v) : v);

// Run statements transactionally on both backends.
// (Turso does not hold transactions across separate HTTP execute() calls,
// so use db.batch() there; local SQLite uses BEGIN/COMMIT.)
async function execBatch(stmts) {
  const norm = stmts.map((s) => {
    if (typeof s === 'string') return { sql: s, args: [] };
    if (Array.isArray(s)) return { sql: s[0], args: s.slice(1) };
    return { sql: s.sql, args: s.args || [] };
  });
  if (!norm.length) return;
  if (USE_TURSO) {
    await db.batch(norm);
  } else {
    await db.execute('BEGIN');
    try {
      for (const s of norm) await db.execute(s);
      await db.execute('COMMIT');
    } catch (e) {
      try { await db.execute('ROLLBACK'); } catch (_) { /* ignore */ }
      throw e;
    }
  }
}

// --- Schema ---
const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS fabric_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fabric_name TEXT NOT NULL,
    fabric_image_key TEXT,
    model_1_name TEXT NOT NULL,
    model_1_image_key TEXT,
    model_1_price TEXT,
    model_2_name TEXT NOT NULL,
    model_2_image_key TEXT,
    model_2_price TEXT,
    model_3_name TEXT NOT NULL,
    model_3_image_key TEXT,
    model_3_price TEXT,
    model_4_name TEXT NOT NULL,
    model_4_image_key TEXT,
    model_4_price TEXT,
    sample_asset TEXT,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
  )`,
  `CREATE TABLE IF NOT EXISTS site_ratings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    stars INTEGER NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000),
    UNIQUE(device_id)
  )`,
  `CREATE TABLE IF NOT EXISTS site_content (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS visits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ip_hash TEXT,
    user_agent TEXT,
    visited_at INTEGER NOT NULL,
    path TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_visits_at ON visits (visited_at)`,
  // Uploaded images live IN the database so they survive Render redeploys.
  `CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    mime TEXT NOT NULL DEFAULT 'image/jpeg',
    created_at INTEGER NOT NULL
  )`,
];

// --- Seed data ---
const SITE_CONTENT_SEED = {
  welcome_message: '✨ Welcome to ASAL by Aash — Custom-stitched comfort wear, made for you ✨',
  trust_strip_text: '✨ FABRIC IN STOCK ✨ Despatch in 7 Days ✨ Pan India Delivery ✨ 100% Pure Cotton ✨ Custom Stitching ✨ One Piece Per Fabric — No More Copies ✨ Unique ✨',
  hero_eyebrow: 'Our fabric, your design',
  hero_headline: 'Made Only\n<em>for You.</em>',
  hero_body: 'Comfort wear, custom-stitched to your exact measurements.',
  custom_sizing_line: 'No Generic Sizes — Your Size, Your Choice',
  browse_catalog_button: 'Browse WhatsApp catalog',
  whatsapp_catalog_button: 'WhatsApp catalog',
  process_title: 'How It Works',
  step_1_number: '01',
  step_1_title: 'CHOOSE FABRIC',
  step_1_subtitle: 'Pick from our fabrics, or send us your own.',
  step_2_number: '02',
  step_2_title: 'PICK A STYLE',
  step_2_subtitle: 'From our samples, or send your own design.',
  step_3_number: '03',
  step_3_title: 'SHARE MEASUREMENTS',
  step_3_subtitle: 'Send your measurements on WhatsApp.',
  step_4_number: '04',
  step_4_title: 'STITCHED & DELIVERED',
  step_4_subtitle: 'Stitched with care, despatched in 7 days.',
  catalog_eyebrow: 'Fabric collections',
  catalog_body: 'Tap any photo to view it up close.',
  catalog_samples_note: "These designs are just samples to inspire you. Have a design in mind? Send it to us on WhatsApp — we'll stitch it for you in the fabric you select, or in your own fabric, to your measurements.",
  fabric_badge: 'FABRIC IN STOCK',
  fabric_status: 'Fabric in stock · style ideas shown',
  fabric_order_button: 'Ask about this fabric',
  order_button: 'Order on WhatsApp',
  view_button: 'View',
  material_label: 'Available fabric',
  model_context_label: 'Style inspiration · fabric only',
  made_eyebrow: 'Your fabric, your style',
  made_headline: 'Start with the fabric you love.',
  made_body: 'Select a fabric, explore the style ideas, then continue on WhatsApp to order the fabric and discuss your custom stitching.',
  trust_badge_1: 'Despatch in 7 days',
  trust_badge_2: 'Pan India delivery',
  trust_badge_3: '100% Pure Cotton',
  trust_badge_4: 'Stitched to Your Measurements',
  trust_badge_5: 'One Piece Only',
  bulk_orders_note: 'We accept bulk orders for celebrations & family functions — contact us on WhatsApp.',
  faq_eyebrow: 'Need to know',
  faq_title: 'Frequently asked questions',
  faq_q1: 'How do I share my measurements?',
  faq_a1: 'Just send your measurements on WhatsApp.',
  faq_q2: 'How long does it take?',
  faq_a2: 'We despatch within 7 days.',
  faq_q3: 'I have my own fabric, will you stitch it?',
  faq_a3: "Yes! Send us your fabric — we'll stitch it to your measurements and send it back.",
  faq_q4: "What if I don't have fabric?",
  faq_a4: 'Choose from our fabrics.',
  faq_q5: 'Where do you deliver?',
  faq_a5: 'Pan India delivery.',
  cta_strip_text: '✨ Ready for custom comfort? ✨ Order on WhatsApp ✨ Our fabric or Yours ✨',
  rating_eyebrow: 'Your experience',
  rating_title: 'Rate our website',
  rating_prompt: 'Tap one star to five stars. You can rate once on this device.',
  footer_left: '© 2026 ASAL by Aash. All rights reserved.',
  footer_right: 'ASAL by Aash - Custom made comfort wear',
  footer_tagline: 'Comfort + customization + affordable everyday fashion',
  // Owner-chosen category tab order (JSON array of category names).
  // '' = no custom order: tabs follow first appearance in the catalog.
  category_order: '',
};

const CATALOG_SEED = [
  { fabric: 'Magenta Golden Floral Print', slug: 'row1-magenta-golden' },
  { fabric: 'Teal White Floral Print', slug: 'row2-teal-white-floral' },
  { fabric: 'Rust White Vine Print', slug: 'row3-rust-white-vine' },
  { fabric: 'Teal White Vine Print', slug: 'row4-teal-white-vine' },
  { fabric: 'Royal Blue Vine Print', slug: 'row5-royal-blue-vine' },
  { fabric: 'Black Pink Floral Print', slug: 'row6-black-pink-floral' },
  { fabric: 'Beige Maroon Floral Print', slug: 'row7-beige-maroon', ext: 'webp' },
];

const MODEL_NAMES = ['Coat Collar Kurti', 'Frock Nighty', 'V-Neck Short Kurti', 'Nighty'];
const MODEL_SLUGS = ['coat-collar-kurti', 'frock-nighty', 'v-neck-short-kurti', 'nighty'];

async function seedIfEmpty() {
  const contentCount = num((await db.execute('SELECT COUNT(*) AS c FROM site_content')).rows[0].c);
  if (contentCount === 0) {
    await execBatch(Object.entries(SITE_CONTENT_SEED).map(([k, v]) => ({
      sql: 'INSERT INTO site_content (key, value) VALUES (?, ?)', args: [k, v],
    })));
    console.log('Seeded site_content');
  }
  // The category_order key must always exist so /api/content exposes it
  // (existing databases were seeded before the key was added).
  await db.execute("INSERT INTO site_content (key, value) VALUES ('category_order', '') ON CONFLICT(key) DO NOTHING");
  // 2026-10-19 migration (user): headline "Ours first" — only touches default values
  await db.execute({
    sql: "UPDATE site_content SET value = ? WHERE key = 'hero_headline' AND value IN (?, ?, ?)",
    args: ['Our fabric or Yours\n<em>Our design or Yours</em>',
           'Your Fabric or Ours.\nYour Design or Ours.',
           'Our fabric or Yours\nOur design or Yours',
           'Your Fabric or Ours.\n<em>Your Design or Ours.</em>'],
  });
  // 2026-12-05 migration (user): headline "Made Only for You." — only touches the previous default
  await db.execute({
    sql: "UPDATE site_content SET value = ? WHERE key = 'hero_headline' AND value IN (?)",
    args: ['Made Only\n<em>for You.</em>',
           'Our fabric or Yours\n<em>Our design or Yours</em>'],
  });
  await db.execute({
    sql: "UPDATE site_content SET value = REPLACE(value, 'Your Fabric or Ours', 'Our fabric or Yours') WHERE key = 'cta_strip_text'",
  });
  const rowCount = num((await db.execute('SELECT COUNT(*) AS c FROM fabric_rows')).rows[0].c);
  if (rowCount === 0) {
    await execBatch(CATALOG_SEED.map((r) => {
      const ext = r.ext || 'jpg';
      return {
        sql: `INSERT INTO fabric_rows
          (fabric_name, fabric_image_key, model_1_name, model_1_image_key, model_2_name, model_2_image_key,
           model_3_name, model_3_image_key, model_4_name, model_4_image_key)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          r.fabric,
          `/images/catalog/${r.slug}-fabric.${ext}`,
          MODEL_NAMES[0], `/images/catalog/${r.slug}-${MODEL_SLUGS[0]}.${ext}`,
          MODEL_NAMES[1], `/images/catalog/${r.slug}-${MODEL_SLUGS[1]}.${ext}`,
          MODEL_NAMES[2], `/images/catalog/${r.slug}-${MODEL_SLUGS[2]}.${ext}`,
          MODEL_NAMES[3], `/images/catalog/${r.slug}-${MODEL_SLUGS[3]}.${ext}`,
        ],
      };
    }));
    console.log('Seeded fabric_rows');
  }
}

// --- Migration: unlimited model photos + row ordering ---
// One-time backfill, keyed on models_json IS NULL (idempotent across restarts).
// Rows that already have models_json are never touched again, so a user-defined
// sort_order is never clobbered by a later restart.
async function migrateModelsJson() {
  const cols = (await db.execute('PRAGMA table_info(fabric_rows)')).rows.map((c) => c.name);
  if (!cols.includes('sort_order')) await db.execute('ALTER TABLE fabric_rows ADD COLUMN sort_order INTEGER DEFAULT 0');
  if (!cols.includes('models_json')) await db.execute('ALTER TABLE fabric_rows ADD COLUMN models_json TEXT');
  const legacyRows = (await db.execute('SELECT * FROM fabric_rows WHERE models_json IS NULL')).rows;
  if (legacyRows.length) {
    await execBatch(legacyRows.map((r) => {
      const models = [];
      for (let i = 1; i <= 4; i++) {
        const name = r[`model_${i}_name`];
        if (name) models.push({ name, image_key: r[`model_${i}_image_key`] || '', price: r[`model_${i}_price`] || '' });
      }
      // sort_order = id preserves original id order
      return { sql: 'UPDATE fabric_rows SET sort_order = ?, models_json = ? WHERE id = ?', args: [num(r.id), JSON.stringify(models), num(r.id)] };
    }));
    console.log(`Migrated ${legacyRows.length} fabric row(s) to models_json + sort_order`);
  }
}

async function migrateSoldOut() {
  const cols = (await db.execute('PRAGMA table_info(fabric_rows)')).rows.map((c) => c.name);
  if (!cols.includes('sold_out')) {
    await db.execute('ALTER TABLE fabric_rows ADD COLUMN sold_out INTEGER DEFAULT 0');
    console.log('Added sold_out column to fabric_rows');
  }
}

async function migrateOnHold() {
  const cols = (await db.execute('PRAGMA table_info(fabric_rows)')).rows.map((c) => c.name);
  if (!cols.includes('on_hold')) {
    await db.execute('ALTER TABLE fabric_rows ADD COLUMN on_hold INTEGER DEFAULT 0');
    console.log('Added on_hold column to fabric_rows');
  }
}

async function migrateCategory() {
  const cols = (await db.execute('PRAGMA table_info(fabric_rows)')).rows.map((c) => c.name);
  if (!cols.includes('category')) {
    await db.execute("ALTER TABLE fabric_rows ADD COLUMN category TEXT DEFAULT 'Co-ord Sets'");
    console.log('Added category column to fabric_rows');
  }
  await db.execute("UPDATE fabric_rows SET category = 'Co-ord Sets' WHERE category IS NULL OR TRIM(category) = ''");
}

async function migrateUpdatedAt() {
  const cols = (await db.execute('PRAGMA table_info(fabric_rows)')).rows.map((c) => c.name);
  if (!cols.includes('updated_at')) {
    await db.execute('ALTER TABLE fabric_rows ADD COLUMN updated_at INTEGER');
    console.log('Added updated_at column to fabric_rows');
  }
  // Backfill only NULL rows so the current display order (sort_order ASC) is
  // preserved in the customer's "All" view: the earliest-displayed row gets
  // the largest timestamp. Later content saves overwrite it with real times.
  await db.execute('UPDATE fabric_rows SET updated_at = 1765000000 - COALESCE(sort_order, id) WHERE updated_at IS NULL');
}

async function initDb() {
  for (const sql of SCHEMA_STATEMENTS) await db.execute(sql);
  await seedIfEmpty();
  await migrateModelsJson();
  await migrateSoldOut();
  await migrateCategory();
  await migrateOnHold();
  await migrateUpdatedAt();
}

// --- Middleware ---
app.set('trust proxy', 1); // Render sits behind a proxy — req.ip gives the real client IP
app.use(express.json({ limit: '2mb' }));

// Visitor analytics: log page views of the homepage only (no API, no static assets).
// Privacy: stores only a SHA256 hash (first 16 chars) of the IP, never the raw IP.
// Staff browsers (owner / stock manager, marked with an asal_staff cookie at
// admin login) are skipped so their own visits never inflate visitor stats.
app.use((req, res, next) => {
  if (req.method === 'GET' && req.path === '/') {
    const cookie = req.headers.cookie || '';
    if (/(?:^|;\s*)asal_staff=1(?:;|$)/.test(cookie)) return next();
    try {
      const ip = req.ip || '';
      const ipHash = crypto.createHash('sha256').update(ip).digest('hex').slice(0, 16);
      const ua = (req.get('user-agent') || '').slice(0, 256);
      db.execute({
        sql: 'INSERT INTO visits (ip_hash, user_agent, visited_at, path) VALUES (?, ?, ?, ?)',
        args: [ipHash, ua, Date.now(), req.path],
      }).catch(() => { /* analytics must never break the page */ });
    } catch (e) { /* analytics must never break the page */ }
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));

// Uploads: files are kept in memory and stored IN the database (images table),
// so they survive Render redeploys (Render's disk is ephemeral).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only images allowed'));
  },
});
// Legacy disk-upload dir (local dev only; kept for the suggest-name fallback below)
const uploadDir = path.join(__dirname, 'public', 'images', 'uploads');

// --- Admin auth (simple token) ---
// Deterministic admin token derived from password — survives server restarts
// (Render free plan restarts wipe in-memory state).
function adminToken() {
  return crypto.createHash('sha256').update('asal-admin|' + OWNER_PASSWORD).digest('hex');
}
// Mark this browser as staff (owner / stock manager) so its homepage visits
// are excluded from visitor stats. 400 days = the max cookie lifetime Chrome
// allows; refreshed on login and on every authenticated admin call.
function markStaff(res) {
  res.setHeader('Set-Cookie', 'asal_staff=1; Max-Age=34560000; Path=/; SameSite=Lax; HttpOnly');
}
function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'];
  if (token && token === adminToken()) {
    markStaff(res);
    return next();
  }
  res.status(401).json({ error: 'Unauthorized' });
}

// Visitor stats use IST day boundaries — the business is India-based
const IST_OFFSET_MS = 5.5 * 3600 * 1000;

// --- Public API ---
function rowModels(r) {
  // Prefer models_json (unlimited models); fall back to legacy model_1..4 columns.
  let models = [];
  try {
    if (r.models_json) {
      const parsed = JSON.parse(r.models_json);
      if (Array.isArray(parsed)) models = parsed.filter(m => m && typeof m.name === 'string' && m.name);
    }
  } catch (e) { /* fall through to legacy columns */ }
  if (!models.length) {
    for (let i = 1; i <= 4; i++) {
      const name = r[`model_${i}_name`];
      if (name) models.push({ name, image_key: r[`model_${i}_image_key`] || '', price: r[`model_${i}_price`] || '' });
    }
  }
  return models;
}
// Sanitize a category coming from an admin request or a DB row:
// string, trimmed, max 40 chars; empty/missing falls back to 'Co-ord Sets'.
function cleanCategory(v) {
  const s = typeof v === 'string' ? v.trim().slice(0, 40) : '';
  return s || 'Co-ord Sets';
}

function rowToJson(r) {
  const models = rowModels(r);
  return {
    id: num(r.id),
    fabric_name: r.fabric_name,
    fabric_image_url: r.fabric_image_key,
    model_names: models.map(m => m.name),
    model_image_urls: models.map(m => m.image_key || ''),
    model_prices: models.map(m => m.price || ''),
    sold_out: !!num(r.sold_out),
    on_hold: !!num(r.on_hold),
    category: cleanCategory(r.category),
    updated_at: r.updated_at == null ? null : num(r.updated_at),
  };
}

app.get('/api/catalog', ah(async (req, res) => {
  const rows = (await db.execute('SELECT * FROM fabric_rows WHERE COALESCE(on_hold, 0) = 0 ORDER BY sort_order ASC, id ASC')).rows;
  res.json({ rows: rows.map(rowToJson) });
}));

app.get('/api/content', ah(async (req, res) => {
  const rows = (await db.execute('SELECT key, value FROM site_content')).rows;
  const content = {};
  for (const r of rows) content[r.key] = r.value;
  res.json({ content });
}));

app.get('/api/rating', ah(async (req, res) => {
  const agg = (await db.execute('SELECT COUNT(*) AS count, AVG(stars) AS avg FROM site_ratings')).rows[0];
  const count = num(agg.count);
  res.json({
    average: count ? Math.round(num(agg.avg) * 10) / 10 : 0,
    count,
  });
}));

app.post('/api/rating', ah(async (req, res) => {
  const { stars, deviceId } = req.body || {};
  if (!Number.isInteger(stars) || stars < 1 || stars > 5)
    return res.status(400).json({ error: 'Stars must be 1-5' });
  if (!deviceId || typeof deviceId !== 'string' || deviceId.length > 128)
    return res.status(400).json({ error: 'deviceId required' });
  try {
    await db.execute({ sql: 'INSERT INTO site_ratings (device_id, stars) VALUES (?, ?)', args: [deviceId, stars] });
  } catch (e) {
    if (e.message && e.message.includes('UNIQUE constraint failed'))
      return res.status(409).json({ error: 'Already rated on this device' });
    throw e;
  }
  const agg = (await db.execute('SELECT COUNT(*) AS count, AVG(stars) AS avg FROM site_ratings')).rows[0];
  res.json({ average: Math.round(num(agg.avg) * 10) / 10, count: num(agg.count) });
}));

// --- Admin API ---
app.post('/api/admin/login', (req, res) => {
  const { password } = req.body || {};
  if (password === OWNER_PASSWORD) {
    markStaff(res);
    res.json({ token: adminToken() });
  } else {
    res.status(401).json({ error: 'Wrong password' });
  }
});

app.get('/api/admin/stats', requireAdmin, ah(async (req, res) => {
  const now = Date.now();
  const istMidnightUtc = Math.floor((now + IST_OFFSET_MS) / 86400000) * 86400000 - IST_OFFSET_MS;
  const thirtyDaysAgo = now - 30 * 86400000;

  // Report human visits only: exclude keep-alive curl pings, crawlers and
  // link-preview fetchers by user agent. Rows stay in the table untouched;
  // only these reporting queries filter them out. (User-approved 2026-10-23.)
  const HUMAN_UA = `user_agent NOT LIKE 'curl/%'
    AND lower(user_agent) NOT LIKE '%bot%'
    AND lower(user_agent) NOT LIKE '%spider%'
    AND lower(user_agent) NOT LIKE '%crawler%'
    AND user_agent NOT LIKE 'facebookexternalhit%'
    AND user_agent NOT LIKE 'WhatsApp%'
    AND user_agent NOT LIKE '%HeadlessChrome%'
    AND user_agent NOT LIKE 'python-requests%'`;

  const total = num((await db.execute(`SELECT COUNT(*) AS c FROM visits WHERE ${HUMAN_UA}`)).rows[0].c);
  const today = num((await db.execute({ sql: `SELECT COUNT(*) AS c FROM visits WHERE visited_at >= ? AND ${HUMAN_UA}`, args: [istMidnightUtc] })).rows[0].c);
  const unique = num((await db.execute(`SELECT COUNT(DISTINCT ip_hash) AS c FROM visits WHERE ${HUMAN_UA}`)).rows[0].c);
  const byDay = (await db.execute({
    sql: `SELECT date(visited_at / 1000, 'unixepoch', '+330 minutes') AS date, COUNT(*) AS count
      FROM visits WHERE visited_at >= ? AND ${HUMAN_UA} GROUP BY date ORDER BY date ASC`,
    args: [thirtyDaysAgo],
  })).rows.map((r) => ({ date: r.date, count: num(r.count) }));

  res.json({
    total_visits: total,
    today_visits: today,
    unique_visitors: unique,
    visits_by_day: byDay,
  });
}));

app.get('/api/admin/catalog', requireAdmin, ah(async (req, res) => {
  const rows = (await db.execute('SELECT * FROM fabric_rows ORDER BY sort_order ASC, id ASC')).rows;
  res.json({ rows: rows.map(rowToJson) });
}));

// Build the canonical models array (any length) from the three parallel input arrays.
function buildModels(namesIn, imgsIn, pricesIn) {
  const names = Array.isArray(namesIn) && namesIn.length ? namesIn : MODEL_NAMES.slice();
  const imgs = Array.isArray(imgsIn) ? imgsIn : [];
  const prices = Array.isArray(pricesIn) ? pricesIn : [];
  const count = Math.max(names.length, imgs.length, prices.length, 4);
  const models = [];
  for (let i = 0; i < count; i++) {
    const rawName = typeof names[i] === 'string' ? names[i].trim() : '';
    const name = rawName || (i < MODEL_NAMES.length ? MODEL_NAMES[i] : `Model ${i + 1}`);
    models.push({ name, image_key: imgs[i] || '', price: prices[i] || '' });
  }
  return models;
}

app.post('/api/admin/catalog', requireAdmin, ah(async (req, res) => {
  const { fabric_name, fabric_image_url, model_names, model_image_urls, model_prices, category } = req.body || {};
  if (!fabric_name) return res.status(400).json({ error: 'fabric_name required' });
  const models = buildModels(model_names, model_image_urls, model_prices);
  const m = (i) => models[i] || { name: MODEL_NAMES[i] || `Model ${i + 1}`, image_key: '', price: '' };
  const nextOrder = num((await db.execute('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM fabric_rows')).rows[0].mx) + 1;
  const result = await db.execute({
    sql: `INSERT INTO fabric_rows
      (fabric_name, fabric_image_key, model_1_name, model_1_image_key, model_1_price,
       model_2_name, model_2_image_key, model_2_price, model_3_name, model_3_image_key, model_3_price,
       model_4_name, model_4_image_key, model_4_price, sort_order, models_json, category, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [fabric_name, fabric_image_url || '',
      m(0).name, m(0).image_key, m(0).price,
      m(1).name, m(1).image_key, m(1).price,
      m(2).name, m(2).image_key, m(2).price,
      m(3).name, m(3).image_key, m(3).price,
      nextOrder, JSON.stringify(models), cleanCategory(category), Math.floor(Date.now() / 1000)],
  });
  const row = (await db.execute({ sql: 'SELECT * FROM fabric_rows WHERE id = ?', args: [num(result.lastInsertRowid)] })).rows[0];
  res.json({ row: rowToJson(row) });
}));

app.put('/api/admin/catalog/:id', requireAdmin, ah(async (req, res) => {
  const id = Number(req.params.id);
  const { fabric_name, fabric_image_url, model_names, model_image_urls, model_prices, category } = req.body || {};
  const existing = (await db.execute({ sql: 'SELECT * FROM fabric_rows WHERE id = ?', args: [id] })).rows[0];
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // Only overwrite the category when the client actually sends one — other
  // admin clients (e.g. the website edit modal) don't send it and must not
  // reset a row's category back to the default.
  const newCategory = category !== undefined ? cleanCategory(category) : cleanCategory(existing.category);
  // Fall back to the row's existing full models (never truncate to 4 on a partial edit).
  const cur = rowModels(existing);
  const names = Array.isArray(model_names) && model_names.length ? model_names : cur.map(m => m.name);
  const imgs = Array.isArray(model_image_urls) && model_image_urls.length ? model_image_urls : cur.map(m => m.image_key);
  const prices = Array.isArray(model_prices) && model_prices.length ? model_prices : cur.map(m => m.price);
  const models = buildModels(names, imgs, prices);
  const m = (i) => models[i] || { name: MODEL_NAMES[i] || `Model ${i + 1}`, image_key: '', price: '' };
  await db.execute({
    sql: `UPDATE fabric_rows SET fabric_name=?, fabric_image_key=?,
      model_1_name=?, model_1_image_key=?, model_1_price=?,
      model_2_name=?, model_2_image_key=?, model_2_price=?,
      model_3_name=?, model_3_image_key=?, model_3_price=?,
      model_4_name=?, model_4_image_key=?, model_4_price=?,
      models_json=?, category=?, updated_at=? WHERE id=?`,
    args: [fabric_name ?? existing.fabric_name, fabric_image_url ?? existing.fabric_image_key,
      m(0).name, m(0).image_key, m(0).price, m(1).name, m(1).image_key, m(1).price,
      m(2).name, m(2).image_key, m(2).price, m(3).name, m(3).image_key, m(3).price,
      JSON.stringify(models), newCategory, Math.floor(Date.now() / 1000), id],
  });
  const row = (await db.execute({ sql: 'SELECT * FROM fabric_rows WHERE id = ?', args: [id] })).rows[0];
  res.json({ row: rowToJson(row) });
}));

// Put a whole fabric row on hold / release it (Stock Manager tick box).
// Held rows are hidden from the public website entirely; only the on_hold
// flag changes — sort_order and updated_at are never touched, so releasing
// restores the row to its exact original position.
app.post('/api/admin/catalog/:id/hold', requireAdmin, ah(async (req, res) => {
  const id = Number(req.params.id);
  const onHold = (req.body || {}).on_hold ? 1 : 0;
  const result = await db.execute({ sql: 'UPDATE fabric_rows SET on_hold = ? WHERE id = ?', args: [onHold, id] });
  if (!num(result.rowsAffected)) return res.status(404).json({ error: 'Not found' });
  const row = (await db.execute({ sql: 'SELECT * FROM fabric_rows WHERE id = ?', args: [id] })).rows[0];
  res.json({ row: rowToJson(row) });
}));

// Restore the 7 original seed fabrics (skips ones already present by name)
app.post('/api/admin/catalog/restore-seed', requireAdmin, ah(async (req, res) => {
  const existing = (await db.execute('SELECT fabric_name FROM fabric_rows')).rows.map(r => r.fabric_name);
  const toAdd = CATALOG_SEED.filter(s => !existing.includes(s.fabric));
  const maxOrder = num((await db.execute('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM fabric_rows')).rows[0].mx);
  let added = 0;
  for (const r of toAdd) {
    const ext = r.ext || 'jpg';
    const models = MODEL_NAMES.map((mn, i) => ({
      name: mn,
      image_key: `/images/catalog/${r.slug}-${MODEL_SLUGS[i]}.${ext}`,
      price: '',
    }));
    await db.execute({
      sql: `INSERT INTO fabric_rows
        (fabric_name, fabric_image_key, model_1_name, model_1_image_key, model_2_name, model_2_image_key,
         model_3_name, model_3_image_key, model_4_name, model_4_image_key, models_json, sort_order, category, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        r.fabric, `/images/catalog/${r.slug}-fabric.${ext}`,
        models[0].name, models[0].image_key, models[1].name, models[1].image_key,
        models[2].name, models[2].image_key, models[3].name, models[3].image_key,
        JSON.stringify(models), maxOrder + added + 1, 'Co-ord Sets', Math.floor(Date.now() / 1000),
      ],
    });
    added++;
  }
  res.json({ restored: added, total: toAdd.length });
}));

app.post('/api/admin/catalog/reorder', requireAdmin, ah(async (req, res) => {
  const { order } = req.body || {};
  if (!Array.isArray(order) || !order.length)
    return res.status(400).json({ error: 'order must be a non-empty array of row ids' });
  const ids = [];
  const seen = new Set();
  for (const v of order) {
    const id = Number(v);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id); ids.push(id);
  }
  if (!ids.length) return res.status(400).json({ error: 'no valid row ids in order' });
  const existingIds = new Set((await db.execute('SELECT id FROM fabric_rows')).rows.map(r => num(r.id)));
  const stmts = [];
  ids.forEach((id, idx) => { if (existingIds.has(id)) stmts.push({ sql: 'UPDATE fabric_rows SET sort_order = ? WHERE id = ?', args: [idx, id] }); });
  await execBatch(stmts);
  res.json({ ok: true });
}));

// Swap two rows' positions (owner re-ordering of the customer's mixed
// "All" view from the website Owner Mode). BOTH order keys move together —
// updated_at (All-view order) and sort_order (category-tab order) — so a
// reorder made anywhere shows up everywhere.
app.post('/api/admin/catalog/swap-updated', requireAdmin, ah(async (req, res) => {
  const { id_a, id_b } = req.body || {};
  const a = Number(id_a), b = Number(id_b);
  if (!Number.isInteger(a) || a <= 0 || !Number.isInteger(b) || b <= 0 || a === b)
    return res.status(400).json({ error: 'id_a and id_b must be two different row ids' });
  const ra = (await db.execute({ sql: 'SELECT updated_at, sort_order FROM fabric_rows WHERE id = ?', args: [a] })).rows[0];
  const rb = (await db.execute({ sql: 'SELECT updated_at, sort_order FROM fabric_rows WHERE id = ?', args: [b] })).rows[0];
  if (!ra || !rb) return res.status(404).json({ error: 'Not found' });
  let ua = ra.updated_at == null ? null : num(ra.updated_at);
  let ub = rb.updated_at == null ? null : num(rb.updated_at);
  // A NULL updated_at sorts as 0 (bottom of the All view). Anchor it just
  // below the other row first, so the swap still produces a strict order.
  if (ua === null && ub === null) { ua = Math.floor(Date.now() / 1000); ub = ua - 1; }
  else if (ua === null) ua = ub - 1;
  else if (ub === null) ub = ua - 1;
  const oa = num(ra.sort_order) || 0, ob = num(rb.sort_order) || 0;
  await execBatch([
    { sql: 'UPDATE fabric_rows SET updated_at = ?, sort_order = ? WHERE id = ?', args: [ub, ob, a] },
    { sql: 'UPDATE fabric_rows SET updated_at = ?, sort_order = ? WHERE id = ?', args: [ua, oa, b] },
  ]);
  res.json({ ok: true, rows: [{ id: a, updated_at: ub, sort_order: ob }, { id: b, updated_at: ua, sort_order: oa }] });
}));

// Swap two rows' positions (Stock Manager per-category re-order: the two
// rows are neighbours inside one category group). BOTH order keys move
// together — sort_order (category-tab order) and updated_at (the website
// "All" mixed view) — so the Stock Manager order is the order everywhere.
app.post('/api/admin/catalog/swap-order', requireAdmin, ah(async (req, res) => {
  const { id_a, id_b } = req.body || {};
  const a = Number(id_a), b = Number(id_b);
  if (!Number.isInteger(a) || a <= 0 || !Number.isInteger(b) || b <= 0 || a === b)
    return res.status(400).json({ error: 'id_a and id_b must be two different row ids' });
  const ra = (await db.execute({ sql: 'SELECT sort_order, updated_at FROM fabric_rows WHERE id = ?', args: [a] })).rows[0];
  const rb = (await db.execute({ sql: 'SELECT sort_order, updated_at FROM fabric_rows WHERE id = ?', args: [b] })).rows[0];
  if (!ra || !rb) return res.status(404).json({ error: 'Not found' });
  const oa = num(ra.sort_order) || 0, ob = num(rb.sort_order) || 0;
  let ua = ra.updated_at == null ? null : num(ra.updated_at);
  let ub = rb.updated_at == null ? null : num(rb.updated_at);
  if (ua === null && ub === null) { ua = Math.floor(Date.now() / 1000); ub = ua - 1; }
  else if (ua === null) ua = ub - 1;
  else if (ub === null) ub = ua - 1;
  await execBatch([
    { sql: 'UPDATE fabric_rows SET sort_order = ?, updated_at = ? WHERE id = ?', args: [ob, ub, a] },
    { sql: 'UPDATE fabric_rows SET sort_order = ?, updated_at = ? WHERE id = ?', args: [oa, ua, b] },
  ]);
  res.json({ ok: true, rows: [{ id: a, sort_order: ob, updated_at: ub }, { id: b, sort_order: oa, updated_at: ua }] });
}));

// Save the owner-chosen category order (Stock Manager group-heading arrows).
// Stored as a JSON array in site_content 'category_order'; the website's
// renderTabs and the Stock Manager group order both follow it, with any
// unlisted categories keeping first-appearance order after the listed ones.
app.post('/api/admin/category-order', requireAdmin, ah(async (req, res) => {
  const { order } = req.body || {};
  if (!Array.isArray(order)) return res.status(400).json({ error: 'order array required' });
  const seen = new Set();
  const clean = [];
  for (const v of order) {
    if (typeof v !== 'string') continue;
    const s = v.trim().slice(0, 40);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    clean.push(s);
    if (clean.length >= 50) break;
  }
  await db.execute({
    sql: 'INSERT INTO site_content (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    args: ['category_order', JSON.stringify(clean)],
  });
  res.json({ ok: true, order: clean });
}));

// Mark a whole fabric row sold out / back in stock (Stock Manager tick box).
// Only the sold_out flag changes — sort_order is never touched, so unticking
// restores the row to its exact original position on the website.
app.post('/api/admin/catalog/:id/sold-out', requireAdmin, ah(async (req, res) => {
  const id = Number(req.params.id);
  const soldOut = (req.body || {}).sold_out ? 1 : 0;
  const result = await db.execute({ sql: 'UPDATE fabric_rows SET sold_out = ?, on_hold = CASE WHEN ? = 1 THEN 0 ELSE on_hold END WHERE id = ?', args: [soldOut, soldOut, id] });
  if (!num(result.rowsAffected)) return res.status(404).json({ error: 'Not found' });
  const row = (await db.execute({ sql: 'SELECT * FROM fabric_rows WHERE id = ?', args: [id] })).rows[0];
  res.json({ row: rowToJson(row) });
}));

app.delete('/api/admin/catalog/:id', requireAdmin, ah(async (req, res) => {
  const result = await db.execute({ sql: 'DELETE FROM fabric_rows WHERE id = ?', args: [Number(req.params.id)] });
  res.json({ deleted: num(result.rowsAffected) });
}));

app.put('/api/admin/content', requireAdmin, ah(async (req, res) => {
  const { content } = req.body || {};
  if (!content || typeof content !== 'object') return res.status(400).json({ error: 'content object required' });
  await execBatch(Object.entries(content).map(([k, v]) => ({
    sql: 'INSERT INTO site_content (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
    args: [k, String(v ?? '')],
  })));
  res.json({ ok: true });
}));

// Upload an image: stored IN the database (images table) so it survives redeploys.
// Returns { url: '/api/img/<id>' } — the frontend stores this URL in the catalog row.
app.post('/api/admin/upload', requireAdmin, upload.single('image'), ah(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded' });
  const id = 'img_' + Date.now().toString(36) + '_' + crypto.randomBytes(6).toString('hex');
  const mime = req.file.mimetype || 'image/jpeg';
  await db.execute({
    sql: 'INSERT INTO images (id, data, mime, created_at) VALUES (?, ?, ?, ?)',
    args: [id, req.file.buffer.toString('base64'), mime, Date.now()],
  });
  res.json({ url: '/api/img/' + id });
  // Thumbnail rule: pre-generate the resized variants NOW so even the
  // first view of this photo is fast (thumbnails w=200, cards w=700).
  // Best-effort and after the response — if sharp is unavailable the
  // variants simply generate on first request, as before; an upload
  // never fails because of this.
  if (sharpLib) {
    (async function () {
      try {
        await ensureVariantsTable();
        for (const w of [200, 700]) {
          try {
            const out = await sharpLib(req.file.buffer)
              .rotate()
              .resize({ width: w, withoutEnlargement: true })
              .jpeg({ quality: 78 })
              .toBuffer();
            await db.execute({ sql: 'INSERT OR REPLACE INTO image_variants (vkey, data, mime) VALUES (?, ?, ?)', args: [id + '@w' + w, out.toString('base64'), 'image/jpeg'] });
          } catch (e) { /* one size failing must not stop the other */ }
        }
      } catch (e) { /* variants are an optimisation, never an upload failure */ }
    })();
  }
}));

// Serve an uploaded image from the database.
// Optional ?w=<px> serves a resized JPEG variant (generated once with
// sharp, then cached in image_variants) so catalog cards stop downloading
// multi-MB originals on a first visit. No w = the full original (zoom).
// If sharp is unavailable the original is served — the site never breaks.
let sharpLib = null;
try { sharpLib = require('sharp'); } catch (e) { sharpLib = null; }
let variantsTableReady = null;
function ensureVariantsTable() {
  if (!variantsTableReady) {
    variantsTableReady = db.execute('CREATE TABLE IF NOT EXISTS image_variants (vkey TEXT PRIMARY KEY, data TEXT, mime TEXT)').catch(function () {});
  }
  return variantsTableReady;
}
app.get('/api/img/:id', ah(async (req, res) => {
  const id = String(req.params.id || '').slice(0, 128);
  const w = Math.floor(Number(req.query.w) || 0);
  if (sharpLib && w >= 50 && w <= 2000) {
    await ensureVariantsTable();
    const vkey = id + '@w' + w;
    const vrow = (await db.execute({ sql: 'SELECT data, mime FROM image_variants WHERE vkey = ?', args: [vkey] })).rows[0];
    if (vrow && vrow.data) {
      res.set('Content-Type', vrow.mime || 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(Buffer.from(vrow.data, 'base64'));
    }
    const orow = (await db.execute({ sql: 'SELECT data, mime FROM images WHERE id = ?', args: [id] })).rows[0];
    if (!orow || !orow.data) return res.status(404).end();
    try {
      const out = await sharpLib(Buffer.from(orow.data, 'base64'))
        .rotate()
        .resize({ width: w, withoutEnlargement: true })
        .jpeg({ quality: 78 })
        .toBuffer();
      db.execute({ sql: 'INSERT OR REPLACE INTO image_variants (vkey, data, mime) VALUES (?, ?, ?)', args: [vkey, out.toString('base64'), 'image/jpeg'] }).catch(function () {});
      res.set('Content-Type', 'image/jpeg');
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(out);
    } catch (e) { /* fall through to the original below */ }
    res.set('Content-Type', orow.mime || 'image/jpeg');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res.send(Buffer.from(orow.data, 'base64'));
  }
  const row = (await db.execute({ sql: 'SELECT data, mime FROM images WHERE id = ?', args: [id] })).rows[0];
  if (!row || !row.data) return res.status(404).end();
  res.set('Content-Type', row.mime || 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(Buffer.from(row.data, 'base64'));
}));

// AI fabric-name suggestion (Google Gemini). Never logs or exposes the API key.
app.post('/api/admin/suggest-name', requireAdmin, ah(async (req, res) => {
  try {
    if (!GEMINI_API_KEY) {
      return res.status(503).json({ error: 'AI name suggestion is not set up yet. Add GEMINI_API_KEY in Render → Environment.' });
    }
    const { image_url, image_preview } = req.body || {};
    let buf;
    let mime = 'image/jpeg';
    let ext = '.jpg';
    if (image_preview && typeof image_preview === 'string' && image_preview.length > 100) {
      // Client sent a small preview (original file untouched on disk)
      try { buf = Buffer.from(image_preview, 'base64'); }
      catch (e) { return res.status(400).json({ error: 'Invalid preview data.' }); }
    } else if (image_url && typeof image_url === 'string' && image_url.startsWith('/api/img/')) {
      // Image stored in the database
      const imgId = image_url.slice('/api/img/'.length).split(/[/?#]/)[0].slice(0, 128);
      const imgRow = (await db.execute({ sql: 'SELECT data, mime FROM images WHERE id = ?', args: [imgId] })).rows[0];
      if (!imgRow || !imgRow.data) return res.status(404).json({ error: 'Image not found. Please upload again.' });
      buf = Buffer.from(imgRow.data, 'base64');
      mime = imgRow.mime || 'image/jpeg';
      ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
    } else if (image_url && typeof image_url === 'string' && image_url.startsWith('/images/uploads/')) {
      // Legacy disk uploads (local dev only — Render's disk is ephemeral)
      const resolved = path.resolve(path.join(__dirname, 'public', image_url));
      const uploadsRoot = path.resolve(uploadDir);
      if (!resolved.startsWith(uploadsRoot + path.sep)) {
        return res.status(400).json({ error: 'Invalid image path.' });
      }
      try { buf = fs.readFileSync(resolved); }
      catch (e) { return res.status(404).json({ error: 'Image file not found. Please upload again.' }); }
      ext = path.extname(resolved).toLowerCase();
      mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    } else {
      return res.status(400).json({ error: 'Upload a fabric photo first.' });
    }
    if (buf.length > 12 * 1024 * 1024) {
      return res.status(400).json({ error: 'Image is too large for AI analysis.' });
    }
    const prompt = "This is a fabric print photo for a women's clothing brand. Suggest a short, elegant fabric name in the format '[Color] [Color] [Pattern] Print' (e.g., 'Magenta Golden Floral Print'). Return ONLY the name, nothing else.";

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    let apiRes;
    // First, discover available models
    let modelsToTry = ['gemini-2.0-flash', 'gemini-1.5-flash'];
    try {
      const listRes = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(GEMINI_API_KEY),
        { signal: controller.signal }
      );
      if (listRes.ok) {
        const listData = await listRes.json();
        const available = (listData.models || [])
          .map(m => (m.name || '').replace('models/', ''))
          .filter(n => n && /flash/i.test(n));
        if (available.length) modelsToTry = available.slice(0, 3);
        console.error('Available flash models:', modelsToTry.join(', '));
      }
    } catch (e) { console.error('Model list failed, using defaults'); }
    let lastStatus = 0;
    try {
      for (const model of modelsToTry) {
        apiRes = await fetch(
          'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + encodeURIComponent(GEMINI_API_KEY),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: buf.toString('base64') } }] }],
            generationConfig: { maxOutputTokens: 40, temperature: 0.4 },
            safetySettings: [
              { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
              { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
              { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
              { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' }
            ],
          }),
          signal: controller.signal,
          }
        );
        lastStatus = apiRes.status;
        if (apiRes.ok) break;
      }
    } finally {
      clearTimeout(timer);
    }
    if (!apiRes.ok) {
      let errBody = '';
      try { errBody = await apiRes.text(); } catch (e) {}
      console.error('Gemini API error, status:', apiRes.status, 'body:', errBody.slice(0, 500));
      return res.status(502).json({ error: 'AI service error (code ' + apiRes.status + '). Please check API key and try again.' });
    }
    const data = await apiRes.json();
    console.error('Gemini response:', JSON.stringify(data).slice(0, 1000));
    let text = '';
    try {
      const cands = data.candidates || [];
      for (const c of cands) {
        const parts = (c.content && c.content.parts) || [];
        for (const p of parts) { if (p.text) text += p.text; }
      }
      text = text.trim();
      // Check for blocked content
      if (!text && cands[0] && cands[0].finishReason) {
        console.error('Finish reason:', cands[0].finishReason);
      }
    } catch (e) { console.error('Parse error:', e.message); text = ''; }
    if (!text) return res.status(502).json({ error: 'AI returned no name. Please try again.' });
    const name = text.split('\n')[0].trim().replace(/^["'“”]+|["'“”]+$/g, '').slice(0, 80);
    res.json({ name });
  } catch (e) {
    console.error('suggest-name failed:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Could not suggest a name. Please try again.' });
  }
}));

// Health check
app.get('/api/health', (req, res) => res.json({ ok: true }));

// Stock management page (owner-only; the page itself gates on the admin token)
app.get('/stock', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'stock.html'));
});

// SPA fallback
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// JSON error handler (must be last — catches async errors and multer errors)
app.use((err, req, res, next) => {
  console.error('Request error:', err && err.message ? err.message : err);
  if (res.headersSent) return next(err);
  res.status(err.status || 400).json({ error: err.message || 'Request failed' });
});

// Start only after the database (schema + seed + migration) is ready
initDb()
  .then(() => app.listen(PORT, () => console.log(`ASAL by Aash listening on port ${PORT}`)))
  .catch((e) => { console.error('Database init failed:', e); process.exit(1); });
