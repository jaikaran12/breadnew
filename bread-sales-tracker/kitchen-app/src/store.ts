import { useSyncExternalStore } from 'react';
import { api, ApiError, isTemporaryFailure, NetworkError, setToken } from './api';
import { dateIn } from './dates';
import { translate, type MessageKey } from './i18n';
import { load, save } from './storage';
import type { Auth, DayData, Kind, Lang, PendingEntry, Screen, Setup } from './types';
import { uuid } from './uuid';

export const APP_VERSION: string = (import.meta.env.VITE_APP_VERSION as string | undefined) ?? '1.0.0';
const DEFAULT_TZ = 'Asia/Kolkata';
const DAYS_KEPT = 6;

export interface State {
  lang: Lang;
  auth: Auth | null;
  authMessage: MessageKey | null;
  setup: Setup | null;
  /** Stock and entries of the days looked at (today is kept for use without internet). */
  days: Record<string, DayData>;
  loadingDay: string | null;
  outbox: PendingEntry[];
  online: boolean;
  syncing: boolean;
  stack: Screen[];
  toast: { text: string; kind: 'ok' | 'error' } | null;
  updateReady: boolean;
}

const PERSISTED: Array<keyof State> = ['lang', 'auth', 'setup', 'days', 'outbox'];

let state: State = {
  lang: load<Lang>('lang', 'hi'),
  auth: load<Auth | null>('auth', null),
  authMessage: null,
  setup: load<Setup | null>('setup', null),
  days: load<Record<string, DayData>>('days', {}),
  loadingDay: null,
  outbox: load<PendingEntry[]>('outbox', []),
  online: typeof navigator === 'undefined' ? true : navigator.onLine !== false,
  syncing: false,
  stack: [{ name: 'home' }],
  toast: null,
  updateReady: false,
};

const listeners = new Set<() => void>();

function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  for (const key of Object.keys(p) as Array<keyof State>) if (PERSISTED.includes(key)) save(key, state[key]);
  listeners.forEach((l) => l());
}

export function getState(): State {
  return state;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAppState(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

export function t(key: MessageKey, params?: Record<string, string | number>): string {
  return translate(state.lang, key, params);
}

export function timezone(): string {
  return state.setup?.timezone || DEFAULT_TZ;
}

export function today(): string {
  return dateIn(timezone());
}

export function errorText(err: unknown): string {
  if (err instanceof NetworkError) return t('errNoInternet');
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'wrong_credentials':
        return t('errWrongPin');
      case 'locked':
        return state.lang === 'en' ? err.message : t('errLocked');
      case 'chef_disabled':
        return t('errDisabled');
      case 'unauthorized':
        return t('errLoginAgain');
      default:
        return err.message || t('errGeneric');
    }
  }
  return t('errGeneric');
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function showToast(text: string, kind: 'ok' | 'error' = 'ok') {
  clearTimeout(toastTimer);
  setState({ toast: { text, kind } });
  toastTimer = setTimeout(() => setState({ toast: null }), kind === 'error' ? 4000 : 2500);
}

function handleUnauthorized(code?: string) {
  setState({ auth: null, authMessage: code === 'chef_disabled' ? 'errDisabled' : 'errLoginAgain', stack: [{ name: 'home' }] });
  setToken(null);
}

function noteError(err: unknown) {
  if (err instanceof NetworkError) setState({ online: false });
  if (err instanceof ApiError && err.status === 401) handleUnauthorized(err.code);
}

/** Pending entries of the logged-in chef. */
export function myPending(s: State): PendingEntry[] {
  return s.outbox.filter((o) => o.chefId === s.auth?.chef.id);
}

// ---------- loading ----------

let setupPromise: Promise<void> | null = null;
function refreshSetup(): Promise<void> {
  if (!state.auth) return Promise.resolve();
  setupPromise ??= api
    .setup()
    .then((setup) => setState({ setup, online: true }))
    .catch((err) => {
      noteError(err);
      throw err;
    })
    .finally(() => {
      setupPromise = null;
    });
  return setupPromise;
}

function keepDays(days: Record<string, DayData>, mustKeep: string): Record<string, DayData> {
  const list = Object.values(days).sort((a, b) => b.fetchedAt - a.fetchedAt);
  const out: Record<string, DayData> = {};
  for (const d of list) if (d.day === mustKeep || d.day === today() || Object.keys(out).length < DAYS_KEPT) out[d.day] = d;
  return out;
}

const dayPromises = new Map<string, Promise<void>>();
function loadDay(date: string): Promise<void> {
  if (!state.auth) return Promise.resolve();
  const running = dayPromises.get(date);
  if (running) return running;
  setState({ loadingDay: date });
  const p = api
    .day(date)
    .then((d) => setState((s) => ({ days: keepDays({ ...s.days, [date]: { ...d, fetchedAt: Date.now() } }, date), online: true })))
    .catch((err) => {
      noteError(err);
      throw err;
    })
    .finally(() => {
      dayPromises.delete(date);
      if (state.loadingDay === date) setState({ loadingDay: null });
    });
  dayPromises.set(date, p);
  return p;
}

// ---------- sending entries ----------

let syncPromise: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 5000;

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void syncNow(), retryDelay);
  retryDelay = Math.min(retryDelay * 2, 2 * 60 * 1000);
}

