import { LamportClock, compareTs } from './clock';
import type { Op, SerializedDoc, Shape, Timestamp } from './types';

interface Cell {
  value: unknown;
  ts: Timestamp;
}

/**
 * The whiteboard document: a map CRDT of shapes, where every shape is an
 * LWW-map (one last-writer-wins register per field).
 *
 * Convergence argument: state is a function of the maximum-timestamp write
 * per (shape, field). Taking a max is commutative, associative, and
 * idempotent, so any two replicas that have seen the same set of ops — in any
 * order, with any duplication — materialize the same document. Deletes are
 * tombstones (an LWW `deleted` flag), so delete/edit races resolve by
 * timestamp like any other write.
 */
export class WhiteboardDoc {
  readonly clock: LamportClock;
  private shapes = new Map<string, Map<string, Cell>>();

  constructor(site: string) {
    this.clock = new LamportClock(site);
  }

  /** Apply one op (local or remote). Returns true iff it won LWW. */
  apply(op: Op): boolean {
    this.clock.observe(op.ts);
    let fields = this.shapes.get(op.id);
    if (!fields) {
      fields = new Map();
      this.shapes.set(op.id, fields);
    }
    const cur = fields.get(op.field);
    if (cur && compareTs(op.ts, cur.ts) <= 0) return false;
    fields.set(op.field, { value: op.value, ts: op.ts });
    return true;
  }

  applyAll(ops: Op[]): boolean {
    let changed = false;
    for (const op of ops) changed = this.apply(op) || changed;
    return changed;
  }

  /** Stamp and apply local field writes; returns the ops to broadcast. */
  set(id: string, fields: Record<string, unknown>): Op[] {
    const ops: Op[] = [];
    for (const [field, value] of Object.entries(fields)) {
      const op: Op = { id, field, value, ts: this.clock.tick() };
      this.apply(op);
      ops.push(op);
    }
    return ops;
  }

  getField(id: string, field: string): unknown {
    return this.shapes.get(id)?.get(field)?.value;
  }

  /** Materialize one shape; undefined if unknown or tombstoned. */
  getShape(id: string): Shape | undefined {
    const fields = this.shapes.get(id);
    if (!fields || !fields.has('type')) return undefined;
    if (fields.get('deleted')?.value === true) return undefined;
    const shape: Record<string, unknown> = { id };
    for (const [k, cell] of fields) shape[k] = cell.value;
    return shape as unknown as Shape;
  }

  /** Live shapes sorted by fractional z-index, ties broken by id. */
  getShapes(): Shape[] {
    const out: Shape[] = [];
    for (const id of this.shapes.keys()) {
      const s = this.getShape(id);
      if (s) out.push(s);
    }
    out.sort((a, b) => (a.z === b.z ? (a.id < b.id ? -1 : 1) : a.z < b.z ? -1 : 1));
    return out;
  }

  /** Highest z key in the doc (including tombstoned shapes), or null. */
  maxZ(): string | null {
    let max: string | null = null;
    for (const fields of this.shapes.values()) {
      const z = fields.get('z')?.value;
      if (typeof z === 'string' && (max === null || z > max)) max = z;
    }
    return max;
  }

  serialize(): SerializedDoc {
    const out: SerializedDoc = {};
    for (const [id, fields] of this.shapes) {
      const f: Record<string, [unknown, number, string]> = {};
      for (const [k, cell] of fields) f[k] = [cell.value, cell.ts.c, cell.ts.site];
      out[id] = f;
    }
    return out;
  }

  /** Merge a serialized replica. Idempotent and commutative by construction. */
  merge(snapshot: SerializedDoc): boolean {
    let changed = false;
    for (const [id, fields] of Object.entries(snapshot)) {
      for (const [field, [value, c, site]] of Object.entries(fields)) {
        changed = this.apply({ id, field, value, ts: { c, site } }) || changed;
      }
    }
    return changed;
  }
}
