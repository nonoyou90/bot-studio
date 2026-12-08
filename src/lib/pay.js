'use strict';
// بوابة الدفع: واجهة واحدة، ومزوّد واحد بيشتغل حسب إعداد السيرفر.
//
// المنصة ما بتفترضش مزوّد. لو ما فيه مفتاح، الدالة بترجع «مش متوصلة» بصراحة،
// والشاشة بتفضل تعرض التحويل البنكي زي ما هو. أول ما المفتاح يتحدد، نفس الزر
// بيطلع رابط دفع حقيقي — من غير أي تغيير في الصفحة.
//
// المبالغ: ميسر بياخد الهللات (المبلغ × ١٠٠)، وتاب بياخد المبلغ العشري. الفرق
// ده جوّه كل مزوّد، مش في الشاشة.

const PROVIDERS = {
  moyasar: {
    label: 'ميسر (Moyasar)',
    keyEnv: 'MOYASAR_SECRET_KEY',
    async create(invoice, ctx) {
      const auth = Buffer.from(String(ctx.secret) + ':', 'utf8').toString('base64');
      const res = await ctx.post('https://api.moyasar.com/v1/invoices', {
        headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/json' },
        body: {
          amount: Math.round(Number(invoice.amount) * 100),
          currency: ctx.currency,
          description: ctx.description,
          callback_url: ctx.callbackUrl,
          metadata: { invoice: invoice.number },
        },
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, http: res.status, error: pickError(data) };
      const url = data.url || (data.id ? 'https://dashboard.moyasar.com/invoices/' + data.id : '');
      if (!url) return { ok: false, http: res.status, error: 'ميسر ما رجعتش رابط دفع.' };
      return { ok: true, url, id: data.id || '' };
    },
  },
  tap: {
    label: 'تاب (Tap)',
    keyEnv: 'TAP_SECRET_KEY',
    async create(invoice, ctx) {
      const res = await ctx.post('https://api.tap.company/v2/charges', {
        headers: { Authorization: 'Bearer ' + ctx.secret, 'Content-Type': 'application/json' },
        body: {
          amount: Number(invoice.amount),
          currency: ctx.currency,
          threeDSecure: true,
          save_card: false,
          description: ctx.description,
          metadata: { invoice: invoice.number },
          reference: { transaction: invoice.number, order: invoice.number },
          receipt: { email: false, sms: false },
          source: { id: 'src_all' },
          redirect: { url: ctx.callbackUrl },
        },
      });
      const data = res.data || {};
      if (!res.ok) return { ok: false, http: res.status, error: pickError(data) };
      const url = (data.transaction && data.transaction.url) || data.url || '';
      if (!url) return { ok: false, http: res.status, error: 'تاب ما رجعتش رابط دفع.' };
      return { ok: true, url, id: data.id || '' };
    },
  },
};

function pickError(data) {
  if (!data) return 'ما رجع رد مفهوم من البوابة.';
  const err = data.error || data.errors || data;
  if (typeof err === 'string') return err;
  if (Array.isArray(err)) return err.map((row) => (row && (row.description || row.message)) || '').filter(Boolean).join('، ') || 'خطأ من البوابة.';
  return err.message || err.description || 'خطأ من البوابة.';
}

function config() {
  const wanted = String(process.env.PAY_PROVIDER || '').trim().toLowerCase();
  const provider = PROVIDERS[wanted] ? wanted : '';
  const secret = provider ? String(process.env[PROVIDERS[provider].keyEnv] || '').trim() : '';
  return {
    provider,
    label: provider ? PROVIDERS[provider].label : '',
    ready: Boolean(provider && secret),
    secret,
    currency: String(process.env.PAY_CURRENCY || 'SAR').trim().toUpperCase(),
    callbackUrl: String(process.env.PAY_CALLBACK_URL || '').trim(),
  };
}

// One call the invoice screen makes. A missing key is not an error the clinic
// has to read: it is a state the screen already knows how to show.
async function createLink(invoice, options) {
  const opts = options || {};
  const cfg = config();
  if (!cfg.ready) {
    return {
      ok: false, reason: 'not_configured',
      error: cfg.provider
        ? 'المزوّد ' + cfg.label + ' متختار، بس مفتاحه مش موجود في إعداد السيرفر.'
        : 'ما فيه بوابة دفع متوصلة بالمنصة بعد.',
    };
  }
  const fetchImpl = opts.fetchImpl || global.fetch;
  if (!fetchImpl) return { ok: false, reason: 'no_network', error: 'ما فيه اتصال شبكة في هذي البيئة.' };
  const post = async (url, init) => {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: init.headers, body: JSON.stringify(init.body) });
    } catch (err) {
      return { ok: false, status: 0, error: 'تعذر الوصول للبوابة: ' + err.message };
    }
    let data = null;
    try {
      data = await res.json();
    } catch (err) {
      data = null;
    }
    return { ok: res.ok, status: res.status, data };
  };
  const out = await PROVIDERS[cfg.provider].create(invoice, {
    secret: cfg.secret,
    currency: cfg.currency,
    callbackUrl: cfg.callbackUrl || opts.callbackUrl || '',
    description: opts.description || ('اشتراك ' + invoice.number),
    post,
  });
  return Object.assign({ provider: cfg.provider, label: cfg.label }, out);
}

module.exports = { PROVIDERS, config, createLink };
