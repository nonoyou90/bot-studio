/* sendgo - the customers, leads, report, log and notes screens.
   Loaded on demand by composer-app.js and precached by the service worker.
   The factory receives the core's helpers and state (S) and hands back the
   functions the core calls. */
window.__sendgoScreens = function (S) {
'use strict';
var CUSTOMER_STATES_KEY = 'sendgo-customer-states.v1';

var DELETED_CUSTOMERS_KEY='sendgo-deleted-customers.v1';

var deletedCustomers=S.store.get(DELETED_CUSTOMERS_KEY,{});

if(!deletedCustomers||typeof deletedCustomers!=='object'||Array.isArray(deletedCustomers))deletedCustomers={};

function saveDeletedCustomers(){S.store.set(DELETED_CUSTOMERS_KEY,deletedCustomers);}

var CUSTOMER_STATE_META = {
        self: { label: 'شغال مع نفسه (ش م ن)', cls: 'customer-state-self' },
        actual: { label: 'عميل فعلي', cls: 'customer-state-actual' },
        refuse: { label: 'مش عايز يتعامل', cls: 'customer-state-refuse' },
        deferred: { label: 'مؤجل', cls: 'customer-state-deferred' }
    };

var customerStates = S.store.get(CUSTOMER_STATES_KEY, {});

if (!customerStates || typeof customerStates !== 'object' || Array.isArray(customerStates)) customerStates = {};

var selectedCustomer = '';

var customerQuery = '';

var customerFilter = 'all';

var customerSort = 'priority';

function saveCustomerStates() { S.store.set(CUSTOMER_STATES_KEY, customerStates);S.invalidateCustomers(); }

function suggestedCustomerState(customer) {
        var ordered = customer.history.some(function (item) {
            var meta = S.entryMeta(item);
            return (meta.kind === 'sales' || meta.outcome === ORDER_APP || meta.outcome === ORDER_TELE) &&
                (S.normalizeDigits(item.phone || '') === customer.phone || customer.previousPhones.indexOf(S.normalizeDigits(item.phone || '')) >= 0);
        });
        return ordered ? 'actual' : '';
    }

function customerClass(customer) {
        var saved = customerStates[customer.phone];
        if (saved && saved.manual && saved.state==='') return '';
        if (saved && saved.manual && CUSTOMER_STATE_META[saved.state]) return saved.state;
        var suggestion = suggestedCustomerState(customer);
        if (suggestion) {
            customerStates[customer.phone] = { state: suggestion, manual: false };
            saveCustomerStates();
            return suggestion;
        }
        if (saved && saved.state==='deferred' && saved.manual===false) return 'deferred';
        if (saved && !saved.manual && CUSTOMER_STATE_META[saved.state]) {
            delete customerStates[customer.phone]; saveCustomerStates();
        }
        return '';
    }

function setCustomerState(phone, value) {
        if(value==='') customerStates[phone]={state:'',manual:true};
        else {if (!CUSTOMER_STATE_META[value]) return;customerStates[phone] = { state: value, manual: true };}
        saveCustomerStates();S.invalidateCustomers();renderCustomers();
    }

function customerStateChips(phone, current) {
        var row = S.el('div', { class: 'customer-state-row', role: 'group', 'aria-label': 'تصنيف العميل' });
        Object.keys(CUSTOMER_STATE_META).forEach(function (key) {var meta = CUSTOMER_STATE_META[key];row.appendChild(S.el('button', { type:'button', class:'customer-state-chip '+meta.cls,'aria-pressed': current === key ? 'true' : 'false', text:meta.label,onclick:function(event){event.stopPropagation();setCustomerState(phone,key);} }));});
        row.appendChild(S.el('button',{type:'button',class:'customer-state-chip customer-state-unset','aria-pressed':current?'false':'true',text:'غير مصنف',onclick:function(event){event.stopPropagation();setCustomerState(phone,'');}}));
        return row;
    }

function customerFilterButton(label,key,count) {
        return S.el('button',{type:'button',class:'btn','aria-pressed':customerFilter===key?'true':'false',text:label+' '+count,
            onclick:function(){customerFilter=key;renderCustomers();}});
    }

function customerSortButton(label,key) {
        return S.el('button',{type:'button',class:'btn','aria-pressed':customerSort===key?'true':'false',text:label,
            onclick:function(){customerSort=key;renderCustomers();}});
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

function setNoteStatus(id, status) {
        S.notes = S.notes.map(function (note) {
            return note.id === id
                ? { id: note.id, text: note.text, status: status, at: note.at, date: note.date, time: note.time, customerPhone: note.customerPhone || '' }
                : note;
        });
        S.saveNotes();
        if (S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden) renderNotes();
        if (!document.getElementById('screen-customers').hidden) renderCustomers();
    }

function deleteNote(id) {
        var note=S.notes.filter(function(item){return item.id===id;})[0];if(!note)return;
        S.confirmDestructive('تحذف الملاحظة دي؟\n\n'+note.text,function(){S.notes=S.notes.filter(function(item){return item.id!==id;});if(S.editingNote===id)S.editingNote='';S.saveNotes();if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();if(!document.getElementById('screen-customers').hidden)renderCustomers();});
    }

function saveNoteEdit(id, text, when) {
        var clean = (text || '').trim();
        if (!clean) return;
        S.notes = S.notes.map(function (note) {
            return note.id === id
                ? { id: note.id, text: clean, status: note.status || '', at: note.at, date: when.date, time: when.time, customerPhone: note.customerPhone || '' }
                : note;
        });
        S.editingNote = '';
        S.saveNotes();
        if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();
        if (!document.getElementById('screen-customers').hidden) renderCustomers();
    }

function reminderBody(note) {
        return 'تذكير: ' + note.text
            + '\n' + S.noteWhen(note)
            + '\n(' + note.date + ' ' + note.time + ')';
    }

function sendReminder(id) {
        var note = S.notes.filter(function (item) { return item.id === id; })[0];
        if (!note || !S.hasReminder(note)) return;
        S.openWhatsApp(reminderBody(note), '16506401551');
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
                    text: filter.label + ' ' + counts[filter.key]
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
                var when = S.noteWhen(note);
                if (when) head.appendChild(S.el('span', { class: 'note-meta', text: when }));
                card.appendChild(head);
                card.appendChild(S.el('p', { class: 'note-text', text: note.text }));

                if (stateKey === 'done' || stateKey === 'cancelled') {
                    actions.appendChild(S.el('button', {
                        type: 'button', class: 'btn', text: 'رجّع',
                        onclick: function () { setNoteStatus(note.id, ''); }
                    }));
                } else {
                    actions.appendChild(S.el('button', {
                        type: 'button', class: 'btn', text: 'تم',
                        onclick: function () { setNoteStatus(note.id, 'done'); }
                    }));
                    actions.appendChild(S.el('button', {
                        type: 'button', class: 'btn ghost', text: 'إلغاء',
                        onclick: function () { setNoteStatus(note.id, 'cancelled'); }
                    }));
                }
                if (S.hasReminder(note)) {
                    actions.appendChild(S.el('button', {
                        type: 'button', class: 'btn remind', text: 'تذكير',
                        onclick: function () { sendReminder(note.id); }
                    }));
                }
                actions.appendChild(S.el('button', {
                    type: 'button', class: 'btn ghost', text: 'تعديل',
                    onclick: function () { S.editingNote = note.id; renderNotes(); }
                }));
                actions.appendChild(S.el('button', {
                    type: 'button', class: 'btn ghost', text: 'حذف',
                    onclick: function () { deleteNote(note.id); }
                }));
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
        if (input && document.activeElement !== input && input.value !== logFilter.date) input.value = logFilter.date;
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
                card.appendChild(top);
                if (item.phone) card.appendChild(S.el('p', { class: 'log-phone', text: item.phone }));
                card.appendChild(S.el('pre', { class: 'log-text', text: item.text }));
                block.appendChild(card);
            });
            host.appendChild(block);
        });
    }

