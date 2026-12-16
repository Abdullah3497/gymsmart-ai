import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { useToast } from '../context/ToastContext.jsx';
import { Badge, Button, Card, Input, Modal, PageHeader, Textarea, pkr } from '../components/ui.jsx';

const EMPTY_FORM = { name: '', durationDays: 30, pricePkr: 4000, description: '', benefitsText: '' };

export default function Plans() {
  const toast = useToast();
  const [plans, setPlans] = useState([]);
  const [open, setOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);

  async function load() {
    const { data } = await api.get('/plans', { params: { includeInactive: 'true' } });
    setPlans(data);
  }

  useEffect(() => {
    load().catch((e) => toast.error(e.response?.data?.message || 'Failed to load plans'));
  }, []);

  function openEditor(plan = null) {
    setEditingPlan(plan);
    setForm(
      plan
        ? {
            name: plan.name,
            durationDays: plan.durationDays,
            pricePkr: plan.pricePkr,
            description: plan.description || '',
            benefitsText: (plan.benefits || []).join('\n'),
          }
        : { ...EMPTY_FORM }
    );
    setOpen(true);
  }

  function closeEditor() {
    setOpen(false);
    setEditingPlan(null);
    setForm({ ...EMPTY_FORM });
  }

  return (
    <div>
      <PageHeader title="Membership plans" subtitle="Expiry dates are calculated from duration in days" actions={<Button onClick={() => openEditor()}>New plan</Button>} />
      <div className="grid gap-4 md:grid-cols-3">
        {plans.map((p) => (
          <Card key={p._id} className="p-5">
            <div className="flex items-start justify-between">
              <h3 className="font-semibold">{p.name}</h3>
              <Badge tone={p.isActive ? 'green' : 'slate'}>{p.isActive ? 'Active' : 'Inactive'}</Badge>
            </div>
            <p className="mt-2 font-display text-2xl">{pkr(p.pricePkr)}</p>
            <p className="text-sm text-slate-500">{p.durationDays} days</p>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300">{p.description}</p>
            {p.benefits?.length > 0 && (
              <ul className="mt-3 list-disc space-y-1 pl-4 text-xs text-slate-500">
                {p.benefits.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
            <div className="mt-4 flex gap-2">
              <Button variant="secondary" onClick={() => openEditor(p)}>
                Edit
              </Button>
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await api.patch(`/plans/${p._id}`, { isActive: !p.isActive });
                    await load();
                  } catch (err) {
                    toast.error(err.response?.data?.message || 'Could not update plan status');
                  }
                }}
              >
                {p.isActive ? 'Deactivate' : 'Activate'}
              </Button>
            </div>
          </Card>
        ))}
      </div>
      <Modal open={open} title={editingPlan ? 'Edit plan' : 'Create plan'} onClose={closeEditor}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const payload = {
                name: form.name,
                description: form.description,
                durationDays: Number(form.durationDays),
                pricePkr: Number(form.pricePkr),
                benefits: form.benefitsText
                  .split('\n')
                  .map((s) => s.trim())
                  .filter(Boolean),
              };
              if (editingPlan) {
                await api.patch(`/plans/${editingPlan._id}`, payload);
                toast.success('Plan updated');
              } else {
                await api.post('/plans', payload);
                toast.success('Plan created');
              }
              closeEditor();
              await load();
            } catch (err) {
              toast.error(err.response?.data?.message || `Could not ${editingPlan ? 'update' : 'create'} plan`);
            }
          }}
        >
          <Input id="pn" label="Plan name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <Input id="pd" label="Duration (days)" type="number" min="1" value={form.durationDays} onChange={(e) => setForm({ ...form, durationDays: e.target.value })} required />
          <Input id="pp" label="Price (PKR)" type="number" min="0" value={form.pricePkr} onChange={(e) => setForm({ ...form, pricePkr: e.target.value })} required />
          <Textarea id="pdesc" label="Description" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <Textarea id="pben" label="Plan benefits (one per line, shown on storefront & portal)" value={form.benefitsText} onChange={(e) => setForm({ ...form, benefitsText: e.target.value })} />
          <Button className="w-full">{editingPlan ? 'Save changes' : 'Save plan'}</Button>
        </form>
      </Modal>
    </div>
  );
}
