"""Передача Business-событий из бота в Edge Function ClerkDesk (подписанные запросы с очередью повторов).

Бот остаётся ЕДИНСТВЕННЫМ получателем Telegram updates. Этот модуль только отправляет уже полученные события
наружу, поэтому второй получатель с тем же токеном не создаётся. Если CLERKDESK_EVENTS_URL или
CLERKDESK_EVENTS_SECRET не заданы, модуль полностью отключён и ничего не делает.

Доставка «минимум один раз»: событие сначала пишется в таблицу biz_outbox (Neon), затем отправляется.
Дубликаты на стороне сервера отбрасываются по event_id.

Порядок событий. update_id для порядка НЕ используется: по документации Bot API после недели без обновлений
следующий update_id может быть выбран случайно (не обязательно больше прежнего). Вместо этого каждое событие несёт
observed_ms — время (мс), когда бот наблюдал состояние подключения; сервер применяет более позднее наблюдение.
Перед отправкой бот заново запрашивает у Telegram актуальное состояние подключения (getBusinessConnection), поэтому
даже при одновременной обработке нескольких обновлений и повторах сервер получает самое свежее состояние. Если запрос к
Telegram не удался, отправляется снимок из самого обновления.
"""
import asyncio
import hashlib
import hmac
import json
import logging
import os
import time

import aiohttp

URL = os.getenv("CLERKDESK_EVENTS_URL", "").strip()
SECRET = os.getenv("CLERKDESK_EVENTS_SECRET", "").strip()
TIMEOUT = aiohttp.ClientTimeout(total=10)
_lock = asyncio.Lock()
_fetch = None  # async (connection_id) -> BusinessConnection; задаётся configure()


def configure(fetch) -> None:
    global _fetch
    _fetch = fetch

OUTBOX_DDL = """CREATE TABLE IF NOT EXISTS biz_outbox(
  id BIGSERIAL PRIMARY KEY, event_id TEXT UNIQUE, payload TEXT, attempts INTEGER DEFAULT 0,
  next_ts BIGINT DEFAULT 0, done INTEGER DEFAULT 0, created_ts BIGINT)"""


def enabled() -> bool:
    return bool(URL) and len(SECRET) >= 32


def sign(secret: str, ts: str, body: bytes) -> str:
    return hmac.new(secret.encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()


def rights_of(c) -> dict:
    """Права бота как {имя: bool}. Поддерживает новый объект rights и устаревшее поле can_reply."""
    out = {}
    r = getattr(c, "rights", None)
    if r is not None:
        d = r.model_dump(exclude_none=True) if hasattr(r, "model_dump") else dict(r)
        out = {k: v for k, v in d.items() if isinstance(v, bool)}
    elif isinstance(getattr(c, "can_reply", None), bool):
        out = {"can_reply": c.can_reply}
    return out


def now_ms() -> int:
    return int(time.time() * 1000)


def build_event(c, event_id: str, observed_ms: int, update_id=None) -> dict:
    u = c.user
    return {
        "event_id": event_id,
        "observed_ms": int(observed_ms),
        "update_id": int(update_id) if update_id is not None else None,  # только для журнала, порядок не определяет
        "type": "business_connection",
        "connection": {
            "id": c.id,
            "user": {"id": u.id, "first_name": u.first_name or "", "last_name": u.last_name, "username": u.username},
            "user_chat_id": c.user_chat_id,
            "date": int(c.date.timestamp()),
            "is_enabled": bool(c.is_enabled),
            "rights": rights_of(c),
        },
    }


async def init(q) -> None:
    if enabled():
        await q(OUTBOX_DDL)
        logging.info("ClerkDesk sync: включена")
    else:
        logging.info("ClerkDesk sync: отключена (не заданы CLERKDESK_EVENTS_URL/SECRET)")


async def enqueue(q, c, update_id=None, kind: str = "bc") -> None:
    """Ставит в очередь снимок подключения, наблюдаемый СЕЙЧАС (kind: bc — из обновления, sync — ручная синхронизация)."""
    if not enabled():
        return
    ms = now_ms()
    event_id = f"{kind}:{update_id or 0}:{c.id}:{ms}"
    body = json.dumps(build_event(c, event_id, ms, update_id), ensure_ascii=False, separators=(",", ":"))
    await q("INSERT INTO biz_outbox(event_id, payload, created_ts) VALUES(?,?,?) ON CONFLICT(event_id) DO NOTHING",
            (event_id, body, int(time.time())))
    asyncio.create_task(flush(q))


async def _fresh(payload: str) -> str:
    """Заменяет снимок свежим состоянием из Telegram (если удалось получить); event_id сохраняется."""
    if _fetch is None:
        return payload
    try:
        ev = json.loads(payload)
        c = await _fetch(ev["connection"]["id"])
        return json.dumps(build_event(c, ev["event_id"], now_ms(), ev.get("update_id")), ensure_ascii=False, separators=(",", ":"))
    except Exception as e:
        logging.info("ClerkDesk sync: свежее состояние не получено (%s), отправляем снимок обновления", type(e).__name__)
        return payload


async def _send(session, payload: str) -> str:
    """ok | retry | drop"""
    body = payload.encode()
    ts = str(int(time.time()))
    headers = {"Content-Type": "application/json", "X-Clerk-Timestamp": ts, "X-Clerk-Signature": sign(SECRET, ts, body)}
    try:
        async with session.post(URL, data=body, headers=headers) as r:
            await r.read()
            if 200 <= r.status < 300:
                return "ok"
            if r.status in (400, 413, 422):
                logging.error("ClerkDesk sync: событие отклонено сервером (HTTP %s), повтор не нужен", r.status)
                return "drop"
            logging.warning("ClerkDesk sync: HTTP %s, повторим позже", r.status)
            return "retry"
    except Exception as e:  # сеть, таймаут
        logging.warning("ClerkDesk sync: ошибка доставки (%s), повторим позже", type(e).__name__)
        return "retry"


async def flush(q) -> int:
    """Отправляет готовые к отправке события. Возвращает число доставленных."""
    if not enabled():
        return 0
    sent = 0
    async with _lock:
        async with aiohttp.ClientSession(timeout=TIMEOUT) as session:
            rows = await q("SELECT id, payload, attempts FROM biz_outbox WHERE done=0 AND next_ts<=? ORDER BY id LIMIT 20",
                           (int(time.time()),))
            for rid, payload, attempts in rows:
                res = await _send(session, await _fresh(payload))
                if res == "ok":
                    await q("UPDATE biz_outbox SET done=1 WHERE id=?", (rid,))
                    sent += 1
                elif res == "drop":
                    await q("UPDATE biz_outbox SET done=2 WHERE id=?", (rid,))
                else:
                    delay = min(3600, 30 * 2 ** min(attempts, 7))
                    await q("UPDATE biz_outbox SET attempts=attempts+1, next_ts=? WHERE id=?",
                            (int(time.time()) + delay, rid))
    return sent


async def loop(q) -> None:
    """Фоновая повторная отправка и очистка старых записей (раз в минуту)."""
    if not enabled():
        return
    while True:
        try:
            await flush(q)
            await q("DELETE FROM biz_outbox WHERE done<>0 AND created_ts<?", (int(time.time()) - 7 * 86400,))
        except asyncio.CancelledError:
            raise
        except Exception:
            logging.exception("ClerkDesk sync: сбой фонового цикла")
        await asyncio.sleep(60)
