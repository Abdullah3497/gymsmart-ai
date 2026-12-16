import { useEffect, useMemo, useState } from 'react';
import { Minus, Plus, Printer, ShoppingBag, Trash2 } from 'lucide-react';
import api from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useToast } from '../context/ToastContext.jsx';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Modal,
  PageHeader,
  Select,
  pkr,
} from '../components/ui.jsx';

const CATEGORIES = ['supplements', 'drinks', 'accessories', 'merchandise', 'other'];

const createIdempotencyKey = () =>
  globalThis.crypto?.randomUUID?.() || `pos-${Date.now()}-${Math.random().toString(36).slice(2)}`;

const EMPTY_PRODUCT = {
  name: '',
  sku: '',
  category: 'supplements',
  pricePkr: '',
  costPkr: 0,
  stockQty: 10,
  lowStockThreshold: 5,
};

export default function Pos() {
  const { gym } = useAuth();
  const toast = useToast();
  const [tab, setTab] = useState('checkout');
  const [products, setProducts] = useState([]);
  const [members, setMembers] = useState([]);
  const [sales, setSales] = useState({ items: [], summary: {}, page: 1, pages: 1 });
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('all');
  const [cart, setCart] = useState([]);
  const [checkout, setCheckout] = useState({
    memberId: '',
    customerName: '',
    discountPkr: 0,
    paymentMethod: gym?.paymentMethods?.[0] || 'cash',
    notes: '',
    idempotencyKey: createIdempotencyKey(),
  });
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(null);
  const [productModal, setProductModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState(null);
  const [productForm, setProductForm] = useState(EMPTY_PRODUCT);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const paymentMethods = gym?.paymentMethods?.length
    ? gym.paymentMethods
    : ['cash', 'bank_transfer', 'jazzcash', 'easypaisa'];

  async function loadAll() {
    const [{ data: prodList }, { data: saleData }] = await Promise.all([
      api.get('/pos/products', { params: { includeInactive: 'true' } }),
      api.get('/pos/sales'),
    ]);
    setProducts(prodList);
    setSales(saleData);
    try {
      const { data: memRes } = await api.get('/members', { params: { limit: 100 } });
      setMembers(memRes.items || []);
    } catch {
      // Staff with POS but without members permission can still make walk-in sales
    }
  }

  useEffect(() => {
    loadAll().catch((err) => toast.error(err.response?.data?.message || 'Failed to load POS'));
  }, []);

  const filteredProducts = useMemo(() => {
    const term = q.trim().toLowerCase();
    return products.filter((p) => {
      if (tab === 'checkout' && !p.isActive) return false;
      if (cat !== 'all' && p.category !== cat) return false;
      if (!term) return true;
      return p.name.toLowerCase().includes(term) || (p.sku || '').toLowerCase().includes(term);
    });
  }, [products, q, cat, tab]);

  const subtotal = useMemo(
    () => cart.reduce((sum, item) => sum + item.pricePkr * item.quantity, 0),
    [cart]
  );
  const discount = Math.max(0, Number(checkout.discountPkr) || 0);
  const total = Math.max(0, subtotal - discount);

  function addToCart(product) {
    if (product.stockQty <= 0) {
      toast.error(`${product.name} is out of stock`);
      return;
    }
    setCart((current) => {
      const found = current.find((item) => item.productId === product._id);
      if (found) {
        if (found.quantity >= product.stockQty) {
          toast.error(`Only ${product.stockQty} in stock`);
          return current;
        }
        return current.map((item) =>
          item.productId === product._id ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [
        ...current,
        {
          productId: product._id,
          name: product.name,
          pricePkr: product.pricePkr,
          maxStock: product.stockQty,
          quantity: 1,
        },
      ];
    });
  }

  function updateQty(productId, delta) {
    setCart((current) =>
      current
        .map((item) => {
          if (item.productId !== productId) return item;
          const next = item.quantity + delta;
          if (next > item.maxStock) {
            toast.error(`Only ${item.maxStock} in stock`);
            return item;
          }
          return { ...item, quantity: next };
        })
        .filter((item) => item.quantity > 0)
    );
  }

  async function completeSale(e) {
    e.preventDefault();
    if (!cart.length || busy) return;
    setBusy(true);
    try {
      const { data } = await api.post('/pos/sales', {
        items: cart.map((c) => ({ productId: c.productId, quantity: c.quantity })),
        memberId: checkout.memberId || undefined,
        customerName: checkout.customerName || undefined,
        discountPkr: discount,
        paymentMethod: checkout.paymentMethod,
        notes: checkout.notes,
        idempotencyKey: checkout.idempotencyKey,
      });
      toast.success(`Sale ${data.sale.receiptNumber} recorded`);
      setReceipt(data.sale);
      setCart([]);
      setCheckout({
        memberId: '',
        customerName: '',
        discountPkr: 0,
        paymentMethod: paymentMethods[0] || 'cash',
        notes: '',
        idempotencyKey: createIdempotencyKey(),
      });
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not complete sale');
    } finally {
      setBusy(false);
    }
  }

  function openProductModal(prod = null) {
    setEditingProduct(prod);
    setProductForm(
      prod
        ? {
            name: prod.name,
            sku: prod.sku || '',
            category: prod.category,
            pricePkr: prod.pricePkr,
            costPkr: prod.costPkr || 0,
            stockQty: prod.stockQty,
            lowStockThreshold: prod.lowStockThreshold ?? 5,
          }
        : { ...EMPTY_PRODUCT }
    );
    setProductModal(true);
  }

  return (
    <div>
      <PageHeader
        title="Gym POS & Merchandise"
        subtitle="Supplements, drinks, accessories, inventory & printable receipts"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant={tab === 'checkout' ? 'primary' : 'secondary'} onClick={() => setTab('checkout')}>
              POS Checkout
            </Button>
            <Button variant={tab === 'products' ? 'primary' : 'secondary'} onClick={() => setTab('products')}>
              Products & Stock
            </Button>
            <Button variant={tab === 'history' ? 'primary' : 'secondary'} onClick={() => setTab('history')}>
              Sales History
            </Button>
          </div>
        }
      />

      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs uppercase text-slate-500">Today POS sales</p>
          <p className="font-display text-2xl">{pkr(sales.summary?.todayTotal || 0)}</p>
          <p className="text-xs text-slate-500">{sales.summary?.todayCount || 0} receipts</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs uppercase text-slate-500">This month POS sales</p>
          <p className="font-display text-2xl">{pkr(sales.summary?.monthTotal || 0)}</p>
          <p className="text-xs text-slate-500">{sales.summary?.monthCount || 0} receipts</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs uppercase text-slate-500">Low stock alerts</p>
          <p className="font-display text-2xl">
            {products.filter((p) => p.isActive && p.stockQty <= p.lowStockThreshold).length}
          </p>
          <p className="text-xs text-slate-500">Active items at or below threshold</p>
        </Card>
      </div>

      {tab === 'checkout' && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            <div className="grid gap-3 sm:grid-cols-2">
              <Input
                id="pos-search"
                label="Search products"
                placeholder="Name or SKU…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <Select id="pos-cat" label="Category" value={cat} onChange={(e) => setCat(e.target.value)}>
                <option value="all">All categories</option>
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </Select>
            </div>
            {filteredProducts.length === 0 ? (
              <Card className="p-8 text-center text-sm text-slate-500">
                No active products match. Add products in the Products & Stock tab.
              </Card>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {filteredProducts.map((p) => (
                  <Card key={p._id} className="flex flex-col justify-between p-4">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-medium">{p.name}</h3>
                        <Badge tone={p.stockQty <= 0 ? 'red' : p.stockQty <= p.lowStockThreshold ? 'amber' : 'green'}>
                          {p.stockQty} left
                        </Badge>
                      </div>
                      <p className="text-xs capitalize text-slate-500">
                        {p.category} {p.sku ? `· ${p.sku}` : ''}
                      </p>
                      <p className="mt-2 font-display text-xl">{pkr(p.pricePkr)}</p>
                    </div>
                    <Button
                      className="mt-3 w-full"
                      variant="secondary"
                      disabled={p.stockQty <= 0}
                      onClick={() => addToCart(p)}
                    >
                      <ShoppingBag size={15} /> Add to cart
                    </Button>
                  </Card>
                ))}
              </div>
            )}
          </div>

          <Card className="p-5 lg:col-span-5">
            <h2 className="font-semibold">Current Sale Cart</h2>
            {cart.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">Select products from the left to start a sale.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {cart.map((item) => (
                  <li key={item.productId} className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2 text-sm dark:border-slate-800">
                    <div>
                      <p className="font-medium">{item.name}</p>
                      <p className="text-xs text-slate-500">{pkr(item.pricePkr)} each</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => updateQty(item.productId, -1)} className="rounded border p-1">
                        <Minus size={12} />
                      </button>
                      <span className="w-6 text-center font-medium">{item.quantity}</span>
                      <button type="button" onClick={() => updateQty(item.productId, 1)} className="rounded border p-1">
                        <Plus size={12} />
                      </button>
                      <span className="w-20 text-right font-medium">{pkr(item.pricePkr * item.quantity)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <form className="mt-5 space-y-3" onSubmit={completeSale}>
              {members.length > 0 && (
                <Select
                  id="pos-member"
                  label="Link to member (optional)"
                  value={checkout.memberId}
                  onChange={(e) => setCheckout({ ...checkout, memberId: e.target.value })}
                >
                  <option value="">Walk-in customer</option>
                  {members.map((m) => (
                    <option key={m._id} value={m._id}>
                      {m.fullName} ({m.memberCode})
                    </option>
                  ))}
                </Select>
              )}
              {!checkout.memberId && (
                <Input
                  id="pos-cust"
                  label="Customer name (optional)"
                  placeholder="Walk-in customer"
                  value={checkout.customerName}
                  onChange={(e) => setCheckout({ ...checkout, customerName: e.target.value })}
                />
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Input
                  id="pos-disc"
                  label="Discount (PKR)"
                  type="number"
                  min="0"
                  max={subtotal}
                  value={checkout.discountPkr}
                  onChange={(e) => setCheckout({ ...checkout, discountPkr: e.target.value })}
                />
                <Select
                  id="pos-method"
                  label="Payment method"
                  value={checkout.paymentMethod}
                  onChange={(e) => setCheckout({ ...checkout, paymentMethod: e.target.value })}
                >
                  {paymentMethods.map((m) => (
                    <option key={m} value={m}>
                      {m.replace(/_/g, ' ').toUpperCase()}
                    </option>
                  ))}
                </Select>
              </div>
              <Input
                id="pos-notes"
                label="Notes (optional)"
                value={checkout.notes}
                onChange={(e) => setCheckout({ ...checkout, notes: e.target.value })}
              />
              <div className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800">
                <div className="flex justify-between">
                  <span>Subtotal</span>
                  <span>{pkr(subtotal)}</span>
                </div>
                <div className="flex justify-between text-slate-500">
                  <span>Discount</span>
                  <span>- {pkr(discount)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1 text-base font-bold dark:border-slate-700">
                  <span>Total</span>
                  <span>{pkr(total)}</span>
                </div>
              </div>
              <Button className="w-full" disabled={busy || cart.length === 0 || discount > subtotal}>
                {busy ? 'Processing sale…' : `Complete sale (${pkr(total)})`}
              </Button>
            </form>
          </Card>
        </div>
      )}

      {tab === 'products' && (
        <div>
          <div className="mb-4 flex justify-end">
            <Button onClick={() => openProductModal()}>Add product</Button>
          </div>
          <Card className="overflow-x-auto">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
                <tr>
                  <th className="px-4 py-3">Product</th>
                  <th>Category</th>
                  <th>Price</th>
                  <th>Stock</th>
                  <th>Status</th>
                  <th className="px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p._id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-4 py-3 font-medium">
                      {p.name}
                      {p.sku && <span className="block text-xs text-slate-500">{p.sku}</span>}
                    </td>
                    <td className="capitalize">{p.category}</td>
                    <td>{pkr(p.pricePkr)}</td>
                    <td>
                      <div className="flex items-center gap-2">
                        <Badge tone={p.stockQty <= 0 ? 'red' : p.stockQty <= p.lowStockThreshold ? 'amber' : 'green'}>
                          {p.stockQty}
                        </Badge>
                        <button
                          type="button"
                          className="rounded border px-2 py-0.5 text-xs hover:bg-slate-100"
                          onClick={async () => {
                            await api.patch(`/pos/products/${p._id}`, { stockDelta: 5 });
                            toast.success(`Restocked +5 ${p.name}`);
                            loadAll();
                          }}
                        >
                          +5
                        </button>
                      </div>
                    </td>
                    <td>
                      <Badge tone={p.isActive ? 'green' : 'slate'}>{p.isActive ? 'Active' : 'Inactive'}</Badge>
                    </td>
                    <td className="space-x-2 px-4 text-right">
                      <Button variant="secondary" onClick={() => openProductModal(p)}>
                        Edit
                      </Button>
                      <button type="button" className="text-red-600" onClick={() => setDeleteTarget(p)}>
                        <Trash2 size={15} className="inline" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === 'history' && (
        <Card className="overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800">
              <tr>
                <th className="px-4 py-3">Receipt #</th>
                <th>Customer</th>
                <th>Items</th>
                <th>Total</th>
                <th>Method</th>
                <th>Sold By</th>
                <th>Date</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sales.items.map((s) => (
                <tr key={s._id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3 font-medium">{s.receiptNumber}</td>
                  <td>
                    {s.member ? `${s.member.fullName} (${s.member.memberCode})` : s.customerName}
                  </td>
                  <td>{s.items.map((i) => `${i.name} ×${i.quantity}`).join(', ')}</td>
                  <td className="font-medium">{pkr(s.totalPkr)}</td>
                  <td className="capitalize">{s.paymentMethod.replace(/_/g, ' ')}</td>
                  <td>{s.soldBy?.name || '—'}</td>
                  <td>{new Date(s.soldAt).toLocaleString('en-PK')}</td>
                  <td className="px-3">
                    <Button variant="secondary" onClick={() => setReceipt(s)}>
                      <Printer size={14} /> Receipt
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={productModal} title={editingProduct ? 'Edit product' : 'Add product'} onClose={() => setProductModal(false)}>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              const payload = {
                ...productForm,
                pricePkr: Number(productForm.pricePkr),
                costPkr: Number(productForm.costPkr || 0),
                stockQty: Number(productForm.stockQty),
                lowStockThreshold: Number(productForm.lowStockThreshold || 5),
              };
              if (editingProduct) {
                await api.patch(`/pos/products/${editingProduct._id}`, payload);
                toast.success('Product updated');
              } else {
                await api.post('/pos/products', payload);
                toast.success('Product created');
              }
              setProductModal(false);
              await loadAll();
            } catch (err) {
              toast.error(err.response?.data?.message || 'Could not save product');
            }
          }}
        >
          <Input id="pr-n" label="Product name" value={productForm.name} onChange={(e) => setProductForm({ ...productForm, name: e.target.value })} required />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input id="pr-sku" label="SKU (optional)" value={productForm.sku} onChange={(e) => setProductForm({ ...productForm, sku: e.target.value })} />
            <Select id="pr-c" label="Category" value={productForm.category} onChange={(e) => setProductForm({ ...productForm, category: e.target.value })}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input id="pr-p" label="Selling price (PKR)" type="number" min="0" value={productForm.pricePkr} onChange={(e) => setProductForm({ ...productForm, pricePkr: e.target.value })} required />
            <Input id="pr-cost" label="Cost (PKR)" type="number" min="0" value={productForm.costPkr} onChange={(e) => setProductForm({ ...productForm, costPkr: e.target.value })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input id="pr-st" label="Stock quantity" type="number" min="0" value={productForm.stockQty} onChange={(e) => setProductForm({ ...productForm, stockQty: e.target.value })} required />
            <Input id="pr-th" label="Low-stock alert at" type="number" min="0" value={productForm.lowStockThreshold} onChange={(e) => setProductForm({ ...productForm, lowStockThreshold: e.target.value })} />
          </div>
          <Button className="w-full">{editingProduct ? 'Save changes' : 'Create product'}</Button>
        </form>
      </Modal>

      <Modal open={Boolean(receipt)} title={`Receipt ${receipt?.receiptNumber || ''}`} onClose={() => setReceipt(null)}>
        {receipt && (
          <div className="space-y-4 text-sm">
            <div className="border-b border-dashed border-slate-300 pb-3 text-center">
              <p className="font-display text-lg">{gym?.name || 'GymSmart AI'}</p>
              {gym?.address && <p className="text-xs text-slate-500">{gym.address}</p>}
              <p className="mt-1 text-xs text-slate-500">
                Receipt {receipt.receiptNumber} · {new Date(receipt.soldAt).toLocaleString('en-PK')}
              </p>
            </div>
            <p>
              <strong>Customer:</strong>{' '}
              {receipt.member ? `${receipt.member.fullName} (${receipt.member.memberCode})` : receipt.customerName}
            </p>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b">
                  <th className="py-1">Item</th>
                  <th>Qty</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {receipt.items.map((item, idx) => (
                  <tr key={idx} className="border-b border-slate-100">
                    <td className="py-1.5">{item.name}</td>
                    <td>{item.quantity} × {pkr(item.unitPricePkr)}</td>
                    <td className="text-right">{pkr(item.lineTotalPkr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="space-y-1 border-t pt-2">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span>{pkr(receipt.subtotalPkr)}</span>
              </div>
              {receipt.discountPkr > 0 && (
                <div className="flex justify-between text-slate-500">
                  <span>Discount</span>
                  <span>- {pkr(receipt.discountPkr)}</span>
                </div>
              )}
              <div className="flex justify-between text-base font-bold">
                <span>Total Paid ({receipt.paymentMethod.replace(/_/g, ' ')})</span>
                <span>{pkr(receipt.totalPkr)}</span>
              </div>
            </div>
            <div className="flex justify-end gap-2 print:hidden">
              <Button variant="secondary" onClick={() => setReceipt(null)}>Close</Button>
              <Button onClick={() => window.print()}>
                <Printer size={15} /> Print receipt
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove product?"
        body={`Remove ${deleteTarget?.name} from active POS catalog? If it has sales history, it will be deactivated instead.`}
        confirmLabel="Remove"
        danger
        onClose={() => setDeleteTarget(null)}
        onConfirm={async () => {
          await api.delete(`/pos/products/${deleteTarget._id}`);
          toast.success('Product updated');
          setDeleteTarget(null);
          loadAll();
        }}
      />
    </div>
  );
}
