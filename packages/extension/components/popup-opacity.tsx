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
        <output className="ws-mono">{popupOpacity(value)}%</output>
      </span>
      <input
        type="range"
        min="0"
        max="100"
        value={popupOpacity(value)}
        onChange={(event) =>
          update({ popupOpacity: event.currentTarget.valueAsNumber })
        }
      />
    </label>
  );
}
