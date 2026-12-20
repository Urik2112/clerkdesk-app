import { configFromEnv, createApiHandler } from "../_shared/api.ts";
import { getSql } from "../_shared/db.ts";

Deno.serve(createApiHandler(getSql(), configFromEnv()));
