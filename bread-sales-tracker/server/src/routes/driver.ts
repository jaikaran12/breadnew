import { Router } from 'express';
import cors from 'cors';
import { z } from 'zod';
import type { Config } from '../config.js';
import { isUniqueViolation, nowIso, type Db } from '../db.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../errors.js';
import {
  burnTime,
  LOCK_MINUTES,
  MAX_FAILED_LOGINS,
  requireDriver,
  signDriverToken,
  verifySecret,
} from '../auth.js';
import { getCatalog } from '../services/catalog.js';
import { createNoBillVisit, NO_BILL_REASONS, VISIT_COLUMNS, type Visit } from '../services/visits.js';
import {
  attachItems,
  cancelSaleByDriver,
  createSale,
  SALE_SELECT,
  SUMMARY_COLUMNS,
  type DaySummary,
  type SaleRow,
} from '../services/sales.js';
import { catalogVersion } from '../services/catalog.js';
import { bumpCatalogStatement } from '../services/settings.js';
import { computeStock } from '../services/stock.js';
import { parseDateParam, todayInZone } from '../util/dates.js';
import { cleanPhone, normalizeMobile } from '../util/phone.js';
import type { RequestHandler } from 'express';

const loginSchema = z.object({
  phone: z.string().trim().min(1, 'Enter your phone number'),
  pin: z.string().trim().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
});

const discountSchema = z.discriminatedUnion('kind', [
  // hundredths of a percent: 500 = 5%
  z.object({ kind: z.literal('percent'), value: z.number().int().min(1).max(10_000) }),
  // paise off each unit
  z.object({ kind: z.literal('amount'), value: z.number().int().min(1).max(10_000_000) }),
]);

/** Where the phone was (from its GPS). */
const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(1_000_000).nullable().optional(),
  at: z.string().max(40).nullable().optional(),
});

const visitContext = z
  .object({ location: locationSchema.nullable().optional(), routeId: z.number().int().positive().nullable().optional() })
  .nullable()
  .optional();

const noBillSchema = z.object({
  clientId: z.uuid(),
  storeId: z.number().int().positive(),
  reason: z.enum(NO_BILL_REASONS),
  note: z.string().trim().max(200).nullable().optional(),
  visitedAt: z.string().max(40).optional(),
  location: locationSchema.nullable().optional(),
  routeId: z.number().int().positive().nullable().optional(),
});

const saleSchema = z
  .object({
    clientId: z.uuid(),
    storeId: z.number().int().positive(),
    soldAt: z.string().max(40).optional(),
    paymentMode: z.enum(['cash', 'upi', 'credit']),
    items: z
      .array(
        z.object({
          productId: z.number().int().positive(),
          quantity: z.number().int().min(1).max(100_000),
          unitPricePaise: z.number().int().min(0).max(10_000_000),
          discount: discountSchema.nullable().optional(),
        }),
      )
      .max(200),
    // Expired items taken back; their value is taken off the bill. Older app versions do not send returns,
    // or send them without a rate (then they cost nothing).
    returns: z
      .array(
        z.object({
          productId: z.number().int().positive(),
          quantity: z.number().int().min(1).max(100_000),
          unitPricePaise: z.number().int().min(0).max(10_000_000).optional(),
          discount: discountSchema.nullable().optional(),
        }),
      )
      .max(200)
      .optional(),
    // Net amount: given minus returned (below zero when the shop gets money back).
    totalPaise: z.number().int().min(-10_000_000_000).max(10_000_000_000),
    // Where the phone was and the route followed (older app versions do not send this).
    visit: visitContext,
  })
  .refine((b) => b.items.length + (b.returns?.length ?? 0) > 0, { message: 'The bill has no items', path: ['items'] });

const newStoreSchema = z.object({
  areaId: z.number().int().positive(),
  name: z.string().trim().min(2, 'Shop name is too short').max(120),
  ownerName: z.string().trim().max(120).optional().nullable(),
  phone: z.string().trim().max(20).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
});

function idParam(value: string | string[] | undefined): number {
  const id = Number(Array.isArray(value) ? value[0] : value);
  if (!Number.isInteger(id) || id <= 0) throw notFound();
  return id;
}

