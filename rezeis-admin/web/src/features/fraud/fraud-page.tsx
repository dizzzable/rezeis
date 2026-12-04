/**
 * Fraud signals dashboard.
 *
 * Shows aggregate counters at the top, then a filterable / cursor-paginated
 * list of signals. Each row can be drilled into for the full metadata
 * payload, and operators can transition a signal through Acknowledge /
 * Resolve / Dismiss with an optional note.
 *
 * Real-time updates piggyback on the global `useRealtimeUpdates` hook —
 * `fraud.signal_transitioned` and `system.error` events invalidate the
 * `['admin', 'fraud', 'signals']` and `['admin', 'fraud', 'stats']`
 * queries automatically.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronDown,
  Filter,
  Loader2,
  PlayCircle,
  ShieldAlert,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

import { FraudVersionInfo } from './fraud-version-info';
import { FraudSuppressionPanel } from './fraud-suppression';
import { DetectorAccuracyPanel } from './detector-accuracy';
import { ConfidenceExplainer } from './confidence-explainer';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { CountUp } from '@/components/CountUp';
import { SavedFiltersBar } from '@/components/SavedFiltersBar';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { formatDateTime, cn } from '@/lib/utils';
import {
  type FraudSignal,
  type FraudStatus,
  type FraudSeverity,
  type FraudSharingOffender,
  type FraudSignalBulkFilter,
  type ListFraudSignalsParams,
  FRAUD_DETECTOR_CODES,
  bulkTransitionFraudSignals,
  enforceDropConnections,
  getFraudStats,
  getFraudTopOffenders,
  getFraudTrend,
  listFraudSignals,
  runFraudDetectors,
  transitionFraudSignal,
} from './fraud-api';
import {
  BulkTransitionConfirmDialog,
  type BulkTransitionRequest,
} from './bulk-transition-dialog';
import { useHasPermission } from '@/features/rbac/permission-gate';

const STATS_KEY = ['admin', 'fraud', 'stats'] as const;

/**
 * Detector codes that no longer exist in `AntiFraudService.runDetectors`'s plan.
 *
 * They were reclassified as operational alerts — panel-wide Remnawave
 * observations that name no customer — so they are absent from
 * `FRAUD_DETECTOR_CODES` by design. But the reclassification deliberately left
 * their historical rows alone (see the "WHAT THE SPLIT LEAVES BEHIND" note on
 * `runDetectors`: auto-resolving them would stamp a false "no longer detected"
 * onto an operator's audit trail), so OPEN rows carrying these codes still sit
 * in the queue, and clearing them is an operator action the release notes ask
 * for: filter to the code → select → Dismiss.
 *
 * They are therefore offered as first-class options rather than left to free
 * text. A code picker limited to the live plan would hide precisely the rows
 * the filter exists to reach, and an operator should not have to remember a
 * retired string by heart to do what the release notes told them to do.
 *
 * Kept here rather than in `fraud-api.ts` on purpose. It is a UI affordance for
 * legacy data, not part of the request contract — and because `fraud-api` is
 * mocked wholesale in `fraud-page.test.tsx`, a copy living there would be
 * replaced by a stub and the test would prove nothing about the real four.
 */
const RETIRED_FRAUD_DETECTOR_CODES = [
  'NODES_OFFLINE',
  'NODE_TRAFFIC_CRITICAL',
  'GEO_CONCENTRATION_RISK',
  'HWID_HIGH_AVERAGE_DEVICES',
] as const;

/**
 * Sentinel `SelectItem` value for "let me type a code myself". Radix rejects an
 * empty string as an item value, and no detector code can collide with this.
 */
const CUSTOM_CODE_OPTION = '__custom__';

function severityVariant(s: FraudSeverity): 'destructive' | 'warning' | 'secondary' {
  if (s === 'HIGH') return 'destructive';
  if (s === 'MEDIUM') return 'warning';
  return 'secondary';
}

function statusVariant(s: FraudStatus): 'destructive' | 'warning' | 'success' | 'secondary' {
  switch (s) {
    case 'OPEN':
      return 'destructive';
    case 'ACKNOWLEDGED':
      return 'warning';
    case 'RESOLVED':
      return 'success';
    case 'DISMISSED':
      return 'secondary';
  }
}

