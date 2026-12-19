import {
  RelayEngine,
  createD1Storage,
  handleAppRequest,
  sha256Hex,
  type D1Like,
} from "@relaywire/core";

interface RelaySecrets {
  RELAYWIRE_ADMIN_TOKEN: string;
  RELAYWIRE_MASTER_SECRET: string;
  RELAYWIRE_PUBLIC_URL?: string;
}

type WorkerEnv = Env & RelaySecrets;

async function engineFromEnv(env: WorkerEnv): Promise<RelayEngine> {
  const storage = createD1Storage(env.DB as unknown as D1Like);
  await storage.migrate();
  const engine = new RelayEngine({
    storage,
    masterSecret: env.RELAYWIRE_MASTER_SECRET,
  });
  await engine.bootstrapAdmin(env.RELAYWIRE_ADMIN_TOKEN);
  await storage.setMeta("admin_token_hash", await sha256Hex(env.RELAYWIRE_ADMIN_TOKEN));
  return engine;
}

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    const engine = await engineFromEnv(env);
    const publicUrl = env.RELAYWIRE_PUBLIC_URL ?? new URL(request.url).origin;
    const response = await handleAppRequest(request, {
      engine,
      publicUrl,
      assets: env.ASSETS,
    });
    ctx.waitUntil(engine.sweep());
    return response;
  },

  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    const engine = await engineFromEnv(env);
    ctx.waitUntil(engine.sweep());
  },
} satisfies ExportedHandler<WorkerEnv>;
