import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, Input, Modal, PageHeader } from '../components/ui.jsx';

const PERMISSIONS = [
  { key: 'members', label: 'Members', defaultValue: true },
  { key: 'attendance', label: 'Attendance', defaultValue: true },
  { key: 'trainers', label: 'Trainers', defaultValue: false },
  { key: 'payments', label: 'Payments', defaultValue: false },
  { key: 'plans', label: 'Plans', defaultValue: false },
  { key: 'renewals', label: 'Renewals', defaultValue: true },
  { key: 'pos', label: 'POS & Stock', defaultValue: false },
  { key: 'reports', label: 'Reports', defaultValue: false },
  { key: 'ai', label: 'AI', defaultValue: false },
  { key: 'staff', label: 'Staff management', defaultValue: false },
  { key: 'settings', label: 'Settings', defaultValue: false },
];

function emptyStaffForm() {
  return {
    name: '',
    email: '',
    password: '',
    permissions: Object.fromEntries(PERMISSIONS.map(({ key, defaultValue }) => [key, defaultValue])),
  };
}

export default function Staff() {
  const { user } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState('accounts');
  const [staff, setStaff] = useState([]);
  const [activity, setActivity] = useState({ items: [], page: 1, pages: 1 });
  const [activityUser, setActivityUser] = useState('');
  const [open, setOpen] = useState(false);
  const [editStaff, setEditStaff] = useState(null);
  const [editForm, setEditForm] = useState({ name: '', email: '', password: '' });
  const [form, setForm] = useState(emptyStaffForm);
  const [savingPermissions, setSavingPermissions] = useState({});

  async function load() {
    const { data } = await api.get('/staff');
    setStaff(data);
  }

  async function loadActivity(page = 1, userId = activityUser) {
    const { data } = await api.get('/staff/activity', {
      params: { page, limit: 20, ...(userId ? { userId } : {}) },
    });
    setActivity(data);
  }

  async function updatePermission(staffId, key, allowed) {
    const savingKey = `${staffId}:${key}`;
    setSavingPermissions((current) => ({ ...current, [savingKey]: true }));
    try {
      const { data } = await api.patch(`/staff/${staffId}`, { permissions: { [key]: allowed } });
      setStaff((current) => current.map((item) => (item._id === staffId ? data : item)));
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not update staff permission');
    } finally {
      setSavingPermissions((current) => {
        const next = { ...current };
        delete next[savingKey];
        return next;
      });
    }
  }

  useEffect(() => {
    if (user.role !== 'owner') return;
    load().catch((e) => toast.error(e.response?.data?.message || 'Failed to load staff'));
    loadActivity(1).catch(() => {});
  }, []);

  if (user.role !== 'owner') return <Navigate to="/app" replace />;

  return (
    <div>
      <PageHeader
        title="Staff accounts"
        subtitle="Only the gym owner can create, permission, and audit staff"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant={tab === 'accounts' ? 'primary' : 'secondary'} onClick={() => setTab('accounts')}>
              Staff Accounts
            </Button>
            <Button variant={tab === 'activity' ? 'primary' : 'secondary'} onClick={() => setTab('activity')}>
              Activity Logs
            </Button>
            <Button onClick={() => setOpen(true)}>Add staff</Button>
          </div>
        }
      />
      {tab === 'accounts' && (
      <div className="space-y-4">
        {staff.map((s) => (
          <Card key={s._id} className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">{s.name}</p>
                <p className="text-sm text-slate-500">{s.email}</p>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={s.role === 'owner' ? 'teal' : 'slate'}>{s.role}</Badge>
                <Badge tone={s.isActive ? 'green' : 'red'}>{s.isActive ? 'active' : 'inactive'}</Badge>
                {s.role === 'staff' && (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setEditStaff(s);
                        setEditForm({ name: s.name, email: s.email, password: '' });
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        try {
                          const { data } = await api.patch(`/staff/${s._id}`, { isActive: !s.isActive });
                          setStaff((current) => current.map((item) => (item._id === s._id ? data : item)));
                          toast.success(`Staff account ${data.isActive ? 'activated' : 'deactivated'}`);
                        } catch (err) {
                          toast.error(err.response?.data?.message || 'Could not update staff status');
                        }
                      }}
                    >
                      {s.isActive ? 'Deactivate' : 'Activate'}
                    </Button>
                  </>
                )}
              </div>
            </div>
            {s.role === 'staff' && (
              <div className="mt-4 flex flex-wrap gap-3 text-sm">
                {PERMISSIONS.map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={Boolean(s.permissions?.[key])}
                      disabled={Boolean(savingPermissions[`${s._id}:${key}`])}
                      onChange={(e) => updatePermission(s._id, key, e.target.checked)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            )}
          </Card>
        ))}
      </div>
      )}

      {tab === 'activity' && (
        <Card className="p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold">Staff & Owner Activity Logs</h2>
            <select
              className="rounded-xl border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              value={activityUser}
              onChange={(e) => {
                setActivityUser(e.target.value);
                loadActivity(1, e.target.value);
              }}
            >
              <option value="">All accounts</option>
              {staff.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.name} ({s.role})
                </option>
              ))}
            </select>
          </div>
          {activity.items.length === 0 ? (
            <p className="text-sm text-slate-500">No activity recorded yet.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {activity.items.map((log) => (
                <li key={log._id} className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 py-2 dark:border-slate-800">
                  <div>
                    <span className="font-medium">{log.user?.name || 'System'}</span>{' '}
                    <span className="text-slate-600 dark:text-slate-300">— {log.action}</span>
                    {log.entityType && <span className="ml-2 text-xs text-slate-400">[{log.entityType}]</span>}
                  </div>
                  <span className="text-xs text-slate-400">{new Date(log.createdAt).toLocaleString('en-PK')}</span>
                </li>
              ))}
            </ul>
          )}
          {activity.pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              <Button variant="secondary" disabled={activity.page <= 1} onClick={() => loadActivity(activity.page - 1)}>
                Previous
              </Button>
              <span>Page {activity.page} of {activity.pages}</span>
              <Button variant="secondary" disabled={activity.page >= activity.pages} onClick={() => loadActivity(activity.page + 1)}>
                Next
              </Button>
            </div>
          )}
        </Card>
      )}

      <Modal open={Boolean(editStaff)} title="Edit staff account" onClose={() => setEditStaff(null)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const payload = { name: editForm.name, email: editForm.email };
              if (editForm.password) payload.password = editForm.password;
              const { data } = await api.patch(`/staff/${editStaff._id}`, payload);
              setStaff((cur) => cur.map((x) => (x._id === editStaff._id ? data : x)));
              toast.success('Staff updated');
              setEditStaff(null);
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not update staff');
            }
          }}
        >
          <Input id="esn" label="Name" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} required />
          <Input id="ese" label="Email" type="email" value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} required />
          <Input id="esp" label="Reset password (optional, min 8 chars)" type="password" minLength={8} value={editForm.password} onChange={(e) => setEditForm({ ...editForm, password: e.target.value })} />
          <Button className="w-full">Save changes</Button>
        </form>
      </Modal>

      <Modal open={open} title="Create staff account" onClose={() => setOpen(false)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api.post('/staff', form);
              toast.success('Staff created');
              setOpen(false);
              setForm(emptyStaffForm());
              await load();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not create staff');
            }
          }}
        >
          <Input id="sn" label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <Input id="se" label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
          <Input id="sp" label="Temporary password" type="password" minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-700 dark:text-slate-200">Permissions</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {PERMISSIONS.map(({ key, label }) => (
                <label key={key} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={Boolean(form.permissions[key])}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        permissions: { ...current.permissions, [key]: e.target.checked },
                      }))
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <Button className="w-full">Create</Button>
        </form>
      </Modal>
    </div>
  );
}
