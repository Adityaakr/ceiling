import type {Policy} from "./logic.js";
import {formatCents, maxCoverCents, parseUsdt, quoteCover, riskFlags} from "./logic.js";

/** The cover is drawn as 128 squares because the pricing chip's base rate is one part in 128. */
export const PARTS = 128;

export interface QuoteView {
  coverCents: number;
  premiumCents: number;
  /** How many of the 128 squares the price fills. */
  parts: number;
  why: string;
}

/** The week's price for the typed cover, or for the most cover these limits allow when none is typed. */
export function quoteView(params: Policy, typed: string): QuoteView {
  const most = maxCoverCents(params);
  let wanted = 0;
  try { wanted = Number(parseUsdt(typed).cents); } catch { /* Not an amount yet. */ }
  const coverCents = wanted > 0 && wanted <= most ? wanted : most;
  const flags = riskFlags(params);
  const premiumCents = quoteCover(params, coverCents).cents;
  const loose = [flags.A && "a loose new-payee limit", flags.B && "payments that never wait for you"].filter(Boolean);
  const why = wanted > most ? `These limits allow ${formatCents(most)} of cover at most, so that is what's priced here.`
    : premiumCents === 50 ? "This is the $0.50 minimum."
      : loose.length ? `One square in 128, plus half a square ${loose.length > 1 ? "each " : ""}for ${loose.join(" and ")}.`
        : "One square in 128. Looser limits would cost more.";
  return {coverCents, premiumCents, parts: coverCents ? Math.min(PARTS, (premiumCents / coverCents) * PARTS) : 0, why};
}

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const at = (id: string) => document.getElementById(id)!;
let cells: HTMLElement[] = [];
let wave: Animation[] = [];
let drawn = "";
let shownCents = 0;
let frame = 0;

/** Draws "limit, cover, price" above the cover form. Every box has a fixed size, so nothing around it moves. */
export function drawQuote(params: Policy | null, typed: string, replay = false) {
  if (!cells.length) {
    cells = Array.from({length: PARTS}, () => document.createElement("i"));
    at("quote-cells").replaceChildren(...cells);
  }
  const view = params && quoteView(params, typed);
  const key = JSON.stringify([params, view]);
  if (key === drawn && !replay) return;
  drawn = key;

  cancelAnimationFrame(frame);
  for (const animation of wave) animation.cancel();
  wave = [];
  const price = at("quote-price");
  at("quote-limit").textContent = params ? formatCents(params.capDay) : "—";
  at("quote-cover").textContent = view ? formatCents(view.coverCents) : "—";
  at("quote-why").textContent = view ? view.why : "These limits don't make a chip yet. Fix them in step 1.";
  at("quote-said").textContent = view && params
    ? `A limit of ${formatCents(params.capDay)} a day and ${formatCents(view.coverCents)} of cover cost ${formatCents(view.premiumCents)} for seven days.` : "";
  cells.forEach((cell, index) => {
    const fill = Math.min(1, Math.max(0, (view?.parts ?? 0) - (PARTS - 1 - index)));
    cell.style.setProperty("--fill", `${Math.round(fill * 100)}%`);
  });

  const to = view?.premiumCents ?? 0;
  const from = replay ? 0 : shownCents;
  const settle = () => { shownCents = to; price.textContent = view ? formatCents(to) : "—"; };
  if (!view || still()) return settle();

  // The wave crosses the cover from the limit to the price, and the price counts up as it arrives.
  wave = cells.map((cell, index) => cell.animate([{opacity: 0.25}, {opacity: 1}],
    {duration: 260, delay: Math.floor(index / 4) * 11, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards"}));
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, Math.max(0, (now - start - 140) / 380));
    if (t === 1) return settle();
    shownCents = Math.round(from + (to - from) * (1 - (1 - t) ** 3));
    price.textContent = `$${(shownCents / 100).toFixed(2)}`;
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}
