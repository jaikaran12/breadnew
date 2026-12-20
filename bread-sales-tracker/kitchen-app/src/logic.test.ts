import { describe, expect, it } from 'vitest';
import { translate } from './i18n';
import { entryItems, overStock, withPending } from './logic';
import type { DayData, PendingEntry } from './types';

const day: DayData = {
  day: '2026-12-20',
  today: '2026-12-20',
  products: [
    { id: 1, name: 'Milk Bread', localName: null, color: '#c68b59' },
    { id: 2, name: 'Pav', localName: null, color: '#d97706' },
  ],
  kitchen: [
    { productId: 1, opening: 10, produced: 100, takenBack: 0, repackaged: 0, damaged: 0, assigned: 60, adjusted: 0, closing: 50 },
    { productId: 2, opening: 0, produced: 0, takenBack: 0, repackaged: 0, damaged: 0, assigned: 0, adjusted: 0, closing: 0 },
  ],
  drivers: [
    {
      driverId: 7,
      driverName: 'Ramesh',
      isActive: true,
      startDay: '2026-12-01',
      lines: [{ productId: 1, opening: 0, given: 60, sold: 20, returned: 2, takenBack: 0, adjusted: 0, closing: 42 }],
    },
  ],
  entries: [],
  fetchedAt: 0,
};

const pending = (p: Partial<PendingEntry>): PendingEntry => ({
  batchId: Math.random().toString(),
  chefId: 1,
  kind: 'produced',
  driverId: null,
  items: [],
  enteredAt: '2026-12-20T05:00:00Z',
  day: '2026-12-20',
  attempts: 0,
  ...p,
});

describe('stock shown on the phone', () => {
  it('adds entries that are still waiting to be sent', () => {
    const shown = withPending(day, [
      pending({ kind: 'produced', items: [{ productId: 2, quantity: 30 }] }),
      pending({ kind: 'taken_back', driverId: 7, items: [{ productId: 1, quantity: 12 }] }),
      pending({ kind: 'damaged', items: [{ productId: 1, quantity: 2 }] }),
      pending({ kind: 'repackaged', items: [{ productId: 1, quantity: 5 }] }),
      pending({ kind: 'assigned', driverId: 9, items: [{ productId: 2, quantity: 10 }] }),
      // Refused by the server, or for another day: not counted.
      pending({ kind: 'produced', items: [{ productId: 1, quantity: 999 }], rejected: true }),
      pending({ kind: 'produced', items: [{ productId: 1, quantity: 999 }], day: '2026-12-19' }),
    ], new Map([[9, 'Suresh']]));
    expect(shown.kitchen.find((l) => l.productId === 1)).toMatchObject({ takenBack: 12, damaged: 2, repackaged: 5, closing: 60 });
    expect(shown.kitchen.find((l) => l.productId === 2)).toMatchObject({ produced: 30, assigned: 10, closing: 20 });
    expect(shown.drivers.find((d) => d.driverId === 7)!.lines[0]).toMatchObject({ takenBack: 12, closing: 30 });
    expect(shown.drivers.find((d) => d.driverId === 9)).toMatchObject({ driverName: 'Suresh', lines: [{ productId: 2, given: 10, closing: 10 }] });
    // The server's copy is not changed.
    expect(day.kitchen[0].closing).toBe(50);
    expect(withPending(day, [])).toBe(day);
  });

  it('collects the typed quantities in list order', () => {
    expect(entryItems({ 2: 5, 1: 3, 3: 0 }, [1, 2, 3])).toEqual([
      { productId: 1, quantity: 3 },
      { productId: 2, quantity: 5 },
    ]);
  });

  it('warns (never blocks) when giving or taking back more than there is', () => {
    expect(overStock('assigned', [{ productId: 1, quantity: 51 }, { productId: 2, quantity: 1 }], day, 7)).toEqual([
      { productId: 1, available: 50 },
      { productId: 2, available: 0 },
    ]);
    expect(overStock('taken_back', [{ productId: 1, quantity: 42 }], day, 7)).toEqual([]);
    expect(overStock('taken_back', [{ productId: 1, quantity: 43 }], day, 7)).toEqual([{ productId: 1, available: 42 }]);
    expect(overStock('produced', [{ productId: 1, quantity: 1000 }], day, null)).toEqual([]);
    expect(overStock('assigned', [{ productId: 1, quantity: 1000 }], null, 7)).toEqual([]);
  });

  it('speaks Hindi and English', () => {
    expect(translate('hi', 'kind_produced')).toBe('उत्पादन');
    expect(translate('en', 'inKitchen', { n: 5 })).toBe('In kitchen 5');
  });
});
