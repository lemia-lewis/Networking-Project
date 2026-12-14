import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';

test('shared rooms, receipts, duplicate joins and history', { timeout: 10000 }, async t => {
  const key = 'test-only-secret';
  const server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: '0', ROOM_KEY: key }, windowsHide: true
  });
  const sockets = [];
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    server.kill();
  });
  let logs = '';
  server.stdout.on('data', chunk => logs += chunk);
  const [first] = await once(server.stdout, 'data');
  const port = first.toString().match(/localhost:(\d+)/)[1];
  async function join(name, role = 'user', password = key, resume) {
    const ws = new WebSocket('ws://127.0.0.1:' + port);
    sockets.push(ws);
    const frames = [];
    ws.on('message', raw => frames.push(JSON.parse(raw)));
    const send = msg => ws.send(JSON.stringify(msg));
    async function next(type) {
      while (!frames.some(f => f.type === type)) await once(ws, 'message');
      return frames.splice(frames.findIndex(f => f.type === type), 1)[0];
    }
    await once(ws, 'open');
    send({ type: 'join', name, role, key: password, resume });
    return { ws, send, next };
  }
  const a = await join('A');
  const { self, resume } = await a.next('welcome');
  const duplicate = await join('a');
  assert.equal((await duplicate.next('error')).reason, 'name-in-use');
  const bad = await join('bad', 'user', 'wrong');
  assert.equal((await bad.next('error')).reason, 'wrong-key');
  const b = await join('B');
  await b.next('welcome');
  const pi = await join('Pi', 'display');
  const display = await pi.next('welcome');
  a.send({ type: 'create-room', room: 'Lab' });
  assert.equal((await b.next('room')).peer.room, 'Lab');
  const chat = { type: 'chat', id: '1', text: 'Hello world', priority: 'high' };
  a.send(chat);
  await a.next('accepted');
  for (const receiver of [b, pi]) {
    const frame = await receiver.next('message');
    assert.deepEqual(frame.data, chat);
    assert.equal(frame.from.room, 'Lab');
  }
  pi.send({ type: 'direct', to: self.id, data: { type: 'heard', id: '1' } });
  assert.equal((await a.next('message')).data.type, 'heard');
  a.send({ type: 'direct', to: display.self.id, data: { type: 'device', device: 'light', on: true } });
  assert.equal((await pi.next('message')).data.on, true);
  a.send(chat);
  await a.next('accepted');
  a.send({ type: 'switch-room', room: 'General' });
  assert.equal((await b.next('room')).peer.room, 'General');
  const late = await join('C');
  const welcome = await late.next('welcome');
  assert.deepEqual(welcome.rooms, ['General', 'Lab']);
  assert.equal(welcome.history.length, 1);
  assert.equal(welcome.history[0].from.room, 'Lab');
  const resumed = await join('A', 'user', key, resume);
  const restored = await resumed.next('welcome');
  assert.ok(!restored.peers.some(p => p.name === 'A'));
  assert.equal(restored.mode, 'relay');
  resumed.send({ type: 'transport', mode: 'rtc' });
  const { generation } = await resumed.next('transport');
  for (const client of [b, pi, late]) assert.equal((await client.next('transport')).mode, 'rtc');
  const newcomer = await join('D');
  const state = await newcomer.next('welcome');
  assert.equal(state.mode, 'rtc');
  assert.deepEqual(state.history, []);
  const data = { description: { type: 'offer', sdp: 'example-sdp' } };
  resumed.send({ type: 'signal', to: display.self.id, generation, data });
  assert.deepEqual((await pi.next('signal')).data, data);
  resumed.send({ ...chat, id: '2', text: 'private-text' });
  assert.equal((await resumed.next('error')).reason, 'relay-disabled');
  resumed.send({ type: 'transport', mode: 'relay' });
  assert.equal((await pi.next('transport')).mode, 'relay');
  resumed.send({ ...chat, id: '3' });
  assert.equal((await pi.next('message')).data.id, '3');
  assert.ok(!logs.includes('private-text'));
  assert.ok(!logs.includes('example-sdp'));
  assert.ok(!logs.includes(resume));
  assert.match(logs, /Hello world/);
  assert.ok(!logs.includes(key));
});
