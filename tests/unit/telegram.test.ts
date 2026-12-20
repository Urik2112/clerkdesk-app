// Независимая проверка алгоритма: подпись строится через node:crypto (не через код проекта).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyInitData } from "../../supabase/functions/_shared/telegram.ts";

const TOKEN = "7000000000:AAFakeTokenForUnitTestsOnly_0123456789ab";
function sign(fields: Record<string, string>): string {
  const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
  const secret = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const hash = createHmac("sha256", secret).update(dcs).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}
const now = 1_800_000_000;
const user = JSON.stringify({ id: 42, first_name: "Test", username: "t", language_code: "en" });

Deno.test("валидная подпись, построенная независимой реализацией, принимается", async () => {
  const r = await verifyInitData(sign({ auth_date: String(now - 10), query_id: "q", user, signature: "abc" }), TOKEN, { maxAgeSec: 3600, nowSec: now });
  assert.ok(r.ok && r.user.id === 42);
});
Deno.test("неверный токен, просрочка, будущее — отклоняются", async () => {
  const good = sign({ auth_date: String(now), user });
  assert.equal((await verifyInitData(good, "1:other", { maxAgeSec: 3600, nowSec: now })).ok, false);
  assert.equal((await verifyInitData(good, TOKEN, { maxAgeSec: 3600, nowSec: now + 3601 })).ok, false);
  assert.equal((await verifyInitData(good, TOKEN, { maxAgeSec: 3600, nowSec: now - 120 })).ok, false);
});
