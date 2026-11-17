// Launch Radar model: one sealed snapshot of the protocol universe in, one ranked board out.
//
// THE MODEL (version radar-2, stated on the dashboard and recomputed by the page):
//
//   implied_value = TVL x category_multiple x growth_multiplier x maturity_multiplier x reach_multiplier
//
// - category_multiple is NOT a constant. It is measured from the snapshot itself: for every protocol
//   whose token already trades (it records a market cap), take market_cap / TVL; the multiple for a
//   category is the median of that ratio over the category's trading protocols (at least 3 of them,
//   else the median over all 129 trading protocols with a usable ratio). A pre-token lending market
//   is therefore priced the way trading lending markets are priced, a pre-token DEX the way trading
//   DEXes are priced. Multiples are clamped to [0.03, 2.00] so one thin peer set cannot explode a row.
// - growth_multiplier = 1 + clamp(change_7d, -50, +100) / 100 x 0.6, from the protocol's own 7-day
//   TVL change (unreported counts as 0: no momentum claimed either way).
// - maturity_multiplier = 0.70 + 0.50 x min(age_days, 1460) / 1460, where age_days is how long
//   DefiLlama has tracked the protocol with no token recorded: a launch priced after four tokenless
//   years carries more accumulated users and integrations than one priced after a month. An unknown
//   listing date counts as 365 days.
// - reach_multiplier = 1 + 0.05 x min(chains - 1, 4): each extra chain the TVL already sits on is
//   distribution a token launches into on day one.
//
// No protocol name is ever special-cased: the same functions score every row, and the page recomputes
// each row's implied value from the row's own figures and shows that it matches board.json.
//
// THE BOARD ranks every rankable pre-token protocol in the snapshot (it records no token, and is
// not a wrapped, staked or bridged product of one that trades — the watchlist's own exclusions,
// applied board-wide — nor an exchange product or a versioned pool), with the snapshot's watchlist
// forced in first: the watchlist is the floor, and the radar's whole job is the rows below it. Protocols whose
// token already trades are never ranked; they are the peer set the multiples are measured from, and
// the dashboard shows them apart, at the market's own values.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants: everything a reader needs to recompute any row by hand. */
export interface ModelConstants {
  multiple_min: number;
  multiple_max: number;
  peer_min_sample: number;
  peer_min_tvl_usd: number;
  growth_weight: number;
  growth_floor_pct: number;
  growth_cap_pct: number;
  maturity_base: number;
  maturity_span: number;
  maturity_days: number;
  unknown_age_days: number;
  reach_per_chain: number;
  reach_max_chains: number;
}

export const MODEL: ModelConstants = {
  multiple_min: 0.03,
  multiple_max: 2.0,
  peer_min_sample: 3,
  peer_min_tvl_usd: 5_000_000,
  growth_weight: 0.6,
  growth_floor_pct: -50,
  growth_cap_pct: 100,
  maturity_base: 0.7,
  maturity_span: 0.5,
  maturity_days: 1460,
  unknown_age_days: 365,
  reach_per_chain: 0.05,
  reach_max_chains: 4,
};

/** The model's version label, named on the dashboard and in board.json. */
export const MODEL_VERSION = 'radar-2';

/** How many trading protocols the dashboard's "already trading" view carries, by market cap. */
export const LIVE_ROWS = 30;

/** One measured category: how many trading peers, and the multiple they imply. */
export interface CategoryMultiple {
  category: string;
  peers: number;
  multiple: number;
  source: 'category' | 'global';
}

/** A trading peer shown in a protocol's detail view as a comparable. */
export interface PeerRow {
  name: string;
  symbol: string | null;
  mcap_usd: number;
  tvl_usd: number;
  multiple: number;
}

/** The four factors of one row's implied value, so the dashboard can draw the waterfall. */
export interface ValueBreakdown {
  category_multiple: number;
  peer_count: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  reach_multiplier: number;
}

/** A farm plan's totals, summed from its steps: what it costs besides the capital itself. */
export interface FarmPlan {
  steps: string[];
  capital_usd: number;
  est_cost_usd: number;
  weeks: number;
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  fdv_tvl: number;
  model: ValueBreakdown;
  farm_steps: string[];
  plan: { capital_usd: number; est_cost_usd: number; weeks: number };
}

