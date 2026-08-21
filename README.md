# Bambera

A RAG assistant for operational staff handbooks. Someone on shift asks a
question in their own language and gets the answer out of the handbook in a
few seconds, instead of stopping to find the right page while a queue builds
up at the counter.

Built by [KettenKI](https://kettenki.com). Originally developed and tested for
three months with the team at Lumis Kaffeebar in Bern; this repo is the
product extracted from that work, with everything client specific moved out of
the code.

## What is in here

```
backend/
  index.mjs         Lambda handler — retrieval, prompt, Bedrock call
  config.mjs        env vars + per-client config loading and validation
frontend/
  index.html        single page app
  script.js         app logic
  styles.css        design
  mock.js           canned-answer mode for demos
  config.example.js per-client frontend config template
clients/example/
  assistant.json    per-client backend config template
  knowledge-base/   format of the handbook JSON files
```

## How a client is configured

There are exactly three places client specific things live, and none of them
is source code:

| What | Where | Example |
|---|---|---|
| Infrastructure and model | Lambda environment variables | `BAMBERA_KB_BUCKET`, `BAMBERA_BEDROCK_MODEL_ID` |
| Identity, handbook layout, routing keywords, allergen properties | `assistant.json` in the client's bucket | `clients/example/assistant.json` |
| Endpoint, naming, starter questions | `frontend/config.js` | `frontend/config.example.js` |

The handbook content itself is a set of JSON files in the same bucket. See
`clients/example/knowledge-base/README.md` for the format.

Client knowledge bases are never committed here. They are the client's
operational data and typically contain staff names, private phone numbers and
supplier contacts. They belong in the client's bucket and nowhere else — the
`.gitignore` is set up to keep them out by accident as well as on purpose.

## Deploying for a new client

1. **Bucket.** Create a private S3 bucket for the client, block all public
   access, and upload their handbook JSON files.

2. **`assistant.json`.** Copy `clients/example/assistant.json`, fill in the
   client's name and location, list their handbook files under
   `sections.core` and `sections.contextual`, and give each contextual section
   the keywords that should pull it into a prompt. Upload it to the bucket
   root. Editing it later takes effect within `BAMBERA_CACHE_TTL_MS` — no
   redeploy.

3. **Backend.** Deploy `backend/` as a Node.js Lambda with
   `@aws-sdk/client-s3` and `@aws-sdk/client-bedrock-runtime`, handler
   `index.handler`. Set the environment variables from `.env.example`. Give
   its execution role `s3:GetObject` on the bucket (plus `s3:PutObject` if you
   turn query logging on) and `bedrock:InvokeModel` on the model.

4. **Auth.** Bambera expects a separate login endpoint that takes
   `{username, password}` and returns `{token, expiresIn}`; the app then sends
   `Authorization: Bearer <token>` on every question. That endpoint is not in
   this repo — credentials are per client and belong in Secrets Manager, never
   in the frontend or in an environment variable here.

5. **API Gateway.** Expose `/ask` (this Lambda) and `/login` (the auth
   Lambda). Set `BAMBERA_ALLOWED_ORIGIN` to the origin actually serving the
   frontend rather than leaving it at `*`.

6. **Frontend.** Copy `frontend/config.example.js` to `frontend/config.js`,
   set `clientId`, `basePath`, the API base URL and the client's naming and
   starter questions. Serve `frontend/` as static files.

7. **Check the allergen path before handing it over.** Ask about every
   property in `propertyFilter.properties` and confirm the answers match the
   booleans in the data. This is the part where a wrong answer has real
   consequences.

Nothing in steps 1 to 7 touches application logic. If a new client needs a
code change, that is a signal something client specific leaked back into the
source.

## Local development

Mock mode runs the frontend with no AWS at all:

```bash
cp frontend/config.example.js frontend/config.js
# set mockEnabled: true in config.js
cp frontend/mock-responses.example.js frontend/mock-responses.js
cd frontend && python -m http.server 8010
```

## Design notes

**Core plus contextual retrieval.** The sections that answer most questions go
into every prompt. Everything else is pulled in by keyword. An earlier version
routed every section by keyword and misfired often enough to matter; sending
the core unconditionally cost a few thousand tokens and removed a class of
bug.

**Booleans are the only truth for allergens.** When a question asks whether
something is vegan or gluten free, the code filters the product data down to
the items where that field is `true` and tells the model to mention only
those. The model is explicitly forbidden from inferring the property from the
ingredient list. Guessing from ingredients is exactly the kind of plausible,
confident, wrong answer that makes an assistant unsafe in a kitchen.

**Query logging is off by default.** The logs contain what staff asked, which
is not automatically the operator's to keep. Turning it on is a deliberate
per-client decision.
