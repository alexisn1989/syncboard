/**
 * SyncBoard relay server.
 *
 * Deliberately thin: it keeps its own replica of the document (same CRDT code
 * as the browser), rebroadcasts ops to other clients, hands newcomers a
 * snapshot, and persists to disk. It never arbitrates conflicts — the CRDT
 * merge rules do that identically on every replica.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { WhiteboardDoc } from '../shared/doc';
import type { ClientMsg, ServerMsg, UserInfo } from '../shared/types';

// Deliberately not the generic PORT: dev harnesses inject that for the
// front-end and the relay must not collide with Vite.
const PORT = Number(process.env.SYNCBOARD_PORT || 8787);
const DATA_FILE = join(dirname(fileURLToPath(import.meta.url)), 'data', 'doc.json');

const doc = new WhiteboardDoc('server');
if (existsSync(DATA_FILE)) {
  try {
    doc.merge(JSON.parse(readFileSync(DATA_FILE, 'utf8')));
    console.log(`loaded document from ${DATA_FILE}`);
  } catch (err) {
    console.error('failed to load persisted document:', err);
  }
}

let persistTimer: NodeJS.Timeout | null = null;
function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      mkdirSync(dirname(DATA_FILE), { recursive: true });
      writeFileSync(DATA_FILE, JSON.stringify(doc.serialize()));
    } catch (err) {
      console.error('persist failed:', err);
    }
  }, 500);
}

const wss = new WebSocketServer({ port: PORT });
const users = new Map<WebSocket, UserInfo>();

function send(ws: WebSocket, msg: ServerMsg) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function broadcast(from: WebSocket | null, msg: ServerMsg) {
  const data = JSON.stringify(msg);
  for (const client of wss.clients) {
    if (client !== from && client.readyState === WebSocket.OPEN) client.send(data);
  }
}

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }
    switch (msg.t) {
      case 'hello':
        users.set(ws, msg.user);
        send(ws, {
          t: 'snapshot',
          doc: doc.serialize(),
          users: [...users.values()].filter((u) => u.id !== msg.user.id),
        });
        break;
      case 'ops':
        doc.applyAll(msg.ops);
        broadcast(ws, { t: 'ops', ops: msg.ops });
        schedulePersist();
        break;
      case 'presence': {
        const user = users.get(ws);
        if (user) broadcast(ws, { t: 'presence', user, cursor: msg.cursor });
        break;
      }
    }
  });

  ws.on('close', () => {
    const user = users.get(ws);
    users.delete(ws);
    if (user) broadcast(null, { t: 'leave', userId: user.id });
  });
});

console.log(`SyncBoard relay listening on ws://localhost:${PORT}`);
