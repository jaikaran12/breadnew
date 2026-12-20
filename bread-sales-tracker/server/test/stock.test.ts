import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildBackup, restoreBackup } from '../src/services/backup.js';
import { computeStock, entryDay } from '../src/services/stock.js';
import { addDays } from '../src/util/dates.js';
import { D1_MAX_PARAMS, QUERY_BUDGET_PER_REQUEST, seedBasics, setupTestApp, usage, uuid, type TestContext } from './helpers.js';

let ctx: TestContext;
let s: Awaited<ReturnType<typeof seedBasics>>;
let chef: { id: number };
let chefToken: string;
let driver2: { id: number };
let token2: string;

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const day = (n: number) => addDays(today(), n);
/** A moment in the middle of the day `n` days from today (India time), for bills made on that day. */
const noonOf = (n: number) => new Date(`${day(n)}T06:30:00Z`).toISOString();
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  ctx = await setupTestApp();
  s = await seedBasics(ctx.app);
  driver2 = (await s.admin.post('/api/admin/drivers').send({ name: 'Suresh', phone: '9000000002', pin: '2222' }).expect(201)).body.driver;
  token2 = (await request(ctx.app).post('/api/driver/login').send({ phone: '9000000002', pin: '2222' }).expect(200)).body.token;
  chef = (await s.admin.post('/api/admin/chefs').send({ name: 'Mohan', phone: '9100000001', pin: '4321' }).expect(201)).body.chef;
  chefToken = (await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000001', pin: '4321' }).expect(200)).body.token;
});

afterAll(() => {
  ctx.close();
});

const entry = (kind: string, items: Array<[number, number]>, extra: object = {}) => ({
  batchId: uuid(),
  kind,
  items: items.map(([productId, quantity]) => ({ productId, quantity })),
  ...extra,
});
const addKitchen = (body: object, token = chefToken) => request(ctx.app).post('/api/kitchen/entries').set(bearer(token)).send(body);
const kitchenDay = async (date?: string) =>
  (await request(ctx.app).get('/api/kitchen/day').query(date ? { date } : {}).set(bearer(chefToken)).expect(200)).body;
const driverStock = async (token = s.token, date?: string) =>
  (await request(ctx.app).get('/api/driver/stock').query(date ? { date } : {}).set(bearer(token)).expect(200)).body;
const line = (lines: Array<{ productId: number }>, productId: number) => lines.find((l) => l.productId === productId) as Record<string, number>;
const bill = (token: string, items: Array<[number, number]>, returns: Array<[number, number]> = [], soldAt?: string) =>
  request(ctx.app)
    .post('/api/driver/sales')
    .set(bearer(token))
    .send({
      clientId: uuid(),
      storeId: s.store.id,
      paymentMode: 'cash',
      ...(soldAt ? { soldAt } : {}),
      items: items.map(([productId, quantity]) => ({ productId, quantity, unitPricePaise: productId === s.milk.id ? 4000 : productId === s.brown.id ? 4250 : 2500 })),
      returns: returns.map(([productId, quantity]) => ({ productId, quantity, unitPricePaise: productId === s.milk.id ? 4000 : productId === s.brown.id ? 4250 : 2500 })),
      totalPaise:
        items.reduce((t, [p, q]) => t + q * (p === s.milk.id ? 4000 : p === s.brown.id ? 4250 : 2500), 0) -
        returns.reduce((t, [p, q]) => t + q * (p === s.milk.id ? 4000 : p === s.brown.id ? 4250 : 2500), 0),
    })
    .expect(201);