export function driverRouter(config: Config, db: Db, loginLimiter: RequestHandler): Router {
  const router = Router();

  // The Android app runs on its own origin (https://localhost) and authenticates with a
  // bearer token (no cookies), so cross-origin calls are safe to allow here.
  router.use(cors({ origin: true, credentials: false, maxAge: 86400 }));

  router.post('/login', loginLimiter, async (req, res) => {
    const body = loginSchema.parse(req.body);
    const phone = normalizeMobile(body.phone);
    const wrong = new HttpError(401, 'Wrong phone number or PIN', 'wrong_credentials');
    if (!phone) {
      await burnTime(body.pin);
      throw wrong;
    }
    const driver = await db.first<{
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
         FROM drivers WHERE phone = ?1`,
      [phone],
    );
    if (!driver) {
      await burnTime(body.pin);
      throw wrong;
    }
    if (driver.lockedUntil && Date.parse(driver.lockedUntil) > Date.now()) {
      const minutes = Math.ceil((Date.parse(driver.lockedUntil) - Date.now()) / 60000);
      throw new HttpError(429, `Too many wrong PINs. Try again after ${minutes} minute(s).`, 'locked');
    }
    const ok = await verifySecret(body.pin, driver.pinHash);
    if (!ok) {
      const attempts = driver.failedLoginAttempts + 1;
      if (attempts >= MAX_FAILED_LOGINS) {
        await db.run('UPDATE drivers SET failed_login_attempts = 0, locked_until = ?2 WHERE id = ?1', [
          driver.id,
          new Date(Date.now() + LOCK_MINUTES * 60000).toISOString(),
        ]);
        throw new HttpError(429, `Too many wrong PINs. Try again after ${LOCK_MINUTES} minutes.`, 'locked');
      }
      await db.run('UPDATE drivers SET failed_login_attempts = ?2 WHERE id = ?1', [driver.id, attempts]);
      throw wrong;
    }
    if (!driver.isActive) throw forbidden('Your account is turned off. Please contact the owner.', 'driver_disabled');
    await db.run(
      `UPDATE drivers SET failed_login_attempts = 0, locked_until = NULL, last_login_at = ?2, last_seen_at = ?2
        WHERE id = ?1`,
      [driver.id, nowIso()],
    );
    res.json({
      token: signDriverToken(config, driver.id, driver.tokenVersion),
      driver: { id: driver.id, name: driver.name, phone: driver.phone },
    });
  });

  const auth = requireDriver(config, db);

  router.get('/me', auth, async (req, res) => {
    res.json({ driver: req.driver, serverTime: new Date().toISOString(), today: todayInZone(config.appTimezone) });
  });

  router.get('/catalog', auth, async (req, res) => {
    const catalog = await getCatalog(db, config, req.driver!.id);
    res.set('Cache-Control', 'no-cache');
    res.json({
      ...catalog,
      timezone: config.appTimezone,
      today: todayInZone(config.appTimezone),
      serverTime: new Date().toISOString(),
    });
  });

  /** Cheap check (one row) so a phone can tell whether its prices / discounts are still current. */
  router.get('/catalog/version', auth, async (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.json({ version: await catalogVersion(db, config) });
  });

  router.post('/sales', auth, async (req, res) => {
    const input = saleSchema.parse(req.body);
    const { sale, created, visit } = await createSale(db, config, req.driver!.id, input);
    res.status(created ? 201 : 200).json({ sale, created, visit, catalogVersion: await catalogVersion(db, config) });
  });

  /** A shop visited without a bill (closed, enough stock, …), with where the phone was. */
  router.post('/visits', auth, async (req, res) => {
    const input = noBillSchema.parse(req.body);
    const { visit, created } = await createNoBillVisit(db, config, req.driver!.id, input);
    res.status(created ? 201 : 200).json({ visit, created });
  });

  /**
   * A driver standing at a shop that has no saved location yet saves it. The owner checks it later on the
   * website; until then the shop's page shows it as "saved by a driver". A location the owner set cannot be
   * changed from the phone.
   */
  router.post('/stores/:id/location', auth, async (req, res) => {
    const id = idParam(req.params.id);
    const body = locationSchema.parse(req.body);
    if (body.accuracy !== null && body.accuracy !== undefined && body.accuracy > 100) {
      throw badRequest('The phone location is not exact enough yet. Wait a moment in the open and try again.', {
        accuracy: body.accuracy,
      });
    }
    const [updated] = await db.batch([
      {
        sql: `UPDATE stores SET lat = ?2, lng = ?3, location_status = 'driver', location_by_driver_id = ?4, location_at = ?5,
                                updated_at = ?5
               WHERE id = ?1 AND is_active = 1 AND lat IS NULL`,
        params: [id, body.lat, body.lng, req.driver!.id, nowIso()],
      },
      bumpCatalogStatement(),
    ]);
    const store = await db.first<{ id: number; lat: number | null; lng: number | null; locationStatus: string | null }>(
      `SELECT id, lat, lng, location_status AS "locationStatus" FROM stores WHERE id = ?1`,
      [id],
    );
    if (!store) throw notFound('Shop not found');
    if (updated.changes === 0) throw conflict('This shop already has a location.', { store });
    res.json({ store });
  });

  router.get('/sales', auth, async (req, res) => {
    const today = todayInZone(config.appTimezone);
    const date = parseDateParam(req.query.date, today);
    const rows = await db.all<SaleRow>(
      `${SALE_SELECT} WHERE s.driver_id = ?1 AND s.sale_date = ?2 ORDER BY s.sold_at DESC LIMIT 1000`,
      [req.driver!.id, date],
    );
    const sales = await attachItems(db, rows);
    const summary = await db.first<DaySummary>(
      `SELECT ${SUMMARY_COLUMNS} FROM sales WHERE driver_id = ?1 AND sale_date = ?2`,
      [req.driver!.id, date],
    );
    const settled = await db.first('SELECT 1 AS x FROM settlements WHERE driver_id = ?1 AND settle_date = ?2', [
      req.driver!.id,
      date,
    ]);
    // Visits without a bill that day (bills carry their own check in `sales`).
    const visits = await db.all<Visit>(
      `SELECT ${VISIT_COLUMNS} FROM visits v WHERE v.driver_id = ?1 AND v.visit_date = ?2 AND v.kind = 'no_bill'
        ORDER BY v.visited_at DESC LIMIT 1000`,
      [req.driver!.id, date],
    );
    res.json({
      date,
      today,
      summary,
      settled: Boolean(settled),
      sales,
      visits,
      cancelWindowMinutes: config.driverCancelWindowMinutes,
    });
  });

  /**
   * The driver's stock of a day (default today): carried over, given by the kitchen, sold, expired units
   * taken back at shops, given back to the kitchen, and what is left. Not tracked until the kitchen first
   * gives this driver stock.
   */
  router.get('/stock', auth, async (req, res) => {
    const today = todayInZone(config.appTimezone);
    const day = parseDateParam(req.query.date, today);
    if (day > today) throw badRequest('That day has not come yet');
    const stock = await computeStock(db, config, { from: day, to: day, kitchen: false, driverIds: [req.driver!.id] });
    const mine = stock.days[0].drivers[0];
    res.set('Cache-Control', 'no-cache');
    res.json({
      day,
      today,
      tracked: Boolean(mine),
      startDay: mine?.startDay ?? null,
      products: stock.products,
      lines: mine?.lines ?? [],
    });
  });

  router.post('/sales/:id/cancel', auth, async (req, res) => {
    if (config.driverCancelWindowMinutes === 0) {
      throw forbidden('Cancelling bills from the phone is turned off. Please call the owner.', 'cancel_disabled');
    }
    const sale = await cancelSaleByDriver(db, config, req.driver!.id, idParam(req.params.id));
    res.json({ sale });
  });

  router.post('/stores', auth, async (req, res) => {
    const body = newStoreSchema.parse(req.body);
    const area = await db.first<{ id: number }>('SELECT id FROM areas WHERE id = ?1 AND is_active = 1', [body.areaId]);
    if (!area) throw badRequest('Area not found');
    try {
      const [inserted] = await db.batch([
        {
          sql: `INSERT INTO stores (area_id, name, owner_name, phone, address, created_by_driver_id)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                RETURNING id, area_id AS "areaId", name, owner_name AS "ownerName", phone, address`,
          params: [body.areaId, body.name, body.ownerName || null, cleanPhone(body.phone), body.address || null, req.driver!.id],
        },
        bumpCatalogStatement(),
      ]);
      res.status(201).json({ store: inserted.rows[0], created: true });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // Same name already exists in this area: use that shop instead of creating a duplicate.
      const existing = await db.first<{ isActive: boolean } & Record<string, unknown>>(
        `SELECT id, area_id AS "areaId", name, owner_name AS "ownerName", phone, address, is_active AS "isActive"
           FROM stores WHERE area_id = ?1 AND lower(name) = lower(?2)`,
        [body.areaId, body.name],
      );
      if (!existing) throw err;
      const { isActive, ...store } = existing;
      if (!isActive) throw forbidden('This shop was removed by the owner. Please call the owner.', 'store_inactive');
      res.json({ store, created: false });
    }
  });

  // Unknown driver endpoints
  router.use((_req, _res) => {
    throw notFound();
  });

  return router;
}
