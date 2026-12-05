// Baiki owner page: live link to the Baiki engine.
//
// owner.html is the shop owner's view. This script reads the engine's state once a
// second through the same origin (/api/state), shows the repair that needs the
// owner's approval, and sends the owner's answer to /api/approvals/:id.
// The engine itself is not changed.
(() => {
  'use strict';

  const POLL_MS = 1000;
  const FRESH_MS = 120000;
  const LANGUAGES = ['en', 'ms', 'zh'];
  const LANGUAGE_LABELS = { en: 'EN', ms: 'BM', zh: '中文' };
  const GOOD_KEYS = ['fixed', 'auto_fixed', 'back_to_normal', 'promoted', 'not_ours'];
  const COPY = {
    en: {
      needs: 'Baiki needs your approval',
      pill: 'Approval required',
      fallback: 'I found a likely cause. I want to make one repair that can be undone.',
      approve: 'Approve',
      deny: 'Decline',
      sending: 'Sending…',
      approved: 'Approved. Baiki is repairing your shop now.',
      denied: 'Declined. Baiki will not make this change.',
      failed: 'Your answer could not be sent. Please try again.',
      latest: 'Messages from Baiki',
      none: 'No repair is waiting for you.',
      quiet: 'Baiki has nothing to report yet.',
      live: 'Live from your shop',
      offline: 'Not connected to Baiki',
      close: 'Close',
    },
    ms: {
      needs: 'Baiki perlukan kelulusan anda',
      pill: 'Kelulusan diperlukan',
      fallback: 'Saya jumpa punca yang mungkin. Saya mahu membuat satu pembaikan yang boleh dibatalkan.',
      approve: 'Luluskan',
      deny: 'Tolak',
      sending: 'Menghantar…',
      approved: 'Diluluskan. Baiki sedang membaiki kedai anda.',
      denied: 'Ditolak. Baiki tidak akan membuat perubahan ini.',
      failed: 'Jawapan anda tidak dapat dihantar. Sila cuba lagi.',
      latest: 'Mesej daripada Baiki',
      none: 'Tiada pembaikan yang menunggu anda.',
      quiet: 'Baiki belum ada apa-apa untuk dilaporkan.',
      live: 'Terus dari kedai anda',
      offline: 'Tidak bersambung dengan Baiki',
      close: 'Tutup',
    },
    zh: {
      needs: 'Baiki 需要您的批准',
      pill: '需要批准',
      fallback: '我找到了可能的原因。我想进行一次可以撤销的修复。',
      approve: '批准',
      deny: '拒绝',
      sending: '发送中…',
      approved: '已批准。Baiki 正在修复您的商店。',
      denied: '已拒绝。Baiki 不会进行此更改。',
      failed: '无法发送您的答复，请重试。',
      latest: 'Baiki 的消息',
      none: '没有等待您处理的修复。',
      quiet: 'Baiki 暂时没有需要报告的内容。',
      live: '来自您商店的实时信息',
      offline: '未连接到 Baiki',
      close: '关闭',
    },
  };

  const list = (value) => (Array.isArray(value) ? value : []);
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

  // Pure: works out what the owner should see from one /api/state snapshot.
  function derive(snapshot, answeredHere) {
    const audit = list(snapshot && snapshot.audit);
    const incidents = new Map(list(snapshot && snapshot.incidents).map((incident) => [incident.id, incident]));
    const messages = list(snapshot && snapshot.owner_messages)
      .filter((entry) => entry && entry.message && typeof entry.message.en === 'string');
    const decisions = new Map(audit
      .filter((row) => row && row.type === 'approval' && row.approval_id)
      .map((row) => [row.approval_id, row.decision]));

    let pending = null;
    for (const row of audit) {
      if (!row || row.type !== 'proposal' || row.level !== 'ask' || !row.approval_id) continue;
      if (decisions.has(row.approval_id) || answeredHere.has(row.approval_id)) continue;
      const incident = incidents.get(row.incident_id);
      if (!incident || incident.env !== 'prod' || incident.status === 'resolved' || incident.status === 'escalated') continue;
      const ask = [...messages].reverse().find((entry) => entry.incident_id === row.incident_id && entry.key === 'ask');
      pending = { id: row.approval_id, incidentId: row.incident_id, message: ask ? ask.message : null };
    }

    const newest = messages[messages.length - 1] || null;
    let lastDecision = null;
    if (newest && newest.key === 'ask') {
      const proposal = [...audit].reverse().find((row) => row && row.type === 'proposal'
        && row.incident_id === newest.incident_id && row.approval_id);
      if (proposal) lastDecision = decisions.get(proposal.approval_id) || answeredHere.get(proposal.approval_id) || null;
    }
    const asked = new Set(audit
      .filter((row) => row && row.type === 'proposal' && row.level === 'ask' && row.approval_id)
      .map((row) => row.incident_id));
    const shop = [...incidents.values()].filter((incident) => incident.env === 'prod');
    return { pending, messages, newest, lastDecision, shop, asked };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { derive };
    return;
  }

  let language = 'en';
  let languageChosen = false;
  let snapshot = null;
  let connected = false;
  let view = { pending: null, messages: [], newest: null, lastDecision: null, shop: [], asked: new Set() };
  let sending = false;
  let failed = false;
  let dismissed = '';
  let painted = '';
  const answeredHere = new Map();

  const style = document.createElement('style');
  style.textContent = `
#baiki-live{position:fixed;top:18px;left:50%;transform:translateX(-50%);width:min(480px,calc(100vw - 32px));z-index:50;pointer-events:none}
#baiki-live:empty{display:none}
.bl-card{pointer-events:auto;padding:20px 22px;border-radius:16px;background:white;color:var(--ink);border:1px solid var(--line);box-shadow:0 18px 48px #283b2f3d;animation:bl-in .28s ease-out}
.bl-ask{border:2px solid var(--violet)}
.bl-warn{background:#fdf1ee;border-color:#d9a79b}
.bl-good{background:#eef6ee;border-color:#a9c9ab}
.bl-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:8px}
.bl-head strong{font-size:17px}
.bl-pill{display:inline-block;padding:3px 10px;border-radius:50px;background:var(--sand);font-size:12px;font-weight:750;white-space:nowrap}
.bl-text{margin:0 0 14px;font-size:16px;line-height:1.5}
.bl-actions{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.bl-actions button{flex:1 1 140px;padding:12px 16px;font-size:16px}
.bl-error{margin:0 0 10px;color:#a02a1c;font-weight:650}
.bl-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.bl-live{display:inline-flex;align-items:center;gap:6px}
.bl-dot{width:8px;height:8px;border-radius:50%;background:#3d9a56}
.bl-dot[data-off]{background:#b3402f}
.bl-langs{display:inline-flex;gap:4px}
.bl-langs button{padding:3px 9px;font-size:12px;border-radius:8px}
.bl-langs button[aria-pressed="true"]{background:var(--ink);color:white;border-color:var(--ink)}
.bl-close{padding:2px 10px;font-size:16px;line-height:1.2}
.bl-log{list-style:none;margin:12px 0 0;padding:0;display:grid;gap:10px}
.bl-log li{display:grid;grid-template-columns:auto 1fr;gap:12px;align-items:baseline}
.bl-log time{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
@keyframes bl-in{from{opacity:0;transform:translateY(-10px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.bl-card{animation:none}}
`;
  document.head.append(style);

  const overlay = document.createElement('div');
  overlay.id = 'baiki-live';
  overlay.setAttribute('aria-live', 'polite');
  document.body.append(overlay);

  const text = () => COPY[language];
  const onRepairPage = () => location.hash === '#repair';

  function footer() {
    const languages = LANGUAGES.map((code) => (
      `<button type="button" data-bl="lang-${code}" aria-pressed="${language === code}">${LANGUAGE_LABELS[code]}</button>`)).join('');
    return `<div class="bl-foot"><span class="bl-live"><span class="bl-dot"${connected ? '' : ' data-off'}></span>${
      escapeHtml(connected ? text().live : text().offline)}</span><span class="bl-langs" role="group" aria-label="Language">${languages}</span></div>`;
  }

  function askBody(headingTag) {
    const copy = text();
    const message = view.pending.message ? view.pending.message[language] : copy.fallback;
    return `<div class="bl-head"><${headingTag} style="margin:0;font-size:17px">${escapeHtml(copy.needs)}</${headingTag}>`
      + `<span class="bl-pill">${escapeHtml(copy.pill)}</span></div>`
      + `<p class="bl-text">${escapeHtml(message)}</p>`
      + `<div class="bl-actions"><button type="button" class="primary" data-bl="approve"${sending ? ' disabled' : ''}>${
        escapeHtml(sending ? copy.sending : copy.approve)}</button>`
      + `<button type="button" data-bl="deny"${sending ? ' disabled' : ''}>${escapeHtml(copy.deny)}</button></div>`
      + (failed ? `<p class="bl-error" role="alert">${escapeHtml(copy.failed)}</p>` : '')
      + footer();
  }

  // What to show when no approval is waiting: Baiki's newest message, while it is fresh.
  function note() {
    const newest = view.newest;
    if (!newest || dismissed === newest.t) return null;
    if (Date.now() - Date.parse(newest.t) > FRESH_MS) return null;
    if (newest.key === 'ask') {
      if (view.lastDecision === 'approve') return { text: text().approved, tone: 'good' };
      if (view.lastDecision === 'deny') return { text: text().denied, tone: '' };
      return null;
    }
    const tone = GOOD_KEYS.includes(newest.key) ? 'good' : (newest.key === 'detected' || newest.key === 'escalate' ? 'warn' : '');
    return { text: newest.message[language], tone };
  }

  function overlayHtml() {
    if (view.pending) {
      return onRepairPage() ? ''
        : `<section class="bl-card bl-ask" role="alertdialog" aria-label="${escapeHtml(text().needs)}">${askBody('strong')}</section>`;
    }
    const current = note();
    if (!current) return '';
    return `<section class="bl-card ${current.tone ? `bl-${current.tone}` : ''}" role="status">`
      + `<div class="bl-head"><strong>Baiki</strong><button type="button" class="bl-close" data-bl="close" aria-label="${
        escapeHtml(text().close)}">×</button></div>`
      + `<p class="bl-text">${escapeHtml(current.text)}</p>${footer()}</section>`;
  }

  // Replaces the sample "Issues & Repair" page of the prototype with live content.
  function repairPage() {
    const copy = text();
    const time = (value) => new Date(value).toLocaleTimeString('en-GB');
    const top = view.pending
      ? `<article class="card bl-ask">${askBody('h2')}</article>`
      : `<article class="card"><div class="row between"><h2>Online Store</h2><span class="pill">${
        escapeHtml(connected ? copy.live : copy.offline)}</span></div><p>${escapeHtml(copy.none)}</p>${footer()}</article>`;
    const log = view.messages.slice(-8).map((entry) => (
      `<li><time>${escapeHtml(time(entry.t))}</time><span>${escapeHtml(entry.message[language])}</span></li>`)).join('');
    return `${top}<article class="card panel"><h3>${escapeHtml(copy.latest)}</h3>${
      log ? `<ul class="bl-log">${log}</ul>` : `<p class="muted">${escapeHtml(copy.quiet)}</p>`}</article>`
      + '<article class="card panel"><div class="row between"><h3>Inventory worker stalled</h3><span class="pill">Resolved</span></div>'
      + '<p>Inventory Sync · Routine retry allowed by the Constitution. The follow-up check passed.</p></article>';
  }

  // Replaces the first, sample row of the prototype's Activity table with the shop's real incidents.
  const sampleRows = window.rows;
  function activityRows() {
    const table = document.getElementById('rows');
    if (!table) return;
    if (!snapshot) { if (typeof sampleRows === 'function') sampleRows(); return; }
    const stamp = (value) => {
      const date = new Date(value);
      return `${date.getDate()} ${date.toLocaleString('en-GB', { month: 'short' })}, ${
        date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    };
    const live = [...view.shop].reverse().map((incident) => {
      const detected = view.messages.find((entry) => entry.incident_id === incident.id && entry.key === 'detected');
      const issue = detected ? detected.message[language].split(/(?<=[.。])\s*/)[0] : 'Shop problem detected';
      const waiting = view.pending && view.pending.incidentId === incident.id;
      const approvalNeed = view.asked.has(incident.id) ? 'Required' : incident.status === 'resolved' ? 'Automatic' : 'None';
      const state = waiting ? `${badge('Awaiting approval')} ${button('View', 'repair')}`
        : incident.status === 'resolved' ? badge('Resolved')
          : incident.status === 'escalated' ? badge('Needs attention') : badge('Baiki is working');
      return { cells: [stamp(incident.opened_at), 'Online Store', issue, approvalNeed], state };
    });
    const samples = events.slice(1).map((event, index) => ({ cells: event, state: badge(index === 2 ? 'Passed' : 'Resolved') }));
    const wanted = String(query).toLowerCase();
    const shown = [...live, ...samples].filter(({ cells }) => cells.join(' ').toLowerCase().includes(wanted)
      && (approval === 'All' || cells[3] === approval));
    table.innerHTML = shown.map(({ cells, state }) => (
      `<tr>${cells.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}<td>${state}</td></tr>`)).join('')
      || '<tr><td colspan="5">No incidents match these filters.</td></tr>';
  }

  function paint() {
    const signature = JSON.stringify([
      language, connected, sending, failed, dismissed, location.hash,
      view.pending && view.pending.id, view.pending && Boolean(view.pending.message),
      view.messages.length, view.newest && view.newest.t, view.lastDecision, Boolean(note()),
      view.shop.map((incident) => incident.id + incident.status).join(),
    ]);
    if (signature === painted) return;
    painted = signature;
    overlay.innerHTML = overlayHtml();
    if (onRepairPage() && typeof window.render === 'function') window.render();
    if (location.hash === '#activity') activityRows();
  }

  function update() {
    view = derive(snapshot, answeredHere);
    if (!languageChosen && view.newest && LANGUAGES.includes(view.newest.language)) language = view.newest.language;
    paint();
  }

  async function poll() {
    try {
      const response = await fetch('/api/state', { cache: 'no-store' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      snapshot = await response.json();
      connected = true;
    } catch {
      connected = false;
    }
    update();
  }

  async function decide(decision) {
    const pending = view.pending;
    if (!pending || sending) return;
    sending = true;
    failed = false;
    paint();
    try {
      const response = await fetch(`/api/approvals/${encodeURIComponent(pending.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      answeredHere.set(pending.id, decision);
    } catch {
      failed = true;
    }
    sending = false;
    update();
    void poll();
  }

  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest('[data-bl]') : null;
    if (!target) return;
    const command = target.getAttribute('data-bl');
    if (command === 'approve' || command === 'deny') void decide(command);
    else if (command === 'close') { dismissed = view.newest ? view.newest.t : ''; paint(); }
    else if (command.startsWith('lang-')) { language = command.slice(5); languageChosen = true; paint(); }
  });
  window.addEventListener('hashchange', () => { painted = ''; paint(); });

  // The prototype declares repair() and render() as page-level functions.
  window.repair = repairPage;
  window.rows = activityRows;
  if (onRepairPage() && typeof window.render === 'function') window.render();

  setInterval(poll, POLL_MS);
  void poll();
})();
