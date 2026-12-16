/*:
 * @target MZ
 * @plugindesc [v1.0] 仙剑98柔情版特殊道具/仙术（灵葫咒收妖+紫金葫芦炼药/隐蛊真隐身/金蝉脱壳/傀儡虫）+ 鞭类全体普攻递减
 * @author AI Assistant
 *
 * @help
 * 全部对照 sdlpal script.c 的指令语义复刻：
 *
 * 【灵葫咒】（技能 90，mid 84，Scripts.json 43113-43116）
 *   0x0064：敌人体力 > 25% → 失败
 *   0x0006：RandomLong(1,100) >= 60 → 失败（成功 59%）
 *   0x0033：敌人 wCollectValue==0 → 失败；否则灵葫值 += wCollectValue
 *   0x0060：敌人立即死亡
 *   失败文案 = 原版 msg 13364「失败　没有效果」
 *
 * 【紫金葫芦】（道具 59，script.c 0x0034 PAL_CLASSIC 分支）
 *   灵葫值 <= 0 → 失败；否则 i=RandomLong(1,灵葫值) 封顶 9，
 *   得到商店0号第 i 格商品 ×1，灵葫值 -= i。
 *   炼药表由 tools/pal_export_enemy_scripts.py 从 Stores.csv 导出
 *  （PalEnemyScripts.json 的 store0），原版文案 word 42「炼出」。
 *
 * 【隐蛊】（道具 52，Scripts.json 39507: 0x005C operand 3）
 *   全队隐身 3 回合：敌人全体停摆、敌方脚本停摆（fight.c 1213/1680/1716）。
 *   回合计数寄存在 $gameTroop._palHiding，由 palBattleEnemyScript.js 在每轮末
 *   递减并消费，每场战斗开始清零。
 *
 * 【金蝉脱壳】（技能 98，Scripts.json 43142: 0x003A）
 *   Boss 战（事件未勾选可逃跑）→ 失败；否则必逃成功。
 *
 * 【傀儡虫】（道具 51，Scripts.json 39522: 0x002D 状态4傀儡×9回合）
 *   死者保留 0 体力，九回合内自动普攻。存活、治疗和战败仍按实际体力判定。
 *
 * 【全体普攻递减】（fight.c 3681-3730）
 *   武器备注 <AOE>（长鞭/九截鞭/金蛇鞭/玄冥宝刀）的普攻命中全体敌人，
 *   每多打一个敌人伤害 ÷2（原版站位序 [2,1,0,4,3]，这里按部队顺序近似）。
 *
 * 必须排在 palBattleCore.js / palBattleSkillFx.js / palBattleEnemyScript.js 之后。
 */

