import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { Gym, Member, PosSale, Product } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { escapeRegex } from '../middleware/validate.js';
import { logActivity } from '../services/activity.js';
import { alertIfLowStock } from '../services/stockAlerts.js';
import { isAllowedPaymentMethod, normalizePaymentMethod, PAYMENT_METHODS } from '../services/paymentLedger.js';
import { endOfDay, startOfDay, startOfMonth, endOfMonth } from '../utils/dates.js';

const PRODUCT_CATEGORIES = ['supplements', 'drinks', 'accessories', 'merchandise', 'other'];

export const listProducts = asyncHandler(async (req, res) => {
  const { category, q, includeInactive } = req.query;
  const filter = { gym: req.gymId };
  if (includeInactive !== 'true') filter.isActive = true;
  if (category && category !== 'all') filter.category = category;
  if (q) {
    const safeQ = escapeRegex(q);
    filter.$or = [
      { name: { $regex: safeQ, $options: 'i' } },
      { sku: { $regex: safeQ, $options: 'i' } },
    ];
  }
  const products = await Product.find(filter).sort({ isActive: -1, name: 1 });
  res.json(products);
});

export const createProduct = asyncHandler(async (req, res) => {
  const {
    name,
    sku = '',
    category = 'other',
    pricePkr,
    costPkr = 0,
    stockQty = 0,
    lowStockThreshold = 5,
    isActive = true,
  } = req.body || {};
  const cleanName = String(name || '').trim();
  if (!cleanName || pricePkr === undefined) {
    throw new AppError('Product name and price are required', 400);
  }
  if (!PRODUCT_CATEGORIES.includes(category)) {
    throw new AppError('Invalid product category', 400);
  }
  const price = Number(pricePkr);
  const cost = Number(costPkr);
  const stock = Number(stockQty);
  const threshold = Number(lowStockThreshold);
  if (!Number.isFinite(price) || price < 0 || !Number.isFinite(cost) || cost < 0) {
    throw new AppError('Price and cost must be valid non-negative numbers', 400);
  }
  if (!Number.isInteger(stock) || stock < 0 || !Number.isInteger(threshold) || threshold < 0) {
    throw new AppError('Stock quantity and low-stock threshold must be non-negative integers', 400);
  }

  const product = await Product.create({
    gym: req.gymId,
    name: cleanName,
    sku: String(sku || '').trim().slice(0, 60),
    category,
    pricePkr: price,
    costPkr: cost,
    stockQty: stock,
    lowStockThreshold: threshold,
    isActive: Boolean(isActive),
  });

  await logActivity(req.gymId, req.user._id, 'Created POS product', 'Product', product._id, {
    name: product.name,
  });
  res.status(201).json(product);
});

export const updateProduct = asyncHandler(async (req, res) => {
  const product = await Product.findOne({ _id: req.params.id, gym: req.gymId });
  if (!product) throw new AppError('Product not found', 404);
  const stockBefore = product.stockQty;

  const { name, sku, category, pricePkr, costPkr, stockQty, stockDelta, lowStockThreshold, isActive } =
    req.body || {};

  if (name !== undefined) {
    const cleanName = String(name).trim();
    if (!cleanName) throw new AppError('Product name is required', 400);
    product.name = cleanName;
  }
  if (sku !== undefined) product.sku = String(sku).trim().slice(0, 60);
  if (category !== undefined) {
    if (!PRODUCT_CATEGORIES.includes(category)) throw new AppError('Invalid product category', 400);
    product.category = category;
  }
  if (pricePkr !== undefined) {
    const price = Number(pricePkr);
    if (!Number.isFinite(price) || price < 0) throw new AppError('Invalid price', 400);
    product.pricePkr = price;
  }
  if (costPkr !== undefined) {
    const cost = Number(costPkr);
    if (!Number.isFinite(cost) || cost < 0) throw new AppError('Invalid cost', 400);
    product.costPkr = cost;
  }
  if (stockQty !== undefined) {
    const stock = Number(stockQty);
    if (!Number.isInteger(stock) || stock < 0) throw new AppError('Stock must be a non-negative integer', 400);
    product.stockQty = stock;
  } else if (stockDelta !== undefined) {
    const delta = Number(stockDelta);
    if (!Number.isInteger(delta)) throw new AppError('Stock adjustment must be an integer', 400);
    if (product.stockQty + delta < 0) throw new AppError('Stock cannot become negative', 400);
    product.stockQty += delta;
  }
  if (lowStockThreshold !== undefined) {
    const threshold = Number(lowStockThreshold);
    if (!Number.isInteger(threshold) || threshold < 0) {
      throw new AppError('Low-stock threshold must be a non-negative integer', 400);
    }
    product.lowStockThreshold = threshold;
  }
  if (isActive !== undefined) product.isActive = Boolean(isActive);

  await product.save();
  await alertIfLowStock({ gymId: req.gymId, product, before: stockBefore });
  await logActivity(req.gymId, req.user._id, 'Updated POS product', 'Product', product._id, {
    name: product.name,
    stockQty: product.stockQty,
  });
  res.json(product);
});

