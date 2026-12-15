import { compilePolicy, packPolicy, type Policy } from "../../chips/index.js";
import { mountDie, type Box } from "./die.js";
import { formatCents, maxCoverCents, quoteCover } from "./logic.js";
import { proveInBrowser } from "./sat.js";

/* The hero board: a daily limit is compiled into a policy chip, proven, and priced by the pricing chip.
   Both chips are drawn from their netlists and every wire shows the bit it carries. */

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pause = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });
const random = (below: number) => Math.floor(Math.random() * below);
const bitsOf = (bytes: Uint8Array, n: number) => Array.from({length: n}, (_, i) => (bytes[i >> 3] >> (i & 7)) & 1);

type Point = [number, number];

export function initBoard() {
  const root = $("board");
  const slider = $<HTMLInputElement>("board-cap");
  const loose = $<HTMLInputElement>("board-loose");
  const noHold = $<HTMLInputElement>("board-nohold");
  const rules = [...$("board-rules").children];
  const wires = $<HTMLCanvasElement>("board-wires");
  const ctx = wires.getContext("2d")!;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  const read = (): Policy => {
    const cap = Number(slider.value);
    const fresh = loose.checked ? cap / 2 : cap / 4;
    return {capTx: cap, capTxNew: fresh, capDay: cap, capDayNew: fresh, holdAbove: noHold.checked ? 65534 : cap / 2, hourStart: 0, hourEnd: 24};
  };

  let params = read();
  let quote = quoteCover(params, maxCoverCents(params));
  const policy = mountDie($<HTMLCanvasElement>("board-policy"), compilePolicy(params), "");
  const pricing = mountDie($<HTMLCanvasElement>("board-pricing"), quote.chip, "");
  let paying: Uint8Array = new Uint8Array(7);
  let shown = paying;
  /** How far the signal has come on the proof-to-pricing and pricing-to-price buses. */
  let reach = [1, 1];
  let turn = 0;

  /** Traces turn once, the outermost first, so no two wires of a bus cross. */
  const drawBus = (from: Point[], to: Point[], lit: ArrayLike<number>, t: number) => {
    for (const on of [false, true]) {
      ctx.strokeStyle = on ? "rgb(255,190,92)" : `rgba(168,184,214,${from.length > 30 ? 0.1 : 0.2})`;
      ctx.save();
      if (on) {
        ctx.beginPath();
        ctx.rect(from[0][0], 0, (to[0][0] - from[0][0]) * t, wires.clientHeight);
        ctx.clip();
      }
      ctx.beginPath();
      from.forEach(([x1, y1], i) => {
        if (on && !lit[i]) return;
        const [x2, y2] = to[i];
        const bend = x1 + (x2 - x1) * (0.15 + (1.4 * Math.min(i, from.length - 1 - i)) / from.length);
        ctx.moveTo(x1, y1);
        ctx.lineTo(bend, y1);
        ctx.lineTo(bend, y2);
        ctx.lineTo(x2, y2);
      });
      ctx.stroke();
      ctx.restore();
    }
  };

  const draw = () => {
    const w = wires.clientWidth, h = wires.clientHeight;
    const policyPorts = policy.ports(), pricingPorts = pricing.ports();
    if (!w || !h || !policyPorts || !pricingPorts) return; // the stations stack on narrow screens, without wires
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (wires.width !== Math.round(w * dpr) || wires.height !== Math.round(h * dpr)) {
      wires.width = Math.round(w * dpr);
      wires.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const origin = wires.getBoundingClientRect();
    const at = (id: string) => {
      const r = $(id).getBoundingClientRect();
      return {x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height};
    };
    const pins = (id: string, boxes: Box[], far: boolean): Point[] => {
      const r = at(id);
      return boxes.map(([, y, , height]) => [far ? r.x + r.w : r.x, r.y + y + height / 2]);
    };
    const fan = (x: number, middle: number, n: number, gap: number): Point[] =>
      Array.from({length: n}, (_, i) => [x, middle + (i - (n - 1) / 2) * gap]);
    const pay = at("board-ask"), proof = at("board-rules"), price = at("board-premium");
    drawBus(fan(pay.x + pay.w, pay.y + pay.h / 2, 54, 1.5), pins("board-policy", policyPorts.ins, false), bitsOf(shown, 54), 1);
    drawBus(fan(proof.x + proof.w + 8, proof.y + proof.h / 2, 22, 4), pins("board-pricing", pricingPorts.ins, false), bitsOf(quote.input, 22), reach[0]);
    drawBus(pins("board-pricing", pricingPorts.outs, true), fan(price.x - 14, price.y + price.h / 2, 16, 4), bitsOf(quote.output, 16), reach[1]);
  };

  /** Sends the signal along one bus. */
  const travel = (bus: number, ms: number, mine: number) => new Promise<void>(done => {
    const start = performance.now();
    const step = (time: number) => {
      if (turn !== mine) return done();
      reach[bus] = Math.min(1, Math.max(0, (time - start) / ms));
      draw();
      if (reach[bus] < 1) requestAnimationFrame(step);
      else done();
    };
    requestAnimationFrame(step);
  });

  const settle = () => {
    turn++;
    reach = [1, 1];
    shown = paying;
    for (const rule of rules) rule.classList.add("ok");
    root.classList.remove("working");
    void policy.run(paying, false);
    void pricing.run(quote.input, false);
    draw();
  };

  /** Recompiles, proves and prices the chosen limit, with no animation. */
  const update = () => {
    params = read();
    const chip = compilePolicy(params);
    const report = proveInBrowser(chip, params);
    const cover = maxCoverCents(params);
    const largest = Math.min(params.holdAbove, params.capTx);
    paying = packPolicy(largest, 0, 0, true, 14);
    quote = quoteCover(params, cover);
    policy.load(chip, paying);
    $("board-cap-val").textContent = formatCents(params.capDay);
    slider.setAttribute("aria-valuetext", `${formatCents(params.capDay)} a day`);
    $("board-pay").textContent = `$${(largest / 100).toFixed(2)}`;
    $("board-policy-gates").textContent = `${report.gates} NAND gates`;
    $("board-proof-ms").textContent = report.ok ? `${Math.max(1, Math.round(report.totalMs))} ms, in this tab` : "Broken";
    for (const id of ["board-premium", "board-mini"]) $(id).textContent = `$${(quote.cents / 100).toFixed(2)}`;
    $("board-cover").textContent = formatCents(cover);
    $("board-min").hidden = quote.cents !== 50;
    settle();
  };

  /** Throws sample inputs at the chip while the rules tick over, then lets the proof set the price. */
  const play = async () => {
    settle();
    if (still.matches || document.hidden || !root.clientWidth) return;
    const mine = turn;
    root.classList.add("working");
    for (const rule of rules) rule.classList.remove("ok");
    reach = [0, 0];
    void pricing.run(new Uint8Array(3), false);
    for (let i = 0; i < 14; i++) {
      shown = packPolicy(random(params.capDay * 3), random(params.capDay), random(params.capDayNew), Math.random() < 0.5, random(24));
      void policy.run(shown, false);
      draw();
      if (i % 2) rules[i >> 1].classList.add("ok");
      await pause(80);
      if (turn !== mine) return;
    }
    shown = paying;
    void policy.run(paying, true, 500);
    await travel(0, 260, mine);
    if (turn !== mine) return;
    await pricing.run(quote.input, true, 480);
    if (turn !== mine) return;
    await travel(1, 220, mine);
    if (turn === mine) root.classList.remove("working");
  };

  update();
  for (const input of [slider, loose, noHold]) {
    input.addEventListener("input", update);
    input.addEventListener("change", () => { void play(); });
  }
  new ResizeObserver(draw).observe(root);
  const first = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    first.disconnect();
    void play();
  }, {threshold: 0.2});
  first.observe(root);
}

/** The strip above "How a limit becomes a price" follows the step being read. At rest it shows all five. */
export function initStory() {
  const strip = $("story-strip");
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) strip.dataset.step = (entry.target as HTMLElement).dataset.read;
  }, {rootMargin: "-64% 0px -35% 0px"});
  for (const step of document.querySelectorAll("[data-read]")) observer.observe(step);
}
