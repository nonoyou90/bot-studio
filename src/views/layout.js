'use strict';

function e(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

const THEME_SCRIPT = `<script>
(function(){try{var t=localStorage.getItem('bs-theme');if(t)document.documentElement.setAttribute('data-theme',t);}catch(e){}})();
</script>`;


const ICON = {
  grid: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.6"/><rect x="14" y="3" width="7" height="7" rx="1.6"/><rect x="3" y="14" width="7" height="7" rx="1.6"/><rect x="14" y="14" width="7" height="7" rx="1.6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  panel: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>',
  chat: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
};

function navLink(href, label, active, icon) {
  return `<a class="nav-link${active ? ' is-active' : ''}" href="${e(href)}">
    <span class="nav-ico">${icon || ''}</span><span>${e(label)}</span></a>`;
}

function shell({ title, subtitle, body, active, nav, userName, actions }) {
  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body>
<div class="app">
  <aside class="sidebar">
    <a class="brand" href="/">
      <span class="brand-mark">BS</span>
      <span class="brand-text"><strong>Bot Studio</strong><small>منصة بوت الواتساب</small></span>
    </a>
    <nav class="nav">${nav || ''}</nav>
    <div class="sidebar-foot">
      <div class="who">${e(userName || '')}</div>
      <button class="theme-btn" type="button" data-theme-toggle>تبديل الوضع الليلي</button>
    </div>
  </aside>
  <main class="main">
    <header class="topbar">
      <div>
        <h1>${e(title)}</h1>
        ${subtitle ? `<p class="sub">${e(subtitle)}</p>` : ''}
      </div>
      <div class="topbar-actions">${actions || ''}</div>
    </header>
    <div class="content">${body}</div>
  </main>
</div>
<script src="/assets/app.js"></script>
</body>
</html>`;
}

function authShell({ title, subtitle, body }) {
  return `<!doctype html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)} · Bot Studio</title>
<link rel="stylesheet" href="/assets/style.css">
${THEME_SCRIPT}
</head>
<body class="auth-body">
  <div class="auth-card">
    <a class="brand brand-center" href="/">
      <span class="brand-mark">BS</span>
      <span class="brand-text"><strong>Bot Studio</strong><small>منصة بوت الواتساب</small></span>
    </a>
    <h1 class="auth-title">${e(title)}</h1>
    ${subtitle ? `<p class="auth-sub">${e(subtitle)}</p>` : ''}
    ${body}
  </div>
  <script src="/assets/app.js"></script>
</body>
</html>`;
}

function card({ title, desc, body, className, actions }) {
  return `<section class="card${className ? ' ' + className : ''}">
    ${title ? `<div class="card-head"><div><h2>${e(title)}</h2>${desc ? `<p>${e(desc)}</p>` : ''}</div><div>${actions || ''}</div></div>` : ''}
    <div class="card-body">${body}</div>
  </section>`;
}

function stat(label, value, hint) {
  return `<div class="stat">
    <div class="stat-label">${e(label)}</div>
    <div class="stat-value">${e(value)}</div>
    ${hint ? `<div class="stat-hint">${e(hint)}</div>` : ''}
  </div>`;
}

function badge(text, kind) {
  return `<span class="badge badge-${kind || 'muted'}">${e(text)}</span>`;
}

function field(label, inputHtml, hint) {
  return `<label class="field"><span class="field-label">${e(label)}</span>${inputHtml}${hint ? `<span class="field-hint">${e(hint)}</span>` : ''}</label>`;
}

function input(name, value, opts = {}) {
  return `<input class="input" type="${opts.type || 'text'}" name="${e(name)}" value="${e(value == null ? '' : value)}"${opts.placeholder ? ` placeholder="${e(opts.placeholder)}"` : ''}${opts.required ? ' required' : ''}${opts.step ? ` step="${e(opts.step)}"` : ''}${opts.min != null ? ` min="${e(opts.min)}"` : ''}${opts.max != null ? ` max="${e(opts.max)}"` : ''}>`;
}

function textarea(name, value, opts = {}) {
  return `<textarea class="input" name="${e(name)}" rows="${opts.rows || 3}"${opts.placeholder ? ` placeholder="${e(opts.placeholder)}"` : ''}>${e(value || '')}</textarea>`;
}

function select(name, options, value) {
  const opts = options.map((o) => {
    const val = typeof o === 'string' ? o : o.value;
    const label = typeof o === 'string' ? o : o.label;
    return `<option value="${e(val)}"${String(val) === String(value) ? ' selected' : ''}>${e(label)}</option>`;
  }).join('');
  return `<select class="input" name="${e(name)}">${opts}</select>`;
}

function checkbox(name, checked, label) {
  return `<label class="check"><input type="checkbox" name="${e(name)}" value="1"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
}

function table(headers, rows, emptyText) {
  if (!rows.length) return `<div class="empty">${e(emptyText || 'لا يوجد شيء بعد.')}</div>`;
  return `<div class="table-wrap"><table class="table">
    <thead><tr>${headers.map((h) => `<th>${e(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table></div>`;
}

function flash(req) {
  const msg = req.query.ok ? String(req.query.ok) : '';
  const err = req.query.err ? String(req.query.err) : '';
  if (!msg && !err) return '';
  return `${err ? `<div class="flash flash-err">${e(err)}</div>` : ''}${msg ? `<div class="flash flash-ok">${e(msg)}</div>` : ''}`;
}

module.exports = { e, shell, authShell, card, stat, badge, field, input, textarea, select, checkbox, table, flash, navLink, ICON };
