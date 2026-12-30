/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* sendgo - message composer.
   Core: the messages screen, the day counter, notes attached to a phone number,
   the log writer, and the shared helpers. The customers, leads, report, log and
   notes screens live in composer-screens.js and load the first time one of them
   is opened (the service worker precaches that file).

   Built from this file by build.mjs; the minified output is what ships. */
(function () {
'use strict';

var KINDS = [
        { value: 'sales', label: 'sales' },
        { value: 'visit', label: 'Visit' },
        { value: 'telesales', label: 'Telesales' },
        { value: 'postpone', label: 'تأجيل' },
        { value: 'recipient', label: 'تغير المستلم' },
        { value: 'account-close', label: 'اغلاق حساب عميل' }
    ];

var STATES = [
        { value: 'Acquisition', label: 'Acquisition', hint: 'عميل جديد' },
        { value: 'Retention', label: 'Retention', hint: 'من شهر' },
        { value: 'Returning', label: 'Returning', hint: 'من شهرين لـ ٤' },
        { value: 'Dying', label: 'Dying', hint: 'من ٥ شهور أو أكتر' },
        { value: 'Dead', label: 'Dead', hint: 'من سنة أو أكتر' }
    ];

var CHANNELS = ['App', 'tele'];

var OUTCOMES = ['نجحت تم الطلب app', 'نجحت تم الطلب tele', 'نجحت app'];

var CONTACTS = [{ value: 'no', label: 'مش موجود' }, { value: 'yes', label: 'موجود' }];

var EASTERN = '٠١٢٣٤٥٦٧٨٩';

var PERSIAN = '۰۱۲۳۴۵۶۷۸۹';

var GAP = '…';

var NUMBERS_KEY = 'rep-numbers.v1';

var AUTO_KEY = 'rep-autonumber.v1';

var DAY_KEY = 'rep-day.v1';

var BACKUP_FLASH_KEY = 'sendgo-backup-flash';

var MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

var WARN = 'الترقيم مش بيتحفظ على الجهاز، بيرجع من الأول لو قفلت الصفحة.';

var store = (function () {
        var usable = false;
        try {
            localStorage.setItem('rep-probe', '1');
            localStorage.removeItem('rep-probe');
            usable = true;
        } catch (error) {
            usable = false;
        }
        var memory = {};
        return {
            usable: usable,
            get: function (key, fallback) {
                try {
                    var raw = localStorage.getItem(key);
                    if (raw !== null) return JSON.parse(raw);
                } catch (error) {}
                return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : fallback;
            },
            set: function (key, value) {
                try {
                    localStorage.setItem(key, JSON.stringify(value));
                    return true;
                } catch (error) {}
                memory[key] = value;
                return false;
            }
        };
    })();

var numbers = store.get(NUMBERS_KEY, { sales: 1, visit: 1 });

if (!numbers || typeof numbers.sales !== 'number' || typeof numbers.visit !== 'number') numbers = { sales: 1, visit: 1 };

var autoNumber = store.get(AUTO_KEY, true) !== false;

var day = store.get(DAY_KEY, null);

if (!day || typeof day.date !== 'string' || typeof day.startedAt !== 'string') day = null;

var dayNotice = '';

var NOTES_KEY = 'sendgo-notes.v1';

var notes = store.get(NOTES_KEY, []);

if (!Array.isArray(notes)) notes = [];

notes = notes.filter(function (note) {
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

var editingNote = '';

var notesByPhoneCache=null;

function invalidateNoteIndex(){notesByPhoneCache=null;}

function notesForPhoneFast(phone){var key=normalizeDigits(phone);if(!notesByPhoneCache){notesByPhoneCache={};notes.forEach(function(n){if(n.customerPhone){var k=normalizeDigits(n.customerPhone);(notesByPhoneCache[k]||(notesByPhoneCache[k]=[])).push(n);}});}var exact=notesByPhoneCache[key]||[];if(key.length<8)return exact.slice();var seen=exact.slice();notes.forEach(function(n){if(normalizeDigits(n.text).indexOf(key)>=0&&seen.indexOf(n)<0)seen.push(n);});return seen;}

var screenInitialized={messages:true,customers:false,report:false,notes:false,log:false};

var logDirty=true,notesDirty=true,reportDirty=true,customersDirty=true;

function saveNotes() {
        store.set(NOTES_KEY, notes);notesDirty=true;invalidateNoteIndex();invalidateCustomers();
        if(screensModule&&screenInitialized.notes&&!document.getElementById('screen-notes').hidden){screensModule.renderNotes();notesDirty=false;}
    }

function newNoteId() {
        return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    }

function pad2(value) {
        return String(value).length < 2 ? '0' + value : String(value);
    }

function clockLabel(value) {
        var bits = String(value).split(':');
        var hours = Number(bits[0]);
        var minutes = Number(bits[1]);
        if (!isFinite(hours) || !isFinite(minutes)) return '';
        var suffix = hours < 12 ? 'ص' : 'م';
        var hour12 = hours % 12 === 0 ? 12 : hours % 12;
        return arNum(hour12 + ':' + pad2(minutes)) + ' ' + suffix;
    }

function noteWhen(note) {
        var parts = [];
        if (note.date) parts.push(dayLabel(note.date));
        if (note.time) parts.push(clockLabel(note.time));
        return parts.join('، ');
    }

function hasReminder(note) {
        return !!note.date && !!note.time;
    }

var STATE_META = {
        new: { label: 'جديدة', cls: 'is-new' },
        today: { label: 'النهاردة', cls: 'is-today' },
        late: { label: 'متأخرة', cls: 'is-late' },
        done: { label: 'تمت', cls: 'is-done' },
        cancelled: { label: 'اتلغت', cls: 'is-cancelled' }
    };

function noteState(note) {
        if (note.status === 'done') return 'done';
        if (note.status === 'cancelled') return 'cancelled';
        var today = todayKey();
        if (note.date && note.date < today) return 'late';
        if (note.date && note.date === today) return 'today';
        return 'new';
    }

var confirmActionCallback=null;

/* If anything in the app throws, he sees it instead of a screen where the
   buttons do nothing. The bar carries the build number so a screenshot says
   which build it was. */
function showErrorBar(message) {
        try {
            var bar = document.getElementById('error-bar');
            if (!bar) return;
            var text = document.getElementById('error-bar-text');
            if (text) {
                var meta = document.querySelector('meta[name="sendgo-build"]');
                text.textContent = 'مشكلة في التطبيق' + (meta ? ' (' + meta.content + ')' : '') + ': ' + message;
            }
            bar.hidden = false;
        } catch (error) { }
    }
window.addEventListener('error', function (event) {
        showErrorBar(event && event.message ? event.message : 'خطأ');
    });
window.addEventListener('unhandledrejection', function (event) {
        var reason = event && event.reason;
        showErrorBar(reason && reason.message ? reason.message : String(reason || 'خطأ'));
    });


var toastTimer=null;

function showToast(message,actionLabel,action){
        var box=document.getElementById('toast');
        if(!box){return;}
        var text=document.getElementById('toast-text');
        var button=document.getElementById('toast-action');
        if(text)text.textContent=message;
        if(button){
            if(actionLabel&&action){button.hidden=false;button.textContent=actionLabel;button.onclick=function(){box.hidden=true;clearTimeout(toastTimer);action();};}
            else {button.hidden=true;button.onclick=null;}
        }
        box.hidden=false;
        clearTimeout(toastTimer);
        toastTimer=setTimeout(function(){box.hidden=true;if(text)text.textContent='';if(button)button.hidden=true;},6000);
    }

function confirmDestructive(message,onConfirm,actionLabel,fillExtra){var dialog=document.getElementById('confirm-dialog');document.getElementById('confirm-dialog-text').textContent=message;document.getElementById('confirm-dialog-yes').textContent=actionLabel||'تأكيد الحذف';var extra=document.getElementById('confirm-dialog-extra');if(extra){extra.textContent='';if(fillExtra)fillExtra(extra);}confirmActionCallback=onConfirm;dialog.hidden=false;}

document.getElementById('confirm-dialog-cancel').addEventListener('click',function(){document.getElementById('confirm-dialog').hidden=true;confirmActionCallback=null;});

document.getElementById('confirm-dialog-yes').addEventListener('click',function(){var callback=confirmActionCallback;confirmActionCallback=null;document.getElementById('confirm-dialog').hidden=true;if(callback)callback();});

function isAndroid() {
        return /Android/i.test(navigator.userAgent || '');
    }

function whatsappTargets(text, phone) {
        var encoded = encodeURIComponent(text);
        var targets = {
            fallback: 'https://wa.me/' + (phone || '') + '?text=' + encoded,
            direct: ''
        };
        if (isAndroid()) {
            targets.direct = 'whatsapp://send?' + (phone ? 'phone=' + phone + '&' : '') + 'text=' + encoded;
        }
        return targets;
    }

function openWhatsApp(text, phone) {
        var targets = whatsappTargets(text, phone);
        if (!targets.direct) {
            var tab = window.open(targets.fallback, '_blank');
            if (tab) {
                try { tab.opener = null; } catch (error) {}
            } else {
                window.location.href = targets.fallback;
            }
            return targets.fallback;
        }
        var left = false;
        var markLeft = function () {
            if (document.visibilityState === 'hidden') left = true;
        };
        document.addEventListener('visibilitychange', markLeft);
        window.location.href = targets.direct;
        setTimeout(function () {
            document.removeEventListener('visibilitychange', markLeft);
            if (left || document.visibilityState !== 'visible') return;
            window.location.href = targets.fallback;
        }, 1500);
        return targets.direct;
    }

var LOG_KEY = 'sendgo-log.v1';

var LOG_DAYS = 30;

var log = store.get(LOG_KEY, []);

if (!Array.isArray(log)) log = [];

log = log.filter(function (item) {
        return item && typeof item.id === 'string' && typeof item.text === 'string' && typeof item.at === 'string';
    }).map(normalizeLogItem);

var KIND_LABEL = { sales: 'sales', visit: 'Visit', telesales: 'Telesales', postpone: 'تأجيل', 'account-close': 'اغلاق حساب عميل', recipient: 'تغير المستلم' };

function pruneLog() {
        // Never drop the only recoverable copy if localStorage refused the customer write.
        if (customerWritePending && !migrateLogCustomers()) return;
        var cutoff = Date.now() - LOG_DAYS * 24 * 60 * 60 * 1000;
        log = log.filter(function (item) {
            var when = new Date(item.at).getTime();
            return isFinite(when) && when >= cutoff;
        });
    }

function currentPhone() {
        if (state.kind === 'sales') return state.sales.phone;
        if (state.kind === 'visit') return state.visit.phone;
        if (state.kind === 'telesales') return state.telesales.phone;
        if (state.kind === 'account-close') return state.accountClose.closed;
        if (state.kind === 'recipient') return state.recipient.phone;
        return '';
    }

function addLogEntry(text, orderNumber, delivery, overrides) {
        var extra = overrides || {};
        var kind = extra.kind || state.kind;
        var outcome = extra.outcome !== undefined ? extra.outcome : (state.kind === 'visit' ? (state.visit.outcome || '') : '');
        var phone = extra.phone !== undefined ? extra.phone : currentPhone();
        log.unshift({
            id: newNoteId(),
            at: new Date().toISOString(),
            delivery: delivery === 'opened' ? 'opened' : 'copied',
            kind: kind,
            label: extra.label || KIND_LABEL[kind] || kind,
            counted: kind === 'recipient' && state.recipient.counted === 'no' ? 'no' : undefined,
            order: orderNumber || '',
            phone: phone,
            state: kind === 'sales' ? (state.sales.state || '') : '',
            channel: kind === 'sales' ? (state.sales.channel || '') : '',
            outcome: kind === 'visit' ? outcome : '',
            text: text
        });
        migrateLogCustomers([log[0]]);
        pruneLog();
        store.set(LOG_KEY, log);logDirty=true;reportDirty=true;invalidateCustomers();
        if(screensModule&&screenInitialized.report) screensModule.renderReportModes();
        if (screensModule&&!document.getElementById('screen-customers').hidden) screensModule.renderCustomers();
    }

var customerCache=null;

var customerDirty=true;

function invalidateCustomers(){customerDirty=true;customersDirty=true;}

function renderAttachedNote(note,source,owner,rerender){
        var key=note.id||('lead-note-'+note.at);var card=el('article',{class:'note '+STATE_META[noteState(note)].cls}),row=el('div',{class:'note-actions'});
        function persist(text,remove){
            if(source==='lead'){var lead=owner;lead.notes=remove?lead.notes.filter(function(item){return item!==note;}):lead.notes.map(function(item){return item===note?Object.assign({},item,{text:text}):item;});if(screensModule)screensModule.saveCustomerLeads();}
            else {if(remove)notes=notes.filter(function(item){return item.id!==note.id;});else notes=notes.map(function(item){return item.id===note.id?Object.assign({},item,{text:text}):item;});saveNotes();}
            editingNote='';rerender();
        }
        if(editingNote===key){var area=el('textarea',{rows:'3'});area.value=note.text;card.appendChild(area);row.appendChild(el('button',{type:'button',class:'btn primary',text:'حفظ',onclick:function(){var clean=area.value.trim();if(!clean)return;persist(clean,false);}}));row.appendChild(el('button',{type:'button',class:'btn ghost',text:'تراجع',onclick:function(){editingNote='';rerender();}}));}
        else{card.appendChild(el('span',{class:'note-state',text:STATE_META[noteState(note)].label}));card.appendChild(el('p',{class:'note-text',text:note.text}));row.appendChild(el('button',{type:'button',class:'btn ghost',text:'تعديل',onclick:function(){editingNote=key;rerender();}}));row.appendChild(el('button',{type:'button',class:'btn ghost',text:'حذف',onclick:function(){confirmDestructive('تحذف الملاحظة دي؟\n\n'+note.text,function(){persist('',true);});}}));}
        card.appendChild(row);return card;
    }

function parseLogText(item) {
        var lines = String(item.text || '').split('\n').map(function (line) { return line.replace(/\s+$/, ''); });
        var label = String(item.label || '');
        var kind = typeof item.kind === 'string' ? item.kind : '';
        if (!kind) {
            if (label === 'Visit') kind = 'visit';
            else if (label === 'Telesales') kind = 'telesales';
            else if (label === 'sales') kind = 'sales';
            else if (label === 'تأجيل') kind = 'postpone';
            else if (label === 'تغير المستلم') kind = 'recipient';
            else if (label === 'اغلاق حساب عميل') kind = 'account-close';
            else if (label === 'تقرير اليوم') kind = 'report';
        }
        var state = '';
        STATES.forEach(function (option) {
            if (state) return;
            lines.forEach(function (line) {
                if (line === option.value || line.indexOf(option.value + ' (') === 0) state = option.value;
            });
        });
        var channel = '';
        CHANNELS.forEach(function (value) {
            if (!channel && lines.indexOf(value) >= 0) channel = value;
        });
        var outcome = '';
        OUTCOMES.forEach(function (value) {
            if (!outcome && lines.indexOf(value) >= 0) outcome = value;
        });
        return { kind: kind, state: state, channel: channel, outcome: outcome };
    }

function entryMeta(item) {
        var parsed = parseLogText(item);
        return {
            kind: typeof item.kind === 'string' && item.kind ? item.kind : parsed.kind,
            state: typeof item.state === 'string' && item.state ? item.state : parsed.state,
            channel: typeof item.channel === 'string' && item.channel ? item.channel : parsed.channel,
            outcome: typeof item.outcome === 'string' && item.outcome ? item.outcome : parsed.outcome
        };
    }

function normalizeLogItem(item) {
        var meta = entryMeta(item);
        return {
            id: typeof item.id === 'string' ? item.id : newNoteId(),
            at: item.at,
            kind: meta.kind,
            label: typeof item.label === 'string' && item.label ? item.label : (meta.kind || ''),
            order: typeof item.order === 'string' ? item.order : '',
            phone: typeof item.phone === 'string' ? item.phone : '',
            state: meta.state,
            channel: meta.channel,
            outcome: meta.outcome,
            counted: item.counted === 'no' ? 'no' : (item.counted === 'yes' ? 'yes' : undefined),
            delivery: typeof item.delivery === 'string' ? item.delivery : '',
            cancelled: item.cancelled === true ? true : undefined,
            text: item.text
        };
    }

function normalizeDigits(text) {
        var out = '';
        for (var i = 0; i < String(text || '').length; i++) {
            var char = String(text).charAt(i);
            var eastern = EASTERN.indexOf(char);
            var persian = PERSIAN.indexOf(char);
            if (eastern >= 0) out += String(eastern);
            else if (persian >= 0) out += String(persian);
            else if (char >= '0' && char <= '9') out += char;
        }
        return out;
    }

var CUSTOMER_RECORDS_KEY = 'sendgo-customer-records.v1';
var DELETED_CUSTOMERS_KEY = 'sendgo-deleted-customers.v1';
var customerRecords = store.get(CUSTOMER_RECORDS_KEY, {});
if (!customerRecords || typeof customerRecords !== 'object' || Array.isArray(customerRecords)) customerRecords = {};
var customerWritePending = false;

function saveCustomerRecords() {
        customerWritePending = !store.set(CUSTOMER_RECORDS_KEY, customerRecords);
        invalidateCustomers();
        return !customerWritePending;
    }

/* How many customers he added himself. A record the log made on its own
   (fromLog) is not one: it is history waiting for a card (Dec 25, 2026). */
function ownedCustomerCount() {
        var count = 0;
        Object.keys(customerRecords).forEach(function (phone) {
            var record = customerRecords[phone];
            if (record && !record.fromLog) count += 1;
        });
        return count;
    }

function customerNumbersIn(item) {
        var found = [];
        function add(value) {
            var digits = normalizeDigits(value);
            if (digits.length >= 10 && digits.length <= 15 && found.indexOf(digits) < 0) found.push(digits);
        }
        function addPhoneLine(line, label) {
            var value = String(line || '').replace(label, '').trim();
            if (/^\+?[٠-٩۰-۹0-9][٠-٩۰-۹0-9 ().-]*$/.test(value)) add(value);
        }
        add(item.phone || '');
        var lines = String(item.text || '').split('\n');
        if (item.kind === 'account-close' || item.label === 'اغلاق حساب عميل') {
            addPhoneLine(lines[0], /^مغلق\s*/);
            addPhoneLine(lines[1], /^فعلي\s*/);
        } else if (item.kind === 'telesales' || item.label === 'Telesales') {
            lines.forEach(function (line) {
                addPhoneLine(line, /^رقم العميل\s*/);
                addPhoneLine(line, /^رقم التواصل\s*/);
            });
        } else if (item.kind === 'sales' || item.kind === 'visit' || item.label === 'sales' || item.label === 'Visit') {
            if (lines.length > 1) addPhoneLine(lines[1], /^\s*/);
        }
        return found;
    }

function accountPair(item) {
        if (item.kind !== 'account-close' && item.label !== 'اغلاق حساب عميل') return null;
        var lines = String(item.text || '').split('\n');
        var closed = normalizeDigits(String(lines[0] || '').replace(/^مغلق\s*/, ''));
        var actual = normalizeDigits(String(lines[1] || '').replace(/^فعلي\s*/, ''));
        if (!closed || !actual || closed === actual) return null;
        return { closed: closed, actual: actual };
    }

function customerAliases(entries) {
        var aliases = Object.create(null);
        Object.keys(customerRecords).forEach(function (phone) {
            var identity = customerRecords[phone] && customerRecords[phone].logIdentity;
            if (identity && Array.isArray(identity.previousPhones)) identity.previousPhones.forEach(function (old) { if (old !== phone) aliases[old] = phone; });
        });
        entries.slice().reverse().forEach(function (item) {
            var pair = accountPair(item);
            if (pair) aliases[pair.closed] = pair.actual;
        });
        return aliases;
    }

function canonicalPhone(phone, aliases) {
        var value = normalizeDigits(phone), seen = Object.create(null);
        while (aliases[value] && !seen[value]) { seen[value] = true; value = aliases[value]; }
        return value;
    }

// Only the customer identity and a few dates outlive the 30-day message log.
// Never change manual fields or re-create a customer the user deleted.
function migrateLogCustomers(entries) {
        var rows = entries || log;
        var deleted = store.get(DELETED_CUSTOMERS_KEY, {}) || {};
        var aliases = customerAliases(entries ? log : rows);
        var changed = false;
        function remember(raw, item, name) {
            var phone = canonicalPhone(raw, aliases);
            if (!phone || deleted[phone] || (deleted[raw] && raw !== phone) || phone.length < 10 || phone.length > 15) return;
            var record = customerRecords[phone];
            /* A number in a message is not a customer. He adds customers himself
               (Dec 25, 2026): the log keeps the history of the customers he
               added and never turns a number into one. */
            if (!record) return;
            var id = record.logIdentity || (record.logIdentity = {});
            if (item && isFinite(Date.parse(item.at))) {
                if (!id.at || Date.parse(item.at) > Date.parse(id.at)) { id.at = item.at; changed = true; }
                var meta = entryMeta(item);
                if ((meta.kind === 'sales' || meta.outcome === OUTCOMES[0] || meta.outcome === OUTCOMES[1]) && (!id.orderAt || Date.parse(item.at) > Date.parse(id.orderAt))) { id.orderAt = item.at; changed = true; }
                if (name && (!id.nameAt || Date.parse(item.at) > Date.parse(id.nameAt))) { id.name = name; id.nameAt = item.at; changed = true; }
            }
        }
        rows.forEach(function (item) {
            var pair = accountPair(item);
            if (pair) remember(pair.actual, item, String(item.text || '').split('\n').slice(2).join('\n').trim());
            else customerNumbersIn(item).forEach(function (phone) { remember(phone, item); });
        });
        Object.keys(aliases).forEach(function (old) {
            var phone = canonicalPhone(old, aliases), record = customerRecords[phone];
            if (old === phone || !record || deleted[old] || deleted[phone]) return;
            var id = record.logIdentity || (record.logIdentity = {});
            if (!Array.isArray(id.previousPhones)) id.previousPhones = [];
            if (id.previousPhones.indexOf(old) < 0) { id.previousPhones.push(old); changed = true; }
            var prior = customerRecords[old] && customerRecords[old].logIdentity;
            if (prior) ['at','orderAt'].forEach(function (key) {
                if (prior[key] && (!id[key] || Date.parse(prior[key]) > Date.parse(id[key]))) { id[key] = prior[key]; changed = true; }
            });
        });
        return changed || customerWritePending ? saveCustomerRecords() : true;
    }

function notesForNumber(phone) {
        var digits = normalizeDigits(phone);
        if (digits.length < 8) return [];
        return notesForPhoneFast(digits);
    }

/* Who this message is for, on the screen only. It never goes into the text he
   copies or opens in WhatsApp, and nothing here sends anything. */
function sendToLine() {
    var host = document.getElementById('send-to');
    if (!host) return;
    var phone = normalizeDigits(currentPhone());
    host.textContent = '';
    if (!phone || phone.length < 8) { host.hidden = true; return; }
    var record = customerRecords[phone] || null;
    var shop = record ? String(record.shop || '').trim() : '';
    var name = record ? String(record.name || '').trim() : '';
    host.hidden = false;
    host.className = 'send-to' + (shop || name ? '' : ' is-unknown');
    if (!shop && !name) {
        host.appendChild(el('span', { class: 'send-to-label', text: 'الرقم ده مش متسجل عندك' }));
        host.appendChild(el('span', { class: 'send-to-sub', text: phone }));
        return;
    }
    host.appendChild(el('span', { class: 'send-to-label', text: 'بتبعت لـ' }));
    host.appendChild(el('strong', { class: 'send-to-shop', text: shop || name }));
    var tail = [];
    if (shop && name) tail.push(name);
    tail.push(phone);
    var states = store.get('sendgo-customer-states.v1', null);
    var saved = states && states[phone] && states[phone].state;
    var stateLabels = { actual: 'فعلي', self: 'ش م ن', deferred: 'مؤجل', refuse: 'مش عايز' };
    if (saved && stateLabels[saved]) tail.push(stateLabels[saved]);
    host.appendChild(el('span', { class: 'send-to-sub', text: '· ' + tail.join(' · ') }));
}

function renderPhoneNotes() {
        var hosts = document.querySelectorAll('.phone-notes');
        if (!hosts.length) return;
        Array.prototype.forEach.call(hosts, function (host) {
            host.textContent = '';
            var matches = notesForNumber(host.getAttribute('data-customer-phone') || currentPhone());
            if (!matches.length) return;
            host.appendChild(el('p', { class: 'phone-notes-title', text: 'ملاحظات على الرقم ده' }));
            matches.slice(0, 3).forEach(function (note) {
                var row=renderAttachedNote(note,'global',null,function(){if(screensModule){screensModule.renderNotes();screensModule.renderCustomers();}renderPhoneNotes();});
                row.classList.add('phone-note',STATE_META[noteState(note)].cls);
                var when=noteWhen(note);if(when)row.appendChild(el('span',{class:'phone-note-when',text:when}));
                host.appendChild(row);
            });
            if (matches.length > 3) host.appendChild(el('p', { class: 'phone-notes-more', text: 'فيه ' + arWord(matches.length - 3, 'ملاحظة كمان', 'ملاحظتين كمان', 'ملاحظات كمان') }));
        });
    }

function closeOverlays() {
    var nodes = document.querySelectorAll('.settings, .sheet, .confirm-dialog, .customer-photo-large');
    for (var i = 0; i < nodes.length; i += 1) {
        if (!nodes[i].hidden) nodes[i].hidden = true;
    }
    document.documentElement.style.overflow = '';
    closeDrawer();
}

function setScreen(name) {
    closeOverlays();
    var panels = { home: 'screen-home', messages: 'screen-messages', customers: 'screen-customers', appointments: 'screen-appointments', map: 'screen-map', report: 'screen-report', notes: 'screen-notes', log: 'screen-log', shortages: 'screen-shortages' };
    var tabs = { messages: 'tab-messages', customers: 'tab-customers', report: 'tab-report', notes: 'tab-notes', log: 'tab-log', shortages: 'tab-shortages' };
    Object.keys(panels).forEach(function (key) {
        var panel = document.getElementById(panels[key]);
        if (panel) panel.hidden = key !== name;
        var tab = tabs[key] ? document.getElementById(tabs[key]) : null;
        if (tab) tab.setAttribute('aria-selected', key === name ? 'true' : 'false');
    });
    shellSync(name);
    if (name === 'messages' || name === 'home') return;
    ensureScreens(function () { screensModule.openScreen(name); });
}

var state = {
        kind: 'sales',
        sales: { order: '', visit: '', phone: '', state: '', channel: '', deadYear: '' },
        visit: { number: '', phone: '', outcome: '' },
        telesales: { phone: '', contact: '', code: '', contactShown: 'no' },
        postpone: { order: '', place: '' },
        accountClose: { closed: '', actual: '', market: '' },
        recipient: { phone: '', receiver: '', order: '', market: '', area: '', counted: 'yes' },
        copy: 'idle',
        visitCopy: 'idle'
    };

var produced = '';

var savedComposerDrafts = {}, pickedCustomers = {};
var lastPickedCustomer = '';

function onlyDigits(raw) {
        var out = '';
        for (var i = 0; i < raw.length; i++) {
            var char = raw.charAt(i);
            var eastern = EASTERN.indexOf(char);
            var persian = PERSIAN.indexOf(char);
            if (eastern >= 0) out += String(eastern);
            else if (persian >= 0) out += String(persian);
            else if (char >= '0' && char <= '9') out += char;
        }
        return out;
    }

function el(tag, props, children) {
        var node = document.createElement(tag);
        if (props) Object.keys(props).forEach(function (key) {
            if (key === 'class') node.className = props[key];
            else if (key === 'text') node.textContent = props[key];
            else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), props[key]);
            else node.setAttribute(key, props[key]);
        });
        (children || []).forEach(function (child) { node.appendChild(child); });
        return node;
    }

function salesOrder() {
        return day && autoNumber && state.sales.order === '' ? String(numbers.sales) : state.sales.order;
    }

function visitNumber() {
        return day && autoNumber && state.visit.number === '' ? String(numbers.visit) : state.visit.number;
    }

/* The visit that goes with a sale: its number comes from the visit counter
   (or from the field on the sale when he types one), and its outcome from the
   order channel. Same Visit format as the visit type, never a new one. */
function salesVisitNumber() {
        return day && autoNumber && state.sales.visit === '' ? String(numbers.visit) : state.sales.visit;
    }

function saleVisitOutcome() {
        if (state.sales.channel === 'App') return 'نجحت تم الطلب app';
        if (state.sales.channel === 'tele') return 'نجحت تم الطلب tele';
        return '';
    }

function composeVisitFromSale() {
        var number = salesVisitNumber();
        var outcome = saleVisitOutcome();
        var phone = state.sales.phone;
        var missing = [];
        if (!number) missing.push('رقم الزيارة');
        if (!phone) missing.push('رقم العميل');
        if (!outcome) missing.push('طريقة الطلب');
        var rows = [
            { text: 'Visit ' + (number || GAP), dim: !number },
            { text: phone || GAP, dim: !phone },
            { text: outcome || GAP, dim: !outcome }
        ];
        return {
            rows: rows,
            missing: missing,
            number: number,
            outcome: outcome,
            phone: phone,
            text: rows.map(function (row) { return row.text; }).join('\n')
        };
    }

function todayKey() {
        var now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    }

function dayLabel(date) {
        var parts = String(date).split('-').map(Number);
        if (parts.length !== 3 || !parts[2] || !parts[1]) return String(date);
        return arNum(parts[2]) + ' ' + (MONTHS[parts[1] - 1] || '');
    }

function timeLabel(iso) {
        var when = new Date(iso);
        if (isNaN(when.getTime())) return '';
        var hours = when.getHours();
        var hour12 = hours % 12 === 0 ? 12 : hours % 12;
        return arNum(hour12 + ':' + String(when.getMinutes()).padStart(2, '0')) + ' ' + (hours < 12 ? 'ص' : 'م');
    }

function beginDay(previousDate) {
        var startingPick = !day && (state.kind === 'sales' || state.kind === 'visit') ? pickedCustomers[state.kind] : null;
        day = { date: todayKey(), startedAt: new Date().toISOString() };
        store.set(DAY_KEY, day);
        numbers = { sales: 1, visit: 1 };
        store.set(NUMBERS_KEY, numbers);
        dayNotice = previousDate
            ? 'اليوم اللي فات (' + dayLabel(previousDate) + ') كان لسه مفتوح، فقفلناه وبدأنا يوم ' + dayLabel(todayKey()) + ' من الأول.'
            : '';
        resetFields();
        if (startingPick) {
            pickedCustomers[state.kind] = startingPick;
            state[state.kind].phone = startingPick.phone;
        }
    }

function endDay() {
        day = null;
        store.set(DAY_KEY, null);
        dayNotice = '';
        resetFields();
    }

function compose() {
        var missing = [];
        var rows = [];
        if (state.kind === 'sales') {
            var order = salesOrder();
            if (!order) missing.push('رقم الأوردر');
            if (!state.sales.phone) missing.push('رقم العميل');
            if (!state.sales.state) missing.push('حالة العميل');
            var dead = state.sales.state === 'Dead';
            if (dead && !state.sales.deadYear) missing.push('السنة');
            if (!state.sales.channel) missing.push('طريقة الطلب');
            rows.push({ text: 'Order ' + (order || GAP), dim: !order });
            rows.push({ text: state.sales.phone || GAP, dim: !state.sales.phone });
            rows.push({
                text: dead ? 'Dead ( ' + (state.sales.deadYear || GAP) + ' )' : (state.sales.state || GAP),
                dim: !state.sales.state || (dead && !state.sales.deadYear)
            });
            rows.push({ text: state.sales.channel || GAP, dim: !state.sales.channel });
        } else if (state.kind === 'visit') {
            var number = visitNumber();
            if (!number) missing.push('رقم الزيارة');
            if (!state.visit.phone) missing.push('رقم العميل');
            if (!state.visit.outcome) missing.push('النتيجة');
            rows.push({ text: 'Visit ' + (number || GAP), dim: !number });
            rows.push({ text: state.visit.phone || GAP, dim: !state.visit.phone });
            rows.push({ text: state.visit.outcome || GAP, dim: !state.visit.outcome });
        } else if (state.kind === 'telesales') {
            var contactShown = state.telesales.contactShown === 'yes';
            if (!state.telesales.phone) missing.push('رقم العميل');
            if (contactShown && !state.telesales.contact) missing.push('رقم التواصل');
            if (!state.telesales.code) missing.push('كود العميل');
            rows.push({ text: 'رقم العميل ' + (state.telesales.phone || GAP), dim: !state.telesales.phone });
            if (contactShown) rows.push({ text: 'رقم التواصل ' + (state.telesales.contact || GAP), dim: !state.telesales.contact });
            rows.push({ text: 'كود العميل ' + (state.telesales.code || GAP), dim: !state.telesales.code });
        } else if (state.kind === 'postpone') {
            if (!state.postpone.order) missing.push('رقم الأوردر');
            if (!state.postpone.place) missing.push('الموقع');
            rows.push({ text: 'رقم الأوردر ' + (state.postpone.order || GAP), dim: !state.postpone.order });
            /* المكان من غير كلمة «الموقع» في النص المنسوخ، ولو فاضي السطر مايظهرش */
            if (state.postpone.place) rows.push({ text: state.postpone.place, dim: false });
        } else if (state.kind === 'recipient') {
            if (!state.recipient.phone) missing.push('رقم العميل');
            if (!state.recipient.receiver) missing.push('رقم المستلم');
            if (!state.recipient.order) missing.push('رقم الطلب');
            rows.push({ text: 'رقم العميل ' + (state.recipient.phone || GAP), dim: !state.recipient.phone });
            rows.push({ text: 'رقم المستلم ' + (state.recipient.receiver || GAP), dim: !state.recipient.receiver });
            rows.push({ text: 'رقم الطلب ' + (state.recipient.order || GAP), dim: !state.recipient.order });
            /* The shop and the area are two fields on the form and one line in
               the message. Neither is required, and the line is left out whole
               when both are empty. */
            var place = [state.recipient.market, state.recipient.area].map(function (part) {
                return String(part || '').trim();
            }).filter(function (part) { return !!part; }).join(' ');
            if (place) rows.push({ text: place, dim: false });
        } else {
            if (!state.accountClose.closed) missing.push('رقم الحساب المغلق');
            if (!state.accountClose.actual) missing.push('رقم الحساب الفعلي');
            rows.push({ text: 'مغلق ' + (state.accountClose.closed || GAP), dim: !state.accountClose.closed });
            rows.push({ text: 'فعلي   ' + (state.accountClose.actual || GAP), dim: !state.accountClose.actual });
            if (state.accountClose.market) rows.push({ text: state.accountClose.market, dim: false });
        }
        return { rows: rows, missing: missing, text: rows.map(function (row) { return row.text; }).join('\n') };
    }

/* Copying: the textarea + execCommand path first, because that is the one
   that has always worked on his phone and inside the app, and the async
   clipboard as the fallback. Whichever answers first wins, and a copy that
   succeeds is written in the log before anything is redrawn. */
function copyText(text) {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none;font-size:16px';
        var previous = document.activeElement;
        document.body.appendChild(area);
        area.focus({ preventScroll: true });
        area.select();
        area.setSelectionRange(0, area.value.length);
        var selected = document.activeElement === area && area.selectionStart === 0 && area.selectionEnd === area.value.length;
        var copied = false;
        try { copied = selected && document.execCommand('copy'); } catch (error) { copied = false; }
        area.remove();
        if (previous && previous.focus) previous.focus({ preventScroll: true });
        if (copied) return Promise.resolve();
        return Promise.race([
            Promise.resolve().then(function () { return navigator.clipboard.writeText(text); }),
            new Promise(function (_, reject) { setTimeout(function () { reject(new Error('copy blocked')); }, 1500); })
        ]);
    }

function markProduced(delivery) {
        var numbered = state.kind === 'sales' || state.kind === 'visit';
        if (numbered && !day) return;
        var result = compose();
        if (result.missing.length) return;
        if (produced === result.text) return;
        /* The same message, same kind, logged minutes ago is a duplicate: the
           kind switch and the new-message button both clear `produced`. */
        var now = Date.now();
        var already = log.some(function (item) {
            return item && item.text === result.text && item.kind === state.kind &&
                !item.cancelled && (now - Date.parse(item.at)) < 10 * 60 * 1000;
        });
        if (already) return;
        var usedRaw = '';
        if (numbered) {
            usedRaw = state.kind === 'sales' ? salesOrder() : visitNumber();
            var used = Number(usedRaw);
            if (!usedRaw || !isFinite(used) || used < 0) return;
            produced = result.text;
            if (state.kind === 'sales' && state.sales.order === '') state.sales.order = usedRaw;
            if (state.kind === 'visit' && state.visit.number === '') state.visit.number = usedRaw;
            var next = used + 1;
            if (state.kind === 'sales') numbers.sales = Math.max(numbers.sales, next);
            else numbers.visit = Math.max(numbers.visit, next);
            store.set(NUMBERS_KEY, numbers);
        } else {
            produced = result.text;
        }
        if (numbered) savedComposerDrafts[state.kind] = JSON.stringify(state[state.kind]);
        var logOrder = numbered ? usedRaw : (state.kind === 'recipient' ? state.recipient.order : '');
        addLogEntry(result.text, logOrder, delivery);
        refresh();
    }

function setKind(kind) {
        state.kind = kind;
        state.copy = 'idle';
        produced = '';
        syncKinds();
        renderForm();
        refresh();
    }

function resetFields() {
        delete pickedCustomers[state.kind];
        delete savedComposerDrafts[state.kind];
        if (state.kind === 'sales') state.sales = { order: '', visit: '', phone: '', state: '', channel: '', deadYear: '' };
        else if (state.kind === 'visit') state.visit = { number: '', phone: '', outcome: '' };
        else if (state.kind === 'telesales') state.telesales = { phone: '', contact: '', code: '', contactShown: 'no' };
        else if (state.kind === 'postpone') state.postpone = { order: '', place: '' };
        else if (state.kind === 'recipient') state.recipient = { phone: '', receiver: '', order: '', market: '', area: '', counted: 'yes' };
        else state.accountClose = { closed: '', actual: '', market: '' };
        produced = '';
        state.copy = 'idle';
        state.visitCopy = 'idle';
        renderForm();
        refresh();
    }

function toggleAuto() {
        autoNumber = !autoNumber;
        store.set(AUTO_KEY, autoNumber);
        if (!autoNumber) {
            state.sales.order = '';
            state.visit.number = '';
            produced = '';
        }
        renderForm();
        refresh();
    }

function bindKinds() {
        Array.prototype.forEach.call(document.querySelectorAll('#kinds button'),function(button,index){
            button.addEventListener('click',function(){setKind(KINDS[index].value);});
        });
        syncKinds();
    }

function syncKinds(){Array.prototype.forEach.call(document.querySelectorAll('#kinds button'),function(button,index){button.setAttribute('aria-pressed',state.kind===KINDS[index].value?'true':'false');});}

function renderKinds() { syncKinds(); }

function chipRow(labelText, options, current, onPick) {
        var wrap = el('div', { class: 'field' });
        wrap.appendChild(el('span', { class: 'field-label', text: labelText }));
        var row = el('div', { class: 'row', role: 'group', 'aria-label': labelText });
        options.forEach(function (option) {
            var value = typeof option === 'string' ? option : option.value;
            var text = typeof option === 'string' ? option : option.label;
            var hint = typeof option === 'string' ? null : option.hint;
            var button = el('button', {
                type: 'button',
                class: hint ? 'btn chip-btn' : 'btn',
                'aria-pressed': current === value ? 'true' : 'false'
            });
            if (hint) {
                var chip = el('span', { class: 'chip' });
                chip.appendChild(el('span', { class: 'chip-word', text: text }));
                chip.appendChild(el('span', { class: 'chip-hint', text: hint }));
                button.appendChild(chip);
            } else {
                button.textContent = text;
            }
            button.addEventListener('click', function () { onPick(value); renderForm(); refresh(); });
            row.appendChild(button);
        });
        wrap.appendChild(row);
        return wrap;
    }

function numberField(labelText, value, onInput) {
        var wrap = el('div', { class: 'field' });
        var id = 'f-' + Math.random().toString(36).slice(2);
        wrap.appendChild(el('label', { text: labelText, for: id }));
        var input = el('input', {
            id: id, class: 'num', type: 'tel', inputmode: 'numeric', dir: 'ltr',
            autocomplete: 'off', spellcheck: 'false', value: value
        });
        input.addEventListener('input', function () {
            var clean = onlyDigits(input.value);
            if (clean !== input.value) input.value = clean;
            onInput(clean);
            refresh();
        });
        wrap.appendChild(input);
        return wrap;
    }

function startFromCustomer(kind, customer) {
        if (kind !== 'sales' && kind !== 'visit' && kind !== 'recipient') return;
        var draft = state[kind], phone = customer.phone;
        var hasDraft = Object.keys(draft).some(function (key) { return key !== 'counted' && !!draft[key]; });
        var unsent = hasDraft && savedComposerDrafts[kind] !== JSON.stringify(draft);
        var continueDraft = unsent && draft.phone === phone;
        function open() {
            if (!continueDraft) {
                state[kind] = kind === 'sales' ? {order:'', phone:'', state:'', channel:'', deadYear:''}
                    : kind === 'visit' ? {number:'', phone:'', outcome:''}
                    : {phone:'', receiver:'', order:'', market:'', area:'', counted:'yes'};
                delete savedComposerDrafts[kind];
            }
            state[kind].phone = phone;
            /* The card already knows the shop and the address: the two optional
               fields come in filled and stay editable. A draft in progress keeps
               whatever he already typed. */
            if (kind === 'recipient') {
                var saved = customerRecords[normalizeDigits(phone)] || {};
                if (!state.recipient.market) state.recipient.market = customer.shop || saved.shop || '';
                if (!state.recipient.area) state.recipient.area = saved.address || saved.area || customer.address || customer.area || '';
            }
            pickedCustomers[kind] = customer;
            lastPickedCustomer = phone;
            setScreen('messages');
            setKind(kind);
            window.scrollTo(0, 0);
        }
        if (unsent && !continueDraft) {
            confirmDestructive('في رسالة لسه ما خلصتش. تبدأ رسالة جديدة بالرقم ' + phone + ' بدلها؟', open, 'ابدأ رسالة جديدة');
        } else open();
    }

function customerPhoneField(kind) {
        var draft = state[kind];
        var field = numberField('رقم العميل', draft.phone, function (value) {
            draft.phone = value;
            if (pickedCustomers[kind] && pickedCustomers[kind].phone !== value) {
                delete pickedCustomers[kind];
                renderSelection();
            }
        });
        field.insertBefore(el('span', {class:'pick-above', text:'أو اكتب الرقم بإيدك'}), field.firstChild);
        var phoneInput = field.querySelector('input');
        var header = el('div', {class:'pick-header'});
        var selected = el('div', {class:'pick-list'});
        var panelId = phoneInput.id + '-picker';
        var toggle = el('button', {type:'button', class:'btn pick-toggle', 'aria-expanded':'false', 'aria-controls':panelId});
        var panel = el('div', {id:panelId, class:'pick-panel'});
        panel.hidden = true;
        var searchField = el('label', {class:'pick-search'});
        searchField.appendChild(el('span', {class:'sr', text:'دوّر على عميل محفوظ'}));
        var search = el('input', {type:'search', dir:'auto', autocomplete:'off', placeholder:'بالاسم أو جزء من الرقم'});
        searchField.appendChild(search);
        panel.appendChild(searchField);
        var list = el('div', {class:'pick-list'});
        var status = el('p', {class:'pick-hint', role:'status', 'aria-live':'polite'});
        panel.appendChild(status);
        panel.appendChild(list);
        header.appendChild(toggle);
        field.appendChild(header);
        field.appendChild(selected);
        field.appendChild(panel);

        function card(customer, onPick, isSelected) {
            var button = el('button', {type:'button', class:'pick-card', 'aria-pressed':isSelected?'true':'false'});
            var title = customer.title || customer.phone;
            var initial = el('span', {class:'pick-avatar', text:title.charAt(0), 'aria-hidden':'true'});
            var details = el('span', {class:'pick-info'});
            details.appendChild(el('strong', {text:title, dir:'auto'}));
            var names = [customer.name, customer.shop].filter(function (name) { return name && name !== title; });
            details.appendChild(el('span', {class:'pick-phone', text:customer.phone, dir:'ltr'}));
            if (names.length) details.appendChild(el('span', {class:'pick-meta', text:names.join(' · '), dir:'auto'}));
            if (customer.orderAge) details.appendChild(el('span', {class:'pick-meta', text:'آخر أوردر ' + customer.orderAge}));
            button.appendChild(initial);
            button.appendChild(details);
            if (customer.classLabel) button.appendChild(el('span', {class:'pick-state', text:customer.classLabel}));
            button.addEventListener('click', onPick);
            return button;
        }
        function renderSelection() {
            var customer = pickedCustomers[kind];
            toggle.textContent = customer ? 'غيّر العميل' : 'اختار عميل محفوظ';
            selected.textContent = '';
            selected.hidden = !customer;
            if (customer) {
                selected.appendChild(card(customer, togglePanel, true));
                selected.firstChild.setAttribute('aria-controls', panelId);
                selected.firstChild.setAttribute('aria-expanded', panel.hidden?'false':'true');
            }
        }
        function draw() {
            if (!field.isConnected || panel.hidden) return;
            list.textContent = '';
            if (!screensModule || !screensModule.composerCustomerMatches) {
                status.textContent = 'قائمة العملاء مش جاهزة دلوقتي. اكتب الرقم بإيدك أو جرّب تفتحها تاني.';
                return;
            }
            var results = screensModule.composerCustomerMatches(search.value, lastPickedCustomer);
            status.textContent = results.total > 6 ? 'أول ٦ نتايج. اكتب أكتر لو العميل مش ظاهر.'
                : results.total ? (search.value.trim() ? 'اختار العميل من النتايج' : 'اختار من عملاءك أو دوّر عليهم')
                : search.value.trim() ? 'مفيش عميل مطابق. جرّب اسم تاني أو اكتب الرقم بإيدك.' : 'مفيش عملاء محفوظين لسه. تقدر تكتب الرقم بإيدك.';
            results.rows.forEach(function (customer) {
                var isSelected = !!pickedCustomers[kind] && pickedCustomers[kind].phone === customer.phone;
                list.appendChild(card(customer, function () {
                    pickedCustomers[kind] = customer;
                    lastPickedCustomer = customer.phone;
                    draft.phone = phoneInput.value = customer.phone;
                    state.copy = 'idle';
                    setPanel(false);
                    refresh();
                    toggle.focus({preventScroll:true});
                }, isSelected));
            });
        }
        function setPanel(open) {
            panel.hidden = !open;
            toggle.setAttribute('aria-expanded',open?'true':'false');
            renderSelection();
            if (open) {
                if (panel.getBoundingClientRect().top > window.innerHeight * 0.55) header.scrollIntoView({block:'center'});
                search.value = '';
                if (screensModule) draw();
                else {
                    status.textContent = 'بنفتح قايمة العملاء…';
                    loadScreens().then(draw).catch(function () { screensLoading = null; draw(); });
                }
            } else list.textContent = '';
        }
        function togglePanel() { setPanel(panel.hidden); }
        toggle.addEventListener('click', togglePanel);
        search.addEventListener('input', draw);
        panel.addEventListener('keydown', function (event) { if (event.key === 'Escape') { setPanel(false); toggle.focus({preventScroll:true}); } });
        renderSelection();
        return field;
    }

function textField(labelText, value, onInput) {
        var wrap = el('div', { class: 'field' });
        var id = 'f-' + Math.random().toString(36).slice(2);
        wrap.appendChild(el('label', { text: labelText, for: id }));
        var input = el('input', { id: id, type: 'text', dir: 'auto', autocomplete: 'off', spellcheck: 'false', value: value });
        input.addEventListener('input', function () { onInput(input.value); refresh(); });
        wrap.appendChild(input);
        return wrap;
    }

function renderDay() {
        var host = document.getElementById('daybar');
        host.textContent = '';

        var dayWrap = el('div', { class: 'day' });
        var dayRow = el('div', { class: 'day-row' });
        dayRow.appendChild(el('button', {
            type: 'button',
            class: 'btn',
            text: day ? 'أنهِ اليوم' : 'ابدأ يوم',
            onclick: function () {
                if (day) endDay();
                else beginDay();
                renderForm();
                refresh();
            }
        }));
        dayRow.appendChild(el('p', {
            class: 'day-line',
            text: day ? 'يوم ' + dayLabel(day.date) + '، مفتوح من ' + timeLabel(day.startedAt) : 'مفيش يوم مفتوح'
        }));
        dayWrap.appendChild(dayRow);
        if (!day) dayWrap.appendChild(el('p', { class: 'hint', text: state.kind === 'sales' || state.kind === 'visit' ? 'ابدأ يوم عشان الترقيم يبدأ من 1، والرسالة تاخد رقمها.' : 'النوع ده مش محتاج يوم مفتوح.' }));
        if (dayNotice) dayWrap.appendChild(el('p', { class: 'day-note', text: dayNotice }));
        host.appendChild(dayWrap);
    }

function renderForm() {
        var host = document.getElementById('form');
        host.textContent = '';
        renderDay();

        if (state.kind === 'sales' || state.kind === 'visit') {
            var toggle = el('div', { class: 'toggle' });
            toggle.appendChild(el('button', {
                type: 'button', class: 'btn', 'aria-pressed': autoNumber ? 'true' : 'false',
                text: 'ترقيم تلقائي', onclick: toggleAuto
            }));
            if (!store.usable) toggle.appendChild(el('p', { class: 'warn', text: WARN }));
            host.appendChild(toggle);
        }

        if (state.kind === 'sales') {
            var orderWrap = el('div', { class: 'field' });
            if (day && autoNumber) orderWrap.appendChild(el('p', { class: 'next', text: 'الأوردر الجاي: ' + numbers.sales }));
            orderWrap.appendChild(numberField('رقم الأوردر', salesOrder(), function (value) { state.sales.order = value; }));
            host.appendChild(orderWrap);
            var visitWrap = el('div', { class: 'field' });
            if (day && autoNumber) visitWrap.appendChild(el('p', { class: 'next next-visit', text: 'الزيارة الجاية: ' + numbers.visit }));
            visitWrap.appendChild(numberField('رقم الزيارة', salesVisitNumber(), function (value) { state.sales.visit = value; }));
            host.appendChild(visitWrap);
            host.appendChild(customerPhoneField('sales'));
            host.appendChild(el('div', { class: 'phone-notes' }));
            host.appendChild(chipRow('حالة العميل', STATES, state.sales.state, function (value) { state.sales.state = value; }));
            if (state.sales.state === 'Dead') {
                host.appendChild(numberField('السنة', state.sales.deadYear, function (value) { state.sales.deadYear = value; }));
            }
            host.appendChild(chipRow('طريقة الطلب', CHANNELS, state.sales.channel, function (value) { state.sales.channel = value; }));
        } else if (state.kind === 'visit') {
            var visitWrap = el('div', { class: 'field' });
            if (day && autoNumber) visitWrap.appendChild(el('p', { class: 'next', text: 'الزيارة الجاية: ' + numbers.visit }));
            visitWrap.appendChild(numberField('رقم الزيارة', visitNumber(), function (value) { state.visit.number = value; }));
            host.appendChild(visitWrap);
            host.appendChild(customerPhoneField('visit'));
            host.appendChild(el('div', { class: 'phone-notes' }));
            host.appendChild(chipRow('النتيجة', OUTCOMES, state.visit.outcome, function (value) { state.visit.outcome = value; }));
        } else if (state.kind === 'telesales') {
            host.appendChild(customerPhoneField('telesales'));
            host.appendChild(el('div', { class: 'phone-notes' }));
            host.appendChild(chipRow('رقم التواصل', CONTACTS, state.telesales.contactShown, function (value) {
                state.telesales.contactShown = value;
                if (value !== 'yes') state.telesales.contact = '';
            }));
            if (state.telesales.contactShown === 'yes') {
                host.appendChild(numberField('رقم التواصل', state.telesales.contact, function (value) { state.telesales.contact = value; }));
            }
            host.appendChild(textField('كود العميل', state.telesales.code, function (value) { state.telesales.code = value; }));
        } else if (state.kind === 'postpone') {
            host.appendChild(numberField('رقم الأوردر', state.postpone.order, function (value) { state.postpone.order = value; }));
            host.appendChild(textField('الموقع', state.postpone.place, function (value) { state.postpone.place = value; }));
        } else if (state.kind === 'recipient') {
            var counted = state.recipient.counted !== 'no';
            var countBlock = el('div', { class: 'count-block' });
            var countRow = el('div', { class: 'count-row' });
            countRow.appendChild(el('span', { class: 'count-label', text: 'يتحسب أوردر في التقرير' }));
            var countSwitch = el('button', {
                type: 'button', class: 'sw',
                'aria-pressed': counted ? 'true' : 'false',
                'aria-label': 'يتحسب أوردر في التقرير',
                onclick: function () {
                    state.recipient.counted = counted ? 'no' : 'yes';
                    renderForm();
                    refresh();
                }
            });
            countSwitch.appendChild(el('span', { class: 'swbox', 'aria-hidden': 'true' }));
            countRow.appendChild(countSwitch);
            countBlock.appendChild(countRow);
            if (!counted) countBlock.appendChild(el('p', { class: 'count-hint', text: 'مش هيتحسب في التقرير ولا في الأرقام.' }));
            host.appendChild(countBlock);
            host.appendChild(customerPhoneField('recipient'));
            host.appendChild(el('div', { class: 'phone-notes' }));
            host.appendChild(numberField('رقم المستلم', state.recipient.receiver, function (value) { state.recipient.receiver = value; }));
            host.appendChild(numberField('رقم الطلب', state.recipient.order, function (value) { state.recipient.order = value; }));
            host.appendChild(textField('اسم الماركت (اختياري)', state.recipient.market, function (value) { state.recipient.market = value; }));
            host.appendChild(textField('المنطقة (اختياري)', state.recipient.area, function (value) { state.recipient.area = value; }));
        } else {
            host.appendChild(numberField('رقم الحساب المغلق', state.accountClose.closed, function (value) { state.accountClose.closed = value; var box=document.querySelector('.phone-notes[data-customer-slot="closed"]'); if(box) box.setAttribute('data-customer-phone',value); renderPhoneNotes(); }));
            host.appendChild(numberField('رقم الحساب الفعلي', state.accountClose.actual, function (value) { state.accountClose.actual = value; var box=document.querySelector('.phone-notes[data-customer-slot="actual"]'); if(box) box.setAttribute('data-customer-phone',value); renderPhoneNotes(); }));
            host.appendChild(textField('اسم الماركت أو المحل', state.accountClose.market, function (value) { state.accountClose.market = value; }));
            var closedNotes = el('div',{class:'phone-notes','data-customer-phone':state.accountClose.closed,'data-customer-slot':'closed'}); host.appendChild(closedNotes);
            var actualNotes = el('div',{class:'phone-notes','data-customer-phone':state.accountClose.actual,'data-customer-slot':'actual'}); host.appendChild(actualNotes);
        }
    }

function refresh() {
        var result = compose();
        var ready = result.missing.length === 0 && (!!day || (state.kind !== 'sales' && state.kind !== 'visit'));

        var nextNote = document.querySelector('.next');
        if (nextNote) {
            nextNote.textContent = state.kind === 'sales'
                ? 'الأوردر الجاي: ' + numbers.sales
                : 'الزيارة الجاية: ' + numbers.visit;
        }
        var nextVisitNote = document.querySelector('.next-visit');
        if (nextVisitNote) nextVisitNote.textContent = 'الزيارة الجاية: ' + numbers.visit;

        document.getElementById('hint').textContent = !day && (state.kind === 'sales' || state.kind === 'visit')
            ? 'ابدأ يوم الأول عشان الرسالة تاخد رقم.'
            : ready ? 'دي الرسالة زي ما هتتبعت بالظبط.' : 'كمّل: ' + result.missing.join('، ');

        var preview = document.getElementById('preview');
        preview.textContent = '';
        result.rows.forEach(function (row) {
            var line = el('div', { class: row.dim ? 'line dim' : 'line', dir: 'auto', text: row.text });
            preview.appendChild(line);
        });

        var sendRow = document.getElementById('send-row');
        sendRow.textContent = '';
        if (ready) {
            sendRow.appendChild(el('a', {
                class: 'btn primary',
                href: 'https://wa.me/?text=' + encodeURIComponent(result.text),
                target: '_blank',
                rel: 'noopener noreferrer',
                text: 'ابعتها على واتساب',
                onclick: function (event) {
                    if (isAndroid()) {
                        event.preventDefault();
                        markProduced('opened');
                        openWhatsApp(result.text, '');
                        return;
                    }
                    markProduced('opened');
                }
            }));
        } else {
            sendRow.appendChild(el('button', { type: 'button', class: 'btn primary', disabled: 'disabled', text: 'ابعتها على واتساب' }));
        }

        var copyRow = document.getElementById('copy-row');
        copyRow.textContent = '';
        var copyLabel = state.copy === 'copied' ? 'اتنسخت' : state.copy === 'failed' ? 'النسخ اتحجب' : 'انسخ الرسالة';
        var copyButton = el('button', { type: 'button', class: 'btn', text: copyLabel });
        copyButton.addEventListener('click', function () {
            /* A dead button says nothing. If the message is not complete yet,
               say what is missing instead of swallowing the tap. */
            if (!ready) { showToast(notReadyReason(result)); return; }
            copyText(result.text).then(function () {
                markProduced('copied');
                state.copy = 'copied';
                safeRefresh();
                setTimeout(function () { if (state.copy === 'copied') { state.copy = 'idle'; safeRefresh(); } }, 2400);
            }, function () {
                state.copy = 'failed';
                safeRefresh();
                setTimeout(function () { if (state.copy === 'failed') { state.copy = 'idle'; safeRefresh(); } }, 2400);
            });
        });
        copyRow.appendChild(copyButton);
        copyRow.appendChild(el('button', { type: 'button', class: 'btn ghost', text: 'رسالة جديدة', onclick: resetFields }));
        var emptyBox = document.getElementById('msg-empty');
        if (emptyBox) {
            var needsCustomer = state.kind === 'sales' || state.kind === 'visit' || state.kind === 'telesales' || state.kind === 'recipient';
            var picked = !!pickedCustomers[state.kind] || !!(state[state.kind] && state[state.kind].phone);
            emptyBox.hidden = !needsCustomer || picked;
        }
        renderVisitCard(state.kind === 'sales' && ready);
        renderPhoneNotes();
        sendToLine();
    }

function notReadyReason(result) {
        if (!day && (state.kind === 'sales' || state.kind === 'visit')) return 'ابدأ يوم الأول عشان الرسالة تاخد رقم.';
        return 'كمّل: ' + result.missing.join('، ');
    }

/* A render error must never cost him the copy: the log entry is written
   first, and the redraw is allowed to fail quietly. */
function safeRefresh() {
        try { refresh(); } catch (error) { }
    }

/* ---- the visit that rides along with a sale ---- */
function renderVisitCard(saleReady) {
        var card = document.getElementById('visit-card');
        if (!card) return;
        card.hidden = !saleReady;
        if (!saleReady) return;
        var visit = composeVisitFromSale();
        var preview = document.getElementById('visit-preview');
        preview.textContent = '';
        visit.rows.forEach(function (row) {
            preview.appendChild(el('div', { class: row.dim ? 'line dim' : 'line', dir: 'auto', text: row.text }));
        });
        var hint = document.getElementById('visit-hint');
        if (hint) {
            hint.textContent = visit.missing.length
                ? 'كمّل: ' + visit.missing.join('، ')
                : 'جاهزة من نفس الأوردر، ورقم الزيارة من عداد الزيارات لوحده.';
        }
        var row = document.getElementById('visit-copy-row');
        row.textContent = '';
        var label = state.visitCopy === 'copied' ? 'اتنسخت' : state.visitCopy === 'failed' ? 'النسخ اتحجب' : 'انسخ رسالة الزيارة';
        var button = el('button', { type: 'button', class: 'btn', text: label });
        button.addEventListener('click', function () {
            if (visit.missing.length) { showToast('كمّل: ' + visit.missing.join('، ')); return; }
            copyVisitFromSale();
        });
        row.appendChild(button);
    }

function copyVisitFromSale() {
        var visit = composeVisitFromSale();
        if (visit.missing.length) return;
        copyText(visit.text).then(function () {
            logVisitFromSale(visit);
            state.visitCopy = 'copied';
            safeRefresh();
            setTimeout(function () { if (state.visitCopy === 'copied') { state.visitCopy = 'idle'; safeRefresh(); } }, 2400);
        }, function () {
            state.visitCopy = 'failed';
            safeRefresh();
            setTimeout(function () { if (state.visitCopy === 'failed') { state.visitCopy = 'idle'; safeRefresh(); } }, 2400);
        });
    }

/* Copying the visit writes it in the log as a visit with its own number, and
   moves the visit counter past that number, so a typed bigger number carries
   the counter with it. One order still counts once: the report and the
   customer card fold a visit and a sale of the same day into one order. */
function logVisitFromSale(visit) {
        var used = Number(visit.number);
        if (!visit.number || !isFinite(used) || used < 0) return;
        var now = Date.now();
        var already = log.some(function (item) {
            return item && item.text === visit.text && item.kind === 'visit' &&
                !item.cancelled && (now - Date.parse(item.at)) < 10 * 60 * 1000;
        });
        if (already) return;
        if (state.sales.visit === '') state.sales.visit = visit.number;
        numbers.visit = Math.max(numbers.visit, used + 1);
        store.set(NUMBERS_KEY, numbers);
        addLogEntry(visit.text, visit.number, 'copied', {
            kind: 'visit',
            label: KIND_LABEL.visit,
            phone: visit.phone,
            outcome: visit.outcome
        });
    }

/* ---- the other screens (customers, leads, report, log, notes) ----
       They live in composer-screens.js, which the service worker precaches, and
       are fetched the first time one of those screens is opened. */
    var screensModule = null;
    var screensLoading = null;

    function loadScreens() {
        if (screensModule) return Promise.resolve(screensModule);
        if (screensLoading) return screensLoading;
        screensLoading = new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            var buildMeta = document.querySelector('meta[name="sendgo-build"]');
            var buildTag = buildMeta ? buildMeta.getAttribute('content') : '';
            script.src = 'composer-screens.js' + (buildTag ? '?v=' + encodeURIComponent(buildTag) : '');
            script.async = true;
            script.onload = function () {
                if (!window.__sendgoScreens) { reject(new Error('screens module missing')); return; }
                try {
                    screensModule = window.__sendgoScreens(S);
                    resolve(screensModule);
                } catch (error) { reject(error); }
            };
            script.onerror = function () { reject(new Error('screens module did not load')); };
            document.head.appendChild(script);
        });
        return screensLoading;
    }

    var loadTimer = null;

    function loadStateEls() {
        return {
            box: document.getElementById('loadstate'),
            text: document.getElementById('loadstate-text'),
            retry: document.getElementById('loadstate-retry'),
            dot: document.getElementById('loadstate-dot')
        };
    }

    function liftLoadState(box) {
        if (box && box.parentElement && box.parentElement !== document.body) document.body.appendChild(box);
    }

    function showLoading() {
        var u = loadStateEls();
        if (!u.box) return;
        liftLoadState(u.box);
        if (u.dot) u.dot.hidden = false;
        if (u.retry) u.retry.hidden = true;
        if (u.text) { u.text.classList.remove('is-error'); u.text.textContent = 'بنجهّز الشاشة…'; }
        u.box.hidden = false;
    }

    function showLoadError() {
        var u = loadStateEls();
        if (!u.box) return;
        liftLoadState(u.box);
        if (u.dot) u.dot.hidden = true;
        if (u.text) { u.text.classList.add('is-error'); u.text.textContent = 'مش قادر أحمّل شاشات الأداة. بياناتك زي ما هي، بس الشاشة دي محتاجة الملف يتحمّل. اتأكد إن النت شغال وجرّب تاني.'; }
        if (u.retry) u.retry.hidden = false;
        u.box.hidden = false;
    }

    function hideLoadState() {
        var u = loadStateEls();
        if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
        if (u.box) u.box.hidden = true;
    }

    function ensureScreens(after) {
        if (screensModule) { if (after) after(screensModule); return; }
        if (loadTimer) { clearTimeout(loadTimer); loadTimer = null; }
        loadTimer = setTimeout(showLoading, 180);
        loadScreens().then(function (module) {
            hideLoadState();
            if (after) after(module);
        }).catch(function () {
            screensLoading = null;
            hideLoadState();
            showLoadError();
        });
    }

    var S = {};
    Object.defineProperty(S, 'KINDS', { get: function () { return KINDS; }, set: function (value) { KINDS = value; } });
    Object.defineProperty(S, 'STATES', { get: function () { return STATES; }, set: function (value) { STATES = value; } });
    Object.defineProperty(S, 'CHANNELS', { get: function () { return CHANNELS; }, set: function (value) { CHANNELS = value; } });
    Object.defineProperty(S, 'OUTCOMES', { get: function () { return OUTCOMES; }, set: function (value) { OUTCOMES = value; } });
    Object.defineProperty(S, 'CONTACTS', { get: function () { return CONTACTS; }, set: function (value) { CONTACTS = value; } });
    Object.defineProperty(S, 'EASTERN', { get: function () { return EASTERN; }, set: function (value) { EASTERN = value; } });
    Object.defineProperty(S, 'PERSIAN', { get: function () { return PERSIAN; }, set: function (value) { PERSIAN = value; } });
    Object.defineProperty(S, 'GAP', { get: function () { return GAP; }, set: function (value) { GAP = value; } });
    Object.defineProperty(S, 'NUMBERS_KEY', { get: function () { return NUMBERS_KEY; }, set: function (value) { NUMBERS_KEY = value; } });
    Object.defineProperty(S, 'AUTO_KEY', { get: function () { return AUTO_KEY; }, set: function (value) { AUTO_KEY = value; } });
    Object.defineProperty(S, 'DAY_KEY', { get: function () { return DAY_KEY; }, set: function (value) { DAY_KEY = value; } });
    Object.defineProperty(S, 'MONTHS', { get: function () { return MONTHS; }, set: function (value) { MONTHS = value; } });
    Object.defineProperty(S, 'WARN', { get: function () { return WARN; }, set: function (value) { WARN = value; } });
    Object.defineProperty(S, 'store', { get: function () { return store; }, set: function (value) { store = value; } });
    Object.defineProperty(S, 'numbers', { get: function () { return numbers; }, set: function (value) { numbers = value; } });
    Object.defineProperty(S, 'autoNumber', { get: function () { return autoNumber; }, set: function (value) { autoNumber = value; } });
    Object.defineProperty(S, 'day', { get: function () { return day; }, set: function (value) { day = value; } });
    Object.defineProperty(S, 'dayNotice', { get: function () { return dayNotice; }, set: function (value) { dayNotice = value; } });
    Object.defineProperty(S, 'NOTES_KEY', { get: function () { return NOTES_KEY; }, set: function (value) { NOTES_KEY = value; } });
    Object.defineProperty(S, 'notes', { get: function () { return notes; }, set: function (value) { notes = value; } });
    Object.defineProperty(S, 'editingNote', { get: function () { return editingNote; }, set: function (value) { editingNote = value; } });
    Object.defineProperty(S, 'notesByPhoneCache', { get: function () { return notesByPhoneCache; }, set: function (value) { notesByPhoneCache = value; } });
    Object.defineProperty(S, 'invalidateNoteIndex', { get: function () { return invalidateNoteIndex; } });
    Object.defineProperty(S, 'notesForPhoneFast', { get: function () { return notesForPhoneFast; } });
    Object.defineProperty(S, 'screenInitialized', { get: function () { return screenInitialized; }, set: function (value) { screenInitialized = value; } });
    Object.defineProperty(S, 'logDirty', { get: function () { return logDirty; }, set: function (value) { logDirty = value; } });
    Object.defineProperty(S, 'notesDirty', { get: function () { return notesDirty; }, set: function (value) { notesDirty = value; } });
    Object.defineProperty(S, 'reportDirty', { get: function () { return reportDirty; }, set: function (value) { reportDirty = value; } });
    Object.defineProperty(S, 'customersDirty', { get: function () { return customersDirty; }, set: function (value) { customersDirty = value; } });
    Object.defineProperty(S, 'saveNotes', { get: function () { return saveNotes; } });
    Object.defineProperty(S, 'newNoteId', { get: function () { return newNoteId; } });
    Object.defineProperty(S, 'pad2', { get: function () { return pad2; } });
    Object.defineProperty(S, 'clockLabel', { get: function () { return clockLabel; } });
    Object.defineProperty(S, 'noteWhen', { get: function () { return noteWhen; } });
    Object.defineProperty(S, 'hasReminder', { get: function () { return hasReminder; } });
    Object.defineProperty(S, 'STATE_META', { get: function () { return STATE_META; }, set: function (value) { STATE_META = value; } });
    Object.defineProperty(S, 'noteState', { get: function () { return noteState; } });
    Object.defineProperty(S, 'confirmActionCallback', { get: function () { return confirmActionCallback; }, set: function (value) { confirmActionCallback = value; } });
    Object.defineProperty(S, 'confirmDestructive', { get: function () { return confirmDestructive; } });
    Object.defineProperty(S, 'toast', { get: function () { return showToast; } });
    Object.defineProperty(S, 'isAndroid', { get: function () { return isAndroid; } });
    Object.defineProperty(S, 'whatsappTargets', { get: function () { return whatsappTargets; } });
    Object.defineProperty(S, 'openWhatsApp', { get: function () { return openWhatsApp; } });
    Object.defineProperty(S, 'LOG_KEY', { get: function () { return LOG_KEY; }, set: function (value) { LOG_KEY = value; } });
    Object.defineProperty(S, 'CUSTOMER_RECORDS_KEY', { get: function () { return CUSTOMER_RECORDS_KEY; } });
    Object.defineProperty(S, 'DELETED_CUSTOMERS_KEY', { get: function () { return DELETED_CUSTOMERS_KEY; } });
    Object.defineProperty(S, 'customerRecords', { get: function () { return customerRecords; }, set: function (value) { customerRecords = value; } });
    Object.defineProperty(S, 'saveCustomerRecords', { get: function () { return saveCustomerRecords; } });
    Object.defineProperty(S, 'customerNumbersIn', { get: function () { return customerNumbersIn; } });
    Object.defineProperty(S, 'accountPair', { get: function () { return accountPair; } });
    Object.defineProperty(S, 'customerAliases', { get: function () { return customerAliases; } });
    Object.defineProperty(S, 'canonicalPhone', { get: function () { return canonicalPhone; } });
    Object.defineProperty(S, 'migrateLogCustomers', { get: function () { return migrateLogCustomers; } });
    Object.defineProperty(S, 'LOG_DAYS', { get: function () { return LOG_DAYS; }, set: function (value) { LOG_DAYS = value; } });
    Object.defineProperty(S, 'log', { get: function () { return log; }, set: function (value) { log = value; } });
    Object.defineProperty(S, 'KIND_LABEL', { get: function () { return KIND_LABEL; }, set: function (value) { KIND_LABEL = value; } });
    Object.defineProperty(S, 'pruneLog', { get: function () { return pruneLog; } });
    Object.defineProperty(S, 'currentPhone', { get: function () { return currentPhone; } });
    Object.defineProperty(S, 'addLogEntry', { get: function () { return addLogEntry; } });
    Object.defineProperty(S, 'customerCache', { get: function () { return customerCache; }, set: function (value) { customerCache = value; } });
    Object.defineProperty(S, 'customerDirty', { get: function () { return customerDirty; }, set: function (value) { customerDirty = value; } });
    Object.defineProperty(S, 'invalidateCustomers', { get: function () { return invalidateCustomers; } });
    Object.defineProperty(S, 'renderAttachedNote', { get: function () { return renderAttachedNote; } });
    Object.defineProperty(S, 'parseLogText', { get: function () { return parseLogText; } });
    Object.defineProperty(S, 'entryMeta', { get: function () { return entryMeta; } });
    Object.defineProperty(S, 'orderCount', { get: function () { return orderCount; } });
    Object.defineProperty(S, 'countKind', { get: function () { return countKind; } });
    Object.defineProperty(S, 'todayEntries', { get: function () { return todayEntries; } });
    Object.defineProperty(S, 'dayStartedLabel', { get: function () { return dayStartedLabel; } });
    Object.defineProperty(S, 'normalizeLogItem', { get: function () { return normalizeLogItem; } });
    Object.defineProperty(S, 'normalizeDigits', { get: function () { return normalizeDigits; } });
    Object.defineProperty(S, 'notesForNumber', { get: function () { return notesForNumber; } });
    Object.defineProperty(S, 'renderPhoneNotes', { get: function () { return renderPhoneNotes; } });
    Object.defineProperty(S, 'setScreen', { get: function () { return setScreen; } });
    Object.defineProperty(S, 'renderHome', { get: function () { return renderHome; } });
    Object.defineProperty(S, 'markScreen', { get: function () { return function (name) { currentScreen = name; markActive(name); }; } });
    Object.defineProperty(S, 'state', { get: function () { return state; }, set: function (value) { state = value; } });
    Object.defineProperty(S, 'produced', { get: function () { return produced; }, set: function (value) { produced = value; } });
    Object.defineProperty(S, 'onlyDigits', { get: function () { return onlyDigits; } });
    Object.defineProperty(S, 'el', { get: function () { return el; } });
    Object.defineProperty(S, 'salesOrder', { get: function () { return salesOrder; } });
    Object.defineProperty(S, 'visitNumber', { get: function () { return visitNumber; } });
    Object.defineProperty(S, 'todayKey', { get: function () { return todayKey; } });
    Object.defineProperty(S, 'dayLabel', { get: function () { return dayLabel; } });
    Object.defineProperty(S, 'timeLabel', { get: function () { return timeLabel; } });
    Object.defineProperty(S, 'beginDay', { get: function () { return beginDay; } });
    Object.defineProperty(S, 'endDay', { get: function () { return endDay; } });
    Object.defineProperty(S, 'compose', { get: function () { return compose; } });
    Object.defineProperty(S, 'copyText', { get: function () { return copyText; } });
    Object.defineProperty(S, 'markProduced', { get: function () { return markProduced; } });
    Object.defineProperty(S, 'startFromCustomer', { get: function () { return startFromCustomer; } });
    S.navigate = goTo;
    Object.defineProperty(S, 'setKind', { get: function () { return setKind; } });
    Object.defineProperty(S, 'resetFields', { get: function () { return resetFields; } });
    Object.defineProperty(S, 'toggleAuto', { get: function () { return toggleAuto; } });
    Object.defineProperty(S, 'bindKinds', { get: function () { return bindKinds; } });
    Object.defineProperty(S, 'syncKinds', { get: function () { return syncKinds; } });
    Object.defineProperty(S, 'renderKinds', { get: function () { return renderKinds; } });
    Object.defineProperty(S, 'chipRow', { get: function () { return chipRow; } });
    Object.defineProperty(S, 'numberField', { get: function () { return numberField; } });
    Object.defineProperty(S, 'textField', { get: function () { return textField; } });
    Object.defineProperty(S, 'renderDay', { get: function () { return renderDay; } });
    Object.defineProperty(S, 'renderForm', { get: function () { return renderForm; } });
    Object.defineProperty(S, 'refresh', { get: function () { return refresh; } });

    /* ---------- shell: the bar, the drawer, the home screen ----------
   The home screen reads only what the core already keeps: the day, the log,
   the notes and the shortages file. Nothing is written here. */
