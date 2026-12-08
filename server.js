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
  CREATE TABLE IF NOT EXISTS contacts (
    user_id INTEGER NOT NULL REFERENCES users(id),
    contact_id INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id, contact_id)
  );
  CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL REFERENCES users(id),
    to_id INTEGER NOT NULL REFERENCES users(id),
    content TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages (from_id, to_id, id);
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

// ---------- Contactos ----------
function isContact(userId, contactId) {
  return !!db.prepare('SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?').get(userId, contactId);
}
function contactsOf(userId) {
  return db.prepare(
    `SELECT u.id, u.username, u.color FROM contacts c JOIN users u ON u.id = c.contact_id
     WHERE c.user_id = ? ORDER BY u.username COLLATE NOCASE`
  ).all(userId).map((u) => ({ ...u, online: online.has(u.id) }));
}

app.get('/api/contacts', auth, (req, res) => res.json(contactsOf(req.user.id)));

// Buscar usuarios por nombre para añadirlos (no devuelve al propio usuario)
app.get('/api/users', auth, (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 1 || q.length > 20) return res.json([]);
  const rows = db.prepare(
    `SELECT id, username, color FROM users WHERE username LIKE ? ESCAPE '\\' AND id <> ?
     ORDER BY username COLLATE NOCASE LIMIT 10`
  ).all(q.replace(/[\\%_]/g, '\\$&') + '%', req.user.id);
  res.json(rows.map((u) => ({ ...u, isContact: isContact(req.user.id, u.id) })));
});

// Añadir contacto por nombre de usuario. La relación es mutua: los dos se ven en su lista.
app.post('/api/contacts', auth, (req, res) => {
  const username = String((req.body || {}).username || '').trim();
  const other = db.prepare('SELECT id, username, color FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (!other) return res.status(404).json({ error: 'No existe ningún usuario con ese nombre.' });
  if (other.id === req.user.id) return res.status(400).json({ error: 'No puedes añadirte a ti mismo.' });
  if (isContact(req.user.id, other.id)) return res.status(409).json({ error: 'Ya está en tus contactos.' });
  const ins = db.prepare('INSERT OR IGNORE INTO contacts (user_id, contact_id) VALUES (?, ?)');
  ins.run(req.user.id, other.id);
  const added = ins.run(other.id, req.user.id).changes > 0;
  if (added) io.to('user:' + other.id).emit('contact:new', { ...req.user, online: online.has(req.user.id) });
  res.status(201).json({ ...other, online: online.has(other.id) });
});

// Eliminar contacto (solo de la propia lista; el historial se conserva)
app.delete('/api/contacts/:id', auth, (req, res) => {
  const r = db.prepare('DELETE FROM contacts WHERE user_id = ? AND contact_id = ?').run(req.user.id, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Ese usuario no está en tus contactos.' });
  res.json({ ok: true });
});

// ---------- Mensajes privados ----------
const DM_SELECT = `SELECT d.id, d.from_id, d.to_id, d.content, d.created_at, u.username, u.color
  FROM direct_messages d JOIN users u ON u.id = d.from_id`;
function dmOut(row) {
  return { id: row.id, fromId: row.from_id, toId: row.to_id, content: row.content, createdAt: row.created_at,
           user: { id: row.from_id, username: row.username, color: row.color } };
}

app.get('/api/dm/:userId/messages', auth, (req, res) => {
  const other = Number(req.params.userId);
  if (!isContact(req.user.id, other)) return res.status(403).json({ error: 'Solo puedes ver conversaciones con tus contactos.' });
  const rows = db.prepare(
    `${DM_SELECT} WHERE (d.from_id = ? AND d.to_id = ?) OR (d.from_id = ? AND d.to_id = ?) ORDER BY d.id DESC LIMIT 100`
  ).all(req.user.id, other, other, req.user.id);
  res.json(rows.reverse().map(dmOut));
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
  socket.join('user:' + user.id); // sala personal para mensajes privados y avisos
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

  socket.on('dm:send', (payload, ack) => {
    const toId = Number(payload && payload.toId);
    const content = String((payload && payload.content) || '').trim();
    if (!content || content.length > 2000) return ack && ack({ error: 'Mensaje vacío o demasiado largo (máx. 2000).' });
    if (!isContact(user.id, toId)) return ack && ack({ error: 'Solo puedes escribir a tus contactos.' });
    const r = db.prepare('INSERT INTO direct_messages (from_id, to_id, content) VALUES (?, ?, ?)').run(user.id, toId, content);
    const msg = dmOut(db.prepare(`${DM_SELECT} WHERE d.id = ?`).get(Number(r.lastInsertRowid)));
    io.to('user:' + user.id).to('user:' + toId).emit('dm:new', msg);
    ack && ack({ ok: true });
  });

  socket.on('dm:typing', (toId) => {
    if (isContact(user.id, Number(toId))) socket.to('user:' + Number(toId)).emit('dm:typing', { fromId: user.id, username: user.username });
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
