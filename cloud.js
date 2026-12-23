// Adapter Cloudflare: menghubungkan tampilan CUSCUS ke Worker + D1
(() => {
  const TOKEN = 'cuscus.token';
  let token = localStorage.getItem(TOKEN) || '', role = '', busy = false;

  const gate = document.createElement('div');
  gate.style.cssText = 'position:fixed;inset:0;z-index:50;background:#faf7fd;display:none;place-items:center;padding:18px';
  gate.innerHTML = `<form class="card" style="width:min(360px,100%)">
    <h2 style="margin:0;color:#4e247e">CUSCUS Report Center</h2>
    <p class="muted" id="gateMsg"></p>
    <div class="field"><label>Username creator (kosongkan untuk admin)</label><input name="u" autocomplete="username" autocapitalize="none"></div>
    <div class="field"><label>Kode creator / password admin</label><input name="p" type="password" autocomplete="current-password" required></div>
    <button class="btn primary full">Masuk</button></form>`;
  document.body.appendChild(gate);
  const gateMsg = gate.querySelector('#gateMsg');

  const codeBox = document.createElement('div');
  codeBox.className = 'card';
  $('cooperationCard').before(codeBox);

  async function api(path, { method = 'GET', body } = {}) {
    const headers = token ? { Authorization: 'Bearer ' + token } : {};
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const r = await fetch('/api/' + path, { method, headers, body });
    const d = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== 'login') { logout(d.error); }
    if (!r.ok) throw new Error(d.error || 'Gagal terhubung ke server (' + r.status + ')');
    return d;
  }
  function logout(msg) {
    token = ''; localStorage.removeItem(TOKEN);
    creators = []; packages = []; activeCreator = activePackage = activeSession = null;
    gateMsg.textContent = msg || ''; gate.style.display = 'grid';
  }
  // Jalankan satu aksi, cegah klik ganda, tampilkan error
  async function run(fn) {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (e) { toast(e.message); } finally { busy = false; }
  }

  async function loadData() {
    const d = await api('data');
    role = d.role;
    const coop = new Map(d.cooperation.map(c => [c.creator_id, { start: c.start_date, end: c.end_date, products: c.products, sow: c.sow, pics: JSON.parse(c.pics) }]));
    creators = d.creators.map(c => ({ id: c.id, username: c.username, code: c.code, cooperation: coop.get(c.id) || null }));
    packages = d.packages.map(p => {
      const reports = d.reports.filter(r => r.package_id === p.id);
      const base = { id: p.id, creatorId: p.creator_id, kind: p.kind, name: p.name, start: p.start_date, end: p.end_date };
      if (p.kind === 'video') {
        const platforms = JSON.parse(p.platforms);
        return { ...base, platforms, videos: Array.from({ length: p.video_count }, (_, i) => ({ id: p.id + '-' + (i + 1), deliverables: platforms.map(platform => {
          const r = reports.find(x => x.video_no === i + 1 && x.platform === platform);
          return { platform, url: r?.url || '', submittedAt: r?.submitted_at || null };
        }) })) };
      }
      return { ...base, type: p.live_type, durationMinutes: p.duration_minutes, sessions: d.sessions.filter(s => s.package_id === p.id).map(s => {
        const r = reports.find(x => x.session_id === s.id);
        return { id: s.id, date: s.session_date, time: s.start_time, report: r ? { url: r.url, start: r.actual_start, end: r.actual_end, notes: r.notes, submittedAt: r.submitted_at, screenshot: r.proof } : null };
      }) };
    });
    if (activeCreator) activeCreator = creators.find(c => c.id === activeCreator.id) || null;
    if (activePackage) activePackage = packages.find(p => p.id === activePackage.id) || null;
    if (role === 'creator') activeCreator = creators.find(c => c.id === d.me);
  }

  // ---- tampilan ----
  const current = () => document.querySelector('.panel.active')?.id;
  function showCode() {
    const c = activeCreator;
    codeBox.innerHTML = c ? `<b>Kode login creator: <span style="font-family:monospace;font-size:16px">${escapeHtml(c.code)}</span></b>
      <p class="muted">Kirim ke @${escapeHtml(c.username)} beserta alamat aplikasi.</p>
      <button class="btn softbtn" type="button" data-act="copy">Salin</button> <button class="btn outline" type="button" data-act="reset">Ganti kode</button>` : '';
  }
  codeBox.onclick = e => {
    const act = e.target.dataset.act;
    if (act === 'copy') copyReportLink(encodeURIComponent(activeCreator.code));
    if (act === 'reset' && confirm('Ganti kode? Kode lama langsung tidak berlaku.')) run(async () => {
      await api(`creators/${activeCreator.id}/code`, { method: 'POST' }); await loadData(); showCode(); toast('Kode baru dibuat.');
    });
  };
  const baseOpenCreator = openCreator;
  openCreator = id => { baseOpenCreator(id); showCode(); };
  const liveHeadings = (a, b, p) => {
    $(a).textContent = p.sessions.length + ' sesi report';
    $(b).textContent = 'Urut sesuai jadwal';
  };
  const baseOpenPackage = openPackage;
  openPackage = id => { baseOpenPackage(id); liveHeadings('detailReportHeading', 'detailReportSubheading', activePackage); };
  const baseOpenCreatorPackage = openCreatorPackage;
  openCreatorPackage = id => { baseOpenCreatorPackage(id); liveHeadings('creatorReportHeading', 'creatorReportSubheading', activePackage); };
  const baseRenderCreatorMode = renderCreatorMode;
  renderCreatorMode = () => { baseRenderCreatorMode(); $('creatorPackages').querySelectorAll('.trash-btn').forEach(b => b.remove()); };

  function applyRole() {
    const admin = role === 'admin';
    $('roleSwitch').textContent = 'Keluar';
    $('adminNav').style.display = admin ? 'grid' : 'none';
    $('creatorNav').style.display = admin ? 'none' : 'grid';
  }
  function refreshView() {
    const id = current();
    if (role === 'creator') {
      renderCreatorMode();
      if (id === 'creatorPackage' && activePackage) activePackage.kind === 'video' ? openCreatorVideoPackage(activePackage.id) : openCreatorPackage(activePackage.id);
      else panel('creatorHome');
    } else {
      renderCreators(); renderAllCreatorReports();
      if (id === 'packageDetail' && activePackage) activePackage.kind === 'video' ? openVideoAdmin(activePackage.id) : openPackage(activePackage.id);
      else if (id === 'creatorTasks' && activeCreator) openCreator(activeCreator.id);
      else panel('adminHome');
    }
  }
  async function start() {
    await loadData(); gate.style.display = 'none'; applyRole(); panel(role === 'admin' ? 'adminHome' : 'creatorHome'); refreshView();
  }

  gate.querySelector('form').onsubmit = e => {
    e.preventDefault();
    const f = e.target;
    run(async () => {
      gateMsg.textContent = 'Memeriksa…';
      try {
        const d = await api('login', { method: 'POST', body: { username: f.u.value, password: f.p.value } });
        token = d.token; localStorage.setItem(TOKEN, token); f.p.value = '';
        await start();
      } catch (err) { gateMsg.textContent = err.message; }
    });
  };
  $('roleSwitch').onclick = () => logout();
  document.querySelector('#creatorNav button:nth-child(2)').onclick = () => activePackage ? panel('creatorPackage') : toast('Pilih paket dari Beranda dulu.');
  document.querySelector('#adminNav button:nth-child(2)').onclick = () => activeCreator ? panel('creatorTasks') : toast('Pilih creator dulu.');
  document.querySelector('#adminNav button:nth-child(3)').onclick = () => activePackage ? panel('packageDetail') : toast('Pilih paket dulu.');

  // ---- aksi ----
  $('saveCreator').onclick = () => run(async () => {
    await api('creators', { method: 'POST', body: { username: $('creatorName').value } });
    await loadData(); $('creatorModal').classList.remove('show'); $('creatorName').value = ''; renderCreators(); toast('Creator ditambahkan.');
  });
  $('saveCooperation').onclick = () => run(async () => {
    await api('cooperation/' + activeCreator.id, { method: 'PUT', body: { start: $('coopStart').value, end: $('coopEnd').value, products: $('coopProducts').value, sow: $('coopSow').value, pics: coopPicDraft } });
    await loadData(); renderCooperation(); toast('Informasi kerja sama tersimpan.');
  });
  async function createPackage(body, modal) {
    await api('packages', { method: 'POST', body: { id: crypto.randomUUID(), creatorId: activeCreator.id, ...body } });
    await loadData(); $(modal).classList.remove('show'); openCreator(activeCreator.id); toast('Paket tersimpan.');
  }
  $('savePackage').onclick = () => {
    if (!draftSchedule.length) return toast('Buat daftar jadwal terlebih dahulu.');
    if (!confirm('Buat paket dengan ' + draftSchedule.length + ' sesi?')) return;
    run(() => createPackage({ kind: 'live', name: $('packName').value, type: $('packType').value, start: $('packStart').value, end: $('packEnd').value,
      durationMinutes: $('packDuration').value, sessions: draftSchedule.map(s => ({ id: crypto.randomUUID(), date: s.date, time: s.time })) }, 'packageModal'));
  };
  $('saveVideoPackage').onclick = () => run(() => createPackage({ kind: 'video', name: $('videoPackName').value, videoCount: $('videoQty').value,
    start: $('videoStartDate').value, end: $('videoEndDate').value,
    platforms: [...document.querySelectorAll('#videoPlatforms input:checked')].map(x => x.value) }, 'videoPackageModal'));
  $('createPack').onclick = () => {
    openPackModal();
    const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    $('packStart').value = day(0); $('packEnd').value = day(26); buildDraft();
  };
  deleteTaskPackage = id => {
    const p = packages.find(x => x.id === id);
    if (role !== 'admin' || !p || !confirm('Hapus paket ' + p.name + ' beserta seluruh jadwal dan report?')) return;
    run(async () => {
      await api('packages/' + id, { method: 'DELETE' });
      if (activePackage?.id === id) activePackage = null;
      await loadData(); openCreator(activeCreator.id); renderAllCreatorReports(); toast('Paket dihapus.');
    });
  };

  // Kecilkan screenshot di HP supaya muat di D1
  async function shrink(file) {
    const img = await createImageBitmap(file);
    let side = 1600;
    for (;;) {
      const k = Math.min(1, side / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.8));
      if (blob.size <= 700_000 || side <= 600) return blob;
      side = Math.round(side * 0.8);
    }
  }
  $('sendReport').onclick = () => {
    const url = $('reportUrl').value.trim(), file = $('reportFile').files[0], start = $('actualStart').value, end = $('actualEnd').value;
    if (!url || !file || !start || !end) return toast('Link, screenshot, dan jam wajib diisi.');
    run(async () => {
      toast('Mengirim report…');
      const f = new FormData();
      f.set('sessionId', activeSession.id); f.set('url', url); f.set('start', start); f.set('end', end);
      f.set('notes', $('reportNotes').value); f.set('proof', await shrink(file), 'bukti.jpg');
      await api('reports/live', { method: 'POST', body: f });
      await loadData(); $('reportModal').classList.remove('show'); renderCreatorMode(); openCreatorPackage(activePackage.id);
      toast('Report terkirim.');
      if (activePackage.sessions.every(s => s.report)) setTimeout(celebrate, 250);
    });
  };
  submitVideoLink = (pid, vid, j) => {
    const p = packages.find(x => x.id === pid), i = p.videos.findIndex(x => x.id === vid);
    const url = $(`videoLink_${i}_${j}`).value.trim();
    run(async () => {
      await api('reports/video', { method: 'POST', body: { packageId: pid, videoNo: i + 1, platform: p.videos[i].deliverables[j].platform, url } });
      await loadData(); renderCreatorMode(); openCreatorVideoPackage(pid); toast('Link video tersimpan.');
    });
  };
  $('finishTaskBtn').onclick = () => {
    const p = activePackage;
    if (!p) return;
    const done = p.kind === 'video' ? videoDone(p) === videoTotal(p) : p.sessions.every(s => s.report);
    done ? celebrate() : toast('Masih ada report yang belum dikirim.');
  };

  // Ambil data terbaru saat aplikasi dibuka lagi (tidak mengganggu yang sedang mengetik)
  const sync = () => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (!token || busy || typing || document.hidden || document.querySelector('.modal.show') || !['adminHome', 'creatorHome'].includes(current())) return;
    run(async () => { await loadData(); refreshView(); });
  };
  document.addEventListener('visibilitychange', sync);
  setInterval(sync, 60000);

  if (token) start().catch(e => { gate.style.display = 'grid'; gateMsg.textContent = e.message; });
  else logout();
})();
