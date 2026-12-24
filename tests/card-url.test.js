'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  OCCASIONS,
  AUDIENCES,
  CARD_ID_RE,
  encodeCardPayload,
  decodeCardPayload,
  extractPayloadFromHash,
  validateCardPayload,
  buildReceivedUrl,
  buildHomeUrl,
} = require('../js/card-url.js');

const CARD_IDS = ['newyear-1', 'newyear-2', 'hello-1', 'xmas-3', 'birthday-5'];

function makePayload(overrides = {}) {
  return {
    o: 'newyear',
    a: 'elder',
    i: 'newyear-1',
    m: '새해 복 많이 받으세요.',
    f: '해인',
    ...overrides,
  };
}

test('1. 정상 payload 검증 통과', () => {
  const payload = makePayload();
  const result = validateCardPayload(payload, CARD_IDS);

  assert.equal(result.ok, true);
  assert.deepStrictEqual(result.value, payload);
});

test('2. 줄바꿈이 든 문구는 허용', () => {
  const payload = makePayload({ m: '첫 줄\n둘째 줄' });
  const result = validateCardPayload(payload, CARD_IDS);

  assert.equal(result.ok, true);
  assert.deepStrictEqual(result.value, payload);
});

test('3. 행사 값 실패', () => {
  const badString = validateCardPayload(makePayload({ o: 'valentine' }), CARD_IDS);
  assert.deepStrictEqual(badString, { ok: false, reason: 'bad_occasion' });

  const badNumber = validateCardPayload(makePayload({ o: 1 }), CARD_IDS);
  assert.deepStrictEqual(badNumber, { ok: false, reason: 'bad_occasion' });
});

test('4. 대상 값 실패', () => {
  const result = validateCardPayload(makePayload({ a: 'boss' }), CARD_IDS);
  assert.deepStrictEqual(result, { ok: false, reason: 'bad_audience' });
});

test('5. 그림 id 실패', () => {
  const invalidIds = [
    'newyear-11',  // 형식 불일치 (11 이상)
    'newyear-01',  // 0으로 시작하는 번호
    ' newyear-1',  // 앞 공백
    'newyear-1\n', // 끝 줄바꿈 (fullmatch 확인)
    'newyear-3',   // 형식은 맞지만 cardIds 에 없음
  ];

  for (const id of invalidIds) {
    const result = validateCardPayload(makePayload({ i: id }), CARD_IDS);
    assert.deepStrictEqual(result, { ok: false, reason: 'bad_card' }, `실패 대상 id: ${JSON.stringify(id)}`);
  }
});

test('5-2. seollal 행사와 1~10 그림 id 통과', () => {
  const cardIds = [...CARD_IDS, 'seollal-1', 'xmas-10'];

  const seollalResult = validateCardPayload(
    makePayload({ o: 'seollal', i: 'seollal-1' }),
    cardIds
  );
  assert.equal(seollalResult.ok, true);

  const xmasResult = validateCardPayload(
    makePayload({ o: 'xmas', i: 'xmas-10' }),
    cardIds
  );
  assert.equal(xmasResult.ok, true);
});

test('6. 문구 길이 및 코드포인트 기준 검사', () => {
  const ok200 = validateCardPayload(makePayload({ m: '가'.repeat(200) }), CARD_IDS);
  assert.equal(ok200.ok, true);

  const fail201 = validateCardPayload(makePayload({ m: '가'.repeat(201) }), CARD_IDS);
  assert.deepStrictEqual(fail201, { ok: false, reason: 'bad_message' });

  // 서로게이트 페어 이모지도 코드포인트 1개로 계산
  const okEmoji200 = validateCardPayload(makePayload({ m: '😀'.repeat(200) }), CARD_IDS);
  assert.equal(okEmoji200.ok, true);

  const failEmoji201 = validateCardPayload(makePayload({ m: '😀'.repeat(201) }), CARD_IDS);
  assert.deepStrictEqual(failEmoji201, { ok: false, reason: 'bad_message' });
});

