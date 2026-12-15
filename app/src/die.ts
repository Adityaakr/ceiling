import { decode, type Chip, type Gate } from "../../chips/index.js";

/**
 * Draws a chip from its netlist. Nothing here is decorative: every cell is a gate, every trace is a net
 * between two gates (or a pin and a gate), and a cell lights when that gate outputs 1 for the current input.
 * The policy chip is split into the blocks its input groups form; other chips are one block, laid out by depth.
 */

const POLICY_PINS = 54;

/** Blocks come from each gate's input cone: which of the five input groups can reach it. */
export const BLOCKS = ["Amount limits", "Daily sum", "New-payee sum", "Clock", "Verdict"] as const;
const PIN_GROUPS = [["amount", 0, 16], ["spent today", 16, 16], ["spent, new payees", 32, 16], ["approved", 48, 1], ["hour", 49, 5]] as const;

const CONE_BLOCK: Record<number, number> = {1: 0, 3: 1, 5: 2, 16: 3};

export interface DieModel {
  gates: Gate[];
  nIn: number;
  nOut: number;
  /** Signal index (as in the netlist) to logic depth; pins are 0. */
  level: Uint8Array;
  depth: number;
  /** Gate index to block index. */
  block: Uint8Array;
}

export function dieModel(chip: Chip): DieModel {
  const gates = decode(chip);
  const base = 2 + chip.nIn;
  const level = new Uint8Array(base + gates.length);
  const cone = new Uint8Array(base + gates.length);
  if (chip.nIn === POLICY_PINS) PIN_GROUPS.forEach(([, first, width], group) => cone.fill(1 << group, 2 + first, 2 + first + width));
  gates.forEach(([a, b], i) => {
    level[base + i] = 1 + Math.max(level[a], level[b]);
    cone[base + i] = cone[a] | cone[b];
  });
  return {
    gates, nIn: chip.nIn, nOut: chip.nOut, level,
    depth: level.reduce((most, value) => Math.max(most, value), 0),
    block: Uint8Array.from(gates, (_, i) => CONE_BLOCK[cone[base + i]] ?? 4),
  };
}

/** Every signal's value for one packed input: constants, pins, then gates in netlist order. */
export function signals(model: DieModel, input: Uint8Array): Uint8Array {
  const values = new Uint8Array(2 + model.nIn + model.gates.length);
  values[1] = 1;
  for (let i = 0; i < model.nIn; i++) values[2 + i] = (input[i >> 3] >> (i & 7)) & 1;
  model.gates.forEach(([a, b], i) => { values[2 + model.nIn + i] = 1 ^ (values[a] & values[b]); });
  return values;
}

export type Box = [x: number, y: number, w: number, h: number];

type Place = {boxes: Box[]; regions: Box[]; rails: [number, number, number][]; outs: Box[]; pad: number; tall: boolean};

/** One block of gates ordered by logic depth, so a signal crosses it from the inputs to the outputs. */
function layoutPlain(model: DieModel, w: number, h: number): Place {
  const base = 2 + model.nIn;
  const boxes: Box[] = new Array(base + model.gates.length);
  const tall = h > 3 * w;
  const pad = Math.max(4, Math.min(13, (2.1 * Math.min(w, h)) / 100, (0.62 * (tall ? w : h)) / model.nIn));
  const m = Math.max(5, Math.min(13, (2.1 * Math.min(w, h)) / 100)) * 2.6;
  const iw = w - 2 * m, ih = h - 2 * m;
  const order = [...model.gates.keys()].sort((a, b) => model.level[base + a] - model.level[base + b] || a - b);
  const rows = Math.max(2, Math.round(Math.sqrt((order.length * ih * 1.35) / iw)));
  const rh = ih / rows;
  const columns = Math.ceil(order.length / rows);
  const cw = iw / columns;
  const rails = Array.from({length: rows + 1}, (_, row): [number, number, number] => [m, m + row * rh, iw]);
  order.forEach((gate, k) => {
    const column = tall ? k % columns : Math.floor(k / rows), row = tall ? Math.floor(k / columns) : k % rows;
    const [a, b] = model.gates[gate];
    boxes[base + gate] = [m + column * cw + cw * 0.12, m + row * rh + rh * 0.16, cw * (a === b ? 0.46 : 0.76), rh * 0.68];
  });
  const e = m / 2.5;
  const edge = (i: number, n: number, far: boolean, size: number): Box => {
    const at = m + ((i + 0.5) / n) * (tall ? iw : ih), off = far ? (tall ? h : w) - e : e;
    return tall ? [at - size / 2, off - size / 2, size, size] : [off - size / 2, at - size / 2, size, size];
  };
  for (let i = 0; i < model.nIn; i++) boxes[2 + i] = edge(i, model.nIn, false, pad);
  const outs = Array.from({length: model.nOut}, (_, i) => edge(i, model.nOut, true, pad * 1.25));
  return {boxes, regions: [[m, m, iw, ih]], rails, outs, pad, tall};
}

