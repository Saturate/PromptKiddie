import { Hono } from "hono";
import { addIntent, listIntents } from "@promptkiddie/core";

const app = new Hono();

app.post("/engagements/:engagementId/intents", async (c) => {
  const body = await c.req.json();
  const result = await addIntent({ ...body, engagementId: c.req.param("engagementId") });
  return c.json(result, 201);
});

app.get("/engagements/:engagementId/intents", async (c) => {
  return c.json(await listIntents(c.req.param("engagementId")));
});

export default app;
