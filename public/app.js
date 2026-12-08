import { audioEngine, MEDIA_BASE } from './audio.js';
import { loadState, saveState, markWord, exportStateJSON, importStateJSON } from './storage.js';

// ---------- App State ----------
let CHAPTERS = [];
let SYNONYMS = null;
let SYN_BY_ID = new Map();
let TOTAL_WORDS = 0;

let state = loadState();
audioEngine.setAccent(state.settings.accent);

const ui = {
  tab: 'learn',         // 'learn' | 'paraphrase' | 'profile'
  view: 'tabs',         // 'tabs' | 'study' | 'quiz'
  chapterFilter: 'all', // 'all' | 'active' | 'idle'
  // Study session
  studyMode: 'chapter', // 'chapter' | 'review'
  studyList: [],        // [{ ci, wi }]
  studyIdx: 0,
  flipped: false,
  spellInput: '',
  spellStatus: '',      // '' | 'correct' | 'wrong'
  // Paraphrase
  paraSearch: '',
  paraDomain: 'all',
  // Quiz session
  quizItems: [],
  quizIdx: 0,
  quizPicked: null,
  quizCorrectCount: 0,
  // Audio playing button id
  playingAudioId: null,
};

// ---------- DOM Refs ----------
const appMain = document.getElementById('appMain');
const topbar = document.getElementById('topbar');
const bottomTabbar = document.getElementById('bottomTabbar');
const modalRoot = document.getElementById('modalRoot');
const toastEl = document.getElementById('toast');

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2400);
}

// ---------- Helpers ----------
function esc(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cardKey(ci, wi) {
  return `${ci}-${wi}`;
}

function cardImageUrl(ci, wi, wordObj) {
  if (!wordObj || !wordObj.img) return '';
  return `./media/cards/c${ci}-w${wi}.webp?v=${wordObj.img}`;
}

function preloadImage(url) {
  if (!url) return;
  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  img.src = url;
}

function highlightWordInSentence(sentence, word) {
  if (!sentence || !word) return esc(sentence || '');
  const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rootPrefix = word.length >= 5 ? escapedWord.slice(0, -1) : escapedWord;
  const re = new RegExp(`\\b(${rootPrefix}[a-zA-Z]*)\\b`, 'gi');
  return esc(sentence).replace(re, '<mark>$1</mark>');
}

function applyUnderlines(text, ranges) {
  if (!text) return '';
  if (!Array.isArray(ranges) || !ranges.length) return esc(text);
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start > cursor) out += esc(text.slice(cursor, start));
    out += `<u>${esc(text.slice(start, end))}</u>`;
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) out += esc(text.slice(cursor));
  return out;
}

function getChapterStats(ci) {
  const words = CHAPTERS[ci]?.words || [];
  let mastered = 0;
  let review = 0;
  for (let wi = 0; wi < words.length; wi++) {
    const k = cardKey(ci, wi);
    if (state.mastered[k]) mastered++;
    else if (state.review[k]) review++;
  }
  return { total: words.length, mastered, review };
}

function getReviewList() {
  const list = [];
  for (const k of Object.keys(state.review)) {
    const [ci, wi] = k.split('-').map(Number);
    if (CHAPTERS[ci]?.words[wi]) list.push({ ci, wi });
  }
  return list;
}

function getTotalMastered() {
  return Object.keys(state.mastered).length;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

// ---------- Audio State Sync ----------
audioEngine.onStateChange(({ state: aState, id, errorMsg }) => {
  ui.playingAudioId = aState === 'playing' ? id : null;
  document.querySelectorAll('[data-audio-id]').forEach(btn => {
    btn.classList.toggle('playing', btn.dataset.audioId === ui.playingAudioId);
  });
  if (aState === 'error' && errorMsg) {
    showToast(errorMsg);
  }
});

// ---------- Navigation ----------
function setTab(tab) {
  audioEngine.stop();
  ui.tab = tab;
  ui.view = 'tabs';
  closeModal();
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function openChapterStudy(ci, wi = 0) {
  const ch = CHAPTERS[ci];
  if (!ch) return;
  ui.studyMode = 'chapter';
  ui.studyList = ch.words.map((_, idx) => ({ ci, wi: idx }));
  ui.studyIdx = Math.max(0, Math.min(wi, ui.studyList.length - 1));
  ui.flipped = false;
  ui.spellInput = '';
  ui.spellStatus = '';
  ui.view = 'study';
  state.lastPos = { ci, wi: ui.studyIdx };
  saveState(state);
  closeModal();
  render();
  maybeAutoPlayCurrent();
}

function openReviewStudy() {
  const list = getReviewList();
  if (!list.length) {
    showToast('太棒了，当前没有待复习词汇');
    return;
  }
  ui.studyMode = 'review';
  ui.studyList = list;
  ui.studyIdx = 0;
  ui.flipped = false;
  ui.spellInput = '';
  ui.spellStatus = '';
  ui.view = 'study';
  closeModal();
  render();
  maybeAutoPlayCurrent();
}

function maybeAutoPlayCurrent() {
  if (!state.settings.autoPlay || ui.view !== 'study') return;
  const item = ui.studyList[ui.studyIdx];
  if (!item) return;
  const w = CHAPTERS[item.ci].words[item.wi];
  setTimeout(() => {
    audioEngine.play({ id: 'word', text: w.w, studioPath: w.ox });
  }, 160);
}

// ---------- Render Shell ----------
function render() {
  const inStudy = ui.view === 'study';
  topbar.style.display = inStudy ? 'none' : '';
  bottomTabbar.classList.toggle('hidden', inStudy || ui.view === 'quiz');
  appMain.classList.toggle('in-study', inStudy);

  document.querySelectorAll('.desktop-tab, .tab-item').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === ui.tab && ui.view === 'tabs');
  });

  if (ui.view === 'study') {
    renderStudyView();
  } else if (ui.view === 'quiz') {
    renderQuizView();
  } else if (ui.tab === 'learn') {
    renderHomeView();
  } else if (ui.tab === 'paraphrase') {
    renderParaphraseView();
  } else if (ui.tab === 'profile') {
    renderProfileView();
  }
}

