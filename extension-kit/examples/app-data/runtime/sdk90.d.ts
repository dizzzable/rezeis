// RZX-generated route types, body SHA-256 9f713c9cb71edc502fe71fc5a3dd488d2d041ac51aa9d4c38a2daad58844e8e0
// Contract SHA-256 b18263ee71cde5cd7b6b0d10c0fd63182d799d47d085a0e30845b2d626e026ab
// Regenerate from the project directory with rzx types <project>.
interface SdkTable_marks {
  id: string
  "points": number | null
}
interface SdkTable_meta {
  id: string
  "recent": string | null
}
interface SdkRouteMap {
  "read": { args: readonly [arg0_id: string]; rows: [[{ revision: string }], SdkTable_marks[], [{ value: number }], [{ value: string | null }], [{ value: string | null }]] }
  "record": { args: readonly [arg0_id: string, arg1_id: string, arg2_points: number]; rows: [[{ revision: string }], SdkTable_marks[], SdkTable_meta[], [{ revision: string }]] }
  "lookup": { args: readonly [arg0_topic: string]; rows: [[{ "status": string; "message": string }]] }
}
type SdkReadRoute = "read"
type SdkArgs<R extends keyof SdkRouteMap> = {
  [K in R]: (args: SdkRouteMap[K]['args']) => void
}[R] extends (args: infer A) => void ? A : never
declare const client: Pick<ExtensionSDK90, 'api'|'watch'> & {
  readonly routes: { [K in keyof SdkRouteMap]: (...args: SdkRouteMap[K]['args']) => Promise<{rows: SdkRouteMap[K]['rows']}> }
}
// Authoring only. The runtime injects sdk into the isolated worker.
// The app receives only this projection, never internal API DTOs.
interface Player90 {
  readonly state: readonly [number, number, number]
  readonly remaining: number
  /** Moves are blocked if the action is busy or no move attempts remain. */
  readonly locked: boolean
  /** A host action is in progress. Writes still require a fresh user gesture. */
  readonly busy: boolean
  readonly mediaEnabled: boolean
  readonly locale: "ru" | "en"
  readonly theme: Readonly<Record<"accent" | "surface" | "text" | "muted" | "accentText", string>>
  readonly reducedMotion: boolean
  readonly inventoryValues: readonly number[]
  readonly room: { readonly id: number, readonly version: number, readonly values: readonly number[] } | null
  readonly serverNow: number
  readonly lastMoveAt: number | null
}
interface Events90 {
  state: Player90
  click: string
  pointer: { x: number, y: number, type: "down" | "move" | "up" | "cancel" }
  key: { key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Enter" | " ", down: boolean }
}
type Scalar90 = string | number | boolean
interface Response90 {
  rows: Record<string, Scalar90 | null>[][]
}
type Attribute90 = 'class' | 'id' | 'disabled' | 'hidden'
interface Click90 {
  readonly type: 'click'
  readonly button: 0
  readonly target: Element90
  readonly currentTarget: Element90
  readonly bubbles: true
  readonly defaultPrevented?: boolean
  readonly cancelBubble?: boolean
  composedPath(): Element90[]
  preventDefault(): void
  stopPropagation(): void
}
type ClickHandler90 = (this: Element90, event: Click90) => void
interface ClickTarget90 {
  addEventListener(name:'click', fn:ClickHandler90, options?:boolean | {capture?:boolean}): void
  removeEventListener(name:'click', fn:ClickHandler90): void
}
interface Selectors90 {
  /** A single tag, .class or #id. No compound selectors. */
  querySelector(selector:string): Element90 | null
  querySelectorAll(selector:string): Element90[]
}
interface Element90 extends Selectors90, ClickTarget90 {
  readonly tagName: string
  readonly localName: string
  readonly nodeType: 1 | 3 | 8 | 11
  readonly nodeName: string
  readonly ownerDocument: Document90
  readonly childNodes: readonly Element90[]
  readonly children: readonly Element90[]
  readonly firstChild: Element90 | null
  readonly lastChild: Element90 | null
  readonly parentElement: Element90 | null
  readonly parentNode: Element90 | null
  readonly nextSibling: Element90 | null
  id: string
  className: string
  readonly classList: {
    add(...names:string[]):void
    remove(...names:string[]):void
    contains(name:string):boolean
    toggle(name:string, show?:boolean):boolean
  }
  textContent: string
  nodeValue: string | null
  data: string
  disabled: boolean
  hidden: boolean
  onclick: ClickHandler90 | null
  setAttribute(name:Attribute90, value:string): void
  getAttribute(name:Attribute90): string | null
  hasAttribute(name:Attribute90): boolean
  removeAttribute(name:Attribute90): void
  append(...items:(Element90|string)[]): void
  appendChild(item:Element90): Element90
  insertBefore(item:Element90, reference:Element90|null): Element90
  before(item:Element90): void
  after(item:Element90): void
  contains(item:Element90): boolean
  cloneNode(deep?:boolean): Element90
  remove():void
  removeChild(item:Element90): Element90
  replaceChildren(...items:(Element90|string)[]):void
}
type Tag90 = 'div'|'span'|'p'|'strong'|'h1'|'h2'|'h3'|'small'|'em'|'button'|'main'|'header'|'footer'|
  'article'|'section'|'nav'|'aside'|'ul'|'ol'|'li'|'figure'|'figcaption'|'b'|'i'|'code'|'pre'|'blockquote'|'time'|'h4'|'h5'|'h6'
interface Document90 extends Selectors90, ClickTarget90 {
  readonly body: Element90
  readonly documentElement: Element90
  createElement(tag:Tag90): Element90
  createTextNode(value:string): Element90
  createComment(value:string): Element90
  createDocumentFragment(): Element90
  importNode(item:Element90, deep?:boolean): Element90
  getElementById(id:string): Element90 | null
}
interface ExtensionSDK90 {
  /** Supplied only in dom and hybrid modes. */
  readonly document: Document90
  api<R extends keyof SdkRouteMap>(route: R,
    ...params: SdkRouteMap[R]['args'] extends readonly [] ? [args?: readonly []] : [args: SdkArgs<R>]
  ): Promise<{rows: SdkRouteMap[R]['rows']}>
  watch<R extends SdkReadRoute>(route: R, args: SdkArgs<R>,
    fn: (result: {rows: SdkRouteMap[R]['rows']} | null) => void, intervalMs?: number): () => void
  readonly router: {
    readonly path: string
    push(path: string): void
    replace(path: string): void
    back(): void
    subscribe(fn: (path:string) => void): () => void
  }
  media(id: string, kind: 'image/png'|'image/jpeg'|'image/webp'|'video/mp4'|'video/webm'|
    'audio/mpeg'|'audio/ogg'|'font/woff2'|'path', base64OrSvgPath: string, caption?: string): void
  /** On older WebKit only the portable 2D command subset is available. */
  readonly canvas: null
  readonly surface: "none"
  on<K extends keyof Events90>(event: K, handler: (value: Events90[K]) => void): void
  frame(handler: (elapsedMs: number) => void): void
  text(id: string, value: string): void
  visible(id: string, shown: boolean): void
  sound(hz: number, ms: number): void
}
declare const sdk: ExtensionSDK90