function customerNumbersIn(item) {
        var found = [];
        function add(value) {
            var digits = S.normalizeDigits(value);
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

function customerNotes(phone) {
        var digits = S.normalizeDigits(phone);
        return S.notes.filter(function (note) {
            return (note.customerPhone && S.normalizeDigits(note.customerPhone) === digits) ||
                (digits.length >= 8 && S.normalizeDigits(note.text).indexOf(digits) >= 0);
        });
    }

function accountPair(item) {
        if (item.kind !== 'account-close' && item.label !== 'اغلاق حساب عميل') return null;
        var lines = String(item.text || '').split('\n');
        var closed = S.normalizeDigits(String(lines[0] || '').replace(/^مغلق\\s*/, ''));
        var actual = S.normalizeDigits(String(lines[1] || '').replace(/^فعلي\\s*/, ''));
        if (!closed || !actual || closed === actual) return null;
        return { closed: closed, actual: actual };
    }

var CUSTOMER_RECORDS_KEY = 'sendgo-customer-records.v1';

var customerRecords = S.store.get(CUSTOMER_RECORDS_KEY, {});

if (!customerRecords || typeof customerRecords !== 'object' || Array.isArray(customerRecords)) customerRecords = {};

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
        if(customersButton){customersButton.setAttribute('aria-selected',activeCustomerSection==='customers'?'true':'false');document.getElementById('customer-section-customer-count').textContent=String(getCustomers().length);}
        if(leadsButton){leadsButton.setAttribute('aria-selected',activeCustomerSection==='leads'?'true':'false');document.getElementById('customer-section-lead-count').textContent=String(customerLeads.length);}
        document.getElementById('customers-pane').hidden=activeCustomerSection!=='customers';
        document.getElementById('leads-pane').hidden=activeCustomerSection!=='leads';
    }

var customerEditorMode = '';

var customerEditorPhone = '';

var customerDraftPhoto = null;

var photoDbPromise = null;

function saveCustomerRecords() { S.store.set(CUSTOMER_RECORDS_KEY, customerRecords);S.invalidateCustomers(); }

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

function saveCustomerRecord(record, oldPhone) {
        var phone=S.normalizeDigits(record.phone); if(!phone) return Promise.reject(new Error('missing phone'));
        record.phone=phone; record.updatedAt=new Date().toISOString();
        var prior=oldPhone?S.normalizeDigits(oldPhone):'';
        if(prior && prior!==phone && customerRecords[prior]) delete customerRecords[prior];
        customerRecords[phone]=record; delete deletedCustomers[phone];saveDeletedCustomers();saveCustomerRecords();
        if(customerDraftPhoto) return photoDb('put',photoKey(phone),customerDraftPhoto).then(function(){if(prior&&prior!==phone)return photoDb('delete',photoKey(prior));});
        if(prior&&prior!==phone){return photoDb('get',photoKey(prior)).then(function(photo){return photo?photoDb('put',photoKey(phone),photo):null;}).then(function(){return photoDb('delete',photoKey(prior));});}
        return Promise.resolve();
    }

function customerProfileRecord(phone) { return customerRecords[S.normalizeDigits(phone)] || null; }

function getCustomers(){if(S.customerDirty||!S.customerCache){S.customerCache=buildCustomers();S.customerDirty=false;}return S.customerCache;}

function buildCustomers() {
        var aliases = {};
        S.log.forEach(function(item){var pair=accountPair(item);if(pair) aliases[pair.closed]=pair.actual;});
        Object.keys(aliases).forEach(function(oldPhone){
            var target=canonical(oldPhone);
            if(oldPhone!==target && customerRecords[oldPhone]){
                if(!customerRecords[target]) customerRecords[target]=Object.assign({},customerRecords[oldPhone],{phone:target});
                delete customerRecords[oldPhone];saveCustomerRecords();
                photoDb('get',photoKey(oldPhone)).then(function(blob){return blob?photoDb('put',photoKey(target),blob):null;}).then(function(){return photoDb('delete',photoKey(oldPhone));}).catch(function(){});
            }
            if(oldPhone!==target && customerStates[oldPhone]){if(!customerStates[target])customerStates[target]=customerStates[oldPhone];delete customerStates[oldPhone];saveCustomerStates();}
        });
        function canonical(phone) {
            var value=S.normalizeDigits(phone), seen={};
            while (aliases[value] && !seen[value]) { seen[value]=true; value=aliases[value]; }
            return value;
        }
        var map = {};
        Object.keys(customerRecords).forEach(function(rawPhone){
            var record=customerRecords[rawPhone], phone=canonical(rawPhone);
            if(!phone||deletedCustomers[phone])return;
            map[phone]={phone:phone,name:record.name||'',shop:record.shop||'',address:record.address||'',location:record.location||null,createdAt:record.createdAt||record.updatedAt||new Date().toISOString(),latest:{id:'manual-'+phone,at:record.updatedAt||record.createdAt||new Date().toISOString(),kind:'manual',label:'عميل جديد',text:''},history:[],previousPhones:[],manual:true};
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
                if (!map[phone]) map[phone] = { phone: phone, name: '', shop:'', address:'', location:null, latest: null, history: [], previousPhones: [], manual:false };
                var customer = map[phone];
                customer.history.push(item);
                if (pair && canonical(pair.actual)===phone && customer.previousPhones.indexOf(pair.closed)<0) customer.previousPhones.push(pair.closed);
                if (!customer.latest || new Date(item.at).getTime() > new Date(customer.latest.at).getTime()) customer.latest = item;
                if (name && (!customer.name || new Date(item.at).getTime() >= new Date(customer.nameAt || 0).getTime())) {
                    customer.name = name;
                    customer.nameAt = item.at;
                }
            });
        });
        Object.keys(aliases).forEach(function(oldPhone){
            var target=canonical(oldPhone), customer=map[target];
            if (!customer) return;
            if (customer.previousPhones.indexOf(oldPhone)<0) customer.previousPhones.push(oldPhone);
            S.log.forEach(function(item){
                if (customerNumbersIn(item).some(function(number){return canonical(number)===target;}) && customer.history.indexOf(item)<0) customer.history.push(item);
            });
        });
        return Object.keys(map).filter(function(key){return !deletedCustomers[key];}).map(function (key) {
            var customer = map[key];
            customer.history.sort(function (a,b) { return new Date(b.at)-new Date(a.at); });
            if(!customer.latest && customer.manual) customer.latest={at:customer.createdAt||new Date().toISOString(),label:'عميل جديد',kind:'manual',text:''};
            customer.notes = customerNotes(customer.phone);
            customer.previousPhones.forEach(function(oldPhone){customer.notes=customer.notes.concat(customerNotes(oldPhone).filter(function(note){return customer.notes.indexOf(note)<0;}));});
            customer.classification = customerClass(customer);
            var profile=customerProfileRecord(customer.phone);
            if(!profile){var oldProfile=customer.previousPhones.filter(function(number){return customerRecords[number];})[0];if(oldProfile)profile=customerRecords[oldProfile];}
            if(profile){customer.manual=true;customer.name=profile.name||customer.name;customer.shop=profile.shop||customer.shop;customer.address=profile.address||'';customer.location=profile.location||null;}
            customer.orderCount = customer.history.reduce(function(count,item){var meta=S.entryMeta(item);return count + ((meta.kind==='sales' || meta.outcome===ORDER_APP || meta.outcome===ORDER_TELE) ? 1 : 0);},0);
            customer.lastOrderAt = '';
            customer.history.forEach(function(item){var meta=S.entryMeta(item);if(meta.kind==='sales'||meta.outcome===ORDER_APP||meta.outcome===ORDER_TELE){if(!customer.lastOrderAt||new Date(item.at)>new Date(customer.lastOrderAt))customer.lastOrderAt=item.at;}});
            customer.priorityReason = customer.classification==='actual'
                ? arabicCount(customer.orderCount)+' '+(customer.orderCount===1?'أوردر':customer.orderCount===2?'أوردرين':'أوردرات')+(customer.lastOrderAt?'، آخرهم '+relativeOrderAge(customer.lastOrderAt):'')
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
    }

function westernDigits(value) { return String(value).replace(/[٠-٩۰-۹]/g,function(digit){var all='٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';var at=all.indexOf(digit);return at<10?String(at):String(at-10);}); }

function arabicCount(n) { return westernDigits(n); }

function relativeOrderAge(iso) {
        var elapsed=Math.max(0,Date.now()-new Date(iso).getTime());
        var days=Math.floor(elapsed/86400000);
        if(days===0)return 'النهاردة';
        if(days===1)return 'من يوم';
        if(days===2)return 'من يومين';
        if(days<11)return 'من '+arabicCount(days)+' أيام';
        return 'من '+arabicCount(days)+' يوم';
    }

function customerDate(iso) {
        var d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        return S.pad2(d.getDate()) + '/' + S.pad2(d.getMonth()+1) + '/' + d.getFullYear();
    }

function addCustomerNote(phone, textarea, hint) {
        var text = (textarea.value || '').trim();
        if (!text) { hint.textContent = 'اكتب الملاحظة الأول.'; textarea.focus(); return; }
        S.notes.unshift({ id:S.newNoteId(), text:text, status:'', at:new Date().toISOString(), date:'', time:'', customerPhone:phone });
        S.saveNotes();
        S.invalidateCustomers();
        if(S.screenInitialized.customers&&!document.getElementById('screen-customers').hidden)renderCustomers();
        if(S.screenInitialized.notes&&!document.getElementById('screen-notes').hidden)renderNotes();
        S.renderPhoneNotes();
    }

function renderCustomers() {
        S.customersDirty=false;
        var list = document.getElementById('customer-list');
        var detail = document.getElementById('customer-detail');
        var search = document.getElementById('customer-search');
        var filters = document.getElementById('customer-filters');
        if (!list || !detail) return;
        updateCustomerSectionTabs();
        if(activeCustomerSection==='leads'){renderLeads();return;}
        if (search && document.activeElement !== search) search.value = customerQuery;
        var customers = getCustomers();
        list.textContent = '';
        detail.textContent = '';
        var editor=document.getElementById('customer-editor');if(editor)editor.hidden=true;
        if (selectedCustomer) {
            document.getElementById('customer-new').hidden=true;
            var selected = customers.filter(function(c){return c.phone===selectedCustomer || c.previousPhones.indexOf(selectedCustomer)>=0;})[0];
            if (selected) {
                list.hidden = true;
                if (search && search.parentElement) search.parentElement.hidden = true;
                if (filters) filters.hidden = true;
                var sortHost=document.getElementById('customer-sort');if(sortHost)sortHost.hidden=true;
                detail.hidden = false;
                renderCustomerDetail(selected, detail);
                return;
            }
            selectedCustomer = '';
        }
        document.getElementById('customer-new').hidden=false;
        list.hidden = false;
        if (search && search.parentElement) search.parentElement.hidden = false;
        detail.hidden = true;
        var sortHost=document.getElementById('customer-sort');if(sortHost)sortHost.hidden=false;
        if (filters) {
            filters.hidden = false;
            filters.textContent = '';
            var counts = {all:customers.length,self:0,actual:0,deferred:0,refuse:0};
            customers.forEach(function(c){if(c.classification) counts[c.classification]++;});
            filters.appendChild(customerFilterButton('الكل','all',counts.all));
            filters.appendChild(customerFilterButton('شغال مع نفسه (ش م ن)','self',counts.self));
            filters.appendChild(customerFilterButton('عميل فعلي','actual',counts.actual));
            filters.appendChild(customerFilterButton('مؤجل','deferred',counts.deferred));
            filters.appendChild(customerFilterButton('مش عايز يتعامل','refuse',counts.refuse));
        }
        var sortHost=document.getElementById('customer-sort');
        if(sortHost){sortHost.hidden=false;sortHost.textContent='';sortHost.appendChild(customerSortButton('بالأولوية','priority'));sortHost.appendChild(customerSortButton('بالأحدث','recent'));}
        if (!customers.length) { list.appendChild(S.el('p',{class:'hint',text:'مفيش عملاء لسه. العملاء هيظهروا هنا لما تسجل رسائل.'})); return; }
        var queryDigits=S.normalizeDigits(customerQuery);
        var queryName=customerQuery.toLowerCase().trim();
        var filtered=customers.filter(function(c){
            var numberMatch=!queryDigits || S.normalizeDigits(c.phone).indexOf(queryDigits)>=0 || c.previousPhones.some(function(phone){return phone.indexOf(queryDigits)>=0;});
            var searchable=[c.name||'',c.shop||'',c.address||''].join(' ').toLowerCase();
            var nameMatch=!queryName || searchable.indexOf(queryName)>=0;
            var stateMatch=customerFilter==='all' || c.classification===customerFilter;
            var textMatch=(!queryDigits && !queryName) || (queryDigits && numberMatch) || (queryName && nameMatch);
            return textMatch && stateMatch;
        });
        if (!filtered.length) { list.appendChild(S.el('p',{class:'hint',text:'مفيش عميل مطابق للبحث.'})); return; }
        filtered.forEach(function(customer){
            var card=S.el('article',{class:'customer-card'});
            var open=S.el('button',{type:'button',class:'customer-open'});
            open.appendChild(S.el('span',{class:'customer-card-number',text:customer.phone}));
            if(customer.name) open.appendChild(S.el('span',{class:'customer-card-meta',text:customer.name}));
            if(customer.shop) open.appendChild(S.el('span',{class:'customer-card-meta',text:customer.shop}));
            if(customer.previousPhones.length) open.appendChild(S.el('span',{class:'customer-card-meta',text:'رقم سابق: '+customer.previousPhones.join('، ')}));
            open.appendChild(S.el('span',{class:'customer-card-meta',text:'آخر نشاط: '+(customer.latest.label||customer.latest.kind)+'، '+customerDate(customer.latest.at)}));
            open.appendChild(S.el('span',{class:'customer-card-meta customer-priority-reason',text:customer.priorityReason}));
            open.appendChild(S.el('span',{class:'customer-card-last',text:customer.latest.text}));
            open.addEventListener('click',function(){selectedCustomer=customer.phone;renderCustomers();});
            card.appendChild(open);
            if(customer.classification) card.appendChild(S.el('span',{class:'customer-state-chip '+CUSTOMER_STATE_META[customer.classification].cls,text:CUSTOMER_STATE_META[customer.classification].label}));
            else card.appendChild(S.el('span',{class:'customer-state-chip customer-state-unset',text:'غير مصنف'}));
            card.appendChild(customerStateChips(customer.phone,customer.classification));
            if(customer.notes.length) card.appendChild(S.el('span',{class:'customer-card-note',text:'● عليه ملاحظة'}));
            list.appendChild(card);
        });
    }

function deleteCustomer(customer){var label=customer.name||customer.phone;S.confirmDestructive('تحذف العميل '+label+'؟\nهتتمسح بيانات الكارت والحالة وملاحظاته، لكن رسائل سجل اليوم هتفضل زي ما هي.',function(){var phones=[customer.phone].concat(customer.previousPhones||[]);phones.forEach(function(phone){delete customerRecords[phone];delete customerStates[phone];deletedCustomers[phone]=true;S.notes=S.notes.filter(function(note){return S.normalizeDigits(note.customerPhone||'')!==S.normalizeDigits(phone)&&!(S.normalizeDigits(phone).length>=8&&S.normalizeDigits(note.text||'').indexOf(S.normalizeDigits(phone))>=0);});photoDb('delete',photoKey(phone)).catch(function(){});});saveCustomerRecords();saveCustomerStates();saveDeletedCustomers();S.saveNotes();selectedCustomer='';renderCustomers();});}

function deleteLead(lead){S.confirmDestructive('تحذف المهتم '+(lead.name||lead.phone)+'؟\nهيتمسح اسمه ورقمه واسم المحل وملاحظاته.',function(){customerLeads=customerLeads.filter(function(item){return item.id!==lead.id;});saveCustomerLeads();selectedLeadId='';renderCustomers();});}

function beginLeadEdit(lead){var host=document.getElementById('lead-detail');host.textContent='';var form=S.el('div',{class:'customer-form'});function field(label,value,type){var wrap=S.el('label',{class:'field'});wrap.appendChild(S.el('span',{class:'field-label',text:label}));var input=S.el('input',{type:type||'text',value:value||'',dir:type==='tel'?'ltr':'auto',inputmode:type==='tel'?'tel':null});wrap.appendChild(input);form.appendChild(wrap);return input;}var name=field('الاسم',lead.name,'text'),phone=field('رقم الموبايل',lead.phone,'tel'),shop=field('اسم المحل',lead.shop,'text');form.appendChild(S.el('button',{type:'button',class:'btn primary',text:'حفظ التعديل',onclick:function(){var number=S.normalizeDigits(phone.value);if(!name.value.trim()||!number)return;lead.name=name.value.trim();lead.phone=number;lead.shop=shop.value.trim();saveCustomerLeads();renderCustomers();}}));form.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'إلغاء',onclick:function(){renderCustomers();}}));host.appendChild(form);}