/** Places pins and gates inside a w by h die. Wide dies run left to right; narrow ones run top to bottom. */
export function layout(model: DieModel, w: number, h: number): Place {
  if (model.nIn !== POLICY_PINS) return layoutPlain(model, w, h);
  const base = 2 + model.nIn;
  const boxes: Box[] = new Array(base + model.gates.length);
  const tall = h > w;
  const u = Math.min(w, h) / 100;
  const pad = Math.max(5, Math.min(13, 2.1 * u));
  const m = pad * 2.6;
  const gap = Math.max(7, 2.4 * u);
  const iw = w - 2 * m;
  const ih = h - 2 * m;
  const regions: Box[] = [];
  const rails: [number, number, number][] = [];
  if (tall) {
    const a = ih * 0.2, s = ih * 0.335, v = ih - a - 2 * s - 3 * gap;
    regions.push([m, m, iw, a], [m, m + a + gap, iw, s], [m, m + a + s + 2 * gap, iw, s],
      [m, m + ih - v, iw * 0.56, v], [m + iw * 0.56 + gap, m + ih - v, iw * 0.44 - gap, v]);
  } else {
    const a = iw * 0.19, v = iw * 0.105, s = iw - a - v - 2 * gap, half = (ih - gap) / 2;
    regions.push([m, m, a, ih], [m + a + gap, m, s, half], [m + a + gap, m + half + gap, s, half],
      [m + iw - v, m + ih * 0.46 + gap, v, ih * 0.54 - gap], [m + iw - v, m, v, ih * 0.46]);
  }
  regions.forEach((region, index) => {
    const members = [...model.block.keys()].filter(i => model.block[i] === index);
    const [x, y, bw, bh] = region;
    // Standard-cell rows about 1.7 times wider than tall, filled column by column so a ripple carry reads left to right.
    const rows = Math.max(2, Math.round(Math.sqrt((members.length * bh * 1.35) / bw)));
    const rh = bh / rows;
    const lanes: number[][] = Array.from({length: rows}, () => []);
    members.forEach((gate, k) => lanes[k % rows].push(gate));
    for (let row = 0; row <= rows; row++) rails.push([x, y + row * rh, bw]);
    lanes.forEach((lane, row) => {
      // An inverter (both inputs on one net) takes half the width of a two-input gate.
      const size = (gate: number) => model.gates[gate][0] === model.gates[gate][1] ? 1 : 1.9;
      const unit = bw / Math.max(lane.reduce((sum, gate) => sum + size(gate), 0), (members.length / rows) * 1.2);
      let cx = x;
      for (const gate of lane) {
        const cw = size(gate) * unit;
        boxes[base + gate] = [cx + cw * 0.1, y + row * rh + rh * 0.16, cw * 0.8, rh * 0.68];
        cx += cw;
      }
    });
  });
  const line = (first: number, count: number, x: number, y: number, dx: number, dy: number) => {
    for (let i = 0; i < count; i++) boxes[2 + first + i] = [x + dx * i - pad / 2, y + dy * i - pad / 2, pad, pad];
  };
  const e = pad * 1.05;
  const [amount, daily, fresh, clock, verdict] = regions;
  if (tall) {
    line(0, 16, amount[0] + iw / 32, e, iw / 16, 0);
    line(16, 16, e, daily[1] + daily[3] / 32, 0, daily[3] / 16);
    line(32, 16, w - e, fresh[1] + fresh[3] / 32, 0, fresh[3] / 16);
    line(49, 5, clock[0] + clock[2] / 10, h - e, clock[2] / 5, 0);
    line(48, 1, e, clock[1] + clock[3] / 2, 0, 0);
  } else {
    line(0, 16, e, amount[1] + ih / 32, 0, ih / 16);
    line(16, 16, daily[0] + daily[2] / 32, e, daily[2] / 16, 0);
    line(32, 16, fresh[0] + fresh[2] / 32, h - e, fresh[2] / 16, 0);
    line(49, 5, w - e, clock[1] + clock[3] / 10, 0, clock[3] / 5);
    line(48, 1, clock[0] + clock[2] / 2, h - e, 0, 0);
  }
  const outs: Box[] = [0, 1].map(i => tall
    ? [verdict[0] + (verdict[2] * (2 * i + 1)) / 4 - pad * 0.8, h - e - pad * 0.8, pad * 1.6, pad * 1.6]
    : [w - e - pad * 0.8, verdict[1] + (verdict[3] * (2 * i + 1)) / 4 - pad * 0.8, pad * 1.6, pad * 1.6]);
  return {boxes, regions, rails, outs, pad, tall};
}

