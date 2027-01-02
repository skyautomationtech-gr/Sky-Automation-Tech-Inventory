import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeWebStoreSettings, normalizeWebStoreVisibility } from '../src/firebase/webConfigDb';
import { WEB_BOT_UID_PLACEHOLDER } from '../src/types/webStore';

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

const WEB_BOT_UID = 'RKFDMcmFzPTCZTmVAxU0m1NpeTs2';
const WRONG_BOT_UID = 'WrongBotUid123456789012345678';
const BD_PHONE_RE = /^01[3-9][0-9]{8}$/;
const HTTPS_URL_RE = /^https:\/\/.*/;
const SERVER_TIME = Symbol('request.time');

type MockRole =
  | 'anon'
  | 'customer'
  | 'staff'
  | 'bot_ok'
  | 'bot_wrong_uid'
  | 'bot_google'
  | 'bot_email_only_wrong_uid'
  | 'admin'
  | 'super_admin';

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
      return { uid: WEB_BOT_UID, token: { email: 'bot@example.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'bot_wrong_uid':
      return { uid: WRONG_BOT_UID, token: { email: 'bot@example.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'bot_google':
      return { uid: WEB_BOT_UID, token: { email: 'bot@example.com', firebase: { sign_in_provider: 'google.com' } }, role };
    case 'bot_email_only_wrong_uid':
      return {
        uid: 'attacker_re_registered_uid',
        token: { email: 'gadgetzu-web-bot@skyautomationtech.com', firebase: { sign_in_provider: 'password' } },
        role,
      };
    case 'admin':
      return { uid: 'admin_1', token: { email: 'admin@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
    case 'super_admin':
      return { uid: 'super_1', token: { email: 'owner@skyautomationtech.com', firebase: { sign_in_provider: 'password' } }, role };
  }
}

function isWebBot(auth: MockAuth | null): boolean {
  return (
    auth !== null &&
    auth.uid === WEB_BOT_UID &&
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

function isValidWebStoreSettings(data: any): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const topKeys = ['enabled', 'cod', 'methods', 'banglaQr', 'delivery', 'contact', 'notice', 'updatedAt'];
  if (!hasExactKeys(data, topKeys, topKeys)) return false;
  if (typeof data.enabled !== 'boolean') return false;
  if (!data.cod || typeof data.cod !== 'object' || Array.isArray(data.cod)) return false;
  if (!hasExactKeys(data.cod, ['enabled'], ['enabled']) || typeof data.cod.enabled !== 'boolean') return false;
  if (!Array.isArray(data.methods) || data.methods.length > 20) return false;
  if (!data.banglaQr || typeof data.banglaQr !== 'object' || Array.isArray(data.banglaQr)) return false;
  if (!hasExactKeys(data.banglaQr, ['enabled', 'imageUrl', 'caption'], ['enabled', 'imageUrl', 'caption'])) return false;
  if (typeof data.banglaQr.enabled !== 'boolean') return false;
  if (typeof data.banglaQr.imageUrl !== 'string' || data.banglaQr.imageUrl.length > 500) return false;
  if (data.banglaQr.imageUrl !== '' && !HTTPS_URL_RE.test(data.banglaQr.imageUrl)) return false;
  if (typeof data.banglaQr.caption !== 'string' || data.banglaQr.caption.length > 100) return false;
  if (!data.delivery || typeof data.delivery !== 'object' || Array.isArray(data.delivery)) return false;
  if (!hasExactKeys(data.delivery, ['insideDhaka', 'outsideDhaka', 'freeAbove'], ['insideDhaka', 'outsideDhaka', 'freeAbove'])) return false;
  if (typeof data.delivery.insideDhaka !== 'number' || data.delivery.insideDhaka < 0 || data.delivery.insideDhaka > 5000) return false;
  if (typeof data.delivery.outsideDhaka !== 'number' || data.delivery.outsideDhaka < 0 || data.delivery.outsideDhaka > 5000) return false;
  if (
    data.delivery.freeAbove !== null &&
    (typeof data.delivery.freeAbove !== 'number' || data.delivery.freeAbove < 0 || data.delivery.freeAbove > 1000000)
  ) {
    return false;
  }
  if (!data.contact || typeof data.contact !== 'object' || Array.isArray(data.contact)) return false;
  if (!hasExactKeys(data.contact, ['whatsapp', 'phone'], ['whatsapp', 'phone'])) return false;
  if (typeof data.contact.whatsapp !== 'string' || data.contact.whatsapp.length > 20) return false;
  if (typeof data.contact.phone !== 'string' || data.contact.phone.length > 20) return false;
  if (typeof data.notice !== 'string' || data.notice.length > 150) return false;
  if (typeof data.updatedAt !== 'number' || data.updatedAt < 0) return false;
  return true;
}

function isValidWebStoreVisibility(data: any): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (!hasExactKeys(data, ['hiddenProductIds'], ['hiddenProductIds'])) return false;
  return Array.isArray(data.hiddenProductIds) && data.hiddenProductIds.length <= 2000;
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
    'customerUid', 'customerEmail',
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
    typeof data.customerUid === 'string' && data.customerUid.length >= 1 && data.customerUid.length <= 128 &&
    typeof data.customerEmail === 'string' && data.customerEmail.length >= 3 && data.customerEmail.length <= 254 &&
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
    customerUid: 'cust_google_uid_001',
    customerEmail: 'buyer@gmail.com',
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

function canWebConfigSettings(
  auth: MockAuth | null,
  op: 'get' | 'list' | 'create' | 'update' | 'delete',
  data?: any
): boolean {
  if (op === 'get') return true;
  if (op === 'list' || op === 'delete') return false;
  return isAdmin(auth) && isValidWebStoreSettings(data);
}

function canWebConfigVisibility(
  auth: MockAuth | null,
  op: 'read' | 'create' | 'update' | 'delete',
  data?: any
): boolean {
  if (op === 'read') return isAdmin(auth);
  if (op === 'delete') return false;
  return isAdmin(auth) && isValidWebStoreVisibility(data);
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

check('Static: PROPOSED_firestore.rules uses real 28-char UID-based isWebBot() (NO placeholder, NO email matching) and web_config validators', () => {
  const webBotUidMatch = proposedRules.match(/function webBotUid\(\)\s*\{\s*return\s*'([^']+)';\s*\}/);
  assert.ok(webBotUidMatch, 'function webBotUid() missing');
  assert.equal(webBotUidMatch[1].length, 28, 'webBotUid() must return a 28-char UID');
  assert.match(webBotUidMatch[1], /^[A-Za-z0-9]{28}$/, 'webBotUid() must return a valid 28-char UID');
  assert.equal(webBotUidMatch[1], WEB_BOT_UID, 'webBotUid() must match WEB_BOT_UID');
  assert.equal(proposedRules.includes(WEB_BOT_UID_PLACEHOLDER), false, 'WEB_BOT_UID_PLACEHOLDER must be absent from PROPOSED_firestore.rules');
  assert.equal(proposedRules.split(WEB_BOT_UID).length - 1, 1, 'WEB_BOT_UID must appear exactly once in PROPOSED_firestore.rules');
  assert.ok(proposedRules.includes('function isWebBot()'));
  assert.ok(proposedRules.includes('request.auth.uid == webBotUid()'));
  assert.ok(proposedRules.includes("request.auth.token.firebase.sign_in_provider == 'password'"));

  const botBlockMatch = proposedRules.match(/function isWebBot\(\)[\s\S]*?\n    \}/);
  assert.ok(botBlockMatch, 'isWebBot block missing');
  assert.equal(botBlockMatch[0].includes('gadgetzu-web-bot@skyautomationtech.com'), false, 'email check must be removed from isWebBot');
  assert.equal(botBlockMatch[0].includes('token.email'), false, 'token.email check must not exist in isWebBot');

  assert.ok(proposedRules.includes('function isValidWebStoreSettings(data)'));
  assert.ok(proposedRules.includes('function isValidWebStoreVisibility(data)'));
  assert.ok(proposedRules.includes('function isValidWebOrderCreate(data, orderId)'));
  assert.ok(proposedRules.includes("'customerUid', 'customerEmail'"));
  assert.ok(proposedRules.includes('data.customerUid is string && data.customerUid.size() >= 1 && data.customerUid.size() <= 128'));
  assert.ok(proposedRules.includes('data.customerEmail is string && data.customerEmail.size() >= 3 && data.customerEmail.size() <= 254'));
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
  const settingsPayload = normalizeWebStoreSettings({ updatedAt: Date.now() });
  const visibilityPayload = normalizeWebStoreVisibility({ hiddenProductIds: [] });

  assert.equal(canPublicCatalog(anon, 'get'), true);
  assert.equal(canPublicCatalog(anon, 'list'), true);
  assert.equal(canPublicCatalog(anon, 'create'), false);
  assert.equal(canPublicCatalog(anon, 'update'), false);
  assert.equal(canPublicCatalog(anon, 'delete'), false);

  assert.equal(canWebConfigSettings(anon, 'get'), true);
  assert.equal(canWebConfigSettings(anon, 'list'), false);
  assert.equal(canWebConfigSettings(anon, 'create', settingsPayload), false);
  assert.equal(canWebConfigSettings(anon, 'update', settingsPayload), false);
  assert.equal(canWebConfigSettings(anon, 'delete'), false);

  assert.equal(canWebConfigVisibility(anon, 'read'), false);
  assert.equal(canWebConfigVisibility(anon, 'create', visibilityPayload), false);
  assert.equal(canWebConfigVisibility(anon, 'update', visibilityPayload), false);
  assert.equal(canWebConfigVisibility(anon, 'delete'), false);

  assert.equal(canWebOrder(anon, 'create', 'ord_1', makeValidOrder({}, 'ord_1')), false);
  assert.equal(canWebOrder(anon, 'get'), false);
  assert.equal(canWebOrder(anon, 'list'), false);
  assert.equal(canWebOrder(anon, 'delete'), false);
});

check('Customer and normal staff cannot create/list/update/delete web_orders or write catalog/config', () => {
  const settingsPayload = normalizeWebStoreSettings({ updatedAt: Date.now() });
  const visibilityPayload = normalizeWebStoreVisibility({ hiddenProductIds: ['p1'] });
  for (const role of ['customer', 'staff'] as MockRole[]) {
    const auth = makeAuth(role);
    assert.equal(canPublicCatalog(auth, 'update'), false);
    assert.equal(canWebConfigSettings(auth, 'update', settingsPayload), false);
    assert.equal(canWebConfigVisibility(auth, 'read'), false);
    assert.equal(canWebConfigVisibility(auth, 'update', visibilityPayload), false);
    assert.equal(canWebOrder(auth, 'create', 'ord_1', makeValidOrder({}, 'ord_1')), false);
    assert.equal(canWebOrder(auth, 'get'), false);
    assert.equal(canWebOrder(auth, 'list'), false);
    assert.equal(canWebOrder(auth, 'delete'), false);
  }
});

check('Bot real UID + password provider can create/get web_order; wrong UID, email-only attacker, and wrong provider DENIED', () => {
  const bot = makeAuth('bot_ok');
  const wrongUidBot = makeAuth('bot_wrong_uid');
  const base = makeValidOrder();

  assert.equal(canWebOrder(bot, 'create', 'web_order_001', base), true);
  assert.equal(canWebOrder(bot, 'get'), true);
  assert.equal(canWebOrder(wrongUidBot, 'create', 'web_order_001', base), false, 'wrong UID with password provider denied');
  assert.equal(canWebOrder(wrongUidBot, 'get'), false, 'wrong UID cannot get web_order');
  assert.equal(canWebOrder(bot, 'list'), false);
  assert.equal(canWebOrder(bot, 'update', 'web_order_001', makeValidOrder({ status: 'confirmed' }), base), false);
  assert.equal(canWebOrder(bot, 'delete'), false);
  assert.equal(canPublicCatalog(bot, 'create'), false);
  assert.equal(canWebConfigSettings(bot, 'update', normalizeWebStoreSettings({ updatedAt: 1 })), false);
  assert.equal(canWebConfigVisibility(bot, 'read'), false);
  assert.equal(isActiveInternalUser(bot), false, 'Bot must never satisfy active internal user check');

  assert.equal(
    canWebOrder(makeAuth('bot_google'), 'create', 'web_order_001', base),
    false,
    'matching UID with google.com provider denied'
  );
  assert.equal(
    canWebOrder(makeAuth('bot_email_only_wrong_uid'), 'create', 'web_order_001', base),
    false,
    'matching old bot email with different UID denied (prevents email re-registration takeover)'
  );
});

check('Bot validation rejects malformed/tampered orders', () => {
  const bot = makeAuth('bot_ok');
  const base = makeValidOrder();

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

  // Web-5k: customerUid & customerEmail required on create
  const missingUid = { ...base };
  delete missingUid.customerUid;
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', missingUid), false, 'missing customerUid denied');

  const missingEmail = { ...base };
  delete missingEmail.customerEmail;
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', missingEmail), false, 'missing customerEmail denied');

  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ customerUid: '' })), false, 'empty customerUid denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ customerUid: 'u'.repeat(129) })), false, 'customerUid > 128 denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ customerEmail: 'a@' })), false, 'customerEmail < 3 denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', makeValidOrder({ customerEmail: `${'e'.repeat(245)}@gmail.com` })), false, 'customerEmail > 254 denied');
  assert.equal(canWebOrder(bot, 'create', 'web_order_001', base), true, 'valid customerUid + customerEmail succeeds');
});

