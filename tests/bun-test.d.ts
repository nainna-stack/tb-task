// Minimal type declarations for `bun:test` so `tsc --noEmit` passes without
// adding bun-types as a dependency. The real implementations come from Bun.
declare module 'bun:test' {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export interface Expect {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeNull(): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toContain(expected: unknown): void;
    toHaveLength(length: number): void;
    toBeGreaterThan(expected: number): void;
    toBeLessThan(expected: number): void;
    toMatch(expected: string | RegExp): void;
    toThrow(expected?: unknown): void;
  }
  export function expect(actual: unknown): Expect;
  export const mock: {
    module(moduleName: string, factory: () => unknown): void;
  };
}
