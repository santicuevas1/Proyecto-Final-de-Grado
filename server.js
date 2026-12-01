// Lumo - servidor del chat (Incremento 1)
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { Server } = require('socket.io');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 4300;
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'lumo.db');

// ---------- Base de datos ----------
const db = new DatabaseSync(DB_FILE);
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    color TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id INTEGER NOT NULL REFERENCES channels(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);
if (db.prepare('SELECT COUNT(*) AS n FROM channels').get().n === 0) {
  const ins = db.prepare('INSERT INTO channels (name) VALUES (?)');
  ['general', 'juegos', 'clase'].forEach((n) => ins.run(n));
}

// Tonos con buen contraste tanto en el tema claro como en el oscuro
const COLORS = ['#7c5cff', '#e0457b', '#1f9d55', '#d97706', '#dc2626', '#2563eb', '#c026d3', '#0891b2'];

// ---------- Utilidades ----------
function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function validName(s) { return typeof s === 'string' && /^[a-zA-Z0-9_]{3,20}$/.test(s); }
function validChannel(s) { return typeof s === 'string' && /^[a-z0-9-]{2,24}$/.test(s); }
function userByToken(token) {
  if (!token) return null;
  return db.prepare(
    'SELECT u.id, u.username, u.color FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'
  ).get(token) || null;
}
function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id) VALUES (?, ?)').run(token, userId);
  return token;
}
function messageOut(row) {
  return { id: row.id, channelId: row.channel_id, content: row.content, createdAt: row.created_at,
           user: { id: row.user_id, username: row.username, color: row.color } };
}

// ---------- API HTTP ----------
const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.post('/api/register', (req, res) => {
  const { username, password } = req.body || {};
  if (!validName(username)) return res.status(400).json({ error: 'Usuario: 3-20 caracteres (letras, números o _).' });
  if (typeof password !== 'string' || password.length < 6) return res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres.' });
  if (db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE').get(username))
    return res.status(409).json({ error: 'Ese nombre de usuario ya existe.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const color = COLORS[Math.floor(Math.random() * COLORS.length)];
  const r = db.prepare('INSERT INTO users (username, password_hash, salt, color) VALUES (?, ?, ?, ?)')
    .run(username, hashPassword(password, salt), salt, color);
  res.status(201).json({ token: newSession(Number(r.lastInsertRowid)), user: { id: Number(r.lastInsertRowid), username, color } });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = typeof username === 'string' ? db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) : null;
  if (!u || typeof password !== 'string') return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  const a = Buffer.from(hashPassword(password, u.salt), 'hex');
  const b = Buffer.from(u.password_hash, 'hex');
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  res.json({ token: newSession(u.id), user: { id: u.id, username: u.username, color: u.color } });
});

app.post('/api/logout', (req, res) => {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.json({ ok: true });
});

function auth(req, res, next) {
  const user = userByToken((req.headers.authorization || '').replace('Bearer ', ''));
  if (!user) return res.status(401).json({ error: 'Sesión no válida.' });
  req.user = user;
  next();
}

app.get('/api/me', auth, (req, res) => res.json({ user: req.user }));
app.get('/api/channels', auth, (req, res) => res.json(db.prepare('SELECT id, name FROM channels ORDER BY id').all()));

app.post('/api/channels', auth, (req, res) => {
  const name = String((req.body || {}).name || '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!validChannel(name)) return res.status(400).json({ error: 'Nombre de canal: 2-24 caracteres (a-z, 0-9 y guiones).' });
  if (db.prepare('SELECT 1 FROM channels WHERE name = ?').get(name)) return res.status(409).json({ error: 'Ese canal ya existe.' });
  const r = db.prepare('INSERT INTO channels (name) VALUES (?)').run(name);
  const channel = { id: Number(r.lastInsertRowid), name };
  io.emit('channel:new', channel);
  res.status(201).json(channel);
});

app.get('/api/channels/:id/messages', auth, (req, res) => {
  const rows = db.prepare(
    `SELECT m.id, m.channel_id, m.content, m.created_at, u.id AS user_id, u.username, u.color
     FROM messages m JOIN users u ON u.id = m.user_id
     WHERE m.channel_id = ? ORDER BY m.id DESC LIMIT 100`
  ).all(Number(req.params.id));
  res.json(rows.reverse().map(messageOut));
});

// ---------- Tiempo real ----------
const online = new Map(); // userId -> { user, count }
function broadcastOnline() {
  io.emit('presence', [...online.values()].map((o) => o.user));
}

io.use((socket, next) => {
  const user = userByToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!user) return next(new Error('unauthorized'));
  socket.data.user = user;
  next();
});

io.on('connection', (socket) => {
  const user = socket.data.user;
  const entry = online.get(user.id) || { user, count: 0 };
  entry.count++;
  online.set(user.id, entry);
  broadcastOnline();

  socket.on('channel:join', (channelId) => {
    for (const room of socket.rooms) if (room.startsWith('ch:')) socket.leave(room);
    socket.join('ch:' + Number(channelId));
  });

  socket.on('message:send', (payload, ack) => {
    const channelId = Number(payload && payload.channelId);
    const content = String((payload && payload.content) || '').trim();
    if (!content || content.length > 2000) return ack && ack({ error: 'Mensaje vacío o demasiado largo (máx. 2000).' });
    if (!db.prepare('SELECT 1 FROM channels WHERE id = ?').get(channelId)) return ack && ack({ error: 'Canal no encontrado.' });
    const r = db.prepare('INSERT INTO messages (channel_id, user_id, content) VALUES (?, ?, ?)').run(channelId, user.id, content);
    const row = db.prepare(
      `SELECT m.id, m.channel_id, m.content, m.created_at, u.id AS user_id, u.username, u.color
       FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`
    ).get(Number(r.lastInsertRowid));
    io.to('ch:' + channelId).emit('message:new', messageOut(row));
    ack && ack({ ok: true });
  });

  socket.on('typing', (channelId) => {
    socket.to('ch:' + Number(channelId)).emit('typing', { channelId: Number(channelId), username: user.username });
  });

  socket.on('disconnect', () => {
    const e = online.get(user.id);
    if (e && --e.count <= 0) online.delete(user.id);
    broadcastOnline();
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Lumo escuchando en http://localhost:${PORT}`));
}
module.exports = { server, io, db };