check('web_config/settings payload from normalizeWebStoreSettings matches rules validator; invalid payloads rejected', () => {
  const admin = makeAuth('admin');
  const validPayload = normalizeWebStoreSettings({
    enabled: true,
    cod: { enabled: true },
    methods: [
      {
        id: 'm1',
        type: 'bkash',
        label: 'bKash Personal',
        accountNumber: '01712345678',
        accountType: 'personal',
        instructions: 'Send money and paste TrxID',
        enabled: true,
      },
    ],
    banglaQr: {
      enabled: true,
      imageUrl: 'https://ik.imagekit.io/gadgetzu/misc/qr.png',
      caption: 'Scan with any banking app',
    },
    delivery: {
      insideDhaka: 70.556,
      outsideDhaka: 120,
      freeAbove: 3000,
    },
    contact: {
      whatsapp: '01712345678',
      phone: '01712345678',
    },
    notice: 'Eid delivery notice',
    updatedAt: Date.now(),
  });

  assert.equal(validPayload.delivery.insideDhaka, 70.56, 'delivery must be rounded to 2 decimals');
  assert.equal(canWebConfigSettings(admin, 'create', validPayload), true);
  assert.equal(canWebConfigSettings(admin, 'update', validPayload), true);
  assert.equal(canWebConfigSettings(admin, 'delete'), false, 'settings delete denied');

  const validNullFree = normalizeWebStoreSettings({ ...validPayload, delivery: { insideDhaka: 0, outsideDhaka: 5000, freeAbove: null } });
  assert.equal(canWebConfigSettings(admin, 'update', validNullFree), true);

  assert.equal(canWebConfigSettings(admin, 'update', { ...validPayload, extra: 1 }), false, 'extra key rejected');
  assert.equal(canWebConfigSettings(admin, 'update', { ...validPayload, notice: 'A'.repeat(151) }), false, 'notice > 150 rejected');
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, banglaQr: { ...validPayload.banglaQr, caption: 'B'.repeat(101) } }),
    false,
    'caption > 100 rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, banglaQr: { ...validPayload.banglaQr, imageUrl: 'http://insecure.example.com/qr.png' } }),
    false,
    'http:// QR url rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, banglaQr: { ...validPayload.banglaQr, imageUrl: 'javascript:alert(1)' } }),
    false,
    'javascript: QR url rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, delivery: { ...validPayload.delivery, insideDhaka: -1 } }),
    false,
    'negative insideDhaka rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, delivery: { ...validPayload.delivery, insideDhaka: 5001 } }),
    false,
    'insideDhaka > 5000 rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, delivery: { ...validPayload.delivery, outsideDhaka: 5001 } }),
    false,
    'outsideDhaka > 5000 rejected'
  );
  assert.equal(
    canWebConfigSettings(admin, 'update', { ...validPayload, methods: Array.from({ length: 21 }, (_, i) => ({ ...validPayload.methods[0], id: `m${i}` })) }),
    false,
    'methods > 20 rejected'
  );
});

