import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import handler  # noqa: E402


class ConditionalCheckFailedException(Exception):
    """DynamoDB 조건부 업데이트 실패를 흉내 내는 예외."""

    def __init__(self, message="ConditionalCheckFailedException"):
        super().__init__(message)
        self.response = {"Error": {"Code": "ConditionalCheckFailedException"}}


class FakeTable:
    """DynamoDB 테이블의 update_item 동작과 호출 기록을 흉내 내는 가짜 객체."""

    def __init__(self, counters=None):
        self.counters = dict(counters) if counters else {}
        self.calls = []

    def update_item(self, **kwargs):
        self.calls.append(kwargs)
        pk = kwargs["Key"]["pk"]
        if pk in self.counters:
            has_cnt = True
            current_val = self.counters[pk]
        else:
            has_cnt = False
            current_val = 0
            # 날짜 접미사 등이 붙은 pk도 초기값 접두사로 매칭되도록 처리
            for prefix in sorted(self.counters, key=len, reverse=True):
                if pk.startswith(prefix):
                    has_cnt = True
                    current_val = self.counters[prefix]
                    break

        values = kwargs.get("ExpressionAttributeValues") or {}
        if kwargs.get("ConditionExpression"):
            # "attribute_not_exists(cnt) OR cnt < :lim" 조건 흉내
            if has_cnt and current_val >= values[":lim"]:
                raise ConditionalCheckFailedException()

        delta = -1 if ":minus_one" in values else values.get(":one", 1)
        new_val = current_val + delta
        self.counters[pk] = new_val
        return {"Attributes": {"cnt": new_val}}


class _FakeTextBlock:
    def __init__(self, text):
        self.text = text


class _FakeResponse:
    def __init__(self, text):
        self.content = [_FakeTextBlock(text)]


class _FakeMessages:
    def __init__(self, client):
        self._client = client

    def create(self, **kwargs):
        self._client.calls.append(kwargs)
        if self._client.error is not None:
            raise self._client.error
        return _FakeResponse(self._client.text)


class FakeClient:
    """Anthropic 클라이언트의 messages.create 동작과 호출 기록을 흉내 내는 가짜 객체."""

    def __init__(self, text="[]", error=None):
        if isinstance(text, BaseException) and error is None:
            error = text
            text = ""
        self.text = text
        self.error = error
        self.calls = []
        self.messages = _FakeMessages(self)


def make_event(body_dict_or_str="", method="POST", ip="203.0.113.7"):
    """API Gateway HTTP API v2 형식의 테스트 이벤트를 생성한다."""
    if isinstance(body_dict_or_str, str):
        body = body_dict_or_str
    else:
        body = json.dumps(body_dict_or_str, ensure_ascii=False)
    return {
        "requestContext": {"http": {"method": method, "sourceIp": ip}},
        "body": body,
        "isBase64Encoded": False,
    }


VALID_BODY = {"occasion": "newyear", "audience": "elder", "tone": "warm"}


@pytest.mark.parametrize(
    "invalid_body",
    [
        {"occasion": "invalid_occasion", "audience": "elder", "tone": "warm"},
        {"occasion": "newyear", "tone": "warm"},
        {"occasion": "newyear", "audience": "elder", "tone": "angry"},
        "{bad",
        [],
    ],
)
def test_validation_bad_request_400(monkeypatch, invalid_body):
    table = FakeTable()
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(invalid_body), None)

    assert res["statusCode"] == 400
    assert json.loads(res["body"])["error"] == "bad_request"
    assert len(client.calls) == 0


def test_validation_failure_does_not_consume_limit(monkeypatch):
    table = FakeTable()
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event("{bad"), None)

    assert res["statusCode"] == 400
    assert len(table.calls) == 0


def test_ip_limit_exceeded_429(monkeypatch):
    table = FakeTable({"ip#": 10})
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(VALID_BODY), None)

    assert res["statusCode"] == 429
    assert json.loads(res["body"])["error"] == "limit"
    assert len(client.calls) == 0


def test_daily_limit_exceeded_429(monkeypatch):
    monkeypatch.setenv("DAILY_LIMIT", "5")
    table = FakeTable({"all": 5})
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(VALID_BODY), None)

    assert res["statusCode"] == 429
    assert json.loads(res["body"])["error"] == "limit"
    assert len(client.calls) == 0


