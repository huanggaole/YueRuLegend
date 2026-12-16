/*:
 * @target MZ
 * @plugindesc [v1.1] 仙剑98柔情版 战斗中队友阵亡和濒死脚本
 * @author DeepSeek
 *
 * @help
 * 原版 fight.c 775-881 在我的队友 HP 从 >0 降到 0 后，检查该队友的
 * rgwCoveredBy（掩护者）；掩护者存活且非眠/定/乱时，运行掩护者对象的
 * wScriptOnFriendDeath，wEventObjectID = 掩护者角色。
 * 对象 36 李逍遥（PC 43445）、对象 38 林月如（PC 43474）的菜单脚本含有
 * 随机分支和属性变化：
 *   0x0006 按概率跳转；0x001B HP+；0x001C MP+；0x0030 临时属性百分比
 * 灵儿、月如首次跨入濒死区间时，检查掩护者并执行 43374、43400。
 * 角色对白和居中提示按原版脚本分段，使用工程的角色头像。
 *
 * 0x0030 写入原版 rgEquipmentEffect[kBodyPartExtra]，战斗结束时清除；
 * 这里把「原版字段 → RMMZ 参数」的临时加值挂在 actor._palExtraEffect，
 * 由 Game_Actor.paramPlus 叠加。它不进入 _paramPlus（永久加值），
 * 这样武器投掷等读取 rgwAttackStrength 基础值的地方不会误读。
 *
 * 仅在敌方攻击我方时检查，阵亡优先。每次动作至多触发一人。
 */