var SECS = [
    { k: 'home', n: 'الرئيسية', g: 'home' },
    { k: 'messages', n: 'الرسائل', g: 'work' },
    { k: 'shortages', n: 'النواقص', g: 'work' },
    { k: 'customers', n: 'العملاء', g: 'work' },
    { k: 'appointments', n: 'المواعيد', g: 'work', tag: 'جديد' },
    { k: 'map', n: 'الخريطة', g: 'work', tag: 'جديد' },
    { k: 'log', n: 'سجل اليوم', g: 'work' },
    { k: 'notes', n: 'ملاحظاتي', g: 'data' },
    { k: 'report', n: 'التقرير', g: 'data' },
    { k: 'prices', n: 'الأسعار', g: 'data' }
];

var SICO = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.8V20h13V9.8"/></svg>',
    messages: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5h16v11H9.5L4 20.5z"/></svg>',
    shortages: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5 22 20H2z"/><path d="M12 9.5v4.5"/><path d="M12 17h.01"/></svg>',
    customers: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 6.2a3 3 0 0 1 0 5.6"/><path d="M18 20c0-2.3-.9-4.3-2.3-5.6"/></svg>',
    appointments: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 9.5h17"/><path d="M8 3.5V6"/><path d="M16 3.5V6"/><path d="M8 13.5h.01"/><path d="M12 13.5h.01"/><path d="M16 13.5h.01"/><path d="M8 17h.01"/><path d="M12 17h.01"/></svg>',
    map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3.5 3.5 5.5v15L9 18.5l6 2 5.5-2v-15l-5.5 2z"/><path d="M9 3.5v15"/><path d="M15 5.5v15"/></svg>',
    log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
    notes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3.5h8.5L19 8v12.5H6z"/><path d="M14 3.5V8h4.5"/><path d="M9 12h7"/><path d="M9 15.5h5"/></svg>',
    report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V4"/><path d="M4 20h16"/><path d="M8.5 20v-6"/><path d="M13 20V8"/><path d="M17.5 20v-9"/></svg>',
    prices: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 12.2 11 4.7h8.3V13L11.8 20.5z"/><path d="M15.6 8.4h.01"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.56V21a2 2 0 1 1-4 0v-.11a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1H3a2 2 0 1 1 0-4h.11A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.56V3a2 2 0 1 1 4 0v.11a1.7 1.7 0 0 0 1 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.56 1H21a2 2 0 1 1 0 4h-.11a1.7 1.7 0 0 0-1.49 1Z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>'
};

