import { Router } from 'express';
import { z } from 'zod';
import { isUniqueViolation, nowIso, type Db } from '../../db.js';
import { conflict, notFound } from '../../errors.js';
import { hashSecret } from '../../auth.js';
import { normalizeMobile } from '../../util/phone.js';
import { idParam } from './helpers.js';

const pinSchema = z.string().trim().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits');
const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const phone = normalizeMobile(v);
    if (!phone) {
      ctx.addIssue({ code: 'custom', message: 'Enter a 10 digit mobile number' });
      return z.NEVER;
    }
    return phone;
  });

const createSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  phone: phoneSchema,
  pin: pinSchema,
});

const updateSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80).optional(),
  phone: phoneSchema.optional(),
  isActive: z.boolean().optional(),
});

const chefColumns = (nowParam: string) => `c.id, c.name, c.phone, c.is_active AS "isActive", c.last_login_at AS "lastLoginAt",
  c.last_seen_at AS "lastSeenAt", c.created_at AS "createdAt",
  (c.locked_until IS NOT NULL AND c.locked_until > ${nowParam}) AS "isLocked"`;

/** Kitchen staff who use the kitchen app (mobile number + PIN), managed by the owner like drivers. */
export function chefsRouter(db: Db): Router {
  const router = Router();
  const getChef = (id: number) => db.first(`SELECT ${chefColumns('?2')} FROM chefs c WHERE c.id = ?1`, [id, nowIso()]);

  router.get('/', async (_req, res) => {
    const chefs = await db.all(
      `SELECT ${chefColumns('?1')} FROM chefs c ORDER BY c.is_active DESC, lower(c.name)`,
      [nowIso()],
    );
    res.json({ chefs });
  });

  router.post('/', async (req, res) => {
    const body = createSchema.parse(req.body);
    try {
      const created = await db.first<{ id: number }>(
        `INSERT INTO chefs (name, phone, pin_hash) VALUES (?1, ?2, ?3) RETURNING id`,
        [body.name, body.phone, await hashSecret(body.pin)],
      );
      res.status(201).json({ chef: await getChef(created!.id) });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Someone in the kitchen already has this phone number');
      throw err;
    }
  });

  router.put('/:id', async (req, res) => {
    const id = idParam(req.params.id);
    const body = updateSchema.parse(req.body);
    try {
      const updated = await db.first<{ id: number }>(
        `UPDATE chefs SET
            name = coalesce(?2, name),
            phone = coalesce(?3, phone),
            is_active = coalesce(?4, is_active),
            -- Turning someone off logs their phone out immediately.
            token_version = CASE WHEN ?4 = 0 AND is_active = 1 THEN token_version + 1 ELSE token_version END,
            updated_at = ?5
          WHERE id = ?1 RETURNING id`,
        [id, body.name ?? null, body.phone ?? null, body.isActive ?? null, nowIso()],
      );
      if (!updated) throw notFound('Not found');
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('Someone in the kitchen already has this phone number');
      throw err;
    }
    res.json({ chef: await getChef(id) });
  });

  /** Sets a new PIN; the kitchen phone must log in again. */
  router.post('/:id/pin', async (req, res) => {
    const id = idParam(req.params.id);
    const { pin } = z.object({ pin: pinSchema }).parse(req.body);
    const updated = await db.first(
      `UPDATE chefs SET pin_hash = ?2, token_version = token_version + 1, failed_login_attempts = 0,
              locked_until = NULL, updated_at = ?3
        WHERE id = ?1 RETURNING id`,
      [id, await hashSecret(pin), nowIso()],
    );
    if (!updated) throw notFound('Not found');
    res.json({ ok: true });
  });

  router.post('/:id/unlock', async (req, res) => {
    const id = idParam(req.params.id);
    const updated = await db.first('UPDATE chefs SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?1 RETURNING id', [id]);
    if (!updated) throw notFound('Not found');
    res.json({ ok: true });
  });

  router.post('/:id/logout', async (req, res) => {
    const id = idParam(req.params.id);
    const updated = await db.first('UPDATE chefs SET token_version = token_version + 1 WHERE id = ?1 RETURNING id', [id]);
    if (!updated) throw notFound('Not found');
    res.json({ ok: true });
  });

  return router;
}
