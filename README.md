Networking-Project: Shared Chatroom and Announcement Display

ELEE 4680 final project by **Noshin** and **Le'Mia**.

Users can switch between server relay and WebRTC. A Raspberry Pi connects as the display: it shows each message on screen and reads it aloud, one at a time, using FIFO, priority, or Round Robin scheduling. Pressing the Arduino **Got it** button sends a **✓✓ Heard** receipt back to the sender.

- **Smart home light:** the **Home devices** panel on each laptop turns a light on/off. The command goes laptop → server → Pi (WebSocket) → Arduino (serial), and the Arduino's built-in **L** LED is the light. All laptops always show the real state, which the Pi reports.
- **Soft button:** the on-screen **Got it** button on the display, or **Space / Enter / G**, works the same as the Arduino button.
- **Waiting LED:** the Pi tells the Arduino when a message is waiting (`WAIT`, or `URGENT` to blink), and `IDLE` once it's acknowledged.
- **Laptops speak too:** each laptop reads incoming messages and "Your message was heard" out loud (checkbox to turn it off).
- **Ctrl+Enter** on a laptop sends the message as Urgent.
- After each announcement the display waits **4 s** for a Got it press before reading the next message (a press skips the wait). The button only ever confirms the message on screen.

## Configure the room key

On the server computer, copy `.env.example` to `.env` beside `server.js` if you don't already have one. Set `ROOM_KEY` to a long random secret. Use quotes if the value contains a # or spaces. Restart the server after editing. An existing environment variable takes precedence.

Keep `.env` private and out of Git. Share only the key with participants. Each browser, including the display, uses the same key in both transport modes. No Cloudflare changes are needed.

## Run it (one computer)

Requires [Node.js](https://nodejs.org) 18+ and Chrome or Edge.

```bash
npm install     # first time only
npm start       # starts the server on port 3000
```

Open three tabs (use your configured room key):

1. `http://localhost:3000/display.html` → **Start**
2. `http://localhost:3000` → join as user 1
3. `http://localhost:3000` → join as user 2

Send a message. After it's read aloud, press **Space** (or click **Got it**) on the display tab. The sender sees **✓✓ Heard**.

## Run on the Pi

1. On the Pi, run `npm install` and `npm start`, then open Chromium at `http://localhost:3000/display.html`.
2. On each laptop, open `http://<Pi IP>:3000` (find the IP with `hostname -I`).
3. Upload `got_it_button/got_it_button.ino` to the Arduino. Wire the button to **pin 2** and **GND**, and (optional) an LED with a 220 Ω resistor from **pin 8** to **GND** for the "message waiting" light. The smart home light is the built-in **L** LED, so it needs no wiring. Plug the Arduino into the Pi and click **Connect Arduino button**.

## Use it from any Wi-Fi (remote access)

The laptops don't have to be on the Pi's network. A free Cloudflare quick tunnel gives the Pi a public `https://` link.

On the Pi:

1. Install `cloudflared` once. Check your Pi with `uname -m` (`aarch64` = 64-bit, `armv7l` = 32-bit):
   ```bash
   # 64-bit Pi OS
   wget https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.deb
   sudo dpkg -i cloudflared-linux-arm64.deb
   # 32-bit Pi OS: same two lines with cloudflared-linux-arm.deb
   ```
2. Configure the room key on the Pi as above, then start the server.
   ```bash
   npm start
   ```
3. In a second terminal, open the tunnel:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
   It prints a link like `https://random-words.trycloudflare.com`. The link changes every time you restart it.
4. On the Pi, keep using `http://localhost:3000/display.html` (Web Serial for the Arduino only works on localhost).
5. On each laptop, from **any** Wi-Fi, open the `trycloudflare.com` link and join with the room key.

## Switching transports

After joining, use **Transport for everyone** on any chat page. Confirm to switch all rooms and the display together. The server starts in relay mode. New arrivals follow the current setting. Wait for receipts before switching because closing a channel can interrupt delivery.

- **Server relay** sends chat, receipts and device commands through the server. It logs payloads and holds the last 100 relayed chats in memory.
- **WebRTC** uses a reliable ordered data channel per pair. WebSocket still handles membership, room names and SDP/ICE signaling. The server can list participants but cannot log direct chat content or replay it to late arrivals. Previously displayed chats remain visible. A switch back never uploads direct messages.
- WebRTC needs at least one other participant and all links open to send chat. Each additional participant adds a link to every existing participant. Google STUN helps discover network addresses. There is no TURN fallback. If a network blocks direct links, switch back to relay.
- The display reports the active mode. Compare the server terminal in both modes by sending a chat and pressing **Got it**.

## Shared rooms and relay protocol demo

Click **Create room** on one laptop, then use **Posting in** to switch rooms. Every room sees the same feed. Names must be unique across the server. Rooms and the last 100 relayed chats live in memory until restart. History appears silently on laptops. The Pi announces live traffic only.

Open the server terminal and send an urgent message. Each JSON log line shows the time, sender, destination and application payload. The server reads message text. Use demo data and keep logs private. The join key is omitted from logs. HTTPS uses WSS to the tunnel endpoint. Plain HTTP uses unencrypted WS.

1. The browser sends a JSON `join` with name, key, role and optional room. The server returns `welcome` with identity, peers, rooms and history. Peer changes use `peer-joined` and `peer-left`.
2. A `create-room` or `switch-room` request carries a room name. The server broadcasts a `room` update with the changed peer.
3. The sender sends one `chat`. The server attaches sender and room, broadcasts a `message` envelope with `from` and `data` to everyone else, and replies `accepted` (Posted).
4. Receipts and controls use `direct` with a destination peer ID in `to` and payload in `data`. Match IDs across chat, ack (Delivered) and heard (Got it). The CSV RTT includes the relay in both directions.
5. The server checks sockets with ping/pong every 25 seconds. Unexpected closes trigger retries with delays from 1 to 30 seconds. A private resume token lets the same tab replace a stale socket. Refused joins return to the form.

## Serial messages (9600 baud, one per line)

| Direction     | Line     | Meaning                              |
| ------------- | -------- | ------------------------------------ |
| Arduino → Pi  | `BTN`    | Button pressed (debounced)           |
| Pi → Arduino  | `WAIT`   | Message waiting for Got it: LED on   |
| Pi → Arduino  | `URGENT` | Urgent message waiting: LED blinks   |
| Pi → Arduino  | `IDLE`   | Nothing to acknowledge: LED off      |
| Pi → Arduino  | `LIGHT ON` / `LIGHT OFF` | Smart home light (built-in L LED) |

## Application payloads (JSON)

| Type            | Direction        | Fields                 |
| --------------- | ---------------- | ---------------------- |
| `chat`          | user → everyone  | `id, text, priority`   |
| `ack`           | receiver → sender| `id`                   |
| `heard`         | display → sender | `id, pressedAt`        |
| `reject`        | display → sender | `id, reason`           |
| `device`        | user → display   | `device: 'light', on`  |
| `device-status` | display → users  | `light, arduino`       |

## Files

| Path                     | Purpose                               |
| ------------------------ | ------------------------------------- |
| `server.js`              | WebSocket relay and static file host |
| `public/js/chat.js`      | Chat page logic                       |
| `public/js/display.js`   | Pi display: queue, speech, button     |
| `public/js/scheduler.js` | FIFO / priority / Round Robin         |
| `got_it_button/`         | Arduino button + LED code             |
