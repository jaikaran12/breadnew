import type { Config } from '../config.js';
import { isUniqueViolation, nowIso, type Db, type Statement } from '../db.js';
import { badRequest, conflict } from '../errors.js';
import { addDays, dateInZone, todayInZone } from '../util/dates.js';

/**
 * Kitchen production and stock.
 *
 * Every stock entry is a row in stock_moves (one per bread). Stock is never stored as a number that people
 * type over: it is worked out from the entries, so it always matches them.
 *
 *   Kitchen:  carry-over + made + taken back from drivers − damaged − given to drivers ± owner's correction
 *   Driver:   carry-over + given by the kitchen − sold (bills) + expired units taken back at shops
 *             − given back to the kitchen ± owner's correction
 *
 * "Repackaged" units were already counted when they came back, so they are a count for the records only.
 * A driver's bills count from the first day the kitchen gave that driver stock (older bills are ignored).
 *
 * Speed (Cloudflare's free plan counts every row read): the end-of-day stock of each holder (the kitchen,
 * each driver) is saved in stock_closings for the day before yesterday, so a normal request only adds up
 * the last two days. Each saved row carries the "stock revision" of its moment; any change to a day before
 * today (an owner's correction, a bill sent late, a bill cancelled) moves the revision on, keeping only the
 * saved rows for earlier days, so out-of-date rows are never used.
 */

export const STOCK_KINDS = ['produced', 'assigned', 'taken_back', 'damaged', 'repackaged', 'adjust'] as const;
export type StockKind = (typeof STOCK_KINDS)[number];
/** What the kitchen may enter. Corrections ("adjust") are the owner's only. */
export const CHEF_KINDS = ['produced', 'assigned', 'taken_back', 'damaged', 'repackaged'] as const;
export type ChefKind = (typeof CHEF_KINDS)[number];
/** Entries that need a driver. */
export const DRIVER_KINDS: readonly StockKind[] = ['assigned', 'taken_back'];

export const MAX_STOCK_QTY = 100_000;
/** Longest period for a stock report (days). */
export const MAX_REPORT_DAYS = 93;

export interface KitchenFlow {
  produced: number;
  takenBack: number;
  repackaged: number;
  damaged: number;
  assigned: number;
  adjusted: number;
}

export interface DriverFlow {
  given: number;
  sold: number;
  returned: number;
  takenBack: number;
  adjusted: number;
}

export interface KitchenLine extends KitchenFlow {
  productId: number;
  /** Carried over from the day before. */
  opening: number;
  closing: number;
}

export interface DriverLine extends DriverFlow {
  productId: number;
  opening: number;
  closing: number;
}

export interface StockProduct {
  id: number;
  name: string;
  localName: string | null;
  color: string;
  isActive: boolean;
}

export interface DriverStock {
  driverId: number;
  driverName: string;
  isActive: boolean;
  /** First day the kitchen gave this driver stock (bills count from this day). */
  startDay: string;
  lines: DriverLine[];
}

export interface StockDay {
  day: string;
  kitchen: KitchenLine[];
  drivers: DriverStock[];
}

export interface StockEntry {
  id: number;
  batchId: string;
  day: string;
  kind: StockKind;
  productId: number;
  productName: string;
  driverId: number | null;
  driverName: string | null;
  quantity: number;
  /** What was entered at first, when the owner has changed the quantity since. */
  originalQuantity: number | null;
  note: string | null;
  enteredAt: string;
  enteredBy: string | null;
  enteredByRole: 'chef' | 'owner';
  editedAt: string | null;
  editedBy: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
}

const emptyKitchen = (): KitchenFlow => ({ produced: 0, takenBack: 0, repackaged: 0, damaged: 0, assigned: 0, adjusted: 0 });
const emptyDriver = (): DriverFlow => ({ given: 0, sold: 0, returned: 0, takenBack: 0, adjusted: 0 });
export const kitchenNet = (f: KitchenFlow) => f.produced + f.takenBack - f.damaged - f.assigned + f.adjusted;
export const driverNet = (f: DriverFlow) => f.given - f.sold + f.returned - f.takenBack + f.adjusted;

