# Security configuration

This is a single-operator studio. Production studio pages and processing APIs
require HTTP Basic login. Local development requests from `localhost`,
`127.0.0.1`, or `::1` do not require HTTP Basic login because the embedded
development browser cannot complete that challenge. Missing production
configuration returns 503 rather than enabling public access. Use HTTPS in
production.

For temporary local production-build proof captures, start the frontend with
`STUDIO_LOCAL_PROOF_NO_LOGIN=1` and bind Next.js to `127.0.0.1`. This opt-in flag
skips login only for loopback GET/HEAD requests to `/`, `/ambient-proof`, and
the local proof poster/beat assets. Processing APIs and non-loopback hosts
still require login. Keep the flag out of deployment settings and `.env.local`;
restart without it to restore the local page login.

Set these server-only variables in the frontend deployment and `.env.local` for
local development:

- `STUDIO_USER`: defaults to `studio`.
- `STUDIO_PASSWORD`: a unique password of at least 7 characters.
- `BLOB_STORE_HOSTNAME`: exact private store hostname, for example
  `abc123.private.blob.vercel-storage.com`.
- `BLOB_READ_WRITE_TOKEN` and `GROQ_API_KEY` for transcription.
- `EXPORT_SUPABASE_SERVICE_ROLE_KEY` and `KAGGLE_API_TOKEN` for cloud exports.

Generate passwords with a password manager or `openssl rand -hex 32`. Never
prefix these names with `NEXT_PUBLIC_`.

`STUDIO_PUBLIC=1` opens only the editor page and its fonts and license files
without a login. Every API route, proof page and developer page still requires the
password. The address in `STUDIO_SIGN_IN_PATH` opens the password box; without
it, nobody can sign in to a public studio. Hiding that address is only a
convenience, so still use a long password. `/api/access` reports only whether the
current visitor is the owner. Any other value keeps the site private.

`/api/local-export` renders on the computer that runs the studio. It answers only
on `localhost`, only to requests from the studio page itself, and never on Vercel.

Beat detection runs in the browser and sends nothing to a server. Unknown API
paths return 404, and production `/dev/` pages are unavailable.

Uploads use non-overwritable UUID paths under `transcription/`. URL validation
restricts reading/deletion to that namespace in the configured private store;
redirects are rejected. This is a shared operator trust boundary, not multi-user
ownership isolation. The SDK verifies Blob completion webhook signatures.

Transcription has stream-size limits and deadlines. Burst limits are per process,
so configure deployment-wide request quotas and login throttling in the hosting
gateway for a public deployment.

Temporary transcription audio is deleted after success/failure, with a browser
cleanup fallback. A browser closing during upload or a storage outage can still
leave an orphan. Run `node --env-file=.env.local scripts/cleanup-transcription-blobs.mjs`
from `apps/frontend` to preview expired (older than 24 hours) uploads. Add `--delete`
only to perform deletion; schedule that command in your deployment's job runner.
The script does not inspect or delete other namespaces. Do not run cleanup against
an unrelated store.

Chrome profiles created by the test scripts can hold cookies and private activity.
Git ignores them. Keep it that way.

Regression checks:

```text
cd apps/frontend
npm run test:security
```
