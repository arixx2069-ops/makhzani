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
  sort: 'newest',
  selectionMode: false,
  selectedIds: new Set()
};

let editingId = null;
let pendingImage = null;
let confirmResolver = null;
let toastTimer = null;
let pdfFiles = [];
let pdfMerged = [];
let pdfBusy = false;

const $ = (selector, root = document) => root.querySelector(selector);

const numberFormatter = new Intl.NumberFormat('ar-IQ', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0
});

/* ---------- Helpers ---------- */

const isNative = () => Boolean(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());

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
  const img = typeof raw.image === 'string' ? raw.image : null;
  let image = null;
  if (img && (img.startsWith('data:image/') || img.startsWith('file:') || img.startsWith('http://') || img.startsWith('https://'))) {
    image = img;
  } else if (img && img.startsWith('makhzani-img:')) {
    image = img; // resolved later
  }
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : createId(),
    name,
    category: String(raw.category || '').trim(),
    quantity: toNumber(raw.quantity, 0),
    price1: toNumber(raw.price1, 0),
    price2: toNumber(raw.price2, 0),
    note: String(raw.note || '').trim(),
    image,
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

const APP_VERSION = '1.2.3';

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.settings.theme === 'dark' ? 'dark' : 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', state.settings.theme === 'dark' ? '#0f1917' : '#0d6b5a');
  const v = document.getElementById('appVersionLabel');
  if (v) v.textContent = APP_VERSION;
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

function updateSelectionUI() {
  const bar = $('#selectionBar');
  if (!bar) return;

  if (!state.items.length) {
    state.selectionMode = false;
    state.selectedIds.clear();
  }

  const visible = visibleItems();
  const selected = state.items.filter((item) => state.selectedIds.has(item.id));
  const selectedVisible = visible.filter((item) => state.selectedIds.has(item.id));
  const selectAll = $('#selectAllItems');

  bar.hidden = !state.selectionMode;
  $('#selectModeBtn').hidden = state.selectionMode;
  $('#deleteAllBtn').disabled = state.items.length === 0;
  $('#selectionCount').textContent = `${formatNumber(selected.length)} محدد`;
  $('#deleteSelectedBtn').disabled = selected.length === 0;

  if (selectAll) {
    selectAll.checked = visible.length > 0 && selectedVisible.length === visible.length;
    selectAll.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length;
  }
}

function setSelectionMode(enabled) {
  state.selectionMode = Boolean(enabled);
  if (!state.selectionMode) state.selectedIds.clear();
  renderItems();
}

function setItemSelected(id, selected) {
  if (selected) state.selectedIds.add(id);
  else state.selectedIds.delete(id);

  const card = [...document.querySelectorAll('.item-card')]
    .find((entry) => entry.dataset.id === id);
  if (card) card.classList.toggle('selected', selected);

  updateSelectionUI();
}

async function deleteSelectedItems() {
  const ids = [...state.selectedIds];
  if (!ids.length) return;

  const confirmed = await askConfirm(
    `هل تريد حذف ${formatNumber(ids.length)} صنفاً محدداً نهائياً؟ لا يمكن التراجع إلا من نسخة احتياطية.`
  );
  if (!confirmed) return;

  const previous = state.items;
  state.items = state.items.filter((item) => !state.selectedIds.has(item.id));
  if (!persistItems()) {
    state.items = previous;
    renderAll();
    return;
  }

  state.selectionMode = false;
  state.selectedIds.clear();
  renderAll();
  toast(`تم حذف ${formatNumber(ids.length)} صنف.`);
}

async function deleteAllItems() {
  const count = state.items.length;
  if (!count) return;

  const confirmed = await askConfirm(
    `هل تريد حذف جميع الأصناف (${formatNumber(count)}) نهائياً؟ لا يمكن التراجع إلا من نسخة احتياطية.`
  );
  if (!confirmed) return;

  const previous = state.items;
  state.items = [];
  if (!persistItems()) {
    state.items = previous;
    renderAll();
    return;
  }

  state.selectionMode = false;
  state.selectedIds.clear();
  renderAll();
  toast('تم حذف كل الأصناف من المخزون.');
}

function priceLabels() {
  $('#price1Field > span').textContent = state.settings.price1;
  $('#price2Field > span').textContent = state.settings.price2;
}

const imageUrlCache = new Map();

