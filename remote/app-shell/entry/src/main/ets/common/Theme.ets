import { ConfigurationConstant } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { AppCtx } from './AppCtx';
import { Mat } from './Mat';
import { SafeArea } from './SafeArea';
import { Tokens } from './Tokens';

/** 深浅外观模式：跟随系统 / 深色 / 浅色。 */
export const THEME_AUTO: string = 'auto';
export const THEME_DARK: string = 'dark';
export const THEME_LIGHT: string = 'light';

let applyingColorMode: boolean = false;
let hasAppliedTheme: boolean = false;
let lastAppliedMode: string = '';
let lastAppliedDark: boolean = true;
let lastAppliedColorMode: ConfigurationConstant.ColorMode = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
let hasAppliedColorMode: boolean = false;

/** 供 EntryAbility.onConfigurationUpdate 识别应用自身触发的 setColorMode 回调，防止污染 sysDark。 */
export function isApplyingColorMode(): boolean {
  return applyingColorMode;
}

/** 规范化深浅模式枚举，避免异常值回退错乱。 */
export function normalizeThemeMode(raw: string): string {
  if (raw === THEME_DARK || raw === THEME_LIGHT || raw === THEME_AUTO) {
    return raw;
  }
  return THEME_AUTO;
}

/** 把模式与系统深浅合成最终颜色。 */
export function resolveDark(mode: string, systemDark: boolean): boolean {
  if (mode === THEME_DARK) {
    return true;
  }
  if (mode === THEME_LIGHT) {
    return false;
  }
  return systemDark;
}

/**
 * 应用深浅模式：
 * 1) 同步写入 AppStorage.themeMode，先下发系统 setColorMode（带重入保护，防止 onConfigurationUpdate 污染 sysDark）；
 * 2) 切回跟随系统时从上下文重新读取真实系统深浅色，避免沿用被手动深色/浅色覆盖过的旧值；
 * 3) 更新调色板、材质缓存、状态栏前景色及 themeBg / themeDark / themeRev。
 */
export function applyTheme(modeIn: string, systemDarkIn: boolean): void {
  const mode: string = normalizeThemeMode(modeIn);
  AppStorage.setOrCreate('themeMode', mode);
  let effectiveSysDark: boolean = systemDarkIn;

  // 系统沉浸光感材质跟的是应用色彩模式：跟随系统时设为 NOT_SET 以便继续接收系统深浅色切换事件。
  // 严格幂等保护：若 targetMode 与上次完全一致则不再重复调用 setColorMode，消除冷启动首帧二次合成微闪。
  try {
    const ctx = AppCtx.abilityOrNull();
    if (ctx !== null) {
      const targetMode: ConfigurationConstant.ColorMode = mode === THEME_AUTO
        ? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET
        : (mode === THEME_DARK
          ? ConfigurationConstant.ColorMode.COLOR_MODE_DARK
          : ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT);
      if (!hasAppliedColorMode || targetMode !== lastAppliedColorMode) {
        applyingColorMode = true;
        try {
          ctx.getApplicationContext().setColorMode(targetMode);
          hasAppliedColorMode = true;
          lastAppliedColorMode = targetMode;
        } finally {
          applyingColorMode = false;
        }
      }
      if (mode === THEME_AUTO && ctx.config !== undefined && ctx.config.colorMode !== undefined) {
        if (ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK ||
          ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_LIGHT) {
          effectiveSysDark = ctx.config.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
          AppStorage.setOrCreate('sysDark', effectiveSysDark);
        }
      }
    }
  } catch (e) {
    applyingColorMode = false;
    console.info('DSH_THEME colorMode skipped: ' + JSON.stringify(e));
  }

  const prevDark: boolean | undefined = AppStorage.get<boolean>('themeDark');
  const dark: boolean = resolveDark(mode, effectiveSysDark);
  if (hasAppliedTheme && mode === lastAppliedMode && dark === lastAppliedDark && prevDark === dark) {
    return;
  }
  hasAppliedTheme = true;
  lastAppliedMode = mode;
  lastAppliedDark = dark;

  Tokens.applyDark(dark);
  Mat.invalidate();
  SafeArea.syncSystemBar(dark, Tokens.bg);
  AppStorage.setOrCreate('themeBg', Tokens.bg);
  AppStorage.setOrCreate('themeDark', dark);
  try {
    const win: window.Window | null = AppCtx.windowOrNull();
    if (win !== null) {
      win.setWindowBackgroundColor(Tokens.bg);
    }
  } catch (_e) {
  }
  if (prevDark !== undefined && prevDark !== dark) {
    const rev: number = AppStorage.get<number>('themeRev') ?? 0;
    AppStorage.setOrCreate('themeRev', rev + 1);
  }
  console.info('DSH_THEME mode=' + mode + ' systemDark=' + effectiveSysDark + ' dark=' + dark);
}
