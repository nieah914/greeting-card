'use strict';

// 행사·대상·카드 ID 상수 및 길이 제한
const OCCASIONS = ['newyear', 'hello', 'xmas', 'birthday', 'seollal'];
const AUDIENCES = ['elder', 'child', 'friend', 'work', 'teacher'];
const CARD_ID_RE = /^(newyear|hello|xmas|birthday|seollal)-([1-9]|10)$/;
const MAX_MESSAGE_LEN = 200;
const MAX_NAME_LEN = 20;
const MAX_ENCODED_LEN = 2000;

// 줄바꿈(\n)을 제외한 제어문자 검사 정규식
const CONTROL_CHAR_RE = /[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

// 일반 객체 여부 확인
function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

// payload 객체를 UTF-8 기반 base64url 문자열로 인코딩
function encodeCardPayload(payload) {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// base64url 문자열을 검증 후 디코딩하여 객체로 복원
function decodeCardPayload(encoded) {
  if (
    typeof encoded !== 'string' ||
    encoded.length > MAX_ENCODED_LEN ||
    !/^[A-Za-z0-9_-]+$/.test(encoded)
  ) {
    return null;
  }

  let base64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4;
  if (pad === 1) {
    return null;
  }
  if (pad > 0) {
    base64 += '='.repeat(4 - pad);
  }

  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = JSON.parse(json);
    return isPlainObject(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

// 해시 문자열에서 '#c=' 뒤의 인코딩 값 추출
function extractPayloadFromHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#c=')) {
    return null;
  }
  const value = hash.slice(3);
  return value.length > 0 ? value : null;
}

// 디코딩된 payload 각 필드의 타입·허용값·길이·제어문자 검증
function validateCardPayload(p, cardIds) {
  if (!Array.isArray(cardIds)) {
    return { ok: false, reason: 'no_cards' };
  }
  if (!isPlainObject(p)) {
    return { ok: false, reason: 'bad_type' };
  }
  if (typeof p.o !== 'string' || !OCCASIONS.includes(p.o)) {
    return { ok: false, reason: 'bad_occasion' };
  }
  if (typeof p.a !== 'string' || !AUDIENCES.includes(p.a)) {
    return { ok: false, reason: 'bad_audience' };
  }
  if (
    typeof p.i !== 'string' ||
    !CARD_ID_RE.test(p.i) ||
    p.i.split('-')[0] !== p.o ||
    !cardIds.includes(p.i)
  ) {
    return { ok: false, reason: 'bad_card' };
  }
  if (
    typeof p.m !== 'string' ||
    Array.from(p.m).length > MAX_MESSAGE_LEN ||
    CONTROL_CHAR_RE.test(p.m)
  ) {
    return { ok: false, reason: 'bad_message' };
  }
  if (
    typeof p.f !== 'string' ||
    Array.from(p.f).length > MAX_NAME_LEN ||
    CONTROL_CHAR_RE.test(p.f)
  ) {
    return { ok: false, reason: 'bad_name' };
  }

  return {
    ok: true,
    value: { o: p.o, a: p.a, i: p.i, m: p.m, f: p.f }
  };
}

// 문자열에서 줄바꿈(\n)을 제외한 제어문자를 제거한다
function stripControlChars(s) {
  if (typeof s !== 'string') {
    return s;
  }
  return s.replace(/[\u0000-\u0009\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
}

// m, f 의 제어문자를 제거한 뒤 페이로드를 검증한다
function sanitizeAndValidate(p, cardIds) {
  if (!isPlainObject(p)) {
    return validateCardPayload(p, cardIds);
  }
  const sanitized = {
    o: p.o,
    a: p.a,
    i: p.i,
    m: stripControlChars(p.m),
    f: stripControlChars(p.f)
  };
  return validateCardPayload(sanitized, cardIds);
}

// 공유용 수신 URL 생성
function buildReceivedUrl(baseUrl, payload) {
  return baseUrl.replace(/\/+$/, '') + '/#c=' + encodeCardPayload(payload);
}

// 홈 URL 생성
function buildHomeUrl(baseUrl) {
  return baseUrl.replace(/\/+$/, '') + '/';
}

const exported = {
  OCCASIONS: OCCASIONS,
  AUDIENCES: AUDIENCES,
  CARD_ID_RE: CARD_ID_RE,
  encodeCardPayload: encodeCardPayload,
  decodeCardPayload: decodeCardPayload,
  extractPayloadFromHash: extractPayloadFromHash,
  validateCardPayload: validateCardPayload,
  stripControlChars: stripControlChars,
  sanitizeAndValidate: sanitizeAndValidate,
  buildReceivedUrl: buildReceivedUrl,
  buildHomeUrl: buildHomeUrl
};

// Node.js 또는 브라우저 전역으로 내보내기
if (typeof module !== 'undefined' && module.exports) {
  module.exports = exported;
} else if (typeof window !== 'undefined') {
  window.CardUrl = exported;
}
