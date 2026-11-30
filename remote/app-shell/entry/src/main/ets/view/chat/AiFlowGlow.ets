/**
 * 底部输入框专属 AI 思考流光特效引擎（5 种多色方案 × 5 种液态动效 = 25 种组合）：
 * - 全量采用 ArkUI 原生 GPU 合成渐变与变换动画，彻底根除 HDS 着色器偶发纯色糊屏与残影 Bug；
 * - 5 种精选多色方案（极光蓝青 / 暮光紫罗兰 / 琥珀日落 / 翡翠流萤 / 樱粉极昼），深浅色自动校准透光度；
 * - 5 种截然不同的流体动效（双边游弋极光 / 同心水波涟漪 / 斜向焦散流光 / 潮汐呼吸光晕 / 双轨环绕追光）；
 * - 每次 AI 思考轮次切换时同时错开配色与动效，确保连续两次绝不重复相同配色或相同动效。
 */

export const AI_FLOW_PALETTE_COUNT: number = 5;
export const AI_FLOW_MOTION_COUNT: number = 5;
export const AI_FLOW_VARIANT_COUNT: number = AI_FLOW_PALETTE_COUNT * AI_FLOW_MOTION_COUNT;

interface GlowPalette {
  /** 主光核 6 位 RGB hex（不含 #） */
  c1: string;
  /** 过渡辉光 6 位 RGB hex */
  c2: string;
  /** 边缘折射 6 位 RGB hex */
  c3: string;
}

const DARK_PALETTES: GlowPalette[] = [
  { c1: '4E8BFF', c2: '22D3EE', c3: '818CF8' }, // 0: 极光蓝青 Aurora Ocean
  { c1: '9B6BFF', c2: 'F472B6', c3: '6366F1' }, // 1: 暮光紫罗兰 Twilight Nebula
  { c1: 'FB923C', c2: 'FBBF24', c3: 'FB7185' }, // 2: 琥珀日落 Amber Sunset
  { c1: '34D399', c2: '2DD4BF', c3: '60A5FA' }, // 3: 翡翠流萤 Emerald Mint
  { c1: 'FB7185', c2: 'C084FC', c3: '38BDF8' }  // 4: 樱粉极昼 Sakura Prism
];

const LIGHT_PALETTES: GlowPalette[] = [
  { c1: '2563EB', c2: '06B6D4', c3: '4F46E5' }, // 0: 极光蓝青 Aurora Ocean
  { c1: '7C3AED', c2: 'DB2777', c3: '4F46E5' }, // 1: 暮光紫罗兰 Twilight Nebula
  { c1: 'EA580C', c2: 'D97706', c3: 'E11D48' }, // 2: 琥珀日落 Amber Sunset
  { c1: '059669', c2: '0D9488', c3: '2563EB' }, // 3: 翡翠流萤 Emerald Mint
  { c1: 'E11D48', c2: '9333EA', c3: '0284C7' }  // 4: 樱粉极昼 Sakura Prism
];

function argb(alphaHex: string, rgbHex: string): string {
  return '#' + alphaHex + rgbHex;
}

function paletteOf(idx: number, dark: boolean): GlowPalette {
  const safe: number = ((idx % AI_FLOW_PALETTE_COUNT) + AI_FLOW_PALETTE_COUNT) % AI_FLOW_PALETTE_COUNT;
  return dark ? DARK_PALETTES[safe] : LIGHT_PALETTES[safe];
}

/**
 * 在 0..24 的 25 种组合中为下一轮 AI 思考挑选新特效：
 * 保证新配色与上一轮不同、新动效也与上一轮不同，形成丰富不重样的视觉体验。
 */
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

