import "./dom.ts";
import { act, createContext, type ReactElement, type ReactNode, StrictMode, useContext, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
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
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
const text = (selector: string) => host.querySelector(selector)!.textContent;

const shop = (log: string[] = []) => load(`
import { log } from "./log";
export store cart {
  state items: string[] = []
  state note = ""
  const count = items.length
  const label = "n" + count
  function add(item: string) {
    items = [...items, item];
    items = [...items, item + "!"];
    log("after add: " + count);
  }
  function has(item: string) { return items.includes(item); }
  async function addLater(item: string) {
    await null;
    items = [...items, item];
  }
}
export component Header() {
  use cart
  log("Header");
  <h1>{cart.label}</h1>
}
export component Add(name: string) {
  use cart
  log("Add");
  function twice() {
    cart.add(name);
    log("latest: " + cart.items.length);
  }
  <button id="add" onClick={twice} disabled={cart.has("x")}>add</button>
  <button id="clear" onClick={() => { cart.items = []; }}>clear</button>
}
export component Note() {
  use cart
  log("Note");
  <input bind={cart.note} />
  <em>{cart.note}</em>
}
export component Watch() {
  use cart
  effect { log("effect " + cart.count); }
  <i>{[1].map(() => cart.count)}</i>
}`.replace(/^  log\(("\w+")\);$/gm, "  const logged = log($1)"), { "./log": { log: (line: string) => void log.push(line) } }) as any;

test("siblings share one store without a provider", async () => {
  const log: string[] = [];
  const { Header, Add, Watch } = shop(log);
  await show(<><Header /><Add name="x" /><Watch /></>);
  expect(text("h1")).toBe("n0");
  log.length = 0;
  await click("#add");
  expect(text("h1")).toBe("n2");
  expect(text("i")).toBe("2");
  expect(host.querySelector<HTMLButtonElement>("#add")!.disabled).toBe(true);
  expect(log).toEqual(expect.arrayContaining(["after add: 2", "latest: 2", "effect 2"]));
  // Two changes in one click still render each component once.
  expect(log.filter((l) => l === "Header")).toHaveLength(1);
  await click("#clear");
  expect(text("h1")).toBe("n0");
});

test("two components that change the store together lose nothing", async () => {
  const { Header, cart } = shop();
  await show(<Header />);
  await act(async () => {
    await Promise.all([cart.addLater("a"), cart.addLater("b")]);
  });
  expect(cart.items).toEqual(["a", "b"]);
  expect(text("h1")).toBe("n2");
});

test("only components that show a changed value render again, unlike with Context", async () => {
  const log: string[] = [];
  const { Header, Note } = shop(log);
  const Cart = createContext({ label: "", note: "", setNote: (_: string) => {} });
  function Provider({ children }: { children: ReactNode }) {
    const [note, setNote] = useState("");
    return <Cart value={useMemo(() => ({ label: "n0", note, setNote }), [note])}>{children}</Cart>;
  }
  function PlainHeader() {
    log.push("PlainHeader");
    return <h2>{useContext(Cart).label}</h2>;
  }
  function PlainNote() {
    const { setNote } = useContext(Cart);
    return <button id="plain" onClick={() => setNote("hi")} />;
  }
  await show(<><Header /><Note /><Provider><PlainHeader /><PlainNote /></Provider></>);
  log.length = 0;
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, "hi");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(text("em")).toBe("hi");
  await click("#plain");
  expect(log).toEqual(["Note", "PlainHeader"]);
});

test("leaving the page stops the updates, and Strict Mode works", async () => {
  const log: string[] = [];
  const { Header, cart } = shop(log);
  await show(<StrictMode><Header /></StrictMode>);
  await show(<p />);
  log.length = 0;
  await act(async () => {
    cart.add("x");
    await wait(5);
  });
  expect(log).toEqual(["after add: 2"]);
});

test("renders to a string", () => {
  const { Header } = shop();
  expect(renderToString(<Header />)).toBe("<h1>n0</h1>");
});
