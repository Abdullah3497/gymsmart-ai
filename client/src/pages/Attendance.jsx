import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  PageHeader,
  ReasonDialog,
  Select,
  statusLabel,
  gymToday,
} from '../components/ui.jsx';

const PAGE_SIZE = 20;

export default function Attendance() {
  const toast = useToast();
  const [members, setMembers] = useState([]);
  const [memberId, setMemberId] = useState('');
  const [date, setDate] = useState(gymToday());
  const [q, setQ] = useState('');
  const [list, setList] = useState({ items: [], total: 0, pages: 1, page: 1 });
  const [page, setPage] = useState(1);
  const [stats, setStats] = useState(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerError, setScannerError] = useState('');

  const [blocked, setBlocked] = useState(null);
  const [overrideBusy, setOverrideBusy] = useState(false);

  async function refreshAfterCheckIn() {
    try {
      await loadList();
      const { data } = await api.get('/attendance/stats');
      setStats(data);
    } catch (error) {
      toast.error(error.response?.data?.message || 'Checked in, but could not refresh attendance');
    }
  }

  /** Check in by memberId or qrCode; a blocked membership opens the override dialog (if allowed). */
  async function checkIn(body, extra = {}) {
    try {
      const { data } = await api.post('/attendance/check-in', { ...body, ...extra });
      const name = data.member?.fullName || 'member';
      toast.success(extra.override ? `Checked in ${name} (override recorded)` : `Checked in ${name}`);
      (data.warnings || []).forEach((w) => toast.push(w, 'info'));
      setBlocked(null);
      await refreshAfterCheckIn();
      return true;
    } catch (error) {
      const payload = error.response?.data;
      if (error.response?.status === 403 && payload?.code === 'membership_inactive') {
        if (payload.canOverride) {
          setBlocked({ body, ...payload });
        } else {
          toast.error(`${payload.message} Ask the owner to renew or override.`);
        }
        return false;
      }
      toast.error(payload?.message || 'Check-in failed');
      return false;
    }
  }

  async function loadList() {
    const { data } = await api.get('/attendance', { params: { date, q, page, limit: PAGE_SIZE } });
    setList(data);
  }

  useEffect(() => {
    api.get('/members', { params: { limit: 200, status: 'all' } }).then((r) => setMembers(r.data.items));
    api.get('/attendance/stats').then((r) => setStats(r.data));
  }, []);

  useEffect(() => {
    loadList().catch((e) => toast.error(e.response?.data?.message || 'Failed to load attendance'));
  }, [date, q, page]);

  useEffect(() => {
    if (!scannerOpen) return undefined;
    let active = true;
    let handled = false;
    let startSettled = false;
    let scanner;

    async function startScanner() {
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        if (!active) return;
        scanner = new Html5Qrcode('attendance-qr-reader');
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 240, height: 240 } },
          async (qrCode) => {
            if (!active || handled) return;
            handled = true;
            try {
              await scanner.stop();
              setScannerOpen(false);
              await checkIn({ qrCode });
            } catch (error) {
              toast.error(error.response?.data?.message || 'QR check-in failed');
              setScannerOpen(false);
            }
          },
          () => {}
        );
        startSettled = true;
        if (!active && scanner.isScanning) {
          await scanner.stop();
          scanner.clear();
        }
      } catch (error) {
        startSettled = true;
        if (active) {
          setScannerError(error.message || 'Could not start the camera. Check camera permissions and try again.');
          setScannerOpen(false);
        } else if (scanner) {
          scanner.clear();
        }
      }
    }

    startScanner();

    return () => {
      active = false;
      if (startSettled && scanner) {
        if (scanner.isScanning) {
          scanner.stop().then(() => scanner.clear()).catch(() => {});
        } else {
          scanner.clear();
        }
      }
    };
  }, [scannerOpen]);

  return (
    <div>
      <PageHeader title="Attendance" subtitle="One check-in per member per day" />
      <Card className="mb-4 p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">QR check-in</h2>
            <p className="text-sm text-slate-500">Scan a member’s attendance QR with this device’s camera.</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setScannerError('');
              setScannerOpen((open) => !open);
            }}
          >
            {scannerOpen ? 'Close scanner' : 'Scan member QR'}
          </Button>
        </div>
        {scannerOpen && <div id="attendance-qr-reader" className="mb-4 w-full max-w-md" />}
        {scannerError && <p className="mb-4 text-sm text-red-600">{scannerError}</p>}
        <form
          className="flex flex-col gap-3 md:flex-row md:items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            await checkIn({ memberId });
          }}
        >
          <div className="flex-1">
            <Select id="m" label="Member" value={memberId} onChange={(e) => setMemberId(e.target.value)} required>
              <option value="">Select member</option>
              {members.map((m) => (
                <option key={m._id} value={m._id}>
                  {m.memberCode} — {m.fullName}
                  {m.membershipStatus !== 'active' ? ` (${statusLabel(m.membershipStatus)})` : ''}
                </option>
              ))}
            </Select>
          </div>
          <Button>Check in</Button>
        </form>
      </Card>

      {stats && (
        <div className="mb-4 grid gap-4 md:grid-cols-3">
          <Card className="p-5">
            <p className="text-xs uppercase text-slate-500">Today</p>
            <p className="font-display text-3xl">{stats.today}</p>
          </Card>
          <Card className="p-5">
            <p className="text-xs uppercase text-slate-500">This month</p>
            <p className="font-display text-3xl">{stats.monthCount}</p>
          </Card>
          <Card className="p-5 md:col-span-1">
            <p className="mb-2 text-xs uppercase text-slate-500">Last 7 days</p>
            <div className="h-24">
              <ResponsiveContainer>
                <BarChart data={stats.week}>
                  <XAxis dataKey="day" hide />
                  <YAxis hide />
                  <Tooltip />
                  <Bar dataKey="count" fill="#0f9d8a" />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Card>
        </div>
      )}

      <div className="mb-3 grid gap-3 md:grid-cols-2">
        <Input
          id="d"
          label="Date"
          type="date"
          value={date}
          onChange={(e) => {
            setPage(1);
            setDate(e.target.value);
          }}
        />
        <Input
          id="q"
          label="Search member"
          value={q}
          onChange={(e) => {
            setPage(1);
            setQ(e.target.value);
          }}
        />
      </div>
      <Card className="overflow-x-auto">
        <table className="min-w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
            <tr>
              <th className="px-4 py-3">Member</th>
              <th>Check-in</th>
              <th>Check-out</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.items.map((a) => (
              <tr key={a._id} className="border-t border-slate-100 dark:border-slate-800">
                <td className="px-4 py-3">
                  {a.member?.fullName} ({a.member?.memberCode})
                  {a.override && (
                    <span className="ml-2" title={a.overrideReason}>
                      <Badge tone="amber">Override · {statusLabel(a.overrideStatus)}</Badge>
                    </span>
                  )}
                </td>
                <td>{new Date(a.checkInAt).toLocaleTimeString('en-PK', { timeZone: 'Asia/Karachi' })}</td>
                <td>{a.checkOutAt ? new Date(a.checkOutAt).toLocaleTimeString('en-PK', { timeZone: 'Asia/Karachi' }) : '—'}</td>
                <td>
                  {!a.checkOutAt && (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        await api.post(`/attendance/${a._id}/check-out`);
                        loadList();
                      }}
                    >
                      Check out
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <div className="mt-3 flex items-center justify-between text-sm">
        <span>
          Page {list.page || page} of {list.pages || 1}
        </span>
        <div className="flex gap-2">
          <Button
            variant="secondary"
            disabled={(list.page || page) <= 1}
            onClick={() => setPage((current) => Math.max(1, current - 1))}
          >
            Previous
          </Button>
          <Button
            variant="secondary"
            disabled={(list.page || page) >= (list.pages || 1)}
            onClick={() => setPage((current) => current + 1)}
          >
            Next
          </Button>
        </div>
      </div>
      {list.items.length === 0 && (
        <div className="mt-4">
          <EmptyState title="No check-ins for this day" body="Check members in above, or scan their QR code." />
        </div>
      )}
      <ReasonDialog
        open={Boolean(blocked)}
        title="Membership not active"
        body={blocked ? `${blocked.member?.fullName || 'This member'}: ${blocked.message} You can let them in once with a recorded reason, or renew their membership first.` : ''}
        confirmLabel="Check in anyway"
        busy={overrideBusy}
        onClose={() => setBlocked(null)}
        onConfirm={async ({ reason }) => {
          setOverrideBusy(true);
          await checkIn(blocked.body, { override: true, overrideReason: reason });
          setOverrideBusy(false);
        }}
      />
    </div>
  );
}
