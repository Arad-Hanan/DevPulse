import { captureException, init } from "@devpulse/sdk";

const apiKey: string = import.meta.env.VITE_DEVPULSE_API_KEY ?? "";
const endpoint: string = import.meta.env.VITE_DEVPULSE_ENDPOINT || "http://localhost:3000";

const cases: Record<string, () => void> = {
  uncaught() {
    const user = JSON.parse("{}");
    console.log(user.profile.name);
  },

  rejection() {
    void Promise.reject(new Error("Could not load the user profile"));
  },

  caught() {
    try {
      throw new Error("Payment was declined");
    } catch (error) {
      captureException(error, { orderId: "A-1042", items: 3, currency: "EUR" });
    }
  },

  variable() {
    const orderId = Math.floor(Math.random() * 100_000);
    throw new Error(`Order ${orderId} was not found`);
  },

  burst() {
    for (let index = 0; index < 20; index++) captureException(new Error("Connection to the chat server was lost"));
  },
};

document.querySelector("#endpoint")!.textContent = endpoint;
const status = document.querySelector("#status")!;
const buttons = document.querySelectorAll<HTMLButtonElement>("button[data-case]");

if (apiKey) {
  init({ apiKey, endpoint, environment: import.meta.env.MODE, release: "demo-1.0" });
} else {
  document.querySelector<HTMLElement>("#missing-key")!.hidden = false;
}

for (const button of buttons) {
  button.disabled = !apiKey;
  button.addEventListener("click", () => {
    status.textContent = `${button.textContent} triggered at ${new Date().toLocaleTimeString()}.`;
    cases[button.dataset.case!]!();
  });
}
