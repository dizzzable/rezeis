/// <reference path="./sdk70.d.ts" />
// Only for SDK 7.0 packages with kind=game and a checked WASM module.
interface ExtensionSDK70 {
  move(index: number, values?: readonly number[]): void
}