/** A trading protocol: already launched, so the board shows the market's own value for it. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  symbol: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  multiple: number;
}

/** Everything the dashboard renders. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  multiples: CategoryMultiple[];
  global_multiple: number;
  protocol_count: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: BoardRow[];
  live: LiveRow[];
  peers: Record<string, PeerRow[]>;
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** A whole day count from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/**
 * The categories whose members are products of a token that already trades — a bridge's wrapped
 * asset, an exchange's staked ETH — never protocols waiting on a launch of their own. This is the
 * watchlist's own exclusion, applied to the whole board: WBTC, USDT0 and Binance staked ETH all
 * record no token in the snapshot, and all three are products, so a radar that ranked them as
 * pre-token launches would be ranking tokens that already exist.
 */
const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** A name carrying a whole word wrapped, staked or staking is a product of the asset it wraps. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

/** A name that begins with an exchange's name is that exchange's product, not a launch candidate. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Whether a protocol is one the board may rank: it records no token, and it is not a wrapped,
 * staked or bridged product of one that trades (by category or by name), not an exchange product
 * and not a versioned pool of another protocol.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !PRODUCT_CATEGORIES.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !PRODUCT_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

/** The median of a non-empty list of numbers. */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * The multiples, measured from the snapshot's trading protocols. Returns the global median, the
 * per-category table (only categories with at least `peer_min_sample` usable peers get their own
 * multiple), and each category's top peers by market cap for the detail views.
 */
export function measureMultiples(
  snapshot: Snapshot,
  model: ModelConstants = MODEL,
): { global: number; byCategory: Map<string, CategoryMultiple>; peers: Map<string, PeerRow[]> } {
  const usable = snapshot.protocols.filter(
    (p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd >= model.peer_min_tvl_usd,
  );
  const global = clamp(median(usable.map((p) => p.mcap_usd! / p.tvl_usd)), model.multiple_min, model.multiple_max);
  const ratios = new Map<string, number[]>();
  const peers = new Map<string, PeerRow[]>();
  for (const p of usable) {
    const key = p.category ?? 'Uncategorised';
    const list = ratios.get(key) ?? [];
    list.push(p.mcap_usd! / p.tvl_usd);
    ratios.set(key, list);
    const plist = peers.get(key) ?? [];
    plist.push({ name: p.name, symbol: p.symbol, mcap_usd: p.mcap_usd!, tvl_usd: p.tvl_usd, multiple: round4(p.mcap_usd! / p.tvl_usd) });
    peers.set(key, plist);
  }
  const byCategory = new Map<string, CategoryMultiple>();
  for (const [category, list] of ratios) {
    if (list.length >= model.peer_min_sample) {
      byCategory.set(category, {
        category,
        peers: list.length,
        multiple: clamp(median(list), model.multiple_min, model.multiple_max),
        source: 'category',
      });
    }
  }
  for (const list of peers.values()) list.sort((a, b) => b.mcap_usd - a.mcap_usd);
  return { global, byCategory, peers };
}

/** The multiple one protocol is priced at: its category's own when measured, else the global median. */
export function multipleFor(
  p: SnapshotProtocol,
  measured: { global: number; byCategory: Map<string, CategoryMultiple> },
): CategoryMultiple {
  const own = measured.byCategory.get(p.category ?? 'Uncategorised');
  if (own !== undefined) return own;
  return { category: p.category ?? 'Uncategorised', peers: 0, multiple: measured.global, source: 'global' };
}

/** The four factors and the implied value one protocol gets under `model`. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  multiple: CategoryMultiple,
  model: ModelConstants = MODEL,
): { implied: number; age: number | null; breakdown: ValueBreakdown } {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(p.change_7d ?? 0, model.growth_floor_pct, model.growth_cap_pct);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_base + (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_span;
  const reachMult = 1 + model.reach_per_chain * Math.min(Math.max(p.chains.length - 1, 0), model.reach_max_chains);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple.multiple * growthMult * maturityMult * reachMult));
  return {
    implied,
    age,
    breakdown: {
      // Full precision on purpose: the dashboard recomputes the implied value from this multiple
      // and its own multipliers, and the two must agree to the dollar.
      category_multiple: multiple.multiple,
      peer_count: multiple.peers,
      growth_multiplier: round4(growthMult),
      maturity_multiplier: round4(maturityMult),
      reach_multiplier: round4(reachMult),
    },
  };
}

// ---------------------------------------------------------------------------
// Farm plans. Every plan is derived from the protocol's own record: its
// category picks the playbook, its chains pick where the steps happen, its
// TVL picks the position size, its age picks the qualifying window. Each step
// states an action, a cost and a time, as the gate's 20..600 characters ask.
// ---------------------------------------------------------------------------

/** The playbook families, matched on the category's own words. */
type Family = 'lending' | 'dex' | 'bridge' | 'staking' | 'derivatives' | 'yield' | 'rwa' | 'stable' | 'chain' | 'other';

function familyOf(category: string | null): Family {
  const c = (category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('credit')) return 'lending';
  if (c.includes('bridge')) return 'bridge';
  if (c.includes('staking') || c.includes('restak')) return 'staking';
  if (c.includes('dex') || c.includes('swap') || c.includes('amm')) return 'dex';
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options') || c.includes('basis')) return 'derivatives';
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator') || c.includes('vault')) return 'yield';
  if (c.includes('rwa') || c.includes('real world')) return 'rwa';
  if (c.includes('stable')) return 'stable';
  if (c.includes('chain')) return 'chain';
  return 'other';
}

/** Position size by the protocol's scale: bigger protocols dilute small wallets, so farm them bigger. */
function capitalFor(tvl: number): number {
  if (tvl >= 5_000_000_000) return 500;
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 250_000_000) return 150;
  if (tvl >= 50_000_000) return 100;
  return 50;
}

