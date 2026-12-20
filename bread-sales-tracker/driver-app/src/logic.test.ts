import { beforeEach, describe, expect, it } from 'vitest';
import { productCode } from './components/ui';
import { rupees } from './money';
import { billText } from './billText';
import { returnsCounted } from './components/Bill';
import { billTotals, billsForDate, getState, linesTotal, myPendingCount, stockLeft, summarize, draftLines, draftReturns, __setStateForTests } from './store';
import type { Catalog, PendingSale, ServerSale } from './types';

const catalog: Catalog = {
  version: 'v1',
  businessName: 'Test Bakery',
  businessPhone: '',
  billFooter: '',
  cancelWindowMinutes: 30,
  timezone: 'Asia/Kolkata',
  today: '2026-10-31',
  serverTime: '2026-10-31T10:00:00Z',
  areas: [{ id: 1, name: 'Gandhi Nagar' }],
  stores: [{ id: 7, areaId: 1, name: 'Sharma Kirana', ownerName: null, phone: null, address: null }],
  products: [
    { id: 1, name: 'Milk Bread 400g', localName: null, pricePaise: 4000, color: '#fff' },
    { id: 2, name: 'Brown Bread', localName: null, pricePaise: 4250, color: '#fff' },
    { id: 3, name: 'Pav 6 pcs', localName: null, pricePaise: 3000, color: '#fff' },
  ],
};

describe('money', () => {
  it('formats rupees the Indian way', () => {
    expect(rupees(0)).toBe('₹0');
    expect(rupees(4000)).toBe('₹40');
    expect(rupees(4250)).toBe('₹42.50');
    expect(rupees(12345600)).toBe('₹1,23,456');
    expect(rupees(-500)).toBe('−₹5');
  });
});

describe('bill totals', () => {
  it('adds quantity × rate exactly in paise (no rounding errors)', () => {
    __setStateForTests({
      catalog,
      draft: { storeId: 7, storeName: 'Sharma Kirana', areaId: 1, areaName: 'Gandhi Nagar', qty: { 1: 3, 2: 7, 3: 0 }, paymentMode: 'cash' },
    });
    const lines = draftLines(getState());
    expect(lines.map((l) => [l.productId, l.quantity, l.lineTotalPaise])).toEqual([
      [1, 3, 12000],
      [2, 7, 29750],
    ]);
    expect(linesTotal(lines)).toEqual({ totalPaise: 41750, quantity: 10, discountPaise: 0 });
    // 0.1 + 0.2 style float problems cannot happen: 333 × ₹42.50
    __setStateForTests({ draft: { ...getState().draft!, qty: { 2: 333 } } });
    expect(linesTotal(draftLines(getState())).totalPaise).toBe(1415250);
  });

  it('merges bills on the phone with bills from the server and sums the day', () => {
    const pending: PendingSale = {
      clientId: 'p1',
      driverId: 5,
      storeId: 7,
      storeName: 'Sharma Kirana',
      areaId: 1,
      areaName: 'Gandhi Nagar',
      soldAt: '2026-10-31T09:00:00Z',
      saleDate: '2026-10-31',
      paymentMode: 'cash',
      items: [{ productId: 1, name: 'Milk Bread 400g', unitPricePaise: 4000, quantity: 2, lineTotalPaise: 8000 }],
      totalPaise: 8000,
      totalQuantity: 2,
      attempts: 1,
    };
    const sent = (id: number, clientId: string, mode: 'cash' | 'upi' | 'credit', total: number, status: 'completed' | 'cancelled'): ServerSale => ({
      id,
      clientId,
      storeId: 7,
      storeName: 'Sharma Kirana',
      areaId: 1,
      areaName: 'Gandhi Nagar',
      soldAt: `2026-10-31T0${id}:00:00Z`,
      saleDate: '2026-10-31',
      paymentMode: mode,
      totalPaise: total,
      totalQuantity: 1,
      status,
      cancelledBy: status === 'cancelled' ? 'driver' : null,
      cancelReason: null,
      items: [],
    });
    __setStateForTests({
      auth: { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } },
      outbox: [pending, { ...pending, clientId: 'other-driver', driverId: 99 }],
      history: {
        '2026-10-31': {
          date: '2026-10-31',
          settled: false,
          fetchedAt: 1,
          sales: [sent(1, 's1', 'upi', 5000, 'completed'), sent(2, 's2', 'cash', 3000, 'cancelled'), sent(3, 's3', 'credit', 2500, 'completed')],
        },
      },
    });
    const bills = billsForDate(getState(), '2026-10-31');
    expect(bills.map((b) => [b.key, b.state])).toEqual([
      ['p1', 'pending'],
      ['s3', 'sent'],
      ['s2', 'cancelled'],
      ['s1', 'sent'],
    ]);
    expect(summarize(bills)).toEqual({ bills: 3, totalPaise: 15500, cashPaise: 8000, upiPaise: 5000, creditPaise: 2500, quantity: 4, returned: 0, returnedPaise: 0 });
  });
});