// ---------- 1. HOME VIEW (Focus + Paraphrase + 22 Chapters) ----------
function renderHomeView() {
  const lastCi = state.lastPos?.ci ?? 0;
  const lastWi = state.lastPos?.wi ?? 0;
  const lastCh = CHAPTERS[lastCi] || CHAPTERS[0];
  const reviewCount = getReviewList().length;
  const dailyPct = Math.min(100, Math.round((state.daily.count / Math.max(1, state.daily.goal)) * 100));
  const paraDoneCount = Object.keys(state.paraphrase.done).length;
  const totalMastered = getTotalMastered();

  const filteredChapters = CHAPTERS.filter((_, ci) => {
    const st = getChapterStats(ci);
    if (ui.chapterFilter === 'active') return st.mastered > 0 && st.mastered < st.total;
    if (ui.chapterFilter === 'idle') return st.mastered === 0;
    return true;
  });

  appMain.innerHTML = `
    <section class="home-hero">
      <div class="focus-card">
        <div class="focus-eyebrow">
          <span>今日学习 · ${state.daily.count} / ${state.daily.goal} 词</span>
          ${state.streak.days > 0 ? `<span class="streak-pill">连续 ${state.streak.days} 天</span>` : `<span class="streak-pill">全书 ${TOTAL_WORDS} 词</span>`}
        </div>
        <h1 class="focus-title">Ch${pad2(lastCh.chapter)} · ${esc(lastCh.name)}</h1>
        <p class="focus-meta">上次停在第 ${lastWi + 1} / ${lastCh.words.length} 词 · 累计已掌握 ${totalMastered} 词</p>
        <div class="progress-row">
          <div class="progress-track"><div class="progress-fill" style="width:${dailyPct}%"></div></div>
          <span class="progress-label">${dailyPct}%</span>
        </div>
        <div class="focus-actions">
          <button class="btn-primary" id="continueStudyBtn">继续水彩词卡 →</button>
          <button class="btn-secondary ${reviewCount ? 'has-badge' : ''}" id="openReviewBtn">
            待复习${reviewCount ? ` · ${reviewCount}` : ''}
          </button>
        </div>
      </div>

      <div class="paraphrase-banner" id="homeParaBanner" role="button" tabindex="0">
        <div>
          <div class="para-kicker">IELTS PARAPHRASE · 219 组</div>
          <h2 class="para-title">雅思同义替换语境练</h2>
          <p class="para-desc">听读改述 + 写作替换，已练 ${paraDoneCount} / ${SYNONYMS.groups.length} 组，直连水彩词卡。</p>
        </div>
        <span class="para-cta">进入同义替换 →</span>
      </div>
    </section>

    <section>
      <div class="section-head">
        <h2 class="section-title">真经章节 <span class="section-count">22 章</span></h2>
        <div class="filter-pills">
          <button class="filter-pill ${ui.chapterFilter === 'all' ? 'active' : ''}" data-ch-filter="all">全部</button>
          <button class="filter-pill ${ui.chapterFilter === 'active' ? 'active' : ''}" data-ch-filter="active">学习中</button>
          <button class="filter-pill ${ui.chapterFilter === 'idle' ? 'active' : ''}" data-ch-filter="idle">未开始</button>
        </div>
      </div>

      <div class="chapter-grid">
        ${filteredChapters.map(ch => {
          const st = getChapterStats(ch.id);
          const pct = st.total ? Math.round((st.mastered / st.total) * 100) : 0;
          const badgeClass = st.mastered >= st.total ? 'done' : st.mastered > 0 ? 'active' : 'idle';
          const badgeText = st.mastered >= st.total ? '已完成' : st.mastered > 0 ? `${pct}%` : `${st.total} 词`;
          const preview = ch.words.slice(0, 4).map(w => w.w).join(' · ');
          return `
            <button class="chapter-card" data-open-ch="${ch.id}">
              <div class="ch-top">
                <div class="ch-title-wrap">
                  <span class="ch-num">${pad2(ch.chapter)}</span>
                  <span class="ch-name">${esc(ch.name)}</span>
                </div>
                <span class="ch-badge ${badgeClass}">${badgeText}</span>
              </div>
              <div class="ch-preview">${esc(preview)}</div>
              <div class="ch-bar-wrap">
                <div class="ch-bar"><div class="ch-bar-fill" style="width:${pct}%"></div></div>
                <span class="ch-stat">${st.mastered}/${st.total}</span>
              </div>
            </button>
          `;
        }).join('')}
      </div>
    </section>
  `;

  document.getElementById('continueStudyBtn').onclick = () => openChapterStudy(lastCi, lastWi);
  document.getElementById('openReviewBtn').onclick = openReviewStudy;
  document.getElementById('homeParaBanner').onclick = () => setTab('paraphrase');

  appMain.querySelectorAll('[data-ch-filter]').forEach(btn => {
    btn.onclick = () => {
      ui.chapterFilter = btn.dataset.chFilter;
      renderHomeView();
    };
  });

  appMain.querySelectorAll('[data-open-ch]').forEach(btn => {
    btn.onclick = () => {
      const ci = Number(btn.dataset.openCh);
      // Resume at first unmastered word in this chapter
      const words = CHAPTERS[ci].words;
      let startWi = words.findIndex((_, wi) => !state.mastered[cardKey(ci, wi)]);
      if (startWi < 0) startWi = 0;
      openChapterStudy(ci, startWi);
    };
  });
}