const KITCHEN = 'kitchen';
const driverHolder = (id: number) => `driver:${id}`;

// ---------- marking saved closings out of date ----------

const CURRENT_REV = `coalesce((SELECT CAST(value AS INTEGER) FROM app_settings WHERE key = 'stock_rev'), 0)`;

/**
 * Statements (to run in the same batch as the change) for a change to the stock of `dayExpr` (an SQL
 * expression giving a 'YYYY-MM-DD' day; its parameters come after ?1 = today, ?2 = now). Nothing happens
 * when that day is today or later (saved closings are only for earlier days).
 */
function revStatements(dayExpr: string, today: string, extraParams: unknown[]): Statement[] {
  const params = [today, nowIso(), ...extraParams];
  return [
    // Saved closings of days before the changed day stay right: keep them current.
    {
      sql: `UPDATE stock_closings SET rev = rev + 1
             WHERE day < ${dayExpr} AND ${dayExpr} < ?1 AND rev = ${CURRENT_REV}`,
      params,
    },
    {
      sql: `INSERT INTO app_settings (key, value, updated_at) SELECT 'stock_rev', '1', ?2 WHERE ${dayExpr} < ?1
            ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT), updated_at = excluded.updated_at`,
      params,
    },
  ];
}

/** The stock of `day` changed (a stock entry added, changed or deleted). */
export function stockChanged(day: string, today: string): Statement[] {
  return day < today ? revStatements('?3', today, [day]) : [];
}

/** A bill was added, cancelled or restored: its day's stock changed. */
export function stockChangedBySale(saleId: number, today: string): Statement[] {
  return revStatements('(SELECT sale_date FROM sales WHERE id = ?3)', today, [saleId]);
}

// ---------- working out the stock ----------

interface Meta {
  rev: number;
  anchors: string | null;
}

interface MoveRow {
  day: string;
  kind: StockKind;
  productId: number;
  driverId: number | null;
  q: number;
}

interface SaleFlowRow {
  k: 'sold' | 'returned';
  day: string;
  driverId: number;
  productId: number;
  q: number;
}

type Balance = Map<number, number>;
type DayFlows<F> = Map<string, Map<number, F>>;

function flowOf<F>(days: DayFlows<F>, day: string, productId: number, empty: () => F): F {
  let byProduct = days.get(day);
  if (!byProduct) days.set(day, (byProduct = new Map()));
  let f = byProduct.get(productId);
  if (!f) byProduct.set(productId, (f = empty()));
  return f;
}

/**
 * Works out the stock for each day from `from` to `to`: the kitchen (optional) and drivers (all drivers
 * given stock by then, or only the listed ones).
 */
