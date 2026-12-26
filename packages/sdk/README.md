# @devpulse/sdk

Reports errors from a browser app to DevPulse. It has no runtime dependencies.

## Install

The package is not on npm yet. Build it in the DevPulse repository:

```sh
npm install
npm run build:packages
npm pack -w packages/sdk
```

This creates `devpulse-sdk-0.1.0.tgz` in the repository's root folder. Install that file in your app:

```sh
npm install ../DevPulse/devpulse-sdk-0.1.0.tgz
```

Adjust the path to where the repository is.

## Usage

Call `init` once, as early as possible:

```ts
import { init } from "@devpulse/sdk";

init({
  apiKey: "your-project-api-key",
  endpoint: "https://devpulse.example.com",
});
```

From then on, uncaught errors and unhandled promise rejections are reported. Calling `init` again replaces the options.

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

## What is collected

| Sent | Not sent |
| --- | --- |
| Error type, message and stack trace, including `cause` | Cookies, local storage and session storage |
| Page URL without query string and fragment | Query strings and fragments in stack trace URLs |
| Browser user agent | Page content and form values |
| Time of the error | |
| The data you pass to `captureException` | |

Error messages and the data you pass are sent as they are, so keep secrets and personal data out of them. Long values are shortened.

## The API key is public

Anyone who opens your app can see the API key. It only permits sending events to your project, not reading anything.

## Good to know

- The SDK does not throw and does not change your own error handling.
- Events that cannot be delivered are dropped. After a failed request, sending pauses for at least 5 seconds.
- At most 20 identical errors and 60 errors in total are sent per page and minute, so an error in a loop does not use up the project's quota.
- "ResizeObserver loop" notices are ignored. Browsers raise them during normal operation.
- At most 30 requests are open at a time. Further events are dropped until one finishes.
- For scripts from another origin, browsers hide the details and report only "Script error.". Load them with `crossorigin="anonymous"` and CORS headers to get the full error.
