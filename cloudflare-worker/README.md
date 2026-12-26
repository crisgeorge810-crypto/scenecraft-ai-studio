# SceneCraft Cloudflare video proxy

This Worker keeps the Magic Hour API key on the server. It supports account checks, non-billable credit estimates, text-to-video and image-to-video job submission, and project status checks.

## Safety defaults
- Generation is OFF by default (ENABLE_GENERATION = false).
- The initial test is restricted to LTX 2.5, 480p, 5 seconds, audio off.
- A job is rejected if the estimated credits exceed MAX_CREDITS_PER_JOB (default 120), the balance is too low, or Auto Reload is active.
- Every generation request must carry confirmCredits: true; this is a second confirmation gate, not a free-generation guarantee.
- Do not enable generation for a public app until user authentication / abuse protection is in place.
- Never commit API keys or place them in frontend JavaScript.

## Deploy from the Cloudflare dashboard
1. Sign in to Cloudflare and open Workers & Pages.
2. Choose Create application, then Create Worker.
3. Name it scenecraft-magic-hour-proxy.
4. Open Edit code and replace the starter code with the contents of src/index.js.
5. In Settings, Variables and Secrets, add a secret named MAGIC_HOUR_API_KEY. Paste the key directly into Cloudflare's secret field, not into ChatGPT or GitHub.
6. Add text variable ENABLE_GENERATION with value false.
7. Add text variable MAX_CREDITS_PER_JOB with value 120.
8. Deploy. The Worker URL will look like https://scenecraft-magic-hour-proxy.your-subdomain.workers.dev.
9. Open the Worker URL followed by /health. It should report configured: true and generationEnabled: false.
10. Test /account and the non-billable /estimate route only. Do not enable generation until the app has proper user authentication.

## Routes
- GET /health: checks deployment and safe-mode flags; never returns the API key.
- GET /account: reads Magic Hour credits and Auto Reload status.
- POST /estimate: non-billable estimate; JSON body with tool text-to-video or image-to-video and endSeconds 5.
- POST /image-upload-url: obtains a short-lived Magic Hour upload URL for a JPG, PNG or WebP image.\n- PUT /image-upload?url=...: streams the selected image to the signed URL without decoding it inside the Worker.\n- POST /generate: disabled unless explicitly enabled in Worker variables; checks balance, estimate, Auto Reload and explicit confirmation before submitting.
- GET /projects/:id: checks a submitted project's status.

## Important
Cloudflare Workers Free includes 100,000 requests/day and 10 ms CPU per request according to Cloudflare's published limits. Magic Hour generation is separately billed in credits; Cloudflare hosting being free does not make AI generation free.