export async function computeStock(
  db: Db,
  config: Pick<Config, 'appTimezone'>,
  options: { from: string; to: string; kitchen: boolean; driverIds?: number[] },
): Promise<{ today: string; products: StockProduct[]; days: StockDay[] }> {
  const { from, to } = options;
  const today = todayInZone(config.appTimezone);
  const dayBeforeFrom = addDays(from, -1);

  // 1. What is saved, each driver's first stock day, and the products — all read before the entries.
  const driverFilter = options.driverIds ? JSON.stringify(options.driverIds) : null;
  const [meta, driverRows, products] = await Promise.all([
    db.first<Meta>(
      `SELECT ${CURRENT_REV} AS rev,
              (SELECT json_group_array(json_array(holder, day, json(balances))) FROM stock_closings
                WHERE day <= ?1 AND rev = ${CURRENT_REV}) AS anchors`,
      [dayBeforeFrom],
    ),
    db.all<{ id: number; name: string; isActive: boolean; startDay: string | null }>(
      `SELECT d.id, d.name, d.is_active AS "isActive",
              (SELECT m.day FROM stock_moves m WHERE m.driver_id = d.id AND m.deleted_at IS NULL ORDER BY m.day LIMIT 1) AS "startDay"
         FROM drivers d
        WHERE ?1 IS NULL OR d.id IN (SELECT value FROM json_each(?1))
        ORDER BY d.is_active DESC, lower(d.name)`,
      [driverFilter],
    ),
    db.all<StockProduct & { sortOrder: number }>(
      `SELECT id, name, local_name AS "localName", color, is_active AS "isActive", sort_order AS "sortOrder"
         FROM products ORDER BY sort_order, lower(name)`,
    ),
  ]);
  const rev = Number(meta?.rev ?? 0);
  const anchorOf = new Map<string, { day: string; balance: Balance }>();
  for (const [holder, day, balances] of JSON.parse(meta?.anchors ?? '[]') as Array<[string, string, Record<string, number>]>) {
    const known = anchorOf.get(holder);
    if (known && known.day >= day) continue;
    anchorOf.set(holder, { day, balance: new Map(Object.entries(balances).map(([p, q]) => [Number(p), Number(q)])) });
  }

  const drivers = driverRows.filter((d): d is typeof d & { startDay: string } => d.startDay !== null && d.startDay <= to);
  // Entries after this day are added to the saved closing (or to nothing, from the very beginning).
  // A driver has nothing before their first stock day, so a saved closing from before it is not needed.
  const after = new Map<string, string>();
  const startBalance = new Map<string, Balance>();
  if (options.kitchen) {
    const anchor = anchorOf.get(KITCHEN);
    after.set(KITCHEN, anchor?.day ?? '0000-01-01');
    if (anchor) startBalance.set(KITCHEN, anchor.balance);
  }
  for (const d of drivers) {
    const anchor = anchorOf.get(driverHolder(d.id));
    const beforeStart = addDays(d.startDay, -1);
    const useAnchor = anchor !== undefined && anchor.day > beforeStart;
    after.set(driverHolder(d.id), useAnchor ? anchor.day : beforeStart);
    if (useAnchor) startBalance.set(driverHolder(d.id), anchor.balance);
  }

  // 2. Entries and bills since then.
  const kitchenFlows: DayFlows<KitchenFlow> = new Map();
  const driverFlows = new Map<number, DayFlows<DriverFlow>>(drivers.map((d) => [d.id, new Map()]));
  if (after.size > 0) {
    const lowest = [...after.values()].sort()[0];
    const driverIdsJson = JSON.stringify(drivers.map((d) => d.id));
    const lowestDriver = drivers.length ? [...drivers.map((d) => after.get(driverHolder(d.id))!)].sort()[0] : null;
    const [moves, saleFlows] = await Promise.all([
      db.all<MoveRow>(
        `SELECT day, kind, product_id AS "productId", driver_id AS "driverId", sum(quantity) AS q
           FROM stock_moves
          WHERE deleted_at IS NULL AND day > ?1 AND day <= ?2
                ${options.kitchen ? '' : 'AND driver_id IN (SELECT value FROM json_each(?3))'}
          GROUP BY day, kind, product_id, driver_id`,
        options.kitchen ? [lowest, to] : [lowest, to, driverIdsJson],
      ),
      lowestDriver
        ? db.all<SaleFlowRow>(
            `SELECT 'sold' AS k, s.sale_date AS day, s.driver_id AS "driverId", i.product_id AS "productId", sum(i.quantity) AS q
               FROM sales s JOIN sale_items i ON i.sale_id = s.id
              WHERE s.status = 'completed' AND s.sale_date > ?1 AND s.sale_date <= ?2
                AND s.driver_id IN (SELECT value FROM json_each(?3))
              GROUP BY s.sale_date, s.driver_id, i.product_id
             UNION ALL
             SELECT 'returned', s.sale_date, s.driver_id, r.product_id, sum(r.quantity)
               FROM sales s JOIN sale_returns r ON r.sale_id = s.id
              WHERE s.status = 'completed' AND s.sale_date > ?1 AND s.sale_date <= ?2
                AND s.driver_id IN (SELECT value FROM json_each(?3))
              GROUP BY s.sale_date, s.driver_id, r.product_id`,
            [lowestDriver, to, driverIdsJson],
          )
        : Promise.resolve([] as SaleFlowRow[]),
    ]);

    const kitchenAfter = after.get(KITCHEN);
    for (const m of moves) {
      const q = Number(m.q);
      if (kitchenAfter !== undefined && m.day > kitchenAfter) {
        // Entries for a driver (given / taken back) also move the kitchen's stock; driver corrections do not.
        if (!(m.kind === 'adjust' && m.driverId !== null)) {
          const f = flowOf(kitchenFlows, m.day, m.productId, emptyKitchen);
          if (m.kind === 'produced') f.produced += q;
          else if (m.kind === 'assigned') f.assigned += q;
          else if (m.kind === 'taken_back') f.takenBack += q;
          else if (m.kind === 'damaged') f.damaged += q;
          else if (m.kind === 'repackaged') f.repackaged += q;
          else f.adjusted += q;
        }
      }
      if (m.driverId === null) continue;
      const days = driverFlows.get(m.driverId);
      if (!days || m.day <= after.get(driverHolder(m.driverId))!) continue;
      const f = flowOf(days, m.day, m.productId, emptyDriver);
      if (m.kind === 'assigned') f.given += q;
      else if (m.kind === 'taken_back') f.takenBack += q;
      else if (m.kind === 'adjust') f.adjusted += q;
    }
    const startOf = new Map(drivers.map((d) => [d.id, d.startDay]));
    for (const r of saleFlows) {
      const days = driverFlows.get(r.driverId);
      if (!days || r.day <= after.get(driverHolder(r.driverId))! || r.day < startOf.get(r.driverId)!) continue;
      const f = flowOf(days, r.day, r.productId, emptyDriver);
      if (r.k === 'sold') f.sold += Number(r.q);
      else f.returned += Number(r.q);
    }
  }

  // 3. Day by day. The closing of the day before yesterday is saved for next time.
  const cacheDay = addDays(today, -2);
  const saves: Array<[string, Record<number, number>]> = [];
  const productOrder = new Map(products.map((p, i) => [p.id, i]));
  const activeIds = products.filter((p) => p.isActive).map((p) => p.id);

  function walk<F extends object>(
    holder: string,
    flows: DayFlows<F>,
    net: (f: F) => number,
    empty: () => F,
    startDay: string | null,
  ): Map<string, Array<F & { productId: number; opening: number; closing: number }>> {
    const balance: Balance = new Map(startBalance.get(holder) ?? []);
    const holderAfter = after.get(holder)!;
    const flowDays = [...flows.keys()].sort();
    let next = 0;
    const applyThrough = (day: string) => {
      while (next < flowDays.length && flowDays[next] <= day) {
        for (const [productId, f] of flows.get(flowDays[next])!) balance.set(productId, (balance.get(productId) ?? 0) + net(f));
        next++;
      }
    };
    const save = () => {
      const out: Record<number, number> = {};
      for (const [p, q] of balance) if (q !== 0) out[p] = q;
      saves.push([holder, out]);
    };
    const mustSave = cacheDay > holderAfter && cacheDay <= to && (startDay === null || cacheDay >= startDay);
    if (mustSave && cacheDay < from) {
      applyThrough(cacheDay);
      save();
    }
    applyThrough(dayBeforeFrom);
    const result = new Map<string, Array<F & { productId: number; opening: number; closing: number }>>();
    for (let day = from; day <= to; day = addDays(day, 1)) {
      const opening = new Map(balance);
      const todays = flows.get(day) ?? new Map<number, F>();
      applyThrough(day);
      if (mustSave && day === cacheDay) save();
      const ids = new Set<number>([...activeIds, ...opening.keys(), ...todays.keys()]);
      const lines = [...ids]
        .filter((productId) => {
          // A bread that is turned off is shown only while it has stock or entries.
          if (activeIds.includes(productId)) return true;
          const f = todays.get(productId);
          return (opening.get(productId) ?? 0) !== 0 || (balance.get(productId) ?? 0) !== 0 || (f !== undefined && Object.values(f).some((v) => v !== 0));
        })
        .map((productId) => ({
          productId,
          opening: opening.get(productId) ?? 0,
          ...(todays.get(productId) ?? empty()),
          closing: balance.get(productId) ?? 0,
        }))
        .sort((a, b) => (productOrder.get(a.productId) ?? 1e9) - (productOrder.get(b.productId) ?? 1e9));
      result.set(day, lines);
    }
    return result;
  }

  const kitchenDays = options.kitchen ? walk(KITCHEN, kitchenFlows, kitchenNet, emptyKitchen, null) : null;
  const driverDays = drivers.map((d) => ({
    driver: d,
    days: walk(driverHolder(d.id), driverFlows.get(d.id)!, driverNet, emptyDriver, d.startDay),
  }));

  if (saves.length > 0) {
    try {
      await db.batch([
        {
          sql: `INSERT OR REPLACE INTO stock_closings (holder, day, rev, balances)
                SELECT json_extract(j.value, '$[0]'), ?1, ?2, json_extract(j.value, '$[1]') FROM json_each(?3) j`,
          params: [cacheDay, rev, JSON.stringify(saves)],
        },
        // Only the last few days are kept (older days are worked out again when someone looks at them).
        { sql: 'DELETE FROM stock_closings WHERE day < ?1', params: [addDays(cacheDay, -3)] },
      ]);
    } catch (err) {
      // Saving is only to be faster next time; the answer is already right.
      console.warn('Could not save stock closings', err);
    }
  }

  const days: StockDay[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) {
    days.push({
      day,
      kitchen: kitchenDays?.get(day) ?? [],
      drivers: driverDays
        .filter(({ driver }) => driver.startDay <= day)
        .map(({ driver, days: byDay }) => ({
          driverId: driver.id,
          driverName: driver.name,
          isActive: Boolean(driver.isActive),
          startDay: driver.startDay,
          lines: byDay.get(day) ?? [],
        })),
    });
  }
  return { today, products: products.map(({ sortOrder: _s, ...p }) => ({ ...p, isActive: Boolean(p.isActive) })), days };
}

