/*:
 * @target MZ
 * @plugindesc PAL 等距地图的接触范围、原像素斜坡与并行走位
 * @orderAfter IsometricView
 * @orderAfter DynamicTileLayers
 * @orderAfter PalMapPose
 * @command stairs
 * @text 沿楼梯直行
 * @arg target
 * @type number
 * @min -1
 * @default -1
 * @desc -1 玩家，0 本事件，正数为事件号
 * @arg distance
 * @text 原版像素距离
 * @type number
 * @min -1024
 * @default 96
 * @desc 正值向右下，负值向左上。32 的整数倍可落到整格。
 * @arg ticks
 * @text 总逻辑拍数
 * @type number
 * @default 12
 * @arg wait
 * @type boolean
 * @default true
 * @command walk
 * @text NPC 路线（随世界推进）
 * @arg target
 * @type number
 * @default 0
 * @arg path
 * @type multiline_string
 * @desc 每拍一项 [列,行,方向,图格列,楼梯标记]，使用绝对格坐标。
 * @command world
 * @text 推进世界
 * @arg ticks
 * @type number
 * @default 1
 * @help
 * 页面第一条注释 <PalTouch:5> 使用原版触碰距离。4 到 8 对应近到最远。
 * 只在落脚时计算，由目标事件自己的条件页执行原生命令。
 * 事件备注 <PalPanel:57,64> 指定门扇各帧的原始高度。
 * 地图备注 <PalRail:120,112,129,115> 为等距地图前扶手两端的格坐标。
 * NPC 使用并行事件页。对话、单独重绘和菜单期间停止，空闲或推进世界时继续。
 * 指令只管理位置、显示和等待，剧情变量及奖励由原生事件负责。
 */
