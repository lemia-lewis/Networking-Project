export const makeId = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class Mesh {
  constructor(opts) {
    Object.assign(this, opts);
    this.peers = new Map();
    this.rooms = new Set();
    this.delay = 1000;
  }

  connect() {
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = this.ws = new WebSocket(protocol + '://' + location.host);
    this.onStatus('Connecting...');
    ws.onopen = () => this.wsSend({ type: 'join', name: this.name, role: this.role, key: this.key, resume: this.resume, room: this.room });
    ws.onmessage = e => this.receive(JSON.parse(e.data));
    ws.onclose = e => {
      this.peers.clear();
      this.ready = false;
      this.onPeersChanged();
      if (e.code === 4001) {
        this.onStatus('Cannot join: ' + e.reason, true);
        this.onRefused();
        return;
      }
      this.onStatus('Disconnected. Retrying in ' + this.delay / 1000 + ' s...', true);
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(30000, this.delay * 2);
    };
  }

  receive(msg) {
    switch (msg.type) {
      case 'welcome':
        this.resume = msg.resume;
        this.ready = true;
        this.delay = 1000;
        this.myId = msg.self.id;
        this.room = msg.self.room;
        this.rooms = new Set(msg.rooms);
        this.onStatus('Connected as ' + this.name);
        for (const peer of msg.peers) this.addPeer(peer);
        for (const frame of msg.history) this.onHistory?.(frame.from, frame.data);
        this.onReady?.();
        break;
      case 'room':
        this.rooms.add(msg.peer.room);
        if (msg.peer.id === this.myId) this.room = msg.peer.room;
        else Object.assign(this.peers.get(msg.peer.id), msg.peer);
        this.onStatus('Connected as ' + this.name);
        break;
      case 'peer-joined': this.addPeer(msg.peer); break;
      case 'peer-left': this.peers.delete(msg.id); break;
      case 'accepted': return this.onAccepted?.(msg.id);
      case 'message': return this.onMessage(msg.from, msg.data);
      case 'error': this.onStatus(msg.reason, true); break;
    }
    this.onPeersChanged();
  }

  addPeer(peer) {
    peer.path = 'WebSocket';
    this.peers.set(peer.id, peer);
    this.onPeerOpen?.(peer);
    this.onPathFound?.(peer);
  }

  wsSend(frame) {
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  send(to, data) {
    return this.ready && this.wsSend({ type: 'direct', to, data });
  }

  openPeers() { return [...this.peers.values()]; }
  findByName(name) { return this.openPeers().find(p => p.name === name); }
}

export class EventLog {
  constructor(columns) {
    this.columns = columns;
    this.rows = [];
  }
  add(row) {
    this.rows.push({ time_ms: Date.now(), ...row });
  }
  download(filename) {
    const cols = ['time_ms', ...this.columns];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [cols.join(','), ...this.rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }
}
