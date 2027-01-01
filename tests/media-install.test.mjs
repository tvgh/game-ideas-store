import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const labels = ["net.gameidea.media.discover", "net.gameidea.media"];
const text = path => readFile(path, "utf8");
const files = ["scripts/media-node.mjs", "scripts/media-queue.mjs", "scripts/media-convert.mjs", "scripts/media-sync.mjs",
  "scripts/media-discover.mjs", "scripts/media-state.mjs", "web/src/lib/media.ts", "web/src/lib/media-limits.ts"];

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "media-install-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, ".local/share/ke-wan-ji-media");
  const backup = join(home, "backups");
  const agents = join(home, "Library/LaunchAgents");
  const stage = join(home, "stage");
  const bin = join(home, "bin");
  const config = join(home, ".config/ke-wan-ji");
  for (const dir of [bin, agents, config, backup, ...[root, stage].flatMap(d => [join(d, "scripts"), join(d, "web/src/lib")])]) {
    await mkdir(dir, { recursive: true });
  }
  for (const file of files) {
    await copyFile(file, join(stage, file));
    await writeFile(join(root, file), "// old");
  }
  await copyFile("web/src/lib/media-limits.ts", join(root, "web/src/lib/media-limits.ts"));
  const installer = "scripts/install-media.sh";
  const script = await text(installer);
  await writeFile(join(stage, installer), script.replaceAll("/Users/Shared/nas/bak/download/backup-bycodex", backup));
  for (const name of ["state.json", "discovery.json"]) await writeFile(join(root, name), "{}");
  for (const label of labels) await writeFile(join(agents, label + ".plist"), "old");
  const token = join(config, "media-changes.env");
  await writeFile(token, "MEDIA_CHANGES_TOKEN=fixture\n", { mode: 0o600 });
  await writeFile(join(config, "media-upload.env"), "MEDIA_SYNC_TOKEN=" + "a".repeat(64), { mode: 0o600 });
  const log = join(home, "log");
  await writeFile(log, "");
  const fake = async (name, body) => writeFile(join(bin, name), "#!/bin/bash\n" + body, { mode: 0o755 });
  for (const tool of ["ffmpeg", "ffprobe", "cwebp", "sleep"]) await fake(tool, "exit 0");
  await fake("launchctl", [
    'echo "$@" >>"$HOME/log"',
    'if [[ "$1" == print ]]; then',
    '  if [[ "$BUSY" && "$2" == */"$BUSY" ]]; then echo "state = running"; else echo "state = not running"; fi',
    'elif [[ "$1" == bootout && "$STOP_FAIL" && "$2" == */"$STOP_FAIL" ]]; then exit 1',
    'elif [[ "$1" == bootstrap && "$START_FAIL" && "$3" == */"$START_FAIL.plist" ]] && ! grep -qx old "$3"; then exit 1',
    'fi',
  ].join("\n"));
  await fake("plutil", [
    '[[ "$1" == -lint ]] || exit 1',
    'echo lint >>"$HOME/log"',
    'if [[ "$LINT_FAIL" ]] && grep -q -- --sync "$2"; then exit 1; fi',
    process.platform === "darwin" ? 'exec /usr/bin/plutil -lint "$2"' : 'grep -q "<plist" "$2"',
  ].join("\n"));
  await writeFile(join(home, "mock.mjs"), [
    'import { appendFileSync } from "node:fs";',
    'global.fetch = async url => {',
    '  if (!String(url).endsWith("/api/media/changes?after=latest")) throw Error();',
    '  appendFileSync(process.env.HOME + "/log", "latest\\n");',
    '  return Response.json({ cursor: 1, items: [], has_more: false });',
    '};',
  ].join("\n"));
  function run(action, env = {}) {
    return spawnSync("bash", [installer, action], { cwd: stage, encoding: "utf8",
      env: { HOME: home, PATH: bin + ":" + process.env.PATH, NODE_OPTIONS: "--import=" + join(home, "mock.mjs"), ...env } });
  }
  return { run, root, stage, token, agents, log, backup };
}

