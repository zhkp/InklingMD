/** 行段间距偏好的唯一运行时口径。 */
export const CONTENT_SPACINGS = ["relaxed", "balanced", "compact"] as const;
export type ContentSpacing = (typeof CONTENT_SPACINGS)[number];
export const DEFAULT_CONTENT_SPACING: ContentSpacing = "balanced";

export function normalizeContentSpacing(value: unknown): ContentSpacing {
  return typeof value === "string" &&
    (CONTENT_SPACINGS as readonly string[]).includes(value)
    ? (value as ContentSpacing)
    : DEFAULT_CONTENT_SPACING;
}

/** 仅切换根属性：编辑器实例、文档、选区和滚动位置都不参与。 */
export function writeContentSpacingAttribute(value: unknown): ContentSpacing {
  const spacing = normalizeContentSpacing(value);
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-content-spacing", spacing);
  }
  return spacing;
}