function arNum(value) {
    return String(value);
}

// one word for one, two for two, the plural for the rest — never "١ أوردرات"
function arWord(n, one, two, many) {
    n = Number(n) || 0;
    return arNum(n) + ' ' + (n === 1 ? one : n === 2 ? two : many);
}

function setWord(id, n, one, two, many) {
    var el = document.getElementById(id);
    if (!el) return;
    n = Number(n) || 0;
    el.textContent = n === 1 ? one : n === 2 ? two : many;
}

function localDayKey(iso) {
    var when = new Date(iso);
    if (isNaN(when.getTime())) return '';
    return when.getFullYear() + '-' + pad2(when.getMonth() + 1) + '-' + pad2(when.getDate());
}

function todayEntries() {
    var key = todayKey(), list = [];
    (log || []).forEach(function (item) { if (localDayKey(item.at) === key) list.push(item); });
    list.sort(function (a, b) { return new Date(b.at) - new Date(a.at); });
    return list;
}

function orderCount(list) {
    var total = 0;
    list.forEach(function (item) {
        var kind = String(item.kind || item.label || '');
        if (/sales/i.test(kind) && !/tele/i.test(kind)) total += 1;
        else if (/recipient/i.test(kind) && item.counted !== 'no') total += 1;
    });
    return total;
}