/** Qualifying weeks by age: a young protocol's snapshot history is short, so the farm runs longer. */
function weeksFor(age: number | null): number {
  if (age === null) return 8;
  if (age < 180) return 10;
  if (age < 730) return 8;
  return 6;
}

const gasFor = (capital: number): number => (capital >= 250 ? 8 : capital >= 100 ? 5 : 3);

/** One step as one string, held inside the gate's 20..600 characters. */
function step(text: string, cost: string, time: string): string {
  const s = `${text} Cost: ${cost}. Time: ${time}.`;
  return s.length > 600 ? `${s.slice(0, 596)}...` : s;
}

/** The category's core pair of actions: what a farmer actually does inside this kind of protocol. */
function coreActions(family: Family, name: string, capital: number, chain: string): [string, string] {
  switch (family) {
    case 'lending':
      return [
        `Supply $${capital} of USDC to ${name} on ${chain} as collateral, in the market with the deepest liquidity.`,
        `Borrow about 40% of the supplied value in the same asset, then re-supply it once: one careful loop that doubles the position's weight without chasing liquidation.`,
      ];
    case 'dex':
      return [
        `Provide $${capital} split evenly between the two sides of ${name}'s highest-volume pool on ${chain}, inside the active price range.`,
        `Make two swaps of about $${Math.max(20, Math.round(capital / 5))} each way through ${name} on ${chain}, a day apart, so the wallet records real trading flow, not one scripted pass.`,
      ];
    case 'bridge':
      return [
        `Bridge $${capital} of USDC from Ethereum to ${chain} through ${name}, then bridge a fifth of it back a week later so both directions are on record.`,
        `Use the bridged funds in one app on ${chain} (a deposit or a swap) instead of bridging back at once: destination activity is what separates a user from a pass-through.`,
      ];
    case 'staking':
      return [
        `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the liquid receipt token in the same wallet.`,
        `Restake or deposit half of the receipt token into one integrated vault that ${name} lists, and leave both legs untouched.`,
      ];
    case 'derivatives':
      return [
        `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position (long and short legs of about $${Math.round(capital / 4)} each) so the account trades without directional risk.`,
        `Trade a little each week, about $${Math.max(20, Math.round(capital / 10))} of volume, rolling the hedge instead of closing it, and keep the margin ratio above 3x.`,
      ];
    case 'yield':
      return [
        `Deposit $${capital} of USDC into the largest curated vault ${name} runs on ${chain} and keep the vault shares in the wallet.`,
        `Split a second $${Math.round(capital / 2)} into a different vault or strategy on the same protocol, so the wallet shows allocation, not a single parked deposit.`,
      ];
    case 'rwa':
      return [
        `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} with USDC and hold the position in the farming wallet.`,
        `Lend half of the minted asset in one money market that accepts it as collateral, keeping the other half liquid for redemption.`,
      ];
    case 'stable':
      return [
        `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}, using USDC as the input.`,
        `Provide the minted stablecoin to one paired liquidity pool or lending market that the protocol's own app links to, and keep the share.`,
      ];
    case 'chain':
      return [
        `Bridge $${capital} of USDC onto the chain through its canonical route and make ${name}'s own app the first deposit.`,
        `Transact like a resident for a month: two swaps, one lending deposit and one NFT or name mint, spread across different weeks.`,
      ];
    default:
      return [
        `Deposit $${capital} of USDC into ${name}'s main product on ${chain} and keep the position open.`,
        `Make the product's second core action as well (a borrow, a vote, a second deposit or a claim, whichever the app offers), so the wallet is a user, not a passer-by.`,
      ];
  }
}

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. Derived from the
 * protocol's own record (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmPlan(p: SnapshotProtocol, age: number | null): FarmPlan {
  const family = familyOf(p.category);
  const capital = capitalFor(p.tvl_usd);
  const weeks = weeksFor(age);
  const gas = gasFor(capital);
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const secondChain = p.chains.length > 1 ? p.chains[1]! : null;
  const [core1, core2] = coreActions(family, p.name, capital, chain);
  const weeklyCost = 2 + (secondChain === null ? 0 : 1);
  const steps = [
    step(
      `Set up one fresh wallet for ${p.name} alone, back up its seed phrase offline, and fund it on ${chain} with the position capital plus gas money.`,
      `about $${gas} of gas to open the wallet's first transactions`,
      '10 minutes',
    ),
    step(core1, `$${capital} of capital and about $${gas} of gas`, '15 minutes to set up'),
    step(core2, `about $${Math.round(gas / 2) + 1} of gas, no extra capital beyond the first step`, '15 minutes'),
    secondChain === null
      ? step(
          `Repeat the core action on a second product surface of ${p.name} (another market, pool or vault in its app) so the wallet is not a one-transaction address.`,
          'about $3 of gas',
          '15 minutes',
        )
      : step(
          `Extend the position to ${secondChain}, the protocol's second chain: bridge about a quarter of the capital and repeat the core deposit there.`,
          'about $4 of bridge and gas fees',
          '20 minutes',
        ),
    step(
      `Return once a week for ${weeks} weeks: one qualifying action each visit (a top-up, a roll, a vote or a claim check), on varying days, so the activity reads as a habit, not a script.`,
      `about $${weeklyCost} of gas a week, $${weeklyCost * weeks} over the plan`,
      `10 minutes a week for ${weeks} weeks`,
    ),
    step(
      `Check ${p.name}'s own points, rewards or governance page every week and claim only through the link the protocol itself publishes; never pay a third party to claim.`,
      'nothing to check; a claim, if one opens, is gas only',
      '5 minutes a week',
    ),
    step(
      `Keep a farm log (wallet, dates, amounts, transaction hashes) and unwind in reverse order once a launch is announced or the ${weeks} weeks end: withdraw, unloop any borrow first, then bridge back.`,
      'about $5 of gas to unwind fully',
      '20 minutes at the end',
    ),
  ];
  const estCost = gas + Math.round(gas / 2) + 1 + (secondChain === null ? 3 : 4) + weeklyCost * weeks + 5;
  return { steps, capital_usd: capital, est_cost_usd: estCost, weeks };
}

