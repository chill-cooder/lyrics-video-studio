# Security policy

## Reporting a problem

Please do not open a public issue. Use **Report a vulnerability** under this repository's [Security tab](https://github.com/redbull990145-blip/lyrics-video-studio/security), and include the steps to reproduce it.

Only the latest version of `main` receives fixes.

## Running your own copy

- Keep real keys in `.env.local` or your host's settings. Git ignores every `.env` file except the examples.
- Never put a secret in a variable that starts with `NEXT_PUBLIC_`. Those are sent to the browser.
- If a key is ever committed, revoke it first. Deleting the commit is not enough.

[docs/security.md](docs/security.md) explains how login, uploads and exports are protected.
