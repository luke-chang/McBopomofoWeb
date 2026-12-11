#!/usr/bin/env node
// @ts-check
// Hands the engine folder this script sits in to the MacishType host of the
// platform it runs on: `npm run install:macishtype`, or
// `node output/macishtype/install.js` after `npm run build:macishtype`. Plain
// CommonJS so Node runs it as is; the hosts load only what manifest.json's
// entry imports, so they ignore this file.
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

/**
 * The engine's folder name inside the Windows and Linux engines folders. The
 * hosts key the engine's settings (and on Linux its input method) to it, so
 * it must stay the same across reinstalls.
 */
const ENGINE_NAME = "mcbopomofo";

/** The files `npm run build:macishtype` leaves in the engine folder. */
const ENGINE_FILES = ["manifest.json", "index.js", "McBopomofo.js"];

/** The fcitx5 addon that runs MacishType engines on Linux. */
const FCITX5_ADDON = "macishtype";

/** The input method fcitx5 lists the engine as. */
const FCITX5_INPUT_METHOD = `macishtype-${ENGINE_NAME}`;

const FCITX5_ADD_HINT = "Add 小麥注音 in fcitx5-configtool → Input Method.";

/**
 * What {@link installEngine} needs from the machine, injected for tests.
 * @typedef {object} InstallContext
 * @property {NodeJS.Platform} platform
 * @property {NodeJS.ProcessEnv} env
 * @property {string} homeDir
 * @property {(url: string) => boolean} openURL Opens a URL through the OS;
 *   returns whether that succeeded.
 * @property {(method: string, ...args: string[]) => unknown[] | undefined}
 *   callFcitx5 Calls a method of the running fcitx5's D-Bus controller, with
 *   busctl's signature-then-values arguments; returns the reply's values, or
 *   `undefined` when fcitx5 cannot be asked.
 * @property {(command: string) => boolean} launch Starts an app on its own,
 *   without waiting for it; returns whether it was found.
 * @property {(line: string) => void} log
 * @property {(line: string) => void} error
 */

/**
 * The URL that opens MacishType's Settings on macOS at the JS engine page,
 * with the folder picker already inside `folder`.
 *
 * Each path segment is percent-encoded with `encodeURIComponent`, never as a
 * form value: the host decodes with `URLComponents`, which keeps `+` as is.
 * @param {string} folder An absolute path.
 * @returns {string}
 */
const settingsURL = (folder) => {
  if (!path.posix.isAbsolute(folder)) {
    throw new Error(`The engine folder must be an absolute path: ${folder}`);
  }
  const encoded = folder.split("/").map(encodeURIComponent).join("/");
  return `macishtype://settings/JSExternal?folder=${encoded}`;
};

/**
 * Where the engine folder is linked into the host's engines folder on
 * Windows (`%LOCALAPPDATA%\MacishType\engines`) and Linux
 * (`$XDG_DATA_HOME/fcitx5/macishtype/engines`); `undefined` on macOS, whose
 * host keeps the folder the user picks instead.
 * @param {NodeJS.Platform} platform
 * @param {NodeJS.ProcessEnv} env
 * @param {string} homeDir
 * @returns {string | undefined}
 */
const engineLinkPath = (platform, env, homeDir) => {
  switch (platform) {
    case "win32": {
      const localAppData =
        env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
      return path.join(localAppData, "MacishType", "engines", ENGINE_NAME);
    }
    case "linux":
      return path.join(
        xdgDataHome(env, homeDir),
        "fcitx5",
        "macishtype",
        "engines",
        ENGINE_NAME,
      );
    default:
      return undefined;
  }
};

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} homeDir
 * @returns {string}
 */
const xdgDataHome = (env, homeDir) => {
  // The XDG spec says to ignore a relative XDG_DATA_HOME.
  const value = env.XDG_DATA_HOME;
  return value && path.isAbsolute(value)
    ? value
    : path.join(homeDir, ".local", "share");
};

/**
 * Where fcitx5-macishtype's addon file may sit, user data folder first:
 * `make dev-install` puts it there, `make install` and the packages under
 * /usr/share.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} homeDir
 * @returns {string[]}
 */
const fcitx5AddonPaths = (env, homeDir) => {
  // Relative entries in XDG_DATA_DIRS are ignored too.
  const dataDirs = (env.XDG_DATA_DIRS || "/usr/local/share:/usr/share")
    .split(":")
    .filter((dir) => path.isAbsolute(dir));
  return [xdgDataHome(env, homeDir), ...dataDirs].map((dir) =>
    path.join(dir, "fcitx5", "addon", `${FCITX5_ADDON}.conf`),
  );
};

/**
 * Reads what `busctl --json=short call` printed.
 * @param {string} stdout
 * @returns {unknown[] | undefined} The reply's values; `[]` for a method
 *   that replies with none.
 */
const parseBusctlReply = (stdout) => {
  const text = stdout.trim();
  if (text === "") {
    return [];
  }
  try {
    const reply = JSON.parse(text);
    return Array.isArray(reply?.data) ? reply.data : undefined;
  } catch {
    return undefined;
  }
};

