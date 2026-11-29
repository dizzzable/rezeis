import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { keepPreviousData, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MessageSquare,
  Send,
  X,
  RotateCcw,
  Loader2,
  LifeBuoy,
  Paperclip,
  FileX,
  FileText,
  UserX,
  ShieldAlert,
  Download,
  Settings,
  Plus,
  Users,
  Bot,
} from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { UserPickerDialog } from './user-picker-dialog';
import { ClientCardPanel } from './client-card-panel';
import { formatBytes, formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { usePermissionStore } from '@/features/rbac';
import { useMediaViewer } from '@/components/media/use-media-viewer';
import { useAttachmentBlobs } from '@/components/media/use-attachment-blobs';
import { LinkifiedText } from '@/components/text/linkified-text';
import {
  collectViewableAttachments,
  indexOfAttachment,
  type ViewableAttachment,
} from '@/components/media/kit/support-attachments';

interface TicketAttachment {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /**
   * Set once the files were reclaimed. The row survives on purpose — a chip
   * that simply vanished from a thread reads as a bug, and what was sent, by
   * whom and when is worth keeping. A purged attachment never streams.
   */
  purgedAt?: string | null;
}

interface TicketMessage {
  id: string;
  authorType: string;
  authorId: string | null;
  content: string;
  createdAt: string;
  metadata?: unknown;
  attachments?: TicketAttachment[];
}

interface TicketDocRequest {
  id: string;
  kind: string;
  label: string;
  status: string;
  fulfilledMessageId: string | null;
  createdAt: string;
}

interface Ticket {
  id: string;
  userTelegramId: string | null;
  subject: string;
  status: string;
  channel: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  user?: {
    id?: string;
    username: string | null;
    name: string;
    telegramId: string | null;
    login?: string | null;
    email?: string | null;
    /**
     * Context, not identity — the facts that change the FIRST reply and which
     * an operator otherwise had to look up elsewhere or ask the customer for.
     */
    isBlocked?: boolean;
    /**
     * The sharpest of them. "It does not work" from somebody who has never had
     * a byte of traffic is a setup problem; the same sentence from somebody who
     * was online yesterday is not, and they deserve opposite first answers.
     */
    hasEverConnected?: boolean;
    surface?: string | null;
    formFactor?: string | null;
    os?: string | null;
    lastSeenAt?: string | null;
    subscription?: {
      status: string;
      expiresAt: string | null;
      isTrial: boolean;
    } | null;
  } | null;
  guest?: {
    id: string
    email: string | null
    displayName: string | null
    /**
     * Why this conversation looks like it came from a blocked account. Null for
     * the overwhelming majority — the mark means something only because most
     * visitors do not carry it.
     */
    flaggedReason?: string | null
    /**
     * Whether there is a device to silence. Deliberately not the fingerprint
     * itself: the value identifies a machine, the endpoint reads it server-side
     * from the ticket, and shipping it here would put a device identifier in
     * every admin's console and page history for nothing.
     */
    hasDeviceSignal?: boolean
  } | null;
  messages: TicketMessage[];
  docRequests?: TicketDocRequest[];
  /**
   * The AI assistant on this thread (panel 0.9.7.76+): whether it still
   * answers, and when and why it handed the thread to the operators.
   */
  ai?: {
    active: boolean;
    handedOffAt: string | null;
    handoffReason: string | null;
  };
}

const DOC_KINDS = ['PAYMENT_PROOF', 'DOCUMENT', 'LOGIN', 'OTHER'] as const;

/**
 * A reply the AI assistant wrote: ADMIN with `{ "ai": true }` in `metadata`.
 * The client sees it as an ordinary support reply; the operator is told.
 */
function isAiReply(message: Pick<TicketMessage, 'authorType' | 'metadata'>): boolean {
  const metadata = message.metadata;
  return (
    message.authorType === 'admin' &&
    typeof metadata === 'object' &&
    metadata !== null &&
    (metadata as Record<string, unknown>)['ai'] === true
  );
}

/**
 * The hand-over reason in words: the panel's own codes translated, the
 * assistant's own sentence as written (i18next answers a missing key with the
 * key itself).
 */
function handoffReasonText(reason: string | null, t: (key: string) => string): string {
  if (reason === null || reason.trim().length === 0) return '';
  const key = `supportTicketsPage.detail.ai.reasons.${reason}`;
  const words = t(key);
  return words === key ? reason : words;
}

function statusBadge(status: string, t: (key: string) => string) {
  if (status === 'open') return <Badge variant="warning">{t('supportTicketsPage.statuses.open')}</Badge>;
  if (status === 'closed') return <Badge variant="secondary">{t('supportTicketsPage.statuses.closed')}</Badge>;
  return <Badge variant="success">{t('supportTicketsPage.statuses.waitingReply')}</Badge>;
}

/** A guest ticket has no account; show an anonymous marker, never a @username. */
function isGuest(ticket: Pick<Ticket, 'channel'>): boolean {
  return ticket.channel === 'guest';
}

export default function SupportTicketsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState('open');
  const [channelFilter, setChannelFilter] = useState('all');
  const [selectedTicket, setSelectedTicket] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');
  const [configOpen, setConfigOpen] = useState(false);
  const [openTicketOpen, setOpenTicketOpen] = useState(false);
  const [newUserRef, setNewUserRef] = useState('');
  /** Who the picker chose, shown beside the field so the id is not the only clue. */
  const [newUserLabel, setNewUserLabel] = useState('');
  const [userPickerOpen, setUserPickerOpen] = useState(false);
  const [newSubject, setNewSubject] = useState('');
  const [newMessage, setNewMessage] = useState('');
  const hasPermission = usePermissionStore((s) => s.hasPermission);
  const canOpenTicket = hasPermission('support_tickets', 'create');

  // Deep-link: a push notification opens `/support-tickets?ticket=<id>` — show
  // all statuses so the target is found, and auto-select it.
  useEffect(() => {
    const ticketId = searchParams.get('ticket');
    if (ticketId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- sync deep-link query param into selection state
      setSelectedTicket(ticketId);
      setStatusFilter('all');
    }
  }, [searchParams]);

  const { data, isLoading } = useQuery({
    queryKey: ['support-tickets', statusFilter, channelFilter],
    queryFn: async () => {
      const params: Record<string, string> = { limit: '100' };
      if (statusFilter !== 'all') params.status = statusFilter;
      if (channelFilter !== 'all') params.channel = channelFilter;
      return (await api.get<{ items: Ticket[]; total: number }>('/admin/support-tickets', { params })).data;
    },
    placeholderData: keepPreviousData,
  });

  const { data: ticketDetail, isLoading: detailLoading } = useQuery({
    queryKey: ['support-ticket', selectedTicket],
    queryFn: async () => (await api.get<Ticket>(`/admin/support-tickets/${selectedTicket}`)).data,
    enabled: !!selectedTicket,
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['support-ticket', selectedTicket] });
    queryClient.invalidateQueries({ queryKey: ['support-tickets'] });
  };

  const replyMutation = useMutation({
    mutationFn: (content: string) => api.post(`/admin/support-tickets/${selectedTicket}/reply`, { content }),
    onSuccess: () => {
      setReplyText('');
      invalidate();
      toast.success(t('supportTicketsPage.toast.replySent'));
    },
    onError: () => toast.error(t('supportTicketsPage.toast.replyFailed')),
  });

  /**
   * Open a thread with a client. The server refuses an unknown or ambiguous
   * reference, and its message says which — so it is shown verbatim instead
   * of a generic failure toast the operator cannot act on.
   */
  const openTicketMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post<Ticket>('/admin/support-tickets', {
          userRef: newUserRef.trim(),
          subject: newSubject.trim(),
          message: newMessage.trim(),
        })
      ).data,
    onSuccess: (ticket) => {
      setOpenTicketOpen(false);
      setNewUserRef('');
      setNewUserLabel('');
      setNewSubject('');
      setNewMessage('');
      // Show the thread that was just created: it is born OPEN, which the
      // default filter already includes, but a deep-linked operator may be
      // looking at another bucket.
      setStatusFilter('all');
      setSelectedTicket(ticket.id);
      queryClient.invalidateQueries({ queryKey: ['support-tickets'] });
      toast.success(t('supportTicketsPage.toast.ticketOpened'));
    },
    onError: (err) =>
      toast.error(
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message ??
          t('supportTicketsPage.toast.ticketOpenFailed'),
      ),
  });

  const closeMutation = useMutation({
    mutationFn: () => api.post(`/admin/support-tickets/${selectedTicket}/close`),
    onSuccess: () => {
      invalidate();
      toast.success(t('supportTicketsPage.toast.closed'));
    },
  });

  const reopenMutation = useMutation({
    mutationFn: () => api.post(`/admin/support-tickets/${selectedTicket}/reopen`),
    onSuccess: () => {
      invalidate();
      toast.success(t('supportTicketsPage.toast.reopened'));
    },
  });

  /**
   * Stops this visitor's device opening further anonymous conversations.
   *
   * A device match only MARKS a conversation — guest support is where a ban is
   * appealed, and refusing on a match would make a wrong ban unappealable. This
   * is the refusal, and it costs an operator reading the conversation and
   * deciding. Hence a button, and hence the confirmation.
   */
  /**
   * Reclaim the disk for one ticket.
   *
   * `delete` rather than `resolve`: this destroys bytes a customer sent, and
   * that is a different decision from marking a conversation finished. The
   * thread keeps saying what was attached and when — only the files go.
   */
  const purgeAttachmentsMutation = useMutation({
    mutationFn: async () =>
      (
        await api.post<{ purged: number; freedBytes: number }>(
          `/admin/support-tickets/${selectedTicket}/attachments/purge`,
        )
      ).data,
    onSuccess: (result) => {
      invalidate();
      toast.success(
        t('supportTicketsPage.toast.attachmentsPurged', {
          count: result.purged,
          size: formatBytes(result.freedBytes),
        }),
      );
    },
    onError: () => toast.error(t('supportTicketsPage.toast.attachmentsPurgeFailed')),
  });

  /**
   * The AI assistant on the open ticket, switched by the operator. The server
   * refuses to switch on a silence (assistant off, closed or guest thread); the
   * button is not offered on the last two, so a refused «Вернуть ИИ» is the
   * assistant being off — said in the operator's language, not the server's.
   */
  const aiMutation = useMutation({
    mutationFn: (active: boolean) => api.post(`/admin/support-tickets/${selectedTicket}/ai`, { active }),
    onSuccess: (_res, active) => {
      invalidate();
      toast.success(t(active ? 'supportTicketsPage.detail.ai.switchedOn' : 'supportTicketsPage.detail.ai.switchedOff'));
    },
    onError: (_err, active) =>
      toast.error(t(active ? 'supportTicketsPage.detail.ai.giveBackFailed' : 'supportTicketsPage.detail.ai.switchFailed')),
  });

  const silenceMutation = useMutation({
    mutationFn: () => api.post(`/admin/support-tickets/${selectedTicket}/silence-device`),
    onSuccess: () => {
      invalidate();
      toast.success(t('supportTicketsPage.toast.deviceSilenced'));
    },
    onError: () => toast.error(t('supportTicketsPage.toast.deviceSilenceFailed')),
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <LifeBuoy className="h-6 w-6" />
            {t('supportTicketsPage.title')}
          </h1>
          <p className="text-muted-foreground">{t('supportTicketsPage.subtitle')}</p>
        </div>
        <div className="flex gap-2">
          {canOpenTicket && (
            <Button
              onClick={() => setOpenTicketOpen(true)}
              className="gap-1.5"
              aria-label={t('supportTicketsPage.openTicket.action')}
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">{t('supportTicketsPage.openTicket.action')}</span>
            </Button>
          )}
          <Button
            variant="outline"
            onClick={() => setConfigOpen(true)}
            className="gap-1.5"
            aria-label={t('supportTicketsPage.config.open')}
          >
            <Settings className="h-4 w-4" />
            <span className="hidden sm:inline">{t('supportTicketsPage.config.open')}</span>
          </Button>
          <Select value={channelFilter} onValueChange={setChannelFilter}>
            <SelectTrigger className="w-full sm:w-40" aria-label={t('supportTicketsPage.filters.channel')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('supportTicketsPage.filters.channelAll')}</SelectItem>
              <SelectItem value="cabinet">{t('supportTicketsPage.filters.cabinet')}</SelectItem>
              <SelectItem value="guest">{t('supportTicketsPage.filters.guest')}</SelectItem>
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-36" aria-label={t('supportTicketsPage.filters.status')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('supportTicketsPage.filters.all')}</SelectItem>
              <SelectItem value="open">{t('supportTicketsPage.filters.open')}</SelectItem>
              <SelectItem value="waiting_reply">{t('supportTicketsPage.filters.waiting')}</SelectItem>
              <SelectItem value="closed">{t('supportTicketsPage.filters.closed')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:min-h-[600px]">
        {/* Ticket list */}
        <div className="lg:col-span-4 space-y-2 overflow-y-auto lg:max-h-[700px]">
          {isLoading ? (
            Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)
          ) : !data || data.items.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-12 text-muted-foreground">
              <MessageSquare className="h-10 w-10 opacity-30" />
              <p>{t('supportTicketsPage.list.empty')}</p>
            </div>
          ) : (
            data.items.map((ticket) => (
              <button
                key={ticket.id}
                onClick={() => setSelectedTicket(ticket.id)}
                className={cn(
                  'w-full text-left rounded-lg border p-3 transition-colors',
                  selectedTicket === ticket.id ? 'border-primary bg-primary/5' : 'hover:bg-accent/50',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="font-medium text-sm truncate">{ticket.subject}</p>
                  <div className="flex shrink-0 items-center gap-1">
                    {ticket.ai?.active && (
                      <Badge
                        variant="outline"
                        className="gap-1 text-[10px]"
                        title={t('supportTicketsPage.list.aiBadgeHint')}
                      >
                        <Bot className="h-3 w-3" />
                        {t('supportTicketsPage.list.aiBadge')}
                      </Badge>
                    )}
                    {statusBadge(ticket.status, t)}
                  </div>
                </div>
                <div className="flex items-center gap-2 mt-1.5">
                  {isGuest(ticket) ? (
                    <Badge variant="outline" className="gap-1 text-[10px]">
                      <UserX className="h-3 w-3" />
                      {t('supportTicketsPage.list.guestBadge')}
                    </Badge>
                  ) : (
                    <span className="text-xs text-muted-foreground truncate">
                      {ticket.user?.name || (ticket.user?.username ? `@${ticket.user.username}` : '') || ticket.user?.login || ticket.userTelegramId}
                    </span>
                  )}
                  <span className="text-[10px] text-muted-foreground ml-auto">
                    {formatDateTime(ticket.updatedAt)}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Ticket detail */}
        <div className="lg:col-span-8">
          {!selectedTicket ? (
            <Card className="h-full flex items-center justify-center">
              <div className="text-center text-muted-foreground">
                <MessageSquare className="h-12 w-12 mx-auto opacity-20 mb-3" />
                <p>{t('supportTicketsPage.detail.selectPrompt')}</p>
              </div>
            </Card>
          ) : detailLoading ? (
            <Card className="h-full flex items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </Card>
          ) : ticketDetail ? (
            <TicketDetail
              ticket={ticketDetail}
              replyText={replyText}
              onReplyTextChange={setReplyText}
              onReply={() => replyText.trim() && replyMutation.mutate(replyText.trim())}
              replyPending={replyMutation.isPending}
              onClose={() => closeMutation.mutate()}
              onReopen={() => reopenMutation.mutate()}
              onSilenceDevice={() => {
                if (!window.confirm(t('supportTicketsPage.detail.silenceConfirm'))) return
                silenceMutation.mutate()
              }}
              onPurgeAttachments={() => {
                // Confirmed, because it cannot be undone and the customer sent
                // those files once. The message says how many go.
                if (!window.confirm(t('supportTicketsPage.detail.purgeConfirm'))) return
                purgeAttachmentsMutation.mutate()
              }}
              purgePending={purgeAttachmentsMutation.isPending}
              canPurge={hasPermission('support_tickets', 'delete')}
              onSetAi={(active) => aiMutation.mutate(active)}
              aiPending={aiMutation.isPending}
              canSwitchAi={hasPermission('support_tickets', 'edit')}
              onChanged={invalidate}
            />
          ) : null}
        </div>
      </div>

      <SupportConfigDialog open={configOpen} onOpenChange={setConfigOpen} />

      <UserPickerDialog
        open={userPickerOpen}
        onOpenChange={setUserPickerOpen}
        onPick={(reference, label) => {
          setNewUserRef(reference);
          setNewUserLabel(label);
        }}
      />

      <Dialog open={openTicketOpen} onOpenChange={setOpenTicketOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('supportTicketsPage.openTicket.title')}</DialogTitle>
            <DialogDescription>{t('supportTicketsPage.openTicket.description')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="open-ticket-user">{t('supportTicketsPage.openTicket.userLabel')}</Label>
              <div className="flex gap-2">
                <Input
                  id="open-ticket-user"
                  value={newUserRef}
                  onChange={(e) => {
                    setNewUserRef(e.target.value);
                    // Typing replaces whatever the picker chose, so the name
                    // shown below can never describe a different person from
                    // the reference actually being sent.
                    setNewUserLabel('');
                  }}
                  placeholder={t('supportTicketsPage.openTicket.userPlaceholder')}
                  autoComplete="off"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => setUserPickerOpen(true)}
                >
                  <Users className="mr-2 h-4 w-4" />
                  {t('supportTicketsPage.openTicket.pickFromList')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {newUserLabel.length > 0
                  ? t('supportTicketsPage.openTicket.picked', { name: newUserLabel })
                  : t('supportTicketsPage.openTicket.userHint')}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="open-ticket-subject">
                {t('supportTicketsPage.openTicket.subjectLabel')}
              </Label>
              <Input
                id="open-ticket-subject"
                value={newSubject}
                onChange={(e) => setNewSubject(e.target.value)}
                maxLength={200}
                placeholder={t('supportTicketsPage.openTicket.subjectPlaceholder')}
              />
              <p className="text-xs text-muted-foreground">
                {t('supportTicketsPage.openTicket.subjectHint')}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="open-ticket-message">
                {t('supportTicketsPage.openTicket.messageLabel')}
              </Label>
              <Textarea
                id="open-ticket-message"
                value={newMessage}
                onChange={(e) => setNewMessage(e.target.value)}
                maxLength={10000}
                rows={5}
                placeholder={t('supportTicketsPage.openTicket.messagePlaceholder')}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenTicketOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => openTicketMutation.mutate()}
              disabled={
                openTicketMutation.isPending ||
                newUserRef.trim().length === 0 ||
                newSubject.trim().length === 0 ||
                newMessage.trim().length === 0
              }
              className="gap-1.5"
            >
              {openTicketMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {t('supportTicketsPage.openTicket.submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface TicketDetailProps {
  ticket: Ticket;
  replyText: string;
  onReplyTextChange: (value: string) => void;
  onReply: () => void;
  replyPending: boolean;
  onClose: () => void;
  onReopen: () => void;
  onSilenceDevice: () => void;
  onPurgeAttachments: () => void;
  purgePending: boolean;
  canPurge: boolean;
  onSetAi: (active: boolean) => void;
  aiPending: boolean;
  canSwitchAi: boolean;
  onChanged: () => void;
}

function TicketDetail({
  ticket,
  replyText,
  onReplyTextChange,
  onReply,
  replyPending,
  onClose,
  onReopen,
  onSilenceDevice,
  onPurgeAttachments,
  purgePending,
  canPurge,
  onSetAi,
  aiPending,
  canSwitchAi,
  onChanged,
}: TicketDetailProps) {
  // Attachments that still hold bytes. A purged one keeps its row, so counting
  // rows would offer the button forever on a ticket already reclaimed.
  const liveAttachments = ticket.messages.reduce(
    (total, message) =>
      total + (message.attachments ?? []).filter((att) => !att.purgedAt).length,
    0,
  );

  const { t } = useTranslation();
  const guest = isGuest(ticket);
  const blobUrls = useAttachmentBlobs(ticket.id, ticket.messages);

  // Thread-wide, so paging reaches a screenshot from a later reply. Built
  // from the fetched blobs, which is also what keeps the inline preview and
  // the viewer showing the same bytes rather than two separate downloads.
  //
  // Screenshots arrive one at a time, so this list GROWS while the thread
  // loads — which is why the viewer takes it as a live prop. Frozen at the
  // moment of opening, an operator who tapped the first thumbnail as it
  // appeared got a one-item viewer with no counter and no way to page.
  const viewable = collectViewableAttachments(ticket.messages, (att) =>
    blobUrls.get(att.id) ?? '',
  ).filter((item) => item.url !== '');
  const viewer = useMediaViewer(viewable);
  const contact = ticket.guest?.email ?? ticket.guest?.displayName ?? null;
  const isClosed = ticket.status === 'closed';
  // What the client wrote after the assistant handed the thread over. The
  // reason above is the assistant's summary AT that moment; on the owner's
  // ticket the client wrote «Сейчас работает» six minutes later, and the strip
  // still read like an open fault.
  const handedOffAt = ticket.ai?.handedOffAt ? Date.parse(ticket.ai.handedOffAt) : null;
  const writtenSinceHandoff =
    handedOffAt === null
      ? []
      : ticket.messages.filter((message) => message.authorType === 'user' && Date.parse(message.createdAt) > handedOffAt);

  return (
    <Card className="h-full flex flex-col">
      <CardHeader className="pb-3 border-b">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              {ticket.subject}
              {guest && (
                <Badge variant="outline" className="gap-1 text-[10px]">
                  <UserX className="h-3 w-3" />
                  {t('supportTicketsPage.detail.guestBadge')}
                </Badge>
              )}
            </CardTitle>
            {guest ? (
              <div className="mt-1 space-y-1">
                <p className="text-xs text-muted-foreground truncate">
                  {t('supportTicketsPage.detail.guestContact')}: {contact ?? t('supportTicketsPage.detail.noContact')}
                </p>
                {/* The mark, and the action it exists to inform. Shown only when
                    there is something to judge — a badge on every anonymous
                    conversation would say nothing. */}
<div className="flex flex-wrap items-center gap-2">
                  {ticket.guest?.flaggedReason ? (
                    <Badge
                      variant="outline"
                      className="gap-1 border-amber-500/50 text-amber-600 text-[10px]"
                      title={ticket.guest.flaggedReason}
                    >
                      <ShieldAlert className="h-3 w-3" />
                      {t('supportTicketsPage.detail.flaggedDevice')}
                    </Badge>
                  ) : (
                    /* Shown even when there is nothing to report, because the
                       ABSENCE of device data is itself something the operator
                       needs to know: on this conversation they are flying
                       blind, and a silent screen would not say so.

                       It is not an accusation. Tor and Firefox with
                       `resistFingerprinting` suppress these signals by default,
                       a private window loses the install id legitimately, and
                       managed browsers block the APIs by policy. Marking those
                       people would punish a privacy setting and refill the
                       queue with exactly the noise this feature removes. */
                    <span className="text-[10px] text-muted-foreground">
                      {ticket.guest?.hasDeviceSignal
                        ? t('supportTicketsPage.detail.deviceNew')
                        : t('supportTicketsPage.detail.deviceUnknown')}
                    </span>
                  )}
                  {/* GATED ON THE SIGNAL ALONE, not on the flag. Requiring a
                      flag meant the only device an operator could silence was
                      one already tied to a ban or to a third visit inside a
                      week — so the ordinary pest, arriving twice a week from a
                      device with no history, could never be silenced at all,
                      and neither could a single abusive ticket from an
                      otherwise clean machine. There is no other route to it:
                      the panel deliberately ships `hasDeviceSignal` and never
                      the fingerprint, so the blocklist page cannot stand in.
                      The flag is a hint for the operator, not a precondition —
                      the decision was always meant to be theirs. */}
                  {ticket.guest?.hasDeviceSignal && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-muted-foreground"
                      onClick={onSilenceDevice}
                    >
                      {t('supportTicketsPage.detail.silenceDevice')}
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                <span className="font-medium text-foreground truncate">
                  {ticket.user?.name || ticket.user?.username || ticket.user?.login || '—'}
                </span>
                {ticket.user?.username && <span className="truncate">@{ticket.user.username}</span>}
                {ticket.user?.login && (
                  <span className="truncate">
                    {t('supportTicketsPage.detail.loginPrefix')}: {ticket.user.login}
                  </span>
                )}
                <span className="truncate">
                  {t('supportTicketsPage.detail.tgPrefix')}: {ticket.userTelegramId ?? '—'}
                </span>
                {ticket.user?.email && <span className="truncate">{ticket.user.email}</span>}
                {ticket.user?.id && (
                  <span className="truncate">
                    {t('supportTicketsPage.detail.idPrefix')}: {ticket.user.id}
                  </span>
                )}
              </div>
            )}
            {!guest && ticket.user && (
              /* The situation, on its own line and in its own register: this is
                 what the operator answers, while the line above is only who
                 they answer. */
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                {ticket.user.isBlocked && (
                  <Badge variant="outline" className="border-rose-500/50 text-rose-600 text-[10px]">
                    {t('supportTicketsPage.detail.ctx.blocked')}
                  </Badge>
                )}
                {/* «Подключался» and the subscription live in «Клиент сейчас»
                    below, read from Remnawave as well as the panel: the two
                    badges that stood here read panel columns only, and on the
                    owner's ticket (30.10.2026) said «Ни разу не подключался»
                    and nothing about a subscription while the client wrote
                    «Сейчас работает». */}
                {ticket.user.surface && (
                  <Badge variant="outline" className="text-[10px]">
                    {t(`supportTicketsPage.detail.ctx.surface.${ticket.user.surface}`, ticket.user.surface)}
                    {ticket.user.os ? ` · ${ticket.user.os}` : ''}
                  </Badge>
                )}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {statusBadge(ticket.status, t)}
            {/*
              Only when there is something to reclaim, and only for a role
              allowed to destroy it. Offering a button that can do nothing is
              the pattern this codebase has paid for before.
            */}
            {canPurge && liveAttachments > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={onPurgeAttachments}
                disabled={purgePending}
                title={t('supportTicketsPage.detail.purgeHint')}
              >
                {purgePending ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <FileX className="h-4 w-4 mr-1" />
                )}
                {t('supportTicketsPage.detail.purge', { count: liveAttachments })}
              </Button>
            )}
            {!isClosed ? (
              <Button variant="ghost" size="sm" onClick={onClose}>
                <X className="h-4 w-4 mr-1" /> {t('supportTicketsPage.detail.close')}
              </Button>
            ) : (
              <Button variant="ghost" size="sm" onClick={onReopen}>
                <RotateCcw className="h-4 w-4 mr-1" /> {t('supportTicketsPage.detail.reopen')}
              </Button>
            )}
          </div>
        </div>
      </CardHeader>

      {!guest && ticket.user && <ClientCardPanel ticketId={ticket.id} />}

      {/* The AI assistant on this thread — only when it is, or was, involved.
          Taking the thread needs no button press: a reply does it. The button
          is for taking it without writing, or giving it back. */}
      {(ticket.ai?.active || ticket.ai?.handedOffAt) && (
        <div
          className={cn(
            'flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs',
            ticket.ai.active ? 'bg-primary/5' : 'bg-amber-500/10',
          )}
          data-testid="ticket-ai-strip"
        >
          <Bot className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1">
            {ticket.ai.active
              ? t('supportTicketsPage.detail.ai.leading')
              : handoffReasonText(ticket.ai.handoffReason, t).length > 0
                ? t('supportTicketsPage.detail.ai.handedOff', {
                    when: formatDateTime(ticket.ai.handedOffAt ?? ticket.updatedAt),
                    reason: handoffReasonText(ticket.ai.handoffReason, t),
                  })
                : t('supportTicketsPage.detail.ai.handedOffNoReason', {
                    when: formatDateTime(ticket.ai.handedOffAt ?? ticket.updatedAt),
                  })}
            {!ticket.ai.active && writtenSinceHandoff.length > 0 && (
              <span className="mt-0.5 block font-medium" data-testid="ticket-ai-since">
                {t('supportTicketsPage.detail.ai.since', {
                  count: writtenSinceHandoff.length,
                  time: formatDateTime(writtenSinceHandoff[writtenSinceHandoff.length - 1]!.createdAt),
                })}
              </span>
            )}
          </span>
          {canSwitchAi && !isClosed && !guest && (
            <Button
              variant="outline"
              size="sm"
              className="h-6 px-2 text-xs"
              disabled={aiPending}
              onClick={() => onSetAi(!ticket.ai?.active)}
            >
              {ticket.ai.active ? t('supportTicketsPage.detail.ai.takeOver') : t('supportTicketsPage.detail.ai.giveBack')}
            </Button>
          )}
        </div>
      )}

      <CardContent className="flex-1 overflow-y-auto py-4 space-y-3 max-h-[400px]">
        {ticket.messages.map((msg) => (
          <MessageBubble
            key={msg.id}
            ticketId={ticket.id}
            message={msg}
            blobUrls={blobUrls}
            viewable={viewable}
            onOpen={viewer.open}
          />
        ))}
      </CardContent>
      {viewer.element}

      {!isClosed && (
        <div className="border-t p-4 space-y-3">
          <DocRequestForm ticketId={ticket.id} onChanged={onChanged} />
          <div className="flex gap-2">
            <Textarea
              aria-label={t('supportTicketsPage.detail.replyLabel')}
              placeholder={t('supportTicketsPage.detail.replyPlaceholder')}
              value={replyText}
              onChange={(e) => onReplyTextChange(e.target.value)}
              className="min-h-[60px] resize-none"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  onReply();
                }
              }}
            />
            <div className="flex flex-col gap-2 shrink-0">
              <Button
                onClick={onReply}
                disabled={!replyText.trim() || replyPending}
                aria-label={t('supportTicketsPage.detail.sendReply')}
              >
                {replyPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </Button>
              <AttachmentUpload ticketId={ticket.id} onChanged={onChanged} />
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">{t('supportTicketsPage.detail.keyHint')}</p>
        </div>
      )}
    </Card>
  );
}

function MessageBubble({
  ticketId,
  message,
  blobUrls,
  viewable,
  onOpen,
}: {
  ticketId: string
  message: TicketMessage
  blobUrls: ReadonlyMap<string, string>
  viewable: readonly ViewableAttachment[]
  onOpen: (index: number) => void
}) {
  const { t } = useTranslation();
  if (message.authorType === 'system') {
    return (
      <div className="flex justify-center">
        <div className="max-w-[85%] rounded-lg bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-center">
          <p className="text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400 flex items-center justify-center gap-1">
            <FileText className="h-3 w-3" />
            {t('supportTicketsPage.docRequest.badge')}
          </p>
          <p className="text-sm mt-1 whitespace-pre-wrap"><LinkifiedText text={message.content} /></p>
        </div>
      </div>
    );
  }
  const isAdmin = message.authorType === 'admin';
  return (
    <div className={cn('flex', isAdmin ? 'justify-end' : 'justify-start')}>
      <div
        className={cn(
          'max-w-[75%] rounded-2xl px-4 py-2.5',
          isAdmin ? 'bg-primary text-primary-foreground rounded-br-sm' : 'bg-muted rounded-bl-sm',
        )}
      >
        {isAiReply(message) && (
          <p className="mb-1 flex items-center gap-1 text-[10px] uppercase tracking-wide text-primary-foreground/70">
            <Bot className="h-3 w-3" />
            {t('supportTicketsPage.detail.ai.author')}
          </p>
        )}
        {message.content && <p className="text-sm whitespace-pre-wrap"><LinkifiedText text={message.content} /></p>}
        {message.attachments && message.attachments.length > 0 && (
          <div className="mt-2 space-y-1">
            {message.attachments.map((att) => {
              if (att.purgedAt) {
                return (
                  <div
                    key={att.id}
                    className={cn(
                      'flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs',
                      isAdmin ? 'bg-black/15' : 'bg-muted',
                      'text-muted-foreground',
                    )}
                  >
                    <FileX className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{att.filename}</span>
                    <span className="shrink-0 opacity-70">
                      {t('supportTicketsPage.detail.attachmentPurged')}
                    </span>
                  </div>
                )
              }
              // A screenshot the customer just sent is the point of the whole
              // reply; making the operator download it to see it was the bug.
              const preview = blobUrls.get(att.id)
              if (preview) {
                const at = indexOfAttachment(viewable, att.id)
                return (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => onOpen(at >= 0 ? at : 0)}
                    className="block overflow-hidden rounded-lg"
                  >
                    <img
                      src={preview}
                      alt={att.filename}
                      className="max-h-48 w-auto max-w-full cursor-zoom-in rounded-lg object-contain"
                    />
                  </button>
                )
              }
              return <AttachmentChip key={att.id} ticketId={ticketId} attachment={att} />
            })}
          </div>
        )}
        <p className={cn('text-[10px] mt-1', isAdmin ? 'text-primary-foreground/60' : 'text-muted-foreground')}>
          {formatDateTime(message.createdAt)}
        </p>
      </div>
    </div>
  );
}

function AttachmentChip({ ticketId, attachment }: { ticketId: string; attachment: TicketAttachment }) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const open = async () => {
    setLoading(true);
    try {
      const res = await api.get<Blob>(
        `/admin/support-tickets/${ticketId}/attachments/${attachment.id}`,
        { responseType: 'blob' },
      );
      const url = URL.createObjectURL(res.data);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } finally {
      setLoading(false);
    }
  };
  return (
    <button
      type="button"
      onClick={open}
      disabled={loading}
      aria-label={t('supportTicketsPage.detail.downloadAttachment')}
      className="flex items-center gap-1.5 text-xs underline underline-offset-2 hover:opacity-80"
    >
      {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
      <span className="truncate max-w-[180px]">{attachment.filename}</span>
    </button>
  );
}

function DocRequestForm({ ticketId, onChanged }: { ticketId: string; onChanged: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<string>('PAYMENT_PROOF');
  const [label, setLabel] = useState('');

  const kindLabel = (k: string): string => {
    switch (k) {
      case 'PAYMENT_PROOF':
        return t('supportTicketsPage.docRequest.kindPaymentProof');
      case 'DOCUMENT':
        return t('supportTicketsPage.docRequest.kindDocument');
      case 'LOGIN':
        return t('supportTicketsPage.docRequest.kindLogin');
      default:
        return t('supportTicketsPage.docRequest.kindOther');
    }
  };

  const mutation = useMutation({
    mutationFn: () => api.post(`/admin/support-tickets/${ticketId}/document-request`, { kind, label: label.trim() }),
    onSuccess: () => {
      setLabel('');
      setOpen(false);
      onChanged();
      toast.success(t('supportTicketsPage.toast.docRequested'));
    },
    onError: () => toast.error(t('supportTicketsPage.toast.docRequestFailed')),
  });

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} className="gap-1.5">
        <FileText className="h-4 w-4" />
        {t('supportTicketsPage.docRequest.title')}
      </Button>
    );
  }

  return (
    <div className="rounded-lg border p-3 space-y-2 bg-muted/30">
      <div className="flex gap-2">
        <Select value={kind} onValueChange={setKind}>
          <SelectTrigger className="w-44" aria-label={t('supportTicketsPage.docRequest.kind')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {DOC_KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {kindLabel(k)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          aria-label={t('supportTicketsPage.docRequest.label')}
          placeholder={t('supportTicketsPage.docRequest.labelPlaceholder')}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          <X className="h-4 w-4" />
        </Button>
        <Button
          size="sm"
          disabled={!label.trim() || mutation.isPending}
          onClick={() => mutation.mutate()}
        >
          {mutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : t('supportTicketsPage.docRequest.send')}
        </Button>
      </div>
    </div>
  );
}

function AttachmentUpload({ ticketId, onChanged }: { ticketId: string; onChanged: () => void }) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const onFile = async (file: File) => {
    setUploading(true);
    try {
      const dataBase64 = await fileToBase64(file);
      await api.post(`/admin/support-tickets/${ticketId}/attachments`, {
        filename: file.name,
        mimeType: file.type || undefined,
        dataBase64,
      });
      onChanged();
      toast.success(t('supportTicketsPage.toast.attachmentUploaded'));
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 413) toast.error(t('supportTicketsPage.toast.attachmentTooLarge'));
      else if (status === 415) toast.error(t('supportTicketsPage.toast.attachmentType'));
      else toast.error(t('supportTicketsPage.toast.attachmentFailed'));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,video/mp4,video/quicktime,video/webm"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void onFile(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        disabled={uploading}
        onClick={() => inputRef.current?.click()}
        aria-label={t('supportTicketsPage.detail.attach')}
      >
        {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
      </Button>
    </>
  );
}

/** Read a File into raw base64 (without the data: URI prefix). */
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma !== -1 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}


interface SupportConfig {
  enabled: boolean;
  guestTokenTtlHours: number;
  attachmentMaxMb: number;
  attachmentMaxPerMsg: number;
  purgeAttachmentsOnClose: boolean;
  turnstileSiteKey: string;
  turnstileConfigured: boolean;
  /** Absent from a panel older than 0.9.7.76 — read as on. */
  cabinetTelegramButton?: boolean;
}

function SupportConfigDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<SupportConfig | null>(null);
  const [secret, setSecret] = useState('');

  const { data } = useQuery({
    queryKey: ['support-config'],
    queryFn: async () => (await api.get<SupportConfig>('/admin/support-tickets/config')).data,
    enabled: open,
  });

  useEffect(() => {
    if (data) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- seed the editable draft from the loaded config
      setDraft(data);
    }
  }, [data]);

  const mutation = useMutation({
    mutationFn: async (value: SupportConfig) => {
      const payload: Record<string, unknown> = {
        enabled: value.enabled,
        guestTokenTtlHours: value.guestTokenTtlHours,
        attachmentMaxMb: value.attachmentMaxMb,
        attachmentMaxPerMsg: value.attachmentMaxPerMsg,
        purgeAttachmentsOnClose: value.purgeAttachmentsOnClose,
        turnstileSiteKey: value.turnstileSiteKey,
        cabinetTelegramButton: value.cabinetTelegramButton !== false,
      };
      // Only send the secret when the operator typed one (empty = keep as-is).
      if (secret.trim().length > 0) payload.turnstileSecret = secret.trim();
      return (await api.post('/admin/support-tickets/config', payload)).data;
    },
    onSuccess: () => {
      setSecret('');
      queryClient.invalidateQueries({ queryKey: ['support-config'] });
      toast.success(t('supportTicketsPage.config.saved'));
      onOpenChange(false);
    },
    onError: () => toast.error(t('supportTicketsPage.config.saveFailed')),
  });

  const patch = (next: Partial<SupportConfig>) =>
    setDraft((prev) => (prev ? { ...prev, ...next } : prev));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('supportTicketsPage.config.title')}</DialogTitle>
          <DialogDescription>{t('supportTicketsPage.config.description')}</DialogDescription>
        </DialogHeader>

        {!draft ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <Label htmlFor="support-enabled">{t('supportTicketsPage.config.enabled')}</Label>
              <Switch
                id="support-enabled"
                checked={draft.enabled}
                onCheckedChange={(checked) => patch({ enabled: checked })}
                aria-label={t('supportTicketsPage.config.enabled')}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="support-ttl">{t('supportTicketsPage.config.ttl')}</Label>
              <Input
                id="support-ttl"
                type="number"
                min={1}
                max={8760}
                value={draft.guestTokenTtlHours}
                onChange={(e) => patch({ guestTokenTtlHours: Number(e.target.value) })}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="support-max-mb">{t('supportTicketsPage.config.maxMb')}</Label>
                <Input
                  id="support-max-mb"
                  type="number"
                  min={1}
                  // 7, not 50. A file rides as base64 inside a JSON body and
                  // the panel's parser stops at 10 MB, so anything above about
                  // 7.5 is refused by a parser that runs before any of this
                  // code and knows nothing about the number typed here.
                  max={7}
                  value={draft.attachmentMaxMb}
                  onChange={(e) => patch({ attachmentMaxMb: Number(e.target.value) })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="support-max-per-msg">{t('supportTicketsPage.config.maxPerMsg')}</Label>
                <Input
                  id="support-max-per-msg"
                  type="number"
                  min={1}
                  max={20}
                  value={draft.attachmentMaxPerMsg}
                  onChange={(e) => patch({ attachmentMaxPerMsg: Number(e.target.value) })}
                />
              </div>
            </div>

            {/*
              Off unless switched on, and it must stay that way: this erases a
              customer's evidence on a schedule nobody is watching, and an
              install that upgrades into the option never agreed to it. The
              description says out loud what survives.
            */}
            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div className="pr-3">
                <Label htmlFor="support-purge-on-close" className="font-medium">
                  {t('supportTicketsPage.config.purgeOnClose')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('supportTicketsPage.config.purgeOnCloseHint')}
                </p>
              </div>
              <Switch
                id="support-purge-on-close"
                checked={draft.purgeAttachmentsOnClose}
                onCheckedChange={(next) => patch({ purgeAttachmentsOnClose: next })}
              />
            </div>

            {/* The paper plane on the cabinet's «Поддержка» page. On by
                default — what every install had before the switch. */}
            <div className="flex items-center justify-between rounded-lg border px-3 py-2.5">
              <div className="pr-3">
                <Label htmlFor="support-telegram-button" className="font-medium">
                  {t('supportTicketsPage.config.telegramButton')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t('supportTicketsPage.config.telegramButtonHint')}
                </p>
              </div>
              <Switch
                id="support-telegram-button"
                checked={draft.cabinetTelegramButton !== false}
                onCheckedChange={(next) => patch({ cabinetTelegramButton: next })}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="support-site-key">{t('supportTicketsPage.config.turnstileSiteKey')}</Label>
              <Input
                id="support-site-key"
                value={draft.turnstileSiteKey}
                onChange={(e) => patch({ turnstileSiteKey: e.target.value })}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="support-secret">
                {t('supportTicketsPage.config.turnstileSecret')}
                {draft.turnstileConfigured && (
                  <span className="ml-2 text-[10px] text-muted-foreground">
                    ({t('supportTicketsPage.config.turnstileConfigured')})
                  </span>
                )}
              </Label>
              <Input
                id="support-secret"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={t('supportTicketsPage.config.secretPlaceholder')}
              />
              <p className="text-[10px] text-muted-foreground">
                {t('supportTicketsPage.config.secretClearHint')}
              </p>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t('supportTicketsPage.config.cancel')}
          </Button>
          <Button
            disabled={!draft || mutation.isPending}
            onClick={() => draft && mutation.mutate(draft)}
          >
            {mutation.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              t('supportTicketsPage.config.save')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