// ---------- 动效 0：双边游弋极光（对角双光球沿边框交错游弋） ----------
@Component
struct DualEdgeDriftFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private driftPhase: number = 0;
  private timer: number = -1;

  aboutToDisappear(): void {
    if (this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  private startAnim(): void {
    this.driftPhase = 0;
    if (this.timer >= 0) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = -1;
      try {
        this.getUIContext().animateTo({
          duration: 3100,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate
        }, () => {
          this.driftPhase = 1;
        });
      } catch (_e) {}
    }, 16);
  }

  build() {
    Stack() {
      // 柔和顶底边光晕
      Row()
        .width('100%')
        .height('100%')
        .linearGradient({
          angle: 135,
          colors: this.themeDark
            ? [
                [argb('26', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('0A', paletteOf(this.paletteIdx, true).c2), 0.5],
                [argb('24', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('1C', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('08', paletteOf(this.paletteIdx, false).c2), 0.5],
                [argb('1A', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      // 左上 -> 右上 游弋光团
      Row()
        .width(210)
        .height(140)
        .position({ x: this.driftPhase > 0.5 ? '52%' : '-8%', y: '-22%' })
        .radialGradient({
          center: ['50%', '50%'],
          radius: 105,
          colors: this.themeDark
            ? [
                [argb('54', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('26', paletteOf(this.paletteIdx, true).c2), 0.55],
                [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
              ]
            : [
                [argb('3E', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('1C', paletteOf(this.paletteIdx, false).c2), 0.55],
                [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      // 右下 -> 左下 逆向游弋光团
      Row()
        .width(210)
        .height(140)
        .position({ x: this.driftPhase > 0.5 ? '-6%' : '50%', y: '34%' })
        .radialGradient({
          center: ['50%', '50%'],
          radius: 105,
          colors: this.themeDark
            ? [
                [argb('52', paletteOf(this.paletteIdx, true).c2), 0.0],
                [argb('26', paletteOf(this.paletteIdx, true).c3), 0.55],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('3A', paletteOf(this.paletteIdx, false).c2), 0.0],
                [argb('1C', paletteOf(this.paletteIdx, false).c3), 0.55],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAppear(() => {
      this.startAnim();
    })
  }
}

// ---------- 动效 1：同心水波涟漪（三组错拍水环交叠扩散） ----------
@Component
struct RippleRing {
  @Prop startDelayMs: number = 0;
  @Prop cx: string = '50%';
  @Prop cy: string = '50%';
  @Prop paletteIdx: number = 0;
  @Prop ringSlot: number = 0;
  @Prop themeDark: boolean = true;

  @State private armed: boolean = false;
  @State private ringScale: number = 0.14;
  @State private ringOp: number = 0.62;
  private startTimer: number = -1;
  private animTimer: number = -1;

  aboutToAppear(): void {
    if (this.startDelayMs <= 0) {
      this.armed = true;
    } else {
      this.startTimer = setTimeout(() => {
        this.startTimer = -1;
        this.armed = true;
      }, this.startDelayMs);
    }
  }

  aboutToDisappear(): void {
    if (this.startTimer >= 0) {
      clearTimeout(this.startTimer);
      this.startTimer = -1;
    }
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
      this.animTimer = -1;
    }
  }

  private beginExpand(): void {
    this.ringScale = 0.14;
    this.ringOp = 0.62;
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
    }
    this.animTimer = setTimeout(() => {
      this.animTimer = -1;
      try {
        this.getUIContext().animateTo({
          duration: 2600,
          iterations: -1,
          curve: Curve.EaseOut,
          playMode: PlayMode.Normal
        }, () => {
          this.ringScale = 2.4;
          this.ringOp = 0;
        });
      } catch (_e) {}
    }, 16);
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
    if (this.armed) {
      Row()
        .width(190)
        .height(190)
        .borderRadius(95)
        .position({ x: this.cx, y: this.cy })
        .translate({ x: -95, y: -95 })
        .scale({ x: this.ringScale, y: this.ringScale })
        .opacity(this.ringOp)
        .radialGradient({
          center: ['50%', '50%'],
          radius: 95,
          colors: this.themeDark
            ? [
                [argb('00', this.primaryHex()), 0.0],
                [argb('00', this.primaryHex()), 0.52],
                [argb('2E', this.primaryHex()), 0.72],
                [argb('58', this.secondaryHex()), 0.85],
                [argb('00', this.secondaryHex()), 1.0]
              ]
            : [
                [argb('00', this.primaryHex()), 0.0],
                [argb('00', this.primaryHex()), 0.52],
                [argb('22', this.primaryHex()), 0.72],
                [argb('44', this.secondaryHex()), 0.85],
                [argb('00', this.secondaryHex()), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)
        .onAppear(() => {
          this.beginExpand();
        })
    }
  }
}

@Component
struct ConcentricRippleFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;

  build() {
    Stack() {
      Row()
        .width('100%')
        .height('100%')
        .radialGradient({
          center: ['48%', '52%'],
          radius: 175,
          colors: this.themeDark
            ? [
                [argb('24', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('14', paletteOf(this.paletteIdx, true).c2), 0.48],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('1A', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('10', paletteOf(this.paletteIdx, false).c2), 0.48],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      RippleRing({ startDelayMs: 0, cx: '30%', cy: '56%', paletteIdx: this.paletteIdx, ringSlot: 0, themeDark: this.themeDark })
      RippleRing({ startDelayMs: 860, cx: '68%', cy: '42%', paletteIdx: this.paletteIdx, ringSlot: 1, themeDark: this.themeDark })
      RippleRing({ startDelayMs: 1720, cx: '48%', cy: '50%', paletteIdx: this.paletteIdx, ringSlot: 2, themeDark: this.themeDark })
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
  }
}

// ---------- 动效 2：斜向焦散流光带（双条错向柔和折射光带） ----------
@Component
struct DiagonalCausticFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private glideA: number = -220;
  @State private glideB: number = 220;
  private animTimer: number = -1;

  aboutToDisappear(): void {
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
      this.animTimer = -1;
    }
  }

  private startGlide(): void {
    this.glideA = -220;
    this.glideB = 220;
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
    }
    this.animTimer = setTimeout(() => {
      this.animTimer = -1;
      try {
        this.getUIContext().animateTo({
          duration: 2700,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate
        }, () => {
          this.glideA = 230;
          this.glideB = -210;
        });
      } catch (_e) {}
    }, 16);
  }

  build() {
    Stack() {
      Row()
        .width(210)
        .height('170%')
        .translate({ x: this.glideA, y: -20 })
        .rotate({ angle: 18 })
        .linearGradient({
          angle: 110,
          colors: this.themeDark
            ? [
                [argb('00', paletteOf(this.paletteIdx, true).c1), 0.0],
                [argb('26', paletteOf(this.paletteIdx, true).c1), 0.3],
                [argb('52', paletteOf(this.paletteIdx, true).c2), 0.52],
                [argb('22', paletteOf(this.paletteIdx, true).c3), 0.74],
                [argb('00', paletteOf(this.paletteIdx, true).c3), 1.0]
              ]
            : [
                [argb('00', paletteOf(this.paletteIdx, false).c1), 0.0],
                [argb('1C', paletteOf(this.paletteIdx, false).c1), 0.3],
                [argb('3E', paletteOf(this.paletteIdx, false).c2), 0.52],
                [argb('1C', paletteOf(this.paletteIdx, false).c3), 0.74],
                [argb('00', paletteOf(this.paletteIdx, false).c3), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)

      Row()
        .width(150)
        .height('170%')
        .translate({ x: this.glideB, y: -14 })
        .rotate({ angle: -15 })
        .linearGradient({
          angle: 80,
          colors: this.themeDark
            ? [
                [argb('00', paletteOf(this.paletteIdx, true).c3), 0.0],
                [argb('34', paletteOf(this.paletteIdx, true).c3), 0.5],
                [argb('00', paletteOf(this.paletteIdx, true).c1), 1.0]
              ]
            : [
                [argb('00', paletteOf(this.paletteIdx, false).c3), 0.0],
                [argb('28', paletteOf(this.paletteIdx, false).c3), 0.5],
                [argb('00', paletteOf(this.paletteIdx, false).c1), 1.0]
              ]
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAppear(() => {
      this.startGlide();
    })
  }
}

// ---------- 动效 3：潮汐呼吸光晕（三源错拍液态呼吸） ----------
@Component
struct TidalBreathNode {
  @Prop delayMs: number = 0;
  @Prop cx: string = '50%';
  @Prop cy: string = '50%';
  @Prop colorHex: string = '4E8BFF';
  @Prop themeDark: boolean = true;
  @State private op: number = 0.14;
  @State private sc: number = 0.86;
  private startTimer: number = -1;

  aboutToDisappear(): void {
    if (this.startTimer >= 0) {
      clearTimeout(this.startTimer);
      this.startTimer = -1;
    }
  }

  private startBreath(): void {
    this.op = 0.14;
    this.sc = 0.86;
    if (this.startTimer >= 0) {
      clearTimeout(this.startTimer);
    }
    this.startTimer = setTimeout(() => {
      this.startTimer = -1;
      try {
        this.getUIContext().animateTo({
          duration: 2100,
          iterations: -1,
          curve: Curve.EaseInOut,
          playMode: PlayMode.Alternate
        }, () => {
          this.op = this.themeDark ? 0.62 : 0.48;
          this.sc = 1.24;
        });
      } catch (_e) {}
    }, this.delayMs + 16);
  }

  build() {
    Row()
      .width(210)
      .height(150)
      .position({ x: this.cx, y: this.cy })
      .translate({ x: -105, y: -75 })
      .scale({ x: this.sc, y: this.sc })
      .opacity(this.op)
      .radialGradient({
        center: ['50%', '50%'],
        radius: 105,
        colors: [
          [argb('68', this.colorHex), 0.0],
          [argb('26', this.colorHex), 0.54],
          [argb('00', this.colorHex), 1.0]
        ]
      })
      .hitTestBehavior(HitTestMode.None)
      .onAppear(() => {
        this.startBreath();
      })
  }
}

@Component
struct TidalBreathingFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;

  build() {
    Stack() {
      TidalBreathNode({
        delayMs: 0,
        cx: '20%',
        cy: '48%',
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c1,
        themeDark: this.themeDark
      })
      TidalBreathNode({
        delayMs: 700,
        cx: '52%',
        cy: '52%',
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c2,
        themeDark: this.themeDark
      })
      TidalBreathNode({
        delayMs: 1400,
        cx: '82%',
        cy: '46%',
        colorHex: paletteOf(this.paletteIdx, this.themeDark).c3,
        themeDark: this.themeDark
      })
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
  }
}

// ---------- 动效 4：双轨环绕追光（双彗星弧沿卡片周界旋转追逐 + 顶底棱光） ----------
@Component
struct DualOrbitChaseFx {
  @Prop paletteIdx: number = 0;
  @Prop themeDark: boolean = true;
  @State private angleDeg: number = 0;
  private animTimer: number = -1;

  aboutToDisappear(): void {
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
      this.animTimer = -1;
    }
  }

  private startSpin(): void {
    this.angleDeg = 0;
    if (this.animTimer >= 0) {
      clearTimeout(this.animTimer);
    }
    this.animTimer = setTimeout(() => {
      this.animTimer = -1;
      try {
        this.getUIContext().animateTo({
          duration: 3600,
          iterations: -1,
          curve: Curve.Linear,
          playMode: PlayMode.Normal
        }, () => {
          this.angleDeg = 360;
        });
      } catch (_e) {}
    }, 16);
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      // 环绕旋转主双色光盘（仅边缘透光，中央镂空避免糊文字）
      Stack() {
        Row()
          .width(190)
          .height(190)
          .position({ x: '0%', y: '18%' })
          .radialGradient({
            center: ['50%', '50%'],
            radius: 95,
            colors: this.themeDark
              ? [
                  [argb('58', paletteOf(this.paletteIdx, true).c1), 0.0],
                  [argb('24', paletteOf(this.paletteIdx, true).c2), 0.56],
                  [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
                ]
              : [
                  [argb('42', paletteOf(this.paletteIdx, false).c1), 0.0],
                  [argb('1C', paletteOf(this.paletteIdx, false).c2), 0.56],
                  [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
                ]
          })
          .hitTestBehavior(HitTestMode.None)

        Row()
          .width(190)
          .height(190)
          .position({ x: '52%', y: '48%' })
          .radialGradient({
            center: ['50%', '50%'],
            radius: 95,
            colors: this.themeDark
              ? [
                  [argb('56', paletteOf(this.paletteIdx, true).c3), 0.0],
                  [argb('22', paletteOf(this.paletteIdx, true).c2), 0.56],
                  [argb('00', paletteOf(this.paletteIdx, true).c2), 1.0]
                ]
              : [
                  [argb('3E', paletteOf(this.paletteIdx, false).c3), 0.0],
                  [argb('1A', paletteOf(this.paletteIdx, false).c2), 0.56],
                  [argb('00', paletteOf(this.paletteIdx, false).c2), 1.0]
                ]
          })
          .hitTestBehavior(HitTestMode.None)
      }
      .width(380)
      .height(380)
      .rotate({ angle: this.angleDeg })
      .hitTestBehavior(HitTestMode.None)

      // 细腻双色高光边框
      Row()
        .width('100%')
        .height('100%')
        .border({
          width: 1.2,
          color: argb(this.themeDark ? '58' : '44', paletteOf(this.paletteIdx, this.themeDark).c2)
        })
        .hitTestBehavior(HitTestMode.None)
    }
    .width('100%')
    .height('100%')
    .hitTestBehavior(HitTestMode.None)
    .onAppear(() => {
      this.startSpin();
    })
  }
}

@Component
export struct AiFlowGlow {
  @Prop radius: number = 18;
  @Prop glowOpacity: number = 0.72;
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
    }
    .width('100%')
    .height('100%')
    .borderRadius(this.radius)
    .clip(true)
    .opacity(this.glowOpacity)
    .hitTestBehavior(HitTestMode.None)
  }
}
