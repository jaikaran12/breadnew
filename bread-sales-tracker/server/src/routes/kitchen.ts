import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { Config } from '../config.js';
import { nowIso, type Db } from '../db.js';
import { badRequest, forbidden, HttpError, notFound } from '../errors.js';
import { burnTime, LOCK_MINUTES, MAX_FAILED_LOGINS, requireChef, signChefToken, verifySecret } from '../auth.js';
import { getSettings } from '../services/settings.js';
import { addEntries, CHEF_KINDS, computeStock, entriesOfDay, entryDay, MAX_STOCK_QTY } from '../services/stock.js';
import { parseDateParam, todayInZone } from '../util/dates.js';
import { normalizeMobile } from '../util/phone.js';

const loginSchema = z.object({
  phone: z.string().trim().min(1, 'Enter your phone number'),
  pin: z.string().trim().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
});

const entrySchema = z.object({
  // Made on the phone: an entry sent twice is saved once.
  batchId: z.uuid(),
  kind: z.enum(CHEF_KINDS),
  driverId: z.number().int().positive().nullable().optional(),
  items: z
    .array(z.object({ productId: z.number().int().positive(), quantity: z.number().int().min(1).max(MAX_STOCK_QTY) }))
    .min(1, 'Enter at least one quantity')
    .max(200),
  note: z.string().trim().max(200).nullable().optional(),
  // When it was typed on the phone (it may be sent later, without internet at first).
  enteredAt: z.string().max(40).optional(),
});

/**
 * The kitchen app (chefs): log in, enter production, give stock to drivers, take it back, record damaged and
 * repackaged units, and look at the stock of any day. Chefs can only add entries; changing or deleting an
 * entry is the owner's (admin website). The app is served by this same server, so no CORS is needed.
 */
export function kitchenRouter(config: Config, db: Db, loginLimiter: RequestHandler): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.post('/login', loginLimiter, async (req, res) => {
    const body = loginSchema.parse(req.body);
    const phone = normalizeMobile(body.phone);
    const wrong = new HttpError(401, 'Wrong phone number or PIN', 'wrong_credentials');
    if (!phone) {
      await burnTime(body.pin);
      throw wrong;
    }
    const chef = await db.first<{
      id: number;
      name: string;
      phone: string;
      pinHash: string;
      isActive: boolean;
      tokenVersion: number;
      failedLoginAttempts: number;
      lockedUntil: string | null;
    }>(
      `SELECT id, name, phone, pin_hash AS "pinHash", is_active AS "isActive", token_version AS "tokenVersion",
              failed_login_attempts AS "failedLoginAttempts", locked_until AS "lockedUntil"
         FROM chefs WHERE phone = ?1`,
      [phone],
    );
    if (!chef) {
      await burnTime(body.pin);
      throw wrong;
    }
    if (chef.lockedUntil && Date.parse(chef.lockedUntil) > Date.now()) {
      const minutes = Math.ceil((Date.parse(chef.lockedUntil) - Date.now()) / 60000);
      throw new HttpError(429, `Too many wrong PINs. Try again after ${minutes} minute(s).`, 'locked');
    }
    if (!(await verifySecret(body.pin, chef.pinHash))) {
      const attempts = chef.failedLoginAttempts + 1;
      if (attempts >= MAX_FAILED_LOGINS) {
        await db.run('UPDATE chefs SET failed_login_attempts = 0, locked_until = ?2 WHERE id = ?1', [
          chef.id,
          new Date(Date.now() + LOCK_MINUTES * 60000).toISOString(),
        ]);
        throw new HttpError(429, `Too many wrong PINs. Try again after ${LOCK_MINUTES} minutes.`, 'locked');
      }
      await db.run('UPDATE chefs SET failed_login_attempts = ?2 WHERE id = ?1', [chef.id, attempts]);
      throw wrong;
    }
    if (!chef.isActive) throw forbidden('Your account is turned off. Please contact the owner.', 'chef_disabled');
    await db.run(
      `UPDATE chefs SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ?2, last_seen_at = ?2 WHERE id = ?1`,
      [chef.id, nowIso()],
    );
    res.json({
      token: signChefToken(config, chef.id, chef.tokenVersion),
      chef: { id: chef.id, name: chef.name, phone: chef.phone },
    });
  });

  const auth = requireChef(config, db);

  router.get('/me', auth, (req, res) => {
    res.json({ chef: req.chef, today: todayInZone(config.appTimezone) });
  });

  /** Breads and drivers to choose from (the app keeps a copy for when there is no internet). */
  router.get('/setup', auth, async (req, res) => {
    const [settings, products, drivers] = await Promise.all([
      getSettings(db, config),
      db.all(
        `SELECT id, name, local_name AS "localName", color FROM products WHERE is_active = 1 ORDER BY sort_order, lower(name)`,
      ),
      db.all(
        `SELECT id, name, vehicle_number AS "vehicleNumber" FROM drivers WHERE is_active = 1 ORDER BY lower(name)`,
      ),
    ]);
    res.json({
      chef: req.chef,
      businessName: settings.businessName,
      products,
      drivers,
      timezone: config.appTimezone,
      today: todayInZone(config.appTimezone),
    });
  });

  /** Stock of a day (default today): the kitchen, every driver given stock, and the day's entries. */
  router.get('/day', auth, async (req, res) => {
    const today = todayInZone(config.appTimezone);
    const day = parseDateParam(req.query.date, today);
    if (day > today) throw badRequest('That day has not come yet');
    const [stock, entries] = await Promise.all([
      computeStock(db, config, { from: day, to: day, kitchen: true }),
      entriesOfDay(db, day, false),
    ]);
    const [d] = stock.days;
    res.json({ day, today, products: stock.products, kitchen: d.kitchen, drivers: d.drivers, entries });
  });

  router.post('/entries', auth, async (req, res) => {
    const body = entrySchema.parse(req.body);
    const { entries, created } = await addEntries(db, config, {
      batchId: body.batchId,
      day: entryDay(body.enteredAt, config.appTimezone),
      kind: body.kind,
      driverId: body.driverId ?? null,
      items: body.items,
      note: body.note,
      chefId: req.chef!.id,
      deviceEnteredAt: body.enteredAt && Number.isFinite(Date.parse(body.enteredAt)) ? new Date(body.enteredAt).toISOString() : null,
    });
    res.status(created ? 201 : 200).json({ entries, created });
  });

  router.use((_req, _res) => {
    throw notFound();
  });
  return router;
}
