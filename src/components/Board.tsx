import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Shape } from '../../shared/types';
import { store, type Peer, type Tool } from '../store';

type Drag =
  | { mode: 'move'; id: string; grabX: number; grabY: number }
  | { mode: 'resize'; id: string }
  | { mode: 'create'; id: string; startX: number; startY: number }
  | { mode: 'pen'; id: string; pts: number[] };

const HANDLE = 10;
const KEY_TOOLS: Record<string, Tool> = { v: 'select', p: 'pen', r: 'rect', o: 'ellipse', n: 'note' };

export function Board() {
  useSyncExternalStore(store.subscribe, store.getVersion);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [, bumpSize] = useState(0);

  useEffect(() => {
    const onResize = () => bumpSize((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        store.undo();
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (store.selection) store.deleteShape(store.selection);
        return;
      }
      const tool = KEY_TOOLS[e.key.toLowerCase()];
      if (tool) store.setTool(tool);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Redraw after every committed render (store version, size, editing state).
  useEffect(() => {
    draw(canvasRef.current, editing);
  });

  const toLocal = (e: React.PointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    try {
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // pointer already released (or synthetic event) — drag still works
    }
    const { x, y } = toLocal(e);
    const tool = store.tool;

    if (tool === 'select') {
      const sel = store.selection ? store.doc.getShape(store.selection) : undefined;
      if (sel && sel.type !== 'pen' && inHandle(sel, x, y)) {
        store.pushUndo(store.snapshotFields(sel.id, ['w', 'h']));
        dragRef.current = { mode: 'resize', id: sel.id };
        return;
      }
      const hit = hitTest(x, y);
      if (hit) {
        store.select(hit.id);
        store.pushUndo(store.snapshotFields(hit.id, ['x', 'y']));
        dragRef.current = { mode: 'move', id: hit.id, grabX: x - hit.x, grabY: y - hit.y };
      } else {
        store.select(null);
      }
    } else if (tool === 'pen') {
      const id = store.createShape({ type: 'pen', x, y, w: 0, h: 0, color: store.color, points: [0, 0] });
      store.pushUndo([{ id, field: 'deleted', value: true }]);
      dragRef.current = { mode: 'pen', id, pts: [x, y] };
    } else if (tool === 'note') {
      const id = store.createShape({
        type: 'note',
        x: x - 90,
        y: y - 60,
        w: 180,
        h: 120,
        color: store.color,
        text: '',
      });
      store.pushUndo([{ id, field: 'deleted', value: true }]);
      store.setTool('select');
      store.select(id);
      setEditing(id);
    } else {
      const id = store.createShape({ type: tool, x, y, w: 1, h: 1, color: store.color });
      store.pushUndo([{ id, field: 'deleted', value: true }]);
      dragRef.current = { mode: 'create', id, startX: x, startY: y };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { x, y } = toLocal(e);
    store.sendCursor({ x, y });
    const drag = dragRef.current;
    if (!drag) return;

    if (drag.mode === 'move') {
      store.applyLocal(drag.id, { x: x - drag.grabX, y: y - drag.grabY }, { coalesce: true });
    } else if (drag.mode === 'resize') {
      const s = store.doc.getShape(drag.id);
      if (!s) return;
      store.applyLocal(drag.id, { w: Math.max(16, x - s.x), h: Math.max(16, y - s.y) }, { coalesce: true });
    } else if (drag.mode === 'create') {
      store.applyLocal(
        drag.id,
        {
          x: Math.min(x, drag.startX),
          y: Math.min(y, drag.startY),
          w: Math.abs(x - drag.startX),
          h: Math.abs(y - drag.startY),
        },
        { coalesce: true },
      );
    } else {
      // pen: keep points relative to a live-updating bounding box
      drag.pts.push(x, y);
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (let i = 0; i < drag.pts.length; i += 2) {
        minX = Math.min(minX, drag.pts[i]);
        maxX = Math.max(maxX, drag.pts[i]);
        minY = Math.min(minY, drag.pts[i + 1]);
        maxY = Math.max(maxY, drag.pts[i + 1]);
      }
      const rel = drag.pts.map((v, i) => (i % 2 === 0 ? v - minX : v - minY));
      store.applyLocal(
        drag.id,
        { x: minX, y: minY, w: maxX - minX, h: maxY - minY, points: rel },
        { coalesce: true },
      );
    }
  };

  const onPointerUp = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag) {
      if (drag.mode === 'create') {
        const s = store.doc.getShape(drag.id);
        if (s && (s.w < 8 || s.h < 8)) {
          store.applyLocal(drag.id, { x: s.x - 60, y: s.y - 40, w: 120, h: 80 });
        }
        store.setTool('select');
        store.select(drag.id);
      }
      store.flush();
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    const hit = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (hit?.type === 'note') {
      store.select(hit.id);
      setEditing(hit.id);
    }
  };

  const commitText = (id: string, text: string) => {
    store.pushUndo(store.snapshotFields(id, ['text']));
    store.applyLocal(id, { text });
    setEditing(null);
  };

  const editShape = editing ? store.doc.getShape(editing) : undefined;
  const cursorClass = store.tool === 'select' ? 'board select-tool' : 'board draw-tool';

  return (
    <div className={cursorClass}>
      <canvas
        ref={canvasRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => store.sendCursor(null)}
        onDoubleClick={onDoubleClick}
      />
      {editShape && (
        <textarea
          key={editShape.id}
          className="note-editor"
          style={{
            left: editShape.x + 10,
            top: editShape.y + 10,
            width: editShape.w - 20,
            height: editShape.h - 20,
          }}
          autoFocus
          defaultValue={editShape.text ?? ''}
          placeholder="Type a note…"
          onBlur={(e) => commitText(editShape.id, e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.currentTarget.blur();
            }
          }}
        />
      )}
    </div>
  );
}

// --- hit testing ---

function hitTest(x: number, y: number): Shape | null {
  const shapes = store.doc.getShapes();
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    const pad = s.type === 'pen' ? 6 : 0;
    if (x < s.x - pad || y < s.y - pad || x > s.x + s.w + pad || y > s.y + s.h + pad) continue;
    if (s.type === 'ellipse') {
      const nx = (x - (s.x + s.w / 2)) / (s.w / 2 || 1);
      const ny = (y - (s.y + s.h / 2)) / (s.h / 2 || 1);
      if (nx * nx + ny * ny > 1.15) continue;
    }
    return s;
  }
  return null;
}

function inHandle(s: Shape, x: number, y: number): boolean {
  const hx = s.x + s.w;
  const hy = s.y + s.h;
  return Math.abs(x - hx) <= HANDLE && Math.abs(y - hy) <= HANDLE;
}

// --- rendering ---

let gridPattern: CanvasPattern | null = null;

function draw(canvas: HTMLCanvasElement | null, editingId: string | null) {
  if (!canvas) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  drawGrid(ctx, w, h);
  for (const s of store.doc.getShapes()) drawShape(ctx, s, editingId);
  const sel = store.selection ? store.doc.getShape(store.selection) : undefined;
  if (sel) drawSelection(ctx, sel);
  for (const p of store.peers.values()) {
    if (p.cursor) drawCursor(ctx, p);
  }
}

function drawGrid(ctx: CanvasRenderingContext2D, w: number, h: number) {
  if (!gridPattern) {
    const tile = document.createElement('canvas');
    tile.width = tile.height = 24;
    const tc = tile.getContext('2d')!;
    tc.fillStyle = 'rgba(255,255,255,0.07)';
    tc.beginPath();
    tc.arc(1.5, 1.5, 1.2, 0, Math.PI * 2);
    tc.fill();
    gridPattern = ctx.createPattern(tile, 'repeat');
  }
  if (gridPattern) {
    ctx.fillStyle = gridPattern;
    ctx.fillRect(0, 0, w, h);
  }
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawShape(ctx: CanvasRenderingContext2D, s: Shape, editingId: string | null) {
  ctx.save();
  if (s.type === 'rect') {
    roundedRectPath(ctx, s.x, s.y, s.w, s.h, 8);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (s.type === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, Math.max(1, s.w / 2), Math.max(1, s.h / 2), 0, 0, Math.PI * 2);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2;
    ctx.stroke();
  } else if (s.type === 'pen') {
    const pts = s.points ?? [];
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (pts.length >= 4) {
      ctx.beginPath();
      ctx.moveTo(s.x + pts[0], s.y + pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(s.x + pts[i], s.y + pts[i + 1]);
      ctx.stroke();
    } else if (pts.length === 2) {
      ctx.beginPath();
      ctx.arc(s.x + pts[0], s.y + pts[1], 1.5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (s.type === 'note') {
    ctx.shadowColor = 'rgba(0,0,0,0.4)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    roundedRectPath(ctx, s.x, s.y, s.w, s.h, 10);
    ctx.fillStyle = s.color;
    ctx.fill();
    ctx.shadowColor = 'transparent';
    if (s.id !== editingId && s.text) {
      ctx.fillStyle = '#1b1e27';
      ctx.font = '500 14px system-ui, sans-serif';
      ctx.textBaseline = 'top';
      wrapText(ctx, s.text, s.x + 10, s.y + 10, s.w - 20, 19, s.y + s.h - 12);
    }
  }
  ctx.restore();
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxY: number,
) {
  let cursorY = y;
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        ctx.fillText(line, x, cursorY);
        cursorY += lineHeight;
        if (cursorY > maxY) return;
        line = word;
      } else {
        line = candidate;
      }
    }
    ctx.fillText(line, x, cursorY);
    cursorY += lineHeight;
    if (cursorY > maxY) return;
  }
}

function drawSelection(ctx: CanvasRenderingContext2D, s: Shape) {
  ctx.save();
  ctx.strokeStyle = '#60a5fa';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(s.x - 4, s.y - 4, s.w + 8, s.h + 8);
  ctx.setLineDash([]);
  if (s.type !== 'pen') {
    ctx.fillStyle = '#60a5fa';
    ctx.fillRect(s.x + s.w - 4, s.y + s.h - 4, 8, 8);
  }
  ctx.restore();
}

function drawCursor(ctx: CanvasRenderingContext2D, p: Peer) {
  const { x, y } = p.cursor!;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 16);
  ctx.lineTo(4.5, 12.5);
  ctx.lineTo(11, 12);
  ctx.closePath();
  ctx.fillStyle = p.color;
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.55)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.font = '600 11px system-ui, sans-serif';
  const w = ctx.measureText(p.name).width;
  roundedRectPath(ctx, 12, 18, w + 12, 18, 9);
  ctx.fillStyle = p.color;
  ctx.fill();
  ctx.fillStyle = '#0d0f14';
  ctx.textBaseline = 'middle';
  ctx.fillText(p.name, 18, 27.5);
  ctx.restore();
}