describe('product badge', () => {
  it('makes short codes', () => {
    expect(productCode('Milk Bread 400g')).toBe('MB');
    expect(productCode('Pav 12 pcs')).toBe('P12');
    expect(productCode('Burger Bun 4 pcs')).toBe('BB');
    expect(productCode('मिल्क ब्रेड')).toBe('मब');
  });
});

describe('bill history cache', () => {
  it('keeps an old day that was just opened even when many newer days are cached', async () => {
    const { actions } = await import('./store');
    const days: Record<string, { date: string; sales: []; settled: boolean; fetchedAt: number }> = {};
    for (let i = 1; i <= 15; i++) {
      const d = `2026-10-${String(i).padStart(2, '0')}`;
      days[d] = { date: d, sales: [], settled: false, fetchedAt: i };
    }
    __setStateForTests({ history: days, auth: { token: 't', driver: { id: 5, name: 'R', phone: '9' } } });
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ date: '2026-09-01', today: '2026-10-31', settled: true, sales: [], cancelWindowMinutes: 30 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    try {
      await actions.loadDay('2026-09-01');
    } finally {
      globalThis.fetch = realFetch;
    }
    const history = getState().history;
    expect(history['2026-09-01']?.settled).toBe(true);
    expect(Object.keys(history).length).toBeLessThanOrEqual(12);
  });
});