/**
 * @param {string} folder
 * @returns {string[]}
 */
const missingEngineFiles = (folder) =>
  ENGINE_FILES.filter((name) => !fs.existsSync(path.join(folder, name)));

/**
 * The path as the file system spells it. The native call, unlike the JS
 * one, also fixes the letter case on case-insensitive volumes and expands
 * Windows 8.3 short names, so a path reached through a differently typed
 * working folder still compares equal.
 * @param {string} target
 * @returns {string}
 */
const canonicalPath = (target) => fs.realpathSync.native(target);

/**
 * @param {string} link
 * @param {string} folder A {@link canonicalPath}.
 * @returns {boolean}
 */
const resolvesTo = (link, folder) => {
  try {
    return canonicalPath(link) === folder;
  } catch {
    return false;
  }
};

/**
 * @param {string} folder
 * @param {InstallContext} context
 * @returns {boolean}
 */
const openPicker = (folder, context) => {
  if (!context.openURL(settingsURL(folder))) {
    context.error(
      "Could not open MacishType's Settings. Install MacishType, or update " +
        "it to a version that handles macishtype:// links.",
    );
    return false;
  }
  context.log(
    `MacishType's Settings shows a folder picker inside ${folder}. ` +
      "Click Open to load McBopomofo.",
  );
  context.log(
    "If the JS input source is not added yet, add it in System Settings → " +
      "Keyboard → Input Sources.",
  );
  return true;
};

/**
 * @param {string} folder
 * @param {string} link
 * @param {InstallContext} context
 * @returns {boolean}
 */
const linkFolder = (folder, link, context) => {
  /** @type {fs.Stats | undefined} */
  let stat;
  try {
    stat = fs.lstatSync(link);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") {
      throw error;
    }
  }

  if (stat === undefined) {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    // A junction needs no administrator rights or Developer Mode on Windows;
    // other platforms ignore the type.
    fs.symlinkSync(folder, link, "junction");
    context.log(`Linked ${link} → ${folder}.`);
  } else if (resolvesTo(link, folder)) {
    context.log(`${link} already links to ${folder}.`);
  } else if (stat.isSymbolicLink()) {
    context.error(
      `${link} links to ${fs.readlinkSync(link)}, not ${folder}. ` +
        "Remove that link, then run this again.",
    );
    return false;
  } else {
    context.error(
      `${link} already exists and is not a link to ${folder}. If it is a ` +
        "copy of the engine, its _storage/ holds your phrases: move them " +
        "into this folder's _storage/ first, remove the copy, then run " +
        "this again.",
    );
    return false;
  }
  return true;
};

/**
 * @param {unknown} value
 * @returns {unknown[]}
 */
const listOf = (value) => (Array.isArray(value) ? value : []);

/**
 * Whether the first field of an entry in a reply's list is `name`.
 * @param {unknown} list
 * @param {string} name
 * @returns {boolean}
 */
const listsName = (list, name) =>
  listOf(list).some((entry) => listOf(entry)[0] === name);

/**
 * Whether the list a fcitx5 method returns names `name`; false when fcitx5
 * cannot be asked.
 * @param {InstallContext} context
 * @param {string} method
 * @param {string} name
 * @returns {boolean}
 */
const fcitx5Lists = (context, method, name) =>
  listsName(context.callFcitx5(method)?.[0], name);

/**
 * @param {InstallContext} context
 * @returns {boolean}
 */
const fcitx5AddonInstalled = (context) =>
  fcitx5AddonPaths(context.env, context.homeDir).some((file) =>
    fs.existsSync(file),
  ) ||
  // A running fcitx5 knows its addons wherever they came from.
  fcitx5Lists(context, "GetAddons", FCITX5_ADDON);

/**
 * @param {InstallContext} context
 * @returns {boolean | undefined} `undefined` when fcitx5 cannot be asked,
 *   or stops answering partway.
 */
const inFcitx5Group = (context) => {
  const groups = context.callFcitx5("InputMethodGroups");
  if (groups === undefined) {
    return undefined;
  }
  for (const group of listOf(groups[0])) {
    const info = context.callFcitx5("InputMethodGroupInfo", "s", String(group));
    if (info === undefined) {
      return undefined;
    }
    if (listsName(info[1], FCITX5_INPUT_METHOD)) {
      return true;
    }
  }
  return false;
};

/**
 * @param {InstallContext} context
 * @returns {boolean}
 */
const listedByFcitx5 = (context) =>
  fcitx5Lists(context, "AvailableInputMethods", FCITX5_INPUT_METHOD);

/**
 * Opens fcitx5-configtool when the engine's input method is in none of
 * fcitx5's groups yet.
 * @param {InstallContext} context
 */
