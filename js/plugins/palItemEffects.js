/*:
 * @target MZ
 * @plugindesc [v1.0] 仙剑98柔情版 道具脚本补完（金蚕王/九阴散/炼蛊皿/紫金葫芦/净衣符/金刚符/大蒜/复活取整）
 * @author DeepSeek
 *
 * @help
 * 补的是 palBattleCore / palPoison / palSpecialArts 里尚未接上「菜单有效性」
 * 或「ScriptOnUse」的道具。菜单先用 Game_Action.testApply 判有没有有效效果，
 * 所以只在 Game_Action.apply 里补效果是不够的（GPT 审计已实测）。
 *
 * 对应原版脚本（PC 为 SSS 脚本行号）：
 *   39 金蚕王   PC 39561  0x008D 升一级
 *   8  九阴散   PC 39502  已中毒：HP +999；未中毒：0x005F 立即死亡
 *   58 炼蛊皿   PC 39598  依次查五种卵各一枚 → 取一只卵，炼出「蛊」
 *   59 紫金葫芦 PC 39713  0x0034 依灵葫值炼药（实际 apply 由 palSpecialArts）
 *   44 净衣符   PC 39345  解赤、瘴、尸毒（实际 apply 由 palPoison）
 *   50 金刚符   PC 39556  护体 7 回合
 *   49 大蒜     PC 39536  额外毒抗 +30（只在本场战斗）
 *   28~31 复活道具：HP = 最大 HP × 10/30/50/100%，向下取整
 *
 * 排在 palBattleCore / palBattleSkillFx / palSpecialArts 之后加载。
 */