function leadDate(iso){var d=new Date(iso);if(isNaN(d.getTime()))return '';return S.pad2(d.getDate())+'/'+S.pad2(d.getMonth()+1)+'/'+d.getFullYear();}

function renderLeads(){
        updateCustomerSectionTabs();
        var form=document.getElementById('lead-form'), search=document.getElementById('lead-search'), list=document.getElementById('lead-list'), detail=document.getElementById('lead-detail');
        if(search&&document.activeElement!==search)search.value=leadQuery;
        list.textContent='';detail.textContent='';
        if(selectedLeadId){
            var selected=customerLeads.filter(function(lead){return lead.id===selectedLeadId;})[0];
            if(selected){form.hidden=true;if(search&&search.parentElement)search.parentElement.hidden=true;list.hidden=true;detail.hidden=false;renderLeadDetail(selected,detail);return;}
            selectedLeadId='';
        }
        form.hidden=false;if(search&&search.parentElement)search.parentElement.hidden=false;list.hidden=false;detail.hidden=true;
        var query=leadQuery.toLowerCase().trim(), digits=S.normalizeDigits(leadQuery);
        var filtered=customerLeads.filter(function(lead){var phoneMatch=!!digits&&S.normalizeDigits(lead.phone).indexOf(digits)>=0;var textMatch=!!query&&[lead.name,lead.shop].join(' ').toLowerCase().indexOf(query)>=0;return !query||phoneMatch||textMatch;}).sort(function(a,b){return new Date(b.createdAt)-new Date(a.createdAt);});
        if(!filtered.length){list.appendChild(S.el('p',{class:'hint',text:customerLeads.length?'مفيش مهتم مطابق للبحث.':'مفيش مهتمين لسه.'}));return;}
        filtered.forEach(function(lead){var card=S.el('article',{class:'customer-card'}),open=S.el('button',{type:'button',class:'customer-open'});open.appendChild(S.el('span',{class:'customer-card-meta',text:lead.name}));open.appendChild(S.el('span',{class:'customer-card-number',text:lead.phone}));if(lead.shop)open.appendChild(S.el('span',{class:'customer-card-meta',text:lead.shop}));open.appendChild(S.el('span',{class:'customer-card-meta',text:'اتضاف: '+leadDate(lead.createdAt)}));open.addEventListener('click',function(){selectedLeadId=lead.id;renderCustomers();});card.appendChild(open);list.appendChild(card);});
    }

