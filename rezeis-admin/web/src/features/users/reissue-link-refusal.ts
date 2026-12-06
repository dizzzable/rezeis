import type { TFunction } from 'i18next'

/**
 * Short, translated answers for what `POST /admin/users/subscriptions/:id/reissue-link`
 * really refuses with: the stale-link 409 (`SUBSCRIPTION_REGENERATE_STALE_PANEL_LINK`,
 * nothing was rotated), 404 (no such subscription, or one without a Remnawave
 * profile) and 502/503 (the panel is unreachable, not configured, or answered
 * without the new link). The server's own sentences are long English diagnostics;
 * anything else falls back to the generic message in the panel's language.
 */
export function reissueLinkRefusalMessage(error: unknown, t: TFunction): string {
  const response = (error as { response?: { status?: unknown; data?: unknown } } | null)?.response
  const data = typeof response?.data === 'object' && response.data !== null ? (response.data as { code?: unknown }) : {}
  const status = response?.status

  if (data.code === 'SUBSCRIPTION_REGENERATE_STALE_PANEL_LINK') {
    return t('userDetailPanel.reissueLink.refusals.stale', {
      defaultValue:
        'Ссылка не перевыпущена: связь подписки с профилем Remnawave устарела. Старая ссылка работает. Сначала привяжите профиль («Подписки» → «Инструменты» → «Подписки без привязки к Remnawave»).',
    })
  }
  if (status === 404) {
    return t('userDetailPanel.reissueLink.refusals.notFound', {
      defaultValue: 'Подписка не найдена или у неё нет профиля Remnawave',
    })
  }
  if (status === 502 || status === 503) {
    return t('userDetailPanel.reissueLink.refusals.unavailable', {
      defaultValue: 'Remnawave недоступен или не вернул новую ссылку. Старая ссылка не менялась — повторите позже',
    })
  }
  return t('userDetailPanel.reissueLink.failed', { defaultValue: 'Не удалось перевыпустить ссылку' })
}
