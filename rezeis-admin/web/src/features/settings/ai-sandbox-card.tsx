import { useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FlaskConical, Loader2, RotateCcw, Search, Send } from 'lucide-react'

import { api } from '@/lib/api'
import { holdsPermission, usePermissionStore } from '@/features/rbac/use-permission-store'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

/**
 * «Песочница» — the operator asks the assistant a question and sees the answer
 * and the knowledge chunks it was given, without opening a customer's ticket.
 *
 * It drives `AiChatController` (`/ai-chat/*`, `settings:edit`): the panel's own
 * AI chat with the same key, model and persona as the ticket assistant, and
 * the instructions and FAQ picked for the question by the knowledge search.
 * It is not the ticket assistant itself — that one also reads the client's
 * account and is given every active instruction — and the card says so.
 *
 * «Найти в знаниях» runs only the search (`POST ai-chat/search`): free, and
 * the quickest way to see whether an instruction is found at all.
 *
 * Threads live in the API process's memory (`AiChatService`), so a restart
 * forgets them; a message into a forgotten thread answers 404 and the card
 * starts a new one and sends again.
 */

export interface KnowledgeHit {
  readonly source: 'instruction' | 'faq'
  readonly documentId: string
  readonly title: string
  readonly heading: string | null
  readonly text: string
  readonly score: number
}

interface AiChatReply {
  readonly reply: string
  readonly conversationId: string
  readonly knowledge?: readonly KnowledgeHit[]
}

interface KnowledgeSearchResult {
  readonly result: string
  readonly chunks?: readonly KnowledgeHit[]
}

interface SandboxTurn {
  readonly id: number
  readonly kind: 'question' | 'answer' | 'search'
  readonly text: string
  readonly knowledge: readonly KnowledgeHit[]
}

export interface AiSandboxCardProps {
  /** The SAVED settings (masked key), not the unsaved form: that is what the server answers with. */
  readonly settings: { readonly enabled: boolean; readonly apiKey: string } | undefined
}

/** The HTTP status an axios-style error carries, if any. */
function responseStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('response' in error)) return null
  const response = (error as { response?: { status?: unknown } }).response
  return typeof response?.status === 'number' ? response.status : null
}

const QUESTION_MAX = 4096

