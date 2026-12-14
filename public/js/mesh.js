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
      for (const peer of this.peers.values()) this.closeLink(peer);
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
        this.mode = msg.mode;
        this.generation = msg.generation;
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
      case 'peer-left':
        this.closeLink(this.peers.get(msg.id));
        this.peers.delete(msg.id);
        break;
      case 'transport':
        if (msg.generation !== this.generation) {
          this.mode = msg.mode;
          this.generation = msg.generation;
          for (const peer of this.peers.values()) {
            this.closeLink(peer);
            this.addPeer(peer);
          }
          this.onStatus('Everyone switched to ' + (this.mode === 'rtc' ? 'WebRTC' : 'server relay'));
        }
        break;
      case 'signal':
        if (msg.generation === this.generation) this.signal(msg.from, msg.data);
        return;
      case 'accepted': return this.onAccepted?.(msg.id);
      case 'message': return this.onMessage(msg.from, msg.data);
      case 'error': this.onStatus(msg.reason, true); break;
    }
    this.onPeersChanged();
  }

  addPeer(peer) {
    this.peers.set(peer.id, peer);
    if (this.mode === 'rtc') {
      peer.path = 'Connecting';
      try {
        this.startLink(peer);
      } catch {
        this.linkFailed(peer);
      }
      return;
    }
    this.linkOpen(peer, 'WebSocket');
  }

  linkOpen(peer, path) {
    peer.path = path;
    this.onPeerOpen?.(peer);
    this.onPathFound?.(peer);
  }

  closeLink(peer) {
    if (!peer?.pc) return;
    const pc = peer.pc;
    peer.pc = peer.dc = null;
    pc.close();
  }

  linkFailed(peer) {
    this.closeLink(peer);
    peer.path = 'Unavailable';
    this.onStatus('Cannot reach ' + peer.name + ' directly. Try server relay.', true);
    this.onPeersChanged();
  }

  startLink(peer) {
    const pc = peer.pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });
    peer.queue = Promise.resolve();
    peer.candidates = [];
    peer.forward = data => {
      if (peer.pc === pc) this.wsSend({ type: 'signal', generation: this.generation, to: peer.id, data });
    };
    pc.onicecandidate = e => {
      if (peer.pc === pc && e.candidate) peer.forward({ candidate: e.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (peer.pc === pc && pc.connectionState === 'failed') this.linkFailed(peer);
    };
    const attach = dc => {
      if (peer.pc !== pc || peer.dc) return dc.close();
      peer.dc = dc;
      dc.onopen = () => {
        if (peer.pc !== pc) return;
        this.linkOpen(peer, 'WebRTC');
        this.onPeersChanged();
      };
      dc.onclose = () => {
        if (peer.pc === pc) this.linkFailed(peer);
      };
      dc.onmessage = e => {
        if (peer.pc !== pc) return;
        let data;
        try { data = JSON.parse(e.data); } catch { return; }
        const allowed = peer.role === 'display'
          ? ['ack', 'heard', 'reject', 'device-status']
          : this.role === 'display' ? ['chat', 'device'] : ['chat', 'ack'];
        if (allowed.includes(data?.type)) this.onMessage(peer, data);
      };
    };
    // Only the higher server-assigned ID initiates, even on a simultaneous switch.
    if (Number(this.myId) > Number(peer.id)) {
      attach(pc.createDataChannel('chat'));
      this.signal(peer.id, { initiate: true });
    } else pc.ondatachannel = e => attach(e.channel);
  }

  signal(id, data) {
    const peer = this.peers.get(id);
    const pc = peer?.pc;
    if (!pc) return;
    const forward = peer.forward;
    // Serialize asynchronous SDP operations and buffer ICE until SDP is installed.
    peer.queue = peer.queue.then(async () => {
      if (peer.pc !== pc) return;
      if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
        else peer.candidates.push(data.candidate);
        return;
      }
      if (data.description) {
        await pc.setRemoteDescription(data.description);
        if (peer.pc !== pc) return;
        for (const candidate of peer.candidates.splice(0)) await pc.addIceCandidate(candidate);
        if (data.description.type !== 'offer') return;
      } else if (!data.initiate) return;
      await pc.setLocalDescription();
      forward({ description: pc.localDescription });
    }).catch(() => {
      if (peer.pc === pc) this.linkFailed(peer);
    });
  }

  wsSend(frame) {
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(frame));
    return true;
  }

  send(to, data) {
    if (this.mode === 'rtc') {
      const dc = this.peers.get(to)?.dc;
      if (dc?.readyState !== 'open') return false;
      try { dc.send(JSON.stringify(data)); return true; } catch { return false; }
    }
    return this.ready && this.wsSend({ type: 'direct', to, data });
  }

  openPeers() {
    return [...this.peers.values()].filter(p => this.mode === 'relay' || p.dc?.readyState === 'open');
  }

  canChat() {
    return this.ready && (this.mode === 'relay' || (this.peers.size > 0 && this.openPeers().length === this.peers.size));
  }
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