test("staged preflight lints both agents, authenticates latest and touches no services or live state", async t => {
  const f = await setup(t);
  const result = f.run("--check");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual((await text(f.log)).trim().split("\n").sort(), ["latest", "lint", "lint"]);
  assert.equal(await text(join(f.root, "discovery.json")), "{}");
  await chmod(f.token, 0o644);
  assert.notEqual(f.run("--check").status, 0);
  await chmod(f.token, 0o600);
  await rm(join(f.stage, "scripts/media-state.mjs"));
  assert.notEqual(f.run("--check").status, 0);
});

test("apply installs two 60s RunAtLoad agents and restricts backups to runtime, plists and state", async t => {
  const f = await setup(t);
  const result = f.run("--apply");
  assert.equal(result.status, 0, result.stderr);
  const dir = join(f.backup, (await readdir(f.backup))[0]);
  for (const [index, label] of labels.entries()) {
    const name = label + ".plist";
    const xml = await text(join(f.agents, name));
    assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(xml, /<key>StartInterval<\/key>\s*<integer>60<\/integer>/);
    assert.ok(xml.includes(index ? "media-sync.mjs" : "media-discover.mjs"));
    assert.ok(xml.includes(index ? "--sync" : "--once"));
    assert.ok(xml.includes(index ? "/sync.log" : "/discovery.log"));
    assert.equal(await text(join(dir, name)), "old");
  }
  for (const file of ["state.json", "discovery.json"]) assert.equal((await stat(join(dir, file))).mode & 0o777, 0o600);
  assert.equal(await text(join(dir, "scripts/media-sync.mjs")), "// old");
  assert.ok(!(await readdir(dir, { recursive: true })).some(file => file.endsWith(".env")));
  assert.equal(await text(join(f.root, "scripts/media-state.mjs")), await text("scripts/media-state.mjs"));
});

test("lint failure or either busy job prevents any bootout", async t => {
  const f = await setup(t);
  for (const env of [{ LINT_FAIL: "1" }, ...labels.map(BUSY => ({ BUSY }))]) {
    assert.notEqual(f.run("--apply", env).status, 0);
    assert.doesNotMatch(await text(f.log), /bootout|bootstrap/);
  }
});

test("failure to stop the second job restores the first before replacing files", async t => {
  const f = await setup(t);
  assert.notEqual(f.run("--apply", { STOP_FAIL: labels[1] }).status, 0);
  assert.match(await text(f.log), /bootout .*discover\n(?:.*\n)*bootout .*media\nbootstrap .*discover.plist/);
  assert.equal(await text(join(f.root, "scripts/media-node.mjs")), "// old");
});

test("failed bootstrap restores old runtime files and both previous agents", async t => {
  const f = await setup(t);
  assert.notEqual(f.run("--apply", { START_FAIL: labels[1] }).status, 0);
  const log = await text(f.log);
  assert.ok(log.match(/bootstrap .*discover.plist/g)?.length >= 2);
  for (const label of labels) assert.equal(await text(join(f.agents, label + ".plist")), "old");
  assert.equal(await text(join(f.root, "scripts/media-sync.mjs")), "// old");
});

test("only Mac staging receives the discovery and state modules", async () => {
  const script = await text("scripts/deploy-media-host.sh");
  const mac = script.match(/if \[\[ "\$role" == macmini \]\]; then([\s\S]*?)else/)[1];
  for (const name of ["media-discover.mjs", "media-state.mjs"]) {
    assert.ok(mac.includes(name));
    assert.equal(script.split(name).length, 2);
  }
  assert.doesNotMatch(script, /files\+?=.*\.env/);
});

test("preflight rejects an upload configuration exposed to other users", async t => {
  const f = await setup(t);
  await chmod(join(f.token, "../media-upload.env"), 0o644);
  assert.notEqual(f.run("--check").status, 0);
  assert.doesNotMatch(await text(f.log), /bootout|bootstrap/);
});
