# SyncBoard

A real-time collaborative whiteboard built on a **hand-rolled CRDT** — no Yjs, no Automerge. Multiple people draw shapes, sketch with a pen, and edit sticky notes on the same board with live multi-cursor presence. Any client can go fully offline, keep editing, and merge cleanly when it reconnects — with **zero conflict-resolution code on the server**.

- **Frontend:** React 19 + HTML canvas (Vite, TypeScript)
- **Server:** Node + `ws` — a deliberately thin relay that holds its own replica of the same CRDT
- **CRDT core:** ~150 lines in [`shared/`](shared), shared verbatim by browser and server

## Quick start

```bash
npm install
npm run dev        # relay on :8787 + Vite on :5173
```

Open http://localhost:5173 in **two browser windows side by side** and draw. To fake a second collaborator for a demo recording:

```bash
npm run demo:peer  # drops shapes on the board and moves a live cursor for 45s
```

Run the convergence test suite:

```bash
npm test
```

## How the CRDT works

Every client (and the relay) holds a full replica of the document. The document is a **map CRDT of shapes**, and every shape is an **LWW-map** — one last-writer-wins register per field (`x`, `y`, `w`, `h`, `color`, `text`, `points`, `z`, `deleted`).

**Operation** — the only unit of change on the wire:

```ts
{ id: "shape-id", field: "x", value: 250, ts: { c: 41, site: "a3f9c2d1" } }
```

**Ordering — Lamport clocks.** Each op is stamped `(counter, siteId)`. The counter is a Lamport clock: it increments on every local write and fast-forwards past every remote timestamp observed, so a write that *happens after* another always carries a larger counter. Concurrent writes (neither saw the other) tie-break on site id — arbitrary, but **identical on every replica**, which is all convergence requires.

**Merge rule — take the max.** A replica keeps, per `(shape, field)`, the value with the highest timestamp. Taking a maximum is commutative, associative, and idempotent, therefore any two replicas that have seen the same set of ops — in any order, duplicated any number of times — materialize the identical board. That's the whole convergence argument, and it's what the property tests in [`tests/crdt.test.ts`](tests/crdt.test.ts) verify by replaying shuffled op sets into independent replicas.

**Deletes — tombstones.** Deleting sets an LWW `deleted` flag rather than removing state, so a delete racing a concurrent move resolves by timestamp like any other write instead of resurrecting or corrupting the shape.

**Z-order — fractional indexing.** Stacking order is a base-62 string key ordered by plain string comparison; `keyBetween(a, b)` ([`shared/fracindex.ts`](shared/fracindex.ts)) generates a key strictly between any two neighbors, so restacking one shape never renumbers the others — concurrent restacks just interleave.

**Offline & reconnect.** While disconnected (network drop or the "Go offline" switch in the UI), ops accumulate in an outbox mirrored to `localStorage`, and the board stays fully editable against the local replica. On reconnect the client flushes the outbox and merges the server's snapshot. Because merge is idempotent, at-least-once delivery is sufficient — resending an op the server already saw is a no-op.

```
   browser A  ──ops──▶ ┌───────────────┐ ──ops──▶  browser B
   (replica)  ◀──ops── │  relay :8787  │ ◀──ops──  (replica)
                       │ (replica too) │
   browser C (offline) └──────┬────────┘
   (replica + outbox)         ▼
        ...reconnects,   doc.json snapshot
        flushes outbox,
        merges snapshot
```

The relay never arbitrates conflicts — it applies ops to its own replica (for snapshots/persistence) and rebroadcasts them. All conflict resolution is the merge rule, running identically everywhere.

### Wire-noise control

Drags and pen strokes update the local replica on every pointer event (instant feedback) but coalesce network sends per `(shape, field)` on a 40 ms timer — later writes to the same field supersede earlier ones anyway, so only the newest op per field needs to go out. Cursor presence is ephemeral (not part of the document) and throttled to ~30 Hz.

## What the tests prove

`npm test` covers the properties that make this a CRDT rather than "last write hopefully wins":

- **Convergence:** the same 60-op set from 3 concurrent writers, replayed into 5 replicas in different shuffled orders, yields byte-identical documents.
- **Commutativity + idempotence** of both single ops and whole-snapshot merges.
- **Deterministic tie-breaks** for truly concurrent writes.
- **Offline divergence** merging to the same state in both directions, preserving non-conflicting edits.
- **Delete vs. concurrent edit** resolving identically everywhere.
- **Fractional indexing** staying strictly ordered under 1000 random front/back/middle insertions.

## Design decisions & trade-offs

- **Field-granular LWW, not text CRDT.** Two people editing *different* fields of the same shape (one moves, one recolors) merge losslessly. Two people editing the *same* field concurrently keeps exactly one value — the right call for geometry, and an honest trade-off for note text (a character-level sequence CRDT like RGA is the natural next step).
- **Local-only undo.** Undo reverts *your* last action by issuing new ops with the old values — the standard collaborative-app behavior (undoing someone else's work with plain op-reversal is a research-grade problem).
- **Tombstones are kept forever.** Correct and simple; a production system would garbage-collect them behind a version vector.
- **At-least-once, not exactly-once.** Idempotent merge makes redelivery free, so there's no ack protocol. A production system would add acks purely to know when the outbox can be trimmed.

## Project layout

```
shared/     CRDT core — used by browser AND server
  clock.ts      Lamport clock + total order on timestamps
  doc.ts        the LWW-map document (apply / set / merge / serialize)
  fracindex.ts  fractional indexing for z-order
  types.ts      ops, shapes, wire protocol
server/     thin WebSocket relay + JSON snapshot persistence
src/        React app: canvas board, toolbar, presence, offline switch
  net/connection.ts   reconnecting socket + offline outbox
  store.ts            local replica + UI state, localStorage cache
tests/      convergence property tests (vitest)
scripts/    headless demo peer
```