const addToFcitx5 = (context) => {
  const added = inFcitx5Group(context);
  if (added === undefined) {
    context.log(
      `${FCITX5_ADD_HINT} If it is not listed, press Update in the ` +
        '"Found updates" banner.',
    );
    return;
  }
  if (added) {
    context.log("小麥注音 is already in your fcitx5 input methods.");
    return;
  }
  // fcitx5 lists a new engine folder only after a rescan: the Update button
  // in configtool's "Found updates" banner.
  if (!listedByFcitx5(context)) {
    context.callFcitx5("Refresh");
    if (!listedByFcitx5(context)) {
      context.log(
        `fcitx5 does not list 小麥注音 yet: restart fcitx5. ${FCITX5_ADD_HINT}`,
      );
      return;
    }
  }
  const graphical = Boolean(context.env.DISPLAY || context.env.WAYLAND_DISPLAY);
  if (graphical && context.launch("fcitx5-configtool")) {
    context.log("Opened fcitx5-configtool: add 小麥注音 under Input Method.");
  } else {
    context.log(FCITX5_ADD_HINT);
  }
};

/**
 * @param {string} folder
 * @param {string} link
 * @param {InstallContext} context
 * @returns {boolean}
 */
const installOnWindows = (folder, link, context) => {
  if (!linkFolder(folder, link, context)) {
    return false;
  }
  context.log(
    "MacishType picks the engine up within a moment: choose 小麥注音 " +
      "from the MacishType badge on the taskbar.",
  );
  return true;
};

/**
 * @param {string} folder
 * @param {string} link
 * @param {InstallContext} context
 * @returns {boolean}
 */
const installOnLinux = (folder, link, context) => {
  if (!fcitx5AddonInstalled(context)) {
    context.error(
      "MacishType's fcitx5 addon is not installed. Install fcitx5-macishtype " +
        "from https://github.com/luke-chang/MacishType/releases, or run " +
        "`make install` in MacishType's fcitx5/, then run this again.",
    );
    return false;
  }
  if (!linkFolder(folder, link, context)) {
    return false;
  }
  addToFcitx5(context);
  return true;
};

/**
 * Hands the built engine folder to the MacishType host of this platform:
 * opens the folder picker on macOS, and links the folder into the engines
 * folder on Windows (as a junction) and Linux (as a symlink). Never replaces
 * what already sits at the link path. On Linux it first checks that
 * fcitx5-macishtype is installed, and afterwards opens fcitx5-configtool
 * when the input method is in none of fcitx5's groups.
 * @param {string} engineFolder
 * @param {InstallContext} context
 * @returns {boolean} Whether it succeeded.
 */
const installEngine = (engineFolder, context) => {
  const missing = missingEngineFiles(engineFolder);
  if (missing.length > 0) {
    context.error(
      `${engineFolder} is missing ${missing.join(", ")}. ` +
        "Run `npm run build:macishtype` first.",
    );
    return false;
  }
  const folder = canonicalPath(engineFolder);

  if (context.platform === "darwin") {
    return openPicker(folder, context);
  }
  const link = engineLinkPath(context.platform, context.env, context.homeDir);
  if (link === undefined) {
    context.error(`MacishType does not run on ${context.platform}.`);
    return false;
  }
  return context.platform === "linux"
    ? installOnLinux(folder, link, context)
    : installOnWindows(folder, link, context);
};

/**
 * The busctl arguments that call a method of fcitx5's D-Bus controller.
 * `--auto-start=no` keeps the call from starting an fcitx5 that is not
 * running, which its D-Bus service file would otherwise do; `--` keeps a
 * value that starts with `-` from reading as an option.
 * @param {string} method
 * @param {string[]} args The method's signature, then its values.
 * @returns {string[]}
 */
const busctlArguments = (method, ...args) => [
  "--user",
  "--json=short",
  "--auto-start=no",
  "--",
  "call",
  "org.fcitx.Fcitx5",
  "/controller",
  "org.fcitx.Fcitx.Controller1",
  method,
  ...args,
];

/**
 * @param {string} method
 * @param {string[]} args
 * @returns {unknown[] | undefined}
 */
const callFcitx5 = (method, ...args) => {
  const result = spawnSync("busctl", busctlArguments(method, ...args), {
    encoding: "utf8",
    timeout: 10000,
  });
  return result.status === 0 ? parseBusctlReply(result.stdout) : undefined;
};

/**
 * @param {string} command
 * @returns {boolean}
 */
const launchDetached = (command) => {
  const child = spawn(command, [], { detached: true, stdio: "ignore" });
  // A command that cannot start leaves no pid; the caller then prints the
  // hint, so its error event needs no message.
  child.on("error", () => {});
  child.unref();
  return child.pid !== undefined;
};

module.exports = {
  ENGINE_NAME,
  ENGINE_FILES,
  settingsURL,
  engineLinkPath,
  fcitx5AddonPaths,
  busctlArguments,
  parseBusctlReply,
  installEngine,
};

if (require.main === module) {
  try {
    const succeeded = installEngine(__dirname, {
      platform: process.platform,
      env: process.env,
      homeDir: os.homedir(),
      openURL: (url) =>
        spawnSync("open", [url], { stdio: "inherit" }).status === 0,
      callFcitx5,
      launch: launchDetached,
      log: (line) => console.log(line),
      error: (line) => console.error(line),
    });
    process.exitCode = succeeded ? 0 : 1;
  } catch (error) {
    console.error(/** @type {Error} */ (error).message);
    process.exitCode = 1;
  }
}
