/*:
 * @target MZ
 * @plugindesc [v1.0] 仙剑98柔情版 仙术脚本效果（下毒/即死/昏睡/疯魔/复活/解毒/增益）
 * @author AI Assistant
 *
 * @help
 * 原版每个仙术的「实际作用」并不写在 Magics.csv 里，而是挂在仙术对象的
 * ScriptOnUse / ScriptOnSuccess 脚本上（sdlpal script.c 的 opcode）。
 * 本插件把那些脚本逐条反编译后做成一张效果表，在仙术结算时还原。
 *
 * 必须排在 palBattleCore.js 之后加载。
 *
 * ===== 效果表来源（script.c opcode） =====
 *  0x0028 给敌人下毒   operand[1]=毒对象 555三尸蛊/560金蚕蛊 → 敌人毒状态 25/30
 *  0x0029 给我方下毒   operand[1]=毒对象 553瘴毒            → 我方毒状态 22
 *  0x002E 给敌人上状态 operand[0]=状态号(0疯魔/2昏睡) operand[1]=回合数
 *  0x002D 给我方上状态 operand[0]=状态号(5勇/6护/7疾/8双击) operand[1]=回合数
 *  0x0022 复活         HP = 最大体力 × operand[1] / 10，并解毒 + 清状态
 *  0x002B 按种类解毒   operand[1]=毒对象 551赤毒/553瘴毒/552尸毒
 *  0x002C 按等级解毒   operand[1]=毒等级
 *  0x002F 移除玩家状态 operand[0]=状态号
 *  0x0060 立即 KO（夺魂，前置 0x0006 按 32% 概率判定）
 *  0x003A 逃跑（金蝉脱壳）  0x0033 收集敌人（灵葫咒）  0x006A 偷窃（飞龙探云手）
 *
 * ===== 状态号对照（global.h 42-55，PAL_CLASSIC） =====
 *  0 疯魔(Confused) 1 定身 2 昏睡 3 咒封 5 勇(Bravery) 6 护(Protect)
 *  7 疾(Haste) 8 双击(DualAttack)
 *
 * ===== 尚未还原 =====
 *  · 灵葫咒(84) 收妖炼蛊、飞龙探云手(98) 偷窃、金蝉脱壳(99) 逃跑 —— 需要对应系统
 *    （金蝉脱壳/灵葫咒已由 palSpecialArts.js 实现）
 *
 * ===== 敌用分支（v1.1 补，见 ENEMY_FX）=====
 * 敌人放回梦/夺魂/鬼降时走仙术脚本的 0x0068「敌方回合」分支（Scripts.json）：
 *  回梦 0xA851：0x0006 门 70 → 69% → 39391（0x002D 状态2昏睡×3回合）
 *  夺魂 0xA873：0x0006 门 30 → 29% → 0x005F 我方立即暴毙
 *  鬼降 0xA85C：0x0006 门 50 → 49% → 39398（0x002D 状态0疯魔×3回合）
 * 另修正：我方鬼降的 0x0006 门是 44（成功 43%），旧表错写成 100。
 */