// ---------- 2. FLASHCARD STUDIO VIEW ----------
function renderStudyView() {
  const item = ui.studyList[ui.studyIdx];
  if (!item) {
    setTab('learn');
    return;
  }
  const { ci, wi } = item;
  const ch = CHAPTERS[ci];
  const w = ch.words[wi];
  const key = cardKey(ci, wi);
  const isMastered = Boolean(state.mastered[key]);
  const isReview = Boolean(state.review[key]);
  const imgUrl = cardImageUrl(ci, wi, w);
  const progressPct = Math.round(((ui.studyIdx + 1) / ui.studyList.length) * 100);
  const linkedSynIds = SYNONYMS?.byCard?.[key] || [];
  const blind = state.settings.blindMode;
  const spell = state.settings.spellMode;

  // Preload next 2 card images for butter-smooth swiping
  for (let offset = 1; offset <= 2; offset++) {
    const nxt = ui.studyList[ui.studyIdx + offset];
    if (nxt) preloadImage(cardImageUrl(nxt.ci, nxt.wi, CHAPTERS[nxt.ci].words[nxt.wi]));
  }

  const showArtOnFront = !blind && Boolean(imgUrl);
  const chStats = getChapterStats(ci);
  const chPct = chStats.total ? Math.round((chStats.mastered / chStats.total) * 100) : 0;
  const dailyPct = Math.min(100, Math.round((state.daily.count / Math.max(1, state.daily.goal)) * 100));

  appMain.innerHTML = `
    <div class="study-shell">
      <div class="study-header">
        <button class="icon-btn" id="studyBackBtn" aria-label="返回首页">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          <span class="desktop-only" style="font-size:13px;">返回</span>
        </button>

        <button class="study-title-btn" id="openWordListBtn" title="查看本章词表">
          <span class="study-ch-name">${ui.studyMode === 'review' ? '待复习队列' : `Ch${pad2(ch.chapter)} · ${esc(ch.name)}`}</span>
          <span class="study-ch-count">${ui.studyIdx + 1}/${ui.studyList.length}${ui.studyMode === 'chapter' ? ` · 已掌握 ${chStats.mastered}` : ''}</span>
        </button>

        <div class="study-tools">
          <button class="icon-btn desktop-only" id="studySearchBtn" title="查词">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <span>查词</span>
          </button>
          <button class="icon-btn mobile-only ${blind ? 'active' : ''}" id="toggleBlindBtn" title="盲测模式：正面隐藏插画">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${blind
              ? '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>'
              : '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>'
            }</svg>
          </button>
          <button class="icon-btn ${spell ? 'active' : ''}" id="toggleSpellBtn" title="拼写模式">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.001"/><path d="M10 8h.001"/><path d="M14 8h.001"/><path d="M18 8h.001"/><path d="M8 12h.001"/><path d="M12 12h.001"/><path d="M16 12h.001"/><path d="M7 16h10"/></svg>
          </button>
          <button class="icon-btn" id="openWordListBtn2" title="本章词表">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/></svg>
            <span class="desktop-only" style="font-size:13px;">本章词表</span>
          </button>
        </div>
      </div>

      <div class="study-progress-line">
        <div class="study-progress-line-fill" style="width:${progressPct}%"></div>
      </div>

      <div class="desktop-dual-progress">
        <div class="dual-prog-row">
          <span class="dual-prog-label">章节</span>
          <div class="dual-prog-track"><div class="dual-prog-fill ch" style="width:${Math.max(1, chPct)}%"></div></div>
          <span class="dual-prog-num">${ui.studyIdx + 1}/${ui.studyList.length}</span>
        </div>
        <div class="dual-prog-row">
          <span class="dual-prog-label">今日掌握</span>
          <div class="dual-prog-track"><div class="dual-prog-fill today" style="width:${Math.max(1, dailyPct)}%"></div></div>
          <span class="dual-prog-num">${state.daily.count}/${state.daily.goal}</span>
        </div>
      </div>

      ${ui.studyMode === 'chapter' ? `
        <div class="desktop-ch-strip" id="desktopChStrip">
          ${CHAPTERS.map(c => `
            <button class="ch-strip-pill ${c.id === ci ? 'active' : ''}" data-switch-ch="${c.id}">
              ${pad2(c.chapter)} ${esc(c.name)}
            </button>
          `).join('')}
        </div>
      ` : ''}

      <div class="card-stage">
        <button class="desktop-side-arrow left" id="desktopPrevBtn" ${ui.studyIdx === 0 ? 'disabled' : ''} aria-label="上一词">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        </button>

        <article class="vocab-card" id="vocabCard">
          ${(!ui.flipped && showArtOnFront) ? `
            <div class="card-art-wrap front-art" id="artWrap">
              <img class="card-art-img" id="artImg" referrerpolicy="no-referrer" decoding="async" src="${esc(imgUrl)}" alt="${esc(w.w)}" />
              <span class="card-art-caption">${esc(ch.name)}</span>
              ${isMastered ? '<span class="card-status-dot mastered">已掌握</span>' : isReview ? '<span class="card-status-dot review">待复习</span>' : ''}
            </div>
          ` : ''}

          ${!ui.flipped ? `
            <div class="card-front-body ${blind ? 'blind-mode' : ''}" id="flipTrigger">
              <div class="desktop-ch-eyebrow desktop-only" style="justify-content:center;">${esc(ch.name)}</div>
              <h1 class="word-head">${esc(w.w)}</h1>
              <div class="word-phonetic-row">
                <span style="font-size:12.5px;color:var(--ink-muted);">${state.settings.accent === 'US' ? '美音' : '英音'} ·</span>
                ${w.p ? `<span class="pos-tag">${esc(w.p)}</span>` : ''}
                ${w.ipa ? `<span class="ipa-text">/${esc(w.ipa.replace(/^\/|\/$/g, ''))}/</span>` : ''}
              </div>
              <div>
                <button class="audio-pill ${ui.playingAudioId === 'word' ? 'playing' : ''}" id="playWordBtn" data-audio-id="word">
                  <span class="wave-bars"><span></span><span></span><span></span></span>
                  <span>朗读单词</span>
                </button>
              </div>
              <div class="desktop-in-card-actions">
                <button class="judge-btn forget" id="desktopForgetBtn">✗ 不认识</button>
                <button class="judge-btn know" id="desktopKnowBtn">✓ 认识</button>
              </div>
              <div class="tap-hint">点击卡片翻面查看释义</div>
            </div>
          ` : `
            <div class="card-back-body">
              <div class="back-top-row">
                <div>
                  <h2 class="back-word">${esc(w.w)}</h2>
                  <div class="word-phonetic-row" style="margin:0;justify-content:flex-start;background:none;padding:0;">
                    ${w.p ? `<span class="pos-tag">${esc(w.p)}</span>` : ''}
                    ${w.ipa ? `<span class="ipa-text">/${esc(w.ipa.replace(/^\/|\/$/g, ''))}/</span>` : ''}
                  </div>
                </div>
                <div style="display:flex;gap:6px;">
                  <button class="audio-pill ${ui.playingAudioId === 'word' ? 'playing' : ''}" id="playWordBtn" data-audio-id="word">
                    <span class="wave-bars"><span></span><span></span><span></span></span>
                    <span>读词</span>
                  </button>
                  <button class="icon-btn" id="flipBackBtn" title="翻回正面">正面</button>
                </div>
              </div>

              <p class="back-def">${esc(w.d)}</p>

              ${w.r ? `
                <div class="root-box">
                  <div class="block-label">词根 · 联想</div>
                  <p class="root-text">${esc(w.r)}</p>
                </div>
              ` : ''}

              ${imgUrl ? `
                <div class="card-art-wrap back-art" id="artWrap">
                  <img class="card-art-img" id="artImg" referrerpolicy="no-referrer" decoding="async" src="${esc(imgUrl)}" alt="${esc(w.w)}" />
                </div>
              ` : ''}

              ${w.ex?.en ? `
                <div class="example-box">
                  <div class="block-label">语境例句</div>
                  <p class="example-en">${highlightWordInSentence(w.ex.en, w.w)}</p>
                  <p class="example-zh">${esc(w.ex.zh)}</p>
                  <button class="audio-pill ${ui.playingAudioId === 'example' ? 'playing' : ''}" id="playExBtn" data-audio-id="example" style="height:32px;padding:0 12px;font-size:12px;">
                    <span class="wave-bars"><span></span><span></span><span></span></span>
                    <span>听例句</span>
                  </button>
                </div>
              ` : ''}

              ${linkedSynIds.length ? `
                <div class="syn-link-row">
                  ${linkedSynIds.map(sid => {
                    const grp = SYN_BY_ID.get(sid);
                    if (!grp) return '';
                    return `<button class="syn-link-pill" data-open-syn="${esc(sid)}">同义替换 · ${esc(grp.title.split('：')[0])} →</button>`;
                  }).join('')}
                </div>
              ` : ''}

              <div class="desktop-in-card-actions" style="margin-top:20px;">
                <button class="judge-btn forget" id="desktopForgetBtn">✗ 不认识</button>
                <button class="judge-btn know" id="desktopKnowBtn">✓ 认识</button>
              </div>
            </div>
          `}

          ${spell ? `
            <div style="padding: 0 20px 20px;">
              <div class="spell-box">
                <div class="block-label">拼写自测（可选）</div>
                <div class="spell-input-row">
                  <input class="spell-input ${ui.spellStatus}" id="spellInput" type="text" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="输入英文拼写…" value="${esc(ui.spellInput)}" />
                  <button class="btn-secondary" id="spellHintBtn" style="height:40px;padding:0 12px;">提示</button>
                  <button class="btn-primary" id="spellCheckBtn" style="height:40px;padding:0 14px;">核对</button>
                </div>
                ${ui.spellStatus === 'correct' ? `<div class="spell-feedback" style="color:var(--accent-sage);">✓ 拼写准确！</div>` : ''}
                ${ui.spellStatus === 'wrong' ? `<div class="spell-feedback" style="color:var(--accent-terra);">再试试，正确拼写是 <strong>${esc(w.w)}</strong></div>` : ''}
              </div>
            </div>
          ` : ''}
        </article>

        <button class="desktop-side-arrow right" id="desktopNextBtn" ${ui.studyIdx >= ui.studyList.length - 1 ? 'disabled' : ''} aria-label="下一词">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
        </button>
      </div>

      <div class="study-dock">
        <div class="dock-row">
          <button class="nav-arrow-btn" id="prevCardBtn" ${ui.studyIdx === 0 ? 'disabled' : ''} aria-label="上一词">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>
          <button class="judge-btn forget" id="forgetBtn">✕ 不认识</button>
          <button class="judge-btn know" id="knowBtn">✓ 认识</button>
          <button class="nav-arrow-btn" id="nextCardBtn" ${ui.studyIdx >= ui.studyList.length - 1 ? 'disabled' : ''} aria-label="下一词">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        </div>
        <div class="keyboard-bar">
          <span><kbd>Space</kbd>翻面</span>
          <span><kbd>←</kbd>不认识</span>
          <span><kbd>→</kbd>认识</span>
          <span><kbd>A</kbd>朗读</span>
        </div>
      </div>
    </div>
  `;

  // Wire image load state (self-hosted local media/cards)
  const artImg = document.getElementById('artImg');
  const artWrap = document.getElementById('artWrap');
  if (artImg && artWrap) {
    const markLoaded = () => artWrap.classList.add('loaded');
    if (artImg.complete && artImg.naturalWidth > 0) {
      markLoaded();
    } else {
      artImg.onload = markLoaded;
      artImg.onerror = () => { artWrap.style.display = 'none'; };
    }
  }

  document.getElementById('studyBackBtn').onclick = () => setTab('learn');
  document.getElementById('openWordListBtn').onclick = openWordListModal;
  document.getElementById('openWordListBtn2').onclick = openWordListModal;

  document.getElementById('toggleBlindBtn').onclick = () => {
    state.settings.blindMode = !state.settings.blindMode;
    saveState(state);
    showToast(state.settings.blindMode ? '已开启盲测（正面隐藏插画）' : '已显示水彩插画');
    renderStudyView();
  };

  document.getElementById('toggleSpellBtn').onclick = () => {
    state.settings.spellMode = !state.settings.spellMode;
    saveState(state);
    ui.spellInput = '';
    ui.spellStatus = '';
    renderStudyView();
  };

  const playWordBtn = document.getElementById('playWordBtn');
  if (playWordBtn) {
    playWordBtn.onclick = (e) => {
      e.stopPropagation();
      audioEngine.play({ id: 'word', text: w.w, studioPath: w.ox });
    };
  }

  const playExBtn = document.getElementById('playExBtn');
  if (playExBtn) {
    playExBtn.onclick = (e) => {
      e.stopPropagation();
      audioEngine.play({ id: 'example', text: w.ex.en, studioPath: w.ex.a });
    };
  }

  const flipTrigger = document.getElementById('flipTrigger');
  if (flipTrigger) {
    flipTrigger.onclick = () => {
      ui.flipped = true;
      renderStudyView();
    };
  }

  const flipBackBtn = document.getElementById('flipBackBtn');
  if (flipBackBtn) {
    flipBackBtn.onclick = () => {
      ui.flipped = false;
      renderStudyView();
    };
  }

  appMain.querySelectorAll('[data-open-syn]').forEach(btn => {
    btn.onclick = () => openSynonymDetailModal(btn.dataset.openSyn);
  });

  // Spelling handlers
  const spellInput = document.getElementById('spellInput');
  if (spellInput) {
    spellInput.oninput = () => {
      ui.spellInput = spellInput.value;
      if (ui.spellStatus) {
        ui.spellStatus = '';
        spellInput.classList.remove('correct', 'wrong');
      }
    };
    const checkSpell = () => {
      const ok = ui.spellInput.trim().toLowerCase() === w.w.trim().toLowerCase();
      ui.spellStatus = ok ? 'correct' : 'wrong';
      if (ok) audioEngine.play({ id: 'word', text: w.w, studioPath: w.ox });
      renderStudyView();
    };
    spellInput.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); checkSpell(); }
    };
    document.getElementById('spellCheckBtn').onclick = checkSpell;
    document.getElementById('spellHintBtn').onclick = () => {
      const len = Math.min(w.w.length, Math.max(2, ui.spellInput.length + 1));
      ui.spellInput = w.w.slice(0, len);
      renderStudyView();
      document.getElementById('spellInput')?.focus();
    };
  }

  // Judge & Navigation (mobile dock + desktop in-card & side arrows)
  document.getElementById('prevCardBtn').onclick = () => stepCard(-1);
  document.getElementById('nextCardBtn').onclick = () => stepCard(1);
  document.getElementById('forgetBtn').onclick = () => handleJudge('review');
  document.getElementById('knowBtn').onclick = () => handleJudge('mastered');

  const dPrev = document.getElementById('desktopPrevBtn');
  const dNext = document.getElementById('desktopNextBtn');
  const dForget = document.getElementById('desktopForgetBtn');
  const dKnow = document.getElementById('desktopKnowBtn');
  const sSearch = document.getElementById('studySearchBtn');
  if (dPrev) dPrev.onclick = () => stepCard(-1);
  if (dNext) dNext.onclick = () => stepCard(1);
  if (dForget) dForget.onclick = (e) => { e.stopPropagation(); handleJudge('review'); };
  if (dKnow) dKnow.onclick = (e) => { e.stopPropagation(); handleJudge('mastered'); };
  if (sSearch) sSearch.onclick = openSearchModal;

  appMain.querySelectorAll('[data-switch-ch]').forEach(btn => {
    btn.onclick = () => {
      const targetCi = Number(btn.dataset.switchCh);
      const words = CHAPTERS[targetCi].words;
      let startWi = words.findIndex((_, idx) => !state.mastered[cardKey(targetCi, idx)]);
      if (startWi < 0) startWi = 0;
      openChapterStudy(targetCi, startWi);
    };
  });

  // Touch swipe on card
  const cardEl = document.getElementById('vocabCard');
  let touchStartX = 0;
  let touchStartY = 0;
  cardEl.addEventListener('touchstart', (e) => {
    touchStartX = e.changedTouches[0].clientX;
    touchStartY = e.changedTouches[0].clientY;
  }, { passive: true });
  cardEl.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - touchStartX;
    const dy = e.changedTouches[0].clientY - touchStartY;
    if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      handleJudge(dx > 0 ? 'mastered' : 'review');
    }
  }, { passive: true });
}