export default function FraudSignalsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  // A UX hint, not the boundary: the server re-checks `fraud_signals:resolve`
  // on `/signals/bulk-transition` and answers 403 for anybody without it.
  const canResolve = useHasPermission('fraud_signals', 'resolve');

  const [statusFilter, setStatusFilter] = useState<FraudStatus | ''>('');
  const [severityFilter, setSeverityFilter] = useState<FraudSeverity | ''>('');
  // The applied code. Free-form on purpose — the backend takes any string
  // (`ListFraudSignalsQueryDto.code`, 1–64 chars), and narrowing this to the
  // live plan is exactly what would put the retired rows out of reach.
  const [codeFilter, setCodeFilter] = useState('');
  const [customCodeOpen, setCustomCodeOpen] = useState(false);
  const [customCodeDraft, setCustomCodeDraft] = useState('');
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorStack, setCursorStack] = useState<string[]>([]);
  const [transitionTarget, setTransitionTarget] = useState<FraudSignal | null>(null);
  const [enforceTarget, setEnforceTarget] = useState<FraudSignal | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /**
   * What the batch means. `ids` is "the rows I ticked"; `filter` is "everything
   * under the filter I am looking through" — the only shape that can clear a
   * 4 823-row backlog, because the operator cannot tick an unrendered page.
   * The mode is explicit rather than inferred from "selected is empty", so a
   * filter-wide selection stays visible as such after the rows are cleared.
   */
  const [selectionMode, setSelectionMode] = useState<'ids' | 'filter'>('ids');
  /** One note for the whole batch, stored on every row it moves. */
  const [bulkNote, setBulkNote] = useState('');
  const [bulkConfirmStatus, setBulkConfirmStatus] =
    useState<BulkTransitionRequest['status'] | null>(null);

  const params: ListFraudSignalsParams = { limit: 50 };
  if (statusFilter) params.status = statusFilter;
  if (severityFilter) params.severity = severityFilter;
  // Omitted entirely when empty, like the other two: an unfiltered page must
  // keep sending exactly the request it sent before this filter existed.
  if (codeFilter) params.code = codeFilter;
  if (cursor) params.cursor = cursor;

  /**
   * A code the operator typed that neither list offers. Shown back as its own
   * `SelectItem` because Radix renders an empty trigger for a value it has no
   * item for — without this the applied filter would be invisible.
   */
  const enteredCodeIsUnlisted =
    codeFilter !== '' &&
    !(FRAUD_DETECTOR_CODES as readonly string[]).includes(codeFilter) &&
    !(RETIRED_FRAUD_DETECTOR_CODES as readonly string[]).includes(codeFilter);

  const signalsQuery = useQuery({
    queryKey: ['admin', 'fraud', 'signals', params],
    queryFn: () => listFraudSignals(params),
  });

  const statsQuery = useQuery({
    queryKey: STATS_KEY,
    queryFn: getFraudStats,
  });

  const runDetectorsMutation = useMutation({
    mutationFn: runFraudDetectors,
    onSuccess: (data) => {
      toast.success(t('fraudPage.toast.detectorsFinished', { count: data.processed }));
      queryClient.invalidateQueries({ queryKey: ['admin', 'fraud'] });
    },
    onError: (err) => toast.error(t('fraudPage.toast.detectorsFailed', { message: (err as Error).message })),
  });

  const items = signalsQuery.data?.items ?? [];
  const selectableIds = items
    .filter((s) => s.status === 'OPEN' || s.status === 'ACKNOWLEDGED')
    .map((s) => s.id);
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selected.has(id));

  /**
   * The selection a filter-wide batch sends.
   *
   * Built from the SAME three values the list request is built from, and
   * nothing else: the operator selects "all of these", and the batch must be
   * the set they are looking at. Paging is deliberately absent — "all under
   * this filter" has to mean more than one page, which is the entire reason
   * the mode exists.
   */
  const activeBulkFilter: FraudSignalBulkFilter = {};
  if (statusFilter) activeBulkFilter.status = statusFilter;
  if (severityFilter) activeBulkFilter.severity = severityFilter;
  if (codeFilter) activeBulkFilter.code = codeFilter;
  const hasActiveFilter = Object.keys(activeBulkFilter).length > 0;

  /** The filter in words, so the confirmation names what it will sweep. */
  function describeBulkFilter(): string {
    const parts: string[] = [];
    if (activeBulkFilter.status) {
      parts.push(
        `${t('fraudPage.filters.statusPlaceholder')}: ${String(
          t(`fraudPage.statuses.${activeBulkFilter.status}`),
        )}`,
      );
    }
    if (activeBulkFilter.severity) {
      parts.push(
        `${t('fraudPage.filters.severityPlaceholder')}: ${String(
          t(`fraudPage.severities.${activeBulkFilter.severity}`),
        )}`,
      );
    }
    if (activeBulkFilter.code) {
      parts.push(`${t('fraudPage.filters.codePlaceholder')}: ${activeBulkFilter.code}`);
    }
    return parts.join(' · ');
  }

  const bulkStatusLabels: Readonly<Record<BulkTransitionRequest['status'], string>> = {
    ACKNOWLEDGED: t('fraudPage.bulk.acknowledge', { defaultValue: 'Acknowledge' }),
    RESOLVED: t('fraudPage.bulk.resolve', { defaultValue: 'Resolve' }),
    DISMISSED: t('fraudPage.bulk.dismiss', {
      defaultValue: 'Dismiss (false positive)',
    }),
  };

  const selectionIsFilter = selectionMode === 'filter' && hasActiveFilter;
  const selectedIds = [...selected];
  const hasSelection = selectionIsFilter ? hasActiveFilter : selectedIds.length > 0;

  function clearSelection(): void {
    setSelectionMode('ids');
    setSelected(new Set());
  }

  function toggleSelect(id: string): void {
    // Ticking a row is a narrower intent than "all under the filter": drop out
    // of filter mode so the batch cannot silently keep covering rows the
    // operator is no longer looking at.
    setSelectionMode('ids');
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll(): void {
    setSelectionMode('ids');
    setSelected((prev) => {
      if (selectableIds.every((id) => prev.has(id))) return new Set();
      return new Set(selectableIds);
    });
  }

  function selectAllByFilter(): void {
    setSelectionMode('filter');
    // The ids of the rendered page are irrelevant in filter mode; clearing them
    // keeps the header checkbox honest about what is selected.
    setSelected(new Set());
  }

  const bulkMutation = useMutation({
    mutationFn: (status: BulkTransitionRequest['status']) => {
      const note = bulkNote.trim();
      return bulkTransitionFraudSignals({
        status,
        ...(note ? { note } : {}),
        ...(selectionIsFilter ? { filter: activeBulkFilter } : { ids: selectedIds }),
      });
    },
    onSuccess: (data) => {
      // `updated`, not the page count: a filter-wide batch has to report what
      // the server actually moved, including rows on pages never rendered.
      toast.success(
        t('fraudPage.bulk.done', {
          defaultValue: '{{count}} signals updated',
          count: data.updated,
        }),
      );
      setBulkConfirmStatus(null);
      setBulkNote('');
      clearSelection();
      // Signals AND counters (and the accuracy table, which is derived from
      // the same verdicts) live under this prefix.
      queryClient.invalidateQueries({ queryKey: ['admin', 'fraud'] });
    },
    onError: (err) =>
      toast.error(t('fraudPage.toast.updateFailed', { message: (err as Error).message })),
  });

  const bulkConfirmRequest: BulkTransitionRequest | null =
    bulkConfirmStatus === null
      ? null
      : {
          status: bulkConfirmStatus,
          note: bulkNote.trim() || null,
          description: selectionIsFilter
            ? `${t('fraudPage.bulk.confirmFilter', {
                defaultValue:
                  'Apply "{{action}}" to every signal matching this filter: {{filter}}.',
                action: bulkStatusLabels[bulkConfirmStatus],
                filter: describeBulkFilter(),
              })} ${t('fraudPage.bulk.confirmFilterScope', {
                defaultValue:
                  '{{count}} signal(s) on this page; the action covers the whole filter, not just this page.',
                count: items.length,
              })}`
            : t('fraudPage.bulk.confirmSelected', {
                defaultValue: 'Apply "{{action}}" to the {{count}} selected signal(s)?',
                action: bulkStatusLabels[bulkConfirmStatus],
                count: selectedIds.length,
              }),
        };

  function clearFilters(): void {
    setStatusFilter('');
    setSeverityFilter('');
    setCodeFilter('');
    setCustomCodeOpen(false);
    setCustomCodeDraft('');
    setCursor(undefined);
    setCursorStack([]);
    // A filter-wide selection refers to the OLD filter; keeping it would make
    // the next batch sweep rows the operator is no longer looking at.
    clearSelection();
  }

  /** Every code change resets paging and selection, like the other filters. */
  function applyCodeFilter(code: string): void {
    setCodeFilter(code);
    setCursor(undefined);
    setCursorStack([]);
    clearSelection();
  }

  function nextPage(): void {
    if (signalsQuery.data?.nextCursor) {
      setCursorStack((prev) => [...prev, cursor ?? '']);
      setCursor(signalsQuery.data.nextCursor);
    }
  }

  function prevPage(): void {
    const last = cursorStack[cursorStack.length - 1];
    setCursorStack((c) => c.slice(0, -1));
    setCursor(last || undefined);
  }

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <ShieldAlert className="h-6 w-6" />
            {t('fraudPage.title')}
            <FraudVersionInfo />
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {t('fraudPage.subtitle')}
          </p>
        </div>
        <Button
          onClick={() => runDetectorsMutation.mutate()}
          disabled={runDetectorsMutation.isPending}
          variant="outline"
        >
          {runDetectorsMutation.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <PlayCircle className="mr-2 h-4 w-4" />
          )}
          {t('fraudPage.runDetectors')}
        </Button>
      </header>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard label={t('fraudPage.stats.open')} value={statsQuery.data?.open} severity="HIGH" />
        <StatCard label={t('fraudPage.stats.acknowledged')} value={statsQuery.data?.acknowledged} severity="MEDIUM" />
        <StatCard label={t('fraudPage.stats.resolved')} value={statsQuery.data?.resolved} severity="LOW" muted />
        <StatCard label={t('fraudPage.stats.dismissed')} value={statsQuery.data?.dismissed} severity="LOW" muted />
      </div>

      {/* Trend + Top offenders */}
      <div className="grid gap-3 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <TrendChart />
        </div>
        <TopOffenders />
      </div>

      {/* What the detectors saw and did not report, and why. Sits above the
          signal table on purpose: a queue that is quiet because a detector was
          silenced looks exactly like a queue that is quiet because nothing is
          wrong, and only this panel tells them apart. */}
      <FraudSuppressionPanel />

      {/* How often each detector turned out to be wrong, per the operators'
          own dismissals. Below the queue and above the filters on purpose: it
          is a review of past work rather than part of triaging today's, and it
          is the number to look at before touching a threshold in
          Settings → Anti-fraud. Read-only. */}
      <DetectorAccuracyPanel />

      {/* Filters */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-muted-foreground" />
            <CardTitle className="text-base">{t('fraudPage.filters.title')}</CardTitle>
            <SavedFiltersBar<{
              status: FraudStatus | '';
              severity: FraudSeverity | '';
              code?: string;
            }>
              pageKey="fraud"
              current={{ status: statusFilter, severity: severityFilter, code: codeFilter }}
              onLoad={(value) => {
                setStatusFilter(value.status ?? '');
                setSeverityFilter(value.severity ?? '');
                // Presets saved before this filter existed carry no `code`;
                // they must load as "all codes", not leave a stale one applied.
                setCodeFilter(value.code ?? '');
                setCustomCodeOpen(false);
                setCustomCodeDraft('');
                setCursor(undefined);
                setCursorStack([]);
              }}
            />
            {(statusFilter || severityFilter || codeFilter) && (
              <Button variant="ghost" size="sm" className="ml-auto h-7 gap-1 text-xs" onClick={clearFilters}>
                <X className="h-3 w-3" />
                {t('fraudPage.filters.clear')}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="grid gap-3 grid-cols-1 sm:grid-cols-3">
          <Select
            value={statusFilter || 'all'}
            onValueChange={(v) => {
              setStatusFilter(v === 'all' ? '' : (v as FraudStatus));
              setCursor(undefined);
              setCursorStack([]);
              clearSelection();
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder={t('fraudPage.filters.statusPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('fraudPage.filters.allStatuses')}</SelectItem>
              <SelectItem value="OPEN">{t('fraudPage.statuses.OPEN')}</SelectItem>
              <SelectItem value="ACKNOWLEDGED">{t('fraudPage.statuses.ACKNOWLEDGED')}</SelectItem>
              <SelectItem value="RESOLVED">{t('fraudPage.statuses.RESOLVED')}</SelectItem>
              <SelectItem value="DISMISSED">{t('fraudPage.statuses.DISMISSED')}</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={severityFilter || 'all'}
            onValueChange={(v) => {
              setSeverityFilter(v === 'all' ? '' : (v as FraudSeverity));
              setCursor(undefined);
              setCursorStack([]);
              clearSelection();
            }}
          >
            <SelectTrigger>
              <SelectValue placeholder={t('fraudPage.filters.severityPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('fraudPage.filters.allSeverities')}</SelectItem>
              <SelectItem value="HIGH">{t('fraudPage.severities.HIGH')}</SelectItem>
              <SelectItem value="MEDIUM">{t('fraudPage.severities.MEDIUM')}</SelectItem>
              <SelectItem value="LOW">{t('fraudPage.severities.LOW')}</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={codeFilter || (customCodeOpen ? CUSTOM_CODE_OPTION : 'all')}
            onValueChange={(v) => {
              if (v === CUSTOM_CODE_OPTION) {
                // Reveal the input, but do not touch the applied filter yet:
                // nothing is filtered until an actual code is submitted, and a
                // code already applied stays applied while it is edited.
                setCustomCodeDraft(codeFilter);
                setCustomCodeOpen(true);
                return;
              }
              setCustomCodeOpen(false);
              setCustomCodeDraft('');
              applyCodeFilter(v === 'all' ? '' : v);
            }}
          >
            <SelectTrigger aria-label={t('fraudPage.filters.codePlaceholder')}>
              <SelectValue placeholder={t('fraudPage.filters.codePlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('fraudPage.filters.allCodes')}</SelectItem>
              <SelectGroup>
                <SelectLabel>{t('fraudPage.filters.activeCodes')}</SelectLabel>
                {FRAUD_DETECTOR_CODES.map((code) => (
                  <SelectItem key={code} value={code} className="font-mono text-xs">
                    {code}
                  </SelectItem>
                ))}
              </SelectGroup>
              {/* Offered explicitly, not hidden behind free text — these are
                  the rows the operator is being asked to clear. */}
              <SelectGroup>
                <SelectLabel>{t('fraudPage.filters.retiredCodes')}</SelectLabel>
                {RETIRED_FRAUD_DETECTOR_CODES.map((code) => (
                  <SelectItem key={code} value={code} className="font-mono text-xs">
                    {code}
                  </SelectItem>
                ))}
              </SelectGroup>
              {enteredCodeIsUnlisted && (
                <SelectGroup>
                  <SelectLabel>{t('fraudPage.filters.customCodeGroup')}</SelectLabel>
                  <SelectItem value={codeFilter} className="font-mono text-xs">
                    {codeFilter}
                  </SelectItem>
                </SelectGroup>
              )}
              <SelectSeparator />
              <SelectItem value={CUSTOM_CODE_OPTION}>
                {t('fraudPage.filters.otherCode')}
              </SelectItem>
            </SelectContent>
          </Select>
          {customCodeOpen && (
            <form
              className="sm:col-span-3 space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault();
                // Upper-cased because every detector code is UPPER_SNAKE_CASE
                // and the backend matches `code` exactly — a lower-case entry
                // would silently return nothing. It also keeps a typed code
                // from ever colliding with the lower-case `all` /
                // `__custom__` sentinels this Select reserves.
                applyCodeFilter(customCodeDraft.trim().toUpperCase());
              }}
            >
              <Label htmlFor="fraud-custom-code" className="text-xs">
                {t('fraudPage.filters.customCodeLabel')}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="fraud-custom-code"
                  value={customCodeDraft}
                  onChange={(e) => setCustomCodeDraft(e.target.value)}
                  placeholder={t('fraudPage.filters.customCodePlaceholder')}
                  // Matches `@Length(1, 64)` on the query DTO, so an over-long
                  // code is impossible to submit rather than a 400 on send.
                  maxLength={64}
                  className="font-mono text-xs"
                />
                <Button type="submit" variant="outline" size="sm" className="shrink-0">
                  {t('fraudPage.filters.customCodeApply')}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t('fraudPage.filters.customCodeHint')}
              </p>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Severity quick-chips */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {(['', 'HIGH', 'MEDIUM', 'LOW'] as const).map((sev) => (
          <Button
            key={sev || 'all'}
            size="sm"
            variant={severityFilter === sev ? 'default' : 'outline'}
            className="h-7 text-xs"
            onClick={() => {
              setSeverityFilter(sev);
              setCursor(undefined);
              setCursorStack([]);
              clearSelection();
            }}
          >
            {sev === '' ? t('fraudPage.filters.allSeverities') : t(`fraudPage.severities.${sev}`)}
          </Button>
        ))}
      </div>

      {/* Bulk actions, directly above the table they act on.
          Hidden WITHOUT `fraud_signals:resolve` rather than rendered disabled:
          the server answers 403 for that role, and a control that can only
          fail is worse than one that is not offered. Rendered when a filter is
          active even with nothing ticked, because that is where "select all
          matching the filter" has to be reachable from — an operator cannot
          tick rows on a page they have not scrolled to. */}
      {canResolve && (hasSelection || hasActiveFilter) && (
        <Card>
          <CardContent className="space-y-3 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {selectionIsFilter
                  ? t('fraudPage.bulk.selectedByFilter', {
                      defaultValue: 'Selected: all matching the filter',
                    })
                  : hasSelection
                    ? t('fraudPage.bulk.selected', {
                        defaultValue: '{{count}} selected',
                        count: selectedIds.length,
                      })
                    : t('fraudPage.bulk.noneSelected', {
                        defaultValue: 'Nothing selected yet',
                      })}
              </span>
              {selectionIsFilter && (
                <Badge variant="secondary" className="font-mono text-[10px]">
                  {describeBulkFilter()}
                </Badge>
              )}
              {selectionIsFilter && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-xs"
                  onClick={clearSelection}
                >
                  {t('fraudPage.bulk.clearSelection', { defaultValue: 'Clear selection' })}
                </Button>
              )}
              {hasActiveFilter && !selectionIsFilter && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  onClick={selectAllByFilter}
                >
                  {t('fraudPage.bulk.selectAllByFilter', {
                    defaultValue: 'Select all matching the filter',
                  })}
                </Button>
              )}
            </div>
            <Textarea
              value={bulkNote}
              onChange={(e) => setBulkNote(e.target.value)}
              // Matches the DTO's `@MaxLength(1000)`: an over-long note is
              // impossible to type rather than a 400 after the confirmation.
              maxLength={1000}
              rows={2}
              aria-label={t('fraudPage.bulk.noteLabel', {
                defaultValue: 'Note for the whole batch (optional)',
              })}
              placeholder={t('fraudPage.bulk.notePlaceholder', {
                defaultValue: 'Why are you closing this whole batch?',
              })}
            />
            <div className="flex flex-wrap items-center gap-2">
              {(['ACKNOWLEDGED', 'RESOLVED', 'DISMISSED'] as const).map((status) => (
                <Button
                  key={status}
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={!hasSelection || bulkMutation.isPending}
                  onClick={() => setBulkConfirmStatus(status)}
                >
                  {bulkStatusLabels[status]}
                </Button>
              ))}
              <span className="text-xs text-muted-foreground">
                {t('fraudPage.bulk.confirmHint', {
                  defaultValue:
                    'You will be asked to confirm what the batch covers before it runs.',
                })}
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Table */}
      <Card>
        <CardHeader>
          <CardTitle>{t('fraudPage.table.title')}</CardTitle>
          <CardDescription>
            {signalsQuery.data ? t('fraudPage.table.pageInfo', { count: signalsQuery.data.items.length }) : ''}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {signalsQuery.isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 6 }).map((_, idx) => (
                <Skeleton key={idx} className="h-14 w-full" />
              ))}
            </div>
          ) : signalsQuery.error ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>{t('fraudPage.errors.title')}</AlertTitle>
              <AlertDescription>{t('fraudPage.errors.loadSignals')}</AlertDescription>
            </Alert>
          ) : !signalsQuery.data || signalsQuery.data.items.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
              <ShieldAlert className="h-10 w-10 opacity-30" />
              <p>{t('fraudPage.table.empty')}</p>
            </div>
          ) : (
            <>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        checked={allSelected}
                        onCheckedChange={toggleSelectAll}
                        aria-label={t('fraudPage.bulk.selectAll')}
                        disabled={selectableIds.length === 0}
                      />
                    </TableHead>
                    <TableHead className="w-32">{t('fraudPage.table.columns.detected')}</TableHead>
                    <TableHead>{t('fraudPage.table.columns.signal')}</TableHead>
                    <TableHead className="w-24">{t('fraudPage.table.columns.severity')}</TableHead>
                    <TableHead className="w-24">{t('fraudPage.table.columns.status')}</TableHead>
                    <TableHead className="w-20 text-right">{t('fraudPage.table.columns.score')}</TableHead>
                    <TableHead className="w-20 text-right">{t('fraudPage.table.columns.confidence')}</TableHead>
                    <TableHead className="w-24">{t('fraudPage.table.columns.affected')}</TableHead>
                    <TableHead className="w-32 text-right">{t('fraudPage.table.columns.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {signalsQuery.data.items.map((signal) => (
                    <SignalRow
                      key={signal.id}
                      signal={signal}
                      selected={selected.has(signal.id)}
                      onToggleSelect={toggleSelect}
                      onTransition={(s) => setTransitionTarget(s)}
                      onEnforce={(s) => setEnforceTarget(s)}
                    />
                  ))}
                </TableBody>
              </Table>
              <div className="flex items-center justify-between mt-4">
                <Button variant="outline" size="sm" onClick={prevPage} disabled={cursorStack.length === 0}>
                  {t('fraudPage.pagination.previous')}
                </Button>
                <span className="text-xs text-muted-foreground">{t('fraudPage.pagination.page', { number: cursorStack.length + 1 })}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={nextPage}
                  disabled={!signalsQuery.data.nextCursor}
                >
                  {t('fraudPage.pagination.next')}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <TransitionDialog
        signal={transitionTarget}
        onClose={() => setTransitionTarget(null)}
      />

      <EnforceDialog
        signal={enforceTarget}
        onClose={() => setEnforceTarget(null)}
      />

      <BulkTransitionConfirmDialog
        request={bulkConfirmRequest}
        pending={bulkMutation.isPending}
        onCancel={() => setBulkConfirmStatus(null)}
        onConfirm={() => {
          if (bulkConfirmStatus !== null) bulkMutation.mutate(bulkConfirmStatus);
        }}
      />
    </div>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────

function StatCard({
  label,
  value,
  severity,
  muted = false,
}: {
  label: string;
  value: number | undefined;
  severity: FraudSeverity;
  muted?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardContent className="pt-4">
        <p className={`text-2xl font-bold ${muted ? 'text-muted-foreground' : ''}`}>
          {value === undefined ? <Loader2 className="h-5 w-5 animate-spin" /> : <CountUp value={value} />}
        </p>
        <p className="text-xs text-muted-foreground flex items-center gap-1.5 mt-1">
          {label}
          <Badge variant={severityVariant(severity)} className="text-[10px]">
            {String(t(`fraudPage.severities.${severity}`, severity))}
          </Badge>
        </p>
      </CardContent>
    </Card>
  );
}

function TrendChart() {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'fraud', 'trend'],
    queryFn: () => getFraudTrend(14),
  });

  const chartData = (data ?? []).map((p) => ({
    date: p.date.slice(5),
    high: p.high,
    medium: p.medium,
    low: p.low,
  }));
  const hasData = chartData.some((p) => p.high + p.medium + p.low > 0);

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <TrendingUp className="h-4 w-4" />
          {t('fraudPage.trend.title')}
        </CardTitle>
        <CardDescription>{t('fraudPage.trend.subtitle')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <Skeleton className="h-48 w-full" />
        ) : !hasData ? (
          <p className="text-sm text-muted-foreground py-12 text-center">
            {t('fraudPage.trend.empty')}
          </p>
        ) : (
          <div className="h-48">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
              <BarChart data={chartData} margin={{ top: 5, right: 5, left: -20, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" className="stroke-muted" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 10 }} />
                <RechartsTooltip
                  contentStyle={{ fontSize: 12 }}
                  labelFormatter={(l) => String(l)}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar
                  dataKey="high"
                  stackId="s"
                  name={String(t('fraudPage.severities.HIGH'))}
                  fill="hsl(0, 72%, 51%)"
                />
                <Bar
                  dataKey="medium"
                  stackId="s"
                  name={String(t('fraudPage.severities.MEDIUM'))}
                  fill="hsl(38, 92%, 50%)"
                />
                <Bar
                  dataKey="low"
                  stackId="s"
                  name={String(t('fraudPage.severities.LOW'))}
                  fill="hsl(220, 9%, 60%)"
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function TopOffenders() {
  const { t } = useTranslation();
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'fraud', 'top-offenders'],
    queryFn: () => getFraudTopOffenders(8),
  });

  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-base flex items-center gap-2">
          <Users className="h-4 w-4" />
          {t('fraudPage.offenders.title')}
        </CardTitle>
        <CardDescription>{t('fraudPage.offenders.subtitle')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, idx) => (
              <Skeleton key={idx} className="h-9 w-full" />
            ))}
          </div>
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-muted-foreground py-8 text-center">
            {t('fraudPage.offenders.empty')}
          </p>
        ) : (
          <ul className="space-y-2">
            {data.map((o: FraudSharingOffender) => (
              <li key={o.signalId} className="flex items-center justify-between gap-2 text-sm">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Badge variant={severityVariant(o.severity)} className="text-[10px]">
                      {o.kind === 'ip_sharing'
                        ? t('fraudPage.offenders.kindIp')
                        : t('fraudPage.offenders.kindHwid')}
                    </Badge>
                    <span className="tabular-nums font-medium">
                      {o.count}
                      <span className="text-muted-foreground"> / {o.deviceLimit}</span>
                    </span>
                  </div>
                  <code className="text-[10px] text-muted-foreground truncate block max-w-[12rem]">
                    {o.remnawaveUuid ?? o.signalId}
                  </code>
                </div>
                {o.telegramId ? (
                  <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
                    <Link to={`/users/${o.telegramId}`}>{t('fraudPage.offenders.open')}</Link>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function SignalRow({
  signal,
  selected,
  onToggleSelect,
  onTransition,
  onEnforce,
}: {
  signal: FraudSignal;
  selected: boolean;
  onToggleSelect: (id: string) => void;
  onTransition: (s: FraudSignal) => void;
  onEnforce: (s: FraudSignal) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const isSharing =
    signal.code === 'SUBSCRIPTION_SHARING_HWID' || signal.code === 'SUBSCRIPTION_SHARING_IP';
  // Deliberately NOT folded into `isSharing`. That flag also drives the
  // "drop connections" button, which enforces against `metadata.ips` — and a
  // cross-account device signal carries no ips, so the button would offer an
  // action with nothing to act on.
  const isSharedDevice = signal.code === 'SHARED_DEVICE_MULTI_ACCOUNT';
  const canEnforce =
    isSharing && (signal.status === 'OPEN' || signal.status === 'ACKNOWLEDGED');
  const selectable = signal.status === 'OPEN' || signal.status === 'ACKNOWLEDGED';
  return (
    <>
      <TableRow>
        <TableCell>
          <Checkbox
            checked={selected}
            onCheckedChange={() => onToggleSelect(signal.id)}
            disabled={!selectable}
            aria-label={t('fraudPage.bulk.selectRow')}
          />
        </TableCell>
        <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
          {formatDateTime(signal.detectedAt)}
        </TableCell>
        <TableCell>
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger asChild>
              <button className="text-left flex items-start gap-1.5 group">
                <ChevronDown
                  className={cn(
                    'h-3.5 w-3.5 mt-1 text-muted-foreground transition-transform duration-200 ease-out',
                    open ? 'rotate-0' : '-rotate-90',
                  )}
                  aria-hidden
                />
                <div>
                  <div className="font-medium text-sm">{signal.title}</div>
                  <code className="text-[10px] text-muted-foreground">{signal.code}</code>
                </div>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className="collapsible-animate overflow-hidden mt-2 ml-5 space-y-2">
              <p className="text-sm text-muted-foreground">{signal.description}</p>
              {/* Above the metadata block and outside the `isSharing` branch on
                  purpose: the sharing renderer below is a curated list of known
                  keys and drops everything else, so the confidence derivation
                  would be invisible on exactly the detectors whose confidence
                  moves most. Renders nothing for a signal that carries no
                  derivation. */}
              <ConfidenceExplainer confidence={signal.confidence} metadata={signal.metadata} />
              {isSharing ? (
                <SharingMetadata metadata={signal.metadata} />
              ) : isSharedDevice ? (
                <SharedDeviceMetadata metadata={signal.metadata} />
              ) : (
                Object.keys(signal.metadata).length > 0 && (
                  <pre className="text-[10px] bg-muted rounded p-2 max-w-xl overflow-auto max-h-40 whitespace-pre-wrap">
                    {JSON.stringify(signal.metadata, null, 2)}
                  </pre>
                )
              )}
              {signal.resolutionNote && (
                <p className="text-xs">
                  <span className="text-muted-foreground">{t('fraudPage.row.resolutionLabel')}: </span>
                  {signal.resolutionNote}
                </p>
              )}
            </CollapsibleContent>
          </Collapsible>
        </TableCell>
        <TableCell>
          <Badge variant={severityVariant(signal.severity)}>{String(t(`fraudPage.severities.${signal.severity}`, signal.severity))}</Badge>
        </TableCell>
        <TableCell>
          <Badge variant={statusVariant(signal.status)}>{String(t(`fraudPage.statuses.${signal.status}`, signal.status))}</Badge>
        </TableCell>
        <TableCell className="text-right tabular-nums">{signal.score}</TableCell>
        <TableCell className="text-right tabular-nums text-muted-foreground">{signal.confidence}%</TableCell>
        <TableCell className="text-xs text-muted-foreground">{signal.affectedUserIds.length}</TableCell>
        <TableCell className="text-right">
          <div className="flex items-center justify-end gap-1">
            {canEnforce && (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:text-destructive"
                onClick={() => onEnforce(signal)}
              >
                <Ban className="mr-1 h-3.5 w-3.5" />
                {t('fraudPage.enforce.button')}
              </Button>
            )}
            {signal.status === 'OPEN' || signal.status === 'ACKNOWLEDGED' ? (
              <Button size="sm" variant="ghost" onClick={() => onTransition(signal)}>
                {t('fraudPage.row.resolveAction')}
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">{t('fraudPage.row.closed')}</span>
            )}
          </div>
        </TableCell>
      </TableRow>
    </>
  );
}

/** Humanized rendering of sharing-signal metadata (counts, limit, IP chips). */
function SharingMetadata({ metadata }: { metadata: Record<string, unknown> }) {
  const { t } = useTranslation();
  const deviceLimit = typeof metadata.deviceLimit === 'number' ? metadata.deviceLimit : null;
  const deviceCount = typeof metadata.deviceCount === 'number' ? metadata.deviceCount : null;
  const distinctIpCount =
    typeof metadata.distinctIpCount === 'number' ? metadata.distinctIpCount : null;
  const windowMinutes =
    typeof metadata.windowMinutes === 'number' ? metadata.windowMinutes : null;
  const ips = Array.isArray(metadata.ips)
    ? (metadata.ips as Array<Record<string, unknown>>)
    : [];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2 text-xs">
        {deviceCount !== null && (
          <Badge variant="secondary">
            {t('fraudPage.sharing.devices')}: {deviceCount}
          </Badge>
        )}
        {distinctIpCount !== null && (
          <Badge variant="secondary">
            {t('fraudPage.sharing.distinctIps')}: {distinctIpCount}
          </Badge>
        )}
        {deviceLimit !== null && (
          <Badge variant="outline">
            {t('fraudPage.sharing.limit')}: {deviceLimit}
          </Badge>
        )}
        {windowMinutes !== null && (
          <Badge variant="outline">
            {t('fraudPage.sharing.window')}: {t('fraudPage.sharing.windowMinutes', { count: windowMinutes })}
          </Badge>
        )}
      </div>
      {ips.length > 0 && (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
            {t('fraudPage.sharing.ipsTitle')}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {ips.map((entry, idx) => {
              const ip = typeof entry.ip === 'string' ? entry.ip : '';
              const country = typeof entry.countryCode === 'string' ? entry.countryCode : null;
              return (
                <code
                  key={`${ip}-${idx}`}
                  className="text-[10px] bg-muted rounded px-1.5 py-0.5 font-mono"
                >
                  {ip}
                  {country ? ` · ${country}` : ''}
                </code>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The cross-account device signal, which names a RELATION and not a person.
 *
 * The generic JSON dump carries the same facts, and buries the two an operator
 * has to read off the row in one glance: WHICH device, and WHICH accounts. The
 * accounts especially — the table column shows only how many there are, so
 * without this the only way to learn who they were is to expand the raw
 * metadata and read a nested array.
 *
 * Both identifiers are printed per account, and both are load-bearing: the
 * panel username is what an operator types into Remnawave, and the rezeis user
 * id is what the exemption form takes if the group turns out to be a household
 * they want to clear.
 */
function SharedDeviceMetadata({ metadata }: { metadata: Record<string, unknown> }) {
  const { t } = useTranslation();
  const hwid = typeof metadata.hwid === 'string' ? metadata.hwid : null;
  const accountCount = typeof metadata.accountCount === 'number' ? metadata.accountCount : null;
  const profileCount =
    typeof metadata.panelProfileCount === 'number' ? metadata.panelProfileCount : null;
  const agreement =
    typeof metadata.descriptorAgreement === 'number' ? metadata.descriptorAgreement : null;
  const profiles = Array.isArray(metadata.profiles)
    ? (metadata.profiles as Array<Record<string, unknown>>)
    : [];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2 text-xs">
        {accountCount !== null && (
          <Badge variant="secondary">
            {t('fraudPage.sharedDevice.accounts')}: {accountCount}
          </Badge>
        )}
        {profileCount !== null && (
          <Badge variant="outline">
            {t('fraudPage.sharedDevice.profiles')}: {profileCount}
          </Badge>
        )}
        {/* Shown only when the rows DISAGREE. Perfect agreement is the
            ordinary case and a badge for it would be noise; a mismatch is the
            mitigating fact — the identifier may not be tracking a machine at
            all — and has to be visible without opening the raw metadata. */}
        {agreement !== null && agreement < 1 && (
          <Badge variant="outline">{t('fraudPage.sharedDevice.descriptorMismatch')}</Badge>
        )}
      </div>
      {hwid !== null && (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
            {t('fraudPage.sharedDevice.hwidTitle')}
          </p>
          <code className="text-[10px] bg-muted rounded px-1.5 py-0.5 font-mono break-all">
            {hwid}
          </code>
        </div>
      )}
      {profiles.length > 0 && (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
            {t('fraudPage.sharedDevice.profilesTitle')}
          </p>
          <ul className="space-y-0.5">
            {profiles.map((entry, idx) => {
              const username = typeof entry.username === 'string' ? entry.username : '—';
              const panelUserId =
                typeof entry.panelUserId === 'number' ? entry.panelUserId : null;
              const userId = typeof entry.userId === 'string' ? entry.userId : null;
              return (
                <li
                  key={`${username}-${idx}`}
                  className="flex flex-wrap items-center gap-2 text-[10px] font-mono"
                >
                  <span className="bg-muted rounded px-1.5 py-0.5">{username}</span>
                  {panelUserId !== null && (
                    <span className="text-muted-foreground">#{panelUserId}</span>
                  )}
                  {userId !== null && <span className="text-muted-foreground">{userId}</span>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

function EnforceDialog({
  signal,
  onClose,
}: {
  signal: FraudSignal | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'user' | 'ip'>('user');

  const mutation = useMutation({
    mutationFn: () => {
      if (!signal) return Promise.reject(new Error('No signal'));
      return enforceDropConnections(signal.id, { mode });
    },
    onSuccess: (res) => {
      toast.success(t('fraudPage.enforce.success', { count: res.dropped.count }));
      queryClient.invalidateQueries({ queryKey: ['admin', 'fraud'] });
      onClose();
      setMode('user');
    },
    onError: (err) => toast.error(t('fraudPage.enforce.failed', { message: (err as Error).message })),
  });

  if (!signal) return null;

  const hasIps = Array.isArray(signal.metadata.ips) && signal.metadata.ips.length > 0;

  return (
    <Dialog open={!!signal} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Ban className="h-4 w-4 text-destructive" />
            {t('fraudPage.enforce.title')}
          </DialogTitle>
          <DialogDescription>{t('fraudPage.enforce.description')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('fraudPage.enforce.modeLabel')}</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as 'user' | 'ip')}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="user">{t('fraudPage.enforce.modeUser')}</SelectItem>
                <SelectItem value="ip" disabled={!hasIps}>
                  {t('fraudPage.enforce.modeIp')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('fraudPage.enforce.cancel')}
          </Button>
          <Button
            variant="destructive"
            onClick={() => mutation.mutate()}
            disabled={mutation.isPending}
          >
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            <Ban className="mr-2 h-4 w-4" />
            {t('fraudPage.enforce.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TransitionDialog({
  signal,
  onClose,
}: {
  signal: FraudSignal | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<Exclude<FraudStatus, 'OPEN'>>('RESOLVED');
  const [note, setNote] = useState('');

  const mutation = useMutation({
    mutationFn: () => {
      if (!signal) return Promise.reject(new Error('No signal'));
      return transitionFraudSignal(signal.id, { status, note: note.trim() || undefined });
    },
    onSuccess: () => {
      toast.success(t('fraudPage.toast.signalUpdated'));
      queryClient.invalidateQueries({ queryKey: ['admin', 'fraud'] });
      onClose();
      setNote('');
      setStatus('RESOLVED');
    },
    onError: (err) => toast.error(t('fraudPage.toast.updateFailed', { message: (err as Error).message })),
  });

  if (!signal) return null;

  return (
    <Dialog open={!!signal} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fraudPage.dialog.title')}</DialogTitle>
          <DialogDescription>
            {t('fraudPage.dialog.description')} <code className="text-xs">{signal.code}</code>
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('fraudPage.dialog.newStatus')}</Label>
            <Select value={status} onValueChange={(v) => setStatus(v as Exclude<FraudStatus, 'OPEN'>)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="ACKNOWLEDGED">{t('fraudPage.dialog.acknowledgeOption')}</SelectItem>
                <SelectItem value="RESOLVED">{t('fraudPage.dialog.resolveOption')}</SelectItem>
                <SelectItem value="DISMISSED">{t('fraudPage.dialog.dismissOption')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>{t('fraudPage.dialog.noteLabel')}</Label>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder={t('fraudPage.dialog.notePlaceholder')}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('fraudPage.dialog.cancel')}
          </Button>
          <Button onClick={() => mutation.mutate()} disabled={mutation.isPending}>
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            <CheckCircle2 className="mr-2 h-4 w-4" />
            {t('fraudPage.dialog.apply')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
