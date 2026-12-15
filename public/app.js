let activeBucket = 'bucket-akademik';
let activeFolder = '';
let contentsController = null;
let searchTimer = null;
let searchController = null;
const contentsCache = new Map();

const bucketListEl = document.getElementById('bucketList');
const usageSummaryEl = document.getElementById('usageSummary');
const activeBucketEl = document.getElementById('activeBucket');
const activePathEl = document.getElementById('activePath');
const dropTargetEl = document.getElementById('dropTarget');
const browserContentEl = document.getElementById('browserContent');
const fileInputEl = document.getElementById('fileInput');
const dropZoneEl = document.getElementById('dropZone');
const searchInputEl = document.getElementById('searchInput');
const searchSectionEl = document.getElementById('searchSection');
const searchResultsEl = document.getElementById('searchResults');
const btnUploadFileEl = document.getElementById('btnUploadFile');
const btnNewFolderEl = document.getElementById('btnNewFolder');

function formatBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.floor(Math.log(bytes) / Math.log(1024));
  const val = bytes / Math.pow(1024, idx);
  return `${idx === 0 ? val : val.toFixed(1)} ${units[idx]}`;
}

function getCacheKey(bucket, folder) {
  return `${bucket}::${folder || ''}`;
}

function updateHeaderInfo() {
  activeBucketEl.textContent = activeBucket || '(Tidak ada bucket)';
  activePathEl.textContent = activeFolder ? `/${activeFolder}/` : '/';
  dropTargetEl.textContent = activeBucket
    ? `${activeBucket}/${activeFolder ? activeFolder + '/' : ''}`
    : '(pilih bucket dulu)';
}

function highlightActiveBucket() {
  const items = bucketListEl.querySelectorAll('.bucket-item');
  items.forEach((el) => {
    el.classList.toggle('active', el.dataset.bucket === activeBucket);
  });
}

function renderDirectoryData(data) {
  if (!data.folders.length && !data.files.length) {
    browserContentEl.innerHTML = `<div class="empty-box">Folder ini kosong. Unggah file atau buat folder baru.</div>`;
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'items-grid';

  for (const folder of data.folders) {
    const card = document.createElement('div');
    card.className = 'item-card folder-card';
    card.innerHTML = `
      <strong>Folder: ${folder.name}</strong>
      <span class="item-meta">Direktori</span>
    `;
    card.addEventListener('click', () => {
      activeFolder = folder.path;
      fetchContents();
    });
    grid.appendChild(card);
  }

  for (const file of data.files) {
    const card = document.createElement('div');
    card.className = 'item-card';
    card.innerHTML = `
      <strong>${file.name}</strong>
      <span class="item-meta">${formatBytes(file.size)}</span>
      <a class="item-link" href="${file.url}" target="_blank" rel="noopener">Buka / Unduh file</a>
    `;
    grid.appendChild(card);
  }

  browserContentEl.innerHTML = '';
  browserContentEl.appendChild(grid);
}

async function fetchBuckets() {
  const res = await fetch('/api/buckets');
  const data = await res.json();

  if (!data.buckets.some((b) => b.name === activeBucket)) {
    activeBucket = data.buckets[0]?.name || '';
    activeFolder = '';
  }

  bucketListEl.innerHTML = '';
  for (const b of data.buckets) {
    const li = document.createElement('li');
    li.dataset.bucket = b.name;
    li.className = `bucket-item ${b.name === activeBucket ? 'active' : ''}`;
    li.innerHTML = `<span>${b.name}</span><span>${formatBytes(b.size)}</span>`;
    li.addEventListener('click', () => {
      if (activeBucket === b.name && !activeFolder) {
        fetchContents({ forceNetwork: true });
        return;
      }
      activeBucket = b.name;
      activeFolder = '';
      highlightActiveBucket();
      fetchContents();
    });
    bucketListEl.appendChild(li);
  }

  usageSummaryEl.textContent = `Total terpakai ${formatBytes(data.totalBytes)} di ${data.buckets.length} bucket`;
}

async function fetchContents({ forceNetwork = false } = {}) {
  updateHeaderInfo();

  if (!activeBucket) {
    browserContentEl.innerHTML = `<div class="empty-box">Belum ada bucket. Klik tombol "Buat bucket".</div>`;
    return;
  }

  const cacheKey = getCacheKey(activeBucket, activeFolder);
  const cached = !forceNetwork ? contentsCache.get(cacheKey) : null;

  if (cached) {
    renderDirectoryData(cached);
  } else {
    browserContentEl.innerHTML = `<div class="empty-box">Memuat isi ${activeBucket}...</div>`;
  }

  if (contentsController) {
    contentsController.abort();
  }
  contentsController = new AbortController();

  try {
    const url = `/api/buckets/${encodeURIComponent(activeBucket)}/contents?folder=${encodeURIComponent(activeFolder)}`;
    const res = await fetch(url, { signal: contentsController.signal });
    const data = await res.json();

    if (!res.ok) {
      if (!cached) {
        browserContentEl.innerHTML = `<div class="empty-box">${data.error || 'Gagal memuat isi folder.'}</div>`;
      }
      return;
    }

    contentsCache.set(cacheKey, data);
    renderDirectoryData(data);
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (!cached) {
      browserContentEl.innerHTML = `<div class="empty-box">Terjadi gangguan jaringan saat memuat data.</div>`;
    }
  }
}

async function handleUpload(fileList) {
  if (!activeBucket) {
    alert('Pilih atau buat bucket terlebih dahulu.');
    return;
  }
  if (!fileList || !fileList.length) return;

  const originalBtnText = btnUploadFileEl.textContent;
  btnUploadFileEl.disabled = true;
  btnUploadFileEl.textContent = 'Mengunggah...';

  try {
    const formData = new FormData();
    formData.append('folder', activeFolder);
    for (const file of fileList) {
      formData.append('files', file);
    }

    const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}/upload`, {
      method: 'POST',
      body: formData
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Gagal mengunggah file.');
      return;
    }

    fileInputEl.value = '';
    contentsCache.clear();
    await fetchContents({ forceNetwork: true });
    fetchBuckets();
  } finally {
    btnUploadFileEl.disabled = false;
    btnUploadFileEl.textContent = originalBtnText;
  }
}

document.getElementById('btnCreateBucket').addEventListener('click', async () => {
  const name = prompt('Masukkan nama bucket baru:');
  if (!name) return;

  const res = await fetch('/api/buckets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error);

  contentsCache.clear();
  activeBucket = data.name;
  activeFolder = '';
  await refreshView();
});

document.getElementById('btnDeleteBucket').addEventListener('click', async () => {
  if (!activeBucket) return;
  const ok = confirm(`Hapus bucket "${activeBucket}" beserta seluruh isinya?`);
  if (!ok) return;

  const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}`, {
    method: 'DELETE'
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error);

  contentsCache.clear();
  activeBucket = '';
  activeFolder = '';
  await refreshView();
});

