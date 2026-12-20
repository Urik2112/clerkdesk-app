import postgres from "npm:postgres@3.4.5";

export type Sql = ReturnType<typeof postgres>;

let client: Sql | null = null;

/** Подключение ОБЯЗАТЕЛЬНО выполняется отдельной ролью clerkdesk_api (миграция 0004) через секрет APP_DB_URL.
 *  Резервного перехода на SUPABASE_DB_URL (роль postgres) нет. Дополнительно _shared/role-guard.ts проверяет права роли. */
export function getSql(): Sql {
  if (!client) {
    const url = Deno.env.get("APP_DB_URL");
    if (!url) throw new Error("APP_DB_URL is required (connection string of role clerkdesk_api)");
    // prepare:false — совместимость с пулером в режиме transaction; max:1 — один экземпляр функции = одно соединение.
    client = postgres(url, { max: 1, prepare: false, connect_timeout: 10, idle_timeout: 20 });
  }
  return client;
}
