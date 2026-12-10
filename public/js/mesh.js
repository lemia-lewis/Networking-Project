// WebRTC full mesh shared by the chat page and the display page.
// Signaling (offers, answers, ICE candidates) goes through the server's WebSocket.
// Once a data channel is open, all chat traffic is peer-to-peer.

// STUN lets a peer behind a home/campus router learn its public address, so peers on
// DIFFERENT networks can still connect directly. On the same Wi-Fi it isn't needed (but doesn't hurt).
// Some strict networks (campus Wi-Fi, phone hotspots) block direct links; then a TURN server
// has to relay the traffic. Fill in the commented line from a TURN provider if that happens.
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  // { urls: 'turn:YOUR_TURN_SERVER:3478', username: 'USERNAME', credential: 'PASSWORD' },
];

export const makeId = () =>
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export class Mesh {
  /**
   * @param {object} opts
   * @param {string} opts.name   display name, e.g. "Noshin"
   * @param {'user'|'display'} opts.role
   * @param {string} opts.key    room key (must match the server's ROOM_KEY)
   * @param {(peer, msg) => void} opts.onMessage  called for every data-channel message
   * @param {(peer) => void} [opts.onPeerOpen]    data channel to a peer opened
   * @param {(peer) => void} [opts.onPathFound]   found how the link to a peer travels (peer.path)
   * @param {() => void} [opts.onPeersChanged]    peer list or link state changed
   * @param {(text, isError?) => void} [opts.onStatus]
   */
  constructor(opts) {
    Object.assign(this, opts);
    this.peers = new Map(); // peerId -> { id, name, role, pc, dc, pendingIce: [] }
    this.myId = null;
    this.stopped = false;
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    this.ws = new WebSocket(`${proto}://${location.host}`);
    this.ws.onopen = () => {
      this.status('Connected to signaling server, joining room...');
      this.wsSend({ type: 'join', name: this.name, role: this.role, key: this.key });
    };
    this.ws.onmessage = (e) => this.onSignal(JSON.parse(e.data));
    this.ws.onclose = () => {
      this.closeAll();
      if (this.stopped) return;
      this.status('Lost signaling server. Reconnecting in 2 s...', true);
      setTimeout(() => this.connect(), 2000);
    };
  }

  wsSend(obj) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  status(text, isError = false) {
    this.onStatus?.(text, isError);
  }

  async onSignal(msg) {
    switch (msg.type) {
      case 'welcome':
        this.myId = msg.id;
        this.status(`Joined room as ${this.name}.`);
        // Newcomer makes the offer to each peer already in the room.
        for (const info of msg.peers) this.createPeer(info, true);
        break;
      case 'peer-joined':
        this.createPeer(msg.peer, false); // wait for their offer
        break;
      case 'peer-left':
        this.removePeer(msg.id);
        break;
      case 'signal':
        await this.handleRemoteSignal(msg.from, msg.data);
        break;
      case 'error':
        this.stopped = msg.reason === 'wrong-key' || msg.reason === 'room-full';
        this.status(`Server refused: ${msg.reason}`, true);
        break;
    }
  }

  createPeer(info, initiator) {
    this.removePeer(info.id);
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const peer = { ...info, pc, dc: null, pendingIce: [] };
    this.peers.set(info.id, peer);

    pc.onicecandidate = (e) => {
      if (e.candidate) this.wsSend({ type: 'signal', to: info.id, data: { candidate: e.candidate } });
    };
    pc.onconnectionstatechange = () => this.onPeersChanged?.();

    if (initiator) {
      // Reliable, ordered channel (SCTP over DTLS).
      this.setupChannel(peer, pc.createDataChannel('chat', { ordered: true }));
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer))
        .then(() => this.wsSend({ type: 'signal', to: info.id, data: { description: pc.localDescription } }))
        .catch((err) => this.status(`Offer to ${info.name} failed: ${err}`, true));
    } else {
      pc.ondatachannel = (e) => this.setupChannel(peer, e.channel);
    }
    this.onPeersChanged?.();
  }

  async handleRemoteSignal(fromId, data) {
    const peer = this.peers.get(fromId);
    if (!peer) return;
    const { pc } = peer;
    try {
      if (data.description) {
        await pc.setRemoteDescription(data.description);
        if (data.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          this.wsSend({ type: 'signal', to: fromId, data: { description: pc.localDescription } });
        }
        for (const c of peer.pendingIce.splice(0)) await pc.addIceCandidate(c);
      } else if (data.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.candidate);
        else peer.pendingIce.push(data.candidate);
      }
    } catch (err) {
      this.status(`Signaling with ${peer.name} failed: ${err}`, true);
    }
  }

  setupChannel(peer, dc) {
    peer.dc = dc;
    dc.onopen = () => {
      this.onPeersChanged?.();
      this.onPeerOpen?.(peer);
      this.detectPath(peer);
    };
    dc.onclose = () => this.onPeersChanged?.();
    dc.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return; // ignore malformed data
      }
      this.onMessage(peer, msg);
    };
  }

  // Asks the browser which ICE candidate pair won, to label the link:
  //   host  = same network, srflx/prflx = across networks using the address STUN found,
  //   relay = going through a TURN server (not direct peer-to-peer anymore).
  async detectPath(peer) {
    try {
      const stats = await peer.pc.getStats();
      let pair = null;
      stats.forEach((r) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) pair = stats.get(r.selectedCandidatePairId);
      });
      const local = pair && stats.get(pair.localCandidateId);
      const remote = pair && stats.get(pair.remoteCandidateId);
      const types = [local?.candidateType, remote?.candidateType];
      if (!pair) peer.path = 'unknown';
      else if (types.includes('relay')) peer.path = 'relayed (TURN)';
      else if (local?.candidateType !== 'host' || remote?.candidateType === 'srflx') peer.path = 'across networks (STUN)';
      else peer.path = 'same network';
      peer.pathDetail = `${types[0]} -> ${types[1]}`;
    } catch {
      peer.path = 'unknown';
    }
    this.onPathFound?.(peer);
    this.onPeersChanged?.();
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    peer.dc?.close();
    peer.pc.close();
    this.peers.delete(id);
    this.onPeersChanged?.();
  }

  closeAll() {
    for (const id of [...this.peers.keys()]) this.removePeer(id);
  }

  /** Send to one peer. Returns true if the channel was open. */
  send(peerId, obj) {
    const peer = this.peers.get(peerId);
    if (peer?.dc?.readyState !== 'open') return false;
    peer.dc.send(JSON.stringify(obj));
    return true;
  }

  findByName(name) {
    return [...this.peers.values()].find((p) => p.name === name) || null;
  }

  openPeers() {
    return [...this.peers.values()].filter((p) => p.dc?.readyState === 'open');
  }
}

/** Simple event log that downloads as CSV for the measurements. */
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
