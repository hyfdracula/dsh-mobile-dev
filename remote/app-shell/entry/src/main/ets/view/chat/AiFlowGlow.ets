/**
 * 底部输入框专属 AI 思考流光特效引擎（5 种多色配色方案 × 5 种纯 GPU 流体动效 = 25 种组合）：
 * - 全量采用纯数值 GPU 变换（translate / scale / rotate / opacity），彻底杜绝百分比字符串条件跳变与 .overlay 挂载漏播问题；
 * - 所有循环动画显式绑定 expectedFrameRateRange（0..60，期望 30fps），流光丝滑且绝不触发 LTPO 72Hz/90Hz 刷新率拉档；
 * - 5 套深浅双标定多色方案（极光海韵 / 暮光星云 / 琥珀日落 / 翡翠流萤 / 樱落棱镜）× 5 种流体动效
 *   （双边游弋极光 / 同心水波涟漪 / 斜向焦散光带 / 潮汐呼吸光晕 / 双轨环绕追光）。
 */

export const AI_FLOW_PALETTE_COUNT: number = 5;
export const AI_FLOW_MOTION_COUNT: number = 5;
export const AI_FLOW_VARIANT_COUNT: number = AI_FLOW_PALETTE_COUNT * AI_FLOW_MOTION_COUNT;

const GLOW_FRAME_RATE: ExpectedFrameRateRange = { min: 0, max: 60, expected: 30 };

interface GlowPalette {
  c1: string;
  c2: string;
  c3: string;
}

const DARK_PALETTES: GlowPalette[] = [
  { c1: '4E8BFF', c2: '22D3EE', c3: '818CF8' }, // 0: 极光海韵
  { c1: 'A78BFA', c2: 'F472B6', c3: '6366F1' }, // 1: 暮光星云
  { c1: 'FB923C', c2: 'FBBF24', c3: 'FB7185' }, // 2: 琥珀日落
  { c1: '34D399', c2: '2DD4BF', c3: '60A5FA' }, // 3: 翡翠流萤
  { c1: 'FB7185', c2: 'C084FC', c3: '38BDF8' }  // 4: 樱落棱镜
];

const LIGHT_PALETTES: GlowPalette[] = [
  { c1: '2563EB', c2: '0891B2', c3: '4F46E5' }, // 0: 极光海韵
  { c1: '7C3AED', c2: 'DB2777', c3: '4F46E5' }, // 1: 暮光星云
  { c1: 'EA580C', c2: 'D97706', c3: 'E11D48' }, // 2: 琥珀日落
  { c1: '059669', c2: '0D9488', c3: '2563EB' }, // 3: 翡翠流萤
  { c1: 'E11D48', c2: '9333EA', c3: '0284C7' }  // 4: 樱落棱镜
];

function argb(alphaHex: string, rgbHex: string): string {
  return '#' + alphaHex + rgbHex;
}

function paletteOf(idx: number, dark: boolean): GlowPalette {
  const safe: number = ((idx % AI_FLOW_PALETTE_COUNT) + AI_FLOW_PALETTE_COUNT) % AI_FLOW_PALETTE_COUNT;
  return dark ? DARK_PALETTES[safe] : LIGHT_PALETTES[safe];
}

/** 在 0..24 的 25 种组合中为下一轮 AI 思考挑选不同配色且不同动效的新特效。 */
export function pickNextAiFlowVariant(prev: number): number {
  const seed: number = Date.now();
  if (prev < 0 || prev >= AI_FLOW_VARIANT_COUNT) {
    return seed % AI_FLOW_VARIANT_COUNT;
  }
  const prevP: number = Math.floor(prev / AI_FLOW_MOTION_COUNT) % AI_FLOW_PALETTE_COUNT;
  const prevM: number = prev % AI_FLOW_MOTION_COUNT;
  const stepP: number = 1 + (seed % (AI_FLOW_PALETTE_COUNT - 1));
  const stepM: number = 1 + (Math.floor(seed / 7) % (AI_FLOW_MOTION_COUNT - 1));
  const nextP: number = (prevP + stepP) % AI_FLOW_PALETTE_COUNT;
  const nextM: number = (prevM + stepM) % AI_FLOW_MOTION_COUNT;
  return nextP * AI_FLOW_MOTION_COUNT + nextM;
}