test('7. 문구 제어문자 거부', () => {
  for (const ch of ['\t', '\u0007', '\r']) {
    const result = validateCardPayload(makePayload({ m: `안녕${ch}하세요` }), CARD_IDS);
    assert.deepStrictEqual(result, { ok: false, reason: 'bad_message' });
  }
});

test('8. 보낸 사람 길이 및 제어문자 검사', () => {
  const ok20 = validateCardPayload(makePayload({ f: '가'.repeat(20) }), CARD_IDS);
  assert.equal(ok20.ok, true);

  const fail21 = validateCardPayload(makePayload({ f: '가'.repeat(21) }), CARD_IDS);
  assert.deepStrictEqual(fail21, { ok: false, reason: 'bad_name' });

  // 명세상 \n 은 허용
  const okNewline = validateCardPayload(makePayload({ f: '정\n해인' }), CARD_IDS);
  assert.equal(okNewline.ok, true);

  const failNullByte = validateCardPayload(makePayload({ f: '해인\u0000' }), CARD_IDS);
  assert.deepStrictEqual(failNullByte, { ok: false, reason: 'bad_name' });
});

test('9. 빈 문자열 문구와 보낸 사람 허용', () => {
  const payload = makePayload({ m: '', f: '' });
  const result = validateCardPayload(payload, CARD_IDS);

  assert.equal(result.ok, true);
  assert.deepStrictEqual(result.value, payload);
});

test('10. 타입 오류 처리', () => {
  assert.deepStrictEqual(
    validateCardPayload(makePayload({ m: 5 }), CARD_IDS),
    { ok: false, reason: 'bad_message' }
  );
  assert.deepStrictEqual(
    validateCardPayload(makePayload({ f: null }), CARD_IDS),
    { ok: false, reason: 'bad_name' }
  );
  assert.deepStrictEqual(
    validateCardPayload(null, CARD_IDS),
    { ok: false, reason: 'bad_type' }
  );
  assert.deepStrictEqual(
    validateCardPayload([], CARD_IDS),
    { ok: false, reason: 'bad_type' }
  );
});

test('11. 결과 value 는 원본의 추가 키를 버린다', () => {
  const payloadWithExtra = makePayload({ extra: 'x' });
  const result = validateCardPayload(payloadWithExtra, CARD_IDS);

  assert.equal(result.ok, true);
  const keys = Object.keys(result.value);
  assert.equal(keys.includes('extra'), false);
  assert.deepStrictEqual(keys.sort(), ['a', 'f', 'i', 'm', 'o']);
});

test('12. cardIds 가 배열이 아니면 no_cards 반환', () => {
  const payload = makePayload();
  for (const invalidCardIds of [null, undefined, 'newyear-1', {}]) {
    assert.deepStrictEqual(
      validateCardPayload(payload, invalidCardIds),
      { ok: false, reason: 'no_cards' }
    );
  }
});

test('13. 인코딩 왕복 시 한글·이모지 포함 payload 일치', () => {
  const payload = makePayload({
    m: '새해 복 많이 받으세요! 🌅🎉\n늘 건강하고 행복하세요.',
    f: '해인 😊',
  });

  const encoded = encodeCardPayload(payload);
  const decoded = decodeCardPayload(encoded);

  assert.deepStrictEqual(decoded, payload);
});

test('14. 인코딩 결과는 base64url 형식', () => {
  const encoded = encodeCardPayload(
    makePayload({ m: '테스트 문구 ??? === +++ /// 😀', f: '보낸이' })
  );

  assert.equal(typeof encoded, 'string');
  assert.equal(encoded.includes('+'), false);
  assert.equal(encoded.includes('/'), false);
  assert.equal(encoded.includes('='), false);
});