/** Sends entries saved on the phone, oldest first. Safe to call any time (the server saves each once). */
export function syncNow(): Promise<void> {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    const auth = state.auth;
    if (!auth) return;
    const queue = myPending(state).filter((o) => !o.rejected);
    if (queue.length === 0) return;
    setState({ syncing: true });
    let mustRetry = false;
    const touched = new Set<string>();
    for (const entry of queue) {
      try {
        const res = await api.addEntries({
          batchId: entry.batchId,
          kind: entry.kind,
          driverId: entry.driverId,
          items: entry.items,
          ...(entry.note ? { note: entry.note } : {}),
          enteredAt: entry.enteredAt,
        });
        touched.add(res.entries[0]?.day ?? entry.day);
        setState((s) => ({ outbox: s.outbox.filter((o) => o.batchId !== entry.batchId), online: true }));
      } catch (err) {
        noteError(err);
        if (err instanceof ApiError && err.status === 401) break;
        const temporary = isTemporaryFailure(err);
        setState((s) => ({
          outbox: s.outbox.map((o) =>
            o.batchId === entry.batchId ? { ...o, attempts: o.attempts + 1, lastError: errorText(err), rejected: !temporary } : o,
          ),
        }));
        if (temporary) {
          mustRetry = true;
          break;
        }
      }
    }
    setState({ syncing: false });
    if (mustRetry) scheduleRetry();
    else retryDelay = 5000;
    for (const day of touched) void loadDay(day).catch(() => undefined);
  })().finally(() => {
    syncPromise = null;
  });
  return syncPromise;
}

/** Refresh what may be out of date (on start, when the app comes back, when internet returns). */
export function wakeUp() {
  if (!state.auth) return;
  void refreshSetup().catch(() => undefined);
  void syncNow();
  void loadDay(today()).catch(() => undefined);
}

// ---------- actions ----------

export const actions = {
  setLang(lang: Lang) {
    setState({ lang });
  },

  async login(phone: string, pin: string): Promise<void> {
    setToken(null);
    const res = await api.login(phone, pin);
    const sameChef = state.auth?.chef.id === res.chef.id || state.setup?.chef.id === res.chef.id;
    setState({ auth: res, authMessage: null, online: true, stack: [{ name: 'home' }], ...(sameChef ? {} : { days: {} }) });
    setToken(res.token);
    await refreshSetup().catch(() => undefined);
    void syncNow();
    void loadDay(today()).catch(() => undefined);
  },

  logout() {
    setState({ auth: null, authMessage: null, days: {}, stack: [{ name: 'home' }] });
    setToken(null);
  },

  refreshSetup,
  loadDay,
  syncNow,

  go(screen: Screen) {
    setState((s) => ({ stack: [...s.stack, screen] }));
  },
  back() {
    setState((s) => (s.stack.length > 1 ? { stack: s.stack.slice(0, -1) } : {}));
  },
  reset(...screens: Screen[]) {
    setState({ stack: screens.length ? screens : [{ name: 'home' }] });
  },
  updateReady() {
    setState({ updateReady: true });
  },

  /** Saves an entry on the phone first (never lost), then sends it. */
  saveEntry(input: { kind: Kind; driverId: number | null; items: Array<{ productId: number; quantity: number }>; note?: string }): PendingEntry | null {
    const auth = state.auth;
    if (!auth || input.items.length === 0) return null;
    const now = new Date();
    const entry: PendingEntry = {
      batchId: uuid(),
      chefId: auth.chef.id,
      kind: input.kind,
      driverId: input.driverId,
      items: input.items,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      enteredAt: now.toISOString(),
      day: dateIn(timezone(), now),
      attempts: 0,
    };
    setState((s) => ({ outbox: [...s.outbox, entry] }));
    retryDelay = 5000;
    void syncNow();
    return entry;
  },

  retry(batchId: string) {
    setState((s) => ({ outbox: s.outbox.map((o) => (o.batchId === batchId ? { ...o, rejected: false, lastError: undefined } : o)) }));
    retryDelay = 5000;
    void syncNow();
  },

  /** Removes an entry that was never saved on the server (e.g. refused). */
  removePending(batchId: string) {
    setState((s) => ({ outbox: s.outbox.filter((o) => o.batchId !== batchId) }));
  },

  setOnline(online: boolean) {
    if (online !== state.online) setState({ online });
    if (online) {
      retryDelay = 5000;
      wakeUp();
    }
  },
};

// ---------- new app versions ----------

let reloadPage = () => window.location.reload();
const RELOAD_KEY = 'bk-update-reload-at';

/** Switches to a downloaded new version only on the home screen (entries waiting are kept on the phone). */
function applyUpdateIfSafe() {
  if (!state.updateReady) return;
  const top = state.stack[state.stack.length - 1];
  if (state.auth && top?.name !== 'home') return;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // fine to reload once
  }
  state = { ...state, updateReady: false };
  reloadPage();
}

let started = false;
export function startApp() {
  if (started) return;
  started = true;
  setToken(state.auth?.token ?? null);
  window.addEventListener('online', () => actions.setOnline(true));
  window.addEventListener('offline', () => setState({ online: false }));
  let lastUpdateCheck = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    wakeUp();
    if (Date.now() - lastUpdateCheck > 15 * 60 * 1000) {
      lastUpdateCheck = Date.now();
      navigator.serviceWorker?.controller?.postMessage({ type: 'check-update' });
    }
  });
  listeners.add(applyUpdateIfSafe);
  applyUpdateIfSafe();
  // Keep sending waiting entries, and keep today's numbers fresh (drivers keep billing) while the app is open.
  setInterval(() => {
    if (state.auth && myPending(state).some((o) => !o.rejected)) void syncNow();
  }, 60 * 1000);
  setInterval(() => {
    if (state.auth && document.visibilityState === 'visible') void loadDay(today()).catch(() => undefined);
  }, 2 * 60 * 1000);
  wakeUp();
}

/** Only for tests. */
export function __setStateForTests(patch: Partial<State>) {
  setState(patch);
}

/** Only for tests. */
export function __testHooks(options: { reload?: () => void }) {
  if (options.reload) reloadPage = options.reload;
  return { applyUpdateIfSafe };
}
