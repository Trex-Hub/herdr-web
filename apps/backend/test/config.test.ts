import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../src/config.js";

const ok = { HERDR_WEB_PASSPHRASE: "p" };
const problems = (env: NodeJS.ProcessEnv): string[] => {
  try {
    loadConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) return err.problems;
    throw err;
  }
  return [];
};

describe("loadConfig", () => {
  it("defaults to port 7420 and the web app at both localhost:3000 and 127.0.0.1:3000", () => {
    expect(loadConfig(ok)).toMatchObject({ port: 7420, passphrase: "p", origins: ["http://localhost:3000", "http://127.0.0.1:3000"] });
  });

  it("refuses to start without a passphrase, set or empty", () => {
    expect(problems({})[0]).toContain("HERDR_WEB_PASSPHRASE");
    expect(problems({ HERDR_WEB_PASSPHRASE: "" })[0]).toContain("HERDR_WEB_PASSPHRASE");
  });

  it("reports every problem at once", () => {
    expect(problems({ PORT: "abc" })).toHaveLength(2);
  });

  it("reads a comma-separated origin list, tolerating spaces and trailing slashes", () => {
    expect(loadConfig({ ...ok, HERDR_WEB_ORIGINS: "http://localhost:3000, https://box.tail1234.ts.net/ ,," }).origins).toEqual([
      "http://localhost:3000",
      "https://box.tail1234.ts.net",
    ]);
  });

  it("an empty origin list counts as unset", () => {
    expect(loadConfig({ ...ok, HERDR_WEB_ORIGINS: "" }).origins).toEqual(["http://localhost:3000", "http://127.0.0.1:3000"]);
  });

  it.each(["localhost:3000", "http://localhost:3000/app", "*", "null", "not a url"])("rejects the origin %j", (o) => {
    expect(problems({ ...ok, HERDR_WEB_ORIGINS: o })[0]).toContain("HERDR_WEB_ORIGINS");
  });

  it.each(["abc", "0", "70000", "-1", "1.5"])("rejects PORT=%s; an empty PORT is unset", (port) => {
    expect(problems({ ...ok, PORT: port })[0]).toContain("invalid PORT");
    expect(loadConfig({ ...ok, PORT: "" }).port).toBe(7420);
    expect(loadConfig({ ...ok, PORT: "8000" }).port).toBe(8000);
  });

  it("takes the build id from HERDR_WEB_BUILD_ID", () => {
    expect(loadConfig({ ...ok, HERDR_WEB_BUILD_ID: "abc" }).buildId).toBe("abc");
    expect(loadConfig(ok).buildId).toMatch(/\S/);
  });

  describe("images", () => {
    it("keeps them 48 hours in <tmpdir>/herdr-web-images-<uid>, unless told otherwise", () => {
      expect(loadConfig(ok)).toMatchObject({ imageTtlHours: 48, imageDir: path.join(os.tmpdir(), `herdr-web-images-${os.userInfo().uid}`) });
    });

    it.each([["48", 48], ["1", 1], ["0.5", 0.5], [".25", 0.25], ["0.0003", 0.0003], ["168", 168]])("takes HERDR_WEB_IMAGE_TTL_HOURS=%s as %d hours", (raw, hours) => {
      expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_TTL_HOURS: raw }).imageTtlHours).toBe(hours);
    });

    it.each(["0", "0.0", "-1", "-0.5", "abc", "48h", "1e3", "0x10", "Infinity", "NaN", "1,5", " ", "1 2", "9".repeat(400)])("rejects HERDR_WEB_IMAGE_TTL_HOURS=%j", (raw) => {
      const found = problems({ ...ok, HERDR_WEB_IMAGE_TTL_HOURS: raw });
      expect(found).toHaveLength(1);
      expect(found[0]).toContain("HERDR_WEB_IMAGE_TTL_HOURS");
    });

    it("counts an empty HERDR_WEB_IMAGE_TTL_HOURS as unset", () => {
      expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_TTL_HOURS: "" }).imageTtlHours).toBe(48);
    });

    it("reports a bad lifetime together with the other problems", () => {
      expect(problems({ PORT: "abc", HERDR_WEB_IMAGE_TTL_HOURS: "0" })).toHaveLength(3);
    });

    it("takes the folder from HERDR_WEB_IMAGE_DIR, as an absolute path; empty or blank is unset", () => {
      expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_DIR: "/tmp/mine/images" }).imageDir).toBe("/tmp/mine/images");
      expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_DIR: "  /tmp/mine/images/ " }).imageDir).toBe("/tmp/mine/images");
      expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_DIR: "rel/images" }).imageDir).toBe(path.resolve("rel/images"));
      for (const raw of ["", "   "]) expect(loadConfig({ ...ok, HERDR_WEB_IMAGE_DIR: raw }).imageDir).toBe(path.join(os.tmpdir(), `herdr-web-images-${os.userInfo().uid}`));
    });
  });
});