function countKind(list, pattern) {
    var total = 0;
    list.forEach(function (item) { if (pattern.test(String(item.kind || item.label || ''))) total += 1; });
    return total;
}

function openShortageCount() {
    var stored = store.get('sendgo-shortages.v1', null);
    if (!stored || typeof stored !== 'object') return 0;
    var app = Array.isArray(stored.app) ? stored.app.length : 0;
    var ours = Array.isArray(stored.ours) ? stored.ours.length : 0;
    return app + ours;
}

/* المواعيد due: today's and the ones that already passed and are still there.
   The core only counts them, straight from the same key the section keeps. */
function dueAppointmentsCount() {
    var list = store.get('sendgo-appointments.v1', []);
    if (!Array.isArray(list)) return 0;
    var today = todayKey();
    var total = 0;
    list.forEach(function (item) {
        if (item && typeof item.date === 'string' && item.date && item.date <= today) total += 1;
    });
    return total;
}

function waitingNoteCount() {
    var total = 0;
    (notes || []).forEach(function (note) {
        if (note.status !== 'done' && note.status !== 'cancelled') total += 1;
    });
    return total;
}

function todayLine() {
    /* أرقام لاتينية: ar-EG بترجّع أرقام عربية-هندية والخمسة فيها بتتقري صفر */
    try {
        return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
    } catch (error) { return dayLabel(todayKey()); }
}

