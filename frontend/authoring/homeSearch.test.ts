/// <reference types="node" />

import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { JSDOM } from "jsdom";

// React reads the DOM globals when it loads, and text inputs only report
// typing once it has seen them. Import it after the globals exist.
const dom = new JSDOM(
  `<!doctype html><html><body>
  <header class="site-header"><nav class="header-nav"><div class="header-actions"></div></nav></header>
</body></html>`,
  { url: "http://127.0.0.1:5173/" },
);
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  HTMLAnchorElement: dom.window.HTMLAnchorElement,
  MouseEvent: dom.window.MouseEvent,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: dom.window.navigator,
});
dom.window.matchMedia = () =>
  ({
    matches: false,
    media: "",
    addEventListener: () => {},
    removeEventListener: () => {},
  }) as unknown as MediaQueryList;
class IdleObserver {
  disconnect() {}
  observe() {}
  unobserve() {}
}
Object.assign(globalThis, {
  IntersectionObserver: IdleObserver,
  ResizeObserver: IdleObserver,
});
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css"))
      return {
        format: "module",
        source: "export default {};",
        shortCircuit: true,
      };
    return nextLoad(url, context);
  },
});

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("./main");

const readerAuth = {
  authenticated: false,
  authentication_required: false,
  can_edit: false,
  login: null,
  csrf_token: "",
};

test("search text typed while the home loads survives the switch to the loaded home", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  let resolveHome: ((response: Response) => void) | undefined;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "/api/pages")
      return new Promise<Response>((resolve) => {
        resolveHome = resolve;
      });
    if (url.startsWith("/api/tags")) return new Response('{"tags":[]}');
    if (url.startsWith("/api/search")) return new Response('{"results":[]}');
    return new Response('{"pages":[]}');
  };
  const field = () =>
    container.querySelector<HTMLInputElement>(".site-search__desktop input");
  try {
    await act(async () =>
      root.render(createElement(App, { auth: readerAuth })),
    );
    assert.ok(container.querySelector(".home-loading"));
    const loadingField = field();
    assert.ok(loadingField);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        dom.window.HTMLInputElement.prototype,
        "value",
      )?.set?.call(loadingField, "ruby");
      loadingField.dispatchEvent(
        new dom.window.Event("input", { bubbles: true }),
      );
    });
    assert.ok(container.querySelector('[aria-label="入力を消去"]'));

    await act(async () =>
      resolveHome?.(new Response('{"mode":"home","pages":[]}')),
    );
    assert.equal(container.querySelector(".home-loading"), null);
    assert.ok(container.querySelector(".card-home"));
    assert.equal(field()?.value, "ruby");
    assert.equal(container.querySelectorAll(".site-search").length, 1);
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    container.remove();
  }
});
