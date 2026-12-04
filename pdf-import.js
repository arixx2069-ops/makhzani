/*
 * PDF price-list import for Makhzani.
 *
 * This file is intentionally independent from app.js so the extraction and
 * column logic can be tested without a browser. It uses the vendored PDF.js
 * build (legacy UMD build for broad iPad/Electron compatibility).
 */
(function (global) {
  'use strict';

  const PDFJS = global.pdfjsLib;
  const PDF_BASE = global.document ? global.document.baseURI : null;

  if (PDFJS && PDF_BASE) {
    PDFJS.GlobalWorkerOptions.workerSrc = new URL('vendor/pdfjs/pdf.worker.min.js', PDF_BASE).href;
  }

  const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
  const EXTENDED_ARABIC_INDIC = '۰۱۲۳۴۵۶۷۸۹';

  function cleanText(value) {
    return String(value ?? '')
      .replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    let text = cleanText(value);
    text = text.replace(/[٠-٩]/g, (digit) => String(ARABIC_INDIC.indexOf(digit)));
    text = text.replace(/[۰-۹]/g, (digit) => String(EXTENDED_ARABIC_INDIC.indexOf(digit)));
    text = text.replace(/[,\u066c]/g, '').replace(/٫/g, '.');
    text = text.replace(/[^0-9.\-]/g, '');
    if (!text || text === '-' || text === '.') return null;
    const number = Number(text);
    return Number.isFinite(number) ? number : null;
  }

  function normalizeKey(value) {
    return cleanText(value)
      .toLocaleLowerCase('ar')
      .replace(/[إأآٱ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[ؤئ]/g, 'ء')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function detectPriceType(fileName) {
    const name = normalizeKey(fileName);
    if (name.includes('مفرد')) return 'price2';
    if (name.includes('جمل')) return 'price1';
    return null;
  }

  function findColumns(items) {
    const textItems = items.filter((item) => item && typeof item.str === 'string');
    const nameHeader = textItems.find((item) => /اسم\s*المادة|اسم\s*الصنف/.test(cleanText(item.str)));
    const qtyHeader = textItems.find((item) => cleanText(item.str).includes('الكمية'));
    const priceHeader = textItems.find((item) => cleanText(item.str).includes('السعر'));

    if (!nameHeader || !qtyHeader || !priceHeader) return null;

    const nameRight = nameHeader.transform[4] + (nameHeader.width || 0);
    const qtyRight = qtyHeader.transform[4] + (qtyHeader.width || 0);
    const priceRight = priceHeader.transform[4] + (priceHeader.width || 0);

    return {
      nameQty: (nameRight + qtyRight) / 2,
      qtyPrice: (qtyRight + priceRight) / 2
    };
  }

  function groupByY(items, tolerance = 5) {
    const sorted = items.slice().sort((a, b) => b.transform[5] - a.transform[5]);
    const groups = [];

    for (const item of sorted) {
      const y = item.transform[5];
      let group = groups.find((entry) => Math.abs(entry.y - y) <= tolerance);
      if (!group) {
        group = { y, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }

    return groups;
  }

  function findMergedColumns(items) {
    const usable = items.filter((item) => item && typeof item.str === 'string' && item.str.trim());
    const groups = groupByY(usable, 2);

    for (const group of groups) {
      const sorted = group.items.slice().sort((a, b) => a.transform[4] - b.transform[4]);
      const visual = sorted.map((item) => item.str).join('');
      const logical = cleanText([...visual].reverse().join(''));

      if (!(logical.includes('اسم') && logical.includes('الكمية') && (logical.includes('جمل') || logical.includes('مفرد')))) {
        continue;
      }

      const clusters = [];
      for (const item of sorted) {
        const x = item.transform[4];
        const right = x + (item.width || 0);
        const last = clusters[clusters.length - 1];
        if (!last || x - last.right > 24) {
          clusters.push({ items: [item], left: x, right });
        } else {
          last.items.push(item);
          last.right = Math.max(last.right, right);
        }
      }

      const roles = {};
      for (const cluster of clusters) {
        const text = cleanText(cluster.items.slice().sort((a, b) => a.transform[4] - b.transform[4]).map((item) => item.str).join(''));
        const roleText = [...text].reverse().join('');
        let role = null;
        if (roleText.includes('اسم')) role = 'name';
        else if (roleText.includes('كمية')) role = 'qty';
        else if (roleText.includes('جمل')) role = 'price1';
        else if (roleText.includes('مفرد')) role = 'price2';
        else if (roleText.includes('#')) role = 'ignore';
        if (role && !roles[role]) roles[role] = cluster;
      }

      if (!roles.name || !roles.qty || !roles.price1 || !roles.price2) {
        if (clusters.length === 4) {
          roles.price2 = clusters[0];
          roles.price1 = clusters[1];
          roles.qty = clusters[2];
          roles.name = clusters[3];
        } else if (clusters.length === 5) {
          roles.price2 = clusters[0];
          roles.price1 = clusters[1];
          roles.qty = clusters[2];
          roles.name = clusters[3];
          roles.ignore = clusters[4];
        }
      }

      if (!roles.name || !roles.qty || !roles.price1 || !roles.price2) continue;

      return {
        mode: 'merged',
        boundaries: {
          ignoreName: roles.ignore ? (roles.ignore.right + roles.name.right) / 2 : Number.POSITIVE_INFINITY,
          nameQty: (roles.name.right + roles.qty.right) / 2,
          qtyP1: (roles.qty.right + roles.price1.right) / 2,
          p1P2: (roles.price1.right + roles.price2.right) / 2
        }
      };
    }

    return null;
  }

  function fallbackColumns(page) {
    const width = page && page.view ? page.view[2] - page.view[0] : 595.2;
    return { mode: 'simple', nameQty: width * 0.42, qtyPrice: width * 0.51 };
  }

  function rowsFromPage(items, columns) {
    const usable = items.filter((item) => (
      item &&
      typeof item.str === 'string' &&
      item.str.trim() &&
      Number(item.width) > 0
    ));

    const sorted = usable.slice().sort((a, b) => b.transform[5] - a.transform[5]);
    const groups = [];

    for (const item of sorted) {
      const y = item.transform[5];
      let group = groups.find((entry) => Math.abs(entry.y - y) <= 5);
      if (!group) {
        group = { y, items: [] };
        groups.push(group);
      }
      group.items.push(item);
    }

    if (columns && columns.mode === 'merged') {
      const b = columns.boundaries;
      return groups.map((group) => {
        const columnOf = (item) => {
          const right = item.transform[4] + (item.width || 0);
          if (right >= b.ignoreName) return 'ignore';
          if (right >= b.nameQty) return 'name';
          if (right >= b.qtyP1) return 'qty';
          if (right >= b.p1P2) return 'price1';
          return 'price2';
        };

        const nameItems = group.items.filter((i) => columnOf(i) === 'name').sort((a, b2) => b2.transform[4] - a.transform[4]);
        const qtyItems = group.items.filter((i) => columnOf(i) === 'qty').sort((a, b2) => a.transform[4] - b2.transform[4]);
        const p1Items = group.items.filter((i) => columnOf(i) === 'price1').sort((a, b2) => a.transform[4] - b2.transform[4]);
        const p2Items = group.items.filter((i) => columnOf(i) === 'price2').sort((a, b2) => a.transform[4] - b2.transform[4]);

        const name = cleanText(nameItems.map((i) => i.str).join(' ').replace(/\s*\*\s*/g, '*'));
        const qtyRaw = qtyItems.map((i) => i.str).join('').trim();
        const p1Raw = p1Items.map((i) => i.str).join('').trim();
        const p2Raw = p2Items.map((i) => i.str).join('').trim();

        return {
          name,
          quantity: parseNumber(qtyRaw),
          price1: parseNumber(p1Raw),
          price2: parseNumber(p2Raw),
          _merged: true
        };
      }).filter((row) => (
        row.name &&
        !/اسم المادة|اسم الصنف|الكمية|سعر الجملة|سعر المفرد|#|قائمة|المدمجة|حسين|مدموج/.test(row.name) &&
        row.name.replace(/\s+/g, '').length >= 4 &&
        (row.price1 !== null || row.price2 !== null)
      ));
    }

    return groups.map((group) => {
      const columnOf = (item) => {
        const right = item.transform[4] + (item.width || 0);
        if (right >= columns.qtyPrice) return 'price';
        if (right >= columns.nameQty) return 'qty';
        return 'name';
      };

      const nameItems = group.items
        .filter((item) => columnOf(item) === 'name')
        .sort((a, b) => b.transform[4] - a.transform[4]);
      const qtyItems = group.items
        .filter((item) => columnOf(item) === 'qty')
        .sort((a, b) => a.transform[4] - b.transform[4]);
      const priceItems = group.items
        .filter((item) => columnOf(item) === 'price')
        .sort((a, b) => a.transform[4] - b.transform[4]);

      const name = cleanText(
        nameItems.map((item) => item.str).join(' ').replace(/\s*\*\s*/g, '*')
      );
      const qtyRaw = qtyItems.map((item) => item.str).join('').trim();
      const priceRaw = priceItems.map((item) => item.str).join('').trim();

      return {
        name,
        quantity: parseNumber(qtyRaw),
        price: parseNumber(priceRaw)
      };
    }).filter((row) => (
      row.name &&
      row.price !== null &&
      !/اسم المادة|اسم الصنف|الكمية|السعر/.test(row.name)
    ));
  }

  async function parsePdfBytes(bytes, fileName, priceType) {
    if (!PDFJS) throw new Error('تعذّر تحميل قارئ PDF.');

    const options = {
      data: bytes,
      isEvalSupported: false,
      useSystemFonts: true
    };

    if (PDF_BASE) {
      options.cMapUrl = new URL('vendor/pdfjs/cmaps/', PDF_BASE).href;
      options.cMapPacked = true;
      options.standardFontDataUrl = new URL('vendor/pdfjs/standard_fonts/', PDF_BASE).href;
    }

    const doc = await PDFJS.getDocument(options).promise;
    const pageCount = doc.numPages;
    const rows = [];
    let columns = null;

    try {
      for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
        const page = await doc.getPage(pageNumber);
        const content = await page.getTextContent();

        if (!columns) {
          columns = findMergedColumns(content.items);
          if (!columns) columns = findColumns(content.items);
        }
        if (!columns) columns = fallbackColumns(page);

        rows.push(...rowsFromPage(content.items, columns));
      }
    } finally {
      await doc.destroy();
    }

    const isMerged = rows.length > 0 && rows[0] && rows[0]._merged === true;
    if (isMerged) {
      rows.forEach((r) => delete r._merged);
    }

    return {
      fileName,
      priceType: isMerged ? 'merged' : (priceType || detectPriceType(fileName) || 'price1'),
      pageCount,
      rows,
      mergedFormat: isMerged
    };
  }

  async function parsePdfFile(file, priceType) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return parsePdfBytes(bytes, file.name || 'price-list.pdf', priceType);
  }

  function mergeRows(files) {
    const merged = new Map();
    let order = 0;

    for (const file of files || []) {
      const isMergedFile = file.mergedFormat || file.priceType === 'merged';
      const type = file.priceType || 'price1';

      for (const row of file.rows || []) {
        const key = normalizeKey(row.name);
        if (!key) continue;

        let entry = merged.get(key);
        if (!entry) {
          entry = {
            key,
            name: row.name,
            quantity: 0,
            price1: 0,
            price2: 0,
            order: order++
          };
          merged.set(key, entry);
        }

        const quantity = Number(row.quantity);
        if (entry.quantity === 0 && Number.isFinite(quantity) && quantity > 0) {
          entry.quantity = quantity;
        }

        if (isMergedFile) {
          const p1 = Number(row.price1);
          const p2 = Number(row.price2);
          if (Number.isFinite(p1) && p1 > 0) entry.price1 = p1;
          if (Number.isFinite(p2) && p2 > 0) entry.price2 = p2;
        } else {
          const price = Number(row.price);
          if (Number.isFinite(price)) {
            if (type === 'price2') entry.price2 = price;
            else entry.price1 = price;
          }
        }
      }
    }

    return [...merged.values()].sort((a, b) => a.order - b.order);
  }

  global.MakhzaniPdf = {
    parsePdfBytes,
    parsePdfFile,
    mergeRows,
    detectPriceType,
    normalizeKey,
    parseNumber,
    cleanText,
    _test: { findColumns, fallbackColumns, rowsFromPage }
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = global.MakhzaniPdf;
  }
})(typeof window !== 'undefined' ? window : globalThis);
