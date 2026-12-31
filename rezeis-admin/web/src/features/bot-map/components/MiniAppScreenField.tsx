/**
 * The page a «Mini App» button opens, picked from the cabinet's own pages.
 *
 * Every Mini App button in the panel — a notification's, a main-menu button's,
 * a screen's — used to be a text box, and the box asked for a guess: the
 * main-menu form for «Полный https:// URL Mini App», the map for a path, with a
 * list of pages beside it that offered «Покупка подписки» at `/subscribe`, a
 * page the cabinet does not have. A tester set «Пригласить» to open the
 * referral program through such a box and the Mini App opened on its home
 * screen — which is where any path the cabinet has no page for lands.
 *
 * The list is the server's catalog (`miniAppScreens` on `GET /admin/bot-map`),
 * pinned to the cabinet's routes. «Свой путь…» stays for a page with
 * parameters (`/promo?code=…`) or one not listed, and a saved value that is not
 * on the list opens in that box exactly as it was typed, so nothing an operator
 * saved before is rewritten by opening the form.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { botScreens60 } from './fullstack-links'
import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { adminQueryKeys } from '@/lib/admin-query-keys'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { BOT_MAP_QUERY_KEY, fetchBotMap } from '../bot-map-api'

const CUSTOM_SCREEN = '__custom__'

interface MiniAppScreenFieldProps {
  readonly value: string
  readonly onChange: (target: string) => void
  /** The id of the label naming this field. */
  readonly labelId: string
  /** What the free-text box suggests: a path, or for buttons that take one, an address too. */
  readonly placeholder: string
  /** Id for the free-text box, so a `<label htmlFor>` can point at it. */
  readonly inputId?: string
  /**
   * For a form that saves the field by itself rather than with a button
   * («Схема»'s screen buttons): called with a page picked from the list, and
   * with what is typed under «Свой путь…» when the box loses focus or Enter is
   * pressed — never on each keystroke, so half a path is never saved.
   */
  readonly onCommit?: (target: string) => void
  /**
   * The id of the note that says why what is typed cannot be saved, while one
   * shows: the box is marked invalid and read with it.
   */
  readonly describedBy?: string
}

export function MiniAppScreenField({
  value,
  onChange,
  labelId,
  placeholder,
  inputId,
  onCommit,
  describedBy,
}: MiniAppScreenFieldProps) {
  const { t, i18n } = useTranslation()
  // The screens hosting a Mini App button already hold this query on the
  // map and in the constructor; «Кнопки бота» fetches it once. The list is
  // the server's catalog and does not go stale while a form is open.
  const { data: botMap } = useQuery({
    queryKey: BOT_MAP_QUERY_KEY,
    queryFn: fetchBotMap,
    staleTime: Number.POSITIVE_INFINITY,
  })
  const allowed = usePermissionStore(s => s.loaded && s.role === 'DEV' && !s.mustChangePassword && s.extensionsPreview)
  const links = useQuery({
    enabled: !!(allowed && botMap?.miniAppScreens?.length), retry: false, staleTime: 15000, gcTime: 0,
    queryKey: [...adminQueryKeys.extensions.all, 'fullstack-bot-links'],
    queryFn: async ({signal}) => botScreens60((await api.get('/admin/extensions/fullstack-bot-links', { signal })).data),
  })
  const screens = [...(botMap?.miniAppScreens ?? []), ...(allowed && !links.isError ? links.data ?? [] : [])]
  const [customChosen, setCustomChosen] = useState(false)
  const [appTarget,route,extra] = value.split('&route=')
  const linked = allowed && !links.isError && extra === undefined &&
    (route === undefined || (/^\/[A-Za-z0-9_/-]{0,95}$/.test(route) && !route.includes('//')))
    ? links.data?.find(screen=>screen.catalog && screen.route === appTarget) : undefined
  const listed = linked ?? screens.find((screen) => screen.route === value)
  const typing = customChosen || (value.length > 0 && listed === undefined)
  const english = i18n.language.startsWith('en')

  const pathInput = (
    <Input
      id={inputId}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onCommit === undefined ? undefined : (e) => onCommit(e.target.value)}
      onKeyDown={
        onCommit === undefined
          ? undefined
          : (e) => {
              if (e.key === 'Enter') onCommit(e.currentTarget.value)
            }
      }
      placeholder={placeholder}
      aria-labelledby={labelId}
      aria-invalid={describedBy !== undefined ? true : undefined}
      aria-describedby={describedBy}
      maxLength={2_000}
      className="font-mono text-xs"
    />
  )

  // No list — a payload cached by a tab left open across the upgrade — is the
  // old text box, not an empty picker.
  if (screens.length === 0) return pathInput

  return (
    <div className="space-y-1.5">
      <Select
        value={typing ? CUSTOM_SCREEN : (listed?.route ?? '')}
        onValueChange={(next) => {
          if (next === CUSTOM_SCREEN) {
            setCustomChosen(true)
            return
          }
          setCustomChosen(false)
          onChange(next)
          onCommit?.(next)
        }}
      >
        <SelectTrigger className="h-8 text-xs" aria-labelledby={labelId}>
          <SelectValue placeholder={t('botConfigPage.buttons.fields.actionTarget.miniAppChoose')} />
        </SelectTrigger>
        <SelectContent>
          {screens.map((screen) => (
            <SelectItem key={screen.route} value={screen.route} className="text-xs">
              {english ? screen.nameEn : screen.nameRu}
              <span className="ml-1.5 font-mono text-muted-foreground">{screen.route}</span>
            </SelectItem>
          ))}
          <SelectItem value={CUSTOM_SCREEN} className="text-xs">
            {t('botConfigPage.buttons.fields.actionTarget.miniAppCustom')}
          </SelectItem>
        </SelectContent>
      </Select>
      {typing && pathInput}
      {!typing && linked && <label className="grid gap-1 text-xs text-muted-foreground">
        {t('botConfigPage.buttons.fields.actionTarget.catalogRoute',{
          defaultValue:english?'App path after user approval (optional)':'Путь после согласия пользователя (необязательно)',
        })}
        <Input className="font-mono text-xs" placeholder="/help/ios" value={route ?? ''} maxLength={96}
          onChange={event=>{
            const next=event.target.value
            if (next && (!/^\/[A-Za-z0-9_/-]{0,95}$/.test(next) || next.includes('//'))) return
            onChange(next ? linked.route+'&route='+next : linked.route)
          }}
          onBlur={onCommit === undefined ? undefined : () => onCommit(value)} />
      </label>}
    </div>
  )
}
