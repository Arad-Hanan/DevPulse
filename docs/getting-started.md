# Getting started

This guide takes you from nothing to the first error of your own app in the dashboard. You need Node.js 24.16 or later and Docker.

1. [Start DevPulse](#1-start-devpulse)
2. [Create a project](#2-create-a-project)
3. [Build the SDK package](#3-build-the-sdk-package)
4. Connect [a browser app](#4a-connect-a-browser-app) or [a Node.js service](#4b-connect-a-nodejs-service)

If no error arrives, see [Nothing arrives](#nothing-arrives).

## 1. Start DevPulse

Follow the [quick start](../README.md#quick-start). Leave `npm run dev` running and use a second terminal for the next steps.

If DevPulse already runs on a server, you do not have to start it. Use the address of that server wherever this guide says `http://localhost:3000` or `http://localhost:5173`. You still need this repository for step 3. Run `npm install` in it first.

## 2. Create a project

1. Open http://localhost:5173 and register.
2. Enter a name and select "Create project".
3. Open "Connect an app" and select "Copy API key". The key starts with `dp_`.

Create one project for each app. The key can only send errors, so it may be part of a browser app.

## 3. Build the SDK package

The SDK is not on npm yet, so you pack it yourself and install the file. Run this in the DevPulse repository:

```sh
npm run build:packages
npm pack -w packages/sdk
```

The result is `devpulse-sdk-0.1.0.tgz` in the root folder of the repository.

The next steps assume that the folder of your app is beside the repository, and that the repository's folder is called `DevPulse`. If not, change the path of the file in the install command. The [SDK documentation](../packages/sdk/README.md#install) says how to share the file with your team and how to update it.

## 4a. Connect a browser app

This works in any app that is built with a bundler. To try it in a new one, create it with Vite, in the folder that contains `DevPulse`. If Vite offers to install and start the app, decline, because the SDK comes first:

```sh
npm create vite@latest my-shop -- --template vanilla-ts
cd my-shop
npm install
```

Install the SDK:

```sh
npm install ../DevPulse/devpulse-sdk-0.1.0.tgz
```

Create `src/devpulse.ts` with your API key:

```ts
import { init } from "@devpulse/sdk";

init({
  apiKey: "your-project-api-key",
  endpoint: "http://localhost:3000",
  environment: import.meta.env.MODE,
});
```

`import.meta.env.MODE` comes from Vite. With another bundler, write a text such as `"development"` or leave the line out.

Import this file in the first line of `src/main.ts`, so that errors in the rest of the app are reported too:

```ts
import "./devpulse";
```

Add a button that fails, at the end of `src/main.ts`:

```ts
const button = document.createElement("button");
button.textContent = "Break the shop";
button.addEventListener("click", () => {
  throw new Error("The cart is empty");
});
document.body.append(button);
```

Start the app, open the address that Vite prints, and click "Break the shop":

```sh
npm run dev
```

The project page in the dashboard now shows the issue "Error: The cart is empty", without a reload. Open it to see the stack trace, the browser and the page address. Click the button again, and the count of the same issue goes up.

Then remove the button. Next steps:

- [Report errors that your code catches](../packages/sdk/README.md#browser), also from a [React error boundary](../packages/sdk/README.md#react-error-boundary)
- [Upload source maps](../packages/sdk/README.md#source-maps), so that errors of the production build show your original code

## 4b. Connect a Node.js service

This example is a new service without a framework, in the folder that contains `DevPulse`. In an existing service, start with the last command.

```sh
mkdir my-service
cd my-service
npm init -y
npm pkg set type=module
npm install ../DevPulse/devpulse-sdk-0.1.0.tgz
```

Create `.env` with your API key:

```sh
DEVPULSE_API_KEY=your-project-api-key
```

Create `devpulse.js`:

```js
import { init } from "@devpulse/sdk/node";

init({
  apiKey: process.env.DEVPULSE_API_KEY,
  endpoint: "http://localhost:3000",
  environment: process.env.NODE_ENV ?? "development",
});
```

Create `server.js`. It imports `devpulse.js` first. Node.js runs imported files in this order, so errors while later files start are reported too:

```js
import "./devpulse.js";
import { createServer } from "node:http";
import { captureException } from "@devpulse/sdk/node";

const server = createServer((req, res) => {
  if (req.url === "/crash") {
    setTimeout(() => {
      throw new Error("Nobody caught this");
    });
  }
  try {
    if (req.url === "/broken") throw new Error("The order has no address");
    res.end("OK\n");
  } catch (error) {
    captureException(error, { method: req.method, url: req.url });
    res.statusCode = 500;
    res.end("Something went wrong\n");
  }
});

server.listen(4000, () => console.log("Open http://localhost:4000"));
```

Start it:

```sh
node --env-file=.env server.js
```

- Open http://localhost:4000/broken. The dashboard shows "Error: The order has no address". The page of the issue shows `method` and `url` under "Extra data".
- Open http://localhost:4000/crash. The service ends with an error message, as it would without the SDK. The dashboard shows "Error: Nobody caught this".

A service that uses `require` works too. Leave out `npm pkg set type=module`, load the SDK with `const { init } = require("@devpulse/sdk/node");`, and start `server.js` with `require("./devpulse.js");`.

Next steps:

- [Report errors of Express routes](../packages/sdk/README.md#express)
- [Wait for delivery in scripts and serverless functions](../packages/sdk/README.md#scripts-and-serverless-functions)

## Nothing arrives

The SDK never disturbs your app, so it does not say when the server refuses an event. Look at the request to `/api/ingest/events`. In a browser it is in the network tab of the developer tools. Without a browser, send [an event with curl](api.md#report-an-event) to check the server and the key.

| What you see | Cause |
| --- | --- |
| No request | `init` did not run, or ran after the error. A console warning that starts with `[DevPulse]` says when the options are wrong |
| The console names a "Content Security Policy" | Add the address of DevPulse to `connect-src` in the policy of your app |
| The request gets no answer | The endpoint is wrong or the API is not running. http://localhost:3000/health must show `"status":"ok"` |
| Status 401, 403 or 429 | The key, the list of allowed websites, or a limit. See [Answers](api.md#answers) |
| Status 202, but no issue | The worker is not running. `npm run dev` starts it together with the API. Also check that the filters on the project page do not hide the issue |
