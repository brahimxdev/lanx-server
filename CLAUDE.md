@AGENTS.md

## Hard rules

- Never commit on `main`; create a `<type>/<scope>/<task>` branch first.
- Never push or open a PR unless the user asks.
- Never read `docs/foundation/00-rules-digest.md`; read `docs/foundation/04-code-conventions.md` instead.
- Never write `.bru` files; the Bruno collection in `lanx-api/` is OpenCollection YAML.
- Never stop processes with `pkill`; kill the PID you started, or the process on its port.
- Never run `drizzle-kit push`; change the schema through migrations.
