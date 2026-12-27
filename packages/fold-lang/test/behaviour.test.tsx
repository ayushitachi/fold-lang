import "./dom.ts";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { load, wait } from "./run.ts";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const show = (element: ReactElement) => act(async () => root.render(element));
const sleep = (ms: number) => act(() => wait(ms) as Promise<void>);
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
async function type(selector: string, value: string) {
  const input = host.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}

const SEARCH = `
import { find } from "./api";
export component Search() {
  state query = ""
  const trimmed = query.trim()
  load users: string[] = find(trimmed, signal) with { when: trimmed !== "", debounce: 20 }
  <input bind={query} />
  <p><Each of={users} idle="idle" loading="loading" error={(error) => <b>{error.message}</b>} empty="none">
    {(user) => <i key={user}>{user}</i>}
  </Each></p>
}`;

test("loaded data never shows an old answer, even when the request ignores cancelling", async () => {
  const delays: Record<string, number> = { slow: 200, fast: 20 };
  const { Search } = load(SEARCH, {
    "./api": {
      find: async (q: string) => {
        await wait(delays[q] ?? 10);
        if (q === "bad") throw new Error("broken");
        return q === "zzz" ? [] : [q];
      },
    },
  });
  const text = () => host.querySelector("p")!.textContent;
  await show(<Search />);
  expect(text()).toBe("idle");
  await type("input", "slow");
  expect(text()).toBe("loading");
  await sleep(60);
  await type("input", "fast");
  await sleep(80);
  expect(text()).toBe("fast");
  await sleep(200);
  expect(text()).toBe("fast");
  await type("input", "zzz");
  expect(text()).toBe("loading");
  await sleep(80);
  expect(text()).toBe("none");
  await type("input", "bad");
  await sleep(80);
  expect(text()).toBe("broken");
  await type("input", "");
  expect(text()).toBe("idle");
});

test("typing quickly sends one request, and leaving cancels it", async () => {
  const calls: { q: string; signal: AbortSignal }[] = [];
  const { Search } = load(SEARCH, { "./api": { find: (q: string, signal: AbortSignal) => (calls.push({ q, signal }), new Promise(() => {})) } });
  await show(<Search />);
  for (const q of ["a", "ab", "abc"]) await type("input", q);
  await sleep(60);
  expect(calls.map((c) => c.q)).toEqual(["abc"]);
  await show(<p />);
  expect(calls[0]!.signal.aborted).toBe(true);
});

test("a load that depends on an object does not repeat forever", async () => {
  let calls = 0;
  const { Page } = load(`
import { find } from "./api";
export component Page(tags: string[] = []) {
  state id = 1
  const options = { id, tags }
  load item: { name: string } | null = find(options, signal)
  <button onClick={() => id++}>{item.status === "ready" ? String(item.data) : item.status}</button>
}`, { "./api": { find: async () => (calls++, null) } });
  await show(<Page />);
  await sleep(50);
  expect(host.textContent).toBe("null");
  expect(calls).toBe(1);
  await click("button");
  await sleep(50);
  expect(calls).toBe(2);
});

test("bind works on every control", async () => {
  const { Form } = load(`
export component Form() {
  state user = { name: "", address: { city: "Oslo" } }
  state age = 3
  state ok = false
  state size: "s" | "l" = "s"
  state notes = ""
  <input id="name" bind={user.name} />
  <input id="city" bind={user.address.city} />
  <input id="age" type="number" bind={age} />
  <input id="ok" type="checkbox" bind={ok} />
  <input id="l" type="radio" name="size" value="l" bind={size} />
  <select id="pick" bind={size}><option value="s">S</option><option value="l">L</option></select>
  <textarea id="notes" bind={notes} />
  <output>{JSON.stringify({ user, age: age + 1, ok, size, notes })}</output>
}`);
  const state = () => JSON.parse(host.querySelector("output")!.textContent!);
  await show(<Form />);
  await type("#name", "Ada");
  await type("#city", "Rome");
  await type("#age", "7");
  await type("#notes", "hi");
  await click("#ok");
  await click("#l");
  expect(state()).toEqual({ user: { name: "Ada", address: { city: "Rome" } }, age: 8, ok: true, size: "l", notes: "hi" });
  await type("#pick", "s");
  expect(state().size).toBe("s");
  await type("#age", "");
  expect(host.querySelector<HTMLInputElement>("#age")!.value).toBe("");
});

test("changes add up, effects clean up, and functions can be stored", async () => {
  const log: string[] = [];
  const { Counter } = load(`
import { log } from "./log";
export component Counter() {
  state n = 0
  state format: (n: number) => string = (n) => "n" + n
  function twice() {
    n++;
    n += 1;
  }
  function shout() {
    format = (n) => "N" + n;
  }
  effect {
    log("on " + n);
    return () => log("off " + n);
  }
  <button id="add" onClick={twice}>{format(n)}</button>
  <button id="shout" onClick={shout}>shout</button>
}`, { "./log": { log: (line: string) => log.push(line) } });
  await show(<Counter />);
  await click("#add");
  await click("#shout");
  expect(host.querySelector("#add")!.textContent).toBe("N2");
  expect(log).toEqual(["on 0", "off 0", "on 2"]);
});

test("a layout becomes one style sheet and real elements", async () => {
  const { Page } = load(`
export component Page() {
  layout(columns: "1fr 2fr") {
    header header
    sidebar list
  }
  <header>Top</header>
  <sidebar className="side">Side</sidebar>
  <list>List</list>
}`);
  await show(<><Page /><Page /></>);
  expect(document.head.querySelectorAll("style[data-href^=Page-]")).toHaveLength(1);
  expect(host.querySelector<HTMLElement>("aside.side")!.style.gridArea).toContain("sidebar");
  expect([...host.firstElementChild!.children].map((e) => e.tagName)).toEqual(["HEADER", "ASIDE", "DIV"]);
});