function renderLeadDetail(lead,host){
        var head=S.el('div',{class:'customer-head'});
        head.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'رجوع لقائمة المهتمين',onclick:function(){selectedLeadId='';renderCustomers();}}));
        head.appendChild(S.el('p',{class:'customer-card-meta',text:'الاسم: '+lead.name}));head.appendChild(S.el('p',{class:'customer-card-number',text:lead.phone}));if(lead.shop)head.appendChild(S.el('p',{class:'customer-card-meta',text:'اسم المحل: '+lead.shop}));head.appendChild(S.el('p',{class:'customer-card-meta',text:'اتضاف: '+leadDate(lead.createdAt)}));head.appendChild(S.el('button',{type:'button',class:'btn',text:'تعديل المهتم',onclick:function(){beginLeadEdit(lead);}}));head.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'حذف المهتم',onclick:function(){deleteLead(lead);}}));
        var actions=S.el('div',{class:'customer-actions'});actions.appendChild(S.el('a',{class:'btn',href:'tel:'+encodeURIComponent(lead.phone),text:'اتصل'}));var wa=lead.phone.length===11&&lead.phone.charAt(0)==='0'?'20'+lead.phone.slice(1):lead.phone;actions.appendChild(S.el('a',{class:'btn primary',href:'https://wa.me/'+encodeURIComponent(wa),target:'_blank',rel:'noopener noreferrer',text:'واتساب'}));head.appendChild(actions);host.appendChild(head);
        host.appendChild(S.el('p',{class:'label customer-detail-note',text:'ملاحظات المهتم'}));var noteList=S.el('div',{class:'customer-notes'});lead.notes.forEach(function(note){noteList.appendChild(S.renderAttachedNote(note,'lead',lead,function(){renderCustomers();}));});if(!lead.notes.length)noteList.appendChild(S.el('p',{class:'hint',text:'مفيش ملاحظات لسه.'}));host.appendChild(noteList);
        var area=S.el('textarea',{rows:'3',placeholder:'اكتب ملاحظة على المهتم'});host.appendChild(area);var hint=S.el('p',{class:'hint'});host.appendChild(hint);host.appendChild(S.el('button',{type:'button',class:'btn',text:'أضف ملاحظة',onclick:function(){var text=area.value.trim();if(!text){hint.textContent='اكتب الملاحظة الأول.';area.focus();return;}lead.notes.push({id:S.newNoteId(),text:text,at:new Date().toISOString()});saveCustomerLeads();renderCustomers();}}));
        host.appendChild(S.el('button',{type:'button',class:'btn primary',text:'حوّله لعميل',onclick:function(){convertLeadToCustomer(lead);}}));
    }

