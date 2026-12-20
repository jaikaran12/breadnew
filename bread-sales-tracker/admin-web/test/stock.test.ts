import { describe, expect, it } from 'vitest';
import { driverReportCsv, kitchenLineShown, kitchenReportCsv, parseItems, signed, sumLines } from '../src/stock';
import type { KitchenLine, StockReport } from '../src/types';

const kitchen = (productId: number, patch: Partial<KitchenLine> = {}): KitchenLine => ({
  productId,
  opening: 0,
  produced: 0,
  takenBack: 0,
  repackaged: 0,
  damaged: 0,
  assigned: 0,
  adjusted: 0,
  closing: 0,
  ...patch,
});

const report: StockReport = {
  from: '2026-12-01',
  to: '2026-12-02',
  today: '2026-12-02',
  products: [
    { id: 1, name: 'Milk bread', localName: null, color: '#f00', isActive: true },
    { id: 2, name: 'Pav', localName: null, color: '#0f0', isActive: true },
  ],
  days: [
    {
      day: '2026-12-01',
      kitchen: [kitchen(1, { produced: 100, assigned: 80, damaged: 2, adjusted: -1, closing: 17 }), kitchen(2)],
      drivers: [
        {
          driverId: 7,
          driverName: 'Ravi',
          isActive: true,
          startDay: '2026-12-01',
          lines: [
            { productId: 1, opening: 0, given: 80, sold: 70, returned: 3, takenBack: 10, adjusted: 0, closing: 3 },
            { productId: 2, opening: 0, given: 0, sold: 0, returned: 0, takenBack: 0, adjusted: 0, closing: 0 },
          ],
        },
      ],
    },
    { day: '2026-12-02', kitchen: [kitchen(1, { opening: 17, closing: 17 }), kitchen(2, { repackaged: 4 })], drivers: [] },
  ],
};

describe('stock page helpers', () => {
  it('leaves out breads with no stock and nothing done, keeps carried-over stock and repackaging', () => {
    expect(kitchenLineShown(kitchen(1))).toBe(false);
    expect(kitchenLineShown(kitchen(1, { opening: 5, closing: 5 }))).toBe(true);
    expect(kitchenLineShown(kitchen(1, { repackaged: 3 }))).toBe(true);
    expect(kitchenLineShown(kitchen(1, { adjusted: -2, closing: -2 }))).toBe(true);
  });

  it('adds up columns', () => {
    const lines = [kitchen(1, { produced: 5, closing: 5 }), kitchen(2, { produced: 7, damaged: 1, closing: 6 })];
    expect(sumLines(lines, ['produced', 'damaged', 'closing'] as const)).toEqual({ produced: 12, damaged: 1, closing: 11 });
  });

  it('builds the kitchen download, one row per bread per day', () => {
    const { header, rows } = kitchenReportCsv(report);
    expect(header[0]).toBe('Date');
    expect(rows).toEqual([
      ['2026-12-01', 'Milk bread', 0, 100, 0, 80, 2, -1, 17, 0],
      ['2026-12-02', 'Milk bread', 17, 0, 0, 0, 0, 0, 17, 0],
      ['2026-12-02', 'Pav', 0, 0, 0, 0, 0, 0, 0, 4],
    ]);
  });

  it('builds the driver download', () => {
    expect(driverReportCsv(report).rows).toEqual([['2026-12-01', 'Ravi', 'Milk bread', 0, 80, 70, 3, 10, 0, 3]]);
  });

  it('reads typed quantities: blanks skipped, minus only for corrections', () => {
    expect(parseItems({ 1: '12', 2: '', 3: '0' }, false)).toEqual({ items: [{ productId: 1, quantity: 12 }], error: null });
    expect(parseItems({ 1: '-5' }, false).error).toMatch(/above 0/);
    expect(parseItems({ 1: '-5', 2: '+3', 3: '−2' }, true).items).toEqual([
      { productId: 1, quantity: -5 },
      { productId: 2, quantity: 3 },
      { productId: 3, quantity: -2 },
    ]);
    expect(parseItems({ 1: '2.5' }, false).error).toMatch(/whole/);
    expect(parseItems({ 1: '' }, false).error).toMatch(/at least one/);
    expect(parseItems({ 1: '100001' }, false).error).toMatch(/too big/);
  });

  it('shows corrections with a sign', () => {
    expect([signed(5), signed(-3), signed(0)]).toEqual(['+5', '−3', '0']);
  });
});
