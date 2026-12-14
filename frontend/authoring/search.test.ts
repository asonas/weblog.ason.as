import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";

const dom = new JSDOM(
  '<header><nav class="header-nav"></nav></header><main id="main"></main>',
  { url: "http://localhost/search" },
);
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  Node: dom.window.Node,
  HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { SearchPage, SiteSearch } = await import("./search");
const { createRoot } = await import("react-dom/client");

test("header search opens an interactive modal outside the inert navigation and closes", async () => {
  const navigation = document.querySelector(".header-nav");
  assert.ok(navigation);
  const root = createRoot(navigation);
  try {
    await act(async () => root.render(createElement(SiteSearch)));
    const trigger = navigation.querySelector<HTMLButtonElement>(
      ".site-search__mobile-button",
    );
    assert.ok(trigger);
    await act(async () => trigger.click());
    const modal = document.querySelector('[role="dialog"]');
    assert.ok(modal);
    assert.equal(
      Boolean(modal.closest("[inert]")),
      false,
      "modal must not inherit inert",
    );
    assert.equal(document.activeElement, modal.querySelector("input"));
    const close = modal.querySelector<HTMLButtonElement>(
      ".site-search__sheet-header > button",
    );
    assert.ok(close);
    await act(async () => close.click());
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(document.querySelector("[inert]"), null);
  } finally {
    await act(async () => root.unmount());
  }
});

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
}

test("Escape closes the desktop results and keeps what was typed", async () => {
  const navigation = document.querySelector(".header-nav");
  assert.ok(navigation);
  const root = createRoot(navigation);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"results":[]}');
  try {
    await act(async () => root.render(createElement(SiteSearch)));
    const input = navigation.querySelector<HTMLInputElement>(
      ".site-search__desktop input",
    );
    assert.ok(input);
    await act(async () => type(input, "ruby"));
    assert.ok(navigation.querySelector(".site-search__results"));
    let notPrevented = true;
    await act(async () => {
      const escapeKey = new dom.window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(escapeKey);
      notPrevented = !escapeKey.defaultPrevented;
    });
    assert.equal(navigation.querySelector(".site-search__results"), null);
    assert.equal(input.value, "ruby");
    assert.equal(notPrevented, false, "the browser must not clear the field");
    await act(async () => type(input, "rubyist"));
    assert.ok(navigation.querySelector(".site-search__results"));
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
  }
});

test("the search page asks for 20 results, focuses an empty field and keeps the address in step with Enter", async () => {
  const main = document.querySelector("#main");
  assert.ok(main);
  const root = createRoot(main);
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    requests.push(String(input));
    return new Response('{"results":[]}');
  };
  dom.window.history.replaceState(null, "", "/search");
  try {
    await act(async () => root.render(createElement(SearchPage)));
    const input = main.querySelector<HTMLInputElement>("input");
    assert.ok(input);
    assert.equal(document.activeElement, input);
    await act(async () => type(input, " ruby "));
    await act(async () => {
      input.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    assert.equal(dom.window.location.search, "?q=ruby");
    assert.equal(document.title, "「ruby」の検索結果 | weblog.ason.as");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    assert.ok(requests.some((url) => url.includes("limit=20")));
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.history.replaceState(null, "", "/search");
  }
});