test('15. decodeCardPayload 실패 입력들은 모두 null 반환', () => {
  const invalidInputs = [
    null,
    123,
    {},
    '',
    'abc.def',
    'ab cd',
    'ab+cd',
    'a'.repeat(2001),
    'a',
    'abcde',
    Buffer.from('not json').toString('base64url'),
    Buffer.from('[1,2]').toString('base64url'),
    Buffer.from('"x"').toString('base64url'),
    Buffer.from([0xff, 0xfe, 0x7b]).toString('base64url'),
  ];

  for (const input of invalidInputs) {
    assert.equal(decodeCardPayload(input), null);
  }
});

test('16. extractPayloadFromHash 동작 검증', () => {
  assert.equal(extractPayloadFromHash('#c=abc'), 'abc');
  assert.equal(extractPayloadFromHash('#c='), null);
  assert.equal(extractPayloadFromHash('#x=abc'), null);
  assert.equal(extractPayloadFromHash('c=abc'), null);
  assert.equal(extractPayloadFromHash(null), null);
  assert.equal(extractPayloadFromHash(undefined), null);
  assert.equal(extractPayloadFromHash(123), null);
});

test('17. buildReceivedUrl 생성 및 해시 복원', () => {
  const payload = makePayload({ m: '반갑습니다 🙇‍♂️', f: '정해인' });

  const url = buildReceivedUrl('https://card.heein.online/', payload);
  assert.equal(url.startsWith('https://card.heein.online/#c='), true);

  const hash = new URL(url).hash;
  const extracted = extractPayloadFromHash(hash);
  assert.deepStrictEqual(decodeCardPayload(extracted), payload);

  // 끝 슬래시가 여러 개여도 중복 슬래시 없이 결합
  const urlWithDoubleSlash = buildReceivedUrl('https://card.heein.online//', payload);
  assert.equal(urlWithDoubleSlash.startsWith('https://card.heein.online/#c='), true);
  assert.equal(urlWithDoubleSlash, url);
});

test('18. buildHomeUrl 끝 슬래시 정규화', () => {
  const expected = 'https://card.heein.online/';
  assert.equal(buildHomeUrl('https://card.heein.online/'), expected);
  assert.equal(buildHomeUrl('https://card.heein.online'), expected);
});

test('19. 상수 및 CARD_ID_RE 검증', () => {
  assert.deepStrictEqual(OCCASIONS, ['newyear', 'hello', 'xmas', 'birthday', 'seollal']);
  assert.deepStrictEqual(AUDIENCES, ['elder', 'child', 'friend', 'work', 'teacher']);
  assert.equal(CARD_ID_RE.test('birthday-5'), true);
  assert.equal(CARD_ID_RE.test('birthday-0'), false);
});

test('19-2. seollal 상수 및 CARD_ID_RE 확장 검증', () => {
  assert.equal(OCCASIONS.includes('seollal'), true);
  assert.equal(CARD_ID_RE.test('xmas-10'), true);
  assert.equal(CARD_ID_RE.test('seollal-1'), true);
  assert.equal(CARD_ID_RE.test('xmas-11'), false);
  assert.equal(CARD_ID_RE.test('xmas-0'), false);
  assert.equal(CARD_ID_RE.test('xmas-01'), false);
  assert.equal(CARD_ID_RE.test('seollal-1\n'), false);
});


const cardUrl = require('../js/card-url.js');

test('20. 행사와 그림 id 의 행사 부분이 달라 거부', () => {
  const cardIds = ['newyear-1', 'newyear-2', 'hello-1', 'birthday-1'];

  assert.deepStrictEqual(
    validateCardPayload(makePayload({ o: 'newyear', i: 'birthday-1' }), cardIds),
    { ok: false, reason: 'bad_card' }
  );
  assert.deepStrictEqual(
    validateCardPayload(makePayload({ o: 'hello', i: 'birthday-1' }), cardIds),
    { ok: false, reason: 'bad_card' }
  );
  assert.equal(
    validateCardPayload(makePayload({ o: 'birthday', i: 'birthday-1' }), cardIds).ok,
    true
  );
  assert.deepStrictEqual(
    validateCardPayload(makePayload({ o: 'birthday', i: 'newyear-1' }), cardIds),
    { ok: false, reason: 'bad_card' }
  );
});