function dayStartedLabel() {
    if (!day || !day.startedAt) return '';
    var label = timeLabel(day.startedAt);
    return label ? 'مفتوح من ' + arNum(label) : '';
}

/* ---------- the clock and the day counter ---------- */
/* The clock reads the phone's own time, formatted like every other time in the
   app, and repaints once a minute on the minute boundary: one timeout that
   re-arms itself, never a per-second timer. Coming back to the app repaints
   straight away, so it is never showing the minute he left. */
function headerClockLabel() {
    var when = new Date();
    var hours = when.getHours();
    var hour12 = hours % 12 === 0 ? 12 : hours % 12;
    return hour12 + ':' + String(when.getMinutes()).padStart(2, '0') + ' ' + (hours < 12 ? 'ص' : 'م');
}

/* The counter is measured from the start time kept in the day record, so a
   closed app shows the true elapsed time, not the time the screen was open.
   Hours, minutes and seconds, straight from the clock: nothing counts inside
   the app, it only reads the difference again on every tick. It never prints a
   negative or a day-long number: a stale day is replaced on open, and anything
   past a day is treated as not worth showing. */
function elapsedLabel() {
    if (!day || !day.startedAt) return '';
    var started = new Date(day.startedAt).getTime();
    if (isNaN(started)) return '';
    var total = Math.floor((Date.now() - started) / 1000);
    if (total < 0) total = 0;
    if (total > 86400) return '';
    var hours = Math.floor(total / 3600);
    var minutes = Math.floor((total % 3600) / 60);
    var seconds = total % 60;
    return arNum(hours + ':' + String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0'));
}

function paintClock() {
    var el = document.getElementById('m-clock-t');
    if (!el) return;
    var text = headerClockLabel();
    if (el.textContent !== text) el.textContent = text;
}

function paintElapsed() {
    var el = document.getElementById('home-elapsed');
    if (!el) return;
    var text = elapsedLabel();
    if (!text) { el.hidden = true; return; }
    var slot = el.querySelector('.t');
    if (slot && slot.textContent !== text) slot.textContent = text;
    el.hidden = false;
}

var clockTimer = null;
var elapsedTimer = null;

function stopTickers() {
    if (clockTimer) { clearTimeout(clockTimer); clockTimer = null; }
    if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null; }
}