def test_success_three_phrases(monkeypatch):
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(VALID_BODY), None)

    assert res["statusCode"] == 200
    assert json.loads(res["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]
    assert len(client.calls) == 1
    assert client.calls[0]["model"] == "claude-haiku-5-5"
    assert client.calls[0]["max_tokens"] == 600


def test_default_cors_header(monkeypatch):
    monkeypatch.delenv("ALLOW_ORIGIN", raising=False)
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(VALID_BODY), None)

    assert res["statusCode"] == 200
    assert res["headers"]["Access-Control-Allow-Origin"] == "https://card.heein.online"


def test_model_output_anomalies(monkeypatch):
    def invoke_with(client):
        monkeypatch.setattr(handler, "_get_table", lambda: FakeTable())
        monkeypatch.setattr(handler, "_get_client", lambda: client)
        return handler.lambda_handler(make_event(VALID_BODY), None)

    # a. 코드펜스로 감싼 JSON 배열
    res_a = invoke_with(
        FakeClient('```json\n["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]\n```')
    )
    assert res_a["statusCode"] == 200
    assert json.loads(res_a["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]

    # b. 번호 매긴 줄 3개
    res_b = invoke_with(
        FakeClient("1. 첫 문구입니다.\n2. 둘째 문구입니다.\n3. 셋째 문구입니다.")
    )
    assert res_b["statusCode"] == 200
    assert json.loads(res_b["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]

    # c. 문구가 2개뿐
    res_c = invoke_with(FakeClient('["첫 문구입니다.","둘째 문구입니다."]'))
    assert res_c["statusCode"] == 200
    assert json.loads(res_c["body"])["phrases"] == []

    # d. 문구 하나가 121자 이상
    long_phrase = "가" * 121
    res_d = invoke_with(
        FakeClient(
            json.dumps(["첫 문구입니다.", long_phrase, "셋째 문구입니다."], ensure_ascii=False)
        )
    )
    assert res_d["statusCode"] == 200
    assert json.loads(res_d["body"])["phrases"] == []

    # e. 제어문자가 섞인 문구
    res_e = invoke_with(
        FakeClient(
            json.dumps(
                ["첫 문구입니다.\u0007", "둘째 문구입니다.", "셋째 문구입니다."],
                ensure_ascii=False,
            )
        )
    )
    assert res_e["statusCode"] == 200
    assert json.loads(res_e["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]

    # f. 모델 호출 예외 발생
    res_f = invoke_with(FakeClient(error=RuntimeError("boom")))
    assert res_f["statusCode"] == 500
    assert json.loads(res_f["body"])["error"] == "server"
    assert "boom" not in res_f["body"]


def test_options_request_204(monkeypatch):
    table = FakeTable()
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event("", method="OPTIONS"), None)

    assert res["statusCode"] == 204
    assert len(table.calls) == 0
    assert len(client.calls) == 0


def test_get_request_405(monkeypatch):
    table = FakeTable()
    client = FakeClient()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event("", method="GET"), None)

    assert res["statusCode"] == 405


def test_default_tone_is_warm(monkeypatch):
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(
        make_event({"occasion": "newyear", "audience": "elder"}), None
    )

    assert res["statusCode"] == 200
    assert "따뜻하게" in client.calls[0]["messages"][0]["content"]


def test_build_prompt_contains_privacy_notice():
    prompt = handler._build_prompt("newyear", "elder", "warm")
    assert "개인정보" in prompt


def test_ip_limit_reached_does_not_increment(monkeypatch):
    # IP 일일 한도에 도달했을 때 429를 반환하고 카운터 증가 및 모델 호출을 하지 않는지 확인한다.
    table = FakeTable({"ip#": 10})
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    for _ in range(2):
        res = handler.lambda_handler(make_event(VALID_BODY), None)
        assert res["statusCode"] == 429
        assert json.loads(res["body"])["error"] == "limit"

    ip_keys = [k for k in table.counters if k.startswith("ip#")]
    assert ip_keys
    assert all(table.counters[k] == 10 for k in ip_keys)
    assert client.calls == []


def test_daily_limit_reached_rolls_back_ip_counter(monkeypatch):
    # 전체 일일 한도에 도달했을 때 429를 반환하고 선증가한 IP 카운터를 0으로 되돌리는지 확인한다.
    monkeypatch.setenv("DAILY_LIMIT", "5")
    table = FakeTable({"all": 5})
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    res = handler.lambda_handler(make_event(VALID_BODY), None)

    assert res["statusCode"] == 429
    assert json.loads(res["body"])["error"] == "limit"
    assert client.calls == []

    all_keys = [k for k in table.counters if k.startswith("all")]
    assert all_keys
    assert all(table.counters[k] == 5 for k in all_keys)

    ip_keys = [k for k in table.counters if k.startswith("ip#203.0.113.7#")]
    assert ip_keys
    assert all(table.counters[k] == 0 for k in ip_keys)


def test_cors_does_not_echo_foreign_origin(monkeypatch):
    # ALLOW_ORIGIN 미설정 시 외부 Origin 헤더를 그대로 반사하지 않고 기본 도메인을 반환하는지 확인한다.
    monkeypatch.delenv("ALLOW_ORIGIN", raising=False)
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    ev = make_event(VALID_BODY)
    ev["headers"] = {"origin": "https://evil.example"}
    res = handler.lambda_handler(ev, None)

    allow_origin = res["headers"]["Access-Control-Allow-Origin"]
    assert allow_origin == "https://card.heein.online"
    assert allow_origin != "https://evil.example"


def test_counter_expressions_use_placeholders(monkeypatch):
    import re

    # 맨이름만 찾는다. #ttl·#cnt(이름 치환)와 :ttl(값 자리표시자)은 제외
    bare_word_re = re.compile(r"(?<![#:\w])(ttl|cnt)(?!\w)")
    valid_text = '["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]'

    table = FakeTable()
    client = FakeClient(valid_text)
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 200
    assert table.calls

    for call in table.calls:
        update_expr = call["UpdateExpression"]
        cond_expr = call.get("ConditionExpression") or ""
        assert not bare_word_re.search(update_expr)
        if cond_expr:
            assert not bare_word_re.search(cond_expr)

        values = call.get("ExpressionAttributeValues") or {}
        assert ":minus_one" not in values

        names = call.get("ExpressionAttributeNames")
        assert names == {"#ttl": "ttl", "#cnt": "cnt"}
        full_expr = f"{update_expr} {cond_expr}"
        for placeholder in names:
            assert placeholder in full_expr

    rollback_table = FakeTable({"all": 5})
    monkeypatch.setenv("DAILY_LIMIT", "5")
    monkeypatch.setattr(handler, "_get_table", lambda: rollback_table)
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient(valid_text))

    rollback_resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert rollback_resp["statusCode"] == 429

    rollback_calls = [
        call
        for call in rollback_table.calls
        if ":minus_one" in (call.get("ExpressionAttributeValues") or {})
    ]
    assert rollback_calls
    for call in rollback_calls:
        update_expr = call["UpdateExpression"]
        cond_expr = call.get("ConditionExpression") or ""
        assert not bare_word_re.search(update_expr)
        if cond_expr:
            assert not bare_word_re.search(cond_expr)
        assert call.get("ExpressionAttributeNames") == {"#cnt": "cnt"}
        assert "#cnt" in f"{update_expr} {cond_expr}"


def test_ipv6_addresses_share_64_prefix_limit(monkeypatch):
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')

    def call_with_ip(ip):
        monkeypatch.setattr(handler, "_get_table", lambda: table)
        monkeypatch.setattr(handler, "_get_client", lambda: client)
        return handler.lambda_handler(make_event(VALID_BODY, ip=ip), None)

    for _ in range(handler.IP_DAILY_LIMIT):
        resp = call_with_ip("2001:db8:1:2::1")
        assert resp["statusCode"] == 200

    same_prefix_resp = call_with_ip("2001:db8:1:2:ffff::2")
    assert same_prefix_resp["statusCode"] == 429

    other_prefix_resp = call_with_ip("2001:db8:1:3::1")
    assert other_prefix_resp["statusCode"] == 200

    ipv4_resp = call_with_ip("203.0.113.7")
    assert ipv4_resp["statusCode"] == 200
    assert any(
        call["Key"]["pk"].startswith("ip#203.0.113.7#") for call in table.calls
    )


class _FailAllCounterTable(FakeTable):
    def update_item(self, **kwargs):
        if kwargs["Key"]["pk"].startswith("all"):
            raise RuntimeError("boom")
        return super().update_item(**kwargs)


def test_unexpected_counter_error_rolls_back_ip(monkeypatch):
    table = _FailAllCounterTable()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient())

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 500
    assert json.loads(resp["body"])["error"] == "server"
    ip_keys = [k for k in table.counters if k.startswith("ip#")]
    assert ip_keys and all(table.counters[k] == 0 for k in ip_keys)


class _FailRollbackTable(FakeTable):
    def update_item(self, **kwargs):
        values = kwargs.get("ExpressionAttributeValues") or {}
        if ":minus_one" in values:
            raise Exception("rollback failed")
        return super().update_item(**kwargs)


def test_rollback_failure_keeps_429(monkeypatch):
    table = _FailRollbackTable({"all": 5})
    monkeypatch.setenv("DAILY_LIMIT", "5")
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient())

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 429
    assert json.loads(resp["body"])["error"] == "limit"


class _FailAllAndRollbackTable(FakeTable):
    def update_item(self, **kwargs):
        values = kwargs.get("ExpressionAttributeValues") or {}
        if ":minus_one" in values:
            raise Exception("rollback failed")
        if kwargs["Key"]["pk"].startswith("all"):
            raise RuntimeError("boom")
        return super().update_item(**kwargs)


def test_rollback_failure_keeps_500(monkeypatch):
    table = _FailAllAndRollbackTable()
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient())

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 500
    assert json.loads(resp["body"])["error"] == "server"


class _EmptyContentResponse:
    def __init__(self):
        self.content = []


class _EmptyContentMessages:
    def __init__(self, client):
        self._client = client

    def create(self, **kwargs):
        self._client.calls.append(kwargs)
        return _EmptyContentResponse()


class _EmptyContentClient:
    def __init__(self):
        self.calls = []
        self.messages = _EmptyContentMessages(self)


def test_empty_content_returns_empty_phrases(monkeypatch):
    monkeypatch.setattr(handler, "_get_table", lambda: FakeTable())
    monkeypatch.setattr(handler, "_get_client", lambda: _EmptyContentClient())

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 200
    assert json.loads(resp["body"])["phrases"] == []


@pytest.mark.parametrize("value", ["0", "-1"])
def test_daily_limit_zero_skips_external_calls(monkeypatch, value):
    table = FakeTable()
    client = FakeClient()
    monkeypatch.setenv("DAILY_LIMIT", value)
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 429
    assert json.loads(resp["body"])["error"] == "limit"
    assert table.calls == []
    assert client.calls == []


def test_colon_ending_line_is_dropped(monkeypatch):
    text = "아래 문구:\n1. 첫 문구입니다.\n2. 둘째 문구입니다.\n3. 셋째 문구입니다."
    monkeypatch.setattr(handler, "_get_table", lambda: FakeTable())
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient(text=text))

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 200
    assert json.loads(resp["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]


def test_zero_width_and_bidi_chars_removed(monkeypatch):
    text = json.dumps(
        ["첫\u200B 문구입니다.", "둘\u202E째 문구입니다.", "셋째\uFEFF 문구입니다."],
        ensure_ascii=False,
    )
    monkeypatch.setattr(handler, "_get_table", lambda: FakeTable())
    monkeypatch.setattr(handler, "_get_client", lambda: FakeClient(text=text))

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 200
    assert json.loads(resp["body"])["phrases"] == [
        "첫 문구입니다.",
        "둘째 문구입니다.",
        "셋째 문구입니다.",
    ]


def test_exception_log_has_class_name_only(monkeypatch, capsys):
    monkeypatch.setattr(handler, "_get_table", lambda: FakeTable())
    monkeypatch.setattr(
        handler,
        "_get_client",
        lambda: FakeClient(error=RuntimeError("secret-xyz-token")),
    )

    resp = handler.lambda_handler(make_event(VALID_BODY), None)
    assert resp["statusCode"] == 500
    assert "secret-xyz-token" not in resp["body"]

    out = capsys.readouterr().out
    assert "RuntimeError" in out
    assert "secret-xyz-token" not in out


def test_seollal_occasion_allowed(monkeypatch):
    table = FakeTable()
    client = FakeClient('["첫 문구입니다.","둘째 문구입니다.","셋째 문구입니다."]')
    monkeypatch.setattr(handler, "_get_table", lambda: table)
    monkeypatch.setattr(handler, "_get_client", lambda: client)

    body = {"occasion": "seollal", "audience": "elder", "tone": "warm"}
    res = handler.lambda_handler(make_event(body), None)

    assert res["statusCode"] == 200