test('21. stripControlChars 는 줄바꿈만 남기고 제어문자를 지운다', () => {
  assert.equal(cardUrl.stripControlChars('안녕\t하세요\u0007\r\n끝'), '안녕하세요\n끝');
  assert.equal(cardUrl.stripControlChars(''), '');
  assert.equal(cardUrl.stripControlChars(5), 5);
  assert.equal(cardUrl.stripControlChars(null), null);
});

test('22. sanitizeAndValidate 는 제어문자를 지운 뒤 검증해 통과시킨다', () => {
  const payload = makePayload({ m: '첫 줄\t\u0007\n둘째', f: '해인\u0000' });
  const r = cardUrl.sanitizeAndValidate(payload, CARD_IDS);

  assert.equal(r.ok, true);
  assert.equal(r.value.m, '첫 줄\n둘째');
  assert.equal(r.value.f, '해인');
  assert.equal(payload.m, '첫 줄\t\u0007\n둘째');
});

test('23. sanitizeAndValidate 길이는 제거 후 기준이다', () => {
  const r = cardUrl.sanitizeAndValidate(makePayload({ m: '가'.repeat(200) + '\t' }), CARD_IDS);
  assert.equal(r.ok, true);
  assert.equal(r.value.m.length, 200);

  assert.deepStrictEqual(
    cardUrl.sanitizeAndValidate(makePayload({ m: '가'.repeat(200) + '\u0007' + '가' }), CARD_IDS),
    { ok: false, reason: 'bad_message' }
  );
  assert.equal(
    cardUrl.sanitizeAndValidate(makePayload({ f: '가'.repeat(20) + '\t' }), CARD_IDS).ok,
    true
  );
  assert.deepStrictEqual(
    cardUrl.sanitizeAndValidate(makePayload({ f: '가'.repeat(21) }), CARD_IDS),
    { ok: false, reason: 'bad_name' }
  );
});

test('24. sanitizeAndValidate 실패 경우도 기존 reason 을 유지한다', () => {
  assert.deepStrictEqual(
    cardUrl.sanitizeAndValidate(makePayload({ o: 'newyear', i: 'birthday-1' }), ['birthday-1']),
    { ok: false, reason: 'bad_card' }
  );
  assert.deepStrictEqual(
    cardUrl.sanitizeAndValidate(null, CARD_IDS),
    { ok: false, reason: 'bad_type' }
  );
  assert.deepStrictEqual(
    cardUrl.sanitizeAndValidate(makePayload(), null),
    { ok: false, reason: 'no_cards' }
  );
});

test('25. 보이지 않는 유니코드 제어문자는 stripControlChars 가 지운다', () => {
  assert.equal(
    cardUrl.stripControlChars('안\u200B녕\u200F하\u202E세\u2066요\uFEFF'),
    '안녕하세요',
  );
  assert.equal(cardUrl.stripControlChars('첫\u200B줄\n둘째'), '첫줄\n둘째');
});

test('26. validateCardPayload 는 보이지 않는 제어문자가 든 문구와 보낸 사람 이름을 거부한다', () => {
  for (const ch of ['\u200B', '\u202E', '\uFEFF']) {
    assert.deepStrictEqual(
      validateCardPayload(makePayload({ m: `안녕${ch}하세요` }), CARD_IDS),
      { ok: false, reason: 'bad_message' },
    );
    assert.deepStrictEqual(
      validateCardPayload(makePayload({ f: `해인${ch}` }), CARD_IDS),
      { ok: false, reason: 'bad_name' },
    );
  }
});

test('27. sanitizeAndValidate 는 보이지 않는 제어문자를 지운 뒤 통과시킨다', () => {
  const result = cardUrl.sanitizeAndValidate(
    makePayload({ m: '첫\u202A 줄', f: '해인\u2069' }),
    CARD_IDS,
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.m, '첫 줄');
  assert.equal(result.value.f, '해인');
});
