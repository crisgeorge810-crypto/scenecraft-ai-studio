/**
 * SceneCraft Agnes Video 2.5 Flash bridge.
 * Fail-closed defaults: no generation unless BOTH explicit flags are enabled.
 * This bridge never selects a paid model or falls back to a paid provider.
 */
const AGNES_API = "https://apihub.agnes-ai.com";
const MODEL = "agnes-video-2.5-flash";
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_ORIGINS = new Set([
  "https://crisgeorge810-crypto.github.io",
  "http://localhost:8788",
  "http://127.0.0.1:8788"
]);

function cors(request) {
  const origin = request.headers.get("Origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-SceneCraft-Key",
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
function authorized(request, env) {
  const expected = env.SCENECRAFT_ACCESS_CODE || "";
  const supplied = request.headers.get("X-SceneCraft-Key") || "";
  return Boolean(expected && supplied && supplied === expected);
}
function enabled(env) {
  return env.ENABLE_AGNES_GENERATION === "true" &&
    env.AGNES_FREE_TRIAL_CONFIRMED === "true" &&
    Boolean(env.AGNES_API_KEY) && Boolean(env.SCENECRAFT_ACCESS_CODE);
}
async function agnes(path, init, env) {
  if (!env.AGNES_API_KEY) throw new Error("AGNES_API_KEY is not configured as a Worker secret.");
  const response = await fetch(AGNES_API + path, {
    ...init,
    headers: {
      "Authorization": "Bearer " + env.AGNES_API_KEY,
      "Accept": "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {})
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message || body.detail || body.message || "Agnes AI request failed.");
    error.status = response.status;
    throw error;
  }
  return body;
}
async function handle(request, env) {
  const url = new URL(request.url);
  const headers = cors(request);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

  if (url.pathname === "/health" && request.method === "GET") {
    return json({
      service: "SceneCraft Agnes free-trial bridge",
      provider: "Agnes AI",
      model: MODEL,
      configured: Boolean(env.AGNES_API_KEY),
      mediaStorageConfigured: Boolean(env.MEDIA_BUCKET),
      accessCodeConfigured: Boolean(env.SCENECRAFT_ACCESS_CODE),
      generationEnabled: enabled(env),
      safeMode: !enabled(env),
      resolution: "720P"
    }, 200, headers);
  }

  // Store a private-reference upload in R2 and expose it at an unguessable URL
  // so the provider can fetch it. R2 is a separate Cloudflare service/quota.
  if (url.pathname === "/media" && request.method === "POST") {
    if (!authorized(request, env)) return json({ error: "Enter the private SceneCraft access code configured by the Worker owner." }, 401, headers);
    if (!env.MEDIA_BUCKET) return json({ error: "Cloudflare R2 binding MEDIA_BUCKET is missing. Image-to-video is unavailable until it is configured." }, 503, headers);
    const mime = request.headers.get("Content-Type") || "";
    const ext = ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[mime];
    if (!ext) return json({ error: "Use a JPG, PNG or WebP reference photo." }, 415, headers);
    const length = Number(request.headers.get("Content-Length") || 0);
    if (length > MAX_IMAGE_BYTES) return json({ error: "Reference photo must be 8 MB or smaller." }, 413, headers);
    const bytes = await request.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > MAX_IMAGE_BYTES) return json({ error: "Reference photo is empty or exceeds 8 MB." }, 413, headers);
    const id = crypto.randomUUID();
    await env.MEDIA_BUCKET.put(id, bytes, {
      httpMetadata: { contentType: mime, cacheControl: "public, max-age=3600" },
      customMetadata: { extension: ext }
    });
    return json({ imageUrl: url.origin + "/media/" + id }, 201, headers);
  }

  const mediaMatch = url.pathname.match(/^\/media\/([0-9a-f-]{36})$/i);
  if (mediaMatch && request.method === "GET") {
    if (!env.MEDIA_BUCKET) return json({ error: "Media storage is not configured." }, 503, headers);
    const object = await env.MEDIA_BUCKET.get(mediaMatch[1]);
    if (!object) return json({ error: "Reference image expired or not found." }, 404, headers);
    const responseHeaders = new Headers(headers);
    object.writeHttpMetadata(responseHeaders);
    responseHeaders.set("Cache-Control", "public, max-age=3600");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    return new Response(object.body, { headers: responseHeaders });
  }

  if (url.pathname === "/generate" && request.method === "POST") {
    if (!authorized(request, env)) return json({ error: "Enter the private SceneCraft access code configured by the Worker owner." }, 401, headers);
    if (!enabled(env)) {
      return json({ error: "Generation is locked. Configure the Agnes secret and explicitly confirm the provider's $0 trial price before enabling it." }, 403, headers);
    }
    const body = await request.json();
    const mode = body.mode === "reference" ? "reference" : body.mode === "text" ? "text" : "";
    if (!mode) return json({ error: "Choose text-to-video or image-to-video." }, 400, headers);
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (prompt.length < 3 || prompt.length > 3000) return json({ error: "Prompt must contain 3–3,000 characters." }, 400, headers);
    const seconds = String(body.seconds || "5");
    if (!/^(4|5|6|7|8|9|10|11|12)$/.test(seconds)) return json({ error: "Clip length must be between 4 and 12 seconds." }, 400, headers);
    const aspect = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"].includes(body.aspect_ratio) ? body.aspect_ratio : "16:9";
    const finalPrompt = mode === "reference" ? "Use <Picture 1> as the visual reference. Preserve the subject’s identity, facial features, complexion and overall appearance. " + prompt : prompt;
    const payload = { model: MODEL, prompt: finalPrompt, seconds, mode, size: "720P", aspect_ratio: aspect, n: 1 };
    if (mode === "reference") {
      let imageUrl;
      try { imageUrl = new URL(body.image_url); } catch { return json({ error: "Upload a reference photo first." }, 400, headers); }
      if (imageUrl.origin !== url.origin || !/^\/media\/[0-9a-f-]{36}$/i.test(imageUrl.pathname)) {
        return json({ error: "Reference photo must be uploaded through this SceneCraft Worker." }, 400, headers);
      }
      payload.images = [imageUrl.toString()];
    }
    const result = await agnes("/v1/videos", { method: "POST", body: JSON.stringify(payload) }, env);
    const videoId = result.video_id;
    if (!videoId) return json({ error: "Provider did not return a video_id. No result can be polled.", providerResponse: result }, 502, headers);
    return json({ video_id: videoId, status: result.status || "queued", model: MODEL, size: "720P", seconds }, 202, headers);
  }

  if (url.pathname === "/status" && request.method === "GET") {
    if (!authorized(request, env)) return json({ error: "Enter the private SceneCraft access code configured by the Worker owner." }, 401, headers);
    if (!env.AGNES_API_KEY) return json({ error: "AGNES_API_KEY is not configured." }, 503, headers);
    const videoId = url.searchParams.get("video_id") || "";
    if (!/^[A-Za-z0-9_-]{4,160}$/.test(videoId)) return json({ error: "A valid video_id is required." }, 400, headers);
    const result = await agnes("/agnesapi?video_id=" + encodeURIComponent(videoId) + "&model_name=" + encodeURIComponent(MODEL), { method: "GET" }, env);
    return json({
      video_id: videoId,
      status: result.status || "processing",
      progress: Number(result.progress || 0),
      url: result.status === "completed" ? (result.url || null) : null,
      error: result.status === "failed" ? (result.error || "Video generation failed.") : null
    }, 200, headers);
  }

  return json({ error: "Route not found." }, 404, headers);
}
export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    if (origin && !ALLOWED_ORIGINS.has(origin)) return json({ error: "Origin not allowed." }, 403, cors(request));
    try { return await handle(request, env); }
    catch (error) {
      return json({ error: error.message || "Unexpected provider error." }, error.status || 500, cors(request));
    }
  }
};
