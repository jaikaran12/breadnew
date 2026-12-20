import { useEffect, useMemo } from 'react';
import { TopBar } from '../components/ui';
import { DriverCard } from '../components/Stock';
import { IconGive, IconRefresh, IconTakeBack } from '../icons';
import { withPending } from '../logic';
import { actions, myPending, t, today, useAppState } from '../store';

/** Every driver's stock today: what they started with, were given, sold, took back from shops, and have now. */
export function DriversScreen() {
  const s = useAppState();
  const day = today();
  useEffect(() => {
    void actions.loadDay(day).catch(() => undefined);
  }, [day]);
  const driverNames = useMemo(() => new Map((s.setup?.drivers ?? []).map((d) => [d.id, d.name])), [s.setup]);
  const data = s.days[day] ? withPending(s.days[day], myPending(s), driverNames) : null;
  const products = data?.products ?? s.setup?.products ?? [];
  return (
    <div className="screen">
      <TopBar
        title={t('driversStock')}
        subtitle={t('today')}
        right={
          <button className="icon-btn" onClick={() => void actions.loadDay(day).catch(() => undefined)} aria-label={t('refresh')}>
            <IconRefresh size={24} />
          </button>
        }
      />
      <main className="content">
        {data && data.drivers.length === 0 && <div className="empty">{t('noDrivers')}</div>}
        {data?.drivers.map((d) => (
          <DriverCard
            key={d.driverId}
            driver={d}
            products={products}
            actions={
              <div className="driver-actions">
                {d.isActive && (
                  <button className="btn btn-small btn-light" onClick={() => actions.go({ name: 'entry', kind: 'assigned', driverId: d.driverId })}>
                    <IconGive size={18} /> {t('give')}
                  </button>
                )}
                <button className="btn btn-small btn-light" onClick={() => actions.go({ name: 'entry', kind: 'taken_back', driverId: d.driverId })}>
                  <IconTakeBack size={18} /> {t('takeBack')}
                </button>
              </div>
            }
          />
        ))}
      </main>
    </div>
  );
}
