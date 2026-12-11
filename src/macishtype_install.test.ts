import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { InstallContext } from "../output/macishtype/install";
import {
  busctlArguments,
  engineLinkPath,
  fcitx5AddonPaths,
  installEngine,
  parseBusctlReply,
  settingsURL,
} from "../output/macishtype/install";

interface Recorder {
  context: InstallContext;
  out: string[];
  err: string[];
  opened: string[];
  launched: string[];
}

const INPUT_METHOD = "macishtype-mcbopomofo";

interface FakeFcitx5State {
  addons?: string[];
  groups?: Record<string, string[]>;
  available?: string[];
  availableAfterRefresh?: string[];
  // Methods that fail, as when fcitx5 stops answering.
  failing?: string[];
}

// A running fcitx5 as busctl reports it: each method returns the reply's
// values, decoded from JSON.
const fakeFcitx5 = (
  state: FakeFcitx5State = {},
): {
  call: InstallContext["callFcitx5"];
  calls: string[];
} => {
  const calls: string[] = [];
  const groups = state.groups ?? { Default: ["keyboard-us"] };
  let available = state.available ?? [INPUT_METHOD];
  const call = (method: string, ...args: string[]): unknown[] | undefined => {
    calls.push(method);
    if (state.failing?.includes(method)) {
      return undefined;
    }
    switch (method) {
      case "GetAddons":
        return [
          (state.addons ?? ["macishtype"]).map((name) => [
            name,
            name,
            "",
            0,
            true,
            true,
          ]),
        ];
      case "InputMethodGroups":
        return [Object.keys(groups)];
      case "InputMethodGroupInfo": {
        // busctl takes the signature first, then the group name.
        const items = args[0] === "s" ? groups[args[1]] : undefined;
        return items ? ["us", items.map((name) => [name, ""])] : ["", []];
      }
      case "AvailableInputMethods":
        return [
          available.map((name) => [name, name, name, "", name, "zh_TW", true]),
        ];
      case "Refresh":
        available = state.availableAfterRefresh ?? available;
        return [];
      default:
        return undefined;
    }
  };
  return { call, calls };
};

const makeContext = (
  overrides: Partial<InstallContext> = {},
  openSucceeds = true,
): Recorder => {
  const out: string[] = [];
  const err: string[] = [];
  const opened: string[] = [];
  const launched: string[] = [];
  const context: InstallContext = {
    platform: "linux",
    env: {},
    homeDir: "/home/me",
    openURL: (url) => {
      opened.push(url);
      return openSucceeds;
    },
    callFcitx5: () => undefined,
    launch: (command) => {
      launched.push(command);
      return true;
    },
    log: (line) => out.push(line),
    error: (line) => err.push(line),
    ...overrides,
  };
  return { context, out, err, opened, launched };
};

const addonFile = (dataFolder: string): string =>
  path.join(dataFolder, "fcitx5", "addon", "macishtype.conf");

const installAddon = (dataFolder: string): void => {
  const file = addonFile(dataFolder);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
};

// Whether paths that differ only in case name the same file here, as on
// default macOS and Windows volumes.
const caseInsensitiveFileSystem = ((): boolean => {
  const tmp = os.tmpdir();
  return tmp.toUpperCase() !== tmp && fs.existsSync(tmp.toUpperCase());
})();

describe("settingsURL", () => {
  test("points at the JS page with the folder as an absolute path", () => {
    expect(settingsURL("/Users/me/engine")).toBe(
      "macishtype://settings/JSExternal?folder=/Users/me/engine",
    );
  });

  test("percent-encodes spaces, query delimiters, plus signs and non-ASCII", () => {
    expect(settingsURL("/Users/me/My Engine+1/a&b=c#d?e%f/小麥")).toBe(
      "macishtype://settings/JSExternal?folder=" +
        "/Users/me/My%20Engine%2B1/a%26b%3Dc%23d%3Fe%25f/%E5%B0%8F%E9%BA%A5",
    );
  });

  test("rejects a relative folder, which the host would reject", () => {
    expect(() => settingsURL("engines/mine")).toThrow(/absolute/);
  });
});

