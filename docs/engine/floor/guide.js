// Learning aids for the trading floor's simple mode: an order preview that uses the same fill model as paper.js,
// a three-step first-run guide and a plain-English glossary. Pure functions; no DOM, no network, no storage.
import { depth, findInstrument } from './market.js';
import { checkOrder } from './paper.js';

/**
 * What a paper order would cost if sent now. Market orders walk the simulated depth exactly as paper.js does
 * (beyond the shown depth, the rest fills at the worst level shown), so the preview equals the fill on this tick.
 * Limit orders are priced at the limit, which is the most they can cost; they fill only if the price gets there.
 */
export function estimateOrder(mkt, ticket) {
  const error = checkOrder(mkt, ticket);
  if (error) return { error };
  const i = findInstrument(mkt, ticket.sym);
  const s = mkt.inst[i];
  const { side, qty, type } = ticket;
  const spreadCostRoundTrip = qty * (s.ask - s.bid);
  let avgPx, note;
  if (type === 'market') {
    const book = depth(mkt, i);
    const levels = side === 'B' ? book.asks : book.bids;
    let left = qty, notional = 0;
    for (const lv of levels) {
      if (left <= 0) break;
      const q = Math.min(left, lv.size);
      notional += q * lv.px; left -= q;
    }
    if (left > 0) notional += left * levels[levels.length - 1].px;
    avgPx = notional / qty;
    note = qty > levels[0].size
      ? 'Bigger than the best price offers, so part of it fills at worse prices further into the order book.'
      : 'Fills now at the best price on the other side.';
  } else {
    avgPx = ticket.limit;
    note = side === 'B' ? 'Fills only if someone will sell at or below your price.' : 'Fills only if someone will buy at or above your price.';
  }
  const notional = avgPx * qty;
  const costVsMid = (side === 'B' ? avgPx - s.mid : s.mid - avgPx) * qty;
  return { error: null, sym: s.sym, side, qty, type, avgPx, notional, costVsMid, spreadCostRoundTrip, note };
}

export const GUIDE_STEPS = Object.freeze([
  { panel: 'watch', title: 'Pick a symbol', text: 'Choose one of the eight invented stocks in the watchlist. Its chart opens in the middle.' },
  { panel: 'ticket', title: 'Place a paper order', text: 'Pick buy or sell and a quantity, check the cost preview, then place it. No real money moves.' },
  { panel: 'risk', title: 'Watch your profit and loss', text: 'Your position appears below. Open profit and loss moves with the price; it is locked in only when you sell.' },
]);

/** Index of the first step not yet done (steps are taken in order), or GUIDE_STEPS.length when all are done. */
export function guideStep({ picked, ordered, holding }) {
  const done = [picked, ordered, holding];
  const k = done.findIndex(d => !d);
  return k < 0 ? GUIDE_STEPS.length : k;
}

export const GLOSSARY = Object.freeze([
  ['Bid', 'The highest price someone is currently willing to pay. A market sell order receives the bid.'],
  ['Ask', 'The lowest price someone is currently willing to sell at. A market buy order pays the ask.'],
  ['Spread', 'Ask minus bid. Buying and then selling straight away loses about one spread: a real cost of trading.'],
  ['Basis point (bp)', 'One hundredth of one percent (0.01%). A spread of 2.4 bp is 0.024% of the price.'],
  ['Market order', 'Buy or sell now at the best available prices. Certain to fill, but the price is whatever the book offers.'],
  ['Limit order', 'Buy or sell only at your price or better. You control the price, but it may never fill.'],
  ['Order book (depth)', 'The waiting buy and sell orders at each price. A large order uses up several levels and gets a worse average.'],
  ['Time and sales', 'The list of recent trades: time, price, size and whether the buyer or the seller crossed the spread.'],
  ['P&L (profit and loss)', 'How much your paper trades have made or lost. Open P&L moves with the price; closed P&L is locked in.'],
  ['VWAP (volume-weighted average price)', 'The average price of the session, weighting each trade by its size. A common yardstick for execution.'],
  ['Volatility', 'How much the price swings, here annualised from the last 30 one-minute closes. Higher means riskier.'],
  ['Beta', 'How strongly a stock moves with the whole (simulated) market: 1 moves with it, above 1 moves more.'],
  ['Candlestick', 'One bar of the chart: the body spans open to close, the thin lines reach the high and low. Green rose, red fell.'],
]);