describe('kitchen staff accounts', () => {
  it('are managed by the owner and log in with mobile number and PIN', async () => {
    await s.admin.post('/api/admin/chefs').send({ name: 'Dup', phone: '9100000001', pin: '1111' }).expect(409);
    await s.admin.post('/api/admin/chefs').send({ name: 'Bad', phone: '12', pin: '1111' }).expect(400);
    await s.admin.post('/api/admin/chefs').send({ name: 'Bad', phone: '9100000009', pin: '12' }).expect(400);
    const list = (await s.admin.get('/api/admin/chefs').expect(200)).body.chefs;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Mohan', phone: '9100000001', isActive: true, isLocked: false });
    expect(list[0].lastLoginAt).toBeTruthy();
    expect(JSON.stringify(list)).not.toMatch(/pin/i);
    const me = await request(ctx.app).get('/api/kitchen/me').set(bearer(chefToken)).expect(200);
    expect(me.body.chef).toEqual({ id: chef.id, name: 'Mohan', phone: '9100000001' });
  });

  it('keeps kitchen, driver and owner logins apart', async () => {
    await request(ctx.app).get('/api/kitchen/day').expect(401);
    await request(ctx.app).get('/api/kitchen/day').set(bearer(s.token)).expect(401);
    await request(ctx.app).get('/api/driver/catalog').set(bearer(chefToken)).expect(401);
    await request(ctx.app).get('/api/admin/stock').set(bearer(chefToken)).expect(401);
    await request(ctx.app).get('/api/admin/chefs').set(bearer(s.token)).expect(401);
    await request(ctx.app).post('/api/kitchen/login').send({ phone: '9000000001', pin: '1234' }).expect(401); // a driver
  });

  it('locks after 5 wrong PINs; the owner can unlock, change the PIN or turn the account off', async () => {
    const other = (await s.admin.post('/api/admin/chefs').send({ name: 'Ravi', phone: '9100000002', pin: '5555' }).expect(201)).body.chef;
    for (let i = 0; i < 4; i++) await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '0000' }).expect(401);
    await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '0000' }).expect(429);
    await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '5555' }).expect(429);
    expect((await s.admin.get('/api/admin/chefs').expect(200)).body.chefs.find((c: { id: number }) => c.id === other.id).isLocked).toBe(true);
    await s.admin.post(`/api/admin/chefs/${other.id}/unlock`).expect(200);
    const t1 = (await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '5555' }).expect(200)).body.token;
    await s.admin.post(`/api/admin/chefs/${other.id}/pin`).send({ pin: '6666' }).expect(200);
    await request(ctx.app).get('/api/kitchen/me').set(bearer(t1)).expect(401);
    const t2 = (await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '6666' }).expect(200)).body.token;
    await s.admin.put(`/api/admin/chefs/${other.id}`).send({ isActive: false }).expect(200);
    await request(ctx.app).get('/api/kitchen/me').set(bearer(t2)).expect(401);
    const off = await request(ctx.app).post('/api/kitchen/login').send({ phone: '9100000002', pin: '6666' }).expect(403);
    expect(off.body.code).toBe('chef_disabled');
  });
});

