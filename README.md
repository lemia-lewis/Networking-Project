Networking-Project: Three-Peer Chatroom and Announcement Display

ELEE 4680 final project by **Noshin** and **Le'Mia**.

Two users chat from their laptops over WebRTC. A Raspberry Pi is the third peer: it shows each message on screen and reads it aloud, one at a time, using FIFO, priority, or Round Robin scheduling. Pressing the Arduino **Got it** button sends a **✓✓ Heard** receipt back to the sender.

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

Send a message. After it's read aloud, press the **spacebar** on the display tab to act as the button. The sender sees **✓✓ Heard**.

## Run on the Pi

1. On the Pi, run `npm install` and `npm start`, then open Chromium at `http://localhost:3000/display.html`.
2. On each laptop, open `http://<Pi IP>:3000` (find the IP with `hostname -I`).
3. Upload `arduino/got_it_button/got_it_button.ino` to the Arduino. Wire the button to **pin 2** and **GND**, plug the Arduino into the Pi, and click **Connect Arduino button**.

## Files

| Path                     | Purpose                               |
| ------------------------ | ------------------------------------- |
| `server.js`              | Signaling server (connects the peers) |
| `public/js/chat.js`      | Chat page logic                       |
| `public/js/display.js`   | Pi display: queue, speech, button     |
| `public/js/scheduler.js` | FIFO / priority / Round Robin         |
| `arduino/`               | Got it button code                    |