/** The protocols the board ranks: the whole watchlist, then every rankable pre-token protocol. */
export function buildBoard(
  snapshot: Snapshot,
  measured: { global: number; byCategory: Map<string, CategoryMultiple> },
  model: ModelConstants = MODEL,
): BoardRow[] {
  const watch = new Set(snapshot.watchlist);
  const chosen = snapshot.protocols.filter((p) => watch.has(p.slug) || isRankable(p));
  const scored = chosen.map((p) => {
    const multiple = multipleFor(p, measured);
    const { implied, age, breakdown } = impliedValue(p, snapshot.as_of, multiple, model);
    const plan = farmPlan(p, age);
    return { p, implied, age, breakdown, plan, watchlist: watch.has(p.slug) };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    token_status: 'pre-token' as const,
    watchlist: s.watchlist,
    age_days: s.age,
    implied_value_usd: s.implied,
    fdv_tvl: round4(s.implied / s.p.tvl_usd),
    model: s.breakdown,
    farm_steps: s.plan.steps,
    plan: { capital_usd: s.plan.capital_usd, est_cost_usd: s.plan.est_cost_usd, weeks: s.plan.weeks },
  }));
}

/** The trading protocols, by market cap: the peer set, shown at the market's own values. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      symbol: p.symbol,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      multiple: round4(p.mcap_usd! / p.tvl_usd),
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const measured = measureMultiples(snapshot, model);
  const board = buildBoard(snapshot, measured, model);
  const live = liveRows(snapshot);
  const peers: Record<string, PeerRow[]> = {};
  for (const row of board) {
    const key = row.category ?? 'Uncategorised';
    if (peers[key] === undefined) {
      // Only a category with its own measured multiple shows peers; a row priced at the global
      // median says so in its detail view instead of borrowing another category's comparables.
      const list = measured.byCategory.has(key) ? (measured.peers.get(key) ?? []) : [];
      peers[key] = list.slice(0, 3);
    }
  }
  const multiples = [...measured.byCategory.values()].sort((a, b) => b.peers - a.peers);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    multiples,
    global_multiple: round4(measured.global),
    protocol_count: snapshot.protocols.length,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    rows: board,
    live,
    peers,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared value, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  if (slugs.size !== board.length) return 'the board repeats a slug';
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) if (!known.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
