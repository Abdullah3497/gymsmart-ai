import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, EmptyState, PageHeader, Select } from '../components/ui.jsx';

const STATUS_TONE = {
  new: 'amber',
  contacted: 'teal',
  converted: 'green',
  closed: 'slate',
};

export default function Inquiries() {
  const toast = useToast();
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const { data } = await api.get('/inquiries', { params: { status } });
      setItems(data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not load inquiries');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [status]);

  return (
    <div>
      <PageHeader
        title="Storefront Inquiries"
        subtitle="Leads submitted from your public gym landing page"
        actions={
          <Select id="inq-filter" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="new">New</option>
            <option value="contacted">Contacted</option>
            <option value="converted">Converted</option>
            <option value="closed">Closed</option>
          </Select>
        }
      />

      {loading ? (
        <p className="text-sm text-slate-500">Loading inquiries…</p>
      ) : items.length === 0 ? (
        <EmptyState
          title="No inquiries yet"
          body="When visitors submit the contact form on your public gym page, they appear here."
        />
      ) : (
        <div className="space-y-4">
          {items.map((inq) => (
            <Card key={inq._id} className="p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold">{inq.name}</h3>
                    <Badge tone={STATUS_TONE[inq.status] || 'slate'}>{inq.status}</Badge>
                  </div>
                  <p className="mt-1 text-sm text-slate-500">
                    {inq.phone}{inq.email ? ` · ${inq.email}` : ''}
                    {inq.interestedPlan ? ` · Plan: ${inq.interestedPlan.name}` : ''}
                  </p>
                  <p className="mt-3 whitespace-pre-wrap text-sm">{inq.message}</p>
                  <p className="mt-2 text-xs text-slate-400">
                    Received {new Date(inq.createdAt).toLocaleString('en-PK')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {['new', 'contacted', 'converted', 'closed'].map((next) => (
                    <Button
                      key={next}
                      variant={inq.status === next ? 'primary' : 'secondary'}
                      onClick={async () => {
                        try {
                          const { data } = await api.patch(`/inquiries/${inq._id}`, { status: next });
                          setItems((cur) => cur.map((x) => (x._id === inq._id ? data : x)));
                          toast.success(`Marked as ${next}`);
                        } catch (err) {
                          toast.error(err.response?.data?.message || 'Could not update inquiry');
                        }
                      }}
                    >
                      {next}
                    </Button>
                  ))}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
