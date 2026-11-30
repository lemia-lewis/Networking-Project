// Display page: runs in Chromium on the Raspberry Pi (Peer C).
// - Receives chat messages from both users over WebRTC and ACKs them.
// - Queues them and announces ONE at a time (screen + text-to-speech) using the chosen policy.
// - The Arduino "Got it" button (USB serial, line "BTN") acknowledges the LAST announced message:
//   the display sends { type: 'heard' } back to that message's sender.
//
// Open this page at http://localhost:3000/display.html ON THE PI so the browser allows Web Serial.

import { Mesh, EventLog } from './mesh.js';
import { Scheduler } from './scheduler.js';

const $ = (id) => document.getElementById(id);
const QUEUE_CAPACITY = 10;

const scheduler = new Scheduler({ policy: 'fifo', capacity: QUEUE_CAPACITY });
const seen = new Set();   // message ids already accepted (no duplicate speech)
let speaking = false;
let awaitingAck = null;   // last announced message, waiting for a button press
let mesh;
const log = new EventLog([
  'event', 'message_id', 'sender', 'priority', 'policy', 'queue_length', 'queue_delay_ms', 'detail',
]);

// ---------- join ----------
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  // Speaking once inside the click "unlocks" audio in Chromium.
  if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
  mesh = new Mesh({
    name: 'Display',
    role: 'display',
    key: $('key').value,
    onMessage: handleMessage,
    onPeersChanged: renderPeers,
    onStatus: setStatus,
  });
  mesh.connect();
  $('join-form').hidden = true;
  $('display').hidden = false;
});

$('policy').addEventListener('change', (e) => {
  scheduler.setPolicy(e.target.value);
  log.add({ event: 'policy-changed', policy: e.target.value });
});

$('download-log').addEventListener('click', () => log.download('display-log.csv'));

// ---------- incoming messages ----------
function handleMessage(peer, msg) {
  if (msg.type !== 'chat') return;
  mesh.send(peer.id, { type: 'ack', id: msg.id }); // always ACK, even duplicates

  if (seen.has(msg.id)) {
    log.add({ event: 'duplicate-ignored', message_id: msg.id, sender: peer.name });
    return;
  }

  // Sender comes from the authenticated connection, never from the message itself.
  const item = {
    id: String(msg.id),
    sender: peer.name,
    text: String(msg.text || '').slice(0, 280),
    priority: msg.priority === 'high' ? 'high' : 'normal',
    receivedAt: Date.now(),
  };

  if (!scheduler.enqueue(item)) {
    mesh.send(peer.id, { type: 'reject', id: item.id, reason: 'queue-full' });
    log.add({ event: 'rejected-queue-full', message_id: item.id, sender: item.sender, queue_length: scheduler.size });
    return;
  }
  seen.add(item.id);
  log.add({
    event: 'queued', message_id: item.id, sender: item.sender, priority: item.priority,
    policy: scheduler.policy, queue_length: scheduler.size,
  });
  renderQueue();
  announceNext();
}

// ---------- announcing (non-preemptive, one at a time) ----------
function announceNext() {
  if (speaking) return;
  const item = scheduler.next();
  renderQueue();
  if (!item) return;

  speaking = true;
  const startedAt = Date.now();
  log.add({
    event: 'speech-start', message_id: item.id, sender: item.sender, priority: item.priority,
    policy: scheduler.policy, queue_length: scheduler.size, queue_delay_ms: startedAt - item.receivedAt,
  });

  $('now-sender').textContent = item.priority === 'high' ? `${item.sender} · Urgent` : item.sender;
  $('now-text').textContent = item.text;
  $('now').classList.toggle('urgent', item.priority === 'high');
  $('ack-hint').hidden = true;

  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    speaking = false;
    log.add({ event: 'speech-end', message_id: item.id, sender: item.sender, detail: `${Date.now() - startedAt} ms` });
    // This is now the message the button acknowledges.
    awaitingAck = item;
    $('ack-hint').hidden = false;
    announceNext();
  };

  // Fallback timer in case speech is muted or unavailable (~70 ms per character, min 2 s).
  const fallbackMs = Math.max(2000, item.text.length * 70 + 1500);

  if ($('mute').checked || !('speechSynthesis' in window)) {
    setTimeout(done, fallbackMs);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(`${item.sender} says: ${item.text}`);
  utterance.rate = 1;
  utterance.onend = done;
  utterance.onerror = done;
  speechSynthesis.cancel(); // never overlap speech
  speechSynthesis.speak(utterance);
  setTimeout(done, fallbackMs + 10000); // safety net if onend never fires
}

