---
name: sync-bruno
description: Add the API's HTTP endpoints to the lanx-api Bruno collection (lanx-api/, OpenCollection YAML), one request file per route, in the style of the existing auth and files requests. Finds routes in src/modules/**/*.controller.ts that have no request yet and fixes requests whose method, path or body no longer match the code. Use when asked to add endpoints to Bruno, sync or update the Bruno collection, or "add the /me routes to lanx-api".
argument-hint: "[module or route, e.g. users or 'POST /files/:id/complete'; empty = every controller]"
---

# Sync the Bruno collection

Scope: **$ARGUMENTS**. If it's empty, use every controller in `src/modules/`.

The collection is `lanx-api/` at the repo root. It uses the **OpenCollection YAML** format (`opencollection.yml`, `folder.yml`, one `<Request name>.yml` per request), not the older `.bru` format. Never write `.bru` files.

Take everything from the code. Don't guess paths, bodies, status codes or error codes.

## 1. Read the collection first

1. `lanx-api/opencollection.yml`: collection-wide bearer auth (`{{accessToken}}`), the after-response script that logs errors, and docs listing each folder.
2. Every `folder.yml` and request file in the folders you will touch. Before writing new files, read at least `auth/Sign in.yml`, `files/Create upload.yml`, `files/Get file.yml` and `files/Delete file.yml`. They are the reference for shape, scripts, tests and tone.
3. `lanx-api/environments/local.yml`: the variables that already exist. Reuse them (`baseUrl`, `accessToken`, `fileId`, `authEmail`, …) before adding new ones.

## 2. List the routes and compare

For each controller in scope (`src/modules/<module>/*.controller.ts`), list every handler:

| From the code | Where |
|---|---|
| Path | `@Controller("x")` + `@Get/@Post/@Patch/@Put/@Delete("y")`. Global prefix `api/v1` is `{{baseUrl}}`, so the URL is `{{baseUrl}}/x/y` |
| Status | `@HttpCode(...)`. Without it: `201` for POST, `200` for everything else. `@Redirect()` → `302` |
| Public or owner | `@Public()` from `@nestjs/authentication` = public. Anything else is behind the global guard = owner (bearer token). The OIDC `complete` route is an exception: it isn't public but authenticates with a session cookie. Read its comment |
| Body | `@Body({ schema })` → the Zod schema in `<module>.schemas.ts`. Use real field names, optional fields, enums and limits |
| Path params | `@Param("id", { schema: uuid })` → `:id` |
| Query | `@Query(...)` and its schema |
| Required headers | `@Idempotent()` (`Idempotency-Key`, optional unless `{ required: true }`), CSRF guards such as `RefreshCsrfGuard` (`X-Requested-With: lanx`), cookies (`@Cookies`) |
| Response | `@Api*Response({ standardSchema })` → the response schema, for tests and saved variables |
| Errors | Error codes the service throws (`src/modules/<module>/*.errors.ts` or `AppException` calls), `422 VALIDATION_FAILED`, `@Throttle` → `429`. Also check the feature TRD's endpoint table in `docs/features/NN-*/trd.md` |

Then sort the routes into three groups:

- **Missing**: no request file has that method and URL. Match on method and URL, not on the file name.
- **Stale**: a request exists, but its method, URL, body fields, expected status or headers differ from the code.
- **Orphaned**: a request whose route no longer exists. Report these and don't delete them. The user decides.

Before writing anything, show the user the three lists.

## 3. Folders

- One folder per module, named like the module (`auth`, `files`, `users`). Routes from a second controller in the same module (for example `oidc.controller.ts`) go in that module's folder.
- A new folder gets a `folder.yml`:

  ```yaml
  info:
    name: users
    type: folder
    seq: 3            # next free number after the existing folders

  request:
    auth: inherit

  docs:
    content: |-
      # Users

      One paragraph: what the folder covers and the TRD it follows (`docs/features/NN-*/trd.md`).

      **Typical run:** request → request → request, with prerequisites (e.g. "Sign in first").

      Variables these requests read or save: `x`, `y`.
    type: text/markdown
  ```

- Add the new folder to the bullet list in the `opencollection.yml` docs.

## 4. Request files

The file name is the request name plus `.yml`: a short imperative in sentence case, like the existing ones (`Get profile.yml`, `Update business profile.yml`, `Complete upload.yml`).

**`seq`** follows the order a person would run the requests (create → act → read → delete), not the controller's order. To place a request between existing ones, renumber the later files in that folder so the numbers stay unique.

Template (the key order matches the existing files):

