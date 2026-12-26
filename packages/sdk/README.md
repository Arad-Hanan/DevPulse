# @devpulse/sdk

Reports errors from browser and Node.js apps to DevPulse. It has no runtime dependencies.

| Import | For |
| --- | --- |
| `@devpulse/sdk` | Browsers |
| `@devpulse/sdk/node` | Node.js 24.16 or later |

## Install

The package is not on npm yet. Build it in the root folder of the DevPulse repository:

```sh
npm install
npm run build:packages
npm pack -w packages/sdk
```

This creates `devpulse-sdk-0.1.0.tgz` there. Install that file in your app:

```sh
npm install ../DevPulse/devpulse-sdk-0.1.0.tgz
```

Adjust the path to where the repository is.

- **In a team or a build system**, others do not have this file. Copy it into your app, for example to `vendor/`, install it with `npm install ./vendor/devpulse-sdk-0.1.0.tgz`, and commit it.
- **To update the SDK**, build the file again and run the same `npm install` command with the file again. The version in the name may still be the same.

New to DevPulse? [Getting started](../../docs/getting-started.md) goes through every step up to the first error in the dashboard. To report events without this SDK, see the [API](../../docs/api.md#report-an-event).

## Browser

Call `init` once, as early as possible:

```ts
import { init } from "@devpulse/sdk";

init({
  apiKey: "your-project-api-key",
  endpoint: "https://devpulse.example.com",
});
```

From then on, uncaught errors and unhandled promise rejections are reported. Calling `init` again replaces the options and does not add the handlers twice, so React strict mode and hot reload are fine.

Report an error that your code catches with `captureException`. The optional second argument is an object with details that help you debug it:

```ts
import { captureException } from "@devpulse/sdk";

try {
  await pay(order);
} catch (error) {
  captureException(error, { orderId: order.id });
}
```

An error object is reported once, even if you capture it and then throw it again.

### React error boundary

```tsx
import { Component, type ErrorInfo, type ReactNode } from "react";
import { captureException } from "@devpulse/sdk";

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    captureException(error, { componentStack: info.componentStack });
  }

  render() {
    return this.state.failed ? <p>Something went wrong.</p> : this.props.children;
  }
}
```

## Node.js

Call `init` before the rest of your app starts:

```ts
import { init } from "@devpulse/sdk/node";

init({
  apiKey: process.env.DEVPULSE_API_KEY!,
  endpoint: "https://devpulse.example.com",
});
```

`captureException` works as in the browser.

### Express

Express handles errors in routes itself, so report them in an error handler. Add it after all routes:

```ts
import { captureException } from "@devpulse/sdk/node";
import type { ErrorRequestHandler } from "express";

const reportErrors: ErrorRequestHandler = (error, req, res, next) => {
  captureException(error, { method: req.method, path: req.path });
  next(error);
};

app.use(reportErrors);
```

### Scripts and serverless functions

The SDK never keeps a process alive for an event that is still on its way. Wait for delivery with `flush` before a script ends, before `process.exit()`, and before a serverless function returns:

```ts
import { captureException, flush } from "@devpulse/sdk/node";

try {
  await importOrders();
} catch (error) {
  captureException(error);
  process.exitCode = 1;
}
await flush(2_000);
```

`flush(timeoutMs)` tries to deliver all events now and waits until that is done, but at most `timeoutMs` (default 2000). It returns earlier when the server is unavailable and the next attempt would come too late. It never rejects.

### Uncaught exceptions and unhandled rejections

- An uncaught exception is reported, and the process ends as it would without the SDK: Node.js prints the error and exits with code 1. This is delayed by up to 2 seconds for delivery. Your other code keeps running during that time. If it calls `process.exit()`, the error is still printed and the exit code is still 1. The source line that Node.js prints above the error is one of the SDK, but the stack trace is the original one.
- If there is another `uncaughtException` handler, from you or another library, the error is reported and the rest is up to that handler. Call `await flush()` in it before `process.exit()`.
- An unhandled rejection is reported when Node.js raises it as an uncaught exception, which is the default. It is not reported if you have your own `unhandledRejection` handler, or with `--unhandled-rejections=warn`, `warn-with-error-codes` or `none`. Call `captureException` in your own handler in these cases.

## Environment and release

Both are optional and are sent with each error. `environment` says where the app runs, and the dashboard can show only the issues seen in one environment. `release` is the version of your app, such as a version number or a Git commit.

In a browser app, let the build tool fill them in. With Vite, `vite.config.ts` puts the current commit into the code:

```ts
import { execSync } from "node:child_process";
import { defineConfig } from "vite";

const release = execSync("git rev-parse --short HEAD").toString().trim();

export default defineConfig({
  define: { __RELEASE__: JSON.stringify(release) },
});
```

`import.meta.env.MODE` is `production` after `vite build` and `development` in the development server:

```ts
import { init } from "@devpulse/sdk";

declare const __RELEASE__: string;

init({
  apiKey: "your-project-api-key",
  endpoint: "https://devpulse.example.com",
  environment: import.meta.env.MODE,
  release: __RELEASE__,
});
```

In Node.js, use environment variables. One that is not set is simply left out:

```ts
import { init } from "@devpulse/sdk/node";

init({
  apiKey: process.env.DEVPULSE_API_KEY!,
  endpoint: "https://devpulse.example.com",
  environment: process.env.NODE_ENV,
  release: process.env.APP_RELEASE,
});
```

```sh
NODE_ENV=production APP_RELEASE=$(git rev-parse --short HEAD) node server.js
```

## Source maps

A production build is minified, so its stack traces say little. With the source maps of a release, DevPulse shows the original files, lines and functions. Maps that are uploaded later also help with errors from before.

1. Set `release` in `init`, as described above.
2. In the project's settings, create an upload token. Store it as a secret in your build system, in the environment variable `DEVPULSE_UPLOAD_TOKEN`. Unlike the API key, it must never be part of your app.
3. Let the build tool create source maps. In `vite.config.ts`, `"hidden"` keeps the built files from pointing to them:

   ```ts
   export default defineConfig({
     build: { sourcemap: "hidden" },
     define: { __RELEASE__: JSON.stringify(release) },
   });
   ```

4. After each build, upload the build folder with the same release, and only then publish it:

   ```sh
   npx vite build
   npx --no devpulse-upload dist --release $(git rev-parse --short HEAD) --endpoint https://devpulse.example.com --delete
   ```

   `--no` keeps npx from downloading another package of that name if the SDK is not installed.

> **Do not publish the source maps with your app.** They contain your source code, and anyone could download them. `--delete` removes them from the build folder once all of them are uploaded.

The command uploads every `.js.map`, `.mjs.map` and `.cjs.map` file and reports each one. It retries temporary failures and exits with code 1 if a file could not be uploaded. Running it again is safe, because a map replaces the earlier one of the same file and release.

- A file is found by its path in the build folder, which must be the end of its address: `assets/index.js` matches `https://shop.example.com/app/assets/index.js`. So name the folder that is published, not one above it.
- DevPulse keeps file names, positions and function names, but not the source code. Only the project's owner can see them.
- Function names are recognised in normally formatted code. Otherwise the reported name stays.
- Minifiers merge small functions into their callers. The line that failed is still right, but a line further down can then point at the end of such a function instead of the call.
- A map can be up to 30 MB, and the maps of a project up to 200 MB after compression. They are deleted 90 days after their last upload.

## Options

| Option | Required | Description |
| --- | --- | --- |
| `apiKey` | Yes | The project's API key |
| `endpoint` | Yes | Base URL of the DevPulse server |
| `environment` | No | Where the app runs, such as `production`. At most 100 characters |
| `release` | No | The version of the app. At most 200 characters |
| `beforeSend` | No | Changes or drops events before they are sent |

An `environment` or `release` that is not a string is ignored with a warning in the console. Errors are still reported.

### beforeSend

Receives each event and returns it, changed or not, or `null` to drop it:

```ts
init({
  apiKey: "your-project-api-key",
  endpoint: "https://devpulse.example.com",
  beforeSend(event) {
    if (event.message.includes("extension context invalidated")) return null;
    return { ...event, message: event.message.replace(/\S+@\S+/g, "[email]") };
  },
});
```

An event has `type`, `message`, `stackTrace`, `timestamp` and `payload` (the data passed to `captureException`), `environment` and `release` if they were set, and in browsers `browser` and `url`. The message is usually repeated in `stackTrace`, so change both to remove something from it.

- It runs after the removal of secrets described below. What it returns is not checked for secrets again.
- It must be synchronous. A promise counts as a failure.
- If it throws or returns anything but an event or `null`, **the event is dropped**, because the hook may have been about to remove something private. The console shows one warning.
- Dropped events do not count towards the limits.

## What is sent

| Sent | Not sent |
| --- | --- |
| Error type, message and stack trace, including `cause` | Cookies, local storage and session storage |
| Time of the error, and a random id for each event | Query strings and fragments in stack trace URLs |
| The data you pass to `captureException` | Page content and form values |
| The `environment` and `release` you pass to `init` | Host name, environment variables and process arguments |
| Browser: page URL without query string and fragment | |
| Browser: user agent | |
| Node.js: version, platform and architecture, as `runtime` in the payload | |

### Removed by default

These are replaced with `[Removed]`:

- In the data you pass: values whose key names a secret, at any depth. Examples are `password`, `accessToken`, `client_secret`, `Authorization`, `cookie`, `x-api-key`, `privateKey`, `credentials` and `jwt`. Endings such as `_old`, `_prod` and `V2` do not matter. Whole words are compared, so `tokenCount` and `author` stay. So do `true`, `false` and `null`, and numbers under a plural or a limit, such as `totalTokens` and `maxToken`.
- In URLs, also inside messages and stack traces: `user:password@`, and parameters with such a name or named `key`, `sig` or `signature`.

In Node.js, the user name in `/home/name`, `/Users/name` and `C:\Users\name` is replaced with `~` in all of these texts. The rest of the path stays, because DevPulse uses it to group errors. The same error on two developers' machines therefore still belongs to one issue if the rest of the path is the same. A route of your app such as `/home/settings` cannot be told apart from such a folder and becomes `/home/~`.

### Not removed

- Other secrets in error messages, such as `Invalid token abc123`
- Secrets inside ordinary text, such as a JSON string or a request body
- Secrets under a key that does not name them, such as `value` or `sessionId`
- Personal data, such as names and email addresses
- Paths outside the home folders above

Keep these out of messages and data, or remove them with `beforeSend`. Long values are shortened.

## The API key is public

Anyone who opens your browser app can see the API key. It only permits sending events to your project, not reading anything.

In the project's settings you can list the websites that may use the key, so that other websites cannot. This does not stop someone who writes their own program. If a key is misused, replace it there: the old one stops working immediately.

## Delivery

- An event is retried after a network failure, a response of 429 or 5xx, or 30 seconds without an answer. The original time, environment and release of the error are kept.
- The first retry comes after 5 to 7.5 seconds. The delay doubles up to 60 to 90 seconds. A longer `Retry-After` from the server is respected.
- An event is given up after 8 attempts, not counting those made by `flush`. Other refusals, such as 400, 401, 403 and 413, are never retried.
- If the endpoint redirects, for example from `http` to `https`, events may be lost and the console shows a warning. Use the final address.
- While the server is unavailable, one request at a time checks whether it is back. New errors wait.
- At most 60 events, or 2 MB, wait or are being sent. When that is full, **new events are dropped** and the oldest are kept, because the first errors are usually closest to the cause.
- Waiting events are only kept in memory. They are lost when the page or process ends.
- When a page is hidden or closed, waiting events get one more attempt. Browsers allow 64 KB in total for this, and events beyond that may be lost. There is no such attempt during a `Retry-After` wait.
- An event that is sent again because the server's answer was lost is counted once.

## Good to know

- The SDK does not throw and does not change your own error handling.
- At most 20 identical errors and 60 errors in total are sent per page or process and minute, so an error in a loop does not use up the project's quota.
- "ResizeObserver loop" notices are ignored. Browsers raise them during normal operation.
- At most 30 requests are open at a time.
- For scripts from another origin, browsers hide the details and report only "Script error.". Load them with `crossorigin="anonymous"` and CORS headers to get the full error.
- In Node.js, a server that does not even accept or refuse the connection, for example behind a firewall, can delay the end of a process by about 10 seconds. The built-in `fetch` cannot let go of a connection at that stage. Uncaught exceptions are not affected.
