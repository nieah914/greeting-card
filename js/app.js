'use strict';

// AI 문구 톤 순서 및 화면 표시용 라벨
const AI_TONES = ['warm', 'short', 'formal'];

const OCCASION_LABEL = {
  newyear: '근하신년 카드',
  hello: '새해 인사 카드',
  xmas: '크리스마스 카드',
  birthday: '생일 카드',
  seollal: '설날 카드'
};

const AUDIENCE_LABEL = {
  elder: '부모님·어르신',
  child: '자녀·손주',
  friend: '친구',
  work: '직장·거래처',
  teacher: '은사님'
};

// 앱 상태 및 로드된 카드·문구 데이터
let S = {
  occasion: null,
  audience: null,
  cardId: null,
  index: 0,
  message: '',
  sender: '',
  pool: [],
  shown: [],
  tone: 'warm',
  toneIdx: 0,
  stack: [],
  current: null
};

let DATA = null;
let toastTimer = null;

function $(id) {
  return document.getElementById(id);
}

// 짧은 안내 메시지 표시
function toast(msg) {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  if (toastTimer) {
    clearTimeout(toastTimer);
  }
  toastTimer = setTimeout(function () {
    el.hidden = true;
    toastTimer = null;
  }, 2600);
}

// 지정 화면만 보이게 전환
function showScreen(id) {
  const screens = document.querySelectorAll('section.screen');
  for (let i = 0; i < screens.length; i += 1) {
    screens[i].hidden = true;
  }
  const target = $('screen-' + id);
  if (target) {
    target.hidden = false;
  }
  const makeArea = $('make-area');
  if (makeArea) {
    makeArea.hidden = id === 'received';
  }
  window.scrollTo(0, 0);
}

// 이전 화면을 스택에 쌓고 이동
function navigate(id) {
  if (S.current !== null) {
    S.stack.push(S.current);
  }
  S.current = id;
  showScreen(id);
}

// 스택에서 이전 화면으로 복귀
function goBackScreen() {
  const prev = S.stack.length > 0 ? S.stack.pop() : 'home';
  S.current = prev;
  showScreen(prev);
}

// 카드·문구 JSON 불러오기
async function loadData() {
  try {
    const responses = await Promise.all([
      fetch('data/cards.json'),
      fetch('data/phrases.json')
    ]);
    if (!responses[0].ok || !responses[1].ok) {
      throw new Error('데이터 응답 오류');
    }
    const results = await Promise.all([
      responses[0].json(),
      responses[1].json()
    ]);
    const cardsJson = results[0];
    const phrasesJson = results[1];
    const cards = cardsJson && Array.isArray(cardsJson.cards) ? cardsJson.cards : [];
    const cardIds = [];
    for (let i = 0; i < cards.length; i += 1) {
      if (cards[i] && typeof cards[i].id === 'string') {
        cardIds.push(cards[i].id);
      }
    }
    DATA = {
      cards: cards,
      cardIds: cardIds,
      phrases: phrasesJson && typeof phrasesJson === 'object' ? phrasesJson : {}
    };
  } catch (err) {
    DATA = null;
    toast('카드 정보를 불러오지 못했어요');
  }
}

// 행사별 카드 목록 반환
function cardsForOccasion(occasion) {
  if (!DATA || !Array.isArray(DATA.cards)) return [];
  return DATA.cards.filter(function (card) {
    return card && card.occasion === occasion;
  });
}

// id로 카드 객체 찾기
function findCard(id) {
  if (!DATA || !Array.isArray(DATA.cards) || !id) return null;
  for (let i = 0; i < DATA.cards.length; i += 1) {
    if (DATA.cards[i] && DATA.cards[i].id === id) {
      return DATA.cards[i];
    }
  }
  return null;
}

function imageUrl(id) {
  return 'assets/cards/' + id + '.jpg';
}

