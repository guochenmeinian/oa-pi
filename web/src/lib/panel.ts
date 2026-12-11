/* 右侧面板宽度：环境面板和题目抽屉共用一个，拖过一次两边一起变。 */
export const PANEL_KEY = "oa.panelW";
export const PANEL_DEFAULT = 560;
export const PANEL_MIN = 340;

export function panelWidth(): number {
  if (typeof window === "undefined") return PANEL_DEFAULT;
  const w = Number(localStorage.getItem(PANEL_KEY));
  return w >= PANEL_MIN ? w : PANEL_DEFAULT;
}
