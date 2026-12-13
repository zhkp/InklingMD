// 重播种覆盖面对账（PR #471，评审 6315290742 item 1 解除条件④；
// 评审 6319223458 item 1 解除条件③升级新鲜度断言）：
//
// profiles.json 的默认档位是 quick（首个键；`benchmark.yml` / `benchmark-prod.yml` 的
// workflow_dispatch `profile` 输入默认值也是 quick）——PR/main 的常规判定与常规对照都走
// quick。本 PR 的教训：重播种 tab-switch 基线时只覆盖了 prod 的 full 通道，quick 通道
// 停留在 chunk=250 之前的参考值（M 206.9）；恢复 switchMs 相对 FAIL 判定后 M 档必然假 FAIL。
//
// 本测试锚定三件事，让「重播种覆盖默认档位而不只是 full」与「口径纪元真的切了」变成可机检的契约：
// ① 存在性：文档化 CI 通道里 quick（默认档位）与 full 的 tab-switch 基线都在；
// ② 新鲜度：prod 通道（prod-ci-ubuntu/ 前缀）下所有 tab-switch 基线的 updatedAt 不早于
//    chunk=250 口径变更时刻（2026-12-12T06:24Z，PR #469 合入点）。重播种若只补 full
//    漏掉 quick，quick 的 updatedAt 会停在锚点之前，本测试变红；
// ③ 口径纪元切换：prod 通道 tab-switch 基线的 historyEpoch 必须等于当前纪元（judgment.js
//    HISTORY_EPOCH，现值 chunk250）。失败模式（评审第 3 轮）：首次重播种只更新了 median，
//    history 里仍留 chunk=250 之前的旧点，referenceValue = max(median(全历史), median(最近4点))
//    被旧点拖回旧水位（M：210.9，仅为新 median 346.7 的 61%，分辨率 92%）——当时复算里的
//    「假 FAIL 解除」其实是 3σ 压制（delta 139.1 < noise 194.84），不是可比性修复。
//    评审第 4 轮（6319448135）把本条从 referenceValue === median 换成纪元断言：同口径重播种
//    会正常累积历史，滚动参考值（#270 防衰减）与最新 median 本就设计性分叉，等值断言在下一次
//    合法重播种必红（假红）；纪元声明 + withHistory 变纪元自动裁剪才是长期成立的契约。
//
// dev 通道（无 prod-ci-ubuntu 前缀）不受 ② 的新鲜度约束：dev 基线是「高水位」（2026-10
// 播种；实测当前水位低于基线 25.6%–75.8%，run 49087452653 S/M/L 全 PASS），没有假 FAIL
// 风险；重播种 dev 通道前先做水位核对（跑一次当前档位，超出基线才重播），见
// CONTRIBUTING.md「基线维护」。
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HISTORY_EPOCH } from "../perf/judgment.js";

const REPO = join(__dirname, "..", "..");
const BASELINE_ROOT = join(REPO, ".perf-baseline");
const PROFILES_PATH = join(REPO, "tests", "perf", "profiles.json");

/** chunk=250（PR #469）合入时刻——「按 chunk=250 口径重播种」的基准点。 */
const RESEED_ANCHOR_MS = Date.parse("2026-12-12T06:24:00Z");

interface Profiles {
  profiles: Record<string, string[]>;
}

function readProfiles(): Profiles {
  return JSON.parse(readFileSync(PROFILES_PATH, "utf8")) as Profiles;
}

/** 递归收集 dir 下所有 tab-switch-*.json（绝对路径）。 */
function collectTabSwitchFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTabSwitchFiles(p));
    else if (/^tab-switch-.*\.json$/.test(entry.name)) out.push(p);
  }
  return out;
}