describe('a day in the kitchen', () => {
  it('lists the breads and drivers to choose from', async () => {
    const setup = (await request(ctx.app).get('/api/kitchen/setup').set(bearer(chefToken)).expect(200)).body;
    expect(setup.products.map((p: { name: string }) => p.name)).toEqual(['Milk Bread', 'Brown Bread', 'Pav (6 pcs)']);
    expect(setup.drivers.map((d: { name: string }) => d.name)).toEqual(['Ramesh', 'Suresh']);
    expect(setup.today).toBe(today());
    // Nothing entered yet: every bread at 0, no driver tracked.
    const d = await kitchenDay();
    expect(d.kitchen.map((l: { closing: number }) => l.closing)).toEqual([0, 0, 0]);
    expect(d.drivers).toEqual([]);
    expect((await driverStock()).tracked).toBe(false);
  });

  it('records production once, even when the phone sends it twice', async () => {
    const body = entry('produced', [[s.milk.id, 100], [s.brown.id, 50]], { note: 'Morning batch' });
    const first = await addKitchen(body).expect(201);
    expect(first.body.entries).toHaveLength(2);
    expect(first.body.entries[0]).toMatchObject({ kind: 'produced', productName: 'Milk Bread', quantity: 100, enteredBy: 'Mohan', enteredByRole: 'chef', day: today() });
    const again = await addKitchen(body).expect(200);
    expect(again.body.created).toBe(false);
    const d = await kitchenDay();
    expect(line(d.kitchen, s.milk.id)).toMatchObject({ opening: 0, produced: 100, closing: 100 });
    expect(line(d.kitchen, s.brown.id)).toMatchObject({ produced: 50, closing: 50 });
    expect(d.entries).toHaveLength(2);
  });

  it('checks what is entered', async () => {
    await addKitchen(entry('assigned', [[s.milk.id, 5]])).expect(400); // no driver
    await addKitchen(entry('damaged', [[s.milk.id, 5]], { driverId: s.driver.id })).expect(400);
    await addKitchen(entry('adjust', [[s.milk.id, 5]])).expect(400); // corrections are the owner's
    await addKitchen(entry('produced', [[s.milk.id, 0]])).expect(400);
    await addKitchen(entry('produced', [[s.milk.id, -3]])).expect(400);
    await addKitchen(entry('produced', [[s.milk.id, 1], [s.milk.id, 2]])).expect(400);
    await addKitchen(entry('produced', [[99999, 1]])).expect(400);
    await addKitchen(entry('assigned', [[s.milk.id, 1]], { driverId: 99999 })).expect(400);
    await addKitchen({ ...entry('produced', [[s.milk.id, 1]]), batchId: 'not-a-uuid' }).expect(400);
  });

  it('gives stock to a driver; bills take it off and expired returns add to it', async () => {
    await addKitchen(entry('assigned', [[s.milk.id, 60], [s.brown.id, 20]], { driverId: s.driver.id })).expect(201);
    let mine = await driverStock();
    expect(mine.tracked).toBe(true);
    expect(mine.startDay).toBe(today());
    expect(line(mine.lines, s.milk.id)).toMatchObject({ opening: 0, given: 60, sold: 0, closing: 60 });

    await bill(s.token, [[s.milk.id, 10], [s.brown.id, 4]], [[s.milk.id, 2]]);
    const cancelled = await bill(s.token, [[s.milk.id, 7]]);
    await request(ctx.app).post(`/api/driver/sales/${cancelled.body.sale.id}/cancel`).set(bearer(s.token)).expect(200);
    await bill(token2, [[s.milk.id, 3]]); // Suresh has no stock from the kitchen: not tracked, does not count anywhere

    mine = await driverStock();
    expect(line(mine.lines, s.milk.id)).toMatchObject({ given: 60, sold: 10, returned: 2, takenBack: 0, closing: 52 });
    expect(line(mine.lines, s.brown.id)).toMatchObject({ given: 20, sold: 4, closing: 16 });
    expect((await driverStock(token2)).tracked).toBe(false);

    const d = await kitchenDay();
    expect(line(d.kitchen, s.milk.id)).toMatchObject({ produced: 100, assigned: 60, closing: 40 });
    expect(d.drivers.map((x: { driverName: string }) => x.driverName)).toEqual(['Ramesh']);
    expect(line(d.drivers[0].lines, s.milk.id).closing).toBe(52);
  });

  it('takes stock back, throws away damaged units, and counts repackaged ones without changing stock', async () => {
    await addKitchen(entry('taken_back', [[s.milk.id, 30]], { driverId: s.driver.id })).expect(201);
    await addKitchen(entry('damaged', [[s.milk.id, 5]], { note: 'Burnt' })).expect(201);
    await addKitchen(entry('repackaged', [[s.milk.id, 10]])).expect(201);
    const d = await kitchenDay();
    expect(line(d.kitchen, s.milk.id)).toMatchObject({ produced: 100, assigned: 60, takenBack: 30, damaged: 5, repackaged: 10, closing: 65 });
    expect(line(d.drivers[0].lines, s.milk.id)).toMatchObject({ takenBack: 30, closing: 22 });
    expect(line((await driverStock()).lines, s.milk.id).closing).toBe(22);
  });

  it('never lets the kitchen change or delete an entry', async () => {
    const id = (await kitchenDay()).entries[0].id;
    await request(ctx.app).put(`/api/kitchen/entries/${id}`).set(bearer(chefToken)).send({ quantity: 1 }).expect(404);
    await request(ctx.app).delete(`/api/kitchen/entries/${id}`).set(bearer(chefToken)).expect(404);
    await request(ctx.app).put(`/api/admin/stock/entries/${id}`).set(bearer(chefToken)).send({ quantity: 1 }).expect(401);
  });

  it('puts an entry sent late on the day it was typed (today or yesterday only)', () => {
    const tz = 'Asia/Kolkata';
    const now = Date.parse(`${today()}T08:00:00Z`);
    expect(entryDay(undefined, tz, now)).toBe(today());
    expect(entryDay(`${day(-1)}T15:00:00Z`, tz, now)).toBe(day(-1));
    expect(entryDay(`${day(-3)}T08:00:00Z`, tz, now)).toBe(today());
    expect(entryDay(new Date(now + 60 * 60 * 1000).toISOString(), tz, now)).toBe(today());
    expect(entryDay('rubbish', tz, now)).toBe(today());
  });
});

