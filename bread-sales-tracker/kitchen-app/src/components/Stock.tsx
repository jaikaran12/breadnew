import type { ReactNode } from 'react';
import { ProductBadge, Qty } from './ui';
import { t } from '../store';
import type { DriverStock, KitchenLine, Product } from '../types';

function productOf(products: Product[], id: number): Product {
  return products.find((p) => p.id === id) ?? { id, name: `#${id}`, localName: null, color: '#a8a29e' };
}

/** "Carried over 20 · Made 100 · …", only the parts that are not 0. */
function parts(items: Array<[string, number, string?]>) {
  const shown = items.filter(([, n]) => n !== 0);
  if (shown.length === 0) return null;
  return (
    <div className="stock-parts">
      {shown.map(([label, n, cls]) => (
        <span key={label} className={cls}>
          {label} <b>{n}</b>
        </span>
      ))}
    </div>
  );
}

/** The kitchen's stock, one card per bread: what is in stock and how the day got there. */
export function KitchenStock(props: { lines: KitchenLine[]; products: Product[] }) {
  return (
    <ul className="stock-list" data-testid="kitchen-stock">
      {props.lines.map((l) => {
        const p = productOf(props.products, l.productId);
        return (
          <li key={l.productId} className="stock-card">
            <ProductBadge name={p.name} color={p.color} />
            <div className="stock-info">
              <div className="stock-name">
                {p.name} {p.localName && <small>{p.localName}</small>}
              </div>
              {parts([
                [t('carryOver'), l.opening],
                [t('made'), l.produced, 'p-plus'],
                [t('back'), l.takenBack, 'p-plus'],
                [t('given'), l.assigned, 'p-minus'],
                [t('damaged'), l.damaged, 'p-minus'],
                [t('correction'), l.adjusted],
                [t('repacked'), l.repackaged, 'p-info'],
              ])}
            </div>
            <div className="stock-now">
              <Qty n={l.closing} big />
              <span>{t('inStock')}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** One driver's stock: per bread, start of day, given, sold, shop returns, taken back, and what is left. */
export function DriverCard(props: { driver: DriverStock; products: Product[]; actions?: ReactNode }) {
  const lines = props.driver.lines.filter((l) => Object.entries(l).some(([k, v]) => k !== 'productId' && v !== 0));
  const total = lines.reduce((n, l) => n + l.closing, 0);
  return (
    <section className="driver-card" data-testid="driver-card">
      <div className="driver-head">
        <div>
          <div className="driver-name">
            {props.driver.driverName} {!props.driver.isActive && <small>({t('turnedOff')})</small>}
          </div>
          <div className="driver-sub">
            {t('hasNow')}: <Qty n={total} /> {t('pcs')}
          </div>
        </div>
        {props.actions}
      </div>
      {lines.length > 0 && (
        <table className="driver-table">
          <thead>
            <tr>
              <th />
              <th>{t('startOfDay')}</th>
              <th>{t('given')}</th>
              <th>{t('sold')}</th>
              <th>{t('returns')}</th>
              <th>{t('back')}</th>
              <th>{t('hasNow')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const p = productOf(props.products, l.productId);
              return (
                <tr key={l.productId}>
                  <th>{p.name}</th>
                  <td>{l.opening}</td>
                  <td>{l.given}</td>
                  <td>{l.sold}</td>
                  <td>{l.returned}</td>
                  <td>{l.takenBack}</td>
                  <td className="driver-now">
                    <Qty n={l.closing + 0} />
                    {l.adjusted !== 0 && <small> ({t('correction')} {l.adjusted > 0 ? '+' : ''}{l.adjusted})</small>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