// ---------- 动效 0：双边游弋极光（纯数值 translate 交错流动） ----------
@Component
struct DualEdgeDriftFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private driftAx: number = -115;
  @State private driftBx: number = 115;
  @State private driftAy: number = -18;
  @State private driftBy: number = 18;
  private started: boolean = false;
  private timer: number = -1;

  aboutToAppear(): void {
    this.scheduleStart();
  }

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.started = false;
  }

  private scheduleStart(): void {
    if (this.started || this.timer >= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (this.started) {
        return;
      }
      this.started = true;
      try {
        this.getUIContext().animateTo({
          duration: 2800,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate,
          expectedFrameRateRange: GLOW_FRAME_RATE
        }, () => {
          this.driftAx = 115;
          this.driftBx = -115;
          this.driftAy = 14;
          this.driftBy = -14;
        });
      } catch (_e) {
        this.started = false;
      }
    }, 48);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // 柔和三色底层极光铺色
      Row()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 135,
          colors: this.themeDark
            ? [
                [argb('34', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('18', paletteOf(this.paletteIdx, true).c2), 0.5],
                [argb('32', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('2A', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('14', paletteOf(this.paletteIdx, false).c2), 0.5],
                [argb('28', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      // 游弋主光团 A（纯数值 translate 左右流动）
      Row()
        .width(220)
        .height(148)
        .translate({ x: this.driftAx, y: this.driftAy })
        .radialGradient({
          center: ['50%', '50%'],
          radius: 110,
          colors: this.themeDark
            ? [
                [argb('7C', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('3E', paletteOf(this.paletteIdx, true).c2), 0.52],
                [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
              ]
            : [
                [argb('66', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('34', paletteOf(this.paletteIdx, false).c2), 0.52],
                [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      // 逆向游弋光团 B
      Row()
        .width(220)
        .height(148)
        .translate({ x: this.driftBx, y: this.driftBy })
        .radialGradient({
          center: ['50%', '50%'],
          radius: 110,
          colors: this.themeDark
            ? [
                [argb('76', paletteOf(this.paletteIdx, true).c2), 0.0],
                [argb('3C', paletteOf(this.paletteIdx, true).c3), 0.52],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('60', paletteOf(this.paletteIdx, false).c2), 0.0],
                [argb('32', paletteOf(this.paletteIdx, false).c3), 0.52],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAreaChange(() => {
      this.scheduleStart();
    })
  }
}

// ---------- 动效 1：同心水波涟漪（三组错拍水环交叠扩散） ----------
@Component
struct RippleRing {
  @Prop startDelayMs: number = 0;
  @Prop offsetX: number = 0;
  @Prop offsetY: number = 0;
  @Prop paletteIdx: number = 0;
  @Prop ringSlot: number = 0;
  @Prop themeDark: boolean = true;

  @State private ringScale: number = 0.28;
  @State private ringOp: number = 0.82;
  private started: boolean = false;
  private timer: number = -1;

  aboutToAppear(): void {
    this.scheduleStart();
  }

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.started = false;
  }

  private scheduleStart(): void {
    if (this.started || this.timer >= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (this.started) {
        return;
      }
      this.started = true;
      try {
        this.getUIContext().animateTo({
          duration: 2400,
          iterations: -1,
          curve: Curve.EaseOut,
          playMode: PlayMode.Normal,
          expectedFrameRateRange: GLOW_FRAME_RATE
        }, () => {
          this.ringScale = 2.35;
          this.ringOp = 0;
        });
      } catch (_e) {
        this.started = false;
      }
    }, this.startDelayMs + 48);
  }

  private primaryHex(): string {
    const p: GlowPalette = paletteOf(this.paletteIdx, this.themeDark);
    if (this.ringSlot === 1) return p.c2;
    if (this.ringSlot === 2) return p.c3;
    return p.c1;
  }

  private secondaryHex(): string {
    const p: GlowPalette = paletteOf(this.paletteIdx, this.themeDark);
    if (this.ringSlot === 1) return p.c3;
    if (this.ringSlot === 2) return p.c1;
    return p.c2;
  }

  build() {
    Row()
      .width(176)
      .height(176)
      .borderRadius(88)
      .translate({ x: this.offsetX, y: this.offsetY })
      .scale({ x: this.ringScale, y: this.ringScale })
      .opacity(this.ringOp)
      .radialGradient({
        center: ['50%', '50%'],
        radius: 88,
        colors: this.themeDark
          ? [
              [argb('00', this.primaryHex()), 0.0],
              [argb('00', this.primaryHex()), 0.44],
              [argb('4C', this.primaryHex()), 0.68],
              [argb('82', this.secondaryHex()), 0.84],
              [argb('00', this.secondaryHex()), 1.0]
            ]
          : [
              [argb('00', this.primaryHex()), 0.0],
              [argb('00', this.primaryHex()), 0.44],
              [argb('40', this.primaryHex()), 0.68],
              [argb('6E', this.secondaryHex()), 0.84],
              [argb('00', this.secondaryHex()), 1.0]
            ]
      })
      .hitTestBehavior(HitTestMode.None)
      .onAreaChange(() => {
        this.scheduleStart();
      })
  }
}

@Component
struct ConcentricRippleFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row()
        .width('100%')
        .height('100%')
        .radialGradient({
          center: ['50%', '50%'],
          radius: 180,
          colors: this.themeDark
            ? [
                [argb('32', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('1C', paletteOf(this.paletteIdx, true).c2), 0.5],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('28', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('18', paletteOf(this.paletteIdx, false).c2), 0.5],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      RippleRing({ startDelayMs: 0, offsetX: -54, offsetY: 6, paletteIdx: this.paletteIdx, ringSlot: 0, themeDark: this.themeDark })
      RippleRing({ startDelayMs: 780, offsetX: 54, offsetY: -6, paletteIdx: this.paletteIdx, ringSlot: 1, themeDark: this.themeDark })
      RippleRing({ startDelayMs: 1560, offsetX: 0, offsetY: 0, paletteIdx: this.paletteIdx, ringSlot: 2, themeDark: this.themeDark })
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
  }
}

// ---------- 动效 2：斜向焦散流光带（双条错向扫光） ----------
@Component
struct DiagonalCausticFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private glideA: number = -210;
  @State private glideB: number = 210;
  private started: boolean = false;
  private timer: number = -1;

  aboutToAppear(): void {
    this.scheduleStart();
  }

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.started = false;
  }

  private scheduleStart(): void {
    if (this.started || this.timer >= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (this.started) {
        return;
      }
      this.started = true;
      try {
        this.getUIContext().animateTo({
          duration: 2500,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate,
          expectedFrameRateRange: GLOW_FRAME_RATE
        }, () => {
          this.glideA = 210;
          this.glideB = -210;
        });
      } catch (_e) {
        this.started = false;
      }
    }, 48);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Row()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 90,
          colors: this.themeDark
            ? [
                [argb('20', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('10', paletteOf(this.paletteIdx, true).c2), 0.5],
                [argb('20', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('1C', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('0E', paletteOf(this.paletteIdx, false).c2), 0.5],
                [argb('1C', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      Row()
        .width(210)
        .height(220)
        .translate({ x: this.glideA, y: 0 })
        .rotate({ angle: 20 })
        .linearGradient({
          angle: 110,
          colors: this.themeDark
            ? [
                [argb('00', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('42', paletteOf(this.paletteIdx, true).c1), 0.28],
                [argb('7C', paletteOf(this.paletteIdx, true).c2), 0.52],
                [argb('3E', paletteOf(this.paletteIdx, true).c3), 0.76],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('00', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('36', paletteOf(this.paletteIdx, false).c1), 0.28],
                [argb('68', paletteOf(this.paletteIdx, false).c2), 0.52],
                [argb('34', paletteOf(this.paletteIdx, false).c3), 0.76],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      Row()
        .width(156)
        .height(220)
        .translate({ x: this.glideB, y: 0 })
        .rotate({ angle: -18 })
        .linearGradient({
          angle: 80,
          colors: this.themeDark
            ? [
                [argb('00', paletteOf(this.paletteIdx, true).c3), 0.0],
                [argb('54', paletteOf(this.paletteIdx, true).c3), 0.5],
                [argb('00', paletteOf(this.paletteIdx, true).c1), 1.0]
              ]
            : [
                [argb('00', paletteOf(this.paletteIdx, false).c3), 0.0],
                [argb('46', paletteOf(this.paletteIdx, false).c3), 0.5],
                [argb('00', paletteOf(this.paletteIdx, false).c1), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAreaChange(() => {
      this.scheduleStart();
    })
  }
}

// ---------- 动效 3：潮汐呼吸光晕（三源错拍液态起伏呼吸） ----------
@Component
struct TidalBreathNode {
  @Prop delayMs: number = 0;
  @Prop offsetX: number = 0;
  @Prop offsetY: number = 0;
  @Prop colorHex: string = '4E8BFF';
  @Prop themeDark: boolean = true;
  @State private op: number = 0.28;
  @State private sc: number = 0.80;
  private started: boolean = false;
  private timer: number = -1;

  aboutToAppear(): void {
    this.scheduleStart();
  }

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.started = false;
  }

  private scheduleStart(): void {
    if (this.started || this.timer >= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (this.started) {
        return;
      }
      this.started = true;
      try {
        this.getUIContext().animateTo({
          duration: 1900,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate,
          expectedFrameRateRange: GLOW_FRAME_RATE
        }, () => {
          this.op = this.themeDark ? 0.92 : 0.78;
          this.sc = 1.32;
        });
      } catch (_e) {
        this.started = false;
      }
    }, this.delayMs + 48);
  }

  build() {
    Row()
      .width(204)
      .height(146)
      .translate({ x: this.offsetX, y: this.offsetY })
      .scale({ x: this.sc, y: this.sc })
      .opacity(this.op)
      .radialGradient({
        center: ['50%', '50%'],
        radius: 102,
        colors: [
          [argb('84', this.colorHex), 0.0],
          [argb('3E', this.colorHex), 0.52],
          [argb('00', this.colorHex), 1.0]
        ]
      })
      .hitTestBehavior(HitTestMode.None)
      .onAreaChange(() => {
        this.scheduleStart();
      })
  }
}

@Component
struct TidalBreathingFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;

  build() {
    Stack({ alignContent: Alignment.Center }) {
      TidalBreathNode({
        delayMs: 0,
        offsetX: -102,
        offsetY: -4,
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c1,
        themeDark: this.themeDark
      })
      TidalBreathNode({
        delayMs: 620,
        offsetX: 0,
        offsetY: 6,
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c2,
        themeDark: this.themeDark
      })
      TidalBreathNode({
        delayMs: 1240,
        offsetX: 102,
        offsetY: -4,
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c3,
        themeDark: this.themeDark
      })
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
  }
}

// ---------- 动效 4：双轨环绕追光（双色彗星沿周界持续旋转追逐） ----------
@Component
struct DualOrbitChaseFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private angleDeg: number = 0;
  private started: boolean = false;
  private timer: number = -1;

  aboutToAppear(): void {
    this.scheduleStart();
  }

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
    this.started = false;
  }

  private scheduleStart(): void {
    if (this.started || this.timer >= 0) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      if (this.started) {
        return;
      }
      this.started = true;
      try {
        this.getUIContext().animateTo({
          duration: 3200,
          iterations: -1,
          curve: Curve.Linear,
          playMode: PlayMode.Normal,
          expectedFrameRateRange: GLOW_FRAME_RATE
        }, () => {
          this.angleDeg = 360;
        });
      } catch (_e) {
        this.started = false;
      }
    }, 48);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Stack({ alignContent: Alignment.Center }) {
        Row()
          .width(200)
          .height(200)
          .translate({ x: -92, y: -56 })
          .radialGradient({
            center: ['50%', '50%'],
            radius: 100,
            colors: this.themeDark
              ? [
                  [argb('82', paletteOf(this.paletteIdx, true).c1), 0.0],
                  [argb('3A', paletteOf(this.paletteIdx, true).c2), 0.54],
                  [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
                ]
              : [
                  [argb('6A', paletteOf(this.paletteIdx, false).c1), 0.0],
                  [argb('32', paletteOf(this.paletteIdx, false).c2), 0.54],
                  [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
                ]
          })
          .hitTestBehavior(HitTestMode.None)

        Row()
          .width(200)
          .height(200)
          .translate({ x: 92, y: 56 })
          .radialGradient({
            center: ['50%', '50%'],
            radius: 100,
            colors: this.themeDark
              ? [
                  [argb('7E', paletteOf(this.paletteIdx, true).c3), 0.0],
                  [argb('38', paletteOf(this.paletteIdx, true).c2), 0.54],
                  [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
                ]
              : [
                  [argb('66', paletteOf(this.paletteIdx, false).c3), 0.0],
                  [argb('30', paletteOf(this.paletteIdx, false).c2), 0.54],
                  [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
                ]
          })
          .hitTestBehavior(HitTestMode.None)
      }
      .width(380)
      .height(380)
      .rotate({ angle: this.angleDeg })
      .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAreaChange(() => {
      this.scheduleStart();
    })
  }
}

@Component
export struct AiFlowGlow {
  @Prop radius: number = 18;
  @Prop glowOpacity: number = 0.86;
  @Prop variant: number = 0;
  @StorageLink('themeDark') themeDark: boolean = true;

  private paletteIdx(): number {
    const safe: number = ((Math.floor(this.variant) % AI_FLOW_VARIANT_COUNT) + AI_FLOW_VARIANT_COUNT) % AI_FLOW_VARIANT_COUNT;
    return Math.floor(safe / AI_FLOW_MOTION_COUNT) % AI_FLOW_PALETTE_COUNT;
  }

  private motionIdx(): number {
    const safe: number = ((Math.floor(this.variant) % AI_FLOW_VARIANT_COUNT) + AI_FLOW_VARIANT_COUNT) % AI_FLOW_VARIANT_COUNT;
    return safe % AI_FLOW_MOTION_COUNT;
  }

  build() {
    Stack() {
      if (this.motionIdx() === 0) {
        DualEdgeDriftFx({ paletteIdx: this.paletteIdx(), themeDark: this.themeDark })
      } else if (this.motionIdx() === 1) {
        ConcentricRippleFx({ paletteIdx: this.paletteIdx(), themeDark: this.themeDark })
      } else if (this.motionIdx() === 2) {
        DiagonalCausticFx({ paletteIdx: this.paletteIdx(), themeDark: this.themeDark })
      } else if (this.motionIdx() === 3) {
        TidalBreathingFx({ paletteIdx: this.paletteIdx(), themeDark: this.themeDark })
      } else {
        DualOrbitChaseFx({ paletteIdx: this.paletteIdx(), themeDark: this.themeDark })
      }

      // 统一柔和棱彩描边（确保进入思考首帧即有清晰细腻的色系边界反馈）
      Row()
        .width('100%')
        .height('100%')
        .borderRadius(this.radius)
        .border({
          width: 1.2,
          color: argb(this.themeDark ? '6E' : '58', paletteOf(this.paletteIdx(), this.themeDark).c1)
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .borderRadius(this.radius)
    .clip(true)
    .opacity(this.glowOpacity)
    .hitTestBehavior(HitTestMode.None)
  }
}
