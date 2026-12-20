import { botEventsConfigFromEnv, createBotEventsHandler } from "../_shared/bot-events.ts";
import { getSql } from "../_shared/db.ts";

Deno.serve(createBotEventsHandler(getSql(), botEventsConfigFromEnv()));