// 카드 프레임·이미지 채우기
function fillFrame(frameEl, imgEl, occasion, cardId) {
  const safeOcc = occasion && Object.prototype.hasOwnProperty.call(OCCASION_LABEL, occasion)
    ? occasion
    : '';
  if (frameEl) {
    frameEl.className = safeOcc ? 'card-frame occ-' + safeOcc : 'card-frame';
  }
  const card = cardId ? findCard(cardId) : null;
  if (!imgEl) return;
  imgEl.alt = card && typeof card.label === 'string' ? card.label : '';
  if (!cardId) {
    imgEl.onload = null;
    imgEl.onerror = null;
    imgEl.hidden = true;
    imgEl.removeAttribute('src');
    return;
  }
  const nextSrc = imageUrl(cardId);
  imgEl.onload = function () {
    imgEl.hidden = false;
  };
  imgEl.onerror = function () {
    imgEl.hidden = true;
  };
  imgEl.hidden = true;
  imgEl.src = nextSrc;
  if (imgEl.complete && imgEl.naturalWidth > 0) {
    imgEl.hidden = false;
  }
}

// URL 해시에서 받은 카드 복원 및 표시
function parseHashPayload() {
  if (!window.CardUrl) return null;
  const raw = window.CardUrl.extractPayloadFromHash(location.hash);
  if (!raw) return null;
  const decoded = window.CardUrl.decodeCardPayload(raw);
  if (!decoded) return null;

  const cardIds = DATA ? DATA.cardIds : undefined;
  const result = window.CardUrl.validateCardPayload(decoded, cardIds);
  if (!result || !result.ok) return null;

  return result.value || decoded;
}

function renderReceived(payload) {
  fillFrame($('received-frame'), $('received-img'), payload.o, payload.i);

  const msgEl = $('received-message');
  if (msgEl) {
    msgEl.textContent = payload.m || '';
  }
  const senderEl = $('received-sender');
  if (senderEl) {
    senderEl.textContent = payload.f ? '보낸 사람: ' + payload.f : '';
  }
}

function openFromHash() {
  const p = parseHashPayload();
  if (!p) return false;
  renderReceived(p);
  navigate('received');
  return true;
}

function onHashChange() {
  const p = parseHashPayload();
  if (!p) return;
  renderReceived(p);
  if (S.current !== 'received') {
    navigate('received');
  }
}
// 갤러리 화면 카드 및 순번 표시
function renderGallery() {
  const cards = cardsForOccasion(S.occasion);
  const countEl = $('gallery-count');
  const chooseBtn = $('gallery-choose');

  if (cards.length === 0) {
    S.index = 0;
    fillFrame($('gallery-frame'), $('gallery-img'), S.occasion, null);
    if (countEl) countEl.textContent = '0 / 0';
    if (chooseBtn) chooseBtn.disabled = true;
    return;
  }

  S.index = ((S.index % cards.length) + cards.length) % cards.length;
  const card = cards[S.index];
  fillFrame($('gallery-frame'), $('gallery-img'), S.occasion, card.id);
  if (countEl) countEl.textContent = (S.index + 1) + ' / ' + cards.length;
  if (chooseBtn) chooseBtn.disabled = false;
}

// 문구 입력 글자 수 갱신
function updateMessageCount(len) {
  const countEl = $('message-count');
  if (countEl) {
    countEl.textContent = len + ' / 200자';
  }
}