describe("engineLinkPath", () => {
  test("uses LOCALAPPDATA on Windows", () => {
    expect(
      engineLinkPath("win32", { LOCALAPPDATA: "/appdata/local" }, "/home/me"),
    ).toBe(path.join("/appdata/local", "MacishType", "engines", "mcbopomofo"));
  });

  test("falls back to AppData/Local under home on Windows", () => {
    expect(engineLinkPath("win32", {}, "/home/me")).toBe(
      path.join(
        "/home/me",
        "AppData",
        "Local",
        "MacishType",
        "engines",
        "mcbopomofo",
      ),
    );
  });

  test("uses XDG_DATA_HOME on Linux", () => {
    expect(
      engineLinkPath("linux", { XDG_DATA_HOME: "/data" }, "/home/me"),
    ).toBe(path.join("/data", "fcitx5", "macishtype", "engines", "mcbopomofo"));
  });

  test("falls back to ~/.local/share on Linux, ignoring a relative XDG_DATA_HOME", () => {
    const expected = path.join(
      "/home/me",
      ".local",
      "share",
      "fcitx5",
      "macishtype",
      "engines",
      "mcbopomofo",
    );
    expect(engineLinkPath("linux", {}, "/home/me")).toBe(expected);
    expect(
      engineLinkPath("linux", { XDG_DATA_HOME: "relative/data" }, "/home/me"),
    ).toBe(expected);
  });

  test("has no link path on macOS or other platforms", () => {
    expect(engineLinkPath("darwin", {}, "/Users/me")).toBeUndefined();
    expect(engineLinkPath("freebsd", {}, "/home/me")).toBeUndefined();
  });
});

describe("fcitx5AddonPaths", () => {
  test("looks in XDG_DATA_HOME, then each XDG_DATA_DIRS folder", () => {
    expect(
      fcitx5AddonPaths(
        { XDG_DATA_HOME: "/data", XDG_DATA_DIRS: "/opt/share:/usr/share" },
        "/home/me",
      ),
    ).toEqual([
      addonFile("/data"),
      addonFile("/opt/share"),
      addonFile("/usr/share"),
    ]);
  });

  test("falls back to the XDG defaults, ignoring relative folders", () => {
    const expected = [
      addonFile(path.join("/home/me", ".local", "share")),
      addonFile("/usr/local/share"),
      addonFile("/usr/share"),
    ];
    expect(fcitx5AddonPaths({}, "/home/me")).toEqual(expected);
    expect(
      fcitx5AddonPaths(
        {
          XDG_DATA_HOME: "data",
          XDG_DATA_DIRS: "share:/usr/local/share::/usr/share",
        },
        "/home/me",
      ),
    ).toEqual(expected);
  });
});

describe("busctlArguments", () => {
  // --auto-start=no: fcitx5 ships a D-Bus service file, so a call would
  // otherwise start an fcitx5 that is not running, next to whatever input
  // method is. --: a value may start with "-".
  test("calls fcitx5's controller without starting fcitx5", () => {
    expect(busctlArguments("InputMethodGroupInfo", "s", "-預設")).toEqual([
      "--user",
      "--json=short",
      "--auto-start=no",
      "--",
      "call",
      "org.fcitx.Fcitx5",
      "/controller",
      "org.fcitx.Fcitx.Controller1",
      "InputMethodGroupInfo",
      "s",
      "-預設",
    ]);
  });
});

describe("parseBusctlReply", () => {
  test("returns the reply's values", () => {
    const stdout = '{"type":"sa(ss)","data":["us",[["keyboard-us",""]]]}\n';
    expect(parseBusctlReply(stdout)).toEqual(["us", [["keyboard-us", ""]]]);
  });

  test("returns no values for a method that replies with none", () => {
    expect(parseBusctlReply("")).toEqual([]);
    expect(parseBusctlReply("\n")).toEqual([]);
  });

  test("rejects output that is not a busctl reply", () => {
    expect(parseBusctlReply("Call failed")).toBeUndefined();
    expect(parseBusctlReply('{"type":"s"}')).toBeUndefined();
    expect(parseBusctlReply("null")).toBeUndefined();
  });
});

