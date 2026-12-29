# SceneCraft — Agnes free-trial video bridge

This Worker adds text-to-video and image-reference-to-video using **only** `agnes-video-2.5-flash`. It never selects the paid `agnes-video-2.5` model and has no paid-provider fallback.

## Important ₦0 limitation

Agnes' official documentation currently lists Video 2.5 Flash at a **$0/second trial price**, but explicitly says this is a limited-time promotion and lists a normal price of $0.025/second. This is therefore **not a permanent or guaranteed free service**. The application cannot independently guarantee that a provider will never change its pricing.

Before enabling generation:
- Create an Agnes free/default API key only. Do not subscribe to Token Plan or add payment details.
- In the Agnes console, confirm the current trial price for `agnes-video-2.5-flash` is still $0 and that the account has no paid balance or automatic top-up.
- If the price is no longer $0, do not enable this integration. Keep generation disabled.
- Do not share the API key in GitHub, this chat, or frontend settings.

If absolute no-charge operation is required regardless of provider policy changes, leave cloud generation disabled and use a local model on your own GPU computer instead.

## Cloudflare setup

1. Create a Cloudflare Worker named `scenecraft-agnes-video`.
2. Paste `src/index.js` into the Worker editor and deploy it.
3. Add a Worker secret named `AGNES_API_KEY` (paste the key directly into Cloudflare).
4. Add a Worker secret named `SCENECRAFT_ACCESS_CODE` containing a long private passphrase that only you know. Enter the same passphrase in SceneCraft. Do not share it.
5. Add text variables:
   - `ENABLE_AGNES_GENERATION` = `false`
   - `AGNES_FREE_TRIAL_CONFIRMED` = `false`
6. Create an R2 bucket named `scenecraft-media`, then bind it to this Worker using the variable name `MEDIA_BUCKET`. Image-to-video uploads require this binding. R2 has its own quotas and account requirements; check the current Cloudflare free allowance before enabling it.
7. Keep both generation flags set to `false` until the Agnes console has been checked.
8. Open `https://YOUR-WORKER.workers.dev/health`. Confirm the model is `agnes-video-2.5-flash`, safeMode is true, and the media storage binding is configured.

## Explicit enablement

Only after independently confirming the $0 promotion and no billing method/paid balance, set both:
- `ENABLE_AGNES_GENERATION` = `true`
- `AGNES_FREE_TRIAL_CONFIRMED` = `true`

These are deliberate manual gates, not a guarantee against a provider changing its price. The Worker sends only one Flash-model job per user action, never retries a failed job automatically, and never switches to a paid model.

## App configuration

In SceneCraft's AI Video Studio, enter the Worker URL and your private access code, then tap **Save & test connection**. The browser stores the Worker URL and access code locally on that device. The Agnes API key remains in the Worker secret. Protect the device and do not share the access code.

## Supported generation

- Text-to-video and single-image reference-to-video.
- 4–12 seconds per clip.
- 720P only; supported aspect ratios are 16:9, 9:16, 1:1, 4:3, 3:4 and 21:9.
- Image input: JPG, PNG or WebP, up to 8 MB.
- Generated video is returned by the provider URL. Provider availability, queue time, output retention and free-trial eligibility are outside SceneCraft's control.

## Routes

- `GET /health`: safe configuration check.
- `POST /media`: stores a reference image in the configured R2 bucket.
- `GET /media/:id`: temporary public image URL for the provider.
- `POST /generate`: submits one Flash-only task, disabled by default.
- `GET /status?video_id=...`: checks task status.

## Privacy and costs

Reference images are copied to the configured R2 bucket so the video provider can fetch them. They are not sent until the user submits an image-to-video job. Configure bucket lifecycle deletion in Cloudflare if you want automatic cleanup. Cloudflare Workers/R2 quotas and Agnes trial terms can change; exceeding Cloudflare free allowances may incur charges. Do not deploy or enable if this conflicts with the strict ₦0 requirement.