function stepCard(delta) {
  const next = ui.studyIdx + delta;
  if (next < 0 || next >= ui.studyList.length) return;
  audioEngine.stop();
  ui.studyIdx = next;
  ui.flipped = false;
  ui.spellInput = '';
  ui.spellStatus = '';
  const item = ui.studyList[ui.studyIdx];
  if (ui.studyMode === 'chapter') {
    state.lastPos = { ci: item.ci, wi: item.wi };
    saveState(state);
  }
  renderStudyView();
  maybeAutoPlayCurrent();
}

function handleJudge(status) {
  const item = ui.studyList[ui.studyIdx];
  if (!item) return;
  const prevDaily = state.daily.count;
  markWord(state, item.ci, item.wi, status);

  const cardEl = document.getElementById('vocabCard');
  if (cardEl) {
    cardEl.classList.add(status === 'mastered' ? 'swipe-right' : 'swipe-left');
  }

  if (prevDaily < state.daily.goal && state.daily.count >= state.daily.goal) {
    showToast(`今日 ${state.daily.goal} 词目标达成！可去「我的」生成打卡海报`);
  }

  setTimeout(() => {
    if (ui.studyIdx < ui.studyList.length - 1) {
      stepCard(1);
    } else {
      showToast(ui.studyMode === 'review' ? '本轮待复习词汇已全部过完！' : '本章词汇已全部学完！');
      openPosterModal();
    }
  }, 170);
}