describe('shop discounts and expired returns on the phone', () => {
  // The app starts in Hindi; these tests read the English bill text.
  beforeEach(() => __setStateForTests({ lang: 'en' }));
  const withDiscounts: Catalog = {
    ...catalog,
    discounts: [
      { storeId: 7, productId: 1, kind: 'percent', value: 500 },
      { storeId: 7, productId: 2, kind: 'amount', value: 200 },
      { storeId: 99, productId: 3, kind: 'percent', value: 1000 },
    ],
  };

  it("applies the shop's discounts to the bill being made", async () => {
    const { actions } = await import('./store');
    __setStateForTests({
      catalog: withDiscounts,
      outbox: [],
      draft: {
        storeId: 7,
        storeName: 'Sharma Kirana',
        areaId: 1,
        areaName: 'Gandhi Nagar',
        qty: { 1: 10, 2: 3, 3: 2 },
        ret: {},
        mode: 'sale',
        paymentMode: 'cash',
      },
    });
    const lines = draftLines(getState());
    // Milk 10 × ₹40 − 5% = ₹380; Brown 3 × ₹42.50 − ₹2 each = ₹121.50; Pav 2 × ₹30 (discount is for another shop)
    expect(lines.map((l) => [l.productId, l.discountPaise, l.lineTotalPaise])).toEqual([
      [1, 2000, 38000],
      [2, 600, 12150],
      [3, 0, 6000],
    ]);
    expect(linesTotal(lines)).toEqual({ totalPaise: 56150, quantity: 15, discountPaise: 2600 });

    // Expired returns go in their own list, valued at the shop's own rate, and come off the bill
    actions.setMode('return');
    actions.setQty(1, 2);
    actions.setQty(3, 1);
    actions.setQty(3, 0);
    actions.setQty(2, 4);
    // Milk 2 × ₹40 − 5% = ₹76; Brown 4 × ₹42.50 − ₹2 each = ₹162
    expect(draftReturns(getState()).map((r) => [r.productId, r.quantity, r.unitPricePaise, r.discountPaise, r.creditPaise])).toEqual([
      [1, 2, 4000, 400, 7600],
      [2, 4, 4250, 800, 16200],
    ]);
    expect(linesTotal(draftLines(getState())).totalPaise).toBe(56150);
    // Given ₹561.50 − returned ₹238 = net ₹323.50
    expect(billTotals(draftLines(getState()), draftReturns(getState()))).toEqual({
      givenPaise: 56150,
      quantity: 15,
      discountPaise: 2600,
      returnedPaise: 23800,
      returnedQuantity: 6,
      totalPaise: 32350,
    });
    // Swapping one expired Brown Bread for a fresh one comes to ₹0
    const swap = billTotals(
      [{ productId: 2, name: 'Brown Bread', unitPricePaise: 4250, quantity: 1, discount: { kind: 'amount', value: 200 }, discountPaise: 200, lineTotalPaise: 4050 }],
      draftReturns(getState()).filter((r) => r.productId === 2).map((r) => ({ ...r, quantity: 1, discountPaise: 200, creditPaise: 4050 })),
    );
    expect(swap.totalPaise).toBe(0);
    // "Clear" in return mode only clears the returns
    actions.clearQty();
    expect(draftReturns(getState())).toEqual([]);
    expect(draftLines(getState())).toHaveLength(3);
  });

  it('saves and sends a visit with only returns (nothing sold)', async () => {
    const { actions } = await import('./store');
    __setStateForTests({
      catalog: withDiscounts,
      outbox: [],
      history: {},
      auth: { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } },
      draft: { storeId: 7, storeName: 'Sharma Kirana', areaId: 1, areaName: 'Gandhi Nagar', qty: {}, ret: { 3: 2 }, mode: 'return', paymentMode: 'cash' },
    });
    // Nothing given, 2 × ₹30 taken back: the shop gets ₹60 back
    const sent: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push(body);
      return new Response(
        JSON.stringify({
          created: true,
          catalogVersion: 'v1',
          sale: {
            id: 41,
            clientId: body.clientId,
            storeId: 7,
            storeName: 'Sharma Kirana',
            areaId: 1,
            areaName: 'Gandhi Nagar',
            soldAt: body.soldAt,
            saleDate: getState().outbox[0]?.saleDate ?? '2026-10-31',
            paymentMode: 'cash',
            totalPaise: -6000,
            totalQuantity: 0,
            returnedQuantity: 2,
            returnedPaise: 6000,
            status: 'completed',
            cancelledBy: null,
            cancelReason: null,
            items: [],
            returns: [
              { productId: 3, productName: 'Pav 6 pcs', quantity: 2, unitPricePaise: 3000, discountKind: null, discountValue: null, discountPaise: 0, creditPaise: 6000 },
            ],
          },
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;
    try {
      const key = actions.saveBill();
      expect(key).toBeTruthy();
      await actions.syncNow();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(expect.objectContaining({ storeId: 7, items: [], returns: [{ productId: 3, quantity: 2, unitPricePaise: 3000 }], totalPaise: -6000 }));
    expect(getState().outbox).toEqual([]);
    const day = Object.values(getState().history)[0];
    const bills = billsForDate(getState(), day.date);
    expect(bills[0].returns).toEqual([
      { productId: 3, name: 'Pav 6 pcs', quantity: 2, unitPricePaise: 3000, discount: null, discountPaise: 0, creditPaise: 6000 },
    ]);
    expect(bills[0]).toMatchObject({ totalPaise: -6000, returnedPaise: 6000 });
    expect(summarize(bills)).toMatchObject({ bills: 0, totalPaise: -6000, cashPaise: -6000, returned: 2, returnedPaise: 6000 });

    // The bill to share says the shop gets the money back
    const text = billText(bills[0]);
    expect(text).toContain('Expired taken back');
    expect(text).toContain('Pav 6 pcs\n   2 × ₹30 = −₹60');
    expect(text).toContain('Returned (2 pcs): −₹60');
    expect(text).toContain('*Give back to shop: ₹60*  (Cash)');
  });

  it('sends the discount it used with each bill line', async () => {
    const { actions } = await import('./store');
    __setStateForTests({
      catalog: withDiscounts,
      outbox: [],
      draft: { storeId: 7, storeName: 'Sharma Kirana', areaId: 1, areaName: 'Gandhi Nagar', qty: { 1: 3 }, ret: { 1: 1 }, mode: 'sale', paymentMode: 'upi' },
    });
    const bodies: Array<{ items: unknown[]; returns: unknown[]; totalPaise: number }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'down' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      actions.saveBill();
      await actions.syncNow();
    } finally {
      globalThis.fetch = realFetch;
    }
    // Given 3 × ₹40 − 5% = ₹114; back 1 × ₹40 − 5% = ₹38 → net ₹76
    expect(bodies[0]).toMatchObject({
      items: [{ productId: 1, quantity: 3, unitPricePaise: 4000, discount: { kind: 'percent', value: 500 } }],
      returns: [{ productId: 1, quantity: 1, unitPricePaise: 4000, discount: { kind: 'percent', value: 500 } }],
      totalPaise: 7600,
    });
    // The server was down: the bill stays on the phone with its returns
    expect(getState().outbox[0]).toMatchObject({ totalPaise: 7600, returnedPaise: 3800, returns: [{ productId: 1, quantity: 1, creditPaise: 3800 }] });

    const bill = billsForDate(getState(), getState().outbox[0].saleDate)[0];
    expect(returnsCounted(bill.returns)).toBe(true);
    const text = billText(bill);
    expect(text).toContain('Given (3 pcs): ₹114');
    expect(text).toContain('Milk Bread 400g\n   1 × ₹40 (5% off) = −₹38');
    expect(text).toContain('Returned (1 pcs): −₹38');
    expect(text).toContain('*Net amount: ₹76*  (UPI)');
  });

  it('sends returns saved by the older app version without a rate (they cost nothing)', async () => {
    const { actions } = await import('./store');
    __setStateForTests({
      catalog: withDiscounts,
      history: {},
      auth: { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } },
      outbox: [
        {
          clientId: 'old-2',
          driverId: 5,
          storeId: 7,
          storeName: 'Sharma Kirana',
          areaId: 1,
          areaName: 'Gandhi Nagar',
          soldAt: '2026-10-31T09:00:00Z',
          saleDate: '2026-10-31',
          paymentMode: 'cash',
          items: [{ productId: 1, name: 'Milk Bread 400g', unitPricePaise: 4000, quantity: 2, lineTotalPaise: 8000 }],
          returns: [{ productId: 3, name: 'Pav 6 pcs', quantity: 1 }],
          totalPaise: 8000,
          totalQuantity: 2,
          attempts: 0,
        },
      ],
    });
    const before = billsForDate(getState(), '2026-10-31')[0];
    expect(before).toMatchObject({ totalPaise: 8000, returnedPaise: 0 });
    expect(returnsCounted(before.returns)).toBe(false);
    expect(billText(before)).toContain('*Expired taken back* (No charge)');

    const bodies: Array<{ returns: unknown[]; totalPaise: number }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'down' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      await actions.syncNow();
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(bodies[0]).toMatchObject({ returns: [{ productId: 3, quantity: 1 }], totalPaise: 8000 });
    expect(bodies[0].returns[0]).not.toHaveProperty('unitPricePaise');
  });

  it('still reads bills saved by the older app version (no returns, no discounts)', () => {
    __setStateForTests({
      outbox: [
        {
          clientId: 'old-1',
          driverId: 5,
          storeId: 7,
          storeName: 'Sharma Kirana',
          areaId: 1,
          areaName: 'Gandhi Nagar',
          soldAt: '2026-10-31T09:00:00Z',
          saleDate: '2026-10-31',
          paymentMode: 'cash',
          items: [{ productId: 1, name: 'Milk Bread 400g', unitPricePaise: 4000, quantity: 2, lineTotalPaise: 8000 }],
          totalPaise: 8000,
          totalQuantity: 2,
          attempts: 0,
        },
      ],
      history: {},
      auth: { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } },
    });
    const bills = billsForDate(getState(), '2026-10-31');
    expect(bills[0].returns).toEqual([]);
    expect(summarize(bills)).toMatchObject({ bills: 1, totalPaise: 8000, returned: 0 });
  });
});

