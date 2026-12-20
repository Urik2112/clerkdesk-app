"""E2E: реальные on_conn и /syncbiz из bot.py -> clerkdesk_sync -> реальная Edge Function bot-events (роль clerkdesk_api) -> PostgreSQL.
Нужны: сервер bot-events (deno run -A supabase/functions/bot-events/index.ts, APP_DB_URL роли clerkdesk_api), БД бота и БД приложения,
BOT_DIR — каталог бота со скопированными bot.py и clerkdesk_sync.py. update_id нарочно берутся «случайными» и не возрастающими."""
import asyncio, os, random, sys, time
from datetime import datetime, timezone
from types import SimpleNamespace
sys.path.insert(0, os.environ["BOT_DIR"])
os.environ.setdefault("BOT_TOKEN", "123456:TEST")
os.environ["ADMIN_ID"] = "111"
import asyncpg
import bot, clerkdesk_sync as cs
from aiogram.types import BusinessBotRights, BusinessConnection, Update, User

APP_DSN = os.environ["APP_DSN"]
UID = 880000000 + int(time.time()) % 1000000
CID = "E2E-CONN" + str(UID)
TRUTH = {}  # что «сейчас» отвечает Telegram на getBusinessConnection

def conn(enabled, **rights):
    return BusinessConnection(id=CID, user=User(id=UID, is_bot=False, first_name="Тест", username="t"), user_chat_id=UID,
        date=datetime(2026, 12, 1, tzinfo=timezone.utc), is_enabled=enabled, rights=BusinessBotRights(**(rights or {"can_reply": True})))

async def fake_get(cid):
    if cid not in TRUTH:
        raise RuntimeError("telegram unavailable")
    return TRUTH[cid]

async def state(db):
    r = await db.fetchrow("select enabled, rights from app.business_connections where owner_telegram_id=$1", UID)
    return None if r is None else (r["enabled"], r["rights"])

async def settle(n=1.5): await asyncio.sleep(n)

async def main():
    assert cs.enabled(), "sync must be enabled"
    await bot.init_db(); await cs.init(bot.q); cs.configure(fake_get)
    bot.bot.get_business_connection = fake_get  # /syncbiz ходит через объект бота
    db = await asyncpg.connect(APP_DSN)
    uid_hi, uid_lo = 3_000_000_000, 7  # update_id после недельной паузы может уменьшиться

    # 1. подключение
    TRUTH.clear()
    await bot.on_conn(conn(True), event_update=Update(update_id=uid_hi)); await settle()
    st = await state(db); print("connect:", st); assert st and st[0] is True

    # 2. смена прав: update_id МЕНЬШЕ прежнего (случайный скачок) — событие обязано примениться
    await asyncio.sleep(0.05)
    await bot.on_conn(conn(True, can_reply=False), event_update=Update(update_id=uid_lo)); await settle()
    st = await state(db); print("rights (lower update_id):", st); assert '"can_reply": false' in st[1], st

    # 3. повторная доставка того же события не создаёт нового применения
    ev_id = await bot.q("SELECT event_id FROM biz_outbox ORDER BY id DESC LIMIT 1", one=True)
    n0 = await db.fetchval("select count(*) from app.business_events")
    await bot.q("UPDATE biz_outbox SET done=0, next_ts=0 WHERE event_id=?", (ev_id[0],))
    assert await cs.flush(bot.q) == 1
    assert await db.fetchval("select count(*) from app.business_events") == n0, "дубликат не должен считаться новым событием"

    # 4. сервер недоступен: событие остаётся в очереди; после восстановления доставляется, отключение подтверждено
    good = cs.URL; cs.URL = "http://127.0.0.1:9/bot-events"
    await bot.on_conn(conn(False), event_update=Update(update_id=uid_lo + 1)); await settle()
    row = await bot.q("SELECT done, attempts, next_ts FROM biz_outbox ORDER BY id DESC LIMIT 1", one=True)
    print("offline row:", dict(row)); assert row["done"] == 0 and row["attempts"] >= 1 and row["next_ts"] > time.time()
    assert (await state(db))[0] is True, "до доставки статус не меняется"
    cs.URL = good
    await bot.q("UPDATE biz_outbox SET next_ts=0 WHERE done=0")
    assert await cs.flush(bot.q) >= 1
    st = await state(db); print("disconnect:", st); assert st[0] is False

    # 5. повторная синхронизация обновляет уже записанный статус (раньше фиксированный ID 1 это блокировал)
    TRUTH[CID] = conn(True, can_reply=True, can_read_messages=True)
    replies = []
    async def reply(t, *a, **k): replies.append(t)
    msg = SimpleNamespace(from_user=SimpleNamespace(id=111), reply=reply)
    await bot.c_syncbiz(msg); await settle(2)
    st = await state(db); print("resync:", st, replies)
    assert st[0] is True and '"can_read_messages": true' in st[1], st

    # 6. свежее состояние из Telegram важнее устаревшего снимка: событие «включено», а Telegram уже сообщает «выключено»
    TRUTH[CID] = conn(False)
    await bot.on_conn(conn(True), event_update=Update(update_id=uid_hi + 5)); await settle(2)
    st = await state(db); print("refresh-on-send:", st); assert st[0] is False, "побеждает актуальное состояние из Telegram"

    # 7. неверный секрет: 401 -> событие остаётся в очереди
    TRUTH.clear(); good_secret = cs.SECRET; cs.SECRET = "z" * 40
    await bot.on_conn(conn(True), event_update=Update(update_id=random.randint(1, 10**9))); await settle()
    row = await bot.q("SELECT done, attempts FROM biz_outbox ORDER BY id DESC LIMIT 1", one=True)
    assert row["done"] == 0 and row["attempts"] >= 1
    cs.SECRET = good_secret

    # 8. выключенная интеграция ничего не пишет и не падает
    cs.URL = ""; n = await bot.q("SELECT count(*) FROM biz_outbox", one=True)
    await bot.on_conn(conn(True), event_update=Update(update_id=1))
    assert (await bot.q("SELECT count(*) FROM biz_outbox", one=True))[0] == n[0]
    print("E2E BOT SYNC PASSED")

asyncio.run(main())
