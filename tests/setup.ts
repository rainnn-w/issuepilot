import { beforeEach, vi } from 'vitest';

export function createChromeMock() {
  const store: Record<string, unknown> = {};

  const chromeMock = {
    storage: {
      local: {
        get: vi.fn(async (keys?: string | string[] | Record<string, unknown> | null) => {
          if (keys == null) {
            return { ...store };
          }
          if (typeof keys === 'string') {
            return keys in store ? { [keys]: store[keys] } : {};
          }
          if (Array.isArray(keys)) {
            const result: Record<string, unknown> = {};
            for (const k of keys) {
              if (k in store) result[k] = store[k];
            }
            return result;
          }
          const result: Record<string, unknown> = {};
          for (const [k, fallback] of Object.entries(keys)) {
            result[k] = k in store ? store[k] : fallback;
          }
          return result;
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(store, items);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            delete store[k];
          }
        }),
        clear: vi.fn(async () => {
          for (const k of Object.keys(store)) {
            delete store[k];
          }
        }),
      },
    },
    runtime: {
      sendMessage: vi.fn(),
      connect: vi.fn(),
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
      onConnect: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
      openOptionsPage: vi.fn(),
      getURL: vi.fn((p: string) => `chrome-extension://mock-id/${p}`),
    },
    permissions: {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
    },
    tabs: {
      query: vi.fn(async () => []),
    },
  };

  return { chromeMock, store };
}

beforeEach(() => {
  const { chromeMock } = createChromeMock();
  Object.defineProperty(globalThis, 'chrome', {
    value: chromeMock,
    writable: true,
    configurable: true,
  });
});
