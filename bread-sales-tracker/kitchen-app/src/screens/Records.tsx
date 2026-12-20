import { useEffect, useMemo, useState } from 'react';
import { Confirm, KIND_CLASS, TopBar } from '../components/ui';
import { DriverCard, KitchenStock } from '../components/Stock';
import { addDays, dateText, timeText } from '../dates';
import { IconBack, IconLock, IconNext } from '../icons';
import { withPending } from '../logic';
import { actions, myPending, t, timezone, today, useAppState } from '../store';
import type { Entry, PendingEntry, Product } from '../types';

/** Any day's stock and entries ("see records"). Read only: only the owner can change entries. */
export function RecordsScreen(props: { date: string }) {
  const s = useAppState();
  const [date, setDate] = useState(props.date);
  const todayDate = today();
  useEffect(() => {
    void actions.loadDay(date).catch(() => undefined);
  }, [date]);
  const driverNames = useMemo(() => new Map((s.setup?.drivers ?? []).map((d) => [d.id, d.name])), [s.setup]);
  const pending = myPending(s).filter((p) => p.day === date);
  const raw = s.days[date];
  const data = raw ? withPending(raw, pending, driverNames) : null;
  const products = data?.products ?? s.setup?.products ?? [];

  return (
    <div className="screen">
      <TopBar title={t('records')} subtitle={date === todayDate ? t('today') : dateText(date, s.lang)} />
      <div className="date-nav">
        <button className="icon-btn-light" onClick={() => setDate(addDays(date, -1))} aria-label={t('previousDay')}>
          <IconBack />
        </button>
        <input type="date" value={date} max={todayDate} onChange={(e) => e.target.value && e.target.value <= todayDate && setDate(e.target.value)} />
        <button className="icon-btn-light" onClick={() => setDate(addDays(date, 1))} disabled={date >= todayDate} aria-label={t('nextDay')}>
          <IconNext />
        </button>
      </div>
      <main className="content">
        {!data && s.loadingDay === date && <div className="empty">{t('refreshing')}</div>}
        {data && (
          <>
            <h2>{t('stockOn')}</h2>
            <KitchenStock lines={data.kitchen} products={products} />
            {pending.length > 0 && <PendingList entries={pending} products={products} />}
            <h2>{t('entries')}</h2>
            {data.entries.length === 0 && pending.length === 0 && <div className="empty">{t('noEntries')}</div>}
            <ul className="entry-list">
              {data.entries.map((e) => (
                <EntryRow key={e.id} entry={e} />
              ))}
            </ul>
            {data.drivers.length > 0 && <h2>{t('driversStock')}</h2>}
            {data.drivers.map((d) => (
              <DriverCard key={d.driverId} driver={d} products={products} />
            ))}
            <p className="hint center">
              <IconLock /> {t('onlyOwnerChanges')}
            </p>
          </>
        )}
      </main>
    </div>
  );
}

function EntryRow({ entry: e }: { entry: Entry }) {
  return (
    <li className={`entry ${KIND_CLASS[e.kind]}`}>
      <div className="entry-main">
        <span className="entry-kind">{t(`kind_${e.kind}`)}</span>
        <span className="entry-what">
          {e.productName} <b>{e.quantity > 0 && e.kind === 'adjust' ? `+${e.quantity}` : e.quantity}</b>
        </span>
      </div>
      <div className="entry-sub">
        {timeText(e.enteredAt, timezone())}
        {e.driverName && ` · ${e.driverName}`}
        {e.enteredBy && ` · ${e.enteredByRole === 'owner' ? t('byOwner') : e.enteredBy}`}
        {e.note && ` · “${e.note}”`}
      </div>
      {e.originalQuantity !== null && <div className="entry-changed">{t('changedByOwner', { n: e.originalQuantity })}</div>}
    </li>
  );
}

/** Entries still on the phone: waiting for internet, or refused by the server (can be tried again or removed). */
export function PendingList(props: { entries: PendingEntry[]; products: Product[] }) {
  const [remove, setRemove] = useState<string | null>(null);
  const name = (id: number) => props.products.find((p) => p.id === id)?.name ?? `#${id}`;
  return (
    <section className="pending">
      <h3>{t('notSent')}</h3>
      <ul className="entry-list">
        {props.entries.map((p) => (
          <li key={p.batchId} className={`entry entry-pending ${KIND_CLASS[p.kind]}`}>
            <div className="entry-main">
              <span className="entry-kind">{t(`kind_${p.kind}`)}</span>
              <span className="entry-what">{p.items.map((i) => `${name(i.productId)} ${i.quantity}`).join(', ')}</span>
            </div>
            <div className="entry-sub">
              {timeText(p.enteredAt, timezone())}
              {p.note && ` · “${p.note}”`}
            </div>
            {p.rejected && (
              <>
                <div className="entry-error">{t('refused', { error: p.lastError ?? '' })}</div>
                <div className="entry-actions">
                  <button className="btn btn-small btn-light" onClick={() => actions.retry(p.batchId)}>
                    {t('tryAgain')}
                  </button>
                  <button className="btn btn-small btn-light" onClick={() => setRemove(p.batchId)}>
                    {t('remove')}
                  </button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
      <Confirm
        open={remove !== null}
        text={t('removeConfirm')}
        danger
        yes={t('remove')}
        no={t('cancel')}
        onYes={() => {
          if (remove) actions.removePending(remove);
          setRemove(null);
        }}
        onNo={() => setRemove(null)}
      />
    </section>
  );
}