```yaml
info:
  name: Update profile
  type: http
  seq: 2

http:
  method: PATCH
  url: "{{baseUrl}}/me"
  params:                       # only if there are path or query params
    - name: fileId
      value: "{{fileId}}"
      type: path                # path | query
  headers:                      # only for headers the route requires
    - name: X-Requested-With
      value: lanx
      description: why it's needed
  body:                         # only if the route has a @Body
    type: json
    data: |-
      {
        "name": "{{profileName}}"
      }
  auth: inherit                 # owner routes only, see below

runtime:
  variables:                    # optional, inputs specific to this request (shown on its Vars tab)
    - name: profileName
      value: Ada Lovelace
      description: 1 to 100 characters
  scripts:
    - type: after-response
      code: |-
        if (res.getStatus() !== 200) return;
        // save ids or tokens later requests need with bru.setEnvVar(...)
    - type: tests
      code: |-
        test("responds 200 OK", () => {
          expect(res.getStatus()).to.equal(200);
        });

settings:
  encodeUrl: true
  timeout: 0
  followRedirects: true
  maxRedirects: 5
  forwardAuthorizationHeader: false

docs: |-
  # Update profile

  `PATCH /me` (owner). One or two sentences on what it does and anything surprising.

  Errors: `404 NOT_FOUND`, `422 VALIDATION_FAILED`.
```

Rules:

- **Auth.** Owner routes have `auth: inherit` at the end of `http:`. Public routes leave out the `auth` key, like `auth/Sign in.yml`. Requests to third-party URLs (presigned storage URLs) leave it out too.
- **Path params** go in the URL as `:name` and in `params` with `type: path`. Name the param after the environment variable it reads (`:fileId` → `{{fileId}}`), not the controller's `id`. **Query params** go in both the URL (`?x={{x}}`) and `params` with `type: query`.
- **Bodies** use the schema's real field names. Values come from variables, not hardcoded strings, when they're credentials, ids from another request, or values a person will change. Numbers and booleans are unquoted (`"sizeBytes": {{uploadSizeBytes}}`).
- **Chaining.** If a later request needs a value from this response (an id, token or URL), save it in `after-response` with `bru.setEnvVar`, and only on success (`if (res.getStatus() !== <expected>) return;`). A delete request clears the variables that pointed at what it deleted (see `files/Delete file.yml`). Log one line with `console.log` saying what happened.
- **Tests.** Always check the expected status (`"responds 201 Created"`). Add one or two checks on the response shape that matter: the id matches what was sent, the status field has the right value, a token is present. Don't test every field.
- **Redirect routes** (`@Redirect()`): `followRedirects: false`, `maxRedirects: 0`, test the `302` and `Location`, and log the location.
- **Idempotent routes:** don't add an `Idempotency-Key` header unless it's required. If it's optional, say so in the docs.
- **Docs** start with `# <name>`, then `` `METHOD /path` `` and `(public)` or `(owner)`, then what the request does, which variables it saves or needs, and a final `Errors:` line with status and code. Write in plain, short sentences, like the existing files.

## 5. Environment variables

- Add each new variable a request reads to `lanx-api/environments/local.yml`, grouped with related variables. Ids, tokens and URLs that a script fills in start as `""`. Inputs get a sensible local value (`Africa/Lagos`, `image/jpeg`).
- **No real secrets.** No real passwords, API keys or tokens for any environment other than local. The collection is committed.
- Don't touch values that scripts manage (`accessToken`, `fileId`, `uploadUrl`, …).

## 6. Keep the docs in step

- If a folder's `folder.yml` docs describe a run order or list variables, update them when you add or reorder requests. For example, `files/folder.yml` lists **Complete upload** as step 3.
- Update the folder list in `opencollection.yml`'s docs for new folders.

## 7. Check

1. Every file you wrote or changed parses:
   ```bash
   node -e 'const y=require("yaml"),fs=require("fs");for(const f of process.argv.slice(1)){y.parse(fs.readFileSync(f,"utf8"));console.log("ok",f)}' lanx-api/<folder>/*.yml lanx-api/environments/local.yml lanx-api/opencollection.yml
   ```
2. `seq` values are unique within each folder (`grep -n "seq:" lanx-api/<folder>/*.yml`).
3. Every `{{var}}` used is either in `environments/local.yml`, set by a script, or in the request's `runtime.variables`.
4. Don't send requests to check them: most routes need a signed-in user, and writes change local data. Opening the collection in Bruno and running it is the user's job.

## 8. Report

List the files you added, changed and renumbered, the new environment variables, and any orphaned requests you left alone. Point out any request that needs manual setup in Bruno (a file to pick on the Body tab, a token to paste from an email).
