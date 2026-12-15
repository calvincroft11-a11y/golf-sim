// Build step (not shipped): give the app a valid ad-hoc signature after
// electron-builder edits its Info.plist. macOS silently refuses camera access to
// an app whose signature doesn't match its contents.
//
// Signing happens on a copy in the temp folder: iCloud-synced folders (like
// ~/Documents) keep adding Finder/file-provider attributes, which codesign rejects.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

exports.default = async (ctx) => {
  if (ctx.electronPlatformName !== "darwin") return;
  const name = `${ctx.packager.appInfo.productFilename}.app`;
  const app = path.join(ctx.appOutDir, name);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "golfsim-sign-"));
  const copy = path.join(tmp, name);
  const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
  try {
    run("ditto", ["--noextattr", "--norsrc", app, copy]);
    run("codesign", ["--force", "--deep", "--sign", "-", copy]);
    run("codesign", ["--verify", "--deep", "--strict", copy]);
    fs.rmSync(app, { recursive: true, force: true });
    run("ditto", ["--noextattr", "--norsrc", copy, app]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
