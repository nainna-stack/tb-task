# smoooooth 🐮

**cool** *task* manager app with `google task` integration,
>  **built with *expo* and *react native*.**

![a](./assets/logo.png)

## Setup

Requires [Bun](https://bun.sh) (see `bun.lock`) and Node 22.

```bash
bun install
```

### Google Tasks (optional)

Syncing with Google Tasks needs a Google Cloud OAuth client ID. Create an
OAuth 2.0 client ID (application type: iOS or Android) in Google Cloud
Console, then expose it to the app:

```bash
EXPO_PUBLIC_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com bunx expo start
```

Or put it in a local `.env` file (never commit it):

```
EXPO_PUBLIC_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com
```

Without it the app still works fully offline; the Google Tasks section in
Settings will refuse to connect and explain why. Google sign-in is
configured for native iOS and Android builds (not web), and uses the
`com.tb.todo:/oauth2redirect` redirect URI, which matches the app scheme
and the Android package / iOS bundle ID (`com.tb.todo`) in `app.json`.

## Run

```bash
bunx expo start        # dev server (scan the QR code with Expo Go, or press a/i/w)
bun run android        # local Android development build
bun run ios            # local iOS development build
bun run web            # web (static output)
```

## Checks

```bash
bunx expo lint         # lint
bunx tsc --noEmit      # typecheck
bun test               # unit tests (Bun test runner, no extra framework)
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests on every push
and pull request. `.github/workflows/android-build.yml` additionally builds a
release APK on every push and publishes it as a prerelease.

## Tests

Unit tests live in `tests/` and cover the pure todo logic without any native
modules:

- `tests/todo-logic.test.ts` — `sortTodos`, `getVisibleTodos`, and storage
  normalisation (`normalizeTodo`, `normalizeGoogle`, `normalizeTodoData`).
- `tests/google-sync.test.ts` — `syncTodosWithGoogle` against a stubbed
  `fetch` (React Native / Expo modules are stubbed with `mock.module`),
  including import ordering, hidden-task filtering and remote deletion.

## Release builds (EAS)

`eas.json` defines `development`, `preview` and `production` build profiles,
but no EAS project is linked yet — `extra.eas.projectId` is intentionally
not set and no project was created. The owner must link one first:

```bash
bunx eas-cli init      # creates/links the EAS project and fills in the project ID
bunx eas-cli build --profile production
```

Until then, release APKs come from the `android-build.yml` GitHub workflow.

## Notes

- Tasks are stored locally on device (`tb-todo-store.json` on native,
  `localStorage` on web) and synced to Google Tasks when connected.
- No crash reporting (e.g. Sentry) and no over-the-air updates are
  configured yet — both are intentionally out of scope for now.