export const deleteProduct = asyncHandler(async (req, res) => {
  const product = await Product.findOne({ _id: req.params.id, gym: req.gymId });
  if (!product) throw new AppError('Product not found', 404);

  const usedInSale = await PosSale.exists({ gym: req.gymId, 'items.product': product._id });
  if (usedInSale) {
    product.isActive = false;
    await product.save();
    await logActivity(req.gymId, req.user._id, 'Deactivated POS product', 'Product', product._id);
    return res.json({ deactivated: true, product });
  }

  await product.deleteOne();
  await logActivity(req.gymId, req.user._id, 'Deleted POS product', 'Product', req.params.id);
  res.json({ deleted: true });
});

export const listSales = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 15));
  const filter = { gym: req.gymId };

  const [items, total, todayAgg, monthAgg] = await Promise.all([
    PosSale.find(filter)
      .populate('member', 'fullName memberCode phone')
      .populate('soldBy', 'name')
      .sort({ soldAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    PosSale.countDocuments(filter),
    PosSale.aggregate([
      { $match: { gym: req.gymId, soldAt: { $gte: startOfDay(), $lte: endOfDay() } } },
      { $group: { _id: null, total: { $sum: '$totalPkr' }, count: { $sum: 1 } } },
    ]),
    PosSale.aggregate([
      { $match: { gym: req.gymId, soldAt: { $gte: startOfMonth(), $lte: endOfMonth() } } },
      { $group: { _id: null, total: { $sum: '$totalPkr' }, count: { $sum: 1 } } },
    ]),
  ]);

  res.json({
    items,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    summary: {
      todayTotal: todayAgg[0]?.total || 0,
      todayCount: todayAgg[0]?.count || 0,
      monthTotal: monthAgg[0]?.total || 0,
      monthCount: monthAgg[0]?.count || 0,
    },
  });
});

export const getSale = asyncHandler(async (req, res) => {
  const sale = await PosSale.findOne({ _id: req.params.id, gym: req.gymId })
    .populate('member', 'fullName memberCode phone')
    .populate('soldBy', 'name')
    .populate('gym', 'name address city phone');
  if (!sale) throw new AppError('Sale receipt not found', 404);
  res.json(sale);
});