function armClock() {
    if (clockTimer) clearTimeout(clockTimer);
    var wait = 60000 - (Date.now() % 60000) + 15;
    clockTimer = setTimeout(function () { paintClock(); armClock(); }, wait);
}

/* The counter ticks on the wall second, one second at a time. */
function armElapsed() {
    if (elapsedTimer) clearTimeout(elapsedTimer);
    var wait = 1000 - (Date.now() % 1000) + 10;
    elapsedTimer = setTimeout(function () { paintElapsed(); armElapsed(); }, wait);
}

/* Nothing ticks while the app is in the background. */
function startTickers() {
    stopTickers();
    if (document.hidden) return;
    paintClock();
    armClock();
    if (typeof currentScreen === 'undefined' || currentScreen === 'home') {
        paintElapsed();
        armElapsed();
    }
}

/* ---------- the drawer ---------- */
function drawerRow(sec) {
    return '<button type="button" class="mi" data-sec="' + sec.k + '" data-name="' + sec.n + '">'
        + '<span class="ico">' + SICO[sec.k] + '</span><span class="lab">' + sec.n + (sec.tag ? ' <span class="tag">' + sec.tag + '</span>' : '') + '</span>'
        + '<span class="cnt" data-cnt="' + sec.k + '" hidden></span></button>';
}

