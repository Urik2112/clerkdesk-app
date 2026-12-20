import type { Sql } from "./db.ts";

const verified = new WeakSet<object>();

/** Отказывается работать, если функция подключена не отдельной ролью с минимальными правами.
 *  Проверяется один раз на соединение: не суперпользователь, нет обхода RLS, нет прямого доступа к таблицам app,
 *  нет права вызова административной app.set_user_blocked. Иначе — ошибка, и все запросы получают 500. */
export async function ensureLimitedRole(sql: Sql): Promise<void> {
  if (verified.has(sql)) return;
  const [r] = await sql`
    select current_user::text as u, ro.rolsuper, ro.rolbypassrls, ro.rolcreaterole,
           has_table_privilege(current_user, 'app.users', 'select') as t_users,
           has_table_privilege(current_user, 'app.sessions', 'select') as t_sessions,
           has_function_privilege(current_user, 'app.set_user_blocked(bigint,boolean)', 'execute') as admin_fn
    from pg_roles ro where ro.rolname = current_user`;
  const bad = !r || r.rolsuper || r.rolbypassrls || r.rolcreaterole || r.t_users || r.t_sessions || r.admin_fn ||
    ["postgres", "service_role", "supabase_admin", "authenticator"].includes(r.u);
  if (bad) {
    console.error(JSON.stringify({ evt: "role_guard_failed", role: r?.u ?? null }));
    throw new Error("role_not_limited");
  }
  verified.add(sql);
}
