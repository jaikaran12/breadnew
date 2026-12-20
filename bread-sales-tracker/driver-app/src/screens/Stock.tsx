import { useEffect } from 'react';
import { ProductBadge, TopBar } from '../components/ui';
import { IconRefresh } from '../icons';
import { actions, stockLeft, t, timezone, useAppState } from '../store';

/** The driver's stock today: carried over, given by the kitchen, sold, expired pieces taken back, and left. */
export function StockScreen() {
  const s = useAppState();
  useEffect(() => {
    void actions.loadStock();
  }, []);
  const stock = s.stock;
  const now = stockLeft(s);
  const products = new Map((stock?.products ?? []).map((p) => [p.id, p]));
  const lines = (stock?.lines ?? []).filter((l) => Object.entries(l).some(([k, v]) => k !== 'productId' && v !== 0) || (now?.left.get(l.productId) ?? 0) !== 0);
  const at = stock ? new Date(stock.fetchedAt).toLocaleTimeString('en-IN', { timeZone: timezone(), hour: 'numeric', minute: '2-digit' }) : '';
  const old = stock && (!s.online || Date.now() - stock.fetchedAt > 10 * 60 * 1000);

  return (
    <div className="screen">
      <TopBar
        title={t('myStock')}
        right={
          <button className="icon-btn" onClick={() => void actions.loadStock()} aria-label={t('refresh')}>
            <IconRefresh size={24} />
          </button>
        }
      />
      <main className="content">
        {!stock?.tracked && <div className="empty">{t('stockNotTracked')}</div>}
        {stock?.tracked && (
          <>
            <table className="stock-table" data-testid="stock-table">
              <thead>
                <tr>
                  <th />
                  <th>{t('stockStart')}</th>
                  <th>{t('stockGiven')}</th>
                  <th>{t('stockSold')}</th>
                  <th>{t('stockReturns')}</th>
                  <th>{t('stockBack')}</th>
                  <th>{t('stockLeft')}</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => {
                  const p = products.get(l.productId);
                  const left = now?.left.get(l.productId) ?? l.closing;
                  return (
                    <tr key={l.productId}>
                      <th>
                        <span className="stock-product">
                          {p && <ProductBadge name={p.name} color={p.color} />}
                          <span>{p?.name ?? `#${l.productId}`}</span>
                        </span>
                        {l.adjusted !== 0 && <small className="stock-adjust">{t('stockCorrection', { n: l.adjusted > 0 ? `+${l.adjusted}` : l.adjusted })}</small>}
                      </th>
                      <td>{l.opening}</td>
                      <td>{l.given}</td>
                      <td>{l.sold}</td>
                      <td>{l.returned}</td>
                      <td>{l.takenBack}</td>
                      <td className={`stock-left ${left < 0 ? 'stock-neg' : ''}`}>{left}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {now && now.pendingBills > 0 && <p className="hint">{t('stockPendingNote', { n: now.pendingBills })}</p>}
            {old && <p className="hint">{t('stockOldNote', { time: at })}</p>}
            <p className="hint">{t('stockHelp')}</p>
          </>
        )}
      </main>
    </div>
  );
}