async function resolveImageSrc(image) {
  if (!image) return null;
  if (!image.startsWith('makhzani-img:')) return image;
  if (imageUrlCache.has(image)) return imageUrlCache.get(image);
  if (!isNative()) return null;
  try {
    const filename = image.slice('makhzani-img:'.length);
    const { Filesystem } = window.Capacitor.Plugins;
    const file = await Filesystem.readFile({ path: filename, directory: 'DATA' });
    const data = typeof file.data === 'string' ? file.data : '';
    const uri = `data:image/jpeg;base64,${data}`;
    imageUrlCache.set(image, uri);
    return uri;
  } catch (e) {
    console.warn('resolve image failed', e);
    return null;
  }
}

function imageMarkup(image, name) {
  if (image) {
    const src = escapeHtml(image);
    return `<img src="${src}" alt="${escapeHtml(name)}" loading="lazy" data-mkimg="${src.startsWith('makhzani-img:') ? src : ''}">`;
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
  const selected = state.selectedIds.has(item.id);

  return `
    <article class="item-card${state.selectionMode ? ' selection-mode' : ''}${selected ? ' selected' : ''}" data-id="${escapeHtml(item.id)}"${state.selectionMode ? ` aria-selected="${selected}"` : ''}>
      <div class="item-photo">
        ${imageMarkup(item.image, item.name)}
        ${state.selectionMode ? `
          <label class="item-select" title="تحديد ${escapeHtml(item.name)}">
            <input class="item-check" type="checkbox" data-id="${escapeHtml(item.id)}" ${selected ? 'checked' : ''} aria-label="تحديد ${escapeHtml(item.name)}">
          </label>` : ''}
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

  if (state.selectionMode) {
    const visibleIds = new Set(items.map((item) => item.id));
    for (const id of [...state.selectedIds]) {
      if (!visibleIds.has(id)) state.selectedIds.delete(id);
    }
  }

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

  updateSelectionUI();
  if (isNative()) {
    grid.querySelectorAll('img[data-mkimg^="makhzani-img:"]').forEach((img) => {
      const key = img.getAttribute('data-mkimg');
      resolveImageSrc(key).then((u) => { if (u) img.src = u; });
    });
  }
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
    const src = pendingImage.startsWith('makhzani-img:') ? '' : escapeHtml(pendingImage);
    if (pendingImage.startsWith('makhzani-img:')) {
      preview.innerHTML = `<img alt="معاينة الصورة" data-pending-native="1">`;
      resolveImageSrc(pendingImage).then((u) => {
        const img = preview.querySelector('img');
        if (img && u) img.src = u;
      });
    } else {
      preview.innerHTML = `<img src="${src}" alt="معاينة الصورة">`;
    }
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

async function saveItem(event) {
  event.preventDefault();

  const name = $('#fieldName').value.trim();
  if (!name) {
    $('#fieldName').focus();
    toast('اكتب اسم الصنف أولاً.', 'error');
    return;
  }

  const existing = editingId ? state.items.find((item) => item.id === editingId) : null;
  const itemId = existing ? existing.id : createId();
  let imageToStore = pendingImage;

  if (isNative() && pendingImage && pendingImage.startsWith('data:image/')) {
    try {
      const { Filesystem } = window.Capacitor.Plugins;
      const filename = `img_${itemId}.jpg`;
      const base64Data = pendingImage.split(',')[1] || '';
      await Filesystem.writeFile({
        path: filename,
        data: base64Data,
        directory: 'DATA'
      });
      imageToStore = `makhzani-img:${filename}`;
    } catch (err) {
      console.error(err);
      toast('تعذّر حفظ الصورة على الجهاز.', 'error');
      return;
    }
  } else if (isNative() && !pendingImage && existing && existing.image && existing.image.startsWith('makhzani-img:')) {
    try {
      const { Filesystem } = window.Capacitor.Plugins;
      const filename = existing.image.slice('makhzani-img:'.length);
      await Filesystem.deleteFile({ path: filename, directory: 'DATA' });
    } catch (e) { /* ignore */ }
    imageToStore = null;
  } else if (!isNative()) {
    imageToStore = pendingImage;
  } else if (isNative() && pendingImage && pendingImage.startsWith('makhzani-img:')) {
    imageToStore = pendingImage;
  }

  const item = {
    id: itemId,
    name,
    category: $('#fieldCategory').value.trim(),
    quantity: toNumber($('#fieldQuantity').value, 0),
    price1: toNumber($('#fieldPrice1').value, 0),
    price2: toNumber($('#fieldPrice2').value, 0),
    note: $('#fieldNote').value.trim(),
    image: imageToStore,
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

/* ---------- PDF import ---------- */

function pdfTool() {
  if (!window.MakhzaniPdf) {
    toast('تعذّر تحميل أداة PDF. أعد فتح التطبيق.', 'error');
    return null;
  }
  return window.MakhzaniPdf;
}

function resetPdfDialog() {
  pdfFiles = [];
  pdfMerged = [];
  pdfBusy = false;

  const input = $('#pdfFileInput');
  if (input) input.value = '';
  $('#pdfFileList').hidden = true;
  $('#pdfFileList').innerHTML = '';
  $('#pdfStatus').hidden = true;
  $('#pdfStatus').textContent = '';
  $('#pdfPreviewWrap').hidden = true;
  $('#pdfPreviewBody').innerHTML = '';
  $('#pdfPreviewCount').textContent = '0 صنف';
  $('#pdfPreviewHint').textContent = '';
  $('#pdfCheckAll').checked = true;
  $('#pdfCheckAll').indeterminate = false;
  $('#pdfApplyBtn').disabled = true;

  const mergeMode = document.querySelector('input[name="pdfImportMode"][value="merge"]');
  if (mergeMode) mergeMode.checked = true;
}

function openPdfDialog() {
  resetPdfDialog();
  showModal($('#pdfDialog'));
}

function shortPriceLabel(label) {
  return String(label || '').replace(/^سعر\s+/, '');
}

function renderPdfFileList() {
  const list = $('#pdfFileList');
  list.hidden = !pdfFiles.length;
  list.innerHTML = pdfFiles.map((file, index) => `
    <div class="pdf-file-card" data-file-index="${index}">
      <div class="pdf-file-info">
        <strong>${escapeHtml(file.fileName)}</strong>
        <span>${formatNumber(file.pageCount)} صفحات · ${formatNumber(file.rows.length)} صنف</span>
      </div>
      <div class="pdf-type-switch" role="group" aria-label="نوع السعر لهذا الملف">
        <button type="button" class="${file.priceType === 'price1' ? 'active' : ''}" data-price-type="price1">${escapeHtml(state.settings.price1)}</button>
        <button type="button" class="${file.priceType === 'price2' ? 'active' : ''}" data-price-type="price2">${escapeHtml(state.settings.price2)}</button>
      </div>
    </div>
  `).join('');
}

function updatePdfPreview() {
  const tool = pdfTool();
  if (!tool) return;

  pdfMerged = tool.mergeRows(pdfFiles);
  const body = $('#pdfPreviewBody');
  body.innerHTML = pdfMerged.map((item, index) => `
    <tr>
      <td><input class="pdf-row-check" type="checkbox" data-index="${index}" checked aria-label="تحديد ${escapeHtml(item.name)}"></td>
      <td class="pdf-name">${escapeHtml(item.name)}</td>
      <td>${item.quantity > 0 ? formatNumber(item.quantity) : '—'}</td>
      <td>${item.price1 > 0 ? formatNumber(item.price1) : '—'}</td>
      <td>${item.price2 > 0 ? formatNumber(item.price2) : '—'}</td>
    </tr>
  `).join('');

  const price1Count = pdfMerged.filter((item) => item.price1 > 0).length;
  const price2Count = pdfMerged.filter((item) => item.price2 > 0).length;
  const hintParts = [];
  hintParts.push(price1Count ? `${formatNumber(price1Count)} بسعر ${shortPriceLabel(state.settings.price1)}` : `لا توجد أسعار ${shortPriceLabel(state.settings.price1)}`);
  if (price2Count) hintParts.push(`${formatNumber(price2Count)} بسعر ${shortPriceLabel(state.settings.price2)}`);
  else hintParts.push(`لا توجد أسعار ${shortPriceLabel(state.settings.price2)}`);

  $('#pdfPreviewCount').textContent = `${formatNumber(pdfMerged.length)} صنف`;
  $('#pdfPreviewHint').textContent = hintParts.join(' · ');
  $('#pdfPrice1Head').textContent = state.settings.price1;
  $('#pdfPrice2Head').textContent = state.settings.price2;
  $('#pdfPreviewWrap').hidden = !pdfMerged.length;
  $('#pdfCheckAll').checked = true;
  $('#pdfCheckAll').indeterminate = false;
  updatePdfApplyState();
}

function updatePdfApplyState() {
  const checks = [...document.querySelectorAll('#pdfPreviewBody .pdf-row-check')];
  const checked = checks.filter((check) => check.checked);
  const checkAll = $('#pdfCheckAll');
  if (checkAll) {
    checkAll.checked = checks.length > 0 && checked.length === checks.length;
    checkAll.indeterminate = checked.length > 0 && checked.length < checks.length;
  }
  $('#pdfApplyBtn').disabled = checked.length === 0;
}
async function handlePdfFiles(fileList) {
  const tool = pdfTool();
  if (!tool || pdfBusy) return;

  const files = Array.from(fileList || []);
  if (!files.length) return;
  const invalid = files.find((file) => file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name || ''));
  if (invalid) {
    toast('الملف المختار ليس PDF.', 'error');
    return;
  }

  // Merge with existing: replace file if same name exists, else add (max 2)
  const existing = [...pdfFiles];

  pdfBusy = true;
  $('#pdfApplyBtn').disabled = true;
  $('#pdfPreviewWrap').hidden = true;
  $('#pdfPreviewBody').innerHTML = '';

  const status = $('#pdfStatus');
  status.hidden = false;
  status.textContent = 'جارٍ قراءة ملفات PDF...';

  try {
    const toAdd = [];
    for (const file of files) {
      const detected = tool.detectPriceType(file.name);
      const hasWholesale = existing.some((entry) => entry.priceType === 'price1') || toAdd.some((entry) => entry.priceType === 'price1');
      const hasRetail = existing.some((entry) => entry.priceType === 'price2') || toAdd.some((entry) => entry.priceType === 'price2');
      const fallbackType = detected || (hasWholesale && !hasRetail ? 'price2' : (!hasWholesale && hasRetail ? 'price1' : 'price1'));
      const result = await tool.parsePdfFile(file, detected || fallbackType);
      if (!result.rows.length) throw new Error(`لم نجد أصنافاً في الملف: ${file.name}`);
      // replace if same filename already present
      const idx = existing.findIndex((e) => e.fileName === result.fileName);
      if (idx >= 0) existing.splice(idx, 1);
      toAdd.push(result);
    }

    const combined = [...existing, ...toAdd];
    if (combined.length > 2) {
      toast('يمكن استيراد ملفي جملة ومفرد فقط (حد أقصى ملفين).', 'error');
      pdfBusy = false;
      updatePdfApplyState();
      return;
    }

    pdfFiles = combined;
    renderPdfFileList();
    updatePdfPreview();

    const hasWholesale = pdfFiles.some((entry) => entry.priceType === 'price1');
    const hasRetail = pdfFiles.some((entry) => entry.priceType === 'price2');
    let msg = `تمت قراءة ${formatNumber(pdfFiles.length)} ملف.`;
    if (pdfFiles.length === 2 && hasWholesale && hasRetail) {
      msg = `تمت قراءة ملفي الجملة والمفرد (${formatNumber(pdfMerged.length)} صنف بعد الدمج). تأكد من النوع تحت كل ملف ثم استورد.`;
    } else if (pdfFiles.length === 1 && !hasRetail) {
      msg = `تم اختيار ملف واحد (جملة). أضف ملف المفرد الآن (زر "اختيار PDF").`;
    } else if (pdfFiles.length === 1 && hasRetail) {
      msg = `تم اختيار ملف واحد (مفرد). أضف ملف الجملة الآن (زر "اختيار PDF").`;
    } else if (pdfFiles.length === 2 && (!hasWholesale || !hasRetail)) {
      msg = `الملفان موجودان لكن أحد النوعين غير محدد بشكل صحيح. غيّر النوع تحت كل ملف (جملة/مفرد).`;
    }
    status.textContent = msg;
  } catch (error) {
    console.error(error);
    renderPdfFileList();
    $('#pdfPreviewWrap').hidden = pdfFiles.length === 0 || !pdfMerged.length;
    status.textContent = error && error.message ? error.message : 'تعذّرت قراءة ملف PDF.';
    status.classList.add('error');
    setTimeout(() => status.classList.remove('error'), 4000);
  } finally {
    pdfBusy = false;
    updatePdfApplyState();
  }
}

function applyPdfImport() {
  const tool = pdfTool();
  if (!tool) return;

  const selected = [...document.querySelectorAll('#pdfPreviewBody .pdf-row-check:checked')]
    .map((check) => pdfMerged[Number(check.dataset.index)])
    .filter(Boolean);

  if (!selected.length) {
    toast('حدد صنفاً واحداً على الأقل للاستيراد.', 'error');
    return;
  }

  const modeInput = document.querySelector('input[name="pdfImportMode"]:checked');
  const mode = modeInput ? modeInput.value : 'merge';
  const previous = state.items;
  const byKey = new Map();

  for (const item of state.items) {
    const key = tool.normalizeKey(item.name);
    if (key && !byKey.has(key)) byKey.set(key, item);
  }

  let added = 0;
  let updated = 0;
  const next = [...state.items];

  for (const row of selected) {
    const key = tool.normalizeKey(row.name);
    const existing = key ? byKey.get(key) : null;

    if (existing) {
      if (mode === 'new') continue;
      const index = next.findIndex((item) => item.id === existing.id);
      if (index === -1) continue;

      const current = next[index];
      next[index] = {
        ...current,
        quantity: Number.isFinite(row.quantity) && row.quantity >= 0 ? row.quantity : current.quantity,
        price1: row.price1 > 0 ? row.price1 : current.price1,
        price2: row.price2 > 0 ? row.price2 : current.price2,
        updatedAt: new Date().toISOString()
      };
      updated += 1;
    } else {
      const item = normalizeItem({
        name: row.name,
        quantity: row.quantity,
        price1: row.price1,
        price2: row.price2
      });
      if (item) {
        next.unshift(item);
        if (key) byKey.set(key, item);
        added += 1;
      }
    }
  }

  state.items = next;

  if (!persistItems()) {
    state.items = previous;
    return;
  }

  renderAll();
  $('#pdfDialog').close();

  if (!added && !updated) {
    toast('لا توجد أصناف جديدة أو تغييرات للاستيراد.');
  } else {
    toast(`تم استيراد ${formatNumber(added)} صنفاً جديداً وتحديث ${formatNumber(updated)} صنفاً.`);
  }
}

/* ---------- Events ---------- */

function bindEvents() {
  $('#addBtn').addEventListener('click', () => openItemDialog());
  $('#emptyAddBtn').addEventListener('click', () => openItemDialog());
  $('#selectModeBtn').addEventListener('click', () => setSelectionMode(true));
  $('#cancelSelectionBtn').addEventListener('click', () => setSelectionMode(false));
  $('#deleteSelectedBtn').addEventListener('click', deleteSelectedItems);
  $('#deleteAllBtn').addEventListener('click', deleteAllItems);
  $('#selectAllItems').addEventListener('change', (event) => {
    for (const item of visibleItems()) {
      if (event.target.checked) state.selectedIds.add(item.id);
      else state.selectedIds.delete(item.id);
    }
    renderItems();
  });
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
    if (state.selectionMode) {
      const card = event.target.closest('.item-card');
      if (!card || event.target.closest('.item-select')) return;
      const checkbox = card.querySelector('.item-check');
      if (!checkbox) return;
      checkbox.checked = !checkbox.checked;
      setItemSelected(card.dataset.id, checkbox.checked);
      return;
    }

    const button = event.target.closest('[data-action]');
    if (!button) return;
    const card = button.closest('.item-card');
    const item = state.items.find((entry) => entry.id === card.dataset.id);
    if (!item) return;
    if (button.dataset.action === 'edit') openItemDialog(item);
    if (button.dataset.action === 'delete') deleteItem(item);
  });

  $('#itemsGrid').addEventListener('change', (event) => {
    if (!event.target.classList.contains('item-check')) return;
    setItemSelected(event.target.dataset.id, event.target.checked);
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

  $('#pdfBtn').addEventListener('click', openPdfDialog);
  $('#pdfFileInput').addEventListener('change', (event) => {
    const files = Array.from(event.target.files || []);
    handlePdfFiles(files);
    event.target.value = '';
  });
  $('#pdfFileList').addEventListener('click', (event) => {
    const button = event.target.closest('[data-price-type]');
    const card = button && button.closest('[data-file-index]');
    if (!button || !card) return;
    const file = pdfFiles[Number(card.dataset.fileIndex)];
    if (!file) return;
    file.priceType = button.dataset.priceType;
    renderPdfFileList();
    updatePdfPreview();
  });
  $('#pdfPreviewBody').addEventListener('change', (event) => {
    if (event.target.classList.contains('pdf-row-check')) updatePdfApplyState();
  });
  $('#pdfCheckAll').addEventListener('change', (event) => {
    document.querySelectorAll('#pdfPreviewBody .pdf-row-check').forEach((check) => {
      check.checked = event.target.checked;
    });
    updatePdfApplyState();
  });
  $('#pdfApplyBtn').addEventListener('click', applyPdfImport);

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
