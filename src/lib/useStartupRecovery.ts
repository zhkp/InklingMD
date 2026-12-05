// 启动恢复入口（#365 / #378）
//
// 只在桌面端跑；顺序固定为：
//   ① `beginSession()` 先把本次会话标成 `cleanExit:false`（进程被杀下次才有提示）
//   ② 便携迁移结果（#404）：一次性报告，取到即告知
//   ③ 读上次标记 + 草稿 → 明确询问用户「恢复 / 丢弃 / 稍后」
//   ④ 收尾清理「已处理且超过 TTL」的草稿
// ①② 都在模态弹窗之前：弹窗挂着时崩溃，本次会话仍要有 `cleanExit:false` 标记，
// 否则下次启动不会提示恢复。
//
// 为什么不自动恢复：一份过期草稿直接铺到编辑器里，用户很可能顺手保存，
// 把他在这期间对文件做的修改覆盖掉。

import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  portableMigrationMessage,
  takePortableMigration,
  type PortableMigration,
} from "./appDataRoot";
import {
  applyRecovery,
  beginSession,
  cleanupExpiredDrafts,
  discardDrafts,
  findRecoverableDrafts,
  markDraftsHandled,
} from "./session-recovery";
import { getNewWindowFilePath } from "./newWindow";

export const RECOVER = "恢复";
export const DISCARD = "丢弃";
export const LATER = "稍后";

/**
 * #404：便携模式首启把旧数据（themes / recovery）从旧位置复制到便携目录后，
 * 必须让用户看见。静默迁移等于把「我的主题怎么变成这份了」留给用户猜。
 */
async function reportPortableMigration(migration: PortableMigration): Promise<void> {
  const { text, kind } = portableMigrationMessage(migration);
  try {
    const { message } = await import("@tauri-apps/plugin-dialog");
    await message(text, { title: "便携模式数据迁移", kind });
  } catch {
    // 弹窗不可用（headless / 权限）不能影响启动：退化为控制台留痕
    console.warn("[portable] 数据迁移提示无法显示：", text.replace(/\n/g, " | "));
  }
}

export function useStartupRecovery(): void {
  useEffect(() => {
    if (!isTauri()) return;
    // 「在新窗口打开」派生的窗口不弹全局恢复提示：它的 label 每次都不同，而弹窗会列出
    // 并允许丢弃其它窗口的保留副本——一次误点就删掉主窗口要留的内容。
    // 会话标记仍要写、清理仍要做，只是不展示/不处理跨窗口副本。
    const derivedWindow = getNewWindowFilePath() !== null;
    let cancelled = false;
    /** 本次被恢复的 path：TTL 清理要放过它们 */
    const restored: string[] = [];

    void (async () => {
      // 先取旧标记再写新标记：`beginSession()` 会把同一个文件覆盖成 cleanExit:false，
      // 之后再读就永远读到 false（「上次正常退出不提示」会变成死代码）
      // 它必须在任何模态弹窗之前完成：否则弹窗挂着时崩溃，本次会话就没有
      // `cleanExit:false` 标记，下次启动不会提示恢复
      let previous: Awaited<ReturnType<typeof beginSession>> = null;
      try {
        previous = await beginSession();
      } catch (error) {
        // 会话标记写不进去只影响「下次启动会不会提示」，不能连带跳过后面的步骤
        console.warn("[startup-recovery] 写会话标记失败：", error);
      }

      // #404：迁移本身在 Rust setup 里完成（先于窗口创建），这里只负责告知结果。
      // 报告是**一次性**的（Rust 侧 take 即清空），所以取到就立刻显示，
      // 不能先取后放：中途 `return` / 组件卸载 / StrictMode 双跑都会让它永久丢失。
      // 这里刻意不看 `cancelled`：这是一次性启动提示，与组件存活无关。
      const migration = await takePortableMigration().catch((error: unknown) => {
        // 取走前 Rust 已清空状态：这里再失败就等于这份提示永久丢失，
        // 至少要留痕（否则「迁移了但没提示」无从查起）
        console.warn("[portable] 取迁移结果失败：", error);
        return null;
      });
      if (migration) await reportPortableMigration(migration);

      const drafts = derivedWindow ? [] : await findRecoverableDrafts(previous);
      if (cancelled) return;

      if (drafts.length > 0) {
        let choice: string | null = null;
        try {
          const { message } = await import("@tauri-apps/plugin-dialog");
          const files = drafts
            .slice(0, 5)
            .map((d) => `· ${d.title}`)
            .join("\n");
          // 全是「关闭时显式保留」的副本：不能再说「上次未正常退出」——
          // 那是完全正常的退出，用户只是要求留一份内容。
          const pinnedOnly = drafts.every((d) => d.pinned);
          const intro = pinnedOnly
            ? `有 ${drafts.length} 份你关闭时保留的恢复副本：`
            : `上次未正常退出，发现 ${drafts.length} 份未保存内容：`;
          choice = await message(
            `${intro}\n${files}${drafts.length > 5 ? "\n…" : ""}\n\n${
              pinnedOnly
                ? "恢复会把内容作为「未保存」标签打开；丢弃会永久移除这些保留副本。"
                : "恢复会把这些内容作为「未保存」标签打开，不会直接写盘。"
            }`,
            {
              title: pinnedOnly ? "保留的恢复副本" : "恢复未保存内容",
              kind: "warning",
              buttons: { yes: RECOVER, no: DISCARD, cancel: LATER },
            },
          );
        } catch {
          // 弹窗不可用（headless / 权限）：按「稍后」处理，草案留着下次再问
          choice = LATER;
        }

        // 自定义按钮在不同平台可能回传按钮文字或 Yes/No（与 useExitHandler / tabs 一致）
        if (!cancelled && (choice === RECOVER || choice === "Yes")) {
          // 恢复**不删**草稿：
          // ① `applyRecovery` 会跳过已打开的 path，删了就把那些内容彻底丢了；
          // ② 恢复出来的 tab 在下一次编辑前不会产生新草稿，此时崩溃等于没有副本。
          const { restoredPaths } = await applyRecovery(drafts);
          restored.push(...restoredPaths);
          // 恢复**不标 handled**：内容此刻只在编辑器里（下次编辑前不会写新草稿），
          // 标成「已处理」会让下次启动的 TTL 清理把它删掉
        } else if (!cancelled && (choice === DISCARD || choice === "No")) {
          await discardDrafts(drafts);
          await markDraftsHandled(drafts);
        }
      }

      // TTL 清理必须排除「刚被恢复」的草稿：它们可能已经很旧，但内容此刻只在编辑器里
      if (!cancelled) await cleanupExpiredDrafts(Date.now(), undefined, {
        exclude: new Set(restored),
      });
    })();

    return () => {
      cancelled = true;
    };
  }, []);
}