// ---------- the Got it button ----------
function handleButtonPress(source) {
  const pressedAt = Date.now();
  if (!awaitingAck) {
    log.add({ event: 'press-ignored', detail: `${source}: nothing waiting` });
    return;
  }
  const item = awaitingAck;
  awaitingAck = null;
  $('ack-hint').hidden = true;
  const sender = mesh.findByName(item.sender);
  const sent = sender ? mesh.send(sender.id, { type: 'heard', id: item.id, pressedAt }) : false;
  log.add({
    event: sent ? 'heard-sent' : 'heard-failed', message_id: item.id, sender: item.sender,
    detail: `${source}${sent ? '' : ': sender offline'}`,
  });
  flash();
}

// Spacebar = test button (for development without the Arduino).
document.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !$('display').hidden && e.target.tagName !== 'SELECT') {
    e.preventDefault();
    handleButtonPress('spacebar');
  }
});

// Arduino over USB serial using the Web Serial API (Chromium, on localhost or https).
$('connect-button').addEventListener('click', async () => {
  if (!('serial' in navigator)) {
    $('button-status').textContent = 'Web Serial not available. Use Chromium and open this page via localhost.';
    return;
  }
  try {
    const port = await navigator.serial.requestPort();
    await port.open({ baudRate: 9600 });
    $('button-status').textContent = 'Arduino button connected.';
    log.add({ event: 'serial-connected' });
    readSerialLines(port);
  } catch (err) {
    $('button-status').textContent = `Could not open serial port: ${err.message}`;
  }
});

async function readSerialLines(port) {
  const reader = port.readable.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim(); // removes \r too
        buffer = buffer.slice(newline + 1);
        if (line === 'BTN') handleButtonPress('arduino');
        else if (line) log.add({ event: 'serial-unknown', detail: line });
      }
    }
  } catch (err) {
    log.add({ event: 'serial-error', detail: err.message });
  } finally {
    // Arduino unplugged: the display keeps working, the button just stops.
    $('button-status').textContent = 'Arduino disconnected. Click Connect to reconnect (spacebar still works).';
    log.add({ event: 'serial-disconnected' });
  }
}

// ---------- UI helpers ----------
function renderQueue() {
  $('queue-size').textContent = scheduler.size;
  const list = $('queue');
  list.replaceChildren();
  for (const item of scheduler.items) {
    const li = document.createElement('li');
    li.textContent = `${item.priority === 'high' ? '[Urgent] ' : ''}${item.sender}: ${item.text}`;
    list.append(li);
  }
}

function renderPeers() {
  const box = $('peers');
  box.replaceChildren();
  for (const p of mesh.peers.values()) {
    const open = p.dc?.readyState === 'open';
    const chip = document.createElement('span');
    chip.className = `chip ${open ? 'ok' : ''}`;
    chip.textContent = `${p.name}${open ? '' : ' (connecting)'}`;
    box.append(chip);
  }
}

function flash() {
  $('now').classList.add('acked');
  setTimeout(() => $('now').classList.remove('acked'), 600);
}

function setStatus(text, isError) {
  $('status').textContent = text;
  $('status').className = `status ${isError ? 'error' : ''}`;
}
