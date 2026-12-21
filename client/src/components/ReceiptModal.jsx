import { Printer } from 'lucide-react';
import { Button, Modal, formatDate, pkr, statusLabel } from './ui.jsx';

/** Remaining balance on the receipt's membership as of now (null when not known). */
export const membershipBalance = (p) =>
  p.membership && typeof p.membership.paidTotalMinor === 'number'
    ? Math.max(0, (p.membership.complimentary ? 0 : p.membership.pricePkr || 0) - p.membership.paidTotalMinor / 100)
    : null;

/**
 * Printable, gym-branded payment receipt. Used by staff (Payments) and members (portal).
 * `member` is the fallback when the payment does not include its member (portal).
 */
export default function ReceiptModal({ receipt, gym, member, onClose }) {
  // Staff payments carry the member; portal payments do not, so the portal passes it in.
  const who = receipt && typeof receipt.member === 'object' && receipt.member ? receipt.member : member;
  return (
    <Modal open={Boolean(receipt)} title="Payment receipt" onClose={onClose}>
      {receipt && (
        <div className="space-y-4 text-sm">
          <div className="print-area rounded-xl border border-slate-200 p-5 dark:border-slate-700">
            <div className="flex items-start justify-between gap-4 border-b border-dashed border-slate-300 pb-4">
              <div className="flex items-center gap-3">
                {gym?.logoUrl && <img src={gym.logoUrl} alt="" className="h-12 w-12 rounded-lg object-cover" />}
                <div>
                  <p className="font-display text-lg">{gym?.name || 'GymSmart AI'}</p>
                  {(gym?.address || gym?.city) && <p className="text-xs text-slate-500">{[gym?.address, gym?.city].filter(Boolean).join(', ')}</p>}
                  {gym?.phone && <p className="text-xs text-slate-500">{gym.phone}</p>}
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs uppercase tracking-wide text-slate-500">Receipt</p>
                <p className="font-mono font-semibold">{receipt.receiptNo || '—'}</p>
                <p className="text-xs text-slate-500">{formatDate(receipt.paidAt)}</p>
              </div>
            </div>
            {receipt.voidedAt && (
              <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-center text-sm font-semibold uppercase tracking-wide text-red-700">
                {receipt.voidType === 'refund' ? 'Refunded' : 'Void'} — {receipt.voidReason}
              </p>
            )}
            <dl className="mt-4 space-y-1.5">
              <div className="flex justify-between"><dt className="text-slate-500">Member</dt><dd className="font-medium">{who?.fullName}{who?.memberCode ? ` (${who.memberCode})` : ''}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Plan</dt><dd>{receipt.plan?.name || 'Membership'}</dd></div>
              {receipt.membership?.startDate && (
                <div className="flex justify-between"><dt className="text-slate-500">Period</dt><dd>{formatDate(receipt.membership.startDate)} – {formatDate(receipt.membership.endDate)}</dd></div>
              )}
              <div className="flex justify-between"><dt className="text-slate-500">Membership fee</dt><dd>{pkr(receipt.amountDue)}</dd></div>
              {receipt.membership?.discountPkr > 0 && (
                <div className="flex justify-between"><dt className="text-slate-500">Discount applied</dt><dd>{pkr(receipt.membership.discountPkr)}</dd></div>
              )}
              <div className="flex justify-between border-t border-slate-100 pt-1.5 text-base dark:border-slate-800"><dt>Amount paid</dt><dd className="font-bold">{pkr(receipt.amountPaid)}</dd></div>
              <div className="flex justify-between"><dt className="text-slate-500">Method</dt><dd>{statusLabel(receipt.method)}</dd></div>
              {membershipBalance(receipt) !== null && (
                <div className="flex justify-between"><dt className="text-slate-500">Balance remaining (as of today)</dt><dd className="font-medium">{pkr(membershipBalance(receipt))}</dd></div>
              )}
              {receipt.recordedBy?.name && (
                <div className="flex justify-between"><dt className="text-slate-500">Received by</dt><dd>{receipt.recordedBy.name}</dd></div>
              )}
              {receipt.notes && <p className="pt-2 text-xs text-slate-500">Notes: {receipt.notes}</p>}
            </dl>
            <p className="mt-5 text-center text-xs text-slate-400">Thank you! Computer-generated receipt — no signature required.</p>
          </div>
          <div className="flex justify-end gap-2 print:hidden">
            <Button variant="secondary" onClick={onClose}>Close</Button>
            <Button onClick={() => window.print()}><Printer size={14} /> Print</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
