// Chat page for the two users (lab laptops).
// Each message goes to BOTH other peers: the other user and the Raspberry Pi display.
// Message types on the data channel:
//   chat  { type, id, text, priority }  - a chat message
//   ack   { type, id }                  - "I received it" (gives Delivered + RTT)
//   heard { type, id }                  - from the display: someone pressed the Got it button
//   reject{ type, id, reason }          - from the display: queue full, not announced

import { Mesh, EventLog, makeId } from './mesh.js';

const $ = (id) => document.getElementById(id);
const outbox = new Map(); // my messages: id -> { id, text, priority, sentAt, sendTimes, delivered, heard, rejected, el }
const seen = new Set();   // ids of messages I've already shown (duplicate protection)
const log = new EventLog(['event', 'message_id', 'peer', 'priority', 'rtt_ms', 'press_to_heard_ms']);
let mesh;

// Remember the name between visits (storage can fail in some browsers, so it's optional).
try {
  $('name').value = localStorage.getItem('chat-name') || '';
} catch {}

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  try {
    localStorage.setItem('chat-name', name);
  } catch {}
  mesh = new Mesh({
    name,
    role: 'user',
    key: $('key').value,
    onMessage: handleMessage,
    onPeerOpen: resendUndelivered,
    onPeersChanged: renderPeers,
    onStatus: setStatus,
  });
  mesh.connect();
  $('join-form').hidden = true;
  $('chat').hidden = false;
  $('text').focus();
});

$('send-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  const msg = {
    id: makeId(),
    text,
    priority: $('priority').value,
    sentAt: Date.now(),
    sendTimes: new Map(),
    delivered: new Set(),
    heard: false,
    rejected: false,
  };
  msg.el = addBubble({ who: 'You', text, priority: msg.priority, mine: true });
  outbox.set(msg.id, msg);
  for (const peer of mesh.openPeers()) sendChat(peer, msg);
  updateStatusLine(msg);
  $('text').value = '';
  $('priority').value = 'normal';
});

$('download-log').addEventListener('click', () => log.download(`chat-log-${mesh?.name || 'user'}.csv`));

function sendChat(peer, msg) {
  if (mesh.send(peer.id, { type: 'chat', id: msg.id, text: msg.text, priority: msg.priority })) {
    msg.sendTimes.set(peer.name, Date.now());
    log.add({ event: 'sent', message_id: msg.id, peer: peer.name, priority: msg.priority });
  }
}

// A link (re)opened: send anything that peer hasn't acknowledged yet (retry after reconnect).
function resendUndelivered(peer) {
  for (const msg of outbox.values()) {
    if (!msg.delivered.has(peer.name)) sendChat(peer, msg);
  }
}

function handleMessage(peer, msg) {
  switch (msg.type) {
    case 'chat': {
      mesh.send(peer.id, { type: 'ack', id: msg.id }); // always ACK, even duplicates
      if (seen.has(msg.id)) return;
      seen.add(msg.id);
      addBubble({ who: peer.name, text: String(msg.text).slice(0, 280), priority: msg.priority, mine: false });
      log.add({ event: 'received', message_id: msg.id, peer: peer.name, priority: msg.priority });
      break;
    }
    case 'ack': {
      const mine = outbox.get(msg.id);
      if (!mine || mine.delivered.has(peer.name)) return;
      mine.delivered.add(peer.name);
      const rtt = Date.now() - (mine.sendTimes.get(peer.name) ?? mine.sentAt);
      log.add({ event: 'ack', message_id: msg.id, peer: peer.name, rtt_ms: rtt });
      updateStatusLine(mine);
      break;
    }
    case 'heard': {
      const mine = outbox.get(msg.id);
      if (!mine || mine.heard) return;
      mine.heard = true;
      log.add({
        event: 'heard',
        message_id: msg.id,
        peer: peer.name,
        press_to_heard_ms: msg.pressedAt ? Date.now() - msg.pressedAt : '',
      });
      updateStatusLine(mine);
      break;
    }
    case 'reject': {
      const mine = outbox.get(msg.id);
      if (!mine) return;
      mine.rejected = true;
      log.add({ event: 'rejected', message_id: msg.id, peer: peer.name });
      updateStatusLine(mine);
      break;
    }
  }
}

function addBubble({ who, text, priority, mine }) {
  const li = document.createElement('li');
  li.className = `bubble ${mine ? 'mine' : 'theirs'} ${priority === 'high' ? 'urgent' : ''}`;
  const head = document.createElement('div');
  head.className = 'who';
  head.textContent = priority === 'high' ? `${who} · Urgent` : who;
  const body = document.createElement('div');
  body.textContent = text; // textContent, never innerHTML: no script injection
  li.append(head, body);
  if (mine) {
    const status = document.createElement('div');
    status.className = 'msg-status';
    li.append(status);
  }
  $('messages').append(li);
  li.scrollIntoView({ block: 'end' });
  return li;
}

function updateStatusLine(msg) {
  const el = msg.el.querySelector('.msg-status');
  if (msg.heard) {
    el.textContent = '✓✓ Heard';
    el.className = 'msg-status heard';
  } else if (msg.rejected) {
    el.textContent = 'Display busy: not announced';
    el.className = 'msg-status error';
  } else if (msg.delivered.size) {
    el.textContent = `✓ Delivered to ${[...msg.delivered].join(', ')}`;
    el.className = 'msg-status';
  } else {
    el.textContent = 'Sending...';
  }
}

function renderPeers() {
  const box = $('peers');
  box.replaceChildren();
  for (const p of mesh.peers.values()) {
    const open = p.dc?.readyState === 'open';
    const chip = document.createElement('span');
    chip.className = `chip ${open ? 'ok' : ''}`;
    chip.textContent = `${p.role === 'display' ? '🔊 ' : ''}${p.name}${open ? '' : ' (connecting)'}`;
    box.append(chip);
  }
}

function setStatus(text, isError) {
  $('status').textContent = text;
  $('status').className = `status ${isError ? 'error' : ''}`;
}
