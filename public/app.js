// 더 지니어스 좀비게임 - 클라이언트
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const TOKEN_KEY = 'zg_token';
  let token = localStorage.getItem(TOKEN_KEY) || '';
  let view = null;
  let offset = 0; // 서버시간 - 내시간
  let localScreen = 'main';
  let modalKind = null; // 'notice:<id>' | 'req:<id>' | 'end' | 'user'
  let es = null;
  let wakeLock = null;
  const done = new Set(); // 이미 처리한 알림/요청 id
  let endClosed = false;

  // ───── 화면 맞춤 (브라우저 주소창에 가려지지 않도록 전체 표시) ─────
  const stage = $('#stage');
  function fit() {
    // 키보드가 올라와 있는 동안에는 크기를 바꾸지 않음 (키보드가 내려간 뒤 화면이 밀려 내려가는 문제 방지)
    const a = document.activeElement;
    if (a && a.tagName === 'INPUT') return;
    window.scrollTo(0, 0);
    const w = window.innerWidth, h = window.innerHeight;
    const s = Math.min(w / 940, h / 1672);
    stage.style.top = '50%';
    stage.style.transform = `translate(-50%, -50%) scale(${s})`;
  }
  // 입력이 끝나면 화면 위치를 원래대로
  document.addEventListener('focusout', () => setTimeout(fit, 120));
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 300));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', fit);
  fit();

  // ───── 서버 통신 ─────
  async function api(type, data = {}) {
    try {
      const r = await fetch('/api', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, token, ...data }),
      });
      const j = await r.json();
      if (!j.ok) { toast(j.error); return null; }
      return j;
    } catch (e) {
      toast('서버에 연결할 수 없습니다. 잠시 후 다시 시도해주세요.');
      return null;
    }
  }

  function connect() {
    if (es) es.close();
    es = new EventSource('/events?token=' + encodeURIComponent(token));
    es.onmessage = (ev) => {
      $('#conn').classList.add('hidden');
      const v = JSON.parse(ev.data);
      offset = v.serverNow - Date.now();
      if (!v.me && token && view && view.me) {
        // 대기실에서 나가졌거나 서버가 초기화됨
        token = ''; localStorage.removeItem(TOKEN_KEY);
        localScreen = 'main';
        toast('게임에서 나왔습니다.');
        view = v; closeModal(); connect(); return;
      }
      if (!v.me && token) { token = ''; localStorage.removeItem(TOKEN_KEY); }
      view = v;
      render();
    };
    es.onerror = () => { $('#conn').classList.remove('hidden'); };
  }
  // 화면을 켜면 즉시 재연결해서 최신 상태를 받음
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { connect(); requestWake(); }
  });
  window.addEventListener('pageshow', (e) => { if (e.persisted) connect(); });
  window.addEventListener('online', connect);
  // Render 무료 서버가 잠들지 않도록 주기적 ping
  setInterval(() => { if (document.visibilityState === 'visible') fetch('/ping').catch(() => {}); }, 4 * 60 * 1000);

  async function requestWake() {
    try {
      if ('wakeLock' in navigator && view && view.me && view.phase !== 'lobby' && document.visibilityState === 'visible') {
        if (!wakeLock || wakeLock.released) wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (e) { /* 지원 안 함 */ }
  }
  document.addEventListener('click', requestWake);

  // ───── 공통 UI ─────
  let toastT = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600);
  }
  function openModal(kind, html) {
    modalKind = kind;
    $('#mbox').innerHTML = html;
    $('#modal').classList.remove('hidden');
  }
  function closeModal() { modalKind = null; $('#modal').classList.add('hidden'); $('#mbox').innerHTML = ''; }
  const vibrate = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };
  const mmss = (ms) => {
    ms = Math.max(0, ms);
    const s = Math.ceil(ms / 1000);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };
  const sNow = () => Date.now() + offset;
  const nameOf = (id) => { const p = view && view.players && view.players.find((x) => x.id === id); return p ? p.name : '?'; };

  function showScreen(id) {
    document.querySelectorAll('.scr').forEach((s) => s.classList.toggle('on', s.id === 'scr-' + id));
    const img = id === 'game' ? 'game' : id === 'rules' ? 'rules' : 'main';
    $('#bgfill').style.backgroundImage = `url(/img/${img}.webp)`;
  }

  // ───── 렌더링 ─────
  function render() {
    if (!view) return;
    const me = view.me;
    if (me) {
      showScreen(view.phase === 'lobby' ? 'lobby' : 'game');
      if (view.phase === 'lobby') renderLobby(); else renderGame();
    } else {
      showScreen(localScreen);
      if (modalKind && modalKind !== 'user') closeModal();
    }
    handleModals();
  }

  function renderLobby() {
    const me = view.me, s = view.settings;
    $('#lobby-count').textContent = `${view.players.length} / ${view.maxPlayers}명`;
    let html = '';
    view.players.forEach((p) => {
      const isMe = p.id === me.id;
      html += `<div class="lp ${isMe ? 'me' : ''}">
        ${p.id === view.hostId ? '<span class="crown">👑</span>' : ''}
        ${esc(p.name)}
        ${me.isHost && !isMe ? `<button class="kick" data-kick="${p.id}" aria-label="내보내기">✕</button>` : (!p.online ? '<span class="off"></span>' : '')}
      </div>`;
    });
    for (let i = view.players.length; i < view.maxPlayers; i++) html += '<div class="lp empty">빈 자리</div>';
    $('#lobby-players').innerHTML = html;

    const n = view.players.length;
    const step = (key, val, unit) => me.isHost
      ? `<div class="step"><button data-set="${key}" data-d="-1">−</button><span class="val">${val}${unit}</span><button data-set="${key}" data-d="1">+</button></div>`
      : `<div class="step"><span class="val">${val}${unit}</span></div>`;
    $('#lobby-settings').innerHTML = `
      <div class="srow"><span class="lbl">최소 시작 인원</span>${step('minPlayers', s.minPlayers, '명')}</div>
      <div class="srow"><span class="lbl">최초 좀비 수</span>${step('zombies', s.zombies, '명')}</div>
      <div class="srow"><span class="lbl">라운드 시간</span>${step('roundMin', s.roundMin, '분')}</div>
      <div class="srow"><span class="lbl">라운드 수</span>${step('rounds', s.rounds, '회')}</div>`;
    $('#lobby-mycode').innerHTML = (me.isHost ? '' : '<span style="font-size:24px;color:#888">게임 설정은 방장(👑)만 바꿀 수 있어요</span><br>') + `내 닉네임 <b style="letter-spacing:0">${esc(me.name)}</b> · 재입장 코드 <b>${me.code}</b><br><span style="font-size:24px;color:#888">다른 브라우저로 다시 들어올 때 필요해요</span>`;

    const can = n >= view.minPlayers && s.zombies < n;
    $('#lobby-actions').innerHTML = (me.isHost
      ? `<button class="btn primary" data-act="start" ${can ? '' : 'disabled'}>게임 시작</button>
         ${n < view.minPlayers ? `<div class="waittxt">최소 ${view.minPlayers}명이 모여야 시작할 수 있어요 (현재 ${n}명)</div>` : ''}`
      : `<div class="waittxt">방장이 게임을 시작하기를 기다리는 중…</div>`)
      + `<button class="btn sm" data-act="leave">나가기</button>`;
  }

  function renderGame() {
    const me = view.me, s = view.settings;
    $('#g-host').classList.toggle('on', me.isHost && view.phase !== 'ended');
    $('#g-round').textContent = `${view.round} / ${s.rounds} 라운드`;

    // 타이머 영역
    const wrap = $('#g-timer-wrap');
    if (view.phase === 'round') {
      if (!wrap.dataset.mode || wrap.dataset.mode !== 'round') {
        wrap.dataset.mode = 'round';
        wrap.innerHTML = `<div class="g-timer-label">라운드 남은 시간</div><div id="g-timer" class="g-timer"></div>`;
      }
    } else {
      const r = view.lastRoundResult || { humans: '-', zombies: '-' };
      const mode = view.phase + ':' + (me.isHost ? 'h' : 'p') + ':' + r.humans + ':' + r.zombies + ':' + view.round;
      if (wrap.dataset.mode !== mode) {
        wrap.dataset.mode = mode;
        wrap.innerHTML = view.phase === 'grace'
          ? `<div class="g-break"><div class="big">마지막 라운드 종료</div>
              치료제 사용 가능 시간이 끝나면 결과가 공개됩니다<br>
              <span class="cnt" id="g-grace" style="font-family:Oswald,sans-serif;font-size:44px"></span></div>`
          : view.phase === 'break'
          ? `<div class="g-break"><div class="big">${view.round}라운드 종료</div>
              인간 <span class="cnt">${r.humans}</span>명 · 좀비 <span class="cnt">${r.zombies}</span>명
              ${me.isHost ? `<br><button class="btn primary" data-act="nextRound">${view.round + 1}라운드 시작</button>` : '<br><span style="color:#999;font-size:28px">방장이 다음 라운드를 시작합니다</span>'}</div>`
          : `<div class="g-break"><div class="big">게임 종료</div>
              <button class="btn primary" data-act="showEnd">결과 보기</button></div>`;
      }
    }

    // 내 라운드 터치
    const tc = me.roundTouches;
    $('#g-touch').classList.toggle('done', tc > 0);
    $('#g-touch-1').textContent = `내 라운드 터치 ${tc} / 1`;
    $('#g-touch-2').textContent = view.phase !== 'round' ? '라운드 대기 중입니다.'
      : tc > 0 ? '이번 라운드 터치 조건을 충족했습니다.' : '라운드 종료까지 터치하지 않으면 좀비가 됩니다.';

    // 치료제
    $('#g-cure-1').textContent = `치료제 ${me.cureUsed ? 0 : 1}개`;
    const cb = $('#g-cure-btn');
    cb.classList.toggle('used', me.cureUsed);
    cb.textContent = me.cureUsed ? '사용 완료' : '';


    // 터치 상대 그리드 (나를 제외한 최대 9명)
    const cols = [[139, 209], [368, 205], [592, 210]];
    const rows = [985, 1134, 1283];
    const others = view.players.filter((p) => p.id !== me.id);
    let html = '';
    others.slice(0, 9).forEach((p, i) => {
      const [x, w] = cols[i % 3]; const y = rows[Math.floor(i / 3)];
      const done = me.touchedWith.includes(p.id);
      const out = view.pendingOut.find((r) => r.to === p.id);
      const inn = view.pendingIn.find((r) => r.from === p.id);
      let cls = '', badge = '';
      if (done) { cls = 'disabled'; badge = '이미 터치함'; }
      else if (out) { cls = 'out'; badge = '요청 중'; }
      else if (inn) { cls = 'in'; badge = '요청 받음'; }
      else if (view.phase === 'round' && p.untouched) badge = '미터치';
      html += `<button class="cell ${cls}" data-cell="${p.id}" style="left:${x}px;top:${y}px;width:${w}px;height:132px">
        <span class="nm">${esc(p.name)}</span>${badge ? `<span class="bd">${badge}</span>` : ''}</button>`;
    });
    $('#g-grid').innerHTML = html;

    // 정체 보기: 처음 배정된 정체 (터치로 감염됐는지는 본인도 알 수 없음)
    const z = me.original || me.knownZombie;
    $('#g-idview').innerHTML = `<div class="who">${esc(me.name)}님의 처음 정체</div>
      <div class="role ${z ? 'z' : 'h'}">${me.original ? '최초 좀비' : '인간'}</div>
      <div class="sub">${me.original ? '최초 좀비에게는 치료제가 효과가 없습니다.<br>'
        : me.knownZombie ? '<b>라운드 종료 때 터치하지 않아 좀비가 되었습니다.</b><br>'
        : '터치로 감염되었는지는 본인도 알 수 없습니다.<br>'}
      재입장 코드 <b>${me.code}</b></div>`;

    tickUI();
  }

  function tickUI() {
    if (!view || !view.me || view.phase === 'lobby') return;
    const t = $('#g-timer');
    if (t && view.phase === 'round') {
      const left = view.roundEndsAt - sNow();
      t.textContent = mmss(left);
      t.classList.toggle('urgent', left <= 60000);
    }
    const gr = $('#g-grace');
    if (gr && view.phase === 'grace') gr.textContent = mmss(view.graceEndsAt - sNow());
    const c2 = $('#g-cure-2');
    const d = view.me.cureWindowEnd;
    c2.textContent = d && d - sNow() > 0 ? `사용 가능 시간 ${mmss(d - sNow())}` : '';
  }
  setInterval(tickUI, 250);

  // ───── 알림/요청 모달 ─────
  function handleModals() {
    if (!view || !view.me) return;
    const n = view.notice && !done.has(view.notice.id) ? view.notice : null;
    if (n) {
      // 가벼운 알림은 토스트로
      if (n.type === 'touched' || n.type === 'declined') {
        done.add(n.id);
        toast(n.type === 'touched' ? `${n.data.name}님과 터치했습니다.` : `${n.data.name}님이 터치를 거절했습니다.`);
        vibrate(80);
        api('ack', { id: n.id });
        return;
      }
      if (modalKind !== 'notice:' + n.id) showNotice(n);
      return;
    }
    if (modalKind && modalKind.startsWith('notice:')) closeModal();

    if (view.phase !== 'ended') { endClosed = false; if (modalKind === 'end') closeModal(); }

    const req = view.pendingIn.find((r) => !done.has(r.id));
    if (req && view.phase === 'round') {
      if (modalKind !== 'req:' + req.id && modalKind !== 'user') {
        vibrate([120, 80, 120]);
        openModal('req:' + req.id, `<h3 class="amber">터치 요청</h3>
          <p><b>${esc(nameOf(req.from))}</b>님이 터치를 요청했습니다.</p>
          <p style="font-size:26px;color:#aaa">직접 만나서 확인한 뒤 수락하세요.</p>
          <div class="btns"><button class="btn primary" data-resp="${req.id}" data-acc="1">수락</button>
          <button class="btn" data-resp="${req.id}" data-acc="0">거절</button></div>`);
      }
      return;
    }
    if (modalKind && modalKind.startsWith('req:')) closeModal();

    if (view.phase === 'ended' && view.endResult && modalKind !== 'end' && !endClosed && modalKind !== 'user') {
      showEnd();
    }
  }

  function showNotice(n) {
    const d = n.data, k = 'notice:' + n.id;
    const ok = `<div class="btns"><button class="btn primary" data-ack="${n.id}">확인</button></div>`;
    if (n.type === 'role') {
      vibrate(200);
      openModal(k, d.role === 'zombie'
        ? `<h3 class="red">당신은 좀비입니다</h3><p class="amber">최초 좀비 (${d.zombies}명 중 1명)</p>
           <p>인간과 터치하면 상대를 감염시킬 수 있습니다.<br>모두를 좀비로 만들면 최초 좀비가 승리합니다.</p>
           <p style="font-size:26px;color:#aaa">최초 좀비는 치료제를 써도 효과가 없습니다.<br>정체는 본인만 알 수 있으니 화면을 보여주지 마세요.</p>${ok}`
        : `<h3>당신은 인간입니다</h3><p class="amber">참가자 ${d.total}명 중 최초 좀비 ${d.zombies}명</p>
           <p>매 라운드 최소 1명과 터치하세요.<br>인간끼리 터치하면 승점 1점을 얻습니다.</p>
           <p style="font-size:26px;color:#aaa">정체는 본인만 알 수 있으니 화면을 보여주지 마세요.</p>${ok}`);
    } else if (n.type === 'notouch') {
      vibrate([300, 100, 300]);
      openModal(k, `<h3 class="red">좀비가 되었습니다</h3>
        <p>이번 라운드에 아무와도 터치하지 않아 좀비가 되었습니다.</p>
        ${d.canCure ? '<p class="amber">5분 안에 치료제를 사용하면 인간으로 돌아갈 수 있습니다.</p>' : ''}${ok}`);
    } else if (n.type === 'roundEnd') {
      vibrate(200);
      openModal(k, `<h3 class="amber">${d.round}라운드 종료</h3>
        <div class="stat"><div>인간<b>${d.humans}</b></div><div class="z">좀비<b>${d.zombies}</b></div></div>
        <p style="font-size:26px;color:#aaa">${d.round >= d.rounds ? '마지막 라운드가 끝났습니다.' : `총 ${d.rounds}라운드 중 ${d.round}라운드가 끝났습니다.`}</p>${ok}`);
    } else {
      openModal(k, `<p>${esc(JSON.stringify(d))}</p>${ok}`);
    }
  }

  function showEnd() {
    const r = view.endResult;
    if (!r) return;
    const winners = r.players.filter((p) => p.winner).map((p) => esc(p.name)).join(', ');
    const losers = r.players.filter((p) => p.loser).map((p) => esc(p.name)).join(', ');
    let rows = '';
    r.players.forEach((p) => {
      rows += `<tr class="${p.winner ? 'win' : p.loser ? 'lose' : ''}"><td>${esc(p.name)}
        ${p.original ? '<span class="tag oz">최초 좀비</span>' : p.role === 'zombie' ? '<span class="tag z">좀비</span>' : '<span class="tag h">인간</span>'}
        ${p.winner ? '<span class="tag w">우승</span>' : ''}${p.loser ? '<span class="tag l">탈락 후보</span>' : ''}</td>
        <td class="sc">${p.score}점</td></tr>`;
    });
    openModal('end', `<h3 class="${r.allZombie ? 'red' : 'amber'}">게임 종료</h3>
      ${r.allZombie
        ? `<p class="amber" style="font-size:36px">모두 좀비가 되었습니다!<br>최초 좀비 승리: ${winners}</p>`
        : `<p class="amber" style="font-size:36px">우승: ${winners}</p><p>탈락 후보: ${losers}</p>`}
      <div class="stat"><div>인간<b>${r.humans}</b></div><div class="z">좀비<b>${r.zombies}</b></div></div>
      <table class="rtable">${rows}</table>
      <div class="btns">
        ${view.me.isHost ? '<button class="btn primary" data-act="toLobby">대기실로 돌아가기 (새 게임)</button>' : '<p style="font-size:26px;color:#999">방장이 새 게임을 준비하면 대기실로 이동합니다.</p>'}
        <button class="btn sm" data-act="closeEnd">닫기</button>
      </div>`);
  }

  // ───── 참가 ─────
  function openJoin() {
    if (token && view && view.me) { render(); return; }
    const inGame = view && view.phase !== 'lobby';
    const saved = localStorage.getItem('zg_name') || '';
    openModal('user', `<h3>게임참가</h3>
      ${inGame ? '<p class="amber" style="font-size:28px">게임이 진행 중입니다.<br>기존 참가자만 재입장할 수 있습니다.</p>' : ''}
      <div class="lbl">닉네임 (최대 6자)</div>
      <input id="in-name" maxlength="6" placeholder="닉네임" value="${esc(saved)}" autocomplete="off">
      <div class="lbl">재입장 코드 ${inGame ? '' : '(처음 참가라면 비워두세요)'}</div>
      <input id="in-code" maxlength="4" inputmode="numeric" placeholder="4자리 숫자" autocomplete="off">
      <div class="btns"><button class="btn primary" data-act="doJoin">참가하기</button>
      <button class="btn sm" data-act="close">취소</button></div>`);
    setTimeout(() => { const i = $('#in-name'); if (i && !saved) i.focus(); }, 50);
  }
  async function doJoin() {
    const name = $('#in-name').value.trim();
    const code = $('#in-code').value.trim();
    const j = await api('join', { name, code });
    if (!j) return;
    token = j.token; localStorage.setItem(TOKEN_KEY, token); localStorage.setItem('zg_name', name);
    if (document.activeElement) document.activeElement.blur();
    closeModal(); connect(); setTimeout(fit, 150);
  }

  // ───── 클릭 처리 ─────
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('button');
    if (!el) return;
    if (el.dataset.kick) {
      const name = nameOf(el.dataset.kick);
      openModal('user', `<h3>내보내기</h3><p>${esc(name)}님을 내보낼까요?</p>
        <div class="btns"><button class="btn danger" data-kickok="${el.dataset.kick}">내보내기</button><button class="btn sm" data-act="close">취소</button></div>`);
      return;
    }
    if (el.dataset.kickok) { closeModal(); api('kick', { id: el.dataset.kickok }); return; }
    if (el.dataset.set) {
      const k = el.dataset.set; const v = view.settings[k] + parseInt(el.dataset.d, 10);
      api('settings', { [k]: v }); return;
    }
    if (el.dataset.ack) { const id = el.dataset.ack; done.add(id); closeModal(); await api('ack', { id }); render(); return; }
    if (el.dataset.resp) {
      const id = el.dataset.resp, acc = el.dataset.acc === '1';
      done.add(id); closeModal();
      await api('touchRespond', { reqId: id, accept: acc });
      render(); return;
    }
    if (el.dataset.cell) { cellClick(el.dataset.cell); return; }
    if (el.dataset.touchto) { closeModal(); api('touchRequest', { to: el.dataset.touchto }); return; }
    if (el.dataset.cancel) { closeModal(); api('touchCancel', { reqId: el.dataset.cancel }); return; }

    switch (el.dataset.act) {
      case 'openJoin': openJoin(); break;
      case 'doJoin': doJoin(); break;
      case 'openRules': localScreen = 'rules'; showScreen('rules'); break;
      case 'closeRules': localScreen = 'main'; render(); break;
      case 'quit':
        window.close();
        setTimeout(() => toast('브라우저 탭을 닫으면 종료됩니다.'), 200);
        break;
      case 'close': closeModal(); render(); break;
      case 'start': api('start'); break;
      case 'leave':
        openModal('user', `<h3>나가기</h3><p>대기실에서 나갈까요?</p>
          <div class="btns"><button class="btn danger" data-act="leaveOk">나가기</button><button class="btn sm" data-act="close">취소</button></div>`);
        break;
      case 'leaveOk': {
        closeModal();
        const j = await api('leave');
        if (j) { token = ''; localStorage.removeItem(TOKEN_KEY); localScreen = 'main'; connect(); }
        break;
      }
      case 'cure': cureClick(); break;
      case 'cureOk': {
        closeModal();
        if (await api('useCure')) toast('치료제를 사용했습니다.');
        break;
      }
      case 'nextRound': api('nextRound'); break;
      case 'hostMenu':
        openModal('user', `<h3 class="amber">방장 메뉴</h3>
          <div class="btns">
            ${view.phase === 'round' ? '<button class="btn" data-act="endRoundAsk">이번 라운드 즉시 종료</button>' : ''}
            ${view.phase === 'break' ? `<button class="btn primary" data-act="nextRoundM">${view.round + 1}라운드 시작</button>` : ''}
            <button class="btn danger" data-act="resetAsk">게임 중단하고 대기실로</button>
            <button class="btn sm" data-act="close">닫기</button></div>`);
        break;
      case 'nextRoundM': closeModal(); api('nextRound'); break;
      case 'endRoundAsk':
        openModal('user', `<h3>라운드 종료</h3><p>지금 라운드를 끝낼까요?<br>터치하지 않은 인간은 좀비가 됩니다.</p>
          <div class="btns"><button class="btn danger" data-act="endRoundOk">종료</button><button class="btn sm" data-act="close">취소</button></div>`);
        break;
      case 'endRoundOk': closeModal(); api('endRoundNow'); break;
      case 'resetAsk':
        openModal('user', `<h3>게임 중단</h3><p>진행 중인 게임을 중단하고 모두 대기실로 돌아갈까요?</p>
          <div class="btns"><button class="btn danger" data-act="toLobbyOk">중단</button><button class="btn sm" data-act="close">취소</button></div>`);
        break;
      case 'toLobbyOk': case 'toLobby': closeModal(); api('toLobby'); break;
      case 'showEnd': showEnd(); break;
      case 'closeEnd': closeModal(); endClosed = true; break;
    }
  });

  function cellClick(id) {
    if (!view || view.phase !== 'round') { toast('라운드 진행 중에만 터치할 수 있습니다.'); return; }
    const me = view.me, name = esc(nameOf(id));
    if (me.touchedWith.includes(id)) { toast('같은 상대와는 게임 중 한 번만 터치할 수 있습니다.'); return; }
    const out = view.pendingOut.find((r) => r.to === id);
    if (out) {
      openModal('user', `<h3>요청 취소</h3><p>${name}님에게 보낸 터치 요청을 취소할까요?</p>
        <div class="btns"><button class="btn danger" data-cancel="${out.id}">요청 취소</button><button class="btn sm" data-act="close">닫기</button></div>`);
      return;
    }
    const inn = view.pendingIn.find((r) => r.from === id);
    if (inn) { if (modalKind === 'user') closeModal(); handleModals(); return; }
    openModal('user', `<h3 class="amber">터치</h3><p><b>${name}</b>님에게 터치를 요청할까요?</p>
      <p style="font-size:26px;color:#aaa">상대가 수락하면 터치가 완료됩니다.</p>
      <div class="btns"><button class="btn primary" data-touchto="${id}">터치 요청</button><button class="btn sm" data-act="close">취소</button></div>`);
  }

  function cureClick() {
    const me = view.me;
    if (me.cureUsed) { toast('치료제를 이미 사용했습니다.'); return; }
    openModal('user', `<h3>치료제 사용</h3><p>치료제를 사용할까요?<br><span style="font-size:26px;color:#aaa">1인당 1개뿐이며 감염 후 5분 이내에만 효과가 있습니다.<br>효과가 있었는지는 알려주지 않습니다.${view.round >= view.settings.rounds ? '<br><b style="color:#f2a93b">마지막 라운드는 라운드가 끝나기 전에 사용해야 인간으로 인정됩니다.</b>' : ''}</span></p>
      <div class="btns"><button class="btn primary" data-act="cureOk">사용</button><button class="btn sm" data-act="close">취소</button></div>`);
  }

  // 모달 바깥 영역 탭 시 닫기 (사용자 모달만)
  $('#modal').addEventListener('click', (e) => {
    if (e.target.id === 'modal' && modalKind === 'user') { closeModal(); render(); }
  });
  // 입력창에서 엔터 → 참가
  document.addEventListener('keydown', (e) => { if (e.key === 'Enter' && $('#in-name')) doJoin(); });

  // 정체 확인: 길게 누르는 동안만 표시
  const idBtn = $('#g-id'), idView = $('#g-idview');
  const showId = (e) => { e.preventDefault(); idView.classList.add('on'); vibrate(30); };
  const hideId = () => idView.classList.remove('on');
  idBtn.addEventListener('pointerdown', showId);
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => idBtn.addEventListener(ev, hideId));
  idBtn.addEventListener('contextmenu', (e) => e.preventDefault());

  showScreen('main');
  connect();
})();