// 배열 무작위 섞기 (원본 보존)
function shuffleList(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

// 로컬 후보 풀에서 3개 고르기 (보여 주지 않은 문구 우선)
function pickLocalPhrases() {
  if (!Array.isArray(S.pool) || S.pool.length === 0) return [];
  const unseen = [];
  const rest = [];
  for (let i = 0; i < S.pool.length; i += 1) {
    const item = S.pool[i];
    if (S.shown.indexOf(item) === -1) {
      unseen.push(item);
    } else {
      rest.push(item);
    }
  }
  const combined = shuffleList(unseen).concat(shuffleList(rest));
  return combined.slice(0, 3);
}

// 문구 후보 초기화
function setupPhrases() {
  const byOcc = DATA && DATA.phrases && S.occasion ? DATA.phrases[S.occasion] : null;
  const rawPool = byOcc && S.audience && Array.isArray(byOcc[S.audience]) ? byOcc[S.audience] : [];
  S.pool = rawPool.slice();
  S.shown = S.pool.slice(0, 3);
  S.tone = 'warm';
  S.toneIdx = 0;
  renderPhrases();
}

// 추천 문구 버튼 목록 그리기
function renderPhrases() {
  const listEl = $('phrase-list');
  const statusEl = $('phrase-status');
  const msgInput = $('message-input');
  if (!listEl) return;

  listEl.textContent = '';

  if (!Array.isArray(S.shown) || S.shown.length === 0) {
    if (statusEl) statusEl.textContent = '직접 문구를 적어 주세요';
    return;
  }

  if (statusEl) statusEl.textContent = '';

  for (let i = 0; i < S.shown.length; i += 1) {
    const text = S.shown[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-phrase';
    if (msgInput && msgInput.value === text) {
      btn.classList.add('is-selected');
    }
    btn.textContent = text;
    btn.addEventListener('click', function () {
      const buttons = listEl.querySelectorAll('.btn-phrase');
      for (let j = 0; j < buttons.length; j += 1) {
        buttons[j].classList.remove('is-selected');
      }
      btn.classList.add('is-selected');
      const nextMsg = text.slice(0, 200);
      S.message = nextMsg;
      if (msgInput) {
        msgInput.value = nextMsg;
      }
      updateMessageCount(nextMsg.length);
    });
    listEl.appendChild(btn);
  }
}

// 다른 문구 더 보기 (AI 호출 또는 로컬 대체)
async function moreAi() {
  const moreBtn = $('phrase-more');
  const statusEl = $('phrase-status');
  if (moreBtn && moreBtn.disabled) return;

  const cfg = window.APP_CONFIG || {};
  const aiUrl = typeof cfg.AI_URL === 'string' ? cfg.AI_URL.trim() : '';

  if (!aiUrl) {
    S.shown = pickLocalPhrases();
    renderPhrases();
    return;
  }

  if (moreBtn) moreBtn.disabled = true;
  if (statusEl) statusEl.textContent = '문구를 찾고 있어요…';

  const timeoutMs = typeof cfg.AI_TIMEOUT_MS === 'number' && cfg.AI_TIMEOUT_MS > 0
    ? cfg.AI_TIMEOUT_MS
    : 8000;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(function () {
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const res = await fetch(aiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        occasion: S.occasion,
        audience: S.audience,
        tone: S.tone
      }),
      signal: controller ? controller.signal : undefined
    });
    if (!res.ok) {
      throw new Error('AI 응답 실패');
    }
    const json = await res.json();
    if (!json || !Array.isArray(json.phrases)) {
      throw new Error('AI 응답 형식 오류');
    }
    const valid = [];
    for (let i = 0; i < json.phrases.length; i += 1) {
      if (typeof json.phrases[i] !== 'string') continue;
      const trimmed = json.phrases[i].trim();
      if (trimmed && trimmed.length <= 200) {
        valid.push(trimmed);
        if (valid.length >= 3) break;
      }
    }
    if (valid.length === 0) {
      throw new Error('유효한 문구 없음');
    }
    S.shown = valid;
  } catch (err) {
    S.shown = pickLocalPhrases();
  } finally {
    if (timer) clearTimeout(timer);
    if (moreBtn) moreBtn.disabled = false;
    if (statusEl) statusEl.textContent = '';
    S.toneIdx = (S.toneIdx + 1) % AI_TONES.length;
    S.tone = AI_TONES[S.toneIdx];
    renderPhrases();
  }
}

// 공유 오류 안내 문구를 표시한다.
function showShareError(msg) {
  const el = $('share-error');
  if (!el) {
    return;
  }
  el.textContent = msg;
  el.hidden = false;
}

// 공유 오류 안내 문구를 숨기고 내용을 비운다.
function hideShareError() {
  const el = $('share-error');
  if (!el) {
    return;
  }
  el.hidden = true;
  el.textContent = '';
}

