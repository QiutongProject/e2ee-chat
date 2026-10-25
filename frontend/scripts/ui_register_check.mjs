/**
 * Headless UI check: fill /register, submit, and verify ChatLayout mounts.
 * Requires Edge with --remote-debugging-port=9222 on /register.
 */
const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = pages.find((item) => item.type === "page" && item.url.includes("/register"))
  ?? pages.find((item) => item.type === "page");
if (!page) throw new Error("no debuggable page");

const username = process.env.UI_TEST_USER;
const password = process.env.UI_TEST_PASS;
if (!username || !password) throw new Error("UI_TEST_USER/UI_TEST_PASS missing");

const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextId = 1;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error)));
    else resolve(message.result);
  }
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails));
  }
  return result.result?.value;
}

await send("Runtime.enable");
await new Promise((resolve) => setTimeout(resolve, 1200));

const filled = await evaluate(`(() => {
  const inputs = Array.from(document.querySelectorAll('.login-card input'));
  if (inputs.length !== 3) return { ok: false, reason: 'inputs=' + inputs.length };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  const values = ${JSON.stringify([username, password, password])};
  inputs.forEach((element, index) => {
    setter.call(element, values[index]);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const button = document.querySelector('.login-card button[type=submit]');
  if (!button) return { ok: false, reason: 'no submit button' };
  button.click();
  return { ok: true };
})()`);
console.log("filled:", filled);

await new Promise((resolve) => setTimeout(resolve, 4000));

const state = await evaluate(`(() => ({
  path: location.pathname,
  sidebar: Boolean(document.querySelector('.sidebar')),
  addFriend: Boolean(document.querySelector('.add-friend')),
  fingerprint: document.querySelector('.fingerprint')?.textContent ?? null,
  formError: document.querySelector('.form-error')?.textContent ?? null,
  heading: document.querySelector('h1, h2')?.textContent ?? null
}))()`);
console.log("state:", state);
console.log("UI_REGISTER_CHECK", state.path === "/chat" && state.addFriend ? "OK" : "FAILED");

socket.close();
