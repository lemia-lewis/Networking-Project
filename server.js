import { randomUUID } from 'node:crypto';
import dotenv from 'dotenv';
import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('./.env', import.meta.url)), quiet: true });
const key = process.env.ROOM_KEY;
if (!key?.trim() || key === 'change-me') {
  console.error('Set a private ROOM_KEY in .env or the server environment before starting.');
  process.exit(1);
}

const app = express();
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url))));
const server = createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 8192 });
const peers = new Map();
const rooms = new Set(['General']);
const history = [];
let mode = 'relay';
let generation = 0;
let nextId = 1;

function send(ws, data) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));
}
function broadcast(data, except) {
  for (const ws of peers.values()) if (ws !== except) send(ws, data);
}
function trace(from, to, data) {
  console.log(JSON.stringify({ time: new Date(), from, to, data }));
}

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) ws.terminate();
    else {
      ws.alive = false;
      ws.ping();
    }
  }
}, 25000);
wss.on('close', () => clearInterval(heartbeat));

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('error', () => ws.terminate());
  const error = reason => send(ws, { type: 'error', reason });
  function refuse(reason) {
    error(reason);
    ws.close(4001, reason);
  }
  ws.on('message', raw => {
    if (ws.readyState !== ws.OPEN) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return error('bad-json'); }
    const me = ws.info;
    if (!me) {
      if (msg?.type !== 'join') return refuse('join-first');
      if (msg.key !== key) return refuse('wrong-key');
      const name = String(msg.name || '').trim().slice(0, 32);
      if (!name) return refuse('name-required');
      const role = msg.role === 'display' ? 'display' : 'user';
      const previous = [...peers.values()].find(p => p.info.name.toLowerCase() === name.toLowerCase());
      if (previous) {
        if (previous.resume !== msg.resume || previous.info.role !== role) return refuse('name-in-use');
        peers.delete(previous.info.id);
        broadcast({ type: 'peer-left', id: previous.info.id });
        previous.terminate();
      }
      ws.resume = previous?.resume ?? randomUUID();
      const existing = [...peers.values()].map(p => p.info);
      if (role === 'display' && existing.some(p => p.role === role)) return refuse('display-in-use');
      ws.info = { id: String(nextId++), name, role, room: rooms.has(msg.room) ? msg.room : 'General' };
      peers.set(ws.info.id, ws);
      trace(ws.info, 'server', { type: 'join' });
      send(ws, { type: 'welcome', mode, generation, resume: ws.resume, self: ws.info, peers: existing, rooms: [...rooms],
        history: mode === 'relay' && role === 'user' ? history : [] });
      broadcast({ type: 'peer-joined', peer: ws.info }, ws);
      return;
    }
    const user = me.role === 'user';
    if (user && (msg?.type === 'create-room' || msg?.type === 'switch-room')) {
      const room = typeof msg.room === 'string' && msg.room.trim();
      if (!room || room.length > 32) return error('invalid-room');
      if (msg.type === 'create-room') {
        if ([...rooms].some(r => r.toLowerCase() === room.toLowerCase())) return error('room-exists');
        if (rooms.size >= 100) return error('room-limit');
        rooms.add(room);
      }
      if (!rooms.has(room)) return error('unknown-room');
      me.room = room;
      trace(me, 'server', { type: msg.type, room });
      broadcast({ type: 'room', peer: me });
      return;
    }
    if (user && msg?.type === 'transport') {
      if (!['relay', 'rtc'].includes(msg.mode)) return error('invalid-mode');
      if (mode !== msg.mode) {
        mode = msg.mode;
        generation++;
        trace(me, 'all', { type: 'transport', mode });
        broadcast({ type: 'transport', mode, generation });
      } else send(ws, { type: 'transport', mode, generation });
      return;
    }
    if (mode === 'rtc') {
      if (msg?.type !== 'signal') return error('relay-disabled');
      const target = peers.get(msg.to);
      if (target && target !== ws && msg.generation === generation) {
        send(target, { type: 'signal', from: me.id, generation, data: msg.data });
      }
      return;
    }
    if (user && msg?.type === 'chat') {
      if (typeof msg.id !== 'string' || !msg.id || msg.id.length > 80 ||
          typeof msg.text !== 'string' || !msg.text.trim() || msg.text.length > 280) return error('invalid-chat');
      const data = { type: 'chat', id: msg.id, text: msg.text, priority: msg.priority === 'high' ? 'high' : 'normal' };
      if (!history.some(h => h.data.id === data.id && h.from.name === me.name)) {
        const frame = { type: 'message', from: { ...me }, data };
        history.push(frame);
        if (history.length > 100) history.shift();
        trace(me, 'all', data);
        broadcast(frame, ws);
      }
      return send(ws, { type: 'accepted', id: data.id });
    }
    const target = peers.get(msg?.to);
    const data = msg?.data;
    if (!target || msg.type !== 'direct') return error('invalid-target');
    const toUser = target.info.role === 'user';
    const allowed = toUser ? ['ack', ...(!user ? ['heard','reject','device-status'] : [])] : user ? ['device'] : [];
    if (!allowed.includes(data?.type)) return error('invalid-type');
    trace(me, target.info, data);
    send(target, { type: 'message', from: me, data });
  });
  ws.on('close', () => {
    if (!ws.info || !peers.delete(ws.info.id)) return;
    trace(ws.info, 'server', { type: 'leave' });
    broadcast({ type: 'peer-left', id: ws.info.id });
  });
});

server.listen(Number(process.env.PORT ?? 3000), () => {
  console.log('Chat server http://localhost:' + server.address().port);
});
