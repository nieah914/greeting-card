import base64
import ipaddress
import json
import os
import re
import time
from datetime import datetime, timedelta, timezone

OCCASIONS = {
    "newyear": "근하신년(새해 인사)",
    "hello": "새해 인사",
    "xmas": "크리스마스",
    "birthday": "생일",
    "seollal": "설날(음력 새해)",
}
AUDIENCES = {
    "elder": "부모님·어르신",
    "child": "자녀·손주",
    "friend": "친구",
    "work": "직장·거래처",
    "teacher": "은사님",
}
TONES = {
    "warm": "따뜻하게",
    "short": "짧게",
    "formal": "격식 있게",
}

MODEL = "claude-haiku-5-5"
MAX_TOKENS = 600
IP_DAILY_LIMIT = 10

_KST = timezone(timedelta(hours=9))
_CTRL_RE = re.compile(r"[\x00-\x1f\x7f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]")
_LIST_PREFIX_RE = re.compile(r"^\s*(?:\d+[.)]|[-*])\s*")

_client = None
_table = None


def _get_daily_limit() -> int:
    raw = os.environ.get("DAILY_LIMIT")
    if raw is None:
        return 2000
    try:
        return int(raw)
    except (TypeError, ValueError):
        return 2000


def _get_allow_origin() -> str:
    return os.environ.get("ALLOW_ORIGIN", "https://card.heein.online")


def _cors_headers() -> dict:
    return {
        "Access-Control-Allow-Origin": _get_allow_origin(),
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Vary": "Origin",
    }


def _response(status_code: int, payload: dict) -> dict:
    headers = {"Content-Type": "application/json; charset=utf-8"}
    headers.update(_cors_headers())
    return {
        "statusCode": status_code,
        "headers": headers,
        "body": json.dumps(payload, ensure_ascii=False),
    }


def _get_client():
    global _client
    if _client is None:
        import anthropic

        _client = anthropic.Anthropic(timeout=7.0, max_retries=0)
    return _client


def _get_table():
    global _table
    if _table is None:
        import boto3

        _table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
    return _table


class _QuotaExceeded(Exception):
    # 일일 사용 한도를 초과했을 때 발생시키는 내부 예외
    pass


def _is_conditional_failure(exc: Exception) -> bool:
    # 예외 타입명이나 boto3 응답 코드로 조건부 갱신 실패 여부를 판별한다
    try:
        if type(exc).__name__ == "ConditionalCheckFailedException":
            return True
        response = getattr(exc, "response", None)
        if not isinstance(response, dict):
            return False
        error = response.get("Error")
        if not isinstance(error, dict):
            return False
        return error.get("Code") == "ConditionalCheckFailedException"
    except Exception:
        return False


def _ip_key(ip: str) -> str:
    # IPv6 주소는 /64 프리픽스로 정규화하고, IPv4 및 파싱 불가 값은 원문을 반환한다
    try:
        addr = ipaddress.ip_address(ip)
        if addr.version == 6:
            return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    except ValueError:
        return ip
    return ip


def _add_counter(table, pk: str, limit: int, ttl: int) -> None:
    # 한도 미만일 때만 카운터를 1 증가시키고 TTL이 없을 때만 설정한다
    try:
        table.update_item(
            Key={"pk": pk},
            UpdateExpression="ADD #cnt :one SET #ttl = if_not_exists(#ttl, :ttl)",
            ConditionExpression="attribute_not_exists(#cnt) OR #cnt < :lim",
            ExpressionAttributeNames={"#ttl": "ttl", "#cnt": "cnt"},
            ExpressionAttributeValues={":one": 1, ":ttl": ttl, ":lim": limit},
        )
    except Exception as exc:
        if _is_conditional_failure(exc):
            raise _QuotaExceeded() from None
        raise


def _rollback_ip(table, ip_pk: str) -> None:
    # 전체 한도 초과나 오류 시 선반영된 개인 카운터를 1 감소시켜 되돌린다
    try:
        table.update_item(
            Key={"pk": ip_pk},
            UpdateExpression="ADD #cnt :minus_one",
            ExpressionAttributeNames={"#cnt": "cnt"},
            ExpressionAttributeValues={":minus_one": -1},
        )
    except Exception:
        pass