function convertLeadToCustomer(lead){
        var now=new Date().toISOString();
        var record={name:lead.name,phone:lead.phone,shop:lead.shop,address:'',location:null,hasPhoto:false,createdAt:now};
        var existing=customerProfileRecord(lead.phone);if(existing){record=Object.assign({},existing,{name:existing.name||lead.name,shop:existing.shop||lead.shop,phone:lead.phone});}
        saveCustomerRecord(record,'').then(function(){if(!customerStates[lead.phone]||!customerStates[lead.phone].manual)customerStates[lead.phone]={state:'deferred',manual:false};saveCustomerStates();lead.notes.forEach(function(note){S.notes.unshift({id:S.newNoteId(),text:note.text,status:'',at:note.at||now,date:'',time:'',customerPhone:lead.phone});});if(lead.notes.length)S.saveNotes();customerLeads=customerLeads.filter(function(item){return item.id!==lead.id;});saveCustomerLeads();selectedLeadId='';activeCustomerSection='customers';selectedCustomer=lead.phone;customerFilter='all';customerQuery='';renderCustomers();}).catch(function(){var hint=document.getElementById('lead-detail');if(hint)hint.appendChild(S.el('p',{class:'hint',text:'ماقدرتش أحوّل المهتم دلوقتي. جرّب تاني.'}));});
    }