(() => {
    const PalItemFx = (window.PalItemFx = {});

    let _ids = null;
    const ids = () => {
        if (_ids) return _ids;
        const byName = name => {
            const it = $dataItems.find(x => x && x.name === name);
            return it ? it.id : 0;
        };
        _ids = {
            jiuyin: byName("九阴散"),
            jincanwang: byName("金蚕王"),
            dasuan: byName("大蒜"),
            jingangfu: byName("金刚符"),
            jingyifu: byName("净衣符"),
            liangu: byName("炼蛊皿"),
            zijin: byName("紫金葫芦"),
            puppet: byName("傀儡虫"),
            repel: byName("驱魔香"), lure: byName("十里香"), bee: byName("引路蜂"),
            gu: byName("蛊"),
            eggs: ["毒蛇卵", "毒蝎卵", "毒蟾卵", "蜘蛛卵", "蜈蚣卵"].map(byName),
            revive: {
                [byName("还魂香")]: 1,
                [byName("赎魂灯")]: 3,
                [byName("孟婆汤")]: 5,
                [byName("天香续命露")]: 10
            }
        };
        return _ids;
    };

    const hasAnyEgg = () => {
        const I = ids();
        return I.eggs.some(id => id && $gameParty.numItems($dataItems[id]) > 0);
    };

    // 这些道具原本在数据里没有 MZ effects，但原版有 ScriptOnUse。
    // 只在菜单有效性这一层放行；真正的效果仍在下面 apply / 现有插件里执行。
    const _palItemFxTestApply = Game_Action.prototype.testApply;
    Game_Action.prototype.testApply = function (target) {
        if (this.isItem() && !this._palThrow && target) {
            const I = ids();
            const id = this.item().id;
            if (id === I.puppet) return this.testLifeAndDeath(target);
            if (id === I.repel || id === I.lure || (id === I.bee && $gameParty.inBattle())) {
                return target.isAlive();
            }
            const alive = this.testLifeAndDeath(target) && target.isAlive();
            if (id === I.jiuyin || id === I.jincanwang || id === I.jingangfu ||
                id === I.dasuan) {
                return alive;
            }
            if (id === I.liangu) return alive && hasAnyEgg();
            if (id === I.zijin) return alive && ($gameParty._palCollect || 0) > 0;
            // 毒系道具的 ScriptOnUse 由 palPoison 执行，数据里没有 MZ effects；
            // 菜单先用 testApply 检查，得在这里让它们真正能按同源条件使用。
            if (window.PalPoison) {
                let poisonOk = false;
                const cure = PalPoison.cureStates(id);
                if (cure) {
                    poisonOk = alive && cure.some(sid => target.isStateAffected(sid));
                } else {
                    const cureLv = PalPoison.cureLevel(id);
                    if (cureLv) {
                        poisonOk = alive && target.states().some(st => {
                            const lv = PalPoison.levelOf(st.id);
                            return lv >= 0 && lv <= cureLv;
                        });
                    } else if (PalPoison.usePoisonState(id)) {
                        poisonOk = alive;
                    }
                }
                if (poisonOk) return true;
                // 数据里本身还有回复/持续效果的道具（酒/糯米糕/鬼枯藤等）
                // 继续走 MZ 的 testApply，不能因为当前没毒就屏蔽正常使用。
            }
        }
        return _palItemFxTestApply.call(this, target);
    };

    const stateByTag = tag => {
        const st = $dataStates.find(s => s && new RegExp("<" + tag + ">", "i").test(s.note || ""));
        return st ? st.id : 0;
    };

    // 全队物品的脚本只运行一次。战斗时 0x0038 固定走失败出口 38780，
    // 按 fight.c 4393-4404 即使传送失败也消耗一只引路蜂。
    const _applyGlobal = Game_Action.prototype.applyGlobal;
    Game_Action.prototype.applyGlobal = function () {
        _applyGlobal.call(this);
        if (!this.isItem() || this._palThrow) return;
        const id = this.item().id, I = ids();
        if (id === I.repel || id === I.lure) {
            $gameSystem._palChase = { range: id === I.repel ? 0 : 3, cycles: 600, frames: 0 };
        } else if (id === I.bee && $gameParty.inBattle()) {
            $gameMessage.setPositionType(1);
            $gameMessage.add("无任何效果");
        }
    };

    // game.h FPS=10，play.c 235 每个地图周期递减一次。MZ 每秒更新 60 次。
    const _updateMap = Game_Map.prototype.update;
    Game_Map.prototype.update = function (sceneActive) {
        _updateMap.call(this, sceneActive);
        const chase = $gameSystem._palChase;
        if (sceneActive && chase && ++chase.frames >= 6) {
            chase.frames = 0;
            if (--chase.cycles <= 0) delete $gameSystem._palChase;
        }
    };

    // 只作用于自主移动为「接近」的战斗事件，不改变普通 NPC 的路线。
    const _near = Game_Event.prototype.isNearThePlayer;
    Game_Event.prototype.isNearThePlayer = function () {
        const chase = $gameSystem._palChase;
        if (!chase || this._moveType !== 2 || !this.page()?.list.some(cmd => cmd.code === 301)) {
            return _near.call(this);
        }
        return Math.abs(this.deltaXFrom($gamePlayer.x)) + Math.abs(this.deltaYFrom($gamePlayer.y)) < 20 * chase.range;
    };

    const _palItemFxApply = Game_Action.prototype.apply;
    Game_Action.prototype.apply = function (target) {
        const wasDead = target?.hp === 0;
        const ret = _palItemFxApply.call(this, target);
        if (!this.isItem() || this._palThrow || !target) return ret;
        // RMMZ 的 Game_Action.prototype.apply() 没有 return result；此前
        // 按返回值判 result.used 恒为 undefined，导致本插件的补完效果全部不执行。
        const result = target.result();
        if (!result || !result.used) return ret;

        const I = ids();
        const id = this.item().id;

        // 金蚕王：原版 0x008D 调 PAL_PlayerLevelUp(role, 1)
        if (id === I.jincanwang && target.isActor() && !target.isMaxLevel()) {
            target.changeLevel(target.level + 1, false);
            target.refresh();
            return ret;
        }

        // 九阴散：PC 39502-39506
        if (id === I.jiuyin && target.isActor()) {
            const poisoned = target.states().some(st =>
                window.PalPoison ? PalPoison.isPoisonState(st.id) : false);
            if (poisoned) {
                target.gainHp(999);
            } else if (window.PalPoison) {
                PalPoison.kill(target);
            }
            return ret;
        }

        // 大蒜：原版 kBodyPartExtra.rgwPoisonResistance += 30，战后清除
        if (id === I.dasuan && target.isActor()) {
            target._palPoisonResistBonus = 30;
            return ret;
        }

        // 金刚符：0x002D 0x0006 0x0007（护体 7 回合）
        if (id === I.jingangfu && target.isActor()) {
            const sid = stateByTag("palProtect");
            if (sid && (target._stateTurns[sid] || 0) < 7) {
                target.addState(sid);
                target._stateTurns[sid] = 7;
            }
            return ret;
        }

        // 炼蛊皿：五种卵按 蛇/蝎/蟾/蛛/蜈 的顺序，取第一只，器皿保留
        if (id === I.liangu) {
            const eggId = I.eggs.find(eid => eid && $gameParty.numItems($dataItems[eid]) > 0);
            if (eggId) {
                $gameParty.loseItem($dataItems[eggId], 1);
                if (I.gu) $gameParty.gainItem($dataItems[I.gu], 1);
            }
            return ret;
        }

        // 复活道具：原版整数除法向下取整；MZ 先把死者移状态回 1 点，再按比例
        // 加血，会多 1 点。这里在现有效果之后直接校正到 maxHP * 百分比 / 10。
        const ratio = I.revive[id];
        if (ratio !== undefined && wasDead && target.isActor()) {
            target.setHp(Math.max(1, Math.floor(target.mhp * ratio / 10)));
            result.hpAffected = true;
            result.hpDamage = -target.hp;
            return ret;
        }

        return ret;
    };

    // 大蒜的毒抗属于本场战斗的 rgEquipmentEffect[kBodyPartExtra]，战斗结束清掉。
    const _palItemFxOnBattleEnd = Game_Actor.prototype.onBattleEnd ||
        Game_Battler.prototype.onBattleEnd;
    Game_Actor.prototype.onBattleEnd = function () {
        this._palPoisonResistBonus = 0;
        _palItemFxOnBattleEnd.call(this);
    };

})();