describe('carry-over, the owner’s changes and saved closings', () => {
  it('carries yesterday’s stock over and lets the owner enter older days and corrections', async () => {
    await s.admin
      .post('/api/admin/stock/entries')
      .send({ day: day(-3), kind: 'produced', items: [{ productId: s.pav.id, quantity: 40 }], note: 'Entered late' })
      .expect(201);
    await s.admin.post('/api/admin/stock/entries').send({ day: day(-2), kind: 'assigned', driverId: driver2.id, items: [{ productId: s.pav.id, quantity: 15 }] }).expect(201);
    await s.admin.post('/api/admin/stock/entries').send({ day: day(-1), kind: 'adjust', items: [{ productId: s.pav.id, quantity: -2 }], note: 'Counted 23' }).expect(201);
    await s.admin.post('/api/admin/stock/entries').send({ day: day(1), kind: 'produced', items: [{ productId: s.pav.id, quantity: 1 }] }).expect(400);
    await s.admin.post('/api/admin/stock/entries').send({ day: day(-1), kind: 'adjust', items: [{ productId: s.pav.id, quantity: 0 }] }).expect(400);
    await s.admin.post('/api/admin/stock/entries').send({ day: day(-1), kind: 'produced', items: [{ productId: s.pav.id, quantity: -1 }] }).expect(400);

    const d = await kitchenDay();
    expect(line(d.kitchen, s.pav.id)).toMatchObject({ opening: 23, closing: 23 });
    const d3 = await kitchenDay(day(-3));
    expect(line(d3.kitchen, s.pav.id)).toMatchObject({ opening: 0, produced: 40, closing: 40 });
    expect(d3.entries[0]).toMatchObject({ enteredByRole: 'owner', note: 'Entered late' });
    // Suresh was given stock 2 days ago: his bills count from then (the one made today, before this, too).
    const his = await driverStock(token2);
    expect(his.startDay).toBe(day(-2));
    expect(line(his.lines, s.pav.id)).toMatchObject({ opening: 15, closing: 15 });
    expect(line(his.lines, s.milk.id)).toMatchObject({ sold: 3, closing: -3 }); // sold more than he was given: shown, not refused
    await request(ctx.app).get('/api/kitchen/day').query({ date: day(1) }).set(bearer(chefToken)).expect(400);
  });

  it('saves the closing of the day before yesterday, and keeps it right when an older day changes', async () => {
    await kitchenDay();
    const saved = await ctx.db.all<{ holder: string; day: string }>('SELECT holder, day FROM stock_closings ORDER BY holder');
    expect(saved.map((r) => r.holder)).toEqual(expect.arrayContaining(['kitchen', `driver:${driver2.id}`]));
    expect(new Set(saved.map((r) => r.day))).toEqual(new Set([day(-2)]));

    // The saved closing is really used (a normal request only adds up the last two days).
    const real = line((await kitchenDay()).kitchen, s.pav.id).opening;
    await ctx.db.run(`UPDATE stock_closings SET balances = json_set(balances, '$."${s.pav.id}"', 1000) WHERE holder = 'kitchen'`);
    // 2 days ago the kitchen had 25 Pav; yesterday's correction (−2) is added on top of the saved number.
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(1000 + real - 25);
    await ctx.db.run('DELETE FROM stock_closings');
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(real);

    // The owner changes the production of 3 days ago: 40 -> 45.
    const d3 = await kitchenDay(day(-3));
    const id = d3.entries.find((e: { kind: string }) => e.kind === 'produced').id;
    const edited = await s.admin.put(`/api/admin/stock/entries/${id}`).send({ quantity: 45 }).expect(200);
    expect(edited.body.entry).toMatchObject({ quantity: 45, originalQuantity: 40, editedBy: expect.any(String) });
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(28);
    // A second change keeps the very first quantity.
    await s.admin.put(`/api/admin/stock/entries/${id}`).send({ quantity: 44, note: 'Recounted' }).expect(200);
    const again = (await s.admin.get('/api/admin/stock').query({ date: day(-3) }).expect(200)).body.entries.find((e: { id: number }) => e.id === id);
    expect(again).toMatchObject({ quantity: 44, originalQuantity: 40, note: 'Recounted' });
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(27);

    // Deleted: gone from the stock, still in the owner's records, and it can be brought back.
    await s.admin.delete(`/api/admin/stock/entries/${id}`).expect(200);
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(-17);
    expect((await kitchenDay(day(-3))).entries.some((e: { id: number }) => e.id === id)).toBe(false);
    const ownerView = (await s.admin.get('/api/admin/stock').query({ date: day(-3) }).expect(200)).body;
    expect(ownerView.entries.find((e: { id: number }) => e.id === id)).toMatchObject({ deletedBy: expect.any(String) });
    await s.admin.put(`/api/admin/stock/entries/${id}`).send({ quantity: 1 }).expect(409);
    await s.admin.delete(`/api/admin/stock/entries/${id}`).expect(409);
    await s.admin.post(`/api/admin/stock/entries/${id}/restore`).expect(200);
    expect(line((await kitchenDay()).kitchen, s.pav.id).opening).toBe(27);
  });

  it('counts a bill sent late, and a cancelled or restored old bill, on its own day', async () => {
    const before = line((await driverStock(token2)).lines, s.pav.id);
    const late = await bill(token2, [[s.pav.id, 4]], [], noonOf(-1));
    expect(late.body.sale.saleDate).toBe(day(-1));
    const after = line((await driverStock(token2)).lines, s.pav.id);
    expect(after.opening).toBe(before.opening - 4);
    const yesterday = line((await driverStock(token2, day(-1))).lines, s.pav.id);
    expect(yesterday).toMatchObject({ sold: 4, closing: after.opening });

    await s.admin.post(`/api/admin/sales/${late.body.sale.id}/cancel`).send({ reason: 'Wrong shop' }).expect(200);
    expect(line((await driverStock(token2)).lines, s.pav.id).opening).toBe(before.opening);
    await s.admin.post(`/api/admin/sales/${late.body.sale.id}/restore`).expect(200);
    expect(line((await driverStock(token2)).lines, s.pav.id).opening).toBe(before.opening - 4);
  });

  it('corrects a driver’s stock without touching the kitchen', async () => {
    const k = line((await kitchenDay()).kitchen, s.pav.id).closing;
    const d = line((await driverStock(token2)).lines, s.pav.id).closing;
    await s.admin.post('/api/admin/stock/entries').send({ day: today(), kind: 'adjust', driverId: driver2.id, items: [{ productId: s.pav.id, quantity: 3 }] }).expect(201);
    expect(line((await kitchenDay()).kitchen, s.pav.id).closing).toBe(k);
    expect(line((await driverStock(token2)).lines, s.pav.id)).toMatchObject({ adjusted: 3, closing: d + 3 });
  });

  it('always gives the same answer with or without the saved closings', async () => {
    const fresh = async (from: string, to: string) => {
      await ctx.db.run('DELETE FROM stock_closings');
      return computeStock(ctx.db, ctx.config, { from, to, kitchen: true });
    };
    // A few random changes to older days, checking after each one.
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647) % n);
    const products = [s.milk.id, s.brown.id, s.pav.id];
    for (let i = 0; i < 12; i++) {
      const when = -rnd(6);
      const kind = ['produced', 'assigned', 'taken_back', 'damaged', 'adjust'][rnd(5)];
      const driverId = kind === 'assigned' || kind === 'taken_back' ? [s.driver.id, driver2.id][rnd(2)] : kind === 'adjust' && rnd(2) ? driver2.id : null;
      await s.admin
        .post('/api/admin/stock/entries')
        .send({ day: day(when), kind, driverId, items: [{ productId: products[rnd(3)], quantity: 1 + rnd(20) }] })
        .expect(201);
      if (i % 3 === 0) await bill([s.token, token2][rnd(2)], [[products[rnd(3)], 1 + rnd(5)]], [], noonOf(-rnd(3)));
      // Warm the saved closings, then compare a cached answer with one worked out from scratch.
      await request(ctx.app).get('/api/kitchen/day').set(bearer(chefToken)).expect(200);
      const cached = await computeStock(ctx.db, ctx.config, { from: day(-1), to: today(), kitchen: true });
      expect(cached).toEqual(await fresh(day(-1), today()));
    }
    // Every day starts where the day before ended.
    const report = (await s.admin.get('/api/admin/stock/report').query({ from: day(-6), to: today() }).expect(200)).body;
    expect(report.days).toHaveLength(7);
    for (let i = 1; i < report.days.length; i++) {
      for (const l of report.days[i].kitchen) {
        const prev = report.days[i - 1].kitchen.find((p: { productId: number }) => p.productId === l.productId);
        expect(l.opening).toBe(prev?.closing ?? 0);
      }
    }
    await s.admin.get('/api/admin/stock/report').query({ from: today(), to: day(-1) }).expect(400);
    await s.admin.get('/api/admin/stock/report').query({ from: day(-200), to: today() }).expect(400);
  });

  it('backs up the kitchen staff and stock entries, and works the stock out again after a restore', async () => {
    const before = await kitchenDay();
    const backup = await buildBackup(ctx.db);
    expect(backup.tables.chefs.length).toBeGreaterThan(0);
    expect(backup.tables.stock_moves.length).toBeGreaterThan(0);
    expect(backup.tables).not.toHaveProperty('stock_closings');
    await ctx.db.run('UPDATE stock_closings SET balances = \'{"1": 999999}\'');
    await restoreBackup(ctx.db, backup, { replace: true });
    expect(await ctx.db.all('SELECT * FROM stock_closings')).toEqual([]);
    const after = await kitchenDay();
    expect(after.kitchen).toEqual(before.kitchen);
    expect(after.drivers).toEqual(before.drivers);
  });

  it('stays within Cloudflare D1 limits', () => {
    expect(usage.maxParams).toBeLessThanOrEqual(D1_MAX_PARAMS);
    expect(usage.maxQueriesPerRequest, usage.worstRequest).toBeLessThanOrEqual(QUERY_BUDGET_PER_REQUEST);
  });
});