function renderCustomerEditor(record, oldPhone) {
        var host=document.getElementById('customer-editor');
        if(!host)return;
        document.querySelector('#screen-customers > section > .label').textContent=oldPhone?'العملاء / تعديل العميل':'العملاء / عميل جديد';
        host.textContent='';host.hidden=false;
        document.getElementById('customer-list').hidden=true;document.getElementById('customer-detail').hidden=true;
        document.getElementById('customer-filters').hidden=true;document.getElementById('customer-sort').hidden=true;
        var searchHost=document.getElementById('customer-search');if(searchHost&&searchHost.parentElement)searchHost.parentElement.hidden=true;
        var form=S.el('div',{class:'customer-form'});
        form.appendChild(S.el('p',{class:'label',text:oldPhone?'تعديل بيانات العميل':'عميل جديد'}));
        function field(label,value,type) {
            var wrap=S.el('label',{class:'field'});wrap.appendChild(S.el('span',{class:'field-label',text:label}));
            var input=S.el('input',{type:type||'text',dir:type==='tel'?'ltr':'auto',inputmode:type==='tel'?'tel':null,value:value||''});
            wrap.appendChild(input);form.appendChild(wrap);return input;
        }
        var name=field('الاسم',record.name,'text');
        var phone=field('رقم التليفون',record.phone,'tel');
        var shop=field('اسم المحل',record.shop,'text');
        var address=S.el('label',{class:'field'});address.appendChild(S.el('span',{class:'field-label',text:'العنوان'}));
        var addressInput=S.el('textarea',{rows:'3',class:'customer-address'});addressInput.value=record.address||'';address.appendChild(addressInput);form.appendChild(address);
        var locationLine=S.el('p',{class:'customer-location',text:record.location?'الموقع: '+record.location.lat+', '+record.location.lng:'الموقع مش متسجل'});form.appendChild(locationLine);
        var locationButton=S.el('button',{type:'button',class:'btn',text:'خد اللوكيشن',onclick:function(){
            if(!navigator.geolocation){locationLine.textContent='الموقع مش متاح على الجهاز ده.';return;}
            locationButton.disabled=true;locationButton.textContent='بجيب اللوكيشن…';
            navigator.geolocation.getCurrentPosition(function(position){record.location={lat:position.coords.latitude,lng:position.coords.longitude};locationLine.textContent='الموقع: '+record.location.lat+', '+record.location.lng;locationButton.disabled=false;locationButton.textContent='خد اللوكيشن';},function(){locationLine.textContent='ماقدرتش أجيب اللوكيشن. جرّب تاني وانت سامح للموقع.';locationButton.disabled=false;locationButton.textContent='خد اللوكيشن';},{enableHighAccuracy:true,timeout:12000,maximumAge:0});
        }});form.appendChild(locationButton);
        var photoLabel=S.el('div',{class:'field'});photoLabel.appendChild(S.el('span',{class:'field-label',text:'صورة المحل'}));
        var photoInput=S.el('input',{type:'file',class:'customer-photo-input',accept:'image/*',capture:'environment',tabindex:'-1','aria-label':'صورة المحل'});
        var photoButton=S.el('button',{type:'button',class:'btn',text:record.hasPhoto?'غيّر الصورة':'صوّر المحل',onclick:function(){photoInput.click();}});
        photoLabel.appendChild(photoButton);photoLabel.appendChild(photoInput);form.appendChild(photoLabel);
        if(record.hasPhoto){
            photoDb('get',photoKey(record.phone)).then(function(blob){if(blob){var img=S.el('img',{class:'customer-photo',alt:'صورة المحل'});img.src=URL.createObjectURL(blob);img.addEventListener('click',function(){showCustomerPhoto(img.src);});form.insertBefore(img,photoLabel);}}).catch(function(){});
        }
        photoInput.addEventListener('change',function(){var file=photoInput.files&&photoInput.files[0];if(!file)return;resizeCustomerPhoto(file).then(function(blob){customerDraftPhoto=blob;record.hasPhoto=true;photoButton.textContent='غيّر الصورة';var old=form.querySelector('.customer-photo');if(old)old.remove();var img=S.el('img',{class:'customer-photo',alt:'معاينة صورة المحل'});img.src=URL.createObjectURL(blob);form.insertBefore(img,photoLabel);},function(){locationLine.textContent='ماقدرتش أجهز الصورة. اختار صورة تانية.';});});
        var actions=S.el('div',{class:'customer-form-actions'});
        actions.appendChild(S.el('button',{type:'button',class:'btn primary',text:'حفظ العميل',onclick:function(){
            var normalized=S.normalizeDigits(phone.value);if(!name.value.trim()||!normalized){locationLine.textContent='اكتب الاسم ورقم التليفون الأول.';return;}
            var previous=oldPhone?S.normalizeDigits(oldPhone):'';
            var next={name:name.value.trim(),phone:normalized,shop:shop.value.trim(),address:addressInput.value.trim(),location:record.location||null,hasPhoto:record.hasPhoto||false,createdAt:record.createdAt||new Date().toISOString()};
            saveCustomerRecord(next,previous).then(function(){
                if(!previous && (!customerStates[normalized] || !customerStates[normalized].manual))customerStates[normalized]={state:'deferred',manual:false};
                if(previous&&previous!==normalized&&customerStates[previous]){customerStates[normalized]=customerStates[previous];delete customerStates[previous];}
                saveCustomerStates();customerDraftPhoto=null;customerEditorMode='';customerEditorPhone='';host.hidden=true;document.querySelector('#screen-customers > section > .label').textContent='العملاء';selectedCustomer=normalized;renderCustomers();
            }).catch(function(){locationLine.textContent='ماقدرتش أحفظ الصورة على الجهاز. جرّب تاني.';});
        }}));
        actions.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'إلغاء',onclick:function(){customerDraftPhoto=null;customerEditorMode='';customerEditorPhone='';host.hidden=true;document.querySelector('#screen-customers > section > .label').textContent='العملاء';renderCustomers();}}));
        form.appendChild(actions);host.appendChild(form);
    }

function showCustomerPhoto(src) {
        var overlay=document.getElementById('customer-photo-large');var img=overlay.querySelector('img');img.src=src;overlay.hidden=false;
    }

function renderCustomerProfile(customer,host) {
        var record=customerProfileRecord(customer.phone);
        if(!record)return;
        if(record.name)host.appendChild(S.el('p',{class:'customer-card-meta',text:'الاسم: '+record.name}));
        if(record.shop)host.appendChild(S.el('p',{class:'customer-card-meta',text:'اسم المحل: '+record.shop}));
        if(record.address)host.appendChild(S.el('p',{class:'customer-card-meta',text:'العنوان: '+record.address}));
        if(record.location){host.appendChild(S.el('p',{class:'customer-location',text:'الموقع: '+record.location.lat+', '+record.location.lng}));host.appendChild(S.el('a',{class:'btn',href:'https://maps.google.com/?q='+encodeURIComponent(record.location.lat+','+record.location.lng),target:'_blank',rel:'noopener noreferrer',text:'افتح الموقع في الخرائط'}));}
        if(record.hasPhoto)photoDb('get',photoKey(customer.phone)).then(function(blob){if(blob){var img=S.el('img',{class:'customer-photo',alt:'صورة '+(record.shop||record.name)});img.src=URL.createObjectURL(blob);img.addEventListener('click',function(){showCustomerPhoto(img.src);});if(host.firstChild)host.insertBefore(img,host.firstChild.nextSibling);else host.appendChild(img);}}).catch(function(){});
        host.appendChild(S.el('button',{type:'button',class:'btn',text:'تعديل بيانات العميل',onclick:function(){customerEditorMode='edit';customerEditorPhone=customer.phone;renderCustomerEditor(record,customer.phone);}}));host.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'حذف العميل',onclick:function(){deleteCustomer(customer);}}));
    }

