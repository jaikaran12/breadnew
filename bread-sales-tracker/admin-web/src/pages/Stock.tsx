import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Badge, Card, DayPicker, DownloadButton, Empty, ErrorBox, Field, Loading, Modal, PageHeader, RangePicker, Stat, toast } from '../components/ui';
import { saveCsv } from '../exporting';
import { addDays, dateLabel, dateTime, dayOf, num, shortDate, time, todayIn } from '../format';
import { useDrivers } from '../lookups';
import {
  driverLineShown,
  driverReportCsv,
  DRIVER_KEYS,
  KIND_HELP,
  KIND_LABEL,
  KIND_TONE,
  kitchenLineShown,
  kitchenReportCsv,
  KITCHEN_KEYS,
  parseItems,
  signed,
  sumLines,
} from '../stock';
import type { DriverStock, KitchenLine, StockDayResponse, StockEntry, StockKind, StockProduct, StockReport } from '../types';

const MAX_REPORT_DAYS = 93;

/** A stock number: red when below zero (an entry is missing or wrong); corrections with a sign. */
function Qty(props: { n: number; strong?: boolean; signed?: boolean }) {
  const { n } = props;
  if (props.signed) return <>{n === 0 ? '' : signed(n)}</>;
  if (n < 0) {
    return (
      <span className="stock-neg" title="Below zero: an entry is missing or wrong. Check the entries or add a correction.">
        {num(n)}
      </span>
    );
  }
  if (props.strong) return <strong>{num(n)}</strong>;
  return n === 0 ? <span className="muted">0</span> : <>{num(n)}</>;
}

function Bread(props: { product?: StockProduct; id: number }) {
  return (
    <>
      <span className="swatch" style={{ background: props.product?.color ?? '#999' }} /> {props.product?.name ?? `#${props.id}`}
      {props.product && !props.product.isActive && <span className="muted small"> (not sold now)</span>}
    </>
  );
}

/**
 * Production and stock: what the kitchen made, gave to drivers, took back and threw away each day, what
 * each driver has left after billing, and every entry behind those numbers. Only the owner can change
 * entries (here); the kitchen app can only add them.
 */
export function StockPage() {
  const today = todayIn();
  const [day, setDay] = useState(today);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<StockEntry | null>(null);
  const [downloading, setDownloading] = useState(false);
  const q = useQuery({ queryKey: ['stock', day], queryFn: () => api.get<StockDayResponse>('/stock', { date: day }) });
  const data = q.data && q.data.day === day ? q.data : undefined;
  const products = useMemo(() => new Map((data?.products ?? []).map((p) => [p.id, p])), [data]);

  return (
    <>
      <PageHeader
        title="Production & stock"
        subtitle="Worked out from the kitchen's entries and the drivers' bills. Chefs add entries from the kitchen app; only you can change or delete them."
        actions={
          <>
            <button className="btn btn-light" onClick={() => setDownloading(true)}>
              Download
            </button>
            <button className="btn btn-primary" onClick={() => setAdding(true)}>
              + Add entry or correction
            </button>
          </>
        }
      />
      <Card>
        <DayPicker value={day} onChange={setDay} />
      </Card>
      <ErrorBox error={q.error} />
      {!data ? (
        !q.error && <Loading />
      ) : (
        <>
          <Totals data={data} />
          {day < today && (
            <div className="alert alert-amber">
              This is a past day. Changing its entries also changes the stock carried over to every day after it.
            </div>
          )}
          <KitchenCard lines={data.kitchen} products={products} />
          <DriversCard drivers={data.drivers} products={products} />
          <EntriesCard entries={data.entries} onEdit={setEditing} />
        </>
      )}
      {adding && <EntryForm defaultDay={day} current={data} onClose={() => setAdding(false)} onSaved={(d) => setDay(d)} />}
      {editing && <EditForm key={editing.id} entry={editing} onClose={() => setEditing(null)} />}
      {downloading && <DownloadForm onClose={() => setDownloading(false)} />}
    </>
  );
}