// ---------- entries ----------

const ENTRY_SELECT = `
  SELECT m.id, m.batch_id AS "batchId", m.day, m.kind, m.product_id AS "productId", p.name AS "productName",
         m.driver_id AS "driverId", d.name AS "driverName", m.quantity, m.original_quantity AS "originalQuantity",
         m.note, m.entered_at AS "enteredAt", coalesce(c.name, a.name) AS "enteredBy",
         CASE WHEN m.entered_by_admin_id IS NOT NULL THEN 'owner' ELSE 'chef' END AS "enteredByRole",
         m.edited_at AS "editedAt", ea.name AS "editedBy", m.deleted_at AS "deletedAt", da.name AS "deletedBy"
    FROM stock_moves m
    JOIN products p ON p.id = m.product_id
    LEFT JOIN drivers d ON d.id = m.driver_id
    LEFT JOIN chefs c ON c.id = m.entered_by_chef_id
    LEFT JOIN admins a ON a.id = m.entered_by_admin_id
    LEFT JOIN admins ea ON ea.id = m.edited_by_admin_id
    LEFT JOIN admins da ON da.id = m.deleted_by_admin_id`;

/** Entries of a day, newest first. */
export function entriesOfDay(db: Db, day: string, includeDeleted: boolean): Promise<StockEntry[]> {
  return db.all<StockEntry>(
    `${ENTRY_SELECT} WHERE m.day = ?1 ${includeDeleted ? '' : 'AND m.deleted_at IS NULL'}
      ORDER BY m.entered_at DESC, m.id DESC LIMIT 2000`,
    [day],
  );
}