describe('new app versions and fresh prices', () => {
  it('switches to a downloaded new version only on the home screen', async () => {
    const { __testHooks, actions } = await import('./store');
    let reloads = 0;
    const hooks = __testHooks({ reload: () => reloads++ });
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    __setStateForTests({ auth: { token: 't', driver: { id: 5, name: 'R', phone: '9' } }, stack: [{ name: 'home' }, { name: 'cart' }] });
    actions.updateReady();
    hooks.applyUpdateIfSafe();
    expect(reloads).toBe(0); // in the middle of a bill: wait
    actions.back();
    hooks.applyUpdateIfSafe();
    expect(reloads).toBe(1); // back home: switch
    actions.updateReady();
    hooks.applyUpdateIfSafe();
    expect(reloads).toBe(1); // never twice in a row
  });

  it('downloads prices and discounts again only when they changed', async () => {
    const { __testHooks } = await import('./store');
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    let serverVersion = 'v1';
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      const body = String(url).endsWith('/catalog/version')
        ? { version: serverVersion }
        : { ...catalog, version: serverVersion, discounts: [{ storeId: 7, productId: 1, kind: 'percent', value: 500 }] };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      __setStateForTests({ auth: { token: 't', driver: { id: 5, name: 'R', phone: '9' } }, catalog: { ...catalog, version: 'v1' } });
      await __testHooks({}).checkCatalogVersion();
      expect(calls.filter((c) => c.endsWith('/api/driver/catalog'))).toHaveLength(0);
      serverVersion = 'v2';
      await __testHooks({}).checkCatalogVersion();
      expect(calls.filter((c) => c.endsWith('/api/driver/catalog'))).toHaveLength(1);
      expect(getState().catalog?.version).toBe('v2');
      expect(getState().catalog?.discounts).toHaveLength(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('routes and visits on the phone', () => {
  beforeEach(() => __setStateForTests({ lang: 'en' }));
  const withRoute: Catalog = {
    ...catalog,
    stores: [
      { id: 7, areaId: 1, name: 'Sharma Kirana', ownerName: null, phone: null, address: 'Main road', lat: 32.73, lng: 74.86, locationStatus: 'owner' },
      { id: 8, areaId: 1, name: 'Gupta Store', ownerName: null, phone: null, address: null, lat: null, lng: null, locationStatus: null },
      { id: 9, areaId: 1, name: 'Balaji', ownerName: null, phone: null, address: null, lat: 32.74, lng: 74.87, locationStatus: 'driver' },
    ],
    // 2026-11-16 is a Monday (1); "Weekend" runs only on Saturday and Sunday
    routes: [
      { id: 3, name: 'Morning', days: '123456', storeIds: [7, 404, 8, 9] },
      { id: 4, name: 'Weekend', days: '67', storeIds: [9] },
    ],
    visitRadiusM: 100,
  };
  const auth = { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } };

  it("shows today's route in order, what is done and the next shop", async () => {
    const { routeProgress, todaysRoutes, directionsUrl, routeMapsUrl } = await import('./store');
    __setStateForTests({ catalog: withRoute, auth, outbox: [], visitOutbox: [], history: {} });
    expect(todaysRoutes(getState(), '2026-11-16').map((r) => r.name)).toEqual(['Morning']);
    expect(todaysRoutes(getState(), '2026-11-22').map((r) => r.name)).toEqual(['Weekend']);
    const route = todaysRoutes(getState(), '2026-11-16')[0];
    // A bill at Sharma Kirana (sent) and a "no bill" at Balaji (still on the phone)
    __setStateForTests({
      history: {
        '2026-11-16': {
          date: '2026-11-16',
          settled: false,
          fetchedAt: 1,
          sales: [
            {
              id: 1, clientId: 'b1', storeId: 7, storeName: 'Sharma Kirana', areaId: 1, areaName: 'Gandhi Nagar',
              soldAt: '2026-11-16T04:00:00Z', saleDate: '2026-11-16', paymentMode: 'cash', totalPaise: 8000, totalQuantity: 2,
              status: 'completed', cancelledBy: null, cancelReason: null, visitStatus: 'ok', visitDistanceM: 12,
              items: [{ productId: 1, productName: 'Milk Bread 400g', unitPricePaise: 4000, quantity: 2, lineTotalPaise: 8000 }],
            },
          ],
        },
      },
      visitOutbox: [
        {
          clientId: 'v1', driverId: 5, storeId: 9, storeName: 'Balaji', reason: 'closed', visitedAt: '2026-11-16T05:00:00Z',
          visitDate: '2026-11-16', location: null, routeId: 3, attempts: 0,
        },
      ],
    });
    const p = routeProgress(getState(), route, '2026-11-16');
    // Shop 404 was removed by the owner: skipped, positions stay 1, 2, 3
    expect(p.stops.map((x) => [x.position, x.store.name, x.done?.kind ?? null])).toEqual([
      [1, 'Sharma Kirana', 'bill'],
      [2, 'Gupta Store', null],
      [3, 'Balaji', 'no_bill'],
    ]);
    expect(p.done).toBe(2);
    expect(p.next?.store.name).toBe('Gupta Store');
    expect(myPendingCount(getState()).waiting).toBe(1);

    // Directions: by the saved location, or by name and address when there is none
    expect(directionsUrl(p.stops[0].store)).toBe('https://www.google.com/maps/dir/?api=1&destination=32.73,74.86&travelmode=driving');
    expect(directionsUrl(p.stops[1].store, 'Gandhi Nagar')).toBe('https://www.google.com/maps/search/?api=1&query=Gupta%20Store%2C%20Gandhi%20Nagar');
    expect(routeMapsUrl(p.stops)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=32.74,74.87&travelmode=driving&waypoints=32.73%2C74.86',
    );
  });

  it('sends where the phone was with each bill and each "no bill"', async () => {
    const { actions } = await import('./store');
    const fix = { lat: 32.7301, lng: 74.8601, accuracy: 9, at: new Date().toISOString() };
    __setStateForTests({
      catalog: withRoute,
      auth,
      outbox: [],
      visitOutbox: [],
      history: {},
      draft: { storeId: 7, storeName: 'Sharma Kirana', areaId: 1, areaName: 'Gandhi Nagar', qty: { 1: 1 }, ret: {}, mode: 'sale', paymentMode: 'cash', routeId: 3 },
    });
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push({ url: String(url), body });
      if (String(url).endsWith('/api/driver/visits')) {
        return new Response(
          JSON.stringify({
            created: true,
            visit: { id: 70, clientId: body.clientId, storeId: body.storeId, kind: 'no_bill', reason: body.reason, visitedAt: body.visitedAt, visitDate: '2026-11-16', routeId: 3, status: 'far', distanceM: 850, radiusM: 100 },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'down' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      actions.saveBill(fix);
      actions.saveNoBill({ store: withRoute.stores[1], reason: 'stock_ok', location: null, routeId: 3 });
      await actions.syncNow();
    } finally {
      globalThis.fetch = realFetch;
    }
    const billCall = sent.find((x) => x.url.endsWith('/api/driver/sales'))!;
    expect(billCall.body.visit).toEqual({ location: fix, routeId: 3 });
    // The server was down for bills: the bill waits on the phone, with its location
    expect(getState().outbox[0].visit).toEqual({ location: fix, routeId: 3 });
    // The bill failed (temporary), so the visit waits too: sent next time
    expect(getState().visitOutbox).toHaveLength(1);
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      sent.push({ url: String(url), body });
      if (String(url).endsWith('/api/driver/visits')) {
        return new Response(
          JSON.stringify({
            created: true,
            visit: { id: 70, clientId: body.clientId, storeId: body.storeId, kind: 'no_bill', reason: body.reason, visitedAt: body.visitedAt, visitDate: '2026-11-16', routeId: 3, status: 'no_gps', distanceM: null, radiusM: 100 },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'Bill total does not match' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    try {
      await actions.syncNow();
    } finally {
      globalThis.fetch = realFetch;
    }
    const visitCall = sent.find((x) => x.url.endsWith('/api/driver/visits'))!;
    expect(visitCall.body).toMatchObject({ storeId: 8, reason: 'stock_ok', location: null, routeId: 3 });
    expect(getState().visitOutbox).toEqual([]);
    expect(getState().history['2026-11-16'].visits?.map((v) => [v.storeId, v.reason, v.status])).toEqual([[8, 'stock_ok', 'no_gps']]);
  });
});

describe('stock left on the van', () => {
  const sale = (over: Partial<PendingSale>): PendingSale => ({
    clientId: Math.random().toString(),
    driverId: 5,
    storeId: 7,
    storeName: 'Sharma Kirana',
    areaId: 1,
    areaName: 'Gandhi Nagar',
    soldAt: '2026-10-31T10:00:00Z',
    saleDate: '2026-10-31',
    paymentMode: 'cash',
    items: [],
    returns: [],
    totalPaise: 0,
    totalQuantity: 0,
    attempts: 0,
    ...over,
  });
  const line = (productId: number, quantity: number) => ({ productId, name: '', unitPricePaise: 0, quantity, discount: null, discountPaise: 0, lineTotalPaise: 0 });

  it('is the stock last downloaded minus bills still on the phone, plus their expired returns', () => {
    __setStateForTests({
      auth: { token: 't', driver: { id: 5, name: 'Ramesh', phone: '9000000001' } },
      stock: {
        day: '2026-10-31',
        tracked: true,
        startDay: '2026-10-01',
        products: [],
        lines: [
          { productId: 1, opening: 5, given: 50, sold: 10, returned: 0, takenBack: 0, adjusted: 0, closing: 45 },
          { productId: 2, opening: 0, given: 20, sold: 0, returned: 0, takenBack: 0, adjusted: 0, closing: 20 },
        ],
        fetchedAt: Date.now(),
      },
      outbox: [
        sale({ items: [line(1, 4)], returns: [{ productId: 2, name: '', quantity: 2, unitPricePaise: 0, discount: null, discountPaise: 0, creditPaise: 0 }] }),
        sale({ items: [line(1, 100)], rejected: true }), // refused: not counted
        sale({ items: [line(1, 100)], driverId: 6 }), // another driver's bill on this phone
      ],
    });
    const now = stockLeft(getState())!;
    expect(now.pendingBills).toBe(1);
    expect(now.left.get(1)).toBe(41);
    expect(now.left.get(2)).toBe(22);
  });

  it('is not shown while the kitchen does not give this driver stock in the app', () => {
    __setStateForTests({ stock: { day: '2026-10-31', tracked: false, startDay: null, products: [], lines: [], fetchedAt: 0 } });
    expect(stockLeft(getState())).toBeNull();
    __setStateForTests({ stock: null });
    expect(stockLeft(getState())).toBeNull();
  });
});
