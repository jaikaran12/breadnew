import { useMemo, useState, type ReactElement } from 'react';
import { Confirm, KIND_CLASS, Modal } from '../components/ui';
import { KitchenStock } from '../components/Stock';
import { timeText } from '../dates';
import { IconAlert, IconBox, IconCalendar, IconClock, IconGive, IconLogout, IconOven, IconRefresh, IconTakeBack, IconTrash, IconTruck, IconWifiOff } from '../icons';
import { LANGS } from '../i18n';
import { withPending } from '../logic';
import { actions, APP_VERSION, errorText, myPending, showToast, t, timezone, today, useAppState } from '../store';
import type { Kind } from '../types';
import { PendingList } from './Records';

const ACTIONS: Array<{ kind: Kind; icon: ReactElement }> = [
  { kind: 'assigned', icon: <IconGive size={30} /> },
  { kind: 'taken_back', icon: <IconTakeBack size={30} /> },
  { kind: 'damaged', icon: <IconTrash size={30} /> },
  { kind: 'repackaged', icon: <IconBox size={30} /> },
];

export function HomeScreen() {
  const s = useAppState();
  const [menu, setMenu] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [showPending, setShowPending] = useState(false);
  const day = today();
  const pending = myPending(s);
  const waiting = pending.filter((p) => !p.rejected).length;
  const refused = pending.length - waiting;
  const driverNames = useMemo(() => new Map((s.setup?.drivers ?? []).map((d) => [d.id, d.name])), [s.setup]);
  const data = s.days[day] ? withPending(s.days[day], pending, driverNames) : null;
  const products = data?.products ?? s.setup?.products ?? [];

  const refresh = async () => {
    try {
      await Promise.all([actions.refreshSetup(), actions.loadDay(day)]);
    } catch (err) {
      showToast(errorText(err), 'error');
    }
    void actions.syncNow();
  };

  const nothingYet = data && data.entries.length === 0 && pending.length === 0;
  return (
    <div className="screen">
      <header className="topbar topbar-home">
        <div className="topbar-title">
          <div className="topbar-main">{s.setup?.businessName ?? t('appName')}</div>
          <div className="topbar-sub">
            {t('appName')} · {t('hello', { name: s.auth?.chef.name ?? '' })}
          </div>
        </div>
        <div className="topbar-right">
          <button className="chip chip-dark" onClick={() => actions.setLang(s.lang === 'hi' ? 'en' : 'hi')}>
            {LANGS.find((l) => l.code !== s.lang)?.label}
          </button>
          <button className="icon-btn" onClick={() => setMenu(true)} aria-label="Menu">
            <span className="dots">⋮</span>
          </button>
        </div>
      </header>

      <main className="content">
        {!s.online && (
          <div className="alert alert-amber">
            <IconWifiOff /> {t('offline')}
          </div>
        )}
        {!s.setup && (
          <div className="alert alert-red">
            {t('errNeedSetup')}
            <button className="btn btn-small btn-light" onClick={refresh}>
              {t('refresh')}
            </button>
          </div>
        )}
        {waiting > 0 && (
          <div className="sync-card sync-wait">
            <IconClock size={26} />
            <div className="sync-text">
              <strong>{t('pendingN', { n: waiting })}</strong>
              <span>{t('willSendAuto')}</span>
            </div>
            <button className="btn btn-small btn-amber" onClick={() => void actions.syncNow()} disabled={s.syncing}>
              {s.syncing ? t('sending') : t('sendNow')}
            </button>
          </div>
        )}
        {refused > 0 && (
          <button className="sync-card sync-bad" onClick={() => setShowPending(true)}>
            <IconAlert /> <span>{t('rejectedN', { n: refused })}</span>
          </button>
        )}

        <button className="big-action" onClick={() => actions.go({ name: 'entry', kind: 'produced' })} disabled={!s.setup}>
          <span className="big-icon">
            <IconOven size={40} />
          </span>
          <span className="big-label">
            {t('kind_produced')}
            <small>{t('kindHelp_produced')}</small>
          </span>
        </button>
        <div className="action-grid">
          {ACTIONS.map((a) => (
            <button key={a.kind} className={`action-tile ${KIND_CLASS[a.kind]}`} onClick={() => actions.go({ name: 'entry', kind: a.kind })} disabled={!s.setup}>
              {a.icon}
              <span>{t(`kind_${a.kind}`)}</span>
            </button>
          ))}
        </div>

        <div className="section-head">
          <h2>{t('stockNow')}</h2>
          <button className="link-btn" onClick={refresh} disabled={s.loadingDay === day}>
            <IconRefresh size={18} /> {s.loadingDay === day ? t('refreshing') : t('refresh')}
          </button>
        </div>
        {data && <div className="hint">{t('updatedAt', { time: timeText(new Date(data.fetchedAt).toISOString(), timezone()) })}</div>}
        {nothingYet && <div className="empty">{t('nothingYet')}</div>}
        {data && <KitchenStock lines={data.kitchen} products={products} />}

        <div className="two-buttons">
          <button className="btn btn-light btn-block" onClick={() => actions.go({ name: 'drivers' })}>
            <IconTruck /> {t('driversStock')}
          </button>
          <button className="btn btn-light btn-block" onClick={() => actions.go({ name: 'records', date: day })}>
            <IconCalendar /> {t('records')}
          </button>
        </div>
        <p className="hint center">{t('onlyOwnerChanges')}</p>
      </main>

      <Modal open={showPending} onClose={() => setShowPending(false)} sheet label={t('notSent')}>
        <PendingList entries={pending} products={products} />
      </Modal>

      <Modal open={menu} onClose={() => setMenu(false)} sheet label="Menu">
        <div className="menu">
          <div className="menu-who">
            <strong>{s.auth?.chef.name}</strong>
            <span>{s.auth?.chef.phone}</span>
          </div>
          <div className="menu-langs">
            {LANGS.map((l) => (
              <button key={l.code} className={`chip ${s.lang === l.code ? 'chip-on' : ''}`} onClick={() => actions.setLang(l.code)}>
                {l.label}
              </button>
            ))}
          </div>
          <button
            className="btn btn-light btn-block"
            onClick={() => {
              setMenu(false);
              setConfirmLogout(true);
            }}
          >
            <IconLogout /> {t('logout')}
          </button>
          <div className="version">
            {t('version')} {APP_VERSION}
          </div>
        </div>
      </Modal>
      <Confirm
        open={confirmLogout}
        text={pending.length > 0 ? `${t('logoutConfirm')} ${t('logoutPending', { n: pending.length })}` : t('logoutConfirm')}
        yes={t('logout')}
        no={t('cancel')}
        danger
        onYes={() => {
          setConfirmLogout(false);
          actions.logout();
        }}
        onNo={() => setConfirmLogout(false)}
      />
    </div>
  );
}
