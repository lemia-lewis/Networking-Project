Networking-Project: Three-Peer Chatroom and Announcement Display

ELEE 4680 final project by **Noshin** and **Le'Mia**.

Two users chat from their laptops over WebRTC. A Raspberry Pi is the third peer: it shows each message on screen and reads it aloud, one at a time, using FIFO, priority, or Round Robin scheduling. Pressing the Arduino **Got it** button sends a **✓✓ Heard** receipt back to the sender.

- **Smart home light:** the **Home devices** panel on each laptop turns a light on/off. The command goes laptop → Pi (WebRTC) → Arduino (serial), and the Arduino's built-in **L** LED is the light. Both laptops always show the real state, which the Pi reports.
- **Soft button:** the on-screen **Got it** button on the display, or **Space / Enter / G**, works the same as the Arduino button.
- **Waiting LED:** the Pi tells the Arduino when a message is waiting (`WAIT`, or `URGENT` to blink), and `IDLE` once it's acknowledged.
- **Laptops speak too:** each laptop reads incoming messages and "Your message was heard" out loud (checkbox to turn it off).
- **Ctrl+Enter** on a laptop sends the message as Urgent.
- After each announcement the display waits **4 s** for a Got it press before reading the next message (a press skips the wait). The button only ever confirms the message on screen.

## Run it (one computer)

Requires [Node.js](https://nodejs.org) 18+ and Chrome or Edge.

```bash
npm install     # first time only
npm start       # starts the server on port 3000
```

Open three tabs (room key: `change-me`):

1. `http://localhost:3000/display.html` → **Start**
2. `http://localhost:3000` → join as user 1
3. `http://localhost:3000` → join as user 2

Send a message. After it's read aloud, press **Space** (or click **Got it**) on the display tab. The sender sees **✓✓ Heard**.

## Run on the Pi

1. On the Pi, run `npm install` and `npm start`, then open Chromium at `http://localhost:3000/display.html`.
2. On each laptop, open `http://<Pi IP>:3000` (find the IP with `hostname -I`).
3. Upload `got_it_button/got_it_button.ino` to the Arduino. Wire the button to **pin 2** and **GND**, and (optional) an LED with a 220 Ω resistor from **pin 8** to **GND** for the "message waiting" light. The smart home light is the built-in **L** LED, so it needs no wiring. Plug the Arduino into the Pi and click **Connect Arduino button**.

## Use it from any Wi-Fi (remote access)

The laptops don't have to be on the Pi's network. A free Cloudflare quick tunnel gives the Pi a public `https://` link, and STUN (already set in `public/js/mesh.js`) lets the WebRTC links cross home/campus routers.

On the Pi:

1. Install `cloudflared` once. Check your Pi with `uname -m` (`aarch64` = 64-bit, `armv7l` = 32-bit):
   ```bash
   # 64-bit Pi OS
   wget https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64.deb
   sudo dpkg -i cloudflared-linux-arm64.deb
   # 32-bit Pi OS: same two lines with cloudflared-linux-arm.deb
   ```
2. Start the server with a private room key. The link is public, so don't keep `change-me`:
   ```bash
   ROOM_KEY=pick-a-secret npm start
   ```
3. In a second terminal, open the tunnel:
   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```
   It prints a link like `https://random-words.trycloudflare.com`. The link changes every time you restart it.
4. On the Pi, keep using `http://localhost:3000/display.html` (Web Serial for the Arduino only works on localhost).
5. On each laptop, from **any** Wi-Fi, open the `trycloudflare.com` link and join with the room key.

**Check the connection type** on the name tags at the top of each page:

| Label                    | Meaning                                                       |
| ------------------------ | ------------------------------------------------------------- |
| `same network`           | Both on the same Wi-Fi (host candidates)                      |
| `across networks (STUN)` | Different networks, direct peer-to-peer (server-reflexive)    |
| `relayed (TURN)`         | Traffic goes through a TURN relay (needs a TURN server added) |
| `(connecting)` forever   | The network blocks direct links: add a TURN server in `mesh.js` |

Only the web page and signaling go through the tunnel. Chat messages, receipts and light commands still travel directly between peers over the WebRTC data channels. The label is also saved in each CSV log (`path` event).

## Serial messages (9600 baud, one per line)

| Direction     | Line     | Meaning                              |
| ------------- | -------- | ------------------------------------ |
| Arduino → Pi  | `BTN`    | Button pressed (debounced)           |
| Pi → Arduino  | `WAIT`   | Message waiting for Got it: LED on   |
| Pi → Arduino  | `URGENT` | Urgent message waiting: LED blinks   |
| Pi → Arduino  | `IDLE`   | Nothing to acknowledge: LED off      |
| Pi → Arduino  | `LIGHT ON` / `LIGHT OFF` | Smart home light (built-in L LED) |

## Data channel messages (JSON)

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
| `server.js`              | Signaling server (connects the peers) |
| `public/js/chat.js`      | Chat page logic                       |
| `public/js/display.js`   | Pi display: queue, speech, button     |
| `public/js/scheduler.js` | FIFO / priority / Round Robin         |
| `got_it_button/`         | Arduino button + LED code             |
