'use strict';

const ITEMS_KEY = 'makhzani.items.v1';
const SETTINGS_KEY = 'makhzani.settings.v1';

const DEFAULT_SETTINGS = {
  currency: 'د.ع',
  price1: 'سعر الجملة',
  price2: 'سعر المفرد',
  theme: window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
};

const state = {
  items: [],
  settings: { ...DEFAULT_SETTINGS },
  query: '',
  category: 'الكل',
  sort: 'newest'
};

let editingId = null;
let pendingImage = null;
let confirmResolver = null;
let toastTimer = null;

const $ = (selector, root = document) => root.querySelector(selector);

const numberFormatter = new Intl.NumberFormat('ar-IQ', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0
});

/* ---------- Helpers ---------- */

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

function formatNumber(value) {
  const number = Number(value);
  return numberFormatter.format(Number.isFinite(number) ? number : 0);
}

function formatMoney(value) {
  return `<bdi>${formatNumber(value)}</bdi> <span class="cur">${escapeHtml(state.settings.currency)}</span>`;
}

function toNumber(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

function createId() {
  if (window.crypto && typeof window.crypto.randomUUID === 'function') {
    return window.crypto.randomUUID();
  }
  return `item-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function toast(message, type = 'ok') {
  const node = $('#toast');
  node.textContent = message;
  node.classList.toggle('error', type === 'error');
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 3200);
}

function showModal(dialog) {
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function askConfirm(message) {
  $('#confirmMessage').textContent = message;
  const dialog = $('#confirmDialog');
  showModal(dialog);
  return new Promise((resolve) => { confirmResolver = resolve; });
}

/* ---------- Persistence ---------- */

function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = String(raw.name || '').trim();
  if (!name) return null;
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : createId(),
    name,
    category: String(raw.category || '').trim(),
    quantity: toNumber(raw.quantity, 0),
    price1: toNumber(raw.price1, 0),
    price2: toNumber(raw.price2, 0),
    note: String(raw.note || '').trim(),
    image: typeof raw.image === 'string' && raw.image.startsWith('data:image/') ? raw.image : null,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString()
  };
}

function loadData() {
  try {
    const storedSettings = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
    if (storedSettings && typeof storedSettings === 'object') {
      let changed = false;

      // ترقية تلقائية من التسميات القديمة (شراء/بيع) إلى (جملة/مفرد).
      if (storedSettings.price1 === 'سعر الشراء' && storedSettings.price2 === 'سعر البيع') {
        storedSettings.price1 = DEFAULT_SETTINGS.price1;
        storedSettings.price2 = DEFAULT_SETTINGS.price2;
        changed = true;
      }

      // ترقية العملة الافتراضية القديمة إلى الدينار العراقي.
      if (storedSettings.currency === 'ج.م') {
        storedSettings.currency = DEFAULT_SETTINGS.currency;
        changed = true;
      }

      if (changed) {
        try {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, ...storedSettings }));
        } catch (error) { /* سيُعاد الحفظ عند أول تعديل للإعدادات */ }
      }

      state.settings = { ...DEFAULT_SETTINGS, ...storedSettings };
    }
  } catch (error) {
    state.settings = { ...DEFAULT_SETTINGS };
  }

  try {
    const storedItems = JSON.parse(localStorage.getItem(ITEMS_KEY) || '[]');
    if (Array.isArray(storedItems)) {
      state.items = storedItems.map(normalizeItem).filter(Boolean);
    }
  } catch (error) {
    state.items = [];
    toast('تعذّر قراءة البيانات المحفوظة، بدأنا بقائمة فارغة.', 'error');
  }
}

function persistItems() {
  try {
    localStorage.setItem(ITEMS_KEY, JSON.stringify(state.items));
    return true;
  } catch (error) {
    toast('مساحة التخزين ممتلئة. احذف بعض الصور أو صدّر نسخة احتياطية أولاً.', 'error');
    return false;
  }
}

function persistSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch (error) {
    toast('تعذّر حفظ الإعدادات.', 'error');
  }
}

/* ---------- Rendering ---------- */

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.settings.theme === 'dark' ? 'dark' : 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.settings.theme === 'dark' ? '#0f1917' : '#0d6b5a');
}

function categories() {
  return [...new Set(state.items.map((item) => item.category).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, 'ar'));
}

function visibleItems() {
  const query = state.query.trim().toLocaleLowerCase('ar');
  let items = state.items.filter((item) => {
    if (state.category !== 'الكل' && item.category !== state.category) return false;
    if (!query) return true;
    return [item.name, item.category, item.note]
      .some((value) => String(value || '').toLocaleLowerCase('ar').includes(query));
  });

  const sorters = {
    newest: (a, b) => String(b.createdAt).localeCompare(String(a.createdAt)),
    oldest: (a, b) => String(a.createdAt).localeCompare(String(b.createdAt)),
    name: (a, b) => a.name.localeCompare(b.name, 'ar'),
    priceHigh: (a, b) => b.price2 - a.price2,
    priceLow: (a, b) => a.price2 - b.price2,
    quantity: (a, b) => b.quantity - a.quantity
  };
  items = [...items].sort(sorters[state.sort] || sorters.newest);
  return items;
}

function renderStats() {
  const totalQuantity = state.items.reduce((sum, item) => sum + item.quantity, 0);
  const capital = state.items.reduce((sum, item) => sum + item.quantity * item.price1, 0);
  const expected = state.items.reduce((sum, item) => sum + item.quantity * item.price2, 0);
  const profit = expected - capital;

  $('#stats').innerHTML = `
    <article class="stat-card">
      <span class="stat-label">عدد الأصناف</span>
      <strong class="stat-value">${formatNumber(state.items.length)}</strong>
    </article>
    <article class="stat-card">
      <span class="stat-label">إجمالي الكمية</span>
      <strong class="stat-value">${formatNumber(totalQuantity)}</strong>
    </article>
    <article class="stat-card accent">
      <span class="stat-label">إجمالي ${escapeHtml(state.settings.price1)}</span>
      <strong class="stat-value">${formatMoney(capital)}</strong>
    </article>
    <article class="stat-card accent">
      <span class="stat-label">إجمالي ${escapeHtml(state.settings.price2)}</span>
      <strong class="stat-value">${formatMoney(expected)}</strong>
    </article>
    <article class="stat-card profit">
      <span class="stat-label">الربح المتوقع</span>
      <strong class="stat-value" style="color:${profit < 0 ? 'var(--danger)' : 'var(--primary)'}">${formatMoney(profit)}</strong>
    </article>
  `;
}

function renderCategoryOptions() {
  const list = categories();
  if (state.category !== 'الكل' && !list.includes(state.category)) state.category = 'الكل';

  $('#categoryValue').textContent = state.category;
  $('#categoryMenu').innerHTML = ['الكل', ...list]
    .map((category) => `<li class="dropdown-item" role="option" data-value="${escapeHtml(category)}" aria-selected="${category === state.category}">${escapeHtml(category)}</li>`)
    .join('');

  const chips = $('#categoryChips');
  if (chips) {
    chips.innerHTML = list
      .map((category) => `<button type="button" class="category-chip-btn" data-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`)
      .join('');
    chips.hidden = list.length === 0;
  }
}

function sortOptions() {
  return [
    { value: 'newest', label: 'الأحدث إضافة' },
    { value: 'oldest', label: 'الأقدم إضافة' },
    { value: 'name', label: 'الاسم' },
    { value: 'priceHigh', label: `${state.settings.price2}: الأعلى` },
    { value: 'priceLow', label: `${state.settings.price2}: الأقل` },
    { value: 'quantity', label: 'الكمية' }
  ];
}

function renderSortOptions() {
  const options = sortOptions();
  const current = options.find((option) => option.value === state.sort) || options[0];
  $('#sortValue').textContent = current.label;
  $('#sortMenu').innerHTML = options
    .map((option) => `<li class="dropdown-item" role="option" data-value="${escapeHtml(option.value)}" aria-selected="${option.value === state.sort}">${escapeHtml(option.label)}</li>`)
    .join('');
}

function selectCategory(value) {
  state.category = value;
  renderCategoryOptions();
  renderItems();
}

function selectSort(value) {
  state.sort = value;
  renderSortOptions();
  renderItems();
}

function priceLabels() {
  $('#price1Field > span').textContent = state.settings.price1;
  $('#price2Field > span').textContent = state.settings.price2;
}

function imageMarkup(image, name) {
  if (image) {
    return `<img src="${escapeHtml(image)}" alt="${escapeHtml(name)}" loading="lazy">`;
  }
  return `
    <div class="photo-placeholder" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">
        <rect x="3" y="4" width="18" height="16" rx="2"></rect>
        <circle cx="8.5" cy="9.5" r="1.5"></circle>
        <path d="m4 17 5-5 4 4 3-3 4 4"></path>
      </svg>
    </div>`;
}

function itemCard(item) {
  const unitProfit = item.price2 - item.price1;
  const profitClass = unitProfit > 0 ? '' : unitProfit < 0 ? ' negative' : ' neutral';
  const profitText = unitProfit === 0
    ? 'لا يوجد فرق'
    : `ربح الوحدة ${formatMoney(unitProfit)}`;
  const quantityClass = item.quantity <= 0 ? ' low' : '';

  return `
    <article class="item-card" data-id="${escapeHtml(item.id)}">
      <div class="item-photo">
        ${imageMarkup(item.image, item.name)}
        <span class="qty-badge${quantityClass}">الكمية ${formatNumber(item.quantity)}</span>
      </div>
      <div class="item-body">
        <div class="item-head">
          <h3 class="item-title">${escapeHtml(item.name)}</h3>
          ${item.category ? `<span class="category-chip">${escapeHtml(item.category)}</span>` : ''}
        </div>
        ${item.note ? `<p class="item-note">${escapeHtml(item.note)}</p>` : ''}
        <div class="prices">
          <div class="price">
            <span>${escapeHtml(state.settings.price1)}</span>
            <strong>${formatMoney(item.price1)}</strong>
          </div>
          <div class="price secondary">
            <span>${escapeHtml(state.settings.price2)}</span>
            <strong>${formatMoney(item.price2)}</strong>
          </div>
        </div>
        <div class="item-foot">
          <span class="profit${profitClass}">${profitText}</span>
          <div class="card-actions">
            <button class="icon-btn" type="button" data-action="edit" title="تعديل" aria-label="تعديل ${escapeHtml(item.name)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"></path></svg>
            </button>
            <button class="icon-btn delete" type="button" data-action="delete" title="حذف" aria-label="حذف ${escapeHtml(item.name)}">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"></path></svg>
            </button>
          </div>
        </div>
      </div>
    </article>`;
}

function renderItems() {
  const items = visibleItems();
  const grid = $('#itemsGrid');
  const empty = $('#emptyState');

  grid.innerHTML = items.map(itemCard).join('');

  if (items.length === 0) {
    empty.hidden = false;
    const hasItems = state.items.length > 0;
    $('#emptyState h2').textContent = hasItems ? 'لا توجد نتائج مطابقة' : 'لا توجد أصناف بعد';
    $('#emptyState p').textContent = hasItems
      ? 'جرّب تغيير كلمة البحث أو اختيار تصنيف آخر.'
      : 'ابدأ بإضافة أول صنف مع صورة وسعري الجملة والمفرد.';
    $('#emptyAddBtn').hidden = hasItems;
  } else {
    empty.hidden = true;
  }

  $('#resultCount').textContent = state.items.length
    ? `عرض ${formatNumber(items.length)} من ${formatNumber(state.items.length)}`
    : '';
}

function renderAll() {
  applyTheme();
  priceLabels();
  renderStats();
  renderCategoryOptions();
  renderSortOptions();
  renderItems();
}

/* ---------- Image handling ---------- */

function compressImage(file, maxSize = 900, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const image = new Image();

    image.onload = () => {
      try {
        const scale = Math.min(1, maxSize / Math.max(image.width, image.height));
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext('2d');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, width, height);
        context.drawImage(image, 0, 0, width, height);

        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch (error) {
        reject(error);
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('تعذّر فك ترميز الصورة'));
    };

    image.src = objectUrl;
  });
}

async function handleImageFile(file) {
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    toast('الملف المختار ليس صورة.', 'error');
    return;
  }

  try {
    pendingImage = await compressImage(file);
    renderPhotoPreview();
  } catch (error) {
    toast('تعذّر قراءة هذه الصورة. جرّب صورة بصيغة JPG أو PNG.', 'error');
  }
}

function renderPhotoPreview() {
  const preview = $('#photoPreview');
  if (pendingImage) {
    preview.classList.add('has-image');
    preview.innerHTML = `<img src="${escapeHtml(pendingImage)}" alt="معاينة الصورة">`;
  } else {
    preview.classList.remove('has-image');
    preview.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2"></rect>
        <circle cx="8.5" cy="9.5" r="1.5"></circle>
        <path d="m4 17 5-5 4 4 3-3 4 4"></path>
      </svg>
      <span>لا توجد صورة</span>`;
  }
  $('#removeImageBtn').hidden = !pendingImage;
}

