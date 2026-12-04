import { resultMatchers, type ResultMatchers } from "@praha/byethrow-testing";
import { toBeNone, toBeSome, type OptionMatchers } from "byenull-testing";
import { expect } from "vitest";

declare module "vitest" {
  interface Matchers<R extends void | Promise<void> = void | Promise<void>, T = unknown>
    extends ResultMatchers<R, T>, OptionMatchers<R, T> {}
}

expect.extend({ ...resultMatchers, toBeNone, toBeSome });
