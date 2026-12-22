import { defaultNativeBridge, type NativeBridge } from '@/platform/native/tauriInvoke'

export const exampleCommand = async (payload: string, bridge: NativeBridge = defaultNativeBridge): Promise<string> => {
  return await bridge.invoke<string>('example_command', { payload })
}
