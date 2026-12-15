import '@testing-library/jest-dom/vitest';
import { beforeEach, vi } from 'vitest';
import { FakeWorker } from './db';

// The in-app question is not mounted in the screen tests: they answer the browser confirm() they stub.
// ConfirmDialog.test.ts loads the real one.
vi.mock('../ui/components/ConfirmDialog.svelte', () => ({ default: () => {} }));

vi.stubGlobal('Worker', FakeWorker);
// Again before each test, in case a test unstubbed all globals.
beforeEach(() => void vi.stubGlobal('Worker', FakeWorker));

// jsdom has neither of these.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
window.scrollTo = () => {};

// jsdom has no modal dialogs: open/close is enough for the screens.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.show = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement, value?: string) {
    if (!this.open) return;
    this.open = false;
    if (value !== undefined) this.returnValue = value;
    this.dispatchEvent(new Event('close'));
  };
}

// Svelte transitions use the Web Animations API, which jsdom lacks: finish them at once.
if (!Element.prototype.animate) {
  Element.prototype.animate = function () {
    const a = {
      onfinish: null as null | (() => void),
      cancel() {},
      finish() {},
      currentTime: 0,
      playState: 'finished',
    };
    queueMicrotask(() => a.onfinish?.());
    return a as unknown as Animation;
  };
}

Element.prototype.scrollIntoView ??= function () {};

// Nor ResizeObserver (bind:clientWidth): sizes stay 0, components fall back to a default.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// jsdom's Blob cannot stream.
if (!Blob.prototype.stream) {
  Blob.prototype.stream = function (this: Blob) {
    const blob = this;
    return new ReadableStream({
      async start(controller) {
        controller.enqueue(new Uint8Array(await blob.arrayBuffer()));
        controller.close();
      },
    });
  };
}
