import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config.js';
import { nowIso, type Db } from '../../db.js';
import { badRequest, conflict, notFound } from '../../errors.js';
import {
  addEntries,
  computeStock,
  entriesOfDay,
  getEntry,
  MAX_REPORT_DAYS,
  MAX_STOCK_QTY,
  STOCK_KINDS,
  stockChanged,
} from '../../services/stock.js';
import { daysBetween, parseDateParam, todayInZone } from '../../util/dates.js';
import { cleanQuery, dateString, idParam } from './helpers.js';

const quantity = z.number().int().min(-MAX_STOCK_QTY).max(MAX_STOCK_QTY).refine((q) => q !== 0, 'must not be 0');

const newEntriesSchema = z.object({
  batchId: z.uuid().optional(),
  day: dateString,
  kind: z.enum(STOCK_KINDS),
  driverId: z.number().int().positive().nullable().optional(),
  items: z.array(z.object({ productId: z.number().int().positive(), quantity })).min(1, 'Enter at least one quantity').max(200),
  note: z.string().trim().max(200).nullable().optional(),
});

const editSchema = z
  .object({ quantity: quantity.optional(), note: z.string().trim().max(200).nullable().optional() })
  .refine((b) => b.quantity !== undefined || b.note !== undefined, 'Nothing to change');

const reportSchema = z.object({ from: dateString, to: dateString });

/**
 * The owner's view of production and stock, and the only place where stock entries can be changed:
 * add entries for any day (including corrections after counting), change a quantity, delete or bring back
 * an entry. Every change keeps who did it and what was entered at first.
 */
export function stockRouter(config: Config, db: Db): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const today = todayInZone(config.appTimezone);
    const day = parseDateParam(req.query.date, today);
    if (day > today) throw badRequest('That day has not come yet');
    const [stock, entries] = await Promise.all([
      computeStock(db, config, { from: day, to: day, kitchen: true }),
      entriesOfDay(db, day, true),
    ]);
    const [d] = stock.days;
    res.json({ day, today, products: stock.products, kitchen: d.kitchen, drivers: d.drivers, entries });
  });

  /** Day-by-day stock for a period (for the download). */
  router.get('/report', async (req, res) => {
    const { from, to } = reportSchema.parse(cleanQuery(req.query));
    const today = todayInZone(config.appTimezone);
    if (from > to) throw badRequest('"From" must be before "to"');
    if (to > today) throw badRequest('That day has not come yet');
    if (daysBetween(from, to) + 1 > MAX_REPORT_DAYS) throw badRequest(`Choose at most ${MAX_REPORT_DAYS} days`);
    const stock = await computeStock(db, config, { from, to, kitchen: true });
    res.json({ from, to, today, products: stock.products, days: stock.days });
  });

  router.post('/entries', async (req, res) => {
    const body = newEntriesSchema.parse(req.body);
    const today = todayInZone(config.appTimezone);
    if (body.day > today) throw badRequest('That day has not come yet');
    const { entries, created } = await addEntries(db, config, {
      batchId: body.batchId ?? crypto.randomUUID(),
      day: body.day,
      kind: body.kind,
      driverId: body.driverId ?? null,
      items: body.items,
      note: body.note,
      adminId: req.admin!.id,
    });
    res.status(created ? 201 : 200).json({ entries, created });
  });

  const findLive = async (id: number) => {
    const entry = await getEntry(db, id);
    if (!entry) throw notFound('Entry not found');
    return entry;
  };

  /** Changes the quantity (the first one entered is kept) and/or the note. */
  router.put('/entries/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = editSchema.parse(req.body);
    const entry = await findLive(id);
    if (entry.deletedAt) throw conflict('This entry is deleted. Bring it back first.');
    if (body.quantity !== undefined && body.quantity < 0 && entry.kind !== 'adjust') {
      throw badRequest('Only corrections can be below 0');
    }
    const newQty = body.quantity ?? entry.quantity;
    const today = todayInZone(config.appTimezone);
    await db.batch([
      {
        sql: `UPDATE stock_moves SET
                original_quantity = CASE WHEN ?2 <> quantity THEN coalesce(original_quantity, quantity) ELSE original_quantity END,
                quantity = ?2,
                note = CASE WHEN ?3 THEN ?4 ELSE note END,
                edited_at = ?5, edited_by_admin_id = ?6
              WHERE id = ?1 AND deleted_at IS NULL`,
        params: [id, newQty, body.note !== undefined, body.note?.trim() || null, nowIso(), req.admin!.id],
      },
      ...(newQty !== entry.quantity ? stockChanged(entry.day, today) : []),
    ]);
    res.json({ entry: await getEntry(db, id) });
  });

  /** Deletes an entry. It stays in the records (shown as deleted) and can be brought back. */
  router.delete('/entries/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const entry = await findLive(id);
    if (entry.deletedAt) throw conflict('This entry is already deleted');
    await db.batch([
      {
        sql: 'UPDATE stock_moves SET deleted_at = ?2, deleted_by_admin_id = ?3 WHERE id = ?1 AND deleted_at IS NULL',
        params: [id, nowIso(), req.admin!.id],
      },
      ...stockChanged(entry.day, todayInZone(config.appTimezone)),
    ]);
    res.json({ entry: await getEntry(db, id) });
  });

  router.post('/entries/:id/restore', async (req, res) => {
    const id = idParam(req.params.id);
    const entry = await findLive(id);
    if (!entry.deletedAt) throw conflict('This entry is not deleted');
    await db.batch([
      {
        sql: `UPDATE stock_moves SET deleted_at = NULL, deleted_by_admin_id = NULL, edited_at = ?2, edited_by_admin_id = ?3
               WHERE id = ?1 AND deleted_at IS NOT NULL`,
        params: [id, nowIso(), req.admin!.id],
      },
      ...stockChanged(entry.day, todayInZone(config.appTimezone)),
    ]);
    res.json({ entry: await getEntry(db, id) });
  });

  return router;
}
