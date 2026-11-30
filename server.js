// Signaling server + static file host.
// The server ONLY introduces peers so their WebRTC links can open.
// Chat messages never pass through here: they travel peer-to-peer over data channels.

import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PORT = Number(process.env.PORT) || 3000;
const ROOM_KEY = process.env.ROOM_KEY || 'change-me'; // shared room password
const MAX_USERS = 2;   // two chat users
const MAX_DISPLAYS = 1; // one Raspberry Pi display

const here = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.static(join(here, 'public')));

const server = createServer(app);
const wss = new WebSocketServer({ server });

// id -> { id, name, role, ws }
const peers = new Map();
let nextId = 1;

const send = (ws, obj) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
};
const publicInfo = (p) => ({ id: p.id, name: p.name, role: p.role });
const log = (...args) => console.log(new Date().toISOString(), ...args);

function removePeer(id, reason) {
  const peer = peers.get(id);
  if (!peer) return;
  peers.delete(id);
  log(`left: ${peer.name} (${peer.role}) - ${reason}`);
  for (const other of peers.values()) send(other.ws, { type: 'peer-left', id });
}

wss.on('connection', (ws, req) => {
  let me = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(ws, { type: 'error', reason: 'bad-json' });
    }

    if (msg.type === 'join') {
      const name = String(msg.name || '').trim().slice(0, 32);
      const role = msg.role === 'display' ? 'display' : 'user';

      if (msg.key !== ROOM_KEY) {
        log(`rejected join from ${req.socket.remoteAddress}: wrong room key`);
        send(ws, { type: 'error', reason: 'wrong-key' });
        return ws.close();
      }
      if (!name) return send(ws, { type: 'error', reason: 'name-required' });

      // Same name rejoining (e.g. after a Wi-Fi drop) replaces the old connection.
      for (const p of peers.values()) {
        if (p.name.toLowerCase() === name.toLowerCase()) {
          removePeer(p.id, 'replaced by reconnect');
          p.ws.close();
        }
      }

      const count = [...peers.values()].filter((p) => p.role === role).length;
      if ((role === 'user' && count >= MAX_USERS) || (role === 'display' && count >= MAX_DISPLAYS)) {
        send(ws, { type: 'error', reason: 'room-full' });
        return ws.close();
      }

      me = { id: String(nextId++), name, role, ws };
      const existing = [...peers.values()].map(publicInfo);
      peers.set(me.id, me);
      log(`joined: ${name} (${role}) id=${me.id}`);

      // The newcomer starts the WebRTC offer to everyone already in the room.
      send(ws, { type: 'welcome', id: me.id, peers: existing });
      for (const other of peers.values()) {
        if (other.id !== me.id) send(other.ws, { type: 'peer-joined', peer: publicInfo(me) });
      }
      return;
    }

    if (!me) return send(ws, { type: 'error', reason: 'join-first' });

    if (msg.type === 'signal') {
      const target = peers.get(String(msg.to));
      if (target) send(target.ws, { type: 'signal', from: me.id, data: msg.data });
    }
  });

  ws.on('close', () => {
    if (me && peers.get(me.id)?.ws === ws) removePeer(me.id, 'disconnected');
  });
});

server.listen(PORT, () => {
  log(`Server running on http://localhost:${PORT}`);
  log(`Chat page:    http://<this-computer-ip>:${PORT}/`);
  log(`Display page: http://localhost:${PORT}/display.html (open on the Pi itself)`);
  if (ROOM_KEY === 'change-me') log('WARNING: using default room key. Set ROOM_KEY to something private.');
});
