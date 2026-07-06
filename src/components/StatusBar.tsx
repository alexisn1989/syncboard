import { useSyncExternalStore } from 'react';
import { store } from '../store';

const STATUS_LABEL: Record<string, string> = {
  online: 'Live',
  connecting: 'Connecting…',
  offline: 'Reconnecting…',
  paused: 'Offline (simulated)',
};

export function StatusBar() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  const peers = [...store.peers.values()];
  const status = store.status;
  const pending = store.pendingCount;

  return (
    <div className="statusbar">
      <div className="avatars">
        <span className="avatar" style={{ background: store.user.color }} title={`${store.user.name} (you)`}>
          {store.user.name[0]}
        </span>
        {peers.map((p) => (
          <span key={p.id} className="avatar" style={{ background: p.color }} title={p.name}>
            {p.name[0]}
          </span>
        ))}
      </div>
      <span className={`dot ${status}`} />
      <span className="status-label">{STATUS_LABEL[status] ?? status}</span>
      {pending > 0 && status !== 'online' && <span className="badge">{pending} queued</span>}
      <button className="offline-btn" onClick={() => store.toggleOffline()}>
        {store.conn.paused ? 'Reconnect' : 'Go offline'}
      </button>
    </div>
  );
}
