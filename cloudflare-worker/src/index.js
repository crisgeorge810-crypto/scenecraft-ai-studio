/**
 * SceneCraft private-beta proxy for Magic Hour.
 * Safe default: generation is OFF until ENABLE_GENERATION=true is set
 * as a Cloudflare Worker variable. Never put provider keys in browser code.
 */
const API = "https://api.magichour.ai";
const ALLOWED_ORIGINS = new Set([
  "https://crisgeorge810-crypto.github.io",
  "http://localhost:8788",
  "http://127.0.0.1:8788"
]);
const MODEL = "ltx-2.5";
const RESOLUTION = "480p";
const MAX_SECONDS = 5;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function cors(request) {
  const origin = request.headers.get("Origin") || "";
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : "null";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}
function json(data, status, headers) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers }
  });
}
async function mh(env, path, init = {}) {
  if (!env.MAGIC_HOUR_API_KEY) throw new Error("Magic Hour API key is not configured in Cloudflare.");
  const response = await fetch(API + path, {
    ...init,
    headers: {
      "Authorization": "Bearer " + env.MAGIC_HOUR_API_KEY,
      "Accept": "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.message || body.code || "Magic Hour request failed.");
    error.status = response.status;
    error.details = body;
    throw error;
  }
  return body;
}
async function account(env) {
  const data = await mh(env, "/v1/account");
  return {
    credits: Number(data.credits || 0),
    tier: data.tier || "unknown",
    autoReload: data.auto_reload?.status || "unknown"
  };
}
function allowedOptions(body) {
  const tool = body.tool;
  if (!["text-to-video", "image-to-video"].includes(tool)) {
    throw new Error("Only text-to-video and image-to-video are enabled.");
  }
  const seconds = Number(body.endSeconds || MAX_SECONDS);
  if (seconds !== MAX_SECONDS) throw new Error("Private beta is limited to 5-second clips.");
  if (body.model && body.model !== MODEL) throw new Error("Only the LTX 2.5 model is allowed in this budget-limited test.");
  if (body.resolution && body.resolution !== RESOLUTION) throw new Error("Only 480p is enabled in the budget-limited test.");
  if (typeof body.prompt !== "string" || body.prompt.trim().length < 3 || body.prompt.length > 3000) {
    throw new Error("Enter a scene prompt between 3 and 3,000 characters.");
  }
  if (tool === "image-to-video" && !body.imageBase64) throw new Error("Choose a reference photo first.");
  return { tool, seconds, prompt: body.prompt.trim() };
}
async function estimate(env, tool, seconds) {
  const qs = new URLSearchParams({
    tool, end_seconds: String(seconds), model: MODEL, resolution: RESOLUTION, audio: "false"
  });
  return mh(env, "/v1/estimate/video?" + qs.toString());
}
async function uploadImage(env, body) {
  const mime = body.imageMime;
  const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[mime];
  if (!ext) throw new Error("Reference photo must be JPG, PNG or WebP.");
  const raw = String(body.imageBase64).replace(/^data:[^,]+,/, "");
  const estimatedBytes = Math.floor(raw.length * 3 / 4);
  if (!raw || estimatedBytes > MAX_IMAGE_BYTES) throw new Error("Reference photo must be no larger than 8 MB.");
  const urls = await mh(env, "/v1/files/upload-urls", {
    method: "POST",
    body: JSON.stringify({ items: [{ type: "image", extension: ext }] })
  });
  const item = urls.items?.[0];
  if (!item?.upload_url || !item?.file_path) throw new Error("Magic Hour did not return an image upload URL.");
  const binary = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
  const put = await fetch(item.upload_url, {
    method: "PUT",
    headers: { "Content-Type": mime },
    body: binary
  });
  if (!put.ok) throw new Error("The reference photo could not be uploaded.");
  return item.file_path;
}
async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (url.pathname === "/health" && request.method === "GET") {
    return json({
      service: "SceneCraft Magic Hour proxy",
      configured: Boolean(env.MAGIC_HOUR_API_KEY),
      generationEnabled: env.ENABLE_GENERATION === "true",
      safeMode: env.ENABLE_GENERATION !== "true"
    }, 200, cors(request));
  }
  if (!env.MAGIC_HOUR_API_KEY) return json({ error: "Add MAGIC_HOUR_API_KEY as a Cloudflare Worker secret first." }, 503, cors(request));
  try {
    if (url.pathname === "/account" && request.method === "GET") {
      return json(await account(env), 200, cors(request));
    }
    if (url.pathname === "/estimate" && request.method === "POST") {
      const body = await request.json();
      const tool = body.tool;
      if (!["text-to-video", "image-to-video"].includes(tool)) throw new Error("Choose text-to-video or image-to-video.");
      const seconds = Number(body.endSeconds || MAX_SECONDS);
      if (seconds !== MAX_SECONDS) throw new Error("Estimate is restricted to 5 seconds in this beta.");
      const [cost, acct] = await Promise.all([estimate(env, tool, seconds), account(env)]);
      return json({
        tool, model: MODEL, resolution: RESOLUTION, seconds,
        estimatedCredits: Number(cost.estimated_credits || 0),
        creditsAvailable: acct.credits,
        autoReload: acct.autoReload,
        canAfford: Number(cost.estimated_credits || 0) > 0 && acct.credits >= Number(cost.estimated_credits || 0) && acct.autoReload !== "active"
      }, 200, cors(request));
    }
    if (url.pathname === "/generate" && request.method === "POST") {
      if (env.ENABLE_GENERATION !== "true") {
        return json({ error: "Generation is deliberately disabled. First test the account and estimate safely." }, 403, cors(request));
      }
      const body = await request.json();
      if (body.confirmCredits !== true) throw new Error("A separate explicit credit confirmation is required.");
      const options = allowedOptions(body);
      const [cost, acct] = await Promise.all([
        estimate(env, options.tool, options.seconds),
        account(env)
      ]);
      const required = Number(cost.estimated_credits || 0);
      const ceiling = Number(env.MAX_CREDITS_PER_JOB || 120);
      if (!required || required > ceiling) throw new Error("The estimate exceeds the configured per-job credit ceiling. No job was submitted.");
      if (acct.autoReload === "active") throw new Error("Auto Reload is active. Disable it in Magic Hour before generation.");
      if (acct.credits < required) throw new Error("Not enough credits. No job was submitted.");
      let endpoint = "/v1/text-to-video";
      const payload = {
        name: "SceneCraft AI Studio clip",
        end_seconds: options.seconds,
        aspect_ratio: ["16:9", "9:16", "1:1"].includes(body.aspectRatio) ? body.aspectRatio : "16:9",
        model: MODEL, resolution: RESOLUTION, audio: false,
        style: { prompt: options.prompt }
      };
      if (options.tool === "image-to-video") {
        const filePath = await uploadImage(env, body);
        endpoint = "/v1/image-to-video";
        payload.assets = { image_file_path: filePath };
      }
      const result = await mh(env, endpoint, { method: "POST", body: JSON.stringify(payload) });
      return json({
        id: result.id,
        creditsCharged: Number(result.credits_charged || required),
        estimatedCredits: required,
        status: "submitted"
      }, 200, cors(request));
    }
    const projectMatch = url.pathname.match(/^\/projects\/([A-Za-z0-9_-]+)$/);
    if (projectMatch && request.method === "GET") {
      const result = await mh(env, "/v1/video-projects/" + encodeURIComponent(projectMatch[1]));
      return json(result, 200, cors(request));
    }
    return json({ error: "Route not found." }, 404, cors(request));
  } catch (error) {
    return json({
      error: error.message || "Unexpected error.",
      code: error.details?.code || null
    }, error.status || 400, cors(request));
  }
}
export default {
  fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed." }, 403, cors(request));
    return handle(request, env);
  }
};
