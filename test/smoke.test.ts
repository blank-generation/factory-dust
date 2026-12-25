import { describe, expect, it } from "vitest";

import { FACTORY_DUST_VERSION } from "../src/index.js";

describe("Factory Dust skeleton", () => {
  it("exports its version", () => {
    expect(FACTORY_DUST_VERSION).toBe("0.1.0");
  });
});