describe("installEngine", () => {
  let sandbox: string;
  let engine: string;

  beforeEach(() => {
    sandbox = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "macishtype-install-")),
    );
    engine = path.join(sandbox, "output", "macishtype");
    fs.mkdirSync(engine, { recursive: true });
    for (const name of ["manifest.json", "index.js", "McBopomofo.js"]) {
      fs.writeFileSync(path.join(engine, name), "");
    }
  });

  afterEach(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  test("refuses to install before the engine is built", () => {
    fs.rmSync(path.join(engine, "McBopomofo.js"));
    const { context, err, opened } = makeContext({ platform: "darwin" });

    expect(installEngine(engine, context)).toBe(false);
    expect(err.join("\n")).toMatch(/McBopomofo\.js/);
    expect(err.join("\n")).toMatch(/npm run build:macishtype/);
    expect(opened).toEqual([]);
  });

  // The macOS branch builds a POSIX URL from the real engine folder, which
  // is a drive-letter path on Windows, where this branch never runs.
  (process.platform === "win32" ? describe.skip : describe)("on macOS", () => {
    test("opens the JS folder picker inside the engine folder", () => {
      const { context, out, opened } = makeContext({ platform: "darwin" });

      expect(installEngine(engine, context)).toBe(true);
      expect(opened).toEqual([settingsURL(engine)]);
      expect(out.join("\n")).toMatch(/Open/);
    });

    test("resolves the engine folder before building the URL", () => {
      const alias = path.join(sandbox, "alias");
      fs.symlinkSync(engine, alias, "junction");
      const { context, opened } = makeContext({ platform: "darwin" });

      expect(installEngine(path.join(alias, "."), context)).toBe(true);
      expect(opened).toEqual([settingsURL(engine)]);
    });

    test("explains a failed open", () => {
      const { context, err } = makeContext({ platform: "darwin" }, false);

      expect(installEngine(engine, context)).toBe(false);
      expect(err.join("\n")).toMatch(/macishtype:\/\//);
    });
  });

  describe.each([
    ["win32", { LOCALAPPDATA: "<sandbox>" }, ["MacishType", "engines"]],
    [
      "linux",
      { XDG_DATA_HOME: "<sandbox>" },
      ["fcitx5", "macishtype", "engines"],
    ],
  ] as const)("on %s", (platform, envTemplate, enginesRoot) => {
    let link: string;
    let env: NodeJS.ProcessEnv;

    beforeEach(() => {
      env = Object.fromEntries(
        Object.entries(envTemplate).map(([key, value]) => [
          key,
          value.replace("<sandbox>", path.join(sandbox, "data")),
        ]),
      );
      link = path.join(sandbox, "data", ...enginesRoot, "mcbopomofo");
      // Only the Linux host needs it; it is a stray file to Windows.
      installAddon(path.join(sandbox, "data"));
    });

    test("links the engine into a new engines folder", () => {
      const { context, out } = makeContext({ platform, env });

      expect(installEngine(engine, context)).toBe(true);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(fs.realpathSync.native(link)).toBe(engine);
      expect(out.join("\n")).toContain(link);
    });

    test("leaves an existing link to this engine alone", () => {
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(engine, link, "junction");
      const { context, out } = makeContext({ platform, env });

      expect(installEngine(engine, context)).toBe(true);
      expect(fs.realpathSync.native(link)).toBe(engine);
      expect(out.join("\n")).toMatch(/already/);
    });

    (caseInsensitiveFileSystem ? test : test.skip)(
      "recognizes its own link when the engine path differs in case",
      () => {
        fs.mkdirSync(path.dirname(link), { recursive: true });
        fs.symlinkSync(engine, link, "junction");
        const { context, out } = makeContext({ platform, env });

        const recased = path.join(sandbox, "OUTPUT", "macishtype");
        expect(installEngine(recased, context)).toBe(true);
        expect(out.join("\n")).toMatch(/already/);
      },
    );

    test("keeps a link to another folder and says where it points", () => {
      const other = path.join(sandbox, "other");
      fs.mkdirSync(other);
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(other, link, "junction");
      const { context, err } = makeContext({ platform, env });

      expect(installEngine(engine, context)).toBe(false);
      expect(fs.realpathSync.native(link)).toBe(other);
      expect(err.join("\n")).toContain(other);
    });

    test("keeps a dangling link", () => {
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(path.join(sandbox, "gone"), link, "junction");
      const { context, err } = makeContext({ platform, env });

      expect(installEngine(engine, context)).toBe(false);
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
      expect(err.join("\n")).toContain(path.join(sandbox, "gone"));
    });

    test("keeps a copied engine folder, which may hold user phrases", () => {
      fs.mkdirSync(path.join(link, "_storage"), { recursive: true });
      const { context, err } = makeContext({ platform, env });

      expect(installEngine(engine, context)).toBe(false);
      expect(fs.lstatSync(link).isDirectory()).toBe(true);
      expect(err.join("\n")).toMatch(/_storage/);
    });
  });

  describe("on Linux, with fcitx5", () => {
    let link: string;
    let env: NodeJS.ProcessEnv;

    const unreachable: Partial<InstallContext> = {
      callFcitx5: () => undefined,
    };

    const install = (
      state?: FakeFcitx5State,
      overrides: Partial<InstallContext> = {},
    ): Recorder & { ok: boolean; calls: string[] } => {
      const fcitx5 = fakeFcitx5(state);
      const recorder = makeContext({
        env,
        callFcitx5: fcitx5.call,
        ...overrides,
      });
      const ok = installEngine(engine, recorder.context);
      return { ...recorder, ok, calls: fcitx5.calls };
    };

    beforeEach(() => {
      env = {
        XDG_DATA_HOME: path.join(sandbox, "data"),
        XDG_DATA_DIRS: [
          path.join(sandbox, "local"),
          path.join(sandbox, "usr"),
        ].join(":"),
        DISPLAY: ":0",
      };
      link = path.join(
        sandbox,
        "data",
        "fcitx5",
        "macishtype",
        "engines",
        "mcbopomofo",
      );
    });

    test.each<[string, Partial<InstallContext>]>([
      ["a running fcitx5 has not loaded it", {}],
      ["fcitx5 cannot be asked", unreachable],
    ])(
      "refuses to link before the addon is installed, when %s",
      (_, overrides) => {
        const { ok, err, launched } = install(
          { addons: ["clipboard"] },
          overrides,
        );

        expect(ok).toBe(false);
        expect(fs.existsSync(link)).toBe(false);
        expect(err.join("\n")).toMatch(/fcitx5-macishtype/);
        expect(launched).toEqual([]);
      },
    );

    test.each([
      ["the user data folder (make dev-install)", "data"],
      ["a system data folder (make install, packages)", "usr"],
    ])("finds the addon file in %s", (_, folder) => {
      installAddon(path.join(sandbox, folder));

      expect(install(undefined, unreachable).ok).toBe(true);
      expect(fs.realpathSync.native(link)).toBe(engine);
    });

    test("trusts a running fcitx5 that has loaded the addon", () => {
      expect(install().ok).toBe(true);
      expect(fs.realpathSync.native(link)).toBe(engine);
    });

    describe("once linked", () => {
      beforeEach(() => {
        installAddon(path.join(sandbox, "usr"));
      });

      test("leaves fcitx5-configtool closed when 小麥注音 is in any group", () => {
        const { ok, out, launched } = install({
          groups: { Default: ["keyboard-us"], 預設: [INPUT_METHOD] },
        });

        expect(ok).toBe(true);
        expect(launched).toEqual([]);
        expect(out.join("\n")).toMatch(/already in your fcitx5 input methods/);
      });

      test("opens fcitx5-configtool when 小麥注音 is in no group", () => {
        const { ok, out, launched, calls } = install();

        expect(ok).toBe(true);
        expect(launched).toEqual(["fcitx5-configtool"]);
        expect(calls).not.toContain("Refresh");
        expect(out.join("\n")).toMatch(/Opened fcitx5-configtool/);
      });

      test("has fcitx5 rescan first when it does not list 小麥注音 yet", () => {
        const { launched, calls } = install({
          available: [],
          availableAfterRefresh: [INPUT_METHOD],
        });

        expect(calls).toContain("Refresh");
        expect(launched).toEqual(["fcitx5-configtool"]);
      });

      test("asks for a restart when fcitx5 still does not list 小麥注音", () => {
        const { ok, out, launched } = install({
          available: [],
          availableAfterRefresh: [],
        });

        expect(ok).toBe(true);
        expect(launched).toEqual([]);
        expect(out.join("\n")).toMatch(/restart fcitx5/);
      });

      test("opens a window in a Wayland session", () => {
        const { launched } = install(undefined, {
          env: { ...env, DISPLAY: undefined, WAYLAND_DISPLAY: "wayland-0" },
        });

        expect(launched).toEqual(["fcitx5-configtool"]);
      });

      test("opens no window without a graphical session", () => {
        const { ok, out, launched } = install(undefined, {
          env: { ...env, DISPLAY: undefined },
        });

        expect(ok).toBe(true);
        expect(launched).toEqual([]);
        expect(out.join("\n")).toMatch(/Add 小麥注音 in fcitx5-configtool/);
      });

      test("says where to add 小麥注音 when fcitx5-configtool is missing", () => {
        const { ok, out } = install(undefined, { launch: () => false });

        expect(ok).toBe(true);
        expect(out.join("\n")).toMatch(/Add 小麥注音 in fcitx5-configtool/);
      });

      test("says where to add 小麥注音 when fcitx5 cannot be asked", () => {
        const { ok, out, launched } = install(undefined, unreachable);

        expect(ok).toBe(true);
        expect(launched).toEqual([]);
        expect(out.join("\n")).toMatch(/Add 小麥注音 in fcitx5-configtool/);
        expect(out.join("\n")).toMatch(/Found updates/);
      });

      // Each later call would wait out busctl's timeout.
      test("stops asking once fcitx5 stops answering", () => {
        const { ok, out, launched, calls } = install({
          failing: ["InputMethodGroupInfo"],
        });

        expect(ok).toBe(true);
        expect(calls).toEqual(["InputMethodGroups", "InputMethodGroupInfo"]);
        expect(launched).toEqual([]);
        expect(out.join("\n")).toMatch(/Found updates/);
      });

      test("stops before fcitx5 when the link cannot be made", () => {
        fs.mkdirSync(path.join(link, "_storage"), { recursive: true });
        const { ok, launched, calls } = install();

        expect(ok).toBe(false);
        expect(launched).toEqual([]);
        expect(calls).toEqual([]);
      });
    });
  });

  test("leaves fcitx5 alone on Windows", () => {
    const fcitx5 = fakeFcitx5();
    const { context, launched } = makeContext({
      platform: "win32",
      env: { LOCALAPPDATA: path.join(sandbox, "data") },
      callFcitx5: fcitx5.call,
    });

    expect(installEngine(engine, context)).toBe(true);
    expect(fcitx5.calls).toEqual([]);
    expect(launched).toEqual([]);
  });

  test("refuses an unsupported platform", () => {
    const { context, err } = makeContext({ platform: "freebsd" });

    expect(installEngine(engine, context)).toBe(false);
    expect(err.join("\n")).toMatch(/freebsd/);
  });
});
