/* sendgo - (c) 2026 Mohamed Sami. All rights reserved.
   Proprietary and confidential. No copying, reuse, redistribution or
   derivative work without his written permission. See LICENSE. */
/* A small .xlsx writer: a real Excel workbook with plain sheets, no library
   and no network. It is its own file and loads only when he taps export, so
   opening the app stays as light as it is today. */
(function () {
  'use strict';

  var CRC = (function () {
    var table = new Int32Array(256);
    for (var i = 0; i < 256; i++) {
      var c = i;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[i] = c;
    }
    return table;
  })();

  function crc32(bytes) {
    var crc = -1;
    for (var i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC[(crc ^ bytes[i]) & 0xFF];
    return (crc ^ -1) >>> 0;
  }

  function utf8(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    var escaped = unescape(encodeURIComponent(text));
    var out = new Uint8Array(escaped.length);
    for (var i = 0; i < escaped.length; i++) out[i] = escaped.charCodeAt(i);
    return out;
  }

  function Writer() { this.parts = []; this.length = 0; }
  Writer.prototype.bytes = function (arr) { this.parts.push(arr); this.length += arr.length; };
  Writer.prototype.u16 = function (v) { this.bytes(new Uint8Array([v & 255, (v >>> 8) & 255])); };
  Writer.prototype.u32 = function (v) { this.bytes(new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255])); };
  Writer.prototype.join = function () {
    var out = new Uint8Array(this.length), at = 0;
    this.parts.forEach(function (part) { out.set(part, at); at += part.length; });
    return out;
  };

  /* one zip, no compression: every reader of xlsx opens it */
  function zip(files) {
    var now = new Date();
    var time = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() / 2) | 0);
    var day = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
    var body = new Writer(), central = new Writer(), offset = 0;
    files.forEach(function (file) {
      var name = utf8(file.name), data = file.data, crc = crc32(data);
      body.u32(0x04034b50); body.u16(20); body.u16(0x0800); body.u16(0); body.u16(time); body.u16(day);
      body.u32(crc); body.u32(data.length); body.u32(data.length);
      body.u16(name.length); body.u16(0); body.bytes(name); body.bytes(data);
      central.u32(0x02014b50); central.u16(20); central.u16(20); central.u16(0x0800); central.u16(0);
      central.u16(time); central.u16(day); central.u32(crc); central.u32(data.length); central.u32(data.length);
      central.u16(name.length); central.u16(0); central.u16(0); central.u16(0); central.u16(0);
      central.u32(0); central.u32(offset); central.bytes(name);
      offset += 30 + name.length + data.length;
    });
    var bodyBytes = body.join(), centralBytes = central.join();
    var end = new Writer();
    end.u32(0x06054b50); end.u16(0); end.u16(0); end.u16(files.length); end.u16(files.length);
    end.u32(centralBytes.length); end.u32(bodyBytes.length); end.u16(0);
    var endBytes = end.join();
    var out = new Uint8Array(bodyBytes.length + centralBytes.length + endBytes.length);
    out.set(bodyBytes, 0);
    out.set(centralBytes, bodyBytes.length);
    out.set(endBytes, bodyBytes.length + centralBytes.length);
    return out;
  }

  function esc(text) {
    return String(text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  }

  function colLetter(index) {
    var out = '', n = index + 1;
    while (n > 0) { var rem = (n - 1) % 26; out = String.fromCharCode(65 + rem) + out; n = Math.floor((n - 1) / 26); }
    return out;
  }

  function isNumber(value) { return typeof value === 'number' && isFinite(value); }

  function widthOf(value) {
    if (value == null) return 0;
    var text = String(value), width = 0;
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      width += (code >= 0x0600 && code <= 0x08FF) ? 1.15 : 1;
    }
    return width;
  }

  function sheetXml(rows) {
    var widths = [];
    rows.forEach(function (row) {
      (row || []).forEach(function (value, i) {
        var w = widthOf(value);
        if (widths[i] == null || w > widths[i]) widths[i] = w;
      });
    });
    var cols = widths.map(function (w, i) {
      return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + Math.min(46, Math.max(9, Math.round(w) + 2)) + '" customWidth="1"/>';
    }).join('');
    var body = rows.map(function (row, r) {
      var cells = (row || []).map(function (value, c) {
        if (value == null || value === '') return '';
        var ref = colLetter(c) + (r + 1);
        var style = r === 0 ? ' s="1"' : '';
        if (isNumber(value)) return '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>';
        return '<c r="' + ref + '"' + style + ' t="inlineStr"><is><t xml:space="preserve">' + esc(value) + '</t></is></c>';
      }).join('');
      return '<row r="' + (r + 1) + '">' + cells + '</row>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<sheetViews><sheetView workbookViewId="0" rightToLeft="1">'
      + (rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '')
      + '</sheetView></sheetViews>'
      + '<sheetFormatPr defaultRowHeight="15"/>'
      + (cols ? '<cols>' + cols + '</cols>' : '')
      + '<sheetData>' + body + '</sheetData>'
      + '</worksheet>';
  }

  var STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
    + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
    + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
    + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
    + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
    + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
    + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
    + '</styleSheet>';

  var ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
    + '</Relationships>';

  function contentTypes(count) {
    var sheets = '';
    for (var i = 1; i <= count; i++) {
      sheets += '<Override PartName="/xl/worksheets/sheet' + i + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
    }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + sheets
      + '</Types>';
  }

  function workbookXml(sheets) {
    var list = sheets.map(function (sheet, i) {
      return '<sheet name="' + esc(sheet.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
      + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets>' + list + '</sheets></workbook>';
  }

  function workbookRels(count) {
    var out = '';
    for (var i = 1; i <= count; i++) {
      out += '<Relationship Id="rId' + i + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + i + '.xml"/>';
    }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + out
      + '<Relationship Id="rId' + (count + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>';
  }

  function build(sheets) {
    var list = (Array.isArray(sheets) ? sheets : []).map(function (sheet, i) {
      var name = String((sheet && sheet.name) || ('ورقة ' + (i + 1))).replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31);
      return { name: name || ('ورقة ' + (i + 1)), rows: (sheet && sheet.rows) || [] };
    });
    if (!list.length) list.push({ name: 'ورقة 1', rows: [] });
    var files = [
      { name: '[Content_Types].xml', data: utf8(contentTypes(list.length)) },
      { name: '_rels/.rels', data: utf8(ROOT_RELS) },
      { name: 'xl/workbook.xml', data: utf8(workbookXml(list)) },
      { name: 'xl/_rels/workbook.xml.rels', data: utf8(workbookRels(list.length)) },
      { name: 'xl/styles.xml', data: utf8(STYLES) }
    ];
    list.forEach(function (sheet, i) {
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: utf8(sheetXml(sheet.rows)) });
    });
    return new Blob([zip(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  window.SendgoXlsx = { build: build, version: 1 };
})();
