import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useAuth } from '../auth';
import { Badge, Card, Empty, ErrorBox, Field, Loading, Modal, PageHeader, Toggle, toast } from '../components/ui';
import { ago } from '../format';
import type { Chef } from '../types';

function randomPin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function useChefs() {
  return useQuery({ queryKey: ['chefs'], queryFn: () => api.get<{ chefs: Chef[] }>('/chefs'), select: (d) => d.chefs });
}

/** Kitchen staff who enter production and give bread to drivers from the kitchen app. */
export function ChefsPage() {
  const { me } = useAuth();
  const chefs = useChefs();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Chef | 'new' | null>(null);
  const [pinFor, setPinFor] = useState<Chef | null>(null);
  const action = useMutation({
    mutationFn: ({ id, what }: { id: number; what: 'unlock' | 'logout' }) => api.post(`/chefs/${id}/${what}`),
    onSuccess: (_d, v) => {
      toast(v.what === 'unlock' ? 'Unlocked' : 'Logged out from the phone');
      void qc.invalidateQueries({ queryKey: ['chefs'] });
    },
  });
  const webLink = `${window.location.origin}/kitchen/`;

  return (
    <>
      <PageHeader
        title="Kitchen staff"
        subtitle="Chefs log in to the kitchen app with their mobile number and PIN. They can add entries; only you can change or delete them."
        actions={
          <button className="btn btn-primary" onClick={() => setEditing('new')}>
            + Add chef
          </button>
        }
      />
      <div className="alert alert-blue">
        <b>Setting up the kitchen phone:</b> install the Bread Kitchen app (APK)
        {me?.kitchenAppDownloadUrl && (
          <>
            {' '}
            from <a href={me.kitchenAppDownloadUrl}>{me.kitchenAppDownloadUrl}</a>
          </>
        )}{' '}
        or open <a href={webLink}>{webLink}</a> in the phone's browser, then log in with the chef's mobile number and PIN. Many chefs can share
        one kitchen phone: log out and log in as the next person.
      </div>
      <Card flush>
        <ErrorBox error={chefs.error || action.error} />
        {!chefs.data ? (
          <Loading />
        ) : chefs.data.length === 0 ? (
          <Empty>No kitchen staff yet. Add a chef to start entering production.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Mobile (login)</th>
                  <th>App last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {chefs.data.map((c) => (
                  <tr key={c.id} className={c.isActive ? '' : 'row-cancelled'}>
                    <td>
                      <strong>{c.name}</strong> {!c.isActive && <Badge tone="red">turned off</Badge>}
                      {!!c.isLocked && <Badge tone="amber">locked (wrong PINs)</Badge>}
                    </td>
                    <td>{c.phone}</td>
                    <td className="small">{ago(c.lastSeenAt)}</td>
                    <td className="actions-cell">
                      <button className="btn btn-light btn-sm" onClick={() => setEditing(c)}>
                        Edit
                      </button>
                      <button className="btn btn-light btn-sm" onClick={() => setPinFor(c)}>
                        Change PIN
                      </button>
                      {!!c.isLocked && (
                        <button className="btn btn-light btn-sm" onClick={() => action.mutate({ id: c.id, what: 'unlock' })}>
                          Unlock
                        </button>
                      )}
                      {!!c.isActive && (
                        <button
                          className="btn btn-ghost btn-sm"
                          onClick={() => {
                            if (confirm(`Log ${c.name} out of the kitchen phone? Entries not yet sent stay on the phone.`)) {
                              action.mutate({ id: c.id, what: 'logout' });
                            }
                          }}
                        >
                          Log out phone
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {editing && <ChefForm key={editing === 'new' ? 'new' : editing.id} chef={editing} onClose={() => setEditing(null)} />}
      {pinFor && <PinForm key={pinFor.id} chef={pinFor} onClose={() => setPinFor(null)} />}
    </>
  );
}

function ChefForm(props: { chef: Chef | 'new'; onClose: () => void }) {
  const qc = useQueryClient();
  const editing = props.chef !== 'new' ? props.chef : null;
  const [form, setFormState] = useState(() =>
    editing
      ? { name: editing.name, phone: editing.phone, pin: '', isActive: !!editing.isActive }
      : { name: '', phone: '', pin: randomPin(), isActive: true },
  );
  const setForm = (patch: Partial<typeof form>) => setFormState((f) => ({ ...f, ...patch }));
  const [created, setCreated] = useState<{ name: string; phone: string; pin: string } | null>(null);

  const save = useMutation({
    mutationFn: () =>
      editing
        ? api.put(`/chefs/${editing.id}`, { name: form.name, phone: form.phone, isActive: form.isActive })
        : api.post('/chefs', { name: form.name, phone: form.phone, pin: form.pin }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['chefs'] });
      if (editing) {
        toast('Saved');
        props.onClose();
      } else setCreated({ name: form.name, phone: form.phone, pin: form.pin });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };

  return (
    <Modal open onClose={props.onClose} title={editing ? `Edit ${editing.name}` : 'Add chef'}>
      {created ? (
        <div className="created-box">
          <p>
            <b>{created.name}</b> can now log in to the kitchen app with:
          </p>
          <div className="login-slip">
            <div>
              Mobile: <b>{created.phone}</b>
            </div>
            <div>
              PIN: <b>{created.pin}</b>
            </div>
          </div>
          <p className="muted small">Write this down. The PIN is not shown again (you can set a new one any time).</p>
          <div className="modal-actions">
            <button className="btn btn-primary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form className="form" onSubmit={submit}>
          <Field label="Name">
            <input value={form.name} onChange={(e) => setForm({ name: e.target.value })} required maxLength={80} autoFocus />
          </Field>
          <Field label="Mobile number (used to log in)">
            <input value={form.phone} onChange={(e) => setForm({ phone: e.target.value })} required inputMode="tel" maxLength={16} placeholder="98765 43210" />
          </Field>
          {!editing && (
            <Field label="PIN (4–6 digits)" hint="Give this PIN to the chef. Easy to remember, but not 1234.">
              <div className="row-gap">
                <input value={form.pin} onChange={(e) => setForm({ pin: e.target.value.replace(/\D/g, '') })} required inputMode="numeric" maxLength={6} minLength={4} />
                <button type="button" className="btn btn-light btn-sm" onClick={() => setForm({ pin: randomPin() })}>
                  New random PIN
                </button>
              </div>
            </Field>
          )}
          {editing && (
            <Toggle
              checked={form.isActive}
              onChange={(v) => setForm({ isActive: v })}
              label={form.isActive ? 'Can use the kitchen app' : 'Turned off — cannot log in (old entries stay)'}
            />
          )}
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
      )}
    </Modal>
  );
}

function PinForm(props: { chef: Chef; onClose: () => void }) {
  const [pin, setPin] = useState(randomPin);
  const [done, setDone] = useState(false);
  const save = useMutation({
    mutationFn: () => api.post(`/chefs/${props.chef.id}/pin`, { pin }),
    onSuccess: () => setDone(true),
  });
  return (
    <Modal open onClose={props.onClose} title={`New PIN for ${props.chef.name}`}>
      {done ? (
        <div className="created-box">
          <div className="login-slip">
            <div>
              Mobile: <b>{props.chef.phone}</b>
            </div>
            <div>
              New PIN: <b>{pin}</b>
            </div>
          </div>
          <p className="muted small">The kitchen phone was logged out for this chef. They log in again with the new PIN; unsent entries are kept.</p>
          <div className="modal-actions">
            <button className="btn btn-primary" onClick={props.onClose}>
              Done
            </button>
          </div>
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <Field label="New PIN (4–6 digits)">
            <div className="row-gap">
              <input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} inputMode="numeric" maxLength={6} minLength={4} required autoFocus />
              <button type="button" className="btn btn-light btn-sm" onClick={() => setPin(randomPin())}>
                Random
              </button>
            </div>
          </Field>
          <ErrorBox error={save.error} />
          <div className="modal-actions">
            <button type="button" className="btn btn-light" onClick={props.onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={save.isPending || pin.length < 4}>
              Set PIN
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