(() => {
    const PalSA = (window.PalSpecialArts = {});

    const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));

    const LINGHU_SKILL_ID = 90;    // 灵葫咒
    const CICADA_SKILL_ID = 98;    // 金蝉脱壳
    const PUPPET_ITEM_ID = 51;     // 傀儡虫
    // 隐蛊 / 紫金葫芦按名字索引（道具顺序可能被编辑器调整过，名字更稳）
    const itemIdByName = name => {
        const it = $dataItems.find(i => i && i.name === name);
        return it ? it.id : 0;
    };

    const FAIL_TEXT = "失败　没有效果"; // 原版 msg 13364

    PalSA.battleLog = function (text) {
        const lw = BattleManager._logWindow;
        if (lw) {
            lw.push("addText", text);
            lw.push("wait");
        }
    };

    // 菜单场景的文字反馈：画在物品说明窗上（下一次光标移动刷新时消失）
    PalSA.menuToast = function (text) {
        const scene = SceneManager._scene;
        const w = scene && scene._helpWindow;
        if (w && w.contents) {
            w.contents.clear();
            w.drawText(text, 0, 0, w.contentsWidth(), "left");
        }
    };

    PalSA.toast = function (text) {
        if ($gameParty.inBattle()) PalSA.battleLog(text);
        else PalSA.menuToast(text);
    };

    const puppetStateId = () => {
        const st = $dataStates.find(s => s && /<palPuppet>/.test(s.note || ""));
        return st ? st.id : 0;
    };

    // 保留死亡状态，让存活目标筛选、经验和全灭判定继续使用引擎原有逻辑。
    Game_Actor.prototype.isPalPuppet = function () {
        return this.hp === 0 && this.isStateAffected(puppetStateId());
    };

    const _isStateAddable = Game_Actor.prototype.isStateAddable;
    Game_Actor.prototype.isStateAddable = function (id) {
        if (id && id === puppetStateId()) return this.hp === 0 && this.isDead();
        return _isStateAddable.call(this, id);
    };

    const _revive = Game_Actor.prototype.revive;
    Game_Actor.prototype.revive = function () {
        this.eraseState(puppetStateId());
        _revive.call(this);
    };

    // 经典版傀儡只允许普攻。保留死亡状态时 MZ 的 canUse 会拒绝所有技能。
    const _valid = Game_Action.prototype.isValid;
    Game_Action.prototype.isValid = function () {
        const a = this.subject();
        if (a && a.isPalPuppet?.()) return !!this.item() && this.isAttack();
        return _valid.call(this);
    };

    //=========================================================================
    // 灵葫咒收妖（0x0064 / 0x0006 / 0x0033 / 0x0060）
    //=========================================================================

    PalSA.tryCollect = function (action, target) {
        if (target.hp * 100 > target.mhp * 25) return false; // 体力 > 25% → 失败
        if (randInt(1, 100) >= 60) return false;             // 0x0006 门
        const meta = PalBattleCore.enemyMeta(target);
        const cv = meta ? (meta.collect || 0) : 0;
        if (!cv) return false;                               // wCollectValue==0 → 失败
        $gameParty._palCollect = ($gameParty._palCollect || 0) + cv;
        target.setHp(0);
        target.addState(target.deathStateId());
        target.performCollapse();
        return true;
    };

    //=========================================================================
    // 紫金葫芦炼药（0x0034）
    //=========================================================================

    PalSA.transmute = function () {
        const cv = $gameParty._palCollect || 0;
        if (cv <= 0) return null;
        let i = randInt(1, cv);
        if (i > 9) i = 9;
        $gameParty._palCollect = cv - i;
        const d = window.$palEnemyScripts;
        const ent = d && d.store0 ? d.store0[i - 1] : null;
        if (!ent) return null;
        const item = ent[0] === "weapon" ? $dataWeapons[ent[1]]
            : ent[0] === "armor" ? $dataArmors[ent[1]]
                : $dataItems[ent[1]];
        if (!item) return null;
        $gameParty.gainItem(item, 1);
        return item;
    };

    //=========================================================================
    // 挂载：仙术/道具结算
    //=========================================================================

    // 道具表的 MZ 隐身状态会额外改目标率，且死亡/净化时可能提前解除。
    // 98 版的 005C 只写全队计时器，死亡成员也随全队一起隐现。
    const applyItemEffect = Game_Action.prototype.applyItemEffect;
    Game_Action.prototype.applyItemEffect = function (target, effect) {
        if (this.isItem() && !this._palThrow && this.item().id === itemIdByName("隐蛊") &&
            effect.code === Game_Action.EFFECT_ADD_STATE && effect.dataId === 8) return;
        applyItemEffect.call(this, target, effect);
    };

    const _Game_Action_apply = Game_Action.prototype.apply;
    Game_Action.prototype.apply = function (target) {
        const result = _Game_Action_apply.call(this, target);
        const subject = this.subject();
        if (!subject || !subject.isActor()) return result;

        // ---- 灵葫咒 ----
        if (this.isSkill() && this.item().id === LINGHU_SKILL_ID &&
            target && target.isEnemy() && target.isAlive()) {
            if (!PalSA.tryCollect(this, target)) {
                PalSkillFx.showFailure(this, target, FAIL_TEXT);
            }
            return result;
        }

        // ---- 金蝉脱壳 ----
        if (this.isSkill() && this.item().id === CICADA_SKILL_ID) {
            // 对象 392 的 magic flag 是全队技；MZ 的 applyAll 会对每个队员各调用
            // 一次 apply，逃跑动作只能执行一次。
            if (this._palCicadaDone) return result;
            this._palCicadaDone = true;
            if (BattleManager.canEscape()) {
                $gameParty.performEscape();
                BattleManager.onEscapeSuccess();
            } else {
                PalSkillFx.showFailure(this, target, FAIL_TEXT);
            }
            return result;
        }

        // ---- 道具 ----
        if (this.isItem()) {
            const id = this.item().id;
            // 隐蛊：全队隐身 3 回合（敌人停摆由 palBattleEnemyScript 消费）
            if (id === itemIdByName("隐蛊") && !this._palThrow && $gameParty.inBattle()) {
                if (!this._palHideApplied) {
                    this._palHideApplied = true;
                    PalEnemyScript.enterHiding(3);
                }
                this.makeSuccess(target);
                return result;
            }
            // 0x002D 只允许给体力为零的队员挂傀儡状态。
            if (id === PUPPET_ITEM_ID && target && target.isActor() && target.isDead()) {
                const sid = puppetStateId();
                if (sid && (target._stateTurns[sid] || 0) < 9) {
                    target.addState(sid);
                    target._stateTurns[sid] = 9;
                }
                return result;
            }
            // 紫金葫芦：灵葫值炼药
            if (id === itemIdByName("紫金葫芦")) {
                const got = PalSA.transmute();
                PalSA.toast(got ? "炼出了" + got.name + "！" : FAIL_TEXT);
                return result;
            }
        }
        return result;
    };

    //=========================================================================
    // 鞭类全体普攻 + 递减（fight.c 3681-3730）
    //   每轮 division 从 1 开始，按站位序 [2,1,0,4,3] 跳过空位，每打一个 ×2；
    //   每轮只掷一次会心（勇状态必会心，但仍消耗一次随机）；双击第二轮重置。
    //   原版这一支不加单体攻击的 rand(1,2)、李逍遥 1/12 追加、1.0~1.125 浮动。
    //=========================================================================

    PalSA.isAoeAttack = function (action) {
        const s = action.subject();
        return action.isAttack() && s && s.isActor() &&
            s.weapons().some(w => w && /<AOE>/i.test(w.note || ""));
    };

    const _Game_Action_makeTargets = Game_Action.prototype.makeTargets;
    Game_Action.prototype.makeTargets = function () {
        if (PalSA.isAoeAttack(this)) {
            const troop = [];
            for (const e of $gameTroop.aliveMembers()) troop[e._palSlot ?? e.index()] = e;
            const order = [2, 1, 0, 4, 3];
            const rounds = Math.max(1, this.numRepeats());
            const targets = [];
            const divs = [];
            const crits = [];
            this._palCriticalRounds = [];
            for (let r = 0; r < rounds; r++) {
                // 原版 fCritical = (RandomLong(0,5)==0 || kStatusBravery)
                // 随机数总是先掷（|| 左侧），再由勇状态兜底。
                const critical = Math.floor(Math.random() * 6) === 0 ||
                    PalBattleCore.hasBravery(this.subject());
                this._palCriticalRounds.push(critical);
                let division = 1;
                for (const index of order) {
                    const t = troop[index];
                    if (!t || !t.isAlive()) continue;
                    targets.push(t);
                    divs.push(division);
                    crits.push(critical);
                    division *= 2;
                }
            }
            this._palAoeDivQueue = divs;
            this._palAoeCritQueue = crits;
            return targets;
        }
        return _Game_Action_makeTargets.call(this);
    };

    const _Game_Action_apply2 = Game_Action.prototype.apply;
    Game_Action.prototype.apply = function (target) {
        if (PalSA.isAoeAttack(this) && this._palAoeDivQueue &&
            this._palAoeDivQueue.length > 0) {
            this._palAoeNow = true;
            this._palAoeDivNow = this._palAoeDivQueue.shift();
            this._palAoeCritNow = this._palAoeCritQueue.shift();
        } else {
            this._palAoeNow = false;
            this._palAoeDivNow = 0;
            this._palAoeCritNow = false;
        }
        return _Game_Action_apply2.call(this, target);
    };

    // fight.c 3681-3730 的群攻单体伤害：基础物伤（不含单体追加项）→ 会心 ×3
    // → 除以本轮 division → 最小 1。
    PalSA.aoeDamage = function (subject, target, critical, division) {
        if (!subject || !target) return 0;
        const meta = PalBattleCore.enemyMeta(target);
        let dmg = PalBattleCore.baseDamage(subject.atk,
            target.def + ((meta ? meta.lv : 0) + 6) * 4);
        const res = meta ? meta.physRes || 0 : 0;
        if (res) dmg = Math.floor(dmg / res);
        if (critical) dmg *= 3;
        if (division > 1) dmg = Math.floor(dmg / division);
        return Math.max(1, dmg);
    };

    const _Game_Action_makeDamageValue = Game_Action.prototype.makeDamageValue;
    Game_Action.prototype.makeDamageValue = function (target, critical) {
        if (this._palAoeNow) {
            return PalSA.aoeDamage(this.subject(), target,
                this._palAoeCritNow, this._palAoeDivNow);
        }
        return _Game_Action_makeDamageValue.call(this, target, critical);
    };

})();
