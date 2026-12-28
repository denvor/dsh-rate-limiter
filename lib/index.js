import { Config, resolveConfig } from "./config.js";
import { RateLimiter } from "./limiter.js";
import { installRateLimiterSettings } from "./settings.js";
import { RateLimiterConfigGateway, rateLimiterTypertContribution } from "./gateway.js";
import { appendFileSync } from "node:fs";
const name = "rate-limiter";
// 临时诊断（v0.4.1）：抓每次请求读到的值与桶重建次数，定位后移除。
const DIAG = "D:/work/dsh/rl-diag.jsonl";
function diag(o) {
  try {
    appendFileSync(DIAG, JSON.stringify({ ...o, at: new Date().toISOString() }) + "\n");
  } catch (e) {
  }
}
function apply(ctx, config = {}) {
  const bridge = installRateLimiterSettings(ctx, config);
  try {
    new RateLimiterConfigGateway(ctx, bridge);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("has been registered")) {
      throw error;
    }
    ctx.logger("rate-limiter").debug(
      "rate-limiter gateway already registered \u2014 no gateway on this fiber (multi-fiber dedupe)"
    );
  }
  ctx.inject(["typert"], (tctx) => {
    try {
      const typert = tctx.typert;
      return typert.register(rateLimiterTypertContribution());
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("already registered")) {
        throw error;
      }
      tctx.logger("rate-limiter").debug(
        "rate-limiter typert endpoints already registered \u2014 no endpoints on this fiber (multi-fiber dedupe)"
      );
      return () => {
      };
    }
  });
  let limiter = null;
  let signature = "";
  function current() {
    let resolved;
    try {
      resolved = resolveConfig(bridge.source());
    } catch {
      return limiter;
    }
    if (!resolved.enabled) {
      limiter = null;
      signature = "";
      return null;
    }
    const next = JSON.stringify(resolved.providers);
    if (next !== signature) {
      diag({ ev: "bucket", prev: signature, next, enabled: resolved.enabled });
      signature = next;
      limiter = new RateLimiter(resolved.providers);
    }
    return limiter;
  }
  ctx.effect(
    () => ctx.on(
      "agent/request",
      async ({ signal }, next) => {
        const callConfig = await next();
        const before = signature;
        const began = Date.now();
        await current()?.wait(callConfig.provider, signal);
        diag({
          ev: "request",
          provider: callConfig.provider,
          sig: before,
          waitedMs: Date.now() - began
        });
        return callConfig;
      }
    ),
    "rate-limiter: agent/request hook"
  );
  ctx.effect(
    () => bridge.onChange(() => {
      current();
    }),
    "rate-limiter: refresh limiter on settings change"
  );
}
export {
  Config,
  apply,
  name,
  resolveConfig
};
