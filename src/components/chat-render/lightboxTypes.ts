export type LightboxItem =
  | {
      readonly kind: 'image'
      readonly src: string
      readonly title: string
      readonly attachmentId: string
    }
  | {
      readonly kind: 'svg'
      readonly svgMarkup: string
      readonly title: string
    }

export interface LightboxState {
  readonly items: readonly LightboxItem[]
  readonly initialIndex: number
}
