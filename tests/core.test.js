// Run: node tests/core.test.js   (Node 18+)
const assert = require("assert");
const { execSync } = require("child_process");
const fs = require("fs"), os = require("os"), path = require("path");
const C = require("../js/core.js");

(async () => {
  // 1) blob hash == real `git hash-object`
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gp-"));
  const samples = {
    empty: Buffer.alloc(0),
    text: Buffer.from("hello world\n"),
    crlf: Buffer.from("a\r\nb\r\n"),
    bom: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("bom!\n")]),
    utf8: Buffer.from("বাংলা ✓ ünïcode\n"),
    bin: Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 37) % 256)),
  };
  let gitOk = true;
  try { execSync("git --version", { stdio: "ignore" }); } catch (_) { gitOk = false; }
  for (const [k, buf] of Object.entries(samples)) {
    const mine = await C.gitBlobSha(new Uint8Array(buf));
    if (gitOk) {
      const f = path.join(tmp, k); fs.writeFileSync(f, buf);
      const real = execSync(`git hash-object "${f}"`).toString().trim();
      assert.strictEqual(mine, real, `sha mismatch for ${k}`);
    }
  }
  console.log("✓ blob sha matches git hash-object" + (gitOk ? "" : " (git missing: skipped compare)"));

  // 2) text detection keeps BOM / CRLF byte-exact
  for (const k of ["crlf", "bom", "utf8"]) {
    const t = C.tryText(new Uint8Array(samples[k]));
    assert.notStrictEqual(t, null, k);
    assert.deepStrictEqual(Buffer.from(new TextEncoder().encode(t)), samples[k], "roundtrip " + k);
  }
  assert.strictEqual(C.tryText(new Uint8Array(samples.bin)), null);
  assert.strictEqual(C.tryText(new Uint8Array([0x61, 0, 0x62])), null);
  console.log("✓ text/binary detection + byte-exact roundtrip");

  // 3) ignore rules
  const ign = C.compileIgnore(C.ALWAYS_IGNORE, C.SMART_IGNORE, "*.log\nbuild/\n/secret.txt\n!keep.log\ndocs/**/tmp\n");
  const yes = ["node_modules/a/b.js", "x/node_modules/y.js", ".DS_Store", "a/.DS_Store", "app.log", "build/o.js", "secret.txt", "docs/a/b/tmp", "__pycache__/x.pyc", "z.pyc"];
  const no = ["src/app.js", "a/secret.txt", "keep.log", "buildx/a.js", "README.md", "src/build.js"];
  yes.forEach((p) => assert.ok(ign(p), "should ignore " + p));
  no.forEach((p) => assert.ok(!ign(p), "should keep " + p));
  console.log("✓ ignore rules");

  // 4) secrets
  assert.ok(C.scanSecrets(".env", "").length);
  assert.ok(!C.scanSecrets(".env.example", "A=1").length);
  assert.ok(C.scanSecrets("a.js", "const t='ghp_" + "a".repeat(36) + "'").length);
  assert.ok(C.scanSecrets("k.txt", "-----BEGIN RSA PRIVATE KEY-----\n").length);
  assert.ok(!C.scanSecrets("a.js", "console.log('hi')").length);
  console.log("✓ secret guard");

  // 5) diff
  const remote = new Map([["site/a.txt", { sha: "1", mode: "100644", type: "blob" }], ["site/b.txt", { sha: "2", mode: "100644", type: "blob" }], ["site/old.txt", { sha: "9", mode: "100644", type: "blob" }], ["other/x", { sha: "7", mode: "100644", type: "blob" }]]);
  const d = C.computeDiff([{ path: "a.txt", sha: "1" }, { path: "b.txt", sha: "X" }, { path: "c.txt", sha: "3" }], remote, { prefix: "site", mirror: true });
  assert.deepStrictEqual([d.added.length, d.modified.length, d.unchanged.length, d.deleted.map((x) => x.full)], [1, 1, 1, ["site/old.txt"]]);
  const d2 = C.computeDiff([{ path: "a.txt", sha: "1" }], remote, { prefix: "site", mirror: false });
  assert.strictEqual(d2.deleted.length, 0);
  console.log("✓ diff (new / modified / unchanged / mirror-delete, scoped to folder)");

  // 6) paths + chunking + pool
  assert.deepStrictEqual(C.stripCommonRoot(["p/a", "p/b/c"]), ["a", "b/c"]);
  assert.deepStrictEqual(C.stripCommonRoot(["p/a", "q/b"]), ["p/a", "q/b"]);
  assert.deepStrictEqual(C.stripCommonRoot(["a.txt"]), ["a.txt"]);
  assert.strictEqual(C.normalizePath("\\a\\\\b/./c/"), "a/b/c");
  assert.throws(() => C.normalizePrefix("a/../b"));
  assert.ok(C.isBadRepoPath("x/.git/config"));
  const big = Array.from({ length: 5 }, (_, i) => ({ path: "f" + i, content: "x".repeat(1.5 * 1024 * 1024) }));
  assert.ok(C.chunkEntries(big).length >= 2);
  let active = 0, peak = 0;
  await C.runPool(Array.from({ length: 20 }, (_, i) => i), 4, async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; });
  assert.ok(peak <= 4 && peak > 1);
  await assert.rejects(C.runPool([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error("boom"); }), /boom/);
  assert.strictEqual(C.modeFor("scripts/run.sh", null), "100755");
  assert.strictEqual(C.modeFor("a.txt", { mode: "100755" }), "100755");
  console.log("✓ paths, chunking, concurrency pool, file modes");
  console.log("\nALL CORE TESTS PASSED");
})().catch((e) => { console.error("✕", e); process.exit(1); });
