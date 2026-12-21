// Паритет с ботом: тексты и подписи кнопок инструкции в Mini App должны совпадать с bot.py (фикстура выгружена из bot.py:
// tests/bot/export_instruction.py). Любое расхождение тестом считается ошибкой.
import { describe, expect, it } from "vitest";
import fx from "./fixtures/bot_instruction.json";
import { OB, type Platform } from "./onboarding";

const ru = OB.ru;
const noEmoji = (s: string) => s.replace(/^[^\s]+ /, "");
const flat = (rows: string[][]) => rows.flat();

describe("инструкция подключения = инструкция в боте", () => {
  it("стартовое сообщение и кнопки", () => {
    expect(fx.home).toBe(`🔗 <b>${noEmoji(ru.homeTitle)}</b>\n<i>${ru.homeSub}</i>\n\n<blockquote>${ru.homeQuote}</blockquote>\n\n<b>${ru.homeAsk}</b>`);
    expect(flat(fx.home_buttons)).toEqual(expect.arrayContaining([ru.platforms.ios.label, ru.platforms.android.label, ru.helpBtn]));
  });
  for (const plat of ["ios", "android"] as Platform[]) {
    it(`шаги ${plat}: 5 шагов, тексты, кнопки, анимации`, () => {
      const steps = ru.platforms[plat].steps;
      expect(fx.steps[plat].length).toBe(steps.length);
      steps.forEach((s, i) => {
        const f = fx.steps[plat][i];
        const head = ru.stepOf(i + 1, steps.length, s.title).replace(/^(\S+) /, "$1 <b>") + "</b>";
        expect(f.text).toBe(`${head}\n<i>${ru.onPlatform(ru.platforms[plat].label)}</i>\n\n<blockquote>${s.quote}</blockquote>`);
        expect(f.copy).toBe(s.copy);
        const btn = flat(f.buttons);
        expect(btn.includes(ru.copyBtn)).toBe(s.copy);
        expect(btn.includes(ru.back)).toBe(true);
        expect(btn.includes(ru.next)).toBe(i < steps.length - 1);
        expect(btn.includes(ru.check)).toBe(i === steps.length - 1);
        expect(f.media).toBe(`${plat}_${i + 1}`);
      });
    });
  }
  it("помощь", () => {
    expect(fx.help).toBe(`❓ <b>${noEmoji(ru.helpTitle)}</b>\n\n${ru.helpIntro}\n${ru.helpItems.map((x, i) => `${i + 1}. ${x}`).join("\n")}\n\n${ru.helpFoot.join("\n")}`);
  });
  it("подключено / отключено", () => {
    expect(fx.connected).toBe(`🔗 <b>${noEmoji(ru.connectedTitle)}</b>\n<i>${ru.connectedSub}</i>\n\n<blockquote>${ru.connectedQuote}</blockquote>\n\n<i>${ru.connectedFoot}</i>`);
    expect(fx.disconnected).toBe(`🔗 <b>${noEmoji(ru.disconnectedTitle)}</b>\n<i>${ru.disconnectedSub}</i>\n\n<blockquote>${ru.disconnectedQuote}</blockquote>\n\n<b>${ru.homeAsk}</b>`);
  });
});
