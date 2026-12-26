# Otari feedback (Devpost fields)

Fill this in only from what actually happened. Don't invent a problem. If nothing went wrong, give a small friction point you really hit, or an improvement you really wanted.

## Otari account email

[FILL IN: the email on your otari.ai account]

## Problem faced and how Otari could improve (1–2 sentences)

[FILL IN: one real problem, e.g. something about getting a key, the voucher/credits, a model or region, an error message, rate limits, latency, or usage reporting]. [FILL IN: what Otari could change to fix it.]

Shape to follow (example structure, not content): "When I ___, Otari ___, which meant ___. It would help if Otari ___."

## Facts from the repo (for reference, not for pasting as feedback)

- **Default router:** hosted Otari, `https://api.otari.ai/api/v1`. It's both `llm_router.base_url` and `byok_router` in `agent-manifest.json`.
- **Default model:** `alibaba/qwen3.8-flash` (`llm_config.model_name` in `data_flow.hocon`; also `OtariConnect.MODEL` in `runtime/otari-connect.js`).
- **Bring your own key:** the visitor's key is stored only in their browser and sent only to the router they choose (the conformance check verifies this). OpenAI, OpenRouter, Anthropic and other OpenAI-compatible routers also work.
- **Regions:** the runtime tells hosted Otari keys apart by prefix: `otk_` goes to the US gateway, `otk_v1_eu_` to `https://eu.api.otari.ai/api/v1`, because each region's gateway refuses the other's keys (`runtime/ui.js`).
- **Connect with Otari:** the runtime includes an OAuth (PKCE) sign-in that gets a key for the visitor's own Otari workspace without copy-pasting. The site's client ID is its origin, so no app registration is needed (`runtime/otari-connect.js`). [CONFIRM: whether you used or tested this button on the live site.]
- **Usage reporting:** the runtime's meter asks the router for streamed usage (`stream_options.include_usage`). If a router answers HTTP 400 about it, the meter asks once more without it for the rest of the session (`runtime/README.md`). [CONFIRM: whether Otari returned usage in your live runs, which is a possible source of real feedback.]