function Totals({ data }: { data: StockDayResponse }) {
  const k = sumLines(data.kitchen, KITCHEN_KEYS);
  const withDrivers = data.drivers.reduce((s, d) => s + d.lines.reduce((t, l) => t + l.closing, 0), 0);
  const sold = data.drivers.reduce((s, d) => s + d.lines.reduce((t, l) => t + l.sold, 0), 0);
  return (
    <div className="stats">
      <Stat label="Made" value={num(k.produced)} tone="green" hint={`${num(k.repackaged)} repackaged`} />
      <Stat label="Given to drivers" value={num(k.assigned)} tone="blue" hint={`${num(k.takenBack)} taken back`} />
      <Stat label="Sold by drivers" value={num(sold)} hint="from their bills" />
      <Stat label="Damaged" value={num(k.damaged)} tone={k.damaged > 0 ? 'red' : undefined} />
      <Stat label="In the kitchen (end of day)" value={num(k.closing)} tone={k.closing < 0 ? 'red' : undefined} />
      <Stat label="With drivers (end of day)" value={num(withDrivers)} tone={withDrivers < 0 ? 'red' : undefined} />
    </div>
  );
}

function KitchenCard({ lines, products }: { lines: KitchenLine[]; products: Map<number, StockProduct> }) {
  const shown = lines.filter(kitchenLineShown);
  const total = sumLines(shown, KITCHEN_KEYS);
  return (
    <Card title="Kitchen" flush>
      {shown.length === 0 ? (
        <Empty>No kitchen stock or entries on this day.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table stock-table">
            <thead>
              <tr>
                <th>Bread</th>
                <th className="num">Carried over</th>
                <th className="num">Made</th>
                <th className="num" title="Taken back from drivers">
                  Taken back
                </th>
                <th className="num" title="Given to drivers">
                  To drivers
                </th>
                <th className="num">Damaged</th>
                <th className="num">Correction</th>
                <th className="num">End of day</th>
                <th className="num" title="Counted for the records only: already in stock when taken back">
                  Repackaged
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((l) => (
                <tr key={l.productId}>
                  <td>
                    <Bread id={l.productId} product={products.get(l.productId)} />
                  </td>
                  <td className="num">
                    <Qty n={l.opening} />
                  </td>
                  <td className="num">
                    <Qty n={l.produced} />
                  </td>
                  <td className="num">
                    <Qty n={l.takenBack} />
                  </td>
                  <td className="num">
                    <Qty n={l.assigned} />
                  </td>
                  <td className="num">
                    <Qty n={l.damaged} />
                  </td>
                  <td className="num">
                    <Qty n={l.adjusted} signed />
                  </td>
                  <td className="num">
                    <Qty n={l.closing} strong />
                  </td>
                  <td className="num muted">{l.repackaged || ''}</td>
                </tr>
              ))}
            </tbody>
            {shown.length > 1 && (
              <tfoot>
                <tr>
                  <td>Total</td>
                  <td className="num">{num(total.opening)}</td>
                  <td className="num">{num(total.produced)}</td>
                  <td className="num">{num(total.takenBack)}</td>
                  <td className="num">{num(total.assigned)}</td>
                  <td className="num">{num(total.damaged)}</td>
                  <td className="num">{total.adjusted ? signed(total.adjusted) : ''}</td>
                  <td className="num">
                    <Qty n={total.closing} strong />
                  </td>
                  <td className="num">{total.repackaged || ''}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
      <p className="table-meta">
        End of day = carried over + made + taken back from drivers − given to drivers − damaged ± correction. Repackaged bread is only counted: it
        is already in stock when taken back.
      </p>
    </Card>
  );
}

function DriversCard({ drivers, products }: { drivers: DriverStock[]; products: Map<number, StockProduct> }) {
  const shown = drivers.map((d) => ({ ...d, lines: d.lines.filter(driverLineShown) })).filter((d) => d.lines.length > 0);
  return (
    <Card title="Drivers" flush>
      {shown.length === 0 ? (
        <Empty>No driver has stock on this day. A driver's stock starts the first time the kitchen gives them bread.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table stock-table">
            <thead>
              <tr>
                <th>Bread</th>
                <th className="num">Carried over</th>
                <th className="num" title="Given by the kitchen">
                  Given
                </th>
                <th className="num" title="Sold on bills (cancelled bills not counted)">
                  Sold
                </th>
                <th className="num" title="Expired bread the driver took back from shops">
                  Expired back
                </th>
                <th className="num" title="Given back to the kitchen">
                  To kitchen
                </th>
                <th className="num">Correction</th>
                <th className="num" title="Left with the driver at the end of the day">
                  Left
                </th>
              </tr>
            </thead>
            {shown.map((d) => {
              const total = sumLines(d.lines, DRIVER_KEYS);
              return (
                <tbody key={d.driverId}>
                  <tr className="stock-group">
                    <td colSpan={7}>
                      <strong>{d.driverName}</strong> {!d.isActive && <Badge tone="red">turned off</Badge>}
                      <span className="muted small"> · bills counted from {shortDate(d.startDay)}</span>
                    </td>
                    <td className="num">
                      <Qty n={total.closing} strong />
                    </td>
                  </tr>
                  {d.lines.map((l) => (
                    <tr key={l.productId}>
                      <td className="stock-indent">
                        <Bread id={l.productId} product={products.get(l.productId)} />
                      </td>
                      <td className="num">
                        <Qty n={l.opening} />
                      </td>
                      <td className="num">
                        <Qty n={l.given} />
                      </td>
                      <td className="num">
                        <Qty n={l.sold} />
                      </td>
                      <td className="num">
                        <Qty n={l.returned} />
                      </td>
                      <td className="num">
                        <Qty n={l.takenBack} />
                      </td>
                      <td className="num">
                        <Qty n={l.adjusted} signed />
                      </td>
                      <td className="num">
                        <Qty n={l.closing} strong />
                      </td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      )}
      <p className="table-meta">
        Left = carried over + given − sold + expired taken back at shops − given back to the kitchen ± correction. Cancelled bills are not counted.
      </p>
    </Card>
  );
}

function EntriesCard({ entries, onEdit }: { entries: StockEntry[]; onEdit: (e: StockEntry) => void }) {
  const qc = useQueryClient();
  const [showDeleted, setShowDeleted] = useState(false);
  const act = useMutation({
    mutationFn: ({ entry, what }: { entry: StockEntry; what: 'delete' | 'restore' }) =>
      what === 'delete' ? api.del(`/stock/entries/${entry.id}`) : api.post(`/stock/entries/${entry.id}/restore`),
    onSuccess: (_d, v) => {
      toast(v.what === 'delete' ? 'Entry deleted' : 'Entry brought back');
      void qc.invalidateQueries({ queryKey: ['stock'] });
    },
  });
  const deletedCount = entries.filter((e) => e.deletedAt).length;
  const shown = showDeleted ? entries : entries.filter((e) => !e.deletedAt);

  return (
    <Card
      title={`Entries (${entries.length - deletedCount})`}
      flush
      actions={
        deletedCount > 0 && (
          <button className="btn btn-ghost btn-sm" onClick={() => setShowDeleted((v) => !v)}>
            {showDeleted ? 'Hide deleted' : `Show deleted (${deletedCount})`}
          </button>
        )
      }
    >
      <ErrorBox error={act.error} />
      {shown.length === 0 ? (
        <Empty>No entries on this day.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Entry</th>
                <th>Bread</th>
                <th className="num">Qty</th>
                <th>Entered by</th>
                <th>Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => (
                <tr key={e.id} className={e.deletedAt ? 'row-cancelled' : ''}>
                  <td className="small nowrap">{dayOf(e.enteredAt) === e.day ? time(e.enteredAt) : dateTime(e.enteredAt)}</td>
                  <td>
                    <Badge tone={KIND_TONE[e.kind]}>{KIND_LABEL[e.kind]}</Badge>
                    {e.driverName && <div className="small">{e.kind === 'adjust' ? `Driver: ${e.driverName}` : e.driverName}</div>}
                    {e.kind === 'adjust' && !e.driverName && <div className="small muted">Kitchen</div>}
                  </td>
                  <td>{e.productName}</td>
                  <td className="num">
                    {e.originalQuantity !== null && (
                      <s className="muted small" title="First entered">
                        {e.kind === 'adjust' ? signed(e.originalQuantity) : e.originalQuantity}
                      </s>
                    )}{' '}
                    <strong>{e.kind === 'adjust' ? signed(e.quantity) : num(e.quantity)}</strong>
                  </td>
                  <td className="small">
                    {e.enteredBy ?? '—'} <span className="muted">({e.enteredByRole === 'owner' ? 'owner' : 'kitchen'})</span>
                    {e.editedAt && !e.deletedAt && (
                      <div className="muted">
                        changed by {e.editedBy ?? 'owner'}, {dateTime(e.editedAt)}
                      </div>
                    )}
                    {e.deletedAt && (
                      <div>
                        <Badge tone="red">deleted</Badge>{' '}
                        <span className="muted">
                          by {e.deletedBy ?? 'owner'}, {dateTime(e.deletedAt)}
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="small">{e.note}</td>
                  <td className="actions-cell">
                    {e.deletedAt ? (
                      <button className="btn btn-light btn-sm" disabled={act.isPending} onClick={() => act.mutate({ entry: e, what: 'restore' })}>
                        Bring back
                      </button>
                    ) : (
                      <>
                        <button className="btn btn-light btn-sm" onClick={() => onEdit(e)}>
                          Change
                        </button>
                        <button
                          className="btn btn-ghost btn-sm"
                          disabled={act.isPending}
                          onClick={() => {
                            if (confirm(`Delete this entry (${KIND_LABEL[e.kind]}: ${e.productName} ${e.quantity})? It stays in the list as deleted and can be brought back.`)) {
                              act.mutate({ entry: e, what: 'delete' });
                            }
                          }}
                        >
                          Delete
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

const FORM_KINDS: StockKind[] = ['produced', 'assigned', 'taken_back', 'damaged', 'repackaged', 'adjust'];

function EntryForm(props: { defaultDay: string; current?: StockDayResponse; onClose: () => void; onSaved: (day: string) => void }) {
  const qc = useQueryClient();
  const today = todayIn();
  const drivers = useDrivers();
  const [day, setDay] = useState(props.defaultDay);
  const [kind, setKind] = useState<StockKind>('produced');
  const [driverId, setDriverId] = useState('');
  const [values, setValues] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  // One id per form, so pressing Save twice (or a retry after a lost answer) saves the entry once.
  const [batchId] = useState(() => crypto.randomUUID());
  const needsDriver = kind === 'assigned' || kind === 'taken_back';
  const isAdjust = kind === 'adjust';
  // Products as of the chosen day's stock (with names and colours); falls back to the loaded day.
  const list = (props.current?.products ?? []).filter((p) => p.isActive);
  const sameDay = props.current?.day === day;
  const kitchenLeft = new Map((props.current?.kitchen ?? []).map((l) => [l.productId, l.closing]));
  const driverLeft = new Map(
    (props.current?.drivers.find((d) => String(d.driverId) === driverId)?.lines ?? []).map((l) => [l.productId, l.closing]),
  );
  const driverChoices = (drivers.data ?? []).filter((d) => d.isActive || kind !== 'assigned');

  const save = useMutation({
    mutationFn: (items: Array<{ productId: number; quantity: number }>) =>
      api.post('/stock/entries', {
        batchId,
        day,
        kind,
        driverId: driverId ? Number(driverId) : null,
        items,
        note: note.trim() || null,
      }),
    onSuccess: () => {
      toast('Saved');
      void qc.invalidateQueries({ queryKey: ['stock'] });
      props.onSaved(day);
      props.onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (needsDriver && !driverId) return setFormError('Choose the driver');
    const { items, error } = parseItems(values, isAdjust);
    if (error) return setFormError(error);
    save.mutate(items);
  };

  const hint = (productId: number): ReactNode => {
    if (!sameDay) return null;
    if (kind === 'assigned' || kind === 'damaged' || (isAdjust && !driverId)) return `kitchen: ${num(kitchenLeft.get(productId) ?? 0)}`;
    if ((kind === 'taken_back' || isAdjust) && driverId) return `with driver: ${num(driverLeft.get(productId) ?? 0)}`;
    return null;
  };

  return (
    <Modal open onClose={props.onClose} title="Add entry or correction" wide>
      <form className="form" onSubmit={submit}>
        <div className="form-2">
          <Field label="Day">
            <input type="date" value={day} max={today} min={addDays(today, -400)} onChange={(e) => e.target.value && setDay(e.target.value)} required />
          </Field>
          {(needsDriver || isAdjust) && (
            <Field label={isAdjust ? 'Whose stock' : 'Driver'}>
              <select value={driverId} onChange={(e) => setDriverId(e.target.value)} required={needsDriver}>
                {isAdjust ? <option value="">Kitchen</option> : <option value="">Choose…</option>}
                {driverChoices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {isAdjust ? `Driver: ${d.name}` : d.name}
                    {!d.isActive ? ' (turned off)' : ''}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
        <div className="segmented kind-picker" role="radiogroup" aria-label="Kind of entry">
          {FORM_KINDS.map((k) => (
            <button
              type="button"
              key={k}
              role="radio"
              aria-checked={kind === k}
              className={kind === k ? 'on' : ''}
              onClick={() => {
                setKind(k);
                if (k !== 'assigned' && k !== 'taken_back' && k !== 'adjust') setDriverId('');
              }}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <p className="muted small">{KIND_HELP[kind]}</p>
        {!sameDay && <p className="muted small">Stock numbers are shown for {dateLabel(props.current?.day ?? today)} only.</p>}
        {list.length === 0 ? (
          <Empty>No products. Add breads on the Products page first.</Empty>
        ) : (
          <div className="stock-qty-list">
            {list.map((p) => (
              <label key={p.id} className="stock-qty-row">
                <span>
                  <span className="swatch" style={{ background: p.color }} /> {p.name}
                </span>
                <span className="muted small">{hint(p.id)}</span>
                <input
                  type="number"
                  step={1}
                  min={isAdjust ? -100000 : 0}
                  max={100000}
                  inputMode={isAdjust ? undefined : 'numeric'}
                  placeholder={isAdjust ? '+/−' : '0'}
                  value={values[p.id] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [p.id]: e.target.value }))}
                  aria-label={`${p.name} quantity`}
                />
              </label>
            ))}
          </div>
        )}
        <Field label="Note (optional)" hint={isAdjust ? 'Say why, e.g. "counted 6 pm"' : undefined}>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </Field>
        {formError && <div className="alert alert-red">{formError}</div>}
        <ErrorBox error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn btn-light" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={save.isPending}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EditForm(props: { entry: StockEntry; onClose: () => void }) {
  const { entry } = props;
  const qc = useQueryClient();
  const isAdjust = entry.kind === 'adjust';
  const [qty, setQty] = useState(String(entry.quantity));
  const [note, setNote] = useState(entry.note ?? '');
  const [formError, setFormError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: { quantity?: number; note?: string | null }) => api.put(`/stock/entries/${entry.id}`, body),
    onSuccess: () => {
      toast('Entry changed');
      void qc.invalidateQueries({ queryKey: ['stock'] });
      props.onClose();
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const { items, error } = parseItems({ [entry.productId]: qty }, isAdjust);
    if (error) return setFormError(error === 'Enter at least one quantity' ? 'Enter a quantity (to remove the entry, delete it)' : error);
    const quantity = items[0].quantity;
    const body: { quantity?: number; note?: string | null } = {};
    if (quantity !== entry.quantity) body.quantity = quantity;
    if (note.trim() !== (entry.note ?? '')) body.note = note.trim() || null;
    if (Object.keys(body).length === 0) return props.onClose();
    save.mutate(body);
  };
  return (
    <Modal open onClose={props.onClose} title={`Change entry: ${KIND_LABEL[entry.kind]}`}>
      <form className="form" onSubmit={submit}>
        <p>
          <strong>{entry.productName}</strong>
          {entry.driverName && <> · {entry.driverName}</>} · {dateLabel(entry.day)}
          <br />
          <span className="muted small">
            Entered by {entry.enteredBy ?? '—'} ({entry.enteredByRole === 'owner' ? 'owner' : 'kitchen'}), {dateTime(entry.enteredAt)}
            {entry.originalQuantity !== null && <> · first entered: {entry.originalQuantity}</>}
          </span>
        </p>
        <Field label={isAdjust ? 'Quantity (+ adds, − takes off)' : 'Quantity'}>
          <input type="number" step={1} min={isAdjust ? -100000 : 1} max={100000} value={qty} onChange={(e) => setQty(e.target.value)} required autoFocus />
        </Field>
        <Field label="Note (optional)">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
        </Field>
        {formError && <div className="alert alert-red">{formError}</div>}
        <ErrorBox error={save.error} />
        <div className="modal-actions">
          <button type="button" className="btn btn-light" onClick={props.onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={save.isPending}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DownloadForm(props: { onClose: () => void }) {
  const today = todayIn();
  const [range, setRange] = useState({ from: addDays(today, -6), to: today });
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const tooLong = days > MAX_REPORT_DAYS;
  const fetchReport = () => api.get<StockReport>('/stock/report', range);
  return (
    <Modal open onClose={props.onClose} title="Download stock (CSV for Excel)" wide>
      <div className="form">
        <RangePicker from={range.from} to={range.to} onChange={setRange} />
        {tooLong && <div className="alert alert-amber">Choose at most {MAX_REPORT_DAYS} days.</div>}
        <p className="muted small">One row per bread for each day. For each entry with who entered it, open a day on this page.</p>
        <div className="modal-actions">
          {!tooLong && (
            <>
              <DownloadButton
                label="Kitchen stock"
                run={async () => {
                  const { header, rows } = kitchenReportCsv(await fetchReport());
                  saveCsv(`kitchen-stock-${range.from}-to-${range.to}.csv`, header, rows);
                }}
              />
              <DownloadButton
                label="Driver stock"
                className="btn btn-primary"
                run={async () => {
                  const { header, rows } = driverReportCsv(await fetchReport());
                  saveCsv(`driver-stock-${range.from}-to-${range.to}.csv`, header, rows);
                }}
              />
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
