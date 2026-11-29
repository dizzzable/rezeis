// `js-yaml` 4 ships no types and `@types/js-yaml` is not installed, so the two
// functions the panel calls are declared here, as narrowly as they are used
// (`subscription-parts/utils/merge-clash-configs.util.ts`). `load` is the safe
// loader in 4.x: the default schema builds plain data and no JavaScript types.
declare module 'js-yaml' {
  export function load(input: string): unknown;
  export function dump(value: unknown, options?: { readonly lineWidth?: number; readonly noRefs?: boolean }): string;
}
