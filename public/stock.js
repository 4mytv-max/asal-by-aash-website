/* ASAL by Aash — Stock Management page logic (owner only) */
(function () {
  'use strict';

  var token = sessionStorage.getItem('asal_admin_token') || null;
  var fabricUrl = null;
  var editingId = null;
  var editingModels = []; // existing models when editing: [{name, image_url, price}]

  var loginGate = document.getElementById('login-gate');
  var stockMain = document.getElementById('stock-main');
  var loginBtn = document.getElementById('stock-login-btn');
  var loginError = document.getElementById('login-error');
  var pwInput = document.getElementById('stock-password');

  var fabricInput = document.getElementById('fabric-photo');
  var fabricPreviewWrap = document.getElementById('fabric-preview-wrap');
  var fabricPreview = document.getElementById('fabric-preview');
  var nameInput = document.getElementById('fabric-name');
  var categorySelect = document.getElementById('fabric-category');
  var categoryNewInput = document.getElementById('fabric-category-new');
  var suggestBtn = document.getElementById('suggest-btn');
  var publishBtn = document.getElementById('publish-btn');
  var publishStatus = document.getElementById('publish-status');
  var stockList = document.getElementById('stock-list');
  var stockCount = document.getElementById('stock-count');

  function setStatus(el, msg, kind) {
    el.textContent = msg || '';
    el.className = 'stock-status' + (kind ? ' ' + kind : '');
  }

  // --- Category select (shared by the Add form and Edit mode) ---
  var NEW_CATEGORY_VALUE = '__new__';
  var FALLBACK_CATEGORIES = ['Co-ord Sets', 'Kurtis', 'Frock Nighties', 'Kids Wear'];

  function rowCategory(r) {
    return (r && r.category && String(r.category).trim()) || 'Co-ord Sets';
  }

  // --- Category order (owner-saved via group-heading arrows) ---
  // Mirrors the website: categories named in site_content 'category_order'
  // come first in that sequence; the rest keep first-appearance order.
  var categoryOrder = [];

  function parseCategoryOrder(raw) {
    try {
      var parsed = JSON.parse(raw || '');
      if (!Array.isArray(parsed)) return [];
      var out = [];
      parsed.forEach(function (v) {
        if (typeof v === 'string' && v.trim() && out.indexOf(v.trim()) === -1) out.push(v.trim());
      });
      return out;
    } catch (e) { return []; }
  }

  function orderGroups(groups) {
    var first = [];
    categoryOrder.forEach(function (c) {
      groups.forEach(function (g) { if (g.cat === c) first.push(g); });
    });
    var rest = groups.filter(function (g) { return categoryOrder.indexOf(g.cat) === -1; });
    return first.concat(rest);
  }

  function syncCategoryNewVisibility() {
    if (!categorySelect || !categoryNewInput) return;
    var show = categorySelect.value === NEW_CATEGORY_VALUE;
    categoryNewInput.style.display = show ? 'block' : 'none';
    if (show) categoryNewInput.focus();
  }

  // Rebuild the options from the catalog rows' distinct categories
  // (fallback list when there are no rows yet), keeping the current
  // selection whenever it still exists.
  function populateCategoryOptions(rows) {
    if (!categorySelect) return;
    var prev = categorySelect.value;
    var cats = [];
    (rows || []).forEach(function (r) {
      var c = rowCategory(r);
      if (cats.indexOf(c) === -1) cats.push(c);
    });
    if (!cats.length) cats = FALLBACK_CATEGORIES.slice();
    categorySelect.innerHTML = '';
    cats.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c;
      opt.textContent = c;
      categorySelect.appendChild(opt);
    });
    var newOpt = document.createElement('option');
    newOpt.value = NEW_CATEGORY_VALUE;
    newOpt.textContent = '＋ New category…';
    categorySelect.appendChild(newOpt);
    if (prev === NEW_CATEGORY_VALUE) categorySelect.value = NEW_CATEGORY_VALUE;
    else if (prev && cats.indexOf(prev) !== -1) categorySelect.value = prev;
    else categorySelect.value = cats[0];
    syncCategoryNewVisibility();
    refreshModelNameDefaults();
  }

  // Prefill the select for Edit mode, adding the row's category as an
  // option first if it is not already there.
  function setCategorySelection(cat) {
    if (!categorySelect) return;
    var found = false;
    Array.prototype.forEach.call(categorySelect.options, function (o) { if (o.value === cat) found = true; });
    if (!found) {
      var opt = document.createElement('option');
      opt.value = cat;
      opt.textContent = cat;
      categorySelect.insertBefore(opt, categorySelect.options[categorySelect.options.length - 1] || null);
    }
    categorySelect.value = cat;
    if (categoryNewInput) categoryNewInput.value = '';
    syncCategoryNewVisibility();
  }

  function resetCategorySelection() {
    if (!categorySelect) return;
    if (categoryNewInput) categoryNewInput.value = '';
    categorySelect.value = categorySelect.options.length ? categorySelect.options[0].value : '';
    syncCategoryNewVisibility();
  }

  function chosenCategory() {
    if (!categorySelect) return 'Co-ord Sets';
    if (categorySelect.value === NEW_CATEGORY_VALUE) {
      var v = categoryNewInput ? categoryNewInput.value.trim() : '';
      return v || 'Co-ord Sets';
    }
    return categorySelect.value || 'Co-ord Sets';
  }

  // Model-name default: the fabric's category comes first in every new
  // model name ("Cord Set - " etc.) so only the neck/style part needs
  // typing. Known categories use their display label; any other —
  // including a brand-new category — uses the category name itself.
  var MODEL_NAME_LABELS = { 'Co-ord Sets': 'Cord Set', 'KURTHI': 'Kurthi', 'Frock Nighty': 'Frock Nighty' };
  function modelNameDefault() {
    var cat = chosenCategory();
    var label = MODEL_NAME_LABELS[cat] || cat;
    return label ? label + ' - ' : '';
  }
  // Refresh model-name fields that still hold an untouched auto default
  // (or are empty) to the current category's default. Names the user
  // typed, and names loaded from an existing fabric, never change.
  function refreshModelNameDefaults() {
    var def = modelNameDefault();
    Array.prototype.forEach.call(document.querySelectorAll('.model-name'), function (inp) {
      if (inp.value === '' || inp.value === inp.dataset.autoValue) {
        inp.value = def;
        inp.dataset.autoValue = def;
      }
    });
  }

  if (categorySelect) {
    categorySelect.addEventListener('change', function () {
      syncCategoryNewVisibility();
      refreshModelNameDefaults();
    });
    populateCategoryOptions([]);
  }
  if (categoryNewInput) {
    categoryNewInput.addEventListener('input', refreshModelNameDefaults);
  }

  function adminFetch(path, opts) {
    opts = opts || {};
    opts.headers = opts.headers || {};
    opts.headers['X-Admin-Token'] = token;
    return fetch(path, opts).then(function (r) {
      return r.json().then(function (d) { return { ok: r.ok, status: r.status, d: d }; });
    });
  }

  function requireAuth(res) {
    if (res.status === 401) {
      token = null;
      sessionStorage.removeItem('asal_admin_token');
      stockMain.hidden = true;
      loginGate.hidden = false;
      loginError.hidden = false;
      loginError.textContent = 'Session expired. Please login again.';
      return true;
    }
    return false;
  }

  function doLogin() {
    var pw = pwInput.value;
    setStatus(loginError, '');
    loginError.hidden = true;
    fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pw }),
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (res.ok && res.d.token) {
          token = res.d.token;
          sessionStorage.setItem('asal_admin_token', token);
          pwInput.value = '';
          loginGate.hidden = true;
          stockMain.hidden = false;
          loadStockList();
        } else {
          loginError.hidden = false;
          loginError.textContent = 'Wrong password. Try again.';
        }
      })
      .catch(function () {
        loginError.hidden = false;
        loginError.textContent = 'Login failed. Check your connection.';
      });
  }

  loginBtn.addEventListener('click', doLogin);
  pwInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });

  function uploadImage(file, onProgress) {
    return new Promise(function (resolve, reject) {
      if (file.size > 15 * 1024 * 1024) {
        reject(new Error('Photo is too large (max 15MB). Please use a smaller photo.'));
        return;
      }
      var xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/upload');
      // Use the live token variable (set at login)
      var liveToken = token || sessionStorage.getItem('asal_admin_token') || '';
      if (liveToken) xhr.setRequestHeader('X-Admin-Token', liveToken);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onProgress) {
          onProgress(Math.round((e.loaded / e.total) * 100));
        }
      };
      xhr.onload = function () {
        try {
          var d = JSON.parse(xhr.responseText);
          if (xhr.status === 401) { requireAuth({ ok: false, status: 401 }); reject(new Error('auth')); return; }
          if (xhr.status >= 200 && xhr.status < 300 && d.url) resolve(d.url);
          else reject(new Error((d && d.error) || 'Upload failed (code ' + xhr.status + ')'));
        } catch (e) { reject(new Error('Upload failed')); }
      };
      xhr.onerror = function () { reject(new Error('Upload failed - network error')); };
      xhr.ontimeout = function () { reject(new Error('Upload timed out')); };
      xhr.timeout = 120000;
      var fd = new FormData();
      fd.append('image', file);
      xhr.send(fd);
    });
  }
  function showUploadProgress(pct) {
    setStatus(publishStatus, 'Uploading… ' + pct + '%', 'ok');
  }

  // Fabric photo: preview + upload immediately
  fabricInput.addEventListener('change', function () {
    var file = fabricInput.files[0];
    if (!file) return;
    setStatus(publishStatus, '');
    fabricPreview.src = URL.createObjectURL(file);
    fabricPreviewWrap.style.display = 'block';
    suggestBtn.disabled = true;
    setStatus(publishStatus, 'Uploading fabric photo… 0%');
    uploadImage(file, function(pct) { setStatus(publishStatus, 'Uploading fabric photo… ' + pct + '%', 'ok'); })
      .then(function (url) {
        fabricUrl = url;
        suggestBtn.disabled = false;
        setStatus(publishStatus, 'Photo uploaded. You can suggest a name with AI.', 'ok');
      })
      .catch(function (err) {
        if (err.message === 'auth') setStatus(publishStatus, 'Session expired. Please login again, then re-select the photo.', 'err');
        else setStatus(publishStatus, 'Photo upload failed: ' + err.message, 'err');
      });
  });

  // AI name suggestion - sends a small preview, original stays full quality
  function makePreview(file, maxSize, cb) {
    var img = new Image();
    img.onload = function () {
      var scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      var w = Math.round(img.width * scale), h = Math.round(img.height * scale);
      var c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(img.src);
      cb(c.toDataURL('image/jpeg', 0.7).split(',')[1]);
    };
    img.onerror = function () { cb(null); };
    img.src = URL.createObjectURL(file);
  }

  var fabricFile = null;
  // Store the file when selected
  var origHandler = fabricInput.onchange;
  fabricInput.addEventListener('change', function () {
    if (fabricInput.files && fabricInput.files[0]) fabricFile = fabricInput.files[0];
  });

  suggestBtn.addEventListener('click', function () {
    if (!fabricUrl) return;
    suggestBtn.disabled = true;
    suggestBtn.textContent = '🤖 Thinking…';
    var sendPreview = function (previewB64) {
      var body = previewB64
        ? { image_preview: previewB64 }
        : { image_url: fabricUrl };
      adminFetch('/api/admin/suggest-name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      .then(function (res) {
        if (requireAuth(res)) return;
        if (res.ok && res.d.name) {
          nameInput.value = res.d.name;
          setStatus(publishStatus, 'AI suggested a name — you can edit it.', 'ok');
        } else {
          setStatus(publishStatus, (res.d && res.d.error) || 'Could not suggest a name.', 'err');
        }
      })
      .catch(function () {
        setStatus(publishStatus, 'Could not suggest a name. Try again.', 'err');
      })
      .finally(function () {
        suggestBtn.disabled = false;
        suggestBtn.textContent = '🤖 Suggest Name';
      });
    };
    if (fabricFile) {
      makePreview(fabricFile, 512, sendPreview);
    } else {
      sendPreview(null);
    }
  });

  // Model photo slots (uses addModelSlot defined above)
  var modelCount = 0;

  // Add more model photo slots dynamically
  var addModelBtn = document.getElementById('add-model-btn');
  if (addModelBtn) {
    addModelBtn.addEventListener('click', function () {
      addModelSlot('', '', '');
    });
  }

  // Multi-select from gallery: pick many photos at once
  var multiBtn = document.getElementById('multi-select-btn');
  var multiInput = document.getElementById('multi-file-input');
  if (multiBtn && multiInput) {
    multiBtn.addEventListener('click', function () { multiInput.click(); });
    multiInput.addEventListener('change', function () {
      var files = Array.prototype.slice.call(multiInput.files);
      if (!files.length) return;
      setStatus(publishStatus, 'Adding ' + files.length + ' photos…', 'ok');
      files.forEach(function (file) {
        addModelSlot('', '', '');
        // Get the last added slot and set the file
        var slots = document.querySelectorAll('.model-slot');
        var div = slots[slots.length - 1];
        var fi = div.querySelector('.model-photo');
        var dt = new DataTransfer();
        dt.items.add(file);
        fi.files = dt.files;
        div.querySelector('.stock-preview img').src = URL.createObjectURL(file);
        div.querySelector('.stock-preview').style.display = 'block';
      });
      multiInput.value = '';
      setStatus(publishStatus, files.length + ' photos added! You can remove any before publishing.', 'ok');
    });
  }

  // Publish (add) or Update (edit)
  publishBtn.addEventListener('click', function () {
    var name = nameInput.value.trim();
    if (!fabricUrl) {
      setStatus(publishStatus, 'Please choose a fabric photo first.', 'err');
      return;
    }
    if (!name) {
      setStatus(publishStatus, 'Please enter a fabric name (or use Suggest Name).', 'err');
      nameInput.focus();
      return;
    }
    var isEdit = editingId !== null;
    var slots = Array.prototype.slice.call(document.querySelectorAll('.model-slot'));
    var filledModels = slots.filter(function (s) {
      return s.querySelector('.model-photo').files[0] || s.dataset.existingUrl;
    }).length;
    var actionWord = isEdit ? 'Update' : 'Publish';
    if (!confirm(actionWord + ' "' + name + '"?\n\nFabric photo: 1\nModel photos: ' + filledModels + '\n\n' + (isEdit ? 'Changes will be saved.' : 'This will be visible to customers.'))) return;
    publishBtn.disabled = true;
    setStatus(publishStatus, isEdit ? 'Updating…' : 'Publishing…');

    // Upload new files, keep existing URLs
    var uploads = slots.map(function (slot) {
      var fileInput = slot.querySelector('.model-photo');
      var file = fileInput.files[0];
      if (file) {
        return uploadImage(file, showUploadProgress).catch(function (err) {
          setStatus(publishStatus, 'Upload failed: ' + err.message, 'err');
          return '';
        }).then(function (url) {
          return { url: url, name: slot.querySelector('.model-name').value.trim(), price: slot.querySelector('.model-price').value.trim() };
        });
      } else if (slot.dataset.existingUrl) {
        return Promise.resolve({ url: slot.dataset.existingUrl, name: slot.querySelector('.model-name').value.trim(), price: slot.querySelector('.model-price').value.trim() });
      }
      return Promise.resolve(null);
    });

    Promise.all(uploads)
      .then(function (results) {
        var models = results.filter(function (r) { return r && r.url; });
        var body = {
          fabric_name: name,
          fabric_image_url: fabricUrl,
          category: chosenCategory(),
          model_names: models.map(function (m) { return m.name; }),
          model_image_urls: models.map(function (m) { return m.url; }),
          model_prices: models.map(function (m) { return m.price; }),
        };
        var url = isEdit ? '/api/admin/catalog/' + editingId : '/api/admin/catalog';
        var method = isEdit ? 'PUT' : 'POST';
        return adminFetch(url, {
          method: method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }).then(function (res) {
          if (requireAuth(res)) return;
          if (!res.ok) throw new Error((res.d && res.d.error) || (isEdit ? 'Update failed' : 'Publish failed'));
          var msg = isEdit ? '✅ "' + name + '" updated!' : '✅ "' + name + '" is now live on the website!';
          setStatus(publishStatus, msg, 'ok');
          if (isEdit) exitEditMode();
          else {
            fabricInput.value = '';
            fabricUrl = null;
            fabricPreviewWrap.style.display = 'none';
            nameInput.value = '';
            resetCategorySelection();
            suggestBtn.disabled = true;
            document.querySelector('.stock-models').innerHTML = '';
            modelCount = 0;
            for (var i = 0; i < 4; i++) addModelSlot('', '', '');
          }
          loadStockList();
        });
      })
      .catch(function (err) {
        if (err.message !== 'auth') setStatus(publishStatus, (isEdit ? 'Update' : 'Publish') + ' failed: ' + err.message, 'err');
      })
      .finally(function () {
        publishBtn.disabled = false;
      });
  });

  // Current stock list
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function enterEditMode(row) {
    if (!editingId && !stockEditPushed) {
      stockEditPushed = true;
      try { history.pushState({ stockEdit: 1 }, ''); } catch (e) {}
    }
    editingId = row.id;
    editingModels = (row.model_image_urls || []).map(function (u, i) {
      return { name: (row.model_names || [])[i] || '', image_url: u || '', price: (row.model_prices || [])[i] || '' };
    }).filter(function (m) { return m.image_url || m.name; });
    // Populate form
    nameInput.value = row.fabric_name || '';
    setCategorySelection(rowCategory(row));
    fabricUrl = row.fabric_image_url || null;
    if (fabricUrl) {
      fabricPreview.src = thumbUrl(fabricUrl);
      fabricPreviewWrap.style.display = 'block';
    }
    // Clear model slots and add existing as slots
    var container = document.querySelector('.stock-models');
    container.innerHTML = '';
    modelCount = 0;
    editingModels.forEach(function (m, i) {
      addModelSlot(m.name, m.price, m.image_url);
    });
    // Update UI
    publishBtn.textContent = '💾 Update Fabric';
    var cancelBtn = document.getElementById('cancel-edit-btn');
    if (!cancelBtn) {
      cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.id = 'cancel-edit-btn';
      cancelBtn.className = 'stock-add-btn';
      cancelBtn.textContent = '❌ Cancel Edit';
      cancelBtn.style.marginLeft = '8px';
      publishBtn.parentNode.insertBefore(cancelBtn, publishBtn.nextSibling);
      cancelBtn.addEventListener('click', function () { exitEditMode(false); });
    }
    cancelBtn.style.display = '';
    var addH2 = document.querySelector('#stock-main h2');
    if (addH2) addH2.textContent = '✏️ Edit: ' + row.fabric_name;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setStatus(publishStatus, 'Editing "' + row.fabric_name + '". Make changes and tap Update.', 'ok');
  }
  function exitEditMode(fromBack) {
    editingId = null;
    if (stockEditPushed) {
      stockEditPushed = false;
      if (!fromBack) { try { history.back(); } catch (e) {} }
    }
    editingModels = [];
    nameInput.value = '';
    resetCategorySelection();
    fabricUrl = null;
    fabricInput.value = '';
    fabricPreviewWrap.style.display = 'none';
    var container = document.querySelector('.stock-models');
    container.innerHTML = '';
    modelCount = 0;
    // Re-add 4 empty slots
    for (var i = 0; i < 4; i++) addModelSlot('', '', '');
    publishBtn.textContent = '🚀 Publish to Website';
    var cancelBtn = document.getElementById('cancel-edit-btn');
    if (cancelBtn) cancelBtn.style.display = 'none';
    var addH2b = document.querySelector('#stock-main h2');
    if (addH2b) addH2b.textContent = 'Add New Fabric';
    setStatus(publishStatus, '');
  }
  // Thumbnail rule: previews/thumbnails always load the w=200 resized
  // variant, never the multi-MB original (originals are for zoom only).
  function thumbUrl(u) {
    if (!u) return u;
    return u + (u.indexOf('?') === -1 ? '?w=200' : '&w=200');
  }
  function addModelSlot(name, price, imgUrl) {
    var container = document.querySelector('.stock-models');
    var div = document.createElement('div');
    div.className = 'model-slot';
    div.dataset.existing = imgUrl ? '1' : '';
    var idx = modelCount++;
    var autoName = '';
    if (!name) { autoName = modelNameDefault(); name = autoName; }
    div.innerHTML =
      '<div class="stock-preview"' + (imgUrl ? ' style="display:block"' : ' style="display:none"') + '>' +
      '<img src="' + (imgUrl ? thumbUrl(imgUrl) : '') + '" alt="Model preview" /></div>' +
      '<input type="text" class="model-name" placeholder="Model name (e.g. Kurti)" value="' + (name || '').replace(/"/g, '&quot;') + '" />' +
      '<input type="text" class="model-price" placeholder="Price (optional)" value="' + (price || '').replace(/"/g, '&quot;') + '" />' +
      '<input type="file" class="model-photo" accept="image/*" style="display:none" />' +
      '<button type="button" class="model-pick">📷 ' + (imgUrl ? 'Replace' : 'Choose') + ' Photo</button>' +
      '<button type="button" class="model-remove" title="Remove">×</button>';
    if (imgUrl) div.dataset.existingUrl = imgUrl;
    container.appendChild(div);
    div.querySelector('.model-name').dataset.autoValue = autoName;
    var fileInput = div.querySelector('.model-photo');
    div.querySelector('.model-pick').addEventListener('click', function () { fileInput.click(); });
    fileInput.addEventListener('change', function () {
      var f = fileInput.files[0];
      if (!f) return;
      div.querySelector('.stock-preview img').src = URL.createObjectURL(f);
      div.querySelector('.stock-preview').style.display = 'block';
      div.dataset.existing = '';
      div.dataset.existingUrl = '';
    });
    div.querySelector('.model-remove').addEventListener('click', function () { div.remove(); });
  }
  // Full-screen photo gallery: all of a fabric's photos, one at a time,
  // with prev/next arrows and a counter (look-alike fabrics must be
  // confirmable before changing the wrong one).
  var stockZoom = document.getElementById('stock-zoom');
  var stockZoomImg = document.getElementById('stock-zoom-img');
  var stockZoomCaption = document.getElementById('stock-zoom-caption');
  var stockZoomPrev = document.getElementById('stock-zoom-prev');
  var stockZoomNext = document.getElementById('stock-zoom-next');
  var stockZoomOpen = false;
  var stockZoomList = [];
  var stockZoomIdx = 0;
  var stockGalleryData = {};
  function showStockZoomPhoto() {
    var item = stockZoomList[stockZoomIdx];
    if (!item) return;
    stockZoomCaption.textContent = item.name + ' · ' + (stockZoomIdx + 1) + ' / ' + stockZoomList.length + ' · Loading…';
    stockZoomImg.src = item.src;
    if (stockZoomPrev) stockZoomPrev.style.display = stockZoomList.length > 1 ? 'flex' : 'none';
    if (stockZoomNext) stockZoomNext.style.display = stockZoomList.length > 1 ? 'flex' : 'none';
  }
  if (stockZoomImg) {
    stockZoomImg.onload = function () {
      var item = stockZoomList[stockZoomIdx];
      if (item && stockZoomOpen) stockZoomCaption.textContent = item.name + ' · ' + (stockZoomIdx + 1) + ' / ' + stockZoomList.length;
    };
    stockZoomImg.onerror = function () {
      var item = stockZoomList[stockZoomIdx];
      if (item && stockZoomOpen) stockZoomCaption.textContent = item.name + ' — photo load ആയില്ല';
    };
  }
  function openStockZoom(list, idx) {
    if (!stockZoom || !list || !list.length) return;
    stockZoomList = list;
    stockZoomIdx = Math.min(Math.max(idx || 0, 0), list.length - 1);
    stockZoom.style.display = 'flex';
    showStockZoomPhoto();
    if (!stockZoomOpen) {
      stockZoomOpen = true;
      try { history.pushState({ stockZoom: 1 }, ''); } catch (e) {}
    }
  }
  function stepStockZoom(delta) {
    if (!stockZoomList.length) return;
    stockZoomIdx = (stockZoomIdx + delta + stockZoomList.length) % stockZoomList.length;
    showStockZoomPhoto();
  }
  function closeStockZoom(fromBack) {
    if (!stockZoom) return;
    stockZoom.style.display = 'none';
    if (stockZoomOpen) {
      stockZoomOpen = false;
      if (!fromBack) { try { history.back(); } catch (e) {} }
    }
  }
  if (stockZoom) stockZoom.addEventListener('click', function () { closeStockZoom(false); });
  if (stockZoomPrev) stockZoomPrev.addEventListener('click', function (ev) { ev.stopPropagation(); stepStockZoom(-1); });
  if (stockZoomNext) stockZoomNext.addEventListener('click', function (ev) { ev.stopPropagation(); stepStockZoom(1); });
  // Back-button guard: Back must never exit Stock Manager entirely.
  // It steps back INSIDE the page — close the gallery, cancel an edit,
  // and at the base level simply stay (re-arm the guard).
  var stockEditPushed = false;
  function pushStockGuard() {
    try { history.pushState({ stockGuard: 1 }, ''); } catch (e) {}
  }
  pushStockGuard();
  window.addEventListener('popstate', function () {
    if (stockZoomOpen) { closeStockZoom(true); return; }
    if (editingId) { exitEditMode(true); pushStockGuard(); return; }
    pushStockGuard();
  });

  function loadStockList() {
    fetch('/api/content')
      .then(function (r) { return r.json(); })
      .catch(function () { return null; })
      .then(function (cd) {
        categoryOrder = parseCategoryOrder(cd && cd.content ? cd.content.category_order : '');
        return adminFetch('/api/admin/catalog');
      })
      .then(function (res) {
        if (requireAuth(res) || !res.ok) return;
        var rows = res.d.rows || [];
        populateCategoryOptions(rows);
        var inStockCount = rows.filter(function (r) { return !r.sold_out; }).length;
        var soldOutCount = rows.length - inStockCount;
        stockCount.textContent = inStockCount + (inStockCount === 1 ? ' fabric' : ' fabrics') + ' in stock' +
          (soldOutCount ? ' · ' + soldOutCount + ' sold out' : '');
        if (!rows.length) {
          stockList.innerHTML = '<p class="stock-count">No fabrics yet.</p>';
          return;
        }
        // Group rows by category (first-appearance order, rows in sort_order
        // inside each group). The group heading names the category, so rows
        // no longer need their own category tag.
        var groups = [];
        var groupByCat = {};
        rows.forEach(function (r) {
          var cat = rowCategory(r);
          if (!groupByCat[cat]) { groupByCat[cat] = { cat: cat, rows: [] }; groups.push(groupByCat[cat]); }
          groupByCat[cat].rows.push(r);
        });
        // Display order follows the owner-saved category order (same rule
        // as the website tabs); the heading arrows rewrite that order.
        groups = orderGroups(groups);
        var groupCats = groups.map(function (g) { return g.cat; });
        var html = '';
        function buildRow(r, gi, rowTotal, soldSection) {
          var gallery = [];
          if (r.fabric_image_url) gallery.push({ src: r.fabric_image_url, name: r.fabric_name + ' — Fabric' });
          (r.model_image_urls || []).forEach(function (u, i) {
            if (u) gallery.push({ src: u, name: r.fabric_name + ' — ' + ((r.model_names || [])[i] || ('Model ' + (i + 1))) });
          });
          stockGalleryData[r.id] = gallery;
          var photoCount = (r.model_image_urls || []).filter(function(u){return u;}).length + (r.fabric_image_url ? 1 : 0);
          var rowHtml = '<div class="stock-row' + (r.sold_out ? ' is-soldout' : '') + (r.on_hold ? ' is-onhold' : '') + '" data-row-id="' + r.id + '">' +
            '<div class="stock-row-main">' +
            (r.fabric_image_url ? '<img class="stock-thumb" data-gid="' + r.id + '" data-gidx="0" src="' + esc(r.fabric_image_url) + (r.fabric_image_url.indexOf('?') === -1 ? '?w=200' : '&w=200') + '" alt="" loading="lazy" />' : '') +
            '<span>' + esc(r.fabric_name) + (r.sold_out ? '<span class="stock-soldout-tag">SOLD OUT</span>' : '') + (r.on_hold ? '<span class="stock-hold-tag">🔒 ON HOLD</span>' : '') + ' <small>(' + photoCount + ' photos)</small></span>' +
            '<div class="stock-row-actions">' +
            '<label class="stock-soldout-toggle"><input type="checkbox" data-stock-soldout="' + r.id + '"' + (r.sold_out ? ' checked' : '') + ' /> Stock Out</label>' +
            (soldSection ? '' : '<label class="stock-soldout-toggle"><input type="checkbox" data-stock-hold="' + r.id + '"' + (r.on_hold ? ' checked' : '') + ' /> Hold</label>') +
            '<button type="button" class="stock-view-btn" data-stock-view="' + r.id + '">👁️ Photos</button>' +
            '<button type="button" class="stock-edit-btn" data-stock-edit="' + r.id + '">✏️ Edit</button>' +
            (soldSection ? '' : '<button type="button" class="stock-move-btn" data-stock-move="' + r.id + '" data-dir="up" title="Move up"' + (gi === 0 ? ' disabled' : '') + '>⬆️</button>') +
            (soldSection ? '' : '<button type="button" class="stock-move-btn" data-stock-move="' + r.id + '" data-dir="down" title="Move down"' + (gi === rowTotal - 1 ? ' disabled' : '') + '>⬇️</button>') +
            '<button type="button" class="stock-delete-btn" data-stock-delete="' + r.id + '">🗑️ Delete</button>' +
            '</div></div>' +
            '</div>';
          return rowHtml;
        }
        groups.forEach(function (g, ci) {
          // Heading count = available fabrics only (sold-out rows are
          // never counted; they render in the Sold Out section at the end).
          var gAvail = g.rows.filter(function (r) { return !r.sold_out; }).length;
          html += '<h3 class="stock-cat-group">' + esc(g.cat) + '<span class="n">' + gAvail + (gAvail === 1 ? ' fabric' : ' fabrics') + '</span>' +
            '<span class="stock-cat-order-btns">' +
            '<button type="button" class="stock-move-btn" data-cat-move="' + ci + '" data-dir="up" title="Move category up"' + (ci === 0 ? ' disabled' : '') + '>⬆️</button>' +
            '<button type="button" class="stock-move-btn" data-cat-move="' + ci + '" data-dir="down" title="Move category down"' + (ci === groups.length - 1 ? ' disabled' : '') + '>⬇️</button>' +
            '</span></h3>';
          var availRows = g.rows.filter(function (x) { return !x.sold_out; });
          availRows.forEach(function (r, gi) { html += buildRow(r, gi, availRows.length, false); });
        });
        var soldRows = rows.filter(function (r) { return r.sold_out; });
        if (soldRows.length) {
          html += '<h3 class="stock-cat-group">Sold Out<span class="n">' + soldRows.length + (soldRows.length === 1 ? ' fabric' : ' fabrics') + '</span></h3>';
          soldRows.forEach(function (r, gi) { html += buildRow(r, gi, soldRows.length, true); });
        }
        stockList.innerHTML = html;
        // Photos button: open this fabric's photos in the big gallery
        stockList.querySelectorAll('[data-stock-view]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            openStockZoom(stockGalleryData[btn.getAttribute('data-stock-view')], 0);
          });
        });
        // Tap the fabric thumbnail to open the big gallery
        stockList.querySelectorAll('.stock-thumb').forEach(function (img) {
          img.style.cursor = 'zoom-in';
          img.addEventListener('click', function () {
            openStockZoom(stockGalleryData[img.getAttribute('data-gid')], Number(img.getAttribute('data-gidx') || 0));
          });
        });
        // Bind edit/delete
        stockList.querySelectorAll('[data-stock-delete]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var id = btn.getAttribute('data-stock-delete');
            var row = rows.find(function (x) { return String(x.id) === String(id); });
            if (!confirm('Delete "' + (row ? row.fabric_name : '') + '"?')) return;
            adminFetch('/api/admin/catalog/' + id, { method: 'DELETE' })
              .then(function (res) {
                if (res.ok) { setStatus(publishStatus, 'Deleted.', 'ok'); loadStockList(); }
                else setStatus(publishStatus, 'Delete failed.', 'err');
              });
          });
        });
        stockList.querySelectorAll('[data-stock-edit]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var id = btn.getAttribute('data-stock-edit');
            var row = rows.find(function (r) { return String(r.id) === String(id); });
            if (row) enterEditMode(row);
            else setStatus(publishStatus, 'Could not load fabric.', 'err');
          });
        });
        // Reorder buttons: swap sort_order with the adjacent DISPLAYED row
        // in the same category group (available rows, from this list's own
        // admin data — the public catalog hides held rows, so neighbours
        // must never be computed from it).
        stockList.querySelectorAll('[data-stock-move]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var id = btn.getAttribute('data-stock-move');
            var dir = btn.getAttribute('data-dir');
            var row = rows.find(function (r) { return String(r.id) === String(id); });
            if (!row) return;
            var cat = rowCategory(row);
            var inCat = rows.filter(function (r) { return rowCategory(r) === cat && !r.sold_out; });
            var idx = inCat.findIndex(function (r) { return String(r.id) === String(id); });
            var newIdx = dir === 'up' ? idx - 1 : idx + 1;
            if (idx < 0 || newIdx < 0 || newIdx >= inCat.length) {
              setStatus(publishStatus, dir === 'up' ? 'Already at the top of ' + cat + '!' : 'Already at the bottom of ' + cat + '!', 'ok');
              return;
            }
            btn.disabled = true;
            setStatus(publishStatus, 'Moving…', 'ok');
            adminFetch('/api/admin/catalog/swap-order', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id_a: row.id, id_b: inCat[newIdx].id }),
            }).then(function (r2) {
              btn.disabled = false;
              if (r2.ok) {
                setStatus(publishStatus, '✅ Moved ' + (dir === 'up' ? 'up' : 'down') + ' in ' + cat + '!', 'ok');
                loadStockList();
              } else {
                setStatus(publishStatus, 'Move failed: ' + ((r2.d && r2.d.error) || 'unknown'), 'err');
              }
            }).catch(function () { btn.disabled = false; });
          });
        });
        // Category order arrows: swap this category with its neighbour in
        // the category order, then save the FULL new sequence — the website
        // tabs and this group display both follow it.
        stockList.querySelectorAll('[data-cat-move]').forEach(function (btn) {
          btn.addEventListener('click', function () {
            var idx = Number(btn.getAttribute('data-cat-move'));
            var dir = btn.getAttribute('data-dir');
            var nIdx = dir === 'up' ? idx - 1 : idx + 1;
            if (idx < 0 || nIdx < 0 || nIdx >= groupCats.length) return;
            var newOrder = groupCats.slice();
            var tmp = newOrder[idx]; newOrder[idx] = newOrder[nIdx]; newOrder[nIdx] = tmp;
            btn.disabled = true;
            setStatus(publishStatus, 'Moving category…', 'ok');
            adminFetch('/api/admin/category-order', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ order: newOrder }),
            }).then(function (res) {
              btn.disabled = false;
              if (requireAuth(res)) return;
              if (res.ok) {
                categoryOrder = (res.d && res.d.order) || newOrder;
                setStatus(publishStatus, '✅ Category order saved — the website tabs follow it!', 'ok');
                loadStockList();
              } else {
                setStatus(publishStatus, 'Could not save category order: ' + ((res.d && res.d.error) || 'unknown'), 'err');
              }
            }).catch(function () { btn.disabled = false; });
          });
        });
        // Sold Out toggle
        stockList.querySelectorAll('[data-stock-soldout]').forEach(function (box) {
          box.addEventListener('change', function () {
            var id = box.getAttribute('data-stock-soldout');
            var row = rows.find(function (x) { return String(x.id) === String(id); });
            var name = row ? row.fabric_name : '';
            box.disabled = true;
            adminFetch('/api/admin/catalog/' + id + '/sold-out', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sold_out: box.checked }),
            }).then(function (res) {
              if (requireAuth(res)) return;
              if (res.ok) {
                setStatus(publishStatus, box.checked
                  ? '✅ "' + name + '" is now Sold Out — it shows last on the website and is out of the fabric count.'
                  : '✅ "' + name + '" is back in stock.', 'ok');
                loadStockList();
              } else {
                box.checked = !box.checked;
                box.disabled = false;
                setStatus(publishStatus, 'Could not update Sold Out. Try again.', 'err');
              }
            }).catch(function () {
              box.checked = !box.checked;
              box.disabled = false;
              setStatus(publishStatus, 'Could not update Sold Out. Try again.', 'err');
            });
          });
        });
        // Hold toggle
        stockList.querySelectorAll('[data-stock-hold]').forEach(function (box) {
          box.addEventListener('change', function () {
            var id = box.getAttribute('data-stock-hold');
            var row = rows.find(function (x) { return String(x.id) === String(id); });
            var name = row ? row.fabric_name : '';
            box.disabled = true;
            adminFetch('/api/admin/catalog/' + id + '/hold', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ on_hold: box.checked }),
            }).then(function (res) {
              if (requireAuth(res)) return;
              if (res.ok) {
                setStatus(publishStatus, box.checked
                  ? '🔒 "' + name + '" is now ON HOLD — hidden from the website until you release it.'
                  : '✅ "' + name + '" is off hold — visible on the website again.', 'ok');
                loadStockList();
              } else {
                box.checked = !box.checked;
                box.disabled = false;
                setStatus(publishStatus, 'Could not update Hold. Try again.', 'err');
              }
            }).catch(function () {
              box.checked = !box.checked;
              box.disabled = false;
              setStatus(publishStatus, 'Could not update Hold. Try again.', 'err');
            });
          });
        });
      })
      .catch(function () {
        stockList.innerHTML = '<p class="stock-count">Could not load stock.</p>';
      });
  }

  // Restore original fabrics (safety net for accidental deletes)
  var restoreBtn = document.getElementById('restore-btn');
  if (restoreBtn) {
    restoreBtn.addEventListener('click', function () {
      if (!confirm('Restore the 7 original fabrics? Existing fabrics will be kept.')) return;
      restoreBtn.disabled = true;
      restoreBtn.textContent = 'Restoring…';
      adminFetch('/api/admin/catalog/restore-seed', { method: 'POST' })
        .then(function (res) {
          if (res.ok) {
            setStatus(publishStatus, '✅ Restored ' + (res.d.restored || 0) + ' fabrics!', 'ok');
            loadStockList();
          } else {
            setStatus(publishStatus, 'Restore failed.', 'err');
          }
        })
        .catch(function () { setStatus(publishStatus, 'Restore failed.', 'err'); })
        .finally(function () { restoreBtn.disabled = false; restoreBtn.textContent = '♻️ Restore Original 7 Fabrics'; });
    });
  }

  // Init
  if (token) {
    loginGate.hidden = true;
    stockMain.hidden = false;
    // Initialize 4 empty model slots
    for (var _i = 0; _i < 4; _i++) addModelSlot('', '', '');
    loadStockList();
  }
})();
