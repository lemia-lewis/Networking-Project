//   chat  { type, id, text, priority }  - a chat message
//   ack   { type, id }                  - "I received it" (gives Delivered + RTT)
//   heard { type, id }                  - from the display: someone pressed the Got it button
//   reject{ type, id, reason }          - from the display: queue full, not announced
//   device        { type, device, on }  - to the display: turn the light on/off
//   device-status { type, light, arduino } - from the display: current light state

import { Mesh, EventLog, makeId } from './mesh.js';

const $ = (id) => document.getElementById(id);
const outbox = new Map(); // my messages: id -> { id, text, priority, sentAt, delivered, heard, rejected, el }
const seen = new Set();   // ids of messages I've already shown (duplicate protection)
const log = new EventLog(['event', 'message_id', 'peer', 'priority', 'rtt_ms', 'press_to_heard_ms', 'detail']);
let mesh;
let lightOn = false;

// Remember the name between visits (storage can fail in some browsers, so it's optional).
try {
  $('name').value = localStorage.getItem('chat-name') || '';
} catch {}

$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  // Speaking once inside the click "unlocks" audio so later announcements can play.
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
  try {
    localStorage.setItem('chat-name', name);
  } catch {}
  mesh = new Mesh({
    name,
    role: 'user',
    key: $('key').value,
    onMessage: handleMessage,
    onReady() {
      for (const msg of outbox.values()) if (!msg.accepted) sendChat(msg);
    },
    onAccepted(id) {
      const msg = outbox.get(id);
      if (msg) {
        msg.accepted = true;
        updateStatusLine(msg);
      }
    },
    onHistory: (peer, msg) => handleMessage(peer, msg, true),
    onPeersChanged: renderPeers,
    onPathFound: (p) => log.add({ event: 'path', peer: p.name, detail: `${p.path} (${p.pathDetail || ''})` }),
    onStatus: setStatus,
    onRefused() {
      $('join-form').hidden = false;
      $('chat').hidden = true;
      $('devices').hidden = true;
    },
  });
  renderPeers();
  mesh.connect();
  $('join-form').hidden = true;
  $('chat').hidden = false;
  $('devices').hidden = false;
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
    delivered: new Set(),
    heard: false,
    rejected: false,
  };
  msg.el = addBubble({ who: 'You · ' + mesh.room, text, priority: msg.priority, mine: true });
  outbox.set(msg.id, msg);
  seen.add(msg.id);
  sendChat(msg);
  updateStatusLine(msg);
  $('text').value = '';
  $('priority').value = 'normal';
});

// Ctrl+Enter (or Cmd+Enter on a Mac) = send this one as Urgent.
$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    $('priority').value = 'high';
    $('send-form').requestSubmit();
  }
});

// The laptop reads things out loud (if the checkbox is on). Utterances queue up, so they never overlap.
function speak(text) {
  if (!$('speak').checked || !('speechSynthesis' in window)) return;
  speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

// Light button: ask the display to flip the light. The display answers with device-status,
// and only then does the button change (so it always shows the real state).
$('light-toggle').addEventListener('click', () => {
  const display = mesh.openPeers().find((p) => p.role === 'display');
  if (!display) return;
  mesh.send(display.id, { type: 'device', device: 'light', on: !lightOn });
  log.add({ event: lightOn ? 'light-off-sent' : 'light-on-sent', peer: display.name });
});

$('download-log').addEventListener('click', () => log.download(`chat-log-${mesh?.name || 'user'}.csv`));

$('room').onchange = () => mesh.wsSend({ type: 'switch-room', room: $('room').value });
$('create-room').onclick = () => {
  const room = prompt('New room name (up to 32 characters)')?.trim();
  if (room) mesh.wsSend({ type: 'create-room', room });
};

function sendChat(msg) {
  if (mesh.ready && mesh.wsSend({ type: 'chat', id: msg.id, text: msg.text, priority: msg.priority })) {
    msg.sentAt = Date.now();
    log.add({ event: 'sent', message_id: msg.id, peer: 'all', priority: msg.priority });
  }
}

function handleMessage(peer, msg, history = false) {
  switch (msg.type) {
    case 'chat': {
      if (!history) mesh.send(peer.id, { type: 'ack', id: msg.id }); // always ACK, even duplicates
      if (seen.has(msg.id)) return;
      seen.add(msg.id);
      const text = String(msg.text).slice(0, 280);
      addBubble({ who: peer.name + " · " + peer.room, text, priority: msg.priority, mine: false });
      if (history) return;
      speak(`${msg.priority === 'high' ? 'Urgent. ' : ''}${peer.name} says: ${text}`);
      log.add({ event: 'received', message_id: msg.id, peer: peer.name, priority: msg.priority });
      break;
    }
    case 'ack': {
      const mine = outbox.get(msg.id);
      if (!mine || mine.delivered.has(peer.name)) return;
      mine.delivered.add(peer.name);
      const rtt = Date.now() - mine.sentAt;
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
      speak('Your message was heard.');
      break;
    }
    case 'reject': {
      const mine = outbox.get(msg.id);
      if (!mine) return;
      mine.rejected = true;
      log.add({ event: 'rejected', message_id: msg.id, peer: peer.name });
      updateStatusLine(mine);
      speak('The display is busy. Your message was not announced.');
      break;
    }
    case 'device-status': {
      if (peer.role !== 'display') return; // only the Pi reports device status
      lightOn = msg.light === true;
      $('light-state').textContent = lightOn ? 'ON' : 'OFF';
      $('light-state').className = `chip ${lightOn ? 'ok' : ''}`;
      $('light-toggle').textContent = lightOn ? 'Turn off' : 'Turn on';
      $('light-toggle').disabled = false;
      $('device-note').textContent = msg.arduino ? '' : 'Arduino not connected to the Pi, so the light itself won\'t change yet.';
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
    el.textContent = msg.accepted ? 'Posted' : 'Sending...';
  }
}

function renderPeers() {
  $('room').replaceChildren(...Array.from(mesh.rooms, r => new Option(r, r)));
  $('room').value = mesh.room;
  for (const id of ['room', 'create-room', 'text']) $(id).disabled = !mesh.ready;
  $('send-form').querySelector('button').disabled = !mesh.ready;
  // No display connected = can't control the light.
  if (!mesh.openPeers().some((p) => p.role === 'display')) {
    $('light-toggle').disabled = true;
    $('light-state').textContent = 'Display offline';
    $('light-state').className = 'chip';
  }
  const box = $('peers');
  box.replaceChildren();
  for (const p of mesh.peers.values()) {
    const chip = document.createElement('span');
    chip.className = 'chip ok';
    chip.textContent = p.name + ' · ' + (p.role === 'display' ? 'Display' : p.room);
    box.append(chip);
  }
}

function setStatus(text, isError) {
  $('status').textContent = text;
  $('status').className = `status ${isError ? 'error' : ''}`;
}