check('web_config/visibility payload from normalizeWebStoreVisibility matches rules validator; invalid payloads rejected', () => {
  const admin = makeAuth('admin');
  const superAdmin = makeAuth('super_admin');
  const validVis = normalizeWebStoreVisibility({ hiddenProductIds: ['p1', 'p2', 'p1'] });

  assert.deepEqual(validVis, { hiddenProductIds: ['p1', 'p2'] });
  assert.equal(canWebConfigVisibility(admin, 'create', validVis), true);
  assert.equal(canWebConfigVisibility(superAdmin, 'update', validVis), true);
  assert.equal(canWebConfigVisibility(admin, 'delete'), false, 'visibility delete denied');
  assert.equal(canWebConfigVisibility(admin, 'update', { ...validVis, extra: true }), false, 'extra key rejected');
  assert.equal(
    canWebConfigVisibility(admin, 'update', { hiddenProductIds: Array.from({ length: 2001 }, (_, i) => `p_${i}`) }),
    false,
    '>2000 hiddenProductIds rejected'
  );
});

check('Admin and Super Admin permissions on web_orders and public_catalog', () => {
  const admin = makeAuth('admin');
  const superAdmin = makeAuth('super_admin');
  const existing = makeValidOrder();

  assert.equal(canPublicCatalog(admin, 'create'), true);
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
  assert.equal(canWebOrder(admin, 'update', 'web_order_001', { ...existing, total: 1 }, existing), false, 'admin cannot tamper total');
  assert.equal(canWebOrder(admin, 'update', 'web_order_001', { ...existing, discount: 500 }, existing), false, 'admin cannot tamper discount');
  assert.equal(canWebOrder(admin, 'update', 'web_order_001', { ...existing, status: 'bogus' }, existing), false, 'invalid status denied');
  assert.equal(canWebOrder(admin, 'delete'), false, 'admin cannot delete web_order');
  assert.equal(canWebOrder(superAdmin, 'delete'), true, 'superAdmin can delete web_order');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
