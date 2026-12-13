/** 需要加载移动端构建配置的平台（包含 web，因为 web 模式复用移动布局） */
const MOBILE_UI_PLATFORMS = new Set(['android', 'ios', 'web'])

/** 标准化平台标识，确保比较逻辑一致 */
const normalizePlatform = (platform?: string) => {
  return platform?.trim().toLowerCase()
}

/** 判断该平台是否按移动布局平台构建 */
export const isMobileUIPlatform = (platform?: string) => {
  return MOBILE_UI_PLATFORMS.has(normalizePlatform(platform) ?? '')
}

/** 根据平台返回自动导入插件需要扫描的组件目录 */
export const getComponentsDirs = (_platform?: string) => {
  return ['src/v2/components']
}

/** 按平台选择对应的组件类型声明文件路径 */
export const getComponentsDtsPath = (platform?: string) => {
  return isMobileUIPlatform(platform) ? 'src/typings/components.mobile.d.ts' : 'src/typings/components.pc.d.ts'
}