// 공유 가능한 입력인지 검사하고 정리된 페이로드 또는 null을 돌려준다.
function checkShareable() {
  const checked = window.CardUrl.sanitizeAndValidate(buildPayload(), DATA ? DATA.cardIds : undefined);
  if (!checked.ok) {
    showShareError('공유할 수 없어요. 문구와 보낸 사람 이름을 다시 확인해 주세요. 링크를 만들지 않았어요.');
    return null;
  }
  S.message = checked.value.m;
  S.sender = checked.value.f;
  hideShareError();
  return checked.value;
}

// 미리보기 화면 채우기
function renderPreview() {
  S.message = window.CardUrl.stripControlChars(S.message);
  S.sender = window.CardUrl.stripControlChars(S.sender);
  hideShareError();

  fillFrame($('preview-frame'), $('preview-img'), S.occasion, S.cardId);

  const msgEl = $('preview-message');
  if (msgEl) {
    msgEl.textContent = S.message;
  }
  const senderEl = $('preview-sender');
  if (senderEl) {
    senderEl.textContent = S.sender ? '보낸 사람: ' + S.sender : '';
  }

  const cfg = window.APP_CONFIG || {};
  const kakaoKey = typeof cfg.KAKAO_JS_KEY === 'string' ? cfg.KAKAO_JS_KEY.trim() : '';
  const kakaoBtn = $('btn-kakao');
  if (kakaoBtn) {
    kakaoBtn.hidden = !kakaoKey;
  }

  const nativeBtn = $('btn-native-share');
  if (nativeBtn) {
    nativeBtn.hidden = typeof navigator.share !== 'function';
  }

  const statusEl = $('preview-status');
  if (statusEl) {
    statusEl.textContent = '';
  }
}

// 공유용 카드 데이터 생성
function buildPayload() {
  return {
    o: S.occasion,
    a: S.audience,
    i: S.cardId,
    m: S.message,
    f: S.sender
  };
}

// 받는 사람용 URL 생성
function shareUrl() {
  const checked = checkShareable();
  if (checked === null) {
    return null;
  }
  const siteUrl = window.APP_CONFIG && window.APP_CONFIG.SITE_URL ? window.APP_CONFIG.SITE_URL : '';
  return window.CardUrl.buildReceivedUrl(siteUrl, checked);
}

// 카카오톡으로 카드 공유
function kakaoShare() {
  const cfg = window.APP_CONFIG || {};
  const kakaoKey = typeof cfg.KAKAO_JS_KEY === 'string' ? cfg.KAKAO_JS_KEY.trim() : '';
  if (!kakaoKey) {
    toast('카카오 공유 설정이 없어요');
    return;
  }
  if (!window.Kakao) {
    toast('카카오 공유를 준비하지 못했어요');
    return;
  }

  const url = shareUrl();
  if (!url) return;

  try {
    if (!window.Kakao.isInitialized()) {
      window.Kakao.init(kakaoKey);
    }
    const siteUrl = typeof cfg.SITE_URL === 'string' ? cfg.SITE_URL.replace(/\/+$/, '') : '';
    const home = window.CardUrl.buildHomeUrl(cfg.SITE_URL || '');
    const firstLine = (S.message || '').split(/\r?\n/)[0].trim().slice(0, 50);
    const title = firstLine || '마음 카드';
    const description = S.sender ? '보낸 사람: ' + S.sender : '감사 인사를 전합니다';
    const imgUrl = siteUrl + '/assets/cards/' + S.cardId + '.jpg';

    window.Kakao.Share.sendDefault({
      objectType: 'feed',
      content: {
        title: title,
        description: description,
        imageUrl: imgUrl,
        link: {
          mobileWebUrl: url,
          webUrl: url
        }
      },
      buttons: [
        {
          title: '카드 열어보기',
          link: {
            mobileWebUrl: url,
            webUrl: url
          }
        },
        {
          title: '나도 감사 인사 보내기',
          link: {
            mobileWebUrl: home,
            webUrl: home
          }
        }
      ]
    });
  } catch (err) {
    toast('카카오 공유에 실패했어요');
  }
}

