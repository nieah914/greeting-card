# 마음 카드 AI Lambda (`lambda/`)

## 1. 개요

이 Lambda 함수는 「마음 카드」 사이트의 「다른 문구 더 보기」 AI 요청만 처리한다.

- 입력: 행사, 대상, 말투
- 출력: 문구 3개
- 개인정보 입력 없음, 서버 저장 없음 (호출 횟수 카운터만 DynamoDB에 저장)

## 2. 파일 구성

- `handler.py`: Lambda 진입점(`lambda_handler`)과 요청 처리 로직
- `requirements.txt`: 런타임 의존성(`anthropic`)
- `tests/test_handler.py`: `pytest` 단위 테스트 (가짜 객체 사용, 실제 API 호출 없음)

## 3. 환경변수

| 이름 | 필수 여부 | 기본값 | 설명 |
| --- | --- | --- | --- |
| `ANTHROPIC_API_KEY` | 필수 | 없음 | Anthropic API 키. 코드·저장소에 넣지 말고 Lambda 환경변수 또는 AWS Secrets Manager로만 설정 |
| `TABLE_NAME` | 필수 | 없음 | 횟수 카운터 DynamoDB 테이블 이름 |
| `DAILY_LIMIT` | 선택 | `2000` | 하루 전체 호출 상한 |
| `ALLOW_ORIGIN` | 선택 | `https://card.heein.online` | CORS 허용 출처 하나 |

참고: IP당 하루 10회 제한은 코드 상수로 관리한다.

## 4. DynamoDB 테이블

- 파티션 키: `pk` (문자열, `S`)
- 항목 예: `pk = "ip#<IP>#<YYYY-MM-DD>"` 또는 `"all#<YYYY-MM-DD>"`
- 속성: `cnt`(숫자, 원자 증가), `ttl`(숫자, 만료 epoch 초, 2일)
- 요금 모드: 온디맨드(`PAY_PER_REQUEST`) 권장
- TTL 설정: 테이블 설정에서 TTL 속성을 `ttl`로 활성화

테이블 생성 및 TTL 활성화 예시:


```bash
aws dynamodb create-table \
  --table-name <테이블이름> \
  --attribute-definitions AttributeName=pk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST

aws dynamodb update-time-to-live \
  --table-name <테이블이름> \
  --time-to-live-specification "Enabled=true,AttributeName=ttl"
```

## 5. 배포 방법

### 1) 의존성 포함 배포 패키지(`zip`) 생성

`lambda/` 디렉터리에서 Linux(`x86_64`) Python 3.12 환경용 패키지를 받아 `handler.py`와 함께 압축한다.

```bash
cd lambda
rm -rf build function.zip
pip install -r requirements.txt -t build \
  --platform manylinux2014_x86_64 \
  --only-binary=:all: \
  --python-version 3.12
cp handler.py build/
(cd build && zip -r ../function.zip .)
```

### 2) Lambda 함수 생성 설정

- 런타임: `Python 3.12`
- 핸들러: `handler.lambda_handler`
- 메모리: `256MB`
- 제한 시간: `10초`
- 환경변수: 3절의 `ANTHROPIC_API_KEY`, `TABLE_NAME`(필요 시 `DAILY_LIMIT`, `ALLOW_ORIGIN`) 설정

### 3) 함수 URL 설정

- 인증 유형(`Auth type`): `NONE`
- CORS: 코드(`handler.py`)가 응답 헤더를 직접 내려주므로, 함수 URL의 CORS 설정은 끄거나 필요한 경우 헤더 허용만 설정해 중복 헤더가 발생하지 않도록 한다.

### 4) 실행 역할(IAM)

- 관리형 정책: `AWSLambdaBasicExecutionRole` (CloudWatch Logs 기록)
- 인라인 정책: 대상 DynamoDB 테이블 ARN으로만 권한 범위를 제한해 `dynamodb:UpdateItem` 허용

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "dynamodb:UpdateItem",
      "Resource": "arn:aws:dynamodb:<리전>:<계정ID>:table/<테이블이름>"
    }
  ]
}
```

### 5) 비용·안정성 권장 설정

- **AWS Budgets**: 월간/일간 예산 알림 설정 권장
- **동시 실행 수 제한**: 예약된 동시 실행 수(Reserved concurrency)를 낮게 제한 권장 (예: `5`)

## 6. 로컬 테스트

`anthropic`, `boto3`가 설치되어 있지 않아도 테스트 내 가짜 객체로 동작하므로 바로 실행할 수 있다.

```bash
cd lambda
python3 -m pytest tests/ -q
```

## 7. 점검 항목

배포 후 `curl`로 `OPTIONS`와 `POST` 요청을 각각 한 번씩 보내 동작을 확인한다.

### 1) CORS 프리플라이트(`OPTIONS`) 확인

```bash
curl -i -X OPTIONS "<함수 URL>" \
  -H "Origin: https://card.heein.online" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type"
```

### 2) 문구 생성(`POST`) 확인

```bash
curl -i -X POST "<함수 URL>" \
  -H "Origin: https://card.heein.online" \
  -H "Content-Type: application/json" \
  -d '{"occasion":"newyear","audience":"elder","tone":"warm"}'
```

- 응답 상태 코드 `200`과 CORS 헤더 포함 여부 확인
- 응답 JSON의 `phrases` 배열에 문구 3개가 들어 있는지 확인

## 8. 주의

- 오류 응답과 CloudWatch 로그에는 API 키(`ANTHROPIC_API_KEY`) 및 요청 원문이 남지 않는다.
- 예외 발생 시 로그에는 예외 종류(클래스) 이름만 기록한다.
- 한계: 익명 서비스라 IP 기준으로 한도(하루 10회)를 건다. 같은 공유기 사용자는 10회를 나눠 쓰고, IP를 바꾸면 우회할 수 있다. 그래서 전체 하루 상한(`DAILY_LIMIT`)으로 비용을 막는다.
- 전체 한도를 누군가 소진하면 그날 AI 문구는 멈추고 미리 써 둔 문구로 대체됨

## 9. 남은 일

- AWS 리소스(DynamoDB 테이블, IAM 역할, Lambda 함수 및 함수 URL) 배포는 해인 승인 후 진행
- Anthropic API 키 발급 및 Lambda 환경변수(또는 Secrets Manager) 설정은 해인이 직접 수행
- 발급된 함수 URL을 `js/config.js`의 `AI_URL`에 입력