describe("重播种覆盖锚定：默认档位（quick）不能只补 full", () => {
  it("profiles.json 的默认档位是 quick（首个键），含 S/M 档", () => {
    const p = readProfiles();
    const keys = Object.keys(p.profiles);
    // quick 既是 profiles.json 的首键，也是两个 benchmark 工作流 workflow_dispatch 的
    // profile 默认值。默认档位若变更：先改工作流默认值，再更新本锚点并按新默认档位重播种。
    expect(keys[0]).toBe("quick");
    expect(p.profiles.quick).toEqual(["S", "M"]);
  });

  it("默认档位（quick）与 full 的 tab-switch 基线在全部文档化 CI 通道存在", () => {
    const p = readProfiles();
    // CONTRIBUTING.md「基线维护」文档化的通道：prod 三通道 + dev 两通道。
    const channels: Array<{ dir: string; profile: string }> = [
      { dir: "prod-ci-ubuntu/quick/headless/r2", profile: "quick" },
      { dir: "prod-ci-ubuntu/quick/uncapped/r2", profile: "quick" },
      { dir: "prod-ci-ubuntu/full/uncapped/r3", profile: "full" },
      { dir: "quick/headless/r2", profile: "quick" },
      { dir: "full/headless/r3", profile: "full" },
    ];
    for (const { dir, profile } of channels) {
      for (const tier of p.profiles[profile]) {
        const rel = join(dir, `tab-switch-${tier}-rich.json`);
        expect(
          existsSync(join(BASELINE_ROOT, rel)),
          `缺少基线：.perf-baseline/${rel.split("\\").join("/")}——重播种漏了该通道`,
        ).toBe(true);
      }
    }
  });

  it("prod 通道全部 tab-switch 基线的 updatedAt 不早于 chunk=250 口径变更时刻", () => {
    const prodRoot = join(BASELINE_ROOT, "prod-ci-ubuntu");
    const files = collectTabSwitchFiles(prodRoot);
    // 防空绿：walk 必须真的找到默认档位的 prod 基线（quick 头两档至少 4 个文件：
    // S/M × headless/uncapped）。
    const rels = files.map((f) => f.slice(BASELINE_ROOT.length + 1).split("\\").join("/"));
    expect(rels.filter((r) => r.includes("prod-ci-ubuntu/quick/")).length).toBeGreaterThanOrEqual(4);

    for (const f of files) {
      const j = JSON.parse(readFileSync(f, "utf8")) as { updatedAt?: string };
      const t = Date.parse(j.updatedAt ?? "");
      const rel = f.slice(BASELINE_ROOT.length + 1).split("\\").join("/");
      expect(
        Number.isFinite(t) && t >= RESEED_ANCHOR_MS,
        `${rel} 的 updatedAt=${j.updatedAt} 早于 chunk=250 口径变更时刻（2026-12-12T06:24Z）：` +
          `重播种漏了该通道（很可能只补了 full、漏掉默认档位 quick）。` +
          `按 CONTRIBUTING.md「基线维护」补播：workflow_dispatch(profile=quick, update_baseline=true)`,
      ).toBe(true);
    }
  });

  it("prod 通道 tab-switch 基线的口径纪元已切换（historyEpoch === HISTORY_EPOCH）", () => {
    // 口径纪元机制（judgment.js HISTORY_EPOCH）：基线 JSON 的 historyEpoch 声明这批历史是在
    // 哪个测量口径下写入的；withHistory 在纪元变化时自动裁剪 history、写入时带上当前纪元。
    // 失败模式（#471 评审第 3 轮）：重播种只改 median、history 仍留旧口径点，参考值被旧点
    // 拖回旧水位——纪元断言 + 自动裁剪堵死该路径。
    // 为什么不用 referenceValue === median 做锚点（评审第 4 轮，6319448135）：同口径重播种
    // 会正常累积历史，滚动参考值（#270 防衰减）与最新 median 本就设计性分叉，等值断言在
    // 下一次合法重播种必红（假红）。纪元一致 ⟺ 历史按当前口径写入（withHistory 保证），
    // 这才是长期成立的契约。
    const prodRoot = join(BASELINE_ROOT, "prod-ci-ubuntu");
    const files = collectTabSwitchFiles(prodRoot);
    // 防空绿：walk 必须真的找到 prod tab-switch 基线（quick S/M × headless/uncapped 至少 4 个）。
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) {
      const rel = f.slice(BASELINE_ROOT.length + 1).split("\\").join("/");
      const j = JSON.parse(readFileSync(f, "utf8")) as { historyEpoch?: string };
      expect(
        j.historyEpoch,
        `${rel} historyEpoch=${j.historyEpoch ?? "未标注"} ≠ 当前纪元 ${HISTORY_EPOCH}：` +
          `该基线的历史不是当前测量口径下写入的（跨口径重播种没覆盖到它）。` +
          `按 CONTRIBUTING.md「基线维护」补播（workflow_dispatch + update_baseline=true），` +
          `withHistory 会在纪元变化时自动裁剪旧口径点`,
      ).toBe(HISTORY_EPOCH);
    }
  });
});