// 카드 링크 클립보드 복사
async function copyLink() {
  const url = shareUrl();
  if (!url) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(url);
      toast('링크를 복사했어요');
      return;
    }
  } catch (err) {
    // 클립보드 API 실패 시 임시 입력창으로 복사
  }

  const ta = document.createElement('textarea');
  ta.value = url;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (err) {
    copied = false;
  }
  document.body.removeChild(ta);

  if (copied) {
    toast('링크를 복사했어요');
  } else {
    toast('링크를 복사하지 못했어요');
  }
}

// 기기 기본 공유 실행
async function nativeShare() {
  if (typeof navigator.share !== 'function') return;
  const url = shareUrl();
  if (!url) return;
  try {
    await navigator.share({
      title: '마음 카드',
      text: S.message,
      url: url
    });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    toast('공유하지 못했어요');
  }
}

// 상태 및 입력값 초기화
function resetState() {
  S.occasion = null;
  S.audience = null;
  S.cardId = null;
  S.index = 0;
  S.message = '';
  S.sender = '';
  S.pool = [];
  S.shown = [];
  S.tone = 'warm';
  S.toneIdx = 0;
  S.stack = [];
  S.current = null;

  const msgEl = $('message-input');
  if (msgEl) msgEl.value = '';
  const senderEl = $('sender-input');
  if (senderEl) senderEl.value = '';
  updateMessageCount(0);
}

// 클릭 액션 위임 처리
function handleAction(action, el) {
  switch (action) {
    case 'pick-occasion': {
      const occ = el.getAttribute('data-occasion');
      if (!occ) return;
      S.occasion = occ;
      S.audience = null;
      S.cardId = null;
      navigate('audience');
      break;
    }
    case 'pick-audience': {
      const aud = el.getAttribute('data-audience');
      if (!aud) return;
      S.audience = aud;
      S.index = 0;
      renderGallery();
      navigate('gallery');
      break;
    }
    case 'gallery-prev': {
      S.index -= 1;
      renderGallery();
      break;
    }
    case 'gallery-next': {
      S.index += 1;
      renderGallery();
      break;
    }
    case 'choose-card': {
      const cards = cardsForOccasion(S.occasion);
      const currentCard = cards.length > 0 ? cards[S.index] : null;
      S.cardId = currentCard ? currentCard.id : null;
      setupPhrases();
      navigate('phrase');
      break;
    }
    case 'more-phrases': {
      moreAi();
      break;
    }
    case 'to-name': {
      const msgEl = $('message-input');
      const raw = msgEl ? msgEl.value : S.message;
      if (!raw || !raw.trim()) {
        toast('문구를 골라 주세요');
        return;
      }
      S.message = raw.slice(0, 200);
      navigate('name');
      break;
    }
    case 'to-preview': {
      const senderEl = $('sender-input');
      S.sender = senderEl ? senderEl.value.trim().slice(0, 20) : '';
      renderPreview();
      navigate('preview');
      break;
    }
    case 'kakao-share': {
      kakaoShare();
      break;
    }
    case 'copy-link': {
      copyLink();
      break;
    }
    case 'native-share': {
      nativeShare();
      break;
    }
    case 'back': {
      goBackScreen();
      break;
    }
    case 'go-home': {
      history.replaceState(null, '', location.pathname);
      resetState();
      navigate('home');
      break;
    }
    default:
      break;
  }
}

// 앱 초기화 및 이벤트 연결
async function init() {
  document.addEventListener('click', function (e) {
    const target = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (!target) return;
    handleAction(target.getAttribute('data-action'), target);
  });

  const msgInput = $('message-input');
  if (msgInput) {
    msgInput.addEventListener('input', function () {
      let val = msgInput.value;
      if (val.length > 200) {
        val = val.slice(0, 200);
        msgInput.value = val;
      }
      S.message = val;
      updateMessageCount(val.length);
    });
  }

  const senderInput = $('sender-input');
  if (senderInput) {
    senderInput.addEventListener('input', function () {
      if (senderInput.value.length > 20) {
        senderInput.value = senderInput.value.slice(0, 20);
      }
      S.sender = senderInput.value.trim().slice(0, 20);
    });
  }

  await loadData();
  if (!openFromHash()) {
    navigate('home');
  }
}

window.addEventListener('hashchange', onHashChange);
init();
