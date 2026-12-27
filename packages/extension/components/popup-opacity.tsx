import type { Translate } from "../categories";
import { popupOpacity, type UiAppearance } from "../theme";

export function PopupOpacity({
  value,
  update,
  t,
}: {
  value: number;
  update: (patch: Partial<UiAppearance>) => void;
  t: Translate;
}) {
  return (
    <label className="ws-opt-box">
      <span className="ws-sec-head">
        <span className="ws-opt-label">
          {t("Popup background opacity", "弹窗底色不透明度")}
        </span>
        <span className="ws-mono" aria-hidden="true">
          {popupOpacity(value)}%
        </span>
      </span>
      <input
        type="range"
        aria-label={t("Popup background opacity", "弹窗底色不透明度")}
        aria-valuetext={`${popupOpacity(value)}%`}
        min="0"
        max="100"
        value={popupOpacity(value)}
        onChange={(event) =>
          update({ popupOpacity: event.currentTarget.valueAsNumber })
        }
      />
      <span className="ws-muted-sm">
        {t(
          "Only the panel background changes. The browser controls the outer frame and blocks the page behind it.",
          "仅调整面板底色。浏览器控制外框，设为 0% 也无法透出下方网页。",
        )}
      </span>
    </label>
  );
}