function buildDrawer() {
    var nav = drawerRow(SECS[0]) + '<p class="mgrp">الشغل اليومي</p>';
    SECS.filter(function (sec) { return sec.g === 'work'; }).forEach(function (sec) { nav += drawerRow(sec); });
    nav += '<p class="mgrp">بياناتك</p>';
    SECS.filter(function (sec) { return sec.g === 'data'; }).forEach(function (sec) { nav += drawerRow(sec); });
    nav += '<p class="mnone" id="mnone" hidden>مفيش قسم بالاسم ده.</p>';

    var wrap = document.createElement('div');
    wrap.id = 'mwrap';
    wrap.innerHTML = '<div class="mscrim" id="mscrim"></div><aside class="mdrawer" id="mdrawer" aria-label="الأقسام">'
        + '<div class="md-head"><div class="mday">'
        + '<div class="mday-top"><span class="dt" id="mday-date"></span><span class="st"><em></em><span id="mday-state"></span></span></div>'
        + '<div class="mstats"><div class="mstat"><b id="mday-visits">٠</b><span id="mday-visits-l">زيارات</span></div>'
        + '<div class="mstat"><b id="mday-orders">٠</b><span id="mday-orders-l">أوردرات</span></div>'
        + '<div class="mstat"><b id="mday-short">٠</b><span id="mday-short-l">نواقص مفتوحة</span></div></div>'
        + '<button type="button" class="mdaybtn" id="mdaybtn">ابدأ يوم</button></div>'
        + '<div class="msearch" id="msearch"><span class="sico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg></span>'
        + '<input id="msearchinput" type="search" dir="auto" autocomplete="off" placeholder="دوّر على قسم"><button type="button" class="clr" id="mclear">✕</button></div>'
        + '</div><div class="md-nav" id="mdnav"><div class="msres" id="msres" hidden></div>' + nav + '</div>'
        + '<div class="md-foot"><button type="button" class="mi" id="themerow" aria-pressed="false"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z"/></svg></span><span class="lab">الوضع الليلي</span><span class="tsw" aria-hidden="true"></span></button><button type="button" class="mi" data-sec="settings" data-name="الإعدادات"><span class="ico">' + SICO.settings + '</span><span class="lab">الإعدادات</span></button></div>'
        + '</aside>';
    document.body.appendChild(wrap);
}

function openDrawer() {
    document.body.classList.add('mopen');
    var burger = document.getElementById('mburger');
    if (burger) burger.setAttribute('aria-expanded', 'true');
    fillDrawer();
}

function closeDrawer() {
    document.body.classList.remove('mopen');
    var burger = document.getElementById('mburger');
    if (burger) burger.setAttribute('aria-expanded', 'false');
}

function fillDrawer() {
    var entries = todayEntries();
    var dateEl = document.getElementById('mday-date');
    if (dateEl) dateEl.textContent = todayLine();
    var stateEl = document.getElementById('mday-state');
    if (stateEl) stateEl.textContent = day ? 'اليوم مفتوح' : 'مفيش يوم مفتوح';
    var btn = document.getElementById('mdaybtn');
    if (btn) btn.textContent = day ? 'أنهِ اليوم' : 'ابدأ يوم';
    var visitsN = countKind(entries, /visit/i);
    var visits = document.getElementById('mday-visits');
    if (visits) visits.textContent = arNum(visitsN);
    setWord('mday-visits-l', visitsN, 'زيارة', 'زيارتين', 'زيارات');
    var ordersN = orderCount(entries);
    var orders = document.getElementById('mday-orders');
    if (orders) orders.textContent = arNum(ordersN);
    setWord('mday-orders-l', ordersN, 'أوردر', 'أوردرين', 'أوردرات');
    var shortN = openShortageCount();
    var short = document.getElementById('mday-short');
    if (short) short.textContent = arNum(shortN);
    setWord('mday-short-l', shortN, 'ناقص مفتوح', 'ناقصين مفتوحين', 'نواقص مفتوحة');
    setCount('shortages', openShortageCount());
    setCount('notes', waitingNoteCount());
    setCount('log', entries.length);
    setCount('customers', ownedCustomerCount());
    setCount('appointments', dueAppointmentsCount());
    markActive(currentScreen);
}

function setCount(sec, value) {
    var pill = document.querySelector('.mi[data-sec="' + sec + '"] .cnt');
    if (!pill) return;
    pill.textContent = value > 0 ? arNum(value) : '';
    pill.hidden = !(value > 0);
}

function markActive(name) {
    var items = document.querySelectorAll('.mi[data-sec]');
    for (var i = 0; i < items.length; i += 1) {
        var sec = items[i].getAttribute('data-sec');
        if (sec === name) items[i].classList.add('on');
        else items[i].classList.remove('on');
    }
}

/* ---------- the home screen ---------- */
function homeReminderRows() {
    var now = Date.now();
    var upcoming = [], past = [];
    notes.forEach(function (note) {
        if (!note || note.status === 'done' || note.status === 'cancelled') return;
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(note.date || ''));
        if (!m || !note.time) return;
        var parts = String(note.time).split(':');
        var when = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(parts[0] || 0), Number(parts[1] || 0)).getTime();
        if (!isFinite(when)) return;
        var isReturn = note.reminder === true || String(note.text || '').indexOf('رجّعلي ') === 0;
        var row = { text: String(note.text || ''), at: when, date: String(note.date), time: String(note.time), day: m[3] + '/' + m[2], dayAr: isReturn ? arNum(dayLabel(String(note.date))) : '', isReturn: isReturn };
        if (when >= now) upcoming.push(row); else past.push(row);
    });
    upcoming.sort(function (a, b) { return a.at - b.at; });
    past.sort(function (a, b) { return b.at - a.at; });
    return { upcoming: upcoming, past: past };
}

function homeReminderLine(row, kind) {
    var clock = row.isReturn ? '' : clockLabel(row.time);
    var when = row.date === todayKey() ? 'النهاردة' : (row.isReturn && row.dayAr ? row.dayAr : row.day);
    var label = (kind === 'past' ? 'فات · ' : '') + when + (clock ? ' ' + clock : '');
    return '<div class="rem"><span class="rem-when' + (kind === 'past' ? '' : ' now') + '">' + label + '</span>'
        + '<span class="rem-text">' + row.text + '</span></div>';
}

/* The home screen is a dashboard: the two things he does most (a message and a
   customer) get the big blocks, everything else stays small underneath. */
function renderHome() {
    var host = document.getElementById('screen-home');
    if (!host) return;
    var entries = todayEntries();
    var visits = countKind(entries, /visit/i);
    var orders = orderCount(entries);
    var customers = ownedCustomerCount();
    var rem = homeReminderRows();
    var remTotal = rem.upcoming.length + rem.past.length;
    var started = day ? dayStartedLabel() : '';
    var activeKind = state && state.kind ? state.kind : 'sales';
    var kinds = KINDS.filter(function (kind) { return kind.value !== 'account-close'; }).map(function (kind) {
        return '<button type="button" class="chip" aria-pressed="' + (kind.value === activeKind ? 'true' : 'false') + '" data-kind="' + kind.value + '">' + kind.label + '</button>';
    }).join('');
    /* Six buttons, three rows of two, all the same size: اغلاق حساب عميل takes
       the empty cell next to تغير المستلم instead of a row of its own. */
    kinds += '<button type="button" class="chip" id="home-close-account">اغلاق حساب عميل</button>';
    var reminders = '';
    var shown = [];
    if (rem.upcoming.length) { reminders += homeReminderLine(rem.upcoming[0], 'next'); shown.push(rem.upcoming[0]); }
    var nextReturn = rem.upcoming.filter(function (row) { return row.isReturn && shown.indexOf(row) < 0; })[0];
    if (nextReturn) { reminders += homeReminderLine(nextReturn, 'next'); shown.push(nextReturn); }
    if (rem.past.length) reminders += homeReminderLine(rem.past[0], 'past');
    // The due appointments get their own card under the day card now, so the
    // reminders card stays about notes and does not say the same count twice.
    var dueAppts = dueAppointmentsCount();
    // two unbreakable halves, so a narrow phone wraps between them instead of
    // dropping «فاتوا» alone on a line.
    var apptLine = dueAppts
        ? '<span>' + arWord(dueAppts, 'موعد', 'موعدين', 'مواعيد') + ' مستنياك</span> · <span>النهاردة أو فاتوا</span>'
        : 'مفيش مواعيد مستنياك';
    if (!remTotal) reminders = '<p class="dash-empty">مفيش تذكيرات دلوقتي.</p>';

    host.innerHTML = ''
        + '<section class="card">'
        +   '<p class="state"><em class="dot"></em><span class="state-text">' + (day ? (started ? 'اليوم ' + started : 'اليوم مفتوح') : 'مفيش يوم مفتوح') + '</span>'
        +     (day ? '<span class="dayelapsed" id="home-elapsed" hidden><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg><span class="t"></span></span>' : '')
        +   '</p>'
        +   '<p class="muted">' + arNum(orders) + ' أوردر · ' + arNum(visits) + ' زيارة النهاردة</p>'
        +   '<button type="button" class="btn primary" id="home-day">' + (day ? 'أنهِ اليوم' : 'ابدأ يوم') + '</button>'
        + '</section>'
        + '<section class="card home-appt">'
        +   '<button type="button" class="apx" data-go="appointments">'
        +     '<span class="apx-ico" aria-hidden="true">' + SICO.appointments + '</span>'
        +     '<span class="apx-main"><span class="apx-t">المواعيد</span><span class="apx-s">' + apptLine + '</span></span>'
        +     '<span class="apx-go" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 5-7 7 7 7"/></svg></span>'
        +   '</button>'
        + '</section>'
        + '<section class="card">'
        +   '<div class="card-head"><span class="card-title">ابدأ رسالة</span></div>'
        +   '<div class="chips">' + kinds + '</div>'
        + '</section>'
        + '<section class="card">'
        +   '<div class="card-head"><span class="card-title">العملاء</span><span class="count">' + arNum(customers) + '</span></div>'
        +   '<div class="row">'
        +     '<button type="button" class="btn" id="home-new-customer">عميل جديد</button>'
        +     '<button type="button" class="btn" id="home-new-lead">مهتم جديد</button>'
        +   '</div>'
        +   '<button type="button" class="link" id="home-all-customers">كل العملاء · ' + arNum(customers) + '</button>'
        + '</section>'
        + '<div class="row ghost3">'
        +   '<button type="button" class="btn ghost" id="home-paste">الصق النواقص</button>'
        +   '<button type="button" class="btn ghost" id="home-report">جهّز التقرير</button>'
        +   '<button type="button" class="btn ghost" id="home-note">ملاحظة جديدة</button>'
        + '</div>'
        + '<section class="card">'
        +   '<div class="card-head"><span class="card-title">التذكيرات</span><span class="count">' + arNum(remTotal) + '</span></div>'
        +   reminders
        + '</section>'
        + '<div class="row">'
        +   '<button type="button" class="btn" data-go="log">سجل اليوم</button>'
        +   '<button type="button" class="btn" data-go="prices">الأسعار</button>'
        + '</div>';

    paintElapsed();

    var dayBtn = document.getElementById('home-day');
    if (dayBtn) dayBtn.addEventListener('click', function () {
        var real = document.querySelector('#daybar button');
        if (real) real.click();
        renderHome();
        fillDrawer();
    });
    Array.prototype.forEach.call(host.querySelectorAll('.chip[data-kind]'), function (button) {
        button.addEventListener('click', function () {
            setKind(button.getAttribute('data-kind'));
            setScreen('messages');
        });
    });
    var closeAccount = document.getElementById('home-close-account');
    if (closeAccount) closeAccount.addEventListener('click', function () {
        setKind('account-close');
        setScreen('messages');
    });
    var newCustomer = document.getElementById('home-new-customer');
    if (newCustomer) newCustomer.addEventListener('click', function () {
        setScreen('customers');
        ensureScreens(function (module) { module.openCustomerEditor(''); });
    });
    var newLead = document.getElementById('home-new-lead');
    if (newLead) newLead.addEventListener('click', function () {
        setScreen('customers');
        ensureScreens(function () {
            var lead = document.getElementById('lead-new');
            if (lead) lead.click();
        });
    });
    var allCustomers = document.getElementById('home-all-customers');
    if (allCustomers) allCustomers.addEventListener('click', function () {
        if (screensModule && screensModule.showCustomerSection) screensModule.showCustomerSection('customers');
        goTo('customers');
    });
    var paste = document.getElementById('home-paste');
    if (paste) paste.addEventListener('click', function () {
        setScreen('shortages');
        ensureScreens(function () {
            var button = document.getElementById('sh-paste');
            if (button) button.click();
        });
    });
    var report = document.getElementById('home-report');
    if (report) report.addEventListener('click', function () {
        setScreen('report');
        ensureScreens(function () {
            var modes = document.querySelectorAll('#report-modes .btn');
            if (modes[0] && modes[0].getAttribute('aria-pressed') !== 'true') modes[0].click();
            var auto = document.querySelector('#report-auto .btn.primary');
            if (auto) auto.click();
        });
    });
    var note = document.getElementById('home-note');
    if (note) note.addEventListener('click', function () {
        setScreen('notes');
        ensureScreens(function () {
            var input = document.getElementById('note-input');
            if (input) { try { input.focus(); } catch (error) {} }
        });
    });
    var links = host.querySelectorAll('[data-go]');
    for (var i = 0; i < links.length; i += 1) {
        links[i].addEventListener('click', function () { goTo(this.getAttribute('data-go')); });
    }
}