/* ---------- Item dialog ---------- */

function openItemDialog(item = null) {
  editingId = item ? item.id : null;
  pendingImage = item ? item.image : null;

  const form = $('#itemForm');
  form.reset();

  $('#itemDialogTitle').textContent = item ? 'تعديل الصنف' : 'إضافة صنف';
  $('#saveBtn').textContent = item ? 'حفظ التعديلات' : 'حفظ الصنف';
  $('#fieldName').value = item ? item.name : '';
  $('#fieldQuantity').value = item ? item.quantity : 1;
  $('#fieldCategory').value = item ? item.category : '';
  $('#fieldPrice1').value = item ? item.price1 : '';
  $('#fieldPrice2').value = item ? item.price2 : '';
  $('#fieldNote').value = item ? item.note : '';
  $('#imageInput').value = '';
  priceLabels();
  renderPhotoPreview();

  showModal($('#itemDialog'));
  setTimeout(() => $('#fieldName').focus(), 40);
}

function saveItem(event) {
  event.preventDefault();

  const name = $('#fieldName').value.trim();
  if (!name) {
    $('#fieldName').focus();
    toast('اكتب اسم الصنف أولاً.', 'error');
    return;
  }

  const existing = editingId ? state.items.find((item) => item.id === editingId) : null;
  const item = {
    id: existing ? existing.id : createId(),
    name,
    category: $('#fieldCategory').value.trim(),
    quantity: toNumber($('#fieldQuantity').value, 0),
    price1: toNumber($('#fieldPrice1').value, 0),
    price2: toNumber($('#fieldPrice2').value, 0),
    note: $('#fieldNote').value.trim(),
    image: pendingImage,
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const previous = state.items;
  state.items = existing
    ? state.items.map((entry) => (entry.id === existing.id ? item : entry))
    : [item, ...state.items];

  if (!persistItems()) {
    state.items = previous;
    return;
  }

  $('#itemDialog').close();
  renderAll();
  toast(existing ? 'تم حفظ التعديلات.' : 'تمت إضافة الصنف إلى المخزون.');
}

async function deleteItem(item) {
  const confirmed = await askConfirm(`هل تريد حذف «${item.name}» نهائياً من المخزون؟`);
  if (!confirmed) return;

  const previous = state.items;
  state.items = state.items.filter((entry) => entry.id !== item.id);
  if (!persistItems()) {
    state.items = previous;
    return;
  }

  renderAll();
  toast('تم حذف الصنف.');
}

/* ---------- Import / export ---------- */

function exportBackup() {
  const payload = {
    app: 'مخزني',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: state.settings,
    items: state.items
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const date = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `مخزني-نسخة-${date}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('تم إنشاء نسخة احتياطية من بياناتك.');
}

async function importBackup(file) {
  if (!file) return;

  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const rawItems = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(rawItems)) throw new Error('بنية الملف غير صحيحة');

    const imported = rawItems.map(normalizeItem).filter(Boolean);
    if (imported.length === 0) throw new Error('لا توجد أصناف صالحة');

    const confirmed = await askConfirm(
      `سيتم استبدال الأصناف الحالية (${state.items.length}) بمحتوى النسخة الاحتياطية (${imported.length} صنف). هل تريد المتابعة؟`
    );
    if (!confirmed) return;

    const previousItems = state.items;
    const previousSettings = state.settings;

    state.items = imported;
    if (data && typeof data === 'object' && data.settings && typeof data.settings === 'object') {
      state.settings = { ...DEFAULT_SETTINGS, ...data.settings };
      applyTheme();
      persistSettings();
    }

    if (!persistItems()) {
      state.items = previousItems;
      state.settings = previousSettings;
      applyTheme();
      return;
    }

    renderAll();
    toast(`تم استيراد ${imported.length} صنف بنجاح.`);
  } catch (error) {
    toast('تعذّر استيراد الملف. تأكد أنه ملف نسخة احتياطية صالح.', 'error');
  } finally {
    $('#importFile').value = '';
  }
}

/* ---------- Dropdowns ---------- */

function closeDropdowns() {
  document.querySelectorAll('.dropdown').forEach((root) => {
    root.classList.remove('open');
    const menu = $('.dropdown-menu', root);
    const toggle = $('.dropdown-toggle', root);
    if (menu) menu.hidden = true;
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
  });
}

function setupDropdown(toggleSelector, menuSelector, rootSelector, onSelect) {
  const toggle = $(toggleSelector);
  const menu = $(menuSelector);
  const root = $(rootSelector);
  const items = () => [...menu.querySelectorAll('.dropdown-item')];

  const open = () => {
    closeDropdowns();
    menu.hidden = false;
    root.classList.add('open');
    toggle.setAttribute('aria-expanded', 'true');
  };

  const close = () => {
    menu.hidden = true;
    root.classList.remove('open');
    toggle.setAttribute('aria-expanded', 'false');
  };

  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    if (menu.hidden) open();
    else close();
  });

  toggle.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
      const first = items()[0];
      if (first) first.focus();
    }
  });

  menu.addEventListener('click', (event) => {
    const item = event.target.closest('.dropdown-item');
    if (!item) return;
    close();
    onSelect(item.dataset.value);
    toggle.focus();
  });

  menu.addEventListener('keydown', (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      (list[index + 1] || list[0]).focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      (list[index - 1] || list[list.length - 1]).focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      if (list[0]) list[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      if (list[list.length - 1]) list[list.length - 1].focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (index >= 0) {
        close();
        onSelect(list[index].dataset.value);
        toggle.focus();
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
      toggle.focus();
    }
  });
}

/* ---------- Events ---------- */

function bindEvents() {
  $('#addBtn').addEventListener('click', () => openItemDialog());
  $('#emptyAddBtn').addEventListener('click', () => openItemDialog());
  $('#itemForm').addEventListener('submit', saveItem);
  $('#settingsForm').addEventListener('submit', (event) => {
    event.preventDefault();
    state.settings.currency = $('#settingCurrency').value.trim() || DEFAULT_SETTINGS.currency;
    state.settings.price1 = $('#settingPrice1').value.trim() || DEFAULT_SETTINGS.price1;
    state.settings.price2 = $('#settingPrice2').value.trim() || DEFAULT_SETTINGS.price2;
    persistSettings();
    $('#settingsDialog').close();
    renderAll();
    toast('تم حفظ الإعدادات.');
  });

  $('#searchInput').addEventListener('input', (event) => {
    state.query = event.target.value;
    renderItems();
  });

  $('#itemsGrid').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.item-card');
    const item = state.items.find((entry) => entry.id === card.dataset.id);
    if (!item) return;
    if (button.dataset.action === 'edit') openItemDialog(item);
    if (button.dataset.action === 'delete') deleteItem(item);
  });

  $('#imageInput').addEventListener('change', (event) => {
    handleImageFile(event.target.files && event.target.files[0]);
  });

  $('#categoryChips').addEventListener('click', (event) => {
    const chip = event.target.closest('[data-category]');
    if (!chip) return;
    $('#fieldCategory').value = chip.dataset.category;
    $('#fieldCategory').focus();
  });

  $('#removeImageBtn').addEventListener('click', () => {
    pendingImage = null;
    $('#imageInput').value = '';
    renderPhotoPreview();
  });

  $('#settingsBtn').addEventListener('click', () => {
    $('#settingCurrency').value = state.settings.currency;
    $('#settingPrice1').value = state.settings.price1;
    $('#settingPrice2').value = state.settings.price2;
    showModal($('#settingsDialog'));
  });

  $('#themeBtn').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    persistSettings();
    applyTheme();
  });

  setupDropdown('#categoryToggle', '#categoryMenu', '#categoryDropdown', selectCategory);
  setupDropdown('#sortToggle', '#sortMenu', '#sortDropdown', selectSort);

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.dropdown')) closeDropdowns();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDropdowns();
  });

  $('#exportBtn').addEventListener('click', exportBackup);
  $('#importBtn').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', (event) => importBackup(event.target.files && event.target.files[0]));

  document.querySelectorAll('[data-close]').forEach((button) => {
    button.addEventListener('click', () => {
      const dialog = document.getElementById(button.dataset.close);
      if (dialog) dialog.close();
    });
  });

  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  });

  $('#confirmOk').addEventListener('click', () => {
    const resolve = confirmResolver;
    confirmResolver = null;
    $('#confirmDialog').close();
    if (resolve) resolve(true);
  });

  $('#confirmDialog').addEventListener('close', () => {
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(false);
  });
}

/* ---------- Start ---------- */

loadData();
bindEvents();
renderAll();
