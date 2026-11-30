// همهٔ گزینه‌های صفحهٔ شروع از اینجا کنترل می‌شوند.
// برای پنهان کردن یک گزینه، enabled را false کن؛ ترتیب آرایه همان ترتیب منو است.
function optionalTelegramChatId(value) {
  const chatId = String(value || '').trim();
  // A public channel username is valid for getChatMember as well as a numeric
  // channel ID. Private channels must still use their -100... ID.
  return /^-?\d+$/.test(chatId) || /^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(chatId) ? chatId : '';
}

const START_MENU = [
  { id: 'buy', label: '🛒 خرید کانفیگ', action: 'show_products', style: 'primary', enabled: true },
  { id: 'trial', label: '🎁 اکانت تست رایگان', action: 'claim_trial', style: 'success', enabled: true },

  { id: 'inquiry', label: '🔎 استعلام', action: 'inquiry', enabled: true },
  { id: 'wallet', label: '💳 کیف پول', action: 'wallet', enabled: true },
  { id: 'services', label: '🖥 سرویس‌های من', action: 'my_services', enabled: true },
  { id: 'orders', label: '📦 سفارش‌های من', action: 'my_orders', enabled: true },
  { id: 'renew', label: '🔄 تمدید اشتراک', action: 'renew_subscription', enabled: true },
  { id: 'tutorials', label: '🎬 آموزش اتصال', action: 'connection_tutorials', enabled: true },
  { id: 'support', label: '💬 پشتیبانی', action: 'support', style: 'danger', enabled: true },
  // { id: 'trial', label: '🎁 اکانت تست رایگان', action: 'claim_trial', style: 'success', enabled: true },
];

function envBoolean(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function optionalNumber(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : Number.NaN;
}

function loadDiscountCodes() {
  let discountCodes = [];
  const rawCodes = process.env.DISCOUNT_CODES_JSON?.trim();
  if (rawCodes) {
    let codes;
    try {
      codes = JSON.parse(rawCodes);
    } catch (error) {
      throw new Error(`DISCOUNT_CODES_JSON must be valid JSON: ${error.message}`);
    }
    if (!Array.isArray(codes)) throw new Error('DISCOUNT_CODES_JSON must contain a JSON array');

    discountCodes = codes.map((item, index) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`DISCOUNT_CODES_JSON item ${index + 1} must be an object`);
      }
      const productId = optionalNumber(item.productId);
      const productIds = Array.isArray(item.productIds) ? item.productIds.map(Number) : productId === null ? [] : [productId];
      return {
        code: String(item.code || '').trim(),
        value: Number(item.value),
        productIds,
        country: String(item.country || '')
          .trim()
          .toUpperCase(),
        trafficGb: optionalNumber(item.trafficGb ?? item.volumeGb),
        months: optionalNumber(item.months),
        unlimited: item.unlimited === undefined || item.unlimited === null ? null : envBoolean(item.unlimited),
        enabled: envBoolean(item.enable ?? item.enabled),
      };
    });
  }

  // Keep the original one-code variables usable alongside the JSON list.
  const code = process.env.DISCOUNT_CODE?.trim() || '';
  if (code && !discountCodes.some((item) => item.code.toUpperCase() === code.toUpperCase())) {
    const rawProductId = process.env.DISCOUNT_PRODUCT_ID?.trim() || '';
    const productId = rawProductId ? Number(rawProductId) : 0;
    const productIds = !rawProductId || productId === 0 ? [] : Number.isInteger(productId) && productId > 0 ? [productId] : [Number.NaN];

    discountCodes.push({
      code,
      value: Number(process.env.DISCOUNT_VALUE),
      productIds,
      country: '',
      trafficGb: null,
      months: null,
      unlimited: null,
      enabled: envBoolean(process.env.DISCOUNT_ENABLE || process.env.DISCOUNT_ENABLED),
    });
  }

  return discountCodes;
}

const DISCOUNT_CODES = loadDiscountCodes();

// این کد برای هر کاربر فقط پیش از اولین خرید پرداخت‌شده و روی پلن یک‌ماهه معتبر است.
const FIRST_PURCHASE_DISCOUNT = {
  code: process.env.FIRST_PURCHASE_DISCOUNT_CODE?.trim() || '',
  value: Number(process.env.FIRST_PURCHASE_DISCOUNT_VALUE),
  enabled: envBoolean(process.env.FIRST_PURCHASE_DISCOUNT_ENABLE || process.env.FIRST_PURCHASE_DISCOUNT_ENABLED, true),
};

// لینک ویدیوی آموزش را وارد و enabled را true کن؛ هر تعداد مورد می‌توانی اضافه کنی.
const CONNECTION_TUTORIALS = [
  // { title: '🎬 آموزش اتصال با V2Box', url: 'https://example.com/v2box-video', enabled: true },
  // { title: '🎬 آموزش اتصال با HAPP', url: 'https://example.com/happ-video', enabled: true },
];

const REQUIRED_CHANNEL = {
  // شناسهٔ عددی کانال خصوصی یا @username کانال عمومی. اگر تنظیم نشود، بررسی عضویت غیرفعال است.
  chatId: optionalTelegramChatId(process.env.REQUIRED_CHANNEL_ID),
  joinUrl: process.env.REQUIRED_CHANNEL_URL?.trim() || 'https://t.me/vpanetCO',
};
REQUIRED_CHANNEL.enabled = Boolean(REQUIRED_CHANNEL.chatId);

const SUPPORT = {
  // مقدار خالی یا نمونهٔ -100...، ارسال داخلی را غیرفعال می‌کند.
  chatId: optionalTelegramChatId(process.env.SUPPORT_CHAT_ID),
  directUrl: 'https://t.me/+9AIDlPT1CmBkNmRk',
};

// سقف پروفایل‌های یکتا برای هر کاربر. سفارش‌های قدیمی نیز به‌عنوان پروفایل
// مهاجرت می‌شوند، بنابراین مقدار بسیار کوچک جلوی ساخت Username جدید را می‌گیرد.
const MAX_SERVICE_PROFILES = 10;

const TRIAL_ACCOUNT = {
  enabled: true,
  // برای ریست تست همهٔ کاربران، این عدد را افزایش بده (مثلاً 2).
  campaignId: 1,
  // برای انتقال اکانت تست به آلمان فقط مقدار را به 'DE' تغییر بده.
  countryCode: 'NL',
  // 100 MiB (3x-ui totalGB is stored in bytes).
  trafficGb: 50 / 1024,
  trafficLabel: '۵۰ مگابایت',
  durationDays: 1,
  limitIp: 1,
  usernamePrefix: 'trial',
};

module.exports = {
  START_MENU,
  TRIAL_ACCOUNT,
  DISCOUNT_CODES,
  FIRST_PURCHASE_DISCOUNT,
  CONNECTION_TUTORIALS,
  REQUIRED_CHANNEL,
  SUPPORT,
  MAX_SERVICE_PROFILES,
};
