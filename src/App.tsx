import { Board } from './components/Board';
import { StatusBar } from './components/StatusBar';
import { Toolbar } from './components/Toolbar';

export function App() {
  return (
    <>
      <Board />
      <Toolbar />
      <StatusBar />
      <div className="brand">
        <strong>SyncBoard</strong> — hand-rolled CRDT · every client is a full replica
      </div>
    </>
  );
}
