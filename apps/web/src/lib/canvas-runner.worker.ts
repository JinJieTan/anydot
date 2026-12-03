import variant from '@jitl/quickjs-singlefile-browser-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

self.onmessage = async ({ data }: MessageEvent<string>) => {
  try {
    const engine = await newQuickJSWASMModuleFromVariant(variant)
    const vm = engine.newContext()
    try {
      vm.runtime.setMemoryLimit(16 * 1024 * 1024)
      vm.runtime.setMaxStackSize(512 * 1024)
      const deadline = Date.now() + 2000
      vm.runtime.setInterruptHandler(() => Date.now() >= deadline)
      const source = `let output = ''; const format = v => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v); const console = {log(...args){output = (output + args.map(format).join(' ') + '\\n').slice(0, 16000)}}; const result = eval(${JSON.stringify(data)}); (output + (result === undefined ? '' : format(result))).slice(0,16000)`
      const result = vm.evalCode(source)
      if (result.error) {
        const message = vm.getProp(result.error, 'message')
        try {
          throw new Error(vm.getString(message))
        } finally {
          message.dispose()
          result.error.dispose()
        }
      }
      try {
        self.postMessage(vm.getString(result.value) || '运行完成，无输出')
      } finally {
        result.value.dispose()
      }
    } finally {
      vm.dispose()
    }
  } catch (error) {
    self.postMessage(`运行失败：${error instanceof Error ? error.message : String(error)}`)
  }
}
