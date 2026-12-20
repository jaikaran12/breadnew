import { useMemo, useState } from 'react';
import { Confirm, KIND_CLASS, ProductBadge, TopBar } from '../components/ui';
import { vibrate } from '../device';
import { IconMinus, IconPlus } from '../icons';
import { entryItems, overStock, withPending } from '../logic';
import { actions, myPending, showToast, t, today, useAppState } from '../store';
import type { Kind } from '../types';

const NEEDS_DRIVER: Kind[] = ['assigned', 'taken_back'];

export function EntryScreen(props: { kind: Kind; driverId?: number }) {
  const s = useAppState();
  const { kind } = props;
  const [driverId, setDriverId] = useState<number | null>(props.driverId ?? null);
  const [qty, setQty] = useState<Record<number, number>>({});
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState(false);
  const day = today();
  const products = s.setup?.products ?? [];
  const driverNames = useMemo(() => new Map((s.setup?.drivers ?? []).map((d) => [d.id, d.name])), [s.setup]);
  const data = s.days[day] ? withPending(s.days[day], myPending(s), driverNames) : null;

  // Drivers to choose from: active ones, plus (to take stock back) anyone who still has stock today.
  const drivers = useMemo(() => {
    const list = (s.setup?.drivers ?? []).map((d) => ({ id: d.id, name: d.name, sub: d.vehicleNumber ?? '' }));
    if (kind === 'taken_back') {
      for (const d of data?.drivers ?? []) if (!list.some((x) => x.id === d.driverId)) list.push({ id: d.driverId, name: d.driverName, sub: '' });
    }
    return list;
  }, [s.setup, data, kind]);
  const driverName = drivers.find((d) => d.id === driverId)?.name ?? '';
  const needsDriver = NEEDS_DRIVER.includes(kind);
  const title = t(`kind_${kind}`);

  if (needsDriver && driverId === null) {
    return (
      <div className="screen">
        <TopBar title={title} subtitle={t('chooseDriver')} />
        <main className="content">
          <ul className="pick-list">
            {drivers.map((d) => {
              const has = data?.drivers.find((x) => x.driverId === d.id)?.lines.reduce((n, l) => n + l.closing, 0);
              return (
                <li key={d.id}>
                  <button className="pick" onClick={() => setDriverId(d.id)}>
                    <span className="pick-name">{d.name}</span>
                    <span className="pick-sub">
                      {d.sub}
                      {has !== undefined && ` · ${t('hasNow')}: ${has}`}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </main>
      </div>
    );
  }

  const items = entryItems(qty, products.map((p) => p.id));
  const total = items.reduce((n, i) => n + i.quantity, 0);
  const over = overStock(kind, items, data, driverId);
  const available = (productId: number): number | null => {
    if (!data) return null;
    if (kind === 'taken_back') return data.drivers.find((d) => d.driverId === driverId)?.lines.find((l) => l.productId === productId)?.closing ?? 0;
    if (kind === 'assigned' || kind === 'damaged') return data.kitchen.find((l) => l.productId === productId)?.closing ?? 0;
    return null;
  };
  const set = (productId: number, n: number) => {
    const clean = Math.max(0, Math.min(99999, Math.floor(n) || 0));
    setQty((q) => {
      const next = { ...q };
      if (clean === 0) delete next[productId];
      else next[productId] = clean;
      return next;
    });
  };

  const save = () => {
    setConfirm(false);
    const saved = actions.saveEntry({ kind, driverId: needsDriver ? driverId : null, items, note });
    if (!saved) return;
    showToast(s.online ? t('saved') : t('savedOffline'));
    actions.back();
  };

  return (
    <div className={`screen screen-with-bar ${KIND_CLASS[kind]}`}>
      <TopBar
        title={title}
        subtitle={needsDriver ? driverName : t(`kindHelp_${kind}`)}
        right={
          needsDriver && !props.driverId ? (
            <button className="chip chip-dark" onClick={() => setDriverId(null)}>
              {t('changeDriver')}
            </button>
          ) : undefined
        }
      />
      <main className="content content-tight">
        <div className="hint center">{t('enterQty')}</div>
        <ul className="product-list">
          {products.map((p) => {
            const n = qty[p.id] ?? 0;
            const have = available(p.id);
            return (
              <li key={p.id} className={`product ${n > 0 ? 'product-on' : ''}`}>
                <ProductBadge name={p.name} color={p.color} />
                <div className="product-info">
                  <div className="product-name">{p.name}</div>
                  <div className="product-meta">
                    {p.localName && <span>{p.localName}</span>}
                    {have !== null && (
                      <span className={`have ${n > have ? 'have-over' : ''}`}>
                        {kind === 'taken_back' ? t('driverHas', { n: have }) : t('inKitchen', { n: have })}
                      </span>
                    )}
                  </div>
                </div>
                <div className="stepper">
                  <button
                    className="step"
                    onClick={() => {
                      vibrate();
                      set(p.id, n - 1);
                    }}
                    disabled={n === 0}
                    aria-label={`${p.name} −1`}
                  >
                    <IconMinus size={26} />
                  </button>
                  <input
                    className="step-qty"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={n === 0 ? '' : String(n)}
                    placeholder="0"
                    onChange={(e) => set(p.id, Number(e.target.value.replace(/\D/g, '')))}
                    onFocus={(e) => e.target.select()}
                    aria-label={`${p.name} ${t('pcs')}`}
                  />
                  <button
                    className="step"
                    onClick={() => {
                      vibrate();
                      set(p.id, n + 1);
                    }}
                    aria-label={`${p.name} +1`}
                  >
                    <IconPlus size={26} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
        <label className="field">
          <span>{t('note')}</span>
          <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t('notePlaceholder')} />
        </label>
        {over.length > 0 && (
          <div className="alert alert-amber">
            {over
              .map((o) => `${products.find((p) => p.id === o.productId)?.name}: ${t(kind === 'taken_back' ? 'moreThanDriver' : 'moreThanKitchen', { n: o.available })}`)
              .join(' ')}
          </div>
        )}
      </main>

      <div className="bottombar">
        <div className="bar-total">
          <span className="bar-label">{t('total')}</span>
          <strong className="bar-amount" data-testid="entry-total">
            {total} {t('pcs')}
          </strong>
        </div>
        <button className="btn btn-brand btn-next" disabled={items.length === 0} onClick={() => setConfirm(true)}>
          {t('save')}
        </button>
      </div>

      <Confirm
        open={confirm}
        text={
          <>
            <strong>
              {title}
              {needsDriver ? ` — ${driverName}` : ''}
            </strong>
            <ul className="confirm-list">
              {items.map((i) => (
                <li key={i.productId}>
                  <span>{products.find((p) => p.id === i.productId)?.name}</span> <b>{i.quantity}</b>
                </li>
              ))}
            </ul>
            <p>{t('saveConfirm')}</p>
          </>
        }
        yes={t('save')}
        no={t('cancel')}
        onYes={save}
        onNo={() => setConfirm(false)}
      />
    </div>
  );
}