export async function getEntry(db: Db, id: number): Promise<StockEntry | undefined> {
  return db.first<StockEntry>(`${ENTRY_SELECT} WHERE m.id = ?1`, [id]);
}

function entriesOfBatch(db: Db, batchId: string): Promise<StockEntry[]> {
  return db.all<StockEntry>(`${ENTRY_SELECT} WHERE m.batch_id = ?1 ORDER BY m.id`, [batchId]);
}

export interface NewEntries {
  batchId: string;
  day: string;
  kind: StockKind;
  driverId?: number | null;
  items: Array<{ productId: number; quantity: number }>;
  note?: string | null;
  /** Who enters it: a chef from the kitchen app, or the owner from the website. */
  chefId?: number;
  adminId?: number;
  deviceEnteredAt?: string | null;
}

/**
 * Saves entries made together (one row per bread). Sending the same batch again returns the first copy.
 * Stock may go below zero (an entry typed before another): that is shown, not refused.
 */
export async function addEntries(
  db: Db,
  config: Pick<Config, 'appTimezone'>,
  input: NewEntries,
): Promise<{ entries: StockEntry[]; created: boolean }> {
  const author = (e: { enteredByRole: string }) => e.enteredByRole;
  const existing = await entriesOfBatch(db, input.batchId);
  if (existing.length > 0) {
    if (author(existing[0]) !== (input.adminId ? 'owner' : 'chef')) throw conflict('This entry was already saved by someone else');
    return { entries: existing, created: false };
  }
  if (input.kind === 'adjust' && !input.adminId) throw badRequest('Only the owner can correct stock');
  if (input.items.length === 0) throw badRequest('Enter at least one quantity');
  const ids = input.items.map((i) => i.productId);
  if (new Set(ids).size !== ids.length) throw badRequest('The same bread appears twice');
  for (const item of input.items) {
    const ok = Number.isInteger(item.quantity) && item.quantity !== 0 && Math.abs(item.quantity) <= MAX_STOCK_QTY;
    if (!ok || (item.quantity < 0 && input.kind !== 'adjust')) throw badRequest('Quantities must be whole numbers above 0');
  }
  const needsDriver = DRIVER_KINDS.includes(input.kind);
  const driverId = input.driverId ?? null;
  if (needsDriver && !driverId) throw badRequest('Choose the driver');
  if (!needsDriver && input.kind !== 'adjust' && driverId) throw badRequest('This entry is for the kitchen, not a driver');

  const [products, driver] = await Promise.all([
    db.all<{ id: number }>('SELECT id FROM products WHERE id IN (SELECT value FROM json_each(?1))', [JSON.stringify(ids)]),
    driverId
      ? db.first<{ id: number; isActive: boolean }>('SELECT id, is_active AS "isActive" FROM drivers WHERE id = ?1', [driverId])
      : Promise.resolve(undefined),
  ]);
  if (products.length !== ids.length) throw badRequest('Unknown bread. Refresh the list and try again.');
  if (driverId && !driver) throw badRequest('Driver not found');
  if (input.kind === 'assigned' && driver && !driver.isActive) throw badRequest('This driver is turned off');

  const today = todayInZone(config.appTimezone);
  try {
    await db.batch([
      {
        sql: `INSERT INTO stock_moves (batch_id, day, kind, product_id, driver_id, quantity, note, entered_by_chef_id,
                                       entered_by_admin_id, entered_at, device_entered_at)
              SELECT ?1, ?2, ?3, json_extract(j.value, '$[0]'), ?4, json_extract(j.value, '$[1]'), ?5, ?6, ?7, ?8, ?9
                FROM json_each(?10) j`,
        params: [
          input.batchId,
          input.day,
          input.kind,
          driverId,
          input.note?.trim() || null,
          input.chefId ?? null,
          input.adminId ?? null,
          nowIso(),
          input.deviceEnteredAt ?? null,
          JSON.stringify(input.items.map((i) => [i.productId, i.quantity])),
        ],
      },
      ...stockChanged(input.day, today),
    ]);
  } catch (err) {
    // The same entry arrived twice at the same moment: return the copy that won.
    if (isUniqueViolation(err)) {
      const winner = await entriesOfBatch(db, input.batchId);
      if (winner.length > 0) return { entries: winner, created: false };
    }
    throw err;
  }
  return { entries: await entriesOfBatch(db, input.batchId), created: true };
}

/**
 * The business day of an entry sent by a phone: the day of the phone's clock when it was typed, if that is
 * today or yesterday (sent late, after midnight); otherwise today. The kitchen cannot write into older days.
 */
export function entryDay(deviceAt: string | undefined | null, timezone: string, now = Date.now()): string {
  const today = todayInZone(timezone);
  if (!deviceAt) return today;
  const t = Date.parse(deviceAt);
  if (!Number.isFinite(t) || t > now + 10 * 60 * 1000) return today;
  const day = dateInZone(new Date(t), timezone);
  return day === today || day === addDays(today, -1) ? day : today;
}