(() => {
    const PalHeroTriggers = (window.PalHeroTriggers = {});

    const DYING_SCRIPT = { 2: 43374, 3: 43400 };
    const FRIEND_DEATH_SCRIPT = {
        1: 43445, // 李逍遥（对象 36）
        3: 43474  // 林月如（对象 38）
    };

    // 原版 rgEquipmentEffect[kBodyPartExtra] 字段 → RMMZ 参数：
    // 17 武术 / 18 灵力 / 19 防御 / 20 身法 / 21 吉运（原版 flee rate）
    const EXTRA_FIELD_PARAM = { 17: 2, 18: 4, 19: 3, 20: 6, 21: 7 };

    const BAD_COVER_STATES = [9, 10, 11, 19, 4, 5, 7]; // 疯魔/昏睡/定身

    const SCRIPT_DATA = () => window.$palEnemyScripts || null;
    const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
    const s16 = v => (v > 32767 ? v - 65536 : v);

    // 临时属性覆盖：RGSS 的 Actor.paramPlus 本来只负责永久 _paramPlus + 装备。
    const _palHeroParamPlus = Game_Actor.prototype.paramPlus;
    Game_Actor.prototype.paramPlus = function (paramId) {
        let v = _palHeroParamPlus.call(this, paramId);
        const ex = this._palExtraEffect;
        if (ex) {
            for (const field in ex) {
                if (EXTRA_FIELD_PARAM[field] === paramId) v += ex[field];
            }
        }
        return v;
    };

    // 0x0030：按角色基础属性（不含装备/临时加值）的百分比设置一个 extra 字段。
    PalHeroTriggers.setStatPercent = function (actor, field, percent) {
        const paramId = EXTRA_FIELD_PARAM[field];
        if (!paramId || !actor) return;
        const base = window.PalBattleCore
            ? PalBattleCore.actorBaseParam(actor, paramId)
            : actor.paramBase(paramId);
        const amount = Math.trunc(base * s16(percent) / 100);
        if (!actor._palExtraEffect) actor._palExtraEffect = {};
        actor._palExtraEffect[field] = amount; // 与原版一样覆盖同字段
    };

    const speakers = { 2: 1, 5: 1, 8: 1, 9: 1, 10: 1, 11: 2, 15: 2, 22: 3, 23: 3, 24: 3 };
    const pages = [];
    function showNextPage() {
        if (!pages.length || $gameMessage.isBusy()) return;
        const page = pages.shift();
        const actor = page.actorId && $gameActors.actor(page.actorId);
        const faceInfo = page.faceId && window.Pal98Face
            ? window.Pal98Face.info(page.faceId) : null;
        $gameMessage.setPositionType(page.position);
        $gameMessage.setSpeakerName(actor ? actor.name() : "");
        // 0x003C/0x003D 的脸谱操作数直接对应 RGM.MKF 块号；优先用原版表情。
        $gameMessage.setFaceImage(faceInfo ? faceInfo.faceName : (actor ? actor.faceName() : ""),
            faceInfo ? faceInfo.faceIndex : (actor ? actor.faceIndex() : 0));
        for (const line of page.lines) $gameMessage.add(line.replace(/~\d+$/, ""));
    }

    const _setup = BattleManager.setup;
    BattleManager.setup = function (...args) {
        pages.length = 0;
        this._palHeroPrev = null;
        this._palSpellRest = false;
        this._palSpellRestUntil = 0;
        return _setup.apply(this, args);
    };
    const _update = BattleManager.update;
    BattleManager.update = function (timeActive) {
        showNextPage();
        // fight.c 4907–4909，濒死/死亡对白结束后还要停 8 个战斗帧。
        if (this._palSpellRest && !$gameMessage.isBusy()) {
            this._palSpellRest = false;
            this._palSpellRestUntil = performance.now() + 8 * 40 / (window.PAL98_SPEED || 1);
        }
        _update.call(this, timeActive);
    };

    PalHeroTriggers.runScript = function (entry, actor) {
        const d = SCRIPT_DATA();
        if (!d || !d.scripts || !entry) return;
        let page;
        let pc = entry;
        let guard = 0;
        while (pc > 0 && guard++ < 500) {
            const e = d.scripts[pc];
            if (!e) break;
            const op = e[0], o1 = e[1], o2 = e[2], o3 = e[3];
            switch (op) {
                case 0x0000:
                    return;
                case 0x0001:
                case 0x0002:
                    // 这两个会改写持久脚本指针；现有两个 friend-death 脚本没有使用。
                    return;
                case 0x0003:
                    pc = o1;
                    break;
                case 0x0006:
                    pc = (randInt(1, 100) >= o1) ? o2 : pc + 1;
                    break;
                case 0x001B: // HP
                    if (o1) {
                        for (const a of $gameParty.battleMembers()) a.gainHp(s16(o2));
                    } else if (actor) {
                        actor.gainHp(s16(o2));
                    }
                    pc++;
                    break;
                case 0x001C: // MP
                    if (o1) {
                        for (const a of $gameParty.battleMembers()) a.gainMp(s16(o2));
                    } else if (actor) {
                        actor.gainMp(s16(o2));
                    }
                    pc++;
                    break;
                case 0x0030: { // 临时属性百分比
                    let target = actor;
                    if (o3) {
                        // 原版角色槽位顺序：李/赵/林/巫后/阿奴/盖罗娇
                        const ids = [1, 2, 3, 5, 4, 6];
                        target = $gameActors.actor(ids[o3 - 1]);
                    }
                    PalHeroTriggers.setStatPercent(target, o1, o2);
                    pc++;
                    break;
                }
                case 0x003B:
                case 0x003C:
                case 0x003D:
                case 0x003E:
                    // 0x003B/0x003E 仍只设位置（无角色脸）；只有 0x3C/0x3D 的 o1 是脸谱号。
                    page = {
                        actorId: (op === 0x003C || op === 0x003D) ? speakers[o1] : 0,
                        faceId: (op === 0x003C || op === 0x003D) ? o1 : 0,
                        position: op === 0x003C ? 0 : op === 0x003D ? 2 : 1,
                        lines: []
                    };
                    pc++;
                    break;
                case 0xFFFF:
                    if (!page) page = { position: 1, lines: [] };
                    if (!page.lines.length) pages.push(page);
                    page.lines.push(d.msg[o1] || "");
                    pc++;
                    break;
                case 0x0005:
                    page = null;
                    pc++;
                    break;
                case 0x008E:
                case 0x0043:
                case 0x0077:
                case 0x0085:
                case 0x0047:
                    pc++;
                    break;
                default:
                    console.warn("[palHeroTriggers] 未实现触发脚本指令 0x" +
                        op.toString(16).toUpperCase().padStart(4, "0") + " @" + pc);
                    pc++;
                    break;
            }
        }
    };

    const snapshot = function () {
        const map = {};
        for (const a of $gameParty.battleMembers()) map[a.actorId()] = a.hp;
        return map;
    };

    // 比对动作前 HP：找到第一个「受保护者死亡 → 掩护者健康且有 friend-death 脚本」
    // 的成员，执行掩护者脚本后停止（原版 goto end）。
    PalHeroTriggers.checkFriendDeaths = function (prev) {
        if (!prev) return false;
        for (const dead of $gameParty.battleMembers()) {
            const before = prev[dead.actorId()];
            if (before === undefined || before <= 0) continue;
            if (dead.hp > 0 || !dead.isDead()) continue;
            const coverer = window.PalBattleCore ? PalBattleCore.covererOf(dead) : null;
            if (!coverer || coverer.hp <= 0) continue;
            if (BAD_COVER_STATES.some(id => coverer.isStateAffected(id))) continue;
            const entry = FRIEND_DEATH_SCRIPT[coverer.actorId()];
            if (!entry) continue;
            PalHeroTriggers.runScript(entry, coverer);
            return true;
        }
        return false;
    };

    PalHeroTriggers.checkPlayers = function (prev) {
        if (!prev) return false;
        if (PalHeroTriggers.checkFriendDeaths(prev)) return true;
        for (const a of $gameParty.battleMembers()) {
            const entry = DYING_SCRIPT[a.actorId()];
            const before = prev[a.actorId()];
            if (!(before > a.hp) || a.hp <= 0 || !PalBattleCore.isDying(a)) continue;
            if (before < Math.floor(a.mhp / 5) || [9, 10, 11, 19].some(id => a.isStateAffected(id))) continue;
            // fight.c 841-860：先检查掩护者状态，再播放濒死音，最后判断其在队及存活。
            const id = PalBattleCore.noteTag(a, "coveredBy");
            const coverer = id && $gameActors.actor(id);
            if (coverer && BAD_COVER_STATES.some(s => coverer.isStateAffected(s))) continue;
            if (window.PalBattleSe) PalBattleSe.play(PalBattleSe.actor(a, "dyingSound"));
            if (!entry || !coverer || coverer.hp <= 0 || !$gameParty.battleMembers().includes(coverer)) continue;
            PalHeroTriggers.runScript(entry, a);
            return true;
        }
        return false;
    };

    PalHeroTriggers.snapshot = snapshot;

    const _palStartAction = BattleManager.startAction;
    BattleManager.startAction = function () {
        // fight.c 4419/4653/4907/5148：敌方内讧、我方动作和回合末毒伤不检查。
        this._palHeroPrev = this._subject?.isEnemy() && !this._subject.currentAction()?._palMateTarget
            ? snapshot() : null;
        _palStartAction.call(this);
    };

    const _palEndAction = BattleManager.endAction;
    BattleManager.endAction = function () {
        const magic = this._phase === "action" && this._action?._palEnemyMotion?.magic;
        _palEndAction.call(this);
        if (magic) this._palSpellRest = true;
        if (this._palHeroPrev) {
            const prev = this._palHeroPrev;
            this._palHeroPrev = null;
            if (PalHeroTriggers.checkPlayers(prev)) showNextPage();
        }
    };

    const _palHeroOnBattleEnd = Game_Actor.prototype.onBattleEnd;
    Game_Actor.prototype.onBattleEnd = function () {
        _palHeroOnBattleEnd.call(this);
        this._palExtraEffect = null;
    };

    // 退场/换人后援角色也可能保留上一场的 extra 效果；战斗结束统一清空
    const _palPartyOnBattleEnd = Game_Party.prototype.onBattleEnd;
    Game_Party.prototype.onBattleEnd = function () {
        _palPartyOnBattleEnd.call(this);
        if (window.$gameActors && $gameActors._data) {
            for (const a of $gameActors._data) {
                if (a) a._palExtraEffect = null;
            }
        }
    };

})();