// ---------- 3. PARAPHRASE STUDIO VIEW ----------
function renderParaphraseView() {
  const groups = SYNONYMS.groups;
  const doneCount = Object.keys(state.paraphrase.done).length;
  const wrongIds = Object.keys(state.paraphrase.wrong);
  const q = ui.paraSearch.trim().toLowerCase();

  const filtered = groups.filter(g => {
    if (ui.paraDomain !== 'all') {
      const hasDom = g.terms.some(t => t.domain === ui.paraDomain);
      if (!hasDom) return false;
    }
    if (q) {
      const hay = `${g.title} ${g.task} ${g.terms.map(t => `${t.word} ${t.senseMatch}`).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  appMain.innerHTML = `
    <section class="para-hero">
      <div class="para-kicker">PARAPHRASE STUDIO · 雅思提分核心</div>
      <h1 class="focus-title" style="margin-top:4px;">219 组高频同义替换</h1>
      <p class="focus-meta" style="margin-bottom:0;">区分语域、力度与搭配边界，听读改述不踩坑，写作替换更地道。</p>
      <div class="para-metrics">
        <div class="metric-box"><div class="metric-val">${groups.length}</div><div class="metric-lbl">总词群</div></div>
        <div class="metric-box"><div class="metric-val">${doneCount}</div><div class="metric-lbl">已练习</div></div>
        <div class="metric-box"><div class="metric-val">${wrongIds.length}</div><div class="metric-lbl">待巩固</div></div>
      </div>
      <div class="focus-actions">
        <button class="btn-primary" id="startParaQuizBtn">开始 10 题语境练 →</button>
        <button class="btn-secondary ${wrongIds.length ? 'has-badge' : ''}" id="startWrongQuizBtn" ${wrongIds.length ? '' : 'disabled style="opacity:.45"'}>
          错题巩固 (${wrongIds.length})
        </button>
      </div>
    </section>

    <section>
      <div class="para-toolbar">
        <input class="search-input" id="paraSearchInput" type="search" placeholder="搜单词、搭配或中文主题…" value="${esc(ui.paraSearch)}" />
        <select class="select-pill" id="paraDomainSelect">
          <option value="all">全部话题 (${groups.length})</option>
          ${Object.entries(SYNONYMS.domains).map(([k, v]) =>
            `<option value="${esc(k)}" ${ui.paraDomain === k ? 'selected' : ''}>${esc(v)}</option>`
          ).join('')}
        </select>
      </div>

      <div class="para-grid">
        ${filtered.slice(0, 80).map(g => `
          <button class="para-card" data-open-syn="${esc(g.id)}">
            <span class="para-task-tag">${esc(g.task)}${state.paraphrase.done[g.id] ? ' · 已练' : ''}</span>
            <h3 class="para-card-title">${esc(g.title)}</h3>
            <div class="term-chips">
              ${g.terms.map(t => `<span class="term-chip">${esc(t.word)}</span>`).join('')}
            </div>
          </button>
        `).join('')}
      </div>
      ${filtered.length > 80 ? `<p style="text-align:center;color:var(--ink-muted);font-size:12.5px;margin-top:16px;">已显示前 80 组，请用上方搜索或话题筛选精确定位</p>` : ''}
    </section>
  `;

  document.getElementById('startParaQuizBtn').onclick = () => startParaphraseQuiz(false);
  document.getElementById('startWrongQuizBtn').onclick = () => startParaphraseQuiz(true);

  const searchInput = document.getElementById('paraSearchInput');
  searchInput.oninput = () => {
    ui.paraSearch = searchInput.value;
    renderParaphraseView();
    const el = document.getElementById('paraSearchInput');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  };

  document.getElementById('paraDomainSelect').onchange = (e) => {
    ui.paraDomain = e.target.value;
    renderParaphraseView();
  };

  appMain.querySelectorAll('[data-open-syn]').forEach(btn => {
    btn.onclick = () => openSynonymDetailModal(btn.dataset.openSyn);
  });
}

function startParaphraseQuiz(onlyWrong) {
  let pool = onlyWrong
    ? SYNONYMS.groups.filter(g => state.paraphrase.wrong[g.id])
    : SYNONYMS.groups.filter(g => !state.paraphrase.done[g.id]);
  if (!pool.length) pool = [...SYNONYMS.groups];

  const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 10);
  ui.quizItems = shuffled;
  ui.quizIdx = 0;
  ui.quizPicked = null;
  ui.quizCorrectCount = 0;
  ui.view = 'quiz';
  render();
}

function renderQuizView() {
  const g = ui.quizItems[ui.quizIdx];
  if (!g) {
    setTab('paraphrase');
    return;
  }
  const q = g.quiz;
  const answered = ui.quizPicked !== null;
  const letters = ['A', 'B', 'C', 'D'];

  appMain.innerHTML = `
    <div class="quiz-card">
      <div class="study-header" style="padding-top:0;">
        <button class="icon-btn" id="quizExitBtn">← 退出练习</button>
        <span style="font-size:13px;font-weight:600;color:var(--ink-secondary);">${ui.quizIdx + 1} / ${ui.quizItems.length} · 正确 ${ui.quizCorrectCount}</span>
      </div>

      <div class="study-progress-line">
        <div class="study-progress-line-fill" style="width:${Math.round(((ui.quizIdx + 1) / ui.quizItems.length) * 100)}%"></div>
      </div>

      <span class="para-task-tag">${esc(g.task)} · ${esc(g.title.split('：')[0])}</span>

      <div class="quiz-scene">
        <p class="quiz-scene-text">${applyUnderlines(q.scene, q.underlines?.scene)}</p>
        <button class="audio-pill ${ui.playingAudioId === 'quiz-scene' ? 'playing' : ''}" id="playQuizSceneBtn" data-audio-id="quiz-scene" style="height:32px;padding:0 12px;font-size:12px;">
          <span class="wave-bars"><span></span><span></span><span></span></span>
          <span>听原句</span>
        </button>
      </div>

      <div style="font-size:15px;font-weight:600;margin-bottom:4px;">${esc(q.prompt)}</div>
      <div style="font-size:12.5px;color:var(--ink-muted);">${esc(q.promptEn || '')}</div>

      <div class="quiz-options">
        ${q.options.map((opt, idx) => {
          let cls = '';
          if (answered) {
            if (idx === q.answer) cls = 'correct';
            else if (idx === ui.quizPicked) cls = 'wrong';
          }
          return `
            <button class="quiz-opt ${cls}" data-pick-opt="${idx}" ${answered ? 'disabled' : ''}>
              <strong style="color:var(--ink-muted);font-family:var(--font-sans);">${letters[idx]}.</strong>
              <span>${applyUnderlines(opt, q.underlines?.options?.[idx])}</span>
            </button>
          `;
        }).join('')}
      </div>

      ${answered ? `
        <div class="quiz-explain">
          <div style="font-weight:600;color:var(--ink-primary);margin-bottom:4px;">
            ${ui.quizPicked === q.answer ? '✓ 回答准确' : '✕ 注意语境差异'}
          </div>
          <div>${esc(q.explanationZh || q.why || '')}</div>
          ${q.meaningZh ? `<div style="margin-top:6px;color:var(--ink-muted);">句意：${esc(q.meaningZh)}</div>` : ''}
        </div>
        <div class="focus-actions" style="margin-top:16px;justify-content:space-between;">
          <button class="btn-secondary" id="quizDetailBtn">查看本组辨析</button>
          <button class="btn-primary" id="quizNextBtn">
            ${ui.quizIdx < ui.quizItems.length - 1 ? '下一题 →' : '完成练习'}
          </button>
        </div>
      ` : ''}
    </div>
  `;

  document.getElementById('quizExitBtn').onclick = () => setTab('paraphrase');
  document.getElementById('playQuizSceneBtn').onclick = () => {
    audioEngine.play({ id: 'quiz-scene', text: q.scene });
  };

  appMain.querySelectorAll('[data-pick-opt]').forEach(btn => {
    btn.onclick = () => {
      const idx = Number(btn.dataset.pickOpt);
      ui.quizPicked = idx;
      state.paraphrase.done[g.id] = true;
      if (idx === q.answer) {
        ui.quizCorrectCount++;
        delete state.paraphrase.wrong[g.id];
      } else {
        state.paraphrase.wrong[g.id] = true;
      }
      saveState(state);
      renderQuizView();
    };
  });

  const detailBtn = document.getElementById('quizDetailBtn');
  if (detailBtn) detailBtn.onclick = () => openSynonymDetailModal(g.id);

  const nextBtn = document.getElementById('quizNextBtn');
  if (nextBtn) {
    nextBtn.onclick = () => {
      if (ui.quizIdx < ui.quizItems.length - 1) {
        ui.quizIdx++;
        ui.quizPicked = null;
        renderQuizView();
      } else {
        showToast(`本轮完成！答对 ${ui.quizCorrectCount} / ${ui.quizItems.length} 题`);
        setTab('paraphrase');
      }
    };
  }
}

// ---------- 4. PROFILE & SETTINGS VIEW ----------
function renderProfileView() {
  const totalMastered = getTotalMastered();
  const reviewCount = getReviewList().length;
  const overallPct = TOTAL_WORDS ? ((totalMastered / TOTAL_WORDS) * 100).toFixed(1) : '0.0';

  appMain.innerHTML = `
    <div class="profile-grid">
      <section class="panel-card">
        <h2 class="panel-title">学习总览</h2>
        <div class="para-metrics" style="margin-top:8px;">
          <div class="metric-box"><div class="metric-val">${totalMastered}</div><div class="metric-lbl">已掌握 (${overallPct}%)</div></div>
          <div class="metric-box"><div class="metric-val">${reviewCount}</div><div class="metric-lbl">待复习</div></div>
          <div class="metric-box"><div class="metric-val">${state.streak.days}</div><div class="metric-lbl">连续天数</div></div>
        </div>
        <div class="focus-actions">
          <button class="btn-primary" id="genPosterBtn">生成水彩打卡图</button>
          <button class="btn-secondary" id="profileReviewBtn">去复习 (${reviewCount})</button>
        </div>
      </section>

      <section class="panel-card">
        <h2 class="panel-title">学习与音频设置</h2>
        <div class="setting-row">
          <div>
            <div class="setting-name">发音口音</div>
            <div class="setting-desc">支持英/美双音，Windows 与手机全兼容</div>
          </div>
          <div class="seg-control">
            <button class="seg-btn ${state.settings.accent === 'UK' ? 'active' : ''}" data-accent="UK">英音 UK</button>
            <button class="seg-btn ${state.settings.accent === 'US' ? 'active' : ''}" data-accent="US">美音 US</button>
          </div>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-name">每日学习目标</div>
            <div class="setting-desc">每天新掌握词数</div>
          </div>
          <input class="goal-input" id="goalInput" type="number" min="5" max="300" value="${state.daily.goal}" />
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-name">切卡自动朗读</div>
            <div class="setting-desc">进入新词卡时自动播放读音</div>
          </div>
          <button class="toggle-switch ${state.settings.autoPlay ? 'on' : ''}" id="toggleAutoPlay" aria-label="切卡自动朗读"></button>
        </div>

        <div class="setting-row">
          <div>
            <div class="setting-name">默认盲测模式</div>
            <div class="setting-desc">词卡正面隐藏水彩图，翻面再揭晓</div>
          </div>
          <button class="toggle-switch ${state.settings.blindMode ? 'on' : ''}" id="toggleBlindDefault" aria-label="默认盲测模式"></button>
        </div>
      </section>

      <section class="panel-card">
        <h2 class="panel-title">学习数据备份</h2>
        <p class="setting-desc" style="margin:0 0 14px;">进度自动保存在当前浏览器；换手机或电脑时可一键导出/导入 JSON 同步。</p>
        <div class="focus-actions">
          <button class="btn-secondary" id="exportDataBtn">导出进度 JSON</button>
          <label class="btn-secondary" style="cursor:pointer;">
            导入进度
            <input type="file" id="importDataInput" accept=".json" style="display:none;" />
          </label>
          <button class="btn-secondary" id="resetDataBtn" style="color:var(--accent-terra);">清空进度</button>
        </div>
      </section>
    </div>
  `;

  document.getElementById('genPosterBtn').onclick = openPosterModal;
  document.getElementById('profileReviewBtn').onclick = openReviewStudy;

  appMain.querySelectorAll('[data-accent]').forEach(btn => {
    btn.onclick = () => {
      state.settings.accent = btn.dataset.accent;
      audioEngine.setAccent(state.settings.accent);
      saveState(state);
      showToast(`已切换为${state.settings.accent === 'UK' ? '英式' : '美式'}发音`);
      renderProfileView();
    };
  });

  document.getElementById('goalInput').onchange = (e) => {
    const v = Math.max(5, Math.min(300, Number(e.target.value) || 40));
    state.daily.goal = v;
    saveState(state);
    showToast(`每日目标已更新为 ${v} 词`);
  };

  document.getElementById('toggleAutoPlay').onclick = () => {
    state.settings.autoPlay = !state.settings.autoPlay;
    saveState(state);
    renderProfileView();
  };

  document.getElementById('toggleBlindDefault').onclick = () => {
    state.settings.blindMode = !state.settings.blindMode;
    saveState(state);
    renderProfileView();
  };

  document.getElementById('exportDataBtn').onclick = () => {
    exportStateJSON(state);
    showToast('已导出备份文件');
  };

  document.getElementById('importDataInput').onchange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state = await importStateJSON(file);
      audioEngine.setAccent(state.settings.accent);
      showToast('学习进度导入成功');
      renderProfileView();
    } catch (_) {
      showToast('导入失败：文件格式不正确');
    }
  };

  document.getElementById('resetDataBtn').onclick = () => {
    if (!confirm('确定要清空所有本地学习记录吗？建议先导出备份。')) return;
    localStorage.removeItem('ielts_studio_v3_state');
    state = loadState();
    showToast('已重置学习记录');
    renderProfileView();
  };
}

// ---------- MODALS ----------
function closeModal() {
  modalRoot.innerHTML = '';
}

function showModal(title, bodyHtml, onMount) {
  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modalBackdrop">
      <div class="modal-sheet" role="dialog" aria-modal="true">
        <div class="modal-header">
          <h3 class="modal-title">${esc(title)}</h3>
          <button class="icon-btn" id="modalCloseBtn" aria-label="关闭">✕</button>
        </div>
        <div class="modal-body">${bodyHtml}</div>
      </div>
    </div>
  `;
  document.getElementById('modalCloseBtn').onclick = closeModal;
  document.getElementById('modalBackdrop').onclick = (e) => {
    if (e.target.id === 'modalBackdrop') closeModal();
  };
  if (onMount) onMount(modalRoot);
}

// Global Search Modal
function openSearchModal() {
  showModal('全局查词（3661 词）', `
    <input class="search-input" id="globalSearchInput" type="search" style="width:100%;margin-bottom:12px;" placeholder="输入英文单词或中文释义…" autofocus />
    <div id="globalSearchResults"></div>
  `, () => {
    const input = document.getElementById('globalSearchInput');
    const resultsEl = document.getElementById('globalSearchResults');
    const runSearch = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        resultsEl.innerHTML = `<p style="color:var(--ink-muted);font-size:13px;text-align:center;padding:24px 0;">输入词头、子串或中文，快速直达水彩词卡</p>`;
        return;
      }
      const hits = [];
      for (let ci = 0; ci < CHAPTERS.length && hits.length < 40; ci++) {
        const ch = CHAPTERS[ci];
        for (let wi = 0; wi < ch.words.length && hits.length < 40; wi++) {
          const w = ch.words[wi];
          if (w.w.toLowerCase().includes(q) || w.d.toLowerCase().includes(q)) {
            hits.push({ ci, wi, chName: ch.name, w });
          }
        }
      }
      if (!hits.length) {
        resultsEl.innerHTML = `<p style="color:var(--ink-muted);font-size:13px;text-align:center;padding:24px 0;">没有找到匹配的词条</p>`;
        return;
      }
      resultsEl.innerHTML = hits.map(h => `
        <button class="list-row" data-jump-ci="${h.ci}" data-jump-wi="${h.wi}">
          <div style="min-width:0;">
            <div class="list-word">${esc(h.w.w)}</div>
            <div class="list-def">${esc(h.w.d)}</div>
          </div>
          <span class="ch-badge idle">Ch${pad2(h.ci + 1)} · ${esc(h.chName)}</span>
        </button>
      `).join('');
      resultsEl.querySelectorAll('[data-jump-ci]').forEach(btn => {
        btn.onclick = () => openChapterStudy(Number(btn.dataset.jumpCi), Number(btn.dataset.jumpWi));
      });
    };
    input.oninput = runSearch;
    runSearch();
    setTimeout(() => input.focus(), 50);
  });
}

// Chapter Word-List Drawer
function openWordListModal() {
  let filter = 'all';
  const renderList = () => {
    const items = ui.studyList
      .map((item, idx) => ({ ...item, idx, w: CHAPTERS[item.ci].words[item.wi] }))
      .filter(it => {
        const k = cardKey(it.ci, it.wi);
        if (filter === 'mastered') return Boolean(state.mastered[k]);
        if (filter === 'review') return Boolean(state.review[k]);
        return true;
      });

    const container = document.getElementById('wordListBody');
    if (!container) return;
    container.innerHTML = items.length ? items.map(it => {
      const k = cardKey(it.ci, it.wi);
      const tag = state.mastered[k] ? '<span class="ch-badge active">已掌握</span>'
        : state.review[k] ? '<span class="ch-badge" style="background:var(--bg-tint-terra);color:var(--accent-terra);">待复习</span>'
        : '';
      return `
        <button class="list-row ${it.idx === ui.studyIdx ? 'current' : ''}" data-pick-idx="${it.idx}">
          <div style="min-width:0;">
            <div class="list-word">${esc(it.w.w)}</div>
            <div class="list-def">${esc(it.w.d)}</div>
          </div>
          ${tag}
        </button>
      `;
    }).join('') : `<p style="text-align:center;color:var(--ink-muted);padding:24px 0;">当前筛选下暂无词条</p>`;

    container.querySelectorAll('[data-pick-idx]').forEach(btn => {
      btn.onclick = () => {
        ui.studyIdx = Number(btn.dataset.pickIdx);
        ui.flipped = false;
        closeModal();
        renderStudyView();
      };
    });
  };

  showModal('当前词表', `
    <div class="filter-pills" style="margin-bottom:12px;">
      <button class="filter-pill active" data-wl-f="all">全部 (${ui.studyList.length})</button>
      <button class="filter-pill" data-wl-f="mastered">已掌握</button>
      <button class="filter-pill" data-wl-f="review">待复习</button>
    </div>
    <div id="wordListBody"></div>
  `, (root) => {
    root.querySelectorAll('[data-wl-f]').forEach(btn => {
      btn.onclick = () => {
        filter = btn.dataset.wlF;
        root.querySelectorAll('[data-wl-f]').forEach(b => b.classList.toggle('active', b === btn));
        renderList();
      };
    });
    renderList();
  });
}

// Synonym Detail Comparison Modal
function openSynonymDetailModal(groupId) {
  const g = SYN_BY_ID.get(groupId);
  if (!g) return;
  showModal(g.title, `
    <div style="margin-bottom:14px;">
      <span class="para-task-tag">${esc(g.task)}</span>
      <p style="font-size:13.5px;color:var(--ink-secondary);margin:6px 0 0;">${esc(g.boundary)}</p>
    </div>

    ${g.rewrite?.length >= 2 ? `
      <div class="root-box" style="margin-bottom:16px;">
        <div class="block-label">地道改述对照</div>
        <div style="font-family:var(--font-serif);font-size:14.5px;color:var(--ink-primary);">
          <div>原句：${esc(g.rewrite[0])}</div>
          <div style="color:var(--accent-sage);font-weight:600;">改述：${esc(g.rewrite[1])}</div>
        </div>
        ${g.rewrite[2] ? `<div style="font-size:12.5px;color:var(--ink-secondary);margin-top:4px;">${esc(g.rewrite[2])}</div>` : ''}
      </div>
    ` : ''}

    ${g.terms.map((t, i) => `
      <div class="term-detail-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
          <div>
            <span class="list-word" style="font-size:18px;">${esc(t.word)}</span>
            <span class="pos-tag" style="margin-left:6px;">${esc(t.pos)}</span>
            <span class="ch-badge idle" style="margin-left:6px;">${esc(t.register)}</span>
          </div>
          <button class="audio-pill" data-syn-audio="${esc(t.word)}" data-audio-id="syn-${i}" style="height:30px;padding:0 10px;font-size:12px;">
            <span class="wave-bars"><span></span><span></span><span></span></span>
            <span>朗读</span>
          </button>
        </div>
        <div style="font-size:13.5px;color:var(--ink-primary);margin-bottom:4px;"><strong>核心义：</strong>${esc(t.focus)}</div>
        ${t.pattern ? `<div style="font-family:var(--font-serif);font-size:13px;color:var(--accent-sage);margin-bottom:4px;">搭配：${esc(t.pattern)}</div>` : ''}
        ${t.limit ? `<div style="font-size:12.5px;color:var(--accent-terra);">注意：${esc(t.limit)}</div>` : ''}
        ${t.cards?.length ? `
          <div style="margin-top:8px;">
            <button class="syn-link-pill" data-jump-card="${t.cards[0].ci}-${t.cards[0].wi}">打开「${esc(t.word)}」水彩词卡 →</button>
          </div>
        ` : ''}
      </div>
    `).join('')}
  `, (root) => {
    root.querySelectorAll('[data-syn-audio]').forEach(btn => {
      btn.onclick = () => audioEngine.play({ id: btn.dataset.audioId, text: btn.dataset.synAudio });
    });
    root.querySelectorAll('[data-jump-card]').forEach(btn => {
      btn.onclick = () => {
        const [ci, wi] = btn.dataset.jumpCard.split('-').map(Number);
        openChapterStudy(ci, wi);
      };
    });
  });
}

// Watercolor Study Check-in Poster Modal (Xiaohongshu-ready PNG!)
function openPosterModal() {
  showModal('水彩学习打卡签', `
    <div style="text-align:center;">
      <canvas id="posterCanvas" width="750" height="1000" style="width:100%;max-width:340px;border-radius:16px;box-shadow:var(--shadow-card);"></canvas>
      <div class="focus-actions" style="justify-content:center;margin-top:16px;">
        <button class="btn-primary" id="downloadPosterBtn">保存打卡图 PNG</button>
        <button class="btn-secondary" id="closePosterBtn">继续学习</button>
      </div>
    </div>
  `, () => {
    const canvas = document.getElementById('posterCanvas');
    const ctx = canvas.getContext('2d');
    const W = 750, H = 1000;

    // Warm watercolor paper background
    ctx.fillStyle = '#F7F3EB';
    ctx.fillRect(0, 0, W, H);

    // Subtle botanical wash
    const grad = ctx.createRadialGradient(620, 140, 30, 620, 140, 360);
    grad.addColorStop(0, 'rgba(44, 94, 79, 0.14)');
    grad.addColorStop(1, 'rgba(44, 94, 79, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const grad2 = ctx.createRadialGradient(130, 860, 20, 130, 860, 320);
    grad2.addColorStop(0, 'rgba(184, 91, 58, 0.12)');
    grad2.addColorStop(1, 'rgba(184, 91, 58, 0)');
    ctx.fillStyle = grad2;
    ctx.fillRect(0, 0, W, H);

    // Inner editorial frame
    ctx.strokeStyle = 'rgba(30, 36, 33, 0.12)';
    ctx.lineWidth = 2;
    ctx.strokeRect(42, 42, W - 84, H - 84);

    // Header
    ctx.fillStyle = '#2C5E4F';
    ctx.font = '600 22px -apple-system, PingFang SC, sans-serif';
    ctx.fillText('IELTS VOCAB STUDIO · 水彩手账打卡', 80, 118);

    const today = new Date();
    const dateStr = `${today.getFullYear()}.${pad2(today.getMonth() + 1)}.${pad2(today.getDate())}`;
    ctx.fillStyle = '#8C948D';
    ctx.font = '500 22px Georgia, serif';
    ctx.fillText(dateStr, 80, 158);

    // Big Today Stat
    ctx.fillStyle = '#1E2421';
    ctx.font = '700 132px Georgia, serif';
    ctx.fillText(String(state.daily.count), 80, 340);

    ctx.fillStyle = '#5B635D';
    ctx.font = '500 30px -apple-system, PingFang SC, sans-serif';
    ctx.fillText('今日掌握核心词汇', 80, 396);

    // Divider
    ctx.strokeStyle = 'rgba(30, 36, 33, 0.12)';
    ctx.beginPath();
    ctx.moveTo(80, 460);
    ctx.lineTo(W - 80, 460);
    ctx.stroke();

    // 3 Stats Row
    const stats = [
      { v: `${getTotalMastered()}`, l: `全书已掌握 / ${TOTAL_WORDS}` },
      { v: `${Object.keys(state.paraphrase.done).length}`, l: '同义替换已练组' },
      { v: `${Math.max(1, state.streak.days)} 天`, l: '连续学习打卡' },
    ];
    stats.forEach((st, i) => {
      const y = 550 + i * 105;
      ctx.fillStyle = '#1E2421';
      ctx.font = '700 44px Georgia, serif';
      ctx.fillText(st.v, 80, y);
      ctx.fillStyle = '#5B635D';
      ctx.font = '500 24px -apple-system, PingFang SC, sans-serif';
      ctx.fillText(st.l, 270, y - 6);
    });

    // Footer quote
    ctx.fillStyle = '#2C5E4F';
    ctx.font = 'italic 26px Georgia, serif';
    ctx.fillText('“Every word is a small world painted in memory.”', 80, 880);
    ctx.fillStyle = '#8C948D';
    ctx.font = '500 20px -apple-system, PingFang SC, sans-serif';
    ctx.fillText('雅思词汇真经 · 水彩词卡手账', 80, 922);

    document.getElementById('downloadPosterBtn').onclick = () => {
      const a = document.createElement('a');
      a.download = `ielts-checkin-${dateStr}.png`;
      a.href = canvas.toDataURL('image/png');
      a.click();
      showToast('打卡图已保存');
    };
    document.getElementById('closePosterBtn').onclick = closeModal;
  });
}

// ---------- Global Event Wiring ----------
document.getElementById('brandHome').onclick = () => setTab('learn');
document.getElementById('openSearchBtn').onclick = openSearchModal;

document.querySelectorAll('.desktop-tab, .tab-item').forEach(btn => {
  btn.onclick = () => setTab(btn.dataset.tab);
});

window.addEventListener('keydown', (e) => {
  // Cmd/Ctrl + K global search
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openSearchModal();
    return;
  }
  if (e.key === 'Escape' && modalRoot.innerHTML) {
    closeModal();
    return;
  }
  if (ui.view !== 'study') return;
  if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;

  if (e.code === 'Space') {
    e.preventDefault();
    ui.flipped = !ui.flipped;
    renderStudyView();
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    handleJudge('review');
  } else if (e.key === 'ArrowRight') {
    e.preventDefault();
    handleJudge('mastered');
  } else if (e.key.toLowerCase() === 'a') {
    const item = ui.studyList[ui.studyIdx];
    if (item) {
      const w = CHAPTERS[item.ci].words[item.wi];
      audioEngine.play({ id: 'word', text: w.w, studioPath: w.ox });
    }
  }
});

// ---------- Bootstrap ----------
async function init() {
  try {
    const [chRes, synRes] = await Promise.all([
      fetch('./data/chapters.json'),
      fetch('./data/synonyms.json'),
    ]);
    CHAPTERS = await chRes.json();
    SYNONYMS = await synRes.json();
    TOTAL_WORDS = CHAPTERS.reduce((acc, c) => acc + c.words.length, 0);
    SYN_BY_ID = new Map(SYNONYMS.groups.map(g => [g.id, g]));
    render();
  } catch (err) {
    appMain.innerHTML = `
      <div class="loading-screen">
        <div>数据加载失败，请通过本地服务器打开页面。</div>
      </div>
    `;
  }
}

init();
