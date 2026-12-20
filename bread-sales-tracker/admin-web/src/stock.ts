import type { DriverLine, KitchenLine, StockKind, StockProduct, StockReport } from './types';

/** What each kind of stock entry means, in the owner's words. */
export const KIND_LABEL: Record<StockKind, string> = {
  produced: 'Made',
  assigned: 'Given to driver',
  taken_back: 'Taken back from driver',
  damaged: 'Damaged',
  repackaged: 'Repackaged',
  adjust: 'Correction',
};

export const KIND_TONE: Record<StockKind, 'green' | 'blue' | 'amber' | 'red' | 'gray'> = {
  produced: 'green',
  assigned: 'blue',
  taken_back: 'amber',
  damaged: 'red',
  repackaged: 'gray',
  adjust: 'amber',
};

export const KIND_HELP: Record<StockKind, string> = {
  produced: 'Bread made in the kitchen. Adds to kitchen stock.',
  assigned: 'Bread given to a driver. Moves stock from the kitchen to the driver.',
  taken_back: 'Unsold bread a driver gave back. Moves stock from the driver to the kitchen.',
  damaged: 'Bread thrown away (burnt, broken, expired). Takes it off kitchen stock.',
  repackaged: 'Bread taken back and packed again. Only counted for the records: it is already in kitchen stock.',
  adjust: 'Fix stock after counting: + adds, − takes off. Choose the kitchen or a driver.',
};

const kitchenMoves = (l: KitchenLine) => l.produced + l.takenBack + l.repackaged + l.damaged + l.assigned + Math.abs(l.adjusted);
const driverMoves = (l: DriverLine) => l.given + l.sold + l.returned + l.takenBack + Math.abs(l.adjusted);

/** A line worth showing: some stock, or something happened that day. */
export const kitchenLineShown = (l: KitchenLine) => l.opening !== 0 || l.closing !== 0 || kitchenMoves(l) > 0;
export const driverLineShown = (l: DriverLine) => l.opening !== 0 || l.closing !== 0 || driverMoves(l) > 0;

/** Column totals of several lines (each number field added up). */
export function sumLines<T extends object, K extends keyof T>(lines: T[], keys: readonly K[]): Record<K, number> {
  const total = {} as Record<K, number>;
  for (const k of keys) total[k] = lines.reduce<number>((sum, line) => sum + Number(line[k]), 0);
  return total;
}

export const KITCHEN_KEYS = ['opening', 'produced', 'takenBack', 'assigned', 'damaged', 'adjusted', 'closing', 'repackaged'] as const;
export const DRIVER_KEYS = ['opening', 'given', 'sold', 'returned', 'takenBack', 'adjusted', 'closing'] as const;

const productName = (products: Map<number, StockProduct>, id: number) => products.get(id)?.name ?? `#${id}`;

/** Day-by-day kitchen stock for the download (lines with nothing in them are left out). */
export function kitchenReportCsv(report: StockReport): { header: string[]; rows: unknown[][] } {
  const products = new Map(report.products.map((p) => [p.id, p]));
  const header = ['Date', 'Bread', 'Carried over', 'Made', 'Taken back from drivers', 'Given to drivers', 'Damaged', 'Correction', 'End of day', 'Repackaged (count)'];
  const rows: unknown[][] = [];
  for (const day of report.days) {
    for (const l of day.kitchen.filter(kitchenLineShown)) {
      rows.push([day.day, productName(products, l.productId), l.opening, l.produced, l.takenBack, l.assigned, l.damaged, l.adjusted, l.closing, l.repackaged]);
    }
  }
  return { header, rows };
}

/** Day-by-day stock with each driver for the download. */
export function driverReportCsv(report: StockReport): { header: string[]; rows: unknown[][] } {
  const products = new Map(report.products.map((p) => [p.id, p]));
  const header = ['Date', 'Driver', 'Bread', 'Carried over', 'Given by kitchen', 'Sold (bills)', 'Expired taken back at shops', 'Given back to kitchen', 'Correction', 'Left with driver'];
  const rows: unknown[][] = [];
  for (const day of report.days) {
    for (const d of day.drivers) {
      for (const l of d.lines.filter(driverLineShown)) {
        rows.push([day.day, d.driverName, productName(products, l.productId), l.opening, l.given, l.sold, l.returned, l.takenBack, l.adjusted, l.closing]);
      }
    }
  }
  return { header, rows };
}

/** "+5" / "−3" / "0" for corrections. */
export function signed(n: number): string {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

/**
 * Quantities typed in the "add entry" form -> items to send. Blank boxes are skipped; for corrections a
 * leading minus (or the "−" sign) takes stock off. Returns an error text for anything that is not a whole number.
 */
export function parseItems(
  values: Record<number, string>,
  allowNegative: boolean,
): { items: Array<{ productId: number; quantity: number }>; error: string | null } {
  const items: Array<{ productId: number; quantity: number }> = [];
  for (const [id, raw] of Object.entries(values)) {
    const text = raw.replace(/\s/g, '').replace('−', '-');
    if (text === '' || text === '-' || text === '+') continue;
    if (!/^[+-]?\d+$/.test(text)) return { items: [], error: 'Quantities must be whole numbers' };
    const quantity = Number(text);
    if (quantity === 0) continue;
    if (quantity < 0 && !allowNegative) return { items: [], error: 'Quantities must be above 0 (use a correction to take stock off)' };
    if (Math.abs(quantity) > 100_000) return { items: [], error: 'That quantity is too big' };
    items.push({ productId: Number(id), quantity });
  }
  return { items, error: items.length === 0 ? 'Enter at least one quantity' : null };
}