(() => {
    const PalSkillFx = (window.PalSkillFx = {});

    const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));

    //=============================================================================
    // 仙术脚本效果表（key = 原版 MagicID）
    //=============================================================================

    PalSkillFx.SCRIPTS = {
        // ---- 我方对敌：下毒（0x0028，先过敌人巫抗 RandomLong(0,9) >= wResistanceToSorcery）
        48: { poisonEnemy: 25, chance: 100 },  // 三尸咒   → 三尸蛊毒·敌
        63: { poisonEnemy: 25, chance: 100 },  // 万蛊蚀天 → 三尸蛊毒·敌
        91: { poisonEnemy: 30, chance: 100 },  // 毒吞天下 → 金蚕蛊毒·敌
        // ---- 敌对我：下毒（0x0029，过我方毒抗 RandomLong(1,100) > 毒抗）
        70: { poisonActor: 22 },               // 咒蛇   → 瘴毒
        101: { poisonActor: 22 },              // 大咒蛇 → 瘴毒
        // ---- 即死（0x0060，前置 0x0006：RandomLong(1,100) >= 33 才跳走 → 成功 32%）
        67: { instantDeath: 33 },              // 夺魂
        // ---- 给敌人上状态（0x002E；回梦还有 0x0006：>= 60 才跳走 → 成功 59%）
        66: { enemyState: 10, turns: 4, chance: 60 },  // 回梦 → 昏睡3 状态（4 回合）
        68: { enemyState: 9, turns: 4, chance: 44 },   // 鬼降 → 疯魔（0x0006 门 44 → 成功 43%）
        // ---- 复活（0x0022：HP = 最大体力 × n / 10）
        36: { revive: 1 },                     // 还魂咒 → 10% 体力
        37: { revive: 3 },                     // 赎魂   → 30% 体力
        // ---- 解毒 / 解状态
        38: { curePoison: [20, 22, 21] },      // 净衣咒 → 解赤毒/瘴毒/尸毒
        52: { curePoisonLevel: 2, clearStates: true }, // 灵血咒 → 解等级≤2的毒 + 清0~3状态
        31: { clearStates: true },             // 冰心诀 → 清 0~3 号状态（疯魔/定身/昏睡/咒封）
        // ---- 增益（0x002D 给我方上状态）
        39: { buff: 31, turns: 7 },            // 金刚咒     → 护体（金刚护体）
        40: { buff: 31, turns: 9 },            // 真元护体   → 护体
        41: { buff: 32, turns: 7 },            // 天罡战气   → 勇（天罡战气）
        95: { buff: 34, turns: 5 },            // 醉仙望月步 → 双击（醉仙望月）
        97: { buff: 33, turns: 9 },            // 仙风云体术 → 疾（仙风云体，PAL_CLASSIC 速度×3）
        47: { trance: true }                   // 梦蛇 → 变身（原版 PC 43028-43030）
    };

    // 我方状态号 → RMMZ 状态 ID（含同类的 4/5/11/19 等变体）。
    // 0 疯魔 1 定身 2 昏睡 3 咒封 4 傀儡 5 勇 6 护 7 疾 8 双击
    const PAL_STATUS_TO_MZ = {
        0: [9, 11],
        1: [4, 5, 7],
        2: [10, 19],
        3: [6],
        4: [41],
        5: [32],
        6: [31],
        7: [33],
        8: [34]
    };

    //=============================================================================
    // 敌用分支（0x0068「敌方回合才跳」之后的代码路径，Scripts.json 实测）
    //   chance 对齐 0x0006：RandomLong(1,100) >= chance → 失败，成功 = (chance-1)%
    //=============================================================================

    PalSkillFx.ENEMY_FX = {
        66: { state: 10, turns: 3, chance: 70 },  // 回梦：69% → 我方昏睡 3 回合（39391: 0x002D 状态2×3）
        67: { kill: true, chance: 30 },           // 夺魂：29% → 我方立即暴毙（43123-43124: 0x005F）
        68: { state: 9, turns: 3, chance: 50 },   // 鬼降：49% → 我方疯魔 3 回合（39398: 0x002D 状态0×3）
        // 敌方施毒分支（PC 43099/43101/43047/43039），全部走 0x0029：
        63: { poisonActor: 12 },                 // 万蛊蚀天 → 三尸蛊毒(555)
        70: { poisonActor: 22 },                 // 咒蛇 → 瘴毒(553)
        91: { poisonActor: 17 },                 // 毒吞天下 → 金蚕蛊毒(560)
        101: { poisonActor: 22 }                 // 大咒蛇 → 瘴毒(553)
    };

    //=============================================================================
    // 敌人巫抗（Objects.csv 敌人对象的 Word1 = wResistanceToSorcery）
    //=============================================================================

    PalSkillFx.enemySorceryRes = function (enemy) {
        const meta = PalBattleCore.enemyMeta(enemy);
        return meta ? (meta.sorc || 0) : 0;
    };

    // 梦蛇 Trance：PC 43028-43030 的 0x0031/0x0030。
    // 原版临时把战斗图切成编号 5（0 基；对应项目 sv_actors 的 6-* 组），
    // 并把基础武术、身法各追加 100%，持续到战斗结束。
    PalSkillFx.applyTrance = function (actor) {
        if (!actor || !actor.isActor || !actor.isActor()) return;
        // 原版是覆盖 kBodyPartExtra 的临时装备效果，重复施放不叠加。
        if (actor._palTrance) {
            actor.setBattlerImage("6-1");
            return;
        }
        const baseAtk = PalBattleCore.actorBaseParam(actor, 2);
        const baseAgi = PalBattleCore.actorBaseParam(actor, 6);
        actor._palTrance = { image: actor.battlerName(), atk: baseAtk, agi: baseAgi };
        actor.addParam(2, baseAtk);
        actor.addParam(6, baseAgi);
        actor.setBattlerImage("6-1");
    };

    // 临时变身/属性在战斗结束后还原（原版只写 rgEquipmentEffect[kBodyPartExtra]）。
    const _palActorOnBattleEnd = Game_Actor.prototype.onBattleEnd ||
        Game_Battler.prototype.onBattleEnd;
    Game_Actor.prototype.onBattleEnd = function () {
        const tr = this._palTrance;
        // 变身是唯一一个"视觉换图早于行动结算"的特例；战斗中断时也要清干净，
        // 否则残留的 pending/fade 可能拖住下一场战斗里该角色的行动门控。
        this._palTrancePendingAt = 0;
        this._palTrancePendingDone = true;
        this._palTranceFade = null;
        if (tr) {
            this.addParam(2, -tr.atk);
            this.addParam(6, -tr.agi);
            this.setBattlerImage(tr.image || "");
            this._palTrance = null;
        }
        _palActorOnBattleEnd.call(this);
    };

    //=============================================================================
    // 施加效果
    //=============================================================================

    // 43072 / 38783 均为 0x003E 居中提示。让消息窗口在结算时阻塞下一动作。
    PalSkillFx.showFailure = function (action, target, text = "失败　没有效果") {
        if (target?.result() && target.result().hpDamage === 0) target.result().hpAffected = false;
        if (!$gameParty.inBattle() || action._palFailureShown) return;
        action._palFailureShown = true;
        $gameMessage.setPositionType(1);
        $gameMessage.add(text);
    };

    PalSkillFx.apply = function (action, target, wasDead) {
        const item = action.item();
        if (!item) return;
        const pal = PalBattleCore.parseMeta(item);
        if (!pal || pal.mid === undefined) return;
        // 金钱/蛊等脚本代价不足时，整段效果（含伤害与施毒）都不执行。
        if (action._palCostFailed) return;
        const fx = PalSkillFx.SCRIPTS[pal.mid];
        if (!fx) return;
        const subject = action.subject();
        if (!subject || !target) return;
        const res = target.result();
        // 原版：仙术本身必定生效（没有 miss 判定），只有 ScriptOnUse 里的概率跳转会失败
        if (!res?.used || res.missed || res.evaded) return;

        if (fx.trance) {
            PalSkillFx.applyTrance(target);
            return;
        }

        // 敌用分支：回梦/夺魂/鬼降（0x0068 之后的代码路径，作用于我方）
        if (subject.isEnemy() && target.isActor()) {
            const efx = PalSkillFx.ENEMY_FX[pal.mid];
            if (!efx) return;
            if (efx.poisonActor) {
                // 0x0029：RandomLong(1,100) > 我方的毒抗
                if (randInt(1, 100) > PalBattleCore.actorElementResist(target, 6)) {
                    if (window.PalPoison) PalPoison.applyPoisonByState(target, efx.poisonActor);
                    else target.addState(efx.poisonActor);
                }
                return;
            }
            if (randInt(1, 100) >= efx.chance) return PalSkillFx.showFailure(action, target);
            if (efx.kill) {
                target.gainHp(-target.hp);
                target.performCollapse();
            } else if (efx.state && target.hp > 0) {
                // global.c 2220-2237 同类异常不续时。39392、39399 随后均有独立的 -1 HP。
                const family = efx.state === 10 ? [10, 19] : [9, 11];
                if (!family.some(id => target.isStateAffected(id))) {
                    target.addState(efx.state);
                    if (target.isStateAffected(efx.state)) target._stateTurns[efx.state] = efx.turns;
                }
                target.gainHp(-1);
            }
            res.success = true;
            return;
        }

        if (fx.poisonEnemy && target.isEnemy()) {
            // 0x0028: RandomLong(0, 9) >= 敌人巫抗 → 中毒
            if (randInt(0, 9) >= PalSkillFx.enemySorceryRes(target)) {
                if (window.PalPoison) PalPoison.applyPoisonByState(target, fx.poisonEnemy);
                else target.addState(fx.poisonEnemy);
            }
            return;
        }
        if (fx.poisonActor && target.isActor()) {
            // 0x0029: RandomLong(1, 100) > 我方毒抗 → 中毒
            if (randInt(1, 100) > PalBattleCore.actorElementResist(target, 6)) {
                if (window.PalPoison) PalPoison.applyPoisonByState(target, fx.poisonActor);
                else target.addState(fx.poisonActor);
            }
            return;
        }
        if (fx.instantDeath && target.isEnemy()) {
            // 0x002E: RandomLong(0, 9) > 敌人巫抗 才继续
            if (randInt(0, 9) <= PalSkillFx.enemySorceryRes(target) ||
                randInt(1, 100) >= fx.instantDeath) return PalSkillFx.showFailure(action, target);
            target.gainHp(-target.hp);
            target.performCollapse();
            res.success = true;
            return;
        }
        if (fx.enemyState && target.isEnemy()) {
            // 0x0006: RandomLong(1,100) >= N 才跳走（失败），故成功需要 rand < N
            res.hpAffected = false;
            if (randInt(1, 100) >= (fx.chance ?? 101) ||
                randInt(0, 9) <= PalSkillFx.enemySorceryRes(target)) {
                return PalSkillFx.showFailure(action, target, "攻击无效");
            }
            target.addState(fx.enemyState);
            res.success = true;
            if (fx.turns) target._stateTurns[fx.enemyState] = fx.turns;
            return;
        }
        if (fx.revive !== undefined && target.isActor()) {
            // 0x0022: 只对 HP=0 的队员生效，恢复 最大体力×n/10，并解毒 + 清状态
            if (wasDead && res.used) {
                target.setHp(Math.max(1, Math.floor(target.mhp * fx.revive / 10)));
                res.hpDamage = -target.hp;
                res.hpAffected = true;
                PalSkillFx.cureAllPoison(target);
                for (let i = 0; i < 9; i++) PalSkillFx.removePalStatus(target, i);
            }
            return;
        }
        if (fx.curePoison && target.isActor()) {
            for (const sid of fx.curePoison) {
                target.removeState(sid);
                if (window.PalPoison) PalPoison.clearTurn(target, sid);
            }
            return;
        }
        if (fx.curePoisonAll && target.isActor()) {
            PalSkillFx.cureAllPoison(target);
            return;
        }
        if (fx.curePoisonLevel !== undefined && target.isActor()) {
            // 0x002C：只解等级≤N的毒；后面可能还有 0x002F 清状态（灵血咒）
            PalSkillFx.curePoisonByLevel(target, fx.curePoisonLevel);
            if (!fx.clearStates) return;
        }
        if (fx.clearStates && target.isActor()) {
            // 冰心诀/灵血咒只清 0~3（疯魔/定身/昏睡/咒封），
            // 不能把 4 傀儡/5 勇/6 护/7 疾/8 双击也清掉。
            PalSkillFx.clearBasicStatuses(target);
            return;
        }
        if (fx.buff && target.isActor()) {
            // 原版同一增益保留较长剩余时间（global.c 2257-2268）
            const oldTurns = target._stateTurns[fx.buff] || 0;
            target.addState(fx.buff);
            if (target.isStateAffected(fx.buff)) {
                target._stateTurns[fx.buff] = Math.max(oldTurns, fx.turns || 0);
            }
            return;
        }
    };

    // 解所有带 <palPoison> 的状态（毒状态在 States.json 里都是这个备注）
    PalSkillFx.cureAllPoison = function (battler) {
        for (const state of battler.states()) {
            if (state && /<palPoison/i.test(state.note || "")) {
                battler.removeState(state.id);
                if (window.PalPoison) PalPoison.clearTurn(battler, state.id);
            }
        }
    };

    PalSkillFx.curePoisonByLevel = function (battler, maxLevel) {
        if (!window.PalPoison) return;
        for (const state of battler.states().slice()) {
            if (!state) continue;
            const lv = PalPoison.levelOf(state.id);
            if (lv >= 0 && lv <= maxLevel) {
                battler.removeState(state.id);
                PalPoison.clearTurn(battler, state.id);
            }
        }
    };

    PalSkillFx.clearBasicStatuses = function (actor) {
        for (let k = 0; k <= 3; k++) PalSkillFx.removePalStatus(actor, k);
    };

    // 按原版状态号移除我方状态（冰心诀 0x002F）
    PalSkillFx.removePalStatus = function (actor, palStatus) {
        const ids = PAL_STATUS_TO_MZ[palStatus] || [];
        for (const mzId of ids) actor.removeState(mzId);
    };

    //=============================================================================
    // 施法消耗（0x001E 增减金钱，不足则整段脚本跳走 = 施法失败）
    //   铜钱镖(mid 53)：每次扣 500 文钱
    //   三尸咒/万蛊蚀天/毒吞天下(48/63/91)：取走一只「蛊」(对象 148)，
    //   不足则整段失败（PC 43041/43049/43055 的 0x0020）。
    //=============================================================================

    PalSkillFx.COST = { 53: { gold: 500 } };
    const GU_COST_MIDS = { 48: true, 63: true, 91: true };

    PalSkillFx.payCost = function (action) {
        if (action._palCostPaid) return;          // 多目标仙术只扣一次
        action._palCostPaid = true;
        const pal = PalBattleCore.parseMeta(action.item());
        if (!pal || pal.mid === undefined) return;
        const subject = action.subject();
        if (subject && subject.isActor() && GU_COST_MIDS[pal.mid]) {
            const gu = $dataItems.find(it => it && it.name === "蛊");
            if (!gu || $gameParty.numItems(gu) <= 0) {
                action._palCostFailed = true;
                return;
            }
            $gameParty.loseItem(gu, 1);   // 多目标只扣一次（_palCostPaid）
        }
        const cost = PalSkillFx.COST[pal.mid];
        if (!cost) return;
        if (cost.gold) {
            if ($gameParty.gold() < cost.gold) {
                action._palCostFailed = true;     // 钱不够 → 仙术打不出伤害
                return;
            }
            $gameParty.loseGold(cost.gold);
        }
    };

    //=============================================================================
    // 挂载：仙术结算后施加脚本效果（多目标仙术每目标独立判定，与原版一致）
    //=============================================================================

    const _apply = Game_Action.prototype.apply;
    Game_Action.prototype.apply = function (target) {
        PalSkillFx.payCost(this);
        const wasDead = target.hp === 0;
        const result = _apply.call(this, target);
        PalSkillFx.apply(this, target, wasDead);
        return result;
    };

    const _makeDamageValue = Game_Action.prototype.makeDamageValue;
    Game_Action.prototype.makeDamageValue = function (target, critical) {
        if (this._palCostFailed) return 0;
        return _makeDamageValue.call(this, target, critical);
    };

    //=============================================================================
    // 醉仙望月步（kStatusDualAttack）：普通攻击打 2 次（fight.c 3628/3681）
    //=============================================================================

    const _numRepeats = Game_Action.prototype.numRepeats;
    Game_Action.prototype.numRepeats = function () {
        const repeats = _numRepeats.call(this);
        const subject = this.subject();
        if (this.isAttack() && subject && PalBattleCore.hasDualAtk(subject)) {
            // 原版 fight.c 3628/3681 只看 kStatusDualAttack，命中时固定循环 2 次。
            // 带双击的武器（仙女剑等）也会挂这个状态；MZ 侧武器的
            // TRAIT_ATTACK_TIMES 已经把 repeats 变成 2，不能再无条件 +1 成 3。
            return Math.max(repeats, 2);
        }
        return Math.floor(repeats);
    };

})();
