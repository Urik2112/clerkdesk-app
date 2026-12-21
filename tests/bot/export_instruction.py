"""Выгружает тексты и подписи кнопок инструкции подключения из bot.py в JSON (фикстура для теста паритета frontend).
Запуск: BOT_DIR=<каталог бота> DATABASE_URL=postgresql://x BOT_TOKEN=1:x python3 tests/bot/export_instruction.py > frontend/src/fixtures/bot_instruction.json"""
import json, os, sys
sys.path.insert(0, os.environ["BOT_DIR"])
os.environ.setdefault("BOT_TOKEN", "123456:TEST")
import bot

def labels(kb):
    return [[b.text for b in row] for row in kb.inline_keyboard]

out = {"home": bot.ob_home()[0], "home_buttons": labels(bot.ob_home()[1]), "help": bot.OB_HELP,
       "connected": bot.ob_connected()[0], "disconnected": bot.ob_disconnected()[0], "steps": {}}
for plat in ("ios", "android"):
    name, steps = bot.OB_STEPS[plat]
    out["steps"][plat] = []
    for i in range(len(steps)):
        text, kb, media = bot.ob_step(plat, i)
        out["steps"][plat].append({"text": text, "buttons": labels(kb), "media": media, "copy": steps[i][2]})
print(json.dumps(out, ensure_ascii=False, indent=1))