export const createSale = asyncHandler(async (req, res) => {
  const {
    items,
    memberId,
    customerName,
    discountPkr = 0,
    paymentMethod = 'cash',
    notes = '',
    idempotencyKey,
  } = req.body || {};

  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError('At least one product item is required', 400);
  }

  const key = idempotencyKey ? String(idempotencyKey).trim() : randomUUID();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
    throw new AppError('Invalid idempotency key', 400);
  }

  const existing = await PosSale.findOne({ gym: req.gymId, idempotencyKey: key })
    .populate('member', 'fullName memberCode phone')
    .populate('soldBy', 'name');
  if (existing) {
    return res.status(200).json({ sale: existing, duplicate: true });
  }

  const gym = await Gym.findById(req.gymId).select('paymentMethods');
  const allowedMethods = gym?.paymentMethods?.length ? gym.paymentMethods : PAYMENT_METHODS;
  const normalizedMethod = normalizePaymentMethod(paymentMethod);
  if (!isAllowedPaymentMethod(normalizedMethod, allowedMethods)) {
    throw new AppError('Payment method is invalid', 400);
  }

  let member = null;
  if (memberId) {
    if (!mongoose.isValidObjectId(memberId)) throw new AppError('Member not found', 404);
    member = await Member.findOne({ _id: memberId, gym: req.gymId, membershipStatus: { $ne: 'archived' } }).select(
      'fullName memberCode phone'
    );
    if (!member) throw new AppError('Member not found', 404);
  }

  // Merge duplicate product lines safely
  const qtyByProduct = new Map();
  for (const entry of items) {
    if (!entry?.productId || !mongoose.isValidObjectId(entry.productId)) {
      throw new AppError('Invalid product in cart', 400);
    }
    const qty = Number(entry.quantity);
    if (!Number.isInteger(qty) || qty < 1) {
      throw new AppError('Item quantity must be a positive integer', 400);
    }
    const idStr = String(entry.productId);
    qtyByProduct.set(idStr, (qtyByProduct.get(idStr) || 0) + qty);
  }

  const discount = Number(discountPkr);
  if (!Number.isFinite(discount) || discount < 0) {
    throw new AppError('Discount must be a non-negative number', 400);
  }

  // Atomically decrement stock for each item; rollback if any fails
  const decremented = [];
  const lineItems = [];
  try {
    for (const [productId, qty] of qtyByProduct.entries()) {
      const updated = await Product.findOneAndUpdate(
        { _id: productId, gym: req.gymId, isActive: true, stockQty: { $gte: qty } },
        { $inc: { stockQty: -qty } },
        { returnDocument: 'after' }
      );
      if (!updated) {
        const exists = await Product.findOne({ _id: productId, gym: req.gymId }).select('name isActive stockQty');
        if (!exists || !exists.isActive) {
          throw new AppError('Product not found or inactive', 404);
        }
        throw new AppError(`Insufficient stock for ${exists.name} (available: ${exists.stockQty})`, 409);
      }
      decremented.push({ productId: updated._id, qty, product: updated });
      const lineTotal = Math.round(updated.pricePkr * qty * 100) / 100;
      lineItems.push({
        product: updated._id,
        name: updated.name,
        quantity: qty,
        unitPricePkr: updated.pricePkr,
        lineTotalPkr: lineTotal,
      });
    }

    const subtotal = Math.round(lineItems.reduce((sum, item) => sum + item.lineTotalPkr, 0) * 100) / 100;
    if (discount > subtotal) {
      throw new AppError('Discount cannot exceed the subtotal', 400);
    }
    const total = Math.round((subtotal - discount) * 100) / 100;

    const seqGym = await Gym.findOneAndUpdate(
      { _id: req.gymId },
      { $inc: { posSeq: 1 } },
      { returnDocument: 'after' }
    );
    const receiptNumber = `POS-${String(seqGym.posSeq).padStart(4, '0')}`;

    const sale = await PosSale.create({
      gym: req.gymId,
      receiptNumber,
      member: member ? member._id : null,
      customerName: member ? member.fullName : String(customerName || 'Walk-in customer').trim().slice(0, 120),
      items: lineItems,
      subtotalPkr: subtotal,
      discountPkr: discount,
      totalPkr: total,
      paymentMethod: normalizedMethod,
      notes: String(notes || '').trim().slice(0, 500),
      idempotencyKey: key,
      soldBy: req.user._id,
      soldAt: new Date(),
    });

    await logActivity(req.gymId, req.user._id, 'Recorded POS sale', 'PosSale', sale._id, {
      receiptNumber,
      totalPkr: total,
    });
    for (const { product, qty } of decremented) {
      await alertIfLowStock({ gymId: req.gymId, product, before: product.stockQty + qty });
    }

    const populated = await PosSale.findById(sale._id)
      .populate('member', 'fullName memberCode phone')
      .populate('soldBy', 'name');
    res.status(201).json({ sale: populated, duplicate: false });
  } catch (error) {
    // Compensate decremented stock on failure
    for (const item of decremented) {
      await Product.updateOne(
        { _id: item.productId, gym: req.gymId },
        { $inc: { stockQty: item.qty } }
      );
    }
    if (error.code === 11000) {
      const duplicate = await PosSale.findOne({ gym: req.gymId, idempotencyKey: key })
        .populate('member', 'fullName memberCode phone')
        .populate('soldBy', 'name');
      if (duplicate) return res.status(200).json({ sale: duplicate, duplicate: true });
    }
    throw error;
  }
});
