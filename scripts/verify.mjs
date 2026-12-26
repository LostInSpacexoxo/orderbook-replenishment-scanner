import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";

const dir = mkdtempSync(join(tmpdir(), "replenishment-"));
const run = (file, args, cwd = dir) =>
  execFileSync(file, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
try {
  const name = "orderbook-replenishment-scanner";
  const tarball = name + "-0.1.0.tgz";
  run("npm", ["pack", "--silent", "--pack-destination", dir], process.cwd());
  const files = run("tar", ["-tzf", tarball]).trim().split("\n");
  for (const file of files)
    assert.match(
      file,
      /^package\/(?:package\.json|README\.md|LICENSE|dist\/[a-z]+\.(?:js|d\.ts))$/,
    );
  run("tar", ["-xzf", tarball]);
  for (const file of files) {
    const content = readFileSync(join(dir, file), "utf8");
    assert.ok(!content.includes(process.cwd()), "Local build path in " + file);
    assert.ok(
      !/[/\\](?:workspace|home|Users|tmp)[/\\]|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:npm_|ghp_)[\w-]{30,}|(?:api[_-]?(?:secret|key)|passphrase|password|private[_-]?key)\s*[:=]\s*['"][^'"]{6,}['"]/i.test(
        content,
      ),
      "Unexpected path or sensitive content in " + file,
    );
  }
  const pkg = JSON.parse(
    readFileSync(join(dir, "package/package.json"), "utf8"),
  );
  assert.equal(pkg.name, name);
  assert.equal(pkg.scripts.postinstall, undefined);
  for (const required of [
    "README.md",
    "LICENSE",
    "dist/index.d.ts",
    pkg.bin[name],
  ])
    assert.ok(files.includes("package/" + required));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ private: true, type: "module" }),
  );
  run("npm", ["install", "--no-audit", "--no-fund", "./" + tarball]);
  assert.match(
    run(join(dir, "node_modules/.bin", name), ["--help"]),
    /scan --symbol/,
  );
  run(process.execPath, [
    "--input-type=module",
    "-e",
    `import {scan, watch, plan, analyze, exchanges} from '${name}';
if(exchanges.length!==10||[scan,watch,plan,analyze].some(fn=>typeof fn!=='function'))process.exit(1)`,
  ]);
  console.log(
    `Verified ${files.length} files, clean installation, offline help and ESM exports`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
