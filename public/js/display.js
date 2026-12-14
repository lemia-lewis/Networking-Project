// Display page: runs in Chromium on the Raspberry Pi (Peer C).
// - Receives chat messages from all rooms over WebSocket and ACKs them.
// - Queues them and announces ONE at a time (screen + text-to-speech) using the chosen policy.
// - The Arduino "Got it" button (USB serial, line "BTN") acknowledges the LAST announced message:
//   the display sends { type: 'heard' } back to that message's sender.
// - Soft button: the on-screen "Got it" button or the Space / Enter / G keys do the same thing.
// - Pi -> Arduino: the display sends WAIT / URGENT / IDLE so the Arduino LED shows when a press is needed.
// - Smart home light: a laptop sends { type: 'device', device: 'light', on }, the display sends
//   LIGHT ON / LIGHT OFF to the Arduino (built-in "L" LED), then tells every laptop the new status.
//
// Open this page at http://localhost:3000/display.html ON THE PI so the browser allows Web Serial.

import { Mesh, EventLog } from './mesh.js';
import { Scheduler } from './scheduler.js';

const $ = (id) => document.getElementById(id);
const QUEUE_CAPACITY = 10;
const ACK_WINDOW_MS = 4000; // pause after each announcement so there's time to press Got it

const scheduler = new Scheduler({ policy: 'fifo', capacity: QUEUE_CAPACITY });
const seen = new Set();   // message ids already accepted (no duplicate speech)
let speaking = false;
let ackWindowTimer = null; // running while we wait for a press before the next announcement
let awaitingAck = null;   // last announced message, waiting for a button press
let serialWriter = null;  // write side of the Arduino serial port (null = not connected)
let lightOn = false;      // smart home light state (the Pi is the source of truth)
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
    onPeerOpen: sendDeviceStatus, // a laptop just connected: tell it the current light status
    onPathFound: (p) => log.add({ event: 'path', sender: p.name, detail: `${p.path} (${p.pathDetail || ''})` }),
    onStatus: setStatus,
    onRefused() {
      $('join-form').hidden = false;
      $('display').hidden = true;

    },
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
  if (msg.type === 'device') return handleDeviceCommand(peer, msg);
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
  if (speaking || ackWindowTimer) return;
  const item = scheduler.next();
  renderQueue();
  if (!item) return;

  // A new message is going on screen, so the old one can't be acknowledged anymore.
  // (This keeps the button matched to what's on the screen.)
  if (awaitingAck) {
    log.add({ event: 'ack-window-missed', message_id: awaitingAck.id, sender: awaitingAck.sender });
    setAwaiting(null);
  }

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
    setAwaiting(item);
    $('ack-hint').hidden = false;
    // Wait a few seconds for a press before moving on (a press ends the wait early).
    ackWindowTimer = setTimeout(endAckWindow, ACK_WINDOW_MS);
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
  setAwaiting(null);
  $('ack-hint').hidden = true;
  const sender = mesh.findByName(item.sender);
  const sent = sender ? mesh.send(sender.id, { type: 'heard', id: item.id, pressedAt }) : false;
  log.add({
    event: sent ? 'heard-sent' : 'heard-failed', message_id: item.id, sender: item.sender,
    detail: `${source}${sent ? '' : ': sender offline'}`,
  });
  flash();
  if (ackWindowTimer) endAckWindow(); // pressed, so go straight to the next message
}

function endAckWindow() {
  clearTimeout(ackWindowTimer);
  ackWindowTimer = null;
  announceNext();
}

// Keeps track of which message the button would acknowledge, and tells the Arduino so its LED matches.
function setAwaiting(item) {
  awaitingAck = item;
  $('got-it').disabled = !item;
  sendToArduino(!item ? 'IDLE' : item.priority === 'high' ? 'URGENT' : 'WAIT');
}

// ---------- soft button (screen + keyboard) ----------
$('got-it').addEventListener('click', () => handleButtonPress('soft-button'));

// Space, Enter or G = Got it. Skipped only while the policy dropdown has focus (it needs those keys).
const SOFT_KEYS = ['Space', 'Enter', 'KeyG'];
document.addEventListener('keydown', (e) => {
  if (!SOFT_KEYS.includes(e.code) || $('display').hidden) return;
  if (e.target.tagName === 'SELECT') return;
  e.preventDefault(); // stops Space/Enter from also "clicking" whatever button has focus
  if (!e.repeat) handleButtonPress('keyboard'); // holding the key down counts once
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
    serialWriter = port.writable.getWriter();
    $('button-status').textContent = 'Arduino button connected.';
    log.add({ event: 'serial-connected' });
    // Opening the port resets the Uno (~2 s), so send the LED + light state once it has booted.
    setTimeout(() => {
      setAwaiting(awaitingAck);
      sendToArduino(lightOn ? 'LIGHT ON' : 'LIGHT OFF');
      sendDeviceStatus();
    }, 2000);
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
    serialWriter = null;
    sendDeviceStatus(); // laptops now show "Arduino not connected"
    $('button-status').textContent = 'Arduino disconnected. Click Connect to reconnect (soft button still works).';
    log.add({ event: 'serial-disconnected' });
  }
}

// ---------- smart home light ----------
function handleDeviceCommand(peer, msg) {
  if (msg.device !== 'light') return; // only one device for now
  lightOn = msg.on === true;
  log.add({ event: lightOn ? 'light-on' : 'light-off', sender: peer.name });
  sendToArduino(lightOn ? 'LIGHT ON' : 'LIGHT OFF');
  sendDeviceStatus(); // both laptops update, not just the one that clicked
}

// Status goes to one laptop (when it connects) or to all of them (after a change).
function sendDeviceStatus(onlyPeer) {
  $('light-status').textContent = `Light: ${lightOn ? 'ON' : 'OFF'}`;
  if (!mesh) return;
  const status = { type: 'device-status', light: lightOn, arduino: serialWriter !== null };
  const targets = onlyPeer?.id ? [onlyPeer] : mesh.openPeers();
  for (const p of targets) mesh.send(p.id, status);
}

// Pi -> Arduino: one short line per state change ("WAIT", "URGENT" or "IDLE").
async function sendToArduino(line) {
  if (!serialWriter) return;
  try {
    await serialWriter.write(new TextEncoder().encode(`${line}\n`));
    log.add({ event: 'serial-sent', detail: line });
  } catch (err) {
    log.add({ event: 'serial-error', detail: `write ${line}: ${err.message}` });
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
  $('transport-note').textContent = !mesh.ready ? 'Offline' : mesh.mode === 'rtc'
    ? 'WebRTC · Direct connections, live messages only'
    : 'Server relay · Message text logged on server';
  const box = $('peers');
  box.replaceChildren();
  for (const p of mesh.peers.values()) {
    const chip = document.createElement('span');
    chip.className = mesh.openPeers().includes(p) ? 'chip ok' : 'chip';
    chip.textContent = p.name + ' · ' + (p.role === 'display' ? 'Display' : p.room) + ' · ' + p.path;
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