(() => {
    "use strict";
    const name = "PalMapMotion";
    const frames = 6;
    const base = Game_CharacterBase.prototype;
    const playing = c => !!(c && c._palMotion);

    // x=16*(col-row+63)，y=8*(col+row-63)。PAL 的加权曼哈顿距离对应方形。
    const modeFor = event => {
        if (!event || !event.page() || !event.isTriggerIn([1, 2])) return 0;
        const first = event.list()[0];
        if (first?.code !== 108) return 0;
        const m = /<PalTouch:([4-8])>/.exec(first.parameters[0]);
        return m ? Number(m[1]) : 0;
    };
    function inRange(event, x, y) {
        const mode = modeFor(event);
        if (!mode) return false;
        const u = x - event.x, v = y - event.y;
        return 16 * (Math.abs(u - v) + Math.abs(u + v)) < 32 * (mode - 4) + 16;
    }
    const checkHere = Game_Player.prototype.checkEventTriggerHere;
    Game_Player.prototype.checkEventTriggerHere = function(triggers) {
        checkHere.call(this, triggers);
        if (!triggers.includes(1) || !this.canStartLocalEvents() ||
            $gameMap.isEventRunning() || $gameMap.isAnyEventStarting()) return;
        for (const ev of $gameMap.events()) {
            if (ev.isTriggerIn(triggers) && inRange(ev, this.x, this.y)) {
                ev.start();
                break;
            }
        }
    };

    function start(c, points, world) {
        if (!c || !points.length) return;
        if (playing(c)) throw new Error("PalMapMotion 重复启动同一对象");
        c._palMotion = {points, index:0, frame:0, x:c._realX, y:c._realY, world};
        c._palPoseLock = null;
        if (c === $gamePlayer) $gameTemp.clearDestination();
    }
    PluginManager.registerCommand(name, "stairs", function(args) {
        const c = this.character(Number(args.target));
        const distance = Number(args.distance);
        const ticks = Math.max(1, Math.round(Number(args.ticks)));
        if (!c || !distance || !Number.isInteger(distance / 32) || !Number.isFinite(ticks)) {
            throw new Error("楼梯需要有效目标、拍数及 32 像素的整数倍距离");
        }
        // PAL 每两拍推进 10+6 像素。将其摊匀到直线上，横纵绝不交替。
        const points = [];
        for (let i=1; i<=ticks; i++) {
            const dy = distance * i / (32 * ticks);
            points.push([c._realX + 3 * dy, c._realY + dy, distance > 0 ? 6 : 4,
                         i === ticks ? 1 : [1,0,1,2][i%4], 1]);
        }
        start(c, points, false);
        if (args.wait !== "false") {
            this._palSubject=Number(args.target);
            this.setWaitMode("palMotion");
        }
    });
    PluginManager.registerCommand(name, "walk", function(args) {
        this._palSubject=Number(args.target);
        start(this.character(this._palSubject), JSON.parse(args.path), true);
        this.setWaitMode("palMotion");
    });
    PluginManager.registerCommand(name, "world", function(args) {
        this._palRemaining = frames * (Number(args.ticks) || 1);
        this.setWaitMode("palWorld");
    });
    const wait = Game_Interpreter.prototype.updateWaitMode;
    Game_Interpreter.prototype.updateWaitMode = function() {
        if (this._waitMode === "palWorld") {
            if (this._palRemaining-- > 0) return true;
        } else if (this._waitMode === "palMotion") {
            if (playing(this.character(this._palSubject))) return true;
        } else {
            return wait.call(this);
        }
        this._waitMode = "";
        return false;
    };
    const isMoving = base.isMoving;
    base.isMoving = function() {
        return playing(this) || isMoving.call(this);
    };
    const update = base.update;
    base.update = function() {
        const r = this._palMotion;
        if (!r) return update.call(this);
        if (r.world && ($gameMessage.isBusy() ||
            ($gameMap.isEventRunning() && $gameMap._interpreter._waitMode !== "palWorld"))) return;
        const [x,y,d,pat,rail] = r.points[r.index];
        const t = ++r.frame / frames;
        this._realX = r.x+(x-r.x)*t;
        this._realY = r.y+(y-r.y)*t;
        this._x = Math.round(this._realX);
        this._y = Math.round(this._realY);
        this._palStair = !!rail;
        this.setDirection(d);
        this.setPattern(pat);
        this._animationCount=0;
        if (r.frame === frames) {
            this._realX=r.x=x;
            this._realY=r.y=y;
            r.frame=0;
            if (++r.index === r.points.length) {
                this._palMotion=null;
                this._palStair=false;
                this.resetStopCount();
                this.refreshBushDepth();
                if (this=== $gamePlayer) this.followers().synchronize(x,y,d);
            }
        }
    };

    // 门是建筑的一部分。按瓦片的整像素原点放置，保留原图完整纹理和每帧实际高度。
    const updatePosition = Sprite_Character.prototype.updatePosition;
    Sprite_Character.prototype.updatePosition = function() {
        updatePosition.call(this);
        const c = this._character;
        if (!c || !this.parent?._isometricEnabled) return;
        if (c instanceof Game_Event && c.event()?.meta?.PalPanel && this._characterName) {
            if (!this._palPanelHeights) this._palPanelHeights = c.event().meta.PalPanel.split(",").map(Number);
            const tw = $gameMap.tileWidth();
            const zoom = tw / 16;
            const h = this._palPanelHeights[c.pattern()] || this.patternHeight();
            const rise = (9 + this.patternHeight() - h) * zoom;
            this.x = (c.x + 0.5) * tw - Math.ceil($gameMap.displayX() * tw) + rise;
            this.y = (c.y + 0.5) * tw - Math.ceil($gameMap.displayY() * tw) + rise;
            this._sortX = this.x - rise;
            this._sortY = this.y - rise + 18 * zoom;
            this.scale.set(zoom / Math.SQRT2, zoom * Math.SQRT2);
            const tex=this.texture;
            if (this.bitmap?.isReady() && this._frame.width && tex.frame.width !== this._frame.width) {
                tex.frame=this._frame.clone();
                this.bitmap.smooth=false;
            }
        }
        if (c._palStair && $dataMap.meta?.PalRail) {
            railMask(this, $dataMap.meta.PalRail);
        } else if (this._palRailMask && this.mask === this._palRailMask) {
            this.mask=null;
            this._palRailMask.visible=false;
        }
    };
    function railMask(sp, coords) {
        // 原图把扶手和台阶烘在同一瓦片里。只裁掉踏步人物落在前扶手后面的部分。
        const tw=$gameMap.tileWidth(), ox=Math.ceil($gameMap.displayX()*tw), oy=Math.ceil($gameMap.displayY()*tw);
        const [x0,y0,x1,y1]=coords.split(",").map(Number);
        const point=(u,v)=>{
            const x=(u+.5)*tw-ox-sp.x, y=(v+.5)*tw-oy-sp.y;
            return [(x-y)/(sp.scale.x*Math.SQRT2),(x+y)/(sp.scale.y*Math.SQRT2)];
        };
        const [x,y]=point(x0,y0), [u,v]=point(x1,y1);
        if (!sp._palRailMask) {
            sp._palRailMask = new PIXI.Graphics();
            sp.addChild(sp._palRailMask);
        }
        const g=sp._palRailMask;
        g.visible=true;
        g.clear().beginFill(0xffffff).drawPolygon([-512,-512,512,-512,512,512,
            u,512,u,v,x,y,x,512,-512,512]).endFill();
        if (sp.mask!==g) sp.mask=g;
    }
    window.PalMapMotion = {inRange};
})();

