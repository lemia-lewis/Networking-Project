// Announcement queue for the display. Pure logic (no browser APIs) so it can be unit-tested with Node.
//
// fifo:       arrival order
// priority:   'high' before 'normal'; ties go by arrival order
// roundrobin: take turns between senders; within a sender, arrival order
// All policies are non-preemptive: the caller only asks for next() when nothing is being spoken.

export const POLICIES = ['fifo', 'priority', 'roundrobin'];

export class Scheduler {
  constructor({ policy = 'fifo', capacity = 10 } = {}) {
    this.setPolicy(policy);
    this.capacity = capacity;
    this.items = [];
    this.lastSender = null;
  }

  setPolicy(policy) {
    if (!POLICIES.includes(policy)) throw new Error(`Unknown policy: ${policy}`);
    this.policy = policy;
  }

  get size() {
    return this.items.length;
  }

  /** Adds a message ({ id, sender, text, priority }). Returns false if the queue is full. */
  enqueue(msg) {
    if (this.items.length >= this.capacity) return false;
    this.items.push(msg);
    return true;
  }

  /** Removes and returns the next message to announce, or null if empty. */
  next() {
    if (this.items.length === 0) return null;
    let index = 0;
    if (this.policy === 'priority') {
      const high = this.items.findIndex((m) => m.priority === 'high');
      if (high >= 0) index = high;
    } else if (this.policy === 'roundrobin') {
      const otherSender = this.items.findIndex((m) => m.sender !== this.lastSender);
      if (otherSender >= 0) index = otherSender;
    }
    const [msg] = this.items.splice(index, 1);
    this.lastSender = msg.sender;
    return msg;
  }
}