export function AiSandboxCard({ settings }: AiSandboxCardProps) {
  const { t } = useTranslation()
  const role = usePermissionStore((state) => state.role)
  const granted = usePermissionStore((state) => state.granted)
  const allowed = holdsPermission({ role, granted }, 'settings', 'edit')

  const [question, setQuestion] = useState('')
  const [conversationId, setConversationId] = useState<string | null>(null)
  const [turns, setTurns] = useState<SandboxTurn[]>([])
  const lastId = useRef(0)

  const assistantOff = settings !== undefined && !settings.enabled
  const keyMissing = settings !== undefined && settings.apiKey.trim().length === 0

  function append(kind: SandboxTurn['kind'], text: string, knowledge: readonly KnowledgeHit[]) {
    lastId.current += 1
    const id = lastId.current
    setTurns((list) => [...list, { id, kind, text, knowledge }])
  }

  const askMutation = useMutation({
    mutationFn: async (message: string): Promise<AiChatReply> => {
      const send = async (id: string | null) =>
        (await api.post<AiChatReply>('/ai-chat/message', id === null ? { message } : { message, conversationId: id })).data
      try {
        return await send(conversationId)
      } catch (error) {
        // The thread was forgotten (restart, eviction): start a new one, once.
        if (conversationId !== null && responseStatus(error) === 404) {
          setConversationId(null)
          toast.info(t('aiSupport.sandboxThreadLost', { defaultValue: 'Прежний диалог забыт сервером — начат новый.' }))
          return send(null)
        }
        throw error
      }
    },
    onMutate: (message) => append('question', message, []),
    onSuccess: (data) => {
      // `none` is what the server answers when the assistant is off: no thread was opened.
      setConversationId(data.conversationId === 'none' ? null : data.conversationId)
      append('answer', data.reply, data.knowledge ?? [])
    },
    onError: () => toast.error(t('aiSupport.sandboxError', { defaultValue: 'Не удалось получить ответ ассистента' })),
  })

  const searchMutation = useMutation({
    mutationFn: async (query: string) =>
      (await api.post<KnowledgeSearchResult>('/ai-chat/search', { query: query.slice(0, 512) })).data,
    onSuccess: (data, query) => {
      append('question', query, [])
      append('search', (data.chunks ?? []).length > 0 ? '' : data.result, data.chunks ?? [])
    },
    onError: () => toast.error(t('aiSupport.sandboxSearchError', { defaultValue: 'Не удалось выполнить поиск' })),
  })

  const busy = askMutation.isPending || searchMutation.isPending
  const trimmed = question.trim()

  function handleAsk(event?: FormEvent) {
    event?.preventDefault()
    if (trimmed.length === 0 || busy) return
    askMutation.mutate(trimmed)
    setQuestion('')
  }

  function handleSearch() {
    if (trimmed.length === 0 || busy) return
    searchMutation.mutate(trimmed)
  }

  function handleReset() {
    setConversationId(null)
    setTurns([])
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FlaskConical className="h-5 w-5" />
          {t('aiSupport.sandboxTitle', { defaultValue: 'Песочница' })}
        </CardTitle>
        <CardDescription>
          {t('aiSupport.sandboxDesc', {
            defaultValue:
              'Задайте вопрос как клиент и посмотрите ответ и фрагменты инструкций и FAQ, которые ассистент получил. Те же ключ, модель и роль, что у ассистента в тикетах; но в тикете он ещё видит данные клиента и получает все включённые инструкции. Каждый вопрос тратит токены вашего ключа.',
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!allowed ? (
          <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
            {t('aiSupport.sandboxNoPermission', {
              defaultValue: 'Песочница доступна администраторам с правом изменять настройки.',
            })}
          </p>
        ) : (
          <>
            {(assistantOff || keyMissing) && (
              <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                {keyMissing
                  ? t('aiSupport.sandboxNoKey', {
                      defaultValue:
                        'API-ключ не сохранён — модель не ответит. «Найти в знаниях» работает и без ключа.',
                    })
                  : t('aiSupport.sandboxOff', {
                      defaultValue:
                        'Ассистент выключен — модель не ответит. Видно только, какие фрагменты знаний он бы получил; «Найти в знаниях» работает.',
                    })}
              </p>
            )}

            {turns.length > 0 && (
              <ol className="space-y-3" aria-label={t('aiSupport.sandboxLog', { defaultValue: 'Диалог в песочнице' })}>
                {turns.map((turn) => (
                  <li
                    key={turn.id}
                    className={turn.kind === 'question' ? 'ml-8 rounded-lg bg-muted p-3 text-sm' : 'mr-8 rounded-lg border p-3 text-sm'}
                  >
                    {turn.text.length > 0 && <p className="whitespace-pre-wrap">{turn.text}</p>}
                    {turn.kind !== 'question' && <KnowledgeList hits={turn.knowledge} />}
                  </li>
                ))}
              </ol>
            )}

            <form className="space-y-2" onSubmit={handleAsk}>
              <Textarea
                aria-label={t('aiSupport.sandboxQuestion', { defaultValue: 'Вопрос ассистенту' })}
                placeholder={t('aiSupport.sandboxPlaceholder', { defaultValue: 'Например: не подключается на iPhone, что делать?' })}
                value={question}
                maxLength={QUESTION_MAX}
                onChange={(event) => setQuestion(event.target.value)}
                className="min-h-[80px]"
              />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={trimmed.length === 0 || busy}>
                  {askMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {t('aiSupport.sandboxAsk', { defaultValue: 'Спросить' })}
                </Button>
                <Button type="button" variant="outline" onClick={handleSearch} disabled={trimmed.length === 0 || busy}>
                  {searchMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  {t('aiSupport.sandboxSearch', { defaultValue: 'Найти в знаниях' })}
                </Button>
                <Button type="button" variant="ghost" onClick={handleReset} disabled={busy || turns.length === 0}>
                  <RotateCcw className="h-4 w-4" />
                  {t('aiSupport.sandboxReset', { defaultValue: 'Новый диалог' })}
                </Button>
              </div>
            </form>
          </>
        )}
      </CardContent>
    </Card>
  )
}

/** The chunks an answer or a search used, each expandable to its text. */
function KnowledgeList({ hits }: { readonly hits: readonly KnowledgeHit[] }) {
  const { t } = useTranslation()
  if (hits.length === 0) {
    return (
      <p className="mt-2 text-xs text-muted-foreground">
        {t('aiSupport.sandboxNoKnowledge', { defaultValue: 'Фрагменты знаний не подобраны: в инструкциях и FAQ нет слов из вопроса.' })}
      </p>
    )
  }
  return (
    <div className="mt-2 space-y-1">
      <p className="text-xs font-medium text-muted-foreground">
        {t('aiSupport.sandboxKnowledgeUsed', { defaultValue: 'Использованные фрагменты знаний:' })}
      </p>
      <ul className="space-y-1">
        {hits.map((hit, index) => (
          <li key={`${hit.source}-${hit.documentId}-${index}`} className="text-xs">
            <details>
              <summary className="cursor-pointer">
                <span className="mr-2 rounded bg-muted px-1.5 py-0.5">
                  {hit.source === 'faq'
                    ? t('aiSupport.sandboxSourceFaq', { defaultValue: 'FAQ' })
                    : t('aiSupport.sandboxSourceInstruction', { defaultValue: 'Инструкция' })}
                </span>
                {hit.heading === null ? hit.title : `${hit.title} › ${hit.heading}`}
                <span className="ml-2 text-muted-foreground">{hit.score.toFixed(2)}</span>
              </summary>
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{hit.text}</p>
            </details>
          </li>
        ))}
      </ul>
    </div>
  )
}
