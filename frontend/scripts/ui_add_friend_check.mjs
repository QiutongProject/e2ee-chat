/**
 * Headless UI check for AddFriendBar (page must be logged in on /chat).
 */
const pages = await (await fetch("http://127.0.0.1:9222/json/list")).json();
const page = pages.find((item) => item.type === "page" && item.url.includes("/chat"));
if (!page) throw new Error("no /chat page");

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
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result?.value;
}

const fillAndSubmit = (name) => evaluate(`(() => {
  const input = document.querySelector('.add-friend input');
  const button = document.querySelector('.add-friend button[type=submit]');
  if (!input || !button) return { ok: false };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(name)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  button.click();
  return { ok: true };
})()`);

const readState = () => evaluate(`(() => ({
  feedback: document.querySelector('.add-friend-success, .add-friend .inline-error')?.textContent ?? null,
  friends: Array.from(document.querySelectorAll('.nav-list .nav-label')).map((el) => el.textContent)
}))()`);

console.log("first:", await fillAndSubmit("demo_alice"));
await new Promise((resolve) => setTimeout(resolve, 1800));
const firstState = await readState();
console.log("first state:", firstState);

console.log("second:", await fillAndSubmit("demo_alice"));
await new Promise((resolve) => setTimeout(resolve, 1800));
const secondState = await readState();
console.log("second state:", secondState);

console.log(
  "UI_ADDFRIEND_CHECK",
  firstState.feedback?.includes("已添加 demo_alice") &&
    firstState.friends?.includes("demo_alice") &&
    secondState.feedback?.includes("已是好友")
    ? "OK"
    : "FAILED",
);
socket.close();