function renderCustomerDetail(customer, host) {
        var top = S.el('div',{class:'customer-head'});
        top.appendChild(S.el('button',{type:'button',class:'btn ghost',text:'رجوع لقائمة العملاء',onclick:function(){selectedCustomer='';renderCustomers();}}));
        top.appendChild(S.el('p',{class:'customer-card-number',text:customer.phone}));
        renderCustomerProfile(customer,top);
        if (customer.name && !customerProfileRecord(customer.phone)) top.appendChild(S.el('p',{class:'customer-card-meta',text:customer.name}));
        if(customer.previousPhones.length) top.appendChild(S.el('p',{class:'customer-card-meta',text:'رقم سابق: '+customer.previousPhones.join('، ')}));
        var state = customerClass(customer);
        top.appendChild(customerStateChips(customer.phone,state));
        top.appendChild(S.el('p',{class:'customer-card-meta',text:'آخر نشاط: '+(customer.latest.label || customer.latest.kind)+'، '+customerDate(customer.latest.at)}));
        top.appendChild(S.el('pre',{class:'customer-card-last customer-detail-last',text:customer.latest.text}));
        var actions=S.el('div',{class:'customer-actions'});
        function whatsappNumber(phone) {
            var digits = S.normalizeDigits(phone);
            return digits.length === 11 && digits.charAt(0) === '0' ? '20' + digits.slice(1) : digits;
        }
        actions.appendChild(S.el('a',{class:'btn primary',href:'https://wa.me/'+encodeURIComponent(whatsappNumber(customer.phone)),target:'_blank',rel:'noopener noreferrer',text:'افتح واتساب'}));
        actions.appendChild(S.el('button',{type:'button',class:'btn',text:'انسخ الرقم',onclick:function(event){var button=event.currentTarget;S.copyText(customer.phone).then(function(){button.textContent='اتنسخ';setTimeout(function(){button.textContent='انسخ الرقم';},1800);},function(){button.textContent='النسخ اتحجب';setTimeout(function(){button.textContent='انسخ الرقم';},1800);});}}));
        top.appendChild(actions); host.appendChild(top);
        var noteBox=S.el('div',{class:'customer-note-box'});
        noteBox.appendChild(S.el('p',{class:'label customer-detail-note',text:'ملاحظات العميل'}));
        var noteList=S.el('div',{class:'customer-notes'});
        customer.notes.forEach(function(note){noteList.appendChild(S.renderAttachedNote(note,'customer',customer,function(){renderCustomers();}));});
        if (!customer.notes.length) noteList.appendChild(S.el('p',{class:'hint customer-detail-note',text:'مفيش ملاحظات على الرقم ده.'}));
        noteBox.appendChild(noteList);
        var area=S.el('textarea',{rows:'3',placeholder:'اكتب ملاحظة على العميل'}); noteBox.appendChild(area);
        var noteHint=S.el('p',{class:'hint customer-detail-note'}); noteBox.appendChild(noteHint);
        noteBox.appendChild(S.el('button',{type:'button',class:'btn',text:'أضف ملاحظة',onclick:function(){addCustomerNote(customer.phone,area,noteHint);}}));
        host.appendChild(noteBox);
        host.appendChild(S.el('p',{class:'label customer-detail-note',text:'سجل العميل'}));
        var history=S.el('div',{class:'customer-history'});
        customer.history.forEach(function(item){var card=S.el('article',{class:'log-item'});var meta=S.el('div',{class:'log-top'});meta.appendChild(S.el('span',{class:'log-kind',text:item.label||item.kind}));meta.appendChild(S.el('span',{class:'log-time',text:customerDate(item.at)}));card.appendChild(meta);card.appendChild(S.el('pre',{class:'log-text',text:item.text}));history.appendChild(card);});
        host.appendChild(history);
    }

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
        return S.log.filter(function (item) { return logDayKey(item.at) === key; });
    }

