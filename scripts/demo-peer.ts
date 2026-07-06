/**
 * Headless demo peer for screenshots and demo videos.
 *
 * Connects to the relay as "Demo Peer", drops a sticky note and a rectangle
 * on the board, then glides its cursor in a lissajous loop for ~45 seconds so
 * a real browser window can show live presence from a second client.
 *
 * Run with the dev server up:  npm run demo:peer
 */
import WebSocket from 'ws';
import { WhiteboardDoc } from '../shared/doc';
import { keyBetween } from '../shared/fracindex';
import type { ClientMsg, ServerMsg, UserInfo } from '../shared/types';

const user: UserInfo = { id: 'demo-peer', name: 'Demo Peer', color: '#c084fc' };
const doc = new WhiteboardDoc(user.id);
const url = process.env.SYNCBOARD_URL ?? 'ws://localhost:8787';
const durationMs = Number(process.env.DURATION_MS ?? 45_000);

const ws = new WebSocket(url);
const send = (msg: ClientMsg) => ws.send(JSON.stringify(msg));

ws.on('open', () => {
  console.log(`connected to ${url} as ${user.name}`);
  send({ t: 'hello', user });
});

ws.on('message', (raw) => {
  const msg = JSON.parse(String(raw)) as ServerMsg;
  if (msg.t !== 'snapshot') return;

  // Merge the current board so our Lamport clock is ahead of everything seen.
  doc.merge(msg.doc);

  const zNote = keyBetween(doc.maxZ(), null);
  const noteOps = doc.set(`demo-note-${Date.now()}`, {
    type: 'note',
    x: 120,
    y: 420,
    w: 200,
    h: 110,
    color: '#facc15',
    text: 'Hi from the demo peer — this note arrived over the wire.',
    z: zNote,
  });
  const rectOps = doc.set(`demo-rect-${Date.now()}`, {
    type: 'rect',
    x: 360,
    y: 400,
    w: 170,
    h: 120,
    color: '#c084fc',
    z: keyBetween(zNote, null),
  });
  send({ t: 'ops', ops: [...noteOps, ...rectOps] });
  console.log('placed a note and a rectangle on the board');

  const start = Date.now();
  const timer = setInterval(() => {
    const t = (Date.now() - start) / 1000;
    send({
      t: 'presence',
      cursor: {
        x: 480 + 220 * Math.sin(t * 1.1),
        y: 330 + 130 * Math.sin(t * 1.7 + 1),
      },
    });
    if (Date.now() - start > durationMs) {
      clearInterval(timer);
      ws.close();
      console.log('demo peer done');
    }
  }, 50);
});

ws.on('error', (err) => {
  console.error('demo peer error (is `npm run dev` running?):', err.message);
  process.exit(1);
});