btnNewFolderEl.addEventListener('click', async () => {
  if (!activeBucket) return;
  const folderName = prompt('Masukkan nama folder baru:');
  if (!folderName) return;

  const originalText = btnNewFolderEl.textContent;
  btnNewFolderEl.disabled = true;
  btnNewFolderEl.textContent = 'Membuat...';

  try {
    const res = await fetch(`/api/buckets/${encodeURIComponent(activeBucket)}/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentFolder: activeFolder, folderName })
    });
    const data = await res.json();
    if (!res.ok) return alert(data.error);

    contentsCache.delete(getCacheKey(activeBucket, activeFolder));
    await fetchContents({ forceNetwork: true });
  } finally {
    btnNewFolderEl.disabled = false;
    btnNewFolderEl.textContent = originalText;
  }
});

btnUploadFileEl.addEventListener('click', () => {
  fileInputEl.click();
});

fileInputEl.addEventListener('change', () => {
  handleUpload(fileInputEl.files);
});

activePathEl.addEventListener('click', () => {
  if (!activeFolder) return;
  const parts = activeFolder.split('/');
  parts.pop();
  activeFolder = parts.join('/');
  fetchContents();
});

dropZoneEl.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZoneEl.classList.add('dragover');
});

dropZoneEl.addEventListener('dragleave', () => {
  dropZoneEl.classList.remove('dragover');
});

dropZoneEl.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZoneEl.classList.remove('dragover');
  handleUpload(e.dataTransfer.files);
});

searchInputEl.addEventListener('input', () => {
  const q = searchInputEl.value.trim();
  clearTimeout(searchTimer);

  if (searchController) {
    searchController.abort();
  }

  if (!q) {
    searchSectionEl.classList.add('hidden');
    searchResultsEl.innerHTML = '';
    return;
  }

  searchTimer = setTimeout(async () => {
    searchController = new AbortController();
    searchSectionEl.classList.remove('hidden');
    searchResultsEl.innerHTML = `<p class="item-meta">Mencari "${q}"...</p>`;

    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
        signal: searchController.signal
      });
      const data = await res.json();

      if (!data.results.length) {
        searchResultsEl.innerHTML = `<p class="item-meta">Tidak ditemukan file dengan kata kunci "${q}".</p>`;
        return;
      }

      searchResultsEl.innerHTML = data.results
        .map(
          (item) => `
          <div class="search-row">
            <a class="item-link" href="${item.url}" target="_blank" rel="noopener">${item.name}</a>
            <span class="item-meta"> — ${item.bucket}/${item.folder} (${formatBytes(item.size)})</span>
          </div>
        `
        )
        .join('');
    } catch (err) {
      if (err.name === 'AbortError') return;
      searchResultsEl.innerHTML = `<p class="item-meta">Gagal memuat hasil pencarian.</p>`;
    }
  }, 250);
});

document.getElementById('btnClearSearch').addEventListener('click', () => {
  searchInputEl.value = '';
  searchSectionEl.classList.add('hidden');
  searchResultsEl.innerHTML = '';
});

async function refreshView() {
  await fetchBuckets();
  await fetchContents({ forceNetwork: true });
}

refreshView();