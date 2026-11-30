import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler } from '../public/js/scheduler.js';

const msg = (id, sender, priority = 'normal') => ({ id, sender, text: `msg ${id}`, priority });
const drain = (s) => {
  const out = [];
  let m;
  while ((m = s.next())) out.push(m.id);
  return out;
};

test('FIFO announces in arrival order', () => {
  const s = new Scheduler({ policy: 'fifo' });
  s.enqueue(msg('1', 'A'));
  s.enqueue(msg('2', 'B', 'high'));
  s.enqueue(msg('3', 'A'));
  assert.deepEqual(drain(s), ['1', '2', '3']);
});

test('Priority puts high first, FIFO among ties', () => {
  const s = new Scheduler({ policy: 'priority' });
  s.enqueue(msg('1', 'A'));
  s.enqueue(msg('2', 'B', 'high'));
  s.enqueue(msg('3', 'A'));
  s.enqueue(msg('4', 'A', 'high'));
  assert.deepEqual(drain(s), ['2', '4', '1', '3']);
});

test('Round Robin alternates senders when both have messages', () => {
  const s = new Scheduler({ policy: 'roundrobin' });
  // A sends a burst of three, then B sends two.
  ['1', '2', '3'].forEach((id) => s.enqueue(msg(id, 'A')));
  ['4', '5'].forEach((id) => s.enqueue(msg(id, 'B')));
  assert.deepEqual(drain(s), ['1', '4', '2', '5', '3']);
});

test('Queue rejects messages when full', () => {
  const s = new Scheduler({ capacity: 2 });
  assert.equal(s.enqueue(msg('1', 'A')), true);
  assert.equal(s.enqueue(msg('2', 'A')), true);
  assert.equal(s.enqueue(msg('3', 'A')), false);
  assert.equal(s.size, 2);
});

test('Empty queue returns null', () => {
  assert.equal(new Scheduler().next(), null);
});

test('Unknown policy throws', () => {
  assert.throws(() => new Scheduler({ policy: 'random' }));
});
