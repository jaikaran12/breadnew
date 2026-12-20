import type { DayData, DriverLine, DriverStock, KitchenLine, PendingEntry } from './types';

export const kitchenNet = (l: Omit<KitchenLine, 'productId' | 'opening' | 'closing'>) =>
  l.produced + l.takenBack - l.damaged - l.assigned + l.adjusted;

const emptyKitchen = (productId: number): KitchenLine => ({
  productId,
  opening: 0,
  produced: 0,
  takenBack: 0,
  repackaged: 0,
  damaged: 0,
  assigned: 0,
  adjusted: 0,
  closing: 0,
});

const emptyDriver = (productId: number): DriverLine => ({
  productId,
  opening: 0,
  given: 0,
  sold: 0,
  returned: 0,
  takenBack: 0,
  adjusted: 0,
  closing: 0,
});

/**
 * The day's stock as the server sent it, plus the entries still waiting on the phone (so the numbers on the
 * screen are right even without internet). Entries the server refused are not counted.
 */
export function withPending(day: DayData, pending: PendingEntry[], driverNames: Map<number, string> = new Map()): DayData {
  const mine = pending.filter((p) => !p.rejected && p.day === day.day);
  if (mine.length === 0) return day;
  const kitchen = day.kitchen.map((l) => ({ ...l }));
  const drivers: DriverStock[] = day.drivers.map((d) => ({ ...d, lines: d.lines.map((l) => ({ ...l })) }));
  const kitchenLine = (productId: number) => {
    let l = kitchen.find((x) => x.productId === productId);
    if (!l) kitchen.push((l = emptyKitchen(productId)));
    return l;
  };
  const driverLine = (driverId: number, productId: number) => {
    let d = drivers.find((x) => x.driverId === driverId);
    if (!d) {
      drivers.push(
        (d = { driverId, driverName: driverNames.get(driverId) ?? `#${driverId}`, isActive: true, startDay: day.day, lines: [] }),
      );
    }
    let l = d.lines.find((x) => x.productId === productId);
    if (!l) d.lines.push((l = emptyDriver(productId)));
    return l;
  };
  for (const p of mine) {
    for (const { productId, quantity: q } of p.items) {
      const k = kitchenLine(productId);
      if (p.kind === 'produced') k.produced += q;
      else if (p.kind === 'damaged') k.damaged += q;
      else if (p.kind === 'repackaged') k.repackaged += q;
      else if (p.kind === 'assigned') k.assigned += q;
      else if (p.kind === 'taken_back') k.takenBack += q;
      k.closing = k.opening + kitchenNet(k);
      if (p.driverId !== null && (p.kind === 'assigned' || p.kind === 'taken_back')) {
        const d = driverLine(p.driverId, productId);
        if (p.kind === 'assigned') d.given += q;
        else d.takenBack += q;
        d.closing = d.opening + d.given - d.sold + d.returned - d.takenBack + d.adjusted;
      }
    }
  }
  return { ...day, kitchen, drivers };
}

/** Units in the entry form: only breads with a quantity above 0, in the list's order. */
export function entryItems(qty: Record<number, number>, productOrder: number[]): Array<{ productId: number; quantity: number }> {
  return productOrder.filter((id) => (qty[id] ?? 0) > 0).map((id) => ({ productId: id, quantity: qty[id] }));
}

/** Breads where the entry takes more than there is (kitchen when giving, the driver when taking back). */
export function overStock(
  kind: PendingEntry['kind'],
  items: Array<{ productId: number; quantity: number }>,
  day: DayData | null,
  driverId: number | null,
): Array<{ productId: number; available: number }> {
  if (!day || (kind !== 'assigned' && kind !== 'taken_back' && kind !== 'damaged')) return [];
  const available = (productId: number) => {
    if (kind === 'taken_back') {
      const d = day.drivers.find((x) => x.driverId === driverId);
      return d?.lines.find((l) => l.productId === productId)?.closing ?? 0;
    }
    return day.kitchen.find((l) => l.productId === productId)?.closing ?? 0;
  };
  return items.filter((i) => i.quantity > available(i.productId)).map((i) => ({ productId: i.productId, available: available(i.productId) }));
}
