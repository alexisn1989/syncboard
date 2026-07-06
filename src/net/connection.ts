import type { ClientMsg, CursorPos, Op, ServerMsg, UserInfo } from '../../shared/types';

export type ConnStatus = 'connecting' | 'online' | 'offline' | 'paused';

/**
 * WebSocket client with an offline outbox.
 *
 * While disconnected (network drop or the "Go offline" switch), ops queue in
 * `pending`; on reconnect the whole outbox is flushed and the server replies
 * with a snapshot we merge. Because CRDT apply is idempotent, resending an op
 * the server already saw is harmless — convergence never depends on
 * exactly-once delivery.
 */
export class Connection {
  pending: Op[];
  paused = false;
  status: ConnStatus = 'connecting';
  onMessage: (msg: ServerMsg) => void = () => {};
  onStatus: (s: ConnStatus) => void = () => {};

  private ws: WebSocket | null = null;
  private retryDelay = 500;

  constructor(
    private user: UserInfo,
    pending: Op[] = [],
  ) {
    this.pending = pending;
  }

  connect(): void {
    if (this.paused) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.retryDelay = 500;
      this.send({ t: 'hello', user: this.user });
      if (this.pending.length > 0) {
        this.send({ t: 'ops', ops: this.pending });
        this.pending = [];
      }
      this.setStatus('online');
    };
    ws.onmessage = (ev) => {
      try {
        this.onMessage(JSON.parse(ev.data as string) as ServerMsg);
      } catch {
        // ignore malformed frames
      }
    };
    ws.onclose = () => {
      this.ws = null;
      if (this.paused) {
        this.setStatus('paused');
        return;
      }
      this.setStatus('offline');
      setTimeout(() => this.connect(), this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, 8000);
    };
    ws.onerror = () => ws.close();
  }

  sendOps(ops: Op[]): void {
    if (ops.length === 0) return;
    if (!this.paused && this.ws?.readyState === WebSocket.OPEN) {
      this.send({ t: 'ops', ops });
    } else {
      this.pending.push(...ops);
    }
  }

  sendPresence(cursor: CursorPos | null): void {
    if (!this.paused && this.ws?.readyState === WebSocket.OPEN) {
      this.send({ t: 'presence', cursor });
    }
  }

  /** The demo's "simulate offline" switch. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      if (this.ws) this.ws.close();
      else this.setStatus('paused');
    } else {
      this.retryDelay = 500;
      this.setStatus('connecting');
      this.connect();
    }
  }

  private send(msg: ClientMsg): void {
    this.ws?.send(JSON.stringify(msg));
  }

  private setStatus(s: ConnStatus): void {
    if (s === this.status) return;
    this.status = s;
    this.onStatus(s);
  }
}