function goTo(name) {
    closeOverlays();
    if (name === 'prices') {
        var prices = document.getElementById('prices-open');
        if (prices) prices.click();
        return;
    }
    setScreen(name);
}

var currentScreen = 'home';

function shellSync(name) {
    currentScreen = name;
    document.body.setAttribute('data-screen', name);
    var title = document.getElementById('m-title');
    var sec = SECS.filter(function (item) { return item.k === name; })[0];
    if (title) title.textContent = sec ? sec.n : 'sendgo';
    var dateEl = document.getElementById('m-date');
    if (dateEl) dateEl.textContent = todayLine();
    markActive(name);
    var clock = document.getElementById('m-clock-t');
    if (clock) clock.hidden = false;
    var homeBtn = document.getElementById('m-home');
    if (homeBtn) {
        if (name === 'home') homeBtn.setAttribute('aria-current', 'page');
        else homeBtn.removeAttribute('aria-current');
    }
    if (name === 'home') renderHome();
    startTickers();
}

/* ---------- night mode ---------- */
var THEME_KEY = 'sendgo-theme.v1';

function readTheme() {
    try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch (e) { return 'light'; }
}

function applyTheme(mode) {
    if (mode === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    document.documentElement.style.colorScheme = mode === 'dark' ? 'dark' : 'light';
    var schemeMeta = document.querySelector('meta[name="color-scheme"]');
    if (schemeMeta) schemeMeta.setAttribute('content', mode === 'dark' ? 'dark' : 'light dark');
    var row = document.getElementById('themerow');
    if (row) row.setAttribute('aria-pressed', mode === 'dark' ? 'true' : 'false');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', mode === 'dark' ? '#14100f' : '#faf7f4');
}

applyTheme(readTheme());

buildDrawer();
applyTheme(readTheme());

var themeRow = document.getElementById('themerow');
if (themeRow) themeRow.addEventListener('click', function () {
    var next = readTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    applyTheme(next);
});

document.getElementById('mburger').addEventListener('click', openDrawer);
document.getElementById('mscrim').addEventListener('click', closeDrawer);
document.querySelectorAll('.md-nav .mi, .md-foot .mi[data-sec]').forEach(function (button) {
    button.addEventListener('click', function () {
        var sec = button.getAttribute('data-sec');
        closeDrawer();
        if (sec === 'settings') {
            var gear = document.getElementById('settings-open');
            if (gear) gear.click();
            return;
        }
        goTo(sec);
    });
});
document.getElementById('mdaybtn').addEventListener('click', function () {
    var real = document.querySelector('#daybar button');
    if (real) real.click();
    fillDrawer();
    if (currentScreen === 'home') renderHome();
});
document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && document.body.classList.contains('mopen')) closeDrawer();
});
(function bindMapEntry() {
    var btn = document.getElementById('customer-map');
    if (btn) btn.addEventListener('click', function () { goTo('map'); });
})();

(function bindSearch() {
    var input = document.getElementById('msearchinput');
    var box = document.getElementById('msearch');
    var none = document.getElementById('mnone');
    var clear = document.getElementById('mclear');
    var nav = document.getElementById('mdnav');
    var res = document.getElementById('msres');
    if (!input || !nav || !res) return;
    var timer = 0;
    var ICONS = { customer: 'ع', lead: 'م', appointment: 'و', note: 'ن', log: 'س' };
    var AR_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];
    function arNum(n) { return String(Number(n) || 0); }

    function navItems() { return nav.querySelectorAll('.mi'); }

    function filterNav(query) {
        var shown = 0;
        var items = navItems();
        for (var i = 0; i < items.length; i += 1) {
            var name = items[i].getAttribute('data-name') || '';
            var hit = query.length < 2 || name.indexOf(query) > -1;
            items[i].hidden = !hit;
            if (hit) shown += 1;
        }
        var groups = nav.querySelectorAll('.mgrp');
        for (var g = 0; g < groups.length; g += 1) {
            var next = groups[g].nextElementSibling, any = false;
            while (next && !next.classList.contains('mgrp')) {
                if (next.classList.contains('mi') && !next.hidden) any = true;
                next = next.nextElementSibling;
            }
            groups[g].hidden = !any;
        }
        if (none) none.hidden = shown > 0;
    }

    function showList() {
        nav.classList.remove('searching');
        res.hidden = true;
        res.textContent = '';
        var items = navItems();
        for (var i = 0; i < items.length; i += 1) items[i].hidden = false;
        var groups = nav.querySelectorAll('.mgrp');
        for (var g = 0; g < groups.length; g += 1) groups[g].hidden = false;
        if (none) none.hidden = true;
    }

    function openRow(row) {
        var kind = row.getAttribute('data-kind'), ref = row.getAttribute('data-ref');
        input.value = '';
        box.classList.remove('has');
        showList();
        closeDrawer();
        if (kind === 'customer') { goTo('customers'); ensureScreens(function (mod) { if (mod.openCustomerCard) mod.openCustomerCard(ref); }); return; }
        if (kind === 'lead') { goTo('customers'); ensureScreens(function (mod) { if (mod.openLeadCard) mod.openLeadCard(ref); }); return; }
        if (kind === 'appointment') { goTo('appointments'); return; }
        if (kind === 'note') { goTo('notes'); return; }
        goTo('log');
    }

    function rowEl(item, label) {
        var row = document.createElement('button');
        row.type = 'button';
        row.className = 'msres-row';
        row.setAttribute('data-kind', item.kind);
        row.setAttribute('data-ref', item.ref || '');
        var ico = document.createElement('span');
        ico.className = 'msres-ico';
        ico.textContent = ICONS[item.kind] || '·';
        row.appendChild(ico);
        var main = document.createElement('span');
        main.className = 'msres-main';
        var t = document.createElement('span');
        t.className = 'msres-t';
        t.textContent = item.title || '';
        main.appendChild(t);
        if (item.meta) {
            var m = document.createElement('span');
            m.className = 'msres-m';
            m.textContent = item.meta;
            main.appendChild(m);
        }
        row.appendChild(main);
        row.addEventListener('click', function () { openRow(row); });
        return row;
    }

    function paint(query) {
        if (!screensModule || !screensModule.drawerSearch) {
            ensureScreens(function () { paint(query); });
            return;
        }
        var out = screensModule.drawerSearch(query);
        res.textContent = '';
        nav.classList.add('searching');
        res.hidden = false;
        var sum = document.createElement('p');
        sum.className = 'msres-sum';
        sum.textContent = out.total ? (out.total === 1 ? 'نتيجة واحدة' : (out.total === 2 ? 'نتيجتين' : arNum(out.total) + ' نتايج')) : 'مفيش حاجة بالاسم ده.';
        res.appendChild(sum);
        out.groups.forEach(function (group) {
            var head = document.createElement('p');
            head.className = 'mgrp';
            head.textContent = group.label + ' · ' + arNum(group.items.length + group.more);
            res.appendChild(head);
            group.items.forEach(function (item) { res.appendChild(rowEl(item, group.label)); });
            if (group.more) {
                var more = document.createElement('p');
                more.className = 'msres-more';
                more.textContent = 'وفيه ' + arNum(group.more) + ' كمان — ضيّق البحث';
                res.appendChild(more);
            }
        });
        if (none) none.hidden = true;
    }

    input.addEventListener('input', function () {
        var query = input.value.trim();
        box.classList.toggle('has', !!query);
        if (!query) { clearTimeout(timer); showList(); return; }
        if (query.length < 2) { clearTimeout(timer); nav.classList.remove('searching'); res.hidden = true; filterNav(query); return; }
        clearTimeout(timer);
        timer = setTimeout(function () { paint(query); }, 140);
    });
    clear.addEventListener('click', function () {
        input.value = '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    });
})();

window.addEventListener('pageshow', function () { if (currentScreen === 'home') { renderHome(); fillDrawer(); } });

document.getElementById('tab-shortages').addEventListener('click', function () { setScreen('shortages'); });

document.getElementById('tab-messages').addEventListener('click', function () { setScreen('messages'); });

document.getElementById('tab-customers').addEventListener('click', function () { setScreen('customers'); });

document.getElementById('tab-report').addEventListener('click', function () { setScreen('report'); });

document.getElementById('tab-notes').addEventListener('click', function () { setScreen('notes'); });

document.getElementById('tab-log').addEventListener('click', function () { setScreen('log'); });

document.getElementById('settings-open').addEventListener('click', function () { ensureScreens(function (module) { module.openSettings(); }); });
document.getElementById('prices-open').addEventListener('click', function () { ensureScreens(function (module) { module.openPrices(); }); });

(function () {
    var retry = document.getElementById('loadstate-retry');
    if (!retry) return;
    retry.addEventListener('click', function () {
        hideLoadState();
        screensLoading = null;
        setScreen(currentScreen === 'home' ? 'shortages' : currentScreen);
    });
})();

if (day && day.date !== todayKey()) beginDay(day.date);

/* An app left open overnight must not keep yesterday's day and counters. */
function checkDayRollover() {
    if (day && day.date !== todayKey()) { beginDay(day.date); renderForm(); refresh(); }
}

document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopTickers(); return; }
    checkDayRollover();
    startTickers();
});

window.addEventListener('pageshow', function () { checkDayRollover(); startTickers(); });

migrateLogCustomers();

bindKinds();

(function bindHomeButton() {
    var homeBtn = document.getElementById('m-home');
    if (!homeBtn) return;
    homeBtn.addEventListener('click', function () {
        setScreen('home');
        fillDrawer();
    });
})();

startTickers();

renderForm();

refresh();

setScreen('home');


try {
    var backupFlash = sessionStorage.getItem(BACKUP_FLASH_KEY);
    if (backupFlash) { sessionStorage.removeItem(BACKUP_FLASH_KEY); showToast(backupFlash); }
} catch (error) {}

try{performance.mark('sendgo-usable');}catch(error){}

/* نجهّز ملف الشاشات التانية في الخلفية بعد ما الصفحة تبقى جاهزة،
   عشان أول ما تفتح التقرير أو العملاء يفتحوا فورًا من غير انتظار. */
function warmScreens() {
    /* The screens file also carries the daily copy of his data, so it is loaded
       here quietly after the page is ready — not on the way to the first tap. */
    setTimeout(function () { ensureScreens(function () {}); }, 1200);
    try {
        if (document.querySelector('link[data-screens-prefetch]')) return;
        var link = document.createElement('link');
        link.rel = 'prefetch';
        link.as = 'script';
        link.href = 'composer-screens.js';
        link.setAttribute('data-screens-prefetch', '1');
        document.head.appendChild(link);
    } catch (error) {}
}
if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(warmScreens, { timeout: 2500 });
} else {
    setTimeout(warmScreens, 2000);
}


})();
