/*:
 * @target MZ
 * @plugindesc 月如序章 · 三段影片覆盖画布时暂停 Map224 的后台绘制
 * @help
 * 仅影响 Map224 上的 YR_Tower、YR_Ghost、YR_Dream（WebM 或 MP4）。
 * 保留游戏循环、按键、事件解释器及原生播放器。无参数，无存档字段。
 */
(() => {
    "use strict";
    const clip = /(?:^|\/)movies\/YR_(?:Tower|Ghost|Dream)\.(?:webm|mp4)(?:[?#].*)?$/;
    const canRender = Graphics._canRender;
    Graphics._canRender = function() {
        if (!canRender.call(this)) return false;
        // MZ 在 _canRender 之前已调用更新逻辑。逐次判断，不保存需要手动解除的锁。
        const video = Video._element;
        if (!video || this._canvas?.style.opacity !== "0" || !Video._isVisible()) {
            return true;
        }
        return !(SceneManager._scene instanceof Scene_Map &&
            $gameMap?.mapId() === 224 && !video.error && !video.ended &&
            clip.test(video.currentSrc || video.src));
    };
})();
