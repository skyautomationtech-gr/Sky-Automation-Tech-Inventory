import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;

function check(label: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${label}`);
  } catch (err: any) {
    failed += 1;
    console.error(`FAIL: ${label} -> ${err?.message || err}`);
  }
}

const proposedPath = path.resolve('PROPOSED_firestore.rules');
const livePath = path.resolve('firestore.rules');
const proposedRules = fs.readFileSync(proposedPath, 'utf8');
const liveRules = fs.existsSync(livePath) ? fs.readFileSync(livePath, 'utf8') : '';

const WEB_BOT_EMAIL = 'gadgetzu-web-bot@skyautomationtech.com';
const BD_PHONE_RE = /^01[3-9][0-9]{8}$/;
const SERVER_TIME = Symbol('request.time');

type MockRole = 'anon' | 'customer' | 'staff' | 'bot_ok' | 'bot_google' | 'bot_wrong_email' | 'admin' | 'super_admin';

interface MockAuth {
  uid: string;
  token: {
    email?: string;
    firebase?: { sign_in_provider?: string };
  };
  role: MockRole;
}

function makeAuth(role: MockRole): MockAuth | null {
  switch (role) {
    case 'anon':
      return null;
    case 'customer':
      return { uid: 'cust_1', token: { email: 'buyer@gmail.com', firebase: { sign_in_provider: 'google.com' } }, role };
    case 'staff':
      return { uid: 'staff_1', token: { email: 'staff@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'bot_ok':
      return { uid: 'bot_1', token: { email: WEB_BOT_EMAIL, firebase: { sign_in_provider: 'password' } }, role };
    case 'bot_google':
      return { uid: 'bot_g', token: { email: WEB_BOT_EMAIL, firebase: { sign_in_provider: 'google.com' } }, role };
    case 'bot_wrong_email':
      return { uid: 'bot_x', token: { email: 'fake-bot@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'admin':
      return { uid: 'admin_1', token: { email: 'admin@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'super_admin':
      return { uid: 'super_1', token: { email: 'owner@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
  }
}

function isWebBot(auth: MockAuth | null): boolean {
  return (
    auth !== null &&
    typeof auth.token.email === 'string' &&
    auth.token.email === WEB_BOT_EMAIL &&
    auth.token.firebase?.sign_in_provider === 'password'
  );
}

function isAdmin(auth: MockAuth | null): boolean {
  return auth?.role === 'admin' || auth?.role === 'super_admin';
}

function isSuperAdmin(auth: MockAuth | null): boolean {
  return auth?.role === 'super_admin';
}

function isActiveInternalUser(auth: MockAuth | null): boolean {
  return auth?.role === 'staff' || auth?.role === 'admin' || auth?.role === 'super_admin';
}

function hasExactKeys(obj: Record<string, any>, required: string[], allowed: string[]): boolean {
  const keys = Object.keys(obj);
  return required.every((k) => keys.includes(k)) && keys.every((k) => allowed.includes(k));
}

function isValidCustomer(c: any): boolean {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  if (!hasExactKeys(c, ['name', 'phone', 'address', 'district'], ['name', 'phone', 'address', 'district', 'area', 'note'])) {
    return false;
  }
  return (
    typeof c.name === 'string' && c.name.length >= 2 && c.name.length <= 80 &&
    typeof c.phone === 'string' && BD_PHONE_RE.test(c.phone) &&
    typeof c.address === 'string' && c.address.length >= 5 && c.address.length <= 300 &&
    typeof c.district === 'string' && c.district.length >= 1 && c.district.length <= 40 &&
    (!('area' in c) || (typeof c.area === 'string' && c.area.length <= 40)) &&
    (!('note' in c) || (typeof c.note === 'string' && c.note.length <= 300))
  );
}

function isValidItem(item: any): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  if (!hasExactKeys(item, ['productId', 'variantId', 'name', 'variantName', 'qty', 'unitPrice'], ['productId', 'variantId', 'name', 'variantName', 'qty', 'unitPrice'])) {
    return false;
  }
  return (
    typeof item.productId === 'string' && item.productId.length >= 1 && item.productId.length <= 128 &&
    typeof item.variantId === 'string' && item.variantId.length >= 1 && item.variantId.length <= 128 &&
    typeof item.name === 'string' && item.name.length >= 1 && item.name.length <= 140 &&
    typeof item.variantName === 'string' && item.variantName.length >= 1 && item.variantName.length <= 80 &&
    typeof item.qty === 'number' && Number.isInteger(item.qty) && item.qty >= 1 && item.qty <= 99 &&
    typeof item.unitPrice === 'number' && item.unitPrice >= 0
  );
}

function isValidPayment(p: any): boolean {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return false;
  if (!hasExactKeys(p, ['method', 'status', 'amountClaimed'], ['method', 'status', 'senderNumber', 'trxId', 'amountClaimed'])) {
    return false;
  }
  return (
    typeof p.method === 'string' && p.method.length >= 1 && p.method.length <= 20 &&
    p.status === 'pending' &&
    (!('senderNumber' in p) || (typeof p.senderNumber === 'string' && p.senderNumber.length <= 15)) &&
    (!('trxId' in p) || (typeof p.trxId === 'string' && p.trxId.length <= 32)) &&
    typeof p.amountClaimed === 'number' && p.amountClaimed >= 0
  );
}

function isValidWebOrderCreate(data: Record<string, any>, orderId: string): boolean {
  const keys = [
    'id', 'orderNo', 'status', 'createdAt', 'subBrand', 'customer',
    'items', 'subtotal', 'deliveryCharge', 'discount', 'total',
    'payment', 'source', 'clientHash',
  ];
  if (!hasExactKeys(data, keys, keys)) return false;
  return (
    data.id === orderId &&
    typeof data.orderNo === 'string' && data.orderNo.length >= 1 && data.orderNo.length <= 40 &&
    data.status === 'new' &&
    data.createdAt === SERVER_TIME &&
    (data.subBrand === 'GZ' || data.subBrand === 'RTX') &&
    isValidCustomer(data.customer) &&
    Array.isArray(data.items) && data.items.length >= 1 && data.items.length <= 30 &&
    isValidItem(data.items[0]) &&
    isValidItem(data.items[data.items.length - 1]) &&
    typeof data.subtotal === 'number' && data.subtotal >= 0 &&
    typeof data.deliveryCharge === 'number' && data.deliveryCharge >= 0 &&
    typeof data.discount === 'number' && data.discount === 0 &&
    typeof data.total === 'number' && data.total >= 0 &&
    isValidPayment(data.payment) &&
    data.source === 'web' &&
    typeof data.clientHash === 'string' && data.clientHash.length >= 1 && data.clientHash.length <= 128
  );
}

function makeValidOrder(overrides: Record<string, any> = {}, orderId = 'web_order_001'): Record<string, any> {
  return {
    id: orderId,
    orderNo: 'GZ-WEB-1001',
    status: 'new',
    createdAt: SERVER_TIME,
    subBrand: 'GZ',
    customer: {
      name: 'Rakib Hasan',
      phone: '01712345678',
      address: 'House 12, Road 4, Mirpur 10',
      district: 'Dhaka',
      area: 'Mirpur',
      note: 'Call before delivery',
    },
    items: [
      {
        productId: 'prod_001',
        variantId: 'var_black',
        name: 'Ugreen 65W GaN Charger',
        variantName: 'Space Black',
        qty: 2,
        unitPrice: 2850,
      },
    ],
    subtotal: 5700,
    deliveryCharge: 70,
    discount: 0,
    total: 5770,
    payment: {
      method: 'bkash',
      status: 'pending',
      senderNumber: '01712345678',
      trxId: 'TXN987654321',
      amountClaimed: 5770,
    },
    source: 'web',
    clientHash: 'a1b2c3d4e5f6',
    ...overrides,
  };
}

function canPublicCatalog(auth: MockAuth | null, op: 'get' | 'list' | 'create' | 'update' | 'delete'): boolean {
  if (op === 'get' || op === 'list') return true;
  return isAdmin(auth);
}

function canWebConfigSettings(auth: MockAuth | null, op: 'get' | 'list' | 'write'): boolean {
  if (op === 'get') return true;
  if (op === 'list') return false;
  return isAdmin(auth);
}

function canWebConfigVisibility(auth: MockAuth | null, op: 'read' | 'write'): boolean {
  void op;
  return isAdmin(auth);
}

function canWebOrder(
  auth: MockAuth | null,
  op: 'create' | 'get' | 'list' | 'update' | 'delete',
  orderId = 'web_order_001',
  data?: Record<string, any>,
  existing?: Record<string, any>
): boolean {
  if (op === 'create') {
    return isWebBot(auth) && /^[A-Za-z0-9_-]{1,128}$/.test(orderId) && !!data && isValidWebOrderCreate(data, orderId);
  }
  if (op === 'get') return isWebBot(auth) || isAdmin(auth);
  if (op === 'list') return isAdmin(auth);
  if (op === 'update') {
    if (!isAdmin(auth) || !data || !existing) return false;
    const allowedAffected = new Set([
      'status', 'paymentStatus', 'adminNote', 'confirmedAt',
      'confirmedBy', 'linkedOrderId', 'updatedAt', 'updatedBy',
    ]);
    const validStatuses = new Set(['new', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled', 'rejected']);
    const allKeys = new Set([...Object.keys(existing), ...Object.keys(data)]);
    for (const k of allKeys) {
      if (existing[k] !== data[k] && !allowedAffected.has(k)) return false;
    }
    return validStatuses.has(data.status);
  }
  return isSuperAdmin(auth);
}

console.log('=== GadgetZu Proposed Firestore Rules Verification ===\n');

check('Static: PROPOSED_firestore.rules contains all GadgetZu storefront helpers and collections', () => {
  assert.ok(proposedRules.includes('function isWebBot()'));
  assert.ok(proposedRules.includes("request.auth.token.email == 'gadgetzu-web-bot@skyautomationtech.com'"));
  assert.ok(proposedRules.includes("request.auth.token.firebase.sign_in_provider == 'password'"));
  assert.ok(proposedRules.includes('function isValidWebOrderCreate(data, orderId)'));
  assert.ok(proposedRules.includes("'^01[3-9][0-9]{8}$'"));
  assert.ok(proposedRules.includes('data.discount is number && data.discount == 0'));
  assert.ok(proposedRules.includes('data.items.size() >= 1 && data.items.size() <= 30'));
  assert.ok(proposedRules.includes('item.qty is int && item.qty >= 1 && item.qty <= 99'));
  assert.ok(proposedRules.includes('match /public_catalog/{docId}'));
  assert.ok(proposedRules.includes('match /web_config/settings'));
  assert.ok(proposedRules.includes('match /web_config/visibility'));
  assert.ok(proposedRules.includes('match /web_orders/{orderId}'));
});

check('Static: GadgetZu rules block uses zero extra get()/exists() calls', () => {
  const startIdx = proposedRules.indexOf('GADGETZU PUBLIC STOREFRONT');
  assert.ok(startIdx > 0, 'Storefront marker missing');
  const blockWithoutComments = proposedRules
    .slice(startIdx)
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');
  assert.equal(/\b(get|exists)\s*\(/.test(blockWithoutComments), false, 'Storefront block must not call get() or exists()');
});

check('Static: live firestore.rules was NOT modified with storefront collections', () => {
  if (liveRules) {
    assert.equal(liveRules.includes('public_catalog'), false);
    assert.equal(liveRules.includes('web_orders'), false);
    assert.equal(liveRules.includes('web_config'), false);
  }
});

check('Unauthenticated access matrix', () => {
  const anon = makeAuth('anon');
  assert.equal(canPublicCatalog(anon, 'get'), true);
  assert.equal(canPublicCatalog(anon, 'list'), true);
  assert.equal(canPublicCatalog(anon, 'create'), false);
  assert.equal(canPublicCatalog(anon, 'update'), false);
  assert.equal(canPublicCatalog(anon, 'delete'), false);

  assert.equal(canWebConfigSettings(anon, 'get'), true);
  assert.equal(canWebConfigSettings(anon, 'list'), false);
  assert.equal(canWebConfigSettings(anon, 'write'), false);

  assert.equal(canWebConfigVisibility(anon, 'read'), false);
  assert.equal(canWebConfigVisibility(anon, 'write'), false);

  assert.equal(canWebOrder(anon, 'create', 'ord_1', makeValidOrder({}, 'ord_1')), false);
  assert.equal(canWebOrder(anon, 'get'), false);
  assert.equal(canWebOrder(anon, 'list'), false);
  assert.equal(canWebOrder(anon, 'delete'), false);
});

check('Customer and normal staff cannot create/list/update/delete web_orders or write catalog/config', () => {
  for (const role of ['customer', 'staff'] as MockRole[]) {
    const auth = makeAuth(role);
    assert.equal(canPublicCatalog(auth, 'update'), false);
    assert.equal(canWebConfigSettings(auth, 'write'), false);
    assert.equal(canWebConfigVisibility(auth, 'read'), false);
    assert.equal(canWebOrder(auth, 'create', 'ord_1', makeValidOrder({}, 'ord_1')), false);
    assert.equal(canWebOrder(auth, 'get'), false);
    assert.equal(canWebOrder(auth, 'list'), false);
    assert.equal(canWebOrder(auth, 'delete'), false);
  }
});

check('Bot can create valid web_order and get it; denied list/update/delete/writes/visibility/internal collections', () => {
  const bot = makeAuth('bot_ok');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder()), true);
  assert.equal(canWebOrder(bot, 'get'), true);
  assert.equal(canWebOrder(bot, 'list'), false);
  assert.equal(canWebOrder(bot, 'update', 'web_order_001', makeValidOrder({ status: 'confirmed' }), makeValidOrder()), false);
  assert.equal(canWebOrder(bot, 'delete'), false);
  assert.equal(canPublicCatalog(bot, 'create'), false);
  assert.equal(canPublicCatalog(bot, 'update'), false);
  assert.equal(canWebConfigSettings(bot, 'write'), false);
  assert.equal(canWebConfigVisibility(bot, 'read'), false);
  assert.equal(isActiveInternalUser(bot), false, 'Bot must never satisfy active internal user check');
});

check('Bot validation rejects malformed/tampered orders and wrong auth provider/email', () => {
  const bot = makeAuth('bot_ok');
  const base = makeValidOrder();

  assert.equal(canWebOrder(makeAuth('bot_google'), 'create', 'web_order_001', base), false, 'google provider denied');
  assert.equal(canWebOrder(makeAuth('bot_wrong_email'), 'create', 'web_order_001', base), false, 'wrong email denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', { ...base, extraField: 1 }), false, 'extra key denied');
  const missingSource = { ...base };
  delete missingSource.source;
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', missingSource), false, 'missing key denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ id: 'different_id' })), false, 'id mismatch denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ status: 'confirmed' })), false, 'status != new denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ createdAt: Date.now() })), false, 'client timestamp denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ discount: 100 })), false, 'discount != 0 denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ subBrand: 'SAT' })), false, 'subBrand SAT denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ source: 'pos' })), false, 'source != web denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ items: [] })), false, '0 items denied');
  assert.equal(
    canWebOrder(
      bot,
      'create',
      'web_order_001',
      makeValidOrder({ items: Array.from({ length: 31 }, () => base.items[0]) })
    ),
    false,
    '31 items denied'
  );
  assert.equal(
    canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ items: [{ ...base.items[0], qty: 1.5 }] })),
    false,
    'float qty denied'
  );
  assert.equal(
    canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ items: [{ ...base.items[0], qty: 100 }] })),
    false,
    'qty 100 denied'
  );
  assert.equal(
    canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ payment: { ...base.payment, status: 'paid' } })),
    false,
    'payment.status != pending denied'
  );

  for (const badPhone of ['0171234567', '02712345678', '01212345678', '01712345abc', '8801712345678']) {
    assert.equal(
      canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ customer: { ...base.customer, phone: badPhone } })),
      false,
      `invalid phone ${badPhone} denied`
    );
  }
});

check('Admin and Super Admin permissions on web_orders, public_catalog, and web_config', () => {
  const admin = makeAuth('admin');
  const superAdmin = makeAuth('super_admin');
  const existing = makeValidOrder();

  assert.equal(canPublicCatalog(admin, 'create'), true);
  assert.equal(canWebConfigSettings(admin, 'write'), true);
  assert.equal(canWebConfigVisibility(admin, 'read'), true);
  assert.equal(canWebConfigVisibility(admin, 'write'), true);

  assert.equal(canWebOrder(admin, 'get'), true);
  assert.equal(canWebOrder(admin, 'list'), true);
  assert.equal(
    canWebOrder(
      admin,
      'update',
      'web_order_001',
      { ...existing, status: 'confirmed', paymentStatus: 'verified', adminNote: 'OK', updatedAt: 123, updatedBy: 'admin_1' },
      existing
    ),
    true
  );
  assert.equal(
    canWebOrder(admin, 'update', 'web_order_001', { ...existing, total: 1 }, existing),
    false,
    'admin cannot tamper total via update'
  );
  assert.equal(
    canWebOrder(admin, 'update', 'web_order_001', { ...existing, discount: 500 }, existing),
    false,
    'admin cannot tamper discount via update'
  );
  assert.equal(
    canWebOrder(admin, 'update', 'web_order_001', { ...existing, status: 'bogus' }, existing),
    false,
    'invalid status denied'
  );
  assert.equal(canWebOrder(admin, 'delete'), false, 'admin cannot delete web_order');
  assert.equal(canWebOrder(superAdmin, 'delete'), true, 'superAdmin can delete web_order');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
