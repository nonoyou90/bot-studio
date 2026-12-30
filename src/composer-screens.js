/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* sendgo - the customers, leads, report, log and notes screens.
   Loaded on demand by composer-app.js and precached by the service worker.
   The factory receives the core's helpers and state (S) and hands back the
   functions the core calls. */
window.__sendgoScreens = function (S) {
'use strict';
var CUSTOMER_STATES_KEY = 'sendgo-customer-states.v1';

var DELETED_CUSTOMERS_KEY=S.DELETED_CUSTOMERS_KEY;

var deletedCustomers=S.store.get(DELETED_CUSTOMERS_KEY,{});

if(!deletedCustomers||typeof deletedCustomers!=='object'||Array.isArray(deletedCustomers))deletedCustomers={};

function saveDeletedCustomers(){S.store.set(DELETED_CUSTOMERS_KEY,deletedCustomers);}

var CUSTOMER_STATE_META = {
    self: { label: 'ش م ن', long: 'شغال مع نفسه', cls: 'state-self' },
    actual: { label: 'فعلي', long: 'عميل فعلي', cls: 'state-actual' },
    refuse: { label: 'مش عايز', long: 'مش عايز يتعامل', cls: 'state-refuse' },
    deferred: { label: 'مؤجل', long: 'مؤجل', cls: 'state-deferred' }
};

var STATE_ORDER = ['actual', 'self', 'deferred', 'refuse'];

var customerStates = S.store.get(CUSTOMER_STATES_KEY, {});

if (!customerStates || typeof customerStates !== 'object' || Array.isArray(customerStates)) customerStates = {};

var selectedCustomer = '';

var customerQuery = '';

var customerFilter = 'all';

var customerSort = 'priority';

var customerArea = '';

var areaPanelOpen = false;

function saveCustomerStates() { S.store.set(CUSTOMER_STATES_KEY, customerStates);S.invalidateCustomers(); }

function suggestedCustomerState(customer) {
        var ordered = customer.lastOrderAt || customer.history.some(function (item) {
            var meta = S.entryMeta(item);
            return meta.kind === 'sales' || meta.outcome === ORDER_APP || meta.outcome === ORDER_TELE;
        });
        return ordered ? 'actual' : 'self';
    }

function customerClass(customer) {
        var saved = customerStates[customer.phone];
        if (saved && typeof saved === 'object' && typeof saved.state === 'string') {
            if (saved.state === '') return '';
            return CUSTOMER_STATE_META[saved.state] ? saved.state : '';
        }
        var suggestion = suggestedCustomerState(customer);
        if (suggestion) { customerStates[customer.phone] = { state: suggestion, manual: false }; }
        return suggestion || '';
    }

function setCustomerState(phone, value) {
        var key = S.normalizeDigits(phone);
        var before = customerStates[key] ? Object.assign({}, customerStates[key]) : null;
        if (value === '') customerStates[key] = { state: '', manual: true };
        else if (CUSTOMER_STATE_META[value]) customerStates[key] = { state: value, manual: true };
        else return;
        saveCustomerStates();
        var label = value ? CUSTOMER_STATE_META[value].long : 'غير مصنف';
        S.toast('الحالة بقت: ' + label, 'رجّع', function () {
            if (before) customerStates[key] = before; else delete customerStates[key];
            saveCustomerStates();
            renderCustomers();
        });
    }

function stateChipRow(phone, current) {
        var row = S.el('div', { class: 'chiprow', role: 'group', 'aria-label': 'حالة العميل' });
        STATE_ORDER.forEach(function (key) {
            var meta = CUSTOMER_STATE_META[key];
            var btn = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': current === key ? 'true' : 'false', text: meta.label });
            btn.addEventListener('click', function (event) { event.stopPropagation(); setCustomerState(phone, key); });
            row.appendChild(btn);
        });
        var none = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': current ? 'false' : 'true', text: 'غير مصنف' });
        none.addEventListener('click', function (event) { event.stopPropagation(); setCustomerState(phone, ''); });
        row.appendChild(none);
        return row;
    }

function whenFields(note) {
        var wrap = S.el('div', { class: 'note-when' });
        var dateWrap = S.el('label', { class: 'note-field' });
        dateWrap.appendChild(S.el('span', { text: 'التاريخ' }));
        var dateBox = S.el('input', { class: 'note-date', type: 'date', dir: 'ltr' });
        dateBox.value = note && note.date ? note.date : '';
        dateWrap.appendChild(dateBox);
        var timeWrap = S.el('label', { class: 'note-field' });
        timeWrap.appendChild(S.el('span', { text: 'الوقت' }));
        var timeBox = S.el('input', { class: 'note-time', type: 'time', dir: 'ltr' });
        timeBox.value = note && note.time ? note.time : '';
        timeWrap.appendChild(timeBox);
        wrap.appendChild(dateWrap);
        wrap.appendChild(timeWrap);
        return wrap;
    }

function readWhen(root) {
        var dateBox = root ? root.querySelector('.note-date') : null;
        var timeBox = root ? root.querySelector('.note-time') : null;
        return {
            date: dateBox && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateBox.value) ? dateBox.value : '',
            time: timeBox && /^[0-9]{2}:[0-9]{2}$/.test(timeBox.value) ? timeBox.value : ''
        };
    }

function addNote() {
        var box = document.getElementById('note-input');
        var hint = document.getElementById('note-hint');
        var text = (box.value || '').trim();
        if (!text) {
            hint.textContent = 'اكتب الملاحظة الأول.';
            box.focus();
            return;
        }
        var when = readWhen(document.querySelector('.note-box'));
        S.notes.unshift({
            id: S.newNoteId(),
            text: text,
            status: '',
            at: new Date().toISOString(),
            date: when.date,
            time: when.time,
            customerPhone: ''
        });
        S.saveNotes();
        box.value = '';
        var dateBox = document.querySelector('.note-box .note-date');
        var timeBox = document.querySelector('.note-box .note-time');
        if (dateBox) dateBox.value = '';
        if (timeBox) timeBox.value = '';
        hint.textContent = '';
        if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();
        box.focus();
    }

var FILTERS = [
        { key: 'all', label: 'الكل' },
        { key: 'new', label: 'جديدة' },
        { key: 'today', label: 'النهاردة' },
        { key: 'late', label: 'متأخرة' },
        { key: 'done', label: 'تمت' },
        { key: 'cancelled', label: 'اتلغت' }
    ];

var noteFilter = 'all';

function refreshHomeIfVisible() {
        if (typeof S.renderHome === 'function' && !document.getElementById('screen-home').hidden) S.renderHome();
    }

function setNoteStatus(id, status) {
        S.notes = S.notes.map(function (note) {
            return note.id === id ? Object.assign({}, note, { status: status }) : note;
        });
        S.saveNotes();
        if (S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden) renderNotes();
        if (!document.getElementById('screen-customers').hidden) renderCustomers();
        refreshHomeIfVisible();
    }

function deleteNote(id) {
        var note=S.notes.filter(function(item){return item.id===id;})[0];if(!note)return;
        var ask=isReturnNote(note)?'تحذف التذكير ده؟ هيتشال من التذكيرات كمان.\n\n':'تحذف الملاحظة دي؟\n\n';
        S.confirmDestructive(ask+note.text,function(){S.notes=S.notes.filter(function(item){return item.id!==id;});if(S.editingNote===id)S.editingNote='';S.saveNotes();if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();if(!document.getElementById('screen-customers').hidden)renderCustomers();refreshHomeIfVisible();});
    }

function saveNoteEdit(id, text, when) {
        var clean = (text || '').trim();
        if (!clean) return;
        S.notes = S.notes.map(function (note) {
            return note.id === id ? Object.assign({}, note, { text: clean, date: when.date, time: when.time }) : note;
        });
        S.editingNote = '';
        S.saveNotes();
        if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();
        if (!document.getElementById('screen-customers').hidden) renderCustomers();
        refreshHomeIfVisible();
    }

function reminderBody(note) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(note.date || ''));
        var day = m ? (m[3] + '/' + m[2] + '/' + m[1]) : String(note.date || '');
        var clock = note.time ? (S.clockLabel ? S.clockLabel(note.time) : note.time) : '';
        var when = (day + ' ' + clock).trim();
        return 'تذكير: ' + note.text + (when ? ' — ' + when : '');
    }

function sendReminder(id) {
        var note = S.notes.filter(function (item) { return item.id === id; })[0];
        if (!note || !S.hasReminder(note)) return;
        S.copyText(reminderBody(note)).then(function () {
            S.toast('اتنسخ. الصقه في انستنتك.');
        }, function () {
            S.toast('ماقدرتش أنسخ. جرّب تاني.');
        });
    }

function renderNotes() {
        S.notesDirty=false;
        var filterHost = document.getElementById('note-filters');
        var host = document.getElementById('notes-list');
        if (!host) return;

        var counts = { all: S.notes.length, 'new': 0, today: 0, late: 0, done: 0, cancelled: 0 };
        S.notes.forEach(function (note) { counts[S.noteState(note)] += 1; });

        if (filterHost) {
            filterHost.textContent = '';
            FILTERS.forEach(function (filter) {
                var button = S.el('button', {
                    type: 'button',
                    class: 'btn',
                    'aria-pressed': noteFilter === filter.key ? 'true' : 'false',
                    text: filter.label + ' ' + arabicCount(counts[filter.key])
                });
                button.addEventListener('click', function () {
                    noteFilter = filter.key;
                    renderNotes();
                });
                filterHost.appendChild(button);
            });
        }

        host.textContent = '';
        var visible = S.notes.filter(function (note) {
            return noteFilter === 'all' || S.noteState(note) === noteFilter;
        });
        if (!visible.length) {
            host.appendChild(S.el('p', {
                class: 'hint',
                text: S.notes.length ? 'مفيش ملاحظات في الحالة دي.' : 'مفيش ملاحظات لسه.'
            }));
            return;
        }

        visible.forEach(function (note) {
            var stateKey = S.noteState(note);
            var meta = S.STATE_META[stateKey];
            var card = S.el('article', { class: 'note ' + meta.cls });
            var actions = S.el('div', { class: 'note-actions' });

            if (S.editingNote === note.id) {
                var area = S.el('textarea', { rows: '3' });
                area.value = note.text;
                card.appendChild(area);
                card.appendChild(whenFields(note));
                actions.appendChild(S.el('button', {
                    type: 'button', class: 'btn primary', text: 'حفظ',
                    onclick: function () { saveNoteEdit(note.id, area.value, readWhen(card)); }
                }));
                actions.appendChild(S.el('button', {
                    type: 'button', class: 'btn ghost', text: 'تراجع',
                    onclick: function () { S.editingNote = ''; renderNotes(); }
                }));
            } else {
                var head = S.el('div', { class: 'note-head' });
                head.appendChild(S.el('span', { class: 'note-state', text: meta.label }));
                if (isReturnNote(note)) head.appendChild(S.el('span', { class: 'tag', text: 'تذكير' }));
                var when = S.noteWhen(note);
                if (when) head.appendChild(S.el('span', { class: 'note-meta', text: when }));
                card.appendChild(head);
                card.appendChild(S.el('p', { class: 'note-text', text: note.text }));

                var safe = S.el('div', { class: 'note-actions-main' });
                if (stateKey === 'done' || stateKey === 'cancelled') {
                    safe.appendChild(S.el('button', {
                        type: 'button', class: 'btn', text: 'رجّع',
                        onclick: function () { setNoteStatus(note.id, ''); }
                    }));
                } else {
                    safe.appendChild(S.el('button', {
                        type: 'button', class: 'btn', text: 'تم',
                        onclick: function () { setNoteStatus(note.id, 'done'); }
                    }));
                    safe.appendChild(S.el('button', {
                        type: 'button', class: 'btn ghost', text: 'إلغاء',
                        onclick: function () { setNoteStatus(note.id, 'cancelled'); }
                    }));
                }
                if (S.hasReminder(note)) {
                    safe.appendChild(S.el('button', {
                        type: 'button', class: 'btn remind', text: 'تذكير',
                        onclick: function () { sendReminder(note.id); }
                    }));
                }
                safe.appendChild(S.el('button', {
                    type: 'button', class: 'btn ghost', text: 'تعديل',
                    onclick: function () { S.editingNote = note.id; renderNotes(); }
                }));
                actions.appendChild(safe);
                /* «حذف» is the only destructive action: it sits in its own group at
                   the far end behind a divider, so it is never next to «تم». */
                var danger = S.el('div', { class: 'note-actions-danger' });
                danger.appendChild(S.el('button', {
                    type: 'button', class: 'btn ghost', text: 'حذف',
                    onclick: function () { deleteNote(note.id); }
                }));
                actions.appendChild(danger);
            }

            card.appendChild(actions);
            host.appendChild(card);
        });
    }

function logDayKey(iso) {
        var when = new Date(iso);
        if (isNaN(when.getTime())) return '';
        return when.getFullYear() + '-' + S.pad2(when.getMonth() + 1) + '-' + S.pad2(when.getDate());
    }

function clockOf(iso) {
        var when = new Date(iso);
        if (isNaN(when.getTime())) return '';
        return S.pad2(when.getHours()) + ':' + S.pad2(when.getMinutes());
    }

var logFilter = { mode: 'day', date: reportToday() };

function dateKeyFromDay(value) {
        var parts = String(value || '').split('/');
        if (parts.length !== 3 || parts[0].length !== 2 || parts[1].length !== 2 || parts[2].length !== 4) return '';
        return parts[2] + '-' + parts[1] + '-' + parts[0];
    }

function daysText(n) {
        if (n === 1) return 'في يوم واحد';
        if (n === 2) return 'في يومين';
        if (n <= 10) return 'في ' + n + ' أيام';
        return 'في ' + n + ' يوم';
    }

function entriesText(n) {
        if (!n) return 'مفيش رسائل';
        if (n === 1) return 'رسالة واحدة';
        if (n === 2) return 'رسالتين';
        if (n <= 10) return n + ' رسائل';
        return n + ' رسالة';
    }

function logVisibleEntries() {
        if (logFilter.mode === 'all') return S.log.slice();
        var key = dateKeyFromDay(logFilter.date);
        if (!key) return [];
        return S.log.filter(function (item) { return logDayKey(item.at) === key; });
    }

function renderLogFilter() {
        var host = document.getElementById('log-modes');
        if (!host) return;
        host.textContent = '';
        var onToday = logFilter.mode === 'day' && logFilter.date === reportToday();
        host.appendChild(S.el('button', {
            type: 'button', class: 'btn', 'aria-pressed': onToday ? 'true' : 'false', text: 'النهاردة',
            onclick: function () {
                logFilter.mode = 'day';
                logFilter.date = reportToday();
                renderLog();
            }
        }));
        host.appendChild(S.el('button', {
            type: 'button', class: 'btn', 'aria-pressed': logFilter.mode === 'all' ? 'true' : 'false', text: 'كل الأيام',
            onclick: function () {
                logFilter.mode = 'all';
                renderLog();
            }
        }));
        var input = document.getElementById('log-date');
        if (input && document.activeElement !== input) {
            var iso = isoFromDmy(logFilter.date);
            if (input.value !== iso) input.value = iso;
        }
    }

function renderLog() {
        S.logDirty=false;
        var host = document.getElementById('log-list');
        if (!host) return;
        renderLogFilter();
        host.textContent = '';

        var visible = logVisibleEntries();
        var key = dateKeyFromDay(logFilter.date);
        var countLine = document.getElementById('log-count');
        var countText = '';
        if (logFilter.mode === 'all') {
            var days = {};
            visible.forEach(function (item) { days[logDayKey(item.at)] = 1; });
            var dayCount = Object.keys(days).length;
            countText = 'آخر 30 يوم: ' + entriesText(visible.length) + (dayCount > 1 ? ' ' + daysText(dayCount) : '');
        } else if (!key) {
            countText = 'كمّل التاريخ بصيغة يوم/شهر/سنة، زي 9/12/2026.';
        } else if (key === S.todayKey()) {
            countText = 'النهاردة: ' + entriesText(visible.length);
        } else {
            countText = S.dayLabel(key) + ': ' + (visible.length ? entriesText(visible.length) : 'مفيش رسائل متسجلة في اليوم ده');
        }
        if (countLine) countLine.textContent = countText;

        if (!visible.length) {
            if (!S.log.length) host.appendChild(S.el('p', { class: 'hint', text: 'مفيش رسائل في السجل لسه.' }));
            return;
        }
        var groups = [];
        visible.forEach(function (item) {
            var key = logDayKey(item.at);
            var group = groups[groups.length - 1];
            if (!group || group.key !== key) {
                group = { key: key, items: [] };
                groups.push(group);
            }
            group.items.push(item);
        });
        groups.forEach(function (group) {
            var block = S.el('div', { class: 'log-day' });
            block.appendChild(S.el('p', {
                class: 'log-day-title',
                text: group.key === S.todayKey() ? 'النهارده، ' + S.dayLabel(group.key) : S.dayLabel(group.key)
            }));
            group.items.forEach(function (item) {
                var card = S.el('article', { class: 'log-item' });
                var top = S.el('div', { class: 'log-top' });
                top.appendChild(S.el('span', { class: 'log-kind', text: item.label }));
                if (item.order) {
                    top.appendChild(S.el('span', { class: 'log-order', text: (item.kind === 'visit' ? 'زيارة ' : 'أوردر ') + item.order }));
                }
                top.appendChild(S.el('span', { class: 'log-time', text: S.clockLabel(clockOf(item.at)) }));
                if (item.cancelled) top.appendChild(S.el('span', { class: 'log-delivery is-off', text: 'ملغية' }));
                else if (item.delivery === 'opened') top.appendChild(S.el('span', { class: 'log-delivery', text: 'واتساب اتفتح' }));
                else if (item.delivery === 'copied') top.appendChild(S.el('span', { class: 'log-delivery', text: 'اتنسخت' }));
                card.appendChild(top);
                if (item.phone) card.appendChild(S.el('p', { class: 'log-phone', text: item.phone }));
                card.appendChild(S.el('pre', { class: 'log-text', text: item.text }));
                var cancel = S.el('button', { type: 'button', class: 'linkbtn', text: item.cancelled ? 'رجّعها' : 'إلغاء' });
                cancel.addEventListener('click', function () { setLogCancelled(item.id, !item.cancelled); });
                card.appendChild(cancel);
                block.appendChild(card);
            });
            host.appendChild(block);
        });
    }

var customerNumbersIn = S.customerNumbersIn;

function customerNotes(phone) {
        var digits = S.normalizeDigits(phone);
        return S.notes.filter(function (note) {
            return (note.customerPhone && S.normalizeDigits(note.customerPhone) === digits) ||
                (digits.length >= 8 && S.normalizeDigits(note.text).indexOf(digits) >= 0);
        });
    }

var accountPair = S.accountPair;

var CUSTOMER_CSS = "    /* ---- customers ---- */\n    .cust { display: flex; flex-direction: column; gap: 14px; }\n    .cust-top { display: flex; align-items: center; gap: 10px; }\n    .cust-title { margin: 0; font-size: 21px; font-weight: 700; line-height: 1.2; }\n    .cust-sub { margin: 2px 0 0; font-size: 12.5px; color: var(--ink-2); }\n    .icon-btn { width: 44px; height: 44px; flex: 0 0 auto; border-radius: 50%; border: 1px solid var(--hairline); background: #fff; color: var(--ink); display: inline-flex; align-items: center; justify-content: center; font-size: 26px; line-height: 1; padding: 0; }\n    .icon-btn.dark { background: var(--ink); border-color: var(--ink); color: #fff; }\n    .cust-sections { display: flex; gap: 8px; }\n    .cust-sections .btn { flex: 1 1 0; min-width: 0; min-height: 40px; }\n    .cust-sections .btn[aria-selected=\"true\"] { background: var(--teal); border-color: var(--teal); color: #fff; }\n    .cust-search { position: relative; display: block; margin: 0; }\n    .cust-search input { width: 100%; height: 46px; padding: 0 14px; font: inherit; font-size: 14.5px; border: 1px solid var(--hairline); border-radius: 10px; background: #fff; color: var(--ink); text-overflow: ellipsis; }\n    .chiprow { display: flex; flex-wrap: wrap; gap: 6px; margin: 0; padding: 0; }\n    .chiprow::-webkit-scrollbar { display: none; }\n    .chiprow .btn { flex: 0 0 auto; }\n    .chiprow .btn { min-height: 36px; padding: 0 11px; border-radius: 999px; font-size: 13px; gap: 5px; }\n    .chiprow .btn[aria-pressed=\"true\"] { background: var(--ink); border-color: var(--ink); color: #fff; }\n    .chiprow .btn .n { font-size: 13px; opacity: 1; font-weight: 600; }\n    .cust-listhead { display: flex; align-items: center; justify-content: space-between; gap: 10px; }\n    .cust-count { font-size: 12.5px; color: var(--ink-2); }\n    .linkbtn { border: 0; background: none; font: inherit; font-size: 13px; color: #356e60; padding: 6px 0; }\n    .customer-list { display: flex; flex-direction: column; gap: 9px; }\n    .crow { display: flex; align-items: center; gap: 11px; padding: 11px 12px; border: 1px solid var(--hairline); border-radius: var(--radius); background: #fff; }\n    .crow-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 11px; border: 0; background: none; font: inherit; color: inherit; text-align: start; padding: 0; }\n    .avatar { width: 44px; height: 44px; flex: 0 0 auto; border-radius: 14px; background: var(--raised); display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 18px; color: #356e60; overflow: hidden; }\n    .avatar img { width: 100%; height: 100%; object-fit: cover; }\n    .crow-main { flex: 1; min-width: 0; }\n    .crow-title { display: flex; align-items: center; gap: 7px; }\n    .crow-name { font-size: 15.5px; font-weight: 600; line-height: 1.3; white-space: normal; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }\n    .pill { flex: 0 0 auto; font-size: 12px; font-weight: 600; padding: 2px 7px; border-radius: 999px; }\n    .pill.state-actual { background: #dcefe4; color: #236046; }\n    .pill.state-self { background: #e2ebf7; color: #2a4d75; }\n    .pill.state-deferred { background: #f8ead0; color: #7a4e06; }\n    .pill.state-refuse { background: #f6dedb; color: #8a2a24; }\n    .pill.state-unset { background: #edeae8; color: #63524f; }\n    .crow-meta { margin: 1px 0 0; font-size: 12.5px; line-height: 1.35; color: var(--ink-2); white-space: normal; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }\n    .crow-tag { margin: 5px 0 0; display: flex; gap: 6px; align-items: center; min-width: 0; }\n    .tag { font-size: 12px; color: #2f6455; background: rgb(115 168 154 / 0.16); border-radius: 6px; padding: 2px 7px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n    .wa-btn { width: 44px; height: 44px; flex: 0 0 auto; border-radius: 50%; border: 1px solid rgb(115 168 154 / 0.45); background: rgb(115 168 154 / 0.14); color: #2f6455; display: inline-flex; align-items: center; justify-content: center; }\n    .wa-btn svg { width: 22px; height: 22px; }\n    .cust-foot { margin: 0; font-size: 12px; color: var(--ink-2); text-align: center; }\n    .cust-foot button { border: 0; background: none; font: inherit; font-size: 12px; color: #356e60; }\n    .cust-actions { display: flex; gap: 8px; }\n    .cust-actions .btn { flex: 1 1 0; min-width: 0; min-height: 48px; font-size: 14px; }\n        .fieldcard { background: #fff; border: 1px solid var(--hairline); border-radius: var(--radius); padding: 4px 14px; }\n    .kv { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 9px 0; border-bottom: 1px solid rgb(77 53 51 / 0.07); }\n    .kv:last-child { border-bottom: 0; }\n    .kv .k { font-size: 12.5px; color: var(--ink-2); flex: 0 0 auto; }\n    .kv .v { font-size: 14.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: start; }\n    .kv .v.num { direction: ltr; }\n    .cust-head { display: flex; align-items: center; gap: 10px; }\n    .cust-note { border: 1px solid rgb(115 168 154 / 0.3); background: rgb(115 168 154 / 0.09); border-radius: 10px; padding: 9px 12px; margin: 0; }\n    .cust-note .when { margin: 0 0 3px; font-size: 12px; color: #356e60; }\n    .cust-note .txt { margin: 0; font-size: 14px; }\n    .actrows { background: #fff; border: 1px solid var(--hairline); border-radius: var(--radius); padding: 0 12px; }\n    .actrow { display: flex; align-items: center; gap: 9px; padding: 9px 0; border-bottom: 1px solid rgb(77 53 51 / 0.07); font-size: 13px; }\n    .actrow:last-child { border-bottom: 0; }\n    .actrow .d { color: var(--ink-2); font-size: 12px; flex: 0 0 auto; }\n    .actrow .t { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n    .actrow .k { font-weight: 600; font-size: 12px; }\n    .frow { background: #fff; border: 1px solid var(--hairline); border-radius: var(--radius); padding: 10px 12px; }\n    .frow.dragging { opacity: 0.55; }\n    .frow-top { display: flex; align-items: center; gap: 9px; }\n    .handle { color: rgb(77 53 51 / 0.32); font-size: 17px; padding: 6px; touch-action: none; cursor: grab; background: none; border: 0; }\n    .frow-name { flex: 1; min-width: 0; font-size: 14.5px; font-weight: 600; display: flex; align-items: center; gap: 7px; border: 0; background: none; font-family: inherit; color: inherit; text-align: start; padding: 0; }\n    .ftype { font-size: 12px; font-weight: 500; color: var(--ink-2); background: var(--raised); border-radius: 5px; padding: 1px 6px; }\n    .mini { width: 34px; height: 34px; flex: 0 0 auto; border-radius: 8px; border: 1px solid var(--hairline); background: #fff; color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; font-size: 13px; }\n    .frow-toggles { display: flex; align-items: center; gap: 14px; margin-top: 8px; padding-inline-start: 30px; flex-wrap: wrap; }\n    .sw { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--ink-2); border: 0; background: none; font-family: inherit; padding: 4px 0; }\n    .swbox { width: 34px; height: 20px; border-radius: 999px; background: #e4e0de; position: relative; display: inline-block; }\n    .swbox:after { content: ''; position: absolute; top: 2px; inset-inline-start: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; }\n    .sw[aria-pressed=\"true\"] .swbox { background: var(--teal); }\n    .sw[aria-pressed=\"true\"] .swbox:after { inset-inline-start: 16px; }\n    .frow-del { margin-inline-start: auto; border: 0; background: none; font: inherit; font-size: 12px; color: #8a2a24; padding: 4px 0; }\n    .addfield { min-height: 48px; border: 1.5px dashed rgb(77 53 51 / 0.22); border-radius: 10px; background: none; font: inherit; font-size: 14px; color: #356e60; }\n    .frow-rename { width: 100%; height: 40px; padding: 0 10px; font: inherit; font-size: 15px; border: 1px solid var(--teal); border-radius: 6px; background: #fff; color: var(--ink); }\n    .toast { position: fixed; inset-inline: 12px; bottom: 14px; z-index: 60; display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-radius: 10px; background: #3f2b23; color: #fff; font-size: 13.5px; }\n    .toast button { margin-inline-start: auto; border: 0; background: none; color: #9ed3c4; font: inherit; font-size: 13.5px; font-weight: 600; padding: 4px 2px; }\n    .form-error { margin: 0; font-size: 13px; color: #8a2a24; }\n    .field select { height: 48px; width: 100%; padding: 0 12px; font: inherit; font-size: 16px; border: 1px solid var(--hairline); border-radius: var(--control); background: #fff; color: var(--ink); }\n    #screen-customer-fields[hidden], #customer-detail[hidden], #customer-editor[hidden], #customer-list[hidden], #leads-pane[hidden], #customers-pane[hidden], #lead-detail[hidden], #lead-form[hidden], #field-add-form[hidden], #toast[hidden], #customer-foot[hidden] { display: none !important; }\n    .log { display: flex; flex-direction: column; gap: 22px; margin-top: 12px; }\n    .log-day { display: flex; flex-direction: column; gap: 10px; }\n    .log-day-title { margin: 0; font-size: 13px; color: var(--ink-2); }\n    .log-item { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border: 1px solid var(--hairline); border-radius: var(--radius); background: #fff; }\n    .log-top { display: flex; flex-wrap: wrap; gap: 10px; align-items: baseline; font-size: 13px; color: var(--ink-2); }\n    .log-kind { font-weight: 500; color: var(--ink); }\n    .log-phone { margin: 0; font-size: 13px; color: var(--ink-2); direction: ltr; text-align: start; }\n    .log-text { margin: 0; font: inherit; font-size: 14px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--ink); }\n    .report-preview { display: block; margin: 0; font: inherit; font-size: 16px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }\n    .date-row { display: flex; gap: 8px; align-items: stretch; }\n    .date-row .field { flex: 1 1 auto; }\n    .date-row .btn { flex: 0 0 auto; min-height: 44px; padding: 8px 14px; font-size: 14px; }\n    .report-modes { margin-bottom: 4px; }\n    .report-modes .btn { flex: 1 1 0; }\n    #report-auto .btn { margin-top: 12px; }\n    .quiet { margin: 10px 0 0; font-size: 13px; color: var(--ink-3); }\n    .log-modes { margin-bottom: 12px; }\n    .log-modes .btn { flex: 1 1 0; }\n    .log-date-row { margin-bottom: 2px; }\n    .log-date-row .btn { flex: 0 0 auto; min-height: 44px; padding: 8px 14px; font-size: 14px; }\n    .cust-listtools { display: flex; align-items: center; gap: 14px; }\n    #screen-customers .cust-listhead { flex-wrap: nowrap; }\n    #screen-customers .cust-listtools { flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; }\n    #screen-customers .cust-listtools::-webkit-scrollbar { display: none; }\n    @media (max-width:359px){#screen-customers .cust-listhead{gap:6px}#screen-customers .cust-count{display:none}#screen-customers .cust-listtools{gap:4px;font-size:12px;letter-spacing:-.2px}#screen-customers .cust-listtools .linkbtn{font-size:12px;padding:6px 0}}\n    #screen-customers .cust-listtools .linkbtn { flex: 0 0 auto; white-space: nowrap; }\n    .activefilters { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }\n    .fchip { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0 10px; border-radius: 999px; border: 1px solid rgb(115 168 154 / 0.55); background: rgb(115 168 154 / 0.14); color: #2f6455; font: inherit; font-size: 12.5px; }\n    .fchip .x { font-size: 14px; line-height: 1; opacity: 0.8; }\n    .fclear { border: 0; background: none; font: inherit; font-size: 12.5px; color: #8a2a24; padding: 6px 2px; }\n    .linkbtn[aria-expanded=\"true\"] { color: var(--ink); font-weight: 600; }\n    /* ---- backup sheet ---- */\n    .sheet { position: fixed; inset: 0; z-index: 95; display: flex; align-items: flex-end; justify-content: center; background: rgb(77 53 51 / 0.4); }\n    .sheet[hidden] { display: none !important; }\n    .sheet-body { width: 100%; max-width: 520px; max-height: 92vh; overflow-y: auto; background: var(--page); border-radius: 16px 16px 0 0; padding: 16px 16px calc(18px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 12px; }\n    .sheet-head { display: flex; align-items: center; gap: 10px; }\n    .sheet-head h2 { flex: 1; margin: 0; font-size: 19px; font-weight: 700; }\n    .sheet-x { width: 40px; height: 40px; flex: 0 0 auto; border-radius: 50%; border: 1px solid var(--hairline); background: #fff; color: var(--ink-2); font-size: 14px; line-height: 1; }\n    .sheet-lead { margin: 0; font-size: 13px; line-height: 1.6; color: var(--ink-2); }\n    .sheet-card { background: #fff; border: 1px solid var(--hairline); border-radius: var(--radius); padding: 2px 12px; }\n    .sheet-card .kv { padding: 8px 0; }\n    .sheet-warn { margin: 0; padding: 10px 12px; border-radius: 10px; background: rgb(194 69 63 / 0.08); border: 1px solid rgb(194 69 63 / 0.25); font-size: 12.5px; line-height: 1.6; color: #8f2c27; }\n    .sheet-safety { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 10px; background: rgb(201 130 27 / 0.1); border: 1px solid rgb(201 130 27 / 0.3); }\n    .sheet-safety p { flex: 1; margin: 0; font-size: 12.5px; line-height: 1.5; color: #7a4e06; }\n    .sheet-safety .btn { min-height: 36px; padding: 4px 12px; font-size: 13px; flex: 0 0 auto; }\n    .btn.danger { background: #8a2a24; border-color: #8a2a24; color: #fff; }\n    .sheet .cust-actions .btn { min-height: 48px; }\n    /* ---- settings ---- */\n    .settings { position: fixed; inset: 0; z-index: 55; overflow-y: auto; background: var(--page); }\n    .settings[hidden] { display: none !important; }\n    .settings-inner { max-width: 640px; margin: 0 auto; padding: 20px 16px calc(28px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; gap: 20px; }\n    .settings-top { display: flex; align-items: center; gap: 10px; }\n    .settings-title { margin: 0; font-size: 21px; font-weight: 700; }\n    .settings-group { display: flex; flex-direction: column; gap: 8px; }\n    .settings-group-title { margin: 0; font-size: 12.5px; color: var(--ink-2); }\n    .settings-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 12px 14px; border: 1px solid var(--hairline); border-radius: var(--radius); background: #fff; text-align: start; font: inherit; color: inherit; }\n    .settings-row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }\n    .settings-row-title { font-size: 15px; font-weight: 600; }\n    .settings-row-sub { font-size: 12.5px; line-height: 1.4; color: var(--ink-2); }\n    .settings-row.is-due { border-color: rgb(201 130 27 / 0.4); background: rgb(201 130 27 / 0.06); }\n    .settings-row.is-due .settings-row-sub { color: #8a5909; }\n    .settings-row-arrow { color: var(--ink-4); font-size: 20px; line-height: 1; }\n    .settings-field { display: flex; flex-direction: column; gap: 4px; padding: 9px 14px; border: 1px solid var(--hairline); border-radius: var(--radius); background: #fff; }\n    .settings-field input { height: 38px; padding: 0; border: 0; background: none; font: inherit; font-size: 15px; color: var(--ink); outline: none; }\n    .settings-note { margin: 2px 0 0; font-size: 12px; line-height: 1.6; color: var(--ink-2); }\n    .area-add { margin-top: 6px; min-height: 36px; padding: 4px 12px; font-size: 13px; align-self: flex-start; border-color: rgb(115 168 154 / 0.45); background: rgb(115 168 154 / 0.1); color: #2f6455; }\n    .settings-row.static { cursor: default; }\n    .log-delivery { font-size: 12px; color: #2f6455; background: rgb(115 168 154 / 0.16); border-radius: 6px; padding: 1px 7px; }\n    .log-delivery.is-off { color: #8a2a24; background: rgb(194 69 63 / 0.12); }\n    .log-item .linkbtn { align-self: flex-start; }\n    /* ---- area picker ---- */\n    .area-pick { width: 100%; height: 48px; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 12px; font: inherit; font-size: 16px; border: 1px solid var(--hairline); border-radius: var(--control); background: #fff; color: var(--ink); text-align: start; }\n    .area-pick .caret { color: rgb(77 53 51 / 0.4); font-size: 13px; }\n    .area-pick.is-empty { color: var(--ink-3); }\n    .area-warn { margin: 0; font-size: 12.5px; line-height: 1.6; color: #8a5909; }\n    .area-opts { display: flex; flex-direction: column; gap: 5px; }\n    .area-opt { display: flex; align-items: center; gap: 10px; min-height: 52px; padding: 0 14px; border: 1px solid var(--hairline); border-radius: 10px; background: #fff; font: inherit; font-size: 15.5px; color: var(--ink); text-align: start; }\n    .area-opt[aria-pressed=\"true\"] { border-color: var(--teal); box-shadow: inset 0 0 0 1px var(--teal); }\n    .area-opt .tick { margin-inline-start: auto; color: var(--teal); font-size: 15px; font-weight: 700; }\n    .linkbtn.strong { font-weight: 600; }\n    .paste-row { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }\n    .paste-phone { min-height: 36px; padding: 4px 12px; font-size: 13px; border-color: rgb(115 168 154 / 0.45); background: rgb(115 168 154 / 0.1); color: #2f6455; }\n    .paste-hint { margin: 0; font-size: 12px; line-height: 1.5; color: #8a5909; }\n    /* The state pill sits under the name, never beside it, so the name always\n       gets the whole column at every width. */\n    .crow-title { flex-direction: column; align-items: flex-start; gap: 3px; }\n    .crow-title .pill { align-self: flex-start; }\n";

var DAILY_CSS = "\n    /* ---- النسخ اليومية ---- */\n    .daily-list { display: flex; flex-direction: column; gap: 8px; }\n    .daily-row { display: flex; align-items: stretch; gap: 8px; border: 1px solid var(--hairline); border-radius: var(--radius); background: var(--s-surface); }\n    html[data-theme=\"dark\"] .daily-row { background: var(--s-surface-2); border-color: var(--s-line); }\n    .daily-open { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; padding: 11px 12px; border: 0; background: none; font: inherit; color: inherit; text-align: start; cursor: pointer; }\n    .daily-date { font-size: 14.5px; font-weight: 600; color: var(--s-primary); }\n    .daily-counts { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 1px; }\n    .daily-counts .dc { font-size: 11.5px; line-height: 1.6; padding: 0 7px; border-radius: 999px; background: var(--s-surface-2); color: var(--ink-2); white-space: nowrap; }\n    html[data-theme=\"dark\"] .daily-counts .dc { background: var(--surface-2, var(--s-surface)); color: var(--ink-2); }\n    .daily-size { font-size: 11.5px; color: var(--ink-3); }\n    .daily-del { flex: 0 0 auto; align-self: center; margin-inline-end: 8px; min-height: 44px; padding: 0 14px; border: 1px solid var(--s-line-2); border-radius: 999px; background: var(--s-surface); color: var(--s-danger); font: inherit; font-size: 12.5px; cursor: pointer; }\n    html[data-theme=\"dark\"] .daily-del { background: var(--s-surface); border-color: var(--s-line-2); color: var(--s-danger); }\n";

var APPT_CSS = "    /* ---- المواعيد ---- */\n    #screen-appointments { display: flex; flex-direction: column; gap: 12px; padding: 16px 16px 24px; margin: -12px -24px 0; animation: sg-screen-in var(--dur) var(--ease) both; }\n    #screen-appointments[hidden] { display: none !important; }\n    .appts { display: flex; flex-direction: column; gap: 12px; }\n    .appts .card { background: var(--s-surface); border: 1px solid var(--s-line); border-radius: var(--r-lg); box-shadow: var(--sh-1); padding: 14px; display: flex; flex-direction: column; gap: 10px; }\n    .appts .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n    .appts .card-title { font-size: 14px; font-weight: 600; color: var(--ink); }\n    .appts .count { font-size: 12px; color: var(--ink-3); font-variant-numeric: tabular-nums; }\n    .appts .fld { display: flex; flex-direction: column; gap: 5px; }\n    .appts .fld-l { font-size: 12px; color: var(--ink-3); font-weight: 500; }\n    .appts .fld input { height: 46px; width: 100%; padding: 0 14px; border: 1px solid var(--s-line-2); border-radius: 12px; background: var(--s-surface); color: var(--s-primary); font: inherit; font-size: 15.5px; outline: none; }\n    .appts .fld input:focus { border-color: var(--s-accent); }\n    .appts .fld input::placeholder { color: var(--ink-4); }\n    .appts .fld input.ltr { direction: ltr; text-align: left; font-variant-numeric: tabular-nums; }\n    html[data-theme=\"dark\"] .appts .fld input { background: var(--s-surface-2) !important; border-color: var(--s-line-2) !important; color: var(--s-primary) !important; }\n    .appts .loc { display: flex; align-items: center; gap: 10px; }\n    .appts .loc .st { flex: 1 1 auto; min-width: 0; font-size: 12.5px; color: var(--ink-2); display: flex; align-items: center; gap: 6px; }\n    .appts .loc .pin { display: inline-flex; flex: 0 0 auto; }\n    .appts .loc .pin svg { width: 15px; height: 15px; color: var(--s-accent); }\n    .appts .loc .btn { min-height: 40px; font-size: 13px; padding: 0 14px; border-radius: 12px; flex: 0 0 auto; }\n    .appts .when { display: flex; gap: 10px; }\n    .appts .when .fld { flex: 1 1 0; min-width: 0; }\n    .appts .save { width: 100%; min-height: 48px; border-radius: 14px; font-size: 16px; margin-top: 2px; }\n    .appts .hintline { margin: 0; font-size: 12px; line-height: 1.55; color: var(--ink-3); }\n    .appts .footnote { margin: 0; font-size: 12px; line-height: 1.6; color: var(--ink-3); padding: 0 4px; }\n    .appts .appt-seg .count { font-size: 12px; font-weight: 700; color: inherit; opacity: .85; }\n    .appts .appt-edit-actions { margin-top: 2px; }\n    .appts .btn.danger-text { color: var(--s-danger); border-color: var(--s-line-2); }\n    html[data-theme=\"dark\"] .appts .btn.danger-text { color: var(--s-danger) !important; }\n    .appts .cal { display: flex; flex-direction: column; gap: 9px; }\n    .appts .cal-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n    .appts .cal-month { font-size: 14.5px; font-weight: 700; color: var(--s-primary); }\n    .appts .cal-nav { display: flex; gap: 6px; }\n    .appts .cal-nav button { position: relative; width: 40px; height: 40px; border: 1px solid var(--s-line); border-radius: 999px; background: var(--s-surface-2); color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; padding: 0; cursor: pointer; }\n    .appts .cal-nav button:active { background: var(--s-accent-soft); }\n    .appts .cal-nav svg { width: 15px; height: 15px; }\n    .appts .cal-nav button:after { content: \"\"; position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); width: 100%; height: 100%; min-width: 46px; min-height: 46px; }\n    .appts .cal-dow, .appts .cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }\n    .appts .cal-dow span { font-size: 10.5px; color: var(--ink-3); text-align: center; font-weight: 600; }\n    .appts .d { position: relative; height: 42px; border: 1px solid transparent; border-radius: 11px; background: transparent; color: var(--s-primary); font: inherit; font-size: 13.5px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 0; cursor: pointer; font-variant-numeric: tabular-nums; }\n    .appts .d.out { color: var(--ink-4); }\n    .appts .d.has { background: var(--s-accent-soft); border-color: var(--s-accent-line); color: var(--s-accent-ink); font-weight: 700; }\n    .appts .d.today { box-shadow: inset 0 0 0 1px var(--s-line-2); }\n    .appts .d.sel { background: var(--s-primary-btn); border-color: var(--s-primary-btn); color: var(--s-on-primary-btn); font-weight: 700; box-shadow: none; }\n    .appts .d .dot { width: 5px; height: 5px; border-radius: 50%; background: currentColor; opacity: .6; }\n    .appts .d.sel .dot { opacity: .9; }\n    .appts .dayhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n    .appts .dayhead b { font-size: 13.5px; font-weight: 700; color: var(--s-primary); }\n    .appts .list, .appt-list { display: flex; flex-direction: column; gap: 8px; }\n    .appts .appt-empty { margin: 0; font-size: 12.5px; line-height: 1.6; color: var(--ink-3); }\n    .appt { display: flex; align-items: center; gap: 10px; padding: 11px 12px; border: 1px solid var(--s-line); border-radius: 14px; background: var(--s-surface); }\n    .appt .t { flex: 0 0 auto; font-size: 12.5px; font-weight: 700; color: var(--s-accent-ink); background: var(--s-accent-soft); border: 1px solid var(--s-accent-line); border-radius: 999px; padding: 5px 9px; white-space: nowrap; font-variant-numeric: tabular-nums; }\n    .appt .t.bare { color: var(--ink-3); background: var(--s-surface-2); border-color: var(--s-line); font-weight: 600; }\n    .appt .m { flex: 1 1 auto; min-width: 0; border: 0; background: none; font: inherit; color: inherit; text-align: start; padding: 0; cursor: pointer; display: flex; flex-direction: column; gap: 1px; }\n    .appt .n { display: block; min-width: 0; font-size: 14.5px; font-weight: 600; color: var(--s-primary); line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n    .appt .meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 6px; min-width: 0; margin-top: 2px; }\n    .appt .s { min-width: 0; max-width: 100%; font-size: 12px; color: var(--ink-3); line-height: 1.35; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n    .appts .appt-seg .count[hidden] { display: none !important; }\n    .appt .acts { flex: 0 0 auto; display: flex; align-items: center; gap: 6px; }\n    .appt .ib { flex: 0 0 auto; width: 34px; height: 34px; border: 1px solid var(--s-line); border-radius: 10px; background: var(--s-surface-2); color: var(--ink-2); display: inline-flex; align-items: center; justify-content: center; padding: 0; text-decoration: none; cursor: pointer; }\n    .appt .ib svg { width: 17px; height: 17px; }\n    .appt .ib.bell { color: var(--s-accent-ink); }\n    @media (min-width: 360px) { .appts .d { height: 44px; } }\n    @media (max-width: 359px) {\n        .appts .fld input { padding: 0 10px; font-size: 14px; }\n        .appt { gap: 8px; padding: 10px; }\n        .appt .acts { flex-direction: column; gap: 4px; }\n        .appt .ib { width: 30px; height: 30px; }\n        .appt .ib svg { width: 15px; height: 15px; }\n        .appt .t { font-size: 11.5px; padding: 4px 7px; }\n    }\n    .pill.appt-today { background: var(--s-accent-soft); color: var(--s-accent-ink); }\n    .pill.appt-late { background: var(--s-danger-soft); color: var(--s-danger); }\n    .pill.appt-soon { background: var(--s-surface-2); color: var(--ink-2); }";

function injectCustomerStyles() {
        if (document.getElementById('sendgo-customer-css')) return;
        var style = document.createElement('style');
        style.id = 'sendgo-customer-css';
        style.textContent = CUSTOMER_CSS + '\n' + APPT_CSS + '\n' + DAILY_CSS;
        document.head.appendChild(style);
    }

injectCustomerStyles();

/* the design layer ships in composer.html; move it after the screen CSS so it wins */
(function () {
    var design = document.getElementById('sg-design');
    if (design && design.parentNode) design.parentNode.appendChild(design);
})();

var CUSTOMER_LEADS_KEY = 'sendgo-customer-leads.v1';

var customerLeads = S.store.get(CUSTOMER_LEADS_KEY, []);

if (!Array.isArray(customerLeads)) customerLeads = [];

customerLeads = customerLeads.filter(function(lead){return lead && typeof lead.id==='string' && typeof lead.phone==='string';}).map(function(lead){return {id:lead.id,name:typeof lead.name==='string'?lead.name:'',phone:S.normalizeDigits(lead.phone),shop:typeof lead.shop==='string'?lead.shop:'',createdAt:typeof lead.createdAt==='string'?lead.createdAt:new Date().toISOString(),notes:Array.isArray(lead.notes)?lead.notes.filter(function(note){return note && typeof note.text==='string';}):[]};});

var activeCustomerSection = 'customers';

var selectedLeadId = '';

var leadQuery = '';

function saveCustomerLeads(){S.store.set(CUSTOMER_LEADS_KEY,customerLeads);S.invalidateCustomers();}

function newLeadId(){return 'l'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);}

function updateCustomerSectionTabs(){
        var customersButton=document.getElementById('customer-section-customers'), leadsButton=document.getElementById('customer-section-leads');
        if(customersButton){customersButton.setAttribute('aria-selected',activeCustomerSection==='customers'?'true':'false');var cc=document.getElementById('customer-section-customer-count');if(cc)cc.textContent=arabicCount(hisCustomers().length);}
        if(leadsButton){leadsButton.setAttribute('aria-selected',activeCustomerSection==='leads'?'true':'false');var lc=document.getElementById('customer-section-lead-count');if(lc)lc.textContent=arabicCount(customerLeads.length);}
        var cp=document.getElementById('customers-pane'), lp=document.getElementById('leads-pane');
        if(cp)cp.hidden=activeCustomerSection!=='customers';
        if(lp)lp.hidden=activeCustomerSection!=='leads';
    }

/* From home: «كل العملاء» always means the customers list, whatever section he
   looked at last. */
function showCustomerSection(section){
        activeCustomerSection=section==='leads'?'leads':'customers';
        selectedLeadId='';selectedCustomer='';
        updateCustomerSectionTabs();
    }

var customerEditorMode = '';

var customerEditorPhone = '';

var customerDraftPhoto = null;

var photoDbPromise = null;

function openPhotoDb() {
        if (photoDbPromise) return photoDbPromise;
        photoDbPromise = new Promise(function(resolve,reject){
            var request=indexedDB.open('sendgo-customer-photos',1);
            request.onupgradeneeded=function(){request.result.createObjectStore('photos');};
            request.onsuccess=function(){resolve(request.result);};
            request.onerror=function(){reject(request.error||new Error('IndexedDB unavailable'));};
        });
        return photoDbPromise;
    }

function photoDb(action,key,value) {
        return openPhotoDb().then(function(db){return new Promise(function(resolve,reject){
            var tx=db.transaction('photos',action==='get'?'readonly':'readwrite');
            var store=tx.objectStore('photos');
            var req=action==='put'?store.put(value,key):action==='delete'?store.delete(key):action==='clear'?store.clear():store.get(key);
            var result;
            req.onsuccess=function(){result=req.result;};
            req.onerror=function(){reject(req.error);};
            tx.oncomplete=function(){resolve(result);};
            tx.onerror=function(){reject(tx.error||new Error('photo transaction failed'));};
            tx.onabort=function(){reject(tx.error||new Error('photo transaction aborted'));};
        });});
    }

function photoKey(phone) { return S.normalizeDigits(phone); }

function resizeCustomerPhoto(file) {
        return new Promise(function(resolve,reject){
            if(!file){resolve(null);return;}
            var image=new Image(), url=URL.createObjectURL(file);
            image.onload=function(){
                var scale=Math.min(1,900/Math.max(image.naturalWidth,image.naturalHeight));
                var canvas=document.createElement('canvas'); canvas.width=Math.max(1,Math.round(image.naturalWidth*scale)); canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
                var context=canvas.getContext('2d'); context.drawImage(image,0,0,canvas.width,canvas.height);
                URL.revokeObjectURL(url); canvas.toBlob(function(blob){if(blob)resolve(blob);else reject(new Error('photo encode failed'));},'image/jpeg',0.82);
            };
            image.onerror=function(){URL.revokeObjectURL(url);reject(new Error('photo read failed'));}; image.src=url;
        });
    }

function photoDataUrl(blob) {
        return new Promise(function(resolve,reject){var reader=new FileReader();reader.onload=function(){resolve(String(reader.result));};reader.onerror=function(){reject(reader.error);};reader.readAsDataURL(blob);});
    }

function dataUrlBlob(value) {
        var parts=String(value).split(','); var mime=(parts[0].match(/:(.*?);/)||[])[1]||'image/jpeg';
        var raw=atob(parts[1]||''); var bytes=new Uint8Array(raw.length); for(var i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
        return new Blob([bytes],{type:mime});
    }


function saveCustomerRecords() { S.saveCustomerRecords(); }

function saveCustomerRecord(record, oldPhone) {
        var phone=S.normalizeDigits(record.phone); if(!phone) return Promise.reject(new Error('missing phone'));
        var previous = S.customerRecords[phone];
        if (previous && previous.logIdentity && !record.logIdentity) record.logIdentity = previous.logIdentity;
        delete record.fromLog;
        record.phone=phone; record.updatedAt=new Date().toISOString();
        var prior=oldPhone?S.normalizeDigits(oldPhone):'';
        if(prior && prior!==phone && S.customerRecords[prior]) delete S.customerRecords[prior];
        S.customerRecords[phone]=record; delete deletedCustomers[phone];saveDeletedCustomers();saveCustomerRecords();
        if(customerDraftPhoto) return photoDb('put',photoKey(phone),customerDraftPhoto).then(function(){if(prior&&prior!==phone)return photoDb('delete',photoKey(prior));});
        if(prior&&prior!==phone){return photoDb('get',photoKey(prior)).then(function(photo){return photo?photoDb('put',photoKey(phone),photo):null;}).then(function(){return photoDb('delete',photoKey(prior));});}
        return Promise.resolve();
    }

var MOVED_KEY = 'sendgo-moved-records.v1';

function canonicalNumber(phone) {
        return S.canonicalPhone(phone, S.customerAliases(S.log));
    }

function moveCustomerRecord(oldPhone, newPhone, createdTarget) {
        var records = S.customerRecords;
        var record = records[oldPhone];
        if (!record || !newPhone || oldPhone === newPhone) return;
        var undo = S.store.get(MOVED_KEY, {}) || {};
        undo[newPhone] = { at: new Date().toISOString(), oldPhone: oldPhone, record: record, state: customerStates[oldPhone] || null, createdTarget: !!createdTarget };
        S.store.set(MOVED_KEY, undo);
        records[newPhone] = Object.assign({}, record, records[newPhone] || {}, { phone: newPhone });
        delete records[oldPhone];
        if (customerStates[oldPhone]) { if (!customerStates[newPhone]) customerStates[newPhone] = customerStates[oldPhone]; delete customerStates[oldPhone]; saveCustomerStates(); }
        saveCustomerRecords();
        photoDb('get', photoKey(oldPhone)).then(function (blob) {
            return blob ? photoDb('put', photoKey(newPhone), blob).then(function () { return photoDb('delete', photoKey(oldPhone)); }) : null;
        }).catch(function () {});
        S.invalidateCustomers();
        renderCustomers();
        S.toast('اتلمت بيانات الرقم القديم في الكارت ده.', 'تراجع', function () { undoMoveCustomerRecord(newPhone); });
    }

function undoMoveCustomerRecord(newPhone) {
        var records = S.customerRecords;
        var undo = S.store.get(MOVED_KEY, {}) || {};
        var row = undo[newPhone];
        if (!row) return;
        records[row.oldPhone] = row.record;
        if (row.createdTarget) delete records[newPhone];
        if (row.state) { customerStates[row.oldPhone] = row.state; delete customerStates[newPhone]; saveCustomerStates(); }
        delete undo[newPhone];
        S.store.set(MOVED_KEY, undo);
        saveCustomerRecords();
        photoDb('get', photoKey(newPhone)).then(function (blob) {
            return blob ? photoDb('put', photoKey(row.oldPhone), blob).then(function () { return photoDb('delete', photoKey(newPhone)); }) : null;
        }).catch(function () {});
        S.invalidateCustomers();
        renderCustomers();
        S.toast('رجعت بيانات الرقم القديم زي ما كانت.');
    }

function customerProfileRecord(phone) { return S.customerRecords[S.normalizeDigits(phone)] || null; }

function getCustomers(){if(S.customerDirty||!S.customerCache){S.customerCache=buildCustomers();S.customerDirty=false;}return S.customerCache;}

/* العملاء = the customers he added himself. A number that only ever showed up
   in a message he copied is not one (Dec 25, 2026); it keeps its place in the
   log and joins a card the moment he adds it. */
function hisCustomers(){return getCustomers().filter(function(customer){return !!customer.owned;});}

var orderLedgerPending = false;

function orderLedgerSignature(days) {
        return Object.keys(days || {}).sort().map(function (day) {
            var raw = days[day];
            var count = raw && typeof raw === 'object' ? Number(raw.n) : Number(raw);
            var at = raw && typeof raw === 'object' && raw.at ? String(raw.at) : '';
            return day + ':' + (isFinite(count) ? count : 0) + ':' + at;
        }).join('|');
    }

function buildCustomers() {
        /* A closed account is a display link, never a move. The record, the
           state and the photo stay on the number they were saved on until he
           asks for them to be brought together (moveCustomerRecord). */
        var aliases = S.customerAliases(S.log);
        function canonical(phone) { return S.canonicalPhone(phone, aliases); }
        var map = {};
        Object.keys(S.customerRecords).forEach(function(rawPhone){
            var record=S.customerRecords[rawPhone], phone=canonical(rawPhone);
            if(!record||!phone||deletedCustomers[phone])return;
            if(map[phone] && rawPhone!==phone)return;
            var identity = record.logIdentity || {};
            var createdAt = record.createdAt || record.updatedAt || identity.at || new Date().toISOString();
            var latest = record.fromLog
                ? {id:'saved-'+phone, at:identity.at || createdAt, kind:'saved', label:'عميل محفوظ', text:''}
                : {id:'manual-'+phone, at:record.updatedAt || createdAt, kind:'manual', label:'عميل جديد', text:''};
            map[phone]={phone:phone,name:record.name||identity.name||'',nameAt:identity.nameAt,shop:record.shop||'',address:record.address||'',area:record.area||'',location:record.location||null,createdAt:createdAt,latest:latest,history:[],previousPhones:[],manual:!record.fromLog,owned:!record.fromLog,lastOrderAt:identity.orderAt||''};
        });
        S.log.forEach(function (item) {
            var name = '';
            var pair = accountPair(item);
            if (pair) {
                var lines=String(item.text||'').split('\n');
                name=lines.slice(2).join('\n').trim();
            }
            var numbers = customerNumbersIn(item);
            if (pair) numbers=[pair.actual];
            numbers=numbers.map(canonical).filter(function(phone,index,all){return phone&&!deletedCustomers[phone]&&all.indexOf(phone)===index;});
            numbers.forEach(function (phone) {
                if (!map[phone]) map[phone] = { phone: phone, name: '', shop:'', address:'', location:null, latest: null, history: [], previousPhones: [], manual:false, owned:false };
                var customer = map[phone];
                customer.history.push(item);
                if (pair && canonical(pair.actual)===phone && customer.previousPhones.indexOf(pair.closed)<0) customer.previousPhones.push(pair.closed);
                if (!customer.latest || (new Date(item.at).getTime() > new Date(customer.latest.at).getTime() || (customer.latest.kind === 'saved' && item.at === customer.latest.at))) customer.latest = item;
                if (name && (!customer.name || new Date(item.at).getTime() >= new Date(customer.nameAt || 0).getTime())) {
                    customer.name = name;
                    customer.nameAt = item.at;
                }
            });
        });
        /* A row that exists only because of the log keeps the date of the
           message it came from, so «الأرقام» reads the same as it always has.
           The row is not in the list; only the numbers read it. */
        Object.keys(map).forEach(function (phone) {
            var customer = map[phone];
            if (!customer.owned && !customer.createdAt && customer.latest && customer.latest.at) customer.createdAt = customer.latest.at;
        });
        Object.keys(aliases).forEach(function(oldPhone){
            var target=canonical(oldPhone), customer=map[target];
            if (!customer) return;
            if (customer.previousPhones.indexOf(oldPhone)<0) customer.previousPhones.push(oldPhone);
            S.log.forEach(function(item){
                if (customerNumbersIn(item).some(function(number){return canonical(number)===target;}) && customer.history.indexOf(item)<0) customer.history.push(item);
            });
        });
        var list = Object.keys(map).filter(function(key){return !deletedCustomers[key];}).map(function (key) {
            var customer = map[key];
            customer.history.sort(function (a,b) { return new Date(b.at)-new Date(a.at); });
            if(!customer.latest && customer.manual) customer.latest={at:customer.createdAt||new Date().toISOString(),label:'عميل جديد',kind:'manual',text:''};
            customer.notes = customerNotes(customer.phone);
            customer.previousPhones.forEach(function(oldPhone){customer.notes=customer.notes.concat(customerNotes(oldPhone).filter(function(note){return customer.notes.indexOf(note)<0;}));});
            var profile=customerProfileRecord(customer.phone);
            if(!profile){var oldProfile=customer.previousPhones.filter(function(number){return S.customerRecords[number];})[0];if(oldProfile)profile=S.customerRecords[oldProfile];}
            if(profile){customer.manual=!profile.fromLog;customer.name=profile.name||customer.name;customer.shop=profile.shop||customer.shop;customer.address=profile.address||'';customer.area=profile.area||customer.area||'';customer.location=profile.location||null;}
            /* One order, one count. A sales entry is an order by itself. An
               order-producing visit on the same day is the same order reported
               again, so it folds into the sales entries of that day; a visit
               with no sales entry that day is an order of its own. reportCount
               keeps how many log entries back that number. */
            var orderDays = {};
            customer.history.forEach(function (item) {
                if (item.cancelled) return;
                var meta = S.entryMeta(item);
                var day = String(item.at || '').slice(0, 10);
                if (!orderDays[day]) orderDays[day] = { sales: 0, visits: 0 };
                if (meta.kind === 'sales') orderDays[day].sales += 1;
                else if (meta.outcome === ORDER_APP || meta.outcome === ORDER_TELE) orderDays[day].visits += 1;
                else if (meta.kind === 'recipient' && item.counted !== 'no') orderDays[day].recipients = (orderDays[day].recipients || 0) + 1;
            });
            customer.reportCount = 0;
            Object.keys(orderDays).forEach(function (day) {
                var row = orderDays[day];
                customer.reportCount += row.sales + row.visits + (row.recipients || 0);
            });
            /* One number and one date, both from the same place. The log keeps 30
               days, so the per-day order count is written onto the customer record
               and older days stay there; the count and the last-order date are read
               back from that one ledger and can never disagree. */
            var orderRecord = S.customerRecords[customer.phone] || null;
            if (!orderRecord) orderRecord = customer.previousPhones.map(function (number) { return S.customerRecords[number]; }).filter(Boolean)[0] || null;
            var storedDays = orderRecord && orderRecord.orderDays && typeof orderRecord.orderDays === 'object' ? orderRecord.orderDays : {};
            var ledger = {};
            Object.keys(storedDays).forEach(function (day) {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
                var raw = storedDays[day];
                var count = raw && typeof raw === 'object' ? Number(raw.n) : Number(raw);
                var at = raw && typeof raw === 'object' && raw.at ? String(raw.at) : '';
                if (!isFinite(count) || count <= 0) return;
                ledger[day] = { n: count, at: at || day + 'T12:00:00.000Z' };
            });
            Object.keys(orderDays).forEach(function (day) {
                var row = orderDays[day];
                var count = row.sales + Math.max(0, row.visits - row.sales) + (row.recipients || 0);
                var latestAt = '';
                customer.history.forEach(function (item) {
                    if (item.cancelled) return;
                    if (String(item.at || '').slice(0, 10) !== day) return;
                    var meta = S.entryMeta(item);
                    if (!(meta.kind === 'sales' || meta.outcome === ORDER_APP || meta.outcome === ORDER_TELE || (meta.kind === 'recipient' && item.counted !== 'no'))) return;
                    if (!latestAt || new Date(item.at) > new Date(latestAt)) latestAt = item.at;
                });
                ledger[day] = { n: count, at: latestAt || (ledger[day] ? ledger[day].at : day + 'T12:00:00.000Z') };
            });
            if (!Object.keys(ledger).length && customer.lastOrderAt) {
                var seedDay = String(customer.lastOrderAt).slice(0, 10);
                if (/^\d{4}-\d{2}-\d{2}$/.test(seedDay)) ledger[seedDay] = { n: 1, at: customer.lastOrderAt };
            }
            if (orderRecord && orderLedgerSignature(storedDays) !== orderLedgerSignature(ledger)) {
                orderRecord.orderDays = ledger;
                orderLedgerPending = true;
            }
            customer.orderCount = 0;
            Object.keys(ledger).forEach(function (day) { customer.orderCount += ledger[day].n; });
            customer.lastOrderAt = Object.keys(ledger).sort().reduce(function (latest, day) {
                var at = ledger[day].at;
                return !latest || new Date(at) > new Date(latest) ? at : latest;
            }, '') || customer.lastOrderAt || '';
            customer.classification = customerClass(customer);
            customer.priorityReason = customer.classification==='actual'
                ? (customer.orderCount || !customer.lastOrderAt ? arabicCount(customer.orderCount)+' '+(customer.orderCount===1?'أوردر':customer.orderCount===2?'أوردرين':'أوردرات')+(customer.lastOrderAt?'، آخرهم '+relativeOrderAge(customer.lastOrderAt):'') : 'آخر أوردر '+relativeOrderAge(customer.lastOrderAt))
                : customer.classification==='self' ? 'شغال مع نفسه، لسه مجربش'
                : customer.classification==='deferred' ? 'مؤجل'
                : customer.classification==='refuse' ? 'مش عايز يتعامل'
                : 'مفيش حالة لسه';
            return customer;
        }).sort(function(a,b){
            if(customerSort==='recent') return new Date(b.latest.at)-new Date(a.latest.at);
            var rank={actual:0,self:1,deferred:2,'':3,refuse:4};
            var ar=Object.prototype.hasOwnProperty.call(rank,a.classification)?rank[a.classification]:2;
            var br=Object.prototype.hasOwnProperty.call(rank,b.classification)?rank[b.classification]:2;
            if(ar!==br) return ar-br;
            if(a.classification==='actual' && b.classification==='actual'){
                if(a.orderCount!==b.orderCount) return b.orderCount-a.orderCount;
                if(a.lastOrderAt!==b.lastOrderAt) return new Date(b.lastOrderAt)-new Date(a.lastOrderAt);
            }
            return new Date(b.latest.at)-new Date(a.latest.at);
        });
        if (orderLedgerPending) { orderLedgerPending = false; saveCustomerRecords(); }
        return list;
    }


function westernDigits(value) { return String(value).replace(/[٠-٩۰-۹]/g,function(digit){var all='٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';var at=all.indexOf(digit);return at<10?String(at):String(at-10);}); }

/* العدادات بأرقام لاتينية: الخمسة العربية «٥» بتترسم دايرة صغيرة وبتتقري صفر
   على أحجام الشيبس الصغيرة، وده اللي خلّى «الكل ٥» تبان «الكل ٠». */
function arabicCount(n) { return String(n); }
function arWord(n, one, two, many) { n = Number(n) || 0; return arabicCount(n) + ' ' + (n === 1 ? one : n === 2 ? two : many); }

function relativeOrderAge(iso) {
        var elapsed=Math.max(0,Date.now()-new Date(iso).getTime());
        var days=Math.floor(elapsed/86400000);
        if(days===0)return 'النهاردة';
        if(days===1)return 'من يوم';
        if(days===2)return 'من يومين';
        if(days<11)return 'من '+arabicCount(days)+' أيام';
        return 'من '+arabicCount(days)+' يوم';
    }

function customersLabel(n) {
        if (n === 1) return 'عميل واحد';
        if (n === 2) return 'عميلين';
        if (n >= 3 && n <= 10) return arabicCount(n) + ' عملاء';
        return arabicCount(n) + ' عميل';
    }

function customerDate(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return S.pad2(d.getDate()) + '/' + S.pad2(d.getMonth()+1) + '/' + d.getFullYear();
    }

/* الأرقام على الشاشة لاتينية — الخمسة العربية بتتقري صفر على الأحجام الصغيرة */
function easternDigits(text) { return String(text); }

/* الشاشة بتعرض التاريخ عربي-هندي، والتصدير بيفضل لاتيني عشان الملف يفتح بره */
function customerDateAr(iso) { return easternDigits(customerDate(iso)); }

/* ---------- his own fields ---------- */

var LOG_KIND_LABELS = { sales: 'بيع', visit: 'زيارة', tele: 'تليفون', followup: 'متابعة', note: 'ملاحظة', order: 'أوردر', recipient: 'تغير المستلم' };
var FIELDS_KEY = 'sendgo-customer-fields.v1';

var VALUES_KEY = 'sendgo-customer-values.v1';

var TRASH_KEY = 'sendgo-customer-field-trash.v1';

var FIELD_TYPES = { text:'نص', number:'رقم', date:'تاريخ', choice:'اختيار', longtext:'نص طويل', location:'موقع', photo:'صورة' };

var BUILTIN_IDS = ['shop','name','phone','state','address','location','lastOrder','orderCount','lastActivity','notes'];

var DEFAULT_FIELDS = [
        { id:'shop', label:'اسم المحل', type:'text', inCard:true, required:true, builtin:true },
        { id:'name', label:'الاسم', type:'text', inCard:true, required:false, builtin:true },
        { id:'phone', label:'رقم الموبايل', type:'number', inCard:true, required:true, builtin:true },
        { id:'state', label:'الحالة', type:'choice', inCard:true, required:false, builtin:true },
        { id:'address', label:'العنوان', type:'longtext', inCard:false, required:false, builtin:true },
        { id:'lastOrder', label:'آخر أوردر', type:'date', inCard:false, required:false, builtin:true },
        { id:'orderCount', label:'عدد الأوردرات', type:'number', inCard:false, required:false, builtin:true }
    ];

function normalizeFields(raw) {
        var out = [];
        (Array.isArray(raw) ? raw : []).forEach(function (field) {
            if (!field || typeof field.id !== 'string' || !field.id) return;
            if (out.some(function (f) { return f.id === field.id; })) return;
            out.push({
                id: field.id,
                label: typeof field.label === 'string' && field.label.trim() ? field.label.trim() : 'حقل',
                type: FIELD_TYPES[field.type] ? field.type : 'text',
                inCard: !!field.inCard,
                required: !!field.required,
                builtin: BUILTIN_IDS.indexOf(field.id) >= 0
            });
        });
        return out;
    }

function defaultFields() { return DEFAULT_FIELDS.map(function (f) { return Object.assign({}, f); }); }

function loadCustomerFields() {
        var raw = S.store.get(FIELDS_KEY, null);
        if (!Array.isArray(raw)) { var seed = defaultFields(); S.store.set(FIELDS_KEY, seed); return seed; }
        var clean = normalizeFields(raw);
        if (!clean.length) { clean = defaultFields(); S.store.set(FIELDS_KEY, clean); }
        return clean;
    }

var customerFields = loadCustomerFields();

var fieldValues = (function () {
        var raw = S.store.get(VALUES_KEY, {});
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    })();

function saveCustomerFields() { S.store.set(FIELDS_KEY, customerFields);S.invalidateCustomers(); }

function saveFieldValues() { S.store.set(VALUES_KEY, fieldValues); }

var trashFields = (function () {
        var raw = S.store.get(TRASH_KEY, []);
        return Array.isArray(raw) ? raw.filter(function (f) { return f && typeof f.id === 'string' && typeof f.label === 'string'; }) : [];
    })();

function saveTrashFields() { S.store.set(TRASH_KEY, trashFields); }

function fieldValueFor(phone, id) {
        var bag = fieldValues[S.normalizeDigits(phone)];
        return bag && typeof bag[id] === 'string' ? bag[id] : '';
    }

function setFieldValue(phone, id, value) {
        var key = S.normalizeDigits(phone);
        if (!fieldValues[key] || typeof fieldValues[key] !== 'object') fieldValues[key] = {};
        fieldValues[key][id] = String(value || '');
        saveFieldValues();
    }

function builtinValue(customer, id) {
        var record = customerProfileRecord(customer.phone);
        if (id === 'shop') return customer.shop || '';
        if (id === 'name') return customer.name || '';
        if (id === 'phone') return customer.phone || '';
        if (id === 'state') return customer.classification ? CUSTOMER_STATE_META[customer.classification].long : '';
        if (id === 'address') return (record && record.address) || customer.address || '';
        if (id === 'location') return record && record.location ? 'مسجل على الخريطة' : '';
        if (id === 'lastOrder') return customer.lastOrderAt ? customerDate(customer.lastOrderAt) : '';
        if (id === 'orderCount') return customer.orderCount ? String(customer.orderCount) : '';
        if (id === 'lastActivity') return customer.history && customer.history.length ? customerDate(customer.latest.at) : '';
        if (id === 'notes') return customer.notes && customer.notes.length ? customer.notes[0].text : '';
        return '';
    }

function formatDateValue(value) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        return m ? m[3] + '/' + m[2] + '/' + m[1] : value;
    }

function fieldText(customer, field) {
        if (field.builtin) return builtinValue(customer, field.id);
        var raw = fieldValueFor(customer.phone, field.id);
        if (raw && field.type === 'date') return formatDateValue(raw);
        return raw;
    }

function customerTitle(customer) {
        var cardFields = customerFields.filter(function (f) { return f.inCard; });
        for (var i = 0; i < cardFields.length; i++) {
            var text = fieldText(customer, cardFields[i]);
            if (text) return text;
        }
        return customer.shop || customer.name || customer.phone;
    }

function composerCustomerCard(customer) {
        return {phone:customer.phone, title:customer.shop||customer.name||customer.phone, shop:customer.shop, name:customer.name,
            classLabel:customer.classification ? CUSTOMER_STATE_META[customer.classification].label : '',
            orderAge:customer.lastOrderAt ? relativeOrderAge(customer.lastOrderAt) : ''};
    }

function composerSearchKey(value) {
        return String(value || '').toLowerCase().replace(/[أإآ]/g,'ا').replace(/ى/g,'ي').replace(/[\u0640\u064b-\u065f\u0670]/g,'').trim();
    }

function composerCustomerMatches(value, preferred) {
        var query = composerSearchKey(value);
        var numeric = /^[+٠-٩۰-۹0-9 ().-]+$/.test(query) ? S.normalizeDigits(query) : '';
        var matches = hisCustomers().filter(function (customer) {
            if (!query) return true;
            if (numeric && [customer.phone].concat(customer.previousPhones).some(function (phone) { return phone.indexOf(numeric) >= 0; })) return true;
            return composerSearchKey([customer.shop,customer.name,customer.phone].join(' ')).indexOf(query) >= 0;
        });
        matches.sort(function (left, right) {
            var leftExact = !!numeric && left.phone === numeric, rightExact = !!numeric && right.phone === numeric;
            if (leftExact !== rightExact) return leftExact ? -1 : 1;
            if (left.phone === preferred && right.phone !== preferred) return -1;
            if (right.phone === preferred && left.phone !== preferred) return 1;
            return Date.parse(right.latest.at) - Date.parse(left.latest.at);
        });
        return {total:matches.length, rows:matches.slice(0,6).map(composerCustomerCard)};
    }

function whatsappNumber(phone) {
        var digits = S.normalizeDigits(phone);
        return digits.length === 11 && digits.charAt(0) === '0' ? '20' + digits.slice(1) : digits;
    }

function waLink(phone) { return 'https://wa.me/' + encodeURIComponent(whatsappNumber(phone)); }

var WA_SVG = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 3h14a2 2 0 012 2v10a2 2 0 01-2 2H9l-4 4V5a2 2 0 012-2z"/></svg>';

function waButton(phone, label) {
        var link = S.el('a', { class: 'wa-btn', href: waLink(phone), target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'واتساب ' + (label || '') });
        link.innerHTML = WA_SVG;
        return link;
    }

function initialOf(text) {
        var clean = String(text || '').replace(/^(محل|سوبر ماركت|بقالة|ميني ماركت|مخبز|صيدلية)\s+/, '').replace(/^ال/, '').trim();
        return clean ? clean.charAt(0) : '؟';
    }

function emptyState(host, message, actionLabel, action) {
        var wrap = S.el('div', { class: 'fieldcard', style: 'text-align:center' });
        wrap.appendChild(S.el('p', { class: 'hint', text: message, style: 'margin:0 0 10px' }));
        if (actionLabel) {
            var btn = S.el('button', { type: 'button', class: 'btn primary', text: actionLabel });
            btn.addEventListener('click', action);
            wrap.appendChild(btn);
        }
        host.appendChild(wrap);
    }

/* ---------- list ---------- */

var AREA_STREET_WORDS = ['شارع', 'ش ', 'بجوار', 'جنب', 'أمام', 'امام', 'خلف', 'عمارة', 'برج', 'ميدان', 'كوبري', 'كوبرى', 'بعد', 'قبل', 'الدور', 'الطابق', 'رقم', 'منزل', 'بيت'];

function areaOf(customer) {
        var saved = String((customer && customer.area) || '').trim();
        if (saved) return saved;
        var address = String(builtinValue(customer, 'address') || '').trim();
        if (!address) return '';
        var parts = address.split(/[،,\n]| - |–|—/).map(function (p) { return p.trim(); }).filter(Boolean);
        function streety(word) {
            return AREA_STREET_WORDS.some(function (w) { return word.indexOf(w) === 0; }) || /^\d+$/.test(word);
        }
        for (var i = parts.length - 1; i >= 0; i--) {
            if (!streety(parts[i]) && parts[i].length <= 24) return parts[i];
        }
        var words = (parts[parts.length - 1] || '').split(/\s+/).filter(Boolean);
        for (var j = words.length - 1; j >= 0; j--) {
            if (words[j].length >= 3 && !streety(words[j])) return words[j].slice(0, 24);
        }
        return '';
    }

function customerSearchText(customer) {
        var bits = [customer.name || '', customer.shop || '', customerTitle(customer), builtinValue(customer, 'address') || '', areaOf(customer)];
        (customer.notes || []).slice(0, 10).forEach(function (note) { if (note && note.text) bits.push(note.text); });
        customerFields.forEach(function (field) {
            var value = fieldText(customer, field);
            if (value) bits.push(String(value));
        });
        return bits.join(' ').toLowerCase();
    }

/* ---------- the numbers ----------
   Four numbers over the customers and the log he already has: the shop that
   ordered the most, the average orders of a customer who actually ordered,
   the new customers this month and the ones who ordered this month. Nothing
   here touches the report or the counting rule. */
function statsSummary() {
        var customers = getCustomers();
        var ordered = customers.filter(function (customer) { return (customer.orderCount || 0) > 0; });
        var top = null;
        ordered.forEach(function (customer) {
            if (!top || (customer.orderCount || 0) > (top.orderCount || 0)) top = customer;
        });
        var totalOrders = ordered.reduce(function (sum, customer) { return sum + (customer.orderCount || 0); }, 0);
        var month = new Date().toISOString().slice(0, 7);
        function inMonth(value) { return String(value || '').slice(0, 7) === month; }
        return {
            top: top ? (top.shop || top.name || top.phone) : '',
            topOrders: top ? (top.orderCount || 0) : 0,
            average: ordered.length ? totalOrders / ordered.length : 0,
            ordered: ordered.length,
            fresh: customers.filter(function (customer) { return inMonth(customer.createdAt); }).length,
            thisMonth: customers.filter(function (customer) { return inMonth(customer.lastOrderAt); }).length
        };
    }

function statsLine(label, value) {
        var row = S.el('div', { class: 'kv' });
        row.appendChild(S.el('span', { class: 'k', text: label }));
        row.appendChild(S.el('span', { class: 'v', text: value }));
        return row;
    }

function buildStatsSheet() {
        var host = document.getElementById('stats-sheet');
        if (host) return host;
        host = S.el('div', { id: 'stats-sheet', class: 'sheet' });
        host.hidden = true;
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { text: 'الأرقام' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'قفل', text: '✕' });
        close.addEventListener('click', closeStatsSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('p', { class: 'sheet-lead', text: 'محسوبة من اللي متسجل على الموبايل ده. الشهر ده هو الشهر اللي إحنا فيه.' }));
        body.appendChild(S.el('div', { id: 'stats-card', class: 'sheet-card' }));
        body.appendChild(S.el('p', { id: 'stats-note', class: 'sheet-lead' }));
        host.appendChild(body);
        host.addEventListener('click', function (ev) { if (ev.target === host) closeStatsSheet(); });
        (document.querySelector('main.page') || document.body).appendChild(host);
        return host;
    }

function renderStatsSheet() {
        var card = document.getElementById('stats-card');
        if (!card) return;
        var stats = statsSummary();
        card.textContent = '';
        card.appendChild(statsLine('أكتر محل بيطلب', stats.top ? stats.top + ' · ' + arabicCount(stats.topOrders) + ' أوردر' : 'لسه مفيش أوردر'));
        card.appendChild(statsLine('متوسط الأوردرات للعميل', easternDigits(stats.ordered ? stats.average.toFixed(1) : '0').replace('.', '\u066b')));
        card.appendChild(statsLine('عملاء جداد الشهر ده', arabicCount(stats.fresh)));
        card.appendChild(statsLine('عملاء طلبوا الشهر ده', arabicCount(stats.thisMonth)));
        var note = document.getElementById('stats-note');
        if (note) note.textContent = stats.ordered ? 'المتوسط على ' + arWord(stats.ordered, 'عميل طلب فعلاً', 'عميلين طلبوا فعلاً', 'عميل طلبوا فعلاً') + '، مش على كل العملاء.' : 'المتوسط بيتحسب على العملاء اللي طلبوا فعلاً.';
    }

function openStatsSheet() {
        var host = buildStatsSheet();
        renderStatsSheet();
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function closeStatsSheet() {
        var host = document.getElementById('stats-sheet');
        if (host) host.hidden = true;
        document.documentElement.style.overflow = '';
    }

function customerAreas(customers) {
        var counts = {};
        customers.forEach(function (c) { var a = areaOf(c); if (a) counts[a] = (counts[a] || 0) + 1; });
        return Object.keys(counts).map(function (name) { return { name: name, count: counts[name] }; })
            .sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name, 'ar'); });
    }

function clearCustomerFilters() {
        customerQuery = '';
        customerFilter = 'all';
        customerArea = '';
        areaPanelOpen = false;
        var box = document.getElementById('customer-search');
        if (box) box.value = '';
        renderCustomers();
    }


/* ---------- one search over everything ----------
   The drawer search reads what is already on the phone: customers, leads,
   appointments, notes and the log. No network, no index to build, nothing
   written. It walks the arrays in memory and returns plain rows; the drawer
   draws them and opens whatever he taps. */
function drawerSearch(query) {
    var raw = String(query || '').trim();
    if (raw.length < 2) return { query: raw, total: 0, groups: [] };
    var q = raw.toLowerCase().replace(/\s+/g, ' ');
    var qd = S.normalizeDigits(raw);
    function has(text) { return !!text && String(text).toLowerCase().indexOf(q) > -1; }
    function hasNum(phone) { return !!qd && S.normalizeDigits(phone).indexOf(qd) > -1; }
    function line(bits) { return bits.filter(function (b) { return !!b; }).join(' · '); }
    var groups = [];
    var customers = [];
    getCustomers().forEach(function (c) {
        if (!(has(c.name) || has(c.shop) || has(c.area) || has(c.address) || hasNum(c.phone))) return;
        customers.push({ kind: 'customer', ref: c.phone, title: c.name || c.phone, meta: line([c.name ? c.phone : '', c.shop, c.area]) });
    });
    if (customers.length) groups.push({ key: 'customers', label: 'العملاء', items: customers.slice(0, 8), more: Math.max(0, customers.length - 8) });
    var leads = [];
    customerLeads.forEach(function (l) {
        if (!(has(l.name) || has(l.shop) || hasNum(l.phone))) return;
        leads.push({ kind: 'lead', ref: l.id, title: l.name || l.phone, meta: line([l.phone, l.shop]) });
    });
    if (leads.length) groups.push({ key: 'leads', label: 'المهتمين', items: leads.slice(0, 8), more: Math.max(0, leads.length - 8) });
    var appts = [];
    sortedAppointments().forEach(function (a) {
        if (!(has(a.name) || hasNum(a.phone))) return;
        appts.push({ kind: 'appointment', ref: a.id, title: apptTitle(a), meta: line([apptShortDate(a.date), a.time ? apptTimeText(a.time) : 'من غير وقت']) });
    });
    if (appts.length) groups.push({ key: 'appointments', label: 'المواعيد', items: appts.slice(0, 8), more: Math.max(0, appts.length - 8) });
    var notes = [];
    S.notes.forEach(function (n) {
        if (!has(n.text)) return;
        var t = String(n.text || '').replace(/\s+/g, ' ').trim();
        notes.push({ kind: 'note', ref: n.id, title: t.length > 70 ? t.slice(0, 70) + '…' : t, meta: n.at ? customerDate(n.at) : '' });
    });
    if (notes.length) groups.push({ key: 'notes', label: 'الملاحظات', items: notes.slice(0, 8), more: Math.max(0, notes.length - 8) });
    var logs = [];
    for (var i = 0; i < S.log.length; i += 1) {
        var item = S.log[i];
        if (!(has(item.text) || hasNum(item.phone))) continue;
        var body = String(item.text || '').replace(/\s+/g, ' ').trim();
        logs.push({ kind: 'log', ref: item.id, title: (LOG_KIND_LABELS[item.kind] || item.label || item.kind) + ' · ' + (body.length > 60 ? body.slice(0, 60) + '…' : body), meta: line([item.phone, customerDate(item.at)]) });
        if (logs.length >= 40) break;
    }
    if (logs.length) groups.push({ key: 'log', label: 'السجل', items: logs.slice(0, 8), more: Math.max(0, logs.length - 8) });
    var total = groups.reduce(function (sum, g) { return sum + g.items.length + g.more; }, 0);
    return { query: raw, total: total, groups: groups };
}

/* Opening a row lands on the thing itself: the customer's card, the lead's
   card, the appointment, or the section that holds the note or the log line. */
function openCustomerCard(phone) {
    showCustomerSection('customers');
    activeCustomerSection = 'customers';
    selectedCustomer = phone || '';
    renderCustomers();
}

function openLeadCard(id) {
    showCustomerSection('leads');
    activeCustomerSection = 'leads';
    selectedLeadId = id || '';
    renderCustomers();
}

function renderCustomers() {
        S.customersDirty = false;
        var list = document.getElementById('customer-list');
        var detail = document.getElementById('customer-detail');
        var editor = document.getElementById('customer-editor');
        var searchHost = document.getElementById('customer-search');
        var filters = document.getElementById('customer-filters');
        var sortHost = document.getElementById('customer-sort');
        var countHost = document.getElementById('customer-count');
        var foot = document.getElementById('customer-foot');
        if (!list || !detail) return;
        updateCustomerSectionTabs();
        var headBar = document.getElementById('customers-head');
        var tabsBar = document.getElementById('customer-sections');
        if (activeCustomerSection === 'leads') {
            if (selectionMode) { selectionMode = false; selectedPhones = {}; }
            renderSelectionBar([]);
            if (headBar) headBar.hidden = false;
            if (tabsBar) tabsBar.hidden = false;
            renderLeads();
            return;
        }
        var customers = hisCustomers();
        var summary = document.getElementById('customer-summary');
        var needsVisit = customers.filter(function (c) { return !c.classification; }).length;
        /* العدد بيظهر مرة واحدة تحت، فوق لسطر الحالة بس — عشان مفيش رقمين لنفس الحاجة */
        if (summary) summary.textContent = customers.length ? (needsVisit ? arabicCount(needsVisit) + (needsVisit === 1 ? ' محتاج زيارة' : ' محتاجين زيارة') : 'مفيش حد محتاج زيارة') : 'مفيش عملاء لسه';
        if (selectedCustomer) {
            if (selectionMode) { selectionMode = false; selectedPhones = {}; }
            renderSelectionBar([]);
            var selected = customers.filter(function (c) { return c.phone === selectedCustomer || c.previousPhones.indexOf(selectedCustomer) >= 0; })[0];
            if (selected) {
                if (editor) editor.hidden = true;
                list.hidden = true;
                if (searchHost && searchHost.parentElement) searchHost.parentElement.hidden = true;
                if (filters) filters.hidden = true;
                if (sortHost) sortHost.hidden = true;
                if (countHost) countHost.hidden = true;
                var areaPanelHide = document.getElementById('customer-area-panel');
                var activeRowHide = document.getElementById('customer-active');
                if (areaPanelHide) areaPanelHide.hidden = true;
                if (activeRowHide) activeRowHide.hidden = true;
                if (foot) foot.hidden = true;
                var topBar = document.getElementById('customers-head');
                var sectionsBar = document.getElementById('customer-sections');
                if (topBar) topBar.hidden = true;
                if (sectionsBar) sectionsBar.hidden = true;
                detail.hidden = false;
                renderCustomerDetail(selected, detail);
                return;
            }
            selectedCustomer = '';
        }
        if (editor) editor.hidden = true;
        detail.hidden = true;
        detail.textContent = '';
        list.hidden = false;
        if (searchHost && searchHost.parentElement) searchHost.parentElement.hidden = false;
        if (filters) filters.hidden = false;
        if (sortHost) sortHost.hidden = false;
        if (countHost) countHost.hidden = false;
        if (foot) foot.hidden = false;
        var topBar = document.getElementById('customers-head');
        var sectionsBar = document.getElementById('customer-sections');
        if (topBar) topBar.hidden = false;
        if (sectionsBar) sectionsBar.hidden = false;
        if (searchHost && document.activeElement !== searchHost) searchHost.value = customerQuery;
        if (filters) {
            filters.textContent = '';
            var counts = { all: customers.length, unset: 0 };
            STATE_ORDER.forEach(function (key) { counts[key] = 0; });
            Object.keys(CUSTOMER_STATE_META).forEach(function (key) { if (counts[key] === undefined) counts[key] = 0; });
            customers.forEach(function (c) { var stateKey = c.classification; if (!stateKey) counts.unset += 1; else counts[stateKey] = (counts[stateKey] || 0) + 1; });
            function chip(label, key, count) {
                var btn = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': customerFilter === key ? 'true' : 'false' });
                btn.appendChild(S.el('span', { text: label }));
                btn.appendChild(S.el('span', { class: 'n', text: arabicCount(count) }));
                btn.addEventListener('click', function () { customerFilter = key; renderCustomers(); });
                return btn;
            }
            filters.appendChild(chip('الكل', 'all', counts.all));
            if (counts.unset) filters.appendChild(chip('محتاج زيارة', 'unset', counts.unset));
            if (counts.unset) { } 
            STATE_ORDER.forEach(function (key) { if (counts[key]) filters.appendChild(chip(CUSTOMER_STATE_META[key].label, key, counts[key])); });
        }
        if (sortHost) {
            sortHost.textContent = customerSort === 'priority' ? 'الأولوية ▾' : 'الأحدث ▾';
            sortHost.onclick = function () { customerSort = customerSort === 'priority' ? 'recent' : 'priority'; renderCustomers(); };
        }
        var areas = customerAreas(customers);
        if (customerArea && !areas.some(function (a) { return a.name === customerArea; })) customerArea = '';
        var areaBtn = document.getElementById('customer-area');
        if (areaBtn) {
            areaBtn.textContent = customerArea ? 'المنطقة: ' + customerArea + ' ▾' : 'المنطقة ▾';
            areaBtn.setAttribute('aria-expanded', areaPanelOpen ? 'true' : 'false');
            areaBtn.hidden = !areas.length;
        }
        var areaPanel = document.getElementById('customer-area-panel');
        if (areaPanel) {
            areaPanel.textContent = '';
            areaPanel.hidden = !(areaPanelOpen && areas.length);
            if (!areaPanel.hidden) {
                var allArea = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': customerArea ? 'false' : 'true' });
                allArea.appendChild(S.el('span', { text: 'كل المناطق' }));
                allArea.appendChild(S.el('span', { class: 'n', text: String(customers.filter(function (c) { return areaOf(c); }).length) }));
                allArea.addEventListener('click', function () { customerArea = ''; areaPanelOpen = false; renderCustomers(); });
                areaPanel.appendChild(allArea);
                areas.forEach(function (area) {
                    var areaChip = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': customerArea === area.name ? 'true' : 'false' });
                    areaChip.appendChild(S.el('span', { text: area.name }));
                    areaChip.appendChild(S.el('span', { class: 'n', text: String(area.count) }));
                    areaChip.addEventListener('click', function () { customerArea = customerArea === area.name ? '' : area.name; areaPanelOpen = false; renderCustomers(); });
                    areaPanel.appendChild(areaChip);
                });
            }
        }
        var activeRow = document.getElementById('customer-active');
        if (activeRow) {
            activeRow.textContent = '';
            var activeFilters = [];
            if (customerQuery.trim()) activeFilters.push({ text: 'بحث: ' + customerQuery.trim(), clear: function () { customerQuery = ''; var box = document.getElementById('customer-search'); if (box) box.value = ''; } });
            if (customerArea) activeFilters.push({ text: customerArea, clear: function () { customerArea = ''; } });
            if (customerFilter !== 'all') activeFilters.push({ text: customerFilter === 'unset' ? 'محتاج زيارة' : CUSTOMER_STATE_META[customerFilter].label, clear: function () { customerFilter = 'all'; } });
            activeRow.hidden = !activeFilters.length;
            if (activeFilters.length) {
                activeFilters.forEach(function (item) {
                    var fchip = S.el('button', { type: 'button', class: 'fchip', 'aria-label': 'شيل ' + item.text });
                    fchip.appendChild(S.el('span', { text: item.text }));
                    fchip.appendChild(S.el('span', { class: 'x', text: '✕' }));
                    fchip.addEventListener('click', function () { item.clear(); renderCustomers(); });
                    activeRow.appendChild(fchip);
                });
                var clearAll = S.el('button', { type: 'button', class: 'fclear', text: 'مسح الفلاتر' });
                clearAll.addEventListener('click', clearCustomerFilters);
                activeRow.appendChild(clearAll);
            }
        }
        if (foot) {
            foot.textContent = '';
            foot.appendChild(S.el('span', { text: 'الكارت بيوريك اللي انت مختاره بس · ' }));
            var link = S.el('button', { type: 'button', text: 'تخصيص الكارت ›' });
            link.addEventListener('click', openFieldsScreen);
            foot.appendChild(link);
        }
        var filtered = customers.filter(customerPassesFilters);
        if (countHost) countHost.textContent = filtered.length === customers.length ? customersLabel(customers.length) : filtered.length + ' من ' + customersLabel(customers.length);
        Object.keys(selectedPhones).forEach(function (phone) {
            if (!customers.some(function (c) { return c.phone === phone; })) delete selectedPhones[phone];
        });
        if (!customers.length) {
            list.textContent = '';
            renderSelectionBar([]);
            emptyState(list, 'مفيش عملاء لسه. ضيف أول عميل وتقدر تظبط حقوله بعدين زي ما تحب.', 'ضيف أول عميل', function () { openCustomerEditor(''); });
            return;
        }
        if (!filtered.length) {
            list.textContent = '';
            var anyFilter = !!(customerQuery.trim() || customerArea || customerFilter !== 'all');
            renderSelectionBar([]);
            if (anyFilter) {
                emptyState(list, 'مفيش عميل مطابق للفلاتر دي. شيل حاجة منهم وهتلاقيه.', 'مسح الفلاتر', clearCustomerFilters);
            } else {
                emptyState(list, 'مفيش عملاء لسه. ضيف أول عميل وتقدر تظبط حقوله بعدين زي ما تحب.', 'ضيف أول عميل', function () { openCustomerEditor(''); });
            }
            return;
        }
        list.textContent = '';
        filtered.forEach(function (customer) { list.appendChild(customerCardEl(customer)); });
        renderSelectionBar(filtered);
    }

function customerCardEl(customer) {
        var card = S.el('div', { class: 'crow' });
        var open = S.el('button', { type: 'button', class: 'crow-open' });
        var title = customerTitle(customer);
        var avatar = S.el('span', { class: 'avatar', text: initialOf(title) });
        var record = customerProfileRecord(customer.phone);
        if (record && record.hasPhoto) {
            photoDb('get', photoKey(customer.phone)).then(function (blob) {
                if (!blob) return;
                var img = S.el('img', { alt: '' });
                img.src = URL.createObjectURL(blob);
                avatar.textContent = '';
                avatar.appendChild(img);
            }).catch(function () {});
        }
        var main = S.el('div', { class: 'crow-main' });
        var titleRow = S.el('div', { class: 'crow-title' });
        titleRow.appendChild(S.el('span', { class: 'crow-name', text: title }));
        if (customer.classification) titleRow.appendChild(S.el('span', { class: 'pill ' + CUSTOMER_STATE_META[customer.classification].cls, text: CUSTOMER_STATE_META[customer.classification].label }));
        main.appendChild(titleRow);
        var bits = [];
        if (customerFields.some(function (f) { return f.id === 'phone'; })) bits.push(customer.phone);
        if (customer.name && customer.name !== title) bits.push(customer.name);
        if (!bits.length) bits.push(customer.phone);
        main.appendChild(S.el('p', { class: 'crow-meta', text: bits.join(' · ') }));
        var tags = [];
        /* The state is already on the pill next to the name; its own wording
           ("مؤجل", "مش عايز يتعامل") must not show a second time as a tag. */
        var stateLabel = customer.classification ? CUSTOMER_STATE_META[customer.classification].label : '';
        var reason = customer.priorityReason || '';
        if (stateLabel && reason.indexOf(stateLabel) === 0) reason = '';
        if (reason) tags.push(reason);
        if (customer.notes.length) tags.push('● ملاحظة');
        if (tags.length) {
            var tagRow = S.el('div', { class: 'crow-tag' });
            tags.forEach(function (text) { tagRow.appendChild(S.el('span', { class: 'tag', text: text })); });
            main.appendChild(tagRow);
        }
        open.appendChild(avatar);
        open.appendChild(main);
        open.addEventListener('click', function () {
            if (selectionMode) { toggleCustomerSelection(customer.phone); return; }
            selectedCustomer = customer.phone;
            renderCustomers();
        });
        card.addEventListener('pointerdown', function (ev) { startLongPress(ev, customer); });
        card.addEventListener('pointermove', watchLongPressMove);
        card.addEventListener('pointerup', cancelLongPress);
        card.addEventListener('pointercancel', cancelLongPress);
        card.addEventListener('pointerleave', cancelLongPress);
        /* A press that already turned into a selection must not also open the
           card, and the release must not land on whatever is under the finger. */
        card.addEventListener('click', function (ev) {
            if (!longPressFired) return;
            longPressFired = false;
            ev.preventDefault();
            ev.stopPropagation();
        }, true);
        card.appendChild(open);
        if (selectionMode) {
            var picked = !!selectedPhones[customer.phone];
            if (picked) card.classList.add('is-picked');
            var tick = S.el('button', { type: 'button', class: 'pick-tick', 'aria-pressed': picked ? 'true' : 'false', 'aria-label': (picked ? 'شيل ' : 'اختار ') + title, text: picked ? '✓' : '' });
            tick.addEventListener('click', function (ev) { ev.stopPropagation(); toggleCustomerSelection(customer.phone); });
            card.appendChild(tick);
        } else {
            card.appendChild(waButton(customer.phone, title));
        }
        return card;
    }


/* ---------- one customer ---------- */

function renderCustomerDetail(customer, host) {
        host.textContent = '';
        var record = customerProfileRecord(customer.phone) || {};
        var head = S.el('div', { class: 'cust-head' });
        var back = S.el('button', { type: 'button', class: 'icon-btn', text: '›', 'aria-label': 'رجوع لقائمة العملاء' });
        back.addEventListener('click', function () { selectedCustomer = ''; renderCustomers(); });
        head.appendChild(back);
        var box = S.el('div', { class: 'grow' });
        box.appendChild(S.el('h3', { class: 'cust-title', text: customerTitle(customer), style: 'font-size:19px' }));
        var sub = [];
        if (customer.name && customer.name !== customerTitle(customer)) sub.push(customer.name);
        if (customerFields.some(function (f) { return f.id === 'phone'; })) sub.push(customer.phone);
        box.appendChild(S.el('p', { class: 'cust-sub', text: sub.join(' · ') }));
        head.appendChild(box);
        if (customer.classification) head.appendChild(S.el('span', { class: 'pill ' + CUSTOMER_STATE_META[customer.classification].cls, text: CUSTOMER_STATE_META[customer.classification].label }));
        host.appendChild(head);
        var actions = S.el('div', { class: 'cust-actions' });
        actions.appendChild(S.el('a', { class: 'btn', href: waLink(customer.phone), target: '_blank', rel: 'noopener noreferrer', text: 'واتساب' }));
        actions.appendChild(S.el('a', { class: 'btn', href: 'tel:' + encodeURIComponent(customer.phone), text: 'اتصل' }));
        if (record.location) actions.appendChild(S.el('a', { class: 'btn', href: 'https://maps.google.com/?q=' + encodeURIComponent(record.location.lat + ',' + record.location.lng), target: '_blank', rel: 'noopener noreferrer', text: 'الخريطة' }));
        actions.appendChild(S.el('button', { type: 'button', class: 'btn', text: 'رجّعلي', onclick: function () { openReturnSheet(customer.phone, customerTitle(customer), function () { renderCustomers(); }); } }));
        host.appendChild(actions);
        var returnNote = returnNoteFor(customer.phone);
        if (returnNote) host.appendChild(returnLineEl(returnNote));
        /* An appointment he took at this customer's shop shows here and nowhere
           else on the card: it never sets the status, never adds an order and
           never adds a visit. */
        var apptList = customerAppointments(customer);
        if (apptList.length) {
            host.appendChild(S.el('p', { class: 'label', text: 'المواعيد' }));
            var apptBox = S.el('div', { class: 'appt-list' });
            apptList.forEach(function (appt) { apptBox.appendChild(apptCardRow(appt)); });
            host.appendChild(apptBox);
            host.appendChild(S.el('p', { class: 'hint', text: 'المواعيد مش بتغيّر حالة العميل، ومش بتتحسب أوردر ولا زيارة.' }));
        }
        if (S.startFromCustomer) {
            var quick = S.el('div', {class:'cust-actions customer-compose-actions',role:'group','aria-label':'ابدأ رسالة للعميل'});
            quick.appendChild(S.el('button', {type:'button',class:'btn',text:'ابدأ زيارة',onclick:function () { S.startFromCustomer('visit',composerCustomerCard(customer)); }}));
            quick.appendChild(S.el('button', {type:'button',class:'btn',text:'ابدأ بيع',onclick:function () { S.startFromCustomer('sales',composerCustomerCard(customer)); }}));
            quick.appendChild(S.el('button', {type:'button',class:'btn',text:'تغير المستلم',onclick:function () { S.startFromCustomer('recipient',composerCustomerCard(customer)); }}));
            host.appendChild(quick);
        }
        var foot = S.el('p', { class: 'cust-foot' });
        foot.appendChild(S.el('span', { text: 'الحقول دي انت اللي مختارها · ' }));
        var link = S.el('button', { type: 'button', text: 'تعديل الحقول ›' });
        link.addEventListener('click', openFieldsScreen);
        foot.appendChild(link);
        host.appendChild(foot);
        if (record.hasPhoto) {
            photoDb('get', photoKey(customer.phone)).then(function (blob) {
                if (!blob) return;
                var img = S.el('img', { class: 'customer-photo', alt: 'صورة ' + (customer.shop || customer.name) });
                img.src = URL.createObjectURL(blob);
                img.addEventListener('click', function () { showCustomerPhoto(img.src); });
                host.insertBefore(img, actions.nextSibling);
            }).catch(function () {});
        }
        var card = S.el('div', { class: 'fieldcard' });
        var shown = 0;
        customerFields.forEach(function (field) {
            if (field.id === 'state') return;
            var text = fieldText(customer, field);
            if (!text && !field.required) return;
            var row = S.el('div', { class: 'kv' });
            row.appendChild(S.el('span', { class: 'k', text: field.label }));
            row.appendChild(S.el('span', { class: 'v' + (field.type === 'number' ? ' num' : ''), text: text || '—' }));
            card.appendChild(row);
            shown += 1;
        });
        if (shown) host.appendChild(card);
        if (customer.reportCount > customer.orderCount) {
            host.appendChild(S.el('p', { class: 'cust-sub', text: arWord(customer.orderCount, 'أوردر متسجل', 'أوردرين متسجلين', 'أوردر متسجلين') + ' في ' + arWord(customer.reportCount, 'تقرير', 'تقريرين', 'تقارير') + ' · الزيارة والأوردر لنفس الطلب بيتحسبوا أوردر واحد.' }));
        }
        if (customerFields.some(function (f) { return f.id === 'state'; })) {
            host.appendChild(S.el('p', { class: 'label', text: 'الحالة' }));
            host.appendChild(stateChipRow(customer.phone, customer.classification));
        }
        if (customer.previousPhones.length) host.appendChild(S.el('p', { class: 'cust-sub', text: 'رقم سابق: ' + customer.previousPhones.join('، ') }));
        var movable = customer.previousPhones.filter(function (old) { return !!S.customerRecords[old]; })[0];
        if (movable) {
            var moveButton = S.el('button', { type: 'button', class: 'btn wide', text: 'لمّ بيانات الرقم القديم ' + movable + ' في الكارت ده' });
            moveButton.addEventListener('click', function () {
                var created = !S.customerRecords[customer.phone];
                S.confirmDestructive('هننقل اسم المحل والعنوان والصورة من ' + movable + ' على ' + customer.phone + '. الرقم القديم هيفضل في السجل، وتقدر ترجع في أي وقت.', function () {
                    moveCustomerRecord(movable, customer.phone, created);
                });
            });
            host.appendChild(moveButton);
        }
        host.appendChild(S.el('p', { class: 'label', text: 'ملاحظات' }));
        var noteList = S.el('div', { class: 'customer-notes' });
        customer.notes.slice(0, 3).forEach(function (note) { noteList.appendChild(S.renderAttachedNote(note, 'customer', customer, function () { renderCustomers(); })); });
        if (!customer.notes.length) noteList.appendChild(S.el('p', { class: 'hint', text: 'مفيش ملاحظات على العميل ده.' }));
        host.appendChild(noteList);
        var area = S.el('textarea', { rows: '2', placeholder: 'اكتب ملاحظة على العميل' });
        host.appendChild(area);
        var noteHint = S.el('p', { class: 'hint' });
        host.appendChild(noteHint);
        var addNoteBtn = S.el('button', { type: 'button', class: 'btn wide', text: '+ أضف ملاحظة' });
        addNoteBtn.addEventListener('click', function () { addCustomerNote(customer.phone, area, noteHint); });
        host.appendChild(addNoteBtn);
        if (customer.history.length) {
            host.appendChild(S.el('p', { class: 'label', text: 'آخر النشاط' }));
            var rows = S.el('div', { class: 'actrows' });
            customer.history.slice(0, 3).forEach(function (item) {
                var row = S.el('div', { class: 'actrow' });
                row.appendChild(S.el('span', { class: 'd', text: customerDateAr(item.at) }));
                row.appendChild(S.el('span', { class: 'k', text: LOG_KIND_LABELS[item.kind] || item.label || item.kind }));
                row.appendChild(S.el('span', { class: 't', text: String(item.text || '').split('\n').join(' · ') }));
                rows.appendChild(row);
            });
            host.appendChild(rows);
        }
        var actions2 = S.el('div', { class: 'cust-actions' });
        var edit = S.el('button', { type: 'button', class: 'btn', text: 'تعديل البيانات' });
        edit.addEventListener('click', function () { openCustomerEditor(customer.phone); });
        actions2.appendChild(edit);
        var del = S.el('button', { type: 'button', class: 'btn', text: 'حذف العميل', style: 'color:#8a2a24' });
        del.addEventListener('click', function () { deleteCustomer(customer); });
        actions2.appendChild(del);
        host.appendChild(actions2);
    }


/* ---------- رجّعلي: the customer he wants to come back to ----------
   It is a normal reminder note with a date and the hour 9, so it shows up in
   the reminders card on the home screen by itself and rides in the backup. The
   text starts with «رجّعلي » so the card knows to show the date without a
   clock, and so it survives a restore that rebuilds the notes. */

var RETURN_PREFIX = 'رجّعلي ';
var RETURN_BELL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5s1.5-1.5 1.5-5.5z"/><path d="M10 18.5a2.2 2.2 0 0 0 4 0"/></svg>';

function isReturnNote(note) {
        return !!note && (note.reminder === true || String(note.text || '').indexOf(RETURN_PREFIX) === 0);
    }

function returnNoteFor(phone) {
        var key = S.normalizeDigits(phone);
        var today = S.todayKey();
        var found = null;
        (S.notes || []).forEach(function (note) {
            if (!note || note.status === 'done' || note.status === 'cancelled') return;
            if (!isReturnNote(note)) return;
            if (S.normalizeDigits(note.customerPhone || '') !== key) return;
            if (!note.date || note.date < today) return;
            if (!found || note.date < found.date) found = note;
        });
        return found;
    }

function returnLabel(dateKey) {
        return S.dayLabel(dateKey);
    }

function returnDayFromToday(days) {
        var date = new Date();
        date.setDate(date.getDate() + days);
        return date.getFullYear() + '-' + S.pad2(date.getMonth() + 1) + '-' + S.pad2(date.getDate());
    }

function returnDayAfterMonth() {
        var date = new Date();
        var day = date.getDate();
        date.setMonth(date.getMonth() + 1);
        if (date.getDate() < day) date.setDate(0);
        return date.getFullYear() + '-' + S.pad2(date.getMonth() + 1) + '-' + S.pad2(date.getDate());
    }

function saveReturnNote(phone, title, dateKey, onDone) {
        var key = S.normalizeDigits(phone);
        var text = RETURN_PREFIX + title;
        var existing = null;
        (S.notes || []).forEach(function (note) {
            if (!note || note.status === 'done' || note.status === 'cancelled') return;
            if (!isReturnNote(note)) return;
            if (S.normalizeDigits(note.customerPhone || '') !== key) return;
            existing = note;
        });
        if (existing) {
            existing.text = text;
            existing.date = dateKey;
            existing.time = '09:00';
            existing.at = new Date().toISOString();
            existing.reminder = true;
        } else {
            S.notes.unshift({ id: S.newNoteId(), text: text, status: '', at: new Date().toISOString(), date: dateKey, time: '09:00', customerPhone: key, reminder: true });
        }
        S.saveNotes();
        if (onDone) onDone();
    }

function clearReturnNote(phone, onDone) {
        var key = S.normalizeDigits(phone);
        S.notes = (S.notes || []).filter(function (note) {
            if (!isReturnNote(note)) return true;
            return S.normalizeDigits(note.customerPhone || '') !== key;
        });
        S.saveNotes();
        if (onDone) onDone();
    }

function returnLineEl(note) {
        var line = S.el('p', { class: 'cust-return' });
        var icon = S.el('span', { style: 'display:inline-flex;width:16px;height:16px;flex:0 0 auto' });
        icon.innerHTML = RETURN_BELL;
        line.appendChild(icon);
        var text = S.el('span');
        text.appendChild(document.createTextNode('هرجعله '));
        text.appendChild(S.el('b', { text: returnLabel(note.date) }));
        line.appendChild(text);
        return line;
    }

var returnTarget = null;

function buildReturnSheet() {
        var host = document.getElementById('return-sheet');
        if (host) return host;
        host = S.el('div', { id: 'return-sheet', class: 'sheet' });
        host.hidden = true;
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { text: 'رجّعلي بعد…' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'قفل', text: '✕' });
        close.addEventListener('click', closeReturnSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('p', { class: 'sheet-lead', id: 'return-lead' }));
        body.appendChild(S.el('div', { class: 'area-opts', id: 'return-options' }));
        var custom = S.el('div', { id: 'return-custom', class: 'date-row' });
        custom.hidden = true;
        var field = S.el('label', { class: 'field' });
        field.appendChild(S.el('span', { class: 'field-label', text: 'التاريخ' }));
        var input = S.el('input', { type: 'date', id: 'return-date' });
        field.appendChild(input);
        custom.appendChild(field);
        var save = S.el('button', { type: 'button', class: 'btn primary', text: 'احفظ' });
        save.addEventListener('click', function () {
            if (!returnTarget) return;
            if (!input.value) { input.focus(); return; }
            var when = input.value;
            saveReturnNote(returnTarget.phone, returnTarget.title, when, returnTarget.onDone);
            closeReturnSheet();
            S.toast('اتحفظ. هيفضل في التذكيرات ' + returnLabel(when) + '.');
        });
        custom.appendChild(save);
        body.appendChild(custom);
        body.appendChild(S.el('p', { class: 'sheet-lead', id: 'return-note' }));
        host.appendChild(body);
        host.addEventListener('click', function (ev) { if (ev.target === host) closeReturnSheet(); });
        (document.querySelector('main.page') || document.body).appendChild(host);
        return host;
    }

function renderReturnSheet() {
        if (!returnTarget) return;
        var lead = document.getElementById('return-lead');
        if (lead) lead.textContent = 'هنحط «' + returnTarget.title + '» في كارت التذكيرات في الرئيسية في اليوم اللي تختاره، ومش هيتبعت أي رسالة لوحده.';
        var note = document.getElementById('return-note');
        var current = returnNoteFor(returnTarget.phone);
        if (note) note.textContent = current ? 'محدد دلوقتي: ' + returnLabel(current.date) + '.' : '';
        var options = document.getElementById('return-options');
        if (!options) return;
        options.textContent = '';
        var choices = [
            { label: 'بعد أسبوع', date: returnDayFromToday(7) },
            { label: 'بعد أسبوعين', date: returnDayFromToday(14) },
            { label: 'بعد شهر', date: returnDayAfterMonth() }
        ];
        choices.forEach(function (choice) {
            var btn = S.el('button', { type: 'button', class: 'area-opt' });
            btn.appendChild(S.el('span', { text: choice.label }));
            btn.appendChild(S.el('span', { class: 'return-when', text: returnLabel(choice.date) }));
            btn.addEventListener('click', function () {
                if (!returnTarget) return;
                saveReturnNote(returnTarget.phone, returnTarget.title, choice.date, returnTarget.onDone);
                closeReturnSheet();
                S.toast('اتحفظ. هيفضل في التذكيرات ' + returnLabel(choice.date) + '.');
            });
            options.appendChild(btn);
        });
        var pick = S.el('button', { type: 'button', class: 'area-opt' });
        pick.appendChild(S.el('span', { text: 'تاريخ أحدده' }));
        pick.appendChild(S.el('span', { class: 'return-when', text: '⌄' }));
        pick.addEventListener('click', function () {
            var custom = document.getElementById('return-custom');
            if (!custom) return;
            custom.hidden = !custom.hidden;
            if (!custom.hidden) {
                var input = document.getElementById('return-date');
                if (input) { if (!input.value) input.value = returnDayFromToday(7); try { input.focus(); } catch (error) {} }
            }
        });
        options.appendChild(pick);
        if (current) {
            var drop = S.el('button', { type: 'button', class: 'btn wide', text: 'شيل الرجوع', style: 'color:#8a2a24' });
            drop.addEventListener('click', function () {
                if (!returnTarget) return;
                clearReturnNote(returnTarget.phone, returnTarget.onDone);
                closeReturnSheet();
                S.toast('الرجوع اتشال.');
            });
            options.appendChild(drop);
        }
    }

function openReturnSheet(phone, title, onDone) {
        returnTarget = { phone: S.normalizeDigits(phone), title: title || phone, onDone: onDone || function () {} };
        var host = buildReturnSheet();
        var custom = document.getElementById('return-custom');
        if (custom) custom.hidden = true;
        renderReturnSheet();
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function closeReturnSheet() {
        var host = document.getElementById('return-sheet');
        if (host) host.hidden = true;
        var settings = document.getElementById('settings-screen');
        document.documentElement.style.overflow = settings && !settings.hidden ? 'hidden' : '';
    }

/* ---------- editor ---------- */

function openCustomerEditor(phone) {
        if (selectionMode) { selectionMode = false; selectedPhones = {}; renderSelectionBar([]); }
        var customer = phone ? getCustomers().filter(function (c) { return c.phone === phone; })[0] : null;
        var record = phone ? Object.assign({ name: customer ? customer.name : '', shop: customer ? customer.shop : '', address: customer ? customer.address : '' }, customerProfileRecord(phone) || {}) : {};
        selectedCustomer = '';
        customerEditorMode = phone ? 'edit' : 'new';
        customerEditorPhone = phone || '';
        renderCustomerEditor(record, phone || '');
    }

/* The number he already copied. One tap reads the clipboard and keeps the
   eleven digits, with no camera and nothing to download. */
function pastePhoneEl(target) {
        var wrap = S.el('div', { class: 'paste-row' });
        var button = S.el('button', { type: 'button', class: 'btn paste-phone', text: 'الصق الرقم' });
        var hint = S.el('p', { class: 'paste-hint' });
        hint.hidden = true;
        function say(text) { hint.textContent = text; hint.hidden = false; }
        function fill(text) {
            var digits = S.onlyDigits(S.normalizeDigits(String(text || '')));
            var match = digits.match(/01[0125]\d{8}/) || digits.match(/\d{10,13}/);
            if (!match) { say('مالقيتش رقم في الكليبورد. انسخ الرقم الأول.'); return; }
            target.value = match[0];
            hint.hidden = true;
            target.focus();
        }
        button.addEventListener('click', function () {
            if (navigator.clipboard && navigator.clipboard.readText) {
                navigator.clipboard.readText().then(fill, function () {
                    say('مش قادر أقرا الكليبورد. دوس مطول على الخانة واختار لصق.');
                    target.focus();
                });
                return;
            }
            say('الجهاز ده مش بيسمح باللصق من هنا. دوس مطول على الخانة واختار لصق.');
            target.focus();
        });
        wrap.appendChild(button);
        wrap.appendChild(hint);
        return wrap;
    }

function renderCustomerEditor(record, oldPhone) {
        var host = document.getElementById('customer-editor');
        if (!host) return;
        var list = document.getElementById('customer-list');
        var detail = document.getElementById('customer-detail');
        var searchHost = document.getElementById('customer-search');
        var filters = document.getElementById('customer-filters');
        var sortHost = document.getElementById('customer-sort');
        var countHost = document.getElementById('customer-count');
        var foot = document.getElementById('customer-foot');
        if (list) list.hidden = true;
        if (detail) { detail.hidden = true; }
        if (searchHost && searchHost.parentElement) searchHost.parentElement.hidden = true;
        if (filters) filters.hidden = true;
        if (sortHost) sortHost.hidden = true;
        if (countHost) countHost.hidden = true;
        if (foot) foot.hidden = true;
        host.textContent = '';
        host.hidden = false;
        var form = S.el('div', { class: 'customer-form' });
        form.appendChild(S.el('p', { class: 'label', text: oldPhone ? 'تعديل بيانات العميل' : 'عميل جديد' }));
        var inputs = {};
        var state = '';
        var areaChoice = { value: String(record.area || '').trim() };
        customerFields.forEach(function (field) {
            if (field.id === 'lastOrder' || field.id === 'orderCount' || field.id === 'lastActivity' || field.id === 'notes') return;
            if (field.id === 'state') { state = customerStates[oldPhone] ? customerStates[oldPhone].state : ''; return; }
            var wrap = S.el('label', { class: 'field' });
            wrap.appendChild(S.el('span', { class: 'field-label', text: field.label + (field.required ? ' *' : '') }));
            var value = field.builtin ? (field.id === 'phone' ? (oldPhone || '') : (record[field.id] || '')) : fieldValueFor(oldPhone, field.id);
            var input;
            if (field.type === 'longtext') input = S.el('textarea', { rows: '3' });
            else if (field.type === 'number') input = S.el('input', { type: 'tel', inputmode: 'tel', dir: 'ltr', autocomplete: 'off' });
            else if (field.type === 'date') input = S.el('input', { type: 'date' });
            else input = S.el('input', { type: 'text', autocomplete: 'off', dir: 'auto' });
            input.value = value || '';
            wrap.appendChild(input);
            form.appendChild(wrap);
            inputs[field.id] = input;
            if (field.id === 'phone') form.appendChild(pastePhoneEl(input));
            if (field.id === 'address') form.appendChild(areaFieldEl(areaChoice, 'المنطقة', null));
        });
        if (customerFields.some(function (f) { return f.id === 'state'; })) {
            form.appendChild(S.el('p', { class: 'field-label', text: 'الحالة' }));
            form.appendChild(stateChipRow(oldPhone || '', state));
        }
        var locationLine = S.el('p', { class: 'customer-location', text: record.location ? 'الموقع: مسجل على الخريطة' : 'الموقع مش متسجل' });
        form.appendChild(locationLine);
        var locationButton = S.el('button', { type: 'button', class: 'btn', text: 'خد اللوكيشن' });
        locationButton.addEventListener('click', function () {
            if (!navigator.geolocation) { locationLine.textContent = 'الموقع مش متاح على الجهاز ده.'; return; }
            locationButton.disabled = true;
            locationButton.textContent = 'بجيب اللوكيشن…';
            navigator.geolocation.getCurrentPosition(function (position) {
                record.location = { lat: position.coords.latitude, lng: position.coords.longitude };
                locationLine.textContent = 'الموقع: مسجل على الخريطة';
                locationButton.disabled = false;
                locationButton.textContent = 'خد اللوكيشن';
            }, function () {
                locationLine.textContent = 'ماقدرتش أجيب اللوكيشن. جرّب تاني وانت سامح للموقع.';
                locationButton.disabled = false;
                locationButton.textContent = 'خد اللوكيشن';
            }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
        });
        form.appendChild(locationButton);
        var photoWrap = S.el('div', { class: 'field' });
        photoWrap.appendChild(S.el('span', { class: 'field-label', text: 'صورة المحل' }));
        var photoInput = S.el('input', { type: 'file', class: 'customer-photo-input', accept: 'image/*', capture: 'environment', tabindex: '-1', 'aria-label': 'صورة المحل' });
        photoInput.style.display = 'none';
        var photoButton = S.el('button', { type: 'button', class: 'btn', text: record.hasPhoto ? 'غيّر الصورة' : 'صوّر المحل' });
        photoButton.addEventListener('click', function () { photoInput.click(); });
        photoWrap.appendChild(photoButton);
        photoWrap.appendChild(photoInput);
        form.appendChild(photoWrap);
        if (record.hasPhoto) {
            photoDb('get', photoKey(oldPhone)).then(function (blob) {
                if (!blob) return;
                var img = S.el('img', { class: 'customer-photo', alt: 'صورة المحل' });
                img.src = URL.createObjectURL(blob);
                img.addEventListener('click', function () { showCustomerPhoto(img.src); });
                form.insertBefore(img, photoWrap);
            }).catch(function () {});
        }
        photoInput.addEventListener('change', function () {
            var file = photoInput.files && photoInput.files[0];
            if (!file) return;
            resizeCustomerPhoto(file).then(function (blob) {
                customerDraftPhoto = blob;
                record.hasPhoto = true;
                photoButton.textContent = 'غيّر الصورة';
                var old = form.querySelector('.customer-photo');
                if (old) old.remove();
                var img = S.el('img', { class: 'customer-photo', alt: 'معاينة صورة المحل' });
                img.src = URL.createObjectURL(blob);
                form.insertBefore(img, photoWrap);
            }, function () {
                locationLine.textContent = 'ماقدرتش أجهز الصورة. اختار صورة تانية.';
            });
        });
        var error = S.el('p', { class: 'form-error', 'aria-live': 'polite' });
        error.hidden = true;
        form.appendChild(error);
        var actions = S.el('div', { class: 'cust-actions' });
        var cancel = S.el('button', { type: 'button', class: 'btn', text: 'إلغاء' });
        cancel.addEventListener('click', function () {
            customerDraftPhoto = null;
            customerEditorMode = '';
            customerEditorPhone = '';
            host.hidden = true;
            if (oldPhone) selectedCustomer = oldPhone;
            renderCustomers();
        });
        var save = S.el('button', { type: 'button', class: 'btn primary', text: 'حفظ العميل' });
        save.addEventListener('click', function () {
            var missing = [];
            customerFields.forEach(function (field) {
                if (!field.required || !inputs[field.id]) return;
                if (!String(inputs[field.id].value || '').trim()) missing.push(field.label);
            });
            if (missing.length) {
                error.hidden = false;
                error.textContent = 'ناقص: ' + missing.join('، ');
                return;
            }
            var phone = S.normalizeDigits(inputs.phone ? inputs.phone.value : oldPhone);
            if (!phone) {
                error.hidden = false;
                error.textContent = 'اكتب رقم الموبايل.';
                return;
            }
            var existing = S.customerRecords[phone];
            if (existing && !existing.fromLog && phone !== S.normalizeDigits(oldPhone || '')) {
                error.hidden = false;
                error.textContent = 'الرقم ده مسجل لعميل تاني: ' + (existing.shop || existing.name || phone);
                return;
            }
            error.hidden = true;
            var next = Object.assign({}, record, {
                phone: phone,
                createdAt: record.createdAt || new Date().toISOString()
            });
            if (inputs.shop) next.shop = inputs.shop.value.trim();
            if (inputs.name) next.name = inputs.name.value.trim();
            if (inputs.address) next.address = inputs.address.value.trim();
            next.area = areaChoice.value;
            customerFields.forEach(function (field) {
                if (field.builtin || !inputs[field.id]) return;
                setFieldValue(phone, field.id, inputs[field.id].value.trim());
            });
            saveCustomerRecord(next, oldPhone).then(function () {
                if (!oldPhone && !existing && (!customerStates[phone] || !customerStates[phone].manual)) {
                    /* Keep what the log already says about this number (a state the
                       card suggested from his messages); a number with nothing
                       behind it starts where a new customer always started. */
                    var suggestedState = customerStates[phone] && customerStates[phone].state;
                    customerStates[phone] = { state: suggestedState || 'deferred', manual: false };
                }
                saveCustomerStates();
                customerDraftPhoto = null;
                customerEditorMode = '';
                customerEditorPhone = '';
                host.hidden = true;
                selectedCustomer = phone;
                renderCustomers();
            }).catch(function () {
                error.hidden = false;
                error.textContent = 'ماقدرتش أحفظ على الجهاز. جرّب تاني.';
            });
        });
        actions.appendChild(cancel);
        actions.appendChild(save);
        form.appendChild(actions);
        host.appendChild(form);
    }

function showCustomerPhoto(src) {
        var overlay = document.getElementById('customer-photo-large');
        if (!overlay) return;
        overlay.querySelector('img').src = src;
        overlay.hidden = false;
    }

function deleteCustomer(customer) {
        var label = customer.name || customer.phone;
        S.confirmDestructive('تحذف العميل ' + label + '؟\nهتتمسح بيانات الكارت والحالة وملاحظاته، لكن رسائل سجل اليوم هتفضل زي ما هي.', function () {
            var phones = [customer.phone].concat(customer.previousPhones || []);
            phones.forEach(function (phone) {
                delete S.customerRecords[phone];
                delete customerStates[phone];
                delete fieldValues[S.normalizeDigits(phone)];
                deletedCustomers[phone] = true;
                S.notes = S.notes.filter(function (note) {
                    return S.normalizeDigits(note.customerPhone || '') !== S.normalizeDigits(phone) && !(S.normalizeDigits(phone).length >= 8 && S.normalizeDigits(note.text || '').indexOf(S.normalizeDigits(phone)) >= 0);
                });
                photoDb('delete', photoKey(phone)).catch(function () {});
            });
            saveCustomerRecords();
            saveCustomerStates();
            saveFieldValues();
            saveDeletedCustomers();
            S.saveNotes();
            selectedCustomer = '';
            renderCustomers();
        });
    }

/* ---------- selecting several customers at once (Dec 25, 2026) ----------
   He asked to tick as many customers as he wants and run one action on all of
   them: one status, or one delete. While the mode is on, the tick takes the
   WhatsApp button's place on the card and the actions sit in a bar at the
   bottom. Nothing here writes anything the single-customer paths do not. */
var selectionMode = false;
var selectedPhones = {};

/* Long press on a card, the way the apps he uses work (Dec 25, 2026): hold a
   card still for about half a second and the list goes into selection with
   that card picked. Moving the finger, scrolling, or pressing a button inside
   the card cancels it, so nothing changes for a normal tap or a scroll. */
var LONG_PRESS_MS = 480;
var LONG_PRESS_SLOP = 10;
var longPressTimer = null;
var longPressStart = null;
var longPressPhone = '';
var longPressFired = false;

function cancelLongPress() {
        if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
        longPressStart = null;
        longPressPhone = '';
    }

function startLongPress(ev, customer) {
        if (selectionMode) return;
        if (ev.pointerType === 'mouse' && ev.button !== 0) return;
        /* The buttons inside the card keep doing their own job. */
        if (ev.target && ev.target.closest && ev.target.closest('a, .wa-btn, .call-btn, .map-btn')) return;
        cancelLongPress();
        longPressFired = false;
        longPressStart = { x: ev.clientX, y: ev.clientY };
        longPressPhone = customer.phone;
        longPressTimer = setTimeout(function () {
            longPressTimer = null;
            longPressStart = null;
            longPressFired = true;
            try { if (navigator.vibrate) navigator.vibrate(12); } catch (error) { /* no vibration here */ }
            selectionMode = true;
            selectedPhones = {};
            if (longPressPhone) selectedPhones[longPressPhone] = true;
            longPressPhone = '';
            renderCustomers();
        }, LONG_PRESS_MS);
    }

function watchLongPressMove(ev) {
        if (!longPressStart) return;
        if (Math.abs(ev.clientX - longPressStart.x) > LONG_PRESS_SLOP || Math.abs(ev.clientY - longPressStart.y) > LONG_PRESS_SLOP) cancelLongPress();
    }

if (typeof window !== 'undefined') window.addEventListener('scroll', cancelLongPress, { passive: true });

function customerCountText(n) {
        if (n === 1) return 'عميل واحد';
        if (n === 2) return 'عميلين';
        return arabicCount(n) + ' عملاء';
    }

/* The list filter, in one place: the list and the bulk action read it the
   same way, so a customer the filter hides is out of the action too. */
function customerPassesFilters(c) {
        var queryDigits = S.normalizeDigits(customerQuery);
        var queryName = customerQuery.toLowerCase().trim();
        var numberMatch = !queryDigits || S.normalizeDigits(c.phone).indexOf(queryDigits) >= 0 || c.previousPhones.some(function (phone) { return S.normalizeDigits(phone).indexOf(queryDigits) >= 0; });
        var textMatch = !queryName || customerSearchText(c).indexOf(queryName) >= 0;
        var stateMatch = customerFilter === 'all' || (customerFilter === 'unset' ? !c.classification : c.classification === customerFilter);
        var areaMatch = !customerArea || areaOf(c) === customerArea;
        var searchMatch = (!queryDigits && !queryName) || (queryDigits && numberMatch) || (queryName && textMatch);
        return searchMatch && stateMatch && areaMatch;
    }

function selectionTargets() {
        return hisCustomers().filter(customerPassesFilters).filter(function (c) { return !!selectedPhones[c.phone]; });
    }

function toggleCustomerSelection(phone) {
        if (selectedPhones[phone]) delete selectedPhones[phone];
        else selectedPhones[phone] = true;
        renderCustomers();
    }

function stopSelecting() {
        selectionMode = false;
        selectedPhones = {};
        renderCustomers();
    }

function buildSelectionBar() {
        var host = document.getElementById('selection-bar');
        if (host) return host;
        host = S.el('div', { id: 'selection-bar', class: 'selection-bar', role: 'region', 'aria-label': 'العملاء المحددين' });
        var count = S.el('span', { class: 'selection-count', id: 'selection-count' });
        var status = S.el('button', { type: 'button', class: 'btn', id: 'selection-status', text: 'غيّر الحالة' });
        var remove = S.el('button', { type: 'button', class: 'btn danger', id: 'selection-delete', text: 'حذف' });
        var done = S.el('button', { type: 'button', class: 'icon-btn selection-done', id: 'selection-done', 'aria-label': 'إنهاء التحديد', text: '✕' });
        status.addEventListener('click', openBulkStatusSheet);
        remove.addEventListener('click', confirmBulkDelete);
        done.addEventListener('click', stopSelecting);
        host.appendChild(count);
        host.appendChild(status);
        host.appendChild(remove);
        host.appendChild(done);
        host.hidden = true;
        document.body.appendChild(host);
        return host;
    }

function renderSelectionBar(list) {
        var host = buildSelectionBar();
        var picked = (list || []).filter(function (c) { return !!selectedPhones[c.phone]; });
        var chip = document.getElementById('customer-select');
        if (chip) chip.setAttribute('aria-pressed', selectionMode ? 'true' : 'false');
        document.body.classList.toggle('sg-selecting', !!selectionMode);
        var screen = document.getElementById('screen-customers');
        if (screen) screen.classList.toggle('is-selecting', !!selectionMode);
        if (!selectionMode) { host.hidden = true; return; }
        host.hidden = false;
        var countEl = document.getElementById('selection-count');
        if (countEl) countEl.textContent = picked.length ? arabicCount(picked.length) + (picked.length === 1 ? ' محدد' : ' محددين') : 'مفيش حد محدد';
        var statusBtn = document.getElementById('selection-status');
        var deleteBtn = document.getElementById('selection-delete');
        if (statusBtn) statusBtn.disabled = !picked.length;
        if (deleteBtn) deleteBtn.disabled = !picked.length;
    }

function closeBulkStatusSheet() {
        var host = document.getElementById('bulk-status-sheet');
        if (host) host.hidden = true;
        document.documentElement.style.overflow = '';
    }

function openBulkStatusSheet() {
        var targets = selectionTargets();
        if (!targets.length) return;
        var host = document.getElementById('bulk-status-sheet');
        if (!host) {
            host = S.el('div', { id: 'bulk-status-sheet', class: 'sheet' });
            host.hidden = true;
            host.addEventListener('click', function (ev) { if (ev.target === host) closeBulkStatusSheet(); });
            (document.querySelector('main.page') || document.body).appendChild(host);
        }
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { text: 'حالة ' + customerCountText(targets.length) }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'قفل', text: '✕' });
        close.addEventListener('click', closeBulkStatusSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('p', { class: 'sheet-lead', text: 'الحالة هتتكتب على ' + customerCountText(targets.length) + ' مرة واحدة. بعد الحفظ تقدر ترجعها من «تراجع».' }));
        var chips = S.el('div', { class: 'sheet-card bulk-chips', role: 'group', 'aria-label': 'الحالة' });
        var apply = S.el('button', { type: 'button', class: 'btn primary', text: 'طبّق على ' + customerCountText(targets.length), disabled: 'disabled' });
        var chosen = null;
        ['actual', 'self', 'deferred', 'refuse', ''].forEach(function (value) {
            var chip = S.el('button', { type: 'button', class: 'btn', 'aria-pressed': 'false', text: value ? CUSTOMER_STATE_META[value].label : 'من غير حالة' });
            chip.addEventListener('click', function () {
                chosen = value;
                Array.prototype.forEach.call(chips.querySelectorAll('.btn'), function (button) { button.setAttribute('aria-pressed', 'false'); });
                chip.setAttribute('aria-pressed', 'true');
                apply.disabled = false;
            });
            chips.appendChild(chip);
        });
        body.appendChild(chips);
        apply.addEventListener('click', function () { if (chosen === null) return; applyBulkState(chosen, targets); });
        body.appendChild(apply);
        host.textContent = '';
        host.appendChild(body);
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function applyBulkState(state, targets) {
        var before = targets.map(function (c) {
            var key = S.normalizeDigits(c.phone);
            return { phone: key, value: customerStates[key] ? Object.assign({}, customerStates[key]) : null };
        });
        /* The same write the single-customer status makes, once per customer. */
        targets.forEach(function (c) {
            var key = S.normalizeDigits(c.phone);
            if (state === '') customerStates[key] = { state: '', manual: true };
            else if (CUSTOMER_STATE_META[state]) customerStates[key] = { state: state, manual: true };
        });
        saveCustomerStates();
        closeBulkStatusSheet();
        selectionMode = false;
        selectedPhones = {};
        renderCustomers();
        var label = state ? CUSTOMER_STATE_META[state].long : 'من غير حالة';
        S.toast('الحالة بقت: ' + label + ' لـ ' + customerCountText(targets.length), 'تراجع', function () {
            before.forEach(function (row) {
                if (row.value) customerStates[row.phone] = row.value;
                else delete customerStates[row.phone];
            });
            saveCustomerStates();
            renderCustomers();
        });
    }

function deleteCustomers(list) {
        var count = 0;
        list.forEach(function (customer) {
            var phones = [customer.phone].concat(customer.previousPhones || []);
            phones.forEach(function (phone) {
                delete S.customerRecords[phone];
                delete customerStates[phone];
                delete fieldValues[S.normalizeDigits(phone)];
                deletedCustomers[phone] = true;
                S.notes = S.notes.filter(function (note) {
                    return S.normalizeDigits(note.customerPhone || '') !== S.normalizeDigits(phone) && !(S.normalizeDigits(phone).length >= 8 && S.normalizeDigits(note.text || '').indexOf(S.normalizeDigits(phone)) >= 0);
                });
                photoDb('delete', photoKey(phone)).catch(function () {});
            });
            count += 1;
        });
        saveCustomerRecords();
        saveCustomerStates();
        saveFieldValues();
        saveDeletedCustomers();
        S.saveNotes();
        selectedCustomer = '';
        selectionMode = false;
        selectedPhones = {};
        renderCustomers();
        S.toast('اتمسح ' + customerCountText(count) + '. رسايلهم في سجل اليوم زي ما هي.');
    }

function confirmBulkDelete() {
        var targets = selectionTargets();
        if (!targets.length) return;
        var countText = customerCountText(targets.length);
        /* The names go in before the dialog is shown: it must appear whole, so
           nothing moves under his finger after he sees it. */
        S.confirmDestructive('تحذف ' + countText + '؟', function () { deleteCustomers(targets); },
            targets.length === 1 ? 'احذف العميل' : 'احذف ' + arabicCount(targets.length) + ' عملاء',
            function (extra) {
                var list = S.el('ul', { class: 'confirm-names' });
                targets.slice(0, 12).forEach(function (customer) {
                    var row = S.el('li');
                    row.appendChild(S.el('span', { text: customerTitle(customer) }));
                    row.appendChild(S.el('span', { text: customer.phone }));
                    list.appendChild(row);
                });
                if (targets.length > 12) {
                    var more = S.el('li');
                    more.appendChild(S.el('span', { text: 'و' + arabicCount(targets.length - 12) + ' كمان' }));
                    more.appendChild(S.el('span', { text: '' }));
                    list.appendChild(more);
                }
                extra.appendChild(list);
                extra.appendChild(S.el('p', { class: 'confirm-note', text: 'الكروت والحالات والملاحظات هتتمسح. رسايلهم في سجل اليوم مش هتتمسح.' }));
            });
    }

function addCustomerNote(phone, textarea, hint) {
        var text = (textarea.value || '').trim();
        if (!text) { hint.textContent = 'اكتب الملاحظة الأول.'; textarea.focus(); return; }
        S.notes.unshift({ id: S.newNoteId(), text: text, status: '', at: new Date().toISOString(), date: '', time: '', customerPhone: phone });
        S.saveNotes();
        S.invalidateCustomers();
        textarea.value = '';
        if (S.screenInitialized.customers && !document.getElementById('screen-customers').hidden) renderCustomers();
        if (S.screenInitialized.notes && !document.getElementById('screen-notes').hidden) renderNotes();
        S.renderPhoneNotes();
    }


/* ---------- leads ---------- */

function leadDate(iso){var d=new Date(iso);if(isNaN(d.getTime()))return '';return S.pad2(d.getDate())+'/'+S.pad2(d.getMonth()+1)+'/'+d.getFullYear();}

function renderLeads(){
        updateCustomerSectionTabs();
        var form=document.getElementById('lead-form'), search=document.getElementById('lead-search'), list=document.getElementById('lead-list'), detail=document.getElementById('lead-detail'), count=document.getElementById('lead-count');
        if(!list)return;
        if(search&&document.activeElement!==search)search.value=leadQuery;
        if(count)count.textContent=customerLeads.length?(customerLeads.length===1?'١ مهتم':arabicCount(customerLeads.length)+' مهتمين'):'مفيش مهتمين';
        if(selectedLeadId){
            var selected=customerLeads.filter(function(lead){return lead.id===selectedLeadId;})[0];
            if(selected){if(form)form.hidden=true;if(search&&search.parentElement)search.parentElement.hidden=true;list.hidden=true;detail.hidden=false;renderLeadDetail(selected,detail);return;}
            selectedLeadId='';
        }
        if(form)form.hidden=true;
        if(search&&search.parentElement)search.parentElement.hidden=false;
        list.hidden=false;detail.hidden=true;list.textContent='';detail.textContent='';
        var query=leadQuery.toLowerCase().trim(),digits=S.normalizeDigits(leadQuery);
        var filtered=customerLeads.filter(function(lead){var phoneMatch=!!digits&&S.normalizeDigits(lead.phone).indexOf(digits)>=0;var textMatch=!!query&&[lead.name,lead.shop].join(' ').toLowerCase().indexOf(query)>=0;return !query||phoneMatch||textMatch;}).sort(function(a,b){return new Date(b.createdAt)-new Date(a.createdAt);});
        if(!filtered.length){emptyState(list,customerLeads.length?'مفيش مهتم مطابق للبحث.':'مفيش مهتمين لسه. ضيف اللي قالك هات رقمك وهيتحول لعميل بعدين.','ضيف مهتم',function(){openLeadForm();});return;}
        filtered.forEach(function(lead){
            var card=S.el('div',{class:'crow'});
            var open=S.el('button',{type:'button',class:'crow-open'});
            open.appendChild(S.el('span',{class:'avatar',text:initialOf(lead.shop||lead.name)}));
            var main=S.el('div',{class:'crow-main'});
            var titleRow=S.el('div',{class:'crow-title'});
            titleRow.appendChild(S.el('span',{class:'crow-name',text:lead.name||lead.phone}));
            main.appendChild(titleRow);
            main.appendChild(S.el('p',{class:'crow-meta',text:lead.phone}));
            var tagRow=S.el('div',{class:'crow-tag'});
            if(lead.shop)tagRow.appendChild(S.el('span',{class:'tag',text:lead.shop}));
            tagRow.appendChild(S.el('span',{class:'tag',text:'اتضاف '+leadDate(lead.createdAt)}));
            main.appendChild(tagRow);
            open.appendChild(main);
            open.addEventListener('click',function(){selectedLeadId=lead.id;renderCustomers();});
            card.appendChild(open);
            card.appendChild(waButton(lead.phone,lead.name));
            list.appendChild(card);
        });
    }

function openLeadForm(){
        var form=document.getElementById('lead-form');
        if(!form)return;
        activeCustomerSection='leads';
        selectedLeadId='';
        renderCustomers();
        form.hidden=false;
        var name=document.getElementById('lead-name');if(name){name.value='';name.focus();}
        var phone=document.getElementById('lead-phone');if(phone)phone.value='';
        var shop=document.getElementById('lead-shop');if(shop)shop.value='';
        var hint=document.getElementById('lead-form-hint');if(hint)hint.textContent='';
    }

function renderLeadDetail(lead,host){
        host.textContent='';
        var head=S.el('div',{class:'cust-head'});
        var back=S.el('button',{type:'button',class:'icon-btn',text:'›','aria-label':'رجوع لقائمة المهتمين'});
        back.addEventListener('click',function(){selectedLeadId='';renderCustomers();});
        head.appendChild(back);
        var box=S.el('div',{class:'grow'});
        box.appendChild(S.el('h3',{class:'cust-title',text:lead.name||lead.phone,style:'font-size:19px'}));
        box.appendChild(S.el('p',{class:'cust-sub',text:lead.phone+(lead.shop?' · '+lead.shop:'')}));
        head.appendChild(box);
        host.appendChild(head);
        var actions=S.el('div',{class:'cust-actions'});
        actions.appendChild(S.el('a',{class:'btn primary',href:waLink(lead.phone),target:'_blank',rel:'noopener noreferrer',text:'واتساب'}));
        actions.appendChild(S.el('a',{class:'btn',href:'tel:'+encodeURIComponent(lead.phone),text:'اتصل'}));
        actions.appendChild(S.el('button',{type:'button',class:'btn',text:'رجّعلي',onclick:function(){openReturnSheet(lead.phone,lead.name||lead.phone,function(){renderCustomers();});}}));
        host.appendChild(actions);
        var leadReturn = returnNoteFor(lead.phone);
        if (leadReturn) host.appendChild(returnLineEl(leadReturn));
        var card=S.el('div',{class:'fieldcard'});
        [['الاسم',lead.name],['رقم الموبايل',lead.phone],['اسم المحل',lead.shop],['اتضاف',leadDate(lead.createdAt)]].forEach(function(pair){
            if(!pair[1])return;
            var row=S.el('div',{class:'kv'});
            row.appendChild(S.el('span',{class:'k',text:pair[0]}));
            row.appendChild(S.el('span',{class:'v',text:pair[1]}));
            card.appendChild(row);
        });
        host.appendChild(card);
        host.appendChild(S.el('p',{class:'label',text:'ملاحظات المهتم'}));
        var noteList=S.el('div',{class:'customer-notes'});
        lead.notes.forEach(function(note){noteList.appendChild(S.renderAttachedNote(note,'lead',lead,function(){renderCustomers();}));});
        if(!lead.notes.length)noteList.appendChild(S.el('p',{class:'hint',text:'مفيش ملاحظات لسه.'}));
        host.appendChild(noteList);
        var area=S.el('textarea',{rows:'2',placeholder:'اكتب ملاحظة على المهتم'});
        host.appendChild(area);
        var hint=S.el('p',{class:'hint'});
        host.appendChild(hint);
        var addBtn=S.el('button',{type:'button',class:'btn wide',text:'+ أضف ملاحظة'});
        addBtn.addEventListener('click',function(){var text=area.value.trim();if(!text){hint.textContent='اكتب الملاحظة الأول.';area.focus();return;}lead.notes.push({id:S.newNoteId(),text:text,at:new Date().toISOString()});saveCustomerLeads();renderCustomers();});
        host.appendChild(addBtn);
        var actions2=S.el('div',{class:'cust-actions'});
        var convert=S.el('button',{type:'button',class:'btn primary',text:'حوّله لعميل'});
        convert.addEventListener('click',function(){convertLeadToCustomer(lead);});
        actions2.appendChild(convert);
        var edit=S.el('button',{type:'button',class:'btn',text:'تعديل'});
        edit.addEventListener('click',function(){beginLeadEdit(lead);});
        actions2.appendChild(edit);
        var del=S.el('button',{type:'button',class:'btn',text:'حذف',style:'color:#8a2a24'});
        del.addEventListener('click',function(){deleteLead(lead);});
        actions2.appendChild(del);
        host.appendChild(actions2);
    }

function beginLeadEdit(lead){
        var host=document.getElementById('lead-detail');
        host.textContent='';
        var form=S.el('div',{class:'customer-form'});
        function field(label,value,type){
            var wrap=S.el('label',{class:'field'});
            wrap.appendChild(S.el('span',{class:'field-label',text:label}));
            var input=S.el('input',{type:type||'text',dir:type==='tel'?'ltr':'auto',inputmode:type==='tel'?'tel':null});
            input.value=value||'';
            wrap.appendChild(input);
            form.appendChild(wrap);
            return input;
        }
        var name=field('الاسم',lead.name,'text'),phone=field('رقم الموبايل',lead.phone,'tel'),shop=field('اسم المحل',lead.shop,'text');
        var error=S.el('p',{class:'form-error'});
        form.appendChild(error);
        var actions=S.el('div',{class:'cust-actions'});
        var cancel=S.el('button',{type:'button',class:'btn',text:'إلغاء'});
        cancel.addEventListener('click',function(){renderCustomers();});
        actions.appendChild(cancel);
        var save=S.el('button',{type:'button',class:'btn primary',text:'حفظ التعديل'});
        save.addEventListener('click',function(){
            var number=S.normalizeDigits(phone.value);
            if(!name.value.trim()||!number){error.textContent='اكتب الاسم والرقم.';return;}
            lead.name=name.value.trim();lead.phone=number;lead.shop=shop.value.trim();
            saveCustomerLeads();renderCustomers();
        });
        actions.appendChild(save);
        form.appendChild(actions);
        host.appendChild(form);
    }

function deleteLead(lead){
        S.confirmDestructive('تحذف المهتم '+(lead.name||lead.phone)+'؟\nهيتمسح اسمه ورقمه واسم المحل وملاحظاته.',function(){
            customerLeads=customerLeads.filter(function(item){return item.id!==lead.id;});
            saveCustomerLeads();selectedLeadId='';renderCustomers();
        });
    }

function convertLeadToCustomer(lead){
        var now=new Date().toISOString();
        var record={name:lead.name,phone:lead.phone,shop:lead.shop,address:'',location:null,hasPhoto:false,createdAt:now};
        var existing=customerProfileRecord(lead.phone);
        if(existing)record=Object.assign({},existing,{name:existing.name||lead.name,shop:existing.shop||lead.shop,phone:lead.phone});
        saveCustomerRecord(record,'').then(function(){
            if(!customerStates[lead.phone]||!customerStates[lead.phone].manual)customerStates[lead.phone]={state:'deferred',manual:false};
            saveCustomerStates();
            lead.notes.forEach(function(note){S.notes.unshift({id:S.newNoteId(),text:note.text,status:'',at:note.at||now,date:'',time:'',customerPhone:lead.phone});});
            if(lead.notes.length)S.saveNotes();
            customerLeads=customerLeads.filter(function(item){return item.id!==lead.id;});
            saveCustomerLeads();
            selectedLeadId='';activeCustomerSection='customers';selectedCustomer=lead.phone;customerFilter='all';customerQuery='';customerArea='';
            renderCustomers();
        }).catch(function(){
            var hint=document.getElementById('lead-detail');
            if(hint)hint.appendChild(S.el('p',{class:'hint',text:'ماقدرت أحوّل المهتم دلوقتي. جرّب تاني.'}));
        });
    }

/* ---------- field manager ---------- */

function openFieldsScreen(){
        var customers=document.getElementById('screen-customers');
        var fields=document.getElementById('screen-customer-fields');
        if(!fields)return;
        if(customers)customers.hidden=true;
        fields.hidden=false;
        renderFieldsManager();
        window.scrollTo(0,0);
    }

function closeFieldsScreen(){
        var customers=document.getElementById('screen-customers');
        var fields=document.getElementById('screen-customer-fields');
        if(fields)fields.hidden=true;
        if(customers)customers.hidden=false;
        var addForm=document.getElementById('field-add-form');
        if(addForm)addForm.hidden=true;
        renderCustomers();
    }

function renderFieldsManager(){
        var list=document.getElementById('fields-list');
        var preview=document.getElementById('fields-preview');
        if(!list)return;
        list.textContent='';
        var cardNames=customerFields.filter(function(f){return f.inCard;}).map(function(f){return f.label;});
        if(preview)preview.textContent='الكارت في القايمة بيبان فيه: '+(cardNames.length?cardNames.join('، '):'مفيش حقل')+'. الباقي بيتفتح جوه العميل.';
        customerFields.forEach(function(field){list.appendChild(fieldRowEl(field));});
    }

function fieldRowEl(field){
        var row=S.el('div',{class:'frow','data-field':field.id});
        var top=S.el('div',{class:'frow-top'});
        var handle=S.el('button',{type:'button',class:'handle',text:'⠿','aria-label':'اسحب عشان ترتّب '+field.label});
        top.appendChild(handle);
        var name=S.el('button',{type:'button',class:'frow-name'});
        name.appendChild(S.el('span',{text:field.label}));
        name.appendChild(S.el('span',{class:'ftype',text:FIELD_TYPES[field.type]||'نص'}));
        name.addEventListener('click',function(){
            var input=S.el('input',{type:'text',class:'frow-rename'});
            input.value=field.label;
            top.replaceChild(input,input);
            input.focus();
            input.select();
            function commit(){var clean=input.value.trim();if(clean&&clean!==field.label){field.label=clean;saveCustomerFields();}renderFieldsManager();}
            input.addEventListener('blur',commit);
            input.addEventListener('keydown',function(ev){if(ev.key==='Enter'){ev.preventDefault();input.blur();}if(ev.key==='Escape'){input.value=field.label;input.blur();}});
        });
        top.appendChild(name);
        var pen=S.el('span',{class:'mini',text:'✎'});
        top.appendChild(pen);
        var del=S.el('button',{type:'button',class:'frow-del',text:'حذف'});
        del.addEventListener('click',function(){removeField(field);});
        top.appendChild(del);
        row.appendChild(top);
        var toggles=S.el('div',{class:'frow-toggles'});
        function toggle(label,key){
            var btn=S.el('button',{type:'button',class:'sw','aria-pressed':field[key]?'true':'false'});
            btn.appendChild(S.el('span',{class:'swbox'}));
            btn.appendChild(S.el('span',{text:label}));
            btn.addEventListener('click',function(){
                if(key==='inCard'&&!field.inCard&&customerFields.filter(function(f){return f.inCard;}).length>=6){
                    S.toast('خليتها ٦ حقول في الكارت. الكارت هيطول شوية.');
                }
                field[key]=!field[key];
                saveCustomerFields();
                renderFieldsManager();
            });
            return btn;
        }
        toggles.appendChild(toggle('في الكارت','inCard'));
        toggles.appendChild(toggle('مطلوب','required'));
        row.appendChild(toggles);
        enableFieldDrag(handle,row);
        return row;
    }

function removeField(field){
        var index=customerFields.indexOf(field);
        S.confirmDestructive('تحذف حقل '+field.label+'؟\nبياناته بتفضل محفوظة، ولو رجّعته تاني هتلاقيها زي ما هي.',function(){
            customerFields=customerFields.filter(function(f){return f!==field;});
            if (!field.builtin) { trashFields.push({ id: field.id, label: field.label, type: field.type }); saveTrashFields(); }
            saveCustomerFields();
            renderFieldsManager();
            S.toast('اتشال: '+field.label,'رجّعه',function(){
                customerFields.splice(Math.min(index,customerFields.length),0,field);
                saveCustomerFields();
                renderFieldsManager();
            });
        });
    }

function enableFieldDrag(handle,row){
        handle.addEventListener('pointerdown',function(ev){
            ev.preventDefault();
            var list=row.parentElement;
            row.classList.add('dragging');
            try{handle.setPointerCapture(ev.pointerId);}catch(e){}
            function move(event){
                var y=event.clientY;
                var kids=[].slice.call(list.children);
                for(var i=0;i<kids.length;i++){
                    var target=kids[i];
                    if(target===row)continue;
                    var box=target.getBoundingClientRect();
                    if(y>=box.top&&y<=box.bottom){
                        var after=y>box.top+box.height/2;
                        list.insertBefore(row,after?target.nextSibling:target);
                        break;
                    }
                }
            }
            function up(){
                handle.removeEventListener('pointermove',move);
                handle.removeEventListener('pointerup',up);
                handle.removeEventListener('pointercancel',up);
                row.classList.remove('dragging');
                var order=[].slice.call(list.children).map(function(node){return node.getAttribute('data-field');});
                var next=[];
                order.forEach(function(id){var found=customerFields.filter(function(f){return f.id===id;})[0];if(found)next.push(found);});
                customerFields.forEach(function(f){if(next.indexOf(f)<0)next.push(f);});
                customerFields=next;
                saveCustomerFields();
                renderFieldsManager();
            }
            handle.addEventListener('pointermove',move);
            handle.addEventListener('pointerup',up);
            handle.addEventListener('pointercancel',up);
        });
    }

function addField(name,type){
        var clean = String(name || '').trim();
        var restored = null;
        for (var i = 0; i < trashFields.length; i++) {
            if (trashFields[i].label.trim() === clean) { restored = trashFields[i]; break; }
        }
        if (restored) {
            trashFields = trashFields.filter(function (f) { return f !== restored; });
            saveTrashFields();
            customerFields.push({ id: restored.id, label: clean, type: FIELD_TYPES[type] ? type : (restored.type || 'text'), inCard: false, required: false, builtin: false });
        } else {
            var id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
            customerFields.push({ id: id, label: clean, type: FIELD_TYPES[type] ? type : 'text', inCard: false, required: false, builtin: false });
        }
        saveCustomerFields();
        renderFieldsManager();
        if (restored) S.toast('رجع الحقل، وبياناته زي ما هي');
    }

/* ---------- wiring ---------- */

(function wireCustomerScreens(){
        var customerSearch=document.getElementById('customer-search');
        if(customerSearch)customerSearch.addEventListener('input',function(){customerQuery=customerSearch.value;renderCustomers();});
        var leadSearch=document.getElementById('lead-search');
        if(leadSearch)leadSearch.addEventListener('input',function(){leadQuery=leadSearch.value;renderCustomers();});
        var newCustomer=document.getElementById('customer-new');
        if(newCustomer)newCustomer.addEventListener('click',function(){openCustomerEditor('');});
        var customersTab=document.getElementById('customer-section-customers');
        if(customersTab)customersTab.addEventListener('click',function(){activeCustomerSection='customers';selectedCustomer='';renderCustomers();});
        var leadsTab=document.getElementById('customer-section-leads');
        if(leadsTab)leadsTab.addEventListener('click',function(){activeCustomerSection='leads';selectedLeadId='';renderCustomers();});
        var leadNew=document.getElementById('lead-new');
        if(leadNew)leadNew.addEventListener('click',openLeadForm);
        var leadCancel=document.getElementById('lead-cancel');
        if(leadCancel)leadCancel.addEventListener('click',function(){var form=document.getElementById('lead-form');if(form)form.hidden=true;});
        var leadForm=document.getElementById('lead-form');
        if(leadForm)leadForm.addEventListener('submit',function(ev){
            ev.preventDefault();
            var name=document.getElementById('lead-name'),phone=document.getElementById('lead-phone'),shop=document.getElementById('lead-shop'),hint=document.getElementById('lead-form-hint');
            var number=S.normalizeDigits(phone?phone.value:'');
            if(!name||!name.value.trim()||!number){if(hint)hint.textContent='اكتب الاسم ورقم الموبايل.';return;}
            customerLeads.unshift({id:newLeadId(),name:name.value.trim(),phone:number,shop:shop?shop.value.trim():'',createdAt:new Date().toISOString(),notes:[]});
            saveCustomerLeads();
            if(name)name.value='';if(phone)phone.value='';if(shop)shop.value='';if(hint)hint.textContent='';
            if(leadForm)leadForm.hidden=true;
            renderCustomers();
        });
        var fieldsBack=document.getElementById('fields-back');
        if(fieldsBack)fieldsBack.addEventListener('click',closeFieldsScreen);
        var fieldsDone=document.getElementById('fields-done');
        if(fieldsDone)fieldsDone.addEventListener('click',closeFieldsScreen);
        var fieldAdd=document.getElementById('field-add');
        if(fieldAdd)fieldAdd.addEventListener('click',function(){
            var form=document.getElementById('field-add-form');
            if(form){form.hidden=false;}
            var input=document.getElementById('field-new-name');
            if(input){input.value='';input.focus();}
            var err=document.getElementById('field-new-error');if(err)err.textContent='';
        });
        var fieldCancel=document.getElementById('field-new-cancel');
        if(fieldCancel)fieldCancel.addEventListener('click',function(){var form=document.getElementById('field-add-form');if(form)form.hidden=true;});
        var fieldSave=document.getElementById('field-new-save');
        if(fieldSave)fieldSave.addEventListener('click',function(){
            var input=document.getElementById('field-new-name'),type=document.getElementById('field-new-type'),err=document.getElementById('field-new-error');
            var name=input?input.value.trim():'';
            if(!name){if(err)err.textContent='اكتب اسم الحقل.';return;}
            addField(name,type?type.value:'text');
            if(input)input.value='';
            var form=document.getElementById('field-add-form');if(form)form.hidden=true;
            S.toast('اتضاف: '+name);
        });
        var overlay=document.getElementById('customer-photo-large');
        if(overlay)overlay.addEventListener('click',function(){overlay.hidden=true;});
    })();
var REPORT_KEY = 'sendgo-report.v1';

var REPORT_HEADER = '✔️Daily Report ';

var REPORT_FIELDS = [
        { key: 'date', label: 'التاريخ', kind: 'date', head: ' ■ Date:' },
        { key: 'totalVisits', label: 'Total Visits', kind: 'num', head: ' ■ Total Visits:' },
        { key: 'actualVisits', label: 'Actual Visits', kind: 'num', head: ' ■ Actual Visits :' },
        { key: 'totalOrders', label: 'Total Orders', kind: 'num', head: ' ■ Total Orders :' },
        { key: 'acquisition', label: 'Acquisition', kind: 'num', head: ' ■ Acquisition:' },
        { key: 'returning', label: 'Returning', kind: 'num', head: ' ■ Returning:' },
        { key: 'retention', label: 'Retention', kind: 'num', head: ' ■ Retention:' },
        { key: 'repeat', label: 'Repeat', kind: 'text', head: ' ■ Repeat :' },
        { key: 'fintec', label: 'Fin tec', kind: 'text', head: ' ■ Fin tec ' },
        { key: 'pmts', label: 'PMTs', kind: 'text', head: ' ■ PMTs : ' },
        { key: 'machines', label: 'Machines', kind: 'text', head: ' ■ Machines: ' },
        { key: 'app', label: 'APP', kind: 'num', head: ' ■ APP:' },
        { key: 'tele', label: 'Tele', kind: 'num', head: ' ■ Tele:' },
        { key: 'coupon', label: 'Coupon Maxab', kind: 'text', head: ' ■ Coupon Maxab: ' },
        { key: 'forms', label: "Form's", kind: 'text', head: " ■ Form's: " },
        { key: 'ordersPrice', label: 'Orders Price', kind: 'text', head: 'Orders Price:' }
    ];

function reportToday() {
        var now = new Date();
        return S.pad2(now.getDate()) + '/' + S.pad2(now.getMonth() + 1) + '/' + now.getFullYear();
    }

var report = (function () {
        var saved = S.store.get(REPORT_KEY, null);
        var out = {};
        REPORT_FIELDS.forEach(function (field) {
            out[field.key] = saved && typeof saved[field.key] === 'string' ? saved[field.key] : '';
        });
        out.date = reportToday();
        return out;
    })();

var REPORT_MODE_KEY = 'sendgo-reportmode.v1';

var reportMode = S.store.get(REPORT_MODE_KEY, 'auto') === 'manual' ? 'manual' : 'auto';

var ORDER_APP = 'نجحت تم الطلب app';

var ORDER_TELE = 'نجحت تم الطلب tele';

var reportCopy = 'idle';

var reportLogged = '';

function todayLogEntries() {
        var key = S.todayKey();
        return S.log.filter(function (item) { return logDayKey(item.at) === key && !item.cancelled; });
    }

function setLogCancelled(id, value) {
        S.log.forEach(function (item) { if (item.id === id) { if (value) item.cancelled = true; else delete item.cancelled; } });
        S.store.set(S.LOG_KEY, S.log);
        S.reportDirty = true;
        S.logDirty = true;
        S.invalidateCustomers();
        renderLog();
        if (S.screenInitialized.report) { renderReportModes(); refreshReport(); }
    }

/* A sales message is a visit and an order by itself. A visit that ended in an
   order and a sales message for the same customer on the same day are the same
   order and the same visit, so the larger of the two counts — never both. Two
   sales messages for one customer are two orders. APP and Tele still come from
   the visit outcome only, and «تغير المستلم» counts as it always did. */
function reportCounts() {
        var entries = todayLogEntries();
        var counts = { total: entries.length, visits: 0, orders: 0, app: 0, tele: 0, states: {} };
        var perCustomer = {};
        var loose = { sales: 0, visits: 0, visitsWithOrder: 0 };
        entries.forEach(function (item) {
            var meta = S.entryMeta(item);
            var withOrder = meta.outcome === ORDER_APP || meta.outcome === ORDER_TELE;
            var bucket = loose;
            if (meta.kind === 'sales' || meta.kind === 'visit') {
                var numbers = S.customerNumbersIn(item);
                var key = numbers[0] || '';
                if (key) bucket = perCustomer[key] || (perCustomer[key] = { sales: 0, visits: 0, visitsWithOrder: 0 });
            }
            if (meta.kind === 'sales') bucket.sales += 1;
            if (meta.kind === 'visit') {
                bucket.visits += 1;
                if (withOrder) bucket.visitsWithOrder += 1;
            }
            if (meta.outcome === ORDER_APP) counts.app += 1;
            if (meta.outcome === ORDER_TELE) counts.tele += 1;
            if (meta.kind === 'recipient' && item.counted !== 'no') counts.orders += 1;
            if (meta.state) counts.states[meta.state] = (counts.states[meta.state] || 0) + 1;
        });
        var tally = function (bucket) {
            counts.orders += Math.max(bucket.sales, bucket.visitsWithOrder);
            counts.visits += Math.max(bucket.sales, bucket.visits);
        };
        Object.keys(perCustomer).forEach(function (key) { tally(perCustomer[key]); });
        tally(loose);
        return counts;
    }

function countLine(counts) {
        var n = counts ? counts.total : todayLogEntries().length;
        if (!n) return 'مفيش رسائل متسجلة النهاردة، فالأرقام كلها هتطلع صفر.';
        if (n === 1) return 'من رسالة واحدة متسجلة النهاردة.';
        if (n === 2) return 'من رسالتين متسجلين النهاردة.';
        if (n <= 10) return 'من ' + n + ' رسائل متسجلين النهاردة.';
        return 'من ' + n + ' رسالة متسجلة النهاردة.';
    }

function applyAutoReport() {
        var counts = reportCounts();
        report.date = reportToday();
        report.totalVisits = String(counts.visits);
        report.actualVisits = String(counts.visits);
        report.totalOrders = String(counts.orders);
        report.app = String(counts.app);
        report.tele = String(counts.tele);
        report.acquisition = String(counts.states.Acquisition || 0);
        report.returning = String(counts.states.Returning || 0);
        report.retention = String(counts.states.Retention || 0);
        saveReport();S.reportDirty=true;
        if(S.screenInitialized.report){renderReport();refreshReport();}
    }

function renderReportModes() {
        var host = document.getElementById('report-modes');
        if (!host) return;
        host.textContent = '';
        [{ value: 'auto', label: 'جهز تلقائي' }, { value: 'manual', label: 'ملأ يدوي' }].forEach(function (option) {
            host.appendChild(S.el('button', {
                type: 'button', class: 'btn',
                'aria-pressed': reportMode === option.value ? 'true' : 'false',
                text: option.label,
                onclick: function () {
                    if (reportMode === option.value) return;
                    reportMode = option.value;
                    S.store.set(REPORT_MODE_KEY, reportMode);
                    renderReportModes();
                    refreshReport();
                }
            }));
        });
        var autoHost = document.getElementById('report-auto');
        if (!autoHost) return;
        autoHost.textContent = '';
        if (reportMode === 'auto') {
            autoHost.appendChild(S.el('button', {
                type: 'button', class: 'btn primary', text: 'جهز الأرقام من سجل اليوم', onclick: applyAutoReport
            }));
            autoHost.appendChild(S.el('p', { class: 'quiet', text: countLine() }));
        } else {
            autoHost.appendChild(S.el('p', { class: 'quiet', text: '' }));
        }
    }

function reportValue(key) {
        return typeof report[key] === 'string' ? report[key] : '';
    }

function saveReport() {
        S.store.set(REPORT_KEY, report);
    }

function cleanReportDate(raw) {
        var digits = S.normalizeDigits(raw).slice(0, 8);
        if (!digits) return '';
        if (digits.length <= 2) return digits;
        if (digits.length <= 4) return digits.slice(0, 2) + '/' + digits.slice(2);
        return digits.slice(0, 2) + '/' + digits.slice(2, 4) + '/' + digits.slice(4);
    }

function dmyFromIso(value) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
        return m ? (m[3] + '/' + m[2] + '/' + m[1]) : '';
    }

function isoFromDmy(value) {
        var m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value || ''));
        return m ? (m[3] + '-' + m[2] + '-' + m[1]) : '';
    }

function reportDateOk() {
        return /^\d{2}\/\d{2}\/\d{4}$/.test(reportValue('date'));
    }

function reportText() {
        var lines = [REPORT_HEADER];
        REPORT_FIELDS.forEach(function (field) {
            lines.push(field.head + reportValue(field.key));
        });
        return lines.join('\n');
    }

function logReport(text) {
        if (!text || reportLogged === text) return;
        reportLogged = text;
        S.log.unshift({
            id: S.newNoteId(),
            at: new Date().toISOString(),
            kind: 'report',
            label: 'تقرير اليوم',
            order: '',
            phone: '',
            state: '',
            channel: '',
            outcome: '',
            text: text
        });
        S.pruneLog();
        S.store.set(S.LOG_KEY, S.log);S.logDirty=true;S.invalidateCustomers();
        if(S.screenInitialized.log&&!document.getElementById('screen-log').hidden)renderLog();
    }

function renderReport() {
        S.reportDirty=false;
        var host = document.getElementById('report-form');
        if (!host) return;
        host.textContent = '';
        REPORT_FIELDS.forEach(function (field) {
            var id = 'r-' + field.key;
            var input;
            if (field.kind === 'date') {
                var row = S.el('div', { class: 'date-row' });
                var inner = S.el('div', { class: 'field' });
                inner.appendChild(S.el('label', { for: id, text: field.label }));
                input = S.el('input', { id: id, class: 'num', type: 'date', dir: 'ltr', autocomplete: 'off', value: isoFromDmy(reportValue('date')) });
                input.addEventListener('input', function () {
                    report.date = dmyFromIso(input.value);
                    saveReport();
                    refreshReport();
                });
                inner.appendChild(input);
                row.appendChild(inner);
                row.appendChild(S.el('button', {
                    type: 'button', class: 'btn', text: 'النهاردة',
                    onclick: function () {
                        report.date = reportToday();
                        saveReport();
                        input.value = isoFromDmy(report.date);
                        refreshReport();
                    }
                }));
                host.appendChild(row);
                return;
            }
            var wrap = S.el('div', { class: 'field' });
            wrap.appendChild(S.el('label', { for: id, text: field.label }));
            if (field.kind === 'num') {
                input = S.el('input', { id: id, class: 'num', type: 'tel', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', spellcheck: 'false', value: reportValue(field.key) });
                input.addEventListener('input', function () {
                    var clean = S.onlyDigits(input.value);
                    if (clean !== input.value) input.value = clean;
                    report[field.key] = clean;
                    saveReport();
                    refreshReport();
                });
            } else {
                input = S.el('input', { id: id, type: 'text', dir: 'auto', autocomplete: 'off', spellcheck: 'false', value: reportValue(field.key) });
                input.addEventListener('input', function () {
                    report[field.key] = input.value;
                    saveReport();
                    refreshReport();
                });
            }
            wrap.appendChild(input);
            host.appendChild(wrap);
        });
    }

function refreshReport() {
        var text = reportText();
        var preview = document.getElementById('report-preview');
        if (preview) preview.textContent = text;
        var ok = reportDateOk();
        var hint = document.getElementById('report-hint');
        if (hint) hint.textContent = ok
            ? 'دي الرسالة زي ما هتتبعت بالظبط. الخانات اللي سبتها فاضية بتفضل فاضية.'
            : 'كمّل التاريخ بصيغة يوم/شهر/سنة، زي 11/12/2026.';
        var sendRow = document.getElementById('report-send-row');
        if (sendRow) {
            sendRow.textContent = '';
            if (ok) {
                sendRow.appendChild(S.el('a', {
                    class: 'btn primary',
                    href: 'https://wa.me/?text=' + encodeURIComponent(text),
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    text: 'ابعتها على واتساب',
                    onclick: function (event) {
                        if (S.isAndroid()) {
                            event.preventDefault();
                            logReport(text);
                            S.openWhatsApp(text, '');
                            return;
                        }
                        logReport(text);
                    }
                }));
            } else {
                sendRow.appendChild(S.el('button', { type: 'button', class: 'btn primary', disabled: 'disabled', text: 'ابعتها على واتساب' }));
            }
        }
        var copyRow = document.getElementById('report-copy-row');
        if (copyRow) {
            copyRow.textContent = '';
            var copyLabel = reportCopy === 'copied' ? 'اتنسخ' : reportCopy === 'failed' ? 'النسخ اتحجب' : 'انسخ التقرير';
            var copyButton = S.el('button', { type: 'button', class: 'btn', text: copyLabel });
            copyButton.disabled = !ok;
            copyButton.addEventListener('click', function () {
                if (!ok) return;
                S.copyText(text).then(function () {
                    reportCopy = 'copied';
                    refreshReport();
                    setTimeout(function () { if (reportCopy === 'copied') { reportCopy = 'idle'; refreshReport(); } }, 2400);
                    logReport(text);
                }, function () {
                    reportCopy = 'failed';
                    refreshReport();
                    setTimeout(function () { if (reportCopy === 'failed') { reportCopy = 'idle'; refreshReport(); } }, 2400);
                });
            });
            copyRow.appendChild(copyButton);
            copyRow.appendChild(S.el('button', {
                type: 'button', class: 'btn ghost', text: 'تقرير جديد',
                onclick: function () {
                    REPORT_FIELDS.forEach(function (field) { report[field.key] = ''; });
                    report.date = reportToday();
                    reportCopy = 'idle';
                    saveReport();
                    renderReport();
                    refreshReport();
                }
            }));
        }
        renderReportModes();
    }

function backupPayload(photoMap) {
        return {
            app: 'sendgo', version: 1, exportedAt: new Date().toISOString(),
            day: S.day, numbers: S.numbers, autoNumber: S.autoNumber, notes: S.notes, log: S.log,
            customerStates: customerStates, customerRecords: S.customerRecords, customerLeads: customerLeads, deletedCustomers: deletedCustomers,
            customerPhotos: photoMap || {}, customerFields: customerFields, customerFieldValues: fieldValues, report: report, reportMode: reportMode
        };
    }

function applyBackup(data) {
        S.notes = (Array.isArray(data.notes) ? data.notes : []).filter(function (note) {
            return note && typeof note.id === 'string' && typeof note.text === 'string' && note.text !== '';
        }).map(function (note) {
            return {
                id: note.id,
                text: note.text,
                status: note.status === 'done' || note.status === 'cancelled' ? note.status : (note.done ? 'done' : ''),
                at: typeof note.at === 'string' ? note.at : '',
                date: typeof note.date === 'string' ? note.date : '',
                time: typeof note.time === 'string' ? note.time : '',
                customerPhone: typeof note.customerPhone === 'string' ? note.customerPhone : ''
            };
        });
        S.log = (Array.isArray(data.log) ? data.log : []).filter(function (item) {
            return item && typeof item.text === 'string' && typeof item.at === 'string';
        }).map(S.normalizeLogItem);
        if (data.customerStates && typeof data.customerStates === 'object' && !Array.isArray(data.customerStates)) {
            customerStates = {};
            Object.keys(data.customerStates).forEach(function(phone){var row=data.customerStates[phone]; if(row && CUSTOMER_STATE_META[row.state]) customerStates[S.normalizeDigits(phone)]={state:row.state,manual:row.manual!==false};});
        } else customerStates = {};
        saveCustomerStates();
        S.customerRecords=(data.customerRecords && typeof data.customerRecords==='object' && !Array.isArray(data.customerRecords))?data.customerRecords:{};
        saveCustomerRecords();
        deletedCustomers=(data.deletedCustomers&&typeof data.deletedCustomers==='object'&&!Array.isArray(data.deletedCustomers))?data.deletedCustomers:{};saveDeletedCustomers();
        customerLeads=Array.isArray(data.customerLeads)?data.customerLeads.filter(function(lead){return lead&&typeof lead.id==='string'&&typeof lead.phone==='string';}).map(function(lead){return {id:lead.id,name:typeof lead.name==='string'?lead.name:'',phone:S.normalizeDigits(lead.phone),shop:typeof lead.shop==='string'?lead.shop:'',createdAt:typeof lead.createdAt==='string'?lead.createdAt:new Date().toISOString(),notes:Array.isArray(lead.notes)?lead.notes.filter(function(note){return note&&typeof note.text==='string';}):[]};}):[];
        if (Array.isArray(data.customerFields) && data.customerFields.length) { customerFields = normalizeFields(data.customerFields); if (!customerFields.length) customerFields = defaultFields(); saveCustomerFields(); }
        fieldValues = (data.customerFieldValues && typeof data.customerFieldValues === 'object' && !Array.isArray(data.customerFieldValues)) ? data.customerFieldValues : {};
        saveFieldValues();
        saveCustomerLeads();S.invalidateCustomers();
        var photoPairs=Object.keys(data.customerPhotos||{}).map(function(phone){return [phone,data.customerPhotos[phone]];});
        var restorePhotosPromise=photoDb('clear').then(function(){return Promise.all(photoPairs.map(function(pair){return photoDb('put',photoKey(pair[0]),dataUrlBlob(pair[1]));}));});
        S.migrateLogCustomers();
        S.pruneLog();
        S.store.set(S.NOTES_KEY, S.notes);S.invalidateNoteIndex();
        S.store.set(S.LOG_KEY, S.log);S.invalidateCustomers();

        if (data.day && typeof data.day.date === 'string' && typeof data.day.startedAt === 'string') {
            S.day = { date: data.day.date, startedAt: data.day.startedAt };
        } else {
            S.day = null;
        }
        S.store.set(S.DAY_KEY, S.day);

        if (data.numbers && typeof data.numbers.sales === 'number' && typeof data.numbers.visit === 'number') {
            S.numbers = { sales: data.numbers.sales, visit: data.numbers.visit };
            S.store.set(S.NUMBERS_KEY, S.numbers);
        }
        if (typeof data.autoNumber === 'boolean') {
            S.autoNumber = data.autoNumber;
            S.store.set(S.AUTO_KEY, S.autoNumber);
        }

        report = (function () {
            var incoming = data.report && typeof data.report === 'object' && !Array.isArray(data.report) ? data.report : null;
            var out = {};
            REPORT_FIELDS.forEach(function (field) {
                out[field.key] = incoming && typeof incoming[field.key] === 'string' ? incoming[field.key] : '';
            });
            if (!out.date) out.date = reportToday();
            return out;
        })();
        saveReport();
        reportLogged = '';
        if (typeof data.reportMode === 'string' && (data.reportMode === 'auto' || data.reportMode === 'manual')) {
            reportMode = data.reportMode;
            S.store.set(REPORT_MODE_KEY, reportMode);
        }

        S.editingNote = '';
        S.notesDirty=true;S.logDirty=true;S.reportDirty=true;S.customersDirty=true;
        selectedCustomer='';customerFilter='all';customerQuery='';customerEditorMode='';var csearch=document.getElementById('customer-search');if(csearch)csearch.value='';
        if(S.screenInitialized.customers){renderCustomers();S.customersDirty=false;}
        if(S.screenInitialized.report){renderReportModes();refreshReport();}
        S.renderForm();
        S.refresh();
        restorePhotosPromise.then(function(){renderCustomers();}).catch(function(){renderCustomers();});
        return restorePhotosPromise;
    }

/* ---- settings ----
   One overlay reached from the gear in the header: the backup, the field
   manager, and his own name, number and area. All of it stays on the phone. */

var PROFILE_KEY = 'sendgo-profile.v1';

function myProfile() {
        var profile = S.store.get(PROFILE_KEY, null);
        if (!profile || typeof profile !== 'object') profile = {};
        return {
            name: typeof profile.name === 'string' ? profile.name : '',
            phone: typeof profile.phone === 'string' ? profile.phone : '',
            area: typeof profile.area === 'string' ? profile.area : ''
        };
    }

function saveProfile(patch) {
        var profile = myProfile();
        Object.keys(patch).forEach(function (key) { profile[key] = patch[key]; });
        S.store.set(PROFILE_KEY, profile);
        return profile;
    }

/* ---- the areas ----
   The areas live in his own data, not in the code: they start as his eight
   in his own order, and he renames, adds, removes and reorders them from
   الإعدادات. A customer keeps the area as text on his record, so nothing done
   to the list ever blanks a customer; an area that is not on the list still
   shows on the customer with a quiet note. */

var AREAS_KEY = 'sendgo-areas.v1';
var AREA_SEED = ['سمالوط', 'شوشة', 'الطيبة', 'بني غني', 'بني حكم', 'العوايسة', 'منقطين', 'دير سمالوط'];

function areaList() {
        var stored = S.store.get(AREAS_KEY, null);
        if (stored && typeof stored === 'object' && stored.seeded && Array.isArray(stored.list)) {
            return stored.list.filter(function (name) { return typeof name === 'string' && name.trim(); });
        }
        var seed = { seeded: true, list: AREA_SEED.slice() };
        S.store.set(AREAS_KEY, seed);
        return seed.list.slice();
    }

function saveAreaList(list) {
        S.store.set(AREAS_KEY, { seeded: true, list: list.slice() });
    }

function areaOnList(name) {
        var clean = String(name || '').trim();
        return !!clean && areaList().indexOf(clean) >= 0;
    }

/* The row he picks from, in the customer form and in بياناتي. */
function areaFieldEl(state, label, onChange) {
        var wrap = S.el('div', { class: 'field' });
        wrap.appendChild(S.el('span', { class: 'field-label', text: label }));
        var button = S.el('button', { type: 'button', class: 'area-pick', 'aria-haspopup': 'dialog' });
        var note = S.el('p', { class: 'area-warn' });
        function paint() {
            var value = String(state.value || '').trim();
            button.textContent = '';
            button.appendChild(S.el('span', { text: value || 'اختار المنطقة' }));
            button.appendChild(S.el('span', { class: 'caret', text: '▾', 'aria-hidden': 'true' }));
            button.className = 'area-pick' + (value ? '' : ' is-empty');
            button.setAttribute('aria-label', label + ': ' + (value || 'مفيش'));
            var offList = !!value && !areaOnList(value);
            note.hidden = !offList;
            note.textContent = offList ? 'المنطقة دي متسجلة على العميل قبل كده ومش في القايمة. لو سبتها زي ما هي هتفضل «' + value + '» ومش هتتغير.' : '';
        }
        button.addEventListener('click', function () {
            openAreaSheet(String(state.value || '').trim(), function (picked) {
                state.value = picked;
                paint();
                if (onChange) onChange(picked);
            });
        });
        paint();
        wrap.appendChild(button);
        wrap.appendChild(note);
        return wrap;
    }

function buildAreaSheet() {
        var host = document.getElementById('area-sheet');
        if (host) return host;
        host = S.el('div', { id: 'area-sheet', class: 'sheet' });
        host.hidden = true;
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { id: 'area-sheet-title', text: 'المنطقة' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'قفل', text: '✕' });
        close.addEventListener('click', closeAreaSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('div', { class: 'area-opts', id: 'area-opts' }));
        host.appendChild(body);
        host.addEventListener('click', function (ev) { if (ev.target === host) closeAreaSheet(); });
        var page = document.querySelector('main.page') || document.body;
        page.appendChild(host);
        return host;
    }

function openAreaSheet(current, onPick) {
        var host = buildAreaSheet();
        var options = document.getElementById('area-opts');
        var value = String(current || '').trim();
        options.textContent = '';
        function option(name, offList) {
            var button = S.el('button', { type: 'button', class: 'area-opt', 'aria-pressed': name === value ? 'true' : 'false' });
            button.appendChild(S.el('span', { text: name }));
            if (offList) button.appendChild(S.el('span', { class: 'ftype', text: 'مش في القايمة' }));
            if (name === value) button.appendChild(S.el('span', { class: 'tick', text: '✓' }));
            button.addEventListener('click', function () {
                closeAreaSheet();
                if (onPick) onPick(name === value ? '' : name);
            });
            return button;
        }
        var list = areaList();
        if (value && list.indexOf(value) < 0) options.appendChild(option(value, true));
        list.forEach(function (name) { options.appendChild(option(name, false)); });
        if (!list.length && !value) options.appendChild(S.el('p', { class: 'settings-note', text: 'مفيش مناطق في القايمة. ضيفها من الإعدادات.' }));
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function closeAreaSheet() {
        var host = document.getElementById('area-sheet');
        if (host) host.hidden = true;
        var settings = document.getElementById('settings-screen');
        document.documentElement.style.overflow = settings && !settings.hidden ? 'hidden' : '';
    }

/* Renaming an area carries the customers who were on it to the new name.
   Nothing else on the record moves, and one tap puts it all back. */
function renameCustomerArea(from, to) {
        var moved = 0;
        Object.keys(S.customerRecords).forEach(function (phone) {
            var record = S.customerRecords[phone];
            if (record && String(record.area || '').trim() === from) { record.area = to; moved += 1; }
        });
        if (moved) { saveCustomerRecords(); S.invalidateCustomers(); }
        return moved;
    }

/* ---- the price list ----
   His own items and prices, kept on the phone, reachable from the header in
   one tap. Nothing is fetched and nothing leaves the device. */

var PRICES_KEY = 'sendgo-prices.v1';
var PRICE_STALE_DAYS = 30;
var priceQuery = '';
var priceEditing = '';
var priceAdding = false;

function priceItems() {
        var stored = S.store.get(PRICES_KEY, null);
        var list = stored && Array.isArray(stored.items) ? stored.items : [];
        return list.filter(function (item) {
            return item && typeof item.id === 'string' && typeof item.name === 'string';
        }).map(function (item) {
            return {
                id: item.id,
                name: item.name,
                price: typeof item.price === 'string' ? item.price : String(item.price == null ? '' : item.price),
                changedAt: typeof item.changedAt === 'string' ? item.changedAt : ''
            };
        });
    }

function savePriceItems(list) {
        S.store.set(PRICES_KEY, { items: list });
    }

function priceDaysOld(item) {
        var when = Date.parse(item.changedAt || '');
        if (!isFinite(when)) return null;
        return Math.floor((Date.now() - when) / 86400000);
    }

function cleanPrice(value) {
        var text = westernDigits(String(value || '')).replace(/[^\d.]/g, '');
        var parts = text.split('.');
        if (parts.length > 2) text = parts[0] + '.' + parts.slice(1).join('');
        return text;
    }

function buildPricesScreen() {
        var host = document.getElementById('prices-screen');
        if (host) return host;
        host = S.el('div', { id: 'prices-screen', class: 'settings' });
        host.hidden = true;
        var inner = S.el('div', { class: 'settings-inner' });
        var top = S.el('div', { class: 'settings-top' });
        var back = S.el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'رجوع', text: '›' });
        back.addEventListener('click', closePrices);
        top.appendChild(back);
        top.appendChild(S.el('h2', { class: 'settings-title', text: 'الأسعار' }));
        var add = S.el('button', { type: 'button', class: 'btn', id: 'price-add', text: '+ ضيف صنف' });
        add.style.cssText = 'min-height:40px;padding:4px 12px;font-size:13px';
        add.addEventListener('click', function () { priceAdding = true; priceEditing = ''; renderPrices(); });
        top.appendChild(add);
        inner.appendChild(top);
        var search = S.el('label', { class: 'cust-search' });
        var input = S.el('input', { type: 'search', dir: 'auto', placeholder: 'دوّر على صنف', id: 'price-search' });
        input.addEventListener('input', function () { priceQuery = input.value; renderPrices(); });
        search.appendChild(input);
        inner.appendChild(search);
        inner.appendChild(S.el('div', { id: 'price-list', style: 'display:flex;flex-direction:column;gap:8px' }));
        inner.appendChild(S.el('p', { class: 'settings-note', id: 'price-note' }));
        host.appendChild(inner);
        (document.querySelector('main.page') || document.body).appendChild(host);
        return host;
    }

function renderPrices() {
        var listHost = document.getElementById('price-list');
        if (!listHost) return;
        var query = priceQuery.trim().toLowerCase();
        var items = priceItems();
        listHost.textContent = '';
        if (priceAdding) listHost.appendChild(priceEditorEl(null, items));
        var shown = items.filter(function (item) { return !query || item.name.toLowerCase().indexOf(query) >= 0; });
        shown.forEach(function (item) {
            listHost.appendChild(priceEditing === item.id ? priceEditorEl(item, items) : priceRowEl(item));
        });
        if (!shown.length && !priceAdding) {
            listHost.appendChild(S.el('p', { class: 'settings-note', text: query ? 'مفيش صنف بالاسم ده.' : 'لسه مفيش أصناف. ضيف أول صنف من فوق.' }));
        }
        var note = document.getElementById('price-note');
        if (note) note.textContent = items.length ? 'دوس على الصنف عشان ينسخ، و✎ عشان تغيّره. اسحب من ⠿ عشان ترتّب. والسعر اللي فات عليه ' + arabicCount(PRICE_STALE_DAYS) + ' يوم بيبان بلون غامق عشان تعرف تحدّثه.' : '';
    }

function priceRowEl(item) {
        var days = priceDaysOld(item);
        var stale = days !== null && days > PRICE_STALE_DAYS;
        var row = S.el('div', { class: 'frow price-row', 'data-price-id': item.id });
        row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:11px 12px' + (stale ? ';border-color:rgb(201 130 27 / 0.4);background:rgb(201 130 27 / 0.06)' : '');
        var handle = S.el('button', { type: 'button', class: 'handle', text: '⠿', 'aria-label': 'اسحب عشان ترتّب ' + item.name });
        row.appendChild(handle);
        var main = S.el('div', { style: 'flex:1;min-width:0' });
        main.appendChild(S.el('p', { style: 'margin:0;font-size:15px;font-weight:600', text: item.name }));
        var when = item.changedAt ? 'آخر تغيير ' + customerDateAr(item.changedAt) : 'مفيش تاريخ';
        if (stale) when += ' · قديم';
        main.appendChild(S.el('p', { style: 'margin:3px 0 0;font-size:12px;color:' + (stale ? '#8a5909' : 'var(--ink-2)'), text: when }));
        row.appendChild(main);
        row.appendChild(S.el('span', { style: 'font-size:15.5px;font-weight:700;direction:ltr;white-space:nowrap', text: (item.price || '—') + ' ج.م' }));
        var pen = S.el('button', { type: 'button', class: 'mini', text: '✎', 'aria-label': 'تعديل ' + item.name });
        pen.addEventListener('click', function (ev) {
            ev.stopPropagation();
            priceEditing = item.id;
            priceAdding = false;
            renderPrices();
        });
        row.appendChild(pen);
        row.addEventListener('click', function (ev) {
            if (ev.target === handle || ev.target === pen) return;
            copyPriceItem(item);
        });
        enablePriceDrag(handle, row);
        return row;
    }

function priceEditorEl(item, items) {
        var row = S.el('div', { class: 'frow' });
        row.style.cssText = 'display:flex;flex-direction:column;gap:8px;border-color:var(--teal)';
        var nameField = S.el('div', { class: 'field', style: 'gap:6px' });
        nameField.appendChild(S.el('span', { class: 'field-label', text: 'الصنف' }));
        var nameInput = S.el('input', { type: 'text', class: 'frow-rename', dir: 'auto', value: item ? item.name : '' });
        nameField.appendChild(nameInput);
        row.appendChild(nameField);
        var priceField = S.el('div', { class: 'field', style: 'gap:6px' });
        priceField.appendChild(S.el('span', { class: 'field-label', text: 'السعر' }));
        var priceInput = S.el('input', { type: 'text', inputmode: 'decimal', class: 'frow-rename', dir: 'ltr', value: item ? item.price : '' });
        priceInput.addEventListener('input', function () { priceInput.value = cleanPrice(priceInput.value); });
        priceField.appendChild(priceInput);
        row.appendChild(priceField);
        var hint = S.el('p', { class: 'settings-note', style: 'margin:0' });
        hint.textContent = item && item.changedAt
            ? 'آخر تغيير: ' + customerDateAr(item.changedAt) + '. لو حفظت، التاريخ هيبقى النهاردة، والرسايل القديمة هتفضل زي ما هي.'
            : 'هيتحفظ بتاريخ النهاردة.';
        row.appendChild(hint);
        var actions = S.el('div', { class: 'cust-actions' });
        var cancel = S.el('button', { type: 'button', class: 'btn', text: 'إلغاء' });
        cancel.addEventListener('click', function () { priceAdding = false; priceEditing = ''; renderPrices(); });
        actions.appendChild(cancel);
        var save = S.el('button', { type: 'button', class: 'btn primary', text: item ? 'حفظ السعر' : 'حفظ الصنف' });
        save.addEventListener('click', function () {
            var name = nameInput.value.trim();
            if (!name) { S.toast('اكتب اسم الصنف الأول.'); nameInput.focus(); return; }
            var price = cleanPrice(priceInput.value);
            if (item) {
                var next = items.slice();
                var at = -1;
                next.forEach(function (row, index) { if (row.id === item.id) at = index; });
                if (at < 0) return;
                next[at] = { id: item.id, name: name, price: price, changedAt: new Date().toISOString() };
                savePriceItems(next);
                priceEditing = '';
                renderPrices();
                S.toast('اتحفظ السعر.');
                return;
            }
            var fresh = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name, price: price, changedAt: new Date().toISOString() };
            var list = items.slice();
            list.push(fresh);
            savePriceItems(list);
            priceAdding = false;
            renderPrices();
            S.toast('اتضاف: ' + name);
        });
        actions.appendChild(save);
        row.appendChild(actions);
        if (item) {
            var del = S.el('button', { type: 'button', class: 'frow-del', text: 'حذف الصنف' });
            del.style.cssText = 'align-self:flex-start;padding:2px 0';
            del.addEventListener('click', function () { removePriceItem(item); });
            row.appendChild(del);
        }
        return row;
    }

/* Tapping an item puts «الصنف - السعر» on the clipboard so he can paste it
   into whatever he is writing. Nothing is sent anywhere. */
function priceLine(item) {
        return item.name + ' - ' + (item.price || '') + ' ج.م';
    }

function copyPriceItem(item) {
        var line = priceLine(item);
        S.copyText(line).then(function () {
            S.toast('اتنسخ: ' + line);
        }, function () {
            S.toast('مش قادر أنسخ دلوقتي. جرّب تاني.');
        });
    }

function removePriceItem(item) {
        var list = priceItems();
        var at = -1;
        list.forEach(function (row, index) { if (row.id === item.id) at = index; });
        if (at < 0) return;
        var next = list.slice();
        next.splice(at, 1);
        savePriceItems(next);
        priceEditing = '';
        renderPrices();
        S.toast('اتشال: ' + item.name, 'رجّعه', function () {
            var back = priceItems();
            back.splice(Math.min(at, back.length), 0, item);
            savePriceItems(back);
            renderPrices();
        });
    }

function enablePriceDrag(handle, row) {
        handle.addEventListener('pointerdown', function (ev) {
            ev.preventDefault();
            var list = row.parentElement;
            row.classList.add('dragging');
            try { handle.setPointerCapture(ev.pointerId); } catch (error) {}
            function move(event) {
                var y = event.clientY;
                var kids = [].slice.call(list.children);
                for (var i = 0; i < kids.length; i++) {
                    var target = kids[i];
                    if (target === row || !target.getAttribute('data-price-id')) continue;
                    var box = target.getBoundingClientRect();
                    if (y >= box.top && y <= box.bottom) {
                        list.insertBefore(row, y > box.top + box.height / 2 ? target.nextSibling : target);
                        break;
                    }
                }
            }
            function up() {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
                row.classList.remove('dragging');
                var order = [].slice.call(list.children).map(function (node) { return node.getAttribute('data-price-id'); });
                var current = priceItems();
                var next = [];
                order.forEach(function (id) {
                    if (!id || next.some(function (item) { return item.id === id; })) return;
                    current.forEach(function (item) { if (item.id === id) next.push(item); });
                });
                current.forEach(function (item) { if (!next.some(function (row) { return row.id === item.id; })) next.push(item); });
                savePriceItems(next);
                renderPrices();
            }
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
        });
    }

var overlayReturn = null;

function openPrices() {
        var host = buildPricesScreen();
        priceQuery = '';
        priceEditing = '';
        priceAdding = false;
        var input = document.getElementById('price-search');
        if (input) input.value = '';
        renderPrices();
        var bar = document.querySelector('.mbar');
        var barH = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
        host.style.setProperty('--pbar', (barH + 4) + 'px');
        host.hidden = false;
        host.scrollTop = 0;
        document.documentElement.style.overflow = 'hidden';
        if (overlayReturn === null) overlayReturn = document.body.getAttribute('data-screen') || 'home';
        document.body.setAttribute('data-screen', 'prices');
        if (S.markScreen) S.markScreen('prices');
        var mtitle = document.getElementById('m-title');
        if (mtitle) mtitle.textContent = 'الأسعار';
    }

function closePrices() {
        var host = document.getElementById('prices-screen');
        if (host) host.hidden = true;
        document.documentElement.style.overflow = '';
        var screen = overlayReturn || 'home';
        overlayReturn = null;
        if (typeof shellSync === 'function') shellSync(screen);
    }

function settingsRow(id, title, sub, onTap, due) {
        var row = S.el('button', { type: 'button', class: 'settings-row' + (due ? ' is-due' : ''), id: id });
        var main = S.el('span', { class: 'settings-row-main' });
        main.appendChild(S.el('span', { class: 'settings-row-title', text: title }));
        main.appendChild(S.el('span', { class: 'settings-row-sub', text: sub }));
        row.appendChild(main);
        row.appendChild(S.el('span', { class: 'settings-row-arrow', text: '‹', 'aria-hidden': 'true' }));
        row.addEventListener('click', onTap);
        return row;
    }

function profileField(label, key, value, tel) {
        var wrap = S.el('label', { class: 'settings-field' });
        wrap.appendChild(S.el('span', { class: 'field-label', text: label }));
        var input = S.el('input', { type: tel ? 'tel' : 'text', inputmode: tel ? 'tel' : 'text', dir: tel ? 'ltr' : 'auto', autocomplete: 'off', value: value });
        var timer = null;
        input.addEventListener('input', function () {
            clearTimeout(timer);
            timer = setTimeout(function () {
                var next = {};
                next[key] = tel ? S.onlyDigits(input.value) : input.value.trim();
                if (tel && next[key] !== input.value) input.value = next[key];
                saveProfile(next);
            }, 250);
        });
        wrap.appendChild(input);
        return wrap;
    }

function buildSettings() {
        var host = document.getElementById('settings-screen');
        if (host) return host;
        host = S.el('div', { id: 'settings-screen', class: 'settings' });
        host.hidden = true;
        var inner = S.el('div', { class: 'settings-inner' });
        var top = S.el('div', { class: 'settings-top' });
        var back = S.el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'رجوع', text: '›' });
        back.addEventListener('click', closeSettings);
        top.appendChild(back);
        top.appendChild(S.el('h2', { class: 'settings-title', text: 'الإعدادات' }));
        inner.appendChild(top);
        inner.appendChild(S.el('div', { id: 'settings-body' }));
        host.appendChild(inner);
        document.querySelector('main.page').appendChild(host);
        return host;
    }

function settingsBlock(titleText, group) {
        var block = S.el('div', { class: 'settings-block' });
        block.appendChild(S.el('p', { class: 'settings-group-title', text: titleText }));
        block.appendChild(group);
        return block;
    }

function renderSettings() {
        var body = document.getElementById('settings-body');
        if (!body) return;
        var scroller = document.getElementById('settings-screen');
        var keepScroll = scroller ? scroller.scrollTop : 0;
        body.textContent = '';
        var meta = backupMeta();
        var last = typeof meta.lastExportAt === 'string' ? backupDateLabel(meta.lastExportAt) : '';
        var age = typeof meta.lastExportAt === 'string' ? backupAgeLabel(meta.lastExportAt) : '';
        var due = !last || (Date.now() - Date.parse(meta.lastExportAt)) > 7 * 86400000;
        var when = last ? 'آخر نسخة: ' + last + (age ? ' · ' + age : '') : 'لسه ما عملتش نسخة';

        var backupGroup = S.el('div', { class: 'settings-group s-card' });
        backupGroup.appendChild(settingsRow('set-backup', 'نسخة احتياطية', when, openBackupSheet, due));
        backupGroup.appendChild(settingsRow('set-daily', 'النسخ اليومية', 'آخر ٧ أيام على الموبايل، تفتح منها أي يوم وترجعه', openDailySheet, false));
        listAutoCopies().then(function (rows) {
            var sub = document.querySelector('#set-daily .settings-row-sub');
            if (!sub) return;
            if (!rows.length) { sub.textContent = 'لسه مفيش نسخة يومية — بتتعمل لوحدها أول ما تفتح الأداة'; return; }
            sub.textContent = (rows.length === 1 ? 'نسخة واحدة' : arWord(rows.length, 'نسخة', 'نسختين', 'نسخ')) + ' · آخرها ' + autoCopyWhen(rows[0].savedAt);
        });
        backupGroup.appendChild(settingsRow('set-restore', 'استرجاع من نسخة', 'بتفتح الملف وتوريك فيه إيه قبل ما تغيّر أي حاجة', pickRestoreFile, false));
        backupGroup.appendChild(settingsRow('set-export', 'تصدير إكسل', 'عملاء وسجل وتقرير في ملف واحد يفتح على الكمبيوتر', openExportSheet, false));
        body.appendChild(settingsBlock('النسخة الاحتياطية', backupGroup));


        var customerGroup = S.el('div', { class: 'settings-group s-card' });
        customerGroup.appendChild(settingsRow('set-fields', 'حقول العميل', 'ضيف حقل، غيّر اسمه، رتّب، أو شيله', function () {
            closeSettings();
            S.setScreen('customers');
            setTimeout(openFieldsScreen, 80);
        }, false));
        body.appendChild(settingsBlock('العملاء', customerGroup));

        var areasGroup = S.el('div', { class: 'settings-group s-card' });
        var areasHost = S.el('div', { id: 'settings-areas', style: 'display:flex;flex-direction:column;gap:8px' });
        areaList().forEach(function (name) { areasHost.appendChild(areaRowEl(name)); });
        areasGroup.appendChild(areasHost);
        var addArea = S.el('button', { type: 'button', class: 'addfield', id: 'area-add-btn', text: '+ ضيف منطقة' });
        addArea.addEventListener('click', addAreaInline);
        areasGroup.appendChild(addArea);
        areasGroup.appendChild(S.el('p', { class: 'settings-note', text: 'اسحب من ⠿ عشان ترتّب، ودوس على الاسم عشان تغيّره. لو غيّرت الاسم، العملاء اللي عليها بيتغيّروا معاها. ولو شلت منطقة، العملاء اللي عليها بيفضلوا زي ما هم.' }));
        body.appendChild(settingsBlock('المناطق', areasGroup));

        var profile = myProfile();
        var mineGroup = S.el('div', { class: 'settings-group s-card' });
        mineGroup.appendChild(profileField('الاسم', 'name', profile.name, false));
        mineGroup.appendChild(profileField('رقم الموبايل', 'phone', profile.phone, true));
        mineGroup.appendChild(areaFieldEl({ value: profile.area }, 'منطقتك', function (value) { saveProfile({ area: value }); }));
        mineGroup.appendChild(S.el('p', { class: 'settings-note', text: 'دي بتتحفظ على الموبايل بس ومش بتطلع على أي سيرفر.' }));
        body.appendChild(settingsBlock('بياناتي', mineGroup));

        var rightsGroup = S.el('div', { class: 'settings-group s-card' });
        var ownerRow = S.el('div', { class: 'settings-row static' });
        var ownerMain = S.el('span', { class: 'settings-row-main' });
        ownerMain.appendChild(S.el('span', { class: 'settings-row-title', text: 'محمد سامي' }));
        ownerMain.appendChild(S.el('span', { class: 'settings-row-sub', text: 'المالك · 2026' }));
        ownerRow.appendChild(ownerMain);
        rightsGroup.appendChild(ownerRow);
        rightsGroup.appendChild(S.el('p', { class: 'settings-note', dir: 'ltr', style: 'text-align:end', text: '© 2026 Mohamed Sami. All rights reserved.' }));
        var buildTag = document.querySelector('meta[name="sendgo-build"]');
        rightsGroup.appendChild(S.el('p', { class: 'settings-note', dir: 'ltr', style: 'text-align:end', text: buildTag ? 'build ' + buildTag.content : '' }));
        body.appendChild(settingsBlock('حقوق الملكية', rightsGroup));
        if (scroller) scroller.scrollTop = keepScroll;
    }

function areaRowEl(name) {
        var row = S.el('div', { class: 'frow', 'data-area': name });
        var top = S.el('div', { class: 'frow-top' });
        var handle = S.el('button', { type: 'button', class: 'handle', text: '⠿', 'aria-label': 'اسحب عشان ترتّب ' + name });
        top.appendChild(handle);
        var label = S.el('button', { type: 'button', class: 'frow-name' });
        label.appendChild(S.el('span', { text: name }));
        label.addEventListener('click', function () { renameAreaInline(top, name); });
        top.appendChild(label);
        top.appendChild(S.el('span', { class: 'mini', text: '✎' }));
        var del = S.el('button', { type: 'button', class: 'frow-del', text: 'حذف' });
        del.addEventListener('click', function () {
            S.confirmDestructive('تحذف منطقة ' + name + '؟\nالعملاء اللي عليها هيفضلوا زي ما هم، بس المنطقة هتختفي من القايمة.', function () { removeArea(name); }, 'احذف المنطقة');
        });
        top.appendChild(del);
        row.appendChild(top);
        enableAreaDrag(handle, row);
        return row;
    }

function renameAreaInline(top, name) {
        var label = top.querySelector('.frow-name');
        if (!label) return;
        var input = S.el('input', { type: 'text', class: 'frow-rename', dir: 'auto' });
        input.value = name;
        top.replaceChild(input, label);
        input.focus();
        input.select();
        var done = false;
        function commit(save) {
            if (done) return;
            done = true;
            var clean = input.value.trim();
            if (!save || !clean || clean === name) { renderSettings(); return; }
            var list = areaList();
            if (list.indexOf(clean) >= 0) { renderSettings(); S.toast('في منطقة اسمها «' + clean + '» بالفعل.'); return; }
            var at = list.indexOf(name);
            if (at < 0) { renderSettings(); return; }
            list[at] = clean;
            saveAreaList(list);
            var moved = renameCustomerArea(name, clean);
            if (myProfile().area === name) saveProfile({ area: clean });
            renderSettings();
            S.toast('بقت «' + clean + '»' + (moved ? '، و' + arabicCount(moved) + (moved === 1 ? ' عميل اتغير معاها' : ' عملاء اتغيروا معاها') : ''), 'رجّعه', function () {
                var back = areaList();
                var index = back.indexOf(clean);
                if (index >= 0) { back[index] = name; saveAreaList(back); }
                renameCustomerArea(clean, name);
                if (myProfile().area === clean) saveProfile({ area: name });
                renderSettings();
            });
        }
        input.addEventListener('blur', function () { commit(true); });
        input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
            if (ev.key === 'Escape') { done = true; renderSettings(); }
        });
    }

function removeArea(name) {
        var list = areaList();
        var at = list.indexOf(name);
        if (at < 0) return;
        var next = list.slice();
        next.splice(at, 1);
        saveAreaList(next);
        renderSettings();
        S.toast('اتشالت: ' + name, 'رجّعها', function () {
            var back = areaList();
            back.splice(Math.min(at, back.length), 0, name);
            saveAreaList(back);
            renderSettings();
        });
    }

function addAreaInline() {
        var listHost = document.getElementById('settings-areas');
        if (!listHost) return;
        var box = S.el('div', { class: 'frow' });
        var input = S.el('input', { type: 'text', class: 'frow-rename', dir: 'auto', placeholder: 'اسم المنطقة' });
        box.appendChild(input);
        listHost.appendChild(box);
        input.focus();
        var done = false;
        function commit(save) {
            if (done) return;
            done = true;
            var clean = input.value.trim();
            if (!save || !clean) { renderSettings(); return; }
            var list = areaList();
            if (list.indexOf(clean) >= 0) { renderSettings(); S.toast('المنطقة دي موجودة في القايمة.'); return; }
            list.push(clean);
            saveAreaList(list);
            renderSettings();
            S.toast('اتضافت: ' + clean);
        }
        input.addEventListener('blur', function () { commit(true); });
        input.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter') { ev.preventDefault(); input.blur(); }
            if (ev.key === 'Escape') { done = true; renderSettings(); }
        });
    }

function enableAreaDrag(handle, row) {
        handle.addEventListener('pointerdown', function (ev) {
            ev.preventDefault();
            var list = row.parentElement;
            row.classList.add('dragging');
            try { handle.setPointerCapture(ev.pointerId); } catch (error) {}
            function move(event) {
                var y = event.clientY;
                var kids = [].slice.call(list.children);
                for (var i = 0; i < kids.length; i++) {
                    var target = kids[i];
                    if (target === row || !target.getAttribute('data-area')) continue;
                    var box = target.getBoundingClientRect();
                    if (y >= box.top && y <= box.bottom) {
                        list.insertBefore(row, y > box.top + box.height / 2 ? target.nextSibling : target);
                        break;
                    }
                }
            }
            function up() {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
                row.classList.remove('dragging');
                var order = [].slice.call(list.children).map(function (node) { return node.getAttribute('data-area'); });
                var current = areaList();
                var next = [];
                order.forEach(function (name) { if (name && current.indexOf(name) >= 0 && next.indexOf(name) < 0) next.push(name); });
                current.forEach(function (name) { if (next.indexOf(name) < 0) next.push(name); });
                saveAreaList(next);
                renderSettings();
            }
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
        });
    }

function openSettings() {
        var host = buildSettings();
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
        host.scrollTop = 0;
        renderSettings();
        if (overlayReturn === null) overlayReturn = document.body.getAttribute('data-screen') || 'home';
        document.body.setAttribute('data-screen', 'settings');
        if (S.markScreen) S.markScreen('settings');
        var title = document.getElementById('m-title');
        if (title) title.textContent = 'الإعدادات';
    }

function closeSettings() {
        var host = document.getElementById('settings-screen');
        if (host) host.hidden = true;
        document.documentElement.style.overflow = '';
        var screen = overlayReturn || 'home';
        overlayReturn = null;
        if (typeof shellSync === 'function') shellSync(screen);
    }

/* ---- backup and restore ----
   One file with every sendgo key, the custom fields and the customer photos.
   Nothing here talks to a server: the file goes to the phone's share sheet and
   nowhere else, and a restore keeps a safety copy of what was there before. */

var BACKUP_META_KEY = 'sendgo-backup-meta.v1';
var BACKUP_SAFETY_KEY = 'sendgo-backup-safety.v1';
var BACKUP_FLASH_KEY = 'sendgo-backup-flash';
var BACKUP_OWN_PREFIX = 'sendgo-backup-';
var BACKUP_KEY_TEST = /^(sendgo|rep)-/;

var pendingBackup = null;

function backupMeta() {
        var meta = S.store.get(BACKUP_META_KEY, null);
        return meta && typeof meta === 'object' ? meta : {};
    }

function saveBackupMeta(patch) {
        var meta = backupMeta();
        Object.keys(patch).forEach(function (key) { meta[key] = patch[key]; });
        S.store.set(BACKUP_META_KEY, meta);
        return meta;
    }

function isAppKey(key) { return !!key && BACKUP_KEY_TEST.test(key) && key.indexOf(BACKUP_OWN_PREFIX) !== 0; }

function collectStorage() {
        var out = {};
        try {
            for (var i = 0; i < localStorage.length; i++) {
                var key = localStorage.key(i);
                if (isAppKey(key)) out[key] = localStorage.getItem(key);
            }
        } catch (error) {}
        return out;
    }

function backupDateLabel(iso) {
        var date = new Date(iso);
        if (isNaN(date.getTime())) return '';
        return easternDigits(S.pad2(date.getDate()) + '/' + S.pad2(date.getMonth() + 1) + '/' + date.getFullYear());
    }

function backupAgeLabel(iso) {
        var time = Date.parse(iso);
        if (isNaN(time)) return '';
        var minutes = Math.round((Date.now() - time) / 60000);
        if (minutes < 2) return 'دلوقتي';
        if (minutes < 60) return 'من ' + arabicCount(minutes) + ' دقيقة';
        var hours = Math.round(minutes / 60);
        if (hours < 24) return 'من ' + arabicCount(hours) + ' ساعة';
        var days = Math.round(hours / 24);
        if (days === 1) return 'من إمبارح';
        if (days === 2) return 'من يومين';
        if (days < 30) return 'من ' + arabicCount(days) + ' أيام';
        return 'من ' + arabicCount(Math.round(days / 30)) + ' شهر';
    }

function backupPhotoKeys() {
        return Object.keys(S.customerRecords).filter(function (key) { return S.customerRecords[key] && S.customerRecords[key].hasPhoto; });
    }

function collectPhotos() {
        return Promise.all(backupPhotoKeys().map(function (key) {
            return photoDb('get', photoKey(key)).then(function (blob) {
                return blob ? photoDataUrl(blob).then(function (data) { return [key, data]; }) : [key, null];
            }).catch(function () { return [key, null]; });
        })).then(function (rows) {
            var photos = {};
            rows.forEach(function (row) { if (row[1]) photos[row[0]] = row[1]; });
            return photos;
        });
    }

function backupFileName() {
        var now = new Date();
        return 'sendgo-backup-' + now.getFullYear() + '-' + S.pad2(now.getMonth() + 1) + '-' + S.pad2(now.getDate()) + '.json';
    }

function buildBackup() {
        return collectPhotos().then(function (photos) {
            var build = document.querySelector('meta[name="sendgo-build"]');
            return {
                app: 'sendgo', kind: 'backup', version: 2,
                exportedAt: new Date().toISOString(),
                build: build ? build.getAttribute('content') : '',
                storage: collectStorage(),
                photos: photos
            };
        });
    }

function downloadBackupFile(text, name, done) {
        try {
            var url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
            var link = document.createElement('a');
            link.href = url; link.download = name;
            document.body.appendChild(link); link.click(); link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
            done('download');
        } catch (error) {
            renderBackupSheet('error', 'ماقدرتش أنزّل الملف. جرّب تاني.');
        }
    }

function exportBackup() {
        var button = document.getElementById('backup-do');
        if (button) { button.disabled = true; button.textContent = 'بنجهّز النسخة…'; }
        buildBackup().then(function (payload) {
            var text = JSON.stringify(payload);
            var name = backupFileName();
            var file = null;
            try { file = new File([text], name, { type: 'application/json' }); } catch (error) { file = null; }
            var done = function (how) {
                saveBackupMeta({ lastExportAt: new Date().toISOString(), lastExportName: name, lastExportBytes: text.length, lastExportHow: how });
                closeBackupSheet();
                S.toast(how === 'share' ? 'النسخة اتجهزت، اختار تحفظها فين.' : 'نزلت النسخة في التنزيلات.');
            };
            if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
                navigator.share({ files: [file], title: 'نسخة sendgo', text: 'نسخة من بيانات sendgo' }).then(function () {
                    done('share');
                }, function (error) {
                    if (error && error.name === 'AbortError') { renderBackupSheet('main'); S.toast('اتلغت النسخة، مفيش حاجة اتحفظت.'); return; }
                    downloadBackupFile(text, name, done);
                });
            } else {
                downloadBackupFile(text, name, done);
            }
        }).catch(function () { renderBackupSheet('error', 'ماقدرتش أجهّز النسخة دلوقتي، جرّب تاني.'); });
    }

/* ---- the table he can open on a computer ----
   A real Excel file: three sheets, the customers, the last thirty days of the
   log, and the day's report. The writer is its own small file and it loads
   only when he taps download, so opening the app stays as light as it is.
   Nothing leaves the phone by itself. */

var xlsxRequest = null;

function loadXlsx() {
        if (window.SendgoXlsx) return Promise.resolve(window.SendgoXlsx);
        if (xlsxRequest) return xlsxRequest;
        xlsxRequest = new Promise(function (resolve, reject) {
            var meta = document.querySelector('meta[name="sendgo-build"]');
            var script = document.createElement('script');
            script.src = 'xlsx.js' + (meta ? '?v=' + encodeURIComponent(meta.getAttribute('content')) : '');
            script.async = true;
            script.onload = function () {
                if (window.SendgoXlsx) { resolve(window.SendgoXlsx); return; }
                xlsxRequest = null;
                reject(new Error('xlsx missing'));
            };
            script.onerror = function () { xlsxRequest = null; reject(new Error('xlsx failed')); };
            document.head.appendChild(script);
        });
        return xlsxRequest;
    }

function exportFileName() {
        var now = new Date();
        return 'sendgo-' + now.getFullYear() + '-' + S.pad2(now.getMonth() + 1) + '-' + S.pad2(now.getDate()) + '.xlsx';
    }

function exportCustomerRows() {
        var columns = [
            { label: 'اسم المحل', value: function (c) { return c.shop || ''; } },
            { label: 'الاسم', value: function (c) { return c.name || ''; } },
            { label: 'رقم الموبايل', value: function (c) { return c.phone; } },
            { label: 'المنطقة', value: function (c) { return areaOf(c); } },
            { label: 'العنوان', value: function (c) { return builtinValue(c, 'address'); } },
            { label: 'الحالة', value: function (c) { return builtinValue(c, 'state'); } },
            { label: 'عدد الأوردرات', value: function (c) { return c.orderCount || 0; } },
            { label: 'آخر أوردر', value: function (c) { return c.lastOrderAt ? customerDate(c.lastOrderAt) : ''; } }
        ];
        customerFields.forEach(function (field) {
            if (field.builtin) return;
            columns.push({ label: field.label, value: function (c) { return fieldText(c, field); } });
        });
        columns.push({ label: 'تاريخ الإضافة', value: function (c) { return c.createdAt ? customerDate(c.createdAt) : ''; } });
        var rows = [columns.map(function (column) { return column.label; })];
        hisCustomers().forEach(function (customer) {
            rows.push(columns.map(function (column) { return column.value(customer); }));
        });
        return rows;
    }

function exportLogRows() {
        var cutoff = Date.now() - 30 * 86400000;
        var rows = [['التاريخ', 'الوقت', 'النوع', 'رقم الأوردر', 'الموبايل', 'الحالة', 'الطريقة', 'النتيجة', 'ملغية', 'النص']];
        S.log.forEach(function (item) {
            var at = Date.parse(item.at);
            if (!isFinite(at) || at < cutoff) return;
            var meta = S.entryMeta(item);
            rows.push([
                customerDate(item.at),
                clockOf(item.at),
                item.label || meta.kind || '',
                item.order || '',
                item.phone || '',
                meta.state || '',
                meta.channel || '',
                meta.outcome || '',
                item.cancelled ? 'أيوه' : '',
                item.text || ''
            ]);
        });
        return rows;
    }

function exportReportRows() {
        var cutoff = Date.now() - 30 * 86400000;
        var today = S.todayEntries();
        var month = S.log.filter(function (item) {
            var at = Date.parse(item.at);
            return isFinite(at) && at >= cutoff;
        });
        var rows = [['الحاجة', 'القيمة']];
        rows.push(['التاريخ', customerDate(new Date().toISOString())]);
        rows.push(['اليوم', S.dayStartedLabel() || 'مفيش يوم مفتوح']);
        rows.push(['أوردرات النهاردة', S.orderCount(today)]);
        rows.push(['زيارات النهاردة', S.countKind(today, /visit/i)]);
        rows.push(['أوردرات آخر ٣٠ يوم', S.orderCount(month)]);
        rows.push(['زيارات آخر ٣٠ يوم', S.countKind(month, /visit/i)]);
        rows.push(['رسايل آخر ٣٠ يوم', month.length]);
        rows.push(['كل العملاء', hisCustomers().length]);
        rows.push(['المهتمين', customerLeads.length]);
        return rows;
    }

function exportSheets() {
        return [
            { name: 'العملاء', rows: exportCustomerRows() },
            { name: 'السجل', rows: exportLogRows() },
            { name: 'التقرير', rows: exportReportRows() }
        ];
    }

function downloadXlsxFile(blob, name, done) {
        try {
            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = name;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 20000);
            if (done) done('download');
        } catch (error) {
            if (done) done('error');
        }
    }

function sendExportFile() {
        var button = document.getElementById('export-go');
        var label = button ? button.textContent : '';
        if (button) { button.disabled = true; button.textContent = 'بنجهّز الملف…'; }
        function back() { if (button) { button.disabled = false; button.textContent = label; } }
        function done(how) {
            back();
            if (how === 'error') { S.toast('ماقدرتش أنزّل الملف. جرّب تاني.'); return; }
            closeExportSheet();
            S.toast(how === 'share' ? 'الملف اتجهز، اختار تحفظه فين.' : 'نزل الملف في التنزيلات.');
        }
        loadXlsx().then(function (writer) {
            return writer.build(exportSheets());
        }).then(function (blob) {
            var name = exportFileName();
            var file = null;
            try { file = new File([blob], name, { type: blob.type }); } catch (error) { file = null; }
            if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
                navigator.share({ files: [file], title: 'sendgo إكسل', text: 'عملاء وسجل وتقرير sendgo' }).then(function () {
                    done('share');
                }, function (error) {
                    if (error && error.name === 'AbortError') { back(); return; }
                    downloadXlsxFile(blob, name, done);
                });
                return;
            }
            downloadXlsxFile(blob, name, done);
        }).catch(function () {
            back();
            S.toast('ماقدرتش أجهّز ملف الإكسل. جرّب تاني.');
        });
    }

function buildExportSheet() {
        var host = document.getElementById('export-sheet');
        if (host) return host;
        host = S.el('div', { id: 'export-sheet', class: 'sheet' });
        host.hidden = true;
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { text: 'تصدير إكسل' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'قفل', text: '✕' });
        close.addEventListener('click', closeExportSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('p', { class: 'sheet-lead', text: 'ملف إكسل واحد فيه ٣ شيتات: العملاء بحقولهم، والسجل بآخر ٣٠ يوم، وملخص التقرير. يفتح على الكمبيوتر على طول.' }));
        body.appendChild(S.el('div', { id: 'export-card', class: 'sheet-card' }));
        body.appendChild(S.el('p', { class: 'sheet-lead', text: 'ده جدول تقراه، مش نسخة احتياطية. النسخة الاحتياطية هي اللي ترجّع بيها بياناتك.' }));
        var actions = S.el('div', { class: 'cust-actions' });
        var go = S.el('button', { type: 'button', class: 'btn primary', id: 'export-go', text: 'نزّل ملف الإكسل' });
        go.addEventListener('click', sendExportFile);
        actions.appendChild(go);
        body.appendChild(actions);
        host.appendChild(body);
        host.addEventListener('click', function (ev) { if (ev.target === host) closeExportSheet(); });
        (document.querySelector('main.page') || document.body).appendChild(host);
        return host;
    }

function renderExportSheet() {
        var card = document.getElementById('export-card');
        if (!card) return;
        var customers = hisCustomers();
        card.textContent = '';
        card.appendChild(backupSheetLine('العملاء', arabicCount(customers.length)));
        card.appendChild(backupSheetLine('رسايل آخر ٣٠ يوم', arabicCount(S.log.filter(function (item) { var at = Date.parse(item.at); return isFinite(at) && at >= Date.now() - 30 * 86400000; }).length)));
        var times = S.log.map(function (item) { return Date.parse(item.at); }).filter(function (time) { return isFinite(time); }).sort(function (a, b) { return a - b; });
        card.appendChild(backupSheetLine('من أول رسالة', times.length ? customerDate(new Date(times[0]).toISOString()) : 'مفيش'));
        card.appendChild(backupSheetLine('لآخر رسالة', times.length ? customerDate(new Date(times[times.length - 1]).toISOString()) : 'مفيش'));
    }

function openExportSheet() {
        var host = buildExportSheet();
        renderExportSheet();
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function closeExportSheet() {
        var host = document.getElementById('export-sheet');
        if (host) host.hidden = true;
        var settings = document.getElementById('settings-screen');
        document.documentElement.style.overflow = settings && !settings.hidden ? 'hidden' : '';
    }

function summarizeBackup(payload) {
        var counts = { customers: 0, leads: 0, notes: 0, log: 0, fields: 0, photos: 0, keys: 0, appointments: 0, day: false };
        if (payload.storage && typeof payload.storage === 'object') {
            var storage = payload.storage;
            var parse = function (key) { try { return JSON.parse(storage[key]); } catch (error) { return null; } };
            var records = parse('sendgo-customer-records.v1');
            if (records && typeof records === 'object') counts.customers = Object.keys(records).length;
            var leads = parse('sendgo-customer-leads.v1');
            if (Array.isArray(leads)) counts.leads = leads.length;
            var notes = parse('sendgo-notes.v1');
            if (Array.isArray(notes)) counts.notes = notes.length;
            var appts = parse('sendgo-appointments.v1');
            if (Array.isArray(appts)) counts.appointments = appts.length;
            var log = parse('sendgo-log.v1');
            if (Array.isArray(log)) counts.log = log.length;
            var fields = parse('sendgo-customer-fields.v1');
            if (Array.isArray(fields)) counts.fields = fields.length;
            var day = parse('rep-day.v1');
            counts.day = !!(day && day.date);
            counts.keys = Object.keys(storage).length;
        } else {
            counts.customers = payload.customerRecords && typeof payload.customerRecords === 'object' ? Object.keys(payload.customerRecords).length : 0;
            counts.leads = Array.isArray(payload.customerLeads) ? payload.customerLeads.length : 0;
            counts.notes = Array.isArray(payload.notes) ? payload.notes.length : 0;
            counts.log = Array.isArray(payload.log) ? payload.log.length : 0;
            counts.fields = Array.isArray(payload.customerFields) ? payload.customerFields.length : 0;
            counts.appointments = Array.isArray(payload.appointments) ? payload.appointments.length : 0;
            counts.day = !!(payload.day && payload.day.date);
            counts.keys = 0;
        }
        counts.photos = payload.photos && typeof payload.photos === 'object' ? Object.keys(payload.photos).length : (payload.customerPhotos ? Object.keys(payload.customerPhotos).length : 0);
        return counts;
    }

function backupSheetLine(label, value) {
        var row = S.el('div', { class: 'kv' });
        row.appendChild(S.el('span', { class: 'k', text: label }));
        row.appendChild(S.el('span', { class: 'v', text: value }));
        return row;
    }

function renderBackupSheet(view, message) {
        var host = document.getElementById('backup-sheet-body');
        var title = document.getElementById('backup-sheet-title');
        if (!host) return;
        host.textContent = '';
        if (title) title.textContent = view === 'confirm' ? 'استرجاع من نسخة' : 'نسخة احتياطية';

        if (view === 'confirm' && pendingBackup) {
            var counts = summarizeBackup(pendingBackup);
            var card = S.el('div', { class: 'sheet-card' });
            var when = backupDateLabel(pendingBackup.exportedAt);
            var age = backupAgeLabel(pendingBackup.exportedAt);
            card.appendChild(backupSheetLine('تاريخها', when ? when + (age ? ' · ' + age : '') : 'مش مكتوب'));
            card.appendChild(backupSheetLine('العملاء', String(counts.customers)));
            card.appendChild(backupSheetLine('مهتمين', String(counts.leads)));
            card.appendChild(backupSheetLine('ملاحظات', String(counts.notes)));
            card.appendChild(backupSheetLine('مواعيد', String(counts.appointments)));
            card.appendChild(backupSheetLine('رسايل السجل', String(counts.log)));
            card.appendChild(backupSheetLine('حقول العميل', String(counts.fields)));
            card.appendChild(backupSheetLine('صور', String(counts.photos)));
            card.appendChild(backupSheetLine('يوم مفتوح', counts.day ? 'آه' : 'لأ'));
            host.appendChild(S.el('p', { class: 'sheet-lead', text: 'دي اللي في الملف. راجعها قبل ما نستبدل اللي على الجهاز.' }));
            host.appendChild(card);
            host.appendChild(S.el('p', { class: 'sheet-warn', text: 'هيتم استبدال كل اللي على الجهاز دلوقتي باللي في الملف. هنحفظ نسخة أمان من اللي موجود الأول، وتقدر ترجّعها لو حصل غلط.' }));
            var confirmRow = S.el('div', { class: 'cust-actions' });
            var cancel = S.el('button', { type: 'button', class: 'btn', text: 'إلغاء' });
            cancel.addEventListener('click', function () { pendingBackup = null; renderBackupSheet('main'); });
            var apply = S.el('button', { type: 'button', class: 'btn danger', text: 'استرجع النسخة' });
            apply.addEventListener('click', function () { applyPendingBackup(); });
            confirmRow.appendChild(cancel);
            confirmRow.appendChild(apply);
            host.appendChild(confirmRow);
            return;
        }

        var meta = backupMeta();
        var last = typeof meta.lastExportAt === 'string' ? backupDateLabel(meta.lastExportAt) : '';
        var ageText = typeof meta.lastExportAt === 'string' ? backupAgeLabel(meta.lastExportAt) : '';
        host.appendChild(S.el('p', { class: 'sheet-lead', text: 'ملف واحد فيه كل حاجة: العملاء وحالاتهم والمهتمين والملاحظات والمواعيد والسجل والحقول اللي عملتها وصور العملاء. بيتحفظ على جهازك أو تبعته لنفسك، ومش بيطلع على أي سيرفر.' }));

        var current = S.el('div', { class: 'sheet-card' });
        current.appendChild(backupSheetLine('آخر نسخة', last ? last + (ageText ? ' · ' + ageText : '') : 'لسه ما عملتش نسخة'));
        current.appendChild(backupSheetLine('على الجهاز', hisCustomers().length + ' عميل · ' + customerLeads.length + ' مهتم · ' + S.notes.length + ' ملاحظة · ' + appointments.length + ' موعد · ' + S.log.length + ' في السجل'));
        host.appendChild(current);

        if (message) host.appendChild(S.el('p', { class: 'sheet-warn', text: message }));

        var primary = S.el('button', { type: 'button', class: 'btn primary', id: 'backup-do', text: 'اعمل نسخة' });
        primary.addEventListener('click', exportBackup);
        host.appendChild(primary);

        var restore = S.el('button', { type: 'button', class: 'btn wide', text: 'استرجاع من نسخة' });
        restore.addEventListener('click', pickRestoreFile);
        host.appendChild(restore);
        host.appendChild(S.el('p', { class: 'hint', text: 'الاسترجاع بيستبدل اللي على الجهاز باللي في الملف، وبيعمل نسخة أمان من اللي موجود الأول.' }));

        var safety = null;
        try { safety = JSON.parse(localStorage.getItem(BACKUP_SAFETY_KEY) || 'null'); } catch (error) { safety = null; }
        if (safety && typeof safety.savedAt === 'string') {
            var row = S.el('div', { class: 'sheet-safety' });
            row.appendChild(S.el('p', { text: 'في نسخة أمان من ' + backupDateLabel(safety.savedAt) + ' اتحفظت قبل آخر استرجاع.' }));
            var back = S.el('button', { type: 'button', class: 'btn', text: 'رجّعها' });
            back.addEventListener('click', function () { pendingBackup = safety; renderBackupSheet('confirm'); });
            row.appendChild(back);
            host.appendChild(row);
        }
    }

function buildBackupSheet() {
        var sheet = document.getElementById('backup-sheet');
        if (!sheet || sheet.firstChild) return sheet;
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.setAttribute('aria-labelledby', 'backup-sheet-title');
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { id: 'backup-sheet-title', text: 'نسخة احتياطية' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'إغلاق', text: '✕' });
        close.addEventListener('click', closeBackupSheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('div', { id: 'backup-sheet-body' }));
        sheet.appendChild(body);
        sheet.addEventListener('click', function (event) { if (event.target === sheet) closeBackupSheet(); });
        return sheet;
    }

function openBackupSheet() {
        var sheet = buildBackupSheet();
        if (!sheet) return;
        sheet.hidden = false;
        document.documentElement.style.overflow = 'hidden';
        renderBackupSheet('main');
    }

function closeBackupSheet() {
        var sheet = document.getElementById('backup-sheet');
        if (sheet) sheet.hidden = true;
        document.documentElement.style.overflow = '';
        pendingBackup = null;
    }

function pickRestoreFile() {
        var input = document.getElementById('restore-file');
        if (input) input.click();
    }

function readRestoreFile(file) {
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            var payload = null;
            try { payload = JSON.parse(String(reader.result)); } catch (error) { payload = null; }
            var usable = payload && payload.app === 'sendgo' && (payload.storage || payload.notes || payload.log || payload.customerRecords || payload.customerLeads || payload.day || payload.report);
            if (!usable) { renderBackupSheet('main', 'الملف ده مش نسخة من sendgo.'); return; }
            pendingBackup = payload;
            renderBackupSheet('confirm');
        };
        reader.onerror = function () { renderBackupSheet('main', 'ماقدرتش أقرا الملف. جرّب تاني.'); };
        reader.readAsText(file);
    }

function applyPendingBackup() {
        var payload = pendingBackup;
        if (!payload) return;
        var counts = summarizeBackup(payload);
        var safety = { app: 'sendgo', kind: 'safety', version: 2, savedAt: new Date().toISOString(), storage: collectStorage(), photoCount: backupPhotoKeys().length };
        try { localStorage.setItem(BACKUP_SAFETY_KEY, JSON.stringify(safety)); } catch (error) {}

        var photos = Promise.resolve();
        if (payload.storage) {
            var storage = payload.storage;
            var incoming = Object.keys(storage).filter(isAppKey);
            var stale = [];
            try {
                for (var i = 0; i < localStorage.length; i++) {
                    var key = localStorage.key(i);
                    if (isAppKey(key) && incoming.indexOf(key) < 0) stale.push(key);
                }
            } catch (error) {}
            stale.forEach(function (key) { try { localStorage.removeItem(key); } catch (error) {} });
            incoming.forEach(function (key) { try { localStorage.setItem(key, String(storage[key])); } catch (error) {} });
            var photoPairs = Object.keys(payload.photos || {});
            photos = Promise.all(photoPairs.map(function (phone) {
                try { return photoDb('put', photoKey(phone), dataUrlBlob(payload.photos[phone])); } catch (error) { return Promise.resolve(); }
            }));
        } else {
            photos = applyBackup(payload);
        }

        photos.catch(function () {}).then(function () {
            var meta = saveBackupMeta({ lastRestoreAt: new Date().toISOString(), lastSafetyAt: safety.savedAt });
            var exported = typeof payload.exportedAt === 'string' ? Date.parse(payload.exportedAt) : NaN;
            var known = typeof meta.lastExportAt === 'string' ? Date.parse(meta.lastExportAt) : NaN;
            if (!isNaN(exported) && (isNaN(known) || exported > known)) saveBackupMeta({ lastExportAt: payload.exportedAt, lastExportHow: 'restore' });
            var flash = 'اترجعت النسخة: ' + counts.customers + ' عميل و ' + counts.notes + ' ملاحظة' + (counts.day ? ' ويوم مفتوح' : '') + '.';
            try { sessionStorage.setItem(BACKUP_FLASH_KEY, flash); } catch (error) {}
            pendingBackup = null;
            if (payload.storage) {
                var body = document.getElementById('backup-sheet-body');
                if (body) { body.textContent = ''; body.appendChild(S.el('p', { class: 'sheet-lead', text: 'رجعت البيانات. بنعيد تحميل الصفحة عشان كل حاجة تظهر صح.' })); }
                setTimeout(function () { location.reload(); }, 500);
            } else {
                renderBackupSheet('main', flash);
                S.toast(flash);
            }
        });
    }


/* ---- copies it keeps by itself ----
   Once a day, the first time he opens the app, it saves one copy of everything
   inside the phone and keeps the last seven. This is for the mistakes: a wrong
   delete, a restore gone wrong, a customer that vanished. It is not a copy
   outside the phone, so losing the phone still needs the file he saves.
   The copies live in IndexedDB, so they are never inside the backup file and
   never inside each other: the file sweeps localStorage only. */

var AUTO_DB = 'sendgo-auto-backups';
var AUTO_STORE = 'copies';
var AUTO_KEEP = 7;
var autoDbPromise = null;

function openAutoDb() {
        if (autoDbPromise) return autoDbPromise;
        autoDbPromise = new Promise(function (resolve, reject) {
            var request = indexedDB.open(AUTO_DB, 1);
            request.onupgradeneeded = function () { request.result.createObjectStore(AUTO_STORE, { keyPath: 'id' }); };
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error || new Error('IndexedDB unavailable')); };
        });
        return autoDbPromise;
    }

function autoDbAction(mode, run) {
        return openAutoDb().then(function (db) {
            return new Promise(function (resolve, reject) {
                var tx = db.transaction(AUTO_STORE, mode);
                var request = run(tx.objectStore(AUTO_STORE));
                var result;
                if (request) request.onsuccess = function () { result = request.result; };
                tx.oncomplete = function () { resolve(result); };
                tx.onerror = function () { reject(tx.error || new Error('auto copy failed')); };
                tx.onabort = function () { reject(tx.error || new Error('auto copy aborted')); };
            });
        });
    }

function listAutoCopies() {
        return autoDbAction('readonly', function (store) { return store.getAll(); })
            .then(function (rows) {
                return (Array.isArray(rows) ? rows : []).sort(function (a, b) { return String(b.savedAt).localeCompare(String(a.savedAt)); });
            })
            .catch(function () { return []; });
    }

function trimAutoCopies() {
        return listAutoCopies().then(function (rows) {
            var extra = rows.slice(AUTO_KEEP);
            if (!extra.length) return rows.length;
            return autoDbAction('readwrite', function (store) {
                extra.forEach(function (row) { store.delete(row.id); });
                return null;
            }).then(function () { return Math.min(rows.length, AUTO_KEEP); });
        }).catch(function () { return 0; });
    }

/* What the copy holds, read off the same keys the file backup sweeps. It is
   written with the copy so the list never has to open a whole payload. */
function autoCopyCounts(payload) {
        var storage = payload && payload.storage ? payload.storage : {};
        var parse = function (key) { try { return JSON.parse(storage[key] || 'null'); } catch (error) { return null; } };
        var records = parse('sendgo-customer-records.v1');
        var appts = parse('sendgo-appointments.v1');
        var notes = parse('sendgo-notes.v1');
        var log = parse('sendgo-log.v1');
        return {
            customers: records && typeof records === 'object' && !Array.isArray(records) ? Object.keys(records).length : 0,
            appointments: Array.isArray(appts) ? appts.length : 0,
            notes: Array.isArray(notes) ? notes.length : 0,
            log: Array.isArray(log) ? log.length : 0
        };
    }

function writeAutoCopy(payload, withPhotos) {
        var savedAt = new Date().toISOString();
        var counts = autoCopyCounts(payload);
        var record = {
            id: savedAt,
            savedAt: savedAt,
            day: S.todayKey(),
            withPhotos: !!withPhotos,
            counts: counts,
            customers: counts.customers,
            payload: JSON.stringify(payload)
        };
        record.bytes = record.payload.length;
        return autoDbAction('readwrite', function (store) { return store.put(record); }).then(function () { return record; });
    }

/* No room on the phone: the oldest day goes so today's copy can land, and a
   copy that still cannot fit is skipped. A snapshot never breaks the app. */
function writeAutoCopyWithRoom(payload, slim, tries) {
        var next = slim ? Object.assign({}, payload, { photos: {} }) : payload;
        return writeAutoCopy(next, !slim).catch(function (error) {
            if (tries <= 0) throw error;
            return listAutoCopies().then(function (rows) {
                if (!rows.length) throw error;
                var oldest = rows[rows.length - 1];
                return autoDbAction('readwrite', function (store) { store.delete(oldest.id); return null; })
                    .then(function () { return writeAutoCopyWithRoom(payload, slim, tries - 1); });
            });
        });
    }

function saveAutoCopy() {
        return buildBackup().then(function (payload) {
            return writeAutoCopyWithRoom(payload, false, 6).catch(function () {
                return writeAutoCopyWithRoom(payload, true, 6);
            });
        }).then(function (record) {
            return trimAutoCopies().then(function () { return record; });
        });
    }

function autoCopyToday() {
        if (!window.indexedDB) return Promise.resolve(null);
        var stamp = S.todayKey();
        return listAutoCopies().then(function (rows) {
            if (rows.some(function (row) { return row.day === stamp; })) return trimAutoCopies().then(function () { return null; });
            return saveAutoCopy();
        }).catch(function () { return null; });
    }

function autoCopyWhen(iso) {
        var at = Date.parse(iso);
        if (!isFinite(at)) return 'نسخة';
        var date = new Date(at);
        var clock = S.pad2(date.getHours()) + ':' + S.pad2(date.getMinutes());
        var label = S.clockLabel ? S.clockLabel(clock) : clock;
        return customerDateAr(iso) + (label ? ' · ' + label : '');
    }

function autoCopySize(bytes) {
        var kb = Math.max(1, Math.round((Number(bytes) || 0) / 1024));
        if (kb < 1024) return arabicCount(kb) + ' كيلو';
        return arabicCount(Math.round(kb / 1024)) + ' ميجا';
    }

function autoCopyCountsOf(row) {
        if (row && row.counts && typeof row.counts === 'object') return row.counts;
        var payload = null;
        try { payload = JSON.parse(row.payload); } catch (error) { payload = null; }
        if (payload) return autoCopyCounts(payload);
        return { customers: row.customers || 0, appointments: 0, notes: 0, log: 0 };
    }

function autoCopyBits(row) {
        var counts = autoCopyCountsOf(row);
        return [
            arWord(counts.customers, 'عميل', 'عميلين', 'عملاء'),
            arWord(counts.appointments, 'موعد', 'موعدين', 'مواعيد'),
            arWord(counts.notes, 'ملاحظة', 'ملاحظتين', 'ملاحظات'),
            arWord(counts.log, 'في السجل', 'في السجل', 'في السجل')
        ];
    }

/* ---------- النسخ اليومية: the days he can go back to ---------- */

var dailyView = 'list';
var dailyRow = null;

function buildDailySheet() {
        var host = document.getElementById('daily-sheet');
        if (host) return host;
        host = S.el('div', { id: 'daily-sheet', class: 'sheet' });
        host.hidden = true;
        host.setAttribute('role', 'dialog');
        host.setAttribute('aria-modal', 'true');
        host.setAttribute('aria-labelledby', 'daily-sheet-title');
        var body = S.el('div', { class: 'sheet-body' });
        var head = S.el('div', { class: 'sheet-head' });
        head.appendChild(S.el('h2', { id: 'daily-sheet-title', text: 'النسخ اليومية' }));
        var close = S.el('button', { type: 'button', class: 'sheet-x', 'aria-label': 'إغلاق', text: '✕' });
        close.addEventListener('click', closeDailySheet);
        head.appendChild(close);
        body.appendChild(head);
        body.appendChild(S.el('div', { id: 'daily-sheet-body' }));
        host.appendChild(body);
        host.addEventListener('click', function (event) { if (event.target === host) closeDailySheet(); });
        (document.querySelector('main.page') || document.body).appendChild(host);
        return host;
    }

function openDailySheet() {
        var host = buildDailySheet();
        dailyView = 'list';
        dailyRow = null;
        host.hidden = false;
        document.documentElement.style.overflow = 'hidden';
        renderDailySheet();
    }

function closeDailySheet() {
        var host = document.getElementById('daily-sheet');
        if (host) host.hidden = true;
        document.documentElement.style.overflow = '';
        dailyView = 'list';
        dailyRow = null;
    }

function dailyRowEl(row) {
        var wrap = S.el('article', { class: 'daily-row' });
        var open = S.el('button', { type: 'button', class: 'daily-open' });
        open.appendChild(S.el('span', { class: 'daily-date', text: autoCopyWhen(row.savedAt) }));
        var bits = S.el('span', { class: 'daily-counts' });
        autoCopyBits(row).forEach(function (text) { bits.appendChild(S.el('span', { class: 'dc', text: text })); });
        open.appendChild(bits);
        open.appendChild(S.el('span', { class: 'daily-size', text: autoCopySize(row.bytes) + (row.withPhotos === false ? ' · من غير صور' : '') }));
        open.addEventListener('click', function () {
            dailyRow = row;
            dailyView = 'preview';
            renderDailySheet();
        });
        wrap.appendChild(open);
        var del = S.el('button', { type: 'button', class: 'daily-del', text: 'حذف', 'aria-label': 'حذف نسخة ' + autoCopyWhen(row.savedAt) });
        del.addEventListener('click', function () { deleteAutoCopy(row); });
        wrap.appendChild(del);
        return wrap;
    }

function renderDailyPreview(host) {
        var row = dailyRow;
        var payload = null;
        try { payload = JSON.parse(row.payload); } catch (error) { payload = null; }
        if (!payload) {
            host.appendChild(S.el('p', { class: 'sheet-warn', text: 'النسخة دي مش مقروءة.' }));
            var backOnly = S.el('div', { class: 'cust-actions' });
            var backBtn = S.el('button', { type: 'button', class: 'btn', text: 'رجوع' });
            backBtn.addEventListener('click', function () { dailyView = 'list'; dailyRow = null; renderDailySheet(); });
            backOnly.appendChild(backBtn);
            host.appendChild(backOnly);
            return;
        }
        var counts = summarizeBackup(payload);
        host.appendChild(S.el('p', { class: 'sheet-lead', text: 'دي اللي في نسخة يوم ' + autoCopyWhen(row.savedAt) + '.' }));
        var card = S.el('div', { class: 'sheet-card' });
        card.appendChild(backupSheetLine('العملاء', String(counts.customers)));
        card.appendChild(backupSheetLine('مهتمين', String(counts.leads)));
        card.appendChild(backupSheetLine('ملاحظات', String(counts.notes)));
        card.appendChild(backupSheetLine('مواعيد', String(counts.appointments)));
        card.appendChild(backupSheetLine('رسايل السجل', String(counts.log)));
        card.appendChild(backupSheetLine('حقول العميل', String(counts.fields)));
        card.appendChild(backupSheetLine('صور', String(counts.photos)));
        card.appendChild(backupSheetLine('يوم مفتوح', counts.day ? 'آه' : 'لأ'));
        host.appendChild(card);
        host.appendChild(S.el('p', { class: 'sheet-warn', text: 'هيتم استبدال كل اللي على الجهاز دلوقتي باللي في النسخة. هنحفظ نسخة أمان من اللي موجود الأول، وتقدر ترجّعها لو حصل غلط.' }));
        var actions = S.el('div', { class: 'cust-actions' });
        var back = S.el('button', { type: 'button', class: 'btn', text: 'رجوع' });
        back.addEventListener('click', function () { dailyView = 'list'; dailyRow = null; renderDailySheet(); });
        var go = S.el('button', { type: 'button', class: 'btn danger', text: 'استرجع النسخة' });
        go.addEventListener('click', function () { restoreAutoCopy(row); });
        actions.appendChild(back);
        actions.appendChild(go);
        host.appendChild(actions);
    }

function renderDailySheet() {
        var host = document.getElementById('daily-sheet-body');
        var title = document.getElementById('daily-sheet-title');
        if (!host) return;
        host.textContent = '';
        if (title) title.textContent = dailyView === 'preview' ? 'نسخة يوم' : 'النسخ اليومية';
        if (dailyView === 'preview' && dailyRow) { renderDailyPreview(host); return; }
        host.appendChild(S.el('p', { class: 'sheet-lead', text: 'نسخة بتتحفظ لوحدها أول ما تفتح الأداة في يوم جديد، وبنسيب آخر ٧ أيام. كلها على الموبايل ومش بتطلع على أي سيرفر. دي بتحمي من الغلط والمسح بالغلط، لكن مش بتحمي لو الموبايل نفسه ضاع — عشان كده سيب نسخة بره الموبايل كمان.' }));
        var list = S.el('div', { class: 'daily-list' });
        list.appendChild(S.el('p', { class: 'sheet-lead', text: 'بنجيب النسخ…' }));
        host.appendChild(list);
        listAutoCopies().then(function (rows) {
            if (!list.isConnected) return;
            list.textContent = '';
            if (!rows.length) {
                list.appendChild(S.el('p', { class: 'settings-note', text: 'لسه مفيش نسخة يومية. هتتعمل لوحدها أول ما تفتح الأداة.' }));
                return;
            }
            rows.forEach(function (row) { list.appendChild(dailyRowEl(row)); });
        });
    }

function restoreAutoCopy(row) {
        if (!row) return;
        var when = autoCopyWhen(row.savedAt);
        S.confirmDestructive('هنرجّع كل حاجة زي ما كانت يوم ' + when + '. أي حاجة عملتها بعد كده هتتشال.', function () {
            var payload = null;
            try { payload = JSON.parse(row.payload); } catch (error) { payload = null; }
            if (!payload) { S.toast('النسخة دي مش مقروءة، جرّب نسخة تانية.'); return; }
            pendingBackup = payload;
            closeDailySheet();
            applyPendingBackup();
        }, 'استرجع النسخة');
    }

function deleteAutoCopy(row) {
        if (!row) return;
        S.confirmDestructive('تحذف نسخة يوم ' + autoCopyWhen(row.savedAt) + '؟\nالباقي هيفضل زي ما هو.', function () {
            autoDbAction('readwrite', function (store) { store.delete(row.id); return null; }).then(function () {
                if (dailyRow && dailyRow.id === row.id) { dailyRow = null; dailyView = 'list'; }
                renderDailySheet();
                S.toast('النسخة اتشالت.');
            }).catch(function () { S.toast('ماقدرتش أمسح النسخة. جرّب تاني.'); });
        }, 'احذف النسخة');
    }

/* The copy runs when the phone is idle, never on the way to the first tap. */
(function scheduleDailyCopy() {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(function () { autoCopyToday(); }, { timeout: 4000 });
    else setTimeout(function () { autoCopyToday(); }, 1500);
})();
document.addEventListener('visibilitychange', function () { if (!document.hidden) autoCopyToday(); });

document.getElementById('customer-section-customers').addEventListener('click',function(){activeCustomerSection='customers';selectedLeadId='';renderCustomers();});

document.getElementById('customer-section-leads').addEventListener('click',function(){activeCustomerSection='leads';selectedCustomer='';renderCustomers();});

document.getElementById('lead-form').addEventListener('submit',function(event){event.preventDefault();var name=document.getElementById('lead-name').value.trim(),phone=S.normalizeDigits(document.getElementById('lead-phone').value),shop=document.getElementById('lead-shop').value.trim(),hint=document.getElementById('lead-form-hint');if(!name||!phone){hint.textContent='اكتب الاسم ورقم الموبايل الأول.';return;}customerLeads.unshift({id:newLeadId(),name:name,phone:phone,shop:shop,createdAt:new Date().toISOString(),notes:[]});saveCustomerLeads();this.reset();hint.textContent='اتحفظ المهتم. سجّل اللي بعده.';renderCustomers();});

document.getElementById('lead-search').addEventListener('input',function(event){leadQuery=event.target.value;renderCustomers();});

document.getElementById('customer-new').addEventListener('click',function(){customerDraftPhoto=null;customerEditorMode='new';renderCustomerEditor({name:'',phone:'',shop:'',address:'',location:null,hasPhoto:false},'');});
var customerAreaBtn=document.getElementById('customer-area');
if(customerAreaBtn)customerAreaBtn.addEventListener('click',function(){areaPanelOpen=!areaPanelOpen;renderCustomers();});
var statsBtn=document.getElementById('stats-btn');
if(statsBtn)statsBtn.addEventListener('click',openStatsSheet);
/* Leaving العملاء starts clean: a selection he forgot about must never come
   back with a حذف button under it (Dec 25, 2026). */
if (window.MutationObserver) {
    new MutationObserver(function () {
        var name = document.body.getAttribute('data-screen');
        if (name === 'customers' || !selectionMode) return;
        selectionMode = false;
        selectedPhones = {};
        var host = document.getElementById('selection-bar');
        if (host) host.hidden = true;
        document.body.classList.remove('sg-selecting');
        var chip = document.getElementById('customer-select');
        if (chip) chip.setAttribute('aria-pressed', 'false');
        var screen = document.getElementById('screen-customers');
        if (screen) { screen.classList.remove('is-selecting'); renderCustomers(); }
    }).observe(document.body, { attributes: true, attributeFilter: ['data-screen'] });
}

var customerSelectBtn=document.getElementById('customer-select');
if(customerSelectBtn)customerSelectBtn.addEventListener('click',function(){selectionMode=!selectionMode;selectedPhones={};renderCustomers();});
var customerFieldsBtn=document.getElementById('customer-fields-btn');
if(customerFieldsBtn)customerFieldsBtn.addEventListener('click',function(){openFieldsScreen();});

document.getElementById('customer-photo-large').addEventListener('click',function(){this.hidden=true;});

document.getElementById('customer-search').addEventListener('input', function (event) { customerQuery = event.target.value; renderCustomers(); });

document.getElementById('log-date').addEventListener('input', function (event) {
        var input = event.target;
        var dmy = dmyFromIso(input.value);
        logFilter.mode = 'day';
        logFilter.date = dmy || reportToday();
        renderLog();
    });

document.getElementById('note-add').addEventListener('click', addNote);

var restoreFileInput = document.getElementById('restore-file');
if (restoreFileInput) restoreFileInput.addEventListener('change', function (event) {
        var input = event.target;
        readRestoreFile(input.files && input.files[0]);
        input.value = '';
    });


/* ---- النواقص ----
   Two lists he fills from the phone, one line per missing item, and one
   message he copies or opens in WhatsApp. Nothing is sent by the page,
   nothing leaves the device, and the list rides in the backup under its own
   key. A whole message can be pasted and read on the phone: no API, no cost. */

var SHORTAGES_KEY = 'sendgo-shortages.v1';
var SHORTAGE_GROUPS = [
        { key: 'app', title: 'ناقص في التطبيق', heading: 'نواقص داخل التطبيق' },
        { key: 'ours', title: 'مطلوب مننا / ناقص عندنا', heading: 'نواقص مطلوبة مننا' }
    ];
var SHORTAGE_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
var SHORTAGE_SHEETS = ['sh-msg-sheet', 'sh-paste-sheet', 'sh-prev-sheet'];
var shortageEditing = '';
var shortageDraft = null;
var shortagePreview = null;

function shortageToday() {
        var now = new Date();
        return now.getFullYear() + '-' + S.pad2(now.getMonth() + 1) + '-' + S.pad2(now.getDate());
    }

function shortageGroupTitle(key) {
        var title = '';
        SHORTAGE_GROUPS.forEach(function (group) { if (group.key === key) title = group.title; });
        return title;
    }

function shortageState() {
        var stored = S.store.get(SHORTAGES_KEY, null);
        var out = { date: '', app: [], ours: [] };
        if (stored && typeof stored === 'object') {
            out.date = typeof stored.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(stored.date) ? stored.date : '';
            SHORTAGE_GROUPS.forEach(function (group) {
                var list = Array.isArray(stored[group.key]) ? stored[group.key] : [];
                out[group.key] = list.filter(function (row) {
                    return row && typeof row.id === 'string' && typeof row.text === 'string' && row.text.trim() !== '';
                }).map(function (row) { return { id: row.id, text: row.text }; });
            });
        }
        if (!out.date) out.date = shortageToday();
        return out;
    }

function saveShortages(next) { S.store.set(SHORTAGES_KEY, next); }

function shortageNewId() { return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }

function arabicNumerals(value) {
        return String(value);
    }

function shortageCountWord(n) {
        if (n === 2) return 'صنفين';
        if (n >= 3 && n <= 10) return 'أصناف';
        return 'صنف';
    }

function shortageDateLine(iso) {
        var parts = String(iso || '').split('-');
        var year = Number(parts[0]), month = Number(parts[1]), day = Number(parts[2]);
        if (!year || !month || !day || month < 1 || month > 12) return '';
        return arabicNumerals(day) + ' ' + SHORTAGE_MONTHS[month - 1] + ' ' + arabicNumerals(year);
    }

/* The shape he sends himself: a title, the date, then أولاً and ثانياً with
   the count of each list, then the total. */
function shortageMessage(state) {
        var lines = ['تقرير النواقص', shortageDateLine(state.date), ''];
        var sections = [];
        var total = 0;
        SHORTAGE_GROUPS.forEach(function (group) {
            if (!state[group.key].length) return;
            total += state[group.key].length;
            sections.push({ group: group, items: state[group.key] });
        });
        sections.forEach(function (section, index) {
            var count = section.items.length;
            lines.push((index === 0 ? 'أولاً' : 'ثانياً') + ': ' + section.group.heading + ' (' + arabicNumerals(count) + ' ' + shortageCountWord(count) + ')');
            section.items.forEach(function (item, at) {
                lines.push(arabicNumerals(at + 1) + '. ' + item.text);
            });
            lines.push('');
        });
        lines.push('الإجمالي: ' + arabicNumerals(total) + ' ' + shortageCountWord(total));
        return lines.join('\n');
    }

function shortageKey(text) {
        return westernDigits(String(text || ''))
            .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
            .replace(/\s+/g, ' ').trim().toLowerCase();
    }

function shortageRow(group, item, index) {
        var row = S.el('div', { class: 'sh-row', 'data-sh-id': item.id });
        var handle = S.el('button', { type: 'button', class: 'handle', text: '⠿', 'aria-label': 'اسحب عشان ترتّب ' + item.text });
        row.appendChild(handle);
        row.appendChild(S.el('span', { class: 'sh-n', text: String(index + 1) }));
        var label = S.el('span', { class: 'sh-text', text: item.text, role: 'button', tabindex: '0' });
        label.addEventListener('click', function () { shortageEditing = item.id; renderShortages(); });
        row.appendChild(label);
        var flip = S.el('button', { type: 'button', class: 'sh-flip', text: '⇄', 'aria-label': 'انقل ' + item.text + ' للمجموعة التانية' });
        flip.addEventListener('click', function (ev) { ev.stopPropagation(); moveShortageItem(group.key, item); });
        row.appendChild(flip);
        var pen = S.el('button', { type: 'button', class: 'mini', text: '✎', 'aria-label': 'تعديل ' + item.text });
        pen.addEventListener('click', function (ev) { ev.stopPropagation(); shortageEditing = item.id; renderShortages(); });
        row.appendChild(pen);
        var del = S.el('button', { type: 'button', class: 'sh-del', text: 'حذف', 'aria-label': 'حذف ' + item.text });
        del.addEventListener('click', function (ev) { ev.stopPropagation(); removeShortageItem(group.key, item); });
        row.appendChild(del);
        shortageDrag(handle, row, group.key);
        return row;
    }

function shortageEditRow(group, item, index) {
        var row = S.el('div', { class: 'sh-edit', 'data-sh-edit': item.id });
        var head = S.el('div', { class: 'sh-edithead' });
        head.appendChild(S.el('span', { class: 'sh-n', text: String(index + 1) }));
        head.appendChild(S.el('span', { class: 'sh-edittitle', text: 'تعديل الصنف' }));
        row.appendChild(head);
        var box = S.el('textarea', { class: 'sh-editbox', dir: 'auto', rows: '1', 'aria-label': 'تعديل ' + item.text });
        box.value = shortageDraft && shortageDraft.id === item.id ? shortageDraft.text : item.text;
        row.appendChild(box);
        function grow() {
            try {
                box.style.height = 'auto';
                box.style.height = Math.min(box.scrollHeight, 140) + 'px';
            } catch (error) {}
        }
        box.addEventListener('input', function () {
            shortageDraft = { id: item.id, text: box.value };
            grow();
        });
        var actions = S.el('div', { class: 'sh-editbtns' });
        var save = S.el('button', { type: 'button', class: 'btn primary', text: 'حفظ' });
        var cancel = S.el('button', { type: 'button', class: 'btn', text: 'إلغاء' });
        var flip = S.el('button', { type: 'button', class: 'btn sh-editflip', text: 'انقل للتانية ⇄' });
        function stop() {
            shortageEditing = '';
            shortageDraft = null;
            try { box.blur(); } catch (error) {}
        }
        function commit() {
            var text = String(box.value || '').replace(/\s+/g, ' ').trim();
            if (!text) {
                S.toast('الصنف مش فاضي. اكتب حاجة أو دوس إلغاء.');
                try { box.focus(); } catch (error) {}
                return;
            }
            var state = shortageState();
            state[group.key] = state[group.key].map(function (row2) { return row2.id === item.id ? { id: item.id, text: text } : row2; });
            saveShortages(state);
            stop();
            renderShortages();
            S.toast('اتحفظ التعديل.');
        }
        function drop() {
            stop();
            renderShortages();
        }
        save.addEventListener('click', commit);
        cancel.addEventListener('click', drop);
        flip.addEventListener('click', function () { stop(); moveShortageItem(group.key, item); });
        box.addEventListener('keydown', function (ev) {
            if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); commit(); return; }
            if (ev.key === 'Escape' || ev.key === 'Esc') { ev.preventDefault(); drop(); }
        });
        row.appendChild(actions);
        actions.appendChild(save);
        actions.appendChild(cancel);
        actions.appendChild(flip);
        function place() {
            try { box.scrollIntoView({ block: 'center' }); } catch (error) {}
        }
        setTimeout(function () {
            grow();
            try {
                box.focus();
                box.setSelectionRange(box.value.length, box.value.length);
            } catch (error) {}
            place();
        }, 60);
        setTimeout(function () { grow(); place(); }, 380);
        return row;
    }

function renderShortages() {
        var state = shortageState();
        var total = 0;
        SHORTAGE_GROUPS.forEach(function (group) {
            var list = state[group.key];
            total += list.length;
            var host = document.getElementById('sh-rows-' + group.key);
            var count = document.getElementById('sh-count-' + group.key);
            if (count) count.textContent = arabicCount(list.length);
            if (!host) return;
            host.textContent = '';
            if (!list.length) {
                host.appendChild(S.el('p', { class: 'sh-empty', text: 'لسه مفيش حاجة.' }));
                return;
            }
            list.forEach(function (item, index) {
                host.appendChild(shortageEditing === item.id ? shortageEditRow(group, item, index) : shortageRow(group, item, index));
            });
        });
        var make = document.getElementById('sh-make');
        if (make) {
            make.disabled = !total;
            make.textContent = total ? 'جهّز الرسالة · ' + arabicCount(total) + ' ' + shortageCountWord(total) : 'جهّز الرسالة';
        }
        var totalChip = document.getElementById('sh-total');
        if (totalChip) totalChip.textContent = arabicCount(total);
        var clear = document.getElementById('sh-clear');
        if (clear) clear.hidden = !total;
    }

function addShortageItem(groupKey, raw) {
        var text = String(raw || '').replace(/\s+/g, ' ').trim();
        if (!text) return false;
        var state = shortageState();
        var key = shortageKey(text);
        var same = state[groupKey].some(function (row) { return shortageKey(row.text) === key; });
        if (same) { S.toast('«' + text + '» موجود في القايمة.'); return false; }
        var newId = shortageNewId();
        state[groupKey].push({ id: newId, text: text });
        saveShortages(state);
        /* Adding an item is a small edit, not a jump: he keeps his place, and the
           new row is only pulled into view when it landed off screen. */
        var keepY = window.pageYOffset || document.documentElement.scrollTop || 0;
        renderShortages();
        try { window.scrollTo(0, keepY); } catch (error) {}
        var added = document.querySelector('[data-sh-id="' + newId + '"]');
        if (added) {
            var box = added.getBoundingClientRect();
            var bar = document.querySelector('.sh-bar');
            var limit = bar ? Math.min(window.innerHeight, bar.getBoundingClientRect().top) : window.innerHeight;
            var offScreen = box.top < 0 || box.bottom > limit;
            /* Only a short nudge is a help; dragging him a screen or more away from
               where he is typing is the jump he complained about. Far rows are
               confirmed by the count chips instead. */
            if (offScreen && box.top > 0 && box.top < keepY + window.innerHeight) {
                try { added.scrollIntoView({ block: 'nearest' }); } catch (error2) {}
            }
        }
        return true;
    }

function moveShortageItem(fromKey, item) {
        var toKey = fromKey === 'app' ? 'ours' : 'app';
        var state = shortageState();
        state[fromKey] = state[fromKey].filter(function (row) { return row.id !== item.id; });
        state[toKey].push({ id: item.id, text: item.text });
        saveShortages(state);
        shortageEditing = '';
        renderShortages();
        S.toast('اتنقل: ' + shortageGroupTitle(toKey));
    }

function removeShortageItem(groupKey, item) {
        var state = shortageState();
        var at = -1;
        state[groupKey].forEach(function (row, index) { if (row.id === item.id) at = index; });
        if (at < 0) return;
        state[groupKey] = state[groupKey].filter(function (row) { return row.id !== item.id; });
        saveShortages(state);
        shortageEditing = '';
        renderShortages();
        S.toast('اتشال: ' + item.text, 'رجّعه', function () {
            var back = shortageState();
            back[groupKey].splice(Math.min(at, back[groupKey].length), 0, item);
            saveShortages(back);
            renderShortages();
        });
    }

function clearShortages() {
        var state = shortageState();
        var count = state.app.length + state.ours.length;
        if (!count) return;
        S.confirmDestructive('تفضّي القايمة كلها؟\n\n' + arabicCount(count) + ' ' + shortageCountWord(count) + ' هيتشالوا من القايمتين.', function () {
            var current = shortageState();
            var before = { app: current.app.slice(), ours: current.ours.slice() };
            current.app = [];
            current.ours = [];
            saveShortages(current);
            shortageEditing = '';
            renderShortages();
            S.toast('اتفضّت القايمة.', 'رجّعها', function () {
                var back = shortageState();
                back.app = before.app;
                back.ours = before.ours;
                saveShortages(back);
                renderShortages();
            });
        });
    }

function shortageDrag(handle, row, groupKey) {
        handle.addEventListener('pointerdown', function (ev) {
            ev.preventDefault();
            var list = row.parentElement;
            var startY = ev.clientY;
            var live = false;
            try { handle.setPointerCapture(ev.pointerId); } catch (error) {}
            function move(event) {
                if (!live) {
                    if (Math.abs(event.clientY - startY) < 8) return;
                    live = true;
                    row.classList.add('dragging');
                }
                var y = event.clientY;
                var kids = [].slice.call(list.children);
                for (var i = 0; i < kids.length; i++) {
                    var target = kids[i];
                    if (target === row || !target.getAttribute('data-sh-id')) continue;
                    var box = target.getBoundingClientRect();
                    if (y >= box.top && y <= box.bottom) {
                        list.insertBefore(row, y > box.top + box.height / 2 ? target.nextSibling : target);
                        break;
                    }
                }
            }
            function up() {
                handle.removeEventListener('pointermove', move);
                handle.removeEventListener('pointerup', up);
                handle.removeEventListener('pointercancel', up);
                row.classList.remove('dragging');
                if (!live) return;
                var order = [].slice.call(list.children).map(function (node) { return node.getAttribute('data-sh-id'); });
                var state = shortageState();
                var current = state[groupKey];
                var next = [];
                order.forEach(function (id) {
                    if (!id) return;
                    current.forEach(function (item) { if (item.id === id) next.push(item); });
                });
                current.forEach(function (item) {
                    if (!next.some(function (row2) { return row2.id === item.id; })) next.push(item);
                });
                state[groupKey] = next;
                saveShortages(state);
                renderShortages();
            }
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', up);
            handle.addEventListener('pointercancel', up);
        });
    }

/* ---- reading a pasted message ----
   Everything happens on the phone: the lines are split, the heading lines
   say which list, and numbering, bullets, the title, the date and the total
   are dropped. Nothing is added until he confirms the preview. */

function shortageHeading(line) {
        var text = westernDigits(line).replace(/[:：]\s*$/, '').trim();
        if (/داخل\s*التطبيق|في\s*التطبيق/.test(text)) return 'app';
        if (/مطلوب(ة)?\s*مننا|ناقص(ة)?\s*عندنا/.test(text)) return 'ours';
        if (/^(ال)?(موجود|متوفر|متاح|عندنا)$/.test(text)) return 'ours';
        if (/^(أولاً|اولاً|أولا|أولًا)/.test(text)) return 'app';
        if (/^(ثانياً|ثانيا|ثانيًا)/.test(text)) return 'ours';
        return '';
    }

function shortageNoise(line) {
        var text = westernDigits(line).replace(/[:：]\s*$/, '').trim();
        if (/^تقرير(\s|$)/.test(text)) return true;
        if (/^(نواقص|النواقص|قايمة النواقص)$/.test(text)) return true;
        if (/^(الإجمالي|الاجمالي|إجمالي|اجمالي|المجموع)/.test(text)) return true;
        if (/^[0-9]{1,4}[\/\-][0-9]{1,2}[\/\-][0-9]{1,4}$/.test(text)) return true;
        if (/^[0-9]{1,2}\s+(يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)\s+[0-9]{4}$/.test(text)) return true;
        return false;
    }

function shortageCleanLine(line) {
        var text = String(line).trim();
        text = text.replace(/^[>*•·–—]+\s*/, '');
        text = text.replace(/^[\(\[]?\s*[0-9٠-٩]{1,3}\s*[\)\].:\-–—]\s*/, '');
        text = text.replace(/^[\)\]]\s*/, '');
        text = text.replace(/^[\-–—]\s*/, '');
        return text.replace(/\s+/g, ' ').trim();
    }

var SHORTAGE_PROSE = /(مش مفهوم|مش فاهم|مش عارف|معرفش|مش واضح|غير مفهوم|غير واضح|مش معروف|غلط|خطأ|خطا|تجربة|تجربه|تست|test|unknown|سطر|السطر)/;
var SHORTAGE_UNITS = ['مل', 'ملي', 'لتر', 'كجم', 'كيلو', 'كيلوجرام', 'جرام', 'جرامات', 'جم', 'علبة', 'علبه', 'علب', 'كيس', 'أكياس', 'اكياس', 'شيكارة', 'شكارة', 'شكاره', 'عبوة', 'عبوه', 'عبوات', 'زجاجة', 'زجاجه', 'برطمان', 'كرتونة', 'كرتونه', 'باكو', 'قطعة', 'قطعه', 'رغيف', 'كوب', 'متر', 'سم'];

function shortageHasUnit(line) {
        var tokens = westernDigits(String(line)).split(/[\s،,.\-–—\/\\(\\)]+/);
        for (var i = 0; i < tokens.length; i += 1) {
            var word = tokens[i].replace(/[0-9]/g, '').trim();
            if (word && SHORTAGE_UNITS.indexOf(word) >= 0) return true;
        }
        return false;
    }

function shortageIsKnownProduct(line) {
        var key = shortageKey(line);
        return priceItems().some(function (item) {
            var pk = shortageKey(item.name);
            return !!pk && (pk === key || key.indexOf(pk) === 0);
        });
    }

/* A line only counts as an item when it looks like one: it has letters, it is
   not a sentence, and when it carries a number the number comes with a unit
   or the name is already in his price list. Anything else is counted as
   «سطر مش مفهوم» and never added. */
function shortageLineIsItem(line) {
        var text = String(line || '').trim();
        if (!/[\u0621-\u064Aa-zA-Z]/.test(text)) return false;
        if (SHORTAGE_PROSE.test(text)) return false;
        if (!/[0-9\u0660-\u0669]/.test(text)) return true;
        if (shortageHasUnit(text)) return true;
        return shortageIsKnownProduct(text);
    }

function shortageParse(text, state) {
        var out = { app: [], ours: [], skipped: 0, unknown: 0, unknownLines: [] };
        var current = 'app';
        var muted = false;
        var seen = {};
        function markUnknown(text) {
            out.unknown += 1;
            var clean = shortageCleanLine(text);
            if (clean) out.unknownLines.push({ group: current, text: clean });
        }
        String(text || '').split(/\r?\n/).forEach(function (raw) {
            var line = String(raw).replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim();
            if (!line) return;
            var heading = shortageHeading(line);
            if (heading) { current = heading; muted = false; return; }
            if (shortageNoise(line)) return;
            if (/[:：]\s*$/.test(line) && !/[0-9]/.test(line)) { markUnknown(line); muted = true; return; }
            if (/^(ملاحظات|ملاحظه|ملحوظة|نوت|نوتة|تنبيه|شكرا|شكراً|وشكرا|وشكراً|الخ|آخر تحديث|اخر تحديث)(\s|$)/.test(line)) { markUnknown(line); muted = true; return; }
            if (muted) { markUnknown(line); return; }
            var item = shortageCleanLine(line);
            if (!item) return;
            if (!shortageLineIsItem(item)) { markUnknown(item); return; }
            var key = shortageKey(item);
            var exists = state[current].some(function (row) { return shortageKey(row.text) === key; });
            if (exists || seen[current + '|' + key]) { out.skipped += 1; return; }
            seen[current + '|' + key] = true;
            out[current].push(item);
        });
        return out;
    }

function shortageSheet(id) { return document.getElementById(id); }

function shortageAnySheetOpen() {
        return SHORTAGE_SHEETS.some(function (id) {
            var node = shortageSheet(id);
            return !!node && !node.hidden;
        });
    }

function openShortageSheet(id) {
        var sheet = shortageSheet(id);
        if (!sheet) return;
        sheet.hidden = false;
        document.documentElement.style.overflow = 'hidden';
    }

function closeShortageSheet(id) {
        var sheet = shortageSheet(id);
        if (sheet) sheet.hidden = true;
        if (!shortageAnySheetOpen()) document.documentElement.style.overflow = '';
    }

function buildShortageSheets() {
        if (document.getElementById('sh-msg-sheet')) return;
        var host = document.querySelector('main.page') || document.body;

        var msg = S.el('div', { class: 'sheet', id: 'sh-msg-sheet', hidden: 'hidden' });
        var msgBody = S.el('div', { class: 'sheet-body' });
        var msgHead = S.el('div', { class: 'sheet-head' });
        msgHead.appendChild(S.el('h2', { text: 'الرسالة' }));
        var msgX = S.el('button', { type: 'button', class: 'sheet-x', text: '✕', 'aria-label': 'قفل' });
        msgX.addEventListener('click', function () { closeShortageSheet('sh-msg-sheet'); });
        msgHead.appendChild(msgX);
        msgBody.appendChild(msgHead);
        msgBody.appendChild(S.el('p', { class: 'sheet-lead', text: 'دي الرسالة زي ما هتتبعت بالظبط. الصفحة مش بتبعت حاجة لوحدها.' }));
        var dateField = S.el('label', { class: 'settings-field' });
        dateField.appendChild(S.el('span', { class: 'field-label', text: 'التاريخ' }));
        var dateInput = S.el('input', { type: 'date', id: 'sh-date' });
        dateInput.addEventListener('change', function () {
            var state = shortageState();
            if (/^\d{4}-\d{2}-\d{2}$/.test(dateInput.value)) {
                state.date = dateInput.value;
                saveShortages(state);
            }
            var text = document.getElementById('sh-msg-text');
            if (text) text.textContent = shortageMessage(shortageState());
        });
        dateField.appendChild(dateInput);
        msgBody.appendChild(dateField);
        var pre = S.el('pre', { class: 'sh-msg', id: 'sh-msg-text' });
        msgBody.appendChild(pre);
        var msgActions = S.el('div', { class: 'cust-actions' });
        var copy = S.el('button', { type: 'button', class: 'btn primary', id: 'sh-copy', text: 'انسخ الرسالة' });
        copy.addEventListener('click', copyShortageMessage);
        var wa = S.el('button', { type: 'button', class: 'btn', id: 'sh-wa', text: 'ابعتها على واتساب' });
        wa.addEventListener('click', openShortageWhatsApp);
        msgActions.appendChild(copy);
        msgActions.appendChild(wa);
        msgBody.appendChild(msgActions);
        msg.appendChild(msgBody);
        host.appendChild(msg);

        var paste = S.el('div', { class: 'sheet', id: 'sh-paste-sheet', hidden: 'hidden' });
        var pasteBody = S.el('div', { class: 'sheet-body' });
        var pasteHead = S.el('div', { class: 'sheet-head' });
        pasteHead.appendChild(S.el('h2', { text: 'الصق الرسالة' }));
        var pasteX = S.el('button', { type: 'button', class: 'sheet-x', text: '✕', 'aria-label': 'قفل' });
        pasteX.addEventListener('click', function () { closeShortageSheet('sh-paste-sheet'); });
        pasteHead.appendChild(pasteX);
        pasteBody.appendChild(pasteHead);
        pasteBody.appendChild(S.el('p', { class: 'sheet-lead', text: 'الصق رسالة النواقص زي ما هي، والصفحة تقراها وتطلع الأصناف وتحطها في مكانها. العنوان والتاريخ والإجمالي بيتشالوا لوحدهم، وكل حاجة على الجهاز.' }));
        pasteBody.appendChild(S.el('textarea', { class: 'sh-pastebox', id: 'sh-paste-text', dir: 'auto', placeholder: 'الصق الرسالة هنا' }));
        var pasteActions = S.el('div', { class: 'cust-actions' });
        var read = S.el('button', { type: 'button', class: 'btn primary', id: 'sh-paste-read', text: 'اقرا الرسالة' });
        read.addEventListener('click', readShortagePaste);
        var pasteBack = S.el('button', { type: 'button', class: 'btn', text: 'رجوع' });
        pasteBack.addEventListener('click', function () { closeShortageSheet('sh-paste-sheet'); });
        pasteActions.appendChild(read);
        pasteActions.appendChild(pasteBack);
        pasteBody.appendChild(pasteActions);
        paste.appendChild(pasteBody);
        host.appendChild(paste);

        var prev = S.el('div', { class: 'sheet', id: 'sh-prev-sheet', hidden: 'hidden' });
        var prevBody = S.el('div', { class: 'sheet-body' });
        var prevHead = S.el('div', { class: 'sheet-head' });
        prevHead.appendChild(S.el('h2', { id: 'sh-prev-title', text: 'الرسالة' }));
        var prevX = S.el('button', { type: 'button', class: 'sheet-x', text: '✕', 'aria-label': 'قفل' });
        prevX.addEventListener('click', function () { closeShortageSheet('sh-prev-sheet'); });
        prevHead.appendChild(prevX);
        prevBody.appendChild(prevHead);
        prevBody.appendChild(S.el('div', { class: 'sh-chips', id: 'sh-prev-chips' }));
        prevBody.appendChild(S.el('p', { class: 'sheet-lead', text: 'راجعهم قبل ما يتضافوا. دوس ✕ على أي صنف عشان تشيله.' }));
        prevBody.appendChild(S.el('p', { class: 'sheet-lead', id: 'sh-prev-skipped' }));
        var prevUnknown = S.el('button', { type: 'button', class: 'btn', id: 'sh-prev-unknown-add', hidden: 'hidden', style: 'align-self:flex-start;min-height:36px;padding:4px 12px;font-size:13px;border-color:rgb(201 130 27 / 0.45);background:rgb(201 130 27 / 0.08);color:#7a4e06' });
        prevUnknown.addEventListener('click', addShortageUnknown);
        prevBody.appendChild(prevUnknown);
        prevBody.appendChild(S.el('div', { id: 'sh-prev-body', style: 'display:flex;flex-direction:column;gap:10px' }));
        var prevActions = S.el('div', { class: 'cust-actions' });
        var prevAdd = S.el('button', { type: 'button', class: 'btn primary', id: 'sh-prev-add', text: 'ضيف' });
        prevAdd.addEventListener('click', addShortagePreview);
        var prevBack = S.el('button', { type: 'button', class: 'btn', id: 'sh-prev-back', text: 'رجوع' });
        prevBack.addEventListener('click', function () {
            closeShortageSheet('sh-prev-sheet');
            openShortageSheet('sh-paste-sheet');
        });
        prevActions.appendChild(prevAdd);
        prevActions.appendChild(prevBack);
        prevBody.appendChild(prevActions);
        prev.appendChild(prevBody);
        host.appendChild(prev);
    }

function readShortagePaste() {
        var box = document.getElementById('sh-paste-text');
        var text = box ? box.value : '';
        if (!String(text).trim()) { S.toast('الصق الرسالة الأول.'); return; }
        var parsed = shortageParse(text, shortageState());
        if (!parsed.app.length && !parsed.ours.length && !parsed.skipped && !parsed.unknown) {
            S.toast('مفيش أصناف في الرسالة. جرّب تلصقها زي ما هي بالأرقام.');
            return;
        }
        shortagePreview = parsed;
        renderShortagePreview();
        closeShortageSheet('sh-paste-sheet');
        openShortageSheet('sh-prev-sheet');
    }

function renderShortagePreview() {
        var prev = shortagePreview;
        if (!prev) return;
        var total = prev.app.length + prev.ours.length;
        var title = document.getElementById('sh-prev-title');
        if (title) title.textContent = 'لقيت ' + arabicCount(total) + ' صنف';
        var chips = document.getElementById('sh-prev-chips');
        if (chips) {
            chips.textContent = '';
            chips.appendChild(S.el('span', { class: 'sh-chip', text: 'ناقص في التطبيق ' + arabicCount(prev.app.length) }));
            chips.appendChild(S.el('span', { class: 'sh-chip', text: 'مطلوب مننا ' + arabicCount(prev.ours.length) }));
        }
        var skipped = document.getElementById('sh-prev-skipped');
        if (skipped) {
            var bits = [];
            if (prev.skipped) bits.push('اتخطى ' + arabicCount(prev.skipped) + ' صنف موجودين قبل كده.');
            if (prev.unknown) bits.push(arabicCount(prev.unknown) + ' سطر مش مفهوم.');
            skipped.hidden = !bits.length;
            skipped.textContent = bits.join(' ');
        }
        var unkAdd = document.getElementById('sh-prev-unknown-add');
        if (unkAdd) {
            var unkCount = (prev.unknownLines || []).length;
            unkAdd.hidden = !unkCount;
            unkAdd.textContent = unkCount ? 'ضيف الكل (' + arabicCount(total + unkCount) + ')' : '';
        }
        var body = document.getElementById('sh-prev-body');
        if (body) {
            body.textContent = '';
            if (!total) body.appendChild(S.el('p', { class: 'sh-empty', text: 'مفيش حاجة جديدة. كله موجود في القايمة قبل كده.' }));
            [['app', 'ناقص في التطبيق'], ['ours', 'مطلوب مننا / ناقص عندنا']].forEach(function (pair) {
                var list = prev[pair[0]];
                if (!list.length) return;
                var card = S.el('div', { class: 'sh-prevcard' });
                var head = S.el('div', { class: 'sh-prevhead' });
                head.appendChild(S.el('span', { text: pair[1] }));
                head.appendChild(S.el('span', { text: arabicCount(list.length) }));
                card.appendChild(head);
                list.forEach(function (text, index) {
                    var row = S.el('div', { class: 'sh-prevrow' });
                    row.appendChild(S.el('span', { class: 'sh-n', text: String(index + 1) }));
                    row.appendChild(S.el('span', { class: 't', text: text }));
                    var flip = S.el('button', { type: 'button', class: 'x sh-prevflip', text: '⇄', 'aria-label': 'انقل ' + text + ' للمجموعة التانية' });
                    flip.addEventListener('click', function () {
                        var other = pair[0] === 'app' ? 'ours' : 'app';
                        prev[pair[0]].splice(index, 1);
                        prev[other].push(text);
                        renderShortagePreview();
                    });
                    row.appendChild(flip);
                    var drop = S.el('button', { type: 'button', class: 'x', text: '✕', 'aria-label': 'شيل ' + text });
                    drop.addEventListener('click', function () {
                        prev[pair[0]].splice(index, 1);
                        renderShortagePreview();
                    });
                    row.appendChild(drop);
                    card.appendChild(row);
                });
                body.appendChild(card);
            });
        }
        var add = document.getElementById('sh-prev-add');
        if (add) {
            add.disabled = !total;
            add.textContent = total ? 'ضيف ' + arabicCount(total) + ' صنف' : 'ضيف';
        }
    }

function addShortagePreview() {
        var prev = shortagePreview;
        if (!prev) return;
        var state = shortageState();
        var added = 0;
        SHORTAGE_GROUPS.forEach(function (group) {
            prev[group.key].forEach(function (text) {
                var key = shortageKey(text);
                if (state[group.key].some(function (row) { return shortageKey(row.text) === key; })) return;
                state[group.key].push({ id: shortageNewId(), text: text });
                added += 1;
            });
        });
        saveShortages(state);
        shortagePreview = null;
        closeShortageSheet('sh-prev-sheet');
        var box = document.getElementById('sh-paste-text');
        if (box) box.value = '';
        renderShortages();
        S.toast(added ? 'اتضاف ' + arabicCount(added) + ' صنف.' : 'مفيش حاجة جديدة.');
    }

/* «ضيف الكل»: the items the reader recognised plus the lines it could not
   read, each in the section it was pasted under, added in one go. */
function addShortageUnknown() {
        var prev = shortagePreview;
        if (!prev) return;
        var state = shortageState();
        var added = 0;
        function push(groupKey, text) {
            var clean = String(text || '').trim();
            if (!clean) return;
            var key = shortageKey(clean);
            if (state[groupKey].some(function (item) { return shortageKey(item.text) === key; })) return;
            state[groupKey].push({ id: shortageNewId(), text: clean });
            added += 1;
        }
        SHORTAGE_GROUPS.forEach(function (group) {
            (prev[group.key] || []).forEach(function (text) { push(group.key, text); });
        });
        (prev.unknownLines || []).forEach(function (row) { push(row.group, row.text); });
        saveShortages(state);
        shortagePreview = null;
        closeShortageSheet('sh-prev-sheet');
        var box = document.getElementById('sh-paste-text');
        if (box) box.value = '';
        renderShortages();
        S.toast(added ? 'اتضاف ' + arabicCount(added) + ' صنف.' : 'مفيش حاجة جديدة.');
    }

function openShortageMessage() {
        buildShortageSheets();
        var state = shortageState();
        var date = document.getElementById('sh-date');
        if (date) date.value = state.date;
        var text = document.getElementById('sh-msg-text');
        if (text) text.textContent = shortageMessage(state);
        openShortageSheet('sh-msg-sheet');
    }

function shortageMessageNow() {
        var state = shortageState();
        var date = document.getElementById('sh-date');
        if (date && /^\d{4}-\d{2}-\d{2}$/.test(date.value) && date.value !== state.date) {
            state.date = date.value;
            saveShortages(state);
        }
        return shortageMessage(state);
    }

function copyShortageMessage() {
        S.copyText(shortageMessageNow()).then(function () {
            S.toast('اتنسخت الرسالة.');
        }, function () {
            S.toast('مش قادر أنسخ دلوقتي. جرّب تاني.');
        });
    }

function openShortageWhatsApp() {
        var link = document.createElement('a');
        link.href = 'https://wa.me/?text=' + encodeURIComponent(shortageMessageNow());
        link.target = '_blank';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        S.toast('فاتح واتساب بالرسالة.');
    }

function bindShortages() {
        if (bindShortages.done) return;
        bindShortages.done = true;
        SHORTAGE_GROUPS.forEach(function (group) {
            var input = document.getElementById('sh-input-' + group.key);
            var button = document.getElementById('sh-add-' + group.key);
            function commit() {
                if (!input) return;
                var raw = String(input.value || '');
                if (/\r?\n/.test(raw.replace(/\s+$/, ''))) {
                    buildShortageSheets();
                    var box = document.getElementById('sh-paste-text');
                    if (box) { box.value = raw; input.value = ''; readShortagePaste(); }
                    return;
                }
                if (addShortageItem(group.key, input.value)) {
                    input.value = '';
                    /* preventScroll: focusing the box must not move the page. */
                    try { input.focus({ preventScroll: true }); } catch (error) { input.focus(); }
                }
            }
            if (button) button.addEventListener('click', commit);
            if (input) input.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); commit(); } });
            /* A paste is not a typed item: a text field drops the line breaks, so
               the pasted text goes through the same reading and preview as the
               «الصق رسالة» sheet, and anything unrecognised is never added. */
            if (input) input.addEventListener('paste', function (ev) {
                var data = '';
                try { data = (ev.clipboardData || window.clipboardData).getData('text') || ''; } catch (error) { data = ''; }
                if (!data) return;
                if (!/\r?\n/.test(data.trim()) && shortageLineIsItem(shortageCleanLine(data))) return;
                ev.preventDefault();
                buildShortageSheets();
                var box = document.getElementById('sh-paste-text');
                if (box) { box.value = data; input.value = ''; readShortagePaste(); }
            });
        });
        var paste = document.getElementById('sh-paste');
        if (paste) paste.addEventListener('click', function () {
            buildShortageSheets();
            openShortageSheet('sh-paste-sheet');
            setTimeout(function () {
                var box = document.getElementById('sh-paste-text');
                try { if (box) box.focus(); } catch (error) {}
            }, 40);
        });
        var make = document.getElementById('sh-make');
        if (make) make.addEventListener('click', openShortageMessage);
        var clear = document.getElementById('sh-clear');
        if (clear) clear.addEventListener('click', clearShortages);
        buildShortageSheets();
    }

/* ---------- المواعيد: the appointment he takes at the shop door ----------
   The owner says "مقفول النهاردة" and gives him a day. He writes it down on the
   spot — a name, a number, the pin and the date — without adding a customer and
   without adding a lead. Nothing here writes a customer state, a log entry, an
   order or a report number: an appointment is its own record, and it rides in
   the backup because its key starts with sendgo-. */

var APPT_KEY = 'sendgo-appointments.v1';

var APPT_STATE = {
    late: { label: 'متأخر', cls: 'appt-late' },
    today: { label: 'النهاردة', cls: 'appt-today' },
    soon: { label: 'جاي', cls: 'appt-soon' }
};

var APPT_DOW = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];

var PIN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s6.5-6.2 6.5-11A6.5 6.5 0 0 0 5.5 10c0 4.8 6.5 11 6.5 11Z"/><circle cx="12" cy="10" r="2.3"/></svg>';
var BELL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 4 1.5 5.5 1.5 5.5H5s1.5-1.5 1.5-5.5z"/><path d="M10 18.5a2.2 2.2 0 0 0 4 0"/></svg>';
var CHEV_PREV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 5 7 7-7 7"/></svg>';
var CHEV_NEXT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg>';

function apptId() {
    return 'ap' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function apptDateOk(value) {
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(String(value || ''))) return '';
    var parts = String(value).split('-').map(Number);
    var probe = new Date(parts[0], parts[1] - 1, parts[2]);
    if (probe.getFullYear() !== parts[0] || probe.getMonth() !== parts[1] - 1 || probe.getDate() !== parts[2]) return '';
    return String(value);
}

function apptTimeOk(value) {
    return /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(String(value || '')) ? String(value) : '';
}

function apptDateAt(dateKey) {
    var parts = String(dateKey).split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
}

function apptClean(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var date = apptDateOk(raw.date);
    if (!date) return null;
    var loc = raw.location;
    var hasLoc = loc && isFinite(Number(loc.lat)) && isFinite(Number(loc.lng));
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id : apptId(),
        name: typeof raw.name === 'string' ? raw.name.trim() : '',
        phone: S.normalizeDigits(String(raw.phone || '')),
        location: hasLoc ? { lat: Number(loc.lat), lng: Number(loc.lng) } : null,
        date: date,
        time: apptTimeOk(raw.time),
        at: typeof raw.at === 'string' ? raw.at : '',
        editedAt: typeof raw.editedAt === 'string' ? raw.editedAt : ''
    };
}

var appointments = (function () {
    var stored = S.store.get(APPT_KEY, []);
    if (!Array.isArray(stored)) return [];
    return stored.map(apptClean).filter(Boolean);
})();

function saveAppointments() {
    S.store.set(APPT_KEY, appointments);
}

function apptMinutes(appt) {
    var parts = String(appt.time || '').split(':');
    if (parts.length !== 2) return 24 * 60;
    return Number(parts[0]) * 60 + Number(parts[1]);
}

function apptSort(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    return apptMinutes(a) - apptMinutes(b);
}

function sortedAppointments() {
    return appointments.slice().sort(apptSort);
}

function apptTitle(appt) {
    return appt.name || appt.phone || 'موعد من غير اسم';
}

function apptSub(appt) {
    var bits = [];
    if (appt.name && appt.phone) bits.push(appt.phone);
    if (!appt.phone && !appt.location) bits.push('من غير رقم ولا لوكيشن');
    else if (!appt.phone) bits.push('من غير رقم');
    else if (!appt.location) bits.push('من غير لوكيشن');
    return bits.join(' · ');
}

function apptState(appt) {
    var today = S.todayKey();
    if (appt.date < today) return 'late';
    if (appt.date > today) return 'soon';
    if (!appt.time) return 'today';
    var now = new Date();
    return apptMinutes(appt) < now.getHours() * 60 + now.getMinutes() ? 'late' : 'today';
}

function apptTimeText(value) {
    return S.clockLabel(value) || '';
}

function apptLongDay(dateKey) {
    var when = apptDateAt(dateKey);
    var weekday = '';
    try {
        weekday = new Intl.DateTimeFormat('ar-EG', { weekday: 'long' }).format(when);
    } catch (error) { weekday = ''; }
    var label = S.dayLabel(dateKey);
    if (when.getFullYear() !== new Date().getFullYear()) label += ' ' + arabicCount(when.getFullYear());
    return (weekday ? weekday + '، ' : '') + label;
}

function apptShortDate(dateKey) {
    var parts = String(dateKey).split('-');
    var out = arabicCount(parts[2]) + '/' + arabicCount(parts[1]);
    if (Number(parts[0]) !== new Date().getFullYear()) out += '/' + arabicCount(parts[0]);
    return out;
}

function apptReminderText(appt) {
    var parts = String(appt.date).split('-');
    var when = arabicCount(parts[2]) + '/' + arabicCount(parts[1]) + '/' + arabicCount(parts[0]);
    if (appt.time) when += ' ' + apptTimeText(appt.time);
    return 'تذكير: موعد ' + apptTitle(appt) + ' — ' + when;
}

function apptsOn(dateKey) {
    return sortedAppointments().filter(function (appt) { return appt.date === dateKey; });
}

function upcomingAppointments() {
    return sortedAppointments().filter(function (appt) { return apptState(appt) !== 'late'; });
}

function apptDaysInMonth() {
    var seen = {};
    var list = [];
    appointments.forEach(function (appt) {
        var parts = appt.date.split('-').map(Number);
        if (parts[0] !== apptMonth.y || parts[1] - 1 !== apptMonth.m) return;
        if (seen[appt.date]) return;
        seen[appt.date] = true;
        list.push(appt.date);
    });
    return list.sort();
}

function samePhone(a, b) {
    var left = S.normalizeDigits(String(a || ''));
    var right = S.normalizeDigits(String(b || ''));
    if (!left || !right) return false;
    if (left === right) return true;
    return left.length >= 9 && right.length >= 9 && left.slice(-9) === right.slice(-9);
}

function customerAppointments(customer) {
    if (!customer) return [];
    var phones = [customer.phone].concat(customer.previousPhones || []);
    return sortedAppointments().filter(function (appt) {
        if (!appt.phone) return false;
        return phones.some(function (phone) { return samePhone(appt.phone, phone); });
    });
}

/* ---------- the screen ---------- */

var apptView = 'new';
var apptEditing = '';
var apptDraft = null;
var apptMonth = null;
var apptSelected = '';

function apptEnsureMonth() {
    if (!apptMonth) {
        var now = new Date();
        apptMonth = { y: now.getFullYear(), m: now.getMonth() };
    }
    if (!apptSelected) apptSelected = S.todayKey();
}

function apptDraftValue() {
    if (apptDraft) return apptDraft;
    var source = apptEditing ? appointments.filter(function (item) { return item.id === apptEditing; })[0] : null;
    apptDraft = {
        name: source ? source.name : '',
        phone: source ? source.phone : '',
        location: source && source.location ? { lat: source.location.lat, lng: source.location.lng } : null,
        date: source ? source.date : '',
        time: source ? source.time : ''
    };
    return apptDraft;
}

function apptMapsUrl(location) {
    return 'https://maps.google.com/?q=' + encodeURIComponent(location.lat + ',' + location.lng);
}

function apptBadge(appt) {
    var state = APPT_STATE[apptState(appt)];
    return S.el('span', { class: 'pill ' + state.cls, text: state.label });
}

function apptRemindButton(appt) {
    var button = S.el('button', { type: 'button', class: 'ib bell', 'aria-label': 'تذكير', title: 'تذكير' });
    button.innerHTML = BELL_SVG;
    button.addEventListener('click', function (event) {
        event.stopPropagation();
        sendApptReminder(appt.id);
    });
    return button;
}

function apptMapButton(appt) {
    var link = S.el('a', { class: 'ib map', href: apptMapsUrl(appt.location), target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'الخريطة' });
    link.innerHTML = PIN_SVG;
    return link;
}

/* one row in the day list: the hour, the name, the number, then the two
   buttons he reaches for — a reminder line and the pin on the map */
/* the two buttons stay in one column so the name keeps its width on a 320 */
function apptActions(appt) {
    var box = S.el('div', { class: 'acts' });
    box.appendChild(apptRemindButton(appt));
    if (appt.location) box.appendChild(apptMapButton(appt));
    return box;
}

function apptRow(appt) {
    var row = S.el('div', { class: 'appt' });
    row.appendChild(S.el('span', { class: 't' + (appt.time ? '' : ' bare'), text: appt.time ? apptTimeText(appt.time) : 'من غير وقت' }));
    var main = S.el('button', { type: 'button', class: 'm', 'aria-label': 'تعديل موعد ' + apptTitle(appt) });
    main.appendChild(S.el('span', { class: 'n', text: apptTitle(appt) }));
    var meta = S.el('span', { class: 'meta' });
    meta.appendChild(apptBadge(appt));
    var sub = apptSub(appt);
    if (sub) meta.appendChild(S.el('span', { class: 's', text: sub }));
    main.appendChild(meta);
    main.addEventListener('click', function () { editAppointment(appt.id); });
    row.appendChild(main);
    row.appendChild(apptActions(appt));
    return row;
}

/* the same appointment on the customer's card: the date on the chip, the hour
   on the line, and the badge — the customer's own name is already above it */
function apptCardRow(appt) {
    var row = S.el('div', { class: 'appt' });
    row.appendChild(S.el('span', { class: 't', text: apptShortDate(appt.date) }));
    var main = S.el('button', { type: 'button', class: 'm', 'aria-label': 'افتح موعد ' + apptShortDate(appt.date) });
    main.appendChild(S.el('span', { class: 'n', text: appt.time ? apptTimeText(appt.time) : 'من غير وقت' }));
    var meta = S.el('span', { class: 'meta' });
    meta.appendChild(apptBadge(appt));
    if (appt.name) meta.appendChild(S.el('span', { class: 's', text: appt.name }));
    main.appendChild(meta);
    main.addEventListener('click', function () { gotoAppointment(appt.id); });
    row.appendChild(main);
    row.appendChild(apptActions(appt));
    return row;
}

function dueAppointments() {
    var today = S.todayKey();
    return sortedAppointments().filter(function (appt) { return appt.date <= today; })
        .sort(function (a, b) { return a.date === b.date ? apptMinutes(a) - apptMinutes(b) : (a.date < b.date ? -1 : 1); });
}

/* What is waiting on him: today's appointments and the ones that already
   passed and are still sitting there. It reads the list already in memory, so
   it costs nothing on open and blocks nothing. */
function apptDueCard() {
    var due = dueAppointments();
    if (!due.length) return null;
    var card = S.el('section', { class: 'card due-card' });
    var head = S.el('div', { class: 'card-head' });
    head.appendChild(S.el('span', { class: 'card-title', text: 'مستني منك' }));
    head.appendChild(S.el('span', { class: 'count', text: arWord(due.length, 'موعد', 'موعدين', 'مواعيد') }));
    card.appendChild(head);
    var list = S.el('div', { class: 'list' });
    due.slice(0, 4).forEach(function (appt) { list.appendChild(apptCardRow(appt)); });
    card.appendChild(list);
    if (due.length > 4) card.appendChild(S.el('p', { class: 'hintline', text: 'وفيه ' + arWord(due.length - 4, 'موعد كمان', 'موعدين كمان', 'مواعيد كمان') + ' تحت في التقويم.' }));
    return card;
}

function apptSegment() {
    var bar = S.el('div', { class: 'cust-sections appt-seg', role: 'tablist', 'aria-label': 'المواعيد' });
    var fresh = S.el('button', {
        type: 'button', class: 'btn', role: 'tab',
        'aria-selected': apptView === 'new' ? 'true' : 'false', text: apptEditing ? 'تعديل موعد' : 'موعد جديد'
    });
    fresh.addEventListener('click', function () {
        if (apptEditing) { apptEditing = ''; apptDraft = null; }
        apptView = 'new';
        renderAppointments();
    });
    var list = S.el('button', {
        type: 'button', class: 'btn', role: 'tab',
        'aria-selected': apptView === 'list' ? 'true' : 'false'
    });
    list.appendChild(S.el('span', { text: 'المواعيد' }));
    var pill = S.el('span', { class: 'count', text: arabicCount(appointments.length) });
    pill.hidden = !appointments.length;
    list.appendChild(pill);
    list.addEventListener('click', function () {
        apptView = 'list';
        apptEditing = '';
        apptDraft = null;
        renderAppointments();
    });
    bar.appendChild(fresh);
    bar.appendChild(list);
    return bar;
}

function apptField(label, input) {
    var wrap = S.el('div', { class: 'fld' });
    wrap.appendChild(S.el('span', { class: 'fld-l', text: label }));
    wrap.appendChild(input);
    return wrap;
}

function apptFormCard() {
    var draft = apptDraftValue();
    var card = S.el('section', { class: 'card' });
    var head = S.el('div', { class: 'card-head' });
    head.appendChild(S.el('span', { class: 'card-title', text: apptEditing ? 'تعديل الموعد' : 'موعد جديد' }));
    card.appendChild(head);

    var nameInput = S.el('input', { type: 'text', autocomplete: 'off', placeholder: 'اسم صاحب المحل', value: draft.name });
    nameInput.addEventListener('input', function () { draft.name = nameInput.value; });
    card.appendChild(apptField('الاسم', nameInput));

    var phoneInput = S.el('input', { class: 'ltr', type: 'tel', inputmode: 'tel', dir: 'ltr', autocomplete: 'off', placeholder: '01xxxxxxxxx', value: draft.phone });
    phoneInput.addEventListener('input', function () {
        draft.phone = S.onlyDigits(phoneInput.value);
        if (phoneInput.value !== draft.phone) phoneInput.value = draft.phone;
    });
    card.appendChild(apptField('الرقم', phoneInput));

    var locWrap = S.el('div', { class: 'fld' });
    locWrap.appendChild(S.el('span', { class: 'fld-l', text: 'اللوكيشن' }));
    var locRow = S.el('div', { class: 'loc' });
    var status = S.el('span', { class: 'st' });
    var locButton = S.el('button', { type: 'button', class: 'btn' });
    function paintLocation() {
        status.textContent = '';
        var icon = S.el('span', { class: 'pin' });
        icon.innerHTML = PIN_SVG;
        status.appendChild(icon);
        status.appendChild(S.el('span', { text: draft.location ? 'مسجل على الخريطة' : 'الموقع مش متسجل' }));
        locButton.textContent = draft.location ? 'الخريطة' : 'خد اللوكيشن';
    }
    locButton.addEventListener('click', function () {
        if (draft.location) {
            window.open(apptMapsUrl(draft.location), '_blank', 'noopener');
            return;
        }
        if (!navigator.geolocation) { S.toast('الموقع مش متاح على الجهاز ده.'); return; }
        locButton.disabled = true;
        locButton.textContent = 'بجيب اللوكيشن…';
        navigator.geolocation.getCurrentPosition(function (position) {
            draft.location = { lat: position.coords.latitude, lng: position.coords.longitude };
            locButton.disabled = false;
            paintLocation();
            S.toast('اللوكيشن اتسجل.');
        }, function () {
            locButton.disabled = false;
            paintLocation();
            S.toast('ماقدرتش أجيب اللوكيشن. جرّب تاني وانت سامح للموقع.');
        }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
    });
    paintLocation();
    locRow.appendChild(status);
    locRow.appendChild(locButton);
    locWrap.appendChild(locRow);
    card.appendChild(locWrap);

    var whenRow = S.el('div', { class: 'when' });
    var dateInput = S.el('input', { type: 'date', dir: 'ltr', lang: 'ar-EG', value: draft.date });
    var timeInput = S.el('input', { type: 'time', dir: 'ltr', lang: 'ar-EG', value: draft.time });
    whenRow.appendChild(apptField('التاريخ', dateInput));
    whenRow.appendChild(apptField('الوقت', timeInput));
    card.appendChild(apptField('الميعاد', whenRow));

    var save = S.el('button', { type: 'button', class: 'btn primary save', text: apptEditing ? 'حفظ التعديل' : 'حفظ الموعد' });
    function paintSave() { save.disabled = !draft.date; }
    dateInput.addEventListener('input', function () {
        draft.date = apptDateOk(dateInput.value);
        paintSave();
    });
    dateInput.addEventListener('change', function () {
        draft.date = apptDateOk(dateInput.value);
        paintSave();
    });
    timeInput.addEventListener('input', function () { draft.time = apptTimeOk(timeInput.value); });
    timeInput.addEventListener('change', function () { draft.time = apptTimeOk(timeInput.value); });
    paintSave();
    save.addEventListener('click', saveAppointment);
    card.appendChild(save);
    card.appendChild(S.el('p', { class: 'hintline', text: 'التاريخ لوحده يكفي. الاسم والرقم واللوكيشن اختياريين.' }));

    if (apptEditing) {
        var actions = S.el('div', { class: 'cust-actions appt-edit-actions' });
        var remove = S.el('button', { type: 'button', class: 'btn danger-text', text: 'حذف الموعد' });
        remove.addEventListener('click', function () { deleteAppointment(apptEditing); });
        var back = S.el('button', { type: 'button', class: 'btn', text: 'إلغاء' });
        back.addEventListener('click', function () {
            apptEditing = '';
            apptDraft = null;
            apptView = 'list';
            renderAppointments();
        });
        actions.appendChild(remove);
        actions.appendChild(back);
        card.appendChild(actions);
    }
    return card;
}

function apptFootNote() {
    if (!appointments.length) return null;
    var next = upcomingAppointments()[0];
    var text = arWord(appointments.length, 'موعد محفوظ', 'موعدين محفوظين', 'مواعيد محفوظة');
    if (next) text += '. أقربها ' + apptLongDay(next.date) + (next.time ? ' ' + apptTimeText(next.time) : '') + '.';
    else text += '، ومفيش موعد جاي.';
    return S.el('p', { class: 'footnote', text: text });
}

function apptMonthEl() {
    var box = S.el('div', { class: 'cal' });
    var top = S.el('div', { class: 'cal-top' });
    top.appendChild(S.el('span', { class: 'cal-month', text: S.MONTHS[apptMonth.m] + ' ' + arabicCount(apptMonth.y) }));
    var nav = S.el('div', { class: 'cal-nav' });
    var prev = S.el('button', { type: 'button', 'aria-label': 'الشهر اللي فات' });
    prev.innerHTML = CHEV_PREV;
    prev.addEventListener('click', function () { stepMonth(-1); });
    var next = S.el('button', { type: 'button', 'aria-label': 'الشهر الجاي' });
    next.innerHTML = CHEV_NEXT;
    next.addEventListener('click', function () { stepMonth(1); });
    nav.appendChild(prev);
    nav.appendChild(next);
    top.appendChild(nav);
    box.appendChild(top);

    var dow = S.el('div', { class: 'cal-dow' });
    APPT_DOW.forEach(function (letter) { dow.appendChild(S.el('span', { text: letter })); });
    box.appendChild(dow);

    var grid = S.el('div', { class: 'cal-grid' });
    var first = new Date(apptMonth.y, apptMonth.m, 1);
    var lead = (first.getDay() + 1) % 7;
    var days = new Date(apptMonth.y, apptMonth.m + 1, 0).getDate();
    var before = new Date(apptMonth.y, apptMonth.m, 0).getDate();
    var today = S.todayKey();
    var cells = [];
    for (var i = 0; i < lead; i += 1) cells.push({ day: before - lead + 1 + i, out: true });
    for (var d = 1; d <= days; d += 1) cells.push({ day: d, out: false });
    while (cells.length % 7) cells.push({ day: cells.length - lead - days + 1, out: true });

    cells.forEach(function (cell) {
        if (cell.out) {
            grid.appendChild(S.el('span', { class: 'd out', text: arabicCount(cell.day) }));
            return;
        }
        var key = apptMonth.y + '-' + S.pad2(apptMonth.m + 1) + '-' + S.pad2(cell.day);
        var count = apptsOn(key).length;
        var cls = 'd';
        if (count) cls += ' has';
        if (key === today) cls += ' today';
        if (key === apptSelected) cls += ' sel';
        var button = S.el('button', { type: 'button', class: cls, 'aria-label': apptLongDay(key) });
        button.appendChild(S.el('span', { text: arabicCount(cell.day) }));
        if (count) button.appendChild(S.el('span', { class: 'dot' }));
        if (key === apptSelected) button.setAttribute('aria-current', 'date');
        button.addEventListener('click', function () {
            apptSelected = key;
            renderAppointments();
        });
        grid.appendChild(button);
    });
    box.appendChild(grid);
    return box;
}

function apptDayListEl() {
    var box = S.el('div', { class: 'day-list' });
    var head = S.el('div', { class: 'dayhead' });
    head.appendChild(S.el('b', { text: apptLongDay(apptSelected) }));
    var list = apptsOn(apptSelected);
    head.appendChild(S.el('span', { class: 'count', text: list.length ? arWord(list.length, 'موعد', 'موعدين', 'مواعيد') : 'مفيش مواعيد' }));
    box.appendChild(head);
    if (!list.length) {
        box.appendChild(S.el('p', {
            class: 'appt-empty',
            text: appointments.length ? 'مفيش مواعيد في اليوم ده.' : 'مفيش مواعيد محفوظة لسه. سجّل أول موعد من «موعد جديد».'
        }));
        return box;
    }
    var rows = S.el('div', { class: 'list' });
    list.forEach(function (appt) { rows.appendChild(apptRow(appt)); });
    box.appendChild(rows);
    return box;
}

function apptCalendarCard() {
    var card = S.el('section', { class: 'card' });
    var head = S.el('div', { class: 'card-head' });
    head.appendChild(S.el('span', { class: 'card-title', text: 'التقويم' }));
    var days = apptDaysInMonth().length;
    head.appendChild(S.el('span', {
        class: 'count',
        text: days ? arWord(days, 'يوم فيه مواعيد', 'يومين فيهم مواعيد', 'أيام فيها مواعيد') : 'مفيش مواعيد الشهر ده'
    }));
    card.appendChild(head);
    card.appendChild(apptMonthEl());
    card.appendChild(apptDayListEl());
    return card;
}

function renderAppointments() {
    var host = document.getElementById('screen-appointments');
    if (!host) return;
    apptEnsureMonth();
    if (apptEditing && !appointments.some(function (item) { return item.id === apptEditing; })) {
        apptEditing = '';
        apptDraft = null;
        apptView = 'list';
    }
    host.textContent = '';
    var wrap = S.el('div', { class: 'appts' });
    var due = apptDueCard();
    if (due) wrap.appendChild(due);
    wrap.appendChild(apptSegment());
    if (apptView === 'new') {
        wrap.appendChild(apptFormCard());
        var foot = apptFootNote();
        if (foot) wrap.appendChild(foot);
    } else {
        wrap.appendChild(apptCalendarCard());
    }
    host.appendChild(wrap);
}

function stepMonth(direction) {
    var month = apptMonth.m + direction;
    var year = apptMonth.y;
    if (month < 0) { month = 11; year -= 1; }
    if (month > 11) { month = 0; year += 1; }
    apptMonth = { y: year, m: month };
    var parts = S.todayKey().split('-').map(Number);
    apptSelected = (parts[0] === year && parts[1] - 1 === month) ? S.todayKey() : year + '-' + S.pad2(month + 1) + '-01';
    renderAppointments();
}

function editAppointment(id) {
    var found = appointments.filter(function (item) { return item.id === id; })[0];
    if (!found) return;
    apptEditing = id;
    apptDraft = null;
    apptView = 'new';
    apptSelected = found.date;
    var when = apptDateAt(found.date);
    apptMonth = { y: when.getFullYear(), m: when.getMonth() };
    renderAppointments();
}

function gotoAppointment(id) {
    editAppointment(id);
    S.setScreen('appointments');
}

function saveAppointment() {
    var draft = apptDraftValue();
    var date = apptDateOk(draft.date);
    if (!date) return;
    var now = new Date().toISOString();
    var wasEdit = !!apptEditing;
    if (wasEdit) {
        appointments = appointments.map(function (item) {
            if (item.id !== apptEditing) return item;
            return {
                id: item.id,
                name: String(draft.name || '').trim(),
                phone: S.normalizeDigits(draft.phone),
                location: draft.location ? { lat: draft.location.lat, lng: draft.location.lng } : null,
                date: date,
                time: apptTimeOk(draft.time),
                at: item.at || now,
                editedAt: now
            };
        });
    } else {
        appointments.push({
            id: apptId(),
            name: String(draft.name || '').trim(),
            phone: S.normalizeDigits(draft.phone),
            location: draft.location ? { lat: draft.location.lat, lng: draft.location.lng } : null,
            date: date,
            time: apptTimeOk(draft.time),
            at: now,
            editedAt: ''
        });
    }
    saveAppointments();
    apptSelected = date;
    var when = apptDateAt(date);
    apptMonth = { y: when.getFullYear(), m: when.getMonth() };
    apptEditing = '';
    apptDraft = null;
    apptView = 'list';
    renderAppointments();
    S.toast(wasEdit ? 'اتعدل الموعد.' : 'الموعد اتسجل.');
}

function deleteAppointment(id) {
    var appt = appointments.filter(function (item) { return item.id === id; })[0];
    if (!appt) return;
    var when = apptLongDay(appt.date) + (appt.time ? ' الساعة ' + apptTimeText(appt.time) : '');
    S.confirmDestructive('تحذف موعد ' + apptTitle(appt) + ' — ' + when + '؟', function () {
        appointments = appointments.filter(function (item) { return item.id !== id; });
        saveAppointments();
        apptEditing = '';
        apptDraft = null;
        apptView = 'list';
        renderAppointments();
        S.toast('الموعد اتشال.');
    }, 'احذف الموعد');
}

function sendApptReminder(id) {
    var appt = appointments.filter(function (item) { return item.id === id; })[0];
    if (!appt) return;
    S.copyText(apptReminderText(appt)).then(function () {
        S.toast('اتنسخ. الصقه في انستنتك.');
    }, function () {
        S.toast('ماقدرتش أنسخ. جرّب تاني.');
    });
}


/* ---------- الخريطة: عملاء المنطقة بالترتيب من أقرب واحد ----------
   كل حاجة على الجهاز: العملاء من الذاكرة، الترتيب بحساب المسافة، والصور
   بتتجاب من OpenStreetMap (مجاني ومن غير مفتاح). لو مفيش إنترنت، الصور
   بتتشال واللستة بتفضل شغالة بمسافاتها. */
var mapState = { area: '', pos: null, asking: false, road: null, roadKey: '', roadBusy: false, roadOff: {}, here: '', hereKey: '' };

function arDigits(v) {
    return String(v == null ? '' : v);
}

function mapMeters(a, b) {
    if (!a || !b) return null;
    var R = 6371000, rad = Math.PI / 180;
    var dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    var la1 = a.lat * rad, la2 = b.lat * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function mapDistText(m) {
    if (m == null) return '';
    if (m < 950) return arDigits(Math.max(10, Math.round(m / 10) * 10)) + ' م';
    /* بالكيلو من غير فاصلة: «٣ كم و٥٠٠ م» — أوضح من «٣٫٥» اللي الخمسة فيها بتتشبه بالنقطة */
    var km = Math.floor(m / 1000);
    var rest = Math.round((m - km * 1000) / 100) * 100;
    if (rest >= 1000) { km += 1; rest = 0; }
    if (!km) return arDigits(rest) + ' م';
    return arDigits(km) + ' كم' + (rest ? ' و' + arDigits(rest) + ' م' : '');
}

function mapWalkShort(sec) {
    if (sec == null) return '';
    return arDigits(Math.max(1, Math.round(sec / 60))) + ' د';
}

function mapWalkText(sec) {
    if (sec == null) return '';
    if (sec < 60) return 'أقل من دقيقة مشي';
    return arDigits(Math.max(1, Math.round(sec / 60))) + ' دقيقة مشي';
}

/* ---------- الطريق الحقيقي: OSRM العام (مجاني، من غير مفتاح) ---------- */
var MAP_FOOT = 'https://routing.openstreetmap.de/routed-foot';
var MAP_CAR = 'https://router.project-osrm.org';

function mapRoadKey(me, located) {
    if (!me) return '';
    return mapState.area + '|' + me.lat.toFixed(5) + ',' + me.lng.toFixed(5) + '|' +
        located.map(function (r) { return r.phone + '@' + r.loc.lat.toFixed(5) + ',' + r.loc.lng.toFixed(5); }).sort().join(';');
}

function mapRoadFor(me, located) {
    if (!me || !located.length) return null;
    return (mapState.road && mapState.roadKey === mapRoadKey(me, located)) ? mapState.road : null;
}

function mapRoadFailed(me, located) {
    var key = mapRoadKey(me, located);
    return !!key && !!mapState.roadOff[key];
}

function mapFetchJson(url, ms) {
    return new Promise(function (resolve, reject) {
        var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
        var timer = setTimeout(function () {
            if (ctl) { try { ctl.abort(); } catch (e) {} }
            reject(new Error('timeout'));
        }, ms || 9000);
        var opts = { mode: 'cors', cache: 'no-store' };
        if (ctl) opts.signal = ctl.signal;
        fetch(url, opts).then(function (r) {
            if (!r.ok) throw new Error('http ' + r.status);
            return r.json();
        }).then(function (j) { clearTimeout(timer); resolve(j); })
          .catch(function (e) { clearTimeout(timer); reject(e); });
    });
}

function mapCoords(pts) {
    return pts.map(function (p) { return p.lng.toFixed(5) + ',' + p.lat.toFixed(5); }).join(';');
}

/* مسافات الطريق الحقيقي والترتيب: نداء table واحد، بعدها نداء route للخط */
function loadRoad(me, located) {
    if (!me || !located.length) return;
    var key = mapRoadKey(me, located);
    if (mapState.roadKey === key || mapState.roadBusy || mapState.roadOff[key]) return;
    mapState.roadKey = key;
    mapState.roadBusy = true;
    var started = Date.now();
    var base = key.split('|')[0];
    var coords = mapCoords([me].concat(located.map(function (r) { return r.loc; })));
    mapFetchJson(MAP_FOOT + '/table/v1/foot/' + coords + '?annotations=distance,duration', 9000).then(function (j) {
        if (j.code !== 'Ok' || !j.distances || !j.durations) throw new Error('osrm ' + (j.code || ''));
        var left = [], i;
        for (i = 1; i <= located.length; i += 1) left.push(i);
        var cur = 0, order = [];
        while (left.length) {
            var best = -1, bd = Infinity;
            for (var k = 0; k < left.length; k += 1) {
                var row = j.distances[cur] || [];
                var d = row[left[k]];
                if (d != null && d < bd) { bd = d; best = left[k]; }
            }
            if (best < 0) break;
            order.push(best);
            left.splice(left.indexOf(best), 1);
            cur = best;
        }
        var road = { order: order.map(function (idx) { return located[idx - 1].phone; }), distTo: {}, durTo: {}, geometry: null, totalDist: null, totalDur: null, walking: true };
        located.forEach(function (r, idx) {
            road.distTo[r.phone] = (j.distances[0] || [])[idx + 1];
            road.durTo[r.phone] = (j.durations[0] || [])[idx + 1];
        });
        if (mapState.roadKey !== key) { mapState.roadBusy = false; return; }
        mapState.road = road;
        paintMap();
        var wait = Math.max(0, 1100 - (Date.now() - started));
        setTimeout(function () { loadRoadGeometry(key, me, road, located); }, wait);
    }).catch(function () {
        mapState.roadBusy = false;
        if (mapState.roadKey === key) { mapState.roadKey = ''; mapState.road = null; }
        mapState.roadOff[key] = true;
        paintMap();
    });
}

function loadRoadGeometry(key, me, road, located) {
    var ordered = road.order.map(function (phone) {
        for (var i = 0; i < located.length; i += 1) if (located[i].phone === phone) return located[i];
        return null;
    }).filter(function (r) { return !!r; });
    if (!ordered.length) { mapState.roadBusy = false; return; }
    var coords = mapCoords([me].concat(ordered.map(function (r) { return r.loc; })));
    mapFetchJson(MAP_FOOT + '/route/v1/foot/' + coords + '?overview=full&geometries=geojson&steps=false', 9000).then(function (j) {
        mapState.roadBusy = false;
        if (mapState.roadKey !== key) { paintMap(); return; }
        if (j.code !== 'Ok' || !j.routes || !j.routes[0]) throw new Error('osrm');
        var r = j.routes[0];
        road.geometry = (r.geometry && r.geometry.coordinates) || null;
        road.totalDist = r.distance;
        road.totalDur = r.duration;
        paintMap();
    }).catch(function () {
        mapState.roadBusy = false;
        if (mapState.roadKey === key) paintMap();
    });
}

/* اسم الشارع اللي هو واقف فيه — Nominatim العكسي، مرة واحدة */
function loadHere(me) {
    if (!me) return;
    var key = me.lat.toFixed(4) + ',' + me.lng.toFixed(4);
    if (mapState.hereKey === key) return;
    mapState.hereKey = key;
    var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=' + me.lat.toFixed(6) + '&lon=' + me.lng.toFixed(6) + '&accept-language=ar&zoom=18';
    mapFetchJson(url, 8000).then(function (j) {
        var a = (j && j.address) || {};
        var name = a.road || a.pedestrian || a.neighbourhood || a.suburb || a.quarter || j.name || '';
        var town = a.town || a.city || a.village || a.suburb || '';
        if (!name) return;
        mapState.here = (town && town !== name) ? name + '، ' + town : name;
        if (mapState.hereKey === key) paintMap();
    }).catch(function () {});
}

function mapShortDay(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return arDigits(d.getDate()) + '/' + arDigits(d.getMonth() + 1);
}

/* آخر مرة وقف قدام المحل: زيارة أو بيعة */
function mapLastVisit(c) {
    var best = '';
    (c.history || []).forEach(function (item) {
        if (item.kind !== 'visit' && item.kind !== 'sales') return;
        if (!best || new Date(item.at) > new Date(best)) best = item.at;
    });
    return best;
}

function mapRows() {
    return hisCustomers().map(function (c) {
        return {
            c: c, phone: c.phone, name: c.name || c.shop || c.phone, shop: c.shop || '',
            area: c.area || '', loc: c.location || null, last: mapLastVisit(c), dist: null
        };
    });
}

function mapAreaList(rows) {
    var counts = {}, order = [];
    rows.forEach(function (row) {
        var key = row.area || 'من غير منطقة';
        if (!counts[key]) { counts[key] = 0; order.push(key); }
        counts[key] += 1;
    });
    order.sort(function (a, b) { return counts[b] - counts[a]; });
    if (counts['سمالوط'] && order[0] !== 'سمالوط') { order.splice(order.indexOf('سمالوط'), 1); order.unshift('سمالوط'); }
    return order.map(function (key) { return { area: key, n: counts[key] }; });
}

function mapLonX(lon, z) { return (lon + 180) / 360 * Math.pow(2, z); }
function mapLatY(lat, z) { var r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * Math.pow(2, z); }

function mapOfflineLine(text) {
    return S.el('div', { class: 'map-off', text: text || 'الخريطة محتاجة إنترنت — اللستة تحت شغالة بمسافاتها عادي.' });
}

/* الصور: بلاطات OpenStreetMap حوالين نقاط المنطقة، من غير أي مفتاح */
function mapCanvasEl(stops, me, W, H, path) {
    var box = S.el('div', { class: 'map-canvas' });
    var pts = stops.map(function (s) { return s.loc; });
    if (me) pts.push(me);
    if (path && path.length) path.forEach(function (c) { pts.push({ lat: c[1], lng: c[0] }); });
    if (!pts.length) return box;
    var lats = pts.map(function (p) { return p.lat; }), lngs = pts.map(function (p) { return p.lng; });
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var minLng = Math.min.apply(null, lngs), maxLng = Math.max.apply(null, lngs);
    var z = 16;
    for (; z > 9; z -= 1) {
        var wpx = (mapLonX(maxLng, z) - mapLonX(minLng, z)) * 256;
        var hpx = (mapLatY(minLat, z) - mapLatY(maxLat, z)) * 256;
        if (wpx <= W - 60 && hpx <= H - 44) break;
    }
    var cx = (mapLonX(minLng, z) + mapLonX(maxLng, z)) / 2 * 256;
    var cy = (mapLatY(minLat, z) + mapLatY(maxLat, z)) / 2 * 256;
    var ox = cx - W / 2, oy = cy - H / 2;
    var n = Math.pow(2, z), failed = 0;
    for (var tx = Math.floor(ox / 256); tx <= Math.floor((ox + W) / 256); tx += 1) {
        for (var ty = Math.floor(oy / 256); ty <= Math.floor((oy + H) / 256); ty += 1) {
            if (ty < 0 || ty >= n) continue;
            var img = document.createElement('img');
            img.className = 't';
            img.alt = '';
            img.referrerPolicy = 'no-referrer';
            img.src = 'https://tile.openstreetmap.org/' + z + '/' + (((tx % n) + n) % n) + '/' + ty + '.png';
            img.style.left = Math.round(tx * 256 - ox) + 'px';
            img.style.top = Math.round(ty * 256 - oy) + 'px';
            img.addEventListener('error', function () {
                failed += 1;
                if (failed >= 2 && box.isConnected) {
                    box.textContent = '';
                    box.appendChild(mapOfflineLine('الخريطة مش راضية تحمل — يمكن مفيش نت. اللستة تحت شغالة بمسافاتها.'));
                }
            });
            box.appendChild(img);
        }
    }
    function px(loc) {
        return { x: mapLonX(loc.lng, z) * 256 - ox, y: mapLatY(loc.lat, z) * 256 - oy };
    }
    if (stops.length > 1 || me) {
        var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'map-route');
        svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
        svg.setAttribute('preserveAspectRatio', 'none');
        if (path && path.length > 1) {
            /* الطريق الحقيقي مرسوم: خط متصل، وتحته خط فاتح للتباين */
            var d = path.map(function (c, i) {
                var p = px({ lat: c[1], lng: c[0] });
                return (i ? 'L' : 'M') + Math.round(p.x) + ' ' + Math.round(p.y);
            }).join(' ');
            var casing = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            casing.setAttribute('d', d);
            casing.setAttribute('fill', 'none');
            casing.setAttribute('stroke', 'rgba(255,255,255,.85)');
            casing.setAttribute('stroke-width', '6');
            casing.setAttribute('stroke-linejoin', 'round');
            casing.setAttribute('stroke-linecap', 'round');
            svg.appendChild(casing);
            var road = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            road.setAttribute('d', d);
            road.setAttribute('fill', 'none');
            road.setAttribute('stroke', 'rgba(47,111,224,.95)');
            road.setAttribute('stroke-width', '3.5');
            road.setAttribute('stroke-linejoin', 'round');
            road.setAttribute('stroke-linecap', 'round');
            svg.appendChild(road);
        } else {
            var line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
            var chain = (me ? [me] : []).concat(stops.map(function (s) { return s.loc; }));
            line.setAttribute('points', chain.map(function (loc) { var p = px(loc); return Math.round(p.x) + ',' + Math.round(p.y); }).join(' '));
            line.setAttribute('fill', 'none');
            line.setAttribute('stroke', 'rgba(63,127,111,.85)');
            line.setAttribute('stroke-width', '2');
            line.setAttribute('stroke-dasharray', '5 4');
            line.setAttribute('stroke-linecap', 'round');
            svg.appendChild(line);
        }
        box.appendChild(svg);
    }
    if (me) {
        var dot = S.el('span', { class: 'map-me' });
        var mp = px(me);
        dot.style.left = Math.round(mp.x) + 'px';
        dot.style.top = Math.round(mp.y) + 'px';
        box.appendChild(dot);
    }
    stops.forEach(function (s, i) {
        var pin = S.el('span', { class: 'map-pin', text: arDigits(i + 1) });
        var p = px(s.loc);
        pin.style.left = Math.round(p.x) + 'px';
        pin.style.top = Math.round(p.y) + 'px';
        box.appendChild(pin);
    });
    box.appendChild(S.el('span', { class: 'map-attr', text: '© OpenStreetMap' }));
    return box;
}

function mapDirectionsUrl(stops, me) {
    var pts = stops.map(function (s) { return s.loc.lat + ',' + s.loc.lng; });
    if (!pts.length) return '';
    var url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving';
    if (me) url += '&origin=' + encodeURIComponent(me.lat + ',' + me.lng);
    url += '&destination=' + encodeURIComponent(pts[pts.length - 1]);
    var way = pts.slice(0, -1).slice(0, 9);
    if (way.length) url += '&waypoints=' + encodeURIComponent(way.join('|'));
    return url;
}

function saveCustomerLocation(phone, loc) {
    var key = S.normalizeDigits(phone);
    var rec = S.customerRecords[key];
    if (!rec) return false;
    rec.location = { lat: loc.lat, lng: loc.lng };
    rec.updatedAt = new Date().toISOString();
    saveCustomerRecords();
    S.invalidateCustomers();
    return true;
}

function openLocationCapture(rows) {
    var host = document.getElementById('map-cap');
    if (!host) {
        host = S.el('div', { id: 'map-cap', class: 'map-cap' });
        document.body.appendChild(host);
    }
    host.hidden = false;
    var idx = 0, saved = 0;
    function close() { host.hidden = true; renderMap(false); }
    function paint() {
        host.textContent = '';
        var body = S.el('div', { class: 'map-cap-body' });
        var head = S.el('div', { class: 'map-cap-head' });
        head.appendChild(S.el('h2', { text: 'حدد لوكيشنهم' }));
        var x = S.el('button', { type: 'button', class: 'sheet-x', text: '✕', 'aria-label': 'إغلاق' });
        x.addEventListener('click', close);
        head.appendChild(x);
        body.appendChild(head);
        if (idx >= rows.length) {
            body.appendChild(S.el('p', { class: 'map-cap-sub', text: saved ? ('اتسجل ' + arDigits(saved) + ' لوكيشن. الخريطة اتحدثت.') : 'ما اتسجلش ولا لوكيشن.' }));
            var done = S.el('button', { type: 'button', class: 'btn primary', text: 'تمام' });
            done.addEventListener('click', close);
            body.appendChild(done);
            host.appendChild(body);
            return;
        }
        var row = rows[idx];
        body.appendChild(S.el('p', { class: 'map-cap-prog', text: arDigits(idx + 1) + ' من ' + arDigits(rows.length) }));
        var card = S.el('div', { class: 'map-cap-card' });
        card.appendChild(S.el('p', { class: 'map-cap-name', text: row.name }));
        card.appendChild(S.el('p', { class: 'map-cap-sub', text: [row.shop, row.phone].filter(function (v) { return !!v; }).join(' · ') }));
        body.appendChild(card);
        var msg = S.el('p', { class: 'map-cap-sub' });
        var get = S.el('button', { type: 'button', class: 'btn primary', text: 'خد اللوكيشن' });
        var skip = S.el('button', { type: 'button', class: 'btn', text: 'تخطى' });
        get.addEventListener('click', function () {
            if (!navigator.geolocation) { msg.textContent = 'اللوكيشن مش متاح على الجهاز ده.'; return; }
            get.disabled = true;
            get.textContent = 'بجيب اللوكيشن…';
            navigator.geolocation.getCurrentPosition(function (p) {
                saveCustomerLocation(row.phone, { lat: p.coords.latitude, lng: p.coords.longitude });
                saved += 1;
                idx += 1;
                paint();
            }, function () {
                get.disabled = false;
                get.textContent = 'خد اللوكيشن';
                msg.textContent = 'ماقدرتش أجيب اللوكيشن. جرّب تاني وانت سامح للموقع.';
            }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 });
        });
        skip.addEventListener('click', function () { idx += 1; paint(); });
        var acts = S.el('div', { class: 'map-foot' });
        acts.appendChild(skip);
        acts.appendChild(get);
        body.appendChild(acts);
        body.appendChild(msg);
        host.appendChild(body);
    }
    host.onclick = function (ev) { if (ev.target === host) close(); };
    paint();
}

function paintMap() {
    var host = document.getElementById('screen-map');
    if (!host) return;
    host.textContent = '';
    var rows = mapRows();
    var areas = mapAreaList(rows);
    if (!mapState.area || !areas.some(function (a) { return a.area === mapState.area; })) {
        mapState.area = areas.length ? areas[0].area : '';
    }
    var chips = S.el('div', { class: 'map-areas' });
    areas.forEach(function (a) {
        var chip = S.el('button', { type: 'button', class: 'map-chip' + (a.area === mapState.area ? ' on' : ''), 'aria-pressed': a.area === mapState.area ? 'true' : 'false' });
        chip.appendChild(document.createTextNode(a.area));
        chip.appendChild(S.el('span', { class: 'n', text: arDigits(a.n) }));
        chip.addEventListener('click', function () { mapState.area = a.area; paintMap(); });
        chips.appendChild(chip);
    });
    if (areas.length) host.appendChild(chips);

    var inArea = rows.filter(function (r) { return (r.area || 'من غير منطقة') === mapState.area; });
    var me = mapState.pos;
    inArea.forEach(function (r) { r.dist = mapMeters(me, r.loc); });
    var located = inArea.filter(function (r) { return !!r.loc; });
    var missing = inArea.filter(function (r) { return !r.loc; });
    var road = mapRoadFor(me, located);
    if (road) {
        located.sort(function (a, b) {
            var ia = road.order.indexOf(a.phone), ib = road.order.indexOf(b.phone);
            return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
        });
        located.forEach(function (r) {
            if (road.distTo[r.phone] != null) r.dist = road.distTo[r.phone];
            r.walk = road.durTo[r.phone];
        });
    } else {
        located.sort(function (a, b) {
            if (me && a.dist != null && b.dist != null) return a.dist - b.dist;
            return new Date(a.last || 0) - new Date(b.last || 0);
        });
    }
    missing.sort(function (a, b) { return new Date(a.last || 0) - new Date(b.last || 0); });

    if (!inArea.length) {
        host.appendChild(S.el('p', { class: 'map-empty', text: 'مفيش عملاء في المنطقة دي لسه.' }));
        return;
    }

    var online = navigator.onLine !== false;
    if (online) {
        host.appendChild(mapCanvasEl(located, me, Math.max(260, (host.clientWidth || 390) - 28), 186, road && road.geometry));
        if (me && mapState.here) host.appendChild(S.el('p', { class: 'map-here', text: 'انت في ' + mapState.here }));
        var hint;
        if (!me) hint = 'من غير لوكيشن ليك دلوقتي — الترتيب على آخر زيارة. اسمح للموقع عشان يرتب من الأقرب.';
        else if (road && road.totalDist != null) hint = 'الطريق كله ' + mapDistText(road.totalDist) + ' · ' + mapWalkText(road.totalDur);
        else if (road) hint = 'المسافات على الطريق الحقيقي.';
        else if (mapRoadFailed(me, located)) hint = 'الطريق مش متاح دلوقتي — المسافات مباشرة واللستة شغالة عادي.';
        else hint = 'بجيب الطريق…';
        host.appendChild(S.el('p', { class: 'map-hint', text: hint }));
        loadRoad(me, located);
        loadHere(me);
    } else {
        host.appendChild(mapOfflineLine('مفيش نت دلوقتي، فالخريطة مقفولة. اللستة تحت شغالة بمسافاتها وآخر زيارة.'));
        host.appendChild(S.el('p', { class: 'map-hint', text: me ? 'الترتيب من أقرب واحد ليك.' : 'الترتيب على آخر زيارة.' }));
    }

    var list = S.el('div', { class: 'map-list' });
    function rowEl(row, index) {
        var btn = S.el('button', { type: 'button', class: 'map-row' });
        btn.appendChild(S.el('span', { class: 'map-num' + (index ? '' : ' off'), text: index ? arDigits(index) : '·' }));
        var main = S.el('span', { class: 'map-main' });
        main.appendChild(S.el('span', { class: 'map-name', text: row.name }));
        var meta = S.el('span', { class: 'map-meta' });
        if (row.shop && row.shop !== row.name) meta.appendChild(S.el('span', { class: 'map-shop', text: row.shop + ' · ' }));
        meta.appendChild(S.el('span', { class: 'map-when', text: row.last ? 'آخر زيارة ' + mapShortDay(row.last) : 'ما اتزارش قبل كده' }));
        main.appendChild(meta);
        btn.appendChild(main);
        if (row.dist != null) {
            var dEl = S.el('span', { class: 'map-dist' });
            dEl.appendChild(S.el('span', { class: 'm1', text: mapDistText(row.dist) }));
            if (row.walk != null) dEl.appendChild(S.el('span', { class: 'm2', text: mapWalkShort(row.walk) }));
            btn.appendChild(dEl);
        } else if (!row.loc) btn.appendChild(S.el('span', { class: 'map-dist', text: 'من غير لوكيشن' }));
        btn.addEventListener('click', function () {
            if (S.navigate) S.navigate('customers');
            openCustomerCard(row.phone);
        });
        return btn;
    }
    located.forEach(function (row, i) { list.appendChild(rowEl(row, i + 1)); });
    host.appendChild(list);

    /* اللي من غير لوكيشن بعد الترتيب، تحت عنوان صغير — مش جزء من المشوار */
    if (missing.length) {
        var box = S.el('div', { class: 'map-noloc' });
        box.appendChild(S.el('p', { text: arDigits(missing.length) + ' من ' + arDigits(inArea.length) + ' من غير لوكيشن — مش على الخريطة' }));
        var cap = S.el('button', { type: 'button', text: 'حدد لوكيشنهم' });
        cap.addEventListener('click', function () { openLocationCapture(missing); });
        box.appendChild(cap);
        host.appendChild(box);
        var rest = S.el('div', { class: 'map-list' });
        missing.forEach(function (row) { rest.appendChild(rowEl(row, 0)); });
        host.appendChild(rest);
    }

    var foot = S.el('div', { class: 'map-foot' });
    var open = S.el('button', { type: 'button', class: 'btn', text: 'افتح في الخرائط' });
    var url = mapDirectionsUrl(located, me);
    if (!url) { open.disabled = true; }
    open.addEventListener('click', function () { if (url) window.open(url, '_blank', 'noopener'); });
    foot.appendChild(open);
    var first = located[0] || missing[0];
    var start = S.el('button', { type: 'button', class: 'btn primary', text: 'ابدأ الزيارة' });
    if (!first) start.disabled = true;
    start.addEventListener('click', function () {
        if (!first) return;
        if (S.startFromCustomer) S.startFromCustomer('visit', composerCustomerCard(first.c));
    });
    foot.appendChild(start);
    host.appendChild(foot);
}

function renderMap(refresh) {
    if (!document.getElementById('screen-map')) return;
    if (refresh !== false && !mapState.asking) {
        mapState.asking = true;
        if (navigator.geolocation) {
            navigator.geolocation.getCurrentPosition(function (p) {
                mapState.pos = { lat: p.coords.latitude, lng: p.coords.longitude };
                mapState.asking = false;
                paintMap();
            }, function () {
                mapState.asking = false;
                mapState.pos = null;
                paintMap();
            }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30000 });
        } else {
            mapState.asking = false;
        }
    }
    paintMap();
}

function openScreen(name) {
    var done = S.screenInitialized;
    if (name === 'report') { if(!done.report){renderReport();renderReportModes();done.report=true;}else if(S.reportDirty)renderReport();refreshReport(); }
    if (name === 'notes') { if(!done.notes||S.notesDirty)renderNotes();done.notes=true; }
    if (name === 'customers') { if(!done.customers||S.customersDirty){customerSort='priority';updateCustomerSectionTabs();renderCustomers();}done.customers=true; }
    if (name === 'appointments') { renderAppointments(); done.appointments = true; }
    if (name === 'map') { renderMap(); done.map = true; }
    if (name === 'log') { if(!done.log||S.logDirty)renderLog();done.log=true; }
    if (name === 'shortages') { bindShortages(); renderShortages(); done.shortages=true; }
}

return {
    CUSTOMER_STATES_KEY: CUSTOMER_STATES_KEY,
    DELETED_CUSTOMERS_KEY: DELETED_CUSTOMERS_KEY,
    deletedCustomers: deletedCustomers,
    saveDeletedCustomers: saveDeletedCustomers,
    CUSTOMER_STATE_META: CUSTOMER_STATE_META,
    customerStates: customerStates,
    selectedCustomer: selectedCustomer,
    customerQuery: customerQuery,
    customerFilter: customerFilter,
    customerSort: customerSort,
    saveCustomerStates: saveCustomerStates,
    suggestedCustomerState: suggestedCustomerState,
    customerClass: customerClass,
    setCustomerState: setCustomerState,
    customerFields: customerFields,
    fieldValues: fieldValues,
    saveCustomerFields: saveCustomerFields,
    renderFieldsManager: renderFieldsManager,
    openFieldsScreen: openFieldsScreen,
    openCustomerEditor: openCustomerEditor,
    whenFields: whenFields,
    readWhen: readWhen,
    addNote: addNote,
    FILTERS: FILTERS,
    noteFilter: noteFilter,
    setNoteStatus: setNoteStatus,
    deleteNote: deleteNote,
    saveNoteEdit: saveNoteEdit,
    reminderBody: reminderBody,
    sendReminder: sendReminder,
    renderNotes: renderNotes,
    logDayKey: logDayKey,
    clockOf: clockOf,
    logFilter: logFilter,
    dateKeyFromDay: dateKeyFromDay,
    daysText: daysText,
    entriesText: entriesText,
    logVisibleEntries: logVisibleEntries,
    renderLogFilter: renderLogFilter,
    renderLog: renderLog,
    customerNumbersIn: customerNumbersIn,
    customerNotes: customerNotes,
    accountPair: accountPair,
    CUSTOMER_RECORDS_KEY: S.CUSTOMER_RECORDS_KEY,
    customerRecords: S.customerRecords,
    CUSTOMER_LEADS_KEY: CUSTOMER_LEADS_KEY,
    customerLeads: customerLeads,
    activeCustomerSection: activeCustomerSection,
    selectedLeadId: selectedLeadId,
    leadQuery: leadQuery,
    saveCustomerLeads: saveCustomerLeads,
    newLeadId: newLeadId,
    updateCustomerSectionTabs: updateCustomerSectionTabs,
    customerEditorMode: customerEditorMode,
    customerEditorPhone: customerEditorPhone,
    customerDraftPhoto: customerDraftPhoto,
    photoDbPromise: photoDbPromise,
    saveCustomerRecords: saveCustomerRecords,
    openPhotoDb: openPhotoDb,
    photoDb: photoDb,
    photoKey: photoKey,
    resizeCustomerPhoto: resizeCustomerPhoto,
    photoDataUrl: photoDataUrl,
    dataUrlBlob: dataUrlBlob,
    saveCustomerRecord: saveCustomerRecord,
    customerProfileRecord: customerProfileRecord,
    getCustomers: getCustomers,
    drawerSearch: drawerSearch,
    renderMap: renderMap,
    openCustomerCard: openCustomerCard,
    openLeadCard: openLeadCard,
    getLeads: function () { return customerLeads; },
    composerCustomerMatches: composerCustomerMatches,
    buildCustomers: buildCustomers,
    westernDigits: westernDigits,
    arabicCount: arabicCount,
    relativeOrderAge: relativeOrderAge,
    customerDate: customerDate,
    addCustomerNote: addCustomerNote,
    renderCustomers: renderCustomers,
    deleteCustomer: deleteCustomer,
    deleteLead: deleteLead,
    beginLeadEdit: beginLeadEdit,
    leadDate: leadDate,
    renderLeads: renderLeads,
    renderLeadDetail: renderLeadDetail,
    showCustomerSection: showCustomerSection,
    isReturnNote: isReturnNote,
    convertLeadToCustomer: convertLeadToCustomer,
    renderCustomerEditor: renderCustomerEditor,
    showCustomerPhoto: showCustomerPhoto,
    renderCustomerDetail: renderCustomerDetail,
    REPORT_KEY: REPORT_KEY,
    REPORT_HEADER: REPORT_HEADER,
    REPORT_FIELDS: REPORT_FIELDS,
    reportToday: reportToday,
    report: report,
    REPORT_MODE_KEY: REPORT_MODE_KEY,
    reportMode: reportMode,
    ORDER_APP: ORDER_APP,
    ORDER_TELE: ORDER_TELE,
    reportCopy: reportCopy,
    reportLogged: reportLogged,
    todayLogEntries: todayLogEntries,
    reportCounts: reportCounts,
    countLine: countLine,
    applyAutoReport: applyAutoReport,
    renderReportModes: renderReportModes,
    reportValue: reportValue,
    saveReport: saveReport,
    cleanReportDate: cleanReportDate,
    reportDateOk: reportDateOk,
    reportText: reportText,
    logReport: logReport,
    renderReport: renderReport,
    refreshReport: refreshReport,
    backupPayload: backupPayload,
    buildBackup: buildBackup,
    openBackupSheet: openBackupSheet,
    openSettings: openSettings,
    closeSettings: closeSettings,
    myProfile: myProfile,
    saveProfile: saveProfile,
    closeBackupSheet: closeBackupSheet,
    applyBackup: applyBackup,
    readRestoreFile: readRestoreFile,
    openScreen: openScreen,
    openPrices: openPrices
};
};