def _consume_quota(ip: str, today: str) -> bool:
    # DynamoDB 테이블과 만료 시각, 개인 및 전체 파티션 키를 준비한다
    table = _get_table()
    ttl = int(time.time()) + 2 * 86400
    ip_pk = f"ip#{_ip_key(ip)}#{today}"
    all_pk = f"all#{today}"

    # 개인 한도를 넘지 않았을 때만 쓰기를 수행하고 초과 시 즉시 거절한다
    try:
        _add_counter(table, ip_pk, IP_DAILY_LIMIT, ttl)
    except _QuotaExceeded:
        return False

    # 전체 한도 차감을 시도하며 초과 또는 예외 발생 시 개인 카운터를 복구한다
    try:
        _add_counter(table, all_pk, _get_daily_limit(), ttl)
    except _QuotaExceeded:
        _rollback_ip(table, ip_pk)
        return False
    except Exception:
        _rollback_ip(table, ip_pk)
        raise

    # 개인과 전체 한도를 모두 통과하면 요청을 허용한다
    return True


def _build_prompt(occasion: str, audience: str, tone: str) -> str:
    occasion_label = OCCASIONS.get(occasion, occasion)
    audience_label = AUDIENCES.get(audience, audience)
    tone_label = TONES.get(tone, tone)
    return (
        f"행사: {occasion_label}\n"
        f"대상: {audience_label}\n"
        f"말투: {tone_label}\n\n"
        "위 조건에 맞는 카드에 쓸 짧은 인사 문구 3개를 만들어라.\n"
        "- 각 문구는 공백 포함 120자 이하로 작성하라.\n"
        "- 50~80대가 읽기 편한 자연스러운 존댓말을 사용하라.\n"
        "- 이름, 전화번호, 주소 등 개인정보를 포함하거나 만들어내지 말라.\n"
        '- 출력은 JSON 문자열 배열 하나만 반환하라(예: ["...","...","..."]).'
    )


def _clean(s: str) -> str:
    return _CTRL_RE.sub("", s).strip()


def _parse_phrases(text: str) -> list[str]:
    if not isinstance(text, str):
        return []

    s = text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```[^\n]*\n?", "", s)
        s = re.sub(r"\n?```\s*$", "", s).strip()

    raw_items = None
    try:
        parsed = json.loads(s)
        if isinstance(parsed, list):
            raw_items = [item for item in parsed if isinstance(item, str)]
    except (json.JSONDecodeError, TypeError, ValueError):
        raw_items = None

    if raw_items is None:
        raw_items = []
        for line in s.splitlines():
            stripped = _LIST_PREFIX_RE.sub("", line).strip().strip('"\'').strip()
            if not stripped.endswith(":"):
                raw_items.append(stripped)

    phrases = []
    for item in raw_items:
        cleaned = _clean(item)
        if cleaned and len(cleaned) <= 120:
            phrases.append(cleaned)

    return phrases[:3] if len(phrases) >= 3 else []


def lambda_handler(event, context) -> dict:
    http_ctx = ((event or {}).get("requestContext") or {}).get("http") or {}
    method = http_ctx.get("method", "")

    if method == "OPTIONS":
        return {
            "statusCode": 204,
            "headers": _cors_headers(),
            "body": "",
        }

    if method != "POST":
        return _response(405, {"error": "method_not_allowed"})

    raw_body = event.get("body")
    if raw_body is None:
        raw_body = ""

    if event.get("isBase64Encoded") is True:
        try:
            raw_body = base64.b64decode(raw_body).decode("utf-8")
        except Exception:
            return _response(400, {"error": "bad_request"})

    try:
        body = json.loads(raw_body)
    except Exception:
        return _response(400, {"error": "bad_request"})

    if not isinstance(body, dict):
        return _response(400, {"error": "bad_request"})

    occasion = body.get("occasion")
    audience = body.get("audience")
    tone = body.get("tone")

    if not isinstance(occasion, str) or occasion not in OCCASIONS:
        return _response(400, {"error": "bad_request"})
    if not isinstance(audience, str) or audience not in AUDIENCES:
        return _response(400, {"error": "bad_request"})

    if tone is None:
        tone = "warm"
    elif not isinstance(tone, str) or tone not in TONES:
        return _response(400, {"error": "bad_request"})

    ip = http_ctx.get("sourceIp") or "unknown"
    today = datetime.now(_KST).strftime("%Y-%m-%d")

    try:
        if _get_daily_limit() <= 0:
            return _response(429, {"error": "limit"})

        if not _consume_quota(ip, today):
            return _response(429, {"error": "limit"})

        resp = _get_client().messages.create(
            model=MODEL,
            max_tokens=MAX_TOKENS,
            messages=[
                {
                    "role": "user",
                    "content": _build_prompt(occasion, audience, tone),
                }
            ],
        )
        text = resp.content[0].text if resp.content else ""
        phrases = _parse_phrases(text)
        return _response(200, {"phrases": phrases})
    except Exception as exc:
        print(type(exc).__name__)
        return _response(500, {"error": "server"})
