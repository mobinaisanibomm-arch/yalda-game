// سرور بازی جایزه‌دار یلدا: ثبت بازی‌ها، محدودیت ۲ بار برای هر شماره، جدول ۳ نفر برتر
const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || "./game.db"; // روی Render حتماً مسیر دیسک پایدار بدهید
const ADMIN_KEY = process.env.ADMIN_KEY || ""; // برای دیدن شماره کامل برندگان
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";

const MAX_PRIZE_PLAYS = 2;
const GAME_SECONDS = 20;
const MIN_ELAPSED_MS = (GAME_SECONDS - 2) * 1000; // کمی تلورانس برای تاخیر شبکه
const MAX_ELAPSED_MS = 120 * 1000;
const MAX_SCORE = 1000; // سقف منطقی: حداکثر ۶۴ میوه (هر ۳۲۰ میلی‌ثانیه) × ۱۵ امتیاز

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS plays (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT NOT NULL,
    token TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    score INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_plays_phone ON plays(phone);
`);

function normalizePhone(raw) {
  let p = String(raw || "")
    .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[\s\-()+]/g, "");
  if (p.startsWith("0098")) p = "0" + p.slice(4);
  else if (p.startsWith("98")) p = "0" + p.slice(2);
  else if (p.startsWith("9")) p = "0" + p;
  return /^09\d{9}$/.test(p) ? p : null;
}

const mask = (p) => `${p.slice(0, 4)}***${p.slice(7)}`;

// بهترین امتیاز هر شماره؛ مساوی شد، کسی که زودتر به آن امتیاز رسیده بالاتر است
const bestPerPhone = db.prepare(`
  SELECT phone, score, finished_at FROM (
    SELECT phone, score, finished_at,
           ROW_NUMBER() OVER (PARTITION BY phone ORDER BY score DESC, finished_at ASC) AS rn
    FROM plays WHERE finished_at IS NOT NULL
  ) WHERE rn = 1
  ORDER BY score DESC, finished_at ASC
`);

const countPlays = db.prepare("SELECT COUNT(*) AS c FROM plays WHERE phone = ?");
const insertPlay = db.prepare(
  "INSERT INTO plays (phone, token, started_at) VALUES (?, ?, ?)",
);
const getPlay = db.prepare("SELECT * FROM plays WHERE id = ?");
const finishPlay = db.prepare(
  "UPDATE plays SET finished_at = ?, score = ? WHERE id = ? AND finished_at IS NULL",
);

// شروع بازی و شمارش فرصت‌ها در یک تراکنش تا با درخواست همزمان دور زده نشود
const startTx = db.transaction((phone) => {
  const used = countPlays.get(phone).c;
  if (used >= MAX_PRIZE_PLAYS) return null;
  const token = crypto.randomBytes(24).toString("hex");
  const info = insertPlay.run(phone, token, Date.now());
  return { playId: Number(info.lastInsertRowid), token, attemptsLeft: MAX_PRIZE_PLAYS - used - 1 };
});

const app = express();
app.set("trust proxy", 1);
app.use(cors({ origin: ALLOWED_ORIGIN }));
app.use(express.json({ limit: "2kb" }));

// محدودیت ساده تعداد درخواست برای هر IP (سخاوتمندانه، چون ممکن است همه از یک وای‌فای بازی کنند)
const hits = new Map();
app.use((req, res, next) => {
  const now = Date.now();
  const rec = hits.get(req.ip) || { n: 0, t: now };
  if (now - rec.t > 60_000) { rec.n = 0; rec.t = now; }
  rec.n += 1;
  hits.set(req.ip, rec);
  if (rec.n > 120) return res.status(429).json({ message: "درخواست زیاد است؛ کمی صبر کنید." });
  next();
});
setInterval(() => hits.clear(), 10 * 60_000).unref();

app.post("/game/start", (req, res) => {
  const phone = normalizePhone(req.body && req.body.phone);
  if (!phone) return res.status(400).json({ message: "شماره موبایل معتبر نیست." });

  const result = startTx(phone);
  if (!result) {
    return res.status(403).json({
      message: "فرصت‌های جایزه‌دار این شماره تمام شده است. بازی تفریحی همچنان باز است!",
    });
  }
  res.json(result);
});

app.post("/game/finish", (req, res) => {
  const { playId, token, score } = req.body || {};
  const play = Number.isInteger(playId) ? getPlay.get(playId) : null;

  if (!play || typeof token !== "string" || token.length !== play.token.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(play.token))) {
    return res.status(400).json({ message: "بازی نامعتبر است." });
  }
  if (play.finished_at) return res.status(409).json({ message: "امتیاز این بازی قبلاً ثبت شده است." });

  const now = Date.now();
  const elapsed = now - play.started_at;
  if (!Number.isInteger(score) || score < 0 || score > MAX_SCORE ||
      elapsed < MIN_ELAPSED_MS || elapsed > MAX_ELAPSED_MS) {
    return res.status(400).json({ message: "امتیاز نامعتبر است و ثبت نشد." });
  }

  finishPlay.run(now, score, playId);

  const board = bestPerPhone.all();
  const idx = board.findIndex((r) => r.phone === play.phone);
  const used = countPlays.get(play.phone).c;
  res.json({
    score,
    best: idx >= 0 ? board[idx].score : score,
    rank: idx + 1,
    attemptsLeft: Math.max(0, MAX_PRIZE_PLAYS - used),
  });
});

app.get("/game/leaderboard", (req, res) => {
  const top = bestPerPhone.all().slice(0, 3).map((r, i) => ({
    rank: i + 1,
    phone: mask(r.phone),
    score: r.score,
  }));
  res.json({ top });
});

// فقط برای شما: شماره کامل ۳ نفر برتر. هدر x-admin-key لازم است.
app.get("/admin/winners", (req, res) => {
  const key = String(req.get("x-admin-key") || "");
  if (!ADMIN_KEY || key.length !== ADMIN_KEY.length ||
      !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY))) {
    return res.status(401).json({ message: "unauthorized" });
  }
  res.json({ winners: bestPerPhone.all().slice(0, 3).map((r, i) => ({ rank: i + 1, phone: r.phone, score: r.score })) });
});

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`game server on :${PORT}`));
