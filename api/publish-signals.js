const {safeFetch,requireSameOrigin,enforceRateLimit,requireAAL2IfMFAEnrolled}=require('../lib/security');
const crypto = require("crypto");
const json = (res, status, body) => res.status(status).json(body);
const OWNER_EMAIL = "rajdiwakar89746@gmail.com";

function serviceHeaders(serviceKey) {
  return {
    apikey: serviceKey,
    ...(serviceKey.startsWith("sb_secret_") ? {} : { Authorization: "Bearer " + serviceKey })
  };
}

async function getUser(token, base, anonKey) {
  const response = await safeFetch(base + "/auth/v1/user", {
    headers: { apikey: anonKey, Authorization: "Bearer " + token }
  });
  if (!response.ok) return null;
  return response.json();
}

function matchesSecret(candidate, expected) {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async function publishAlphaSignals(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Vary", "Authorization");

  const base = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SECRET_KEY || "";
  const anonKey = process.env.SUPABASE_ANON_KEY || "";
  if (!base || !serviceKey || !anonKey) {
    return json(res, 503, { ok: false, error: "Service configuration missing" });
  }

  const auth = String(req.headers.authorization || "");
  let user = null;
  if (auth.startsWith("Bearer ")) {
    try {
      user = await getUser(auth.slice(7), base, anonKey);
    } catch (_) {
      user = null;
    }
  }

  if (req.method === "GET") {
    if (!user?.id) return json(res, 401, { ok: false, error: "Login required" });

    try {
      const isOwner = String(user.email || "").toLowerCase() === OWNER_EMAIL;
      if (!isOwner) {
        const headers = serviceHeaders(serviceKey);
        const courseQuery = new URLSearchParams({
          select: "id",
          slug: "eq.alpha-strategy",
          limit: "1"
        });
        const courseResponse = await safeFetch(base + "/rest/v1/courses?" + courseQuery, { headers });
        if (!courseResponse.ok) throw new Error("Could not verify the signal subscription.");
        const courses = await courseResponse.json();
        const courseId = courses[0]?.id;
        if (!courseId) return json(res, 403, { ok: false, error: "Active Alpha Strategy access is required." });

        const entitlementQuery = new URLSearchParams({
          select: "id",
          user_id: "eq." + user.id,
          course_id: "eq." + courseId,
          status: "eq.active",
          or: "(expires_at.is.null,expires_at.gt." + new Date().toISOString() + ")",
          limit: "1"
        });
        const entitlementResponse = await safeFetch(base + "/rest/v1/course_entitlements?" + entitlementQuery, { headers });
        if (!entitlementResponse.ok) throw new Error("Could not verify the signal subscription.");
        const entitlements = await entitlementResponse.json();
        if (!entitlements.length) {
          return json(res, 403, { ok: false, error: "Active Alpha Strategy access is required." });
        }
      }

      const fields = "id,market,symbol,direction,entry_timeframe,signal_time,entry,stop_loss,target_1,target_2,status,strategy_version,telegram_sent_at,target_1_hit_at,target_2_hit_at,stop_loss_hit_at,created_at";
      const query = new URLSearchParams({
        select: fields,
        strategy_version: "eq.alpha_current",
        order: "signal_time.desc",
        limit: "100"
      });
      const response = await safeFetch(base + "/rest/v1/alpha_market_scan_candidates?" + query, {
        headers: serviceHeaders(serviceKey)
      });
      if (!response.ok) throw new Error("Signal store query failed");
      return json(res, 200, { ok: true, signals: await response.json() });
    } catch (error) {
      console.error("Alpha signals read failed.");
      return json(res, 502, { ok: false, error: "Signals are temporarily unavailable" });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return json(res, 405, { ok: false, error: "Method not allowed" });
  }

  const cronSecret = String(req.headers["x-cron-secret"] || "");
  const isAuthorizedCron = matchesSecret(cronSecret, process.env.CRON_SECRET || "");
  const isOwner = String(user?.email || "").toLowerCase() === OWNER_EMAIL;
  if (isOwner && !isAuthorizedCron && !requireSameOrigin(req, res)) return;
  if (!isAuthorizedCron && !isOwner) {
    return json(res, user?.id ? 403 : 401, {
      ok: false,
      error: user?.id ? "Administrator access required" : "Valid administrator login or cron authorization required"
    });
  }

  if (isOwner && !isAuthorizedCron) {
    try {
      if (!(await requireAAL2IfMFAEnrolled(auth.slice(7), base, anonKey))) {
        return json(res, 403, { ok: false, error: "Complete the MFA challenge to publish signals." });
      }
    } catch (_) {
      return json(res, 503, { ok: false, error: "Could not verify MFA status." });
    }
  }

  let rate;
  try { rate = await enforceRateLimit(req, "publish-signals", isAuthorizedCron ? 120 : 30, 60); }
  catch (_) { return json(res, 503, { ok: false, error: "Security rate-limit service is temporarily unavailable" }); }
  if (!rate.allowed) { res.setHeader("Retry-After", String(rate.retryAfterSeconds)); return json(res, 429, { ok: false, error: "Request limit reached" }); }

  const replayPersonal = req.body?.replay_personal === true;
  const candidates = Array.isArray(req.body?.signals) ? req.body.signals : [];
  if (!replayPersonal && !candidates.length) return json(res, 200, { ok: true, posted: 0, duplicates: 0, invalid: 0 });
  if (!replayPersonal && candidates.length > 30) return json(res, 400, { ok: false, error: "Too many candidate signals" });

  const verifiedCandidates = replayPersonal ? [] : candidates.map(item => ({
    symbol: String(item?.symbol || "").toUpperCase(),
    status: String(item?.status || "").toUpperCase(),
    entryTF: String(item?.entryTF || "").toUpperCase(),
    signalTime: Number(item?.signalTime)
  })).filter(item =>
    /^[A-Z0-9]{2,20}USDT$/.test(item.symbol) &&
    ["LONG", "SHORT"].includes(item.status) &&
    ["5M", "15M"].includes(item.entryTF) &&
    Number.isFinite(item.signalTime)
  );
  if (!replayPersonal && !verifiedCandidates.length) {
    return json(res, 200, { ok: true, posted: 0, duplicates: 0, invalid: candidates.length });
  }

  const headers = {
    ...serviceHeaders(serviceKey),
    "Content-Type": "application/json"
  };

  try {
    const keyResponse = await safeFetch(base + "/rest/v1/rpc/alpha_get_scan_key", {
      method: "POST",
      headers,
      body: "{}"
    });
    if (!keyResponse.ok) throw new Error("Could not authorize the Alpha scanner");
    const scanKey = String(await keyResponse.json() || "");
    if (!scanKey) throw new Error("Alpha scanner key is not configured");

    const scanResponse = await safeFetch(base + "/functions/v1/alpha-auto-scanner", {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: "Bearer " + anonKey,
        "Content-Type": "application/json",
        "x-scan-key": scanKey
      },
      body: JSON.stringify(replayPersonal
        ? { trigger: "website", replay_personal: true }
        : { trigger: "website", candidates: verifiedCandidates })
    });
    const result = await scanResponse.json().catch(() => ({}));
    if (!scanResponse.ok || !result.ok) {
      return json(res, 502, {
        ok: false,
        error: result.error || "Alpha Strategy verification or Telegram publishing failed",
        posted: Number(result.posted || 0),
        failed: Number(result.failed || 0),
        errors: Number(result.errors || 0)
      });
    }

    return json(res, 200, {
      ok: true,
      strategy: "alpha_current",
      scanned: Number(result.scanned || 0),
      setups: Number(result.setups || 0),
      posted: Number(result.posted || 0),
      duplicates: Number(result.duplicates || 0),
      skipped: Number(result.skipped || 0),
      replayed: Number(result.replayed || 0),
      invalid: Number(result.failed || 0) + Number(result.errors || 0)
    });
  } catch (error) {
    console.error("Alpha Current Strategy publisher bridge failed.");
    return json(res, 502, { ok: false, error: "Alpha Strategy publisher unavailable" });
  }
};