function reportCounts() {
        var entries = todayLogEntries();
        var counts = { total: entries.length, visits: 0, orders: 0, app: 0, tele: 0, states: {} };
        entries.forEach(function (item) {
            var meta = S.entryMeta(item);
            if (meta.kind === 'visit') counts.visits += 1;
            if (meta.outcome === ORDER_APP) { counts.orders += 1; counts.app += 1; }
            if (meta.outcome === ORDER_TELE) { counts.orders += 1; counts.tele += 1; }
            if (meta.state) counts.states[meta.state] = (counts.states[meta.state] || 0) + 1;
        });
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
            autoHost.appendChild(S.el('p', { class: 'quiet', text: 'اكتب الأرقام بنفسك. اللي تكتبه بيتحفظ.' }));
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
        S.store.set(S.LOG_KEY, S.log);S.logDirty=true;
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
                input = S.el('input', { id: id, class: 'num', type: 'text', inputmode: 'numeric', dir: 'ltr', autocomplete: 'off', spellcheck: 'false', value: reportValue('date') });
                input.addEventListener('input', function () {
                    var clean = cleanReportDate(input.value);
                    if (clean !== input.value) input.value = clean;
                    report.date = clean;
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
                        input.value = report.date;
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
            customerStates: customerStates, customerRecords: customerRecords, customerLeads: customerLeads, deletedCustomers: deletedCustomers,
            customerPhotos: photoMap || {}, report: report, reportMode: reportMode
        };
    }

function doBackup() {
        var hint=document.getElementById('backup-hint');
        var keys=Object.keys(customerRecords).filter(function(key){return customerRecords[key].hasPhoto;});
        Promise.all(keys.map(function(key){return photoDb('get',photoKey(key)).then(function(blob){return blob?photoDataUrl(blob).then(function(data){return [key,data];}):[key,null];});})).then(function(rows){
            var photos={};rows.forEach(function(row){if(row[1])photos[row[0]]=row[1];});
            var blob=new Blob([JSON.stringify(backupPayload(photos),null,2)],{type:'application/json'});
            var url=URL.createObjectURL(blob);var link=document.createElement('a');link.href=url;link.download='sendgo-backup-'+S.todayKey()+'.json';
            document.body.appendChild(link);link.click();link.remove();setTimeout(function(){URL.revokeObjectURL(url);},20000);
            if(hint)hint.textContent='نزلت النسخة. فيها بيانات العملاء وصورهم كمان، فممكن حجم الملف يكبر حسب عدد الصور.';
        }).catch(function(){if(hint)hint.textContent='ماقدرتش أجهز النسخة دلوقتي، جرّب تاني.';});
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
        customerRecords=(data.customerRecords && typeof data.customerRecords==='object' && !Array.isArray(data.customerRecords))?data.customerRecords:{};
        saveCustomerRecords();
        deletedCustomers=(data.deletedCustomers&&typeof data.deletedCustomers==='object'&&!Array.isArray(data.deletedCustomers))?data.deletedCustomers:{};saveDeletedCustomers();
        customerLeads=Array.isArray(data.customerLeads)?data.customerLeads.filter(function(lead){return lead&&typeof lead.id==='string'&&typeof lead.phone==='string';}).map(function(lead){return {id:lead.id,name:typeof lead.name==='string'?lead.name:'',phone:S.normalizeDigits(lead.phone),shop:typeof lead.shop==='string'?lead.shop:'',createdAt:typeof lead.createdAt==='string'?lead.createdAt:new Date().toISOString(),notes:Array.isArray(lead.notes)?lead.notes.filter(function(note){return note&&typeof note.text==='string';}):[]};}):[];
        saveCustomerLeads();S.invalidateCustomers();
        var photoPairs=Object.keys(data.customerPhotos||{}).map(function(phone){return [phone,data.customerPhotos[phone]];});
        var restorePhotosPromise=photoDb('clear').then(function(){return Promise.all(photoPairs.map(function(pair){return photoDb('put',photoKey(pair[0]),dataUrlBlob(pair[1]));}));});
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

function readBackupFile(file) {
        var hint = document.getElementById('backup-hint');
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
            var data = null;
            try { data = JSON.parse(String(reader.result)); } catch (error) { data = null; }
            if (!data || data.app !== 'sendgo' || (!Array.isArray(data.notes) && !Array.isArray(data.log) && !Array.isArray(data.customerLeads) && !data.day && !data.report && !data.customerRecords && !data.deletedCustomers)) {
                if (hint) hint.textContent = 'الملف ده مش نسخة من sendgo.';
                return;
            }
            var incomingNotes = Array.isArray(data.notes) ? data.notes.length : 0;
            var incomingLog = Array.isArray(data.log) ? data.log.length : 0;
            var incomingCustomers = data.customerRecords && typeof data.customerRecords==='object' ? Object.keys(data.customerRecords).length : 0;
            var incomingLeads = Array.isArray(data.customerLeads) ? data.customerLeads.length : 0;
            var incomingDay = !!(data.day && data.day.date);
            var hasData = S.notes.length > 0 || S.log.length > 0 || !!S.day || Object.keys(customerRecords).length>0 || customerLeads.length>0;
            if (hasData) {
                var question = 'على الجهاز دلوقتي ' + S.notes.length + ' ملاحظة و ' + S.log.length + ' رسالة في السجل'
                    + (S.day ? ' ويوم مفتوح' : ' ومفيش يوم مفتوح')
                    + '. النسخة فيها ' + incomingNotes + ' ملاحظة و ' + incomingLog + ' رسالة'
                    + (incomingDay ? ' ويوم مفتوح' : ' ومفيش يوم مفتوح')
                    + '. النسخة فيها '+incomingCustomers+' كارت عميل و '+incomingLeads+' مهتم. هيتم استبدال اللي على الجهاز باللي في النسخة. تكمّل؟';
                if (!window.confirm(question)) {
                    if (hint) hint.textContent = 'اتلغى الاسترجاع، ومفيش حاجة اتغيرت.';
                    return;
                }
            }
            applyBackup(data).then(function(){if(hint)hint.textContent='اترجعت النسخة: '+S.notes.length+' ملاحظة و '+S.log.length+' رسالة و '+Object.keys(customerRecords).length+' كارت عميل و '+customerLeads.length+' مهتم.';}).catch(function(){if(hint)hint.textContent='رجعت البيانات، بس ماقدرتش أرجّع كل صور العملاء.';});
        };
        reader.readAsText(file);
    }

document.getElementById('customer-section-customers').addEventListener('click',function(){activeCustomerSection='customers';selectedLeadId='';renderCustomers();});

document.getElementById('customer-section-leads').addEventListener('click',function(){activeCustomerSection='leads';selectedCustomer='';renderCustomers();});

document.getElementById('lead-form').addEventListener('submit',function(event){event.preventDefault();var name=document.getElementById('lead-name').value.trim(),phone=S.normalizeDigits(document.getElementById('lead-phone').value),shop=document.getElementById('lead-shop').value.trim(),hint=document.getElementById('lead-form-hint');if(!name||!phone){hint.textContent='اكتب الاسم ورقم الموبايل الأول.';return;}customerLeads.unshift({id:newLeadId(),name:name,phone:phone,shop:shop,createdAt:new Date().toISOString(),notes:[]});saveCustomerLeads();this.reset();hint.textContent='اتحفظ المهتم. سجّل اللي بعده.';renderCustomers();});

document.getElementById('lead-search').addEventListener('input',function(event){leadQuery=event.target.value;renderCustomers();});

document.getElementById('customer-new').addEventListener('click',function(){customerDraftPhoto=null;customerEditorMode='new';renderCustomerEditor({name:'',phone:'',shop:'',address:'',location:null,hasPhoto:false},'');});

document.getElementById('customer-photo-large').addEventListener('click',function(){this.hidden=true;});

document.getElementById('customer-search').addEventListener('input', function (event) { customerQuery = event.target.value; renderCustomers(); });

document.getElementById('log-date').addEventListener('input', function (event) {
        var input = event.target;
        var clean = cleanReportDate(input.value);
        if (clean !== input.value) input.value = clean;
        logFilter.mode = 'day';
        logFilter.date = clean;
        renderLog();
    });

document.getElementById('note-add').addEventListener('click', addNote);

document.getElementById('backup-btn').addEventListener('click', doBackup);

document.getElementById('restore-btn').addEventListener('click', function () {
        document.getElementById('restore-file').click();
    });

document.getElementById('restore-file').addEventListener('change', function (event) {
        var input = event.target;
        readBackupFile(input.files && input.files[0]);
        input.value = '';
    });


function openScreen(name) {
    var done = S.screenInitialized;
    if (name === 'report') { if(!done.report){renderReport();renderReportModes();done.report=true;}else if(S.reportDirty)renderReport();refreshReport(); }
    if (name === 'notes') { if(!done.notes||S.notesDirty)renderNotes();done.notes=true; }
    if (name === 'customers') { if(!done.customers||S.customersDirty){customerSort='priority';updateCustomerSectionTabs();renderCustomers();}done.customers=true; }
    if (name === 'log') { if(!done.log||S.logDirty)renderLog();done.log=true; }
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
    customerStateChips: customerStateChips,
    customerFilterButton: customerFilterButton,
    customerSortButton: customerSortButton,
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
    CUSTOMER_RECORDS_KEY: CUSTOMER_RECORDS_KEY,
    customerRecords: customerRecords,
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
    convertLeadToCustomer: convertLeadToCustomer,
    renderCustomerEditor: renderCustomerEditor,
    showCustomerPhoto: showCustomerPhoto,
    renderCustomerProfile: renderCustomerProfile,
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
    doBackup: doBackup,
    applyBackup: applyBackup,
    readBackupFile: readBackupFile,
    openScreen: openScreen
};
};