export interface Die {
  /** Shows the chip deciding one packed input; resolves once the outputs have settled. */
  run(input: Uint8Array, animate?: boolean, ms?: number): Promise<void>;
  /** Dims every block except these; null clears. */
  focus(blocks: number[] | null): void;
  /** Swaps in another chip with the same pins and shows it deciding `input`, or dark without one. */
  load(chip: Chip, input?: Uint8Array): void;
  /** Where the pins sit inside the canvas, or null while it has no size. */
  ports(): {ins: Box[]; outs: Box[]} | null;
}

const AMBER = "255,190,92";
const METAL = "168,184,214";

export function mountDie(canvas: HTMLCanvasElement, chip: Chip, mark: string, onProbe?: (text: string) => void): Die {
  let model = dieModel(chip);
  const base = 2 + model.nIn;
  const ctx = canvas.getContext("2d")!;
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const dark = () => new Uint8Array(base + model.gates.length);
  let width = 0, height = 0, dpr = 1;
  let place: ReturnType<typeof layout>;
  let plate: HTMLCanvasElement;
  let now = signals(model, new Uint8Array(7));
  let from = now;
  let front = model.depth + 3;
  let frame = 0;
  let dim: number[] | null = null;
  let probe = -1;
  let settle: (() => void) | null = null;

  const center = (signal: number): [number, number] => {
    const [x, y, w, h] = place.boxes[signal];
    return [x + w / 2, y + h / 2];
  };
  const shown = (signal: number) => (model.level[signal] <= front ? now : from)[signal];
  const off = (gate: number) => dim !== null && !dim.includes(model.block[gate]);

  /** Manhattan route: leave the source on a row track, turn once, drop into the destination. */
  const route = (c: CanvasRenderingContext2D, source: number, target: number) => {
    const [x1, y1] = center(source);
    const [x2, y2] = center(target);
    const [, , w, h] = place.boxes[target];
    const track = (((source * 7) % 11) / 10 - 0.5);
    const tx = x2 + track * w * 0.7;
    const ty = y1 + track * h * 0.9;
    c.moveTo(x1, y1);
    c.lineTo(x1, ty);
    c.lineTo(tx, ty);
    c.lineTo(tx, y2);
  };

  /** One NAND cell: two diffusion strips crossed by a poly finger per input net, with the output contact at the right. */
  const cell = (c: CanvasRenderingContext2D, gate: number, strip: string, poly: string) => {
    const [x, y, w, h] = place.boxes[base + gate];
    const [a, b] = model.gates[gate];
    c.fillStyle = strip;
    c.fillRect(x, y + h * 0.1, w, h * 0.3);
    c.fillRect(x, y + h * 0.6, w, h * 0.3);
    c.fillStyle = poly;
    const finger = Math.max(1, Math.min(2.4, h * 0.11));
    for (const at of a === b ? [0.36] : [0.26, 0.54]) c.fillRect(x + w * at - finger / 2, y, finger, h);
    c.fillRect(x + w - finger * 1.6, y + h * 0.25, finger * 1.6, h * 0.5);
  };

  const drawPlate = () => {
    plate = document.createElement("canvas");
    plate.width = canvas.width;
    plate.height = canvas.height;
    const c = plate.getContext("2d")!;
    c.scale(dpr, dpr);
    const sheen = c.createLinearGradient(0, 0, width, height);
    sheen.addColorStop(0, "#161b26");
    sheen.addColorStop(0.45, "#10141d");
    sheen.addColorStop(1, "#171a22");
    c.fillStyle = sheen;
    c.fillRect(0, 0, width, height);
    // Seal ring, then one ground plane per block.
    c.strokeStyle = `rgba(${METAL},.2)`;
    c.lineWidth = 1;
    c.strokeRect(0.5, 0.5, width - 1, height - 1);
    const ring = Math.round(place.pad * 2.1) + 0.5;
    c.strokeStyle = `rgba(${METAL},.1)`;
    c.strokeRect(ring, ring, width - 2 * ring, height - 2 * ring);
    c.fillStyle = `rgba(${METAL},.035)`;
    for (const [x, y, w, h] of place.regions) c.fillRect(x - 2, y - 2, w + 4, h + 4);
    c.lineWidth = Math.max(0.5, width / 2400);
    c.strokeStyle = `rgba(${METAL},.13)`;
    c.beginPath();
    model.gates.forEach(([a, b], i) => {
      if (a > 1) route(c, a, base + i);
      if (b > 1 && b !== a) route(c, b, base + i);
    });
    c.stroke();
    // Supply rails: power above each row, ground below it.
    c.fillStyle = `rgba(${METAL},.1)`;
    place.rails.forEach(([x, y, w]) => c.fillRect(x, y, w, 1));
    model.gates.forEach((_, i) => cell(c, i, "#2b3447", "#56627c"));
    c.fillStyle = "#3a4356";
    for (let i = 2; i < base; i++) c.fillRect(...place.boxes[i]);
    for (const box of place.outs) c.fillRect(...box);
    if (!place.tall) {
      c.fillStyle = `rgba(${METAL},.5)`;
      c.font = `500 ${Math.max(7, place.pad * 0.72)}px ui-monospace, Menlo, monospace`;
      c.textBaseline = "middle";
      c.fillText(mark, place.pad * 3, height - place.pad * 1.05);
    }
  };

  const draw = () => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(plate, 0, 0);
    ctx.scale(dpr, dpr);
    // Lit nets add light the way overlapping metal would glow under one lamp.
    ctx.globalCompositeOperation = "lighter";
    ctx.lineWidth = Math.max(0.6, width / 1900);
    for (const hot of [false, true]) {
      ctx.strokeStyle = `rgba(${AMBER},${hot ? 0.8 : 0.3})`;
      ctx.beginPath();
      model.gates.forEach(([a, b], i) => {
        if (off(i)) return;
        for (const s of a === b ? [a] : [a, b]) {
          if (s < 2 || !shown(s)) continue;
          const near = front - model.level[base + i];
          if ((near >= 0 && near < 2.5 && front < model.depth) === hot) route(ctx, s, base + i);
        }
      });
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
    model.gates.forEach((_, i) => {
      const s = base + i;
      if (!shown(s)) return;
      const hot = front < model.depth && Math.abs(front - model.level[s]) < 2;
      ctx.globalAlpha = off(i) ? 0.14 : 1;
      cell(ctx, i, `rgba(${AMBER},${hot ? 0.7 : 0.26})`, hot ? "#fff1d6" : `rgb(${AMBER})`);
    });
    ctx.globalAlpha = 1;
    ctx.fillStyle = `rgb(${AMBER})`;
    for (let i = 2; i < base; i++) if (shown(i)) ctx.fillRect(...place.boxes[i]);
    place.outs.forEach((box, i) => {
      if (front >= model.depth && now[now.length - model.nOut + i]) ctx.fillRect(...box);
    });
    if (dim) {
      ctx.strokeStyle = `rgba(${AMBER},.9)`;
      ctx.lineWidth = 1;
      for (const i of dim) {
        const [x, y, w, h] = place.regions[i];
        ctx.strokeRect(x - 4.5, y - 4.5, w + 9, h + 9);
      }
    }
    if (probe >= 0) {
      // Everything upstream of the probed gate.
      const seen = new Set<number>();
      const stack = [base + probe];
      ctx.strokeStyle = "rgba(255,255,255,.5)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      while (stack.length) {
        const s = stack.pop()!;
        if (s < base || seen.has(s)) continue;
        seen.add(s);
        for (const source of new Set(model.gates[s - base])) if (source > 1) { route(ctx, source, s); stack.push(source); }
      }
      ctx.stroke();
      const [x, y, w, h] = place.boxes[base + probe];
      ctx.fillStyle = "#fff";
      ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
    }
  };

  const resize = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h || (w === width && h === height)) return;
    width = w; height = h;
    dpr = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    place = layout(model, w, h);
    drawPlate();
    draw();
  };

  const finish = () => {
    cancelAnimationFrame(frame);
    front = model.depth + 3;
    if (width) draw();
    settle?.();
    settle = null;
  };

  const run = (input: Uint8Array, animate = true, ms = 900) => {
    finish();
    from = now;
    now = signals(model, input);
    if (!animate || still.matches || document.hidden || !width) { finish(); return Promise.resolve(); }
    return new Promise<void>(resolve => {
      settle = resolve;
      const start = performance.now();
      const step = (time: number) => {
        const t = Math.max(0, (time - start) / ms);
        if (t >= 1) return finish();
        front = -1 + (model.depth + 2) * t;
        draw();
        frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
  };

  if (onProbe) {
    const clear = () => { if (probe >= 0) { probe = -1; draw(); onProbe(""); } };
    canvas.addEventListener("pointermove", event => {
      const box = canvas.getBoundingClientRect();
      const x = event.clientX - box.left, y = event.clientY - box.top;
      let best = -1, distance = 400;
      model.gates.forEach((_, i) => {
        const [cx, cy] = center(base + i);
        const d = (cx - x) ** 2 + (cy - y) ** 2;
        if (d < distance) { distance = d; best = i; }
      });
      if (best < 0) return clear();
      if (best === probe) return;
      probe = best;
      const [a, b] = model.gates[best];
      onProbe(`Gate ${best}, ${BLOCKS[model.block[best]].toLowerCase()}, level ${model.level[base + best]} of ${model.depth}: NAND(${now[a]}, ${now[b]}) = ${now[base + best]}`);
      draw();
    });
    canvas.addEventListener("pointerleave", clear);
  }
  new ResizeObserver(resize).observe(canvas);
  resize();
  const load = (next: Chip, input?: Uint8Array) => {
    finish();
    model = dieModel(next);
    from = now = input ? signals(model, input) : dark();
    front = model.depth + 3;
    if (!width) return;
    place = layout(model, width, height);
    drawPlate();
    draw();
  };
  const ports = () => width ? {ins: place.boxes.slice(2, base), outs: place.outs} : null;
  return {run, load, ports, focus: blocks => { dim = blocks; if (width) draw(); }};
}
