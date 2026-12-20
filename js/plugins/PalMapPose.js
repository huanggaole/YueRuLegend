/*:
 * @target MZ
 * @plugindesc [v1.0] 原版地图事件：选择行走图/角色块、方向与帧（仅设置精灵显示状态）
 * @author project
 *
 * @help
 * 仅暴露两个事件可调用的函数，用于把 RMMZ 的原生“行走图”当作
 * “角色块 × 方向 × 帧”的图集来选帧：
 *
 *   PalMapPose.setActor(actorId, characterName, characterIndex, direction, pattern[, lock])
 *   PalMapPose.setEvent(eventId, characterName, characterIndex, direction, pattern[, lock])
 *
 * 它不执行剧情、不移动角色、不修改变量/物品/存档。事件页的逻辑、移动路线、
 * 对话和奖励仍由 RMMZ 原生事件指令完成，只把“原生事件无法直接指定的
 * 行走图方向/帧”交给这两个函数。
 * lock 默认 true：把该帧定住（RMMZ 默认会在角色静止约十几帧后把 pattern
 * 重置为1）。角色要开始行走前用 lock=false 调用或 releaseActor/releaseEvent
 * 解除定帧，行走动画就恢复由 RMMZ 原生移动路线驱动。
 */

(function () {
    "use strict";

    const Pose = window.PalMapPose = window.PalMapPose || {};

    // 原版地图没有“换行走图时先消失一瞬间”。在安全时机提前请求所需
    // 角色图位图，避免第一次切到 actor_walk9 / actor_walk3 时纹理还没就绪。
    Pose.preload = function () {
        for (const name of arguments) {
            if (name) {
                ImageManager.loadCharacter(name);
            }
        }
    };

    // 仅处理被这个 helper 定帧的普通地图角色；不影响战斗、菜单或未标记的角色。
    const _updatePattern = Game_CharacterBase.prototype.updatePattern;
    Game_CharacterBase.prototype.updatePattern = function () {
        if (this._palPoseLock !== undefined && this._palPoseLock !== null) {
            this.setPattern(this._palPoseLock);
            return;
        }
        return _updatePattern.apply(this, arguments);
    };

    function followerOf(actorId) {
        const followers = $gamePlayer.followers();
        const data = (followers && followers._data) || [];
        return data.find(follower => follower && follower.actor &&
            follower.actor().actorId() === actorId) || null;
    }

    /**
     * 修改队伍成员的行走图并立刻把对应的地图角色设到指定方向/帧。
     * 方向取 RMMZ 的 2/4/6/8，帧取 pattern 的 0/1/2。
     * actorId 是数据库角色 ID（不是队伍序号）。
     */
    Pose.setActor = function (actorId, characterName, characterIndex, direction, pattern, lock) {
        const actor = $gameActors.actor(actorId);
        if (!actor || !characterName) {
            return false;
        }
        actor.setCharacterImage(characterName, characterIndex || 0);
        let character = null;
        const leader = $gameParty.leader();
        if (leader && leader.actorId() === actorId) {
            character = $gamePlayer;
        } else {
            character = followerOf(actorId);
        }
        if (character) {
            character.setImage(characterName, characterIndex || 0);
            if (direction > 0) {
                character.setDirection(direction);
            }
            if (pattern >= 0) {
                character.setPattern(pattern);
            }
            if (lock === false) {
                // 解除定帧并恢复进入定帧前的行走/踏步开关，让原生移动路线重新接管。
                if (character._palSavedAnime) {
                    character.setWalkAnime(character._palSavedAnime.walk);
                    character.setStepAnime(character._palSavedAnime.step);
                    character._palSavedAnime = null;
                }
                character._palPoseLock = null;
            } else {
                // RMMZ 的 locate()/straighten() 在 walkAnime 或 stepAnime 为真时
                // 会把 _pattern 重置为1（MGO193列1是“跳起”帧）。定帧期间
                // 同时关闭这两个动画开关，转场后第一帧也保持用户指定的原帧。
                if (!character._palSavedAnime) {
                    character._palSavedAnime = {
                        walk: character.hasWalkAnime(),
                        step: character.hasStepAnime()
                    };
                }
                character.setWalkAnime(false);
                character.setStepAnime(false);
                character._palPoseLock = pattern;
            }
        }
        $gamePlayer.refresh();
        return true;
    };

    /**
     * 修改当前地图上某个事件的行走图并立刻选到指定方向/帧。
     * 不调用 event.refresh()，以免把事件页刚设置的 image 盖回去。
     */
    Pose.setEvent = function (eventId, characterName, characterIndex, direction, pattern, lock) {
        const event = $gameMap && $gameMap.event(eventId);
        if (!event || !characterName) {
            return false;
        }
        event.setImage(characterName, characterIndex || 0);
        if (direction > 0) {
            event.setDirection(direction);
        }
        if (pattern >= 0) {
            event.setPattern(pattern);
        }
        event._palPoseLock = lock === false ? null : pattern;
        return true;
    };

    Pose.releaseActor = function (actorId) {
        const leader = $gameParty.leader();
        const character = leader && leader.actorId() === actorId ? $gamePlayer : followerOf(actorId);
        if (character) {
            character._palPoseLock = null;
        }
    };

    Pose.releaseEvent = function (eventId) {
        const event = $gameMap && $gameMap.event(eventId);
        if (event) {
            event._palPoseLock = null;
        }
    };
})();
